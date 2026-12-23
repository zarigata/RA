// Per-rule shadow history (P9 640): aggregate ~/.ra/hooks-audit.jsonl
// so the trust-ramp promote decision ("would this rule have blocked
// anything, across sessions?") uses history, not just the live tree.
// Bounded tail read + mtime/size cache: the audit file is append-only
// and can grow without limit, the Board must not. Reasons, annotations
// and session ids are never carried into the summary — counts, rule
// name (capped) and last-seen only, so nothing secret can leak here.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** PROVISIONAL tail bound: newest ~1 MiB of audit history is read. */
export const HOOK_AUDIT_TAIL_BYTES = 1_048_576;
export const HOOK_HISTORY_RULES_SHOWN = 25;
const RULE_NAME_CAP = 80;

export interface HookRuleHistory {
  rule: string;
  wouldBlock: number;
  wouldModify: number;
  blocked: number;
  /** ISO timestamp of the newest counted firing, "" when unknown. */
  lastSeen: string;
}

export interface HookAuditHistory {
  rules: HookRuleHistory[];
  /** Distinct rules with any counted firing (before the shown cap). */
  rulesTotal: number;
  shadowTotal: number;
  /** Records parsed from the tail window. */
  recordsRead: number;
  /** Lines skipped: malformed JSON or wrong shape. */
  skipped: number;
  /** True when the file was larger than the tail window. */
  truncated: boolean;
}

export function defaultHookAuditPath(home: string = homedir()): string {
  // W1-m: unreadable home falls back to the real home, never raw throw.
  return join(typeof home === "string" && home ? home : homedir(), ".ra", "hooks-audit.jsonl");
}

const COUNTED = new Set(["shadow-block", "shadow-modify", "block", "failed-closed"]);

/** Pure aggregation over audit JSONL text (hostile-input safe). */
export function aggregateHookAudit(text: string, truncated = false): HookAuditHistory {
  if (typeof text !== "string") text = "";
  truncated = truncated === true; // W1-m: exact-true only
  const byRule = new Map<string, HookRuleHistory>();
  let recordsRead = 0;
  let skipped = 0;
  let shadowTotal = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) { skipped++; continue; }
    const r = rec as Record<string, unknown>;
    if (typeof r.hook !== "string" || typeof r.action !== "string") { skipped++; continue; }
    recordsRead++;
    if (!COUNTED.has(r.action)) continue;
    const rule = r.hook.slice(0, RULE_NAME_CAP) || "(unnamed)";
    let row = byRule.get(rule);
    if (!row) {
      row = { rule, wouldBlock: 0, wouldModify: 0, blocked: 0, lastSeen: "" };
      byRule.set(rule, row);
    }
    if (r.action === "shadow-block") { row.wouldBlock++; shadowTotal++; }
    else if (r.action === "shadow-modify") { row.wouldModify++; shadowTotal++; }
    else row.blocked++;
    if (typeof r.at === "string" && r.at > row.lastSeen) row.lastSeen = r.at.slice(0, 32);
  }
  const all = [...byRule.values()].sort(
    (a, b) =>
      b.wouldBlock + b.wouldModify - (a.wouldBlock + a.wouldModify) ||
      b.blocked - a.blocked ||
      a.rule.localeCompare(b.rule),
  );
  return {
    rules: all.slice(0, HOOK_HISTORY_RULES_SHOWN),
    rulesTotal: all.length,
    shadowTotal,
    recordsRead,
    skipped,
    truncated,
  };
}

let cache: { path: string; mtimeMs: number; size: number; value: HookAuditHistory } | null = null;

/** Read + aggregate the audit tail; missing/unreadable file = empty history. */
export function loadHookAuditHistory(path: string = defaultHookAuditPath()): HookAuditHistory {
  if (typeof path !== "string" || !path) return aggregateHookAudit("");
  let size: number;
  let mtimeMs: number;
  try {
    const st = statSync(path);
    size = st.size;
    mtimeMs = st.mtimeMs;
  } catch {
    return aggregateHookAudit("");
  }
  if (cache && cache.path === path && cache.mtimeMs === mtimeMs && cache.size === size) {
    return cache.value;
  }
  let value: HookAuditHistory;
  try {
    const start = Math.max(0, size - HOOK_AUDIT_TAIL_BYTES);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const fd = openSync(path, "r");
    try {
      readSync(fd, buf, 0, len, start);
    } finally {
      closeSync(fd);
    }
    let text = buf.toString("utf8");
    // A tail window can start mid-line (or mid-codepoint): drop the
    // partial first line so it is never counted as malformed history.
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    value = aggregateHookAudit(text, start > 0);
  } catch {
    return aggregateHookAudit("");
  }
  cache = { path, mtimeMs, size, value };
  return value;
}
