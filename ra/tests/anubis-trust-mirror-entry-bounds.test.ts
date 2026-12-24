// W1-m residual (2026-12-24): anubis/src/config.ts
// isTrustedWorkspace mirror read env/cwd before its fail-closed
// try — junk cwd/env and hostile env getters raw-threw out of the
// security gate, ""/"///" cwd matched an empty-string store entry
// (fail open), huge cwd/entries diverged from ra/src/trust.ts
// caps, junk home silently fell back to the real ~/.ra store.
// Now reads fail closed, mirroring trust.ts bounds.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isTrustedWorkspace, RA_HOME, TRUST_MIRROR_ENTRIES_MAX,
} from "../../anubis/src/config.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());

function homeWithStore(body: string): string {
  const home = tmp.dir("ra-anubis-trust-");
  mkdirSync(join(home, ".ra"), { recursive: true });
  writeFileSync(join(home, ".ra", "trust.json"), body);
  return home;
}
const WS = "/work/alpha";

describe("anubis trust mirror entry bounds (W1-m)", () => {
  test("junk cwd fails closed, never crashes the gate", () => {
    const home = homeWithStore(JSON.stringify({ trusted: [WS] }));
    for (const junk of [null, undefined, 42, {}, [], "", "///", "a\0b", `/${"a".repeat(5000)}`]) {
      expect(isTrustedWorkspace(junk as never, {}, home)).toBe(false);
    }
    expect(isTrustedWorkspace(WS, {}, home)).toBe(true);
    expect(isTrustedWorkspace(`${WS}/`, {}, home)).toBe(true); // trailing slash normalised
  });

  test("junk/hostile env is no opt-in; exact \"1\" still opts in, read once", () => {
    const home = homeWithStore(JSON.stringify({ trusted: [] }));
    expect(isTrustedWorkspace(WS, null as never, home)).toBe(false);
    expect(isTrustedWorkspace(WS, 42 as never, home)).toBe(false);
    const hostile = Object.defineProperty({}, "RA_TRUST_WORKSPACE", {
      get() { throw new Error("boom-env"); },
    });
    expect(isTrustedWorkspace(WS, hostile as never, home)).toBe(false);
    expect(isTrustedWorkspace(WS, { RA_TRUST_WORKSPACE: "1" }, home)).toBe(true);
    expect(isTrustedWorkspace(WS, { RA_TRUST_WORKSPACE: "true" }, home)).toBe(false);
    let reads = 0;
    const counting = Object.defineProperty({}, "RA_TRUST_WORKSPACE", {
      get() { reads++; return "1"; },
    });
    expect(isTrustedWorkspace(WS, counting as never, home)).toBe(true);
    expect(reads).toBe(1);
  });

  test("empty/all-slash cwd never matches an empty store entry (was fail-open)", () => {
    const home = homeWithStore(JSON.stringify({ trusted: ["", "///"] }));
    expect(isTrustedWorkspace("", {}, home)).toBe(false);
    expect(isTrustedWorkspace("///", {}, home)).toBe(false);
  });

  test("corrupt-shape store and junk entries fail closed; valid entry still honoured", () => {
    for (const body of ["null", "123", "[1,2]", '"x"', '{"trusted":"nope"}', '{"trusted":[42,null,"","///"]}']) {
      expect(isTrustedWorkspace(WS, {}, homeWithStore(body))).toBe(false);
    }
    const mixed = homeWithStore(JSON.stringify({ trusted: [null, 42, "", WS] }));
    expect(isTrustedWorkspace(WS, {}, mixed)).toBe(true);
    expect(isTrustedWorkspace("/work/beta", {}, mixed)).toBe(false);
  });

  test("junk home fails closed instead of falling back to the real store", () => {
    for (const junk of [null, 42, {}, "", "///", "a\0b", `/${"a".repeat(5000)}`]) {
      expect(isTrustedWorkspace(WS, {}, junk as never)).toBe(false);
    }
    // Omitted home still means ~/.ra (RA_HOME itself always trusted).
    expect(isTrustedWorkspace(RA_HOME, {})).toBe(true);
  });

  test("entry cap mirrors trust.ts: entries past 1,024 are not honoured", () => {
    const many = Array.from({ length: TRUST_MIRROR_ENTRIES_MAX }, (_, i) => `/w/${i}`);
    const over = homeWithStore(JSON.stringify({ trusted: [...many, WS] }));
    expect(isTrustedWorkspace(WS, {}, over)).toBe(false);
    expect(isTrustedWorkspace("/w/0", {}, over)).toBe(true);
    const atCap = homeWithStore(JSON.stringify({ trusted: [...many.slice(1), WS] }));
    expect(isTrustedWorkspace(WS, {}, atCap)).toBe(true);
    // Huge entry cannot match a huge cwd (path cap on both sides).
    const huge = `/${"x".repeat(100_000)}`;
    const hugeHome = homeWithStore(JSON.stringify({ trusted: [huge] }));
    expect(isTrustedWorkspace(huge, {}, hugeHome)).toBe(false);
  });
});
