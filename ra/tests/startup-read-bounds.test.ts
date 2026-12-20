// tests/startup-read-bounds.test.ts — W1-m residual (2026-12-20):
// tools/index remaining whole-file reads (package.json scripts,
// todo file) + startup config/state reads (rules/memory chain,
// commands/agents catalogs, TUI history/prefs, i18n locale, auth
// token) — named residual of the agent edit-bounds slice. Verdict
// real on all: every site read whole unbounded (fifo blocked
// startup, huge file OOM'd), rule bodies entered the prompt
// uncapped, and todo/prefs failures read as empty so the next
// save silently overwrote a file that was never parsed. Now
// stat-first caps (PROVISIONAL): oversize/non-file refuse or skip
// BY NAME with no silent overwrite; normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync, readFileSync,
  closeSync, openSync, existsSync, mkdirSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  toolTest, toolTodo, listTodos,
  PACKAGE_JSON_MAX_BYTES, TODO_FILE_MAX_BYTES,
} from "../src/tools/index.ts";
import { loadRules, loadMemoryChain, MEMORY_CAP, RULE_FILE_MAX_BYTES } from "../src/rules.ts";
import { loadCustomCommands, CUSTOM_COMMAND_MAX_BYTES } from "../src/commands/index.ts";
import { listCatalog, refreshCatalog, AGENT_FILE_MAX_BYTES } from "../src/agents/catalog.ts";
import { loadPrefs, savePrefs, PREFS_MAX_BYTES } from "../src/tui/prefs.ts";
import { HISTORY_FILE_MAX_BYTES } from "../src/tui/history.ts";
import { loadLockedLocale, LOCALE_FILE_MAX_BYTES } from "../src/i18n.ts";
import { TOKEN_FILE_MAX_BYTES } from "../src/server/auth.ts";
import { readTextFileHead } from "../src/server/bounded-json.ts";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "ra-startup-bounds-"));
}
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w");
  truncateSync(path, bytes);
  closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("startup/state whole-file read bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(PACKAGE_JSON_MAX_BYTES).toBe(1024 * 1024);
    expect(TODO_FILE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(RULE_FILE_MAX_BYTES).toBe(64 * 1024);
    expect(CUSTOM_COMMAND_MAX_BYTES).toBe(256 * 1024);
    expect(AGENT_FILE_MAX_BYTES).toBe(256 * 1024);
    expect(PREFS_MAX_BYTES).toBe(256 * 1024);
    expect(HISTORY_FILE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(LOCALE_FILE_MAX_BYTES).toBe(64 * 1024);
    expect(TOKEN_FILE_MAX_BYTES).toBe(4096);
  });

  test("readTextFileHead: head only, truncated labelled, fifo refused unopened", () => {
    const d = dir();
    try {
      const p = join(d, "big.md");
      writeFileSync(p, "a".repeat(100_000));
      const head = readTextFileHead(p, 1024);
      expect(head.ok).toBe(true);
      if (head.ok) {
        expect(head.text.length).toBe(1024);
        expect(head.truncated).toBe(true);
        expect(head.size).toBe(100_000);
      }
      const small = join(d, "small.md");
      writeFileSync(small, "hello");
      const h2 = readTextFileHead(small, 1024);
      expect(h2.ok && h2.text).toBe("hello");
      expect(h2.ok && h2.truncated).toBe(false);
      expect(readTextFileHead(join(d, "nope.md"), 10)).toEqual({ ok: false, reason: "missing" });
      const fifo = join(d, "pipe.md");
      if (mkfifo(fifo)) {
        const h3 = readTextFileHead(fifo, 1024);
        expect(h3.ok).toBe(false);
        if (!h3.ok) expect(h3.reason).toBe("unreadable");
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("TEST: oversize/fifo package.json refuses by name; missing/invalid fall through as before", async () => {
    const d = dir();
    try {
      sparse(join(d, "package.json"), PACKAGE_JSON_MAX_BYTES + 1);
      const out = await toolTest({ cwd: d });
      expect(out).toContain("package.json is too large");
      expect(out).toContain(String(PACKAGE_JSON_MAX_BYTES));
      rmSync(join(d, "package.json"));
      const fifo = join(d, "package.json");
      if (mkfifo(fifo)) {
        expect(await toolTest({ cwd: d })).toContain("not a readable regular file");
        rmSync(fifo);
      }
      // Invalid small JSON: old fall-through (bun test) preserved —
      // proven by it NOT refusing by name; don't actually run a suite.
      writeFileSync(join(d, "package.json"), "{not json");
      const out2 = await toolTest({ cwd: d }, undefined, 1);
      expect(out2).not.toContain("too large");
      expect(out2).toContain("TEST bun test");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("TODO: oversize/fifo todos refuse by name, file untouched; normal + corrupt recovery unchanged", () => {
    const d = dir();
    try {
      mkdirSync(join(d, ".ra"), { recursive: true });
      const p = join(d, ".ra", "todos.json");
      sparse(p, TODO_FILE_MAX_BYTES + 1);
      const before = statSync(p).size;
      expect(toolTodo({ cwd: d }, "add x")).toContain("too large");
      expect(toolTodo({ cwd: d }, "list")).toContain("too large");
      expect(statSync(p).size).toBe(before); // never overwritten unparsed
      expect(listTodos({ cwd: d })).toEqual([]);
      rmSync(p);
      if (mkfifo(p)) {
        expect(toolTodo({ cwd: d }, "add x")).toContain("not a readable regular file");
        rmSync(p);
      }
      // Normal flow unchanged.
      expect(toolTodo({ cwd: d }, "add first")).toContain("Added todo #1");
      expect(toolTodo({ cwd: d }, "list")).toContain("first");
      // Small-corrupt keeps old recovery.
      writeFileSync(p, "{broken");
      expect(toolTodo({ cwd: d }, "add again")).toContain("Added todo #1");
      // Non-array JSON no longer crashes the tool.
      writeFileSync(p, JSON.stringify({ nope: true }));
      expect(toolTodo({ cwd: d }, "list")).toBe("(no todos)");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("rules: huge rule body caps at 32 KiB labelled; fifo rule skipped; small rule unchanged", () => {
    const d = dir();
    const oldHome = process.env.HOME;
    process.env.HOME = d; // keep home rules out of the fixture
    try {
      const rulesDir = join(d, ".ra", "rules");
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(join(rulesDir, "big.md"), "x".repeat(500_000));
      writeFileSync(join(rulesDir, "small.md"), "be kind");
      if (mkfifo(join(rulesDir, "pipe.md"))) { /* must not block */ }
      const loaded = loadRules(d);
      const big = loaded.find((r) => r.name === "big");
      expect(big).toBeDefined();
      expect(big!.body.length).toBeLessThanOrEqual(MEMORY_CAP + 40);
      expect(big!.body).toContain("truncated at 32 KiB");
      expect(loaded.find((r) => r.name === "small")?.body).toBe("be kind");
      expect(loaded.find((r) => r.name === "pipe")).toBeUndefined();
    } finally {
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("memory chain: huge AGENTS.md head-read + labelled; fifo AGENTS.md does not block", () => {
    const d = dir();
    const oldHome = process.env.HOME;
    process.env.HOME = join(d, "home");
    mkdirSync(process.env.HOME, { recursive: true });
    try {
      const proj = join(d, "proj");
      mkdirSync(proj, { recursive: true });
      writeFileSync(join(proj, "AGENTS.md"), "y".repeat(2_000_000));
      const chain = loadMemoryChain(proj);
      const entry = chain.find((c) => c.name === "AGENTS.md");
      expect(entry).toBeDefined();
      expect(entry!.body.length).toBeLessThanOrEqual(MEMORY_CAP + 40);
      expect(entry!.body).toContain("truncated at 32 KiB");
      rmSync(join(proj, "AGENTS.md"));
      if (mkfifo(join(proj, "AGENTS.md"))) {
        expect(loadMemoryChain(proj).find((c) => c.name === "AGENTS.md")).toBeUndefined();
      }
    } finally {
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("custom commands + agent catalog: oversize/fifo skipped/defaulted, small unchanged", () => {
    const d = dir();
    try {
      const cmdDir = join(d, "commands");
      mkdirSync(cmdDir, { recursive: true });
      writeFileSync(join(cmdDir, "ok.md"), "---\nname: ok\ndescription: fine\n---\ndo it");
      sparse(join(cmdDir, "huge.md"), CUSTOM_COMMAND_MAX_BYTES + 1);
      if (mkfifo(join(cmdDir, "pipe.md"))) { /* must not block */ }
      const cmds = loadCustomCommands(cmdDir);
      expect(cmds.map((c) => c.name)).toEqual(["ok"]);

      const agentsDir = join(d, ".ra", "agents");
      mkdirSync(agentsDir, { recursive: true });
      writeFileSync(join(agentsDir, "smallagent.md"), "---\ndescription: small one\n---\nbody");
      sparse(join(agentsDir, "hugeagent.md"), AGENT_FILE_MAX_BYTES + 1);
      refreshCatalog();
      const catalog = listCatalog(d);
      expect(catalog.find((e) => e.role === "smallagent")?.description).toBe("small one");
      const huge = catalog.find((e) => e.role === "hugeagent");
      expect(huge).toBeDefined(); // listed by filename, default fields
      expect(huge!.description).toBe("");
      refreshCatalog();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("prefs: oversize loads {} and save refuses without wiping; normal merge unchanged", () => {
    const d = dir();
    try {
      const p = join(d, "tui.json");
      sparse(p, PREFS_MAX_BYTES + 1);
      expect(loadPrefs(p)).toEqual({});
      const r = savePrefs({ theme: "nord" }, p);
      expect(r.ok).toBe(false);
      expect(r.error).toContain("too large");
      expect(statSync(p).size).toBe(PREFS_MAX_BYTES + 1); // not wiped
      rmSync(p);
      if (mkfifo(p)) {
        expect(savePrefs({ theme: "nord" }, p).ok).toBe(false);
        rmSync(p);
      }
      expect(savePrefs({ theme: "nord", onboarded: true }, p).ok).toBe(true);
      expect(loadPrefs(p)).toEqual({ theme: "nord", onboarded: true });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("locale: oversize/fifo read as null; small valid unchanged", () => {
    const d = dir();
    try {
      mkdirSync(join(d, ".ra"), { recursive: true });
      const p = join(d, ".ra", "locale.json");
      writeFileSync(p, JSON.stringify({ locale: "pt-BR" }));
      expect(loadLockedLocale(d)).toBe("pt-BR");
      sparse(p, LOCALE_FILE_MAX_BYTES + 1);
      expect(loadLockedLocale(d)).toBeNull();
      rmSync(p);
      if (mkfifo(p)) expect(loadLockedLocale(d)).toBeNull();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("auth token: oversize persisted token ignored + reminted bounded (spawned, temp HOME)", () => {
    const d = dir();
    try {
      mkdirSync(join(d, ".ra"), { recursive: true });
      const tokenPath = join(d, ".ra", "web-token");
      sparse(tokenPath, TOKEN_FILE_MAX_BYTES + 1);
      const script = `
        import { resolveAuth } from ${JSON.stringify(join(import.meta.dir, "../src/server/auth.ts"))};
        const r = resolveAuth("0.0.0.0");
        console.log(JSON.stringify({ enforced: r.enforced, generated: r.generated, len: r.token?.length ?? 0 }));
      `;
      const res = spawnSync("bun", ["-e", script], {
        encoding: "utf-8",
        env: { ...process.env, HOME: d },
        timeout: 30_000,
      });
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout.trim().split("\n").pop()!);
      expect(out).toEqual({ enforced: true, generated: true, len: 32 });
      expect(statSync(tokenPath).size).toBeLessThan(TOKEN_FILE_MAX_BYTES);
      expect(existsSync(tokenPath)).toBe(true);
      expect(readFileSync(tokenPath, "utf-8").trim().length).toBe(32);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
