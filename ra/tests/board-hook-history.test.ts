// P9 640: per-rule shadow history from the hook audit JSONL.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aggregateHookAudit,
  loadHookAuditHistory,
  HOOK_AUDIT_TAIL_BYTES,
  HOOK_HISTORY_RULES_SHOWN,
} from "../src/hooks/audit-history.ts";
import { BOARD_CSS, renderHookHistory } from "../src/server/web.ts";

const rec = (hook: string, action: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ at: "2026-12-16T10:00:00.000Z", sessionId: "s-secret", hook, action, reason: "SECRET-REASON", ...extra });

describe("aggregateHookAudit", () => {
  test("empty / blank text is an empty history", () => {
    const h = aggregateHookAudit("\n\n  \n");
    expect(h).toMatchObject({ rules: [], rulesTotal: 0, shadowTotal: 0, recordsRead: 0, skipped: 0 });
  });

  test("counts per rule, sorts shadow-heaviest first, tracks last seen", () => {
    const h = aggregateHookAudit([
      rec("alpha", "shadow-block"),
      rec("alpha", "shadow-block", { at: "2026-12-16T12:00:00.000Z" }),
      rec("alpha", "shadow-modify"),
      rec("alpha", "block"),
      rec("beta", "shadow-block"),
      rec("beta", "allow"),
      rec("beta", "annotate"),
    ].join("\n"));
    expect(h.shadowTotal).toBe(4);
    expect(h.recordsRead).toBe(7);
    expect(h.rules[0]).toMatchObject({ rule: "alpha", wouldBlock: 2, wouldModify: 1, blocked: 1, lastSeen: "2026-12-16T12:00:00.000Z" });
    expect(h.rules[1]).toMatchObject({ rule: "beta", wouldBlock: 1, blocked: 0 });
  });

  test("failed-closed counts as blocked; unknown actions read but uncounted", () => {
    const h = aggregateHookAudit([rec("a", "failed-closed"), rec("a", "weird-action"), rec("a", "shadow-blocked")].join("\n"));
    expect(h.recordsRead).toBe(3);
    expect(h.shadowTotal).toBe(0);
    expect(h.rules[0]).toMatchObject({ blocked: 1, wouldBlock: 0 });
  });

  test("malformed and wrong-shape lines are skipped and counted, never fatal", () => {
    const h = aggregateHookAudit([
      "not json", "[1,2]", "42", "null", '{"hook":7,"action":"shadow-block"}',
      '{"hook":"x"}', rec("ok", "shadow-block"),
    ].join("\n"));
    expect(h.skipped).toBe(6);
    expect(h.recordsRead).toBe(1);
    expect(h.shadowTotal).toBe(1);
  });

  test("hostile rule names are capped; reasons/session ids never enter the summary", () => {
    const h = aggregateHookAudit(rec("<script>alert(1)</script>" + "x".repeat(500), "shadow-block"));
    expect(h.rules[0]!.rule.length).toBe(80);
    const json = JSON.stringify(h);
    expect(json).not.toContain("SECRET-REASON");
    expect(json).not.toContain("s-secret");
  });

  test("rule list is capped with an honest total", () => {
    const lines = Array.from({ length: HOOK_HISTORY_RULES_SHOWN + 10 }, (_, i) => rec(`rule-${i}`, "shadow-block"));
    const h = aggregateHookAudit(lines.join("\n"));
    expect(h.rules.length).toBe(HOOK_HISTORY_RULES_SHOWN);
    expect(h.rulesTotal).toBe(HOOK_HISTORY_RULES_SHOWN + 10);
    expect(h.shadowTotal).toBe(HOOK_HISTORY_RULES_SHOWN + 10);
  });
});

describe("loadHookAuditHistory", () => {
  test("missing file is empty history, not an error", () => {
    const h = loadHookAuditHistory(join(tmpdir(), "ra-no-such-audit-640.jsonl"));
    expect(h.shadowTotal).toBe(0);
    expect(h.recordsRead).toBe(0);
  });

  test("reads a real file; append invalidates the cache", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-hookhist-"));
    const path = join(dir, "hooks-audit.jsonl");
    try {
      writeFileSync(path, rec("alpha", "shadow-block") + "\n");
      expect(loadHookAuditHistory(path).shadowTotal).toBe(1);
      appendFileSync(path, rec("alpha", "shadow-block") + "\n");
      expect(loadHookAuditHistory(path).shadowTotal).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("huge file: bounded tail, partial first line dropped, truncated flagged", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-hookhist-big-"));
    const path = join(dir, "hooks-audit.jsonl");
    const filler = rec("filler", "allow") + "\n";
    const reps = Math.ceil((HOOK_AUDIT_TAIL_BYTES + 100_000) / filler.length);
    try {
      writeFileSync(path, filler.repeat(reps) + rec("tail-rule", "shadow-block") + "\n");
      const h = loadHookAuditHistory(path);
      expect(h.truncated).toBe(true);
      expect(h.shadowTotal).toBe(1);
      expect(h.rules[0]!.rule).toBe("tail-rule");
      expect(h.skipped).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("renderHookHistory", () => {
  test("absent when no shadow history (null / empty / enforce-only)", () => {
    expect(renderHookHistory(null)).toBe("");
    expect(renderHookHistory(undefined)).toBe("");
    expect(renderHookHistory(aggregateHookAudit(""))).toBe("");
    expect(renderHookHistory(aggregateHookAudit(rec("a", "block")))).toBe("");
  });

  test("renders exact counts, escaped names, no reason leak, honest scope", () => {
    const h = aggregateHookAudit([
      rec("<b>alpha</b>", "shadow-block"), rec("<b>alpha</b>", "shadow-modify"),
      rec("<b>alpha</b>", "block"), "garbage",
    ].join("\n"), true);
    const html = renderHookHistory(h);
    expect(html).toContain("Shadow rules — history");
    expect(html).toContain("&lt;b&gt;alpha&lt;/b&gt;");
    expect(html).not.toContain("<b>alpha</b>");
    expect(html).not.toContain("SECRET-REASON");
    expect(html).toContain("2 shadow verdict(s) across 3 audit record(s)");
    expect(html).toContain("newest audit window only");
    expect(html).toContain("1 malformed line(s) skipped");
    expect(html).toContain('mode: "enforce"');
    expect(html).toContain("2026-12-16 10:00");
  });

  test("narrow: stacked-card CSS scoped to the section, data-labels present", () => {
    expect(BOARD_CSS).toContain("#hook-history-section tbody tr{display:block");
    expect(BOARD_CSS).toContain("#hook-history-section td::before{content:attr(data-label)");
    const html = renderHookHistory(aggregateHookAudit(rec("a", "shadow-block")));
    for (const label of ["Rule", "Would-block", "Would-modify", "Blocked (enforce)", "Last seen"])
      expect(html).toContain(`data-label="${label}"`);
  });
});
