// W1-m residual audit (2026-12-21): writeApprovals (mcp-skills) and
// writeMcpToolCache (mcp) call Object.keys on their record before
// evicting down to cap. Audit verdict: already bounded — every caller
// feeds them only a reader-capped record plus at most one new entry
// (readMcpSkillApprovals keeps <=4096 of a <=4MiB file, approve adds
// 1; readMcpToolCache keeps <=64 of a <=4MiB file, save adds 1), so a
// hostile on-disk record cannot materialise unbounded keys on write.
// Proven live on 96a4b57: 6,000-entry approvals file reads 4,096,
// revoke writes 4,095; 500-server cache file reads 64, save writes
// 64 evicting the oldest. These tests pin the bound end-to-end and
// pin the caller set, so a future caller feeding an uncapped record
// breaks here and forces a re-audit. No paid lanes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mcpConfigFingerprint, pruneMcpToolCache, readMcpToolCache,
  saveMcpToolCacheEntry, type McpServerEntry,
} from "../src/mcp.ts";
import {
  readMcpSkillApprovals, revokeMcpSkillApproval,
} from "../src/mcp-skills.ts";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ra-write-keys-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const cfg: McpServerEntry = { command: "bun", args: ["-e", "1"] };

describe("writeApprovals/writeMcpToolCache Object.keys bounds (audit pins)", () => {
  test("hostile 6,000-entry approvals file: read caps 4,096, revoke writes 4,095", () => {
    const path = join(dir, "approvals.json");
    const fp = mcpConfigFingerprint(cfg, { cwd: process.cwd() });
    const approvals: Record<string, unknown> = {};
    for (let i = 0; i < 6000; i++)
      approvals[`srv\0${fp}\0skill-${i}`] = {
        digest: `sha256:${"a".repeat(64)}`, approvedAt: 1000 + i, name: `skill-${i}`,
      };
    writeFileSync(path, JSON.stringify({ version: 1, approvals }));
    expect(Object.keys(readMcpSkillApprovals(path)).length).toBe(4096);
    expect(revokeMcpSkillApproval("srv", cfg, "skill-0", { approvalsPath: path })).toBe(true);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(written.approvals).length).toBe(4095);
    expect(readFileSync(path).length).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  test("hostile long-key approvals file near the byte cap stays bounded on write", () => {
    const path = join(dir, "approvals.json");
    const fp = mcpConfigFingerprint(cfg, { cwd: process.cwd() });
    const approvals: Record<string, unknown> = {};
    for (let i = 0; i < 4096; i++)
      approvals[`srv\0${fp}\0skill-${i}-${"k".repeat(700)}`] = {
        digest: `sha256:${"a".repeat(64)}`, approvedAt: 1000 + i, name: `skill-${i}`,
      };
    writeFileSync(path, JSON.stringify({ version: 1, approvals }));
    const read = readMcpSkillApprovals(path);
    expect(Object.keys(read).length).toBeLessThanOrEqual(4096);
    // Revoke by stored name; write either lands within the byte cap
    // or refuses — never an unbounded/oversize file.
    revokeMcpSkillApproval("srv", cfg, "skill-0", { approvalsPath: path });
    expect(readFileSync(path).length).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(Object.keys(readMcpSkillApprovals(path)).length).toBeLessThanOrEqual(4096);
  });

  test("hostile 500-server cache file: read caps 64, save writes 64 evicting oldest", () => {
    const path = join(dir, "cache.json");
    const servers: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++)
      servers[`srv-${i}`] = { fingerprint: "b".repeat(64), savedAt: 1000 + i, tools: [{ name: "echo" }] };
    writeFileSync(path, JSON.stringify({ version: 1, servers }));
    expect(Object.keys(readMcpToolCache(path)).length).toBe(64);
    expect(saveMcpToolCacheEntry(path, "srv-new", "c".repeat(64),
      [{ name: "echo" }], undefined, 999999)).toBe(true);
    const written = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(written.servers).length).toBe(64);
    expect("srv-new" in written.servers).toBe(true);
    expect("srv-0" in written.servers).toBe(false); // oldest evicted
  });

  test("prune of a hostile cache file is capped at the 64 read bound", () => {
    const path = join(dir, "cache.json");
    const servers: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++)
      servers[`srv-${i}`] = { fingerprint: "b".repeat(64), savedAt: 1000 + i, tools: [{ name: "echo" }] };
    writeFileSync(path, JSON.stringify({ version: 1, servers }));
    expect(pruneMcpToolCache(path, []).length).toBe(64);
    expect(Object.keys(JSON.parse(readFileSync(path, "utf8")).servers).length).toBe(0);
  });

  test("source scan: writer caller set is exactly the reader-capped paths audited", () => {
    const skills = readFileSync(join(import.meta.dir, "../src/mcp-skills.ts"), "utf8");
    const mcp = readFileSync(join(import.meta.dir, "../src/mcp.ts"), "utf8");
    // Definition + approve + revoke; definition + save + prune + load.
    // A new caller must re-audit the record bound before updating this.
    expect(skills.match(/writeApprovals\(/g)?.length).toBe(3);
    expect(mcp.match(/writeMcpToolCache\(/g)?.length).toBe(4);
    // The reader caps the audit relies on stay in place.
    expect(skills).toContain("approvalsSeen >= APPROVALS_MAX_ENTRIES");
    expect(mcp).toContain("serversSeen >= MCP_TOOL_CACHE_MAX_SERVERS");
  });
});
