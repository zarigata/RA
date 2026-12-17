// tests/price-table-freshness.test.ts — P6.4: MoA/derived cost
// figures are price-table derivations, so every surface that shows
// one also shows the table date + fresh/stale state. Hostile dates
// (missing/invalid/future) never read as fresh. Recorded/mocked
// only — no model, no paid API.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import {
  PRICE_TABLE_AS_OF,
  PRICE_TABLE_STALE_AFTER_DAYS,
  priceTableFreshness,
  formatReport,
  formatSessionUsage,
  buildReport,
} from "../../anubis/src/cost.ts";
import { AgentTreeStore, buildBand, buildBoardState, renderBoard } from "../src/server/web.ts";
import { BoardWorkflowManager } from "../src/server/board-workflow.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

const DAY = 86_400_000;
const AS_OF_MS = Date.parse(`${PRICE_TABLE_AS_OF}T00:00:00Z`);

describe("priceTableFreshness", () => {
  test("table carries a sourced as-of date and a threshold", () => {
    expect(PRICE_TABLE_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isFinite(AS_OF_MS)).toBe(true);
    expect(PRICE_TABLE_STALE_AFTER_DAYS).toBe(30);
  });

  test("fresh on the as-of day and at the threshold boundary", () => {
    const day0 = priceTableFreshness(AS_OF_MS);
    expect(day0).toMatchObject({ asOf: PRICE_TABLE_AS_OF, ageDays: 0, state: "fresh", stale: false });
    expect(day0.label).toContain(PRICE_TABLE_AS_OF);
    expect(day0.label).toContain("fresh");
    const boundary = priceTableFreshness(AS_OF_MS + PRICE_TABLE_STALE_AFTER_DAYS * DAY);
    expect(boundary.ageDays).toBe(PRICE_TABLE_STALE_AFTER_DAYS);
    expect(boundary.state).toBe("fresh");
    expect(boundary.stale).toBe(false);
  });

  test("stale one day past the threshold, age + threshold named", () => {
    const f = priceTableFreshness(AS_OF_MS + (PRICE_TABLE_STALE_AFTER_DAYS + 1) * DAY);
    expect(f.state).toBe("stale");
    expect(f.stale).toBe(true);
    expect(f.label).toContain("stale");
    expect(f.label).toContain(`${PRICE_TABLE_STALE_AFTER_DAYS + 1}d old`);
    expect(f.label).toContain(`>${PRICE_TABLE_STALE_AFTER_DAYS}d`);
    // Starter words: plain date, no ISO, honest rough-guide warning.
    expect(f.plainLabel).not.toContain(PRICE_TABLE_AS_OF);
    expect(f.plainLabel).toContain("rough guide");
    expect(f.plainLabel).toMatch(/\d{1,2} [A-Z][a-z]+ \d{4}/);
  });

  test("future date is named, never fresh", () => {
    const f = priceTableFreshness(AS_OF_MS - DAY);
    expect(f.state).toBe("future");
    expect(f.stale).toBe(true);
    expect(f.ageDays).toBe(-1);
    expect(f.label).toContain("future");
    expect(f.plainLabel).toContain("rough guide");
  });

  test("missing/invalid/impossible dates are unknown, never fresh, never throw", () => {
    // (undefined = "use the table's own date" by design, not missing.)
    for (const bad of [null, "", "yesterday", "2026-02-30", "2026-13-01", "10/11/2026", 42, {}, [], "2026-11-10T99:99"]) {
      const f = priceTableFreshness(AS_OF_MS, bad as never);
      expect(f.state).toBe("unknown");
      expect(f.stale).toBe(true);
      expect(f.asOf).toBeNull();
      expect(f.ageDays).toBeNull();
      expect(f.label).toContain("unknown");
    }
    // Invalid clock and threshold fall back honestly too.
    expect(priceTableFreshness(Number.NaN).state).toBe("unknown");
    expect(priceTableFreshness(AS_OF_MS + 31 * DAY, PRICE_TABLE_AS_OF, Number.NaN).staleAfterDays)
      .toBe(PRICE_TABLE_STALE_AFTER_DAYS);
    expect(priceTableFreshness(AS_OF_MS + 31 * DAY, PRICE_TABLE_AS_OF, -5).staleAfterDays)
      .toBe(PRICE_TABLE_STALE_AFTER_DAYS);
  });

  test("huge age stays stale with the real age", () => {
    const f = priceTableFreshness(AS_OF_MS + 3650 * DAY);
    expect(f.state).toBe("stale");
    expect(f.ageDays).toBe(3650);
  });
});

describe("CLI cost surfaces carry the label", () => {
  const staleNow = AS_OF_MS + 40 * DAY;
  test("formatReport appends date + stale state; empty stays bare", () => {
    const reports = buildReport({
      "anthropic/claude-sonnet-4-5": { model: "anthropic/claude-sonnet-4-5", inputTokens: 1_000_000, outputTokens: 0 },
    });
    const text = formatReport(reports, staleNow);
    expect(text).toContain(`price table ${PRICE_TABLE_AS_OF}`);
    expect(text).toContain("stale (40d old");
    expect(text).toContain("provider bill is the source of truth");
    expect(formatReport([], staleNow)).toBe("No usage recorded.");
  });

  test("formatSessionUsage appends the same label; empty stays bare", () => {
    const text = formatSessionUsage(
      [{ session: "s1", model: "anthropic/claude-sonnet-4-5", inputTokens: 10, outputTokens: 5, cost: 0.01 }],
      staleNow,
    );
    expect(text).toContain(`price table ${PRICE_TABLE_AS_OF}`);
    expect(text).toContain("stale");
    expect(formatSessionUsage([], staleNow)).toBe("No usage recorded.");
  });
});

describe("Board shows table date + stale state", () => {
  const staleNow = AS_OF_MS + 40 * DAY;

  test("Band state + server render + client re-render carry the label", () => {
    const store = new AgentTreeStore();
    store.upsert({ id: "task-1", role: "builder", task: "ship it", status: "done", tokensIn: 1000, tokensOut: 500, costUsd: 0.25 });
    const band = buildBand(store.tree(), staleNow, []);
    expect(band.priceTable).toMatchObject({ asOf: PRICE_TABLE_AS_OF, ageDays: 40, state: "stale", stale: true });
    const state = buildBoardState(store, staleNow, tmpTracker.dir("ra-price-fresh-"));
    state.band = band;
    const html = renderBoard(state);
    // Advanced Band sub-line (server paint) names date + stale age
    // compactly (full label with threshold rides providers/CLI).
    expect(html).toContain(`prices ${PRICE_TABLE_AS_OF} · stale 40d`);
    expect(band.priceTable.label).toContain("stale (40d old, >30d)");
    // Client SSE re-render reads the same field (no stale-label loss).
    expect(html).toContain("band.priceTable.shortLabel");
    // Starter latest-result cost line carries the plain-words date.
    expect(html).toContain("Cost so far for this piece of work");
    expect(html).toContain(band.priceTable.plainLabel);
    expect(band.priceTable.plainLabel).not.toContain(PRICE_TABLE_AS_OF);
  });

  test("fresh table renders fresh, not stale", () => {
    const band = buildBand([], AS_OF_MS + 2 * DAY, []);
    expect(band.priceTable.state).toBe("fresh");
    expect(band.priceTable.label).toContain("fresh (2d old)");
  });
});

describe("workflow cost label carries the label (both modes)", () => {
  const def: WorkflowDef = {
    name: "review-thing",
    description: "Review a change",
    budgetTokens: 100_000,
    steps: [{ kind: "agent", id: "look", title: "look", role: "scout", prompt: "Look", budgetTokens: 5_000 }],
  };

  test("live run: advanced exact date+stale, starter plain date; idle: nulls", async () => {
    const staleNow = AS_OF_MS + 40 * DAY;
    const m = new BoardWorkflowManager({
      cwd: "/tmp",
      now: () => staleNow,
      loadWorkflows: async () => ({ workflows: [{ def, file: "/tmp/review-thing.ts" }], failures: [] }),
      executor: async () => ({
        recordId: "wf-1", status: "completed", result: "done",
        stepsDone: 1, stepsTotal: 1, tokensIn: 100, tokensOut: 50, costUsd: 0.5,
      }),
    });
    expect(m.snapshot().costLabel).toBeNull();
    expect(m.snapshot().plainCostLabel).toBeNull();
    const preview = await m.preview("review-thing", {}, "live");
    if (!preview.ok) throw new Error("preview failed");
    const launched = await m.launch(preview.token);
    expect(launched.ok).toBe(true);
    const deadline = Date.now() + 2000;
    while (m.snapshot().status !== "done") {
      if (Date.now() > deadline) throw new Error("workflow never finished");
      await new Promise((r) => setTimeout(r, 5));
    }
    const snap = m.snapshot();
    expect(snap.costLabel).toContain(`price table ${PRICE_TABLE_AS_OF}`);
    expect(snap.costLabel).toContain("stale (40d old");
    expect(snap.plainCostLabel).toContain("rough guide");
    expect(snap.plainCostLabel).not.toContain(PRICE_TABLE_AS_OF);
    expect(snap.plainCostLabel).not.toMatch(/\b(tokens?|providers?|harness|daemon)\b/i);
  });
});
