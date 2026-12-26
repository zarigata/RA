// tests/long-horizon-entry-bounds.test.ts — W1-m hostile-bounds:
// long-horizon caps/checkpoint entry delegates. Inherited cap names
// must not bypass the unknown-cap refusal, invalid caps/totals must
// fail closed (never disable enforcement or mint remaining budget),
// error echoes are control-stripped + capped, and builders never
// emit a checkpoint parseCheckpoint would refuse. Valid input is
// byte-identical. Recorded/mocked only, no model calls.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentCheckpoint, checkCaps, hasCaps, parseCheckpoint, pipelineCheckpoint,
  readCheckpoint, remainingCaps, resolveCaps, writeCheckpoint,
} from "../src/long-horizon.ts";

const ESC = "\u001b";
const totals = { tokensIn: 600, tokensOut: 400, costUsd: 2, elapsedMs: 5000 };
const errOf = (f: () => unknown): string => {
  try { f(); } catch (e) { return e instanceof Error ? e.message : String(e); }
  throw new Error("expected a throw");
};

describe("resolveCaps entry bounds", () => {
  test("inherited names refuse by name, never pass as caps", () => {
    for (const bad of ['{"__proto__":5}', '{"constructor":5}', '{"toString":5}', '{"hasOwnProperty":5}']) {
      expect(errOf(() => resolveCaps(JSON.parse(bad)))).toMatch(/unknown cap/);
    }
    expect(resolveCaps({ maxTokens: 5 })).toEqual({ maxTokens: 5 });
  });

  test("echoes are stripped and capped; getter isolated; key flood refused", () => {
    const keyErr = errOf(() => resolveCaps({ [`${ESC}[31m${"K".repeat(50_000)}`]: 1 } as never));
    expect(keyErr).not.toContain(ESC);
    expect(keyErr.length).toBeLessThan(300);
    const valErr = errOf(() => resolveCaps({ maxTokens: `${ESC}${"V".repeat(50_000)}` } as never));
    expect(valErr).not.toContain(ESC);
    expect(valErr.length).toBeLessThan(300);
    const getter = Object.defineProperty({}, "maxTokens", { enumerable: true, get() { throw new Error("boom"); } });
    expect(errOf(() => resolveCaps(getter))).toMatch(/maxTokens is unreadable/);
    const flood: Record<string, number> = {};
    for (let i = 0; i < 100; i++) flood[`k${i}`] = i;
    expect(errOf(() => resolveCaps(flood))).toMatch(/16-key cap/);
  });
});

describe("checkCaps / remainingCaps / hasCaps fail closed", () => {
  test("invalid totals breach a set cap by name; no caps stays null", () => {
    const b = checkCaps({ maxTokens: 10 }, { tokensIn: Number.NaN, tokensOut: 0, costUsd: 0, elapsedMs: 0 })!;
    expect(b.kind).toBe("tokens");
    expect(b.message).toContain("invalid");
    expect(checkCaps({}, { tokensIn: Number.NaN, tokensOut: 0, costUsd: 0, elapsedMs: 0 })).toBeNull();
    expect(checkCaps(null as never, null as never)).toBeNull();
    expect(checkCaps({ maxCostUsd: 1 }, { ...totals, costUsd: "x" as never })!.kind).toBe("cost");
  });

  test("invalid cap fails closed to 0; valid breach message unchanged", () => {
    expect(checkCaps({ maxTokens: Number.NaN }, totals)!.cap).toBe(0);
    expect(checkCaps({ maxTokens: -5 }, totals)!.kind).toBe("tokens");
    const t = checkCaps({ maxTokens: 999 }, totals)!;
    expect(t.message).toContain("1000 tokens exceeds maxTokens 999");
    expect(t.message).toContain("tokens in 600 out 400");
    expect(checkCaps({ maxTokens: 1000 }, totals)).toBeNull();
  });

  test("remaining never mints: NaN cap, negative component, junk containers", () => {
    expect(remainingCaps({ maxTokens: Number.NaN }, totals)).toEqual({ maxTokens: 0 });
    expect(remainingCaps({ maxTokens: 100 }, { tokensIn: -1_000_000, tokensOut: 1_000_010, costUsd: 0, elapsedMs: 0 }))
      .toEqual({ maxTokens: 0 });
    expect(remainingCaps(null as never, totals)).toEqual({});
    expect(remainingCaps({ maxTokens: 2000 }, null as never)).toEqual({ maxTokens: 0 });
    expect(remainingCaps({ maxTokens: 2000, maxWallMs: 5000, maxCostUsd: 3 }, totals))
      .toEqual({ maxTokens: 1000, maxWallMs: 0, maxCostUsd: 1 });
  });

  test("hasCaps is own-property presence, junk-safe", () => {
    expect(hasCaps(null as never)).toBe(false);
    expect(hasCaps({})).toBe(false);
    expect(hasCaps({ maxTokens: Number.NaN })).toBe(true);
    expect(hasCaps(Object.create({ maxTokens: 5 }))).toBe(false);
  });
});

describe("checkpoint parse/build entry bounds", () => {
  const agent = (over: Record<string, unknown>) => JSON.stringify({
    version: 1, kind: "agent", role: "r", objective: "o", caps: {},
    totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 },
    continuations: 0, status: "done", updatedAt: "", ...over,
  });

  test("echoes capped; totals/continuations/stage names bounded", () => {
    const vErr = errOf(() => parseCheckpoint(agent({ version: `${ESC}${"V".repeat(50_000)}` })));
    expect(vErr).not.toContain(ESC);
    expect(vErr.length).toBeLessThan(300);
    expect(errOf(() => parseCheckpoint(null as never))).toMatch(/expected JSON text/);
    expect(errOf(() => parseCheckpoint(agent({ totals: { tokensIn: 1e308, tokensOut: 0, costUsd: 0, elapsedMs: 0 } }))))
      .toMatch(/totals\.tokensIn/);
    expect(errOf(() => parseCheckpoint(agent({ continuations: 1e18 })))).toMatch(/continuations/);
    const pipe = JSON.stringify({
      version: 1, kind: "pipeline", task: "t", stages: ["S".repeat(50_000)], completed: [],
      caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 }, status: "running", updatedAt: "",
    });
    expect(errOf(() => parseCheckpoint(pipe))).toMatch(/stages/);
    // legitimate overrun headroom still parses
    expect(parseCheckpoint(agent({ totals: { tokensIn: 2e12, tokensOut: 0, costUsd: 0, elapsedMs: 0 } })).kind).toBe("agent");
  });

  test("builders refuse unparseable state; valid round-trips byte-identical fields", () => {
    expect(errOf(() => agentCheckpoint({
      role: "r", objective: 5 as never, handoff: "h", caps: {}, totals, continuations: 0, status: "done",
    }))).toMatch(/objective must be a string/);
    expect(errOf(() => agentCheckpoint({
      role: "r", objective: "o", handoff: "h", caps: { maxTokens: -5 }, totals, continuations: 0, status: "done",
    }))).toMatch(/maxTokens/);
    expect(errOf(() => pipelineCheckpoint({
      task: "t", stages: Array(65).fill("s"), completed: [], caps: {}, totals, status: "running",
    }))).toMatch(/stages/);
    expect(errOf(() => pipelineCheckpoint({
      task: "t", stages: ["s"], completed: [null as never], caps: {}, totals, status: "running",
    }))).toMatch(/completed\[0\]\.stage/);
    const cp = agentCheckpoint({
      role: "thoth", objective: "obj", handoff: "hand", caps: { maxTokens: 100 },
      totals: { tokensIn: 1, tokensOut: 2, costUsd: 0.5, elapsedMs: 10 }, continuations: 1, status: "resumable",
    });
    expect(parseCheckpoint(JSON.stringify(cp))).toEqual(cp);
  });

  test("writeCheckpoint refuses unparseable/oversize, writes valid verbatim", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-lh-bounds-"));
    try {
      const p = join(dir, "cp.json");
      const bad = { version: 1, kind: "agent", role: "r", objective: "o", handoff: "", caps: { maxTokens: -5 }, totals, continuations: 0, status: "done", updatedAt: "" };
      expect(errOf(() => writeCheckpoint(p, bad as never))).toMatch(/maxTokens/);
      const circ: Record<string, unknown> = { version: 1 };
      circ.self = circ;
      expect(errOf(() => writeCheckpoint(p, circ as never))).toMatch(/not JSON-serializable/);
      const cp = agentCheckpoint({
        role: "thoth", objective: "obj", handoff: "hand", caps: { maxTokens: 100 },
        totals: { tokensIn: 1, tokensOut: 2, costUsd: 0.5, elapsedMs: 10 }, continuations: 1, status: "resumable",
      });
      writeCheckpoint(p, cp);
      expect(readFileSync(p, "utf-8")).toBe(JSON.stringify(cp, null, 2));
      expect(readCheckpoint(p)).toEqual(cp);
      const pathErr = errOf(() => readCheckpoint(`${ESC}${"P".repeat(50_000)}`));
      expect(pathErr).not.toContain(ESC);
      expect(pathErr.length).toBeLessThan(400);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // Regression pin (2026-12-26): Bun's indented JSON.stringify
  // stalls ~6 s before throwing on a cyclic graph, so the old
  // writeCheckpoint hung past the 5 s test timeout (solo repro
  // 16.7 s under load) instead of refusing by name. Compact-first
  // refuses in ms. The 2 s bound is ~3x under the old stall and
  // far above the fixed path's ms cost, so load alone cannot
  // trip it. Refusals must also leave any prior checkpoint intact.
  test("writeCheckpoint cyclic/BigInt/oversize refuse fast, prior file intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-lh-cyclic-"));
    try {
      const p = join(dir, "cp.json");
      const cp = agentCheckpoint({
        role: "thoth", objective: "obj", handoff: "hand", caps: { maxTokens: 100 },
        totals: { tokensIn: 1, tokensOut: 2, costUsd: 0.5, elapsedMs: 10 }, continuations: 1, status: "resumable",
      });
      writeCheckpoint(p, cp);
      const before = readFileSync(p, "utf-8");

      const circ: Record<string, unknown> = { version: 1, kind: "agent", caps: {} };
      (circ.caps as Record<string, unknown>).self = circ;
      let t = performance.now();
      expect(errOf(() => writeCheckpoint(p, circ as never))).toMatch(/not JSON-serializable/);
      expect(performance.now() - t).toBeLessThan(2_000);
      expect(readFileSync(p, "utf-8")).toBe(before);

      t = performance.now();
      expect(errOf(() => writeCheckpoint(p, { ...cp, continuations: 1n } as never)))
        .toMatch(/not JSON-serializable/);
      expect(performance.now() - t).toBeLessThan(2_000);
      expect(readFileSync(p, "utf-8")).toBe(before);

      const huge = { ...cp, handoff: "x".repeat(5 * 1024 * 1024) };
      expect(errOf(() => writeCheckpoint(p, huge as never))).toMatch(/exceeds 4194304 cap/);
      expect(readFileSync(p, "utf-8")).toBe(before);

      // toJSON/getters run once: a shape that would turn cyclic
      // on a second serialisation pass cannot smuggle past.
      let calls = 0;
      const flip = { toJSON() { calls++; return calls === 1 ? cp : circ; } };
      writeCheckpoint(p, flip as never);
      expect(calls).toBe(1);
      expect(readCheckpoint(p)).toEqual(cp);
      expect(existsSync(`${p}.tmp-${process.pid}`)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
