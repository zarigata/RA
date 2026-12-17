// tests/harness-removal-watcher.test.ts — pinned-model removal-date
// watcher (meta-watch 2026-12-13). Pins: a fixture removal inside
// the warn window warns naming model + date + successor (warning,
// exit stays clean); removal today/past is a removal-passed FINDING;
// far-future removal is silent; malformed/impossible dates are
// findings, never silently ignored; missing/unresolvable/self
// successor is named, never fabricated; removal checks fire for
// annotated profiles with or without live evidence (explicit
// catalog fact); validateProfile + isRemovalDate strictness; CLI
// --removal-warn-days validation. Fixture dates only — no real
// catalog profile carries a removal date without repo evidence.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  auditHarness,
  formatAuditReport,
  DEFAULT_REMOVAL_WARN_DAYS,
  type ProfileEvidence,
} from "../src/harness/audit.ts";
import {
  formatProfile,
  isRemovalDate,
  listHarnessProfiles,
  resolveHarness,
  validateProfile,
  type HarnessProfile,
  type ProfileRemoval,
} from "../src/harness/matrix.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
// Fixed "today": 2026-12-17 (UTC). Default warn window 30d, so the
// window edge is 2027-01-16.
const NOW = new Date("2026-12-17T12:00:00Z");

function fixture(id: string, removal?: ProfileRemoval, evalStatus: HarnessProfile["evalStatus"] = "smoke-passed"): HarnessProfile {
  const base = resolveHarness("claude-opus-5.5");
  const { checkpoint: _drop, ...rest } = base;
  return { ...rest, id, model: id, aliases: [id], evalStatus, ...(removal ? { removal } : {}) };
}

const SUCCESSOR = fixture("acme-2.0", undefined, "smoke-passed");

function evidenceFor(id: string): Map<string, ProfileEvidence> {
  return new Map([[id, { profileId: id, latestLiveDate: "2026-12-16", runs: 1 }]]);
}

function audit(profiles: HarnessProfile[], extra: Partial<Parameters<typeof auditHarness>[0]> = {}) {
  return auditHarness({ profiles, evidence: new Map(), now: NOW, ...extra });
}

describe("removal watcher: warn window", () => {
  test("removal inside window warns naming model + date + successor; still ok", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-2.0", note: "vendor notice 2026-12-13" });
    const r = audit([dying, SUCCESSOR], { evidence: evidenceFor("acme-1.0") });
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
    expect(r.removalWarnings).toHaveLength(1);
    expect(r.removalWarnings[0]!.kind).toBe("removal-scheduled");
    expect(r.removalWarnings[0]!.subject).toBe("acme-1.0");
    expect(r.removalWarnings[0]!.detail).toContain("2026-12-20");
    expect(r.removalWarnings[0]!.detail).toContain("in 3d");
    expect(r.removalWarnings[0]!.detail).toContain("successor lane acme-2.0");
    expect(r.removalWarnings[0]!.detail).toContain("vendor notice 2026-12-13");
    const text = formatAuditReport(r);
    expect(text).toContain("warning removal-scheduled acme-1.0:");
    expect(text).toContain("2026-12-20");
    expect(text).toContain("acme-2.0");
  });

  test("window edge: exactly warn-days out warns, one day further is silent", () => {
    expect(DEFAULT_REMOVAL_WARN_DAYS).toBe(30);
    const edge = fixture("acme-1.0", { date: "2027-01-16", successor: "acme-2.0" });
    const beyond = fixture("acme-1.1", { date: "2027-01-17", successor: "acme-2.0" });
    const r = audit([edge, beyond, SUCCESSOR]);
    expect(r.removalWarnings.map((w) => w.subject)).toEqual(["acme-1.0"]);
    expect(r.removalWarnings[0]!.detail).toContain("in 30d");
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
  });

  test("far-future removal is silent, even with an unresolvable successor", () => {
    const far = fixture("acme-1.0", { date: "2028-06-01", successor: "no-such-lane" });
    const r = audit([far, SUCCESSOR], { evidence: evidenceFor("acme-1.0") });
    expect(r.removalWarnings).toEqual([]);
    expect(r.findings).toEqual([]);
    expect(formatAuditReport(r)).not.toContain("removal");
  });

  test("custom warn window narrows and widens; zero warns only on the day itself becoming a finding", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-27", successor: "acme-2.0" }); // 10d out
    expect(audit([dying, SUCCESSOR], { removalWarnDays: 9 }).removalWarnings).toEqual([]);
    expect(audit([dying, SUCCESSOR], { removalWarnDays: 10 }).removalWarnings).toHaveLength(1);
    expect(audit([dying, SUCCESSOR], { removalWarnDays: 0 }).removalWarnings).toEqual([]);
    // Negative window: no warnings, but past removal still a finding.
    const dead = fixture("acme-0.9", { date: "2026-12-01", successor: "acme-2.0" });
    const r = audit([dying, dead, SUCCESSOR], { removalWarnDays: -5 });
    expect(r.removalWarnings).toEqual([]);
    expect(r.findings.map((f) => f.kind)).toEqual(["removal-passed"]);
    // NaN window falls back to the default, never to silence.
    expect(audit([dying, SUCCESSOR], { removalWarnDays: Number.NaN }).removalWarnings).toHaveLength(1);
  });
});

describe("removal watcher: past date is a finding", () => {
  test("removal today is a finding, not a warning", () => {
    const today = fixture("acme-1.0", { date: "2026-12-17", successor: "acme-2.0" });
    const r = audit([today, SUCCESSOR], { evidence: evidenceFor("acme-1.0") });
    expect(r.ok).toBe(false);
    expect(r.removalWarnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.kind).toBe("removal-passed");
    expect(r.findings[0]!.detail).toContain("2026-12-17");
    expect(r.findings[0]!.detail).toContain("is today");
    expect(r.findings[0]!.detail).toContain("successor lane acme-2.0");
  });

  test("past removal is a finding naming days ago + successor", () => {
    const dead = fixture("acme-0.9", { date: "2026-12-01", successor: "acme-2.0" });
    const r = audit([dead, SUCCESSOR], { evidence: evidenceFor("acme-0.9") });
    expect(r.ok).toBe(false);
    expect(r.findings[0]!.kind).toBe("removal-passed");
    expect(r.findings[0]!.detail).toContain("passed 16d ago");
    expect(formatAuditReport(r)).toContain("removal-passed acme-0.9:");
  });

  test("annotated profile with NO live evidence still fires (catalog fact, not staleness)", () => {
    const dead = fixture("acme-0.9", { date: "2026-12-01", successor: "acme-2.0" }, "smoke-passed");
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-2.0" }, "provisional");
    const r = audit([dead, dying, SUCCESSOR]); // empty evidence map
    expect(r.auditedProfiles).toBe(0);
    expect(r.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(["removal-passed acme-0.9"]);
    expect(r.removalWarnings.map((w) => w.subject)).toEqual(["acme-1.0"]);
  });

  test("profiles without a removal annotation never fire", () => {
    const r = audit([fixture("acme-1.0"), SUCCESSOR], { evidence: evidenceFor("acme-1.0") });
    expect(r.removalWarnings).toEqual([]);
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe("removal watcher: successor honesty", () => {
  test("missing successor is named as missing, never invented", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-20" });
    const r = audit([dying, SUCCESSOR]);
    expect(r.removalWarnings[0]!.detail).toContain("no successor recorded");
    expect(r.removalWarnings[0]!.detail).not.toContain("successor lane acme");
    const dead = fixture("acme-0.9", { date: "2026-12-01" });
    const r2 = audit([dead, SUCCESSOR]);
    expect(r2.findings[0]!.detail).toContain("no successor recorded");
  });

  test("unresolvable successor is named as unresolvable, not suggested as a lane", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-9.9-ultra" });
    const r = audit([dying, SUCCESSOR]);
    expect(r.removalWarnings[0]!.detail).toContain("acme-9.9-ultra");
    expect(r.removalWarnings[0]!.detail).toContain("does not resolve to any catalog profile");
    expect(r.removalWarnings[0]!.detail).not.toContain("successor lane acme-9.9-ultra");
  });

  test("self-successor is refused by name", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-1.0" });
    const r = audit([dying, SUCCESSOR]);
    expect(r.removalWarnings[0]!.detail).toContain("is the profile itself");
  });

  test("successor named by alias resolves to the real profile id", () => {
    const succ = { ...SUCCESSOR, aliases: ["acme-2.0", "acme-two"] };
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-two" });
    const r = audit([dying, succ]);
    expect(r.removalWarnings[0]!.detail).toContain("successor lane acme-2.0");
  });
});

describe("removal watcher: malformed dates", () => {
  const BAD = ["2026-13-01", "2026-02-30", "2026-00-10", "2026-12-32", "14-12-2026", "2026/12/14", "soon", "", "2026-12-14T00:00:00Z", "1999-12-31", "2101-01-01"];
  for (const date of BAD) {
    test(`malformed removal date ${JSON.stringify(date)} is a finding, never ignored`, () => {
      const p = fixture("acme-1.0", { date, successor: "acme-2.0" }, "smoke-passed");
      const r = audit([p, SUCCESSOR]);
      expect(r.ok).toBe(false);
      expect(r.removalWarnings).toEqual([]);
      expect(r.findings.map((f) => f.kind)).toEqual(["removal-date-invalid"]);
      expect(r.findings[0]!.subject).toBe("acme-1.0");
    });
  }

  test("isRemovalDate accepts real days incl. leap day, rejects impossible ones", () => {
    expect(isRemovalDate("2026-12-14")).toBe(true);
    expect(isRemovalDate("2028-02-29")).toBe(true); // leap year
    expect(isRemovalDate("2026-02-29")).toBe(false); // not a leap year
    expect(isRemovalDate("2026-04-31")).toBe(false);
    expect(isRemovalDate(20261214)).toBe(false);
    expect(isRemovalDate(null)).toBe(false);
    expect(isRemovalDate(undefined)).toBe(false);
  });

  test("validateProfile rejects bad removal entries, accepts a good one", () => {
    const good = fixture("acme-1.0", { date: "2027-01-01", successor: "acme-2.0", note: "vendor notice" });
    expect(validateProfile(good).filter((e) => e.startsWith("removal"))).toEqual([]);
    const badDate = fixture("acme-1.0", { date: "2027-02-30" });
    expect(validateProfile(badDate).some((e) => e.includes("removal.date"))).toBe(true);
    const selfSucc = fixture("acme-1.0", { date: "2027-01-01", successor: "acme-1.0" });
    expect(validateProfile(selfSucc).some((e) => e.includes("removal.successor"))).toBe(true);
    const blankSucc = fixture("acme-1.0", { date: "2027-01-01", successor: "  " });
    expect(validateProfile(blankSucc).some((e) => e.includes("removal.successor"))).toBe(true);
    const hugeNote = fixture("acme-1.0", { date: "2027-01-01", note: "x".repeat(501) });
    expect(validateProfile(hugeNote).some((e) => e.includes("removal.note"))).toBe(true);
  });

  test("formatProfile names the removal; no real catalog profile invents one", () => {
    const dying = fixture("acme-1.0", { date: "2026-12-20", successor: "acme-2.0" });
    expect(formatProfile(dying)).toContain("removal scheduled 2026-12-20");
    expect(formatProfile(dying)).toContain("successor acme-2.0");
    expect(formatProfile(SUCCESSOR)).not.toContain("removal scheduled");
    // Repo evidence names no removal date for any current profile
    // (Copilot Dec-14 removals were other ids) — the catalog must
    // not carry an invented one. If a real vendor notice lands,
    // update this pin with its provenance note.
    for (const p of listHarnessProfiles()) {
      expect(p.removal).toBeUndefined();
      expect(validateProfile(p)).toEqual([]);
    }
  });
});

describe("removal watcher: CLI", () => {
  test("--removal-warn-days rejects non-integer / negative with usage exit 2", () => {
    for (const bad of ["abc", "-1", "1.5"]) {
      const r = spawnSync("bun", [CLI, "harness", "audit", "--removal-warn-days", bad], { encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("--removal-warn-days needs a non-negative integer");
    }
  });

  test("audit --json carries removalWarnings + removalWarnDays", () => {
    const r = spawnSync("bun", [CLI, "harness", "audit", "--json", "--removal-warn-days", "7"], { encoding: "utf8", timeout: 30_000 });
    const report = JSON.parse(r.stdout);
    expect(report.removalWarnDays).toBe(7);
    expect(Array.isArray(report.removalWarnings)).toBe(true);
    expect(report.removalWarnings).toEqual([]); // no real catalog removals
  });
});
