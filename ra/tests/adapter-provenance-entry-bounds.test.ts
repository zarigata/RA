// tests/adapter-provenance-entry-bounds.test.ts — W1-m delegate
// beyond provider-compat: bench/adapter-provenance.ts entry bounds.
// Hostile shapes broke the module's own contract: a __proto__ leg
// was silently dropped by resolve (adapter provenance laundered
// into a plain run), throwing getters raw-threw out of all three
// exports, junk rows smuggled ESC/huge labels through the resume
// key, and errors echoed raw hostile names. Valid maps/summaries
// must stay byte-identical. Recorded lane only — no paid runs.

import { describe, expect, test } from "bun:test";
import {
  adapterProvenanceKey,
  adapterReadingFromSummary,
  resolveAdapterProvenance,
} from "../src/bench/adapter-provenance.ts";

const VALID = { generic: { adapterId: "adapted-1", trainingHarness: "codex" } };
const ESC = "\u001b[31mEVIL\nfake log line";

describe("resolveAdapterProvenance entry bounds", () => {
  test("valid map passes through byte-identical; undefined stays plain", () => {
    expect(resolveAdapterProvenance(undefined, ["generic"])).toBeUndefined();
    expect(resolveAdapterProvenance(VALID, ["generic"])).toEqual(VALID);
  });

  test("prototype-polluting legs refuse by name, never silently dropped", () => {
    for (const leg of ["__proto__", "constructor", "prototype"]) {
      const input = JSON.parse(`{"${leg}":{"adapterId":"a","trainingHarness":"h"}}`);
      expect(() => resolveAdapterProvenance(input, [leg, "generic"])).toThrow(/reserved name/);
    }
    // And the plain object prototype is untouched afterwards.
    expect(({} as Record<string, unknown>).adapterId).toBeUndefined();
  });

  test("error echoes are control-stripped and capped", () => {
    const grab = (fn: () => unknown): string => {
      try { fn(); } catch (e) { return (e as Error).message; }
      throw new Error("expected throw");
    };
    const legMsg = grab(() => resolveAdapterProvenance({ [ESC]: VALID.generic }, ["generic"]));
    expect(legMsg).not.toContain("\u001b");
    expect(legMsg).not.toContain("\n");
    const extraMsg = grab(() =>
      resolveAdapterProvenance({ generic: { ...VALID.generic, [ESC]: 1, ["x".repeat(50_000)]: 2 } }, ["generic"]));
    expect(extraMsg).not.toContain("\u001b");
    expect(extraMsg.length).toBeLessThan(300);
    const profilesMsg = grab(() =>
      resolveAdapterProvenance({ nope: VALID.generic }, Array.from({ length: 5_000 }, (_, i) => `profile-${i}\u001b`)));
    expect(profilesMsg).not.toContain("\u001b");
    expect(profilesMsg.length).toBeLessThan(600);
    expect(profilesMsg).toContain("more");
  });

  test("junk profileIds and throwing getters are named refusals, not raw throws", () => {
    expect(() => resolveAdapterProvenance(VALID, null as never)).toThrow(/not a profile in this run/);
    expect(() => resolveAdapterProvenance(VALID, "generic" as never)).toThrow(/adapterProvenance/);
    expect(() => resolveAdapterProvenance({ get generic() { throw new Error("boom"); } }, ["generic"]))
      .toThrow(/unreadable/);
    expect(() => resolveAdapterProvenance(
      { generic: { get adapterId() { throw new Error("boom"); }, trainingHarness: "h" } }, ["generic"]))
      .toThrow(/adapterId/);
  });
});

describe("adapterProvenanceKey entry bounds", () => {
  test("valid key byte-identical; plain stays empty", () => {
    expect(adapterProvenanceKey(undefined)).toBe("");
    expect(adapterProvenanceKey(VALID)).toBe("generic=adapted-1@codex");
  });

  test("junk rows key as unreadable, never throw, never the plain key", () => {
    expect(adapterProvenanceKey({ a: null } as never)).toBe("a=(unreadable)");
    expect(adapterProvenanceKey({ get a() { throw new Error("boom"); } } as never)).toBe("a=(unreadable)");
    expect(adapterProvenanceKey([{ adapterId: "a", trainingHarness: "h" }] as never)).toBe("(invalid)");
    const smuggled = adapterProvenanceKey(
      { a: { adapterId: ESC, trainingHarness: "x".repeat(50_000) } } as never);
    expect(smuggled).toBe("a=(unreadable)");
  });

  test("huge maps are capped with an overflow marker", () => {
    const huge = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, i) => [`leg${i}`, { adapterId: "a", trainingHarness: "h" }]));
    const key = adapterProvenanceKey(huge);
    expect(key.length).toBeLessThan(2_000);
    expect(key).toContain("more legs");
  });
});

describe("adapterReadingFromSummary entry bounds", () => {
  test("valid readings unchanged", () => {
    expect(adapterReadingFromSummary({}, "generic")).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary({ adapterProvenance: VALID }, "generic"))
      .toEqual({ kind: "named", adapterId: "adapted-1", trainingHarness: "codex" });
    expect(adapterReadingFromSummary({ adapterProvenance: VALID }, "other")).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary({ adapterProvenance: { generic: "junk" } }, "generic"))
      .toEqual({ kind: "unnamed" });
  });

  test("inherited names are plain legs, own __proto__ still reads", () => {
    expect(adapterReadingFromSummary({ adapterProvenance: {} }, "__proto__")).toEqual({ kind: "none" });
    expect(adapterReadingFromSummary({ adapterProvenance: {} }, "constructor")).toEqual({ kind: "none" });
    const own = JSON.parse('{"adapterProvenance":{"__proto__":{"adapterId":"a","trainingHarness":"h"}}}');
    expect(adapterReadingFromSummary(own, "__proto__"))
      .toEqual({ kind: "named", adapterId: "a", trainingHarness: "h" });
  });

  test("throwing getters fail closed to unnamed, never raw-throw", () => {
    expect(adapterReadingFromSummary({ get adapterProvenance() { throw new Error("boom"); } }, "generic"))
      .toEqual({ kind: "unnamed" });
    expect(adapterReadingFromSummary(
      { adapterProvenance: { get generic() { throw new Error("boom"); } } }, "generic"))
      .toEqual({ kind: "unnamed" });
    expect(adapterReadingFromSummary(
      { adapterProvenance: { generic: { get adapterId() { throw new Error("boom"); }, trainingHarness: "h" } } },
      "generic")).toEqual({ kind: "unnamed" });
    expect(adapterReadingFromSummary({ adapterProvenance: VALID }, null as never))
      .toEqual({ kind: "unnamed" });
    expect(adapterReadingFromSummary({ adapterProvenance: VALID }, "")).toEqual({ kind: "unnamed" });
  });
});
