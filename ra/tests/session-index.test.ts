// tests/session-index.test.ts — P10.6(c) residual (2026-12-17):
// pagination bounded list output, but a cold CLI still parsed every
// session body before windowing. listSessionSummaries now backs onto
// a persistent metadata index (.ra-session-index inside the sessions
// dir, deliberately not *.json so older versions ignore it): entries
// validated mtime+size+ino against a fresh readdir+stat, any doubt
// falls back to parsing the session file and self-heals the index.
// These tests pin byte-identical output vs the full-scan path
// (RA_NO_SESSION_INDEX=1 / useIndex:false), no-body-parse on index
// hit, and the hostile-index matrix. Negative control (pre-fix):
// no index file was ever written and every cold list parsed bodies
// (the corrupt-body pin below listed nothing for that session).

import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SESSION_INDEX_FILE,
  SESSION_INDEX_MAX_BYTES,
  clearSessionSummaryCache,
  formatSessionSummaries,
  formatSessions,
  listSessionSummaries,
  type Session,
} from "../src/server/session.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function store(): string {
  return mkdtempSync(join(tmpdir(), "ra-sess-index-"));
}

function sess(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    cwd: `/tmp/${id}`,
    messages: [{ role: "user", content: `hello from ${id}`, ts: 1 }],
    simpleMode: false,
    created: 1000,
    updated: 2000,
    ...extra,
  };
}

function write(dir: string, name: string, session: Record<string, unknown>): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(session));
  return p;
}

/** Cold listing: in-memory cache dropped, on-disk index remains. */
function cold(dir: string) {
  clearSessionSummaryCache();
  return listSessionSummaries(dir);
}

function fullScan(dir: string) {
  clearSessionSummaryCache();
  return listSessionSummaries(dir, undefined, { useIndex: false });
}

function readIndex(dir: string): { version: number; entries: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(dir, SESSION_INDEX_FILE), "utf-8"));
}

describe("session metadata index", () => {
  test("first list builds the index; cold list is identical to full scan", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a", { updated: 2000, modelOverride: "m1", parentId: "p0",
        checkpoints: [{ checkpointId: "c1", messageIndex: 1, ts: 5 }] }));
      write(dir, "b.json", sess("b", { updated: 3000 }));
      write(dir, "c.json", sess("c", { updated: undefined, created: 500 }));
      writeFileSync(join(dir, "bad.json"), "{not json");
      writeFileSync(join(dir, "nocwd.json"), JSON.stringify({ id: "nocwd", messages: [] }));
      expect(existsSync(join(dir, SESSION_INDEX_FILE))).toBe(false);
      const first = listSessionSummaries(dir);
      expect(first.map((s) => s.id)).toEqual(["b", "a", "c"]);
      expect(SESSION_INDEX_FILE.endsWith(".json")).toBe(false); // old versions ignore it
      const idx = readIndex(dir);
      expect(idx.version).toBe(1);
      expect(Object.keys(idx.entries).sort()).toEqual(["a.json", "b.json", "bad.json", "c.json", "nocwd.json"]);
      expect(cold(dir)).toEqual(first);
      expect(fullScan(dir)).toEqual(first);
      expect(cold(dir)).toEqual(fullScan(dir));
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("index hit does not parse the body (same-stat corrupt body still lists from metadata)", () => {
    const dir = store();
    try {
      const p = write(dir, "a.json", sess("a", { messages: [
        { role: "user", content: "x".repeat(4000), ts: 1 },
      ] }));
      write(dir, "b.json", sess("b", { updated: 3000 }));
      const fixed = new Date(1_700_000_000_000); // exact ms: utimes round-trips
      utimesSync(p, fixed, fixed);
      const before = listSessionSummaries(dir);
      expect(before.map((s) => s.id)).toEqual(["b", "a"]);
      // Corrupt the body in place, preserving size + mtime + ino:
      // only a body parse could notice. Full scan drops it; the
      // validated index entry answers without reading the body.
      const st = statSync(p);
      writeFileSync(p, "z".repeat(st.size));
      utimesSync(p, fixed, fixed);
      expect(cold(dir)).toEqual(before);
      expect(fullScan(dir).map((s) => s.id)).toEqual(["b"]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("equivalence on a rich store: ties, duplicate ids, filtered counts", () => {
    const dir = store();
    try {
      write(dir, "one.json", sess("dup", { updated: 5000 }));
      write(dir, "two.json", sess("dup", { updated: 5000, cwd: "/tmp/other" }));
      write(dir, "tie1.json", sess("tie1", { updated: 4000 }));
      write(dir, "tie2.json", sess("tie2", { updated: 4000 }));
      write(dir, "messy.json", sess("messy", { updated: 6000, messages: [
        { role: "user", content: "real", ts: 1 },
        { role: "bogus", content: "dropped", ts: 2 },
        { role: "assistant", content: 42, ts: 3 },
        "junk",
      ], checkpoints: [
        { checkpointId: "ok", messageIndex: 0, ts: 1 },
        { checkpointId: 9, messageIndex: 0 },
        "junk",
      ] }));
      const expected = fullScan(dir);
      expect(expected.filter((s) => s.id === "dup").length).toBe(2);
      expect(expected.find((s) => s.id === "messy")!.messageCount).toBe(1);
      expect(expected.find((s) => s.id === "messy")!.checkpointCount).toBe(1);
      listSessionSummaries(dir); // build index
      expect(cold(dir)).toEqual(expected);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("external edits are seen cold: size change, same-size+mtime, replacement inode", () => {
    const dir = store();
    try {
      const p = write(dir, "a.json", sess("aaaa"));
      listSessionSummaries(dir);
      // size change
      write(dir, "a.json", sess("aaaa", { messages: [
        { role: "user", content: "one", ts: 1 },
        { role: "assistant", content: "two", ts: 2 },
      ] }));
      expect(cold(dir)[0]!.messageCount).toBe(2);
      // same size, new mtime
      write(dir, "a.json", sess("bbbb", { messages: [
        { role: "user", content: "one", ts: 1 },
        { role: "assistant", content: "two", ts: 2 },
      ] }));
      const later = new Date(Date.now() + 60_000);
      utimesSync(p, later, later);
      expect(cold(dir)[0]!.id).toBe("bbbb");
      // replaced file: same size, mtime restored exactly, new inode
      const fixed = new Date(1_700_000_100_000);
      utimesSync(p, fixed, fixed);
      expect(cold(dir)[0]!.id).toBe("bbbb"); // index now records fixed mtime
      const st = statSync(p);
      const tmp = join(dir, "replacement.tmp");
      writeFileSync(tmp, JSON.stringify(sess("cccc", { messages: [
        { role: "user", content: "one", ts: 1 },
        { role: "assistant", content: "two", ts: 2 },
      ] })));
      utimesSync(tmp, fixed, fixed);
      renameSync(tmp, p);
      expect(statSync(p).size).toBe(st.size);
      expect(statSync(p).ino).not.toBe(st.ino);
      expect(cold(dir)[0]!.id).toBe("cccc");
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("deleted and renamed sessions never ghost; index pruned on disk", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      write(dir, "b.json", sess("b", { updated: 3000 }));
      listSessionSummaries(dir);
      unlinkSync(join(dir, "b.json"));
      expect(cold(dir).map((s) => s.id)).toEqual(["a"]);
      expect(Object.keys(readIndex(dir).entries)).toEqual(["a.json"]);
      renameSync(join(dir, "a.json"), join(dir, "renamed.json"));
      expect(cold(dir).map((s) => s.id)).toEqual(["a"]);
      expect(Object.keys(readIndex(dir).entries)).toEqual(["renamed.json"]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("sessions written between index build and list appear", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      listSessionSummaries(dir);
      write(dir, "new.json", sess("new", { updated: 9000 }));
      expect(cold(dir).map((s) => s.id)).toEqual(["new", "a"]);
      expect(cold(dir).map((s) => s.id)).toEqual(["new", "a"]); // now indexed too
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("corrupt/truncated/wrong-version/huge index falls back and self-heals", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      write(dir, "b.json", sess("b", { updated: 3000 }));
      const expected = fullScan(dir);
      const indexPath = join(dir, SESSION_INDEX_FILE);
      const variants = [
        "garbage{{{",
        '{"version":1,"entries":{"a.json":{"mtimeMs":1', // truncated
        JSON.stringify({ version: 99, entries: {} }),
        JSON.stringify({ version: 1, entries: [] }),
        JSON.stringify(["not", "an", "object"]),
        "x".repeat(SESSION_INDEX_MAX_BYTES + 1),
      ];
      for (const v of variants) {
        writeFileSync(indexPath, v);
        expect(cold(dir)).toEqual(expected);
        const healed = readIndex(dir); // rewritten valid
        expect(healed.version).toBe(1);
        expect(Object.keys(healed.entries).sort()).toEqual(["a.json", "b.json"]);
        expect(cold(dir)).toEqual(expected); // healed index serves cold
      }
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("hostile entries refused: traversal keys, bad types, huge preview", () => {
    const dir = store();
    const outside = store();
    try {
      write(outside, "evil.json", sess("evil", { updated: 99999 }));
      write(dir, "a.json", sess("a"));
      listSessionSummaries(dir);
      const idx = readIndex(dir) as { version: number; entries: Record<string, any> };
      const aEntry = idx.entries["a.json"];
      idx.entries["../evil.json"] = { ...aEntry, summary: { ...aEntry.summary, id: "evil" } };
      idx.entries["sub/dir.json"] = aEntry;
      idx.entries["/abs.json"] = aEntry;
      idx.entries["badtypes.json"] = { mtimeMs: "soon", size: -1, ino: 1.5, summary: null };
      idx.entries["a.json"] = { ...aEntry, summary: { ...aEntry.summary, preview: "p".repeat(5000), messageCount: -3 } };
      writeFileSync(join(dir, SESSION_INDEX_FILE), JSON.stringify(idx));
      const out = cold(dir);
      expect(out.map((s) => s.id)).toEqual(["a"]); // evil never listed, a re-parsed
      expect(out[0]!.preview).toBe("hello from a");
      expect(out[0]!.messageCount).toBe(1);
      // healed entry for a.json is the real summary again
      expect((readIndex(dir).entries["a.json"] as any).summary.preview).toBe("hello from a");
    } finally { rmSync(dir, { recursive: true }); rmSync(outside, { recursive: true }); }
  });

  test("huge cwd is listed in full (re-parsed), never truncated into the index", () => {
    const dir = store();
    try {
      const bigCwd = `/tmp/${"d".repeat(6000)}`;
      write(dir, "big.json", sess("big", { cwd: bigCwd }));
      write(dir, "a.json", sess("a", { updated: 3000 }));
      listSessionSummaries(dir);
      const out = cold(dir);
      expect(out.find((s) => s.id === "big")!.cwd).toBe(bigCwd);
      expect(readIndex(dir).entries["big.json"]).toBeUndefined();
      expect(cold(dir)).toEqual(fullScan(dir));
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("future mtime / clock skew and empty stores", () => {
    const dir = store();
    try {
      expect(cold(dir)).toEqual([]);
      expect(listSessionSummaries(join(dir, "nope"))).toEqual([]);
      const p = write(dir, "a.json", sess("a", { updated: 9_999_999_999_999 }));
      const future = new Date(Date.now() + 365 * 24 * 3600 * 1000);
      utimesSync(p, future, future);
      write(dir, "b.json", sess("b", { updated: 3000 }));
      const first = listSessionSummaries(dir);
      expect(first.map((s) => s.id)).toEqual(["a", "b"]);
      expect(cold(dir)).toEqual(first);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("unwritable index still lists (index is never a gate)", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      // A directory where the index file belongs: load refuses it,
      // atomic rename onto it fails — listing must not care. (chmod
      // cannot simulate this: the test box runs as root.)
      mkdirSync(join(dir, SESSION_INDEX_FILE));
      expect(cold(dir).map((s) => s.id)).toEqual(["a"]);
      expect(cold(dir).map((s) => s.id)).toEqual(["a"]);
      rmSync(join(dir, SESSION_INDEX_FILE), { recursive: true });
      expect(cold(dir).map((s) => s.id)).toEqual(["a"]); // heals once writable
      expect(readIndex(dir).version).toBe(1);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("formatSessionSummaries is byte-identical to formatSessions", () => {
    const sessions: Session[] = [
      { id: "a", cwd: "/tmp/a", simpleMode: false, created: 1000, updated: 2000,
        messages: [{ role: "user", content: "hi", ts: 1 }] },
      { id: "b", cwd: "/tmp/b", simpleMode: false, created: 500, messages: [] },
    ];
    const dir = store();
    try {
      for (const s of sessions) write(dir, `${s.id}.json`, s as unknown as Record<string, unknown>);
      const summaries = listSessionSummaries(dir);
      expect(formatSessionSummaries(summaries)).toBe(formatSessions(sessions));
      const page = { total: 5, offset: 0, limit: 2, truncated: true, command: "ra sessions" };
      expect(formatSessionSummaries(summaries, page)).toBe(formatSessions(sessions, page));
      expect(formatSessionSummaries([], { total: 5, offset: 9, limit: 2, truncated: false, command: "ra sessions" }))
        .toBe(formatSessions([], { total: 5, offset: 9, limit: 2, truncated: false, command: "ra sessions" }));
      expect(formatSessionSummaries([])).toBe(formatSessions([]));
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("same-process save/delete mark index entries dirty (source pin)", () => {
    const src = readFileSync(join(import.meta.dir, "../src/server/session.ts"), "utf-8");
    expect(src).toContain("indexDirtyPaths.add(p)");
    expect(src).toContain("indexDirtyPaths.add(join(dir, f))");
    expect(src).toContain('process.env.RA_NO_SESSION_INDEX !== "1"');
  });
});

describe("CLI cold listing via index (temp HOME)", () => {
  function run(home: string, argv: string[], env: Record<string, string> = {}) {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8", timeout: 60_000,
      env: { ...process.env, HOME: home, ...env },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  }

  function seedHome(n: number): string {
    const home = mkdtempSync(join(tmpdir(), "ra-sess-index-cli-"));
    const dir = join(home, ".ra", "sessions");
    mkdirSync(dir, { recursive: true });
    for (let i = 1; i <= n; i++) {
      writeFileSync(join(dir, `sess-${i}.json`), JSON.stringify({
        id: `sess-${i}`, cwd: `/tmp/proj-${i}`,
        messages: [{ role: "user", content: `body ${i} ${"x".repeat(2000)}`, ts: 1 }],
        simpleMode: false, created: 1000 + i, updated: 2000 + i,
        modelOverride: `model-${i}`, parentId: `parent-${i}`,
        checkpoints: [{ checkpointId: `cp-${i}`, messageIndex: 0, ts: 1 }],
      }));
    }
    return home;
  }

  test("byte-identical output: first run, index-hit run, RA_NO_SESSION_INDEX run", () => {
    const home = seedHome(30);
    try {
      const argvs = [
        ["sessions", "--json"], ["sessions", "--limit", "5", "--json"],
        ["sessions", "--limit", "5", "--offset", "28"],
        ["session", "list", "--json"], ["session", "list", "--limit", "3"],
        ["sessions"], ["session", "list"],
      ];
      for (const argv of argvs) {
        const first = run(home, argv);
        const hit = run(home, argv);
        const noIndex = run(home, argv, { RA_NO_SESSION_INDEX: "1" });
        expect(first.code).toBe(0);
        expect(hit.out).toBe(first.out);
        expect(noIndex.out).toBe(first.out);
        expect(hit.err).toBe(first.err);
      }
      expect(existsSync(join(home, ".ra", "sessions", SESSION_INDEX_FILE))).toBe(true);
    } finally { rmSync(home, { recursive: true }); }
  }, 60_000);

  test("RA_NO_SESSION_INDEX=1 never writes the index", () => {
    const home = seedHome(3);
    try {
      const r = run(home, ["sessions", "--json"], { RA_NO_SESSION_INDEX: "1" });
      expect(r.code).toBe(0);
      expect(existsSync(join(home, ".ra", "sessions", SESSION_INDEX_FILE))).toBe(false);
    } finally { rmSync(home, { recursive: true }); }
  });

  test("concurrent cold listings all succeed and leave a valid index", async () => {
    const home = seedHome(40);
    try {
      const runs = await Promise.all([0, 1, 2, 3].map(() => new Promise<{ code: number; out: string }>((resolve) => {
        const child = spawn(process.execPath, [CLI, "sessions", "--limit", "5", "--json"], {
          env: { ...process.env, HOME: home },
        });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.on("close", (code) => resolve({ code: code ?? -1, out }));
      })));
      for (const r of runs) {
        expect(r.code).toBe(0);
        expect(JSON.parse(r.out).total).toBe(40);
        expect(r.out).toBe(runs[0]!.out);
      }
      const idx = JSON.parse(readFileSync(join(home, ".ra", "sessions", SESSION_INDEX_FILE), "utf-8"));
      expect(idx.version).toBe(1);
      expect(Object.keys(idx.entries).length).toBe(40);
    } finally { rmSync(home, { recursive: true }); }
  });
});
