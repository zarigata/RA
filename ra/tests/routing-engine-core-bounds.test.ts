// W1-m residual: routeIntelligence core null/hostile input bounds.
// Pre-fix: null input/resolved, partial resolved, hostile registry/
// ledger/journal threw raw TypeError/RangeError, and a bogus mode
// string fell through policy checks letting external candidates pass.
// Designed deny/default (PROVISIONAL): absent/malformed resolved =
// local-first, cloud never authorized; unreadable pacing denies.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { CapabilityRegistry } from "../src/capability-registry.ts";
import { resolveIntelligence } from "../src/intelligence-config.ts";
import { candidatePolicyRejection, recordDuty, recordProviderFailure, routeIntelligence } from "../src/routing-engine.ts";
import { LaneLedger } from "../src/usage-lanes.ts";

const N = null as any;
let seq = 0;
function base(over: Record<string, unknown> = {}): any {
  const dir = tmpTracker.dir(`ra-route-bounds-${seq++}-`);
  const config: any = { model: "ollama-lan/qwen3:30b", small_model: "ollama-lan/qwen3:4b" };
  return {
    task: "fix the parser", role: "builder", allowScarab: false,
    resolved: resolveIntelligence(config), config,
    registry: new CapabilityRegistry([]),
    ledger: new LaneLedger(join(dir, "lanes.json")),
    now: 1_700_000_000_000,
    ...over,
  };
}

describe("W1-m routeIntelligence core bounds", () => {
  test("normal input byte-identical decision", () => {
    const d = routeIntelligence(base());
    expect(d.action).toBe("route");
    expect(d.level).toBe("horus");
    expect(d.model).toBe("ollama-lan/qwen3:4b");
    expect(d.reason).toBe(
      "standard engineering task (complexity 0.30); chose ollama-lan/qwen3:4b at horus " +
      "(registry: unmeasured (tier order); routed to local lane (ollama-lan/qwen3:4b))",
    );
    expect(d.journal.inputs).toEqual({
      complexity: 0.3,
      complexitySignals: { taskChars: 14, fileMentions: 0, failureHistory: 0, scarabSignals: "none" },
      failureHistory: 0, mode: "local-first",
    });
    expect(d.journal.at).toBe(new Date(1_700_000_000_000).toISOString());
  });

  test("null/empty/partial input: deny or local default, never throw, never cloud", () => {
    for (const bad of [N, undefined, {}, "x", 42, []]) {
      const d = routeIntelligence(bad);
      expect(d.action).toBe("deny");
      expect(d.model).toBeNull();
      expect(d.journal.inputs?.mode).toBe("local-first");
    }
    // null resolved + real config = config-derived local-first defaults
    const d = routeIntelligence(base({ resolved: N }));
    expect(d.action).toBe("route");
    expect(d.model).toBe("ollama-lan/qwen3:4b");
    // partial resolved (no tiers) denies honestly instead of throwing
    expect(routeIntelligence(base({ resolved: { mode: "hybrid", cloudAuthorized: true } })).action).toBe("deny");
    // null tier slots / non-string tier models
    const tiers = { anubis: N, horus: { model: 42 }, thoth: N, ra: N, scarab: N };
    expect(routeIntelligence(base({ resolved: { ...base().resolved, tiers } })).action).toBe("deny");
  });

  test("bogus mode / hostile policy shapes never authorize external", () => {
    const bogus = { ...base().resolved, mode: "bogus", cloudAuthorized: true };
    const d = routeIntelligence(base({ resolved: bogus, candidates: ["ollama-cloud/big"] }));
    expect(d.journal.inputs?.mode).toBe("local-first");
    expect(d.journal.candidates?.find((c) => c.model === "ollama-cloud/big")?.rejected)
      .toMatch(/cloud not authorized/);
    expect(d.model).not.toBe("ollama-cloud/big");
    expect(candidatePolicyRejection("ollama-cloud/big", N, N)).toMatch(/cloud not authorized/);
    expect(candidatePolicyRejection("ollama-cloud/big", bogus, {})).toMatch(/cloud not authorized/);
    expect(candidatePolicyRejection(N, N, N, N)).toBeNull(); // empty model = local bare id
    // case-hostile privacy still protects a hybrid cloud route
    const hybrid = { ...base().resolved, mode: "hybrid", cloudAuthorized: true };
    const p = routeIntelligence(base({ resolved: hybrid, privacy: "SENSITIVE", candidates: ["ollama-cloud/big"] }));
    expect(p.journal.candidates?.find((c) => c.model === "ollama-cloud/big")?.rejected).toMatch(/privacy/);
    expect(candidatePolicyRejection("ollama-cloud/big", hybrid, {}, { privacy: "SENSITIVE" as any })).toMatch(/privacy/);
  });

  test("hostile scalar/candidate shapes normalize", () => {
    for (const over of [
      { task: 42 }, { role: 42 }, { candidates: "ollama-lan/x" },
      { candidates: [42, N, "", "x".repeat(600)] },
      { now: NaN }, { now: 1e308 }, { now: -5 },
      { failures: NaN, contextTokens: 1e308, estTokens: NaN },
      { failures: -3, contextTokens: -1, estTokens: Infinity },
      { workClass: "bogus" }, { privacy: "bogus" },
      { resolved: { ...base().resolved, minPassAt1: NaN } },
      { task: "x".repeat(200_000) },
    ]) {
      const d = routeIntelligence(base(over));
      expect(["route", "queue", "deny"]).toContain(d.action);
      expect(Number.isNaN(Date.parse(d.journal.at))).toBe(false);
      if (d.model) expect(d.model.startsWith("ollama-cloud/")).toBe(false);
    }
    const capped = routeIntelligence(base({ contextTokens: 1e308 }));
    expect(capped.journal.inputs?.contextTokens).toBe(100_000_000);
    const huge = routeIntelligence(base({ task: "x".repeat(200_000) }));
    expect(huge.journal.inputs?.complexitySignals?.taskChars).toBe(100_000);
  });

  test("hostile registry/ledger/journal delegates", () => {
    // unreadable pacing denies by name, never routes unpaced
    for (const ledger of [N, {}, { state: () => N }, { state: () => { throw new Error("x"); } }]) {
      const d = routeIntelligence(base({ ledger }));
      expect(d.action).toBe("deny");
      expect(d.reason).toMatch(/lane pacing unavailable/);
    }
    // hostile registry = unmeasured, scores never NaN/string fact
    for (const registry of [N, {}, { get: () => { throw new Error("boom"); } },
      { get: () => ({ bestPassAt1: "x", toolCall: { reliability: NaN }, health: 7, costClass: N, contextTokens: "big" }) },
      { get: () => ({ bestPassAt1: 5, toolCall: { reliability: -2 }, health: "ok", costClass: "local", contextTokens: 100000 }) }]) {
      const d = routeIntelligence(base({ registry, contextTokens: 100 }));
      expect(d.action).toBe("route");
      for (const c of d.journal.candidates ?? []) {
        expect(c.score === null || Number.isFinite(c.score)).toBe(true);
      }
      expect(d.reason).not.toMatch(/NaN|undefined/);
    }
    // journal sink failure keeps the in-memory record
    const d = routeIntelligence(base({ journal: { append: () => { throw new Error("disk"); } } }));
    expect(d.action).toBe("route");
    expect(d.journal.kind).toBe("route");
    // duty/failure recorders: null shapes return honest records
    expect(recordDuty(N, N).kind).toBe("duty");
    expect(recordDuty(N, N).model).toBeNull();
    const f = recordProviderFailure(N, N);
    expect(f.kind).toBe("provider-failure");
    expect(f.errorKind).toBe("unknown");
    expect(recordProviderFailure({ taskSummary: "t", model: "m", error: new Error("x"), statePreserved: true }, N).reason)
      .toMatch(/preserved across fallback/);
  });
});
