import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  snapshotFile, snapshotFiles, listCheckpoints, clearCheckpoints,
  checkpointStoreDir, CHECKPOINT_MANIFEST_MAX_BYTES,
  CHECKPOINT_MANIFEST_ENTRIES_MAX, CHECKPOINT_FILES_SCAN_MAX,
} from "../src/server/checkpoint.ts";

// 2026-12-26: saveManifest wrote the whole list unbounded while
// loadManifest refuses files over CHECKPOINT_MANIFEST_MAX_BYTES —
// once crossed, the loader ignored the manifest and the next save
// silently wiped every older checkpoint from the index (proven
// live). Save now sheds oldest entries, then oldest files, warns
// by name, and never writes an unloadable manifest.

function seed(cwd: string, entries: unknown[]): string {
  const dir = checkpointStoreDir(cwd);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "manifest.json");
  writeFileSync(p, JSON.stringify(entries, null, 2));
  return p;
}
const bigFiles = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `${tag}${i}/` + "x".repeat(390) + ".txt");

function captureWarn<T>(fn: () => T): { out: T; warns: string[] } {
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
  try { return { out: fn(), warns }; } finally { console.warn = orig; }
}

describe("checkpoint manifest save cap", () => {
  test("near-cap manifest sheds oldest entry, stays loadable, warns by name", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cpcap-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "hello");
      const entries = [
        ...Array.from({ length: 4 }, (_, i) => ({ id: `cp-old-${i}`, cwd, ts: Date.now() - i, files: bigFiles(9000, `d${i}-`) })),
        { id: "cp-old-4", cwd, ts: Date.now() - 9, files: bigFiles(4732, "d4-") },
      ];
      const p = seed(cwd, entries);
      expect(statSync(p).size).toBeLessThanOrEqual(CHECKPOINT_MANIFEST_MAX_BYTES);
      expect(listCheckpoints(cwd).length).toBe(5);
      const { warns } = captureWarn(() => {
        for (let i = 0; i < 20; i++) snapshotFiles(cwd, ["a.txt"], `new${i}`);
      });
      expect(statSync(p).size).toBeLessThanOrEqual(CHECKPOINT_MANIFEST_MAX_BYTES);
      const listed = listCheckpoints(cwd);
      // 20 new + 4 of 5 old (oldest shed), never wiped to just-new.
      expect(listed.length).toBe(24);
      expect(listed.some((c) => c.id === "cp-old-4")).toBe(false);
      expect(listed.some((c) => c.id === "cp-old-0")).toBe(true);
      expect(warns.some((w) => w.includes("shed") && w.includes("load cap"))).toBe(true);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true }); }
  }, 30_000);

  test("single entry over cap sheds its oldest files, newest kept", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cpcap-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "hello");
      // One entry padded to just under the cap; snapshotFile folds
      // a.txt into it and pushes it over.
      // <=10k files (loader count cap) with long paths can still
      // cross the byte cap: 9,500 x ~1,760 chars ~= 16.7 MB.
      const files = Array.from({ length: 9400 }, (_, i) => `solo${i}/` + "x".repeat(1750) + ".txt");
      const entry = { id: "cp-solo", cwd, ts: Date.now(), files };
      // Pad the last path so the seed sits ~10 bytes under the cap;
      // folding a.txt in then crosses it.
      let gap = CHECKPOINT_MANIFEST_MAX_BYTES - 10
        - Buffer.byteLength(JSON.stringify([entry], null, 2));
      for (let i = 0; gap > 0; i++) {
        const add = Math.min(gap, 2000);
        files[i] += "y".repeat(add);
        gap -= add;
      }
      const p = seed(cwd, [entry]);
      expect(statSync(p).size).toBeLessThanOrEqual(CHECKPOINT_MANIFEST_MAX_BYTES);
      const { warns } = captureWarn(() => snapshotFile(cwd, "a.txt"));
      expect(statSync(p).size).toBeLessThanOrEqual(CHECKPOINT_MANIFEST_MAX_BYTES);
      const listed = listCheckpoints(cwd);
      expect(listed.length).toBe(1);
      expect(listed[0]!.files).toContain("a.txt");
      expect(listed[0]!.files.length).toBeLessThanOrEqual(files.length);
      expect(listed[0]!.files).not.toContain(files[0]);
      expect(warns.some((w) => w.includes("shed"))).toBe(true);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true }); }
  }, 30_000);

  test("entry/file counts trimmed to loader-visible maxima", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cpcap-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "hello");
      const entries = Array.from({ length: CHECKPOINT_MANIFEST_ENTRIES_MAX + 50 }, (_, i) => ({
        id: `cp-${i}`, cwd, ts: Date.now() - i,
        files: i === 0 ? bigFiles(CHECKPOINT_FILES_SCAN_MAX + 25, "many-") : ["a.txt"],
      }));
      seed(cwd, entries);
      captureWarn(() => snapshotFiles(cwd, ["a.txt"], "fresh"));
      const listed = listCheckpoints(cwd);
      expect(listed.length).toBeLessThanOrEqual(CHECKPOINT_MANIFEST_ENTRIES_MAX);
      expect(listed[0]!.label).toBe("fresh");
      const many = listed.find((c) => c.id === "cp-0");
      expect(many!.files.length).toBeLessThanOrEqual(CHECKPOINT_FILES_SCAN_MAX);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true }); }
  }, 30_000);

  test("normal manifest unchanged: no warn, old entry bytes preserved", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cpcap-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "hello");
      const old = { id: "cp-keep", cwd, ts: 1234567890, files: ["a.txt"] };
      const p = seed(cwd, [old]);
      const { warns } = captureWarn(() => snapshotFiles(cwd, ["a.txt"], "next"));
      expect(warns).toEqual([]);
      const body = readFileSync(p, "utf-8");
      expect(body).toContain(JSON.stringify(old, null, 2).replace(/^/gm, "  ").trim());
      expect(listCheckpoints(cwd).length).toBe(2);
    } finally { clearCheckpoints(cwd); rmSync(cwd, { recursive: true }); }
  });
});
