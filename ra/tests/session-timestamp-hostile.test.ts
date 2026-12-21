// W1-m residual (2026-12-21): hostile session/checkpoint disk
// timestamps. Session and checkpoint files are hand-editable; the
// load funnels kept any finite `created`/message `ts` (and any-number
// `updated`, NaN/Infinity included), so `created: 1e300` crashed
// export/list/Board rendering with a Date RangeError. Epoch-ms is
// now bounded at the funnels (JS Date-max ceiling):
// absurd values degrade to unknown/now/dropped, never a fabricated
// date, never a throw; sane values pass through byte-identical.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EPOCH_MS_MAX, saneEpochMs } from "../src/server/bounded-json.ts";
import { checkpointStoreDir, listCheckpoints } from "../src/server/checkpoint.ts";
import { exportSession, formatSessions, normalizeSession } from "../src/server/session.ts";

const SANE = 1_767_225_600_000; // 2026-01-01T00:00:00Z
const HOSTILE = [1e300, EPOCH_MS_MAX * 2, Number.POSITIVE_INFINITY, Number.NaN, -1, "2026", null, undefined, {}, []];

describe("saneEpochMs", () => {
  test("sane values pass, hostile/absurd are undefined, 0 is the unknown sentinel", () => {
    expect(saneEpochMs(SANE)).toBe(SANE);
    expect(saneEpochMs(0)).toBe(0);
    expect(saneEpochMs(EPOCH_MS_MAX)).toBe(EPOCH_MS_MAX);
    expect(saneEpochMs(9_999_999_999_999)).toBe(9_999_999_999_999); // far-future clock skew still sorts
    for (const v of HOSTILE) expect(saneEpochMs(v)).toBeUndefined();
  });
});

describe("normalizeSession hostile timestamps", () => {
  test("absurd created/updated/ts degrade, export + list never throw", () => {
    const before = Date.now();
    const s = normalizeSession({
      id: "hostile", cwd: "/x", created: 1e300, updated: Number.POSITIVE_INFINITY,
      messages: [{ role: "user", content: "hi", ts: 1e300 }, { role: "assistant", content: "yo", ts: SANE }],
      checkpoints: [{ checkpointId: "cp-1", messageIndex: 1, ts: Number.NaN }],
      redoStack: [{ checkpointId: "cp-1", ts: -5, messages: [{ role: "user", content: "r", ts: EPOCH_MS_MAX * 2 }] }],
      inProgress: { task: "t", ts: 1e300 },
    }, "/x")!;
    expect(s.created).toBeGreaterThanOrEqual(before);
    expect(s.created).toBeLessThanOrEqual(EPOCH_MS_MAX);
    expect(s.updated).toBeUndefined();
    expect(s.messages[0]!.ts).toBe(0);
    expect(s.messages[1]!.ts).toBe(SANE);
    expect(s.checkpoints![0]!.ts).toBe(0);
    expect(s.redoStack![0]!.ts).toBe(0);
    expect(s.redoStack![0]!.messages[0]!.ts).toBe(0);
    expect(s.inProgress!.ts).toBe(0);
    expect(exportSession(s)).toContain("hi");
    expect(formatSessions([s])).toContain("hostile");
  });

  test("every hostile created/updated variant is safe; sane pair unchanged", () => {
    for (const v of HOSTILE) {
      const s = normalizeSession({ cwd: "/x", created: v, updated: v, messages: [] }, "/x")!;
      expect(s.created).toBeGreaterThan(0);
      expect(s.created).toBeLessThanOrEqual(EPOCH_MS_MAX);
      expect(s.updated).toBeUndefined();
      expect(() => formatSessions([s])).not.toThrow();
    }
    const ok = normalizeSession({ cwd: "/x", created: SANE, updated: SANE + 1000, messages: [] }, "/x")!;
    expect(ok.created).toBe(SANE);
    expect(ok.updated).toBe(SANE + 1000);
    // created: 0 keeps the historical "unknown -> now" behaviour.
    expect(normalizeSession({ cwd: "/x", created: 0, messages: [] }, "/x")!.created).toBeGreaterThan(0);
  });
});

describe("checkpoint manifest hostile ts", () => {
  test("absurd-ts entries are dropped, sane entries kept", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cp-ts-"));
    const store = checkpointStoreDir(cwd);
    try {
      mkdirSync(store, { recursive: true });
      writeFileSync(join(store, "manifest.json"), JSON.stringify([
        { id: "cp-bad", cwd, ts: 1e300, files: ["a.txt"] },
        { id: "cp-neg", cwd, ts: -1, files: ["a.txt"] },
        { id: "cp-good", cwd, ts: SANE, files: ["a.txt"] },
      ]));
      const list = listCheckpoints(cwd);
      expect(list.map((c) => c.id)).toEqual(["cp-good"]);
      expect(list[0]!.ts).toBe(SANE);
      expect(() => new Date(list[0]!.ts).toISOString()).not.toThrow();
    } finally {
      rmSync(store, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
