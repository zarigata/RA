// MCP store save/load byte-cap symmetry (2026-12-26 loop): the task
// ticket store, skill approvals store, and saved tool cache loaders
// bound UTF-8 bytes (readTextFileBounded, 4 MiB) but their writers
// checked body.length (UTF-16 units). Multibyte names/messages/URIs/
// descriptions therefore wrote unloadable files: tasks bricked (read
// throws), approvals all lost (read {}), cache empty on reload.
// Writers now: pretty when bytes fit, compact when only that fits,
// else refuse (false) leaving the prior file byte-identical.
// Temp files only; no paid lanes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mcpConfigFingerprint, readMcpToolCache, saveMcpToolCacheEntry,
  type McpServerEntry,
} from "../src/mcp.ts";
import { readMcpSkillApprovals, revokeMcpSkillApproval } from "../src/mcp-skills.ts";
import { forgetMcpTask, readMcpTaskStore } from "../src/mcp-tasks.ts";

const CAP = 4 * 1024 * 1024;
const cjk = (n: number) => "漢".repeat(n); // 1 UTF-16 unit, 3 UTF-8 bytes
const CFG: McpServerEntry = { command: "x" };

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ra-mcp-byte-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("MCP store writers honour the byte cap their loaders enforce", () => {
  test("tool cache: multibyte descriptions never write an unloadable cache", () => {
    const path = join(dir, "cache.json");
    const tools = Array.from({ length: 512 }, (_, i) => ({ name: `t${i}`, description: cjk(2000) }));
    expect(saveMcpToolCacheEntry(path, "s1", "a".repeat(64), tools)).toBe(true);
    const before = readFileSync(path);
    // Second server: chars fit the cap, bytes do not even compact.
    expect(saveMcpToolCacheEntry(path, "s2", "b".repeat(64), tools)).toBe(false);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(CAP);
    expect(Object.keys(readMcpToolCache(path))).toEqual(["s1"]);
  });

  test("tool cache: compact fallback keeps a store pretty-printing would push over", () => {
    const path = join(dir, "cache.json");
    // ~1.37M chars / ~4.1MB bytes: pretty indent crosses, compact fits.
    const tools = Array.from({ length: 512 }, (_, i) => ({ name: `t${i}`, description: cjk(2000) }));
    const more = Array.from({ length: 170 }, (_, i) => ({ name: `u${i}`, description: cjk(2000) }));
    expect(saveMcpToolCacheEntry(path, "s1", "a".repeat(64), tools)).toBe(true);
    expect(saveMcpToolCacheEntry(path, "s2", "b".repeat(64), more)).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(CAP);
    expect(Object.keys(readMcpToolCache(path)).sort()).toEqual(["s1", "s2"]);
  });

  test("approvals: revoke rewrite of multibyte pins stays loadable, none lost", () => {
    const fp = mcpConfigFingerprint(CFG, { cwd: dir });
    const approvals: Record<string, unknown> = {};
    for (let i = 0; i < 672; i++)
      approvals[`srv\0${fp}\0uri:${cjk(1000)}${i}`] =
        { digest: `sha256:${"c".repeat(64)}`, approvedAt: i, name: `n${i}`, uri: cjk(1000) };
    const path = join(dir, "approvals.json");
    writeFileSync(path, JSON.stringify({ version: 1, approvals }));
    expect(Object.keys(readMcpSkillApprovals(path))).toHaveLength(672);
    expect(revokeMcpSkillApproval("srv", CFG, "n0", { approvalsPath: path, context: { cwd: dir } })).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(CAP);
    expect(Object.keys(readMcpSkillApprovals(path))).toHaveLength(671);
  });

  test("tasks: forget rewrite of multibyte tickets stays loadable, store not bricked", () => {
    const fp = mcpConfigFingerprint(CFG, { cwd: dir });
    const tickets: Record<string, unknown> = {};
    for (let i = 0; i < 511; i++)
      tickets[`srv\0${fp}\0${cjk(410)}${i}`] = {
        name: cjk(240), taskId: `id${i}`, operation: "op", status: "working",
        createdAt: i, expiresAt: Date.now() + 1e9, statusMessage: cjk(2000),
      };
    tickets[`srv\0${fp}\0victim`] = {
      name: "victim", taskId: "idv", operation: "op", status: "working",
      createdAt: 9999, expiresAt: Date.now() + 1e9,
    };
    const path = join(dir, "tasks.json");
    writeFileSync(path, JSON.stringify({ version: 1, tickets }));
    expect(Object.keys(readMcpTaskStore(path))).toHaveLength(512);
    expect(forgetMcpTask("srv", CFG, "victim", { storePath: path, context: { cwd: dir } })).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(CAP);
    expect(Object.keys(readMcpTaskStore(path))).toHaveLength(511);
  });

  test("normal small stores still write pretty (byte-identical shape)", () => {
    const path = join(dir, "cache.json");
    expect(saveMcpToolCacheEntry(path, "s1", "a".repeat(64), [{ name: "echo", description: "Echo" }])).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('\n  "version": 1,');
  });
});
