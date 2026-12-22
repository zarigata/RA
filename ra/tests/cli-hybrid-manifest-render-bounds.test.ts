import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { formatHybridSkippedCli, formatManifestDryRunCli } from "../src/cli-output.ts";

const H = "x".repeat(100_000);

describe("cli hybrid/manifest render bounds (W1-m)", () => {
  test("normal skipped + dry-run byte-identical", () => {
    expect(formatHybridSkippedCli([])).toBe("");
    expect(formatHybridSkippedCli([
      { runId: "hybrid-2", reason: "provider-dead: all 3 cells are provider errors" },
      { runId: "hybrid-1", reason: "partial: 1/4 eval cells checkpointed" },
    ])).toBe("\nskipped newer run hybrid-2: provider-dead: all 3 cells are provider errors (inspect with --run hybrid-2)\n\nskipped newer run hybrid-1: partial: 1/4 eval cells checkpointed (inspect with --run hybrid-1)");
    const result = { lane: "recorded", live: false, task: { taskId: "t1", format: "json", instruction: "do it" }, wouldRun: "ra run --task-file <task>", refusal: "live runs gated" };
    expect(formatManifestDryRunCli(result, "community manifest: feverbug 1.0")).toBe([
      "headless dry-run (lane recorded, live false): task t1 · format json · instruction 5 chars",
      "community manifest: feverbug 1.0",
      "would run: ra run --task-file <task>",
      "refusal: live runs gated",
    ].join("\n"));
    expect(formatManifestDryRunCli({ ...result, task: { taskId: null, format: "text", instruction: "" } }, "m"))
      .toContain("task (unnamed) · format text · instruction 0 chars");
  });

  test("hostile skipped rows capped at 100 with named truncation/omission", () => {
    const out = formatHybridSkippedCli(Array.from({ length: 1_000 }, () => ({ runId: H, reason: H })));
    expect(out.length).toBeLessThan(400_000);
    expect(out).toContain("runId truncated in bench hybrid summary render: 100000 chars exceeds the 512-char cap");
    expect(out).toContain("reason truncated in bench hybrid summary render: 100000 chars exceeds the 2048-char cap");
    expect(out).toContain("Showing 100 of 1000 skipped runs (900 more omitted in bench hybrid summary render: exceeds the 100-row cap).");
  });

  test("hostile dry-run fields capped, shapes render instead of throwing", () => {
    const out = formatManifestDryRunCli(
      { lane: H, live: true, task: { taskId: H, format: H, instruction: H }, wouldRun: H, refusal: H }, "m");
    expect(out.length).toBeLessThan(8_000);
    expect(out).toContain("taskId truncated in bench manifest dry-run render: 100000 chars exceeds the 512-char cap");
    expect(out).toContain("wouldRun truncated in bench manifest dry-run render: 100000 chars exceeds the 2048-char cap");
    expect(out).toContain("instruction 100000 chars");
    expect(() => formatHybridSkippedCli([null, 42, "x"] as any)).not.toThrow();
    expect(() => formatManifestDryRunCli(null, "m")).not.toThrow();
    expect(formatHybridSkippedCli("nope" as any)).toBe("");
  });

  test("cli.ts wiring: reason/skipped/dry-run renders go through bounds (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("formatHybridSkippedCli(selection.skipped)");
    expect(cli).toContain("formatManifestDryRunCli(result, manifestMod.formatManifestSummary(result.manifest))");
    expect(cli).not.toContain("skipped newer run ${s.runId}");
    expect(cli).not.toContain("non-measurement: ${reason}");
    expect(cli).not.toContain("non-measurement: ${ownReason}");
    expect(cli).not.toContain("would run: ${result.wouldRun}");
  });
});
