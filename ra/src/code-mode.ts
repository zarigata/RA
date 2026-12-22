// Code Mode (ROADMAP 2026-12-07 meta-watch): model-authored ephemeral
// JS tool script — parallel/chained tool calls composed in code, only
// the script's output returns to model context.
//
// Safety shape (PROVISIONAL, director may overturn):
// - Pre-run classifier review refuses import/require/process/Bun/
//   fetch/eval/Function/constructor-escape shapes BY NAME before any
//   execution. The classifier is a review gate, not the boundary.
// - The script runs in a child `bun -e` process under the same OS
//   sandbox as BASH (spawnCommand: bwrap/Seatbelt, credential masks,
//   network per config, scrubbed env, hard timeout kill). That is
//   the boundary if a script escapes the classifier.
// - Every tool() call inside the script routes back to the host
//   caller (production: execToolBlock), so per-call permission
//   rules, capability/subset checks and PreToolUse hooks are
//   enforced inside the script exactly as for direct calls. A
//   refused call (incl. hook timeout, fail-closed) throws inside
//   the script with the refusal named; uncaught, it ends the script
//   with that refusal as the result.
// - Budgets: script size, tool-call count, wall-clock, output size.
//   Output is secret-redacted; intermediate tool notes never return
//   to model context, only the per-call ledger (verb + status).

import { redact } from "../../anubis/src/redact.ts";
import { spawnCommand, type CommandContext } from "./sandbox.ts";

export const CODE_MODE_MAX_SCRIPT_BYTES = 64 * 1024;
export const CODE_MODE_DEFAULT_MAX_CALLS = 32;
export const CODE_MODE_MAX_CALLS_CAP = 128;
export const CODE_MODE_DEFAULT_TIMEOUT_MS = 30_000;
export const CODE_MODE_MAX_TIMEOUT_MS = 120_000;
export const CODE_MODE_OUTPUT_CAP_BYTES = 32 * 1024;
/** Host-side NDJSON protocol line cap (PROVISIONAL): the child is
 * model-authored code — a line with no newline must not accumulate
 * unbounded in the host. Legit lines: tool call (script <=64KiB
 * source) or done output (child-capped, host output cap 32KiB). */
export const CODE_MODE_LINE_CAP_BYTES = 1024 * 1024;
/** Call messages tolerated past the budget before the child is
 * treated as flooding the protocol and killed (PROVISIONAL). */
export const CODE_MODE_CALL_FLOOD_SLACK = 1024;
const NOTE_CAP_BYTES = 256 * 1024;

export interface CodeCallLedgerEntry {
  index: number;
  verb: string;
  status: "ok" | "refused" | "error";
  summary: string;
}

export interface CodeModeResult {
  ok: boolean;
  /** Script output (redacted, capped). Empty on refusal. */
  output: string;
  /** Named refusal/error when ok=false. */
  refusal?: string;
  ledger: CodeCallLedgerEntry[];
  sandbox?: string;
}

export type CodeToolCaller = (text: string) => Promise<{ done: boolean; note: string }>;

export interface CodeModeOptions {
  maxCalls?: number;
  timeoutMs?: number;
}

/**
 * Blank out string literals and comments (keeping newlines and
 * template-literal ${...} expressions, which are real code) so the
 * classifier scans code, not prose: tool("GREP process") is fine,
 * `${process.env.X}` is not.
 */
export function stripStringsAndComments(source: string): string {
  const out: string[] = [];
  let i = 0;
  const blank = (c: string) => (c === "\n" ? "\n" : " ");
  while (i < source.length) {
    const c = source[i]!;
    const next = source[i + 1] ?? "";
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") out.push(blank(source[i++]!));
    } else if (c === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) out.push(blank(source[i++]!));
      if (i < source.length) { out.push(" ", " "); i += 2; }
    } else if (c === "'" || c === '"') {
      const quote = c;
      out.push(" ");
      i++;
      while (i < source.length && source[i] !== quote && source[i] !== "\n") {
        if (source[i] === "\\") { out.push(" ", " "); i += 2; }
        else out.push(blank(source[i++]!));
      }
      if (source[i] === quote) { out.push(" "); i++; }
    } else if (c === "`") {
      out.push(" ");
      i++;
      while (i < source.length && source[i] !== "`") {
        if (source[i] === "\\") { out.push(" ", " "); i += 2; }
        else if (source[i] === "$" && source[i + 1] === "{") {
          // Template expression is code: keep it (nested braces counted).
          out.push("$", "{");
          i += 2;
          let depth = 1;
          while (i < source.length && depth > 0) {
            const ch = source[i]!;
            if (ch === "{") depth++;
            else if (ch === "}") depth--;
            if (depth > 0) out.push(ch);
            else out.push("}");
            i++;
          }
        } else out.push(blank(source[i++]!));
      }
      if (source[i] === "`") { out.push(" "); i++; }
    } else {
      out.push(c);
      i++;
    }
  }
  return out.join("");
}

const FORBIDDEN: Array<{ name: string; pattern: RegExp; why: string }> = [
  { name: "import", pattern: /\bimport\b/, why: "scripts compose tool() calls; they do not load modules" },
  { name: "require", pattern: /\brequire\b/, why: "scripts compose tool() calls; they do not load modules" },
  { name: "process", pattern: /\bprocess\b/, why: "no host process access inside a code script" },
  { name: "Bun", pattern: /\bBun\b/, why: "no runtime API access inside a code script" },
  { name: "Deno", pattern: /\bDeno\b/, why: "no runtime API access inside a code script" },
  { name: "globalThis", pattern: /\bglobalThis\b/, why: "no global-object access inside a code script" },
  { name: "fetch", pattern: /\bfetch\b/, why: "network goes through the WEBFETCH tool, gated per call" },
  { name: "XMLHttpRequest", pattern: /\bXMLHttpRequest\b/, why: "network goes through the WEBFETCH tool, gated per call" },
  { name: "WebSocket", pattern: /\bWebSocket\b/, why: "network goes through the WEBFETCH tool, gated per call" },
  { name: "Worker", pattern: /\bWorker\b/, why: "scripts do not spawn workers" },
  { name: "eval", pattern: /\beval\b/, why: "no nested code evaluation inside a code script" },
  { name: "Function constructor", pattern: /\bFunction\b/, why: "no nested code evaluation inside a code script" },
  { name: "constructor access", pattern: /\.constructor\b/, why: "constructor escapes are refused" },
  { name: "__proto__ access", pattern: /__proto__/, why: "prototype escapes are refused" },
  { name: "getPrototypeOf", pattern: /\bgetPrototypeOf\b/, why: "prototype escapes are refused" },
  { name: "setPrototypeOf", pattern: /\bsetPrototypeOf\b/, why: "prototype escapes are refused" },
  { name: "Reflect", pattern: /\bReflect\b/, why: "reflection escapes are refused" },
  { name: "Proxy", pattern: /\bProxy\b/, why: "proxy escapes are refused" },
];

/** Pre-run classifier review. Refusals name the construct. */
export function classifyCodeScript(source: unknown): { ok: true } | { ok: false; refusal: string } {
  if (typeof source !== "string" || !source.trim()) {
    return { ok: false, refusal: "code script is empty — emit a JS script that calls tool(\"...\") and returns its result" };
  }
  if (new TextEncoder().encode(source).length > CODE_MODE_MAX_SCRIPT_BYTES) {
    return { ok: false, refusal: `code script exceeds the ${CODE_MODE_MAX_SCRIPT_BYTES}-byte cap — split it into smaller scripts` };
  }
  const code = stripStringsAndComments(source);
  for (const rule of FORBIDDEN) {
    if (rule.pattern.test(code)) {
      return { ok: false, refusal: `code script refused by classifier review: '${rule.name}' is not allowed (${rule.why})` };
    }
  }
  return { ok: true };
}

// Child bootstrap: JSON-lines protocol on stdin/stdout.
// Host -> child: {type:"script",source} then {type:"result",id,ok,note|error}
// Child -> host: {type:"call",id,text} then {type:"done",output} | {type:"error",message}
const BOOTSTRAP = [
  "const pending = new Map();",
  "let nextId = 0;",
  "let buffer = '';",
  "const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
  "const logs = []; let logChars = 0; let logsDropped = 0;",
  "const pushLog = (line) => { if (logChars + line.length > 16000) { logsDropped++; return; } logChars += line.length; logs.push(line); };",
  "const fakeConsole = { log: (...a) => pushLog(a.map(String).join(' ')), error: (...a) => pushLog(a.map(String).join(' ')), warn: (...a) => pushLog(a.map(String).join(' ')) };",
  "function tool(text) {",
  "  return new Promise((resolve, reject) => {",
  "    const id = ++nextId;",
  "    pending.set(id, { resolve, reject });",
  "    send({ type: 'call', id, text: String(text) });",
  "  });",
  "}",
  "async function run(source) {",
  "  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;",
  "  const fn = new AsyncFunction('tool', 'console', 'process', 'Bun', 'Deno', 'globalThis', 'fetch', 'require', '\"use strict\";\\n' + source);",
  "  const value = await fn(tool, fakeConsole, undefined, undefined, undefined, undefined, undefined, undefined);",
  "  let rendered = '';",
  "  if (typeof value === 'string') rendered = value;",
  "  else if (value !== undefined) { try { rendered = JSON.stringify(value, null, 2) ?? String(value); } catch { rendered = String(value); } }",
  "  if (rendered.length > 16000) rendered = rendered.slice(0, 16000) + '\\n[code-mode: script output truncated in child]';",
  "  if (logsDropped) logs.push('[code-mode: ' + logsDropped + ' log line(s) dropped past the log cap]');",
  "  return [...logs, ...(rendered ? [rendered] : [])].join('\\n');",
  "}",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => {",
  "  buffer += chunk;",
  "  if (buffer.length > 4194304) process.exit(1);",
  "  let idx;",
  "  while ((idx = buffer.indexOf('\\n')) >= 0) {",
  "    const line = buffer.slice(0, idx);",
  "    buffer = buffer.slice(idx + 1);",
  "    if (!line.trim()) continue;",
  "    let msg;",
  "    try { msg = JSON.parse(line); } catch { continue; }",
  "    if (msg.type === 'script') {",
  "      run(msg.source).then(",
  "        (output) => { send({ type: 'done', output }); process.exit(0); },",
  "        (err) => { send({ type: 'error', message: String(err && err.message ? err.message : err) }); process.exit(0); },",
  "      );",
  "    } else if (msg.type === 'result') {",
  "      const entry = pending.get(msg.id);",
  "      if (!entry) continue;",
  "      pending.delete(msg.id);",
  "      if (msg.ok) entry.resolve(msg.note);",
  "      else entry.reject(new Error(msg.error));",
  "    }",
  "  }",
  "});",
].join("\n");

function verbOf(text: string): string {
  return text.trim().match(/^([A-Za-z_]+)\b/)?.[1]?.toLowerCase() ?? "?";
}

function summarize(text: string, cap = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
}

/**
 * Run one ephemeral code script. `callTool` is the host tool gate —
 * every inner call goes through it (permissions/hooks/subset live
 * there, not here). Never throws: every failure is a named refusal
 * with the ledger of calls that did run.
 */
export async function runCodeScript(
  ctx: CommandContext,
  source: string,
  callTool: CodeToolCaller,
  opts: CodeModeOptions = {},
): Promise<CodeModeResult> {
  const classified = classifyCodeScript(source);
  if (!classified.ok) return { ok: false, output: "", refusal: classified.refusal, ledger: [] };
  const maxCalls = Math.min(Math.max(1, Math.floor(opts.maxCalls ?? CODE_MODE_DEFAULT_MAX_CALLS)), CODE_MODE_MAX_CALLS_CAP);
  const timeoutMs = Math.min(Math.max(100, Math.floor(opts.timeoutMs ?? CODE_MODE_DEFAULT_TIMEOUT_MS)), CODE_MODE_MAX_TIMEOUT_MS);
  const ledger: CodeCallLedgerEntry[] = [];
  let calls = 0;
  let overBudgetRecorded = false;

  let managed;
  try {
    managed = spawnCommand(ctx, ["bun", "-e", BOOTSTRAP], { tool: "code", timeoutMs });
  } catch (error) {
    return { ok: false, output: "", refusal: `code script could not start: ${String(error instanceof Error ? error.message : error)}`, ledger };
  }
  const proc = managed.process;
  let stderr = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk: string) => { if (stderr.length < 8192) stderr += chunk.slice(0, 8192 - stderr.length); });

  const outcome = await new Promise<{ kind: "done"; output: string } | { kind: "error"; message: string } | { kind: "exit" }>((resolve) => {
    let settled = false;
    const settle = (value: { kind: "done"; output: string } | { kind: "error"; message: string } | { kind: "exit" }) => {
      if (!settled) { settled = true; resolve(value); }
    };
    let buffer = "";
    let callMessages = 0;
    const protocolError = (message: string) => {
      buffer = "";
      settle({ kind: "error", message });
      managed.stop();
    };
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      if (settled) return;
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        if (idx > CODE_MODE_LINE_CAP_BYTES) {
          protocolError(`code script protocol line exceeds the ${CODE_MODE_LINE_CAP_BYTES}-byte cap — return less, filter inside the script`);
          return;
        }
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg: { type?: string; id?: number; text?: string; output?: string; message?: string };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type === "call" && typeof msg.id === "number") {
          if (++callMessages > maxCalls + CODE_MODE_CALL_FLOOD_SLACK) {
            protocolError(`code script flooded the tool-call protocol (>${maxCalls + CODE_MODE_CALL_FLOOD_SLACK} call messages) and was killed`);
            return;
          }
          const id = msg.id;
          const text = typeof msg.text === "string" ? msg.text : "";
          void (async () => {
            const reply = (payload: Record<string, unknown>) => {
              try { proc.stdin.write(`${JSON.stringify({ type: "result", id, ...payload })}\n`); } catch { /* child gone */ }
            };
            calls++;
            const verb = verbOf(text);
            if (calls > maxCalls) {
              if (!overBudgetRecorded) { overBudgetRecorded = true; ledger.push({ index: calls, verb, status: "refused", summary: `call budget ${maxCalls} exhausted` }); }
              reply({ ok: false, error: `code-mode call budget exhausted (${maxCalls} tool calls per script) — return what you have or emit a new script` });
              return;
            }
            if (!text.trim()) {
              ledger.push({ index: calls, verb, status: "refused", summary: "empty tool call" });
              reply({ ok: false, error: "tool() called with empty text — pass one tool call, e.g. tool(\"READ path\")" });
              return;
            }
            if (/^CODE\b/i.test(text.trim())) {
              ledger.push({ index: calls, verb, status: "refused", summary: "nested CODE refused" });
              reply({ ok: false, error: "nested CODE inside a code script is refused — compose tool() calls directly" });
              return;
            }
            try {
              const result = await callTool(text);
              if (result.done) {
                ledger.push({ index: calls, verb, status: "refused", summary: "DONE inside script refused" });
                reply({ ok: false, error: "DONE inside a code script is refused — return the script result, then finish with DONE" });
                return;
              }
              const refused = result.note.startsWith("Error:") || result.note.startsWith("RA permission denied");
              ledger.push({ index: calls, verb, status: refused ? "refused" : "ok", summary: summarize(result.note) });
              if (refused) reply({ ok: false, error: result.note });
              else {
                const note = result.note.length > NOTE_CAP_BYTES
                  ? `${result.note.slice(0, NOTE_CAP_BYTES)}\n[RA code-mode: tool note truncated at ${NOTE_CAP_BYTES} bytes]`
                  : result.note;
                reply({ ok: true, note });
              }
            } catch (error) {
              const message = String(error instanceof Error ? error.message : error);
              ledger.push({ index: calls, verb, status: "error", summary: summarize(message) });
              reply({ ok: false, error: message });
            }
          })();
        } else if (msg.type === "done") {
          settle({ kind: "done", output: typeof msg.output === "string" ? msg.output : "" });
        } else if (msg.type === "error") {
          settle({ kind: "error", message: typeof msg.message === "string" ? msg.message : "script error" });
        }
      }
      if (!settled && buffer.length > CODE_MODE_LINE_CAP_BYTES) {
        protocolError(`code script protocol line exceeds the ${CODE_MODE_LINE_CAP_BYTES}-byte cap — return less, filter inside the script`);
      }
    });
    void managed.finished.then(() => settle({ kind: "exit" }), () => settle({ kind: "exit" }));
    try { proc.stdin.write(`${JSON.stringify({ type: "script", source })}\n`); }
    catch { settle({ kind: "exit" }); }
  });

  const finished = await managed.finished.catch(() => ({ code: null, signal: null, timedOut: false }));
  try { proc.stdin.end(); } catch { /* already closed */ }
  managed.stop();

  if (finished.timedOut) {
    return {
      ok: false, output: "", ledger, sandbox: managed.sandbox,
      refusal: `code script timed out after ${timeoutMs}ms and was killed (${calls} tool call(s) had run) — narrow the script or raise the budget`,
    };
  }
  if (outcome.kind === "error") {
    return { ok: false, output: "", ledger, sandbox: managed.sandbox, refusal: redact(outcome.message).text };
  }
  if (outcome.kind === "exit") {
    const tail = stderr.trim() ? `: ${summarize(redact(stderr).text, 300)}` : "";
    return { ok: false, output: "", ledger, sandbox: managed.sandbox, refusal: `code script exited without a result${tail}` };
  }
  let output = redact(outcome.output).text;
  if (new TextEncoder().encode(output).length > CODE_MODE_OUTPUT_CAP_BYTES) {
    output = `${output.slice(0, CODE_MODE_OUTPUT_CAP_BYTES)}\n[RA code-mode: script output truncated at ${CODE_MODE_OUTPUT_CAP_BYTES} bytes — return less, filter inside the script]`;
  }
  return { ok: true, output, ledger, sandbox: managed.sandbox };
}

/* W1-m render bounds (2026-12-22): ledger rows/verb/status and
 * refusal/output echoed whole, null threw — 10K ledger rows of
 * 10K/10K rendered 200,040,039 chars. Ledger rows 100 / identifier
 * 512 / refusal 2,048 PROVISIONAL mirror prior W1-m slices; output
 * cap is CODE_MODE_OUTPUT_CAP_BYTES + 256 (upstream output already
 * capped there plus its marker line, so normal notes byte-identical); truncation/
 * omission named, already-marked text un-re-truncated, hostile
 * shapes render. */
export const CODE_MODE_RENDER_LEDGER_MAX = 100;
export const CODE_MODE_RENDER_ID_MAX_CHARS = 512;
export const CODE_MODE_RENDER_REFUSAL_MAX_CHARS = 2_048;
const CODE_MODE_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundCodeModeRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && CODE_MODE_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}

/** Model-facing note for a finished script: ledger + output only. */
export function formatCodeModeNote(result: CodeModeResult): string {
  const res: any = result ?? {};
  const ledger: any[] = Array.isArray(res.ledger) ? res.ledger : [];
  const shown = ledger.slice(0, CODE_MODE_RENDER_LEDGER_MAX);
  const ledgerLine = ledger.length
    ? `[code-mode: ${ledger.length} tool call(s): ${shown.map((e) => `${boundCodeModeRender(e?.verb, "verb", CODE_MODE_RENDER_ID_MAX_CHARS)}:${boundCodeModeRender(e?.status, "status", CODE_MODE_RENDER_ID_MAX_CHARS)}`).join(", ")}${ledger.length > shown.length ? `, …and ${ledger.length - shown.length} more omitted in render (${CODE_MODE_RENDER_LEDGER_MAX}-row cap)` : ""}]`
    : "[code-mode: 0 tool calls]";
  if (!res.ok) return `Error: ${res.refusal ? boundCodeModeRender(res.refusal, "refusal", CODE_MODE_RENDER_REFUSAL_MAX_CHARS) : "code script failed"}\n${ledgerLine}`;
  const output = res.output ? boundCodeModeRender(res.output, "output", CODE_MODE_OUTPUT_CAP_BYTES + 256) : "";
  return output ? `${output}\n${ledgerLine}` : ledgerLine;
}
