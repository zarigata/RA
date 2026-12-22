// Diagnostics — run the language's compiler/linter after an edit and return
// errors/warnings. A pragmatic LSP-equivalent: auto-detect language, run the
// check, feed diagnostics back into the agent loop.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_OUTPUT_TAIL_MAX, runCommand, type CommandContext, type CommandResult } from "./sandbox.ts";

export interface Diagnostic {
  file: string;
  line?: number;
  severity: "error" | "warning";
  message: string;
}

/** Map a file extension to a check command (run in the project cwd). */
export function checkCommandFor(file: string): { cmd: string; args: string[] } | null {
  if (/\.(ts|tsx)$/.test(file)) return { cmd: "bunx", args: ["tsc", "--noEmit"] };
  if (/\.py$/.test(file)) return { cmd: "python3", args: ["-m", "py_compile", file] };
  if (/\.go$/.test(file)) return { cmd: "go", args: ["vet", "./..."] };
  if (/\.rs$/.test(file)) return { cmd: "cargo", args: ["check"] };
  if (/\.(js|jsx)$/.test(file)) return { cmd: "node", args: ["--check", file] };
  return null;
}

/** Diagnostics bounds (PROVISIONAL): compiler output is untrusted
 * volume — a spewing check must not flood agent context, and every
 * cap names what it dropped (W1-m truncation honesty). */
export const DIAGNOSTICS_MAX = 100;
export const DIAGNOSTIC_MESSAGE_MAX = 500;
const DIAGNOSTIC_EXCERPT_MAX = 450;

function capDiagnosticMessage(message: string): string {
  if (typeof message !== "string") return "";
  if (message.length <= DIAGNOSTIC_MESSAGE_MAX) return message;
  return `${message.slice(0, DIAGNOSTIC_MESSAGE_MAX)}… [message truncated: ${message.length} chars total]`;
}

/** Cap a diagnostic list at DIAGNOSTICS_MAX + one named omission marker. */
export function capDiagnostics(diags: Diagnostic[], file: string): Diagnostic[] {
  const capped = diags.map((d) => ({ ...d, message: capDiagnosticMessage(d.message) }));
  if (capped.length <= DIAGNOSTICS_MAX) return capped;
  return [
    ...capped.slice(0, DIAGNOSTICS_MAX),
    { file, severity: "warning", message: `[diagnostics truncated: showing first ${DIAGNOSTICS_MAX} of ${capped.length} parsed diagnostics — fix these and re-run to see the rest]` },
  ];
}

/** Parse a compiler/linter stderr into structured diagnostics. */
export function parseDiagnostics(stderr: string, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const line of stderr.split("\n")) {
    // TypeScript: file.ts(12,3): error TS2304: Cannot find name 'x'.
    const ts = line.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+(.+)$/);
    if (ts) {
      out.push({ file: ts[1], line: Number(ts[2]), severity: ts[4] === "error" ? "error" : "warning", message: ts[5] });
      continue;
    }
    // Python: File "x.py", line 3  /  SyntaxError: ...
    const py = line.match(/^\s*File "(.+?)", line (\d+)/);
    if (py) {
      out.push({ file: py[1], line: Number(py[2]), severity: "error", message: line });
      continue;
    }
    // Go: ./x.go:12:3: undefined: foo
    const go = line.match(/^(.+?\.go):(\d+):(\d+):\s*(.+)$/);
    if (go) {
      out.push({ file: go[1], line: Number(go[2]), severity: "error", message: go[4] });
      continue;
    }
    // Generic: file:line: message
    const generic = line.match(/^(.+?):(\d+):\s*(error|warning):?\s*(.+)$/i);
    if (generic) {
      out.push({ file: generic[1], line: Number(generic[2]), severity: generic[3].toLowerCase() === "error" ? "error" : "warning", message: generic[4] });
    }
  }
  return capDiagnostics(out, file);
}

/**
 * Turn a check command's captured output into diagnostics, honestly:
 * both streams are parsed (stderr noise never hides stdout errors,
 * duplicates collapse), a tail-sliced capture names that early
 * diagnostics may be missing, a timeout is named incomplete, and the
 * unparseable-failure fallback is a bounded named excerpt — never a
 * silent 100k dump or a tail presented as the whole output.
 */
export function diagnosticsFromCommandResult(
  result: Pick<CommandResult, "code" | "stdout" | "stderr" | "stdoutTruncated" | "stderrTruncated" | "timedOut">,
  file: string,
): Diagnostic[] {
  const notes: Diagnostic[] = [];
  for (const stream of ["stderr", "stdout"] as const) {
    if (result[`${stream}Truncated`]) {
      notes.push({ file, severity: "warning", message: `[diagnostic output truncated: ${stream} exceeded the ${COMMAND_OUTPUT_TAIL_MAX}-char capture cap, earliest output dropped — early diagnostics may be missing; this list is parsed from the tail only]` });
    }
  }
  if (result.timedOut) {
    notes.push({ file, severity: "error", message: "[diagnostic check timed out — diagnostics may be incomplete]" });
  }
  const seen = new Set<string>();
  const parsed: Diagnostic[] = [];
  for (const text of [result.stderr, result.stdout]) {
    if (!text) continue;
    for (const d of parseDiagnostics(text, file)) {
      const key = `${d.file}|${d.line ?? ""}|${d.severity}|${d.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      parsed.push(d);
    }
  }
  const real = parsed.filter((d) => !d.message.startsWith("[diagnostics truncated:"));
  if (result.code !== 0 && !result.timedOut && !real.length) {
    const raw = (result.stderr || result.stdout).trim();
    const message = !raw
      ? `Diagnostic command exited ${result.code}`
      : raw.length <= DIAGNOSTIC_EXCERPT_MAX
        ? raw
        : `[excerpt truncated: showing last ${DIAGNOSTIC_EXCERPT_MAX} of ${raw.length} chars] …${raw.slice(-DIAGNOSTIC_EXCERPT_MAX)}`;
    parsed.push({ file, severity: "error", message });
  }
  // Honesty notes first so a display cap can never hide them.
  return [...notes, ...capDiagnostics(parsed, file)];
}

/** Run diagnostics for a file. Returns structured diagnostics (empty if clean). */
export async function diagnoseFile(cwd: string, file: string, context: CommandContext = { cwd }): Promise<Diagnostic[]> {
  const check = checkCommandFor(file);
  if (!check) return [];
  const abs = join(cwd, file);
  if (!existsSync(abs)) return [];

  try {
    const result = await runCommand(context, [check.cmd, ...check.args], { tool: "diagnose", timeoutMs: 30000 });
    return diagnosticsFromCommandResult(result, file);
  } catch (error) {
    context.signal?.throwIfAborted();
    return [{ file, severity: "error", message: `Diagnostic check failed: ${String(error)}` }];
  }
}

/** Format diagnostics for agent context. */
/** File-field cap (W1-m residual, PROVISIONAL): the message was
 *  capped but file/severity/line echoed whole — 1,065,751 chars on
 *  101 x 10K-char files, proven live 2026-12-22. */
export const DIAGNOSTIC_FILE_MAX = 512;

function capDiagnosticField(value: unknown, max: number, label: string): string {
  const text = typeof value === "string" ? value : "";
  if (text.length <= max) return text;
  if (text.length <= 8192 && /\[truncated in render: \d+ chars total\]$/.test(text)) return text;
  return `${text.slice(0, max)}… [${label} truncated in render: ${text.length} chars total]`;
}

export function formatDiagnostics(diags: Diagnostic[]): string {
  const list = (Array.isArray(diags) ? diags : []).filter(
    (d) => !!d && typeof d === "object",
  );
  if (!list.length) return "(no diagnostics)";
  const shown = list.slice(0, DIAGNOSTICS_MAX + 1);
  const lines = shown.map(
    (d) =>
      `${capDiagnosticField(d.file, DIAGNOSTIC_FILE_MAX, "file")}${typeof d.line === "number" && Number.isFinite(d.line) && d.line ? `:${d.line}` : ""}: ${capDiagnosticField(d.severity, 32, "severity")}: ${capDiagnosticMessage(d.message)}`,
  );
  if (list.length > shown.length) lines.push(`…and ${list.length - shown.length} more diagnostics not shown.`);
  return lines.join("\n");
}

// ── LSP Server Protocol (minimal JSON-RPC over stdio) ──

/** LSP server configuration: which command to spawn and which languages it covers. */
export interface LspServerConfig {
  /** Spawn command for the language server. */
  command: string;
  args?: string[];
  /** File extensions this server handles (e.g. ["ts", "tsx", "js"]). */
  extensions: string[];
  /** Root URI for the workspace (defaults to cwd). */
  rootUri?: string;
}

/** Built-in LSP server configs for common languages. */
export const BUILTIN_LSP_SERVERS: LspServerConfig[] = [
  { command: "typescript-language-server", args: ["--stdio"], extensions: ["ts", "tsx", "js", "jsx"] },
  { command: "pylsp", extensions: ["py"] },
  { command: "gopls", extensions: ["go"] },
  { command: "rust-analyzer", extensions: ["rs"] },
];

/** Find an LSP server config for a given file extension. */
export function findLspServer(file: string, servers: LspServerConfig[] = BUILTIN_LSP_SERVERS): LspServerConfig | null {
  const ext = file.split(".").pop()?.toLowerCase();
  if (!ext) return null;
  return servers.find((s) => s.extensions.includes(ext)) ?? null;
}

/** LSP protocol bounds (PROVISIONAL): a language server is a child
 * process, not trusted input — an unterminated header or a huge
 * declared Content-Length must not accumulate without limit. */
export const LSP_MAX_HEADER_BYTES = 8 * 1024;
export const LSP_MAX_BODY_BYTES = 16 * 1024 * 1024;

/**
 * Byte-accurate LSP message parser (Content-Length is BYTES; the old
 * string buffer compared it against JS char length, mis-slicing any
 * multi-byte body, and grew unbounded on a spewing/stuck server).
 * Throws a named Error on any bound/protocol violation; malformed
 * JSON bodies are skipped (bounded, so skipping is safe).
 */
export class LspMessageParser {
  private buf = new Uint8Array(0);
  constructor(
    private maxHeaderBytes: number = LSP_MAX_HEADER_BYTES,
    private maxBodyBytes: number = LSP_MAX_BODY_BYTES,
  ) {}
  get bufferedBytes(): number { return this.buf.length; }
  push(chunk: Uint8Array): unknown[] {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf); merged.set(chunk, this.buf.length);
    this.buf = merged;
    const out: unknown[] = [];
    while (true) {
      const headerEnd = indexOfHeaderEnd(this.buf);
      if (headerEnd < 0) {
        if (this.buf.length > this.maxHeaderBytes) {
          throw new Error(`LSP protocol error: header exceeds ${this.maxHeaderBytes}-byte cap without terminating`);
        }
        break;
      }
      if (headerEnd > this.maxHeaderBytes) {
        throw new Error(`LSP protocol error: header exceeds ${this.maxHeaderBytes}-byte cap`);
      }
      const headers = new TextDecoder().decode(this.buf.subarray(0, headerEnd));
      const lengthMatch = headers.match(/Content-Length:\s*(\d+)\s*(?:\r\n|$)/i);
      if (!lengthMatch) throw new Error("LSP protocol error: missing or invalid Content-Length header");
      const length = Number(lengthMatch[1]);
      if (!Number.isSafeInteger(length) || length > this.maxBodyBytes) {
        throw new Error(`LSP protocol error: declared Content-Length ${lengthMatch[1]} exceeds ${this.maxBodyBytes}-byte cap`);
      }
      const bodyStart = headerEnd + 4;
      if (this.buf.length < bodyStart + length) break;
      const body = new TextDecoder().decode(this.buf.subarray(bodyStart, bodyStart + length));
      this.buf = this.buf.slice(bodyStart + length);
      try { out.push(JSON.parse(body)); } catch { /* malformed body skipped */ }
    }
    return out;
  }
}

function indexOfHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

/** LSP client — connects to a language server over stdio JSON-RPC. */
export class LspClient {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private parser = new LspMessageParser();
  private initialized = false;
  private closed = false;

  constructor(private config: LspServerConfig, private cwd: string) {}

  /** Fail the client: reject every pending request by name, kill the server. */
  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.initialized = false;
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    this.pending.clear();
    try { this.proc?.kill(); } catch { /* already gone */ }
    this.proc = null;
  }

  async start(): Promise<void> {
    try {
      this.proc = Bun.spawn({
        cmd: [this.config.command, ...(this.config.args ?? [])],
        cwd: this.cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch {
      throw new Error(`LSP server '${this.config.command}' not found or failed to start`);
    }
    const proc = this.proc;
    // Drain stderr (discard): an undrained pipe blocks a chatty server.
    void (async () => {
      try {
        const reader = proc.stderr.getReader();
        while (true) { const { done } = await reader.read(); if (done) break; }
      } catch { /* server gone */ }
    })();
    void (async () => {
      try {
        const reader = proc.stdout.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const msg of this.parser.push(value)) {
            const m = msg as { id?: unknown; result?: unknown };
            if (typeof m?.id === "number" && this.pending.has(m.id)) {
              const entry = this.pending.get(m.id)!;
              this.pending.delete(m.id);
              clearTimeout(entry.timer);
              entry.resolve(m.result);
            }
          }
        }
        this.fail(new Error(`LSP server '${this.config.command}' closed its output`));
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    })();

    // Initialize handshake
    const rootUri = this.config.rootUri ?? `file://${this.cwd}`;
    await this.request("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: { textDocument: { publishDiagnostics: {} } },
      workspaceFolders: [{ uri: rootUri, name: "workspace" }],
    });
    await this.notify("initialized", {});
    this.initialized = true;
  }

  private send(msg: unknown): void {
    if (!this.proc) throw new Error("LSP client not started");
    const body = JSON.stringify(msg);
    const header = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`;
    this.proc.stdin.write(header + body);
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`LSP request timed out: ${method}`));
      }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** Open a document in the language server. */
  async openDocument(file: string, content: string): Promise<void> {
    if (!this.initialized) return;
    const uri = `file://${join(this.cwd, file)}`;
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: file.split(".").pop() ?? "plaintext", version: 1, text: content },
    });
  }

  /** Request diagnostics for a file. Returns LSP diagnostic objects. */
  async getDiagnostics(file: string): Promise<Diagnostic[]> {
    if (!this.initialized) return [];
    const uri = `file://${join(this.cwd, file)}`;
    // Some servers support textDocument/diagnostic (pull mode)
    try {
      const result = await this.request("textDocument/diagnostic", { textDocument: { uri } });
      const items = (result as { items?: Array<{ message: string; severity?: number; range?: { start: { line: number } } }> })?.items ?? [];
      return capDiagnostics(items.map((item) => ({
        file,
        line: item.range?.start.line ? item.range.start.line + 1 : undefined,
        severity: item.severity === 1 ? "error" as const : "warning" as const,
        message: typeof item.message === "string" ? item.message : String(item.message ?? ""),
      })), file);
    } catch {
      // Server doesn't support pull diagnostics — rely on push notifications
      return [];
    }
  }

  /** textDocument/definition at a position (P8 W1-M10). */
  async definition(file: string, line: number, character: number): Promise<Array<{ file: string; line: number; character: number }>> {
    if (!this.initialized) return [];
    const uri = `file://${join(this.cwd, file)}`;
    const result = await this.request("textDocument/definition", {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, character) },
    });
    return normalizeLspLocations(result, this.cwd);
  }

  /** textDocument/references at a position (P8 W1-M10). */
  async references(file: string, line: number, character: number): Promise<Array<{ file: string; line: number; character: number }>> {
    if (!this.initialized) return [];
    const uri = `file://${join(this.cwd, file)}`;
    const result = await this.request("textDocument/references", {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, character) },
      context: { includeDeclaration: true },
    });
    return normalizeLspLocations(result, this.cwd);
  }

  async close(): Promise<void> {
    const proc = this.proc;
    if (proc) {
      try { this.notify("shutdown", null); } catch { /* */ }
      try { this.notify("exit", null); } catch { /* */ }
    }
    this.fail(new Error("LSP client closed"));
    try { proc?.kill(); } catch { /* already gone */ }
    this.initialized = false;
  }
}

/** Normalize LSP Location | Location[] | LocationLink[] results (pure). */
export function normalizeLspLocations(result: unknown, cwd: string): Array<{ file: string; line: number; character: number }> {
  const items = Array.isArray(result) ? result : result ? [result] : [];
  const out: Array<{ file: string; line: number; character: number }> = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const it = item as Record<string, unknown>;
    const uri = typeof it.uri === "string" ? it.uri : typeof it.targetUri === "string" ? it.targetUri : null;
    const range = (it.range ?? it.targetRange ?? it.targetSelectionRange) as { start?: { line?: number; character?: number } } | undefined;
    if (!uri) continue;
    const file = uri.startsWith("file://") ? uri.slice(7).replace(cwd.endsWith("/") ? cwd : `${cwd}/`, "") : uri;
    out.push({ file, line: (range?.start?.line ?? 0) + 1, character: range?.start?.character ?? 0 });
  }
  return out;
}

/** Check if an LSP server is available for a file type. */
export function hasLspServer(file: string): boolean {
  const config = findLspServer(file);
  if (!config) return false;
  try {
    const proc = Bun.spawn(["which", config.command], { stdout: "ignore", stderr: "ignore" });
    proc.kill();
    // Synchronous optimistic check — we can't await here without making this async
    // Return true for known configs; the LspClient.start() will fail if the binary is missing
    return true;
  } catch {
    return false;
  }
}
