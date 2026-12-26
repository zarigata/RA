import { afterAll, describe, expect, test } from "bun:test";
import {
  loadTrustedWorkspaces, trustWorkspace, untrustWorkspace,
  TRUST_STORE_MAX_BYTES,
} from "../src/trust.ts";
import { UsageError } from "../src/exit-codes.ts";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const store = () => join(tmp.dir("ra-trust-savecap-"), "trust.json");
const long = (i: number, ch = "a") => `/w/${i}/${ch.repeat(3900)}`;

describe("trust store save cap", () => {
  test("add crossing the byte cap refuses by name; store stays loadable and untrustable", () => {
    const p = store();
    let added = 0;
    expect(() => {
      for (let i = 0; i < 300; i++) { trustWorkspace(long(i), p); added++; }
    }).toThrow(UsageError);
    expect(added).toBeGreaterThan(200);
    expect(added).toBeLessThan(300);
    // The refused add left the previous store untouched and loadable:
    // every added workspace still reads trusted (pre-fix: file crossed
    // the cap, load returned [], trust/untrust refused forever).
    expect(statSync(p).size).toBeLessThanOrEqual(TRUST_STORE_MAX_BYTES);
    expect(loadTrustedWorkspaces(p)).toHaveLength(added);
    const before = readFileSync(p, "utf-8");
    expect(() => trustWorkspace(long(999), p)).toThrow(/over the .*byte read cap/);
    expect(readFileSync(p, "utf-8")).toBe(before);
    // Recovery path works without hand-pruning.
    expect(untrustWorkspace(long(0), p)).toBe(true);
    expect(loadTrustedWorkspaces(p)).toHaveLength(added - 1);
    trustWorkspace("/w/new", p);
    expect(loadTrustedWorkspaces(p)).toContain("/w/new");
  }, 20_000);

  test("compact store that would cross the cap when re-serialised pretty refuses untouched", () => {
    const p = store();
    // Tune a pad entry so the compact file sits just under the cap
    // while the pretty re-serialisation (after removing a short
    // entry) lands over it.
    const base = ["/short", ...Array.from({ length: 267 }, (_, i) => `/w/${i}/${"b".repeat(3917)}`)];
    const compactLen = (entries: string[]) => Buffer.byteLength(JSON.stringify({ trusted: entries }));
    const padLen = TRUST_STORE_MAX_BYTES - 100 - compactLen([...base, "/pad/"]);
    expect(padLen).toBeGreaterThan(0);
    expect(padLen).toBeLessThan(4096);
    const entries = [...base, `/pad/${"c".repeat(padLen)}`];
    writeFileSync(p, JSON.stringify({ trusted: entries }));
    expect(statSync(p).size).toBeLessThanOrEqual(TRUST_STORE_MAX_BYTES);
    expect(loadTrustedWorkspaces(p)).toHaveLength(entries.length);
    const before = readFileSync(p, "utf-8");
    expect(() => untrustWorkspace("/short", p)).toThrow(UsageError);
    expect(readFileSync(p, "utf-8")).toBe(before);
    expect(loadTrustedWorkspaces(p)).toHaveLength(entries.length);
    // Removing a long entry shrinks enough to write safely.
    expect(untrustWorkspace(`/w/0/${"b".repeat(3917)}`, p)).toBe(true);
    expect(statSync(p).size).toBeLessThanOrEqual(TRUST_STORE_MAX_BYTES);
    expect(loadTrustedWorkspaces(p)).toHaveLength(entries.length - 1);
  }, 20_000);

  test("multibyte paths are measured in bytes, not chars", () => {
    const p = store();
    // Each entry ~3,900 chars but ~7,800 bytes: a char-count guard
    // would write an unloadable store.
    let added = 0;
    expect(() => {
      for (let i = 0; i < 300; i++) { trustWorkspace(`/w/${i}/${"é".repeat(3900)}`, p); added++; }
    }).toThrow(UsageError);
    expect(statSync(p).size).toBeLessThanOrEqual(TRUST_STORE_MAX_BYTES);
    expect(loadTrustedWorkspaces(p)).toHaveLength(added);
  }, 20_000);

  test("normal trust/untrust byte-identical to the pre-guard format", () => {
    const p = store();
    trustWorkspace("/w/one", p);
    trustWorkspace("/w/two/", p);
    expect(readFileSync(p, "utf-8")).toBe(
      `${JSON.stringify({ trusted: ["/w/one", "/w/two"] }, null, 2)}\n`,
    );
    trustWorkspace("/w/one", p); // already trusted: no duplicate
    expect(loadTrustedWorkspaces(p)).toEqual(["/w/one", "/w/two"]);
    expect(untrustWorkspace("/w/one", p)).toBe(true);
    expect(readFileSync(p, "utf-8")).toBe(
      `${JSON.stringify({ trusted: ["/w/two"] }, null, 2)}\n`,
    );
  });
});
