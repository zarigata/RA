import { describe, expect, test } from "bun:test";
import {
  paletteItems, searchPalette, groupRows, themeProblemEntries,
  skillPaletteEntries, sessionPaletteEntries, collectProjectFiles,
  PALETTE_ENTRIES_SCAN_MAX, PALETTE_QUERY_MAX_CHARS,
} from "../src/tui/palette.ts";

// W1-m delegate beyond tui/markdown (loop 2316Z): palette render
// bounds capped label/detail/rows, but entry delegates leaked —
// null/junk sources or elements and throwing getters raw-threw (one
// junk row masked the whole palette), label/detail/insert text
// echoed ANSI/OSC/control verbatim (OSC-8 link, CSI clear, BEL,
// NUL), and searchPalette/groupRows scanned/mapped unbounded entry
// lists. Offline only; valid sources/entries byte-identical below.

const base = {
  commands: [{ label: "/help", detail: "help", command: "/help" }],
  agents: [{ name: "planner", model: "m1" }],
  files: ["src/app.ts"],
  sessions: [{ id: "s1", detail: "/tmp/x" }],
  models: ["glm-small"],
  themes: [{ id: "dark", name: "Dark" }],
  skills: [{ name: "de-slop", detail: "clean" }],
};

describe("tui palette entry bounds (W1-m)", () => {
  test("junk sources/elements/fields and throwing getters skip, never throw or coerce", () => {
    expect(paletteItems(null as never).map((e) => e.label)).toContain("/exit");
    expect(paletteItems({ commands: "x", agents: 42, files: {}, sessions: null, models: "m", themes: 1, skills: "s" } as never)
      .map((e) => e.label)).toContain("/skills");
    const junk = paletteItems({
      commands: [null, 42, {}, { label: {}, command: "/x" }, { label: "/ok", command: "/ok" }],
      agents: [null, {}, { name: 42 }],
      files: [null, 42, {}, "ok.ts"],
      sessions: [null, {}],
      models: [null, 42, {}],
      themes: [null, {}],
      skills: [null, {}],
    } as never);
    expect(junk.map((e) => e.label)).toContain("/ok");
    expect(junk.map((e) => e.label)).toContain("ok.ts");
    expect(JSON.stringify(junk)).not.toContain("[object Object]");
    const getterSrc = Object.defineProperty({}, "commands", { get() { throw new Error("g"); } });
    expect(() => paletteItems(getterSrc as never)).not.toThrow();
    const getterElem = Object.defineProperty({}, "label", { get() { throw new Error("lg"); } });
    expect(paletteItems({ ...base, commands: [getterElem] } as never).map((e) => e.label)).toContain("src/app.ts");
    expect(skillPaletteEntries([null, 42, {}, { name: "ok" }] as never).map((e) => e.label)).toEqual(["skill:ok"]);
    expect(sessionPaletteEntries([null, 42, {}, { id: "ok", cwd: "/x" }] as never).map((e) => e.label)).toEqual(["session:ok"]);
    const getterFile = Object.defineProperty({}, "file", { get() { throw new Error("fg"); } });
    expect(themeProblemEntries([null, getterFile] as never)).toHaveLength(2);
  });

  test("ANSI/OSC/control never reach label/detail/insert/command text", () => {
    const items = paletteItems({
      commands: [{ label: "\x1b]8;;http://evil.example\x07click\x1b[2J", detail: "\x07\x00d", command: "/x\x1b[2J" }],
      agents: [{ name: "\x1b[31mplanner", model: "\x07m" }],
      files: ["\x1b[31mevil.ts"],
      sessions: [{ id: "\x1b[2Js1", detail: "\x07here" }],
      models: ["\x1b[31mglm-small"],
      themes: [{ id: "\x1b[31mdark", name: "\x07Dark" }],
      skills: [{ name: "\x1b[31mde-slop", detail: "\x07clean" }],
    });
    const display = items.map((e) => `${e.label}\n${e.detail ?? ""}`).join("\n");
    expect(display).not.toContain("\x1b");
    expect(display).not.toContain("\x07");
    expect(display).not.toContain("\x00");
    expect(display).not.toContain("evil.example");
    expect(items[0]!.label).toBe("click");
    expect(items[0]!.action).toEqual({ type: "command", command: "/x" });
    expect(items.find((e) => e.category === "file")!.action).toEqual({ type: "insert", text: "@evil.ts " });
    expect(items.find((e) => e.category === "agent")!.label).toBe("agent:planner");
    // Identity payloads stay intact (render-bounds pin); labels strip.
    expect(items.find((e) => e.category === "session")!.action).toEqual({ type: "session", id: "\x1b[2Js1" });
    expect(themeProblemEntries([{ file: "\x1b[2Jevil.json", reason: "\x07bad" }] as never)[0]!.label)
      .toBe("theme-refused:evil.json");
    // Search/group sanitise foreign entries the same way.
    const foreign = [{ label: "\x1b[31m/help", category: "command", detail: "\x07h", action: { type: "command", command: "/help" } }] as never;
    expect(searchPalette("help", foreign)[0]!.entry.label).toBe("/help");
    expect(groupRows([{ entry: foreign[0], indices: [] }] as never)[1]).toMatchObject({ kind: "row" });
  });

  test("search/group scans and query are bounded; junk entries skipped", () => {
    const valid = paletteItems(base);
    expect(searchPalette("help", null as never)).toEqual([]);
    expect(searchPalette("help", [null, 42, {}, { label: 42, category: "command" }, ...valid] as never)
      .map((r) => r.entry.label)).toContain("/help");
    expect(searchPalette("", [null, {}, { label: "x", category: "bogus", action: { type: "exit" } }] as never)).toEqual([]);
    const getter = Object.defineProperty({ category: "command", action: { type: "exit" } }, "label", { get() { throw new Error("lg"); } });
    expect(searchPalette("x", [getter] as never)).toEqual([]);
    expect(searchPalette("x".repeat(PALETTE_QUERY_MAX_CHARS + 1), valid)).toEqual([]);
    expect(searchPalette("x".repeat(100_000), valid)).toEqual([]);
    expect(searchPalette(42 as never, valid, 5)).toHaveLength(5);
    // Scan cap: a match past the cap is not scanned; inside it is.
    const filler = Array.from({ length: PALETTE_ENTRIES_SCAN_MAX }, (_, i) => ({
      label: `zzz${i}`, category: "file" as const, action: { type: "exit" as const },
    }));
    const needle = { label: "needle", category: "file" as const, action: { type: "exit" as const } };
    expect(searchPalette("needle", [...filler, needle] as never)).toEqual([]);
    expect(searchPalette("needle", [needle, ...filler] as never)).toHaveLength(1);
    const rows = Array.from({ length: PALETTE_ENTRIES_SCAN_MAX + 500 }, () => ({ entry: needle, indices: [] }));
    expect(groupRows(rows as never)).toHaveLength(PALETTE_ENTRIES_SCAN_MAX + 1);
    expect(groupRows(null as never)).toEqual([]);
    expect(groupRows([null, {}, { entry: null }, { entry: { category: "bogus" } }] as never)).toEqual([]);
  });

  test("valid palette/search/group output byte-identical; collect cwd junk refuses", async () => {
    const items = paletteItems(base);
    expect(items.slice(0, 8)).toEqual([
      { label: "/help", category: "command", detail: "help", action: { type: "command", command: "/help" } },
      { label: "agent:planner", category: "agent", detail: "delegate a task to planner (m1)", action: { type: "insert", text: "agent:planner " } },
      { label: "src/app.ts", category: "file", detail: "insert file reference", action: { type: "insert", text: "@src/app.ts " } },
      { label: "session:s1", category: "session", detail: "/tmp/x", action: { type: "session", id: "s1" } },
      { label: "model:glm-small", category: "model", detail: "use as implementation model (big)", action: { type: "model", slot: "small", model: "glm-small" } },
      { label: "model-small:glm-small", category: "model", detail: "use as planning model (small)", action: { type: "model", slot: "small", model: "glm-small" } },
      { label: "theme:dark", category: "theme", detail: "Dark", action: { type: "theme", theme: "dark" } },
      { label: "skill:de-slop", category: "skill", detail: "clean", action: { type: "skill", name: "de-slop" } },
    ]);
    expect(searchPalette("/the", items).map((r) => r.entry.label)).toContain("theme:dark");
    expect(searchPalette("", items, 40)[0]!.entry).toBe(items[0]!);
    expect(groupRows(searchPalette("", items, 40)).filter((g) => g.kind === "header").map((g) => (g as { label: string }).label))
      .toEqual(["Commands", "Agents", "Skills", "Project files", "Sessions", "Models", "Themes"]);
    expect(await collectProjectFiles(null as never)).toEqual([]);
    expect(await collectProjectFiles("")).toEqual([]);
    expect(PALETTE_ENTRIES_SCAN_MAX).toBe(8192);
  });
});
