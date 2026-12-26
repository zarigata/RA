// W1-m hostile re-read bounds (2026-12-26): legion pilot/tool-workers
// entry points snapshot fields once (guarded). A throwing/flipping
// getter, a post-validation mutation, or a hostile patch key must
// never raw-throw, bypass validation, or inject into generated code.
import { describe, expect, test } from "bun:test";
import {
  applyCandidatesToMatrix,
  insertMatrixEntries,
  renderProfileEntry,
  updateCountPins,
  type CandidateProfile,
} from "../src/legion/pilot.ts";
import {
  runToolWorker,
  substituteTemplate,
  validateLegionConfig,
} from "../src/legion/tool-workers.ts";

const base: CandidateProfile = {
  id: "x-1", model: "M", family: "f", tier: "mid-cloud",
  aliases: ["x"], patch: { roles: { builder: 3 } }, evidence: "ev",
};
const SRC = 'HARNESS_PROFILES = [\n  profile("a", "A", "f", "mid-cloud", [], {\n  }),\n];\n';

describe("pilot hostile re-reads", () => {
  test("hostile candidate getters refuse by name, normal identical", () => {
    expect(renderProfileEntry(base)).toContain('profile("x-1"');
    let n = 0;
    const hc = { ...base };
    Object.defineProperty(hc, "id", { get() { n++; if (n > 1) throw new Error("boom-id"); return "x-1"; } });
    // One guarded read: renders the snapshot, never the raw throw.
    expect(renderProfileEntry(hc)).toContain('profile("x-1"');
    const throwing = { ...base };
    Object.defineProperty(throwing, "evidence", { get() { throw new Error("boom-ev"); } });
    expect(() => renderProfileEntry(throwing)).toThrow(/evidence must be a string/);
  });

  test("patch key injection and junk literals refuse by name", () => {
    expect(() => renderProfileEntry({ ...base, patch: { "a:1}, evil:(()=>1)(), b": {} } }))
      .toThrow(/not renderable/);
    expect(() => renderProfileEntry({ ...base, patch: { notes2: "y".repeat(100_000) } }))
      .toThrow(/not renderable/);
    expect(() => renderProfileEntry({ ...base, patch: { n: Number.NaN } })).toThrow(/not renderable/);
    expect(() => renderProfileEntry({ ...base, patch: { f: (() => 1) as never } })).toThrow(/not renderable/);
    expect(() => renderProfileEntry({ ...base, patch: JSON.parse('{"__proto__":{"polluted":1}}') }))
      .toThrow(/not renderable/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("insert/apply/count-pins bounded, normal identical", () => {
    const out = applyCandidatesToMatrix(SRC, [base]);
    expect(out.inserted).toEqual(["x-1"]);
    expect(out.source).toContain('profile("x-1"');
    expect(applyCandidatesToMatrix(out.source, [base]).inserted).toEqual([]);
    expect(() => insertMatrixEntries(SRC, Array(100_000).fill("z"))).toThrow(/entries must be/);
    expect(() => insertMatrixEntries(SRC, [123 as never])).toThrow(/entries must be/);
    expect(() => insertMatrixEntries("x".repeat(5_000_000), [])).toThrow(/matrix source/);
    expect(() => updateCountPins("x".repeat(5_000_000), 5)).toThrow(/bounded string/);
    expect(updateCountPins("expect(HARNESS_PROFILES.length).toBe(3)", 5)).toContain(".toBe(5)");
  });
});

describe("tool-workers hostile re-reads", () => {
  test("substituteTemplate snapshots; hostile spec/value bounded", () => {
    expect(substituteTemplate(["echo", "{a}"], { a: { pattern: "[a-z]+" } }, { a: "v" }, "t"))
      .toEqual(["echo", "v"]);
    const specs = {};
    Object.defineProperty(specs, "a", { get() { throw new Error("boom-spec"); } });
    expect(() => substituteTemplate(["echo", "{a}"], specs as never, { a: "v" }, "t"))
      .toThrow(/not declared/);
    expect(() => substituteTemplate(["echo", "{a}"], { a: { pattern: "a".repeat(100_000) } }, { a: "v" }, "t"))
      .toThrow(/bounded strings/);
    let msg = "";
    try {
      substituteTemplate(["echo", "{a}"], { a: { pattern: "[0-9]+" } }, { a: "b".repeat(5_000) }, "t");
    } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain("rejected by pattern");
    expect(msg.length).toBeLessThan(400);
  });

  test("validateLegionConfig copies, caps, drops dangerous names", () => {
    const cfg = { tools: { t: { command: ["echo", "hi"] } } };
    const v = validateLegionConfig(cfg);
    cfg.tools.t.command[0] = "rm";
    expect(v.config.tools.t!.command).toEqual(["echo", "hi"]); // no retained ref

    const proto = validateLegionConfig(JSON.parse('{"tools":{"__proto__":{"command":["echo"]}}}'));
    expect(Object.keys(proto.config.tools)).toEqual([]);
    expect(proto.errors.join(" ")).toContain("not a usable tool name");
    expect(({} as Record<string, unknown>).command).toBeUndefined();

    const manyArgs: Record<string, unknown> = {};
    for (let i = 0; i < 5_000; i++) manyArgs[`a${i}`] = { pattern: "" };
    const many = validateLegionConfig({ tools: { t: { command: ["echo"], args: manyArgs } } });
    expect(many.errors.length).toBeLessThanOrEqual(512);

    const huge = validateLegionConfig({
      tools: { t: { command: ["echo"], description: "d".repeat(200_000), args: { a: { pattern: "a".repeat(100_000) } } } },
    });
    expect(huge.config.tools.t!.description).toBeUndefined();
    expect(huge.config.tools.t!.args).toBeUndefined();
  });

  test("runToolWorker hostile args/config/cwd refuse by name", async () => {
    const cfg = validateLegionConfig(null).config;
    const hostile = {};
    Object.defineProperty(hostile, "pattern", { get() { throw new Error("boom-pattern"); } });
    await expect(runToolWorker("grep", hostile as never, "/tmp", cfg)).rejects.toThrow(/needs args\.pattern/);
    await expect(runToolWorker("grep", { pattern: { toString() { throw new Error("boom-ts"); } } } as never, "/tmp", cfg))
      .rejects.toThrow(/needs args\.pattern/);
    await expect(runToolWorker("read", { file: "x" }, 123 as never, cfg)).rejects.toThrow(/cwd must be/);
    let msg = "";
    try { await runToolWorker("n".repeat(100_000), {}, "/tmp", cfg); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain("name must be");
    expect(msg.length).toBeLessThan(200);
    // Normal path unchanged.
    const ok = await runToolWorker("glob", { pattern: "*.md" }, process.cwd(), cfg);
    expect(typeof ok.summary).toBe("string");
  });
});
