// ra init (P8 W4 first-run + W1-M12): detect providers, write a
// working config, generate AGENTS.md from a repo scan, and finish
// with a doctor pass. Everything is idempotent: existing files are
// never overwritten (named in the report instead).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { scanDirBounded } from "./server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileHead } from "./server/bounded-json.ts";
import { join } from "node:path";
import { BRAND } from "./brand.ts";

/** PROVISIONAL caps for repo-scan reads (W1-m residual). */
export const SCAN_PACKAGE_JSON_MAX_BYTES = 4 * 1024 * 1024;
export const SCAN_MAKEFILE_HEAD_BYTES = 1024 * 1024;
/** Top-level scan cap (PROVISIONAL): stop after 24 visible names. */
export const SCAN_DIR_SCAN_MAX = 4096;

export interface RepoScan {
  name: string;
  languages: string[];
  buildCommands: string[];
  testCommands: string[];
  runCommands: string[];
  topLevel: string[];
}

/** Scan a repo for the commands AGENTS.md should name (pure reads). */
export function scanRepo(cwd: string): RepoScan {
  const name = cwd.split("/").filter(Boolean).pop() ?? "project";
  const topLevel: string[] = [];
  if (existsSync(cwd)) {
    try {
      scanDirBounded(cwd, SCAN_DIR_SCAN_MAX, (f) => {
        if (!f.startsWith(".")) topLevel.push(f);
        if (topLevel.length >= 24) return false;
      });
    } catch { /* unreadable cwd: scan continues without top level */ }
  }
  const languages = new Set<string>();
  const build: string[] = [];
  const test: string[] = [];
  const run: string[] = [];
  const has = (f: string) => existsSync(join(cwd, f));
  if (has("package.json")) {
    languages.add("JavaScript/TypeScript");
    const bounded = readJsonFileBounded(join(cwd, "package.json"), SCAN_PACKAGE_JSON_MAX_BYTES);
    if (bounded.ok && bounded.value && typeof bounded.value === "object") {
      const pkg = bounded.value as { scripts?: Record<string, string> };
      const pm = has("bun.lock") || has("bun.lockb") ? "bun" : has("pnpm-lock.yaml") ? "pnpm" : "npm";
      for (const [script, cmd] of Object.entries(pkg.scripts ?? {})) {
        if (/^(build|compile|bundle)$/.test(script)) build.push(`${pm} run ${script}  # ${cmd}`);
        else if (/^test/.test(script)) test.push(`${pm} run ${script}  # ${cmd}`);
        else if (/^(start|dev|serve)$/.test(script)) run.push(`${pm} run ${script}  # ${cmd}`);
      }
      if (!test.length && pm === "bun") test.push("bun test");
    } /* malformed/oversize package.json: scan continues without scripts */
  }
  if (has("go.mod")) { languages.add("Go"); build.push("go build ./..."); test.push("go test ./..."); }
  if (has("Cargo.toml")) { languages.add("Rust"); build.push("cargo build"); test.push("cargo test"); }
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    languages.add("Python");
    test.push("pytest");
  }
  if (has("Makefile")) {
    const head = readTextFileHead(join(cwd, "Makefile"), SCAN_MAKEFILE_HEAD_BYTES);
    const mk = head.ok ? head.text : "";
    if (/^build:/m.test(mk)) build.push("make build");
    if (/^test:/m.test(mk)) test.push("make test");
  }
  if (has("test.sh")) test.push("./test.sh");
  if (has("project.godot")) { languages.add("GDScript (Godot)"); }
  return {
    name,
    languages: [...languages],
    buildCommands: [...new Set(build)],
    testCommands: [...new Set(test)],
    runCommands: [...new Set(run)],
    topLevel,
  };
}

/** Render the generated AGENTS.md (real commands from the scan). */
/* W1-m render bounds: hostile objects echoed ids/prose/lists whole,
 * rows uncapped, all threw on null (docs/assets/w1m-ops-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 100 / list 100 mirror prior
 * W1-m slices; truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const INIT_RENDER_ID_MAX_CHARS = 512;
export const INIT_RENDER_PROSE_MAX_CHARS = 2_048;
export const INIT_RENDER_ROWS_MAX = 100;
export const INIT_RENDER_LIST_MAX = 100;
const INIT_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundInitRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || INIT_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function initRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function boundInitList(items: unknown, label: string, sep = ", ", cap = INIT_RENDER_ID_MAX_CHARS): string {
  const arr = initRenderArr(items);
  const shown = arr.slice(0, INIT_RENDER_LIST_MAX).map((x) => boundInitRender(x, label, cap)).join(sep);
  return arr.length > INIT_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - INIT_RENDER_LIST_MAX} more ${label}(s) omitted in render (${INIT_RENDER_LIST_MAX}-item cap)`
    : shown;
}

export function renderAgentsMd(scan: RepoScan): string {
  const s: any = scan ?? {};
  const id = (t: unknown, l: string) => boundInitRender(t, l, INIT_RENDER_ID_MAX_CHARS);
  const section = (items: unknown, label: string, empty: string) => {
    const arr = initRenderArr(items);
    if (!arr.length) return [empty];
    const rows = arr.slice(0, INIT_RENDER_ROWS_MAX).map((c) => `- \`${boundInitRender(c, label, INIT_RENDER_PROSE_MAX_CHARS)}\``);
    if (arr.length > INIT_RENDER_ROWS_MAX) rows.push(`- ${arr.length - INIT_RENDER_ROWS_MAX} more ${label}(s) omitted in render (${INIT_RENDER_ROWS_MAX}-row cap)`);
    return rows;
  };
  const top = initRenderArr(s.topLevel);
  const lines = [
    `# ${id(s.name, "project name")} — agent notes`,
    "",
    `Generated by \`ra init\` from a repo scan. Edit freely; ${BRAND.proseName} reads this file as project memory.`,
    "",
    `Languages: ${boundInitList(s.languages, "language") || "not detected"}`,
    "",
    "## Build",
    ...section(s.buildCommands, "build command", "- (no build command detected — add one)"),
    "",
    "## Test",
    ...section(s.testCommands, "test command", "- (no test command detected — add one)"),
    "",
    "## Run",
    ...section(s.runCommands, "run command", "- (no run command detected)"),
    "",
    "## Layout (top level)",
    ...top.slice(0, INIT_RENDER_ROWS_MAX).map((f) => `- ${id(f, "top-level entry")}`),
    ...(top.length > INIT_RENDER_ROWS_MAX ? [`- ${top.length - INIT_RENDER_ROWS_MAX} more top-level entry(s) omitted in render (${INIT_RENDER_ROWS_MAX}-row cap)`] : []),
    "",
    "## Rules for agents",
    "- Run the test command before claiming a change is done.",
    "- Keep commits small and scoped; never rewrite unrelated files.",
    "",
  ];
  return lines.join("\n");
}

export interface InitReport {
  projectMarker: string;
  configWritten: string | null;
  configExisting: string | null;
  agentsMd: string | null;
  agentsExisting: boolean;
  scan: RepoScan;
  providers: string[];
}

/**
 * First-run init: provider detection is injected (setup scan in the
 * CLI; tests inject a fixture) so this stays offline-testable.
 */
export async function runInit(opts: {
  cwd: string;
  configPath: string;
  detectProviders: () => Promise<string[]>;
  defaultModel?: string;
  defaultSmallModel?: string;
}): Promise<InitReport> {
  const providers = await opts.detectProviders().catch(() => [] as string[]);
  const dir = join(opts.cwd, ".ra");
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, "project.json");
  if (!existsSync(marker)) {
    writeFileSync(marker, `${JSON.stringify({ name: `${BRAND.proseName} project`, note: "Written by ra init." }, null, 2)}\n`, "utf-8");
  }
  let configWritten: string | null = null;
  let configExisting: string | null = null;
  if (existsSync(opts.configPath)) {
    configExisting = opts.configPath;
  } else {
    mkdirSync(join(opts.configPath, ".."), { recursive: true });
    writeFileSync(opts.configPath, `${JSON.stringify({
      $schema: "./ra.schema.json",
      model: opts.defaultModel ?? "ollama/qwen3.8:latest",
      small_model: opts.defaultSmallModel ?? opts.defaultModel ?? "ollama/qwen3.8:latest",
      permission: { mode: "ask" },
      edit_review: "auto",
    }, null, 2)}\n`, "utf-8");
    configWritten = opts.configPath;
  }
  const scan = scanRepo(opts.cwd);
  const agentsPath = join(opts.cwd, "AGENTS.md");
  let agentsMd: string | null = null;
  let agentsExisting = false;
  if (existsSync(agentsPath)) {
    agentsExisting = true;
  } else {
    writeFileSync(agentsPath, renderAgentsMd(scan), "utf-8");
    agentsMd = agentsPath;
  }
  return { projectMarker: marker, configWritten, configExisting, agentsMd, agentsExisting, scan, providers };
}

export function formatInitReport(r: InitReport): string {
  const rep: any = r ?? {};
  const id = (t: unknown, l: string) => boundInitRender(t, l, INIT_RENDER_ID_MAX_CHARS);
  const providers = initRenderArr(rep.providers);
  return [
    `${BRAND.proseName} init — first-run setup`,
    `  project:  ${id(rep.projectMarker, "project marker")}`,
    rep.configWritten ? `  config:   wrote ${id(rep.configWritten, "config path")} (edit with ra config edit)` : `  config:   existing ${id(rep.configExisting, "config path")} (kept)`,
    rep.agentsMd ? `  AGENTS.md: wrote ${id(rep.agentsMd, "AGENTS.md path")} from repo scan` : "  AGENTS.md: existing file kept (not overwritten)",
    `  providers detected: ${providers.length ? boundInitList(providers, "provider") : "none yet — run ra setup to connect a model lane"}`,
    `  build: ${boundInitList(rep.scan?.buildCommands, "build command", " · ", INIT_RENDER_PROSE_MAX_CHARS) || "—"}`,
    `  test:  ${boundInitList(rep.scan?.testCommands, "test command", " · ", INIT_RENDER_PROSE_MAX_CHARS) || "—"}`,
    "  next: ra doctor (health pass) · ra run \"your first task\" --verify · ra (interactive TUI)",
  ].join("\n");
}
