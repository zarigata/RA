// tests/router-entry-bounds.test.ts — W1-m anubis router.ts entry
// null/hostile bounds. Pre-fix live at 6eed9b8: junk flagModel
// (42/object) routed as the model; null/100K role echoed whole;
// 100K config/default model ids passed through; hostile getters
// (config.agent/model, agentCfg, agentCfg.model) raw-threw;
// validateConfig threw on getters and passed agent arrays, huge
// models and junk agent entries; formatAssignments threw on
// hostile row/env getters.
import { describe, expect, test } from "bun:test";
import {
  formatAssignments, resolveAll, resolveRoleModel, validateConfig,
} from "../../anubis/src/router.ts";

const boom = () => { throw new Error("boom"); };
const cfg = { agent: { ptah: { model: "cfg-m" } }, model: "def-m" };

describe("router entry bounds", () => {
  test("junk flagModel falls through tiers, normal priority identical", () => {
    for (const junk of [42, {}, [], true, "", "m".repeat(100_000)]) {
      expect(resolveRoleModel("ptah", cfg, junk as never))
        .toEqual({ role: "ptah", model: "cfg-m", source: "config" });
    }
    expect(resolveRoleModel("ptah", cfg, "flag-m"))
      .toEqual({ role: "ptah", model: "flag-m", source: "flag" });
    expect(resolveRoleModel("sekhmet", cfg))
      .toEqual({ role: "sekhmet", model: "def-m", source: "default" });
  });

  test("junk/overlong role and model ids degrade, never echo whole", () => {
    expect(resolveRoleModel(null as never, cfg).role).toBe("");
    expect(resolveRoleModel(42 as never, cfg).model).toBe("def-m");
    expect(resolveRoleModel("r".repeat(100_000), cfg).role.length).toBe(512);
    const big = "m".repeat(100_000);
    expect(resolveRoleModel("ptah", { agent: { ptah: { model: big } }, model: "def-m" }).model).toBe("def-m");
    expect(resolveRoleModel("ptah", { agent: {}, model: big }).model).toBe("");
    expect(resolveRoleModel("ptah", { agent: { ptah: { model: 42 as never } }, model: "def-m" }).model).toBe("def-m");
  });

  test("hostile getters drop to next tier, never throw", () => {
    expect(resolveRoleModel("ptah", { get agent() { return boom(); }, model: "def-m" } as never).model).toBe("def-m");
    expect(resolveRoleModel("ptah", { agent: {}, get model() { return boom(); } } as never).model).toBe("");
    expect(resolveRoleModel("ptah", { agent: { get ptah() { return boom(); } }, model: "def-m" } as never).model).toBe("def-m");
    expect(resolveRoleModel("ptah", { agent: { ptah: { get model() { return boom(); } } }, model: "def-m" } as never).model).toBe("def-m");
    expect(resolveAll(null as never)).toHaveLength(8);
    expect(resolveAll(cfg, "flag-m").every((a) => a.model === "flag-m" && a.source === "flag")).toBe(true);
  });

  test("prototype roles read own config data only, never the chain", () => {
    expect(resolveRoleModel("constructor", cfg).model).toBe("def-m");
    expect(resolveRoleModel("toString", cfg).model).toBe("def-m");
    const explicit = { agent: JSON.parse('{"__proto__":{"model":"own-m"}}'), model: "def-m" };
    expect(resolveRoleModel("__proto__", explicit).model).toBe("own-m");
    expect(({} as Record<string, unknown>).model).toBeUndefined(); // no pollution
    expect(resolveRoleModel("ptah", { agent: [] as never, model: "def-m" }).model).toBe("def-m");
  });

  test("validateConfig is an honest guard under hostile shapes", () => {
    expect(validateConfig({ model: "m", agent: {} })).toBe(true);
    expect(validateConfig({ model: "m", agent: { ptah: {}, maat: { model: "x" } } })).toBe(true);
    expect(validateConfig({ get model() { return boom(); }, agent: {} })).toBe(false);
    expect(validateConfig({ model: "m", get agent() { return boom(); } })).toBe(false);
    expect(validateConfig({ model: "m", agent: [] })).toBe(false);
    expect(validateConfig({ model: "", agent: {} })).toBe(false);
    expect(validateConfig({ model: "m".repeat(100_000), agent: {} })).toBe(false);
    expect(validateConfig({ model: "m", agent: { ptah: "junk" } })).toBe(false);
    expect(validateConfig({ model: "m", agent: { ptah: { model: 42 } } })).toBe(false);
    expect(validateConfig({ model: "m", agent: { ptah: { get model() { return boom(); } } } })).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`r${i}`, {}]));
    expect(validateConfig({ model: "m", agent: many })).toBe(false);
  });

  test("formatAssignments survives hostile rows/env, normal identical", () => {
    const hostile = [{ get role() { return boom(); }, model: "m", source: "flag" }] as never;
    expect(() => formatAssignments(hostile, {})).not.toThrow();
    expect(formatAssignments(hostile, {})).toContain("flag");
    const env = { get RA_EGYPTIAN() { return boom(); } } as never;
    // Hostile env getter reads as unset at the ui.ts gate (W1-m
    // 2026-12-24): plain default name, never throw, never god-name.
    expect(formatAssignments([{ role: "anubis", model: "m", source: "flag" }], env)).toContain("orchestrator");
    expect(formatAssignments([null, 42, "x"] as never, {})).toContain("ROLE");
    const normal = formatAssignments(resolveAll(cfg), {});
    expect(normal).toContain("planner");
    expect(normal).toContain("cfg-m");
    expect(formatAssignments(resolveAll(cfg), { RA_EGYPTIAN: "1" })).toContain("ptah");
  });
});
