// Self-healing loop — on test failure, auto-diagnose and retry with diagnostics
// injected (max 3 attempts), then log to BUGS.md if still failing.

import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { diagnoseFile, formatDiagnostics } from "./diagnostics.ts";
import { UsageError } from "./exit-codes.ts";

export interface HealResult {
  attempts: number;
  passed: boolean;
  diagnostics: string[];
  log: string;
}

export interface HealOptions {
  cwd: string;
  /** Files to diagnose when a test fails (relative to cwd). */
  files: string[];
  /** Run the test; return true on pass, false on fail. */
  runTest: () => Promise<boolean>;
  /** Attempt a fix given diagnostics; return true if a change was made. */
  attemptFix: (diagnostics: string) => Promise<boolean>;
  maxAttempts?: number;
  bugsFile?: string;
}

/* W1-m entry bounds (PROVISIONAL, 2026-12-23): junk opts raw-threw
 * TypeError (null opts, junk cwd/files/runTest/attemptFix), hostile
 * getters threw raw, maxAttempts NaN/negative silently ran ZERO
 * attempts yet still wrote a BUGS.md failure entry, 2.5 silently
 * ceil'd to 3, Infinity looped unbounded (diagnose+fix forever),
 * and a 100k-char filename was echoed whole into the log and
 * BUGS.md. Caps mirror prior W1-m: paths 4,096, echoes 512;
 * files 256 and attempts 10 are generous over real use (default 3);
 * joined diagnostics capped with a named truncation. Normal inputs
 * byte-identical. */
export const SELFHEAL_FILES_MAX = 256;
export const SELFHEAL_ATTEMPTS_MAX = 10;
const SELFHEAL_PATH_MAX_CHARS = 4_096;
const SELFHEAL_ECHO_MAX = 512;
const SELFHEAL_DIAG_MAX_CHARS = 65_536;

const echoHeal = (v: string): string =>
  v.length <= SELFHEAL_ECHO_MAX ? v
    : `${v.slice(0, SELFHEAL_ECHO_MAX)}… [truncated: ${v.length} chars exceeds the ${SELFHEAL_ECHO_MAX}-char echo cap]`;

function healPath(v: unknown, name: string): string {
  if (typeof v !== "string" || v.length === 0 || v.length > SELFHEAL_PATH_MAX_CHARS || v.includes("\0")) {
    throw new UsageError(`self-heal ${name} must be a non-empty path string of at most ${SELFHEAL_PATH_MAX_CHARS} chars without NUL (fix: pass a plain filesystem path)`);
  }
  return v;
}

/**
 * Run the test; on failure, diagnose the given files, attempt a fix, and retry.
 * Stops after maxAttempts (default 3). If still failing, appends to BUGS.md.
 */
export async function selfHeal(opts: HealOptions): Promise<HealResult> {
  let raw: Record<string, unknown>;
  try {
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
      throw new UsageError("self-heal options must be an object (fix: pass { cwd, files, runTest, attemptFix })");
    }
    // Read every field exactly once; hostile getters refuse by name.
    raw = {
      cwd: opts.cwd, files: opts.files, runTest: opts.runTest,
      attemptFix: opts.attemptFix, maxAttempts: opts.maxAttempts,
      bugsFile: opts.bugsFile,
    };
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError("self-heal options could not be read (fix: pass plain options { cwd, files, runTest, attemptFix })");
  }
  const cwd = healPath(raw.cwd, "cwd");
  if (!Array.isArray(raw.files)) {
    throw new UsageError("self-heal files must be a list of path strings (fix: pass files as an array, e.g. [\"src/a.ts\"])");
  }
  if (raw.files.length > SELFHEAL_FILES_MAX) {
    throw new UsageError(`self-heal files: ${raw.files.length} given, over the ${SELFHEAL_FILES_MAX}-file cap; refused whole (fix: diagnose the changed files only)`);
  }
  const files = raw.files.map((f, i) => healPath(f, `files[${i}]`));
  if (typeof raw.runTest !== "function") {
    throw new UsageError("self-heal runTest must be a function returning true on pass (fix: pass runTest: async () => boolean)");
  }
  if (typeof raw.attemptFix !== "function") {
    throw new UsageError("self-heal attemptFix must be a function returning true when it changed something (fix: pass attemptFix: async (diagnostics) => boolean)");
  }
  const runTest = raw.runTest as HealOptions["runTest"];
  const attemptFix = raw.attemptFix as HealOptions["attemptFix"];
  let maxAttempts = 3;
  if (raw.maxAttempts !== undefined) {
    if (typeof raw.maxAttempts !== "number" || !Number.isInteger(raw.maxAttempts)
        || raw.maxAttempts < 1 || raw.maxAttempts > SELFHEAL_ATTEMPTS_MAX) {
      throw new UsageError(`self-heal maxAttempts must be a whole number from 1 to ${SELFHEAL_ATTEMPTS_MAX} (fix: pass e.g. maxAttempts: 3, or omit it for the default)`);
    }
    maxAttempts = raw.maxAttempts;
  }
  const bugsFile = raw.bugsFile === undefined ? join(cwd, "BUGS.md") : healPath(raw.bugsFile, "bugsFile");

  const diagnostics: string[] = [];
  let passed = false;
  let attempts = 0;

  for (let i = 0; i < maxAttempts; i++) {
    attempts = i + 1;
    if (await runTest()) {
      passed = true;
      break;
    }
    // Diagnose the changed files.
    const diags: string[] = [];
    for (const f of files) {
      const d = await diagnoseFile(cwd, f);
      if (d.length) diags.push(formatDiagnostics(d));
    }
    let diagText = diags.join("\n");
    if (diagText.length > SELFHEAL_DIAG_MAX_CHARS) {
      diagText = `${diagText.slice(0, SELFHEAL_DIAG_MAX_CHARS)}\n[diagnostics truncated: ${diagText.length} chars exceeds the ${SELFHEAL_DIAG_MAX_CHARS}-char cap — fix these and re-run to see the rest]`;
    }
    diagnostics.push(diagText || "(no diagnostics)");
    if (!diagText) break; // nothing to act on
    const changed = await attemptFix(diagText);
    if (!changed) break; // fix made no change → stop retrying
  }

  let log = "";
  if (!passed) {
    const shown = files.slice(0, 32).map(echoHeal).join(", ");
    const more = files.length > 32 ? `, … (${files.length - 32} more)` : "";
    log = `## Self-heal failure\n\n- attempts: ${attempts}\n- files: ${shown}${more}\n- diagnostics:\n${diagnostics.map((d) => `  ${d}`).join("\n")}\n`;
    try {
      appendFileSync(bugsFile, `\n${log}\n`, "utf-8");
    } catch {
      /* BUGS.md may not be writable; log is still returned */
    }
  }

  return { attempts, passed, diagnostics, log };
}
