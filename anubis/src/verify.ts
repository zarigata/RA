/** Re-run checks on last full-dev artifacts (no LLM) */
import { existsSync } from "node:fs";
import { readTextFileBounded, readTextFileHead } from "../../ra/src/server/bounded-json.ts";
import type { LastRun } from "./last-run.ts";
import { formatIntentLine, formatLaneLine, formatPreferLine } from "./last-run.ts";
import { runCommand } from "../../ra/src/sandbox.ts";
import { safePath } from "../../ra/src/tools/index.ts";
import { loadRaConfig } from "./config.ts";
import { ANUBIS_HOME } from "../../ra/src/paths.ts";
import { capRenderField, renderOmitted } from "./truncate.ts";

/* W1-m render bounds (PROVISIONAL): run.error, artifact paths and
 * probe errors echoed whole with uncapped file rows (proven:
 * 5,000 huge paths -> 520,645,091 chars; hostile shapes threw).
 * Path/prose cap 2,048, rows 100 with named omission; files past
 * the row cap are NOT verified, so ok=false rather than claiming
 * a clean verify. Normal output byte-identical. */
export const VERIFY_RENDER_PROSE_MAX_CHARS = 2_048;
export const VERIFY_RENDER_ROWS_MAX = 100;
const capVerify = (v: unknown): string => capRenderField(v, VERIFY_RENDER_PROSE_MAX_CHARS);

/** Caps for artifact reads in verifyLastRun (W1-m 2026-12-21, PROVISIONAL). */
export const VERIFY_ARTIFACT_MAX_BYTES = 4 * 1024 * 1024;
export const VERIFY_HTML_HEAD_BYTES = 64 * 1024;

export interface VerifyLine {
  path: string;
  ok: boolean;
  detail: string;
}

export async function verifyLastRun(run: LastRun | null): Promise<{ ok: boolean; lines: string[] }> {
  const safeRun = run && typeof run === "object" ? run : null;
  if (safeRun?.status === "failed") return { ok: false, lines: [`RA verify: last run failed: ${typeof safeRun.error === "string" && safeRun.error ? capVerify(safeRun.error) : "unknown error"}`] };
  const files = Array.isArray(safeRun?.filesWritten) ? safeRun.filesWritten : [];
  if (!files.length) {
    return { ok: false, lines: ["RA verify: no files from last full-dev."] };
  }
  const lines: string[] = ["RA verify"];
  let ok = true;
  const cwd = typeof safeRun?.cwd === "string" && safeRun.cwd ? safeRun.cwd : process.cwd();
  for (const entry of files.slice(0, VERIFY_RENDER_ROWS_MAX)) {
    if (typeof entry !== "string" || !entry) { ok = false; lines.push("✗ unsafe artifact (non-string entry)"); continue; }
    const f = entry;
    const shown = capVerify(f);
    try { safePath(cwd, f); }
    catch (error) { ok = false; lines.push(`✗ unsafe artifact ${shown}: ${capVerify(String(error))}`); continue; }
    if (!existsSync(f)) {
      lines.push(`✗ missing ${shown}`);
      ok = false;
      continue;
    }
    if (f.endsWith(".py")) {
      try {
        const result = await runCommand({ cwd, sandbox: loadRaConfig(ANUBIS_HOME).sandbox }, ["python3", f], { tool: "verify", timeoutMs: 30000 });
        const body = (result.stdout || result.stderr).trim();
        const pass = result.code === 0;
        lines.push(`${pass ? "✓" : "✗"} python3 ${shown} → exit ${result.code} [${result.sandbox}]`);
        if (body) lines.push(body.length > 200 ? `${body.slice(0, 200)}… [output truncated in verify render: ${body.length} chars total]` : body);
        if (!pass) ok = false;
      } catch (error) { ok = false; lines.push(`✗ python3 ${shown}: ${capVerify(String(error))}`); }
    } else if (f.endsWith(".html")) {
      // W1-m residual (2026-12-21): whole unbounded read — fifo artifact
      // blocked verify forever (124 proven). Doctype lives at the head:
      // bounded head read, non-regular refused by name.
      const head = readTextFileHead(f, VERIFY_HTML_HEAD_BYTES);
      if (!head.ok) { ok = false; lines.push(`✗ html ${shown} (unreadable: not a regular file)`); continue; }
      const hasDoc = /<!DOCTYPE\s+html/i.test(head.text);
      lines.push(`${hasDoc ? "✓" : "✗"} html ${shown}${hasDoc ? "" : " (missing <!DOCTYPE html>)"}`);
      if (!hasDoc) ok = false;
    } else if (/\.(?:mjs|cjs|js|ts)$/.test(f)) {
      const bounded = readTextFileBounded(f, VERIFY_ARTIFACT_MAX_BYTES);
      if (!bounded.ok) {
        ok = false;
        lines.push(`✗ syntax ${shown} (${bounded.reason === "too_large" ? `too large to verify: ${bounded.size} bytes, cap ${VERIFY_ARTIFACT_MAX_BYTES}` : "unreadable: not a regular file"})`);
        continue;
      }
      try {
        new Bun.Transpiler({ loader: f.endsWith(".ts") ? "ts" : "js" }).transformSync(bounded.text);
        lines.push(`✓ syntax ${shown} (application tests not run)`);
      } catch (e) { ok = false; lines.push(`✗ syntax ${shown}: ${capVerify(String(e))}`); }
    } else {
      lines.push(`✓ exists ${shown}`);
    }
  }
  const omitted = renderOmitted(files.length, VERIFY_RENDER_ROWS_MAX, "files");
  if (omitted) { ok = false; lines.push(`${omitted} — not verified`); }
  lines.push(ok ? "RA verify OK" : "RA verify FAIL");
  if (Array.isArray(safeRun?.timings) && safeRun.timings.length) lines.push(formatLaneLine(safeRun));
  if (safeRun?.intent) lines.push(formatIntentLine(safeRun));
  lines.push(formatPreferLine(safeRun));
  if (typeof safeRun?.ms === "number" && Number.isFinite(safeRun.ms)) lines.push(`elapsed: ${(safeRun.ms / 1000).toFixed(1)}s`);
  lines.push("again: ra again --quick --verify");
  return { ok, lines };
}
