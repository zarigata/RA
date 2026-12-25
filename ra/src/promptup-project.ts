// PromptUp per-project memory loader (P9 queue).
//
// Reads the project root's AGENTS.md (else RA.md — first-found wins, same
// convention as rules.ts loadMemoryChain; root only, no parent walk: the
// agent already gets the full chain, PromptUp folds the root file's rules
// into the brief the user is about to send). Secrets are stripped by
// vibeguard redaction (anubis redact) plus generic key=value assignment
// stripping BEFORE extraction, so a secret in AGENTS.md can never reach a
// prompt. Hostile cases are named, never silent:
//   - missing file        -> null (behaviour unchanged)
//   - huge file           -> first 32 KiB read, truncated labelled
//   - binary/malformed    -> skipped with reason
//   - symlinked file escaping the root -> skipped with reason
//   - '..' in the root arg / root not a directory -> thrown, named refusal

import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { redact } from "../../anubis/src/redact.ts";
import {
  extractConventions,
  promptUpLocal,
  type ProjectConventions,
  type PromptUpResult,
} from "./promptup.ts";

export const PROJECT_FILE_CAP_BYTES = 32 * 1024; // same cap as rules.ts memory chain
const PROJECT_FILES = ["AGENTS.md", "RA.md"] as const;

export class PromptUpProjectError extends Error {}

/** Strip secrets: vibeguard patterns + `password=...`-style assignments. */
export function stripSecrets(body: string): { text: string; redactions: number } {
  const guarded = redact(body);
  let text = guarded.text.replace(/__VIBEGUARD_\d+__/g, "[redacted]");
  let extra = 0;
  text = text.replace(
    /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\b(\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi,
    (_m, k: string, sepEq: string) => {
      extra++;
      return `${k}${sepEq}[redacted]`;
    },
  );
  return { text, redactions: guarded.count + extra };
}

/** Bounded, display-safe root label for refusals: control/format
 * chars (bidi, zero-width) stripped, huge roots capped with the
 * true length named. Normal short paths stay byte-identical. */
function rootLabel(root: string): string {
  const clean = root.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "");
  return clean.length > 120 ? `${clean.slice(0, 120)}… (${root.length} chars)` : clean;
}

function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return true;
  let control = 0;
  for (const b of sample) {
    if (b < 0x09 || (b > 0x0d && b < 0x20)) control++;
  }
  return sample.length > 0 && control / sample.length > 0.1;
}

/**
 * Load conventions from the project root. Returns null when neither
 * AGENTS.md nor RA.md exists (PromptUp then behaves exactly as before).
 * Throws PromptUpProjectError on a traversal/root refusal.
 */
export function loadProjectConventions(root: string): ProjectConventions | null {
  if (typeof root !== "string" || !root.trim()) {
    throw new PromptUpProjectError("promptup: project root refused: empty path");
  }
  if (root.split(/[\\/]/).includes("..")) {
    throw new PromptUpProjectError(
      `promptup: project root refused: '..' path traversal is not allowed (${rootLabel(root)})`,
    );
  }
  const rootAbs = resolve(root);
  let rootStat;
  try {
    rootStat = statSync(rootAbs);
  } catch {
    throw new PromptUpProjectError(`promptup: project root refused: not found (${rootLabel(root)})`);
  }
  if (!rootStat.isDirectory()) {
    throw new PromptUpProjectError(`promptup: project root refused: not a directory (${rootLabel(root)})`);
  }
  const rootReal = realpathSync(rootAbs);

  for (const name of PROJECT_FILES) {
    const path = join(rootAbs, name);
    if (!existsSync(path)) continue;
    const base: ProjectConventions = {
      source: name, conventions: [], truncated: false, redactions: 0,
    };
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return { ...base, skipped: "the file could not be read" };
    }
    if (!stat.isFile()) return { ...base, skipped: "it is not a regular file" };
    // A symlinked AGENTS.md must not smuggle in a file from outside the root.
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return { ...base, skipped: "the file could not be resolved" };
    }
    if (real !== join(rootReal, name) && !real.startsWith(rootReal + sep)) {
      return { ...base, skipped: "it is a link pointing outside the project folder" };
    }
    const truncated = stat.size > PROJECT_FILE_CAP_BYTES;
    const buf = Buffer.alloc(Math.min(stat.size, PROJECT_FILE_CAP_BYTES));
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return { ...base, skipped: "the file could not be opened" };
    }
    try {
      readSync(fd, buf, 0, buf.length, 0);
    } finally {
      closeSync(fd);
    }
    if (looksBinary(buf)) {
      return { ...base, truncated, skipped: "it looks like binary data, not markdown text" };
    }
    const raw = buf.toString("utf-8");
    const replacements = (raw.match(/\uFFFD/g) ?? []).length;
    if (replacements > 20 && replacements / Math.max(1, raw.length) > 0.02) {
      return { ...base, truncated, skipped: "it is not readable UTF-8 text" };
    }
    const { text, redactions } = stripSecrets(raw);
    const extracted = extractConventions(text);
    return {
      source: name,
      conventions: extracted.conventions.map((c) => c.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")),
      truncated: truncated || extracted.truncated,
      redactions,
    };
  }
  return null;
}

/** PromptUp for a prompt written inside `root` (CLI / Board / TUI entry). */
export function promptUpForProject(prompt: string, root: string): PromptUpResult {
  if (typeof prompt !== "string") {
    throw new PromptUpProjectError(
      `promptup: prompt refused: ${Array.isArray(prompt) ? "array" : typeof prompt} (expected a string)`,
    );
  }
  return promptUpLocal(prompt, { project: loadProjectConventions(root) });
}
