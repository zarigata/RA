// server/foreign-session.ts — cross-harness session import
// (ROADMAP line 500, 2026-12-05 meta-watch).
//
// `ra session import` reads a foreign harness's session transcript
// (Claude Code JSONL, Codex rollout JSONL) into an RA session.
// Read-only by construction: this module only parses text it is
// handed — it never opens, writes, or moves the source file, so the
// original transcript is untouched. Field mapping is named and
// explicit (MAPPED below); every field/block/line type we do not map
// is dropped BY NAME in the import report, never silently swallowed
// and never guessed at. Secrets are redacted from imported content
// before it lands in an RA session (P7: secrets stripped).

import { redact } from "../../../anubis/src/redact.ts";
import type { Message, Session } from "./session.ts";

export type ForeignSource = "claude-code" | "codex";

export interface ForeignImportReport {
  source: ForeignSource;
  /** Foreign field names that were mapped into the RA session. */
  mappedFields: string[];
  /** Foreign field/block/line-type names dropped, sorted, unique. */
  droppedFields: string[];
  /** Lines that were not parseable JSON objects. */
  droppedLines: number;
  /** Messages dropped by the session-size cap (oldest first). */
  truncatedMessages: number;
  messages: number;
}

export interface ForeignImport {
  session: Session;
  report: ForeignImportReport;
}

/** RA sessions keep at most this many messages (appendMessage cap). */
const MAX_MESSAGES = 200;
/** Per-message content cap; longer content is truncated by name. */
const MAX_CONTENT_CHARS = 100_000;
/** Report lists stay readable even for hostile transcripts. */
const MAX_REPORT_NAMES = 64;

/** W1-m residual (2026-12-21): parser-internal bounds, PROVISIONAL.
 * The CLI caller caps the file at 32 MiB, but inside the parser a
 * 1.75 MB transcript nesting tool_result blocks 50k deep threw
 * RangeError out of parseForeignSession (fail-closed broken), huge
 * cwd/model strings were retained verbatim into the saved session,
 * dropped-field names could be megabytes, and every message was
 * built+redacted before the 200-message cap sliced. Caps below;
 * refusals/truncations are always named in the report. */
export const FOREIGN_MAX_BLOCK_DEPTH = 16;
export const FOREIGN_MAX_BLOCKS_PER_MESSAGE = 1024;
export const FOREIGN_MAX_REPORT_NAME_CHARS = 128;
export const FOREIGN_MAX_SWEEP_KEYS = 1024;
export const FOREIGN_MAX_CWD_CHARS = 4096;
export const FOREIGN_MAX_MODEL_CHARS = 256;
export const FOREIGN_MAX_TOOL_NAME_CHARS = 128;

/** String value within cap, else "" (caller names the refusal). */
function cappedString(v: unknown, max: number): string {
  return typeof v === "string" && v.length <= max ? v : "";
}

/** Join block parts without materialising past the content cap. */
function joinBounded(parts: string[], report: Report): string {
  const kept: string[] = [];
  let total = 0;
  for (const part of parts) {
    if (!part) continue;
    if (total + part.length > MAX_CONTENT_CHARS) {
      kept.push(part.slice(0, Math.max(0, MAX_CONTENT_CHARS - total)));
      report.drop("content(over-cap-truncated)");
      break;
    }
    kept.push(part);
    total += part.length + 1;
  }
  return kept.join("\n");
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseLines(text: string): { rows: Obj[]; droppedLines: number } {
  const rows: Obj[] = [];
  let droppedLines = 0;
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isObj(parsed)) rows.push(parsed);
      else droppedLines++;
    } catch {
      droppedLines++;
    }
  }
  return { rows, droppedLines };
}

function tsOf(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    if (Number.isFinite(t) && t > 0) return t;
  }
  return 0;
}

class Report {
  mapped = new Set<string>();
  dropped = new Set<string>();
  map(name: string): void {
    this.mapped.add(name);
  }
  drop(name: string): void {
    if (this.dropped.size < MAX_REPORT_NAMES * 4) {
      this.dropped.add(name.slice(0, FOREIGN_MAX_REPORT_NAME_CHARS));
    }
  }
  /** Record every key of `obj` not in `known` as dropped by name. */
  sweep(obj: Obj, known: ReadonlySet<string>, prefix = ""): void {
    const keys = Object.keys(obj);
    if (keys.length > FOREIGN_MAX_SWEEP_KEYS) this.drop("fields(over-cap)");
    for (const key of keys.slice(0, FOREIGN_MAX_SWEEP_KEYS)) {
      if (!known.has(key)) this.drop(prefix ? `${prefix}.${key}` : key);
    }
  }
  finish(source: ForeignSource, droppedLines: number, truncatedMessages: number, messages: number): ForeignImportReport {
    return {
      source,
      mappedFields: [...this.mapped].sort().slice(0, MAX_REPORT_NAMES),
      droppedFields: [...this.dropped].sort().slice(0, MAX_REPORT_NAMES),
      droppedLines,
      truncatedMessages,
      messages,
    };
  }
}

function cleanContent(raw: string, report: Report): string {
  let content = redact(raw).text;
  if (content.length > MAX_CONTENT_CHARS) {
    content = content.slice(0, MAX_CONTENT_CHARS);
    report.drop("content(over-cap-truncated)");
  }
  return content;
}

// ---------------------------------------------------------------------
// Claude Code transcript JSONL.
// Line shape: { type: "user"|"assistant"|"summary"|..., message:
// { role, content: string | blocks, model? }, timestamp, cwd,
// sessionId, permissionMode?, isMeta?, isSidechain?, ... }
// ---------------------------------------------------------------------

const CC_LINE_KNOWN = new Set([
  "type", "message", "timestamp", "cwd", "sessionId", "permissionMode",
  "isMeta", "isSidechain", "summary", "uuid", "parentUuid",
]);
const CC_MESSAGE_KNOWN = new Set(["role", "content", "model"]);
const CC_PERMISSION: Record<string, Session["permissionMode"]> = {
  default: "ask",
  acceptEdits: "auto",
  plan: "plan",
  bypassPermissions: "auto",
  dontAsk: "auto",
};

function ccBlockText(block: unknown, report: Report, depth = 0): string {
  if (!isObj(block) || typeof block.type !== "string") {
    report.drop("content-block(unknown)");
    return "";
  }
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "tool_use": {
      const name = (typeof block.name === "string" ? block.name : "tool").slice(0, FOREIGN_MAX_TOOL_NAME_CHARS);
      report.map("message.content.tool_use");
      return `[tool call: ${name}]`;
    }
    case "tool_result": {
      report.map("message.content.tool_result");
      if (depth >= FOREIGN_MAX_BLOCK_DEPTH) {
        report.drop("message.content.tool_result(over-depth)");
        return "[tool result]";
      }
      const inner = block.content;
      if (typeof inner === "string") return `[tool result] ${inner}`;
      if (Array.isArray(inner)) {
        if (inner.length > FOREIGN_MAX_BLOCKS_PER_MESSAGE) report.drop("message.content.blocks(over-cap)");
        const parts = inner.slice(0, FOREIGN_MAX_BLOCKS_PER_MESSAGE).map((b) => ccBlockText(b, report, depth + 1));
        const joined = joinBounded(parts, report);
        return joined ? `[tool result] ${joined}` : "[tool result]";
      }
      return "[tool result]";
    }
    default:
      // thinking / image / anything else: dropped by name.
      report.drop(`message.content.${block.type}`);
      return "";
  }
}

/** Retain only the newest MAX_MESSAGES; count pre-truncated oldest. */
function messageSink(messages: Message[]): { push: (m: Message) => void; preTruncated: () => number } {
  let pre = 0;
  return {
    push(m: Message): void {
      messages.push(m);
      if (messages.length > MAX_MESSAGES * 2) {
        const drop = messages.length - MAX_MESSAGES;
        messages.splice(0, drop);
        pre += drop;
      }
    },
    preTruncated: () => pre,
  };
}

function parseClaudeCode(rows: Obj[], droppedLines: number, fallbackCwd: string): ForeignImport | null {
  const report = new Report();
  const messages: Message[] = [];
  let cwd = "";
  let foreignId = "";
  let model: string | undefined;
  let permissionMode: Session["permissionMode"];
  let sawTranscriptLine = false;
  const sink = messageSink(messages);

  for (const row of rows) {
    const type = typeof row.type === "string" ? row.type : "";
    if (type === "summary" && typeof row.summary === "string") {
      sawTranscriptLine = true;
      report.map("summary");
      report.sweep(row, CC_LINE_KNOWN);
      sink.push({ role: "system", content: cleanContent(`[imported summary] ${row.summary}`, report), ts: tsOf(row.timestamp) });
      continue;
    }
    if (type !== "user" && type !== "assistant") {
      if (type) report.drop(`line:${type}`);
      continue;
    }
    sawTranscriptLine = true;
    report.sweep(row, CC_LINE_KNOWN);
    if (row.isSidechain === true) {
      report.drop("isSidechain(line)");
      continue;
    }
    if (typeof row.cwd === "string" && row.cwd && !cwd) {
      cwd = cappedString(row.cwd, FOREIGN_MAX_CWD_CHARS);
      if (cwd) report.map("cwd"); else report.drop("cwd(over-cap)");
    }
    if (typeof row.sessionId === "string" && row.sessionId && !foreignId) {
      foreignId = row.sessionId.slice(0, FOREIGN_MAX_MODEL_CHARS);
      report.map("sessionId");
    }
    if (typeof row.permissionMode === "string") {
      const mapped = CC_PERMISSION[row.permissionMode];
      if (mapped) {
        permissionMode = mapped;
        report.map("permissionMode");
      } else {
        report.drop(`permissionMode:${row.permissionMode}`);
      }
    }
    const msg = row.message;
    if (!isObj(msg)) {
      report.drop("message(missing)");
      continue;
    }
    report.sweep(msg, CC_MESSAGE_KNOWN, "message");
    if (typeof msg.model === "string" && msg.model) {
      const capped = cappedString(msg.model, FOREIGN_MAX_MODEL_CHARS);
      if (capped) { model = capped; report.map("message.model"); }
      else report.drop("message.model(over-cap)");
    }
    const role = msg.role === "assistant" || type === "assistant" ? "assistant" : "user";
    let content = "";
    if (typeof msg.content === "string") content = msg.content;
    else if (Array.isArray(msg.content)) {
      if (msg.content.length > FOREIGN_MAX_BLOCKS_PER_MESSAGE) report.drop("message.content.blocks(over-cap)");
      content = joinBounded(msg.content.slice(0, FOREIGN_MAX_BLOCKS_PER_MESSAGE).map((b) => ccBlockText(b, report)), report);
    } else if (msg.content !== undefined) {
      report.drop("message.content(unknown-shape)");
    }
    if (!content.trim()) continue;
    report.map("message.role");
    report.map("message.content");
    if (row.timestamp !== undefined) report.map("timestamp");
    sink.push({ role, content: cleanContent(content, report), ts: tsOf(row.timestamp) });
  }

  if (!sawTranscriptLine || messages.length === 0) return null;
  return finishImport("claude-code", messages, report, droppedLines, sink.preTruncated(), {
    cwd: cwd || fallbackCwd,
    foreignId,
    model,
    permissionMode,
  });
}

// ---------------------------------------------------------------------
// Codex rollout JSONL.
// Line shape: { timestamp, type: "session_meta"|"turn_context"|
// "response_item"|"event_msg"|..., payload: {...} }
// response_item payload: { type: "message", role, content:
// [{ type: "input_text"|"output_text", text }] } | { type:
// "reasoning"|"function_call"|... }
// ---------------------------------------------------------------------

const CODEX_LINE_KNOWN = new Set(["timestamp", "type", "payload"]);
const CODEX_META_KNOWN = new Set(["id", "cwd"]);
const CODEX_TURN_KNOWN = new Set(["model", "approval_policy", "cwd"]);
const CODEX_APPROVAL: Record<string, Session["permissionMode"]> = {
  untrusted: "ask",
  "on-request": "ask",
  "on-failure": "ask",
  never: "auto",
};

function parseCodex(rows: Obj[], droppedLines: number, fallbackCwd: string): ForeignImport | null {
  const report = new Report();
  const messages: Message[] = [];
  let cwd = "";
  let foreignId = "";
  let model: string | undefined;
  let permissionMode: Session["permissionMode"];
  let sawTranscriptLine = false;
  const sink = messageSink(messages);

  for (const row of rows) {
    const type = typeof row.type === "string" ? row.type : "";
    const payload = isObj(row.payload) ? row.payload : null;
    if (!payload) {
      if (type) report.drop(`line:${type}`);
      continue;
    }
    report.sweep(row, CODEX_LINE_KNOWN);
    if (type === "session_meta") {
      sawTranscriptLine = true;
      report.sweep(payload, CODEX_META_KNOWN, "session_meta");
      if (typeof payload.id === "string" && payload.id) {
        foreignId = payload.id.slice(0, FOREIGN_MAX_MODEL_CHARS);
        report.map("session_meta.id");
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        cwd = cappedString(payload.cwd, FOREIGN_MAX_CWD_CHARS);
        if (cwd) report.map("session_meta.cwd"); else report.drop("session_meta.cwd(over-cap)");
      }
      continue;
    }
    if (type === "turn_context") {
      report.sweep(payload, CODEX_TURN_KNOWN, "turn_context");
      if (typeof payload.model === "string" && payload.model) {
        const capped = cappedString(payload.model, FOREIGN_MAX_MODEL_CHARS);
        if (capped) { model = capped; report.map("turn_context.model"); }
        else report.drop("turn_context.model(over-cap)");
      }
      if (typeof payload.approval_policy === "string") {
        const mapped = CODEX_APPROVAL[payload.approval_policy];
        if (mapped) {
          permissionMode = mapped;
          report.map("turn_context.approval_policy");
        } else {
          report.drop(`turn_context.approval_policy:${payload.approval_policy}`);
        }
      }
      if (typeof payload.cwd === "string" && payload.cwd && !cwd) {
        cwd = cappedString(payload.cwd, FOREIGN_MAX_CWD_CHARS);
        if (!cwd) report.drop("turn_context.cwd(over-cap)");
      }
      continue;
    }
    if (type !== "response_item") {
      if (type) report.drop(`line:${type}`);
      continue;
    }
    sawTranscriptLine = true;
    const pType = typeof payload.type === "string" ? payload.type : "";
    if (pType === "function_call" || pType === "custom_tool_call") {
      const name = (typeof payload.name === "string" ? payload.name : "tool").slice(0, FOREIGN_MAX_TOOL_NAME_CHARS);
      report.map(`response_item.${pType}`);
      sink.push({ role: "assistant", content: `[tool call: ${name}]`, ts: tsOf(row.timestamp) });
      continue;
    }
    if (pType === "function_call_output" || pType === "custom_tool_call_output") {
      report.map(`response_item.${pType}`);
      const out = typeof payload.output === "string" ? payload.output : "";
      if (out.trim()) {
        sink.push({ role: "user", content: cleanContent(`[tool result] ${out}`, report), ts: tsOf(row.timestamp) });
      }
      continue;
    }
    if (pType !== "message") {
      // reasoning / web_search_call / anything else: dropped by name.
      if (pType) report.drop(`response_item.${pType}`);
      continue;
    }
    const rawRole = typeof payload.role === "string" ? payload.role : "";
    const role: Message["role"] | null =
      rawRole === "user" ? "user"
      : rawRole === "assistant" ? "assistant"
      : rawRole === "system" || rawRole === "developer" ? "system"
      : null;
    if (!role) {
      report.drop(`response_item.message.role:${rawRole || "(missing)"}`);
      continue;
    }
    let content = "";
    if (typeof payload.content === "string") content = payload.content;
    else if (Array.isArray(payload.content)) {
      const parts: string[] = [];
      if (payload.content.length > FOREIGN_MAX_BLOCKS_PER_MESSAGE) report.drop("response_item.content.blocks(over-cap)");
      for (const block of payload.content.slice(0, FOREIGN_MAX_BLOCKS_PER_MESSAGE)) {
        if (isObj(block) && (block.type === "input_text" || block.type === "output_text" || block.type === "text")) {
          if (typeof block.text === "string") parts.push(block.text);
        } else if (isObj(block) && typeof block.type === "string") {
          report.drop(`response_item.content.${block.type}`);
        } else {
          report.drop("response_item.content(unknown)");
        }
      }
      content = joinBounded(parts, report);
    } else if (payload.content !== undefined) {
      report.drop("response_item.content(unknown-shape)");
    }
    if (!content.trim()) continue;
    report.map("response_item.message.role");
    report.map("response_item.message.content");
    if (row.timestamp !== undefined) report.map("timestamp");
    sink.push({ role, content: cleanContent(content, report), ts: tsOf(row.timestamp) });
  }

  if (!sawTranscriptLine || messages.length === 0) return null;
  return finishImport("codex", messages, report, droppedLines, sink.preTruncated(), {
    cwd: cwd || fallbackCwd,
    foreignId,
    model,
    permissionMode,
  });
}

function finishImport(
  source: ForeignSource,
  allMessages: Message[],
  report: Report,
  droppedLines: number,
  preTruncated: number,
  settings: { cwd: string; foreignId: string; model?: string; permissionMode?: Session["permissionMode"] },
): ForeignImport {
  const truncated = preTruncated + Math.max(0, allMessages.length - MAX_MESSAGES);
  const messages = truncated ? allMessages.slice(-MAX_MESSAGES) : allMessages;
  const firstTs = messages.find((m) => m.ts > 0)?.ts;
  const safeForeignId = settings.foreignId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  const session: Session = {
    id: safeForeignId ? `imported-${source}-${safeForeignId}` : `imported-${source}-${Date.now().toString(36)}`,
    cwd: settings.cwd,
    messages,
    simpleMode: false,
    ...(settings.model ? { modelOverride: settings.model } : {}),
    ...(settings.permissionMode ? { permissionMode: settings.permissionMode } : {}),
    created: firstTs ?? Date.now(),
  };
  return { session, report: report.finish(source, droppedLines, truncated, messages.length) };
}

/**
 * Detect + parse a foreign harness transcript. Returns null when the
 * text is not a recognizable Claude Code / Codex transcript (the
 * caller then refuses by name). `force` pins the source shape when
 * the user named it (`--from`); a forced parse that finds no
 * transcript lines still returns null.
 */
export function parseForeignSession(
  text: string,
  fallbackCwd: string,
  force?: ForeignSource,
): ForeignImport | null {
  // W1-m residual (2026-12-23): non-string text crashed raw on
  // trim; unbounded text fed the line parser whole. Same cap as
  // session import; refusal is the existing null (named upstream).
  if (typeof text !== "string" || text.length > 32 * 1024 * 1024 || !text.trim()) return null;
  fallbackCwd = typeof fallbackCwd === "string" ? fallbackCwd.slice(0, FOREIGN_MAX_CWD_CHARS) : "";
  const { rows, droppedLines } = parseLines(text);
  if (rows.length === 0) return null;
  const looksCodex = rows.some(
    (r) => r.type === "session_meta" || r.type === "response_item" || r.type === "turn_context",
  );
  const looksClaude = rows.some(
    (r) => (r.type === "user" || r.type === "assistant" || r.type === "summary") && ("message" in r || "summary" in r),
  );
  if (force === "codex" || (!force && looksCodex && !looksClaude)) {
    return parseCodex(rows, droppedLines, fallbackCwd);
  }
  if (force === "claude-code" || (!force && looksClaude)) {
    return parseClaudeCode(rows, droppedLines, fallbackCwd);
  }
  if (!force && looksCodex) return parseCodex(rows, droppedLines, fallbackCwd);
  return null;
}
