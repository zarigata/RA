// router-scarab-core-bounds.test.ts — W1-m: routeWork/paceWave/
// scarab core null/hostile-shape bounds. Hostile shapes must never
// throw raw TypeError, never route unpaced, and never let a bogus
// work class spend the leverage lane. Normal decisions are pinned
// byte-identical. Recorded/local only — no model calls.

import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { LaneLedger, DEFAULT_LANE_WINDOWS } from "../src/usage-lanes.ts";
import { routeWork, paceWave, LanePacingError } from "../src/router-lanes.ts";
import { classifyDeterministic, recordScarabEvidence } from "../src/scarab.ts";

const T0 = Date.parse("2026-12-04T12:00:00Z");
const OPUS = "feverdream/claude-opus-5";
const FREE = "feverdream/minimax-m2.5";
const LOCAL = "ollama-lan/qwen3-coder:30b";
const N = null as never;

function ledger(): LaneLedger {
  return new LaneLedger(join(tmpTracker.dir("ra-router-bounds-"), "usage-lanes.json"), structuredClone(DEFAULT_LANE_WINDOWS), () => T0);
}
const hostileState = (patch: Record<string, unknown>) => ({
  state: (lane: string) => ({
    lane, capped: false, tokenCap: 10_000, remainingTokens: 10_000,
    fraction: 0, degradeAt: 0.8, resetInMs: 600_000,
    resetAt: new Date(T0 + 600_000).toISOString(), usedTokens: 0,
    queueResetThresholdMs: 900_000, ...patch,
  }),
});

describe("routeWork core bounds", () => {
  test("normal decisions unchanged (volume route, leverage deny-by-name)", () => {
    expect(routeWork({ workClass: "volume", candidates: [OPUS, FREE, LOCAL], ledger: ledger(), estTokens: 100, now: T0 }))
      .toEqual({ action: "route", model: FREE, lane: "volume", degraded: false, reason: `routed to volume lane (${FREE})` });
    const d = routeWork({ workClass: "volume", candidates: [OPUS], ledger: ledger(), now: T0 });
    expect(d.action).toBe("deny");
    if (d.action === "deny") expect(d.reason).toContain("never routes to the leverage lane");
  });

  test("null/empty/hostile input denies or defaults, never throws", () => {
    for (const input of [N, undefined as never, "x" as never, 42 as never, [] as never]) {
      const d = routeWork(input);
      expect(d.action).toBe("deny");
    }
    expect(routeWork({} as never).action).toBe("deny");
    expect(routeWork({ workClass: "volume", candidates: FREE, ledger: ledger(), now: T0 } as never).action).toBe("deny");
    const mixed = routeWork({ workClass: "volume", candidates: [N, 42, "", FREE], ledger: ledger(), now: T0 } as never);
    expect(mixed.action).toBe("route");
    if (mixed.action === "route") expect(mixed.model).toBe(FREE);
    // Huge candidate list is capped, first eligible still routes.
    const huge = routeWork({ workClass: "volume", candidates: Array(100_000).fill(FREE), ledger: ledger(), now: T0 });
    expect(huge.action).toBe("route");
  });

  test("bogus/case-variant work class is volume least-privilege, never leverage", () => {
    for (const workClass of ["bogus", "VOLUME", "LEVERAGE", "", N, 42]) {
      const d = routeWork({ workClass, candidates: [OPUS], ledger: ledger(), now: T0 } as never);
      expect(d.action).toBe("deny");
      if (d.action === "deny") expect(d.reason).toContain("never routes to the leverage lane");
      const d2 = routeWork({ workClass, candidates: [OPUS, FREE], ledger: ledger(), now: T0 } as never);
      expect(d2.action).toBe("route");
      if (d2.action === "route") expect(d2.model).toBe(FREE);
    }
  });

  test("unreadable ledger state denies by name, never routes unpaced", () => {
    const ledgers = [
      N, {}, { state: () => N }, { state: () => { throw new Error("boom"); } },
      hostileState({ capped: "no" }), hostileState({ tokenCap: NaN }),
      hostileState({ remainingTokens: NaN }), hostileState({ fraction: NaN }),
      hostileState({ resetInMs: 1e308, resetAt: N }), hostileState({ resetAt: "not-a-date" }),
      hostileState({ usedTokens: "x" }), hostileState({ remainingTokens: Infinity }),
    ];
    for (const l of ledgers) {
      const d = routeWork({ workClass: "volume", candidates: [FREE], ledger: l, now: T0 } as never);
      expect(d.action).toBe("deny");
      if (d.action === "deny") expect(d.reason).toContain("lane pacing unavailable");
    }
    // Uncapped shape (cap 0 + Infinity remaining) is legit and routes.
    const ok = routeWork({ workClass: "volume", candidates: [FREE], ledger: hostileState({ tokenCap: 0, remainingTokens: Infinity }), now: T0 } as never);
    expect(ok.action).toBe("route");
  });

  test("hostile now/estTokens sanitize; capped queue wait stays honest finite", () => {
    for (const now of [NaN, 1e308, -1, "x", N]) {
      expect(routeWork({ workClass: "volume", candidates: [FREE], ledger: ledger(), now } as never).action).toBe("route");
    }
    for (const estTokens of [NaN, -5, "999999999", N]) {
      expect(routeWork({ workClass: "volume", candidates: [FREE], ledger: ledger(), estTokens, now: T0 } as never).action).toBe("route");
    }
    const capped = routeWork({
      workClass: "volume", candidates: [FREE], now: T0,
      ledger: hostileState({ capped: true, remainingTokens: 0, fraction: 1, usedTokens: 10_000 }),
    } as never);
    expect(capped.action).toBe("queue");
    if (capped.action === "queue") {
      expect(capped.waitMs).toBe(600_000);
      expect(capped.waitUntil).toBe(new Date(T0 + 600_000).toISOString());
    }
  });
});

describe("paceWave core bounds", () => {
  test("normal start/wait/refuse unchanged; hostile shapes refuse by name", () => {
    expect(paceWave([{ lane: "volume", estTokens: 100 }], ledger(), T0).action).toBe("start");
    expect(paceWave([], ledger(), T0).action).toBe("start");
    for (const cells of [N, "x", 42, [N], [{ lane: "bogus", estTokens: 1 }], [{ lane: "volume", estTokens: NaN }],
      [{ lane: "volume", estTokens: -1 }], [{ lane: "volume", estTokens: "5" }], Array(10_001).fill({ lane: "volume", estTokens: 1 })]) {
      const d = paceWave(cells as never, ledger(), T0);
      expect(d.action).toBe("refuse");
    }
    for (const l of [N, {}, { state: () => N }, { state: () => { throw new Error("x"); } }, hostileState({ tokenCap: NaN })]) {
      const d = paceWave([{ lane: "volume", estTokens: 100 }], l as never, T0);
      expect(d.action).toBe("refuse");
      if (d.action === "refuse") expect(d.reason).toContain("lane pacing unavailable");
    }
    // Saturating sum: two huge estimates refuse over cap, never wrap/NaN.
    const big = paceWave([{ lane: "volume", estTokens: 1e308 }, { lane: "volume", estTokens: 1e308 }], ledger(), T0);
    expect(big.action).toBe("refuse");
    expect(paceWave([{ lane: "volume", estTokens: 100 }], ledger(), NaN).action).toBe("start");
  });

  test("LanePacingError hostile constructor shapes sanitize", () => {
    const e = new LanePacingError(N, 42 as never);
    expect(e.message).toBe("lane pacing refusal");
    expect(e.resetAt).toBeUndefined();
    expect(new LanePacingError("boom", new Date(T0).toISOString()).resetAt).toBe(new Date(T0).toISOString());
  });
});

describe("scarab core bounds", () => {
  test("classifyDeterministic normal pins + hostile shapes", () => {
    expect(classifyDeterministic("run the test suite").deterministic).toBe(true);
    expect(classifyDeterministic("fix the failing test and run the suite").deterministic).toBe(false);
    for (const task of [N, 42, {}, [], Symbol("x")]) {
      expect(classifyDeterministic(task as never)).toEqual({ deterministic: false, tools: [], signals: [] });
    }
    // Oversize never routes token-free; veto past the 8k pattern scan still vetoes.
    expect(classifyDeterministic("run the tests " + "x".repeat(1_000_001)).deterministic).toBe(false);
    expect(classifyDeterministic("run the tests " + "word ".repeat(3000) + " then fix it").deterministic).toBe(false);
    // Signal only past the scan window does not route token-free.
    expect(classifyDeterministic("word ".repeat(3000) + "run the tests").deterministic).toBe(false);
  });

  test("recordScarabEvidence hostile input/journal sanitize, never throws", () => {
    const seen: unknown[] = [];
    const journal = { append: (r: unknown) => { seen.push(r); return r; } };
    const ok = recordScarabEvidence({ taskSummary: "run tests", tools: ["test"], outcome: "test:pass" }, journal as never);
    expect(ok.kind).toBe("scarab");
    expect(ok.tools).toEqual(["test"]);
    expect(seen.length).toBe(1);
    for (const input of [N, {}, { taskSummary: 42, tools: "test", outcome: 42, reason: 42 }]) {
      const rec = recordScarabEvidence(input as never, journal as never);
      expect(rec.taskSummary).toBe("");
      expect(rec.tools).toEqual([]);
      expect(rec.reason).toContain("deterministic tool execution");
      expect(rec.outcome).toBeUndefined();
    }
    const mixed = recordScarabEvidence({ taskSummary: "x", tools: [N, 42, "grep", "y".repeat(100)] } as never, journal as never);
    expect(mixed.tools).toEqual(["grep"]);
    for (const j of [N, {}, { append: () => { throw new Error("disk"); } }, { append: () => N }]) {
      const rec = recordScarabEvidence({ taskSummary: "x", tools: ["test"] }, j as never);
      expect(rec.kind).toBe("scarab");
      expect(rec.tools).toEqual(["test"]);
    }
  });
});
