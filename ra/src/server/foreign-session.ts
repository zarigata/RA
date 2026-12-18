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
    if (this.dropped.size < MAX_REPORT_NAMES * 4) this.dropped.add(name);
  }
  /** Record every key of `obj` not in `known` as dropped by name. */
  sweep(obj: Obj, known: ReadonlySet<string>, prefix = ""): void {
    for (const key of Object.keys(obj)) {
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

function ccBlockText(block: unknown, report: Report): string {
  if (!isObj(block) || typeof block.type !== "string") {
    report.drop("content-block(unknown)");
    return "";
  }
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "tool_use": {
      const name = typeof block.name === "string" ? block.name : "tool";
      report.map("message.content.tool_use");
      return `[tool call: ${name}]`;
    }
    case "tool_result": {
      report.map("message.content.tool_result");
      const inner = block.content;
      if (typeof inner === "string") return `[tool result] ${inner}`;
      if (Array.isArray(inner)) {
        const parts = inner.map((b) => ccBlockText(b, report)).filter(Boolean);
        return parts.length ? `[tool result] ${parts.join("\n")}` : "[tool result]";
      }
      return "[tool result]";
    }
    default:
      // thinking / image / anything else: dropped by name.
      report.drop(`message.content.${block.type}`);
      return "";
  }
}

function parseClaudeCode(rows: Obj[], droppedLines: number, fallbackCwd: string): ForeignImport | null {
  const report = new Report();
  const messages: Message[] = [];
  let cwd = "";
  let foreignId = "";
  let model: string | undefined;
  let permissionMode: Session["permissionMode"];
  let sawTranscriptLine = false;

  for (const row of rows) {
    const type = typeof row.type === "string" ? row.type : "";
    if (type === "summary" && typeof row.summary === "string") {
      sawTranscriptLine = true;
      report.map("summary");
      report.sweep(row, CC_LINE_KNOWN);
      messages.push({ role: "system", content: cleanContent(`[imported summary] ${row.summary}`, report), ts: tsOf(row.timestamp) });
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
      cwd = row.cwd;
      report.map("cwd");
    }
    if (typeof row.sessionId === "string" && row.sessionId && !foreignId) {
      foreignId = row.sessionId;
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
      model = msg.model;
      report.map("message.model");
    }
    const role = msg.role === "assistant" || type === "assistant" ? "assistant" : "user";
    let content = "";
    if (typeof msg.content === "string") content = msg.content;
    else if (Array.isArray(msg.content)) {
      content = msg.content.map((b) => ccBlockText(b, report)).filter(Boolean).join("\n");
    } else if (msg.content !== undefined) {
      report.drop("message.content(unknown-shape)");
    }
    if (!content.trim()) continue;
    report.map("message.role");
    report.map("message.content");
    if (row.timestamp !== undefined) report.map("timestamp");
    messages.push({ role, content: cleanContent(content, report), ts: tsOf(row.timestamp) });
  }

  if (!sawTranscriptLine || messages.length === 0) return null;
  return finishImport("claude-code", messages, report, droppedLines, {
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
        foreignId = payload.id;
        report.map("session_meta.id");
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        cwd = payload.cwd;
        report.map("session_meta.cwd");
      }
      continue;
    }
    if (type === "turn_context") {
      report.sweep(payload, CODEX_TURN_KNOWN, "turn_context");
      if (typeof payload.model === "string" && payload.model) {
        model = payload.model;
        report.map("turn_context.model");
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
      if (typeof payload.cwd === "string" && payload.cwd && !cwd) cwd = payload.cwd;
      continue;
    }
    if (type !== "response_item") {
      if (type) report.drop(`line:${type}`);
      continue;
    }
    sawTranscriptLine = true;
    const pType = typeof payload.type === "string" ? payload.type : "";
    if (pType === "function_call" || pType === "custom_tool_call") {
      const name = typeof payload.name === "string" ? payload.name : "tool";
      report.map(`response_item.${pType}`);
      messages.push({ role: "assistant", content: `[tool call: ${name}]`, ts: tsOf(row.timestamp) });
      continue;
    }
    if (pType === "function_call_output" || pType === "custom_tool_call_output") {
      report.map(`response_item.${pType}`);
      const out = typeof payload.output === "string" ? payload.output : "";
      if (out.trim()) {
        messages.push({ role: "user", content: cleanContent(`[tool result] ${out}`, report), ts: tsOf(row.timestamp) });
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
      for (const block of payload.content) {
        if (isObj(block) && (block.type === "input_text" || block.type === "output_text" || block.type === "text")) {
          if (typeof block.text === "string") parts.push(block.text);
        } else if (isObj(block) && typeof block.type === "string") {
          report.drop(`response_item.content.${block.type}`);
        } else {
          report.drop("response_item.content(unknown)");
        }
      }
      content = parts.join("\n");
    } else if (payload.content !== undefined) {
      report.drop("response_item.content(unknown-shape)");
    }
    if (!content.trim()) continue;
    report.map("response_item.message.role");
    report.map("response_item.message.content");
    if (row.timestamp !== undefined) report.map("timestamp");
    messages.push({ role, content: cleanContent(content, report), ts: tsOf(row.timestamp) });
  }

  if (!sawTranscriptLine || messages.length === 0) return null;
  return finishImport("codex", messages, report, droppedLines, {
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
  settings: { cwd: string; foreignId: string; model?: string; permissionMode?: Session["permissionMode"] },
): ForeignImport {
  const truncated = Math.max(0, allMessages.length - MAX_MESSAGES);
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
  if (!text.trim()) return null;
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
