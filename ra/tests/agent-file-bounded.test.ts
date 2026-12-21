import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgentMeta, loadAgentPermissionDetail, loadAgentPrompt, readAgentFile } from "../src/agent.ts";
import { AGENT_FILE_MAX_BYTES } from "../src/agents/catalog.ts";

// W1-m residual (2026-12-21): catalog capped agent markdown at
// AGENT_FILE_MAX_BYTES but prompt/meta/permission loading re-read the
// winning file whole unbounded — oversize flooded the system prompt,
// a fifo agent file blocked the run forever on open (proven live:
// timeout 124 pre-fix).

function fixture(files: Record<string, string>): string {
  const cwd = mkdtempSync(join(tmpdir(), "ra-agent-bounded-"));
  mkdirSync(join(cwd, ".ra", "agents"), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(cwd, ".ra", "agents", name), body);
  }
  return cwd;
}

const NORMAL = "---\nsteps: 7\npermission:\n  bash: deny\n  edit: ask\n---\nYou are the fixture agent.\n";

describe("agent file bounded reads", () => {
  test("normal agent file unchanged: prompt, meta, permissions", () => {
    const cwd = fixture({ "fix.md": NORMAL });
    try {
      expect(loadAgentPrompt("fix", cwd)).toBe("You are the fixture agent.");
      expect(loadAgentMeta("fix", cwd).steps).toBe(7);
      expect(loadAgentPermissionDetail("fix", cwd)?.tools).toEqual({ bash: "deny", edit: "ask" });
      expect(readAgentFile("fix", cwd).kind).toBe("ok");
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("oversize agent refused whole: prompt fallback, meta empty, permissions fail closed", () => {
    const cwd = fixture({ "big.md": NORMAL + "x".repeat(AGENT_FILE_MAX_BYTES) });
    try {
      const read = readAgentFile("big", cwd);
      expect(read.kind).toBe("refused");
      if (read.kind === "refused") expect(read.reason).toContain(`${AGENT_FILE_MAX_BYTES}-byte agent-file cap`);
      // Body never floods the system prompt.
      expect(loadAgentPrompt("big", cwd)).toBe("You are big.");
      expect(loadAgentMeta("big", cwd)).toEqual({});
      // The file's bash:deny must not be loosened by refusing it.
      const perms = loadAgentPermissionDetail("big", cwd);
      expect(perms?.tools.bash).toBe("deny");
      expect(perms?.tools.edit).toBe("deny");
      expect(perms?.tools.write).toBe("deny");
      expect(perms?.bashPatterns).toEqual([{ pattern: "*", level: "deny" }]);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("exactly-at-cap agent file still loads", () => {
    const pad = AGENT_FILE_MAX_BYTES - NORMAL.length;
    const cwd = fixture({ "edge.md": NORMAL + "x".repeat(pad) });
    try {
      expect(readAgentFile("edge", cwd).kind).toBe("ok");
      expect(loadAgentMeta("edge", cwd).steps).toBe(7);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("fifo agent file refuses fast instead of blocking on open", () => {
    const cwd = fixture({});
    try {
      const r = spawnSync("mkfifo", [join(cwd, ".ra", "agents", "fifo.md")]);
      if (r.status !== 0) return; // platform without mkfifo
      const t = Date.now();
      expect(readAgentFile("fifo", cwd).kind).toBe("refused");
      expect(loadAgentPermissionDetail("fifo", cwd)?.tools.bash).toBe("deny");
      expect(Date.now() - t).toBeLessThan(2000);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("directory named <role>.md refuses, missing role stays missing semantics", () => {
    const cwd = fixture({});
    try {
      mkdirSync(join(cwd, ".ra", "agents", "dir.md"));
      expect(readAgentFile("dir", cwd).kind).toBe("refused");
      expect(loadAgentPermissionDetail("dir", cwd)?.tools.bash).toBe("deny");
      expect(readAgentFile("no-such-role-xyz", cwd).kind).toBe("missing");
      expect(loadAgentPermissionDetail("no-such-role-xyz", cwd)).toBeNull();
      expect(loadAgentMeta("no-such-role-xyz", cwd)).toEqual({});
      expect(loadAgentPrompt("no-such-role-xyz", cwd)).toBe("You are no-such-role-xyz.");
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("source pin: agent.ts has no unbounded readFileSync left", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "agent.ts"), "utf-8");
    expect(src).not.toContain("readFileSync(");
  });
});
