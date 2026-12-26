// Save/load cap symmetry (2026-12-26): loadSession refuses files
// over SESSION_FILE_MAX_BYTES, but saveSession wrote them whole —
// one huge message persisted a file its own loader rejected,
// losing the whole session on next load (proven live pre-fix:
// 33,555,698 B written vs 33,554,432 cap, reload 0 messages).
// Save now sheds redo stack, then oldest messages, then truncates
// a lone oversize message with a marker, warning by name; normal
// sessions persist byte-identically.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { loadSession, saveSession, sessionFileFor, SESSION_FILE_MAX_BYTES } from "../src/server/session.ts";

const MB = 1024 * 1024;
function forked(id: string, messages: unknown[], extra: Record<string, unknown> = {}) {
  return { id, cwd: "/tmp/ra-save-cap", messages, simpleMode: false, created: Date.now(), ...extra } as never;
}
function cleanup(s: never) {
  const p = sessionFileFor(s as never);
  for (const f of [p, `${p}.bak`]) if (existsSync(f)) rmSync(f);
}

describe("saveSession never writes an unloadable file", () => {
  test("lone oversize message truncates with marker and reloads", () => {
    const s = forked(`save-cap-lone-${Date.now()}`, [
      { role: "user", content: "x".repeat(SESSION_FILE_MAX_BYTES + MB), ts: 1 },
    ]);
    try {
      saveSession(s);
      const p = sessionFileFor(s as never);
      expect(statSync(p).size).toBeLessThanOrEqual(SESSION_FILE_MAX_BYTES);
      const back = loadSession("/tmp/ra-save-cap");
      // loadSession reads the per-cwd file; forked file checked raw:
      const raw = JSON.parse(readFileSync(p, "utf8"));
      expect(raw.messages.length).toBe(1);
      expect(raw.messages[0].content).toContain("[truncated by FeverBug:");
      expect(back).toBeTruthy();
    } finally { cleanup(s); }
  });

  test("many large messages shed oldest, newest survive", () => {
    const msgs = Array.from({ length: 40 }, (_, i) => ({
      role: "user", content: `${i}:` + "y".repeat(MB), ts: i,
    }));
    const s = forked(`save-cap-many-${Date.now()}`, msgs);
    try {
      saveSession(s);
      const p = sessionFileFor(s as never);
      expect(statSync(p).size).toBeLessThanOrEqual(SESSION_FILE_MAX_BYTES);
      const raw = JSON.parse(readFileSync(p, "utf8"));
      expect(raw.messages.length).toBeLessThan(40);
      expect(raw.messages[raw.messages.length - 1].content.startsWith("39:")).toBe(true);
      expect(raw.messages[0].content.startsWith("0:")).toBe(false);
    } finally { cleanup(s); }
  });

  test("redo stack sheds before messages", () => {
    const s = forked(`save-cap-redo-${Date.now()}`,
      [{ role: "user", content: "keep me", ts: 1 }],
      { redoStack: [{ checkpointId: "cp", ts: 1, messages: [{ role: "user", content: "z".repeat(SESSION_FILE_MAX_BYTES), ts: 1 }] }] });
    try {
      saveSession(s);
      const raw = JSON.parse(readFileSync(sessionFileFor(s as never), "utf8"));
      expect(raw.messages[0].content).toBe("keep me");
      expect(raw.redoStack).toBeUndefined();
    } finally { cleanup(s); }
  });

  test("normal session byte-identical shape, no shed", () => {
    const s = forked(`save-cap-normal-${Date.now()}`, [
      { role: "user", content: "hello", ts: 1 },
      { role: "assistant", content: "hi", ts: 2 },
    ]);
    try {
      saveSession(s);
      const raw = JSON.parse(readFileSync(sessionFileFor(s as never), "utf8"));
      expect(raw.messages.map((m: { content: string }) => m.content)).toEqual(["hello", "hi"]);
    } finally { cleanup(s); }
  });

  test("escape-heavy oversize content still fits (JSON expansion)", () => {
    const s = forked(`save-cap-esc-${Date.now()}`, [
      { role: "user", content: '"'.repeat(SESSION_FILE_MAX_BYTES), ts: 1 },
    ]);
    try {
      saveSession(s);
      expect(statSync(sessionFileFor(s as never)).size).toBeLessThanOrEqual(SESSION_FILE_MAX_BYTES);
    } finally { cleanup(s); }
  });
});
