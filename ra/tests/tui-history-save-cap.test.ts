// tui-history-save-cap.test.ts — serializePromptHistory must never
// produce a file the loader refuses (HISTORY_FILE_MAX_BYTES; oversize
// reads as empty). Pre-fix: 200 entries at HISTORY_ENTRY_MAX_CHARS of
// multibyte text serialised to ~9.8 MB, so one add silently wiped all
// recall on next start and every later add rewrote over-cap.
import { describe, expect, test } from "bun:test";
import {
  serializePromptHistory,
  HISTORY_FILE_MAX_BYTES,
  HISTORY_ENTRY_MAX_CHARS,
  HISTORY_LIMIT,
} from "../src/tui/history.ts";

const bytes = (s: string) => Buffer.byteLength(s, "utf-8");

describe("tui history save cap", () => {
  test("normal list is byte-identical to the old pretty form", () => {
    const list = ["first", "second \"quoted\"", "line\nbreak", "漢字"];
    expect(serializePromptHistory(list)).toBe(JSON.stringify(list, null, 2) + "\n");
    expect(serializePromptHistory([])).toBe("[]\n");
  });

  test("200 max-size multibyte entries shed oldest, newest kept, fits cap", () => {
    const list = Array.from({ length: HISTORY_LIMIT }, (_, i) =>
      "漢".repeat(HISTORY_ENTRY_MAX_CHARS - 8) + String(i).padStart(8, "0"));
    // Pre-fix form crosses the cap by >2x.
    expect(bytes(JSON.stringify(list, null, 2) + "\n")).toBeGreaterThan(HISTORY_FILE_MAX_BYTES);
    const body = serializePromptHistory(list);
    expect(bytes(body)).toBeLessThanOrEqual(HISTORY_FILE_MAX_BYTES);
    const kept = JSON.parse(body) as string[];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(HISTORY_LIMIT);
    // Shed oldest only: kept is a suffix ending at the newest entry.
    expect(kept).toEqual(list.slice(list.length - kept.length));
    expect(kept[kept.length - 1]).toBe(list[list.length - 1]);
    // Maximal: one more (older) entry would cross the cap again.
    const withOlder = [list[list.length - kept.length - 1]!, ...kept];
    expect(bytes(JSON.stringify(withOlder, null, 2) + "\n")).toBeGreaterThan(HISTORY_FILE_MAX_BYTES);
  });

  test("escaped-quote entries count escaped bytes, not chars", () => {
    const list = Array.from({ length: HISTORY_LIMIT }, () => "\"".repeat(HISTORY_ENTRY_MAX_CHARS));
    expect(bytes(JSON.stringify(list, null, 2) + "\n")).toBeGreaterThan(HISTORY_FILE_MAX_BYTES);
    const body = serializePromptHistory(list);
    expect(bytes(body)).toBeLessThanOrEqual(HISTORY_FILE_MAX_BYTES);
    expect((JSON.parse(body) as string[]).length).toBeGreaterThan(0);
  });

  test("hostile direct input degrades, never throws or exceeds cap", () => {
    expect(serializePromptHistory(null as never)).toBe("[]\n");
    expect(serializePromptHistory([42, null, "ok"] as never)).toBe(
      JSON.stringify(["", "", "ok"], null, 2) + "\n");
    const huge = serializePromptHistory(["x".repeat(20 * 1024 * 1024)]);
    expect(bytes(huge)).toBeLessThanOrEqual(HISTORY_FILE_MAX_BYTES);
    expect((JSON.parse(huge) as string[]).length).toBe(1);
    // Over-limit input keeps only the newest HISTORY_LIMIT.
    const many = Array.from({ length: HISTORY_LIMIT + 50 }, (_, i) => `p${i}`);
    const kept = JSON.parse(serializePromptHistory(many)) as string[];
    expect(kept.length).toBe(HISTORY_LIMIT);
    expect(kept[0]).toBe("p50");
  });
});
