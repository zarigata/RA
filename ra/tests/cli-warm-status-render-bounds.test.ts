import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport, formatReport } from "../../anubis/src/cost.ts";
import { keepAliveMs, warmOllama } from "../../anubis/src/ollama.ts";
import { formatRaStatus } from "../../anubis/src/ra-status.ts";
import { profileSummary, resolveRunHarness } from "../src/harness/wiring.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });

describe("cli warm/status delegate render bounds (W1-m residual)", () => {
  test("status delegates already bounded (evidence), normal byte-identical", () => {
    const status = formatRaStatus({
      cwd: "/w", profile: "default", model: "m1", small: "s1", last: null,
      usage: "No usage recorded.",
    });
    expect(status).toContain("cwd: /w\nprofile: default\nmodel: m1\nsmall: s1");
    expect(status).toContain("No usage recorded.");
    const hostile = formatRaStatus({
      cwd: H, profile: H, model: H, small: H,
      last: { intent: H, ms: 1500, timings: [{ stage: "a" }] } as never,
      usage: "u".repeat(300_000),
    });
    expect(hostile).not.toContain(H);
    expect(hostile.length).toBeLessThan(70_000); // usage delegate cap 65,536 named
    expect(hostile).toContain("[truncated in render: 300000 chars total]");
    expect(() => formatRaStatus(null as never)).not.toThrow();
    const report = formatReport([{ model: H, inputTokens: H, outputTokens: NaN, cost: "9" }] as never, 0);
    expect(report).not.toContain(H);
    expect(report.length).toBeLessThan(2_000);
  });

  test("buildReport: hostile ledger shapes normalized, normal identical", () => {
    expect(buildReport({ m1: { model: "m1", inputTokens: 1_000_000, outputTokens: 0 } }))
      .toEqual([{ model: "m1", inputTokens: 1_000_000, outputTokens: 0, cost: buildReport({ m1: { model: "m1", inputTokens: 1_000_000, outputTokens: 0 } })[0].cost }]);
    for (const bad of [null, undefined, "x", 42, []]) {
      expect(buildReport(bad as never)).toEqual([]);
    }
    const rows = buildReport({
      a: null, b: "x",
      c: { inputTokens: H, outputTokens: NaN, profile: 42 },
      d: { inputTokens: -5, outputTokens: Infinity, profile: "p1" },
    } as never);
    expect(rows.map((r) => [r.inputTokens, r.outputTokens, r.cost])).toEqual([
      [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0],
    ]);
    expect(rows[3].profile).toBe("p1");
    expect(JSON.stringify(rows)).not.toContain(H);
  });

  test("profileSummary: candidate/reason capped named, hostile shapes render", () => {
    const normal = profileSummary(resolveRunHarness("qwen3.8:latest"));
    expect(normal.profileId).toBe("generic");
    expect(normal.candidateId).not.toContain("truncated");
    expect(normal.selectionReason).not.toContain("truncated");
    expect(normal.contextBudget).toBeGreaterThan(0);
    const hostile = profileSummary(resolveRunHarness(H));
    expect(hostile.candidateId).toContain("[truncated: 100000 chars exceeds the 512-char cap]"); // upstream boundProfileId names it within the cap; render preserves
    expect(hostile.selectionReason).toContain("[truncated: 100000 chars exceeds the 512-char cap]"); // selector bounds the reason before render (0716Z)
    expect(JSON.stringify(hostile).length).toBeLessThan(4_000);
    for (const bad of [null, "x", {}, { profile: null, selection: null }, { profile: { toolCall: null, contextBudget: H } }]) {
      const s = profileSummary(bad as never);
      expect(JSON.stringify(s)).not.toContain(H);
      expect(s.contextBudget).toBe(0);
    }
  });

  test("warm delegates: keepAlive hostile reads unset, normal identical", () => {
    expect(keepAliveMs("30m")).toBe(1_800_000);
    expect(keepAliveMs("1h")).toBe(3_600_000);
    expect(keepAliveMs("600s")).toBe(600_000);
    expect(keepAliveMs("500ms")).toBe(500);
    expect(keepAliveMs(undefined)).toBeUndefined();
    expect(keepAliveMs("bogus")).toBeUndefined();
    for (const bad of [123, null, {}, [], "9".repeat(100_000) + "h", H]) {
      expect(keepAliveMs(bad as never)).toBeUndefined();
    }
  });

  test("warmOllama: hostile model/env named refusal, never raw TypeError", async () => {
    await expect(warmOllama({} as never, 123 as never)).rejects.toThrow(
      "warm: model must be a string (check small_model / --model)",
    );
    // Hostile env shape + unreachable host: bounded named provider error.
    const err = await warmOllama(null as never, H, H as never).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(H);
    expect((err as Error).message.length).toBeLessThan(2_000);
  }, 60_000);

  test("spawned status/warm: hostile config bounded, --json data whole", () => {
    const h = mkdtempSync(join(tmpdir(), "ra-ws-")); homes.push(h);
    mkdirSync(join(h, ".ra"), { recursive: true });
    writeFileSync(join(h, "ra.json"), JSON.stringify({ model: H, small_model: H, profile: H }));
    writeFileSync(join(h, ".ra", "last-run.json"), JSON.stringify({ task: H, intent: H, cwd: H, at: 1, ms: 1 }));
    const env = { ...process.env, HOME: h, RA_CONFIG: join(h, "ra.json"), RA_HOME: join(h, ".ra"), OLLAMA_LAN_URL: "http://127.0.0.1:9" };
    const status = spawnSync("bun", [CLI, "status"], { encoding: "utf8", env, cwd: h, timeout: 30_000 });
    expect(status.stdout + status.stderr).not.toContain(H);
    expect((status.stdout + status.stderr).length).toBeLessThan(80_000);
    expect(status.stdout).toContain("truncated");
    const warm = spawnSync("bun", [CLI, "warm", "--model", H], { encoding: "utf8", env, cwd: h, timeout: 60_000 });
    expect(warm.stdout + warm.stderr).not.toContain(H);
    expect((warm.stdout + warm.stderr).length).toBeLessThan(10_000);
    const json = spawnSync("bun", [CLI, "status", "--json"], { encoding: "utf8", env, cwd: h, timeout: 30_000 });
    expect(json.stdout).toContain(H); // data whole; harness summary capped inside
    const parsed = JSON.parse(json.stdout);
    expect(JSON.stringify(parsed.harness).length).toBeLessThan(10_000);
  }, 180_000);

  test("wiring: delegate caps present (negative control)", () => {
    const wiring = readFileSync(join(import.meta.dir, "..", "src", "harness", "wiring.ts"), "utf8");
    expect(wiring).toContain("truncated in status render");
    expect(wiring).not.toContain("candidateId: r.selection.candidateId");
    const cost = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "cost.ts"), "utf8");
    expect(cost).not.toContain("Object.entries(usage).map(([model, u])");
    const ollama = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "ollama.ts"), "utf8");
    expect(ollama).toContain("warm: model must be a string");
    expect(ollama).not.toContain("if (!keepAlive) return undefined;\n  const m = keepAlive.trim()");
  });
});
