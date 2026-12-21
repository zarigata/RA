// Deterministic verifiers for external benchmark suites (Wave 5).
// Every check runs the generated code against the suite's own asserts in a
// sandboxed subprocess with a hard timeout — no network, no LLM in the loop.

import { writeFileSync, rmSync, mkdirSync, cpSync, lstatSync } from "node:fs";
import { readDirNamesBounded, scanDirBounded } from "../../server/bounded-dir.ts";
import { readTextFileBounded } from "../../server/bounded-json.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import type { ExternalTask } from "./tasks.ts";
import { resolveProcTimeoutMs } from "../../proc-output.ts";

export interface VerifyOutcome {
  passed: boolean;
  reason: string | null;
  /** Failure bucket: syntax | wrong-logic | timeout | output-limit | harness | none */
  failure: "none" | "syntax" | "wrong-logic" | "timeout" | "output-limit" | "harness";
}

const PY = process.env.RA_BENCH_PYTHON ?? "python3";
/** PROVISIONAL cap for agent-written solution.py (W1-m residual). */
export const SOLUTION_MAX_BYTES = 1024 * 1024;
/** PROVISIONAL caps for polyglot scratch copies (W1-m residual). */
export const POLYGLOT_COPY_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const POLYGLOT_COPY_TOTAL_MAX_BYTES = 16 * 1024 * 1024;
/** PROVISIONAL scan cap (W1-m residual): exercise/scratch dirs are
 *  tens of files; truncated scans refuse as harness failures, never
 *  a false "no test" or a partial-copy verdict. */
export const POLYGLOT_VERIFY_SCAN_MAX = 4096;

/** Extract the first ```python fenced block from prose, else null. */
export function extractPythonCode(text: string): string | null {
  const m = text.match(/```(?:python|py)\s*\n([\s\S]*?)```/);
  if (m) return m[1];
  // Bare fenced block that looks like code — models do this often.
  const bare = text.match(/```\s*\n([\s\S]*?)```/);
  if (bare && /^\s*(def|class|from|import|@)/m.test(bare[1])) return bare[1];
  return null;
}

/** Default per-task verifier timeout. HumanEval/15's tests build multi-MB
 *  strings (inputs up to n≈1e6) — 60s is the empirically safe floor. */
export function defaultTimeoutMs(): number {
  return resolveProcTimeoutMs(Number(process.env.RA_BENCH_TIMEOUT_MS ?? 60_000), 60_000);
}

/** Retained chars per verifier stream (PROVISIONAL, pre-existing cap). */
export const VERIFY_OUTPUT_CAP_CHARS = 100_000;

/**
 * Run `python3 <file>` capturing bounded output; SIGKILL on timeout
 * OR output overflow — reported as separate flags (W1-m: overflow
 * used to set the same `killed` flag, so a 60 ms spew was labelled
 * "timeout" in the failure taxonomy). Retention is hard-capped
 * during accumulation, not sliced at close: chunks arriving after
 * the kill is sent are counted as overflow, never appended.
 */
export function runPython(
  file: string,
  opts: { timeoutMs?: number } = {},
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; outputOverflow: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(PY, [file], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false, outputOverflow = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, resolveProcTimeoutMs(opts.timeoutMs, defaultTimeoutMs()));
    const collect = (get: () => string, set: (s: string) => void) => (d: Buffer) => {
      const room = VERIFY_OUTPUT_CAP_CHARS - get().length;
      if (d.length > room) {
        if (room > 0) set(get() + d.toString("utf8", 0, room));
        if (!outputOverflow) { outputOverflow = true; child.kill("SIGKILL"); }
      } else {
        set(get() + d.toString("utf8"));
      }
    };
    child.stdout.on("data", collect(() => stdout, (s) => { stdout = s; }));
    child.stderr.on("data", collect(() => stderr, (s) => { stderr = s; }));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, outputOverflow });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: String(e), timedOut: false, outputOverflow });
    });
  });
}

function outcomeFromResult(
  r: { code: number | null; stderr: string; timedOut: boolean; outputOverflow?: boolean },
): VerifyOutcome {
  if (r.outputOverflow) return { passed: false, reason: `output limit exceeded (${VERIFY_OUTPUT_CAP_CHARS} chars per stream) — verifier killed, not a timeout`, failure: "output-limit" };
  if (r.timedOut) return { passed: false, reason: "timeout", failure: "timeout" };
  if (r.code === 0) return { passed: true, reason: null, failure: "none" };
  return {
    passed: false,
    reason: r.stderr.split("\n").filter(Boolean).slice(-4).join(" | ").slice(0, 300),
    failure: /SyntaxError|IndentationError|TabError|expected an indented block/.test(r.stderr) ? "syntax" : "wrong-logic",
  };
}

let verifierTmpN = 0;
function verifierTmpFile(tag: string): string {
  return join(tmpdir(), `ra-ext-${tag}-${process.pid}-${Date.now()}-${verifierTmpN++}.py`);
}

/**
 * HumanEval+ / MBPP+ core: candidate code + suite's own test harness in one
 * file, run in a subprocess. For HumanEval+ the candidate's solution.py is
 * appended AFTER the task prompt (the prompt ends mid-function — the model is
 * told to reproduce the signature — so the file alone may not be valid Python).
 */
export async function verifyPythonHarness(
  prelude: string,
  candidate: string,
  testCode: string,
): Promise<VerifyOutcome> {
  const file = verifierTmpFile("verify");
  // UTF-8 header: HE+ tasks embed non-ASCII docstrings (py3.9 needs the decl).
  writeFileSync(file, "# -*- coding: utf-8 -*-\n" + prelude + "\n" + candidate + "\n\n" + testCode + "\n");
  const r = await runPython(file);
  rmSync(file, { force: true });
  return outcomeFromResult(r);
}

/** Verify one task's post-run scratch dir. Falls back to fenced-block
 *  extraction from the agent transcript when solution.py is missing/empty —
 *  models sometimes answer in prose instead of using the write tool. */
export async function verifyExternalTask(
  task: ExternalTask,
  cwd: string,
  agentText?: string,
): Promise<VerifyOutcome> {
  const solutionPath = join(cwd, "solution.py");
  // W1-m residual (2026-12-20): agent-written solution was read whole
  // unbounded (fifo blocked, huge file OOM'd). Cap PROVISIONAL;
  // oversize/non-file is a named harness failure, never a pass and
  // never silently swapped for transcript extraction. Missing/empty
  // keeps the transcript fallback below.
  const bounded = readTextFileBounded(solutionPath, SOLUTION_MAX_BYTES);
  if (!bounded.ok && bounded.reason !== "missing") {
    return { passed: false, reason: `solution.py ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${SOLUTION_MAX_BYTES})` : "not a readable file"}`, failure: "harness" };
  }
  let solution = bounded.ok ? bounded.text : "";
  if (!solution.trim()) {
    const extracted = agentText ? extractPythonCode(agentText) : null;
    if (extracted) solution = extracted;
    else return { passed: false, reason: "solution.py missing/empty", failure: "harness" };
  }

  if (task.raw?.heplus) {
    const { prompt, test, entry_point } = task.raw.heplus;
    return verifyPythonHarness(prompt, solution, test + `\n\ncheck(${entry_point})\n`);
  }
  if (task.raw?.mbpp) {
    const { test_imports, test_list } = task.raw.mbpp;
    return verifyPythonHarness("", solution, [...test_imports, ...test_list].join("\n"));
  }
  if (task.raw?.polyglot && task.suite === "polyglot-py") {
    // polyglotCheck handles the pristine-test run (needs the practice dir);
    // reaching here means the orchestrator didn't route it — explicit miss.
    return { passed: false, reason: "polyglot verify requires practiceDir", failure: "harness" };
  }
  return { passed: false, reason: "no verifier payload for task", failure: "harness" };
}


/**
 * Polyglot verifier: run the exercise's PRISTINE test (from the cache, never
 * the scratch copy the agent could have edited) against the agent's
 * implementation files in a throwaway dir.
 */
export async function polyglotCheck(
  practiceDir: string,
  exercise: string,
  scratch: string,
  scanMax: number = POLYGLOT_VERIFY_SCAN_MAX,
): Promise<VerifyOutcome> {
  const src = join(practiceDir, exercise);
  let testFile: string | undefined;
  const srcScan = scanDirBounded(src, scanMax, (f) => {
    if (f.endsWith("_test.py")) { testFile = f; return false; }
  });
  if (!testFile && srcScan.truncated)
    return { passed: false, reason: `exercise directory has more than ${scanMax} entries — too many to scan for _test.py completely`, failure: "harness" };
  if (!testFile) return { passed: false, reason: "no _test.py for exercise", failure: "harness" };
  const tmp = join(tmpdir(), `ra-polyglot-${process.pid}-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  try {
    // Bounded copy (W1-m residual): agent scratch was cpSync'd whole —
    // a huge file/dir/fifo could fill disk or block the verifier.
    // Regular files only, per-file + total caps, refused by name.
    let total = 0;
    const copyBounded = (from: string, to: string): string | null => {
      let st;
      try { st = lstatSync(from); } catch { return `${from} unreadable`; }
      if (!st.isFile()) return null; // dirs/fifos/symlinks never copied
      if (st.size > POLYGLOT_COPY_FILE_MAX_BYTES) return `${from} too large (${st.size} bytes, cap ${POLYGLOT_COPY_FILE_MAX_BYTES})`;
      total += st.size;
      if (total > POLYGLOT_COPY_TOTAL_MAX_BYTES) return `scratch copy exceeds ${POLYGLOT_COPY_TOTAL_MAX_BYTES} bytes total (cap)`;
      cpSync(from, to);
      return null;
    };
    const scratchScan = readDirNamesBounded(scratch, scanMax);
    if (scratchScan.truncated)
      return { passed: false, reason: `polyglot scratch copy refused: scratch directory has more than ${scanMax} entries — partial copy would not be a fair verdict`, failure: "harness" };
    for (const f of scratchScan.names) {
      if (f.endsWith("_test.py")) continue;
      const refusal = copyBounded(join(scratch, f), join(tmp, f));
      if (refusal) return { passed: false, reason: `polyglot scratch copy refused: ${refusal}`, failure: "harness" };
    }
    const testRefusal = copyBounded(join(src, testFile), join(tmp, testFile));
    if (testRefusal) return { passed: false, reason: `polyglot test copy refused: ${testRefusal}`, failure: "harness" };
    const r = await runPython(join(tmp, testFile), { timeoutMs: 30_000 });
    return outcomeFromResult(r);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
