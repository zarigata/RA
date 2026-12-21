// Pins for the /tmp temp-dir leak fix (2026-12-15): the tracker removes
// what it creates, refuses path-escaping prefixes, and no test file may
// use raw mkdtempSync without a cleanup path (rmSync or the tracker) —
// that shape leaked 165 dirs / 49M per full suite run.

import { describe, expect, test, afterAll } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());

describe("tmp tracker", () => {
  test("creates a real dir under tmpdir and cleanup removes it, nested files included", () => {
    const t = makeTmpTracker();
    const dir = t.dir("ra-tmp-leak-pin-");
    expect(existsSync(dir)).toBe(true);
    mkdirSync(join(dir, "a", "b"), { recursive: true });
    writeFileSync(join(dir, "a", "b", "f.txt"), "x".repeat(4096));
    expect(t.size).toBe(1);
    t.cleanup();
    expect(existsSync(dir)).toBe(false);
    expect(t.size).toBe(0);
  });

  test("cleanup is idempotent and tolerates dirs a test removed itself", () => {
    const t = makeTmpTracker();
    const a = t.dir("ra-tmp-leak-pin-");
    const b = t.dir("ra-tmp-leak-pin-");
    expect(a).not.toBe(b);
    rmSync(a, { recursive: true, force: true });
    t.cleanup();
    t.cleanup(); // second call: no throw, nothing left
    expect(existsSync(b)).toBe(false);
  });

  test("hostile prefixes are refused before anything is created", () => {
    const t = makeTmpTracker();
    for (const bad of ["", "../ra-escape-", "a/b-", "a\\b-", "..", ".", "x\0y-"]) {
      expect(() => t.dir(bad)).toThrow(/plain name fragment/);
    }
    expect(t.size).toBe(0);
  });

  test("unicode and long prefixes still work", () => {
    const dir = tmp.dir("ra-tmp-léak-🔥-" + "x".repeat(64) + "-");
    expect(existsSync(dir)).toBe(true);
  });
});

describe("no uncleaned mkdtemp in the suite", () => {
  test("every test file using mkdtempSync also cleans up (rmSync or tracker)", () => {
    const roots = [join(import.meta.dir), join(import.meta.dir, "..", "..", "anubis", "tests")];
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "helpers") walk(path);
        } else if (entry.name.endsWith(".test.ts")) {
          const src = readFileSync(path, "utf8");
          if (src.includes("mkdtempSync") && !src.includes("rmSync") && !src.includes("helpers/tmp-dirs")) {
            offenders.push(path);
          }
        }
      }
    };
    for (const root of roots) walk(root);
    expect(offenders).toEqual([]);
  }, 60_000);
});
