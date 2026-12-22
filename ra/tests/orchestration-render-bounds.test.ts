import { describe, expect, test } from "bun:test";
import { formatSwarm } from "../src/swarm.ts";
import { formatLayered } from "../src/moa/layers.ts";
import { formatTeam } from "../src/team.ts";

// W1-m residual: swarm/MoA orchestration renders echoed header/card
// fields whole, rows uncapped, threw on null — 10K-char fields x
// 10K rows rendered swarm 600,510,118 / layered 402,480,322 /
// team 221,240,119 chars on 2df2c54.

const big = "x".repeat(10_000);
const marked = `${"y".repeat(512)}… [model truncated: 10000 chars exceeds the 512-char render cap]`;
const lane = { tokensIn: 1, tokensOut: 2, estimatedTokensIn: 3, estimatedTokensOut: 4 };
const layeredBase = {
  status: "completed", task: "t", layers: 2, models: ["m1", "m2"], critics: ["maat"],
  results: [{ status: "completed", layer: 1, role: "thoth", model: "m1", ms: 1500, tokensIn: 10, tokensOut: 5, estimated: false, estCostUsd: 0.01, output: "o" }],
  synthesis: "final", agreement: { consensus: 0.5, notes: ["n1"] },
  estimatedCostUsd: 0.02, actualCostUsd: 0.01,
  usage: { tokensIn: 10, tokensOut: 5, estimatedTokensIn: 0, estimatedTokensOut: 0, byLane: { leverage: lane, volume: lane, local: lane } },
  stats: { calls: 3 }, boardPath: "/tmp/board",
};

describe("orchestration render bounds (W1-m)", () => {
  test("normal swarm/layered/team shapes kept, no markers", () => {
    const swarm = formatSwarm({
      id: "sw1", status: "ready", concurrency: 2,
      results: [{ status: "ready", taskId: "t1", model: "m1", branch: "b1", worktree: "/tmp/w", error: "e1" }],
    } as never);
    expect(swarm).toContain("swarm sw1 · ready · concurrency 2");
    expect(swarm).toContain("  ready: t1 [m1]\n    branch: b1\n    worktree: /tmp/w\n    error: e1");
    expect(swarm).toContain("ra swarm apply sw1");

    const layered = formatLayered(layeredBase as never, {});
    expect(layered).toContain("MOA completed · 2 layers · 1 runs · 3 model calls");
    expect(layered).toContain("  models: m1, m2 · critics: reviewer");
    expect(layered).toContain("  ✓ L1 planner [m1] 1.5s · 15 tok · ~$0.0100");
    expect(layered).toContain("board: /tmp/board (/board · ra team status)");

    const team = formatTeam({
      status: "completed", task: "t", synthesis: "final", stats: { calls: 1, agents: 1 },
      results: [{ role: "thoth", model: "m1", output: "o", status: "completed" }],
    } as never, {});
    expect(team).toContain("  ✓ planner [m1]");
    for (const out of [swarm, layered, team]) expect(out).not.toContain("truncated");
  });

  test("hostile swarm bounded, omission named", () => {
    const out = formatSwarm({
      id: big, status: big, concurrency: 1, error: big,
      results: Array.from({ length: 10_000 }, () => ({ status: big, taskId: big, model: big, branch: big, worktree: big, error: big })),
    } as never);
    expect(out.length).toBeLessThan(600_000);
    expect(out).toContain("truncated in render");
    expect(out).toContain("9900 more result(s) omitted in render (100-row cap)");
  });

  test("hostile layered bounded, list/row omission named, marked text un-re-truncated", () => {
    const out = formatLayered({
      ...layeredBase, status: big, models: [marked, ...Array(9_999).fill(big)], critics: Array(10_000).fill(big),
      results: Array.from({ length: 10_000 }, () => ({ status: "completed", layer: 1, role: big, model: big, ms: 1, tokensIn: 1, tokensOut: 1, estimated: false, estCostUsd: 0, error: big, output: big })),
      synthesis: "ok", boardPath: big,
    } as never, {});
    expect(out.length).toBeLessThan(400_000);
    expect(out).toContain("9900 more model(s) omitted in render (100-item cap)");
    expect(out).toContain("9900 more critic(s) omitted in render (100-item cap)");
    expect(out).toContain("9900 more result(s) omitted in render (100-row cap)");
    expect(out).toContain(marked);
    expect(out).not.toContain("512-char render cap]… [model truncated");
  });

  test("hostile team bounded, omission named; no-synthesis proposals row-capped", () => {
    const out = formatTeam({
      status: big, task: "t", synthesis: "ok", stats: { calls: 1, agents: 1 },
      results: Array.from({ length: 10_000 }, () => ({ status: "completed", role: big, model: big, error: big, output: big })),
    } as never, {});
    expect(out.length).toBeLessThan(400_000);
    expect(out).toContain("9900 more result(s) omitted in render (100-row cap)");

    const noSynth = formatTeam({
      status: "partial", task: "t", synthesis: "", stats: { calls: 1, agents: 1 },
      results: Array.from({ length: 10_000 }, () => ({ status: "completed", role: big, model: "m", output: big })),
    } as never, {});
    expect(noSynth.length).toBeLessThan(400_000);
    expect(noSynth).toContain("more proposal(s) omitted in render (100-row cap)");
  });

  test("hostile null/garbage shapes render instead of throwing", () => {
    expect(formatSwarm(null as never)).toContain("swarm");
    expect(formatSwarm({ results: [null, { status: 1 }] } as never)).toContain("branch:");
    expect(formatLayered(null as never, {})).toContain("MOA");
    expect(formatLayered({ results: [null], models: "nope", agreement: null, usage: null } as never, {})).toContain("models:");
    expect(formatTeam(null as never, {})).toContain("MOA");
    expect(formatTeam({ results: [null] } as never, {})).toContain("No synthesis available");
  });
});
