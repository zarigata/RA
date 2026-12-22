import { describe, expect, test } from "bun:test";
import { formatEconomyReport } from "../src/catalog-economy.ts";
import { formatDailyReport } from "../src/meta-watch/daily.ts";
import { formatCommandHelp, unknownCommandMessage } from "../src/cli-help.ts";

// W1-m residual: economy/daily/help renders echoed fields whole,
// rows uncapped, threw on null — 10K-char fields x 10K rows
// rendered economy 100,610,324 / daily 300,319,999 / help
// 300,120,066 chars on 0ceb89f; unknown-command echoed 10,042.

const big = "x".repeat(10_000);
const marked = `${"y".repeat(512)}… [board truncated in render: 10000 chars exceeds the 512-char cap]`;
const econRow = { scenario: "mcp-5", entries: 5, currentChars: 10, currentEstTokens: 3, legacyChars: 20, legacyEstTokens: 5, fullEchoChars: 30, fullEchoEstTokens: 8, legacyInvisible: 0, reachable: 5 };

describe("report render bounds (W1-m)", () => {
  test("normal economy/daily/help shapes kept, no markers", () => {
    const econ = formatEconomyReport({ evidence: "recorded", estimator: "chars/4", rows: [econRow], nativeHint: { chars: 100, estTokens: 25, budgetChars: 2100, withinBudget: true } } as never);
    expect(econ).toContain("Catalog economy proof — evidence: recorded (chars/4)");
    expect(econ).toContain("Native verb hint: 100 chars / ~25 est. tokens (budget 2100 chars, within: true)");
    expect(econ).toContain("mcp-5");
    expect(econ).not.toContain("truncated in render");

    const daily = formatDailyReport([
      { board: "tb", status: "completed", rows: 3, delta: 1, verdict: "above", runId: "r1", snapshotPath: "/tmp/s.json", error: null, result: null },
      { board: "pro", status: "failed", rows: 0, delta: null, verdict: null, runId: "r2", snapshotPath: null, error: "boom", result: null },
    ] as never);
    expect(daily).toBe("meta-watch tb: completed rows=3 delta=1 verdict=above run=r1 snapshot=/tmp/s.json\nmeta-watch pro: FAILED run=r2 error=boom");

    const help = formatCommandHelp({ name: "run", group: "Run", summary: "Run a task", usage: "ra run <task>", flags: [{ flag: "--model", description: "pick one" }], examples: ["ra run hi"], notes: "note" } as never);
    expect(help).toContain("ra run — Run a task");
    expect(help).toContain("  --model            pick one");
    expect(help).toContain("  ra run hi");
    expect(unknownCommandMessage("versoin")).toContain("Did you mean 'ra version'?");
  });

  test("hostile economy bounded, omission named", () => {
    const out = formatEconomyReport({ evidence: big, estimator: big, rows: Array(10_000).fill({ ...econRow, scenario: big }), nativeHint: { chars: big, estTokens: 1, budgetChars: 1, withinBudget: big } } as never);
    expect(out.length).toBeLessThan(200_000);
    expect(out).toContain("truncated in render: 10000 chars exceeds the 512-char cap");
    expect(out).toContain("9900 more row(s) omitted in render (100-row cap)");
  });

  test("hostile daily bounded, omission named, marked text kept", () => {
    const row = { board: big, status: "failed", rows: 0, delta: null, verdict: null, runId: big, snapshotPath: big, error: big, result: null };
    const out = formatDailyReport(Array(10_000).fill(row) as never);
    expect(out.length).toBeLessThan(500_000);
    expect(out).toContain("9900 more board result(s) omitted in render (100-row cap)");
    const kept = formatDailyReport([{ ...row, board: marked, runId: "r", error: "e" }] as never);
    expect(kept).toContain(marked);
    expect(kept).not.toContain("truncated in render: 5");
  });

  test("hostile help + unknown command bounded, omission named", () => {
    const out = formatCommandHelp({ name: big, group: big, summary: big, usage: big, flags: Array(10_000).fill({ flag: big, description: big }), examples: Array(10_000).fill(big), notes: big } as never);
    expect(out.length).toBeLessThan(700_000);
    expect(out).toContain("9900 more flag(s) omitted in render (100-row cap)");
    expect(out).toContain("9900 more example(s) omitted in render (100-row cap)");
    const unknown = unknownCommandMessage(big);
    expect(unknown.length).toBeLessThan(1_000);
    expect(unknown).toContain("truncated in render: 10000 chars exceeds the 512-char cap");
  });

  test("hostile shapes render instead of throwing", () => {
    expect(formatEconomyReport(null as never).length).toBeGreaterThan(0);
    expect(formatEconomyReport({ rows: [null, 7], nativeHint: null } as never)).toContain("Catalog economy proof");
    expect(formatDailyReport(null as never)).toBe("");
    expect(formatDailyReport([null, { status: "completed" }] as never)).toContain("meta-watch");
    expect(formatCommandHelp(null as never)).toContain("Global help: ra help");
    expect(formatCommandHelp({ flags: [null], examples: [null] } as never)).toContain("Flags:");
    expect(unknownCommandMessage(null as never)).toContain("unknown command ''");
  });
});
