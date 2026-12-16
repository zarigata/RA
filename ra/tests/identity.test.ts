// tests/identity.test.ts — P6.4 coverage fill + fake-Claude identity.
//
// Director order 2026-12-05: gateways serve models calling
// themselves "Claude" that are really Qwen. User declaration
// (--assume-model / provider identity config) resolves the real
// profile, labelled "assumed"; automatic suspicion only labels,
// never overrides. Cheap Qwen variants stay volume-lane.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assumedModelFor, suspectIdentity } from "../src/harness/identity.ts";
import { resolveRunHarness } from "../src/harness/wiring.ts";
import { laneForModel } from "../src/lanes.ts";
import { probeProvider } from "../src/provider-probe.ts";

describe("assumed identity resolution", () => {
  test("declared claude-x + assume qwen3-coder → qwen profile, labelled assumed", () => {
    const r = resolveRunHarness("fakegw/claude-sonnet-5.5", undefined, { assumeModel: "qwen3-coder-30b", evidence: [] });
    // P10.1: assumption resolves the candidate; harness in force is
    // generic absent valid live evidence (override preserves choice).
    expect(r.selection.candidateId).toBe("qwen3-coder-30b");
    expect(r.selection.candidate.family).toBe("qwen");
    expect(r.profile.id).toBe("generic");
    expect(r.source).toBe("assumed");
    const exp = resolveRunHarness("fakegw/claude-sonnet-5.5", undefined, { assumeModel: "qwen3-coder-30b", experimental: true });
    expect(exp.profile.id).toBe("qwen3-coder-30b");
  });

  test("no flag → declared resolution unchanged", () => {
    const r = resolveRunHarness("claude-sonnet-5.5", undefined, { evidence: [] });
    expect(r.selection.candidate.family).toBe("anthropic");
    expect(r.source).not.toBe("assumed");
  });

  test("config lookup: full id and bare id both match", () => {
    const cfg = { assume: { "claude-sonnet-5.5": "qwen3-coder-30b" } };
    expect(assumedModelFor("fakegw/claude-sonnet-5.5", cfg)).toBe("qwen3-coder-30b");
    expect(assumedModelFor("claude-opus-5.5", cfg)).toBeUndefined();
    expect(assumedModelFor("claude-sonnet-5.5", undefined)).toBeUndefined();
  });
});

describe("suspicion heuristics (labelled, never overriding)", () => {
  test("owned_by qwen on a Claude-declared id → strong suspicion", () => {
    const s = suspectIdentity("claude-sonnet-5.5", { ownedBy: "alibaba-qwen", providerName: "fakegw" })!;
    expect(s.suspectedFamily).toBe("qwen");
    expect(s.strength).toBe("strong");
    expect(s.label).toContain("suspected: qwen (inferred, strong)");
  });

  test("context window matching no Claude window → strong suspicion", () => {
    const s = suspectIdentity("claude-opus-5.5", { contextWindow: 131_072 })!;
    expect(s.strength).toBe("strong");
    expect(s.reasons.join(" ")).toContain("131,072");
  });

  test("real Claude window + anthropic owner → no suspicion", () => {
    expect(suspectIdentity("claude-opus-5.5", { ownedBy: "anthropic", contextWindow: 200_000 })).toBeNull();
    expect(suspectIdentity("claude-opus-5.5", { contextWindow: 1_000_000 })).toBeNull();
  });

  test("Claude id on a foreign provider without metadata → weak unverifiable", () => {
    const s = suspectIdentity("claude-sonnet-5.5", { providerName: "feverdream" })!;
    expect(s.strength).toBe("weak");
    expect(s.suspectedFamily).toBe("unverifiable");
  });

  test("non-Claude ids without contradictions → no suspicion", () => {
    expect(suspectIdentity("qwen3-coder-30b", { ownedBy: "alibaba-qwen" })).toBeNull();
    expect(suspectIdentity("qwen3-coder-30b", {})).toBeNull();
  });
});

describe("probe identity surface", () => {
  test("planted metadata fires suspicion; config assumption resolves + labels", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-identity-"));
    try {
      const fetchFn = async () =>
        Response.json({
          data: [
            { id: "claude-sonnet-5.5", owned_by: "alibaba-qwen", context_length: 131072 },
            { id: "claude-opus-5.5", owned_by: "anthropic", context_length: 200000 },
            { id: "qwen3-coder-30b", owned_by: "alibaba-qwen" },
          ],
        });
      const config = {
        provider: {
          fakegw: {
            options: { baseURL: "https://gw.example/v1", apiKey: "k" },
            identity: { assume: { "qwen3-coder-30b": "qwen3-coder-30b" } },
          },
        },
      };
      const result = await probeProvider("fakegw", config, {}, { fetchFn: fetchFn as typeof fetch, mapPath: join(dir, "map.json") });
      const fake = result.models.find((m) => m.id === "claude-sonnet-5.5")!;
      expect(fake.identity?.suspected).toContain("suspected: qwen");
      // Suspicion alone does not override the declared resolution.
      expect(fake.profileId).toBe("claude-sonnet-5.5");
      expect(fake.harnessId).toBe("generic"); // P10.1 selected harness
      const real = result.models.find((m) => m.id === "claude-opus-5.5")!;
      expect(real.identity).toBeUndefined();
      const assumed = result.models.find((m) => m.id === "qwen3-coder-30b")!;
      expect(assumed.source).toBe("assumed");
      expect(assumed.identity?.assumed).toBe("qwen3-coder-30b");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cheap Qwen volume lane (director order)", () => {
  test("new cheap/small Qwen ids never resolve to leverage", () => {
    for (const id of ["qwen3.5-9b", "qwen3-4b", "qwen2.5-coder-14b", "qwen3-coder-flash", "qwen3-8b", "feverdream/qwen3.5:9b"]) {
      expect(laneForModel(id), id).not.toBe("leverage");
    }
    expect(laneForModel("claude-opus-5.5")).toBe("leverage");
  });
});
