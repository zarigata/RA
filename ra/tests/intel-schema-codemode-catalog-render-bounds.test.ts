import { describe, expect, test } from "bun:test";
import { formatIntelligenceSnapshot } from "../src/observability.ts";
import { formatSchemaViolations } from "../src/output-schema.ts";
import { formatCodeModeNote } from "../src/code-mode.ts";
import { renderAgentCatalogHint, searchAgentCatalog } from "../src/agents/catalog.ts";

// W1-m residual: intelligence/schema/code-mode/catalog hint+search
// renders echoed fields whole, rows uncapped, threw on null —
// 10K-char fields x 10K rows rendered intelligence 2,102,589,501 /
// code-mode 200,040,039 / search no-match 100,059,008 / schema
// 2,020,546 chars on 53ab75e.

const big = "x".repeat(10_000);
const entry = (i: number) => ({ role: `role${i}`, category: "core", description: "does things", mode: "subagent", scope: "builtin", path: "/x" });

describe("intel/schema/code-mode/catalog render bounds (W1-m)", () => {
  test("normal shapes kept, no markers", () => {
    expect(formatSchemaViolations([{ path: "$.a", message: "expected string" }])).toBe("  $.a: expected string");
    expect(formatCodeModeNote({ ok: true, output: "hi", ledger: [{ index: 0, verb: "read", status: "ok", summary: "" }] } as never))
      .toBe("hi\n[code-mode: 1 tool call(s): read:ok]");
    expect(formatCodeModeNote({ ok: false, refusal: "nope", ledger: [] } as never)).toBe("Error: nope\n[code-mode: 0 tool calls]");
    expect(renderAgentCatalogHint([entry(1), entry(2)] as never)).toBe("core: role1, role2");
    expect(searchAgentCatalog([entry(1)] as never, "role1")).toContain("  role1 (core) — does things");
    const intel = formatIntelligenceSnapshot({
      mode: "hybrid", modeSource: "config", cloudAuthorized: false, journalRecords: 3,
      tiers: [{ index: 0, level: "local", model: null, endpointClass: "none", source: "default" }],
      active: null, whyThisModel: null,
      retries: { completionRejections: 0, escalations: 0, escalationsResolved: 0, escalationsDenied: 0 },
      escalations: [], budgets: { caps: {}, state: null, lanes: [] },
      memories: { retrieved: 0, recent: [] }, experience: null,
      tribunal: { independentReview: false, modelReview: "off", passes: 0, fails: 0, waivers: 0, recent: [] },
      successRates: [], providerHealth: [], hardware: null,
    } as never);
    expect(intel).toContain("(deterministic — no model)");
    expect(intel).toContain("active: no routing decision recorded yet");
    expect(intel).not.toContain("truncated in render");
  });

  test("hostile intelligence bounded, omissions named", () => {
    const row = { index: 1, level: "local", model: big, endpointClass: big, source: big, allowCloud: big };
    const out = formatIntelligenceSnapshot({
      mode: big, modeSource: big, cloudAuthorized: true, journalRecords: 1,
      tiers: Array(10_000).fill(row),
      active: { level: "local", model: big, localOrCloud: big, objective: big, at: big },
      whyThisModel: big,
      retries: { completionRejections: 1, escalations: 1, escalationsResolved: 1, escalationsDenied: 1 },
      escalations: Array(10_000).fill({ at: big, trigger: big, from: "local", to: "cloud", resolved: true, deniedBy: big, reason: big }),
      budgets: { caps: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [big + i, big])), state: null, lanes: Array(10_000).fill({ lane: big, fraction: 0.5, usedTokens: 1, capTokens: 2, requests: 1 }) },
      memories: { retrieved: 1, recent: Array(10_000).fill({ at: big, experienceId: big, score: 1, applied: true, strategy: big }) },
      experience: null,
      tribunal: { independentReview: true, modelReview: big, passes: 1, fails: 1, waivers: 1, recent: Array(10_000).fill({ at: big, verdict: big, builderModel: big, roles: big }) },
      successRates: Array(10_000).fill({ model: big, bestPassAt1: 0.5, health: big, costClass: big, toolReliability: 0.5 }),
      providerHealth: [], hardware: null,
    } as never);
    expect(out.length).toBeLessThan(1_700_000);
    expect(out).toContain("9900 more tier(s) omitted in render (100-row cap)");
    expect(out).toContain("9900 more cap(s) omitted in render (100-row cap)");
    expect(out).toContain("truncated in render: 10000 chars exceeds the 512-char cap");
  });

  test("hostile schema/code-mode bounded, omission named", () => {
    const schema = formatSchemaViolations(Array(10_000).fill({ path: big, message: big }) as never);
    expect(schema.length).toBeLessThan(300_000);
    expect(schema).toContain("more violations (total 10000)");
    const note = formatCodeModeNote({ ok: false, refusal: big, ledger: Array(10_000).fill({ verb: big, status: big }) } as never);
    expect(note.length).toBeLessThan(150_000);
    expect(note).toContain("9900 more omitted in render (100-row cap)");
    const ok = formatCodeModeNote({ ok: true, output: big.repeat(100), ledger: [] } as never);
    expect(ok.length).toBeLessThan(40_000);
    expect(ok).toContain("output truncated in render: 1000000 chars exceeds the 33024-char cap");
  });

  test("hostile catalog hint/search bounded, omission named", () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({ ...entry(i), role: big + i, category: big, description: big }));
    expect(renderAgentCatalogHint(entries as never, 1e9).length).toBeLessThan(30_000);
    expect(searchAgentCatalog(entries as never, "x").length).toBeLessThan(30_000);
    const manyCats = Array.from({ length: 10_000 }, (_, i) => ({ ...entry(i), category: i + big }));
    const noMatch = searchAgentCatalog(manyCats as never, "zzzznope");
    expect(noMatch.length).toBeLessThan(80_000);
    expect(noMatch).toContain("more categories omitted in render (100-row cap)");
    const hint = renderAgentCatalogHint(manyCats as never, 1e9);
    expect(hint.length).toBeLessThan(80_000);
  });

  test("hostile shapes render instead of throwing", () => {
    expect(formatIntelligenceSnapshot(null as never)).toContain("intelligence — mode");
    expect(formatIntelligenceSnapshot({ tiers: [null], escalations: [null], budgets: { caps: null, lanes: [null] }, memories: { recent: [null] }, tribunal: { recent: [null] }, successRates: [null], providerHealth: [null] } as never)).toContain("ladder:");
    expect(formatSchemaViolations(null as never)).toBe("");
    expect(formatSchemaViolations([null] as never)).toBe("  : ");
    expect(formatCodeModeNote(null as never)).toContain("[code-mode: 0 tool calls]");
    expect(formatCodeModeNote({ ok: true, output: "x", ledger: [null] } as never)).toContain("1 tool call(s)");
    expect(renderAgentCatalogHint(null as never)).toBe("");
    expect(renderAgentCatalogHint([null, entry(1)] as never)).toBe("core: role1");
    expect(searchAgentCatalog(null as never, null as never)).toContain("no agents are configured");
    expect(searchAgentCatalog([{ role: 7, category: null, description: null, mode: "subagent" }] as never, "7")).toContain("7");
  });
});
