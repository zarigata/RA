// Harness repair machinery (P4.2): turn messy model output into RA's
// permission-checked tool grammar, and apply edits in each profile's edit
// format. The smoke gate (smoke.ts) proves this machinery per profile
// offline; P4.4 wires it into the runner so every model runs under its
// tuned repair/edit strategy.

import { toolCallText, normalizeToolText } from "../../../anubis/src/tool-call.ts";
import type { EditFormat, HarnessProfile, RepairStrategy } from "./matrix.ts";

export const REPAIR_RANK: Record<RepairStrategy, number> = {
  strict: 0,
  lenient: 1,
  aggressive: 2,
};

const RA_VERBS = new Set([
  "READ", "WRITE", "EDIT", "MULTIEDIT", "BASH", "GLOB", "GREP", "WEBFETCH",
  "WEBSEARCH", "TODO", "TASK", "MCP", "SKILL", "REPOMAP", "TEST", "OUTPUT",
  "DONE", "OUTLINE", "DIAGNOSE",
]);

export interface RepairResult {
  ok: boolean;
  /** RA tool text when ok. */
  text?: string;
  /** Repairs applied, in order (for telemetry + smoke assertions). */
  repairs: string[];
  error?: string;
}

function rank(strategy: RepairStrategy): number {
  return REPAIR_RANK[strategy];
}

/** Extract the first balanced {...} span (string-aware). */
function extractBraces(s: string): string | null {
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i]!;
    if (escaped) { escaped = false; continue; }
    if (c === "\\") { escaped = true; continue; }
    if (c === '"') inString = !inString;
    if (inString) continue;
    if (c === "{") depth++;
    if (c === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

function fenceBody(s: string): string | null {
  const m = s.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  return m ? m[1]! : null;
}

function tryParseJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function jsonToToolText(obj: Record<string, unknown>): string | null {
  const name = String(obj.name ?? obj.tool ?? obj.function ?? "");
  if (!name) return null;
  let args: Record<string, unknown> = {};
  const rawArgs = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? {};
  if (typeof rawArgs === "string") {
    const parsed = tryParseJson(rawArgs);
    if (!parsed) return null;
    args = parsed;
  } else if (rawArgs && typeof rawArgs === "object") {
    args = rawArgs as Record<string, unknown>;
  }
  const text = toolCallText(name, args);
  return text.startsWith("UNSUPPORTED_TOOL") ? null : text;
}

/** Is this already valid RA tool text (first line starts with a known verb)? */
function asRaText(s: string, allowLowercase: boolean): string | null {
  const first = s.trimStart().split("\n", 1)[0] ?? "";
  const verb = first.split(/\s+/, 1)[0] ?? "";
  if (RA_VERBS.has(verb)) return s.trim();
  if (allowLowercase && RA_VERBS.has(verb.toUpperCase())) {
    const fixed = s.trim().replace(new RegExp(`^${verb}\\b`), verb.toUpperCase());
    return fixed;
  }
  return null;
}

/**
 * Repair raw model output into RA tool text under the profile's strategy.
 * strict: clean JSON / fenced JSON / XML invoke / RA text only.
 * lenient: + trailing commas, prose-wrapped fences, brace extraction.
 * aggressive: + single-quoted JSON, truncated JSON (close braces), lowercase RA verbs.
 */
export function repairToolCall(raw: string, profile: HarnessProfile): RepairResult {
  const repairs: string[] = [];
  const level = rank(profile.toolCall.repair);
  const input = raw ?? "";

  // XML invoke / <tool_call> wrapper are first-class encodings at every level.
  const normalized = normalizeToolText(input);
  if (normalized !== input) {
    const asText = asRaText(normalized, false);
    if (asText) return { ok: true, text: asText, repairs: [/<tool_call>/i.test(input) ? "tool-call-wrapper" : "xml-invoke"] };
  }

  const ra = asRaText(input, level >= 2);
  if (ra) {
    if (ra !== input.trim()) repairs.push("ra-verb-case");
    return { ok: true, text: ra, repairs };
  }

  const candidates: Array<{ text: string; repair: string }> = [];
  const trimmed = input.trim();
  candidates.push({ text: trimmed, repair: "json" });
  const fenced = fenceBody(input);
  if (fenced) candidates.push({ text: fenced.trim(), repair: "fence" });

  for (const c of candidates) {
    const obj = tryParseJson(c.text);
    if (obj) {
      const text = jsonToToolText(obj);
      if (text) return { ok: true, text, repairs: [...repairs, c.repair] };
    }
  }
  if (level === 0) return { ok: false, repairs, error: "strict: not clean JSON, XML invoke, or RA tool text" };

  // Lenient: trailing commas + brace extraction from prose.
  const lenientSources = [trimmed, fenced ?? ""].filter(Boolean);
  const extracted = extractBraces(input);
  if (extracted) lenientSources.push(extracted);
  for (const src of lenientSources) {
    const fixed = src.replace(/,\s*([}\]])/g, "$1");
    const obj = tryParseJson(fixed);
    if (obj) {
      const text = jsonToToolText(obj);
      if (text) {
        return {
          ok: true,
          text,
          repairs: [...repairs, fixed !== src ? "trailing-comma" : "brace-extract"],
        };
      }
    }
  }
  if (level === 1) return { ok: false, repairs, error: "lenient: no parseable tool call found" };

  // Aggressive: single-quoted JSON + truncated JSON.
  for (const src of lenientSources) {
    const squoted = src
      .replace(/'([^'\\]*)'/g, '"$1"')
      .replace(/,\s*([}\]])/g, "$1");
    let obj = tryParseJson(squoted);
    if (obj) {
      const text = jsonToToolText(obj);
      if (text) return { ok: true, text, repairs: [...repairs, "single-quotes"] };
    }
    // Truncated: close open braces/brackets (outside strings, approximately).
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (const c of squoted) {
      if (escaped) { escaped = false; continue; }
      if (c === "\\") { escaped = true; continue; }
      if (c === '"') inString = !inString;
      if (inString) continue;
      if (c === "{" || c === "[") depth++;
      if (c === "}" || c === "]") depth--;
    }
    if (depth > 0) {
      const closed = squoted + (inString ? '"' : "") + "}".repeat(depth);
      obj = tryParseJson(closed);
      if (obj) {
        const text = jsonToToolText(obj);
        if (text) return { ok: true, text, repairs: [...repairs, "close-truncated"] };
      }
    }
  }
  return { ok: false, repairs, error: "aggressive: no parseable tool call found" };
}

// ── Edit application ────────────────────────────────────────────────────────

export interface EditResult {
  ok: boolean;
  content?: string;
  error?: string;
}

function stripFence(s: string): string {
  const m = s.trim().match(/^```[^\n]*\n([\s\S]*?)```$/);
  return m ? m[1]! : s;
}

/** Detect an edit payload that belongs to a different format (corruption guard). */
export function looksLikeOtherFormat(editText: string, format: EditFormat): boolean {
  const s = editText.trim();
  const isDiff = /^@@ -\d+/m.test(s) || /^\+\+\+ /m.test(s);
  const isSearchReplace = s.includes("<<<<<<< OLD");
  if (format === "whole-file") return isDiff || isSearchReplace;
  if (format === "diff") return isSearchReplace;
  if (format === "search-replace") return isDiff && !isSearchReplace;
  return false;
}

export function applyEdit(content: string, editText: string, format: EditFormat): EditResult {
  if (looksLikeOtherFormat(editText, format)) {
    return { ok: false, error: `format mismatch: payload is not ${format}` };
  }
  if (format === "whole-file") {
    const next = stripFence(editText);
    if (!next.trim()) return { ok: false, error: "whole-file edit is empty" };
    return { ok: true, content: next.endsWith("\n") ? next : next + "\n" };
  }
  if (format === "search-replace") return applySearchReplace(content, editText);
  return applyDiff(content, editText);
}

function applySearchReplace(content: string, editText: string): EditResult {
  const blocks = [...editText.matchAll(/<<<<<<< OLD\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> NEW/g)];
  if (!blocks.length) return { ok: false, error: "no <<<<<<< OLD / >>>>>>> NEW block found" };
  let next = content;
  for (const b of blocks) {
    const oldText = b[1]!;
    const newText = b[2]!;
    const first = next.indexOf(oldText);
    if (first < 0) return { ok: false, error: "OLD block not found in file" };
    if (next.indexOf(oldText, first + 1) >= 0) {
      return { ok: false, error: "OLD block is ambiguous (matches more than once)" };
    }
    next = next.slice(0, first) + newText + next.slice(first + oldText.length);
  }
  return { ok: true, content: next };
}

/** Minimal unified-diff applier: hunks with context verification. */
function applyDiff(content: string, editText: string): EditResult {
  const lines = content.split("\n");
  const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  const hunks: Array<{ start: number; body: string[] }> = [];
  let m: RegExpExecArray | null;
  const starts: Array<{ index: number; start: number }> = [];
  while ((m = hunkRe.exec(editText)) !== null) starts.push({ index: m.index, start: Number(m[1]) });
  if (!starts.length) return { ok: false, error: "no @@ hunks found" };
  for (let i = 0; i < starts.length; i++) {
    const from = editText.indexOf("\n", starts[i]!.index) + 1;
    const to = i + 1 < starts.length ? starts[i + 1]!.index : editText.length;
    const body = editText.slice(from, to).split("\n").filter((l) => /^[ +-]/.test(l) || l === "");
    hunks.push({ start: starts[i]!.start, body });
  }

  let offset = 0;
  for (const hunk of hunks) {
    const expected: string[] = []; // context + removed, in order
    const produced: string[] = []; // context + added, in order
    for (const line of hunk.body) {
      if (line.startsWith(" ")) { expected.push(line.slice(1)); produced.push(line.slice(1)); }
      else if (line.startsWith("-")) expected.push(line.slice(1));
      else if (line.startsWith("+")) produced.push(line.slice(1));
    }
    if (!expected.length) return { ok: false, error: "hunk has no context/removed lines" };
    // Find the expected block near the hunk's stated position.
    const approx = Math.max(0, hunk.start - 1 + offset);
    let found = -1;
    for (let probe = Math.max(0, approx - 20); probe <= Math.min(lines.length - expected.length, approx + 20); probe++) {
      if (expected.every((l, i) => lines[probe + i] === l)) { found = probe; break; }
    }
    if (found < 0) return { ok: false, error: "hunk context does not match file" };
    lines.splice(found, expected.length, ...produced);
    offset += produced.length - expected.length;
  }
  return { ok: true, content: lines.join("\n") };
}
