import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatHistory } from "../../anubis/src/history.ts";
import { formatLastRun, formatResultLine } from "../../anubis/src/last-run.ts";
import { formatAssignments, resolveAll } from "../../anubis/src/router.ts";
import { renderStageProgress } from "../../anubis/src/tui.ts";
import { runExperienceCommand } from "../src/experience-cli.ts";
import { formatProviderHealth } from "../src/provider-health.ts";
import { formatJournalRecord } from "../src/routing-journal.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
const run: never = {
  task: "fix bug", stages: ["thoth", "ptah"], models: ["m1"],
  filesWritten: ["/a/b.ts"], hosts: ["local"], intent: "code", cwd: "/w",
  at: 1767225600000, ms: 1500,
  timings: [{ stage: "thoth", model: "m1", host: "local", ms: 10 }],
} as never;
const hostileRun: never = {
  task: H, stages: Array(5_000).fill(H), models: Array(5_000).fill(H),
  filesWritten: Array(5_000).fill(H), hosts: Array(5_000).fill(H),
  intent: H, cwd: H, at: 1, ms: 1,
  timings: Array(5_000).fill({ stage: H, model: H, host: H, ms: 1 }),
} as never;

describe("cli again/history/result render bounds (W1-m residual)", () => {
  test("history/result already bounded (evidence), normal byte-identical", () => {
    expect(formatHistory([run])).toBe(
      "RA lane planner@local → big@?\nRA prefer small@local → big@cloud\n" +
      "1. 2026-01-01T00:00:00 1.5s [local] {code} thoth@local thoth→ptah → b.ts\n   fix bug",
    );
    expect(formatResultLine(run)).toBe(
      "RA RESULT status=unknown stages=thoth→ptah models=m1 files=/a/b.ts hosts=local ms=1500 intent=code cwd=/w stages_n=1",
    );
    const hist = formatHistory(Array(5_000).fill(hostileRun));
    expect(hist).not.toContain(H);
    expect(hist).toContain("+4900 more runs omitted in history render");
    expect(hist.length).toBeLessThan(3_000_000); // 100 runs x established per-run caps
    for (const out of [formatResultLine(hostileRun), formatLastRun(hostileRun)]) {
      expect(out).not.toContain(H);
      expect(out).toContain("omitted in last-run render");
      expect(out.length).toBeLessThan(500_000);
    }
    for (const bad of [null, "x", {}, { stages: "abc" }]) {
      expect(() => formatHistory(bad as never)).not.toThrow();
      expect(() => formatResultLine(bad as never)).not.toThrow();
    }
  });

  test("journal result-text: kind/level capped, hostile shapes render", () => {
    expect(formatJournalRecord({
      at: "2026-01-01", kind: "route", level: "thoth", model: "m1",
      taskSummary: "t", reason: "r",
    } as never)).toBe("[2026-01-01] route L3 thoth m1\n  task: t\n  why: r");
    const out = formatJournalRecord({ at: "t", kind: H, level: H, taskSummary: "a", reason: "b" } as never);
    expect(out.length).toBeLessThan(2_000);
    expect(out).toContain("kind truncated in journal render: 100000 chars");
    expect(out).toContain("level truncated in journal render: 100000 chars");
    for (const bad of [null, "x", {}, { escalation: { fingerprintHash: H, fingerprintCount: H, resolved: H }, memory: { applied: H } }]) {
      const rendered = formatJournalRecord(bad as never);
      expect(rendered).not.toContain(H);
      expect(rendered.length).toBeLessThan(5_000);
    }
  });

  test("provider-health (status/intelligence result-text): hostile rows bounded", () => {
    expect(formatProviderHealth([{
      provider: "p", model: "m", ok: true, ageMs: 60000, latencyMs: 12,
      source: "probe", stale: false,
    }] as never)).toBe(
      "provider health (latest probe per provider/model; stale = older than 24h):\n  p/m: OK · 1m ago · 12ms · via probe",
    );
    expect(formatProviderHealth([null, "x"] as never)).toContain("no probe records yet");
    const out = formatProviderHealth([{ provider: "p", ok: true, ageMs: H, latencyMs: H, source: "s" }] as never);
    expect(out).not.toContain(H);
    expect(out.length).toBeLessThan(1_000);
    expect(formatProviderHealth(null as never)).toContain("no probe records yet");
  });

  test("roles resolve + stage preview: hostile config bounded, truncation named", () => {
    expect(formatAssignments(resolveAll({ model: "big", agent: { thoth: { model: "small" } } } as never), {})).toContain("planner               small");
    for (const bad of [null, "x", {}, { model: 42, agent: "x" }, { model: H, agent: { thoth: { model: 42 } } }]) {
      const out = formatAssignments(resolveAll(bad as never), {});
      expect(out).not.toContain(H);
      expect(out.length).toBeLessThan(10_000);
    }
    const stage = renderStageProgress("thoth", "m", H, { env: {} });
    expect(stage).not.toContain(H);
    expect(stage).toContain("truncated");
    expect(renderStageProgress("thoth", "m", "plan", { env: {} })).toContain("plan");
    expect(renderStageProgress("thoth", "m", "plan", { env: {} })).not.toContain("truncated");
  });

  test("experience result-text: verified-solution truncation named, normal identical", () => {
    const rec = {
      id: "exp-1", memoryClass: "verified", problemCategory: "build", status: "active",
      description: "d", rootCause: "r", verifiedSolution: "s", confidence: 0.9,
      reinforcements: 1, evidenceRefs: ["t1"], provenance: { source: "run" },
      modelUsed: "m", timestamp: "2026-01-01", projectScope: "ra", reusability: "global",
    };
    const store = (r: unknown) => ({ list: () => [r], get: () => r, search: () => [] }) as never;
    expect(runExperienceCommand(["show", "exp-1"], { store: store(rec) }).text).toBe(
      "exp-1 [verified] build — active\n  d\n  root cause: r\n  verified solution: s\n" +
      "  confidence 0.90 · reinforced 1× · evidence: t1\n" +
      "  provenance: run · model m · 2026-01-01 · scope ra/global",
    );
    const hostile = runExperienceCommand(["show", "exp-1"], {
      store: store({ ...rec, verifiedSolution: H, reinforcements: H }),
    }).text;
    expect(hostile).not.toContain(H);
    expect(hostile).toContain("verified solution truncated in experience render: 100000 chars total");
    expect(hostile).toContain("reinforced unknown×");
  });

  test("spawned history/result/roles: hostile stores bounded, --json whole", () => {
    const h = mkdtempSync(join(tmpdir(), "ra-ahr-")); homes.push(h);
    mkdirSync(join(h, ".ra"), { recursive: true });
    const stored = { ...(run as object), task: H, intent: H, cwd: H };
    writeFileSync(join(h, ".ra", "last-run.json"), JSON.stringify(stored));
    writeFileSync(join(h, ".ra", "history.jsonl"), JSON.stringify(stored) + "\n");
    const env = { ...process.env, HOME: h };
    for (const cmd of [["history"], ["result"], ["roles"], ["last"]]) {
      const r = spawnSync("bun", [CLI, ...cmd], { encoding: "utf8", env, timeout: 30_000 });
      expect(r.stdout + r.stderr).not.toContain(H);
      expect((r.stdout + r.stderr).length).toBeLessThan(50_000);
    }
    const json = spawnSync("bun", [CLI, "history", "--json"], { encoding: "utf8", env, timeout: 30_000 });
    expect(json.stdout).toContain(H); // data whole
  }, 120_000);

  test("wiring: again task truncation named in cli.ts (negative control)", () => {
    const src = readFileSync(CLI, "utf8");
    expect(src).toContain("task truncated in again render");
    expect(src).not.toContain("task: ${last.task.slice(0, 120)}");
    expect(src).toContain('boundCliText(cwd, "cwd", "again", CLI_PROSE_MAX)');
  });
});
