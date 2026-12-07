// tests/observability.test.ts — P7 M5: observability (§15).
// Snapshot built from real journal/registry/store data (seeded
// fixtures, labelled), Board Intelligence section + Band strip
// render it, CLI observe/tribunal/providers/hardware surfaces work.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityRegistry } from "../src/capability-registry.ts";
import { ExperienceStore } from "../src/experience-store.ts";
import { resolveIntelligence } from "../src/intelligence-config.ts";
import { runIntelligenceCommand } from "../src/intelligence-cli.ts";
import { buildIntelligenceSnapshot, formatIntelligenceSnapshot } from "../src/observability.ts";
import { recordProviderHealth } from "../src/provider-health.ts";
import { RoutingJournal, setSharedRoutingJournal } from "../src/routing-journal.ts";
import { AgentTreeStore, buildBoardState, renderBoard, renderIntelligence } from "../src/server/web.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function obsConfig(): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: "http://localhost:9/v1" } } },
    capability_router: { enabled: false },
    intelligence: {
      mode: "hybrid",
      tiers: { horus: { model: "fakelan/tiny" }, thoth: { model: "fakelan/big" } },
      cloud: { authorized: true },
      verification: { command: "test -f fixed.txt" },
      budgets: { task_usd: 1 },
    },
  } as RaConfig;
}

function seedJournal(dir: string): RoutingJournal {
  const journal = new RoutingJournal(join(dir, "journal.jsonl"));
  journal.append({
    id: "rj-seed-1", at: "2026-12-07T01:00:00.000Z", kind: "route", taskSummary: "[seeded] fix the parser",
    level: "horus", model: "fakelan/tiny", reason: "[seeded] local horus has measured evidence",
    candidates: [{ model: "fakelan/tiny", level: "horus", score: 0.8 }, { model: "fakelan/big", level: "thoth", score: 0.9, rejected: "cloud not justified yet" }],
    chosen: "fakelan/tiny",
  });
  journal.append({
    id: "rj-seed-2", at: "2026-12-07T01:05:00.000Z", kind: "escalation", taskSummary: "[seeded] fix the parser",
    level: "thoth", model: "fakelan/big", reason: "[seeded] repeated fingerprint stall",
    escalation: { trigger: "repeated-fingerprint", previousModel: "fakelan/tiny", previousLevel: "horus", selectedModel: "fakelan/big", selectedLevel: "thoth", fingerprintHash: "abc123", fingerprintCount: 3, estimatedCostUsd: 0.01 },
  });
  journal.append({
    id: "rj-seed-3", at: "2026-12-07T01:06:00.000Z", kind: "escalation-outcome", taskSummary: "[seeded] fix the parser",
    level: "horus", model: "fakelan/tiny", reason: "[seeded] resolved locally after mentor guidance",
    escalation: { trigger: "repeated-fingerprint", previousModel: "fakelan/tiny", previousLevel: "horus", escalationId: "rj-seed-2", resolved: true },
  });
  journal.append({
    id: "rj-seed-4", at: "2026-12-07T01:07:00.000Z", kind: "memory-hit", taskSummary: "[seeded] fix the parser again",
    level: "horus", model: "fakelan/tiny", reason: "[seeded] experience answered before escalation",
    memory: { experienceId: "exp-seed-1", score: 0.92, applied: true, strategySummary: "[seeded] re-read file before EDIT" },
  });
  journal.append({
    id: "rj-seed-5", at: "2026-12-07T01:08:00.000Z", kind: "tribunal", taskSummary: "[seeded] fix the parser",
    level: "scarab", model: null, tokenFree: true, reason: "[seeded] tribunal PASS",
    tribunal: { verdict: "pass", builderModel: "tiny", roles: [{ role: "code", status: "pass", findings: [] }, { role: "testing", status: "pass", findings: [] }, { role: "security", status: "pass", findings: [] }, { role: "visual", status: "not-applicable", findings: [] }] },
  });
  journal.append({
    id: "rj-seed-6", at: "2026-12-07T01:09:00.000Z", kind: "completion-rejected", taskSummary: "[seeded] fix the parser",
    level: "horus", model: "fakelan/tiny", reason: "[seeded] false completion rejected",
  });
  return journal;
}

describe("intelligence snapshot (§15)", () => {
  test("snapshot traces every field to journal/registry/store evidence", () => {
    const dir = tempDir("ra-obs-");
    try {
      const journal = seedJournal(dir);
      const healthPath = join(dir, "health.jsonl");
      recordProviderHealth({ provider: "fakelan", at: "2026-12-07T00:00:00.000Z", ok: true, source: "probe", detail: "[seeded] 2 models" }, healthPath);
      const store = new ExperienceStore(join(dir, "experience.jsonl"));
      store.recordVerified({
        problemCategory: "test-failure", description: "[seeded] parser fix", rootCause: "anchor", successfulStrategy: "re-read first",
        verifiedSolution: "fixed", testProcedure: "bun test", modelUsed: "fakelan/tiny", evidenceRefs: ["rj-seed-3"],
        verification: { testsPassed: true, method: "command", detail: "ok" },
        provenance: { source: "seeded-test", taskSummary: "parser", model: "fakelan/tiny" },
      });
      const registry = new CapabilityRegistry([{
        model: "fakelan/tiny", profileId: null, suites: {}, bestPassAt1: 0.833, medianTokens: 1000, medianWallMs: 5000,
        toolCall: null, costClass: "local", contextTokens: 32768, health: "ok", sources: ["seeded-test"],
      }]);
      const snap = buildIntelligenceSnapshot({
        config: obsConfig(),
        resolved: resolveIntelligence(obsConfig()),
        journal,
        registry,
        budgetState: { task: { usd: 0.02, tokens: 5000, escalations: 1 }, daily: { usd: 0.02 }, monthly: { usd: 0.02 } },
        lanes: [{ lane: "local", usedTokens: 5000, capTokens: 100000, fraction: 0.05, requests: 3 }],
        experienceStore: store,
        healthPath,
        now: Date.parse("2026-12-07T02:00:00.000Z"),
      });
      expect(snap.mode).toBe("hybrid");
      expect(snap.tiers.find((t) => t.level === "horus")!.endpointClass).toBe("local");
      expect(snap.active?.model).toBe("fakelan/tiny");
      expect(snap.active?.localOrCloud).toBe("local");
      expect(snap.whyThisModel).toContain("cloud not justified yet");
      expect(snap.retries.completionRejections).toBe(1);
      expect(snap.retries.escalationsResolved).toBe(1);
      expect(snap.escalations[0]!.resolved).toBe(true);
      expect(snap.memories.retrieved).toBe(1);
      expect(snap.tribunal.passes).toBe(1);
      expect(snap.experience?.verifiedSolutions).toBe(1);
      expect(snap.successRates[0]!.bestPassAt1).toBe(0.833);
      expect(snap.providerHealth[0]!.ok).toBe(true);
      expect(snap.hardware.ramBytes).toBeGreaterThan(0);
      const text = formatIntelligenceSnapshot(snap);
      expect(text).toContain("why this model");
      expect(text).toContain("tribunal");
      expect(text).toContain("budget burn");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("empty journal renders honest absence, not simulated metrics", () => {
    const dir = tempDir("ra-obs-empty-");
    try {
      const snap = buildIntelligenceSnapshot({
        config: obsConfig(),
        resolved: resolveIntelligence(obsConfig()),
        journal: new RoutingJournal(join(dir, "journal.jsonl")),
        registry: new CapabilityRegistry([]),
        healthPath: join(dir, "health.jsonl"),
      });
      expect(snap.active).toBeNull();
      expect(snap.whyThisModel).toBeNull();
      expect(formatIntelligenceSnapshot(snap)).toContain("no routing decision recorded yet");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Board Intelligence section (§15)", () => {
  test("renderIntelligence shows ladder, why-this-model, tribunal, health; Board carries section + Band strip", () => {
    const dir = tempDir("ra-obs-board-");
    try {
      const journal = seedJournal(dir);
      const snap = buildIntelligenceSnapshot({
        config: obsConfig(),
        resolved: resolveIntelligence(obsConfig()),
        journal,
        registry: new CapabilityRegistry([]),
        healthPath: join(dir, "health.jsonl"),
      });
      const html = renderIntelligence(snap);
      expect(html).toContain("Intelligence ladder");
      expect(html).toContain("Why this model");
      expect(html).toContain("Quality tribunal");
      expect(html).toContain("Provider health");
      expect(html).toContain("[seeded]");

      const state = buildBoardState(new AgentTreeStore(), Date.now(), dir);
      const board = renderBoard({ ...state, intelligence: snap, band: { ...state.band, intelligence: { mode: "hybrid", level: "horus", model: "fakelan/tiny", localOrCloud: "local", escalations: 1, lastEscalation: "repeated-fingerprint → fakelan/big", tribunal: "PASS", memories: 1 } } });
      expect(board).toContain('id="intelligence-section"');
      expect(board).toContain("Adaptive hybrid");
      expect(board).toContain("intelligence");
      expect(board).toContain("tribunal");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hybrid bench block shows measurable run + names skipped provider-dead runs", () => {
    const html = renderIntelligence(null, {
      runId: "hybrid-2026-12-07T04-57-50", lane: "recorded", localModel: "recorded/local-horus",
      cloudModel: "anthropic/claude-sonnet-4-5", localEndpointClass: "url-derived", nonMeasurement: null,
      arms: [{ arm: "hybrid+experience", verified: 0.933, localExecShare: 0.951, cloudCallsPerCompleted: 0.14, costPerCompletedUsd: 0.0011, cellErrors: "" }],
      skipped: [{ runId: "hybrid-2026-12-07T12-14-02", reason: "provider-dead: all 60 cells are provider errors" }],
    });
    expect(html).toContain("Hybrid bench (§18)");
    expect(html).toContain("hybrid+experience");
    expect(html).toContain("0.951");
    expect(html).toContain("recorded (scripted providers");
    expect(html).toContain("skipped newer run");
    expect(html).toContain("hybrid-2026-12-07T12-14-02");
  });

  test("hostile journal text stays escaped in the Intelligence section", () => {
    const dir = tempDir("ra-obs-xss-");
    try {
      const journal = new RoutingJournal(join(dir, "journal.jsonl"));
      journal.append({
        id: "rj-x", at: "2026-12-07T01:00:00.000Z", kind: "route", taskSummary: "<script>alert(1)</script>",
        level: "horus", model: "fakelan/tiny", reason: "<img src=x onerror=alert(1)>", chosen: "fakelan/tiny",
      });
      const snap = buildIntelligenceSnapshot({
        config: obsConfig(), resolved: resolveIntelligence(obsConfig()), journal,
        registry: new CapabilityRegistry([]), healthPath: join(dir, "health.jsonl"),
      });
      const html = renderIntelligence(snap);
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).toContain("&lt;script&gt;");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("intelligence CLI M5 surfaces", () => {
  test("observe/tribunal/providers/hardware render real seeded data", () => {
    const dir = tempDir("ra-obs-cli-");
    const journal = seedJournal(dir);
    setSharedRoutingJournal(journal);
    try {
      writeFileSync(join(dir, "ra.json"), JSON.stringify(obsConfig()));
      const observe = runIntelligenceCommand(["observe"], { root: dir });
      expect(observe.code).toBe(0);
      expect(observe.text).toContain("why this model");
      expect(observe.text).toContain("ladder:");
      const tribunal = runIntelligenceCommand(["tribunal"], { root: dir });
      expect(tribunal.code).toBe(0);
      expect(tribunal.text).toContain("tribunal PASS");
      const providers = runIntelligenceCommand(["providers"], { root: dir });
      expect(providers.code).toBe(0);
      expect(providers.text).toContain("UNSUPPORTED");
      expect(providers.text).toContain("anthropic-native");
      const hardware = runIntelligenceCommand(["hardware", "--params", "27", "--quant", "4"], { root: dir });
      expect(hardware.code).toBe(0);
      expect(hardware.text).toContain("estimate");
      expect(hardware.text).toContain("RAM");
      const show = runIntelligenceCommand(["show"], { root: dir });
      expect(show.text).toContain("tribunal (M5)");
      const bad = runIntelligenceCommand(["nonsense"], { root: dir });
      expect(bad.code).toBe(2);
    } finally {
      setSharedRoutingJournal(null);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
