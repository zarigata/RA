// tests/sessions-pagination.test.ts — P10.6(c) residual (2026-12-17):
// `ra sessions` / `ra session list` dumped every session, so --json
// output grew past spawn maxBuffer (ENOBUFS) on a large real store.
// --limit/--offset now page both list surfaces (text + JSON), JSON
// gains additive total/offset/limit/truncated, the default stays
// all-sessions, and hostile windows are named usage errors (exit 2).
// Negative control (pre-fix, verified at slice start): both commands
// rejected --limit as an unknown flag (exit 2) and --json carried no
// total/limit fields. All spawns run against a temp HOME store.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SESSION_PAGE_LIMIT_MAX,
  SESSION_PAGE_OFFSET_MAX,
  formatSessions,
  paginateSessions,
  type Session,
} from "../src/server/session.ts";
import { COMMAND_HELP } from "../src/cli-help.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

interface RunResult { code: number; out: string; err: string }

function run(home: string, ...argv: string[]): RunResult {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 60_000,
    env: { ...process.env, HOME: home },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Seed `n` sessions sess-1..sess-n; higher n = newer (updated). */
function seed(home: string, n: number): void {
  const dir = join(home, ".ra", "sessions");
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= n; i++) {
    writeFileSync(join(dir, `sess-${i}.json`), JSON.stringify({
      id: `sess-${i}`,
      cwd: `/tmp/proj-${i}`,
      messages: [{ role: "user", content: `transcript body ${i}`, ts: 1 }],
      simpleMode: false,
      created: 1_000 + i,
      updated: 2_000 + i,
      modelOverride: `model-${i}`,
      parentId: `parent-${i}`,
      checkpoints: [{ checkpointId: `cp-${i}`, messageIndex: 0, ts: 1 }],
    }));
  }
}

function withStore<T>(n: number, fn: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "ra-sess-page-"));
  try {
    seed(home, n);
    return fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const ids = (body: { sessions: Array<{ id: string }> }) => body.sessions.map((s) => s.id);

describe("paginateSessions (pure window)", () => {
  const all = ["a", "b", "c", "d", "e"];

  test("default is all rows, limit null, never truncated", () => {
    expect(paginateSessions(all)).toEqual({ items: all, total: 5, offset: 0, limit: null, truncated: false });
    expect(paginateSessions([])).toEqual({ items: [], total: 0, offset: 0, limit: null, truncated: false });
  });

  test("limit/offset windows keep input order and honest truncated", () => {
    expect(paginateSessions(all, { limit: 2 })).toMatchObject({ items: ["a", "b"], truncated: true });
    expect(paginateSessions(all, { limit: 2, offset: 2 })).toMatchObject({ items: ["c", "d"], truncated: true });
    expect(paginateSessions(all, { limit: 2, offset: 4 })).toMatchObject({ items: ["e"], truncated: false });
    expect(paginateSessions(all, { offset: 3 })).toMatchObject({ items: ["d", "e"], limit: null, truncated: false });
    expect(paginateSessions(all, { limit: 99 })).toMatchObject({ items: all, truncated: false });
  });

  test("offset at/past the end is an empty window, not an error", () => {
    expect(paginateSessions(all, { limit: 2, offset: 5 })).toMatchObject({ items: [], total: 5, truncated: false });
    expect(paginateSessions(all, { limit: 2, offset: 500 })).toMatchObject({ items: [], total: 5, truncated: false });
  });

  test("hostile windows throw by name instead of clamping", () => {
    for (const req of [
      { limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: NaN },
      { limit: SESSION_PAGE_LIMIT_MAX + 1 }, { limit: Infinity },
      { offset: -1 }, { offset: 0.5 }, { offset: NaN },
      { offset: SESSION_PAGE_OFFSET_MAX + 1 },
    ]) {
      expect(() => paginateSessions(all, req)).toThrow(RangeError);
    }
    expect(paginateSessions(all, { limit: SESSION_PAGE_LIMIT_MAX }).limit).toBe(SESSION_PAGE_LIMIT_MAX);
    expect(paginateSessions(all, { offset: SESSION_PAGE_OFFSET_MAX }).offset).toBe(SESSION_PAGE_OFFSET_MAX);
  });

  test("caps are the recorded provisional bounds", () => {
    expect(SESSION_PAGE_LIMIT_MAX).toBe(1000);
    expect(SESSION_PAGE_OFFSET_MAX).toBe(1_000_000);
  });
});

describe("formatSessions page footer", () => {
  const mk = (id: string): Session => ({ id, cwd: `/tmp/${id}`, messages: [], simpleMode: false, created: 1_700_000_000_000 });

  test("no page argument keeps the historical output exactly", () => {
    expect(formatSessions([])).toContain("(no sessions)");
    const out = formatSessions([mk("a"), mk("b")]);
    expect(out).not.toContain("Showing");
    expect(out).not.toContain("Next page");
  });

  test("truncated page names window, total, and the next command", () => {
    const out = formatSessions([mk("a"), mk("b")], { total: 5, offset: 0, limit: 2, truncated: true, command: "ra sessions" });
    expect(out).toContain("Showing 1–2 of 5 sessions. Next page: ra sessions --limit 2 --offset 2");
  });

  test("last page reached by offset still names the window", () => {
    const out = formatSessions([mk("e")], { total: 5, offset: 4, limit: 2, truncated: false, command: "ra session list" });
    expect(out).toContain("Showing 5–5 of 5 sessions. Start over: ra session list --limit 2 --offset 0");
  });

  test("empty window over a non-empty store never reads as no sessions", () => {
    const out = formatSessions([], { total: 5, offset: 99, limit: 2, truncated: false, command: "ra sessions" });
    expect(out).toContain("(no sessions in this window)");
    expect(out).toContain("Showing 0 of 5 sessions (offset 99 is past the end). Start over: ra sessions --limit 2 --offset 0");
  });

  test("full-coverage page adds no footer", () => {
    const out = formatSessions([mk("a")], { total: 1, offset: 0, limit: 10, truncated: false, command: "ra sessions" });
    expect(out).not.toContain("Showing");
  });
});

describe("CLI sessions pagination (temp HOME)", () => {
  test("default --json is unchanged rows plus additive page fields, newest first", () => {
    withStore(5, (home) => {
      const r = run(home, "sessions", "--json");
      expect(r.code).toBe(0);
      const body = JSON.parse(r.out);
      expect(ids(body)).toEqual(["sess-5", "sess-4", "sess-3", "sess-2", "sess-1"]);
      expect(body).toMatchObject({ total: 5, offset: 0, limit: null, truncated: false });
      // Per-session fields are exactly the pre-pagination shape.
      expect(Object.keys(body.sessions[0]).sort()).toEqual(["created", "cwd", "id", "messages", "model", "status"]);
      expect(body.sessions[0]).toEqual({ id: "sess-5", cwd: "/tmp/proj-5", created: 1005, messages: 1, model: "model-5", status: "saved" });
      expect(r.out).not.toContain("transcript body");
    });
  });

  test("session list --json keeps its own (different) per-session fields", () => {
    withStore(5, (home) => {
      const r = run(home, "session", "list", "--json");
      expect(r.code).toBe(0);
      const body = JSON.parse(r.out);
      expect(ids(body)).toEqual(["sess-5", "sess-4", "sess-3", "sess-2", "sess-1"]);
      expect(body).toMatchObject({ total: 5, offset: 0, limit: null, truncated: false });
      expect(Object.keys(body.sessions[0]).sort()).toEqual(
        ["checkpoints", "created", "cwd", "id", "messages", "model", "parentId", "updated"],
      );
      expect(body.sessions[0]).toEqual({
        id: "sess-5", cwd: "/tmp/proj-5", created: 1005, updated: 2005,
        messages: 1, model: "model-5", parentId: "parent-5", checkpoints: 1,
      });
      expect(r.out).not.toContain("transcript body");
    });
  });

  test("--limit/--offset windows on both commands (space and = forms)", () => {
    withStore(5, (home) => {
      for (const cmd of [["sessions"], ["session", "list"]]) {
        const page1 = JSON.parse(run(home, ...cmd, "--limit", "2", "--json").out);
        expect(ids(page1)).toEqual(["sess-5", "sess-4"]);
        expect(page1).toMatchObject({ total: 5, offset: 0, limit: 2, truncated: true });

        const page2 = JSON.parse(run(home, ...cmd, "--limit=2", "--offset=2", "--json").out);
        expect(ids(page2)).toEqual(["sess-3", "sess-2"]);
        expect(page2).toMatchObject({ total: 5, offset: 2, limit: 2, truncated: true });

        const tail = JSON.parse(run(home, ...cmd, "--limit", "2", "--offset", "4", "--json").out);
        expect(ids(tail)).toEqual(["sess-1"]);
        expect(tail).toMatchObject({ total: 5, offset: 4, limit: 2, truncated: false });

        const offsetOnly = JSON.parse(run(home, ...cmd, "--offset", "3", "--json").out);
        expect(ids(offsetOnly)).toEqual(["sess-2", "sess-1"]);
        expect(offsetOnly).toMatchObject({ total: 5, offset: 3, limit: null, truncated: false });

        const wide = JSON.parse(run(home, ...cmd, "--limit", "1000", "--json").out);
        expect(ids(wide)).toHaveLength(5);
        expect(wide.truncated).toBe(false);
      }
    });
  });

  test("offset at/past the end: empty page, honest total, exit 0", () => {
    withStore(3, (home) => {
      for (const cmd of [["sessions"], ["session", "list"]]) {
        for (const offset of ["3", "99"]) {
          const r = run(home, ...cmd, "--limit", "2", "--offset", offset, "--json");
          expect(r.code).toBe(0);
          const body = JSON.parse(r.out);
          expect(body.sessions).toEqual([]);
          expect(body).toMatchObject({ total: 3, offset: Number(offset), limit: 2, truncated: false });
        }
        const text = run(home, ...cmd, "--offset", "99");
        expect(text.code).toBe(0);
        expect(text.out).toContain("(no sessions in this window)");
        expect(text.out).toContain("Showing 0 of 3 sessions (offset 99 is past the end)");
      }
    });
  });

  test("text list footer only when windowed; default has none", () => {
    withStore(5, (home) => {
      const def = run(home, "sessions");
      expect(def.code).toBe(0);
      expect(def.out).toContain("sess-1");
      expect(def.out).not.toContain("Showing");

      const page = run(home, "sessions", "--limit", "2");
      expect(page.out).toContain("sess-5");
      expect(page.out).not.toContain("sess-3");
      expect(page.out).toContain("Showing 1–2 of 5 sessions. Next page: ra sessions --limit 2 --offset 2");

      const listPage = run(home, "session", "list", "--limit", "2", "--offset", "2");
      expect(listPage.out).toContain("Showing 3–4 of 5 sessions. Next page: ra session list --limit 2 --offset 4");
    });
  });

  test("empty and single-session stores", () => {
    withStore(0, (home) => {
      for (const cmd of [["sessions"], ["session", "list"]]) {
        const body = JSON.parse(run(home, ...cmd, "--limit", "2", "--json").out);
        expect(body).toEqual({ sessions: [], total: 0, offset: 0, limit: 2, truncated: false });
        const text = run(home, ...cmd, "--limit", "2");
        expect(text.out).toContain("(no sessions)");
        expect(text.out).not.toContain("Showing");
      }
    });
    withStore(1, (home) => {
      const body = JSON.parse(run(home, "sessions", "--limit", "1", "--json").out);
      expect(ids(body)).toEqual(["sess-1"]);
      expect(body).toMatchObject({ total: 1, truncated: false });
    });
  });

  test("ordering falls back to created when updated is absent", () => {
    withStore(2, (home) => {
      writeFileSync(join(home, ".ra", "sessions", "sess-new.json"), JSON.stringify({
        id: "sess-new", cwd: "/tmp/new", messages: [], simpleMode: false, created: 9_999,
      }));
      const body = JSON.parse(run(home, "sessions", "--limit", "1", "--json").out);
      expect(ids(body)).toEqual(["sess-new"]);
      expect(body.total).toBe(3);
    });
  });

  test("a limited page bounds output bytes on a large store (ENOBUFS guard)", () => {
    withStore(250, (home) => {
      const full = run(home, "sessions", "--json");
      const page = run(home, "sessions", "--limit", "10", "--json");
      expect(full.code).toBe(0);
      expect(page.code).toBe(0);
      const body = JSON.parse(page.out);
      expect(body).toMatchObject({ total: 250, limit: 10, truncated: true });
      expect(body.sessions).toHaveLength(10);
      expect(page.out.length).toBeLessThan(full.out.length / 10);
      expect(page.out.length).toBeLessThan(20_000);
    });
  });
});

describe("CLI hostile pagination values", () => {
  const hostile: Array<[string, string[]]> = [
    ["limit zero", ["--limit", "0"]],
    ["limit negative", ["--limit", "-1"]],
    ["limit fraction", ["--limit", "1.5"]],
    ["limit exponent", ["--limit", "1e3"]],
    ["limit signed", ["--limit", "+2"]],
    ["limit word", ["--limit", "abc"]],
    ["limit over cap", ["--limit", String(SESSION_PAGE_LIMIT_MAX + 1)]],
    ["limit huge", ["--limit", "9".repeat(40)]],
    ["limit missing", ["--limit"]],
    ["limit missing before flag", ["--limit", "--json"]],
    ["limit empty =", ["--limit="]],
    ["limit duplicated", ["--limit", "1", "--limit", "2"]],
    ["offset negative", ["--offset", "-1"]],
    ["offset fraction", ["--offset", "0.5"]],
    ["offset over cap", ["--offset", String(SESSION_PAGE_OFFSET_MAX + 1)]],
    ["offset huge", ["--offset", "9".repeat(40)]],
    ["offset missing", ["--offset"]],
    ["offset duplicated", ["--offset", "1", "--offset=2"]],
  ];

  test("every hostile window is a named usage error (exit 2) on both commands", () => {
    withStore(3, (home) => {
      for (const cmd of [["sessions"], ["session", "list"]]) {
        for (const [label, argv] of hostile) {
          const r = run(home, ...cmd, ...argv, "--json");
          expect(r.code, `${cmd.join(" ")} ${label}`).toBe(2);
          expect(r.out, `${cmd.join(" ")} ${label}`).toBe("");
          expect(r.err, `${cmd.join(" ")} ${label}`).toMatch(/--(limit|offset)/);
          expect(r.err.length).toBeLessThan(500); // hostile echo is truncated
        }
      }
    });
  }, 60_000);

  test("--limit/--offset with --kill/--switch refuse before any side effect", () => {
    withStore(3, (home) => {
      const file = join(home, ".ra", "sessions", "sess-1.json");
      for (const argv of [
        ["sessions", "--kill", "sess-1", "--limit", "1"],
        ["sessions", "--switch", "sess-1", "--offset", "1"],
      ]) {
        const r = run(home, ...argv);
        expect(r.code).toBe(2);
        expect(r.err).toContain("--limit/--offset only page the list");
        expect(existsSync(file)).toBe(true);
      }
      // Untouched path: --kill without pagination still works.
      const kill = run(home, "sessions", "--kill", "sess-1");
      expect(kill.code).toBe(0);
      expect(existsSync(file)).toBe(false);
    });
  });

  test("--limit/--offset on other session verbs refuse before side effects", () => {
    withStore(3, (home) => {
      const file = join(home, ".ra", "sessions", "sess-1.json");
      for (const argv of [
        ["session", "show", "sess-1", "--limit", "1"],
        ["session", "delete", "sess-1", "--offset", "1"],
        ["session", "fork", "sess-1", "--limit", "1"],
      ]) {
        const r = run(home, ...argv);
        expect(r.code).toBe(2);
        expect(r.err).toContain("only page 'ra session list'");
        expect(existsSync(file)).toBe(true);
      }
    });
  });

  test("session list takes no positional id", () => {
    withStore(3, (home) => {
      const r = run(home, "session", "list", "sess-1", "--limit", "1");
      expect(r.code).toBe(2);
      expect(r.err).toContain("unexpected argument 'sess-1'");
    });
  });
});

describe("help registry documents pagination", () => {
  test("sessions + session entries carry --limit/--offset", () => {
    for (const name of ["sessions", "session"]) {
      const entry = COMMAND_HELP.find((c) => c.name === name)!;
      expect(entry.usage).toContain("--limit N");
      expect(entry.usage).toContain("--offset N");
      const flags = (entry.flags ?? []).map((f) => f.flag);
      expect(flags).toContain("--limit N");
      expect(flags).toContain("--offset N");
    }
  });

  test("spawned per-command help shows the flags", () => {
    withStore(0, (home) => {
      for (const name of ["sessions", "session"]) {
        const r = run(home, "help", name);
        expect(r.code).toBe(0);
        expect(r.out).toContain("--limit N");
        expect(r.out).toContain("--offset N");
      }
    });
  });
});
