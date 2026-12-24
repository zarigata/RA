// tests/redact-entry-bounds.test.ts — W1-m anubis redact/restore/
// hasSecret entry null/hostile bounds. Pre-fix: junk input raw-threw,
// a pre-existing __VIBEGUARD_0__ collided with the first fresh
// placeholder so restore wrote the secret over innocent text,
// repeated PEM BEGIN with no END was quadratic (480 KB = 3.5 s),
// restore was O(stash x text) with unbounded placeholder
// amplification (16 KB text + 1 MB value -> 1 GB), and an empty
// stash key inserted the secret between every character.
import { describe, expect, test } from "bun:test";
import { redact, restore, hasSecret, REDACT_MAX_CHARS } from "../../anubis/src/redact.ts";

const KEY = "sk-" + "A".repeat(24);

describe("redact entry bounds", () => {
  test("junk input fails closed by name, never throws", () => {
    for (const junk of [null, undefined, 42, {}, { toString: () => KEY }, [KEY]]) {
      const r = redact(junk as never);
      expect(r.text).toBe("[unreadable: non-string input]");
      expect(r.count).toBe(1);
      expect(r.stash.size).toBe(0);
      expect(hasSecret(junk as never)).toBe(true);
    }
    expect(hasSecret("clean text")).toBe(false);
  });

  test("oversize input is a named marker, no partial secret survives", () => {
    const big = "x".repeat(REDACT_MAX_CHARS) + KEY;
    const r = redact(big);
    expect(r.text).toBe(`[truncated: ${big.length} chars]`);
    expect(r.text).not.toContain(KEY);
    expect(r.count).toBe(1);
  });

  test("pre-existing placeholder cannot collide with a fresh one", () => {
    const input = `note __VIBEGUARD_0__ and __VIBEGUARD_7__ key=${KEY}`;
    const r = redact(input);
    expect(r.count).toBe(1);
    expect(r.text).not.toContain(KEY);
    expect(restore(r.text, r.stash)).toBe(input);
    // Index too long to offset safely: escaped, still exact round-trip.
    const huge = `__VIBEGUARD_${"9".repeat(40)}__ k=${KEY}`;
    const r2 = redact(huge);
    expect(r2.count).toBe(1);
    expect(restore(r2.text, r2.stash)).toBe(huge);
  });

  test("PEM block redacts whole (incl. hyphen headers); BEGIN-repeat is not quadratic", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n\n"
      + ("Ab3+/xYz9".repeat(40) + "\n").repeat(10)
      + "-----END RSA PRIVATE KEY-----";
    const r = redact(`before ${pem} after`);
    expect(r.count).toBe(1);
    expect(r.text).not.toContain("Ab3");
    expect(restore(r.text, r.stash)).toBe(`before ${pem} after`);
    const t = Date.now();
    const hostile = redact("-----BEGIN PRIVATE KEY----- x ".repeat(16_000));
    expect(hostile.count).toBe(0);
    expect(Date.now() - t).toBeLessThan(1_000); // pre-fix ~3.5 s
  });

  test("restore honours only a real Map with placeholder keys and string values", () => {
    expect(restore(null as never, new Map())).toBe("[unreadable: non-string input]");
    expect(restore("__VIBEGUARD_0__", null as never)).toBe("__VIBEGUARD_0__");
    expect(restore("__VIBEGUARD_0__", { __VIBEGUARD_0__: KEY } as never)).toBe("__VIBEGUARD_0__");
    const hostile = new Map();
    hostile[Symbol.iterator] = () => { throw new Error("boom-iter"); };
    expect(restore("__VIBEGUARD_0__", hostile as never)).toBe("__VIBEGUARD_0__");
    expect(restore("__VIBEGUARD_0__", new Map([["__VIBEGUARD_0__", { toString: () => KEY } as never]])))
      .toBe("__VIBEGUARD_0__");
    expect(restore("abc", new Map([["", KEY]]))).toBe("abc");
    expect(restore("__VIBEGUARD_9__", new Map([["__VIBEGUARD_0__", KEY]]))).toBe("__VIBEGUARD_9__");
  });

  test("restore is single-pass and output-budgeted; normal round-trip unchanged", () => {
    const many = Array.from({ length: 20_000 }, () => KEY).join(" ");
    const r = redact(many);
    const t = Date.now();
    expect(restore(r.text, r.stash)).toBe(many);
    expect(Date.now() - t).toBeLessThan(1_000); // pre-fix ~3.3 s
    const amp = "__VIBEGUARD_0__ ".repeat(1_000);
    expect(restore(amp, new Map([["__VIBEGUARD_0__", "y".repeat(1_000_000)]])))
      .toBe("[truncated: restore output budget]");
    const plain = redact(`a=${KEY} b=clean`);
    expect(plain.text).toBe("a=__VIBEGUARD_0__ b=clean");
    expect(plain.count).toBe(1);
  });
});
