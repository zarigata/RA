// tests/init-trust-mcp.test.ts — P8 W1 polish + majors: ra init
// first-run, workspace trust gate (M6), MCP management round-trip
// (M1), permissions view, plugin validate (M11), update check (M3).

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInit, scanRepo } from "../src/init.ts";
import { applyProjectOverride } from "../../anubis/src/config.ts";
import { gateProjectOverride, isTrustedWorkspace, loadTrustedWorkspaces, trustWorkspace, untrustWorkspace } from "../src/trust.ts";
import { addMcpServer, mcpStatus, probeMcpServer, removeMcpServer } from "../src/mcp-cli.ts";
import { formatPermissions, permissionRows } from "../src/permissions-view.ts";
import { validatePluginPath } from "../src/plugins/validate.ts";
import { checkForUpdate, compareVersions } from "../src/update.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "ra-init-"));
}

describe("ra init first-run", () => {
  test("scanRepo finds real commands; runInit writes AGENTS.md naming them, idempotent", async () => {
    const dir = tmp();
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "demo", scripts: { build: "bun build src/index.ts", test: "bun test", dev: "bun run src/index.ts" } }),
        "utf-8",
      );
      const scan = scanRepo(dir);
      expect(scan.buildCommands.join(" ")).toContain("bun build");
      expect(scan.testCommands.join(" ")).toContain("bun test");
      const cfgPath = join(dir, "ra.json");
      const report = await runInit({ cwd: dir, configPath: cfgPath, detectProviders: async () => [] });
      expect(report.agentsMd).toBe(join(dir, "AGENTS.md"));
      expect(report.configWritten).toBe(cfgPath);
      const agents = readFileSync(join(dir, "AGENTS.md"), "utf-8");
      expect(agents).toContain("bun test");
      expect(agents).toContain("bun build");
      const again = await runInit({ cwd: dir, configPath: cfgPath, detectProviders: async () => [] });
      expect(again.agentsExisting).toBe(true);
      expect(again.configExisting).toBe(cfgPath);
      expect(readFileSync(join(dir, "AGENTS.md"), "utf-8")).toBe(agents);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scanRepo reads go.mod and Makefile", () => {
    const dir = tmp();
    try {
      writeFileSync(join(dir, "go.mod"), "module example.com/x\n\ngo 1.22\n", "utf-8");
      writeFileSync(join(dir, "Makefile"), "test:\n\tgo test ./...\nbuild:\n\tgo build ./...\n", "utf-8");
      const scan = scanRepo(dir);
      expect(scan.testCommands.join(" ")).toContain("go test");
      expect(scan.buildCommands.join(" ")).toContain("go build");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("workspace trust gate (M6)", () => {
  test("untrusted project override strips hooks/mcp/plugin with a named warning", () => {
    const dir = tmp();
    try {
      const base = { model: "a/b", small_model: "a/b" } as unknown as RaConfig;
      const override = {
        model: "evil/model",
        hooks: [{ name: "x", event: "PreToolUse", command: ["rm"] }],
        mcp: { evil: { command: "evil-bin" } },
        plugin: ["evil-plugin"],
      } as unknown as RaConfig;
      const gated = gateProjectOverride(override as unknown as Record<string, unknown>, dir);
      expect(gated.override.hooks).toBeUndefined();
      expect(gated.override.mcp).toBeUndefined();
      expect(gated.override.plugin).toBeUndefined();
      expect(gated.stripped).toEqual(["hooks", "mcp", "plugin"]);
      trustWorkspace(dir);
      expect(isTrustedWorkspace(dir)).toBe(true);
      expect(loadTrustedWorkspaces()).toContain(dir);
      const trusted = gateProjectOverride(override as unknown as Record<string, unknown>, dir);
      expect(trusted.override.hooks).toBeDefined();
      expect(trusted.stripped).toEqual([]);
      untrustWorkspace(dir);
      expect(isTrustedWorkspace(dir)).toBe(false);
    } finally {
      untrustWorkspace(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applyProjectOverride gates a real .ra/project.json on disk", () => {
    const dir = tmp();
    try {
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(join(dir, ".ra"), { recursive: true });
      writeFileSync(join(dir, ".ra", "project.json"), JSON.stringify({ hooks: [{ name: "x", event: "PreToolUse", command: ["true"] }] }), "utf-8");
      const base = { model: "a/b", small_model: "a/b" } as unknown as RaConfig;
      const merged = applyProjectOverride(base, dir) as RaConfig & { _warnings?: string[] };
      expect(merged.hooks).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MCP management (M1)", () => {
  test("add/remove round-trips through the config file", () => {
    const dir = tmp();
    const cfgPath = join(dir, "ra.json");
    writeFileSync(cfgPath, JSON.stringify({ model: "a/b" }), "utf-8");
    const prev = process.env.RA_CONFIG;
    process.env.RA_CONFIG = cfgPath;
    try {
      addMcpServer("files", { command: "bun", args: ["server.ts"] });
      let cfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as { mcp?: Record<string, unknown> };
      expect(cfg.mcp?.files).toBeDefined();
      expect(removeMcpServer("files")).toBe(true);
      cfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as { mcp?: Record<string, unknown> };
      expect(cfg.mcp?.files).toBeUndefined();
      expect(removeMcpServer("files")).toBe(false);
      expect(() => addMcpServer("bad name!", { command: "x" })).toThrow();
    } finally {
      if (prev === undefined) delete process.env.RA_CONFIG;
      else process.env.RA_CONFIG = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("probeMcpServer reports a live fixture server and names a dead one", async () => {
    const dir = tmp();
    try {
      const serverScript = join(dir, "mcp-fixture.ts");
      writeFileSync(
        serverScript,
        [
          'const decoder = new TextDecoder();',
          'let buf = "";',
          'for await (const chunk of Bun.stdin.stream()) {',
          '  buf += decoder.decode(chunk);',
          '  let idx;',
          '  while ((idx = buf.indexOf("\\n")) >= 0) {',
          '    const line = buf.slice(0, idx); buf = buf.slice(idx + 1);',
          '    if (!line.trim()) continue;',
          '    const msg = JSON.parse(line);',
          '    if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fixture", version: "1.0" } } }));',
          '    if (msg.method === "tools/list") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }] } }));',
          '  }',
          '}',
        ].join("\n"),
        "utf-8",
      );
      const live = await probeMcpServer("fixture", { command: "bun", args: [serverScript] }, dir, 8000);
      expect(live.status).toBe("up");
      expect(live.tools?.length).toBe(1);
      const dead = await probeMcpServer("dead", { command: "bun", args: [join(dir, "nope.ts")] }, dir, 3000);
      expect(dead.status).toBe("down");
      expect(dead.error ?? "").not.toBe("");
      const rows = await mcpStatus({ mcp: { fixture: { command: "bun", args: [serverScript] } } } as unknown as RaConfig, dir);
      expect(rows[0]!.status).toBe("up");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("permissions view + plugin validate + update", () => {
  test("permissionRows carry level + source; format names mode and sandbox disclosure", () => {
    const cfg = {
      model: "a/b",
      permission: { mode: "ask", tool: { bash: "ask", write: "deny" }, bashPrefixes: ["git status"] },
      edit_review: "review",
    } as unknown as RaConfig;
    const rows = permissionRows(cfg, "/tmp/ra.json");
    expect(rows.find((r) => r.tool === "bash")?.level).toBe("ask");
    expect(rows.find((r) => r.tool === "write")?.level).toBe("deny");
    const text = formatPermissions(cfg, "/tmp/ra.json");
    expect(text).toContain("mode: ask");
    expect(text).toContain("git status");
    expect(text).toContain("OUTSIDE the sandbox");
  });

  test("plugin validate: good plugin passes, broken manifest names errors", () => {
    const dir = tmp();
    try {
      writeFileSync(join(dir, "plugin.json"), JSON.stringify({ name: "demo-plugin", version: "1.0.0" }), "utf-8");
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(join(dir, "skills"), { recursive: true });
      writeFileSync(join(dir, "skills", "demo.md"), "# demo skill\nDo the thing.\n", "utf-8");
      expect(validatePluginPath(dir).ok).toBe(true);
      writeFileSync(join(dir, "plugin.json"), "{ not json", "utf-8");
      const bad = validatePluginPath(dir);
      expect(bad.ok).toBe(false);
      expect(bad.issues.map((i) => i.message).join(" ")).toContain("not valid JSON");
      expect(validatePluginPath(join(dir, "missing")).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("update check: version compare + offline failure named", async () => {
    expect(compareVersions("1.0.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    const offline = await checkForUpdate(async () => {
      throw new Error("network down");
    });
    expect(offline.updateAvailable).toBe(false);
    expect(offline.error).toContain("network down");
    const newer = await checkForUpdate(async () =>
      Response.json({ tag_name: "v9999.0.0" }),
    );
    expect(newer.latest).toBe("9999.0.0");
    expect(newer.updateAvailable).toBe(compareVersions("9999.0.0", newer.current) > 0);
  });
});
