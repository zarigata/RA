// W1-m: --output-schema validator bounds. Pre-fix (8359206) proven:
// 50k-deep nesting threw RangeError out of checkOutputSchema, a
// 200k-item array retained 200k violations (9.3 MB formatted), a
// 1M-char enum mismatch embedded the whole value in the message, and
// a 1M-char object key became a 1M-char violation path. Caps are
// PROVISIONAL; refusals/truncations are named and totals stay exact.
import { describe, expect, test } from "bun:test";
import {
  checkOutputSchema,
  extractJsonAnswer,
  formatSchemaViolations,
  SCHEMA_MAX_ANSWER_CHARS,
  SCHEMA_MAX_DEPTH,
  SCHEMA_MAX_PATTERN_CHARS,
  SCHEMA_PATTERN_BUDGET_MS,
  SCHEMA_MAX_VIOLATIONS,
  validateAgainstSchema,
} from "../src/output-schema.ts";

function nest(depth: number): { value: unknown; schema: unknown } {
  let value: unknown = 1;
  let schema: unknown = { type: "integer" };
  for (let i = 0; i < depth; i++) {
    value = [value];
    schema = { type: "array", items: schema };
  }
  return { value, schema };
}

describe("output-schema bounds (W1-m)", () => {
  test("50k-deep nesting is a named violation, never a RangeError", () => {
    const { value, schema } = nest(50_000);
    const out = validateAgainstSchema(value, schema);
    expect(out.length).toBe(1);
    expect(out[0]!.message).toContain(`max validation depth ${SCHEMA_MAX_DEPTH}`);
  });

  test("nesting at the depth cap still validates clean", () => {
    const { value, schema } = nest(SCHEMA_MAX_DEPTH);
    expect(validateAgainstSchema(value, schema)).toEqual([]);
    const over = nest(SCHEMA_MAX_DEPTH + 1);
    expect(validateAgainstSchema(over.value, over.schema).length).toBe(1);
  });

  test("checkOutputSchema on deep model JSON fails named, not throws", () => {
    const deepJson = "[".repeat(50_000) + "1" + "]".repeat(50_000);
    const { schema } = nest(50_000);
    const check = checkOutputSchema(deepJson, schema);
    expect(check.ok).toBe(false);
    expect(check.violations[0]!.message).toContain("max validation depth");
  });

  test("violation flood retains cap + exact total summary", () => {
    const out = validateAgainstSchema(Array(200_000).fill("x"), {
      type: "array",
      items: { type: "integer" },
    });
    expect(out.length).toBe(SCHEMA_MAX_VIOLATIONS + 1);
    expect(out[out.length - 1]!.message).toContain("total 200000");
    expect(out[out.length - 1]!.message).toContain("199900 more");
    expect(formatSchemaViolations(out).length).toBeLessThan(20_000);
  });

  test("additionalProperties flood is capped with exact total", () => {
    const obj: Record<string, number> = {};
    for (let i = 0; i < 50_000; i++) obj[`k${i}`] = 1;
    const out = validateAgainstSchema(obj, {
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect(out.length).toBe(SCHEMA_MAX_VIOLATIONS + 1);
    expect(out[out.length - 1]!.message).toContain("total 50000");
  });

  test("huge enum mismatch message is a bounded preview; hits still hit", () => {
    const big = "y".repeat(1_000_000);
    const out = validateAgainstSchema(big, { enum: ["a"] });
    expect(out.length).toBe(1);
    expect(out[0]!.message.length).toBeLessThan(600);
    expect(out[0]!.message).toContain("chars total");
    expect(validateAgainstSchema("a", { enum: ["a", "b"] })).toEqual([]);
    expect(validateAgainstSchema({ x: [1, 2] }, { enum: [{ x: [1, 2] }] })).toEqual([]);
  });

  test("huge object key becomes a bounded path segment", () => {
    const obj: Record<string, number> = {};
    obj["k".repeat(1_000_000)] = 1;
    const out = validateAgainstSchema(obj, {
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect(out.length).toBe(1);
    expect(out[0]!.path.length).toBeLessThan(200);
    expect(out[0]!.path).toContain("1000000 chars");
  });

  test("over-long schema pattern refused by name; normal pattern intact", () => {
    const long = "a".repeat(SCHEMA_MAX_PATTERN_CHARS + 1);
    const out = validateAgainstSchema("aaa", { type: "string", pattern: long });
    expect(out.length).toBe(1);
    expect(out[0]!.message).toContain(`exceeds ${SCHEMA_MAX_PATTERN_CHARS} chars`);
    expect(validateAgainstSchema("abc", { type: "string", pattern: "^a" })).toEqual([]);
    const bad = validateAgainstSchema("xbc", { type: "string", pattern: "^a" });
    expect(bad.length).toBe(1);
    expect(bad[0]!.message).toContain("does not match pattern");
  });

  test("formatSchemaViolations caps a caller-built flood", () => {
    const flood = Array.from({ length: 10_000 }, (_, i) => ({
      path: `$[${i}]`,
      message: "expected type integer, got string",
    }));
    const text = formatSchemaViolations(flood);
    expect(text.split("\n").length).toBe(SCHEMA_MAX_VIOLATIONS + 2);
    expect(text).toContain("total 10000");
  });

  test("oversize summary refused by name with exact size, never parsed", () => {
    // Pre-fix (94b6d1f): a 20M-char summary parsed whole and the
    // value was retained even on the violation path.
    const big = JSON.stringify({ a: "x".repeat(SCHEMA_MAX_ANSWER_CHARS) });
    expect(big.length).toBeGreaterThan(SCHEMA_MAX_ANSWER_CHARS);
    expect(extractJsonAnswer(big)).toBeNull();
    const check = checkOutputSchema(big, { type: "object" });
    expect(check.ok).toBe(false);
    expect(check.value).toBeUndefined();
    expect(check.error).toContain(`${big.length} chars`);
    expect(check.error).toContain(`cap of ${SCHEMA_MAX_ANSWER_CHARS} chars`);
    expect(check.error).not.toContain("no JSON answer");
  });

  test("oversize prose gets the size refusal, not 'no JSON answer'", () => {
    const prose = "x".repeat(SCHEMA_MAX_ANSWER_CHARS + 1);
    const check = checkOutputSchema(prose, { type: "object" });
    expect(check.ok).toBe(false);
    expect(check.error).toContain("refusing to parse");
  });

  test("answer at the cap still extracts and validates", () => {
    const filler = SCHEMA_MAX_ANSWER_CHARS - '{"a":""}'.length;
    const atCap = JSON.stringify({ a: "x".repeat(filler) });
    expect(atCap.length).toBe(SCHEMA_MAX_ANSWER_CHARS);
    const value = extractJsonAnswer(atCap) as { a: string };
    expect(value.a.length).toBe(filler);
    expect(checkOutputSchema(atCap, { type: "object" }).ok).toBe(true);
    const fenced = "```json\n{\"a\":1}\n```";
    expect(extractJsonAnswer(fenced)).toEqual({ a: 1 });
  });

  test("hostile pattern per item is budget-bounded, skips named exactly", () => {
    // Pre-fix (02fdd62): 20 items of 60 a's + b vs (a+)+$ hung past
    // 15 s (each check ~0.7 s in the engine watchdog, multiplied).
    const items = Array.from({ length: 20 }, () => "a".repeat(60) + "b");
    const schema = { type: "array", items: { type: "string", pattern: "(a+)+$" } };
    const t0 = Date.now();
    const v = validateAgainstSchema(items, schema);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(SCHEMA_PATTERN_BUDGET_MS + 4000);
    const summary = v.find((x) => x.message.includes("pattern check budget"));
    expect(summary).toBeDefined();
    const skipped = Number(summary!.message.match(/(\d+) pattern check/)![1]);
    const mismatches = v.filter((x) => x.message.includes("does not match pattern")).length;
    expect(skipped).toBeGreaterThan(0);
    expect(mismatches + skipped).toBe(20);
    expect(summary!.message).toContain("not passed, not mismatched");
  }, 15000);

  test("many legit pattern items still pass; invalid pattern named per item", () => {
    const ok = Array.from({ length: 5000 }, () => "aaa");
    expect(validateAgainstSchema(ok, { type: "array", items: { type: "string", pattern: "^a+$" } })).toEqual([]);
    expect(validateAgainstSchema("abc", { type: "string", pattern: "^a+$" })).toEqual([
      { path: "$", message: 'does not match pattern "^a+$"' },
    ]);
    const bad = validateAgainstSchema(["x", "y", "z"], { type: "array", items: { type: "string", pattern: "(" } });
    expect(bad.length).toBe(3);
    expect(bad.every((x) => x.message.includes("schema pattern is invalid"))).toBe(true);
  });

  test("normal schemas and junk inputs unchanged", () => {
    const schema = {
      type: "object",
      properties: { answer: { type: "integer", minimum: 0 } },
      required: ["answer"],
      additionalProperties: false,
    };
    expect(validateAgainstSchema({ answer: 3 }, schema)).toEqual([]);
    expect(validateAgainstSchema({}, schema).map((v) => v.path)).toContain("$.answer");
    expect(validateAgainstSchema(null, null)).toEqual([
      { path: "$", message: "schema is not an object" },
    ]);
    expect(validateAgainstSchema(undefined, {})).toEqual([]);
    expect(checkOutputSchema("plain text", schema).ok).toBe(false);
  });
});
