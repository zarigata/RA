// tui-p9.test.ts — P9 Crew D: onboarding persistence, /skills, /promptup,
// palette entries, theme contrast. Pure modules + tmp-home prefs round-trips;
// engines are mocked through the dynamic-import seams in tui/native.ts.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPrefs, savePrefs, shouldOnboard, completeOnboarding, prefsPath } from "../src/tui/prefs.ts";
import { readablePalette, contrastRatio, ensureContrast, BODY_CONTRAST_FLOOR } from "../src/tui/theme.ts";
import {
  normalizeSkills, formatSkillsList, skillDetail, loadSkillsForTui,
  normalizePromptUp, runPromptUpForTui, promptUpDecision, applyPromptUpDecision,
} from "../src/tui/native.ts";
import { paletteItems, searchPalette, groupRows, nativeCommandEntries, skillPaletteEntries } from "../src/tui/palette.ts";
import { renderSkillsOverlay, renderPromptUpOverlay } from "../src/tui/overlays.ts";
import { getPalette, listPalettes } from "../../anubis/src/ui.ts";

const tmpPrefs = () => join(tmpTracker.dir("ra-tui-p9-"), ".ra", "tui.json");
const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };

describe("onboarding persistence (P9 root-cause fix)", () => {
  test("prefs round-trip in a tmp home (parent dir created)", () => {
    const path = tmpPrefs();
    const r = savePrefs({ theme: "nord", onboarded: true }, path);
    expect(r.ok).toBe(true);
    expect(loadPrefs(path)).toEqual({ theme: "nord", onboarded: true });
    expect(JSON.parse(readFileSync(path, "utf-8")).theme).toBe("nord");
  });

  test("REGRESSION: a later theme-only save never wipes onboarded (stale-snapshot bug)", () => {
    const path = tmpPrefs();
    // First run: snapshot has no onboarded; wizard completes, then the user
    // changes theme in the same session — the old spread rewrote the file
    // without onboarded and the next launch re-asked.
    completeOnboarding("pharaonic", path);
    const r = savePrefs({ theme: "desert" }, path);
    expect(r.ok).toBe(true);
    const reloaded = loadPrefs(path);
    expect(reloaded.onboarded).toBe(true);
    expect(reloaded.theme).toBe("desert");
    expect(shouldOnboard(reloaded)).toBe(false);
  });

  test("completing onboarding writes onboarded+theme together; relaunch skips", () => {
    const path = tmpPrefs();
    expect(shouldOnboard(loadPrefs(path))).toBe(true); // first launch asks
    const r = completeOnboarding("pharaonic", path);
    expect(r.ok).toBe(true);
    const relaunch = loadPrefs(path);
    expect(relaunch).toMatchObject({ onboarded: true, theme: "pharaonic" });
    expect(shouldOnboard(relaunch)).toBe(false); // relaunch skips the wizard
  });

  test("theme-step confirmation alone (kill before step 3) still skips next launch", () => {
    const path = tmpPrefs();
    // app.ts persists {onboarded, theme} when step 2/3 is confirmed.
    savePrefs({ onboarded: true, theme: "royal" }, path);
    expect(shouldOnboard(loadPrefs(path))).toBe(false);
    expect(loadPrefs(path).theme).toBe("royal");
  });

  test("unknown keys from other versions survive a save", () => {
    const path = tmpPrefs();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify({ onboarded: true, futureKey: { x: 1 }, mouse: false }));
    savePrefs({ theme: "neon" }, path);
    expect(loadPrefs(path)).toMatchObject({ onboarded: true, futureKey: { x: 1 }, mouse: false, theme: "neon" });
  });

  test("corrupt / non-object prefs load as {} and onboarding asks again (no crash)", () => {
    const path = tmpPrefs();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "{not json");
    expect(loadPrefs(path)).toEqual({});
    writeFileSync(path, "[1,2]");
    expect(loadPrefs(path)).toEqual({});
    expect(loadPrefs(join(path, "missing", "tui.json"))).toEqual({});
  });

  test("save failure is named in the result, never thrown or silent", () => {
    const dir = tmpTracker.dir("ra-tui-p9-");
    const blocker = join(dir, "file-not-dir");
    writeFileSync(blocker, "x");
    const r = savePrefs({ onboarded: true }, join(blocker, "tui.json"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.length).toBeGreaterThan(0);
      expect(r.path).toContain("tui.json");
      expect(r.prefs.onboarded).toBe(true); // in-memory state still advances
    }
  });

  test("atomic write leaves no tmp file behind", () => {
    const path = tmpPrefs();
    savePrefs({ theme: "classic" }, path);
    expect(existsSync(`${path}.tmp-${process.pid}`)).toBe(false);
  });

  test("prefsPath: override > RA_TUI_PREFS > ~/.ra/tui.json", () => {
    expect(prefsPath("/x/y.json", { RA_TUI_PREFS: "/env.json" }, "/home/u")).toBe("/x/y.json");
    expect(prefsPath(undefined, { RA_TUI_PREFS: "/env.json" }, "/home/u")).toBe("/env.json");
    expect(prefsPath(undefined, {}, "/home/u")).toBe(join("/home/u", ".ra", "tui.json"));
  });

  test("shouldOnboard is strict: only literal true skips", () => {
    expect(shouldOnboard({})).toBe(true);
    expect(shouldOnboard({ onboarded: false })).toBe(true);
    expect(shouldOnboard({ onboarded: true })).toBe(false);
  });
});

describe("/skills in the TUI", () => {
  const fixture = [
    { name: "promptup", description: "Improve a prompt", whenToUse: "before sending a vague task", source: "bundled" },
    { name: "de-slop", description: "Anti-slop review", when_to_use: "reviewing UI/code", source: "bundled" },
    { name: "my-skill", description: "Mine", source: "user" },
    { name: "proj", description: "Project skill", source: "project" },
  ];

  test("normalizeSkills tolerates registry shapes and aliases", () => {
    const skills = normalizeSkills(fixture);
    expect(skills.map((s) => s.name)).toEqual(["de-slop", "my-skill", "proj", "promptup"]);
    expect(skills.find((s) => s.name === "de-slop")?.whenToUse).toBe("reviewing UI/code");
    expect(normalizeSkills({ skills: fixture })).toHaveLength(4);
    expect(normalizeSkills(null)).toEqual([]);
    expect(normalizeSkills([{ name: "bad name!" }, { description: "no name" }, "junk"])).toEqual([]);
    expect(normalizeSkills([{ name: "a" }, { name: "a" }])).toHaveLength(1); // dedupe
  });

  test("list render groups bundled/user/project with when-to-use", () => {
    const text = formatSkillsList(normalizeSkills(fixture));
    expect(text).toContain("Skills (4)");
    expect(text).toContain("bundled:");
    expect(text).toContain("/promptup — Improve a prompt");
    expect(text).toContain("when: before sending a vague task");
    expect(text).toContain("user:");
    expect(text).toContain("project:");
    expect(formatSkillsList([])).toContain("No skills found");
  });

  test("skillDetail prefers when-to-use, falls back to description", () => {
    const [a, b] = normalizeSkills(fixture);
    expect(skillDetail(a!)).toContain("bundled ·");
    expect(skillDetail(normalizeSkills([{ name: "x", description: "desc", source: "user" }])[0]!)).toBe("user · desc");
    expect(b).toBeDefined();
  });

  test("loadSkillsForTui uses the listSkills contract (mocked module)", async () => {
    const r = await loadSkillsForTui("/tmp", async () => ({ listSkills: () => fixture }));
    expect(r.ok).toBe(true);
    expect(r.skills).toHaveLength(4);
    const asyncR = await loadSkillsForTui("/tmp", async () => ({ listSkills: async () => fixture }));
    expect(asyncR.ok).toBe(true);
  });

  test("unavailable fallback is named, never a crash (missing module / export)", async () => {
    const missing = await loadSkillsForTui("/tmp", async () => { throw new Error("Cannot find module '../skills.ts'"); });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.unavailable).toContain("skills registry unavailable");
    expect(missing.skills).toEqual([]);
    const noExport = await loadSkillsForTui("/tmp", async () => ({}));
    expect(noExport.ok).toBe(false);
    if (!noExport.ok) expect(noExport.unavailable).toContain("no listSkills export");
  });

  test("skills overlay renders rows, selection, hitboxes, empty + unavailable", () => {
    const skills = normalizeSkills(fixture);
    const frame = renderSkillsOverlay({ screenW: 100, screenH: 24, style, skills, selected: 1 });
    const text = frame.lines.join("\n");
    expect(text).toContain("/promptup");
    expect(text).toContain("[bundled]");
    expect(text).toContain("enter injects");
    expect(frame.hit.size).toBe(4);
    // Selected-skill detail pane: full description + when, pinned above footer.
    const sel = skills[1]!;
    expect(text).toContain(`/${sel.name}  [${sel.source}]`);
    expect(text).toContain(sel.description.slice(0, 30));
    expect(frame.lines).toHaveLength(24);
    expect(frame.lines[23]).toContain("↑↓ select");
    const empty = renderSkillsOverlay({ screenW: 80, screenH: 20, style, skills: [], selected: 0 });
    expect(empty.lines.join("\n")).toContain("No skills found");
    const un = renderSkillsOverlay({ screenW: 80, screenH: 20, style, skills: [], selected: 0, unavailable: "skills registry unavailable: boom" });
    expect(un.lines.join("\n")).toContain("skills registry unavailable: boom");
  });
});

describe("/promptup in the TUI", () => {
  const engine = async () => ({
    promptUpLocal: (prompt: string) => ({
      original: prompt,
      improved: `Task: ${prompt}\nAcceptance: tests pass.`,
      changes: [
        { kind: "structure", why: "added a Task heading so the goal is unambiguous" },
        { kind: "acceptance", why: "added acceptance criteria so done is checkable" },
      ],
      source: "local",
    }),
  });

  test("runPromptUpForTui returns before/after + plain-language changes (mocked)", async () => {
    const r = await runPromptUpForTui("fix the bug", engine);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.original).toBe("fix the bug");
      expect(r.result.improved).toContain("Acceptance:");
      expect(r.result.changes).toHaveLength(2);
      expect(r.result.source).toBe("local");
    }
  });

  test("accept replaces the draft; esc/keep leaves it byte-identical", async () => {
    const r = await runPromptUpForTui("fix the bug", engine);
    if (!r.ok) throw new Error("expected ok");
    expect(applyPromptUpDecision("fix the bug", r.result, "accept")).toBe(r.result.improved);
    expect(applyPromptUpDecision("fix the bug", r.result, "keep")).toBe("fix the bug");
    expect(applyPromptUpDecision("fix the bug", r.result, null)).toBe("fix the bug");
  });

  test("decision keys: enter/y accept, esc/n/ctrl+c keep, others undecided", () => {
    expect(promptUpDecision({ type: "enter" })).toBe("accept");
    expect(promptUpDecision({ type: "text", text: "y" })).toBe("accept");
    expect(promptUpDecision({ type: "escape" })).toBe("keep");
    expect(promptUpDecision({ type: "text", text: "n" })).toBe("keep");
    expect(promptUpDecision({ type: "ctrl", name: "c" })).toBe("keep");
    expect(promptUpDecision({ type: "text", text: "q" })).toBeNull();
    expect(promptUpDecision({ type: "up" })).toBeNull();
  });

  test("unavailable fallback is named (missing module, no export, empty draft)", async () => {
    const missing = await runPromptUpForTui("hi", async () => { throw new Error("Cannot find module '../promptup.ts'"); });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.unavailable).toContain("promptup unavailable");
    const noExport = await runPromptUpForTui("hi", async () => ({}));
    expect(noExport.ok).toBe(false);
    const empty = await runPromptUpForTui("   ", engine);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.unavailable).toContain("needs text");
  });

  test("normalizePromptUp tolerates aliases and string changes; rejects junk", () => {
    const r = normalizePromptUp({ improved: "better", changes: ["tightened scope"], source: "local" }, "orig");
    expect(r).toMatchObject({ original: "orig", improved: "better", changes: [{ kind: "change", why: "tightened scope" }] });
    expect(normalizePromptUp(null, "x")).toBeNull();
    expect(normalizePromptUp({ changes: [] }, "x")).toBeNull();
  });

  test("overlay shows a unified diff, changes, and accept/keep hitboxes", () => {
    const frame = renderPromptUpOverlay({
      screenW: 90, screenH: 30, style,
      original: "fix the bug",
      improved: "Task: fix the login bug\nAcceptance: tests pass.",
      changes: [{ kind: "structure", why: "added a Task heading" }],
      source: "local",
    });
    const text = frame.lines.join("\n");
    expect(text).toContain("− your words · + improved (local) · +2 −1 lines");
    expect(text).toContain("− fix the bug");
    expect(text).toContain("+ Task: fix the login bug");
    expect(text).toContain("+ Acceptance: tests pass.");
    expect(text).toContain("What changed and why:");
    expect(text).toContain("structure: added a Task heading");
    expect(text).toContain("nothing is replaced yet");
    expect([...frame.hit.values()].sort()).toEqual(["accept", "keep"]);
    for (const y of frame.hit.keys()) expect(y).toBeLessThan(30);
  });

  test("REGRESSION: huge draft keeps accept/keep pinned in-viewport and scrolls", () => {
    const original = Array.from({ length: 300 }, (_, i) => `line ${i} do the thing`).join("\n");
    const improved = Array.from({ length: 300 }, (_, i) => `Task ${i}: do the thing properly`).join("\n");
    const frame = renderPromptUpOverlay({ screenW: 80, screenH: 24, style, original, improved, changes: [], source: "local" });
    expect(frame.lines).toHaveLength(24);
    expect(frame.maxScroll).toBeGreaterThan(0);
    const text = frame.lines.join("\n");
    expect(text).toContain("enter / y — use the improved prompt");
    expect(text).toContain("esc / n — keep my original");
    expect(text).toContain("scroll");
    for (const y of frame.hit.keys()) expect(y).toBeLessThan(24);
    // Scroll clamps at both ends; the tail is reachable.
    const tail = renderPromptUpOverlay({ screenW: 80, screenH: 24, style, original, improved, changes: [], source: "local", scroll: 99999 });
    expect(tail.scroll).toBe(tail.maxScroll);
    expect(tail.lines.join("\n")).toContain("What changed and why:");
    const neg = renderPromptUpOverlay({ screenW: 80, screenH: 24, style, original, improved, changes: [], source: "local", scroll: -5 });
    expect(neg.scroll).toBe(0);
  });

  test("hostile inputs: 5000-line paste is capped+labelled, giant word, narrow 40 cols", () => {
    const huge = Array.from({ length: 5000 }, (_, i) => `x${i}`).join("\n");
    const frame = renderPromptUpOverlay({ screenW: 80, screenH: 24, style, original: huge, improved: huge + "\nextra", changes: [], source: "local", scroll: 99999 });
    expect(frame.lines.join("\n")).toContain("diff truncated at 600 lines per side");
    const word = renderPromptUpOverlay({ screenW: 40, screenH: 16, style, original: "a".repeat(5000), improved: "b".repeat(5000), changes: [{ kind: "k", why: "w".repeat(500) }], source: "local" });
    expect(word.lines).toHaveLength(16);
    for (const l of word.lines) expect(l.length).toBeLessThanOrEqual(40);
    for (const y of word.hit.keys()) expect(y).toBeLessThan(16);
  });

  test("context lines survive: unchanged lines render unsigned inside hunks", () => {
    const frame = renderPromptUpOverlay({
      screenW: 90, screenH: 30, style,
      original: "keep this\nchange me\nkeep that",
      improved: "keep this\nchanged\nkeep that",
      changes: [], source: "local",
    });
    const text = frame.lines.join("\n");
    expect(text).toContain("  keep this");
    expect(text).toContain("− change me");
    expect(text).toContain("+ changed");
    expect(text).toContain("+1 −1 lines");
  });

  test("overlay with zero changes says so plainly", () => {
    const frame = renderPromptUpOverlay({ screenW: 80, screenH: 24, style, original: "a", improved: "a", changes: [], source: "local" });
    expect(frame.lines.join("\n")).toContain("no changes");
  });
});

describe("palette entries for skills + promptup", () => {
  test("nativeCommandEntries carries /skills and /promptup actions", () => {
    const entries = nativeCommandEntries();
    expect(entries.map((e) => e.label)).toEqual(["/skills", "/skills new", "/skills import", "/skills paste", "/promptup"]);
    expect(entries[1]!.action).toEqual({ type: "skills-new" });
    expect(entries[0]!.action).toEqual({ type: "skills" });
    expect(entries[2]!.action).toEqual({ type: "skills-import" });
    expect(entries[3]!.action).toEqual({ type: "skills-paste" });
    expect(entries[4]!.action).toEqual({ type: "promptup" });
  });

  test("skill rows are searchable and inject by name", () => {
    const entries = skillPaletteEntries([{ name: "de-slop", detail: "bundled · reviewing UI" }]);
    expect(entries[0]).toMatchObject({ label: "skill:de-slop", category: "skill", action: { type: "skill", name: "de-slop" } });
    const rows = searchPalette("de-slop", [...nativeCommandEntries(), ...entries], 10);
    expect(rows[0]!.entry.label).toBe("skill:de-slop");
  });

  test("paletteItems includes skills + native commands; empty query groups Skills", () => {
    const items = paletteItems({
      commands: [{ label: "/quick", command: "/quick" }],
      agents: [], files: [], sessions: [], models: [], themes: [],
      skills: [{ name: "promptup", detail: "bundled · vague tasks" }],
    });
    const labels = items.map((i) => i.label);
    expect(labels).toContain("skill:promptup");
    expect(labels).toContain("/skills");
    expect(labels).toContain("/promptup");
    const groups = groupRows(searchPalette("", items, 40)).filter((r) => r.kind === "header").map((r) => (r as { label: string }).label);
    expect(groups).toContain("Skills");
    expect(groups).toContain("Commands");
  });

  test("slash query finds /promptup and /skills", () => {
    const items = [...nativeCommandEntries(), ...skillPaletteEntries([{ name: "promptup" }])];
    expect(searchPalette("/promptup", items, 10).map((r) => r.entry.label)).toContain("/promptup");
    expect(searchPalette("/skills", items, 10).map((r) => r.entry.label)).toContain("/skills");
  });
});

describe("theme contrast (director: dim/brown body text too weak)", () => {
  test("Pharaonic muted is pinned: #78350f (1.47:1) → #bb934d (≥4.5:1), identity kept", () => {
    const raw = getPalette("pharaonic");
    expect(raw.muted).toBe("#78350f");
    expect(contrastRatio(raw.muted, raw.background)).toBeLessThan(2);
    const readable = readablePalette(raw);
    expect(readable.muted).toBe("#bb934d");
    expect(contrastRatio(readable.muted, readable.background)).toBeGreaterThanOrEqual(BODY_CONTRAST_FLOOR);
    // Identity: ground + brass accent + gold foreground unchanged.
    expect(readable.background).toBe(raw.background);
    expect(readable.accent).toBe(raw.accent);
    expect(readable.foreground).toBe(raw.foreground);
  });

  test("every theme's foreground + muted clears 4.5:1 after adaptation (no regressions)", () => {
    for (const p of listPalettes()) {
      const r = readablePalette(p);
      expect(contrastRatio(r.foreground, r.background)).toBeGreaterThanOrEqual(BODY_CONTRAST_FLOOR);
      expect(contrastRatio(r.muted, r.background)).toBeGreaterThanOrEqual(BODY_CONTRAST_FLOOR);
      expect(r.background).toBe(p.background);
      expect(r.accent).toBe(p.accent);
    }
  });

  test("already-readable muted colours are untouched", () => {
    for (const name of ["emerald", "neon", "cyberpunk"]) {
      const raw = getPalette(name);
      expect(readablePalette(raw).muted).toBe(raw.muted);
    }
  });

  test("contrastRatio/ensureContrast basics", () => {
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 0);
    expect(contrastRatio("#888888", "#888888")).toBeCloseTo(1, 5);
    expect(ensureContrast("#ffffff", "#000000", "#ffffff")).toBe("#ffffff");
    expect(contrastRatio(ensureContrast("#78350f", "#3f2c00", "#fef08a"), "#3f2c00")).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast("not-a-color", "#000000", "#ffffff")).toBe("not-a-color");
  });
});
