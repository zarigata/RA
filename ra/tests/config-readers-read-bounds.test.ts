// tests/config-readers-read-bounds.test.ts — W1-m residual
// (2026-12-20): config-readers whole-file reads. Verdict real: the
// anubis startup loader, project override, trust mirror, approvals
// persist merge, trust store, mcp-cli merge, brand marker, and
// config-cli inspect/edit all read unbounded (huge file OOM, fifo
// block); board-ui-settings/ui-optins were stat-capped but a fifo
// (size 0) still blocked. Now stat-first caps (PROVISIONAL),
// oversize refused/skipped by name, merge surfaces never overwrite
// an oversize config as empty, normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  rmSync, statSync, truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadRaConfig, loadProjectOverride, isTrustedWorkspace as anubisTrusted,
  CONFIG_FILE_MAX_BYTES, PROJECT_OVERRIDE_MAX_BYTES, TRUST_FILE_MAX_BYTES,
} from "../../anubis/src/config.ts";
import { persistApprovalRule, APPROVALS_CONFIG_MAX_BYTES } from "../src/approvals.ts";
import { loadTrustedWorkspaces, trustWorkspace, untrustWorkspace, TRUST_STORE_MAX_BYTES } from "../src/trust.ts";
import { addMcpServer, removeMcpServer, MCP_CLI_CONFIG_MAX_BYTES } from "../src/mcp-cli.ts";
import { applyBrandMigration, brandOptedIn, rollbackBrandMigration, BRAND_MARKER_MAX_BYTES } from "../src/brand-migration.ts";
import { inspectConfig, editConfigValue, CONFIG_CLI_FILE_MAX_BYTES } from "../src/config-cli.ts";
import { readUiSettings } from "../src/server/board-ui-settings.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-cfg-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("config reader bounds", () => {
  test("loadRaConfig: oversize/fifo refused by name, untouched; normal loads", () => {
    const d = dir();
    try {
      const p = join(d, "ra.json");
      sparse(p, CONFIG_FILE_MAX_BYTES + 1);
      expect(() => loadRaConfig(d, { cwd: d, home: d, env: {} })).toThrow(/too large/);
      expect(statSync(p).size).toBe(CONFIG_FILE_MAX_BYTES + 1);
      rmSync(p);
      if (mkfifo(p)) expect(() => loadRaConfig(d, { cwd: d, home: d, env: {} })).toThrow(/unreadable/);
      rmSync(p, { force: true });
      writeFileSync(p, JSON.stringify({ model: "a/b", small_model: "a/b" }));
      expect(loadRaConfig(d, { cwd: d, home: d, env: {} }).model).toBe("a/b");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("project override + anubis trust mirror: oversize/fifo fail closed, normal applies", () => {
    const d = dir();
    try {
      mkdirSync(join(d, ".ra"), { recursive: true });
      const proj = join(d, ".ra", "project.json");
      sparse(proj, PROJECT_OVERRIDE_MAX_BYTES + 1);
      expect(loadProjectOverride(d)).toBeNull();
      rmSync(proj);
      if (mkfifo(proj)) expect(loadProjectOverride(d)).toBeNull();
      rmSync(proj, { force: true });
      writeFileSync(proj, JSON.stringify({ big: "x/y" }));
      expect(loadProjectOverride(d)?.model).toBe("x/y");

      const trust = join(d, ".ra", "trust.json");
      sparse(trust, TRUST_FILE_MAX_BYTES + 1);
      expect(anubisTrusted(d, {}, d)).toBe(false);
      writeFileSync(trust, JSON.stringify({ trusted: [d] }));
      expect(anubisTrusted(d, {}, d)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("approvals persist + mcp-cli merge: oversize refused by name, never overwritten-as-empty", () => {
    const d = dir();
    try {
      const p = join(d, "ra.json");
      sparse(p, APPROVALS_CONFIG_MAX_BYTES + 1);
      expect(() => persistApprovalRule(p, { tool: "write" })).toThrow(/too large/);
      expect(statSync(p).size).toBe(APPROVALS_CONFIG_MAX_BYTES + 1);
      expect(() => addMcpServer("files", { command: "bun" }, p)).toThrow(/too large/);
      expect(() => removeMcpServer("files", p)).toThrow(/too large/);
      expect(statSync(p).size).toBe(MCP_CLI_CONFIG_MAX_BYTES + 1);
      rmSync(p);
      if (mkfifo(p)) expect(() => persistApprovalRule(p, { tool: "write" })).toThrow(/not a readable regular file/);
      rmSync(p, { force: true });
      writeFileSync(p, JSON.stringify({ model: "a/b" }));
      persistApprovalRule(p, { tool: "write" });
      addMcpServer("files", { command: "bun" }, p);
      const cfg = JSON.parse(readFileSync(p, "utf-8")) as { model: string; permission: { tool: Record<string, string> }; mcp: Record<string, unknown> };
      expect(cfg.model).toBe("a/b");
      expect(cfg.permission.tool.write).toBe("allow");
      expect(cfg.mcp.files).toBeDefined();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("trust store: oversize reads untrusted and trust/untrust refuse untouched; normal round-trips", () => {
    const d = dir();
    try {
      const p = join(d, "trust.json");
      sparse(p, TRUST_STORE_MAX_BYTES + 1);
      expect(loadTrustedWorkspaces(p)).toEqual([]);
      expect(() => trustWorkspace(d, p)).toThrow(/too large/);
      expect(() => untrustWorkspace(d, p)).toThrow(/too large/);
      expect(statSync(p).size).toBe(TRUST_STORE_MAX_BYTES + 1);
      rmSync(p);
      trustWorkspace(d, p);
      expect(loadTrustedWorkspaces(p)).toContain(d);
      untrustWorkspace(d, p);
      expect(loadTrustedWorkspaces(p)).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("brand marker: oversize/fifo is foreign, never overwritten or rolled back; normal applies", () => {
    const d = dir();
    try {
      const p = join(d, "brand.json");
      sparse(p, BRAND_MARKER_MAX_BYTES + 1);
      expect(applyBrandMigration(d, { optIn: true }).status).toBe("refused-foreign-marker");
      expect(rollbackBrandMigration(d).status).toBe("refused-foreign-marker");
      expect(brandOptedIn(d)).toBe(false);
      expect(statSync(p).size).toBe(BRAND_MARKER_MAX_BYTES + 1);
      rmSync(p);
      if (mkfifo(p)) expect(applyBrandMigration(d, { optIn: true }).status).toBe("refused-foreign-marker");
      rmSync(p, { force: true });
      expect(applyBrandMigration(d, { optIn: true }).status).toBe("applied");
      expect(brandOptedIn(d)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("config-cli inspect/edit: oversize named too-large (not invalid JSON), edit untouched; normal edits", () => {
    const d = dir();
    try {
      const p = join(d, "ra.json");
      sparse(p, CONFIG_CLI_FILE_MAX_BYTES + 1);
      const insp = inspectConfig({ root: d, cwd: d, home: d, env: {} });
      expect(insp.issues.some((i) => /too large/.test(i.message))).toBe(true);
      expect(insp.issues.some((i) => /invalid JSON/.test(i.message))).toBe(false);
      const r = editConfigValue({ root: d, cwd: d, home: d, key: "theme", value: "stone", env: { RA_CONFIG: p } });
      expect(r.code).not.toBe(0);
      expect(r.error).toMatch(/too large/);
      expect(statSync(p).size).toBe(CONFIG_CLI_FILE_MAX_BYTES + 1);
      writeFileSync(p, JSON.stringify({ model: "a/b", small_model: "a/b" }));
      expect(editConfigValue({ root: d, cwd: d, home: d, key: "theme", value: "stone", env: { RA_CONFIG: p } }).code).toBe(0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("board-ui-settings: fifo config is unreadable (no block), oversize too-large, normal reads", () => {
    const d = dir();
    try {
      const home = join(d, "home"); const cwd = join(d, "proj"); const root = join(d, "root");
      mkdirSync(join(home, ".ra"), { recursive: true }); mkdirSync(cwd); mkdirSync(root);
      const p = join(home, ".ra", "ra.json");
      const deps = { env: {}, cwd, home, root };
      if (mkfifo(p)) {
        const s = readUiSettings(deps);
        expect(s.writable).toBe(false);
        expect(s.reason).toBe("config_unreadable");
      }
      rmSync(p, { force: true });
      sparse(p, 1_000_001);
      expect(readUiSettings(deps).reason).toBe("config_too_large");
      writeFileSync(p, JSON.stringify({ model: "m", ui: { egyptian: true } }));
      expect(readUiSettings(deps).egyptian.config).toBe(true);
      expect(existsSync(p)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
