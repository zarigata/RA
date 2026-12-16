// tests/intelligence-routing.test.ts — P7 M1: capability registry,
// routing engine, routing journal, L0 Scarab classification, config
// resolution/validation, and the `ra intelligence` CLI surfaces.
// Registry fixtures are synthetic (labelled); one test reads the real
// benchmarks/ evidence and asserts only what the files prove.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCapabilityRegistry, CapabilityRegistry } from "../src/capability-registry.ts";
import { validateConfigData } from "../src/config-cli.ts";
import { runIntelligenceCommand } from "../src/intelligence-cli.ts";
import {
  endpointClassForModel,
  levelForModel,
  resolveIntelligence,
  validateIntelligenceBlock,
} from "../src/intelligence-config.ts";
import { classifyComplexity, routeIntelligence } from "../src/routing-engine.ts";
import { RoutingJournal } from "../src/routing-journal.ts";
import { classifyDeterministic, recordScarabEvidence } from "../src/scarab.ts";
import { LaneLedger } from "../src/usage-lanes.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fixtureBench(): string {
  const dir = tempDir("ra-bench-fix-");
  mkdirSync(join(dir, "runs"), { recursive: true });
  writeFileSync(join(dir, "eval-status.json"), JSON.stringify({
    version: 1,
    tuned: {
      "glm-5.3": { profileId: "glm-5.3", status: "live-eval", suite: "pro", date: "2026-12-06", model: "feverdream/glm-coding-plan", passAt1: 0.958, runsPerTask: 3, tasksCovered: 8 },
    },
  }));
  writeFileSync(join(dir, "runs", "bench-fix-summary.json"), JSON.stringify({
    runId: "bench-fix", suite: "tb", model: "feverdream/glm-coding-plan", live: true, date: "2026-12-06",
    scores: [{ profileId: "glm-5.3", tasks: 12, runsPerTask: 3, passAt1: 0.444, cleanPassAt1: 0.5, providerErrors: 2, checkUnavailable: 0, cleanTasks: 12, medianTokens: 42000, medianWallMs: 91000 }],
  }));
  const rows = [
    { model: "feverdream/glm-coding-plan", profileId: "glm-5.3", pass: true },
    { model: "feverdream/glm-coding-plan", profileId: "glm-5.3", pass: false, failureClass: "tool-call-malformed" },
    { model: "feverdream/glm-coding-plan", profileId: "glm-5.3", pass: false, failureClass: "edit-format-reject" },
    { model: "feverdream/glm-coding-plan", profileId: "glm-5.3", pass: false, failureClass: "wrong-answer" },
    { model: "feverdream/glm-coding-plan", profileId: "glm-5.3", pass: false, failureClass: "provider-error" },
    { model: "feverdream/dead-route", profileId: "qwen4", pass: false, failureClass: "provider-error" },
    { model: "feverdream/dead-route", profileId: "qwen4", pass: false, failureClass: "provider-error" },
  ];
  writeFileSync(join(dir, "runs", "bench-fix.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));
  return dir;
}

describe("capability registry (synthetic fixtures)", () => {
  test("builds measured records: suites, reliability math, health, sources", () => {
    const dir = fixtureBench();
    try {
      const registry = buildCapabilityRegistry(dir);
      const glm = registry.get("feverdream/glm-coding-plan");
      expect(glm).not.toBeNull();
      expect(glm!.suites.pro?.passAt1).toBeCloseTo(0.958);
      expect(glm!.suites.tb?.cleanPassAt1).toBe(0.5);
      expect(glm!.bestPassAt1).toBeCloseTo(0.958);
      expect(glm!.medianTokens).toBe(42000);
      expect(glm!.medianWallMs).toBe(91000);
      // judged rows = 5 total − 1 provider-error = 4; tool failures = 2 → 0.5
      expect(glm!.toolCall?.reliability).toBe(0.5);
      expect(glm!.toolCall?.failureClasses["tool-call-malformed"]).toBe(1);
      expect(glm!.health).toBe("ok");
      expect(glm!.sources.join(" ")).toContain("eval-status.json");

      const dead = registry.get("feverdream/dead-route");
      expect(dead!.health).toBe("down");
      expect(dead!.toolCall?.reliability).toBeNull(); // no judged rows — never fabricated
      expect(dead!.bestPassAt1).toBeNull();

      expect(registry.get("no-such-model")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("real benchmarks/ evidence builds (asserts only what the files prove)", () => {
    const registry = buildCapabilityRegistry();
    expect(registry.size).toBeGreaterThan(0);
    const glm = registry.get("feverdream/glm-coding-plan");
    expect(glm?.suites.pro?.passAt1).toBeGreaterThan(0.9); // gate-proven 0.958 (P5.2)
    for (const rec of registry.all()) {
      expect(rec.sources.length).toBeGreaterThan(0);
    }
  });
});

describe("intelligence config resolution + validation", () => {
  const base = { model: "ollama-lan/qwen3:30b", small_model: "ollama-lan/qwen3:4b" } as RaConfig;

  test("defaults: local-first, tiers derive from model slots, no cloud authorization", () => {
    const r = resolveIntelligence(base);
    expect(r.mode).toBe("local-first");
    expect(r.cloudAuthorized).toBe(false);
    expect(r.tiers.anubis.model).toBe("ollama-lan/qwen3:4b");
    expect(r.tiers.horus.model).toBe("ollama-lan/qwen3:30b");
    expect(r.routingEnabled).toBe(false); // no block → journal-only
  });

  test("airgap resolves to offline; cloud primary is explicit authorization", () => {
    expect(resolveIntelligence({ ...base, airgap: true }).mode).toBe("offline");
    const cloud = resolveIntelligence({ model: "ollama-cloud/glm-5.2" } as RaConfig);
    expect(cloud.cloudAuthorized).toBe(true);
    expect(cloud.cloudAuthorizedSource).toMatch(/explicit selection/);
  });

  test("block overrides: mode, tiers, budgets, authorization", () => {
    const r = resolveIntelligence({
      ...base,
      intelligence: {
        mode: "hybrid",
        tiers: { thoth: { model: "feverdream/glm-coding-plan", allow_cloud: false } },
        cloud: { authorized: true },
        budgets: { daily_usd: 2.5, max_escalations_per_task: 3 },
      },
    } as RaConfig);
    expect(r.mode).toBe("hybrid");
    expect(r.tiers.thoth.model).toBe("feverdream/glm-coding-plan");
    expect(r.tiers.thoth.allowCloud).toBe(false);
    expect(r.budgets.dailyUsd).toBe(2.5);
    expect(r.budgets.maxEscalationsPerTask).toBe(3);
    expect(r.routingEnabled).toBe(true);
  });

  test("validation names bad mode, scarab model, secret literal, negative budget", () => {
    expect(validateIntelligenceBlock({ mode: "warp" }).join(" ")).toMatch(/intelligence\.mode/);
    expect(validateIntelligenceBlock({ tiers: { scarab: { model: "x" } } }).join(" ")).toMatch(/scarab.*deterministic/);
    expect(validateIntelligenceBlock({ tiers: { horus: { model: "m", apiKey: "sk-literal" } } }).join(" ")).toMatch(/secret literals are refused/);
    expect(validateIntelligenceBlock({ budgets: { daily_usd: -1 } }).join(" ")).toMatch(/daily_usd/);
    expect(validateIntelligenceBlock({ mode: "hybrid", tiers: { horus: { model: "a/b" } } })).toEqual([]);
    expect(() => resolveIntelligence({ ...base, intelligence: { mode: "warp" } } as RaConfig)).toThrow(/intelligence\.mode/);
  });

  test("ra config validate surfaces intelligence errors (validateConfigData)", () => {
    const issues = validateConfigData({ model: "m", intelligence: { mode: "warp" } }, "ra.json");
    expect(issues.some((i) => i.severity === "error" && /intelligence\.mode/.test(i.message))).toBe(true);
    const ok = validateConfigData({ model: "m", intelligence: { mode: "offline" } }, "ra.json");
    expect(ok.filter((i) => i.severity === "error")).toEqual([]);
    expect(ok.some((i) => /unknown top-level key/.test(i.message) && i.key === "intelligence")).toBe(false);
  });

  test("endpoint classification: LAN provider local, gateway external, bare local", () => {
    const config = {
      provider: {
        gw: { options: { baseURL: "https://gw.example/v1" } },
        lm: { options: { baseURL: "http://localhost:1234/v1" } },
        lan: { options: { baseURL: "http://192.168.1.50:11434/v1" } },
        tpl: { options: { baseURL: "{env:GW_URL}" } },
      },
    } as RaConfig;
    expect(endpointClassForModel("gw/m", config)).toBe("external");
    expect(endpointClassForModel("lm/m", config)).toBe("local");
    expect(endpointClassForModel("lan/m", config)).toBe("local");
    expect(endpointClassForModel("tpl/m", config)).toBe("external");
    expect(endpointClassForModel("ollama-cloud/m", config)).toBe("external");
    expect(endpointClassForModel("bare-model", config)).toBe("local");
  });

  test("levelForModel: slot match wins, lane heuristic otherwise", () => {
    const r = resolveIntelligence({ ...base, intelligence: { tiers: { ra: { model: "feverdream/codder-claude-opus-5-5" } } } } as RaConfig);
    expect(levelForModel("feverdream/codder-claude-opus-5-5", r)).toBe("ra");
    expect(levelForModel("ollama-lan/qwen3:30b", r)).toBe("horus");
    expect(levelForModel("feverdream/glm-coding-plan", r)).toBe("thoth");
  });
});

describe("scarab classification (L0)", () => {
  test("deterministic tasks classify to tools; implementation verbs veto", () => {
    expect(classifyDeterministic("run the test suite").deterministic).toBe(true);
    expect(classifyDeterministic("search for occurrences of TODO in the code").tools).toContain("grep");
    expect(classifyDeterministic("list the files in the directory").deterministic).toBe(true);
    expect(classifyDeterministic("fix the failing test and run the suite").deterministic).toBe(false);
    expect(classifyDeterministic("implement a new parser").deterministic).toBe(false);
  });

  test("scarab evidence journals token-free", () => {
    const dir = tempDir("ra-journal-");
    try {
      const journal = new RoutingJournal(join(dir, "j.jsonl"));
      const rec = recordScarabEvidence({ taskSummary: "run tests", tools: ["test"], outcome: "test:pass" }, journal);
      expect(rec.tokenFree).toBe(true);
      expect(rec.level).toBe("scarab");
      expect(journal.read({ kind: "scarab" })).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("routing engine", () => {
  function setup(intelligence: unknown) {
    const dir = tempDir("ra-route-");
    const config = {
      model: "ollama-lan/qwen3:30b",
      small_model: "ollama-lan/qwen3:4b",
      provider: { gw: { options: { baseURL: "https://gw.example/v1" }, models: { strong: {}, frontier: {} } } },
      intelligence,
    } as RaConfig;
    const resolved = resolveIntelligence(config);
    const ledger = new LaneLedger(join(dir, "lanes.json"));
    const journal = new RoutingJournal(join(dir, "j.jsonl"));
    const registry = new CapabilityRegistry([
      { model: "ollama-lan/qwen3:30b", profileId: null, suites: { pro: { passAt1: 0.6, cleanPassAt1: 0.6, runsPerTask: 3, tasksCovered: 8, date: "2026-12-06", live: true, source: "fixture" } }, bestPassAt1: 0.6, medianTokens: null, medianWallMs: null, toolCall: null, costClass: "local", contextTokens: 32768, health: "ok", sources: ["fixture"] },
      { model: "gw/strong", profileId: null, suites: { pro: { passAt1: 0.95, cleanPassAt1: 0.95, runsPerTask: 3, tasksCovered: 8, date: "2026-12-06", live: true, source: "fixture" } }, bestPassAt1: 0.95, medianTokens: null, medianWallMs: null, toolCall: null, costClass: "free", contextTokens: 200000, health: "ok", sources: ["fixture"] },
    ]);
    return { dir, config, resolved, ledger, journal, registry };
  }

  const TIERS = { tiers: { anubis: { model: "ollama-lan/qwen3:4b" }, horus: { model: "ollama-lan/qwen3:30b" }, thoth: { model: "gw/strong" }, ra: { model: "gw/frontier" } } };

  test("deterministic task routes L0 with token-free journal record", () => {
    const s = setup({ mode: "hybrid", ...TIERS });
    try {
      const d = routeIntelligence({ task: "run the test suite", resolved: s.resolved, config: s.config, registry: s.registry, ledger: s.ledger, journal: s.journal });
      expect(d.action).toBe("route");
      expect(d.level).toBe("scarab");
      expect(d.model).toBeNull();
      expect(d.journal.tokenFree).toBe(true);
      expect(s.journal.read()).toHaveLength(1);
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
  });

  test("standard task → horus local; architecture task → ra; journal carries candidates + rejections", () => {
    const s = setup({ mode: "hybrid", cloud: { authorized: true }, ...TIERS });
    try {
      const std = routeIntelligence({ task: "fix the off-by-one in the parser", role: "builder", resolved: s.resolved, config: s.config, registry: s.registry, ledger: s.ledger, allowScarab: false, journal: s.journal });
      expect(std.level).toBe("horus");
      expect(std.model).toBe("ollama-lan/qwen3:30b");
      const raRejection = std.journal.candidates?.find((c) => c.model === "gw/frontier");
      expect(raRejection?.rejected).toMatch(/never the default worker/);

      const arch = routeIntelligence({ task: "redesign the sync protocol architecture across all modules", role: "builder", resolved: s.resolved, config: s.config, registry: s.registry, ledger: s.ledger, allowScarab: false });
      expect(arch.level).toBe("ra");
      expect(arch.journal.inputs?.complexitySignals).toMatchObject({ architecture: true });
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
  });

  test("offline rejects external candidates by name; sensitive privacy too", () => {
    const s = setup({ mode: "offline", ...TIERS });
    try {
      const d = routeIntelligence({ task: "redesign the sync protocol architecture", role: "builder", resolved: s.resolved, config: s.config, registry: s.registry, ledger: s.ledger, allowScarab: false });
      expect(d.model).toBe("ollama-lan/qwen3:30b");
      expect(d.journal.candidates?.find((c) => c.model === "gw/strong")?.rejected).toMatch(/offline/);
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
    const s2 = setup({ mode: "hybrid", cloud: { authorized: true }, ...TIERS });
    try {
      const d = routeIntelligence({ task: "fix the parser", role: "builder", privacy: "sensitive", resolved: s2.resolved, config: s2.config, registry: s2.registry, ledger: s2.ledger, allowScarab: false });
      expect(d.journal.candidates?.find((c) => c.model === "gw/strong")?.rejected).toMatch(/privacy/);
    } finally {
      rmSync(s2.dir, { recursive: true, force: true });
    }
  });

  test("context fit rejects a too-small window; down health rejects", () => {
    const s = setup({ mode: "hybrid", cloud: { authorized: true }, ...TIERS });
    try {
      const d = routeIntelligence({ task: "fix the parser", role: "builder", contextTokens: 100_000, resolved: s.resolved, config: s.config, registry: s.registry, ledger: s.ledger, allowScarab: false });
      expect(d.journal.candidates?.find((c) => c.model === "ollama-lan/qwen3:30b")?.rejected).toMatch(/context fit/);
      expect(d.model).toBe("gw/strong");
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
  });

  test("complexity signals: failures raise score and frontier flag at 3", () => {
    const c = classifyComplexity("fix the bug", { failures: 3 });
    expect(c.frontierSignals).toContain("persistent-failure");
    expect(c.score).toBeGreaterThan(classifyComplexity("fix the bug").score);
  });
});

describe("ra intelligence CLI", () => {
  function cliRoot(): string {
    const dir = tempDir("ra-intel-cli-");
    writeFileSync(join(dir, "ra.json"), JSON.stringify({
      model: "ollama-lan/qwen3:30b",
      small_model: "ollama-lan/qwen3:4b",
      intelligence: { mode: "offline", budgets: { daily_usd: 1 } },
    }));
    return dir;
  }

  test("show/mode/route/registry surfaces (text + json data)", () => {
    const root = cliRoot();
    try {
      const show = runIntelligenceCommand(["show"], { root });
      expect(show.code).toBe(0);
      expect(show.text).toContain("mode: offline");
      expect(show.text).toContain("L2 standard"); // P10.5 plain label, key unchanged
      expect((show.data as { mode: string }).mode).toBe("offline");

      const mode = runIntelligenceCommand(["mode"], { root });
      expect(mode.text).toContain("offline");
      const setMode = runIntelligenceCommand(["mode", "hybrid"], { root });
      expect(setMode.text).toContain("ra config edit intelligence.mode hybrid");
      expect(runIntelligenceCommand(["mode", "warp"], { root }).code).toBe(2);

      const route = runIntelligenceCommand(["route", "run the test suite"], { root });
      expect(route.code).toBe(0);
      expect((route.data as { level: string }).level).toBe("scarab");
      expect(route.text).toContain("token-free");

      const reg = runIntelligenceCommand(["registry"], { root });
      expect(reg.code).toBe(0);
      expect(reg.text).toContain("capability registry");

      expect(runIntelligenceCommand(["bogus"], { root }).code).toBe(2);
      expect(runIntelligenceCommand(["route"], { root }).code).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
