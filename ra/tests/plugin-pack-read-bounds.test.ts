// tests/plugin-pack-read-bounds.test.ts — W1-m residual (2026-12-20):
// plugin/packs store whole-file reads. Verdict real: detectStores,
// loadPacks, validatePluginPath and readInstallPolicy read foreign
// files whole unbounded (fifo blocked, huge file OOM'd), and the
// imports manifest + ra.json merge targets read a failed parse as
// empty so the next save silently overwrote a file never parsed.
// Now stat-first caps (PROVISIONAL): oversize/non-file skip or refuse
// BY NAME with no silent overwrite; normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, truncateSync, writeFileSync, readFileSync,
  closeSync, openSync, existsSync, mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  detectStores, STORE_JSON_MAX_BYTES, STORE_TEXT_MAX_BYTES, STORE_MD_HEAD_MAX_BYTES,
} from "../src/plugins/stores.ts";
import {
  loadManifest, importEntry, applyMcpToConfig, applyPermissionRules,
  IMPORT_MANIFEST_MAX_BYTES, IMPORT_CONFIG_MAX_BYTES, IMPORT_MD_MAX_BYTES,
} from "../src/plugins/import.ts";
import { readInstallPolicy, INSTALL_POLICY_CONFIG_MAX_BYTES } from "../src/plugins/source-policy.ts";
import { validatePluginPath, PLUGIN_MANIFEST_MAX_BYTES, PLUGIN_MD_HEAD_MAX_BYTES } from "../src/plugins/validate.ts";
import { loadPacks, PACK_FILE_MAX_BYTES } from "../src/packs/pack.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-plugin-pack-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}

describe("plugin/packs store whole-file read bounds (W1-m residual)", () => {
  test("cap pins are literal", () => {
    expect(STORE_JSON_MAX_BYTES).toBe(1024 * 1024);
    expect(STORE_TEXT_MAX_BYTES).toBe(1024 * 1024);
    expect(STORE_MD_HEAD_MAX_BYTES).toBe(64 * 1024);
    expect(PACK_FILE_MAX_BYTES).toBe(1024 * 1024);
    expect(IMPORT_MANIFEST_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(IMPORT_CONFIG_MAX_BYTES).toBe(1024 * 1024);
    expect(IMPORT_MD_MAX_BYTES).toBe(1024 * 1024);
    expect(INSTALL_POLICY_CONFIG_MAX_BYTES).toBe(1024 * 1024);
    expect(PLUGIN_MANIFEST_MAX_BYTES).toBe(1024 * 1024);
    expect(PLUGIN_MD_HEAD_MAX_BYTES).toBe(64 * 1024);
  });

  test("detectStores: oversize/fifo store files skip, huge SKILL.md head-reads, normal entries survive", () => {
    const home = dir(); const cwd = dir();
    try {
      mkdirSync(join(home, ".opencode"), { recursive: true });
      sparse(join(home, ".opencode", "opencode.json"), STORE_JSON_MAX_BYTES + 1);
      mkdirSync(join(home, ".claude", "skills", "big"), { recursive: true });
      writeFileSync(join(home, ".claude", "skills", "big", "SKILL.md"),
        `---\ndescription: big skill\n---\n${"x".repeat(200_000)}`);
      mkdirSync(join(home, ".claude"), { recursive: true });
      const fifoOk = mkfifo(join(home, ".claude", "settings.json"));
      sparse(join(cwd, ".roomodes"), STORE_TEXT_MAX_BYTES + 1);
      const entries = detectStores(home, cwd);
      expect(entries.find((e) => e.name === "big")?.description).toBe("big skill");
      expect(entries.some((e) => e.source === "opencode")).toBe(false);
      expect(entries.some((e) => e.kind === "roo-mode")).toBe(false);
      if (fifoOk) expect(entries.some((e) => e.kind === "settings")).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("loadPacks: oversize and fifo packs fail BY NAME, valid pack loads", () => {
    const d = dir();
    try {
      sparse(join(d, "huge.json"), PACK_FILE_MAX_BYTES + 1);
      const fifoOk = mkfifo(join(d, "pipe.json"));
      writeFileSync(join(d, "bad.json"), "{nope");
      const { packs, failures } = loadPacks(d);
      expect(packs).toEqual([]);
      expect(failures.find((f) => f.file === "huge.json")?.errors[0]).toContain("too large");
      expect(failures.find((f) => f.file === "bad.json")?.errors[0]).toContain("invalid JSON");
      if (fifoOk) expect(failures.find((f) => f.file === "pipe.json")?.errors[0]).toContain("unreadable");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("loadManifest: missing is fresh; corrupt/oversize/fifo refuse by name, never empty", () => {
    const home = dir();
    try {
      expect(loadManifest(home)).toEqual({ imports: [] });
      mkdirSync(join(home, ".ra"), { recursive: true });
      const p = join(home, ".ra", "imports.json");
      writeFileSync(p, "{corrupt");
      expect(() => loadManifest(home)).toThrow(/refusing to treat it as empty/);
      writeFileSync(p, JSON.stringify({ nope: 1 }));
      expect(() => loadManifest(home)).toThrow(/not a manifest object/);
      sparse(p, IMPORT_MANIFEST_MAX_BYTES + 1);
      expect(() => loadManifest(home)).toThrow(/too_large/);
      rmSync(p);
      if (mkfifo(p)) expect(() => loadManifest(home)).toThrow(/unreadable/);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("importEntry with corrupt manifest refuses before any write; manifest bytes unchanged", () => {
    const home = dir(); const src = dir();
    try {
      mkdirSync(join(home, ".ra"), { recursive: true });
      const p = join(home, ".ra", "imports.json");
      writeFileSync(p, "{corrupt-manifest");
      const cmd = join(src, "c.md"); writeFileSync(cmd, "# hi\n");
      expect(() => importEntry(
        { source: "claude-code", kind: "command", name: "c", path: cmd }, home,
      )).toThrow(/refusing to treat it as empty/);
      expect(readFileSync(p, "utf-8")).toBe("{corrupt-manifest");
      expect(existsSync(join(home, ".ra", "commands", "c.md"))).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(src, { recursive: true, force: true }); }
  });

  test("applyMcp/applyPermission: corrupt or oversize ra.json is never overwritten", () => {
    const home = dir();
    try {
      mkdirSync(join(home, ".ra"), { recursive: true });
      const cfg = join(home, ".ra", "ra.json");
      writeFileSync(cfg, "{corrupt-config");
      const r1 = applyMcpToConfig([{ name: "srv", data: { command: "x" } }], home);
      expect(r1.applied).toEqual([]);
      expect(r1.skipped[0]).toContain("not overwritten");
      const r2 = applyPermissionRules({ "tool.bash": "deny" }, home);
      expect(r2.applied).toEqual([]);
      expect(r2.skipped[0]).toContain("not overwritten");
      expect(readFileSync(cfg, "utf-8")).toBe("{corrupt-config");
      sparse(cfg, IMPORT_CONFIG_MAX_BYTES + 1);
      const r3 = applyMcpToConfig([{ name: "srv", data: { command: "x" } }], home);
      expect(r3.applied).toEqual([]);
      expect(r3.skipped[0]).toContain("too_large");
      // Normal path still merges into a fresh config.
      rmSync(cfg);
      const r4 = applyMcpToConfig([{ name: "srv", data: { command: "x" } }], home);
      expect(r4.applied).toEqual(["srv"]);
      expect(JSON.parse(readFileSync(cfg, "utf-8")).mcp.srv.command).toBe("x");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("readInstallPolicy: oversize config fails closed by name; normal policy reads", () => {
    const home = dir(); const cwd = dir();
    try {
      mkdirSync(join(home, ".ra"), { recursive: true });
      const cfg = join(home, ".ra", "ra.json");
      sparse(cfg, INSTALL_POLICY_CONFIG_MAX_BYTES + 1);
      const bad = readInstallPolicy(home, cwd);
      expect(bad.rules).toBeUndefined();
      expect(bad.error).toContain("fail-closed");
      writeFileSync(cfg, JSON.stringify({ plugin_runtime: { install_allow: ["*"] } }));
      expect(readInstallPolicy(home, cwd).rules).toEqual(["*"]);
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("validatePluginPath: oversize manifest and fifo markdown are named errors", () => {
    const d = dir();
    try {
      sparse(join(d, "plugin.json"), PLUGIN_MANIFEST_MAX_BYTES + 1);
      const v1 = validatePluginPath(d);
      expect(v1.ok).toBe(false);
      expect(v1.issues.some((i) => i.message.includes("too large"))).toBe(true);
      writeFileSync(join(d, "plugin.json"), JSON.stringify({ name: "demo", version: "1" }));
      mkdirSync(join(d, "skills"), { recursive: true });
      writeFileSync(join(d, "skills", "empty.md"), "  \n");
      if (mkfifo(join(d, "skills", "pipe.md"))) {
        const v2 = validatePluginPath(d);
        expect(v2.issues.some((i) => i.message.includes("skills/empty.md is empty"))).toBe(true);
        expect(v2.issues.some((i) => i.message.includes("skills/pipe.md is unreadable"))).toBe(true);
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("importEntry: oversize markdown source refuses by name, nothing copied", () => {
    const home = dir(); const src = dir();
    try {
      const cmd = join(src, "big.md");
      sparse(cmd, IMPORT_MD_MAX_BYTES + 1);
      expect(() => importEntry(
        { source: "claude-code", kind: "command", name: "big", path: cmd }, home,
      )).toThrow(/refused: too_large/);
      expect(existsSync(join(home, ".ra", "commands", "big.md"))).toBe(false);
      expect(loadManifest(home)).toEqual({ imports: [] });
    } finally { rmSync(home, { recursive: true, force: true }); rmSync(src, { recursive: true, force: true }); }
  });
});
