// tests/cache-routing.test.ts — ROADMAP 504 cache-boundary routing
// + per-turn effort. Pins: mid-prefix switches need a named
// justification or refuse with the re-pay estimate; boundary/same-
// model switches are free; mechanical turns cap at low without
// overriding explicit user effort or leverage roles; recorded-lane
// fixture arithmetic shows re-pay dropping with identical outcomes
// (labelled fixture, never a live pass@1 claim).

import { describe, expect, test } from "bun:test";
import {
  assessModelSwitch, classifyTurn, compareRoutingPolicies,
  prefixFingerprint, prefixTokensEst, turnEffort,
} from "../src/cache-routing.ts";

describe("assessModelSwitch", () => {
  test("same model is not a switch", () => {
    const v = assessModelSwitch({ currentModel: "a", candidateModel: "a", prefixTokensEst: 50_000 });
    expect(v.allowed).toBe(true);
    expect(v.boundary).toBe("same-model");
    expect(v.cacheRepayTokensEst).toBe(0);
  });

  test("switch at a cache boundary pays nothing", () => {
    const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 50_000, atCacheBoundary: true });
    expect(v.allowed).toBe(true);
    expect(v.boundary).toBe("cache-boundary");
    expect(v.cacheRepayTokensEst).toBe(0);
    expect(v.justification).toBe("cache-boundary");
  });

  test("empty prefix is a boundary even without the flag", () => {
    const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 0 });
    expect(v.allowed).toBe(true);
    expect(v.boundary).toBe("cache-boundary");
  });

  test("forced mid-cache switch without justification is refused and named", () => {
    const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 42_000 });
    expect(v.allowed).toBe(false);
    expect(v.boundary).toBe("mid-prefix");
    expect(v.cacheRepayTokensEst).toBe(42_000);
    expect(v.reason).toContain("refused");
    expect(v.reason).toContain("42,000");
    expect(v.justification).toBeUndefined();
  });

  test("mid-prefix switch with named justification is allowed and recorded", () => {
    for (const j of ["provider-failure", "quota-exhausted", "policy-denial", "user-pin", "escalation"]) {
      const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 10_000, justification: j });
      expect(v.allowed).toBe(true);
      expect(v.justification).toBe(j as never);
      expect(v.cacheRepayTokensEst).toBe(10_000);
      expect(v.reason).toContain(j);
    }
  });

  test("hostile justification strings never count", () => {
    for (const j of ["because", "cache-boundary", "", "PROVIDER-FAILURE", " provider-failure", "x".repeat(5000)]) {
      const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: 10_000, justification: j });
      expect(v.allowed).toBe(false);
    }
  });

  test("hostile prefix sizes degrade to boundary, never negative re-pay", () => {
    for (const n of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      const v = assessModelSwitch({ currentModel: "a", candidateModel: "b", prefixTokensEst: n });
      expect(v.cacheRepayTokensEst).toBe(0);
      expect(v.allowed).toBe(true);
    }
  });
});

describe("prefix fingerprint / estimate", () => {
  test("fingerprint is stable, content-sensitive, and stores no content", () => {
    const msgs = [{ role: "system", content: "secret-ish prompt" }, { role: "user", content: "task" }];
    const fp = prefixFingerprint(msgs);
    expect(fp).toBe(prefixFingerprint(msgs));
    expect(fp).toHaveLength(16);
    expect(fp).not.toContain("secret");
    expect(prefixFingerprint([{ role: "system", content: "other" }])).not.toBe(fp);
    expect(prefixTokensEst(msgs)).toBe(Math.ceil((17 + 4) / 4));
    expect(prefixTokensEst([])).toBe(0);
  });
});

describe("per-turn effort tiers", () => {
  test("first turn is planning, never cheap", () => {
    expect(classifyTurn({ step: 0 }).kind).toBe("planning");
    const t = turnEffort({ baseLevel: "high", kind: "planning", why: "first" });
    expect(t.level).toBe("high");
    expect(t.capped).toBe(false);
  });

  test("repair-rejection and bookkeeping turns are mechanical and cap at low", () => {
    const repair = classifyTurn({ step: 3, prevVerb: "edit", prevNote: "Error: tool call rejected. Emit exactly one clean tool call using the grammar." });
    expect(repair.kind).toBe("mechanical");
    const capped = turnEffort({ baseLevel: "medium", kind: repair.kind, why: repair.why });
    expect(capped.level).toBe("low");
    expect(capped.capped).toBe(true);
    expect(capped.label).toContain("per-turn tier");
    for (const verb of ["todo", "bash_poll"]) {
      expect(classifyTurn({ step: 2, prevVerb: verb, prevNote: "ok" }).kind).toBe("mechanical");
    }
  });

  test("failed or mutating turns stay standard; unknown verbs stay standard", () => {
    expect(classifyTurn({ step: 2, prevVerb: "todo", prevNote: "Error: nope" }).kind).toBe("standard");
    expect(classifyTurn({ step: 2, prevVerb: "edit", prevNote: "edited" }).kind).toBe("standard");
    expect(classifyTurn({ step: 2, prevVerb: "read", prevNote: "contents" }).kind).toBe("standard");
    expect(classifyTurn({ step: 2 }).kind).toBe("standard");
  });

  test("explicit user effort and leverage roles are never capped; tier never raises", () => {
    const user = turnEffort({ baseLevel: "high", kind: "mechanical", why: "x", explicitUserEffort: true });
    expect(user.level).toBe("high");
    expect(user.capped).toBe(false);
    const lev = turnEffort({ baseLevel: "max", kind: "mechanical", why: "x", leverageRole: true });
    expect(lev.level).toBe("max");
    const already = turnEffort({ baseLevel: "none", kind: "mechanical", why: "x" });
    expect(already.level).toBe("none");
    expect(already.capped).toBe(false);
  });
});

describe("recorded-lane policy comparison (fixture arithmetic)", () => {
  test("cache-boundary routing cuts re-pay vs spawn granularity, outcomes identical", () => {
    // Recorded turns: router wants b mid-prefix (unjustified), keeps
    // wanting b, boundary arrives (compaction), then wants a again
    // mid-prefix with a provider-failure justification.
    const turns = [
      { model: "a", prefixTokensEst: 1_000, passed: true },
      { model: "b", prefixTokensEst: 20_000, passed: true },
      { model: "b", prefixTokensEst: 24_000, passed: false },
      { model: "b", prefixTokensEst: 3_000, atCacheBoundary: true, passed: true },
      { model: "a", prefixTokensEst: 30_000, justification: "provider-failure", passed: true },
    ];
    const cmp = compareRoutingPolicies(turns);
    expect(cmp.turns).toBe(5);
    expect(cmp.passed).toBe(4);
    // Spawn granularity: switches at turns 2 and 5, both mid-prefix.
    expect(cmp.switches.spawnGranularity).toBe(2);
    expect(cmp.cacheRepayTokensEst.spawnGranularity).toBe(50_000);
    // Cache-boundary: b deferred to the boundary (free), a justified.
    expect(cmp.deferredSwitches).toBe(2);
    expect(cmp.switches.cacheBoundary).toBe(2);
    expect(cmp.cacheRepayTokensEst.cacheBoundary).toBe(30_000);
    expect(cmp.cacheRepayTokensEst.cacheBoundary).toBeLessThan(cmp.cacheRepayTokensEst.spawnGranularity);
    expect(cmp.label).toContain("not a live pass@1 claim");
  });

  test("no switches wanted = no re-pay under either policy; empty is safe", () => {
    const cmp = compareRoutingPolicies([
      { model: "a", prefixTokensEst: 5_000, passed: true },
      { model: "a", prefixTokensEst: 9_000, passed: true },
    ]);
    expect(cmp.switches).toEqual({ spawnGranularity: 0, cacheBoundary: 0 });
    expect(cmp.cacheRepayTokensEst).toEqual({ spawnGranularity: 0, cacheBoundary: 0 });
    expect(compareRoutingPolicies([]).turns).toBe(0);
  });
});
