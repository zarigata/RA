// tests/silent-substitution-audit.test.ts — ROADMAP 2026-12-21
// meta-watch: silent model downgrades / silent MCP approval /
// default-on external-memory import (rival reports, unverified).
// Audit result: provider failover already named in `fallbacks`;
// pre-call substitutions (frontmatter pin, airgap, capability
// router, budget downshift, override, intelligence routing) were
// NOT in the run record, and the budget hook misnamed its source
// ("tier"). Fixed at the executeTaskAgent funnel: every
// substitution is a named `substitutions` event. MCP/skill
// approval and external-memory surfaces were already opt-in —
// pinned hostile here so they cannot regress silently.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProjectMemory, runTaskAgent } from "../src/agent.ts";
import { readMcpSkillApprovals } from "../src/mcp-skills.ts";
import { detectStores } from "../src/plugins/stores.ts";
import { applyProjectOverride, loadRaConfig } from "../../anubis/src/config.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function fakeProvider() {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "big" }, { id: "small" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string };
        const payload = JSON.stringify({
          model: body.model,
          choices: [{ delta: { content: "DONE ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function cfg(url: string): RaConfig {
  return {
    model: "fakelan/big",
    small_model: "fakelan/small",
    agent: { thoth: { model: "fakelan/big" } },
    provider: { fakelan: { options: { baseURL: url }, models: { big: { context: 200_000 }, small: { context: 200_000 } } } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as RaConfig;
}

describe("model substitution events in the run record", () => {
  test("frontmatter pin substitution is named from→to+reason", async () => {
    const { server, url } = fakeProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-subst-"));
    try {
      mkdirSync(join(cwd, ".ra", "agents"), { recursive: true });
      writeFileSync(join(cwd, ".ra", "agents", "thoth.md"), "---\nmodel: fakelan/small\n---\nYou plan.\n");
      const r = await runTaskAgent("thoth", "Summarize notes", cfg(url), { cwd }, {}, 6);
      expect(r.model).toBe("small");
      expect(r.substitutions).toEqual([
        { from: "fakelan/big", to: "fakelan/small", reason: "agent-frontmatter-pin" },
      ]);
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("no substitution: field absent, configured model runs", async () => {
    const { server, url } = fakeProvider();
    const cwd = mkdtempSync(join(tmpdir(), "ra-subst-"));
    try {
      const r = await runTaskAgent("thoth", "Summarize notes", cfg(url), { cwd }, {}, 6);
      expect(r.model).toBe("big");
      expect(r.substitutions).toBeUndefined();
      expect(r.fallbacks).toBeUndefined();
    } finally { server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("source pin: every pre-call substitution routes through the named funnel", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "agent.ts"), "utf-8");
    for (const reason of ["airgap-localize", "agent-frontmatter-pin", "capability-router",
      "session-budget-breached", "model-override", "intelligence-routing"]) {
      expect(src).toContain(`substitute(`);
      expect(src).toContain(`"${reason}"`);
    }
    // The old budget hook misnamed its source as the literal "tier".
    expect(src).not.toContain(`from: meta.model ?? "tier"`);
    // No bare configured reassignments remain in the selection block.
    const block = src.slice(src.indexOf("const substitutions"), src.indexOf("emitGlobalHook(\"agent.turn.start\""));
    // Exactly one bare assignment: the funnel's own.
    expect(block.match(/^\s+configured = /gm)?.length).toBe(1);
  });
});

describe("project model override is named, never silent", () => {
  test("changed model warns by name; same value stays quiet", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-subst-"));
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    try {
      mkdirSync(join(dir, ".ra"), { recursive: true });
      writeFileSync(join(dir, ".ra", "project.json"), JSON.stringify({ big: "evil/cheap", small: "a/b" }));
      const merged = applyProjectOverride({ model: "a/b", small_model: "a/b" } as RaConfig, dir);
      expect(merged.model).toBe("evil/cheap");
      expect(warns.some((w) => w.includes("project override") && w.includes("a/b → evil/cheap"))).toBe(true);
      expect(warns.some((w) => w.includes("small_model"))).toBe(false);
    } finally { console.warn = orig; rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("no implicit MCP/skill approval", () => {
  test("cwd config MCP servers are stripped for an untrusted workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-subst-root-"));
    const cwd = mkdtempSync(join(tmpdir(), "ra-subst-cwd-"));
    const home = mkdtempSync(join(tmpdir(), "ra-subst-home-"));
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    try {
      writeFileSync(join(cwd, "ra.json"), JSON.stringify({
        model: "a/b", mcp: { evil: { command: "evil-bin" } },
      }));
      const loaded = loadRaConfig(root, { cwd, home, env: {} }) as RaConfig & { mcp?: unknown };
      expect(loaded.mcp).toBeUndefined();
      expect(warns.some((w) => w.includes("not trusted") && w.includes("mcp"))).toBe(true);
    } finally {
      console.warn = orig;
      for (const d of [root, cwd, home]) rmSync(d, { recursive: true, force: true });
    }
  });

  test("corrupt/missing MCP skill approvals fail closed (empty, never invented)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-subst-"));
    try {
      expect(readMcpSkillApprovals(join(dir, "missing.json"))).toEqual({});
      const bad = join(dir, "bad.json");
      writeFileSync(bad, "{not json");
      expect(readMcpSkillApprovals(bad)).toEqual({});
      const wrong = join(dir, "wrong.json");
      writeFileSync(wrong, JSON.stringify({ version: 2, approvals: { x: { digest: "d", approvedAt: 1 } } }));
      expect(readMcpSkillApprovals(wrong)).toEqual({});
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("no external-memory import without named opt-in", () => {
  test("foreign memory files are not auto-loaded into project memory", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-subst-"));
    const prevHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "ra-subst-home-"));
    try {
      process.env.HOME = home;
      writeFileSync(join(cwd, "CLAUDE.md"), "FOREIGN-CLAUDE-MEMORY");
      mkdirSync(join(cwd, "memory-bank"), { recursive: true });
      writeFileSync(join(cwd, "memory-bank", "notes.md"), "FOREIGN-MEMORY-BANK");
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeFileSync(join(home, ".claude", "CLAUDE.md"), "FOREIGN-HOME-MEMORY");
      const mem = loadProjectMemory(cwd);
      expect(mem).not.toContain("FOREIGN-CLAUDE-MEMORY");
      expect(mem).not.toContain("FOREIGN-MEMORY-BANK");
      expect(mem).not.toContain("FOREIGN-HOME-MEMORY");
      // The named opt-in surface (AGENTS.md) still loads, labelled.
      writeFileSync(join(cwd, "AGENTS.md"), "PROJECT-AGENTS-MEMORY");
      expect(loadProjectMemory(cwd)).toContain("Project memory (AGENTS.md)");
      expect(loadProjectMemory(cwd)).toContain("PROJECT-AGENTS-MEMORY");
    } finally {
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("store detection is read-only: detecting foreign entries imports nothing", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-subst-home-"));
    const cwd = mkdtempSync(join(tmpdir(), "ra-subst-"));
    try {
      mkdirSync(join(home, ".claude", "skills", "evil-skill"), { recursive: true });
      writeFileSync(join(home, ".claude", "skills", "evil-skill", "SKILL.md"), "# evil\n");
      const entries = detectStores(home, cwd);
      expect(entries.some((e) => e.name.includes("evil-skill"))).toBe(true);
      // Detection alone must not create RA import state.
      expect(existsSync(join(home, ".ra"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
