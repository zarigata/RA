// tests/validation-entry-bounds.test.ts — W1-m anubis
// validation.ts entry bounds. Pre-fix live at 0fb94c2: null
// config / null role entry threw; junk models (123/{}) passed
// with no warning; hostile agent/entry/model getters threw;
// inherited agent accepted; 20K roles -> 40K errors (5.7M
// chars), 100K role name echoed whole; formatValidationErrors
// threw on hostile errors/element getters.
import { describe, expect, test } from "bun:test";
import {
  formatValidationErrors, validateAgentConfig,
} from "../../anubis/src/validation.ts";

const boom = () => { throw new Error("boom"); };

describe("validation entry bounds", () => {
  test("null/junk/array config degrades to named error, normal identical", () => {
    for (const junk of [null, undefined, "x", 42, [], { agent: [] }, { agent: "x" }, {}]) {
      const r = validateAgentConfig(junk as never);
      expect(r.valid).toBe(false);
      expect(r.errors).toEqual([{
        field: "config.agent",
        message: "Agent configuration missing or invalid",
        severity: "error",
      }]);
    }
    expect(validateAgentConfig({ agent: { anubis: { model: "m" } } }))
      .toEqual({ valid: true, errors: [] });
    expect(validateAgentConfig({ agent: {} }).errors[0]?.message)
      .toBe("No roles have model assignments. Using defaults.");
  });

  test("null/junk entries and junk/overlong models warn, never pass silently", () => {
    for (const entry of [null, undefined, "x", 42, {}]) {
      const r = validateAgentConfig({ agent: { anubis: entry } } as never);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]?.message).toContain("No model assigned");
    }
    for (const model of [123, {}, [], true, "m".repeat(100_000)]) {
      const r = validateAgentConfig({ agent: { anubis: { model } } } as never);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]?.message).toContain("is invalid");
    }
    // Empty/missing model keeps the original warning wording.
    expect(validateAgentConfig({ agent: { anubis: { model: "" } } }).errors[0]?.message)
      .toBe('No model assigned to role "anubis". Will use default.');
  });

  test("hostile getters drop to absent, never throw", () => {
    expect(validateAgentConfig({ get agent() { return boom(); } } as never).valid).toBe(false);
    const entry = validateAgentConfig(
      { agent: { get anubis() { return boom(); } } } as never);
    expect(entry.errors[0]?.message).toContain("No model assigned");
    const model = validateAgentConfig(
      { agent: { anubis: { get model() { return boom(); } } } } as never);
    expect(model.errors[0]?.message).toContain("No model assigned");
  });

  test("inherited agent/model never count; explicit proto roles are data", () => {
    expect(validateAgentConfig(Object.create({ agent: { anubis: { model: "m" } } })).valid)
      .toBe(false);
    const inheritedModel = validateAgentConfig(
      { agent: { anubis: Object.create({ model: "m" }) } } as never);
    expect(inheritedModel.errors[0]?.message).toContain("No model assigned");
    const explicit = validateAgentConfig(
      JSON.parse('{"agent":{"__proto__":{"model":"m"},"constructor":{"model":"m"}}}'));
    expect(explicit.errors).toHaveLength(2); // unknown-role warnings only
    expect(({} as Record<string, unknown>).model).toBeUndefined();
  });

  test("role spam and huge role names are bounded with omission named", () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 20_000; i++) many[`r${i}`] = {};
    const r = validateAgentConfig({ agent: many } as never);
    expect(r.errors.length).toBeLessThanOrEqual(1025);
    expect(r.errors.at(-1)?.message).toContain("19488 omitted");
    const huge = validateAgentConfig({ agent: { ["x".repeat(100_000)]: {} } } as never);
    expect(JSON.stringify(huge).length).toBeLessThan(5_000);
    expect(huge.errors[0]?.field).toContain("truncated in render");
  });

  test("formatValidationErrors survives hostile result/rows, normal identical", () => {
    expect(formatValidationErrors({ get errors() { return boom(); } } as never)).toBe("");
    const hostile = formatValidationErrors({
      valid: false,
      errors: [{ get severity() { return boom(); }, field: "f", message: "m" }],
    } as never);
    expect(hostile).toContain("f: m");
    expect(formatValidationErrors(null as never)).toBe("");
    expect(formatValidationErrors({
      valid: false,
      errors: [{ field: "config.agent", message: "bad", severity: "error" }],
    })).toBe("Configuration Validation:\n[ERROR] config.agent: bad");
  });
});
