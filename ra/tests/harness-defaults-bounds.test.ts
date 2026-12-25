// tests/harness-defaults-bounds.test.ts — W1-m delegate beyond
// failures.ts (defaults.ts entry, 2026-12-25 loop 1516Z).
// Hostile probe found the April guard failing OPEN: a shape-corrupt
// snapshot ({"profiles":{}}, array/string profiles) read back as a
// snapshot and diffed 0 changes / 0 removed, so defaults-diff exited
// 0. Also: NaN/Infinity/null temperatures collided in the fingerprint
// (all JSON null), circular/extra subfields smuggled or threw raw,
// rationale was unbounded (a >4 MiB rationale wrote a snapshot the
// bounded reader then refused), removed/change reports were
// unbounded, and junk inputs threw raw TypeErrors. Pins: named
// refusals, fail-closed shape gate, bounded reports, valid paths
// (incl. live-matrix fingerprints) unchanged.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULTS_RATIONALE_MAX_CHARS,
  defaultsSnapshotPath,
  diffDefaults,
  profileDefaults,
  profileDefaultsFingerprint,
  readDefaultsSnapshot,
  takeDefaultsSnapshot,
  writeDefaultsSnapshot,
} from "../src/harness/defaults.ts";
import { listHarnessProfiles, type HarnessProfile } from "../src/harness/matrix.ts";

const junk = (v: unknown) => v as never;
const REFUSED = /defaults refused:/;

function withSnapshotFile(body: string, fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "ra-defaults-bounds-"));
  try {
    mkdirSync(join(root, "benchmarks"), { recursive: true });
    writeFileSync(join(root, "benchmarks", "defaults-snapshot.json"), body);
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("snapshot shape gate fails closed", () => {
  test("empty/array/string profiles never diff as a clean 0/0", () => {
    for (const profiles of [{}, [], "x", null, 42]) {
      expect(() => diffDefaults(junk({ takenAt: "2026-12-25T00:00:00.000Z", rationale: "r", profiles }))).toThrow(REFUSED);
    }
    expect(() => diffDefaults(junk(null))).toThrow(REFUSED);
    expect(() => diffDefaults(junk({}))).toThrow(REFUSED);
  });

  test("shape-corrupt snapshot files read as no snapshot (CLI exits CONFIG)", () => {
    for (const body of [
      '{"profiles":{}}',
      '{"takenAt":"2026-12-25T00:00:00.000Z","rationale":"r","profiles":[]}',
      '{"takenAt":"not-a-date","rationale":"r","profiles":{"a":{}}}',
      '{"takenAt":"2026-12-25T00:00:00.000Z","rationale":"r","profiles":{"a":"junk"}}',
      "[]",
      '"snapshot"',
    ]) {
      withSnapshotFile(body, (root) => expect(readDefaultsSnapshot(root)).toBeNull());
    }
  });

  test("oversize profile census is refused, not an unbounded removed list", () => {
    const profiles: Record<string, object> = {};
    for (let i = 0; i < 5000; i++) profiles[`x${i}`] = {};
    expect(() =>
      diffDefaults(junk({ takenAt: "2026-12-25T00:00:00.000Z", rationale: "r", profiles })),
    ).toThrow(REFUSED);
  });

  test("valid snapshot still diffs clean; drift still caught by name", () => {
    const snap = takeDefaultsSnapshot("bounds test");
    expect(diffDefaults(snap)).toEqual({ changes: [], added: [], removed: [] });
    const id = Object.keys(snap.profiles)[0]!;
    snap.profiles[id] = { ...snap.profiles[id]!, temperature: 9 };
    const { changes } = diffDefaults(snap);
    expect(changes).toEqual([{ profileId: id, field: "temperature", from: 9, to: listHarnessProfiles()[0]!.temperature }]);
  });

  test("__proto__ entry keys neither pollute nor vanish", () => {
    const snap = takeDefaultsSnapshot("bounds test");
    const id = Object.keys(snap.profiles)[0]!;
    snap.profiles[id] = JSON.parse('{"__proto__":{"polluted":1},"temperature":0.5}');
    const { changes } = diffDefaults(snap);
    expect(changes.some((c) => c.field === "__proto__.polluted" && c.from === 1)).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("deep/huge snapshot subtrees yield bounded change records", () => {
    const snap = takeDefaultsSnapshot("bounds test");
    const id = Object.keys(snap.profiles)[0]!;
    let deep: Record<string, unknown> = {};
    let cur = deep;
    for (let i = 0; i < 5000; i++) { cur.a = {}; cur = cur.a as Record<string, unknown>; }
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) wide[`k${i}`] = "x".repeat(1000);
    snap.profiles[id] = junk({ ...snap.profiles[id], pressure: deep, compaction: wide });
    const { changes } = diffDefaults(snap);
    expect(changes.length).toBeLessThan(50);
    expect(JSON.stringify(changes).length).toBeLessThan(20_000);
  });
});

describe("profileDefaults entry bounds", () => {
  const base = (): HarnessProfile => JSON.parse(JSON.stringify(listHarnessProfiles()[0]!)) as HarnessProfile;

  test("junk profiles refuse by name, never raw TypeError", () => {
    expect(() => profileDefaults(junk(null))).toThrow(REFUSED);
    expect(() => profileDefaults(junk("profile"))).toThrow(REFUSED);
    const p = base();
    (p as Record<string, unknown>).retry = null;
    expect(() => profileDefaults(p)).toThrow(/retry/);
  });

  test("NaN/Infinity/string numbers cannot mint colliding fingerprints", () => {
    for (const bad of [NaN, Infinity, -Infinity, "0.2", null]) {
      const p = base();
      (p as Record<string, unknown>).temperature = bad;
      expect(() => profileDefaultsFingerprint(p)).toThrow(/temperature/);
    }
    const p = base();
    p.pressure.low = NaN;
    expect(() => profileDefaults(p)).toThrow(/pressure\.low/);
  });

  test("extra/circular subfields cannot smuggle into the fingerprint", () => {
    const p = base();
    const pressure = p.pressure as unknown as Record<string, unknown>;
    pressure.extra = "smuggled";
    pressure.self = pressure;
    const fp = profileDefaultsFingerprint(p);
    expect(fp).not.toContain("smuggled");
    expect(fp).toBe(profileDefaultsFingerprint(base()));
  });

  test("live-matrix fingerprints unchanged by the bounds", () => {
    for (const p of listHarnessProfiles()) {
      const legacy = {
        temperature: p.temperature, reasoning: p.reasoning,
        pressure: { ...p.pressure }, compaction: { ...p.compaction },
        toolOutput: { ...p.toolOutput }, contextBudget: p.contextBudget,
        retry: { maxAttempts: p.retry.maxAttempts, selfReview: p.retry.selfReview },
        toolCall: { ...p.toolCall }, editFormat: p.editFormat,
      };
      expect(profileDefaultsFingerprint(p)).toBe(JSON.stringify(legacy));
    }
  });
});

describe("snapshot take/write/path bounds", () => {
  test("rationale and clock are bounded by name", () => {
    expect(() => takeDefaultsSnapshot("x".repeat(DEFAULTS_RATIONALE_MAX_CHARS + 1))).toThrow(REFUSED);
    expect(() => takeDefaultsSnapshot("")).toThrow(REFUSED);
    expect(() => takeDefaultsSnapshot(junk(42))).toThrow(REFUSED);
    expect(() => takeDefaultsSnapshot("ok", new Date(NaN))).toThrow(REFUSED);
    expect(takeDefaultsSnapshot("x".repeat(DEFAULTS_RATIONALE_MAX_CHARS)).rationale.length).toBe(DEFAULTS_RATIONALE_MAX_CHARS);
  });

  test("repo root is a bounded non-empty path string", () => {
    expect(() => defaultsSnapshotPath(junk(null))).toThrow(REFUSED);
    expect(() => defaultsSnapshotPath("")).toThrow(REFUSED);
    expect(() => defaultsSnapshotPath("a\0b")).toThrow(REFUSED);
    expect(defaultsSnapshotPath("/repo")).toBe(join("/repo", "benchmarks", "defaults-snapshot.json"));
  });

  test("write round-trips through the bounded reader (dir created)", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-defaults-bounds-"));
    try {
      const snap = writeDefaultsSnapshot(root, "bench bounds-test");
      const back = readDefaultsSnapshot(root)!;
      expect(back.rationale).toBe("bench bounds-test");
      expect(Object.keys(back.profiles).length).toBe(Object.keys(snap.profiles).length);
      expect(diffDefaults(back).changes).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
