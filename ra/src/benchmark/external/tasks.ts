// External benchmark task sources (Wave 5): download-once + parse into a
// uniform ExternalTask shape. Cache lives under benchmarks/.cache/ (gitignored).
// No LLM calls here — pure data plumbing, so offline tests cover it with
// fixture files instead of the network.

import { existsSync, mkdirSync, writeFileSync, rmSync, cpSync, renameSync, statSync } from "node:fs";
import { readDirNamesOrRefuse, scanDirBounded } from "../../server/bounded-dir.ts";
import { readFileBounded, readTextFileBounded } from "../../server/bounded-json.ts";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export const HUMANEVALPLUS_URL =
  "https://github.com/evalplus/humanevalplus_release/releases/download/v0.1.10/HumanEvalPlus-OriginFmt.jsonl.gz";
export const MBPPPLUS_URL =
  "https://github.com/evalplus/mbppplus_release/releases/download/v0.2.0/MbppPlus.jsonl.gz";
export const POLYGLOT_REPO = "https://github.com/Aider-AI/polyglot-benchmark";

/** Uniform task shape; `raw` carries the suite payload the verifier needs. */
export interface ExternalTask {
  suite: string;
  id: string;
  /** Prompt handed to the agent. */
  prompt: string;
  /** Files to seed into the scratch dir before the run (path → content). */
  files?: Record<string, string>;
  /** Suite-specific verifier payload (heplus/mbpp asserts, polyglot stub name). */
  raw?: {
    heplus?: { prompt: string; test: string; entry_point: string };
    mbpp?: { test_imports: string[]; test_list: string[] };
    polyglot?: { stubName: string };
  };
}

export type DownloadFetch = (input: string, init?: RequestInit) => Promise<Response>;
/** PROVISIONAL caps: dataset .gz files are a few MB; 64MiB/120s is headroom, not a target. */
export const DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 120_000;
/** PROVISIONAL scan cap (W1-m residual): real polyglot practice dir
 *  is ~225 exercises, an exercise dir <20 files. A truncated subset
 *  must never present as the complete suite / seeded test set. */
export const POLYGLOT_DIR_SCAN_MAX = 4096;
export class PolyglotDirTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`polyglot directory ${dir} has more than ${cap} entries — too many to scan completely; trim it or raise the cap deliberately`);
    this.name = "PolyglotDirTooLargeError";
  }
}

/**
 * Download once into the cache dir; returns the local path.
 * Offline honesty (W1-m residual, sibling of WEBSEARCH/WEBFETCH):
 * injectable fetch seam, named timeout (stalled body races the abort),
 * streamed size cap, empty body refused, zero-byte cache treated as
 * poison and re-downloaded, atomic .part-then-rename so an interrupted
 * download never leaves a trusted partial file. Failures name a next step.
 */
export async function downloadCached(
  url: string, cacheDir: string, file: string,
  opts: { fetchImpl?: DownloadFetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<string> {
  if (!file || file.includes("/") || file.includes("\\") || file === "." || file === "..") {
    throw new Error(`download refused: '${file.slice(0, 80)}' is not a plain cache file name. Next: pass a bare file name inside the cache dir.`);
  }
  const p = join(cacheDir, file);
  if (existsSync(p) && statSync(p).size > 0) return p;
  mkdirSync(cacheDir, { recursive: true });
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DOWNLOAD_MAX_BYTES;
  const shown = url.slice(0, 200);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const part = join(cacheDir, `.${file}.part-${process.pid}`);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { redirect: "follow", signal: ctrl.signal });
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status}): ${shown}. Next: check the URL/network and retry; nothing was cached.`);
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader?.();
    if (reader) {
      for (;;) {
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise<never>((_r, reject) => {
            if (ctrl.signal.aborted) reject(new Error("aborted"));
            else ctrl.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
        ]);
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) throw new Error(`download refused: body exceeds ${maxBytes} bytes: ${shown}. Next: verify the dataset URL; nothing was cached.`);
        chunks.push(value);
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      total = buf.byteLength;
      if (total > maxBytes) throw new Error(`download refused: body exceeds ${maxBytes} bytes: ${shown}. Next: verify the dataset URL; nothing was cached.`);
      chunks.push(buf);
    }
    if (total === 0) throw new Error(`download refused: empty body from ${shown}. Next: check the URL/network and retry; nothing was cached.`);
    writeFileSync(part, Buffer.concat(chunks));
    renameSync(part, p);
    return p;
  } catch (e) {
    rmSync(part, { force: true });
    if (ctrl.signal.aborted) throw new Error(`download timed out after ${timeoutMs}ms: ${shown}. Next: retry on a better connection; nothing was cached.`);
    if (e instanceof Error && /^(download (failed|refused)|download timed out)/.test(e.message)) throw e;
    throw new Error(`download failed: ${shown}: ${String(e).slice(0, 200)}. Next: check the URL/network and retry; nothing was cached.`);
  } finally {
    clearTimeout(timer);
  }
}

/** W1-m residual (2026-12-20): stat-first caps, PROVISIONAL. Dataset
 * cache/fixture files were read whole unbounded and gunzip expansion
 * was uncapped (fifo blocked, huge/corrupt cache OOM'd, zip-bomb
 * expanded without limit). Gz cap mirrors the download cap;
 * decompressed/local-text cap is headroom over real suites (few MB).
 * Refuse BY NAME: a truncated dataset would silently change pass@1. */
export const DATASET_GZ_MAX_BYTES = 64 * 1024 * 1024;
export const DATASET_TEXT_MAX_BYTES = 256 * 1024 * 1024;
export const POLYGLOT_FILE_MAX_BYTES = 1024 * 1024;

function readDatasetText(path: string): string {
  const r = readTextFileBounded(path, DATASET_TEXT_MAX_BYTES);
  if (!r.ok) throw new Error(`bench external dataset ${path}: ${r.reason === "too_large" ? `too large (${r.size} bytes, cap ${DATASET_TEXT_MAX_BYTES})` : r.reason === "missing" ? "missing" : "not a readable file"} — refusing to load a truncated dataset (fix: restore/re-download the suite file)`);
  return r.text;
}

function readJsonlGz(path: string): unknown[] {
  const gz = readFileBounded(path, DATASET_GZ_MAX_BYTES);
  if (!gz.ok) throw new Error(`bench external dataset ${path}: ${gz.reason === "too_large" ? `too large (${gz.size} bytes, cap ${DATASET_GZ_MAX_BYTES})` : gz.reason === "missing" ? "missing" : "not a readable file"} — refusing to load a truncated dataset (fix: delete the cache file and re-download)`);
  let raw: string;
  try {
    raw = gunzipSync(gz.buf, { maxOutputLength: DATASET_TEXT_MAX_BYTES }).toString("utf-8");
  } catch (e) {
    throw new Error(`bench external dataset ${path}: gunzip failed or decompressed size exceeds cap ${DATASET_TEXT_MAX_BYTES} (${String(e).slice(0, 120)}) — refusing (fix: delete the cache file and re-download)`);
  }
  const out: unknown[] = [];
  for (const l of raw.split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      // ponytail: at least one MBPP+ line (Mbpp/404) embeds a bare `Infinity`
      // — invalid strict JSON. Skip malformed lines rather than ship a
      // tolerant parser; upgrade path = sanitize numbers on load if it grows.
      console.error(`bench external: skipping malformed dataset line (${l.slice(0, 60)}…)`);
    }
  }
  return out;
}

// --- HumanEval+ (OriginFmt: task_id, prompt, canonical_solution, entry_point,
// test — HumanEval's 164 tasks with EvalPlus's extra asserts) ---

interface HeplusRaw { task_id: string; prompt: string; entry_point: string; test: string }

export function parseHumanevalPlus(rawTasks: HeplusRaw[]): ExternalTask[] {
  return rawTasks.map((t) => ({
    suite: "humanevalplus",
    id: t.task_id,
    prompt:
      `Complete the following Python function. Save the complete function in solution.py ` +
      `(valid Python defining \`${t.entry_point}\`, including any needed imports — the signature/docstring below must be reproduced). ` +
      `Do not run the code; just write the file.\n\n${t.prompt}`,
    files: { "solution.py": "" },
    raw: { heplus: { prompt: t.prompt, test: t.test, entry_point: t.entry_point } },
  }));
}

// --- MBPP+ (v0.2.0 EvalPlus format: task_id, prompt, entry_point, assertion)
// The `assertion` field carries the base asserts — deterministic and
// self-contained. The plus_input grid needs evalplus's ref-execution harness
// (canonical-solution replay); we don't ship that, noted in EXTERNAL-BENCH.md.

interface MbppRaw {
  task_id: string;
  prompt: string;
  entry_point?: string;
  assertion?: string;
  /** classic sanitized-mbpp shape (fallback source) */
  test_imports?: string[];
  test_list?: string[];
}

export function parseMbppPlus(rawTasks: MbppRaw[]): ExternalTask[] {
  return rawTasks.map((t) => {
    const asserts = t.assertion
      ? [t.assertion]
      : [...(t.test_imports ?? []), ...(t.test_list ?? [])];
    const fn = t.entry_point ?? "the function the asserts call";
    return {
      suite: "mbppplus",
      id: String(t.task_id),
      prompt:
        `${t.prompt} Write the complete Python solution in solution.py (define \`${fn}\`, including any needed imports). ` +
        `The solution must satisfy:\n` +
        asserts.join("\n").split("\n").map((a) => `> ${a}`).join("\n"),
      files: { "solution.py": "" },
      raw: { mbpp: { test_imports: [], test_list: asserts } },
    };
  });
}

/** Polyglot clone kill bound. PROVISIONAL. */
export const POLYGLOT_CLONE_TIMEOUT_MS = 600_000;

/** Clone (sparse, python track only) or reuse the polyglot benchmark cache. */
export function ensurePolyglot(cacheDir: string): string {
  const p = join(cacheDir, "polyglot-benchmark");
  if (!existsSync(join(p, "python", "exercises", "practice"))) {
    mkdirSync(cacheDir, { recursive: true });
    // W1-m: network clone had no timeout (wedged remote hung forever)
    // and the 1 MiB default pipe could ENOBUFS-kill a chatty clone.
    // Bounds PROVISIONAL; failure named, never a partial cache trusted
    // (the practice-dir existence check above re-clones next time).
    try {
      execFileSync(
        "git",
        ["clone", "--depth", "1", "--filter=blob:none", "--sparse", POLYGLOT_REPO, p],
        { stdio: "pipe", timeout: POLYGLOT_CLONE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      );
      execFileSync("git", ["-C", p, "sparse-checkout", "set", "python/exercises/practice"], { stdio: "pipe", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
      const err = e as { code?: string; signal?: string; stderr?: Buffer };
      const why = err.code === "ETIMEDOUT" || err.signal === "SIGTERM" ? `timed out after ${POLYGLOT_CLONE_TIMEOUT_MS}ms` : (err.stderr?.toString().trim().slice(-300) || String(e).slice(0, 300));
      throw new Error(`polyglot benchmark clone failed: ${why}`);
    }
  }
  return join(p, "python", "exercises", "practice");
}

/**
 * One polyglot exercise per task: instructions (.docs/instructions.md +
 * optional .docs/instructions.append.md, mirroring Aider's composition rule)
 * as the prompt, the stub implementation seeded, pytest as the verifier.
 * .meta/ (reference solution) is deliberately never seeded into scratch dirs.
 */
export function loadPolyglotTasks(practiceDir: string, scanMax: number = POLYGLOT_DIR_SCAN_MAX): ExternalTask[] {
  const tasks: ExternalTask[] = [];
  const names = readDirNamesOrRefuse(practiceDir, scanMax, () => new PolyglotDirTooLargeError(practiceDir, scanMax)).sort();
  for (const name of names) {
    const dir = join(practiceDir, name);
    const instr = join(dir, ".docs", "instructions.md");
    if (!existsSync(instr)) continue;
    // Oversize/non-file exercise files skip the exercise like a
    // missing instructions file — never a silently truncated prompt.
    const instrR = readTextFileBounded(instr, POLYGLOT_FILE_MAX_BYTES);
    if (!instrR.ok) continue;
    let prompt = instrR.text;
    const extra = join(dir, ".docs", "instructions.append.md");
    if (existsSync(extra)) {
      const extraR = readTextFileBounded(extra, POLYGLOT_FILE_MAX_BYTES);
      if (!extraR.ok) continue;
      prompt += "\n\n" + extraR.text;
    }
    // Streaming find; truncated-no-match skips the exercise like a
    // missing stub (never seeds a stub chosen from a partial scan
    // when none was found; a found stub is a real file either way).
    let py: string | undefined;
    scanDirBounded(dir, scanMax, (f) => {
      if (f.endsWith(".py") && !f.endsWith("_test.py")) { py = f; return false; }
    });
    if (!py) continue;
    const stubR = readTextFileBounded(join(dir, py), POLYGLOT_FILE_MAX_BYTES);
    if (!stubR.ok) continue;
    tasks.push({
      suite: "polyglot-py",
      id: name,
      prompt:
        `Implement the ${name} exercise by replacing the stub in ${py} (keep the same module name and function signatures the tests import). ` +
        `The file ${py.replace(/\.py$/, "")}_test.py in this directory contains the unit tests — read it to understand the expected behavior, but do NOT modify it.\n\n${prompt}`,
      files: { [py]: stubR.text },
      raw: { polyglot: { stubName: py } },
    });
  }
  return tasks;
}

/**
 * Materialize a fresh scratch dir for one task. For polyglot the exercise's
 * test file is copied in (the agent is told not to modify it; the verifier
 * re-runs the pristine test, so tampering only fools itself). .meta/ is never
 * seeded. Existing dirs get a numeric suffix instead of being clobbered.
 */
export function makeScratch(task: ExternalTask, scratchRoot: string, polyglotPractice?: string, scanMax: number = POLYGLOT_DIR_SCAN_MAX): string {
  // Collect test files BEFORE creating scratch: a truncated scan
  // refuses by name instead of seeding a partial test set.
  let testFiles: string[] = [];
  if (task.suite === "polyglot-py" && polyglotPractice) {
    const src = join(polyglotPractice, task.id);
    testFiles = readDirNamesOrRefuse(src, scanMax, () => new PolyglotDirTooLargeError(src, scanMax))
      .filter((f) => f.endsWith("_test.py"));
  }
  const safe = task.id.replace(/[^\w.-]/g, "_");
  let dir = join(scratchRoot, task.suite, safe);
  let n = 0;
  while (existsSync(dir)) dir = `${join(scratchRoot, task.suite, safe)}-${++n}`;
  mkdirSync(dir, { recursive: true });
  for (const [path, content] of Object.entries(task.files ?? {})) {
    writeFileSync(join(dir, path), content);
  }
  if (task.suite === "polyglot-py" && polyglotPractice) {
    const src = join(polyglotPractice, task.id);
    for (const f of testFiles) cpSync(join(src, f), join(dir, f));
  }
  return dir;
}

/** Load the task list for a suite (downloads on first use). */
export async function loadSuite(suite: string, cacheDir: string, localDir?: string): Promise<ExternalTask[]> {
  if (localDir) return loadSuiteFromDir(suite, localDir);
  switch (suite) {
    case "humanevalplus": {
      const p = await downloadCached(HUMANEVALPLUS_URL, cacheDir, "HumanEvalPlus-OriginFmt.jsonl.gz");
      return parseHumanevalPlus(readJsonlGz(p) as HeplusRaw[]);
    }
    case "mbppplus": {
      const p = await downloadCached(MBPPPLUS_URL, cacheDir, "MbppPlus.jsonl.gz");
      return parseMbppPlus(readJsonlGz(p) as MbppRaw[]);
    }
    case "polyglot-py":
      return loadPolyglotTasks(ensurePolyglot(cacheDir));
    default:
      throw new Error(`unknown suite '${suite}' (humanevalplus | mbppplus | polyglot-py)`);
  }
}

/** Local fixture dir mode: <suite>-shaped files, no network — used by tests. */
export function loadSuiteFromDir(suite: string, dir: string): ExternalTask[] {
  switch (suite) {
    case "humanevalplus":
      return parseHumanevalPlus(
        readDatasetText(join(dir, "humanevalplus.jsonl"))
          .split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)),
      );
    case "mbppplus":
      return parseMbppPlus(JSON.parse(readDatasetText(join(dir, "mbppplus.json"))));
    case "polyglot-py":
      return loadPolyglotTasks(dir);
    default:
      throw new Error(`unknown suite '${suite}'`);
  }
}
