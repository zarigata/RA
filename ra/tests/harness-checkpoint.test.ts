// tests/harness-checkpoint.test.ts — dated-checkpoint pinning +
// floating-alias swap warning (meta-watch 2026-12-16, ROADMAP 637).
// DeepSeek swapped the checkpoint behind stable `deepseek-flash`
// Dec 14 (1214, vendor numbers) with no id/price change. Pins:
// floating alias with live evidence warns by name; dated pin stays
// quiet; checkpoint moved vs evidence/served id is a finding;
// unknown checkpoint is named unknown, never invented; malformed
// tags refused/ignored; bench summaries stamp the tag only when
// reported/carried.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditHarness,
  collectLiveEvidence,
  formatAuditReport,
  type ProfileEvidence,
} from "../src/harness/audit.ts";
import {
  checkpointTagFromModelId,
  describeCheckpoint,
  formatProfile,
  isCheckpointTag,
  listHarnessProfiles,
  resolveHarness,
  validateProfile,
  type HarnessProfile,
} from "../src/harness/matrix.ts";
import { buildBenchSummary, type BenchRunMeta } from "../src/bench/run.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const NOW = new Date("2026-12-16T12:00:00Z");

function fixture(id: string, checkpoint?: HarnessProfile["checkpoint"], evalStatus: HarnessProfile["evalStatus"] = "live-eval"): HarnessProfile {
  const base = resolveHarness("claude-opus-5.5");
  const { checkpoint: _drop, ...rest } = base;
  return { ...rest, id, model: id, aliases: [id], evalStatus, ...(checkpoint ? { checkpoint } : {}) };
}

function ev(entries: [string, string, string?][]): Map<string, ProfileEvidence> {
  return new Map(entries.map(([profileId, latestLiveDate, checkpoint]) => [
    profileId,
    { profileId, latestLiveDate, runs: 1, ...(checkpoint ? { checkpoint } : {}) },
  ]));
}

describe("isCheckpointTag / checkpointTagFromModelId", () => {
  test("accepts MMDD, YYMM, YYYYMMDD, ISO; rejects malformed", () => {
    for (const ok of ["0731", "1214", "2508", "20261214", "2026-12-14"]) expect(isCheckpointTag(ok)).toBe(true);
    for (const bad of ["", "731", "07310", "9999", "2026-13-01", "2026-12-40", "abcd", "12-14", null, 731, undefined]) {
      expect(isCheckpointTag(bad)).toBe(false);
    }
  });

  test("extracts trailing dated suffix, strips provider prefix", () => {
    expect(checkpointTagFromModelId("deepseek-v4-flash-0731")).toBe("0731");
    expect(checkpointTagFromModelId("deepseek/deepseek-v4-flash-1214")).toBe("1214");
    expect(checkpointTagFromModelId("acme-2026-12-14")).toBe("2026-12-14");
    expect(checkpointTagFromModelId("deepseek-flash")).toBeNull();
    expect(checkpointTagFromModelId("gpt-6.3-astra")).toBeNull();
    expect(checkpointTagFromModelId("")).toBeNull();
    expect(checkpointTagFromModelId("x".repeat(5000))).toBeNull();
    // @ts-expect-error hostile non-string input
    expect(checkpointTagFromModelId(null)).toBeNull();
  });
});

describe("real matrix pins", () => {
  test("dated deepseek/codestral profiles pinned; undated flash floating; rest unknown", () => {
    const byId = new Map(listHarnessProfiles().map((p) => [p.id, p]));
    expect(byId.get("deepseek-v4-flash-0731")!.checkpoint).toEqual({ tag: "0731" });
    expect(byId.get("deepseek-v4.1-flash-1017")!.checkpoint).toEqual({ tag: "1017" });
    expect(byId.get("codestral-2508")!.checkpoint).toEqual({ tag: "2508" });
    const flash = byId.get("deepseek-v4-flash")!;
    expect(flash.checkpoint?.floating).toBe(true);
    expect(flash.checkpoint?.note).toContain("vendor");
    expect(describeCheckpoint(byId.get("claude-opus-5.5")!)).toBe("unknown");
    expect(formatProfile(flash)).toContain("checkpoint floating alias");
    expect(formatProfile(byId.get("deepseek-v4-flash-0731")!)).toContain("checkpoint pinned 0731");
  });

  test("every real profile validates (checkpoint rules included)", () => {
    for (const p of listHarnessProfiles()) expect(validateProfile(p)).toEqual([]);
  });

  test("validateProfile refuses malformed/conflicting/empty checkpoint", () => {
    expect(validateProfile(fixture("a-1", { tag: "soon" })).join(" ")).toContain("checkpoint.tag");
    expect(validateProfile(fixture("a-1", { tag: "0731", floating: true })).join(" ")).toContain("both floating and pinned");
    expect(validateProfile(fixture("a-1", {})).join(" ")).toContain("must pin a dated tag or mark");
    expect(validateProfile(fixture("a-1", { floating: true, note: "x".repeat(501) })).join(" ")).toContain("at most 500");
    expect(validateProfile(fixture("a-1", { tag: "0731" }))).toEqual([]);
  });
});

describe("auditHarness checkpoint checks", () => {
  test("floating alias with live evidence warns by name; dated pin quiet", () => {
    const profiles = [fixture("floaty-1", { floating: true, note: "swapped Dec 14" }), fixture("pinned-0731", { tag: "0731" })];
    const r = auditHarness({ profiles, evidence: ev([["floaty-1", "2026-12-15"], ["pinned-0731", "2026-12-15", "0731"]]), now: NOW });
    expect(r.findings.map((f) => [f.kind, f.subject])).toEqual([["floating-alias", "floaty-1"]]);
    expect(r.findings[0]!.detail).toContain("swapped Dec 14");
    expect(r.floatingAliases).toEqual(["floaty-1"]);
    expect(r.checkpointUnknown).toEqual([]);
    expect(r.ok).toBe(false);
  });

  test("floating without evidence is a named warning, not a finding", () => {
    const profiles = [fixture("floaty-1", { floating: true }, "smoke-passed")];
    const r = auditHarness({ profiles, evidence: new Map(), now: NOW });
    expect(r.ok).toBe(true);
    expect(r.floatingAliases).toEqual(["floaty-1"]);
    expect(formatAuditReport(r)).toContain("warning floating-alias floaty-1");
  });

  test("checkpoint moved vs latest live evidence stamp", () => {
    const profiles = [fixture("pinned-0731", { tag: "0731" })];
    const r = auditHarness({ profiles, evidence: ev([["pinned-0731", "2026-12-15", "1214"]]), now: NOW });
    expect(r.findings.map((f) => f.kind)).toEqual(["checkpoint-moved"]);
    expect(r.findings[0]!.detail).toContain("0731");
    expect(r.findings[0]!.detail).toContain("1214");
  });

  test("checkpoint moved vs served id carrying a different dated suffix", () => {
    const profiles = [fixture("acme-flash", { tag: "0731" })];
    profiles[0]!.aliases = ["acme-flash"];
    const r = auditHarness({
      profiles,
      evidence: ev([["acme-flash", "2026-12-15", "0731"]]),
      servedIds: ["acme-flash-1214"],
      now: NOW,
    });
    expect(r.findings.map((f) => f.kind)).toEqual(["checkpoint-moved"]);
    expect(r.findings[0]!.detail).toContain("acme-flash-1214");
  });

  test("served id with matching tag / no tag stays quiet", () => {
    const profiles = [fixture("acme-flash", { tag: "0731" })];
    for (const servedIds of [["acme-flash-0731"], ["acme-flash"]]) {
      const r = auditHarness({ profiles, evidence: ev([["acme-flash", "2026-12-15", "0731"]]), servedIds, now: NOW });
      expect(r.findings).toEqual([]);
      expect(r.ok).toBe(true);
    }
  });

  test("unknown checkpoint named unknown, not a finding, never invented", () => {
    const profiles = [fixture("mystery-1")];
    const r = auditHarness({ profiles, evidence: ev([["mystery-1", "2026-12-15"]]), now: NOW });
    expect(r.ok).toBe(true);
    expect(r.checkpointUnknown).toEqual(["mystery-1"]);
    const text = formatAuditReport(r);
    expect(text).toContain("checkpoint unknown for 1 audited profile(s): mystery-1");
    expect(text).toContain("not assumed pinned");
  });

  test("huge served list with malformed ids does not crash or invent tags", () => {
    const profiles = [fixture("acme-flash", { tag: "0731" })];
    const servedIds = ["acme-flash", ...Array.from({ length: 5000 }, (_, i) => `junk-${i}-${"x".repeat(300)}`)];
    const r = auditHarness({ profiles, evidence: ev([["acme-flash", "2026-12-15"]]), servedIds, now: NOW });
    expect(r.findings.some((f) => f.kind === "checkpoint-moved")).toBe(false);
  });
});

describe("collectLiveEvidence checkpoint stamps", () => {
  test("latest live stamp wins; newer unstamped supersedes; malformed ignored; recorded never evidence", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-ckpt-ev-"));
    try {
      const write = (name: string, body: unknown) => writeFileSync(join(dir, name), JSON.stringify(body));
      write("bench-a-summary.json", { live: true, date: "2026-12-10", checkpoint: "0731", scores: [{ profileId: "p-1" }] });
      write("bench-b-summary.json", { live: true, date: "2026-12-15", checkpoint: "1214", scores: [{ profileId: "p-1" }] });
      write("bench-c-summary.json", { live: true, date: "2026-12-15", checkpoint: "garbage!!", scores: [{ profileId: "p-2" }] });
      write("bench-d-summary.json", { live: false, date: "2026-12-16", checkpoint: "1214", scores: [{ profileId: "p-3" }] });
      write("bench-e-summary.json", { live: true, date: "2026-12-09", checkpoint: "0731", scores: [{ profileId: "p-4" }] });
      write("bench-f-summary.json", { live: true, date: "2026-12-16", scores: [{ profileId: "p-4" }] });
      const got = collectLiveEvidence(dir);
      expect(got.get("p-1")).toEqual({ profileId: "p-1", latestLiveDate: "2026-12-15", runs: 2, checkpoint: "1214" });
      expect(got.get("p-2")!.checkpoint).toBeUndefined();
      expect(got.has("p-3")).toBe(false);
      expect(got.get("p-4")!.checkpoint).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bench summary checkpoint stamp", () => {
  const meta = (over: Partial<BenchRunMeta>): BenchRunMeta => ({
    runId: "bench-test", suite: "tb", model: "deepseek-flash", profileIds: [], runs: 1,
    live: false, endpoint: "recorded", scaffoldVersion: "test", taskIds: [], suiteTaskIds: [],
    controls: [], startedAt: "2026-12-16T00:00:00Z", cwd: "/tmp", ...over,
  });

  test("provider-reported tag stamped; dated model id stamped; floating id absent=unknown", () => {
    expect(buildBenchSummary(meta({ checkpoint: "1214" }), []).checkpoint).toBe("1214");
    expect(buildBenchSummary(meta({ model: "deepseek/deepseek-v4-flash-0731" }), []).checkpoint).toBe("0731");
    expect(buildBenchSummary(meta({}), []).checkpoint).toBeUndefined();
    expect(buildBenchSummary(meta({ checkpoint: "not-a-date" }), []).checkpoint).toBeUndefined();
  });
});

describe("ra harness audit CLI (checkpoint)", () => {
  test("real registry: floating deepseek-v4-flash named as warning, exit 0 without evidence", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-ckpt-cli-"));
    try {
      mkdirSync(join(root, "benchmarks", "runs"), { recursive: true });
      const r = spawnSync("bun", [CLI, "harness", "audit", "--cwd", root], { encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("warning floating-alias deepseek-v4-flash");
      const j = spawnSync("bun", [CLI, "harness", "audit", "--cwd", root, "--json"], { encoding: "utf8" });
      const report = JSON.parse(j.stdout);
      expect(report.floatingAliases).toContain("deepseek-v4-flash");
      expect(Array.isArray(report.checkpointUnknown)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("harness show names checkpoint state", () => {
    const r = spawnSync("bun", [CLI, "harness", "show", "deepseek-v4-flash-0731"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("checkpoint pinned 0731");
  });
});
