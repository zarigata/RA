// tests/steer-append-compaction.test.ts — append-store residual 3
// (2026-12-26): sendSteer appended via flag:"a", so a mailbox nobody
// drains grew forever past the 1 MiB drain cap (proven live: 3.0 MB
// store grew on send, drain saw only the newest tail). Past the
// PROVISIONAL 2 MiB trigger the mailbox compacts to the
// reader-visible tail + new note; under-trigger appends are
// byte-identical. Also pins the TUI key-trace START line behind
// RA_KEY_TRACE (it appended to /tmp on every launch, tracing off).
// Recorded/mocked only, no model calls.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  drainSteerNotes, sendSteer, STEER_COMPACT_BYTES, STEER_READ_CAP_BYTES,
} from "../src/steer.ts";

let seq = 0;
const key = () => `steer-compact-${Date.now()}-${seq++}`;
const mailbox = (k: string) => join(homedir(), ".ra", "steer", `${k}.jsonl`);
const cleanup = (k: string) => rmSync(mailbox(k), { force: true });
function plant(k: string, content: string) {
  mkdirSync(join(homedir(), ".ra", "steer"), { recursive: true });
  writeFileSync(mailbox(k), content, "utf-8");
}
const noteLine = (text: string) => `${JSON.stringify({ text, from: "user", ts: 1 })}\n`;

describe("steer append compaction", () => {
  test("caps exported (PROVISIONAL values)", () => {
    expect(STEER_READ_CAP_BYTES).toBe(1024 * 1024);
    expect(STEER_COMPACT_BYTES).toBe(2 * 1024 * 1024);
  });

  test("over-trigger mailbox compacts to reader-visible tail + new note", () => {
    const k = key();
    try {
      // ~3 MB of valid notes: drain could only ever see the tail.
      plant(k, noteLine("x".repeat(15_000)).repeat(200));
      expect(statSync(mailbox(k)).size).toBeGreaterThan(STEER_COMPACT_BYTES);
      sendSteer(k, "hello newest");
      const size = statSync(mailbox(k)).size;
      expect(size).toBeLessThanOrEqual(STEER_READ_CAP_BYTES + 4096);
      const notes = drainSteerNotes(k);
      expect(notes.length).toBeGreaterThan(0);
      expect(notes[notes.length - 1]!.text).toBe("hello newest");
      // No tmp left behind.
      expect(existsSync(`${mailbox(k)}.tmp.${process.pid}`)).toBe(false);
    } finally { cleanup(k); }
  }, 20_000);

  test("invalid-line bloat compacts too (size trigger, not valid count)", () => {
    const k = key();
    try {
      plant(k, `${"not json at all\n".repeat(200_000)}`);
      expect(statSync(mailbox(k)).size).toBeGreaterThan(STEER_COMPACT_BYTES);
      sendSteer(k, "after junk");
      expect(statSync(mailbox(k)).size).toBeLessThanOrEqual(STEER_READ_CAP_BYTES + 4096);
      const notes = drainSteerNotes(k);
      expect(notes.map((n) => n.text)).toEqual(["after junk"]);
    } finally { cleanup(k); }
  }, 20_000);

  test("under-trigger append is byte-identical (no rewrite)", () => {
    const k = key();
    try {
      const before = noteLine("first") + noteLine("second");
      plant(k, before);
      sendSteer(k, "third");
      const after = readFileSync(mailbox(k), "utf-8");
      expect(after.startsWith(before)).toBe(true);
      expect(drainSteerNotes(k).map((n) => n.text)).toEqual(["first", "second", "third"]);
    } finally { cleanup(k); }
  });

  test("repeated sends stay bounded (amortised trigger)", () => {
    const k = key();
    try {
      plant(k, noteLine("y".repeat(15_000)).repeat(200));
      for (let i = 0; i < 5; i++) sendSteer(k, `n${i}`);
      expect(statSync(mailbox(k)).size).toBeLessThanOrEqual(STEER_COMPACT_BYTES);
      const notes = drainSteerNotes(k);
      expect(notes[notes.length - 1]!.text).toBe("n4");
    } finally { cleanup(k); }
  }, 20_000);

  test("key-trace START line is gated behind RA_KEY_TRACE", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "tui", "app.ts"), "utf-8");
    const startIdx = src.indexOf("START pid=");
    expect(startIdx).toBeGreaterThan(0);
    // The gate check precedes the START append in source order.
    const gateIdx = src.lastIndexOf("if (keyTrace)", startIdx);
    expect(gateIdx).toBeGreaterThan(0);
    expect(startIdx - gateIdx).toBeLessThan(200);
  });
});
