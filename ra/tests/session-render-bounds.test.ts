import { describe, expect, test } from "bun:test";
import {
  formatSessionSummaries,
  SESSION_RENDER_CWD_MAX_CHARS,
  SESSION_RENDER_ID_MAX_CHARS,
  SESSION_RENDER_ROWS_MAX,
  type SessionSummary,
} from "../src/server/session.ts";
import { BRAND } from "../src/brand.ts";

// W1-m residual (2026-12-21 2216Z): session-list render unbounded —
// id/cwd rendered whole (formatTable pads every row to the widest
// cell) and the /sessions command path unpaged. Proven live on
// 41a7309: 1M-char id + 10 rows = 12,000,472 chars; index-max
// 4,096-char id+cwd at 1,000-row page max = 4,142,242 chars;
// 20,000 normal unpaged rows = 1,160,060 chars. Offline only.

function mk(id: string, cwd: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id, cwd, created: 0, updated: 0, modelOverride: null, parentId: null,
    messageCount: 1, checkpointCount: 0, preview: "", ...over,
  };
}

describe("session render bounds", () => {
  test("normal list byte-identical to pre-bound format", () => {
    expect(formatSessionSummaries([mk("s1", "/tmp"), mk("s22", "/home/u")])).toBe(
      `${BRAND.proseName} sessions\n` +
      "  ID   MSGS    UPDATED              CWD\n" +
      "  s1   1 msgs  1970-01-01 00:00:00  /tmp\n" +
      "  s22  1 msgs  1970-01-01 00:00:00  /home/u",
    );
    expect(formatSessionSummaries([])).toBe(`${BRAND.proseName} sessions\n(no sessions)`);
  });

  test("hostile id/cwd bounded with truncation named, padding contained", () => {
    const rows = [mk("i".repeat(1_000_000), "/" + "c".repeat(100_000)),
      ...Array.from({ length: 10 }, (_, i) => mk(`s${i}`, "/tmp"))];
    const out = formatSessionSummaries(rows);
    expect(out).toContain(`[id truncated in session render: 1000000 chars exceeds the ${SESSION_RENDER_ID_MAX_CHARS}-char cap]`);
    expect(out).toContain(`[cwd truncated in session render: 100001 chars exceeds the ${SESSION_RENDER_CWD_MAX_CHARS}-char cap]`);
    expect(out.length).toBeLessThan(40_000);
  });

  test("index-max fields at page max stay bounded", () => {
    const rows = [mk("i".repeat(4096), "/" + "c".repeat(4095)),
      ...Array.from({ length: 999 }, (_, i) => mk(`s${i}`, "/tmp"))];
    const out = formatSessionSummaries(rows);
    expect(out.length).toBeLessThan(700_000);
    expect(out).not.toContain("more omitted");
  });

  test("unpaged row flood capped with omission named", () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => mk(`s${i}`, "/home/user/project"));
    const out = formatSessionSummaries(rows);
    expect(out).toContain(`Showing ${SESSION_RENDER_ROWS_MAX} of 20000 sessions (19000 more omitted in session render`);
    expect(out.length).toBeLessThan(80_000);
    expect(out.split("\n").length).toBeLessThan(SESSION_RENDER_ROWS_MAX + 5);
  });

  test("paged footer unchanged at/below row cap; hostile page advances by shown", () => {
    const page = { total: 5, offset: 0, limit: 2, truncated: true, command: "ra sessions" };
    const out = formatSessionSummaries([mk("a", "/tmp"), mk("b", "/tmp")], page);
    expect(out).toContain("Showing 1–2 of 5 sessions. Next page: ra sessions --limit 2 --offset 2");
    const flood = Array.from({ length: 5_000 }, (_, i) => mk(`s${i}`, "/tmp"));
    const out2 = formatSessionSummaries(flood, { total: 5000, offset: 0, limit: null, truncated: false, command: "ra sessions" });
    expect(out2).toContain(`Showing 1–${SESSION_RENDER_ROWS_MAX} of 5000 sessions. Next page: ra sessions --offset ${SESSION_RENDER_ROWS_MAX}`);
  });

  test("at-cap cells untouched; already-marked cells un-re-truncated", () => {
    const atCap = mk("i".repeat(SESSION_RENDER_ID_MAX_CHARS), "c".repeat(SESSION_RENDER_CWD_MAX_CHARS));
    expect(formatSessionSummaries([atCap])).not.toContain("truncated in session render");
    const marked = mk(
      `${"i".repeat(SESSION_RENDER_ID_MAX_CHARS)}… [id truncated in session render: 9999 chars exceeds the ${SESSION_RENDER_ID_MAX_CHARS}-char cap]`,
      "/tmp",
    );
    const out = formatSessionSummaries([marked]);
    expect(out.match(/truncated in session render/g)?.length).toBe(1);
    expect(out).toContain("9999 chars");
  });
});
