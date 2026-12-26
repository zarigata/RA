// tests/plain-defaults.test.ts — P10.5 small slice (2026-12-16):
// remove default hieroglyphs / splash / god-name wall; Egyptian
// styling opt-in only (RA_EGYPTIAN=1), splash opt-in only
// (RA_SPLASH=1, RA_NO_SPLASH force-off). Source:
// docs/muse/RA-DAILY-DRIVER-UX-V2.md. Persisted role keys unchanged —
// display layer only.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_UI_CONFIG,
  egyptianStylingEnabled,
  getPalette,
  listPalettes,
  roleDisplayName,
  splashEnabled,
} from "../../anubis/src/ui.ts";
import { renderSplash, renderStageProgress, renderTaskComplete } from "../../anubis/src/tui.ts";
import { formatAssignments, resolveAll } from "../../anubis/src/router.ts";
import { getTuiGlyphs, buildHeader } from "../src/tui/chrome.ts";

const HIEROGLYPH = /[\u{13000}-\u{1342F}]/u;
const src = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");
const anubisSrc = (rel: string) =>
  readFileSync(join(import.meta.dir, "..", "..", "anubis", rel), "utf8");

describe("splash gate (off by default, opt-in, force-off)", () => {
  test("default off: no env, empty env, unrelated env", () => {
    expect(splashEnabled({})).toBe(false);
    expect(splashEnabled({ RA_EGYPTIAN: "1" })).toBe(false);
    expect(splashEnabled({ TERM: "xterm-256color" })).toBe(false);
  });
  test("RA_SPLASH=1/true opts in; other values do not", () => {
    expect(splashEnabled({ RA_SPLASH: "1" })).toBe(true);
    expect(splashEnabled({ RA_SPLASH: "true" })).toBe(true);
    expect(splashEnabled({ RA_SPLASH: "0" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "yes" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "1; rm -rf /" })).toBe(false);
  });
  test("RA_NO_SPLASH force-off wins over opt-in (legacy escape hatch)", () => {
    expect(splashEnabled({ RA_SPLASH: "1", RA_NO_SPLASH: "1" })).toBe(false);
    expect(splashEnabled({ RA_SPLASH: "1", RA_NO_SPLASH: "0" })).toBe(false);
    expect(splashEnabled({ RA_NO_SPLASH: "1" })).toBe(false);
  });
  test("every default surface routes through the gate (wiring pins)", () => {
    expect(src("src/tui/app.ts")).toContain("if (splashEnabled(process.env))");
    expect(src("src/tui/app.ts")).not.toContain("if (!process.env.RA_NO_SPLASH)");
    expect(src("src/tui/legacy.ts")).toContain("if (splashEnabled())");
    expect(anubisSrc("src/runner.ts")).toContain("splashEnabled()");
  });
});

describe("Egyptian styling opt-in", () => {
  test("off by default, on only for RA_EGYPTIAN=1/true", () => {
    expect(egyptianStylingEnabled({})).toBe(false);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "1" })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "true" })).toBe(true);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "0" })).toBe(false);
    expect(egyptianStylingEnabled({ RA_EGYPTIAN: "𓂀".repeat(10_000) })).toBe(false);
  });
  test("anubis splash banner: plain by default, hieroglyph opt-in", () => {
    expect(renderSplash(undefined, {})).not.toMatch(HIEROGLYPH);
    expect(renderSplash(undefined, {})).toContain("FEVERBUG");
    expect(renderSplash(undefined, { RA_EGYPTIAN: "1" })).toMatch(HIEROGLYPH);
    expect(renderSplash("pharaonic", {})).not.toMatch(HIEROGLYPH);
  });
  test("TUI brand glyph: plain by default, hieroglyph opt-in, ASCII wins", () => {
    expect(getTuiGlyphs(false, {}).brand).not.toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(false, { RA_EGYPTIAN: "1" }).brand).toMatch(HIEROGLYPH);
    expect(getTuiGlyphs(true, { RA_EGYPTIAN: "1" }).brand).toBe("FB");
    const header = buildHeader({
      width: 56, app: "RA", version: "1", profile: "default",
      glyphs: getTuiGlyphs(false, {}),
    });
    expect(header).not.toMatch(HIEROGLYPH);
  });
});

describe("plain default palette", () => {
  test("stone is the default; pharaonic remains selectable, not default", () => {
    expect(DEFAULT_UI_CONFIG.palette).toBe("stone");
    expect(DEFAULT_UI_CONFIG.unicodeBanners).toBe(false);
    expect(getPalette("missing").name).toBe("Stone");
    expect(getPalette("pharaonic").name).toBe("Pharaonic");
    expect(getPalette("papyrus").name).toBe("Papyrus");
    expect(listPalettes().map((p) => p.name)).toContain("Stone");
  });
  test("TUI defaults to stone; saved/config theme still honoured (pin)", () => {
    const app = src("src/tui/app.ts");
    expect(app).toContain('savedTheme ?? display.configTheme ?? "stone"'); // W1-m loop 0946Z bounded snapshot
    expect(app).not.toContain('?? "pharaonic"');
  });
});

describe("god-names: plain functional display, keys unchanged", () => {
  test("role display names plain by default, god-names opt-in", () => {
    const plain: Record<string, string> = {
      thoth: "planner", ptah: "builder", maat: "reviewer",
      sekhmet: "adversarial reviewer", seshat: "documenter",
      osiris: "fixer", anubis: "orchestrator", isis: "researcher",
      horus: "quick tasks",
    };
    for (const [role, name] of Object.entries(plain)) {
      expect(roleDisplayName(role, {})).toBe(name);
      expect(roleDisplayName(role, { RA_EGYPTIAN: "1" })).toBe(role);
    }
    // Unknown / hostile roles pass through untouched (display only).
    expect(roleDisplayName("custom-agent", {})).toBe("custom-agent");
    expect(roleDisplayName("", {})).toBe("");
    expect(roleDisplayName("x".repeat(10_000), {}).length).toBe(10_000);
  });
  test("stage progress + task complete show functional names by default", () => {
    const stage = renderStageProgress("thoth", "qwen3.8:latest", "plan", { env: {} });
    expect(stage).toContain("stage: planner");
    expect(stage).not.toContain("thoth");
    const done = renderTaskComplete("fix", ["thoth", "ptah"], "ok", { env: {} });
    expect(done).toContain("stages: planner → builder");
    const egyptian = renderTaskComplete("fix", ["thoth", "ptah"], "ok", {
      env: { RA_EGYPTIAN: "1" },
    });
    expect(egyptian).toContain("stages: thoth → ptah");
  });
  test("roles table shows functional names; assignment keys unchanged", () => {
    const assignments = resolveAll({ agent: {}, model: "m" });
    expect(assignments.map((a) => a.role)).toContain("thoth"); // key kept
    const table = formatAssignments(assignments, {});
    expect(table).toContain("planner");
    expect(table).not.toContain("thoth");
    expect(formatAssignments(assignments, { RA_EGYPTIAN: "1" })).toContain("thoth");
    // Empty assignments never crash (hostile/degenerate input).
    expect(formatAssignments([], {})).toContain("ROLE");
  });
});

// ── P10.5 small slice 2 (2026-12-16): catalog / subagent-tree / MoA
// role labels + intelligence level labels plain by default. ──
import {
  LEVEL_DISPLAY_NAMES,
  levelDisplayName,
  parseLevelName,
  roleKeyFromDisplayName,
} from "../../anubis/src/ui.ts";
import { formatCatalog, visibleCatalog } from "../src/agents/catalog.ts";
import { SubagentTree } from "../src/tui/tree.ts";
import { formatTeam, type TeamResult } from "../src/team.ts";
import { formatLayered, type LayeredMoaResult } from "../src/moa/layers.ts";
import { AgentTreeStore, bandIntelligenceOf } from "../src/server/web.ts";
import { paletteItems } from "../src/tui/palette.ts";
import { renderRightPane } from "../src/tui/explorer.ts";
import { LEVELS } from "../src/intelligence-config.ts";

describe("intelligence level labels: plain display, keys unchanged", () => {
  test("plain labels by default, god-names opt-in, unknown passthrough", () => {
    const plain: Record<string, string> = {
      scarab: "tools only", anubis: "small model", horus: "standard",
      thoth: "strong", ra: "frontier",
    };
    for (const [level, name] of Object.entries(plain)) {
      expect(levelDisplayName(level, {})).toBe(name);
      expect(levelDisplayName(level, { RA_EGYPTIAN: "1" })).toBe(level);
      expect(levelDisplayName(level, { RA_EGYPTIAN: "yes" })).toBe(name); // hostile
    }
    expect(levelDisplayName("bogus", {})).toBe("bogus");
    expect(levelDisplayName("", {})).toBe("");
    // Display map covers exactly the config level keys — no drift.
    expect(Object.keys(LEVEL_DISPLAY_NAMES).sort()).toEqual([...LEVELS].sort());
  });
  test("parseLevelName: old god-names, plain labels, L0-L4 all resolve", () => {
    expect(parseLevelName("scarab")).toBe("scarab");
    expect(parseLevelName("RA")).toBe("ra");
    expect(parseLevelName("tools only")).toBe("scarab");
    expect(parseLevelName("small-model")).toBe("anubis");
    expect(parseLevelName("Standard")).toBe("horus");
    expect(parseLevelName("strong")).toBe("thoth");
    expect(parseLevelName("frontier")).toBe("ra");
    expect(parseLevelName("L0")).toBe("scarab");
    expect(parseLevelName("l4")).toBe("ra");
    expect(parseLevelName("L5")).toBeNull();
    expect(parseLevelName("")).toBeNull();
    expect(parseLevelName("x".repeat(10_000))).toBeNull();
    expect(parseLevelName("thoth; rm -rf /")).toBeNull();
  });
  test("Board band intelligence: plain level + escalation by default", () => {
    const snap = {
      mode: "hybrid",
      active: { level: "horus", model: "m", localOrCloud: "local", objective: "x", at: "t" },
      escalations: [{ trigger: "repeated-failure", to: "ra" }],
      tribunal: { recent: [], independentReview: true },
      retries: { escalations: 1 },
      memories: { retrieved: 0 },
    } as never;
    const band = bandIntelligenceOf(snap, {});
    expect(band?.level).toBe("standard");
    expect(band?.lastEscalation).toContain("→ frontier");
    const egyptian = bandIntelligenceOf(snap, { RA_EGYPTIAN: "1" });
    expect(egyptian?.level).toBe("horus");
    expect(egyptian?.lastEscalation).toContain("→ ra");
    expect(bandIntelligenceOf(null, {})).toBeNull();
  });
  test("intelligence CLI + observability route through levelDisplayName (pins)", () => {
    expect(src("src/intelligence-cli.ts")).toContain("levelDisplayName(level)");
    expect(src("src/observability.ts")).toContain("levelDisplayName(id(t, \"level\"))");
    expect(src("src/cli-help.ts")).toContain("L0 tools only");
    expect(src("src/cli-help.ts")).not.toContain("L0 Scarab");
  });
});

describe("role labels on catalog/tree/MoA surfaces", () => {
  test("roleKeyFromDisplayName: plain aliases + old god-names, exact role wins", () => {
    expect(roleKeyFromDisplayName("planner")).toBe("thoth");
    expect(roleKeyFromDisplayName("adversarial-reviewer")).toBe("sekhmet");
    expect(roleKeyFromDisplayName("quick tasks")).toBe("horus");
    expect(roleKeyFromDisplayName("thoth")).toBe("thoth"); // old input
    expect(roleKeyFromDisplayName("PTAH")).toBe("ptah");
    expect(roleKeyFromDisplayName("planner", ["planner"])).toBe("planner"); // custom agent not shadowed
    expect(roleKeyFromDisplayName("custom-agent")).toBe("custom-agent");
    expect(roleKeyFromDisplayName("")).toBe("");
    expect(roleKeyFromDisplayName("x".repeat(10_000)).length).toBe(10_000);
  });
  test("agent catalog: functional names by default, keys unchanged in entries", () => {
    const text = formatCatalog(process.cwd(), {});
    // Core god-name roles display functionally (if present in catalog).
    const roles = visibleCatalog(process.cwd()).map((e) => e.role);
    if (roles.includes("thoth")) {
      expect(text).toContain("planner");
      expect(text).not.toMatch(/^ {2}thoth\b/m);
    }
    expect(formatCatalog(process.cwd(), { RA_EGYPTIAN: "1" })).toContain("thoth");
    expect(roles).toContain("thoth"); // persisted key untouched
  });
  test("subagent tree: functional labels, node keys unchanged", () => {
    const tree = new SubagentTree();
    tree.startRoot("anubis", "coordinate");
    tree.spawn("sekhmet", "attack the design");
    tree.complete("done");
    const plain = tree.render({});
    expect(plain).toContain("orchestrator");
    expect(plain).toContain("adversarial reviewer");
    expect(plain).not.toContain("sekhmet");
    expect(tree.render({ RA_EGYPTIAN: "1" })).toContain("sekhmet");
    expect(tree.flatten().map((n) => n.role)).toEqual(["anubis", "sekhmet"]);
  });
  test("MoA team format: functional labels by default, god opt-in", () => {
    const result = {
      status: "completed", task: "t", synthesis: "",
      results: [
        { role: "thoth", model: "m1", output: "plan", status: "completed" },
        { role: "maat", model: "m2", output: "review", status: "completed" },
      ],
      stats: { calls: 2, agents: 2 },
    } as unknown as TeamResult;
    const plain = formatTeam(result, {});
    expect(plain).toContain("planner [m1]");
    expect(plain).toContain("## reviewer");
    expect(plain).not.toContain("thoth");
    expect(formatTeam(result, { RA_EGYPTIAN: "1" })).toContain("thoth [m1]");
    expect(result.results[0].role).toBe("thoth"); // key unchanged
  });
  test("layered MoA format: functional role + critics by default", () => {
    const result = {
      status: "completed", task: "t", layers: 2, models: ["m1"],
      critics: ["maat", "sekhmet"], synthesis: "",
      results: [{ role: "ptah", model: "m1", output: "built", status: "completed", layer: 1, ms: 100, tokensIn: 1, tokensOut: 1, estimated: false, estCostUsd: 0 }],
      agreement: { consensus: 1, notes: [] },
      estimatedCostUsd: 0, actualCostUsd: 0,
      usage: { tokensIn: 1, tokensOut: 1, estimatedTokensIn: 0, estimatedTokensOut: 0, byLane: { leverage: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 }, volume: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 }, local: { tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0 } } },
      stats: { calls: 1, agents: 1 },
    } as unknown as LayeredMoaResult;
    const plain = formatLayered(result, {});
    expect(plain).toContain("builder [m1]");
    expect(plain).toContain("critics: reviewer, adversarial reviewer");
    expect(plain).not.toContain("sekhmet");
    expect(formatLayered(result, { RA_EGYPTIAN: "1" })).toContain("critics: maat, sekhmet");
  });
  test("Board tree payload: displayRole plain, role key unchanged", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "n1", role: "ptah", task: "build", status: "running" });
    const [node] = store.tree();
    const expected = process.env.RA_EGYPTIAN === "1" ? "ptah" : "builder";
    expect(node.displayRole).toBe(expected);
    expect(node.role).toBe("ptah");
    // Client renderers consume displayRole (wiring pins).
    const web = src("src/server/web.ts");
    expect(web).toContain("n.displayRole || n.role");
    expect(web).toContain("roleDisplayName(n.role)");
  });
  test("palette + explorer agent labels plain by default", () => {
    const saved = process.env.RA_EGYPTIAN;
    delete process.env.RA_EGYPTIAN;
    try {
      const items = paletteItems({
        commands: [], agents: [{ name: "thoth", model: "m" }, { name: "scout" }],
        files: [], sessions: [], models: [], themes: [],
      });
      expect(items[0].label).toBe("agent:planner");
      expect(items[0].action).toEqual({ type: "insert", text: "agent:planner " });
      expect(items[1].label).toBe("agent:scout"); // custom names untouched
      const st = { strong: (s: string) => s, muted: (s: string) => s, accent: (s: string) => s } as never;
      const lines = renderRightPane(
        { kind: "agent" } as never,
        [{ role: "sekhmet", category: "core", description: "attacks", scope: "builtin", mode: "subagent" } as never],
        60, st,
      ).map((l) => l.text).join("\n");
      expect(lines).toContain("adversarial reviewer");
      expect(lines).not.toContain("sekhmet");
    } finally {
      if (saved !== undefined) process.env.RA_EGYPTIAN = saved;
    }
  });
  test("agent: parser + MoA roles resolve plain aliases (pins)", () => {
    expect(src("src/tui/app.ts")).toContain("roleKeyFromDisplayName(agentM[1]");
    expect(src("src/team.ts")).toContain("roleKeyFromDisplayName(r,");
  });
});
