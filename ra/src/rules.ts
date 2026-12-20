// rules.ts — instruction loading: imported Cline rules (.ra/rules/) with
// optional `paths:` glob gating + AGENTS.md/RA.md memory-chain resolution.
// Pure FS reads; injected by loadProjectMemory (agent.ts) so rules land where
// project memory already lands.

import { existsSync } from "node:fs";
import { readDirNamesBounded } from "./server/bounded-dir.ts";
import { readTextFileHead } from "./server/bounded-json.ts";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { CheckUnavailableError, guardCheck, type CheckFailureOptions } from "./check-failure.ts";

/** Max bytes per memory file (Codex convention: 32 KiB cap). */
export const MEMORY_CAP = 32 * 1024;
/** Head-read cap per rule file (W1-m residual, 2026-12-20;
 *  PROVISIONAL): rules were read whole unbounded and their bodies
 *  entered the prompt uncapped. Frontmatter parses from the head;
 *  bodies cap at MEMORY_CAP chars with a labelled truncation. */
export const RULE_FILE_MAX_BYTES = 64 * 1024;
/** Per-dir scan cap (PROVISIONAL); truncation is logged. */
export const RULE_DIR_SCAN_MAX = 2000;

/** Home dir honouring a runtime $HOME override (Bun's homedir() caches
 *  the startup value; tests and sandboxed runs set HOME per-process). */
function homeDir(): string {
  return process.env.HOME || homedir();
}

/** Shell-style glob → RegExp (`* ** ? [abc] {a,b}` per the Cline spec). */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  let i = 0;
  while (i < glob.length) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") { re += ".*"; i += 2; if (glob[i] === "/") i++; continue; }
      re += "[^/]*"; i++; continue;
    }
    if (c === "?") { re += "[^/]"; i++; continue; }
    if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end > i) { re += `(?:${glob.slice(i + 1, end).split(",").map((alt) => alt.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("|")})`; i = end + 1; continue; }
    }
    if (c === "[") {
      const end = glob.indexOf("]", i);
      if (end > i) { re += glob.slice(i, end + 1).replace(/\\/g, "\\\\"); i = end + 1; continue; }
    }
    re += /[.+^${}()|[\]\\$]/.test(c!) ? `\\${c}` : c!;
    i++;
  }
  return new RegExp(`^${re}$`);
}

/**
 * Does a relative file path match any of the `paths:` globs?
 * A malformed glob is a cannot-check moment (P6.4): silently
 * dropping the rule is the unsafe direction (a "never touch X"
 * rule would vanish). Stop mode throws by name; proceed mode
 * keeps the rule active (glob treated as matching) with the
 * label recorded.
 */
export function matchesPaths(rel: string, globs: string[], opts: CheckFailureOptions = {}): boolean {
  for (const g of globs) {
    try {
      if (globToRegExp(g).test(rel)) return true;
      // `src/**` should also match `src/foo/bar` and the dir itself.
      const base = g.replace(/\/\*+$/, "");
      if (base !== g && (rel === base || rel.startsWith(`${base}/`))) return true;
    } catch (e) {
      guardCheck("rule-glob", `glob '${g}' is malformed (${e instanceof Error ? e.message : String(e)}); rule stays active`, opts);
      return true;
    }
  }
  return false;
}

/** Parse `paths: [glob…]` frontmatter (JSON-ish or YAML-ish list). Fail-open: absent → []. */
export function parseRulePaths(raw: string): string[] {
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/); // CRLF-tolerant (Wave 3a)
  if (!fm) return [];
  const inline = fm[1].match(/^paths:\s*\[([^\]]*)\]/m);
  if (inline) return inline[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const block = fm[1].match(/^paths:\s*$/m);
  if (block) {
    const lines = fm[1].split(/\r?\n/);
    const start = lines.findIndex((l) => /^paths:\s*$/.test(l));
    const out: string[] = [];
    for (const l of lines.slice(start + 1)) {
      const m = l.match(/^\s*-\s*(.+)$/);
      if (!m) break;
      out.push(m[1].trim().replace(/^["']|["']$/g, ""));
    }
    if (out.length) return out;
  }
  const bare = fm[1].match(/^paths:\s*(.+)$/m);
  return bare ? [bare[1].trim().replace(/^["']|["']$/g, "")] : [];
}

export interface LoadedRule {
  name: string;
  body: string;
  paths: string[];
}

/**
 * Load rule files from `.ra/rules/` dirs (project cwd up to root, then
 * ~/.ra/rules — same walk as skills), including the `memory-bank/`
 * convention subdir (Roo/Cline memory banks land there on import).
 * `touchedFiles` (relative paths) gates `paths:`-conditional rules; rules
 * without frontmatter are always on.
 */
export function loadRules(cwd = process.cwd(), touchedFiles: string[] = [], opts: CheckFailureOptions = {}): LoadedRule[] {
  const dirs: string[] = [];
  let cur = resolve(cwd);
  for (let depth = 0; depth < 8; depth++) {
    dirs.push(join(cur, ".ra", "rules"), join(cur, ".ra", "rules", "memory-bank"));
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  dirs.push(join(homeDir(), ".ra", "rules"), join(homeDir(), ".ra", "rules", "memory-bank"));
  const out: LoadedRule[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      const r = readDirNamesBounded(dir, RULE_DIR_SCAN_MAX);
      files = r.names.filter((f) => f.endsWith(".md"));
      if (r.truncated) console.error(`\x1b[2m[rules] ${dir}: scan truncated at ${RULE_DIR_SCAN_MAX} entries — some rules not loaded\x1b[0m`);
    } catch { continue; }
    for (const f of files) {
      if (seen.has(f)) continue;
      seen.add(f);
      const p = join(dir, f);
      try {
        const head = readTextFileHead(p, RULE_FILE_MAX_BYTES);
        if (!head.ok) continue;
        const raw = head.text;
        const paths = parseRulePaths(raw);
        // Conditional rule: only when a touched file matches (or the caller
        // passed no file list — startup context gets the always-on set only;
        // callers that want opt-in-everywhere pass ["*"]).
        if (paths.length && !touchedFiles.some((t) => matchesPaths(t, paths, opts))) continue;
        let body = raw.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
        if (body.length > MEMORY_CAP || head.truncated) {
          body = `${body.slice(0, MEMORY_CAP)}\n… (truncated at 32 KiB)`;
        }
        if (body) out.push({ name: f.slice(0, -3), body, paths });
      } catch (e) {
        // Cannot-check stops by name (P6.4); only genuine read
        // failures skip the file.
        if (e instanceof CheckUnavailableError) throw e;
      }
    }
  }
  return out;
}

/**
 * AGENTS.md / RA.md memory chain: one file per directory level, cwd up to
 * root, plus global ~/.ra/AGENTS.md and ~/.agents/AGENTS.md. Root first,
 * nested after (Codex convention). Each file capped at 32 KiB.
 */
export function loadMemoryChain(cwd = process.cwd()): Array<{ name: string; body: string }> {
  // Collect the chain cwd → root, then emit root-first.
  const chain: Array<{ name: string; body: string }> = [];
  let cur = resolve(cwd);
  const levels: string[] = [];
  for (let depth = 0; depth < 16; depth++) {
    levels.unshift(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    // Stop below the home directory: ~/AGENTS.md belongs to other tools'
    // workspaces; RA's home-level memory is the global ~/.ra/AGENTS.md
    // added below. Ascending into $HOME leaked foreign AGENTS.md files
    // into every project under home (fresh-clone W5 finding).
    if (cur === homeDir() || parent === homeDir()) break;
    cur = parent;
  }
  for (const level of levels) {
    for (const name of ["AGENTS.md", "RA.md"]) {
      const p = join(level, name);
      if (!existsSync(p)) continue;
      try {
        const head = readTextFileHead(p, MEMORY_CAP);
        if (!head.ok) { /* unreadable: first-found still wins */ }
        else {
          let body = head.text;
          if (body.length > MEMORY_CAP || head.truncated) body = `${body.slice(0, MEMORY_CAP)}\n… (truncated at 32 KiB)`;
          const rel = level === resolve(cwd) ? name : `${level.split("/").pop()}/${name}`;
          if (body.trim()) chain.push({ name: rel, body: body.trim() });
        }
      } catch { /* unreadable */ }
      break; // one memory file per level, first-found wins
    }
  }
  // Global memory applies before project memory.
  for (const p of [join(homeDir(), ".ra", "AGENTS.md"), join(homeDir(), ".agents", "AGENTS.md")]) {
    try {
      if (!existsSync(p)) continue;
      const head = readTextFileHead(p, MEMORY_CAP);
      if (head.ok) {
        let body = head.text;
        if (body.length > MEMORY_CAP || head.truncated) body = `${body.slice(0, MEMORY_CAP)}\n… (truncated at 32 KiB)`;
        if (body.trim()) chain.unshift({ name: `~/${p.split("/").slice(-2).join("/")}`, body: body.trim() });
      }
    } catch { /* unreadable */ }
  }
  return chain;
}
