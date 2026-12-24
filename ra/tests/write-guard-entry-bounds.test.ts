// tests/write-guard-entry-bounds.test.ts — W1-m write-guard entry
// null/hostile bounds. Pre-fix: null/hostile holders raw-threw, a
// fake non-Map fingerprints object whose has() lied failed OPEN
// (stale check waved the clobber through), junk path read as
// "absent", and withPathWriteLocks(null) ran the callback UNLOCKED.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fingerprintContent, fingerprintFile, forgetFingerprint,
  recordFingerprint, recordFingerprintIfAbsent, recordFingerprintValue,
  staleReadRefusal, withPathWriteLock, withPathWriteLocks,
  type FingerprintHolder,
} from "../src/write-guard.ts";

const dir = mkdtempSync(join(tmpdir(), "wg-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const target = join(dir, "t.txt");
writeFileSync(target, "v2-external");
const hostile = () =>
  Object.defineProperty({}, "readFingerprints", {
    get() { throw new Error("boom"); },
  }) as FingerprintHolder;

describe("write-guard entry bounds", () => {
  test("record/forget never raw-throw on null/hostile/junk holders", () => {
    expect(() => recordFingerprint(null as never, target, "v1")).not.toThrow();
    expect(() => recordFingerprint(hostile(), target, "v1")).not.toThrow();
    expect(() => recordFingerprintIfAbsent(hostile(), target, "v1")).not.toThrow();
    expect(() => recordFingerprintValue(null as never, target, "x")).not.toThrow();
    expect(() => forgetFingerprint(null as never, target)).not.toThrow();
    expect(() => forgetFingerprint(hostile(), target)).not.toThrow();
  });

  test("stale check fails CLOSED on corrupt holder, never open", () => {
    const fake = { readFingerprints: { has: () => false, get: () => null } } as never;
    expect(staleReadRefusal(fake, target, "t.txt")).toContain("stale-read refused");
    expect(staleReadRefusal(null as never, target, "t.txt")).toContain("stale-read refused");
    expect(staleReadRefusal(hostile(), target, "t.txt")).toContain("stale-read refused");
    expect(staleReadRefusal({}, null as never, "t.txt")).toContain("stale-read refused");
  });

  test("normal semantics unchanged: never-read writable, stale refused, fresh ok", () => {
    const h: FingerprintHolder = {};
    expect(staleReadRefusal(h, target, "t.txt")).toBeNull();
    recordFingerprint(h, target, "v1-read");
    expect(staleReadRefusal(h, target, "t.txt")).toContain("changed since");
    recordFingerprint(h, target, "v2-external");
    expect(staleReadRefusal(h, target, "t.txt")).toBeNull();
    recordFingerprintIfAbsent(h, target, "other");
    expect(staleReadRefusal(h, target, "t.txt")).toBeNull();
    forgetFingerprint(h, target);
    expect(staleReadRefusal(h, target, "t.txt")).toBeNull();
  });

  test("explicit READ baseline repairs a corrupt holder", () => {
    const h = { readFingerprints: { has: () => false } } as never as FingerprintHolder;
    recordFingerprint(h, target, "v2-external");
    expect(h.readFingerprints instanceof Map).toBe(true);
    expect(staleReadRefusal(h, target, "t.txt")).toBeNull();
  });

  test("junk content/value/path markers never compare equal to real state", () => {
    expect(fingerprintContent(null as never)).toBe("invalid:content");
    expect(fingerprintContent(42 as never)).toBe("invalid:content");
    expect(fingerprintFile(null as never)).toBe("unreadable:invalid-path");
    expect(fingerprintFile("")).toBe("unreadable:invalid-path");
    const h: FingerprintHolder = {};
    recordFingerprint(h, target, null as never);
    // null content is the absent baseline by contract; junk value is not.
    recordFingerprintValue(h, target, 42 as never);
    expect(staleReadRefusal(h, target, "t.txt")).toContain("stale-read refused");
  });

  test("locks reject junk by name and never run fn unlocked", async () => {
    let ran = false;
    await expect(withPathWriteLocks(null as never, () => { ran = true; })).rejects.toThrow("write-lock refused");
    await expect(withPathWriteLocks([42 as never], () => { ran = true; })).rejects.toThrow("write-lock refused");
    await expect(withPathWriteLock(target, null as never)).rejects.toThrow("write-lock refused");
    await expect(withPathWriteLock(null as never, () => { ran = true; })).rejects.toThrow("write-lock refused");
    expect(ran).toBe(false);
    await expect(withPathWriteLocks([target], () => 7)).resolves.toBe(7);
    await expect(withPathWriteLock(target, () => 8)).resolves.toBe(8);
  });
});
