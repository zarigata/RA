// IDE extension host protocol — a VS Code-compatible JSON-RPC 2.0 bridge.
// Exposes RA's capabilities (run task, list sessions, get session, health)
// over stdio so an IDE extension can drive the agent.

import { loadSession, listSessionSummaries, appendMessage } from "./server/session.ts";
import { runFullDevTask } from "../../anubis/src/runner.ts";
import { ANUBIS_HOME } from "./paths.ts";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

type Handler = (params: Record<string, unknown>) => Promise<unknown>;

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** Dispatch a single JSON-RPC request to a handler. */
export async function dispatchRpc(
  req: JsonRpcRequest,
  handlers: Record<string, Handler>,
): Promise<JsonRpcResponse> {
  const handler = handlers[req.method];
  if (!handler) {
    return { jsonrpc: "2.0", id: req.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${req.method}` } };
  }
  try {
    const result = await handler(req.params ?? {});
    return { jsonrpc: "2.0", id: req.id, result };
  } catch (e) {
    return { jsonrpc: "2.0", id: req.id, error: { code: INVALID_PARAMS, message: String(e) } };
  }
}

/** The default RA handler set (IDE-facing methods). */
export function raHandlers(): Record<string, Handler> {
  return {
    "ra/health": async () => ({ ok: true, version: "1.0.0" }),
    // List surface: metadata summaries only (id/cwd/created/updated/
    // modelOverride/parentId/messageCount/checkpointCount/preview),
    // index-backed — full transcript via ra/session. Previously this
    // returned every full Session incl. message bodies.
    "ra/sessions": async () => ({ sessions: listSessionSummaries() }),
    "ra/session": async (p) => ({ session: loadSession(String(p.cwd ?? process.cwd())) }),
    "ra/message": async (p) => {
      const cwd = String(p.cwd ?? process.cwd());
      const session = loadSession(cwd);
      const role = (p.role as "user" | "assistant" | "system") ?? "user";
      const content = String(p.content ?? "");
      appendMessage(session, role, content, { model: typeof p.model === "string" ? p.model : undefined, toolCalls: p.toolCalls as never });
      return { session };
    },
    "ra/run": async (p) => {
      const task = String(p.task ?? "");
      if (!task) throw new Error("missing task");
      const result = await runFullDevTask(task, {
        root: ANUBIS_HOME,
        stages: p.quick ? ["thoth", "ptah"] : undefined,
        cwd: String(p.cwd ?? process.cwd()),
        quiet: true,
      });
      return { filesWritten: result.filesWritten, summary: result.summary };
    },
  };
}

/** IDE RPC line bound (PROVISIONAL, W1-m residual): aligned with the
 *  CLI prompt cap (4 MiB). The old readline loop buffered a whole line
 *  unbounded — a peer that never sends "\n" grew memory without limit
 *  (proven live: an 8 MiB line was silently swallowed), and a `null`
 *  line crashed the server (req.method on null, exit 1, later requests
 *  never answered). Oversize lines are now discarded to the next
 *  newline and refused by name; malformed request shapes get a
 *  -32600 error and the server keeps serving. */
export const IDE_RPC_MAX_LINE_BYTES = 4 * 1024 * 1024;

export interface ServeRpcOptions {
  input?: AsyncIterable<Uint8Array | string>;
  output?: { write(chunk: string): unknown };
  maxLineBytes?: number;
}

/**
 * Run a JSON-RPC server over stdio (one request per line). Reads from
 * stdin, writes responses to stdout. Resolves when input closes.
 * Buffering is bounded: at most maxLineBytes of one line is retained,
 * however the peer chunks it; the rest is discarded unread.
 */
export async function serveRpc(handlers: Record<string, Handler>, opts: ServeRpcOptions = {}): Promise<void> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const cap = Math.max(64, Math.floor(opts.maxLineBytes ?? IDE_RPC_MAX_LINE_BYTES));
  const decoder = new TextDecoder();
  const send = (res: unknown) => { output.write(JSON.stringify(res) + "\n"); };
  const refuseOversize = () => send({
    jsonrpc: "2.0", id: null,
    error: { code: -32600, message: `IDE RPC request line exceeds the ${cap}-byte cap — refused, send a smaller request` },
  });

  let parts: Uint8Array[] = [];
  let buffered = 0;
  let discarding = false; // inside an oversize line: drop until newline

  const handleLine = async (bytes: Uint8Array): Promise<void> => {
    const line = decoder.decode(bytes).trim();
    if (!line) return;
    let req: unknown;
    try { req = JSON.parse(line); } catch { return; } // malformed JSON: skip, as before
    const r = req as Partial<JsonRpcRequest> | null;
    if (!r || typeof r !== "object" || Array.isArray(r)
      || typeof r.method !== "string" || !r.method
      || (typeof r.id !== "number" && typeof r.id !== "string")) {
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid IDE RPC request: expected an object with a string method and a number/string id" } });
      return;
    }
    send(await dispatchRpc(r as JsonRpcRequest, handlers));
  };

  for await (const raw of input) {
    const chunk = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
    let start = 0;
    while (start <= chunk.length) {
      const nl = chunk.indexOf(10, start); // \n
      const end = nl < 0 ? chunk.length : nl;
      if (!discarding && end > start) {
        if (buffered + (end - start) > cap + 1) { // +1: a trailing \r of CRLF is terminator, not content
          discarding = true;
          parts = []; buffered = 0;
          refuseOversize();
        } else {
          parts.push(chunk.subarray(start, end));
          buffered += end - start;
        }
      }
      if (nl < 0) break;
      if (!discarding) {
        let bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts, buffered);
        parts = []; buffered = 0;
        if (bytes.length && bytes[bytes.length - 1] === 13) bytes = bytes.subarray(0, bytes.length - 1);
        if (bytes.length > cap) refuseOversize(); else await handleLine(bytes);
      } else {
        discarding = false; // resynced at the newline
      }
      start = nl + 1;
      if (start === chunk.length) break;
    }
  }
  // EOF: a final unterminated line is still one request (readline parity);
  // an oversize one was already refused when it crossed the cap.
  if (!discarding && buffered > 0) {
    let bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts, buffered);
    if (bytes.length && bytes[bytes.length - 1] === 13) bytes = bytes.subarray(0, bytes.length - 1);
    if (bytes.length > cap) refuseOversize(); else await handleLine(bytes);
  }
}
