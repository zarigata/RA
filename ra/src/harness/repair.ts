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

/** PROVISIONAL entry caps (W1-m delegate beyond smoke, 2026-12-25):
 * repair/edit inputs align with the provider body cap (16 MiB,
 * anubis tool-call args) — over-cap is a named refusal, never a
 * truncated tool call that could execute the wrong thing. Arg/block
 * counts bound the per-item scans a hostile reply can force. */
export const REPAIR_INPUT_MAX_CHARS = 16_777_216;
export const REPAIR_ARGS_MAX = 64;
export const EDIT_CONTENT_MAX_CHARS = 16_777_216;
export const EDIT_BLOCKS_MAX = 1_000;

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

// ── Family dialects (W3, 2026-12-08) ────────────────────────────────────────
//
// Native tool-call encodings families emit when the gateway does not
// translate them into OpenAI function calls. Encodings with an
// unambiguous envelope (Kimi tokens, DeepSeek tool-sep, Mistral
// [TOOL_CALLS], Nemotron <TOOLCALL>, Qwen/Hermes <function=…>) are
// first-class at every repair level, like XML invoke and the GLM/Qwen
// <tool_call> wrapper. Leakage shapes (thinking tags, Harmony channel
// tokens, pythonic calls) need lenient+; unclosed thinking tags and
// JS-object JSON drift need aggressive. Every dialect is named for
// telemetry, and an unresolvable dialect body falls through to the
// core repair unchanged — visible to the agent, never executed.

function argsObjectToToolText(name: string, argsText: string): string | null {
  const obj = tryParseJson(argsText.trim());
  if (obj) {
    const text = toolCallText(name, obj);
    return text.startsWith("UNSUPPORTED_TOOL") ? null : text;
  }
  // Args may arrive as a bare JSON string body for single-arg tools.
  const text = toolCallText(name, { arguments: argsText });
  return text.startsWith("UNSUPPORTED_TOOL") ? null : text;
}

function normalizeDialects(input: string, level: number): { text: string; repairs: string[] } {
  let text = input;
  const repairs: string[] = [];

  // Harmony channel tokens (gpt-oss): drop analysis-channel content,
  // keep the final channel, strip the control tokens themselves.
  if (level >= 1 && /<\|(?:channel|message|start|end)\|>/.test(text)) {
    const stripped = text
      .replace(/<\|start\|>assistant<\|channel\|>analysis<\|message\|>[\s\S]*?(?:<\|end\|>|$)/g, "\n")
      .replace(/<\|channel\|>analysis<\|message\|>[\s\S]*?(?=<\|end\|>|<\|start\|>|$)/g, "\n")
      .replace(/<\|start\|>(?:assistant|user|system)/g, "\n")
      .replace(/<\|channel\|>(?:final|commentary)<\|message\|>/g, "\n")
      .replace(/<\|[^|]*\|>/g, "")
      .replace(/^(?:analysis|final|commentary)\s*/gm, "")
      .trim();
    if (stripped && stripped !== text.trim()) {
      text = stripped;
      repairs.push("harmony-strip");
    }
  }

  // Thinking-tag leakage (Qwen/DeepSeek/Kimi thinking lanes): the
  // reasoning block is never the tool call; what follows it is.
  if (level >= 1 && /<(think|thinking|reasoning)>/i.test(text)) {
    const closed = text.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, "").trim();
    if (closed !== text.trim()) {
      text = closed;
      repairs.push("thinking-strip");
    } else if (level >= 2) {
      // Unclosed: cut from the tag to the first tool-shaped line.
      const open = text.search(/<(think|thinking|reasoning)>/i);
      const rest = text.slice(open);
      const toolAt = rest.search(/\n\s*(?:READ|WRITE|EDIT|MULTIEDIT|BASH|GLOB|GREP|WEBFETCH|DONE|OUTLINE|DIAGNOSE|\{|<tool_call)/);
      if (toolAt >= 0) {
        text = (text.slice(0, open) + rest.slice(toolAt)).trim();
        repairs.push("thinking-strip-unclosed");
      }
    }
  }

  // Kimi (Moonshot) native tokens:
  // <|tool_call_begin|>functions.read:0<|tool_call_argument_begin|>{…}<|tool_call_end|>
  const kimi = text.match(/<\|tool_call_begin\|>\s*(?:functions\.)?([A-Za-z0-9_-]+)(?::\d+)?\s*<\|tool_call_argument_begin\|>([\s\S]*?)<\|tool_call_end\|>/);
  if (kimi) {
    const ra = argsObjectToToolText(kimi[1]!, kimi[2]!);
    if (ra) return { text: ra, repairs: [...repairs, "kimi-toolcall"] };
  }

  // DeepSeek native: <｜tool▁call▁begin｜>function<｜tool▁sep｜>name
  // followed by fenced or bare JSON args, <｜tool▁call▁end｜>.
  const sepAt = text.indexOf("tool▁sep｜>");
  if (sepAt >= 0) {
    const after = text.slice(sepAt + "tool▁sep｜>".length);
    const name = after.match(/^\s*([A-Za-z0-9_-]+)/)?.[1];
    const braces = extractBraces(after);
    if (name && braces) {
      const ra = argsObjectToToolText(name, braces);
      if (ra) return { text: ra, repairs: [...repairs, "deepseek-toolsep"] };
    }
  }

  // Mistral native: [TOOL_CALLS] [{"name":…,"arguments":{…}}]
  const mistral = text.match(/\[TOOL_CALLS\]\s*(\[[\s\S]*\])/);
  if (mistral) {
    try {
      const arr = JSON.parse(mistral[1]!) as unknown;
      if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
        const ra = jsonToToolText(arr[0] as Record<string, unknown>);
        if (ra) return { text: ra, repairs: [...repairs, "mistral-toolcalls"] };
      }
    } catch { /* fall through */ }
  }

  // Nemotron native: <TOOLCALL>{…}</TOOLCALL> (object or array body).
  const nemotron = text.match(/<TOOLCALL>([\s\S]*?)<\/TOOLCALL>/i);
  if (nemotron) {
    const inner = nemotron[1]!.trim();
    const obj = tryParseJson(inner);
    if (obj) {
      const ra = jsonToToolText(obj);
      if (ra) return { text: ra, repairs: [...repairs, "toolcall-upper"] };
    } else if (inner.startsWith("[")) {
      try {
        const arr = JSON.parse(inner) as unknown;
        if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
          const ra = jsonToToolText(arr[0] as Record<string, unknown>);
          if (ra) return { text: ra, repairs: [...repairs, "toolcall-upper"] };
        }
      } catch { /* fall through */ }
    }
  }

  // Qwen/Hermes function-tag: <function=read><parameter=path>x</parameter></function>
  const fnTag = text.match(/<function=([A-Za-z0-9_-]+)>([\s\S]*?)<\/function>/i);
  if (fnTag) {
    const args: Record<string, string> = {};
    let paramCount = 0;
    for (const p of fnTag[2]!.matchAll(/<parameter=([A-Za-z0-9_-]+)>([\s\S]*?)<\/parameter>/gi)) {
      if (++paramCount > REPAIR_ARGS_MAX) break;
      args[p[1]!] = p[2]!;
    }
    if (paramCount > REPAIR_ARGS_MAX) return { text, repairs };
    if (Object.keys(args).length) {
      const ra = toolCallText(fnTag[1]!, args);
      if (!ra.startsWith("UNSUPPORTED_TOOL")) return { text: ra, repairs: [...repairs, "function-tag"] };
    }
  }

  // TOOL: header dialect (NVIDIA wave 2026-12-11, nemotron pro-py-parser
  // 0/3 + generic 1/3): a `TOOL: READ` line followed by a bare JSON args
  // object. The envelope is unambiguous, so it is first-class at every
  // repair level like the other native encodings.
  const toolHeader = text.match(/^\s*TOOL:\s*([A-Za-z][A-Za-z0-9_-]*)\s*\n([\s\S]*)$/i);
  if (toolHeader) {
    const braces = extractBraces(toolHeader[2]!);
    if (braces) {
      const ra = argsObjectToToolText(toolHeader[1]!, braces);
      if (ra) return { text: ra, repairs: [...repairs, "tool-header"] };
    }
  }

  // Markdown-bold verb header (NVIDIA wave 2026-12-10, qwen4 generic
  // edit-format-rejects): `**READ** path` or `**BASH**` + fenced command.
  // A leakage shape (markdown dressing on an RA verb), so lenient+.
  if (level >= 1) {
    const bold = text.trim().match(/^\*\*([A-Za-z]+)\*\*(?:\s*\n([\s\S]*)|[ \t]+(\S[\s\S]*))?$/);
    if (bold && RA_VERBS.has(bold[1]!.toUpperCase())) {
      const verb = bold[1]!.toUpperCase();
      const body = (bold[2] ?? "").trim();
      const inline = (bold[3] ?? "").trim();
      const fenced = body ? fenceBody(body) : null;
      const payload = (fenced ?? (body || inline)).trim();
      const argKey = verb === "BASH" ? "command" : verb === "READ" || verb === "OUTLINE" || verb === "DIAGNOSE" ? "path" : verb === "GLOB" || verb === "GREP" ? "pattern" : verb === "WEBFETCH" ? "url" : null;
      if (argKey && payload) {
        const ra = toolCallText(verb, { [argKey]: verb === "BASH" ? payload : payload.split(/\s+/)[0]! });
        if (!ra.startsWith("UNSUPPORTED_TOOL")) return { text: ra, repairs: [...repairs, "bold-verb-header"] };
      }
    }
  }

  // Pythonic calls (Llama family): read(path="src/a.ts") as the whole reply.
  if (level >= 1) {
    const py = text.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\(([\s\S]*)\)$/);
    if (py) {
      const args: Record<string, unknown> = {};
      let ok = true;
      const body = py[2]!.trim();
      if (body) {
        // Linear quote-aware comma split. The old lookahead split
        // was quadratic: read(a,a,a,… at 400k chars hung >30 s.
        const parts: string[] = [];
        let cur = "", quote = "";
        for (let i = 0; i < body.length; i++) {
          const c = body[i]!;
          if (quote) { cur += c; if (c === quote && body[i - 1] !== "\\") quote = ""; continue; }
          if (c === '"' || c === "'") { quote = c; cur += c; continue; }
          if (c === ",") { parts.push(cur); cur = ""; if (parts.length > REPAIR_ARGS_MAX) break; continue; }
          cur += c;
        }
        if (parts.length <= REPAIR_ARGS_MAX) parts.push(cur);
        if (parts.length > REPAIR_ARGS_MAX) ok = false;
        for (const part of ok ? parts : []) {
          const kv = part.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/s);
          if (!kv) { ok = false; break; }
          const rawVal = kv[2]!.trim();
          const str = rawVal.match(/^(?:"([\s\S]*)"|'([\s\S]*)')$/);
          if (str) args[kv[1]!] = str[1] ?? str[2] ?? "";
          else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) args[kv[1]!] = Number(rawVal);
          else if (rawVal === "true" || rawVal === "True") args[kv[1]!] = true;
          else if (rawVal === "false" || rawVal === "False") args[kv[1]!] = false;
          else if (rawVal === "null" || rawVal === "None") args[kv[1]!] = null;
          else { ok = false; break; }
        }
      }
      if (ok) {
        const ra = toolCallText(py[1]!, args);
        if (!ra.startsWith("UNSUPPORTED_TOOL")) return { text: ra, repairs: [...repairs, "pythonic-call"] };
      }
    }
  }

  return { text, repairs };
}

/**
 * Repair raw model output into RA tool text under the profile's strategy.
 * strict: clean JSON / fenced JSON / XML invoke / RA text / native family
 * encodings (Kimi, DeepSeek, Mistral, Nemotron, Qwen function-tag).
 * lenient: + trailing commas, prose-wrapped fences, brace extraction,
 * thinking-tag and Harmony stripping, pythonic calls.
 * aggressive: + single-quoted JSON, JS-object JSON drift, truncated JSON
 * (close braces), lowercase RA verbs, unclosed thinking tags.
 */
export function repairToolCall(raw: string, profile: HarnessProfile): RepairResult {
  if (typeof raw !== "string") {
    return { ok: false, repairs: [], error: "repair: model reply is not text — refusing" };
  }
  if (raw.length > REPAIR_INPUT_MAX_CHARS) {
    return { ok: false, repairs: [], error: `repair: model reply is ${raw.length} chars, over the ${REPAIR_INPUT_MAX_CHARS}-char cap — refusing, never truncating a tool call` };
  }
  const strategy = (profile as HarnessProfile | null)?.toolCall?.repair;
  if (strategy !== "strict" && strategy !== "lenient" && strategy !== "aggressive") {
    // Fail closed: an unknown strategy used to fall through to the
    // aggressive transforms (level undefined fails every === check).
    return { ok: false, repairs: [], error: "repair: unknown repair strategy on profile — refusing (fail closed, never aggressive by default)" };
  }
  const level = rank(strategy);
  const input = raw;
  const dialect = normalizeDialects(input, level);
  if (dialect.repairs.length) {
    const inner = repairCore(dialect.text, profile, level);
    return { ...inner, repairs: [...dialect.repairs, ...inner.repairs] };
  }
  return repairCore(input, profile, level);
}

function repairCore(input: string, profile: HarnessProfile, level: number): RepairResult {
  const repairs: string[] = [];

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
    // JS/Python object drift (W3): unquoted keys + True/False/None.
    const jsObject = squoted
      .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
      .replace(/:\s*True\b/g, ": true")
      .replace(/:\s*False\b/g, ": false")
      .replace(/:\s*None\b/g, ": null");
    if (jsObject !== squoted) {
      obj = tryParseJson(jsObject);
      if (obj) {
        const text = jsonToToolText(obj);
        if (text) return { ok: true, text, repairs: [...repairs, "js-object"] };
      }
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
  if (typeof editText !== "string") return true;
  if (format !== "whole-file" && format !== "diff" && format !== "search-replace") return true;
  const s = editText.trim();
  const isDiff = /^@@ -\d+/m.test(s) || /^\+\+\+ /m.test(s);
  const isSearchReplace = s.includes("<<<<<<< OLD");
  if (format === "whole-file") return isDiff || isSearchReplace;
  if (format === "diff") return isSearchReplace;
  if (format === "search-replace") return isDiff && !isSearchReplace;
  return false;
}

export function applyEdit(content: string, editText: string, format: EditFormat): EditResult {
  if (typeof content !== "string" || typeof editText !== "string") {
    return { ok: false, error: "edit: content and payload must be text — refusing" };
  }
  if (format !== "whole-file" && format !== "diff" && format !== "search-replace") {
    // Unknown format used to fall through to the diff applier.
    return { ok: false, error: "edit: unknown edit format — refusing (fail closed, never diff by default)" };
  }
  if (content.length > EDIT_CONTENT_MAX_CHARS || editText.length > EDIT_CONTENT_MAX_CHARS) {
    return { ok: false, error: `edit: content/payload over the ${EDIT_CONTENT_MAX_CHARS}-char cap — refusing, file left untouched` };
  }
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
  if (blocks.length > EDIT_BLOCKS_MAX) return { ok: false, error: `edit: ${blocks.length} search-replace blocks exceeds the ${EDIT_BLOCKS_MAX}-block cap — refusing, file left untouched` };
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
  if (starts.length > EDIT_BLOCKS_MAX) return { ok: false, error: `edit: ${starts.length} diff hunks exceeds the ${EDIT_BLOCKS_MAX}-hunk cap — refusing, file left untouched` };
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
