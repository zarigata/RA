// tests/harness-audit.test.ts — profile-staleness audit (meta-watch
// 2026-12-10, shipped 2026-12-11). Pins: a fixture gateway serving a
// bumped id names the stale profile (superseded-id) while the current
// profile stays silent; stale evidence by age; retirement (not-served);
// unmapped served ids; evidence collection from live summaries only;
// CLI exit codes (1 on findings, 0 clean, 2 usage).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIT_SERVED_MAX,
  AuditError,
  auditHarness,
  collectLiveEvidence,
  stemVersion,
  type ProfileEvidence,
} from "../src/harness/audit.ts";
import { resolveHarness, type HarnessProfile } from "../src/harness/matrix.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const NOW = new Date("2026-12-11T12:00:00Z");

function fixtureProfile(id: string, evalStatus: HarnessProfile["evalStatus"] = "live-eval"): HarnessProfile {
  const base = resolveHarness("claude-opus-5.5");
  return { ...base, id, model: id, aliases: [id], evalStatus };
}

function evidence(entries: [string, string][]): Map<string, ProfileEvidence> {
  return new Map(entries.map(([profileId, latestLiveDate]) => [profileId, { profileId, latestLiveDate, runs: 2 }]));
}

describe("stemVersion", () => {
  test("splits stem and dotted version", () => {
    expect(stemVersion("gpt-5.5")).toEqual({ stem: "gpt-", version: [5, 5] });
    expect(stemVersion("kimi-k3.1-pro")).toEqual({ stem: "kimi-k", version: [3, 1] });
    expect(stemVersion("generic")).toBeNull();
  });
});

describe("auditHarness served-id checks", () => {
  const profiles = [fixtureProfile("acme-1.0"), fixtureProfile("acme-2.0"), fixtureProfile("beta-3")];
  const ev = evidence([
    ["acme-1.0", "2026-12-10"],
    ["acme-2.0", "2026-12-10"],
    ["beta-3", "2026-12-10"],
  ]);

  test("bumped served id names the stale profile; current profile silent", () => {
    const r = auditHarness({ profiles, evidence: ev, servedIds: ["acme-2.0", "beta-3"], now: NOW });
    const superseded = r.findings.filter((f) => f.kind === "superseded-id");
    expect(superseded.map((f) => f.subject)).toEqual(["acme-1.0"]);
    expect(superseded[0]!.detail).toContain("acme-2.0");
    expect(r.findings.some((f) => f.subject === "acme-2.0")).toBe(false);
    expect(r.findings.some((f) => f.subject === "beta-3")).toBe(false);
    expect(r.ok).toBe(false);
  });

  test("retired id (no served sibling) is not-served, not superseded", () => {
    const r = auditHarness({ profiles, evidence: ev, servedIds: ["acme-2.0"], now: NOW });
    const beta = r.findings.find((f) => f.subject === "beta-3");
    expect(beta?.kind).toBe("not-served");
  });

  test("served id with no profile is unmapped-served by name", () => {
    const r = auditHarness({ profiles, evidence: ev, servedIds: ["acme-2.0", "beta-3", "zeta-9"], now: NOW });
    const unmapped = r.findings.filter((f) => f.kind === "unmapped-served");
    expect(unmapped.map((f) => f.subject)).toEqual(["zeta-9"]);
  });

  test("all fresh + served = clean", () => {
    const r = auditHarness({
      profiles: [fixtureProfile("acme-2.0")],
      evidence: evidence([["acme-2.0", "2026-12-10"]]),
      servedIds: ["acme-2.0"],
      now: NOW,
    });
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });
});

describe("auditHarness evidence checks", () => {
  test("evidence older than the cap is stale-evidence with age named", () => {
    const r = auditHarness({
      profiles: [fixtureProfile("acme-2.0")],
      evidence: evidence([["acme-2.0", "2026-11-20"]]),
      now: NOW,
    });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.kind).toBe("stale-evidence");
    expect(r.findings[0]!.detail).toContain("21d old");
    expect(r.servedChecked).toBeNull();
  });

  test("live-eval claim without a live summary is evidence-missing", () => {
    const r = auditHarness({ profiles: [fixtureProfile("acme-2.0")], evidence: new Map(), now: NOW });
    expect(r.findings.map((f) => f.kind)).toEqual(["evidence-missing"]);
  });

  test("smoke-passed profiles without evidence are out of scope (no noise)", () => {
    const r = auditHarness({
      profiles: [fixtureProfile("acme-2.0", "smoke-passed")],
      evidence: new Map(),
      servedIds: [],
      now: NOW,
    });
    expect(r.auditedProfiles).toBe(0);
    expect(r.ok).toBe(true);
  });

  test("max-age-days override widens the cap", () => {
    const r = auditHarness({
      profiles: [fixtureProfile("acme-2.0")],
      evidence: evidence([["acme-2.0", "2026-11-20"]]),
      now: NOW,
      maxAgeDays: 30,
    });
    expect(r.ok).toBe(true);
  });
});

describe("collectLiveEvidence", () => {
  test("live summaries only; generic skipped; latest date wins", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-audit-"));
    try {
      const write = (name: string, body: unknown) => writeFileSync(join(dir, name), JSON.stringify(body));
      write("bench-a-summary.json", { live: true, date: "2026-12-01", scores: [{ profileId: "acme-2.0" }, { profileId: "generic" }] });
      write("bench-b-summary.json", { live: true, date: "2026-12-09", scores: [{ profileId: "acme-2.0" }] });
      write("bench-c-summary.json", { live: false, date: "2026-12-10", scores: [{ profileId: "acme-2.0" }, { profileId: "recorded-only" }] });
      writeFileSync(join(dir, "bench-d-summary.json"), "{not json");
      const ev = collectLiveEvidence(dir);
      expect(ev.get("acme-2.0")).toEqual({ profileId: "acme-2.0", latestLiveDate: "2026-12-09", runs: 2 });
      expect(ev.has("generic")).toBe(false);
      expect(ev.has("recorded-only")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing runs dir yields empty evidence, not a crash", () => {
    expect(collectLiveEvidence(join(tmpdir(), "ra-audit-absent-xyz")).size).toBe(0);
  });
});

describe("ra harness audit CLI", () => {
  function fixtureRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "ra-audit-cli-"));
    const runs = join(root, "benchmarks", "runs");
    mkdirSync(runs, { recursive: true });
    // Evidence for a real registry profile, dated today (fresh).
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync(
      join(runs, "bench-x-summary.json"),
      JSON.stringify({ live: true, date: today, scores: [{ profileId: "claude-opus-5.5" }] }),
    );
    writeFileSync(join(root, "served.json"), JSON.stringify(["claude-opus-5.5"]));
    return root;
  }

  test("clean fixture exits 0; unmapped served id exits 1 naming it", () => {
    const root = fixtureRoot();
    try {
      const clean = spawnSync("bun", [CLI, "harness", "audit", "--cwd", root, "--served-file", join(root, "served.json")], { encoding: "utf8" });
      expect(clean.status).toBe(0);
      expect(clean.stdout).toContain("clean");

      writeFileSync(join(root, "served.json"), JSON.stringify(["claude-opus-5.5", "zeta-9"]));
      const dirty = spawnSync("bun", [CLI, "harness", "audit", "--cwd", root, "--served-file", join(root, "served.json"), "--json"], { encoding: "utf8" });
      expect(dirty.status).toBe(1);
      const report = JSON.parse(dirty.stdout);
      expect(report.ok).toBe(false);
      expect(report.findings.some((f: { kind: string; subject: string }) => f.kind === "unmapped-served" && f.subject === "zeta-9")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("bad max-age-days is a usage error (exit 2)", () => {
    const r = spawnSync("bun", [CLI, "harness", "audit", "--max-age-days", "soon"], { encoding: "utf8" });
    expect(r.status).toBe(2);
  });
});

describe("auditHarness entry bounds (W1-m 2026-12-25)", () => {
  const profiles = [fixtureProfile("acme-2.0")];
  const stale = evidence([["acme-2.0", "2026-11-20"]]);

  test("NaN/Infinity/negative maxAgeDays never read stale evidence clean", () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      const r = auditHarness({ profiles, evidence: stale, now: NOW, maxAgeDays: v });
      expect(r.maxAgeDays).toBe(14);
      expect(r.findings.map((f) => f.kind)).toEqual(["stale-evidence"]);
    }
    const neg = auditHarness({ profiles, evidence: stale, now: NOW, maxAgeDays: -5 });
    expect(neg.maxAgeDays).toBe(0);
    expect(neg.ok).toBe(false);
  });

  test("invalid now refuses by name instead of NaN-silence", () => {
    expect(() => auditHarness({ profiles, evidence: stale, now: new Date(NaN) })).toThrow(AuditError);
    expect(() => auditHarness({ profiles, evidence: stale, now: "soon" as never })).toThrow(/not a valid date/);
  });

  test("unreadable evidence date is named stale, never silently fresh", () => {
    const ev = new Map([["acme-2.0", { profileId: "acme-2.0", latestLiveDate: "not-a-date", runs: 1 }]]);
    const r = auditHarness({ profiles, evidence: ev, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.findings[0]!.kind).toBe("stale-evidence");
    expect(r.findings[0]!.detail).toContain("not a real calendar date");
  });

  test("collectLiveEvidence ignores summaries with unreadable dates", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-audit-baddate-"));
    try {
      writeFileSync(join(dir, "bench-a-summary.json"), JSON.stringify({ live: true, date: "2026-13-40", scores: [{ profileId: "acme-2.0" }] }));
      writeFileSync(join(dir, "bench-b-summary.json"), JSON.stringify({ live: true, date: "2026-12-09", scores: [{ profileId: "acme-2.0" }] }));
      const ev = collectLiveEvidence(dir);
      expect(ev.get("acme-2.0")).toEqual({ profileId: "acme-2.0", latestLiveDate: "2026-12-09", runs: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("served list past the cap refuses by name; duplicates count once", () => {
    const many = Array.from({ length: AUDIT_SERVED_MAX + 1 }, (_, i) => `zeta-${i}`);
    expect(() => auditHarness({ profiles, evidence: stale, servedIds: many, now: NOW })).toThrow(/served ids exceeds/);
    const dup = auditHarness({ profiles, evidence: evidence([["acme-2.0", "2026-12-10"]]), servedIds: ["zeta-9", "zeta-9", "acme-2.0"], now: NOW });
    expect(dup.servedChecked).toBe(2);
    expect(dup.findings.filter((f) => f.kind === "unmapped-served")).toHaveLength(1);
  });

  test("non-string served id refuses by name, not a resolver crash", () => {
    expect(() => auditHarness({ profiles, evidence: stale, servedIds: [123 as never], now: NOW })).toThrow(/not a model id string/);
  });

  test("huge served id is named truncated in findings, never echoed whole", () => {
    const big = "x".repeat(100_000) + "-9";
    const r = auditHarness({ profiles, evidence: evidence([["acme-2.0", "2026-12-10"]]), servedIds: [big, "acme-2.0"], now: NOW });
    const f = r.findings.find((x) => x.kind === "unmapped-served")!;
    expect(f.subject.length).toBeLessThan(600);
    expect(f.subject).toContain("truncated");
    expect(JSON.stringify(r).length).toBeLessThan(10_000);
  });

  test("stemVersion refuses Infinity/over-part versions", () => {
    expect(stemVersion("acme-" + "9".repeat(400))).toBeNull();
    expect(stemVersion("acme-1" + ".1".repeat(100))).toBeNull();
    expect(stemVersion("acme-2.0")).toEqual({ stem: "acme-", version: [2, 0] });
  });

  test("CLI: served file past the cap is a usage error naming the cap", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-audit-cap-"));
    try {
      const served = join(root, "served.json");
      writeFileSync(served, JSON.stringify(Array.from({ length: AUDIT_SERVED_MAX + 1 }, (_, i) => `zeta-${i}`)));
      const r = spawnSync("bun", [CLI, "harness", "audit", "--cwd", root, "--served-file", served], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("served ids exceeds");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
