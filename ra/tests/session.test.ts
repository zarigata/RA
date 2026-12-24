import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadSession, saveSession, appendMessage, listSessions, deleteSession, findSession, switchSession, getActiveSession, formatSessions, exportSession, formatReattach } from "../src/server/session.ts";

describe("session persistence", () => {
  test("loadSession returns a fresh session for unknown cwd", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-sess-"));
    try {
      const s = loadSession(cwd);
      expect(s.cwd).toBe(cwd);
      expect(s.messages).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true });
    }
  });

  test("save + load round-trips messages", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-sess-"));
    try {
      const s = loadSession(cwd);
      appendMessage(s, "user", "hello");
      appendMessage(s, "assistant", "hi");
      const reloaded = loadSession(cwd);
      expect(reloaded.messages.length).toBe(2);
      expect(reloaded.messages[0].content).toBe("hello");
    } finally {
      rmSync(cwd, { recursive: true });
    }
  });

  test("exportSession sanitizes secrets", () => {
    const s = {
      id: "x",
      cwd: "/tmp/x",
      messages: [
        { role: "user", content: "my key is sk-ant-abcdefghijklmnopqrstuvwxyz123456", ts: 1 },
        { role: "assistant", content: "ok", ts: 2 },
      ],
      simpleMode: false,
      created: Date.now(),
    };
    const out = exportSession(s);
    expect(out).toContain("# FeverBug Session Transcript");
    expect(out).toContain("## user");
    expect(out).not.toContain("sk-ant-abcdefghijklmnopqrstuvwxyz123456");
    expect(out).toContain("__VIBEGUARD_");
  });

  test("formatReattach summarizes prior conversation", () => {
    const s = {
      id: "x",
      cwd: "/tmp/x",
      messages: [
        { role: "user", content: "hello", ts: 1 },
        { role: "assistant", content: "hi there", ts: 2 },
      ],
      simpleMode: false,
      created: Date.now(),
    };
    const out = formatReattach(s);
    expect(out).toContain("Reattached to session (2 messages)");
    expect(out).toContain("[assistant] hi there");
  });

  test("listSessions + deleteSession + formatSessions", () => {
    // Isolated store: the real ~/.ra/sessions grows unbounded (13,656
    // files / 155 MB on 2026-12-24) and full-parse listing timed out.
    const root = mkdtempSync(join(tmpdir(), "ra-sess-list-"));
    const dir = join(root, "sessions");
    mkdirSync(dir, { recursive: true });
    const id = `test-${Date.now()}`;
    const file = join(dir, `${id}.json`);
    writeFileSync(
      file,
      JSON.stringify({ id, cwd: "/tmp/example", messages: [{ role: "user", content: "x", ts: 1 }], simpleMode: false, created: Date.now() }),
    );
    try {
      const list = listSessions(undefined, dir);
      expect(list.some((s) => s.id === id)).toBe(true);
      expect(formatSessions(list)).toContain("FeverBug sessions");
      expect(deleteSession(id, undefined, dir)).toBe(true);
      expect(deleteSession(id, undefined, dir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("findSession + switchSession + getActiveSession", () => {
    const root = mkdtempSync(join(tmpdir(), "ra-sess-switch-"));
    const dir = join(root, "sessions");
    mkdirSync(dir, { recursive: true });
    const id = `test-switch-${Date.now()}`;
    const file = join(dir, `${id}.json`);
    writeFileSync(
      file,
      JSON.stringify({ id, cwd: "/tmp/switch-test", messages: [{ role: "user", content: "x", ts: 1 }], simpleMode: false, created: Date.now() }),
    );
    try {
      // findSession
      const found = findSession(id, undefined, dir);
      expect(found).not.toBeNull();
      expect(found!.id).toBe(id);

      // switchSession
      const switched = switchSession(id, undefined, dir);
      expect(switched).not.toBeNull();
      expect(switched!.cwd).toBe("/tmp/switch-test");

      // getActiveSession
      const active = getActiveSession(undefined, dir);
      expect(active).not.toBeNull();
      expect(active!.id).toBe(id);

      // findSession returns null for unknown id
      expect(findSession("nonexistent-id-12345", undefined, dir)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
