// Tracked temp dirs for tests. One full suite run used to leak 165 dirs /
// 49M into /tmp (measured 2026-12-15) — enough, over a day of loop
// iterations, to fill a 512M tmpfs and invalidate test runs. Files that
// create temp dirs through a tracker and register cleanup in afterAll
// cannot leak on the passing path, and cleanup is force/idempotent so
// tests may still remove their own dirs early.
//
//   import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
//   const tmpTracker = makeTmpTracker();
//   afterAll(() => tmpTracker.cleanup());
//   const dir = tmpTracker.dir("ra-example-");

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TmpTracker {
  /** Create a tracked temp dir under os.tmpdir() with the given prefix. */
  dir(prefix: string): string;
  /** Remove every tracked dir (recursive, force). Safe to call twice. */
  cleanup(): void;
  /** How many dirs are currently tracked (for pins/diagnostics). */
  readonly size: number;
}

export function makeTmpTracker(): TmpTracker {
  const dirs = new Set<string>();
  return {
    dir(prefix: string): string {
      // A prefix is a name fragment, never a path: separators (or NUL)
      // would let a caller escape tmpdir() into a sibling tree that
      // cleanup would then recursively delete. Refuse loudly.
      if (!prefix || /[/\\\0]/.test(prefix) || prefix === "." || prefix === "..") {
        throw new Error(`tmp.dir: prefix must be a plain name fragment, got ${JSON.stringify(prefix)}`);
      }
      const created = mkdtempSync(join(tmpdir(), prefix));
      dirs.add(created);
      return created;
    },
    cleanup(): void {
      for (const d of dirs) {
        try {
          rmSync(d, { recursive: true, force: true });
        } catch {
          // Best-effort: a dir a test already removed, or one still held
          // by a dying child process, must not fail the whole file.
        }
      }
      dirs.clear();
    },
    get size(): number {
      return dirs.size;
    },
  };
}
