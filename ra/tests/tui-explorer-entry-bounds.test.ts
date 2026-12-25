// W1-m tui/explorer.ts entry bounds: junk at every exported entry
// degrades (never throws/coerces/injects), stored strings are
// control-stripped + capped PROVISIONAL, valid inputs byte-identical.
import { describe, expect, test } from "bun:test";
import {
  buildTree, flattenTree, toggleDir, renderExplorer, renderRightPane,
  parseWebResults, sessionExplorerRows,
  EXPLORER_NAME_MAX_CHARS, EXPLORER_PATH_MAX_CHARS, EXPLORER_TITLE_MAX_CHARS,
  EXPLORER_FLAT_MAX_ROWS, type TreeNode,
} from "../src/tui/explorer.ts";

const st = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
const evil = { toString() { throw new Error("evil"); } };
const getterNode: Record<string, unknown> = { path: "g", dir: false };
Object.defineProperty(getterNode, "name", { enumerable: true, get() { throw new Error("getter"); } });
const ESC = "\x1b";

describe("tui explorer entry bounds", () => {
  test("sessionExplorerRows: junk degrades, huge/control fields capped+stripped", () => {
    expect(sessionExplorerRows(null as never, 42 as never)).toEqual([]);
    expect(sessionExplorerRows([null, 42, { id: evil, cwd: "x", messageCount: "9" }] as never, "x"))
      .toEqual([{ id: "", cwd: "x", messages: 0, current: true }]);
    const huge = sessionExplorerRows(
      [{ id: "a".repeat(100_000) + ESC + "[31m\nINJ", cwd: "/x", messageCount: 1e99 }], "/x")[0]!;
    expect(huge.id.length).toBe(EXPLORER_NAME_MAX_CHARS);
    expect(huge.id).not.toContain(ESC);
    expect(huge.messages).toBe(1_000_000_000);
    // valid rows byte-identical
    expect(sessionExplorerRows(
      [{ id: "s1", cwd: "/a", messageCount: 3 }, { id: "s2", cwd: "/b", messageCount: 0 }], "/b"))
      .toEqual([
        { id: "s1", cwd: "/a", messages: 3, current: false },
        { id: "s2", cwd: "/b", messages: 0, current: true },
      ]);
  });

  test("toggleDir/flattenTree: junk, cyclic, getter, huge — bounded, marker on cap", () => {
    expect([...toggleDir(null as never, 42 as never)]).toEqual([]);
    expect([...toggleDir(new Set(["a"]), "p".repeat(100_000))]).toEqual(["a"]);
    expect([...toggleDir(new Set(), "src")]).toEqual(["src"]);
    expect(flattenTree(null as never, null as never)).toEqual([]);
    const cyc: TreeNode = { name: "a", path: "a", dir: true };
    cyc.children = [cyc];
    expect(flattenTree({ name: ".", path: "", dir: true, children: [cyc] }, new Set(["a"])).length)
      .toBeLessThanOrEqual(66);
    const junkKids = flattenTree(
      { name: ".", path: "", dir: true, children: [null, 42, "x", getterNode] } as never, new Set());
    expect(junkKids).toEqual([{ name: "", path: "g", dir: false, depth: 0 }]);
    const many: TreeNode[] = Array.from({ length: EXPLORER_FLAT_MAX_ROWS + 5 },
      (_, i) => ({ name: `f${i}`, path: `f${i}`, dir: false }));
    const flat = flattenTree({ name: ".", path: "", dir: true, children: many }, new Set());
    expect(flat.length).toBe(EXPLORER_FLAT_MAX_ROWS + 1);
    expect(flat[flat.length - 1]!.name).toBe("...");
    const ansi = flattenTree({ name: ".", path: "", dir: true, children: [
      { name: ESC + "[31mRED\nINJ" + "x".repeat(100_000), path: "p".repeat(100_000), dir: false }] }, new Set())[0]!;
    expect(ansi.name).not.toContain(ESC);
    expect(ansi.name.length).toBeLessThanOrEqual(EXPLORER_NAME_MAX_CHARS);
    expect(ansi.path.length).toBe(EXPLORER_PATH_MAX_CHARS);
  });

  test("buildTree/parseWebResults: junk opts/raw degrade, fields capped+stripped", () => {
    expect(buildTree(42 as never).children).toEqual([]);
    expect(buildTree("/nonexistent-ra-dir", null as never).children).toEqual([]);
    expect(parseWebResults(null as never)).toEqual([]);
    const huge = parseWebResults(
      `1. ${"t".repeat(500_000)}\nhttps://x/${"u".repeat(500_000)}\n${"s".repeat(500_000)}`)[0]!;
    expect(huge.title.length).toBe(EXPLORER_TITLE_MAX_CHARS);
    expect(parseWebResults(`1. ${ESC}[31mRED\nhttps://x\nsnip`)[0]!.title).not.toContain(ESC);
    expect(parseWebResults("1. Bun Docs\n   https://bun.sh/docs\n   fast runtime"))
      .toEqual([{ title: "Bun Docs", url: "https://bun.sh/docs", snippet: "fast runtime" }]);
  });

  test("renderRightPane: junk pane/kind/entries/style degrade, click indexes preserved", () => {
    expect(renderRightPane(null as never, null as never, 80, st)[0]!.text)
      .toContain("click a file");
    expect(renderRightPane({ kind: "nope" } as never, [], 80, st)[0]!.text).toContain("click a file");
    expect(renderRightPane({ kind: "file", path: "a.ts", content: 42 } as never, [], 80, st)
      .map((l) => l.text)).toContain("1 lines · 0 symbols");
    const card = renderRightPane(
      { kind: "agent", card: { role: 42, category: null, description: evil, scope: {} } } as never, [], 80, st);
    expect(card.map((l) => l.text).join("\n")).toContain("(no description)");
    const agents = renderRightPane({ kind: "agent" }, [null, 42, { role: evil }] as never, 80, st);
    expect(agents.filter((l) => l.entry !== undefined).map((l) => l.entry)).toEqual([2, 2]);
    const sess = renderRightPane(
      { kind: "sessions", list: [null, { id: 42, cwd: null, messages: "x", current: "yes" }] } as never, [], 80, st);
    expect(sess.filter((l) => l.entry !== undefined).map((l) => l.entry)).toEqual([1, 1]);
    expect(sess.map((l) => l.text).join("\n")).toContain("0 msg");
    const web = renderRightPane(
      { kind: "web", results: [null, { title: 42, url: null, snippet: evil }], query: 42 } as never, [], 80, st);
    expect(web.filter((l) => l.entry !== undefined).map((l) => l.entry)).toEqual([1, 1, 1]);
    expect(renderRightPane({ kind: "sessions", list: [] }, [], 80, null as never)
      .map((l) => l.text).join("\n")).toContain("(no saved sessions)");
    const throwingStyle = { accent: () => { throw new Error("x"); }, strong: () => 42, muted: (s: string) => "y".repeat(100_000), bar: st.bar };
    const styled = renderRightPane({ kind: "sessions", list: [{ id: "s1", cwd: "/a", messages: 1, current: true }] },
      [], 80, throwingStyle as never);
    expect(styled.every((l) => l.text.length < 1_000)).toBe(true);
  });

  test("renderRightPane: ANSI in body/fetched stripped, tabs kept, huge bounded", () => {
    const file = renderRightPane(
      { kind: "file", path: "a.ts", content: `${ESC}[31mRED\n\tindented` }, [], 80, st);
    const joined = file.map((l) => l.text).join("\n");
    expect(joined).not.toContain(ESC);
    expect(joined).toContain("\tindented");
    const fetched = renderRightPane(
      { kind: "web", results: [], query: "q", fetched: `${ESC}[2J${"x".repeat(100_000)}` }, [], 80, st);
    expect(fetched.every((l) => !l.text.includes(ESC) && l.text.length <= 80)).toBe(true);
    const junkFetched = renderRightPane(
      { kind: "web", results: [], query: "q", fetched: 42 } as never, [], 80, st);
    expect(junkFetched.map((l) => l.text).join("\n")).toContain("(no results)");
  });

  test("renderExplorer: junk opts/root/right/style degrade to a bounded frame", () => {
    const junk = renderExplorer(null as never);
    expect(junk.lines.length).toBe(24);
    expect(junk.lines.every((l) => l.length <= 80)).toBe(true);
    const frame = renderExplorer({
      screenW: 80, screenH: 24,
      root: { name: ".", path: "", dir: true, children: [
        { name: ESC + "[31mRED\nINJ" + "x".repeat(100_000), path: "p", dir: false },
        getterNode as never,
      ] },
      expanded: null, right: null, agents: null, ascii: false, style: st,
    } as never);
    expect(frame.lines.length).toBe(24);
    expect(frame.lines.every((l) => l.length <= 80 && !l.includes(ESC))).toBe(true);
  });

  test("valid frame/panes byte-identical to pre-fix pin", () => {
    const tag = { accent: (s: string) => `<a>${s}</a>`, strong: (s: string) => `<s>${s}</s>`,
      muted: (s: string) => `<m>${s}</m>`, bar: (s: string) => `<b>${s}</b>` };
    const root: TreeNode = { name: ".", path: "", dir: true, children: [
      { name: "src", path: "src", dir: true, children: [{ name: "app.ts", path: "src/app.ts", dir: false }] },
      { name: "README.md", path: "README.md", dir: false },
    ] };
    const agents = [{ role: "ptah", category: "core", description: "the coder agent",
      mode: "primary", scope: "builtin", path: "/x" }] as never[];
    const frame = renderExplorer({ screenW: 100, screenH: 8, root, expanded: new Set(["src"]),
      selectedPath: "src/app.ts",
      right: { kind: "file", path: "src/app.ts", content: "export function main() {\n\treturn 1;\n}\n" },
      agents, ascii: false, style: tag });
    expect(frame.lines).toEqual([
      "<s> explorer </s>                  <b> file </b><m> agents </m><m> sessions </m><m> web </m><m>  q…",
      " ▾ <s>src</s>                    <a>│</a> <s>src/app.ts</s>                                         ",
      "<a>▌</a>    app.ts               <a>│</a> <m>4 lines · 1 symbols</m>                                ",
      "   README.md                     <a>│</a>                                                           ",
      "                                 <a>│</a> <m>  1: function main</m>                                 ",
      "                                 <a>│</a>                                                           ",
      "                                 <a>│</a> <m>── content ──</m>                                      ",
      "                                 <a>│</a> export function main() {                                  ",
    ]);
    expect(frame.leftW).toBe(33);
    expect([...frame.leftHit.entries()]).toEqual([[1, "src"], [2, "src/app.ts"], [3, "README.md"]]);
    expect(flattenTree(root, new Set(["src"]))).toEqual([
      { name: "src", path: "src", dir: true, children: [{ name: "app.ts", path: "src/app.ts", dir: false }], depth: 0 },
      { name: "app.ts", path: "src/app.ts", dir: false, depth: 1 },
      { name: "README.md", path: "README.md", dir: false, depth: 0 },
    ]);
    expect(renderRightPane({ kind: "agent", card: { role: "ptah", category: "core",
      description: "the coder agent", scope: "builtin" } }, agents, 60, tag).map((l) => l.text))
      .toEqual(["<s>builder</s>", "<m>core · builtin</m>", "", "  the coder agent", "",
        "<m>delegate: agent:builder <task> in the prompt</m>", "<m>esc/back: back to the catalog</m>"]);
  });
});
