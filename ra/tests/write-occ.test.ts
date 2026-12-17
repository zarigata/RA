// tests/write-occ.test.ts — write optimistic-concurrency + patch-move
// guard (ROADMAP 2026-12-06 meta-watch). A session that READ a file
// may only WRITE/EDIT it while disk still matches the read baseline;
// parallel-agent clobber fails closed by name, single-agent flows
// (fresh read, own writes, never-read writes) are unchanged. MOVE
// requires destination approval and refuses agent-state destinations.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  toolRead, toolWrite, toolEdit, toolMultiEdit, toolMove,
  previewWrite, withPathWriteLock, type ToolContext,
} from "../src/tools/index.ts";
import { execToolBlock } from "../src/agent.ts";
import { ApprovalBroker } from "../src/approvals.ts";
import { genericProfile } from "../src/harness/matrix.ts";
import { newRepairRunState } from "../src/harness/wiring.ts";

function fixture(files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ra-occ-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  const ctx = (): ToolContext => ({ cwd: dir, filesWritten: [], mutations: { count: 0 } });
  return { dir, ctx, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("stale-read refusal (optimistic concurrency)", () => {
  test("parallel-agent clobber: second writer with a stale baseline fails closed by name", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const agentA = f.ctx();
      const agentB = f.ctx();
      toolRead(agentA, "a.ts");
      toolRead(agentB, "a.ts");
      expect(toolWrite(agentA, "a.ts", "two\n")).toContain("Wrote");
      const refused = toolWrite(agentB, "a.ts", "three\n");
      expect(refused).toContain("stale-read refused (optimistic-concurrency)");
      expect(refused).toContain("changed since this session read it");
      expect(refused).toContain("Re-READ a.ts");
      expect(readFileSync(join(f.dir, "a.ts"), "utf-8")).toBe("two\n");
      // Re-read refreshes the baseline; the retry lands.
      toolRead(agentB, "a.ts");
      expect(toolWrite(agentB, "a.ts", "three\n")).toContain("Wrote");
      expect(readFileSync(join(f.dir, "a.ts"), "utf-8")).toBe("three\n");
    } finally { f.cleanup(); }
  });

  test("stale EDIT refused even when old_string still matches uniquely", () => {
    const f = fixture({ "a.ts": "alpha\nbeta\n" });
    try {
      const ctx = f.ctx();
      toolRead(ctx, "a.ts");
      writeFileSync(join(f.dir, "a.ts"), "alpha\nbeta\ngamma\n"); // external change
      const refused = toolEdit(ctx, "a.ts", "beta", "BETA");
      expect(refused).toContain("stale-read refused");
      expect(readFileSync(join(f.dir, "a.ts"), "utf-8")).toBe("alpha\nbeta\ngamma\n");
      toolRead(ctx, "a.ts");
      expect(toolEdit(ctx, "a.ts", "beta", "BETA")).toContain("Edited");
    } finally { f.cleanup(); }
  });

  test("stale MULTIEDIT refused by name", () => {
    const f = fixture({ "a.ts": "alpha\nbeta\n" });
    try {
      const ctx = f.ctx();
      toolRead(ctx, "a.ts");
      writeFileSync(join(f.dir, "a.ts"), "alpha\nbeta\ngamma\n");
      expect(toolMultiEdit(ctx, "a.ts", [{ old: "alpha", new: "ALPHA" }])).toContain("stale-read refused");
    } finally { f.cleanup(); }
  });

  test("fresh-read and own-write flows unchanged (single agent)", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const ctx = f.ctx();
      toolRead(ctx, "a.ts");
      expect(toolWrite(ctx, "a.ts", "two\n")).toContain("Wrote");
      // Own write refreshed the baseline: chained writes/edits proceed.
      expect(toolWrite(ctx, "a.ts", "three\n")).toContain("Wrote");
      expect(toolEdit(ctx, "a.ts", "three", "four")).toContain("Edited");
      expect(toolEdit(ctx, "a.ts", "four", "five")).toContain("Edited");
    } finally { f.cleanup(); }
  });

  test("never-read existing file write still allowed (PROVISIONAL scope)", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const ctx = f.ctx();
      expect(toolWrite(ctx, "a.ts", "two\n")).toContain("Wrote");
      expect(toolEdit(ctx, "a.ts", "two", "three")).toContain("Edited");
    } finally { f.cleanup(); }
  });

  test("file created after a read-as-absent is refused; deleted after read is refused", () => {
    const f = fixture({ "gone.ts": "here\n" });
    try {
      const ctx = f.ctx();
      expect(toolRead(ctx, "new.ts")).toContain("file not found");
      writeFileSync(join(f.dir, "new.ts"), "someone else\n");
      const created = toolWrite(ctx, "new.ts", "mine\n");
      expect(created).toContain("stale-read refused");
      expect(created).toContain("created after this session read it as absent");
      expect(readFileSync(join(f.dir, "new.ts"), "utf-8")).toBe("someone else\n");

      toolRead(ctx, "gone.ts");
      rmSync(join(f.dir, "gone.ts"));
      const deleted = toolEdit(ctx, "gone.ts", "here", "there");
      expect(deleted).toContain("stale-read refused");
      expect(deleted).toContain("deleted after this session read it");
      // Re-read (absent) re-baselines; recreating via WRITE then works.
      toolRead(ctx, "gone.ts");
      expect(toolWrite(ctx, "gone.ts", "back\n")).toContain("Wrote");
    } finally { f.cleanup(); }
  });

  test("dispatch preview guards the approval window but never adopts a newer baseline", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      // Never read: preview baselines at preview time; a change during
      // the approval wait is refused at apply.
      const ctx = f.ctx();
      expect(previewWrite(ctx, "a.ts", "two\n").ok).toBe(true);
      writeFileSync(join(f.dir, "a.ts"), "sneaky\n");
      expect(toolWrite(ctx, "a.ts", "two\n")).toContain("stale-read refused");

      // Read earlier, changed externally, then preview: the preview
      // must NOT refresh the baseline (that would adopt the clobber).
      const ctx2 = f.ctx();
      toolRead(ctx2, "a.ts"); // sees "sneaky"
      writeFileSync(join(f.dir, "a.ts"), "newer\n");
      expect(previewWrite(ctx2, "a.ts", "mine\n").ok).toBe(true);
      expect(toolWrite(ctx2, "a.ts", "mine\n")).toContain("stale-read refused");
      expect(readFileSync(join(f.dir, "a.ts"), "utf-8")).toBe("newer\n");
    } finally { f.cleanup(); }
  });

  test("binary and huge content fingerprint by bytes, not text", () => {
    const f = fixture();
    try {
      const ctx = f.ctx();
      const big = Buffer.alloc(2_000_000, 7);
      writeFileSync(join(f.dir, "big.bin"), big);
      toolRead(ctx, "big.bin");
      const mutated = Buffer.from(big);
      mutated[1_999_999] = 8; // same size, last byte differs
      writeFileSync(join(f.dir, "big.bin"), mutated);
      expect(toolWrite(ctx, "big.bin", "small\n")).toContain("stale-read refused");
    } finally { f.cleanup(); }
  });
});

describe("MOVE patch-move guard", () => {
  test("move without destination approval refused by name", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const refused = toolMove(f.ctx(), "a.ts", "b.ts");
      expect(refused).toContain("move refused (destination approval required)");
      expect(existsSync(join(f.dir, "a.ts"))).toBe(true);
      expect(existsSync(join(f.dir, "b.ts"))).toBe(false);
    } finally { f.cleanup(); }
  });

  test("approved move renames, creates parent dirs, re-baselines fingerprints", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const ctx = f.ctx();
      toolRead(ctx, "a.ts");
      expect(toolMove(ctx, "a.ts", "sub/b.ts", { destinationApproved: true })).toContain("Moved a.ts -> sub/b.ts");
      expect(readFileSync(join(f.dir, "sub/b.ts"), "utf-8")).toBe("one\n");
      // Destination baseline is the moved content: chained edit works,
      // external change after the move is stale again.
      expect(toolEdit(ctx, "sub/b.ts", "one", "two")).toContain("Edited");
      writeFileSync(join(f.dir, "sub/b.ts"), "external\n");
      expect(toolEdit(ctx, "sub/b.ts", "external", "mine")).toContain("stale-read refused");
    } finally { f.cleanup(); }
  });

  test("moves onto agent state refused by name, even approved", () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      for (const dest of [".ra/todos.json", ".git/config", ".agents/x.md", "AGENTS.md", "RA.md"]) {
        const refused = toolMove(f.ctx(), "a.ts", dest, { destinationApproved: true });
        expect(refused).toContain("move refused (agent-state destination)");
        expect(existsSync(join(f.dir, "a.ts"))).toBe(true);
      }
      // Credential destination is protected too.
      expect(toolMove(f.ctx(), "a.ts", ".env", { destinationApproved: true })).toContain("move refused (protected path)");
      // And agent state cannot be moved out.
      mkdirSync(join(f.dir, ".ra"), { recursive: true });
      writeFileSync(join(f.dir, ".ra/todos.json"), "[]");
      expect(toolMove(f.ctx(), ".ra/todos.json", "todos.json", { destinationApproved: true }))
        .toContain("move refused (agent-state source)");
    } finally { f.cleanup(); }
  });

  test("existing destination never clobbered; stale source refused", () => {
    const f = fixture({ "a.ts": "one\n", "b.ts": "two\n" });
    try {
      expect(toolMove(f.ctx(), "a.ts", "b.ts", { destinationApproved: true }))
        .toContain("move refused (destination exists)");
      expect(readFileSync(join(f.dir, "b.ts"), "utf-8")).toBe("two\n");
      const ctx = f.ctx();
      toolRead(ctx, "a.ts");
      writeFileSync(join(f.dir, "a.ts"), "changed\n");
      expect(toolMove(ctx, "a.ts", "c.ts", { destinationApproved: true })).toContain("stale-read refused");
      expect(existsSync(join(f.dir, "c.ts"))).toBe(false);
    } finally { f.cleanup(); }
  });

  test("dispatch: MOVE routes destination through the approval broker", async () => {
    const f = fixture({ "a.ts": "one\n" });
    try {
      const harness = (approvals: ApprovalBroker) => ({ profile: genericProfile(), repairState: newRepairRunState(), approvals });
      // Headless ask-mode: named fail-closed denial, file untouched.
      const headless = new ApprovalBroker({ mode: "ask" });
      const deniedRun = await execToolBlock(f.ctx(), "MOVE a.ts b.ts", undefined, null, undefined, undefined, undefined,
        harness(headless));
      expect(deniedRun.note).toContain("requires approval");
      expect(existsSync(join(f.dir, "b.ts"))).toBe(false);
      // Auto mode: destination approval granted by mode, move applies.
      const auto = new ApprovalBroker({ mode: "auto" });
      const okRun = await execToolBlock(f.ctx(), "MOVE a.ts b.ts", undefined, null, undefined, undefined, undefined,
        harness(auto));
      expect(okRun.note).toContain("Moved a.ts -> b.ts");
      expect(auto.events.some((e) => e.tool === "move" && e.summary === "move a.ts -> b.ts")).toBe(true);
    } finally { f.cleanup(); }
  });
});

describe("per-path write serialization", () => {
  test("concurrent applies to one path run in arrival order, never interleaved", async () => {
    const order: string[] = [];
    const slow = withPathWriteLock("/x/a.ts", async () => {
      order.push("a-start");
      await new Promise((r) => setTimeout(r, 30));
      order.push("a-end");
      return "a";
    });
    const fast = withPathWriteLock("/x/a.ts", async () => {
      order.push("b-start");
      order.push("b-end");
      return "b";
    });
    const other = withPathWriteLock("/x/other.ts", async () => {
      order.push("other");
      return "other";
    });
    expect(await Promise.all([slow, fast, other])).toEqual(["a", "b", "other"]);
    expect(order.indexOf("b-start")).toBeGreaterThan(order.indexOf("a-end"));
    expect(order.indexOf("other")).toBeLessThan(order.indexOf("a-end")); // different path not blocked
  });

  test("a failed write does not wedge the path queue", async () => {
    const bad = withPathWriteLock("/x/c.ts", async () => { throw new Error("boom"); });
    const good = withPathWriteLock("/x/c.ts", async () => "ok");
    await expect(bad).rejects.toThrow("boom");
    expect(await good).toBe("ok");
  });
});
