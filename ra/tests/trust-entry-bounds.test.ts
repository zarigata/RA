import { afterAll, describe, expect, test } from "bun:test";
import {
  gateProjectOverride, isTrustedWorkspace, loadTrustedWorkspaces,
  trustWorkspace, untrustWorkspace, TRUST_ENTRIES_MAX,
} from "../src/trust.ts";
import { UsageError } from "../src/exit-codes.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const store = () => join(tmp.dir("ra-trust-bounds-"), "trust.json");
const UNTRUSTED = "/tmp/ra-trust-bounds-untrusted-xyz";

describe("trust entry bounds (W1-m)", () => {
  test("corrupt-shape store fails closed, never crashes the gate", () => {
    for (const body of ["null", "123", "[1,2]", '"x"', '{"trusted":"nope"}', '{"trusted":[42,null,"","///"]}']) {
      const p = store();
      writeFileSync(p, body);
      expect(loadTrustedWorkspaces(p)).toEqual([]);
    }
    for (const junk of [null, undefined, 42, "", "a\0b"]) {
      expect(loadTrustedWorkspaces(junk as never)).toEqual([]);
    }
  });

  test("junk cwd/env fail closed; hostile env getter is no opt-in", () => {
    for (const junk of [null, undefined, 42, "", "///", "a\0b", `/${"a".repeat(5000)}`]) {
      expect(isTrustedWorkspace(junk as never, {})).toBe(false);
    }
    expect(isTrustedWorkspace(UNTRUSTED, null as never)).toBe(false);
    expect(isTrustedWorkspace(UNTRUSTED, 42 as never)).toBe(false);
    const hostile = Object.defineProperty({}, "RA_TRUST_WORKSPACE", {
      get() { throw new Error("boom-env"); },
    });
    expect(isTrustedWorkspace(UNTRUSTED, hostile as never)).toBe(false);
    // Exact "1" still opts in; near-misses do not.
    expect(isTrustedWorkspace(UNTRUSTED, { RA_TRUST_WORKSPACE: "1" })).toBe(true);
    expect(isTrustedWorkspace(UNTRUSTED, { RA_TRUST_WORKSPACE: "true" })).toBe(false);
  });

  test("gate strips executable keys unread, even behind hostile getters", () => {
    const hostile = Object.defineProperty({ theme: "x" }, "hooks", {
      enumerable: true, get() { throw new Error("boom-hooks"); },
    });
    const gated = gateProjectOverride(hostile as never, UNTRUSTED, {});
    expect(gated.stripped).toEqual(["hooks"]);
    expect(gated.override).toEqual({ theme: "x" });
    // Junk cwd fails closed (strips), never crashes open.
    expect(gateProjectOverride({ hooks: 1, model: "m" }, null as never, {}).stripped).toEqual(["hooks"]);
    // Canonical stripped order regardless of key order.
    expect(gateProjectOverride({ plugin: 1, mcp: 2, hooks: 3 }, UNTRUSTED, {}).stripped)
      .toEqual(["hooks", "mcp", "plugin"]);
    // Hostile non-executable getter refuses by name.
    const bad = Object.defineProperty({}, "model", {
      enumerable: true, get() { throw new Error("boom-model"); },
    });
    expect(() => gateProjectOverride(bad as never, UNTRUSTED, {})).toThrow(UsageError);
    expect(() => gateProjectOverride(bad as never, UNTRUSTED, {})).toThrow(/key model could not be read/);
  });

  test("junk override refuses by name, never silently mangled", () => {
    for (const junk of [null, undefined, 42, "hooks", ["hooks"]]) {
      expect(() => gateProjectOverride(junk as never, UNTRUSTED, {})).toThrow(UsageError);
    }
  });

  test("trust/untrust junk refuses by name before any write", () => {
    const p = store();
    for (const junk of [null, 42, "", "///", "a\0b", `/${"a".repeat(100_000)}`]) {
      expect(() => trustWorkspace(junk as never, p)).toThrow(UsageError);
      expect(() => untrustWorkspace(junk as never, p)).toThrow(/trust workspace/);
    }
    expect(() => trustWorkspace("/tmp/x", null as never)).toThrow(/trust store path/);
    expect(existsSync(p)).toBe(false); // nothing written
  });

  test("entry cap: load caps, writes refuse whole over cap, normal round-trips byte-identical", () => {
    const p = store();
    const many = Array.from({ length: TRUST_ENTRIES_MAX + 5 }, (_, i) => `/w/${i}`);
    writeFileSync(p, JSON.stringify({ trusted: many }));
    expect(loadTrustedWorkspaces(p)).toHaveLength(TRUST_ENTRIES_MAX);
    const before = readFileSync(p, "utf-8");
    expect(() => trustWorkspace("/w/new", p)).toThrow(/over the 1024-entry cap/);
    expect(() => untrustWorkspace("/w/0", p)).toThrow(/over the 1024-entry cap/);
    expect(readFileSync(p, "utf-8")).toBe(before); // untouched, no sliced write-back

    const q = store();
    trustWorkspace("/work/alpha/", q);
    expect(readFileSync(q, "utf-8")).toBe('{\n  "trusted": [\n    "/work/alpha"\n  ]\n}\n');
    trustWorkspace("/work/alpha", q); // duplicate: no second entry
    expect(loadTrustedWorkspaces(q)).toEqual(["/work/alpha"]);
    expect(untrustWorkspace("/work/alpha/", q)).toBe(true);
    expect(loadTrustedWorkspaces(q)).toEqual([]);
  });
});
