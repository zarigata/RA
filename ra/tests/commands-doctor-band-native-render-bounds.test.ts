// W1-m residual: commands/doctor/band + app/native render bounds.
// Hostile proof on 78e8186: listStoresText 5,000x100K = 1,000,655,093
// chars, skillDetail 200,003, normalizeSkills 5,000x100K retained,
// paletteItems 1,400,555, searchPalette limit Infinity = all 5,000,
// doctor theme names 33,915, laneBandStates 5,000 rows, band
// intelligence 700,123, buildBand 400,033 + NaN elapsed.
import { describe, expect, test } from "bun:test";
import { listStoresText } from "../src/commands/plugins.ts";
import { formatSwarmList } from "../src/commands/teams.ts";
import { skillDetail, normalizeSkills } from "../src/tui/native.ts";
import { paletteItems, searchPalette, skillPaletteEntries, sessionPaletteEntries } from "../src/tui/palette.ts";
import { userThemeDoctorChecks, summarizeDoctor } from "../src/doctor.ts";
import { laneBandStates, bandIntelligenceOf, buildBand } from "../src/server/web.ts";

const H = "x".repeat(100_000);

describe("commands render bounds", () => {
  test("listStoresText + formatSwarmList capped, normal byte-identical", () => {
    const normal = listStoresText([
      { source: "claude", name: "a", kind: "skill", description: "does a" },
      { source: "claude", name: "b", kind: "skill" },
    ] as any);
    expect(normal).toContain("2 entries in 1 stores");
    expect(normal).toContain("  claude: 2 skills");
    expect(normal).toContain("    a [skill] — does a");
    const hostile = listStoresText(Array.from({ length: 5_000 }, () => ({ source: H, name: H, kind: H, description: H })) as any);
    expect(hostile.length).toBeLessThan(200_000);
    expect(hostile).toContain("more omitted in plugins render");
    expect(hostile).toContain("truncated in plugins render");
    expect(listStoresText(null as any)).toContain("No plugin stores detected");
    expect(formatSwarmList([{ id: "s1", status: "ready", results: [1, 2] }])).toBe("s1 · ready · 2 tasks");
    const swarms = formatSwarmList(Array.from({ length: 5_000 }, () => ({ id: H, status: H, results: [] })));
    expect(swarms.split("\n")).toHaveLength(101);
    expect(swarms).toContain("more omitted in swarm list render");
  });
});

describe("native/palette render bounds", () => {
  test("skillDetail + normalizeSkills capped, normal identical", () => {
    expect(skillDetail({ name: "x", description: "desc", source: "user", trustLines: [] } as any)).toBe("user · desc");
    expect(skillDetail({ name: "a", description: H, whenToUse: H, source: H, trustLines: [] } as any).length).toBeLessThan(3_000);
    const ns = normalizeSkills(Array.from({ length: 5_000 }, (_, i) => ({ name: "s" + i, description: H, whenToUse: H, source: H })));
    expect(ns).toHaveLength(1_000);
    expect(ns[0]!.description.length).toBeLessThanOrEqual(2_048);
    expect(ns[0]!.source.length).toBeLessThanOrEqual(512);
    expect(normalizeSkills([{ name: "a", description: "d", source: "user" }])[0]!.description).toBe("d");
  });

  test("palette items/search/entries capped, actions intact", () => {
    const items = paletteItems({
      commands: [{ label: H, detail: H, command: "/x" }], agents: [{ name: H, model: H }],
      files: [H], sessions: [{ id: H, detail: H }], models: [H],
      themes: [{ id: H, name: H }], skills: [{ name: H, detail: H }],
    });
    expect(items.reduce((s, e) => s + e.label.length + (e.detail?.length ?? 0), 0)).toBeLessThan(20_000);
    expect(items[0]!.action).toEqual({ type: "command", command: "/x" });
    const many = Array.from({ length: 5_000 }, (_, i) => ({ label: "cmd" + i, category: "command" as const, action: { type: "exit" as const } }));
    expect(searchPalette("", many as any, 1e6)).toHaveLength(400);
    expect(searchPalette("", many as any, Infinity)).toHaveLength(40);
    expect(searchPalette("", many as any, NaN)).toHaveLength(40);
    expect(searchPalette("cmd", many as any, Infinity).length).toBeLessThanOrEqual(40);
    expect(skillPaletteEntries(Array.from({ length: 5_000 }, () => ({ name: "a", detail: H })))).toHaveLength(1_000);
    expect(sessionPaletteEntries([{ id: H, cwd: H }])[0]!.label.length).toBeLessThan(600);
    const normal = paletteItems({ commands: [{ label: "/help", detail: "help", command: "/help" }], agents: [], files: [], sessions: [], models: [], themes: [] });
    expect(normal[0]).toEqual({ label: "/help", category: "command", detail: "help", action: { type: "command", command: "/help" } });
  });
});

describe("doctor render bounds", () => {
  test("theme names + failures capped, hostile shapes do not throw", () => {
    const ut = userThemeDoctorChecks({ themes: Array.from({ length: 5_000 }, (_, i) => ({ name: "t" + i })), problems: [] } as any);
    expect(ut[0]!.name.length).toBeLessThan(200);
    expect(ut[0]!.name).toContain("+4992 more not shown");
    const two = userThemeDoctorChecks({ themes: [{ name: "Fever" }, { name: "Orchid" }], problems: [] } as any);
    expect(two[0]!.name).toContain("(2 loaded: Fever, Orchid)");
    const s = summarizeDoctor(Array.from({ length: 5_000 }, (_, i) => ({ id: "config." + i, category: "config", name: H, status: "fail", detail: H })) as any);
    expect(s.fail).toBe(5_000);
    expect(s.failures).toHaveLength(100);
    expect(() => summarizeDoctor([{ id: 5, category: "nope", status: "weird" }, null] as any)).not.toThrow();
    expect(summarizeDoctor(null as any).fail).toBe(0);
  });
});

describe("band render bounds", () => {
  test("lanes/intelligence/buildBand capped, non-finite neutralised", () => {
    const lanes = laneBandStates(Array.from({ length: 5_000 }, () => ({
      lane: H, usedTokens: NaN, tokenCap: Infinity, fraction: NaN, requests: Infinity,
      resetInMs: NaN, resetAt: H, provisional: true, capped: false, capSource: H,
      providerReported: { remainingTokens: NaN, remainingRequests: Infinity, resetAt: H, observedAt: H },
    })) as any);
    expect(lanes).toHaveLength(16);
    expect(lanes[0]!.usedTokens).toBe(0);
    expect(lanes[0]!.capTokens).toBeNull();
    expect(lanes[0]!.providerReported!.remainingTokens).toBeNull();
    expect(JSON.stringify(lanes).length).toBeLessThan(60_000);
    const normal = laneBandStates([{ lane: "local", usedTokens: 5, tokenCap: 100, fraction: 0.05, requests: 2, resetInMs: 1000, resetAt: "t", provisional: false, capped: false, capSource: "config", providerReported: null }] as any);
    expect(normal[0]).toMatchObject({ lane: "local", usedTokens: 5, capTokens: 100, fraction: 0.05 });
    const bi = bandIntelligenceOf({
      mode: H, active: { level: H, model: H, localOrCloud: H }, retries: { escalations: NaN },
      escalations: [{ trigger: H, to: H }], tribunal: { recent: [{ verdict: H }], independentReview: true },
      memories: { retrieved: Infinity },
    } as any);
    expect(JSON.stringify(bi).length).toBeLessThan(10_000);
    expect(bi!.escalations).toBe(0);
    expect(bi!.memories).toBe(0);
    const b = buildBand([{
      id: "1", role: "thoth", task: H, status: "running", startedAt: NaN, model: H,
      children: [], tokensIn: 0, tokensOut: 0, costUsd: 0, kind: "agent", testStatus: "pass", endedAt: Infinity,
    }] as any, NaN, [], null);
    expect(b.activeTask!.length).toBeLessThan(2_200);
    expect(b.activeModel!.length).toBeLessThan(700);
    expect(b.testDetail.length).toBeLessThan(2_200);
    expect(b.activeElapsedMs).toBe(0);
  });
});
