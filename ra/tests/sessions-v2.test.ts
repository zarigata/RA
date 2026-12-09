// tests/sessions-v2.test.ts — P8 W1-B2 sessions: fork, rewind/redo
// with file-state restore, atomic save + .bak recovery, import.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendMessage,
  deleteSession,
  findSession,
  forkSession,
  importSession,
  latestSession,
  listSessions,
  loadSession,
  markCheckpoint,
  redoSession,
  rewindSession,
  saveSession,
  sessionFileFor,
} from "../src/server/session.ts";

function freshCwd(): string {
  return mkdtempSync(join(tmpdir(), "ra-sess-v2-"));
}

describe("sessions v2 (P8 W1-B2)", () => {
  test("fork is independent: parent untouched, fork diverges", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "one");
      appendMessage(s, "assistant", "two");
      const fork = forkSession(s);
      expect(fork.id).not.toBe(s.id);
      expect(fork.parentId).toBe(s.id);
      expect(fork.messages.length).toBe(2);
      appendMessage(fork, "user", "fork-only");
      const parentReloaded = loadSession(cwd);
      expect(parentReloaded.messages.length).toBe(2);
      const forkReloaded = findSession(fork.id);
      expect(forkReloaded?.messages.length).toBe(3);
      deleteSession(fork.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("fork --at keeps only the first N messages", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "a");
      appendMessage(s, "assistant", "b");
      appendMessage(s, "user", "c");
      const fork = forkSession(s, 1);
      expect(fork.messages.length).toBe(1);
      expect(fork.messages[0]!.content).toBe("a");
      deleteSession(fork.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("rewind restores file state and truncates; redo undoes it", async () => {
    const cwd = freshCwd();
    try {
      writeFileSync(join(cwd, "keep.txt"), "v1\n", "utf-8");
      const s = loadSession(cwd);
      appendMessage(s, "user", "start");
      await markCheckpoint(s, ["keep.txt", "new.txt"], "before edit");
      // The turn edits keep.txt and creates new.txt.
      writeFileSync(join(cwd, "keep.txt"), "v2\n", "utf-8");
      writeFileSync(join(cwd, "new.txt"), "created\n", "utf-8");
      appendMessage(s, "assistant", "edited");
      appendMessage(s, "user", "thanks");
      const result = await rewindSession(s, 1);
      expect(result.restored).toContain("keep.txt");
      expect(result.deleted).toContain("new.txt");
      expect(readFileSync(join(cwd, "keep.txt"), "utf-8")).toBe("v1\n");
      expect(existsSync(join(cwd, "new.txt"))).toBe(false);
      expect(s.messages.length).toBe(1);
      const redo = await redoSession(s);
      expect(redo).not.toBeNull();
      expect(s.messages.length).toBe(3);
      expect(readFileSync(join(cwd, "keep.txt"), "utf-8")).toBe("v2\n");
      expect(existsSync(join(cwd, "new.txt"))).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("rewind without a mark refuses by name", async () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "hi");
      await expect(rewindSession(s, 0)).rejects.toThrow("no checkpoint");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("atomic save keeps a .bak; corrupt primary recovers from it", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "first");
      const p = sessionFileFor(s);
      expect(existsSync(`${p}.tmp.${process.pid}`)).toBe(false);
      appendMessage(s, "assistant", "second");
      expect(existsSync(`${p}.bak`)).toBe(true);
      writeFileSync(p, "{ corrupt !!!", "utf-8");
      const recovered = loadSession(cwd);
      expect(recovered.messages.length).toBeGreaterThan(0);
      expect(recovered.messages[0]!.content).toBe("first");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("import never overwrites: id collision gets a fresh id", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "original");
      const json = JSON.stringify(s);
      const imported = importSession(json, cwd);
      expect(imported.id).not.toBe(s.id);
      expect(imported.messages[0]!.content).toBe("original");
      const parent = loadSession(cwd);
      expect(parent.messages.length).toBe(1);
      deleteSession(imported.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("list is newest-first and latestSession resolves", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "freshest");
      saveSession(s);
      const all = listSessions();
      expect(all.length).toBeGreaterThan(0);
      expect(all[0]!.id).toBe(s.id);
      expect(latestSession()?.id).toBe(s.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("persisted front-door prefs round-trip (model/effort/mode/review)", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      s.modelOverride = "fakelan/claude-sonnet-5.5";
      s.effort = "high";
      s.permissionMode = "plan";
      s.editReview = "review";
      saveSession(s);
      const reloaded = loadSession(cwd);
      expect(reloaded.modelOverride).toBe("fakelan/claude-sonnet-5.5");
      expect(reloaded.effort).toBe("high");
      expect(reloaded.permissionMode).toBe("plan");
      expect(reloaded.editReview).toBe("review");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("crash-mid-turn marker survives a kill and names the interrupted task (M7)", () => {
    const cwd = freshCwd();
    try {
      const s = loadSession(cwd);
      // Turn starts: marker saved before any model call (TUI/run do this).
      s.inProgress = { task: "refactor the parser", ts: Date.now() };
      saveSession(s);
      // Simulate kill -9: process dies, marker is what remains on disk.
      const resumed = loadSession(cwd);
      expect(resumed.inProgress?.task).toBe("refactor the parser");
      // Turn completes on resume: marker cleared, no duplicate marker.
      resumed.inProgress = undefined;
      saveSession(resumed);
      expect(loadSession(cwd).inProgress).toBeUndefined();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
