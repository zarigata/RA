// mcp-tasks.ts — Tasks-over-MCP client (ROADMAP 2026-12-07 meta-watch,
// SEP-2663 Beta->Core shape: tasks/create + tasks/get + tasks/result +
// tasks/cancel).
//
// Long server ops must not block the agent: start returns a ticket at
// once, status is one caller-driven poll (never a busy loop), collect
// fetches the result by local ticket name only once the server reports
// completion (tasks/result can block server-side, so it is gated on a
// completed tasks/get first).
//
// Tickets persist in ~/.ra/mcp-tasks.json (0600, atomic), bound to server
// name + config fingerprint (hash only) like skill approvals, so
// repointing a server voids its tickets by name. Unknown/expired tickets
// refuse by name; a corrupt store fails closed (named error, never
// overwritten, never invents a ticket).
//
// PROVISIONAL: Beta shapes are tolerant — {task:{...}} or direct object;
// taskId|id|ticket; status synonyms normalised (working/running/pending,
// completed/done/succeeded, cancelled/canceled, input_required);
// ttl (ms) or expiresAt. Unknown statuses refuse by name.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  mcpConfigFingerprint, mcpPool, scrubMcpText,
  type McpConnectionPool, type McpServerEntry,
} from "./mcp.ts";
import type { CommandContext } from "./sandbox.ts";

export const MCP_TASK_MAX_TICKETS = 512;
export const MCP_TASK_RESULT_MAX_BYTES = 1024 * 1024;
export const MCP_TASK_ARGS_MAX_BYTES = 64 * 1024;
// PROVISIONAL scanned-key cap for the args pre-flight: droppable
// (undefined/symbol/function) values add no JSON bytes, so byte
// accounting alone never aborts a scan of millions of droppable or
// inherited keys. 65,536 is ~6x the most entries that can fit the
// 64 KiB byte cap; droppable-only bulk past it refuses by name.
export const MCP_TASK_ARGS_MAX_KEYS_SCANNED = 65_536;
// PROVISIONAL scanned-key cap for the result measure/scrub walks:
// ~6x the most minimal entries that can fit the 1 MiB byte cap, so
// under-cap results never refuse on key count, while droppable-key
// bulk (no JSON bytes) still aborts instead of scanning unboundedly
// or materialising every entry before the scrub's 512-kept slice.
export const MCP_TASK_RESULT_MAX_KEYS_SCANNED = 1_048_576;
const STORE_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const OPERATION_RE = /^[a-z0-9][a-z0-9_./-]*$/i;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type McpTaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

export interface McpTaskTicket {
  /** Local name the caller collects by (label, or the server task id). */
  name: string;
  taskId: string;
  operation: string;
  status: McpTaskStatus;
  createdAt: number;
  expiresAt: number;
  statusMessage?: string;
  pollIntervalMs?: number;
  lastPolledAt?: number;
  collectedAt?: number;
}

export type McpTaskCollect =
  | { ready: false; ticket: McpTaskTicket }
  | { ready: true; ticket: McpTaskTicket; result: unknown; resultBytes: number };

export class McpTaskError extends Error {}

function cleanText(v: unknown, cap: number): string {
  return typeof v === "string"
    ? scrubMcpText(v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")).slice(0, cap)
    : "";
}

const STATUS_MAP: Record<string, McpTaskStatus> = {
  working: "working", running: "working", pending: "working",
  queued: "working", in_progress: "working", "in-progress": "working",
  input_required: "input_required", "input-required": "input_required",
  needs_input: "input_required",
  completed: "completed", complete: "completed", done: "completed",
  succeeded: "completed", success: "completed",
  failed: "failed", error: "failed",
  cancelled: "cancelled", canceled: "cancelled",
};

export function parseMcpTaskStatus(raw: unknown, context: string): McpTaskStatus {
  const key = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const status = STATUS_MAP[key];
  if (!status)
    throw new McpTaskError(
      `MCP ${context} error: server returned unknown task status '${cleanText(raw, 64) || "(missing)"}' — refused by name`);
  return status;
}

interface ParsedTask {
  taskId: string;
  status: McpTaskStatus;
  ttlMs?: number;
  pollIntervalMs?: number;
  statusMessage?: string;
}

/** Hostile-safe task object parse (create/get/cancel replies). */
export function parseMcpTask(result: unknown, context: string, expectedTaskId?: string): ParsedTask {
  const wrapped = (result as { task?: unknown } | null)?.task;
  const e = (wrapped && typeof wrapped === "object" ? wrapped : result) as
    Record<string, unknown> | null;
  if (!e || typeof e !== "object" || Array.isArray(e))
    throw new McpTaskError(`MCP ${context} error: server returned no task object`);
  const idRaw = [e.taskId, e.id, e.ticket].find((v) => typeof v === "string" && v.trim());
  const taskId = typeof idRaw === "string" ? idRaw.trim() : (expectedTaskId ?? "");
  if (!taskId || taskId.length > 256 || !TASK_ID_RE.test(taskId))
    throw new McpTaskError(`MCP ${context} error: server returned an invalid task id — refused by name`);
  if (expectedTaskId && taskId !== expectedTaskId)
    throw new McpTaskError(
      `MCP ${context} error: server answered task '${taskId.slice(0, 64)}' for requested '${expectedTaskId.slice(0, 64)}' — refused by name`);
  const parsed: ParsedTask = { taskId, status: parseMcpTaskStatus(e.status, context) };
  const ttlRaw = typeof e.ttl === "number" ? e.ttl : typeof e.ttlMs === "number" ? e.ttlMs : undefined;
  if (ttlRaw !== undefined && Number.isFinite(ttlRaw) && ttlRaw > 0)
    parsed.ttlMs = Math.min(Math.max(Math.floor(ttlRaw), 1000), MAX_TTL_MS);
  else if (typeof e.expiresAt === "string") {
    const at = Date.parse(e.expiresAt);
    if (Number.isFinite(at)) parsed.ttlMs = Math.min(Math.max(at - Date.now(), 1000), MAX_TTL_MS);
  }
  if (typeof e.pollInterval === "number" && Number.isFinite(e.pollInterval) && e.pollInterval > 0)
    parsed.pollIntervalMs = Math.min(Math.floor(e.pollInterval), 60_000);
  const message = cleanText(e.statusMessage ?? e.message, 2000);
  if (message) parsed.statusMessage = message;
  return parsed;
}

/** Result payload: size-capped, strings secret-scrubbed, depth/node capped.
 *  Oversize refuses by name — a truncated result would be a silent lie. */
export function parseMcpTaskResult(result: unknown, ticketName: string): { result: unknown; bytes: number } {
  // Bounded measure first (W1-m): the old JSON.stringify materialised
  // the whole hostile result before the 1 MiB cap could refuse it, and
  // the scrub's Object.entries().slice(512) / array .map materialised
  // every entry/element before the node budget could break. Measure
  // exact JSON bytes with the args walker (aborts past the cap, never
  // serialises); depth is byte-bounded here (each level costs >= 2
  // bytes) and the scrub truncates past depth 8 as before.
  const bytes = measureJsonBytes(result ?? null, MCP_TASK_RESULT_MAX_BYTES, (why) => {
    throw new McpTaskError(why === "over-cap"
      ? `MCP tasks/result error: result for '${ticketName}' is over the 1 MiB limit — refused by name (measured without serialising)`
      : why.startsWith("have more")
        ? `MCP tasks/result error: result for '${ticketName}' ${why} — refused by name`
        : `MCP tasks/result error: result for '${ticketName}' is not JSON-serialisable — refused by name`);
  }, Number.POSITIVE_INFINITY, MCP_TASK_RESULT_MAX_KEYS_SCANNED);
  let nodes = 0;
  let scanned = 0;
  const scrub = (v: unknown, depth: number): unknown => {
    if (++nodes > 10_000 || depth > 8) return "[truncated by cap]";
    if (typeof v === "string") return cleanText(v, 100_000);
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        if (nodes > 10_000) { out.push("[truncated by cap]"); break; }
        out.push(scrub(v[i], depth + 1));
      }
      return out;
    }
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      let kept = 0;
      // for-in without materialising Object.entries first; own
      // enumerable only, kept <= 512, scanned (own+inherited) capped.
      for (const k in v as Record<string, unknown>) {
        if (++scanned > MCP_TASK_RESULT_MAX_KEYS_SCANNED || kept >= 512) break;
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        kept++;
        out[cleanText(k, 128) || "(key)"] = scrub((v as Record<string, unknown>)[k], depth + 1);
      }
      return out;
    }
    return v;
  };
  try {
    return { result: scrub(result ?? null, 0), bytes };
  } catch (e) {
    if (e instanceof McpTaskError) throw e;
    // A stateful getter/toJSON can pass the measure and throw on the
    // scrub re-read; refuse by name, never echo the raw error.
    throw new McpTaskError(`MCP tasks/result error: result for '${ticketName}' is not JSON-serialisable — refused by name`);
  }
}

// ---- Ticket store ------------------------------------------------------------

export function mcpTaskStorePath(): string | null {
  const env = process.env.RA_MCP_TASKS_PATH;
  if (env === "off" || env === "none") return null;
  return env || join(homedir(), ".ra", "mcp-tasks.json");
}

function ticketKey(server: string, fingerprint: string, name: string): string {
  return `${server}\0${fingerprint}\0${name}`;
}

function validTicket(v: unknown): McpTaskTicket | null {
  const t = v as Partial<McpTaskTicket> | null;
  if (!t || typeof t !== "object") return null;
  if (typeof t.name !== "string" || !t.name || t.name.length > 256) return null;
  if (typeof t.taskId !== "string" || !TASK_ID_RE.test(t.taskId) || t.taskId.length > 256) return null;
  if (typeof t.operation !== "string" || !OPERATION_RE.test(t.operation)) return null;
  if (!["working", "input_required", "completed", "failed", "cancelled"].includes(t.status ?? "")) return null;
  if (typeof t.createdAt !== "number" || !Number.isFinite(t.createdAt)) return null;
  if (typeof t.expiresAt !== "number" || !Number.isFinite(t.expiresAt)) return null;
  const out: McpTaskTicket = {
    name: t.name, taskId: t.taskId, operation: t.operation,
    status: t.status as McpTaskStatus, createdAt: t.createdAt, expiresAt: t.expiresAt,
  };
  if (typeof t.statusMessage === "string") out.statusMessage = cleanText(t.statusMessage, 2000);
  if (typeof t.pollIntervalMs === "number" && Number.isFinite(t.pollIntervalMs)) out.pollIntervalMs = t.pollIntervalMs;
  if (typeof t.lastPolledAt === "number" && Number.isFinite(t.lastPolledAt)) out.lastPolledAt = t.lastPolledAt;
  if (typeof t.collectedAt === "number" && Number.isFinite(t.collectedAt)) out.collectedAt = t.collectedAt;
  return out;
}

/** Missing = empty. Corrupt/oversize/wrong-version = named refusal (fail
 *  closed: tickets are never invented and the store is never clobbered). */
export function readMcpTaskStore(path: string): Record<string, McpTaskTicket> {
  const read = readTextFileBounded(path, STORE_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === "missing") return {};
    if (read.reason === "too_large")
      throw new McpTaskError(`MCP tasks store refused by name: '${path}' is over the 4 MiB cap — move it aside to reset tickets`);
    throw new McpTaskError(`MCP tasks store refused by name: cannot read '${path}' (unreadable)`);
  }
  const raw = read.text;
  let parsed: { version?: unknown; tickets?: unknown };
  try { parsed = JSON.parse(raw) as typeof parsed; }
  catch {
    throw new McpTaskError(`MCP tasks store refused by name: '${path}' is corrupt JSON — move it aside to reset tickets`);
  }
  if (parsed?.version !== 1 || !parsed.tickets || typeof parsed.tickets !== "object" || Array.isArray(parsed.tickets))
    throw new McpTaskError(`MCP tasks store refused by name: '${path}' has an unrecognised shape — move it aside to reset tickets`);
  const out: Record<string, McpTaskTicket> = {};
  for (const [key, value] of Object.entries(parsed.tickets as Record<string, unknown>)
    .slice(0, MCP_TASK_MAX_TICKETS)) {
    const ticket = validTicket(value);
    if (ticket) out[key] = ticket;
  }
  return out;
}

function writeStore(path: string, tickets: Record<string, McpTaskTicket>, now: number): boolean {
  try {
    for (const [k, t] of Object.entries(tickets))
      if (t.expiresAt <= now && t.status !== "working") delete tickets[k];
    const keys = Object.keys(tickets);
    if (keys.length > MCP_TASK_MAX_TICKETS)
      for (const k of keys.sort((a, b) => tickets[a]!.createdAt - tickets[b]!.createdAt)
        .slice(0, keys.length - MCP_TASK_MAX_TICKETS)) delete tickets[k];
    // Byte cap, not char cap (2026-12-26): loader bounds UTF-8
    // bytes; body.length counted UTF-16 units, so multibyte
    // names/messages wrote an unloadable store that bricked every
    // later read. Pretty when it fits, compact when only that
    // fits (tickets never shed for formatting), else refuse.
    let body = `${JSON.stringify({ version: 1, tickets }, null, 2)}\n`;
    if (Buffer.byteLength(body) > STORE_MAX_BYTES) body = `${JSON.stringify({ version: 1, tickets })}\n`;
    if (Buffer.byteLength(body) > STORE_MAX_BYTES) return false;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch { return false; }
}

export interface McpTasksOptions {
  pool?: McpConnectionPool;
  storePath?: string | null;
  context?: CommandContext;
  now?: number;
}

function ctxOf(opts: McpTasksOptions): CommandContext {
  return opts.context ?? { cwd: process.cwd() };
}

function storeOf(opts: McpTasksOptions): string {
  const path = opts.storePath === undefined ? mcpTaskStorePath() : opts.storePath;
  if (!path)
    throw new McpTaskError("MCP tasks refused by name: ticket store is off (RA_MCP_TASKS_PATH=off) — tickets must persist to be collected");
  return path;
}

function resolveTicket(
  server: string, cfg: McpServerEntry, name: string, opts: McpTasksOptions,
): { path: string; tickets: Record<string, McpTaskTicket>; key: string; ticket: McpTaskTicket } {
  const path = storeOf(opts);
  const tickets = readMcpTaskStore(path);
  const key = ticketKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), name);
  const ticket = tickets[key];
  if (!ticket)
    throw new McpTaskError(
      `MCP tasks refused by name: unknown ticket '${name.slice(0, 64)}' on server '${server}' — start one with ra mcp tasks ${server} start <operation>, or ra mcp tasks ${server} list`);
  const now = opts.now ?? Date.now();
  if (ticket.expiresAt <= now)
    throw new McpTaskError(
      `MCP tasks refused by name: ticket '${name.slice(0, 64)}' on server '${server}' expired at ${new Date(ticket.expiresAt).toISOString()} — start a new task`);
  return { path, tickets, key, ticket };
}

const ARGS_MAX_DEPTH = 256;

/** Exact JSON byte length of a string literal without materialising it:
 *  quotes + UTF-8 bytes + escape expansion (\" \\ \b\f\n\r\t = +1,
 *  other control chars = +5 for \u00XX; lone surrogates = +5). */
function jsonStringBytes(s: string, budget: number): number {
  // Every code unit costs >= 1 JSON byte, so length alone can refuse
  // without scanning a huge string; the scan also aborts past budget.
  if (s.length + 2 > budget) return s.length + 2;
  let bytes = 2 + Buffer.byteLength(s, "utf8");
  if (bytes > budget) return bytes;
  for (let i = 0; i < s.length; i++) {
    if ((i & 4095) === 4095 && bytes > budget) return bytes;
    const c = s.charCodeAt(i);
    if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d)
      bytes += 1;
    else if (c < 0x20) bytes += 5;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) i++; // valid pair: byteLength already counted 4
      else bytes += 3; // lone surrogate: 3-byte replacement in byteLength, 6 escaped
    } else if (c >= 0xdc00 && c <= 0xdfff) bytes += 3;
  }
  return bytes;
}

/** Bounded pre-flight size of task arguments (W1-m): the old
 *  Buffer.byteLength(JSON.stringify(args)) materialised the whole
 *  payload before the 64 KiB cap and let cyclic/BigInt/throwing
 *  getter/toJSON args escape as raw TypeError/Error (secret-bearing
 *  messages included) instead of the refused-by-name contract every
 *  other startMcpTask validation keeps. This iterative walker counts
 *  exact JSON bytes, aborts as soon as the cap is crossed, and refuses
 *  non-serialisable args by name without echoing their errors.
 *  PROVISIONAL: depth cap 256 (downstream JSON-RPC serialisation and
 *  peers are not depth-proof); toJSON is invoked once here and again
 *  by transport serialisation, so a stateful toJSON can still differ
 *  between measure and send — transport body bounds remain the backstop. */
function measureArgsBytes(args: unknown): number {
  return measureJsonBytes(args, MCP_TASK_ARGS_MAX_BYTES, (why) => {
    throw new McpTaskError(why === "over-cap"
      ? `MCP tasks/create refused by name: arguments are over the 64 KiB limit (>${MCP_TASK_ARGS_MAX_BYTES} bytes, measured without serialising)`
      : `MCP tasks/create refused by name: arguments ${why}`);
  }, ARGS_MAX_DEPTH, MCP_TASK_ARGS_MAX_KEYS_SCANNED);
}

function measureJsonBytes(
  value: unknown, capBytes: number,
  refuse: (why: string) => never,
  maxDepth: number, maxKeysScanned: number,
): number {
  let bytes = 0;
  let scanned = 0;
  const add = (n: number): void => {
    bytes += n;
    if (bytes > capBytes) refuse("over-cap");
  };
  // Stack entries: [value, depth, inArray]; exit markers pop ancestors
  // so shared (DAG) refs stay legal while true cycles refuse.
  type Entry = { v: unknown; depth: number; inArray: boolean } | { exit: object };
  const ancestors = new Set<object>();
  const stack: Entry[] = [{ v: value, depth: 0, inArray: false }];
  while (stack.length) {
    const entry = stack.pop()!;
    if ("exit" in entry) { ancestors.delete(entry.exit); continue; }
    let v = entry.v;
    if (v !== null && (typeof v === "object" || typeof v === "function")) {
      let toJSON: unknown;
      try { toJSON = (v as { toJSON?: unknown }).toJSON; }
      catch { refuse("are not JSON-serialisable (unreadable toJSON)"); }
      if (typeof toJSON === "function") {
        try { v = (toJSON as () => unknown).call(v); }
        catch { refuse("are not JSON-serialisable (toJSON threw)"); }
      }
    }
    if (v === null) { add(4); continue; }
    switch (typeof v) {
      case "string": add(jsonStringBytes(v, capBytes - bytes)); continue;
      case "number": add(Number.isFinite(v) ? String(v).length : 4); continue;
      case "boolean": add(v ? 4 : 5); continue;
      case "bigint": refuse("are not JSON-serialisable (BigInt value)");
      case "undefined": case "function": case "symbol":
        add(entry.inArray ? 4 : 0); continue; // dropped in objects, null in arrays
      case "object": break;
      default: refuse("are not JSON-serialisable");
    }
    const obj = v as object;
    if (entry.depth > maxDepth)
      refuse(`nest deeper than ${maxDepth} levels`);
    if (ancestors.has(obj)) refuse("are not JSON-serialisable (cyclic structure)");
    ancestors.add(obj);
    stack.push({ exit: obj });
    if (Array.isArray(obj)) {
      add(2 + Math.max(0, obj.length - 1)); // brackets + commas
      for (let i = obj.length - 1; i >= 0; i--) {
        let item: unknown;
        try { item = obj[i]; } catch { refuse("are not JSON-serialisable (unreadable element)"); }
        stack.push({ v: item, depth: entry.depth + 1, inArray: true });
      }
    } else {
      add(2);
      let first = true;
      // for-in enumerates without materialising Object.keys first
      // (descriptor trap fired for every key before any budget could
      // abort); own enumerable string keys only, matching
      // JSON.stringify. Scanned counts inherited + droppable keys,
      // which add no bytes and so never trip the byte cap.
      try {
      for (const key in obj as Record<string, unknown>) {
        if (++scanned > maxKeysScanned)
          refuse(`have more than ${maxKeysScanned} keys to scan`);
        let own: boolean;
        try { own = Object.prototype.hasOwnProperty.call(obj, key); }
        catch { refuse("are not JSON-serialisable (unreadable keys)"); }
        if (!own) continue;
        let item: unknown;
        try { item = (obj as Record<string, unknown>)[key]; }
        catch { refuse("are not JSON-serialisable (unreadable property)"); }
        // undefined/function/symbol values are dropped with their key;
        // toJSON-bearing values are measured post-toJSON above, so only
        // plain droppables skip here (a toJSON returning undefined is
        // counted as 0 + key — a bounded over-count, never under).
        if (item === undefined || typeof item === "symbol") continue;
        if (typeof item === "function") {
          let fnToJSON: unknown;
          try { fnToJSON = (item as { toJSON?: unknown }).toJSON; }
          catch { refuse("are not JSON-serialisable (unreadable toJSON)"); }
          if (typeof fnToJSON !== "function") continue;
          // fall through: measured via toJSON
        }
        add(jsonStringBytes(key, capBytes - bytes) + 1 + (first ? 0 : 1)); // key + colon + comma
        first = false;
        stack.push({ v: item, depth: entry.depth + 1, inArray: false });
      }
      } catch (e) {
        if (e instanceof McpTaskError) throw e;
        refuse("are not JSON-serialisable (unreadable keys)");
      }
    }
  }
  return bytes;
}

/** Start a long server op; returns the ticket immediately (no waiting). */
export async function startMcpTask(
  server: string, cfg: McpServerEntry, operation: string,
  args: Record<string, unknown> = {}, label: string | undefined,
  opts: McpTasksOptions = {},
): Promise<McpTaskTicket> {
  if (!OPERATION_RE.test(operation) || operation.length > 128 || operation.includes(".."))
    throw new McpTaskError(`MCP tasks/create refused by name: invalid operation name '${operation.slice(0, 64)}'`);
  if (label !== undefined && (!NAME_RE.test(label) || label.length > 128))
    throw new McpTaskError(`MCP tasks/create refused by name: invalid ticket label '${label.slice(0, 64)}' (letters, digits, - and _)`);
  measureArgsBytes(args); // refuses by name: over-cap / non-serialisable
  const path = storeOf(opts);
  const tickets = readMcpTaskStore(path);
  const fingerprint = mcpConfigFingerprint(cfg, ctxOf(opts));
  if (label && tickets[ticketKey(server, fingerprint, label)])
    throw new McpTaskError(
      `MCP tasks/create refused by name: ticket '${label}' already exists on server '${server}' — collect/forget it or pick another label`);
  const pool = opts.pool ?? mcpPool;
  const parsed = parseMcpTask(
    await pool.request(server, cfg, "tasks/create", { name: operation, arguments: args }, ctxOf(opts)),
    "tasks/create");
  const now = opts.now ?? Date.now();
  const ticket: McpTaskTicket = {
    name: label ?? parsed.taskId,
    taskId: parsed.taskId,
    operation,
    status: parsed.status,
    createdAt: now,
    expiresAt: now + (parsed.ttlMs ?? DEFAULT_TTL_MS),
    ...(parsed.statusMessage ? { statusMessage: parsed.statusMessage } : {}),
    ...(parsed.pollIntervalMs ? { pollIntervalMs: parsed.pollIntervalMs } : {}),
  };
  const key = ticketKey(server, fingerprint, ticket.name);
  if (tickets[key])
    throw new McpTaskError(
      `MCP tasks/create refused by name: server issued duplicate ticket '${ticket.name.slice(0, 64)}' on '${server}' (task is running server-side; forget the old ticket to track it)`);
  tickets[key] = ticket;
  if (!writeStore(path, tickets, now))
    throw new McpTaskError(`MCP tasks/create failed by name: could not write ticket store '${path}' (task ${parsed.taskId} may be running server-side)`);
  return ticket;
}

/** One caller-driven poll. Never loops, never blocks on the operation. */
export async function pollMcpTask(
  server: string, cfg: McpServerEntry, name: string, opts: McpTasksOptions = {},
): Promise<McpTaskTicket> {
  const { path, tickets, key, ticket } = resolveTicket(server, cfg, name, opts);
  const pool = opts.pool ?? mcpPool;
  const parsed = parseMcpTask(
    await pool.request(server, cfg, "tasks/get", { taskId: ticket.taskId }, ctxOf(opts)),
    "tasks/get", ticket.taskId);
  const now = opts.now ?? Date.now();
  ticket.status = parsed.status;
  ticket.lastPolledAt = now;
  if (parsed.statusMessage) ticket.statusMessage = parsed.statusMessage;
  if (parsed.pollIntervalMs) ticket.pollIntervalMs = parsed.pollIntervalMs;
  tickets[key] = ticket;
  writeStore(path, tickets, now);
  return ticket;
}

/** Collect by ticket name: not-ready returns the ticket (no blocking
 *  result call); failed/cancelled refuse by name; completed fetches and
 *  caps/scrubs the result. */
export async function collectMcpTask(
  server: string, cfg: McpServerEntry, name: string, opts: McpTasksOptions = {},
): Promise<McpTaskCollect> {
  const ticket = await pollMcpTask(server, cfg, name, opts);
  if (ticket.status === "working" || ticket.status === "input_required")
    return { ready: false, ticket };
  if (ticket.status === "failed" || ticket.status === "cancelled")
    throw new McpTaskError(
      `MCP tasks/collect refused by name: ticket '${name.slice(0, 64)}' on '${server}' ${ticket.status}${ticket.statusMessage ? `: ${ticket.statusMessage}` : ""}`);
  const pool = opts.pool ?? mcpPool;
  const { result, bytes } = parseMcpTaskResult(
    await pool.request(server, cfg, "tasks/result", { taskId: ticket.taskId }, ctxOf(opts)), name);
  const now = opts.now ?? Date.now();
  ticket.collectedAt = now;
  const path = storeOf(opts);
  const tickets = readMcpTaskStore(path);
  tickets[ticketKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), name)] = ticket;
  writeStore(path, tickets, now);
  return { ready: true, ticket, result, resultBytes: bytes };
}

export async function cancelMcpTask(
  server: string, cfg: McpServerEntry, name: string, opts: McpTasksOptions = {},
): Promise<McpTaskTicket> {
  const { path, tickets, key, ticket } = resolveTicket(server, cfg, name, opts);
  const pool = opts.pool ?? mcpPool;
  const parsed = parseMcpTask(
    await pool.request(server, cfg, "tasks/cancel", { taskId: ticket.taskId }, ctxOf(opts)),
    "tasks/cancel", ticket.taskId);
  ticket.status = parsed.status;
  if (parsed.statusMessage) ticket.statusMessage = parsed.statusMessage;
  tickets[key] = ticket;
  writeStore(path, tickets, opts.now ?? Date.now());
  return ticket;
}

/** Local tickets for this server+config (no server call; works offline). */
export function listMcpTaskTickets(
  server: string, cfg: McpServerEntry, opts: McpTasksOptions = {},
): Array<McpTaskTicket & { expired: boolean }> {
  const tickets = readMcpTaskStore(storeOf(opts));
  const prefix = `${server}\0${mcpConfigFingerprint(cfg, ctxOf(opts))}\0`;
  const now = opts.now ?? Date.now();
  return Object.entries(tickets)
    .filter(([k]) => k.startsWith(prefix))
    .map(([, t]) => ({ ...t, expired: t.expiresAt <= now }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Drop a local ticket (server task, if any, is untouched). */
export function forgetMcpTask(
  server: string, cfg: McpServerEntry, name: string, opts: McpTasksOptions = {},
): boolean {
  const path = storeOf(opts);
  const tickets = readMcpTaskStore(path);
  const key = ticketKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), name);
  if (!(key in tickets)) return false;
  delete tickets[key];
  return writeStore(path, tickets, opts.now ?? Date.now());
}
