import { describe, expect, test } from "bun:test";
import {
  formatTeam,
  boundMoaRenderText,
  boundMoaRenderLine,
  boundMoaProposals,
  MOA_RENDER_PROPOSAL_MAX_CHARS,
  MOA_RENDER_PROPOSALS_MAX_CHARS,
  MOA_RENDER_SYNTHESIS_MAX_CHARS,
  MOA_RENDER_ERROR_MAX_CHARS,
  MOA_RENDER_NOTES_MAX,
  type TeamResult,
} from "../src/team.ts";
import { formatLayered, type LayeredMoaResult } from "../src/moa/layers.ts";

// W1-m residual: formatTeam/formatLayered embedded model-supplied
// synthesis, no-synthesis proposal outputs, agreement notes and
// errors whole — 16 x 8Mi chars rendered 134M/151M chars on 1ab6b81.

const big = "x".repeat(8_388_608);

function team(over: Partial<TeamResult>): TeamResult {
  return {
    status: "partial", task: "t", results: [], synthesis: "",
    stats: { calls: 1, agents: 1 },
    ...over,
  } as unknown as TeamResult;
}

function layered(over: Record<string, unknown>): LayeredMoaResult {
  return {
    status: "partial", task: "t", layers: 1, models: ["m1"], critics: [],
    results: [], synthesis: "", agreement: { consensus: 0, notes: [] },
    estimatedCostUsd: 0, actualCostUsd: 0,
    usage: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0, byLane: { leverage: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 }, volume: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 }, local: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 } } },
    stats: { calls: 1, agents: 1 },
    ...over,
  } as unknown as LayeredMoaResult;
}

describe("MoA render bounds (W1-m)", () => {
  test("normal render byte-identical (no truncation markers)", () => {
    const out = formatTeam(team({
      status: "completed", synthesis: "final answer",
      results: [{ role: "thoth", model: "m1", output: "plan", status: "completed" }],
    } as Partial<TeamResult>), {});
    expect(out).toBe([
      "MOA completed · 1 model calls · 1 agents",
      "  ✓ planner [m1]",
      "final answer",
      "Proposals are read-only. Use /code to implement or /swarm for isolated coding tasks.",
    ].join("\n"));
  });

  test("at-cap synthesis and proposal pass through whole", () => {
    const synth = "s".repeat(MOA_RENDER_SYNTHESIS_MAX_CHARS);
    expect(boundMoaRenderText(synth, MOA_RENDER_SYNTHESIS_MAX_CHARS, "synthesis")).toBe(synth);
    const prop = "p".repeat(MOA_RENDER_PROPOSAL_MAX_CHARS);
    expect(boundMoaProposals([{ output: prop }], () => "## r")).toEqual([`## r\n${prop}`]);
    expect(boundMoaRenderLine("e".repeat(MOA_RENDER_ERROR_MAX_CHARS), MOA_RENDER_ERROR_MAX_CHARS, "error"))
      .toBe("e".repeat(MOA_RENDER_ERROR_MAX_CHARS));
  });

  test("16 huge proposals, no synthesis: bounded, every header kept, omission named", () => {
    const results = Array.from({ length: 16 }, (_, i) => ({
      role: `r${i}`, model: "m", output: big, status: "completed" as const,
    }));
    const out = formatTeam(team({ results } as Partial<TeamResult>), { RA_EGYPTIAN: "1" });
    expect(out.length).toBeLessThan(MOA_RENDER_PROPOSALS_MAX_CHARS + 4_096);
    for (let i = 0; i < 16; i++) expect(out).toContain(`## r${i}`);
    expect(out).toContain("output truncated: 8388608 chars exceeds the 32768-char per-proposal render cap");
    expect(out).toContain("output omitted: 8388608 chars exceeds the 131072-char proposals render budget");
  });

  test("budget-boundary proposal truncates against total, not per-proposal cap", () => {
    // 3 full-cap proposals consume 98,304; the 4th gets 32,768
    // remaining exactly = per-proposal cap; a 5th small one omits.
    const mk = (n: number) => ({ output: "y".repeat(n) });
    const parts = boundMoaProposals(
      [mk(32_768), mk(32_768), mk(32_768), mk(40_000), mk(10)],
      (r) => `## ${r.output.length}`,
    );
    expect(parts[3]).toContain("output truncated: 40000 chars exceeds the 32768-char per-proposal render cap");
    expect(parts[4]).toContain("output omitted: 10 chars exceeds the 131072-char proposals render budget");
    // Partial remaining: 100k first (capped 32,768), then budget math.
    const parts2 = boundMoaProposals([mk(32_768), mk(32_768), mk(32_768), mk(32_768), mk(5_000)], () => "## r");
    expect(parts2[4]).toContain("output omitted: 5000 chars");
  });

  test("huge synthesis + huge errors bounded with named truncation", () => {
    const out = formatTeam(team({
      status: "completed", synthesis: big, error: big,
      results: [{ role: "thoth", model: "m1", output: "", status: "failed", error: big }],
    } as Partial<TeamResult>), {});
    expect(out.length).toBeLessThan(MOA_RENDER_SYNTHESIS_MAX_CHARS + 8_192);
    expect(out).toContain("synthesis truncated: 8388608 chars exceeds the 131072-char render cap");
    expect(out).toContain("error truncated: 8388608 chars exceeds the 2048-char render cap");
  });

  test("formatLayered: huge proposals, notes and error bounded; note overflow named", () => {
    const results = Array.from({ length: 16 }, (_, i) => ({
      role: `r${i}`, model: "m", output: big, status: "completed",
      layer: 1, ms: 1, tokensIn: 0, tokensOut: 0, estimated: false, estCostUsd: 0,
    }));
    const notes = Array.from({ length: MOA_RENDER_NOTES_MAX + 5 }, () => big);
    const out = formatLayered(layered({ results, agreement: { consensus: 0, notes }, error: big }), { RA_EGYPTIAN: "1" });
    expect(out.length).toBeLessThan(MOA_RENDER_PROPOSALS_MAX_CHARS + MOA_RENDER_NOTES_MAX * 2_200 + 8_192);
    expect(out).toContain("5 more disagreement notes omitted");
    expect(out).toContain("note truncated: 8388608 chars exceeds the 2048-char render cap");
    expect(out).toContain("output omitted: 8388608 chars");
    expect(out).toContain("error truncated: 8388608 chars");
  });

  test("empty synthesis and empty outputs unchanged", () => {
    const out = formatTeam(team({
      results: [{ role: "thoth", model: "m1", output: "", status: "completed" }],
    } as Partial<TeamResult>), {});
    expect(out).toContain("No synthesis available. Successful proposals are retained below.");
    expect(out).toContain("## planner\n");
    expect(out).not.toContain("truncated");
    expect(out).not.toContain("omitted");
  });

  test("formatLayered card error: 140 cap kept, truncation named (was silent slice)", () => {
    const results = [{
      role: "r0", model: "m", output: "", status: "failed", layer: 1, ms: 1,
      tokensIn: 0, tokensOut: 0, estimated: false, estCostUsd: 0, error: "e".repeat(500),
    }];
    const out = formatLayered(layered({ results }), { RA_EGYPTIAN: "1" });
    expect(out).toContain(`: ${"e".repeat(140)}… [card error truncated: 500 chars exceeds the 140-char render cap]`);
    const short = formatLayered(layered({ results: [{ ...results[0], error: "boom" }] }), { RA_EGYPTIAN: "1" });
    expect(short).toContain(": boom");
    expect(short).not.toContain("card error truncated");
  });
});
