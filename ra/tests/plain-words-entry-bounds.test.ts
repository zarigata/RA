// W1-m (2026-12-23): plain-words.ts entry null/hostile bounds.
// Starter copy helpers take records off disk. Pre-fix proven live:
// countWords crashed on any non-string; starterConversationMeta /
// starterConversationTitle crashed on null and leaked "undefined
// messages" for junk counts; plainDate/plainClockTime leaked
// "NaN undefined NaN" / "NaN:NaN pm", and plainWhen/plainMessageWhen
// did the same for out-of-Date-range timestamps (1e20);
// plainProjectName/Label crashed on a junk home; a 1 MB task title
// or conversation preview was shown whole. Fix (PROVISIONAL
// deny/default): saneTs epoch bound, safeField record reads,
// message-count sanity, PLAIN_TITLE_CAP on titles/previews, junk
// home = no home. Approval/message/progress text stays verbatim
// by design (informed starter decision) — not capped here.
// Normal inputs identical.

import { describe, expect, test } from "bun:test";
import {
  countWords, plainClockTime, plainDate, plainMessageWhen,
  plainProjectLabel, plainProjectName, plainTaskTitle, plainWhen,
  starterConversationMeta, starterConversationTitle, PLAIN_TITLE_CAP,
} from "../src/server/plain-words.ts";

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime();
const junk: unknown[] = [null, undefined, 42, NaN, {}, [], Symbol("s"), () => 1];

describe("plain-words entry bounds", () => {
  test("countWords: junk counts zero, normal identical", () => {
    for (const j of junk) expect(countWords(j)).toBe(0);
    expect(countWords("")).toBe(0);
    expect(countWords("  build a bakery  ")).toBe(3);
  });

  test("plainDate/plainClockTime: junk says so, never NaN", () => {
    for (const j of [null, undefined, NaN, {}, [], Symbol("s"), () => 1, -1, 0, Infinity, 1e20, "x".repeat(1000)]) {
      expect(plainDate(j as never)).toBe("no date saved");
      expect(plainClockTime(j as never)).toBe("no time saved");
    }
    expect(plainDate(NOW)).toBe("23 Dec 2026");
    expect(plainClockTime(NOW)).toBe("12:00 pm");
  });

  test("plainWhen/plainMessageWhen: out-of-range ts never leaks NaN", () => {
    for (const j of [null, undefined, NaN, {}, [], Symbol("s"), () => 1, -1, 0, Infinity, 1e20]) {
      expect(plainWhen(j, NOW)).toBe("no date saved");
      expect(plainMessageWhen(j, NOW)).toBe("no time saved");
    }
    expect(plainWhen(NOW, NOW)).toBe("today");
    expect(plainMessageWhen(NOW, NOW)).toBe("today at 12:00 pm");
  });

  test("plainProjectName/Label: junk home never crashes", () => {
    for (const j of junk) {
      expect(plainProjectName("/tmp/bakery", j as never)).toBe("bakery");
      expect(plainProjectLabel("/tmp/bakery", j as never)).toBe("in bakery");
    }
    expect(plainProjectName("/home/nick", "/home/nick")).toBe("your home folder");
  });

  test("starterConversationMeta: null/junk record, honest stand-ins", () => {
    for (const j of junk) {
      const meta = starterConversationMeta(j as never, NOW, "/home/nick");
      expect(meta).not.toContain("undefined");
      expect(meta).not.toContain("NaN");
    }
    expect(starterConversationMeta(null as never, NOW, "/home/nick"))
      .toBe("no project folder · no date saved · messages not counted");
    const evil = { get messages() { throw new Error("boom"); }, cwd: "/tmp/bakery", updated: NOW };
    expect(starterConversationMeta(evil as never, NOW, "/home/nick"))
      .toBe("in bakery · today · messages not counted");
  });

  test("starterConversationMeta: junk counts never leak, normal identical", () => {
    const base = { cwd: "/tmp/bakery", updated: NOW };
    for (const m of [undefined, NaN, -3, Infinity, 1e20, "4", null]) {
      expect(starterConversationMeta({ ...base, messages: m } as never, NOW, "/home/nick"))
        .toContain("messages not counted");
    }
    expect(starterConversationMeta({ ...base, messages: 1 }, NOW, "/home/nick"))
      .toBe("in bakery · today · 1 message");
    expect(starterConversationMeta({ ...base, messages: 4 }, NOW, "/home/nick"))
      .toBe("in bakery · today · 4 messages");
    expect(starterConversationMeta({ ...base, messages: 4.9 }, NOW, "/home/nick"))
      .toContain("4 messages");
  });

  test("starterConversationTitle: null/junk/huge preview bounded", () => {
    for (const j of junk) {
      expect(starterConversationTitle(j as never, "/home/nick"))
        .toBe("A past conversation");
    }
    expect(starterConversationTitle({ cwd: "/x/y", preview: 42 } as never, "/home/nick"))
      .toBe("Conversation in y");
    const huge = starterConversationTitle(
      { cwd: "/x/y", preview: "x".repeat(1_000_000) }, "/home/nick");
    expect(huge.length).toBeLessThanOrEqual(PLAIN_TITLE_CAP);
    expect(huge.endsWith("…")).toBe(true);
    expect(starterConversationTitle({ cwd: "/x/y", preview: "make it pop" }, "/home/nick"))
      .toBe("make it pop");
  });

  test("plainTaskTitle: huge title capped, normal identical", () => {
    const huge = plainTaskTitle("word ".repeat(200_000), "/home/nick");
    expect(huge.length).toBeLessThanOrEqual(PLAIN_TITLE_CAP);
    expect(huge.endsWith("…")).toBe(true);
    expect(plainTaskTitle("fix the header", "/home/nick")).toBe("fix the header");
    expect(plainTaskTitle("/home/nick/projects/bakery", "/home/nick"))
      .toBe("Work in bakery");
  });
});
