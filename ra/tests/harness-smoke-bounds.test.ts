// tests/harness-smoke-bounds.test.ts — W1-m smoke entry bounds
// (2026-12-25 loop 1146Z). Hostile probe found: null/junk profiles
// and non-array profile lists threw raw, a 200k id rode whole into
// the report, 5,000 profiles ran unbounded, exported corpora were
// mutable (one push poisoned every later run), and an empty run
// reported ok:true — a gate passing nothing. Pins: junk degrades
// to failed checks (never a throw, never a silent pass), caps
// named, corpora frozen, valid profiles unchanged.

import { describe, expect, test } from "bun:test";
import { listHarnessProfiles, resolveHarness } from "../src/harness/matrix.ts";
import {
  EDIT_CORPUS,
  runHarnessSmoke,
  SMOKE_FAILURE_MAX_CHARS,
  SMOKE_ID_MAX_CHARS,
  SMOKE_MAX_PROFILES,
  smokeProfile,
  TOOL_CORPUS,
} from "../src/harness/smoke.ts";

const good = () => resolveHarness("claude-opus-5.5");

describe("W1-m smoke entry bounds", () => {
  test("valid profile unchanged: all checks pass, id intact", () => {
    const r = smokeProfile(good());
    expect(r.id).toBe("claude-opus-5.5");
    expect(r.failed).toBe(0);
    expect(r.passed).toBe(r.checks);
    expect(r.failures).toEqual([]);
  });

  test("null/junk profiles fail checks instead of throwing", () => {
    for (const junk of [null, undefined, 42, "x", [], {}]) {
      const r = smokeProfile(junk as never);
      expect(r.failed).toBeGreaterThan(0);
      expect(r.id).toBe("");
      expect(r.checks).toBe(r.passed + r.failed);
    }
  });

  test("null nested blocks degrade, never throw", () => {
    const r = smokeProfile({
      ...good(), compaction: null, pressure: null,
      toolOutput: null, toolCall: null, roles: null,
    } as never);
    expect(r.failed).toBeGreaterThan(0);
    expect(r.failures[0]).toContain("schema:");
  });

  test("hostile getter degrades to a schema failure", () => {
    const hostile = Object.defineProperty({ ...good() }, "id", {
      get() { throw new Error("boom"); },
    });
    const r = smokeProfile(hostile as never);
    expect(r.failed).toBeGreaterThan(0);
    expect(r.id).toBe("");
  });

  test("huge id is named-truncated within the cap", () => {
    const r = smokeProfile({ ...good(), id: "x".repeat(200_000) });
    expect(r.id.length).toBeLessThanOrEqual(SMOKE_ID_MAX_CHARS);
    expect(r.id).toContain("truncated: 200000 chars");
  });

  test("failure details are capped with a named marker", () => {
    const r = smokeProfile({
      ...good(),
      toolCall: { ...good().toolCall, format: "y".repeat(100_000) },
    } as never);
    for (const f of r.failures) expect(f.length).toBeLessThanOrEqual(SMOKE_FAILURE_MAX_CHARS);
    expect(r.failures.some((f) => f.includes("failure truncated"))).toBe(true);
  });

  test("empty and non-array runs never pass the gate", () => {
    // undefined = default registry by design, not junk.
    for (const junk of [[], null, "abc", 42]) {
      const report = runHarnessSmoke(junk as never);
      expect(report.ok).toBe(false);
      expect(report.totals.profiles).toBe(0);
    }
  });

  test("junk entries become failed rows, totals stay honest", () => {
    const report = runHarnessSmoke([good(), null, {}] as never);
    expect(report.ok).toBe(false);
    expect(report.totals.profiles).toBe(3);
    expect(report.profiles[0].failed).toBe(0);
    expect(report.profiles[1].failed).toBeGreaterThan(0);
    expect(report.totals.checks).toBe(report.totals.passed + report.totals.failed);
  });

  test("oversize profile list is capped and cannot pass truncated", () => {
    const many = Array.from({ length: SMOKE_MAX_PROFILES + 5 }, () => good());
    const report = runHarnessSmoke(many);
    expect(report.ok).toBe(false);
    expect(report.totals.profiles).toBe(SMOKE_MAX_PROFILES + 1);
    expect(report.profiles.at(-1)!.failures[0]).toContain("5 omitted");
  });

  test("corpora are frozen against caller poisoning", () => {
    expect(Object.isFrozen(TOOL_CORPUS)).toBe(true);
    expect(Object.isFrozen(EDIT_CORPUS)).toBe(true);
    expect(Object.isFrozen(TOOL_CORPUS[0])).toBe(true);
    const before = TOOL_CORPUS.length;
    try { (TOOL_CORPUS as unknown[]).push(null); } catch { /* frozen */ }
    expect(TOOL_CORPUS.length).toBe(before);
    // Gate still green after the poisoning attempt.
    expect(runHarnessSmoke(listHarnessProfiles().slice(0, 3)).ok).toBe(true);
  });
});
