// tests/session-list-surfaces.test.ts — P10.6(c) residual (2026-12-17):
// TUI explorer/palette, /sessions command, and IDE ra/sessions were the
// last list surfaces parsing every transcript body via listSessions.
// They now read index-backed listSessionSummaries. Visible behaviour is
// unchanged except IDE ra/sessions, which returns metadata summaries
// (messageCount/checkpointCount/preview, no bodies) instead of full
// Session records — full transcript stays on ra/session. Negative
// control (pre-fix probe, temp HOME): IDE dropped a same-stat
// corrupt-body session and returned full message bodies; /sessions and
// TUI took the same full-parse path.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionExplorerRows } from "../src/tui/explorer.ts";
import { sessionPaletteEntries } from "../src/tui/palette.ts";

const SRC = join(import.meta.dir, "..", "src");

const SCRIPT = `
import { mkdirSync, writeFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
const home = process.env.HOME;
const dir = join(home, ".ra", "sessions");
const mode = process.argv[2];
const sess = (id, extra = {}) => ({
  id, cwd: "/tmp/" + id,
  messages: [{ role: "user", content: "hello from " + id, ts: 1 }],
  simpleMode: false, created: 1000, updated: 2000, ...extra,
});
const write = (name, s) => writeFileSync(join(dir, name), JSON.stringify(s));
if (mode !== "empty") mkdirSync(dir, { recursive: true });
if (mode === "rich" || mode === "hostile") {
  write("a.json", sess("a", { updated: 3000, cwd: "/work", modelOverride: "m1", parentId: "p0",
    messages: [1,2,3].map(i => ({ role: "user", content: "msg " + i, ts: i })),
    checkpoints: [{ checkpointId: "c1", messageIndex: 1, ts: 5 }] }));
  write("b.json", sess("b", { updated: 3000 })); // tie with a
  write("c.json", sess("c", { updated: undefined, created: 500, messages: [] }));
  writeFileSync(join(dir, "bad.json"), "{not json");
  if (mode === "hostile") writeFileSync(join(dir, ".ra-session-index"),
    JSON.stringify({ version: 1, entries: { "../evil.json": { mtimeMs: 1, size: 1, ino: 1, summary: null },
      "a.json": { mtimeMs: "x", size: -1, ino: 0, summary: { id: 42 } } } }));
}
if (mode === "huge") for (let i = 0; i < 60; i++)
  write("s" + i + ".json", sess("s" + i, { updated: 1000 + i }));
const sessMod = await import(${JSON.stringify(join(SRC, "server/session.ts"))});
if (mode === "corrupt") {
  write("a.json", sess("a", { updated: 2000, messages: [1,2,3].map(i => ({ role: "user", content: "x".repeat(300), ts: i })) }));
  const p = join(dir, "b.json");
  write("b.json", sess("b", { updated: 3000, messages: [1,2].map(i => ({ role: "user", content: "y".repeat(300), ts: i })) }));
  const fixed = new Date(1700000000000);
  utimesSync(p, fixed, fixed);
  sessMod.listSessionSummaries(); // build index at fixed mtime
  const st = statSync(p);
  writeFileSync(p, "z".repeat(st.size)); // same size+mtime+ino, body gone
  utimesSync(p, fixed, fixed);
  sessMod.clearSessionSummaryCache();
}
const { raHandlers } = await import(${JSON.stringify(join(SRC, "ide.ts"))});
const ide = (await raHandlers()["ra/sessions"]({})).sessions;
const { dispatchCommand } = await import(${JSON.stringify(join(SRC, "commands/index.ts"))});
const replies = [];
await dispatchCommand("/sessions", {
  config: {}, session: { id: "x", cwd: "/work", messages: [], simpleMode: false, created: 1 },
  plugins: { emit: async () => ({}) }, ctx: { cwd: "/work" },
  reply: (t) => replies.push(t),
});
const { sessionExplorerRows } = await import(${JSON.stringify(join(SRC, "tui/explorer.ts"))});
const { sessionPaletteEntries } = await import(${JSON.stringify(join(SRC, "tui/palette.ts"))});
const summaries = sessMod.listSessionSummaries();
const full = sessMod.listSessions();
console.log(JSON.stringify({
  ide, reply: replies.join("\\n"),
  explorer: sessionExplorerRows(summaries, "/work"),
  palette: sessionPaletteEntries(summaries),
  fullIds: full.map(s => s.id),
  fullReply: sessMod.formatSessions(full),
  fullExplorer: full.slice(0, 20).map(s => ({ id: s.id, cwd: s.cwd, messages: s.messages.length, current: s.cwd === "/work" })),
  fullPalette: full.slice(0, 20).map(s => ({ label: "session:" + s.id, category: "session", detail: s.cwd, action: { type: "session", id: s.id } })),
}));
`;

function run(mode: string) {
  const home = mkdtempSync(join(tmpdir(), "ra-sess-surfaces-"));
  try {
    const script = join(home, "probe.ts");
    writeFileSync(script, SCRIPT);
    const r = spawnSync(process.execPath, [script, mode], {
      encoding: "utf-8", timeout: 60_000,
      env: { ...process.env, HOME: home },
    });
    if (r.status !== 0) throw new Error(`probe ${mode} failed: ${r.stderr}`);
    return JSON.parse(r.stdout.trim().split("\n").pop()!);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

describe("session list surfaces on summaries", () => {
  test("rich store: surfaces equal full-scan equivalents, IDE shape is summaries", () => {
    const r = run("rich");
    expect(r.ide.map((s: any) => s.id)).toEqual(r.fullIds);
    expect(r.reply).toBe(r.fullReply); // /sessions byte-identical
    expect(r.explorer).toEqual(r.fullExplorer);
    expect(r.palette).toEqual(r.fullPalette);
    const a = r.ide.find((s: any) => s.id === "a");
    expect(a).toEqual({
      id: "a", cwd: "/work", created: 1000, updated: 3000,
      modelOverride: "m1", parentId: "p0", messageCount: 3,
      checkpointCount: 1, preview: "msg 1",
    });
    expect("messages" in a).toBe(false); // no transcript bodies over RPC
    expect(r.explorer.find((s: any) => s.id === "a").current).toBe(true);
  });

  test("same-stat corrupt body still lists from index metadata on every surface", () => {
    const r = run("corrupt");
    expect(r.fullIds).toEqual(["a"]); // full scan drops corrupt b
    expect(r.ide.map((s: any) => s.id)).toEqual(["b", "a"]);
    expect(r.ide[0].messageCount).toBe(2);
    expect(r.reply).toContain("b");
    expect(r.explorer.map((s: any) => s.id)).toEqual(["b", "a"]);
    expect(r.explorer[0].messages).toBe(2);
    expect(r.palette.map((s: any) => s.label)).toEqual(["session:b", "session:a"]);
  });

  test("hostile index falls back to parsing; surfaces unchanged", () => {
    const r = run("hostile");
    expect(r.ide.map((s: any) => s.id)).toEqual(r.fullIds);
    expect(r.reply).toBe(r.fullReply);
    expect(r.explorer).toEqual(r.fullExplorer);
  });

  test("empty store: every surface empty, /sessions says so", () => {
    const r = run("empty");
    expect(r.ide).toEqual([]);
    expect(r.explorer).toEqual([]);
    expect(r.palette).toEqual([]);
    expect(r.reply).toContain("(no sessions)");
  });

  test("huge store: TUI rows cap at newest 20, IDE/command list all in order", () => {
    const r = run("huge");
    expect(r.ide.length).toBe(60);
    expect(r.ide[0].id).toBe("s59");
    expect(r.ide[59].id).toBe("s0");
    expect(r.explorer.length).toBe(20);
    expect(r.explorer[0].id).toBe("s59");
    expect(r.explorer[19].id).toBe("s40");
    expect(r.palette.length).toBe(20);
    expect(r.reply).toBe(r.fullReply);
  });

  test("pure builders: cap, current flag, empty", () => {
    const sums = Array.from({ length: 25 }, (_, i) => ({
      id: `s${i}`, cwd: i === 0 ? "/here" : `/tmp/${i}`, messageCount: i,
    }));
    const rows = sessionExplorerRows(sums, "/here");
    expect(rows.length).toBe(20);
    expect(rows[0]).toEqual({ id: "s0", cwd: "/here", messages: 0, current: true });
    expect(sessionExplorerRows([], "/here")).toEqual([]);
    expect(sessionPaletteEntries(sums)[1]).toEqual({
      label: "session:s1", category: "session", detail: "/tmp/1",
      action: { type: "session", id: "s1" },
    });
    expect(sessionPaletteEntries([])).toEqual([]);
  });

  test("no list surface calls full listSessions (latestSession is the only caller)", () => {
    for (const rel of ["tui/app.ts", "ide.ts", "commands/index.ts"]) {
      const src = readFileSync(join(SRC, rel), "utf-8");
      expect(src.includes("listSessions(")).toBe(false);
      expect(src.includes("listSessionSummaries")).toBe(true);
    }
    const session = readFileSync(join(SRC, "server/session.ts"), "utf-8");
    // definition + latestSession only
    expect(session.match(/listSessions\(\)/g)?.length).toBe(2);
  });
});
