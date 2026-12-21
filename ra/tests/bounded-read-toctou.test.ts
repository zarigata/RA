// W1-m TOCTOU residual (2026-12-21): readFileBounded stat-capped then
// readFileSync'd whole — a file growing after stat, or lying about
// its stat size (procfs reports 0), loaded whole past the cap before
// refusal. Proven live pre-fix: symlink -> /proc/kallsyms (stat 0,
// 10,146,080 real bytes) read whole in 143 ms at a 16 KiB cap, and
// the theme loader misnamed it "malformed JSON". The fd read is now
// capped at cap+1 bytes, O_NONBLOCK + fstat recheck refuses a
// swap-to-fifo/dir, and an invalid cap fails closed.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileBounded, readJsonFileBounded, readTextFileBounded } from "../src/server/bounded-json.ts";

function withDir(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "ra-bounded-toctou-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("readFileBounded fd-capped read (W1-m TOCTOU)", () => {
  test("normal, empty, exactly-at-cap and binary content unchanged", () => {
    withDir((dir) => {
      const p = join(dir, "a.bin");
      writeFileSync(p, Buffer.from([0, 1, 2, 255, 10]));
      const r = readFileBounded(p, 5);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect([...r.buf]).toEqual([0, 1, 2, 255, 10]);
        expect(r.bytes).toBe(5);
      }
      writeFileSync(p, "");
      expect(readTextFileBounded(p, 0)).toEqual({ ok: true, text: "", bytes: 0 });
      writeFileSync(p, "x".repeat(16384));
      expect(readTextFileBounded(p, 16384).ok).toBe(true);
    });
  });

  test("cap+1 on disk refuses too_large with the true size", () => {
    withDir((dir) => {
      const p = join(dir, "big.txt");
      writeFileSync(p, "x".repeat(16385));
      expect(readTextFileBounded(p, 16384)).toEqual({ ok: false, reason: "too_large", size: 16385 });
      expect(readJsonFileBounded(p, 16384)).toEqual({ ok: false, reason: "too_large", size: 16385 });
    });
  });

  test("lying stat size (procfs size 0, MBs of content) refuses too_large, never malformed/whole", () => {
    if (!existsSync("/proc/kallsyms")) return; // procfs-only surface
    withDir((dir) => {
      const p = join(dir, "huge.json");
      symlinkSync("/proc/kallsyms", p);
      const r = readTextFileBounded(p, 16384);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe("too_large");
        expect(r.size ?? 0).toBeGreaterThan(16384);
      }
    });
  });

  test("invalid cap fails closed and cannot disable the guard", () => {
    withDir((dir) => {
      const p = join(dir, "small.txt");
      writeFileSync(p, "hi");
      for (const cap of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const r = readTextFileBounded(p, cap);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe("too_large");
      }
      // Fractional cap floors; cap 0 refuses any byte.
      expect(readTextFileBounded(p, 1.9).ok).toBe(false);
      expect(readTextFileBounded(p, 2.9).ok).toBe(true);
      expect(readTextFileBounded(p, 0).ok).toBe(false);
    });
  });

  test("missing, directory and fifo refuse by name without blocking", () => {
    withDir((dir) => {
      expect(readTextFileBounded(join(dir, "nope.txt"), 1024)).toEqual({ ok: false, reason: "missing" });
      const sub = join(dir, "dir.json");
      mkdirSync(sub);
      const rd = readTextFileBounded(sub, 1024);
      expect(rd.ok).toBe(false);
      if (!rd.ok) expect(rd.reason).toBe("unreadable");
      if (process.platform !== "win32" && spawnSync("mkfifo", [join(dir, "pipe.json")]).status === 0) {
        const rf = readTextFileBounded(join(dir, "pipe.json"), 1024);
        expect(rf.ok).toBe(false);
        if (!rf.ok) expect(rf.reason).toBe("unreadable");
      }
    });
  });
});
