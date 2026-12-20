// Project runtime packs (P4.7). A pack is declarative data describing
// how RA's Legion works on one fleet project: where it lives, which
// local tool workers exist, which test suites count as scoped vs
// battery, and the claim/budget conventions. Packs live in the RA
// repo under packs/ — data, never code paths into fleet trees.
//
// Safety stance, enforced here rather than requested in prose:
// - Every tool/suite declares a class: "read" (pure inspection, never
//   mutates the tree) or "write" (may produce artifacts). Test
//   execution is always "write" — suites spawn servers and write
//   logs; a suite claiming "read" is rejected at validation.
// - Read-only mode (the offline fleet proof) refuses write-class
//   tools by name AND excludes them from the Legion bridge config.
// - Tool commands are argv templates; {arg} placeholders must be
//   declared with a regex the substituted value must match, so a
//   caller cannot smuggle flags or path escapes through an argument.
// - Tool cwd must resolve inside the pack root; the loader never
//   points a tool outside the declared tree.

import { existsSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { HarnessTier } from "../harness/matrix.ts";
import { substituteTemplate, type LegionConfig, type LocalToolDef } from "../legion/tool-workers.ts";
import type { SubagentRole } from "../legion/types.ts";
import { validateHooksConfig } from "../hooks/config.ts";
import type { HookDef } from "../hooks/types.ts";
import { readProcOutputCapped, resolveProcTimeoutMs } from "../proc-output.ts";

// W1-m residual (2026-12-20): pack files were read whole unbounded;
// a huge/fifo *.json in the packs dir OOM'd or blocked loadPacks
// (doctor/CLI). Stat-first cap PROVISIONAL, refusal named in failures.
export const PACK_FILE_MAX_BYTES = 1024 * 1024;
/** W1-m residual PROVISIONAL: streaming scan cap for the packs dir
 *  (real 5); past it loadPacks reports a named failure instead of
 *  materialising the directory or presenting a subset as complete. */
export const PACKS_DIR_SCAN_MAX = 4096;

export type PackToolClass = "read" | "write";

export interface PackToolArg {
  /** Regex (anchored by the validator) the substituted value must match. */
  pattern: string;
  description?: string;
}

export interface PackTool {
  name: string;
  /** argv template; "{arg}" placeholders substitute declared args. */
  command: string[];
  /** Working directory relative to the pack root (default: root). */
  cwd?: string;
  class: PackToolClass;
  timeoutMs?: number;
  /** Output is tailed to this many lines (default 40). */
  outputCapLines?: number;
  args?: Record<string, PackToolArg>;
  description?: string;
}

export interface PackSuite extends PackTool {
  /** Glob (relative to root) describing the suite files, for inventory. */
  pattern?: string;
}

/**
 * One inventory item for the generalised pack proof (P4.7 remainder):
 * a read-only measurement the Legion executes through tool workers.
 * `glob` lists files (count = matches), `tool` runs a read-class pack
 * counter tool (count = its bare-number output), `read` captures a
 * file head as evidence (no count). Items sharing a `group` get one
 * scout subagent in the proof.
 */
export interface PackInventoryItem {
  id: string;
  label: string;
  group: string;
  kind: "glob" | "tool" | "read";
  /** glob: pattern relative to root. */
  pattern?: string;
  /** tool: read-class pack tool name. */
  tool?: string;
  /** tool: template arg values (validated against the tool's patterns). */
  args?: Record<string, string>;
  /** read: file relative to root. */
  file?: string;
  maxLines?: number;
  /** What the count means, e.g. "check() call sites" (report wording). */
  countLabel?: string;
}

export interface ProjectPack {
  name: string;
  version: number;
  description: string;
  /** Project root; "~/..." expands to the home directory at load. */
  root: string;
  languages: string[];
  lead: {
    /** Preferred matrix tiers per subagent role (lane preference order). */
    roleTiers?: Partial<Record<SubagentRole, HarnessTier[]>>;
    /** Hard model pin per role (overrides tier preference). */
    modelPins?: Partial<Record<SubagentRole, string>>;
    projectBudgetTokens?: number;
    llmConcurrency?: number;
    toolConcurrency?: number;
    maxSubagents?: number;
  };
  tools: PackTool[];
  suites: { scoped: PackSuite[]; battery: PackSuite };
  /** Read-only inventory spec for `ra pack proof` (generalised P4.7). */
  inventory?: { items: PackInventoryItem[] };
  /**
   * Template pack: schema-valid but not bound to a real tree yet
   * (root is a placeholder). Proof refuses templates by name.
   */
  template?: boolean;
  /**
   * Pack-declared lifecycle hooks (P4.8): fire inside pack Legion runs
   * after ra.json hooks. Validated by the shared hooks validator;
   * command paths resolve against the pack root.
   */
  hooks?: HookDef[];
  claims: { recordDir: string; scopeRule: string };
  conventions: { scopedWhileIterating: boolean; fullBatteryBeforeClose: boolean; notes: string[] };
}

export const PACK_ROLES: SubagentRole[] = ["scout", "builder", "critic", "verify", "docs", "planner"];
export const PACK_TIERS: HarnessTier[] = ["frontier-cloud", "mid-cloud", "code-specialized", "local-large", "local-small"];

/** Global Legion workers safe in read-only mode (pure inspection). */
export const READ_ONLY_GLOBALS = ["grep", "glob", "read", "git"];

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const PLACEHOLDER_RE = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

export function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/** Default packs directory: <repo>/packs (RA_PACKS_DIR overrides). */
export function defaultPacksDir(): string {
  return process.env.RA_PACKS_DIR ?? join(import.meta.dir, "..", "..", "..", "packs");
}

function placeholders(command: string[]): string[] {
  const found = new Set<string>();
  for (const part of command) for (const m of part.matchAll(PLACEHOLDER_RE)) found.add(m[1]!);
  return [...found];
}

function validateTool(raw: unknown, path: string, root: string, errors: string[], suite: boolean): PackTool | undefined {
  if (raw == null || typeof raw !== "object") {
    errors.push(`${path}: must be an object`);
    return undefined;
  }
  const t = raw as Record<string, unknown>;
  const name = typeof t.name === "string" ? t.name : "";
  if (!NAME_RE.test(name)) errors.push(`${path}.name: '${name}' must match ${NAME_RE}`);
  const command = Array.isArray(t.command) ? (t.command as unknown[]) : [];
  if (!command.length || !command.every((c) => typeof c === "string" && c.length)) {
    errors.push(`${path}.command: must be a non-empty string array`);
    return undefined;
  }
  const argv = command as string[];
  if (argv[0]!.split("/").includes("..")) errors.push(`${path}.command[0]: '${argv[0]}' must not contain a '..' segment`);
  const cls = t.class;
  if (cls !== "read" && cls !== "write") errors.push(`${path}.class: must be "read" or "write"`);
  if (suite && cls !== "write") {
    errors.push(`${path}.class: test execution is never read-only (suites spawn processes and write logs) — class must be "write"`);
  }
  const args = (t.args ?? {}) as Record<string, unknown>;
  if (typeof args !== "object" || Array.isArray(args)) errors.push(`${path}.args: must be an object`);
  const declared = new Set(Object.keys(args));
  for (const ph of placeholders(argv)) {
    if (!declared.has(ph)) errors.push(`${path}.command: placeholder {${ph}} is not declared in ${path}.args`);
  }
  const toolArgs: Record<string, PackToolArg> = {};
  for (const [argName, argRaw] of Object.entries(args)) {
    const a = argRaw as Record<string, unknown>;
    if (typeof a?.pattern !== "string" || !a.pattern) {
      errors.push(`${path}.args.${argName}.pattern: must be a non-empty regex string`);
      continue;
    }
    try {
      new RegExp(a.pattern);
    } catch {
      errors.push(`${path}.args.${argName}.pattern: '${a.pattern}' is not a valid regex`);
      continue;
    }
    if (!placeholders(argv).includes(argName)) errors.push(`${path}.args.${argName}: declared but never used in command`);
    toolArgs[argName] = { pattern: a.pattern, description: typeof a.description === "string" ? a.description : undefined };
  }
  if (t.cwd != null) {
    if (typeof t.cwd !== "string" || !t.cwd) errors.push(`${path}.cwd: must be a non-empty string`);
    else if (isAbsolute(t.cwd)) errors.push(`${path}.cwd: must be relative to the pack root`);
    else {
      const absRoot = resolve(expandHome(root));
      const absCwd = resolve(absRoot, t.cwd);
      if (absCwd !== absRoot && !absCwd.startsWith(absRoot + sep)) {
        errors.push(`${path}.cwd: '${t.cwd}' escapes the pack root`);
      }
    }
  }
  if (t.timeoutMs != null && (typeof t.timeoutMs !== "number" || !Number.isFinite(t.timeoutMs) || t.timeoutMs <= 0 || t.timeoutMs > 3_600_000)) {
    errors.push(`${path}.timeoutMs: must be a positive number ≤ 3600000`);
  }
  if (t.outputCapLines != null && (typeof t.outputCapLines !== "number" || !Number.isFinite(t.outputCapLines) || t.outputCapLines <= 0 || t.outputCapLines > 500)) {
    errors.push(`${path}.outputCapLines: must be a positive number ≤ 500`);
  }
  return {
    name,
    command: argv,
    cwd: typeof t.cwd === "string" ? t.cwd : undefined,
    class: cls === "write" ? "write" : "read",
    timeoutMs: typeof t.timeoutMs === "number" ? t.timeoutMs : undefined,
    outputCapLines: typeof t.outputCapLines === "number" ? t.outputCapLines : undefined,
    args: Object.keys(toolArgs).length ? toolArgs : undefined,
    description: typeof t.description === "string" ? t.description : undefined,
  };
}

/** Validate a raw pack. Errors are named (pack.<path>: problem); empty = valid. */
export function validatePack(raw: unknown): { pack?: ProjectPack; errors: string[] } {
  const errors: string[] = [];
  if (raw == null || typeof raw !== "object") return { errors: ["pack: must be an object"] };
  const p = raw as Record<string, unknown>;
  const name = typeof p.name === "string" ? p.name : "";
  if (!NAME_RE.test(name)) errors.push(`pack.name: '${name}' must match ${NAME_RE}`);
  if (typeof p.version !== "number" || !Number.isInteger(p.version) || p.version <= 0) errors.push("pack.version: must be a positive integer");
  if (typeof p.description !== "string" || !p.description) errors.push("pack.description: must be a non-empty string");
  const root = typeof p.root === "string" ? p.root : "";
  if (!root) errors.push("pack.root: must be a non-empty string");
  const languages = Array.isArray(p.languages) ? (p.languages as unknown[]) : [];
  if (!languages.length || !languages.every((l) => typeof l === "string" && l)) errors.push("pack.languages: must be a non-empty string array");

  const leadRaw = (p.lead ?? {}) as Record<string, unknown>;
  const lead: ProjectPack["lead"] = {};
  const roleTiers = (leadRaw.roleTiers ?? {}) as Record<string, unknown>;
  if (typeof roleTiers !== "object" || Array.isArray(roleTiers)) errors.push("pack.lead.roleTiers: must be an object");
  else {
    lead.roleTiers = {};
    for (const [role, tiers] of Object.entries(roleTiers)) {
      if (!PACK_ROLES.includes(role as SubagentRole)) {
        errors.push(`pack.lead.roleTiers.${role}: unknown role (known: ${PACK_ROLES.join(", ")})`);
        continue;
      }
      if (!Array.isArray(tiers) || !tiers.length || !tiers.every((t) => PACK_TIERS.includes(t as HarnessTier))) {
        errors.push(`pack.lead.roleTiers.${role}: must be a non-empty array of tiers (${PACK_TIERS.join(", ")})`);
        continue;
      }
      lead.roleTiers[role as SubagentRole] = tiers as HarnessTier[];
    }
  }
  const modelPins = (leadRaw.modelPins ?? {}) as Record<string, unknown>;
  if (typeof modelPins !== "object" || Array.isArray(modelPins)) errors.push("pack.lead.modelPins: must be an object");
  else {
    lead.modelPins = {};
    for (const [role, model] of Object.entries(modelPins)) {
      if (!PACK_ROLES.includes(role as SubagentRole)) errors.push(`pack.lead.modelPins.${role}: unknown role`);
      else if (typeof model !== "string" || !model) errors.push(`pack.lead.modelPins.${role}: must be a non-empty model id`);
      else lead.modelPins[role as SubagentRole] = model;
    }
  }
  for (const key of ["projectBudgetTokens", "llmConcurrency", "toolConcurrency", "maxSubagents"] as const) {
    const v = leadRaw[key];
    if (v == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) errors.push(`pack.lead.${key}: must be a positive number`);
    else lead[key] = Math.floor(v);
  }
  if ((lead.maxSubagents ?? 0) > 128) errors.push("pack.lead.maxSubagents: hard-capped at 128");

  const toolsRaw = Array.isArray(p.tools) ? (p.tools as unknown[]) : [];
  if (!toolsRaw.length) errors.push("pack.tools: must declare at least one tool worker");
  const tools: PackTool[] = [];
  const seenNames = new Set<string>();
  toolsRaw.forEach((t, i) => {
    const tool = validateTool(t, `pack.tools[${i}]`, root, errors, false);
    if (!tool) return;
    if (seenNames.has(tool.name)) errors.push(`pack.tools[${i}].name: duplicate tool name '${tool.name}'`);
    seenNames.add(tool.name);
    tools.push(tool);
  });

  const suitesRaw = (p.suites ?? {}) as Record<string, unknown>;
  const scopedRaw = Array.isArray(suitesRaw.scoped) ? (suitesRaw.scoped as unknown[]) : [];
  if (!scopedRaw.length) errors.push("pack.suites.scoped: must declare at least one scoped suite command");
  const scoped: PackSuite[] = [];
  scopedRaw.forEach((s, i) => {
    const suite = validateTool(s, `pack.suites.scoped[${i}]`, root, errors, true);
    if (suite) scoped.push({ ...suite, pattern: typeof (s as Record<string, unknown>).pattern === "string" ? ((s as Record<string, unknown>).pattern as string) : undefined });
  });
  let battery: PackSuite | undefined;
  if (suitesRaw.battery == null) errors.push("pack.suites.battery: must declare the full-battery command");
  else {
    const b = validateTool(suitesRaw.battery, "pack.suites.battery", root, errors, true);
    if (b) battery = { ...b, pattern: typeof (suitesRaw.battery as Record<string, unknown>).pattern === "string" ? ((suitesRaw.battery as Record<string, unknown>).pattern as string) : undefined };
  }

  let hooks: HookDef[] | undefined;
  if (p.hooks !== undefined) {
    const validated = validateHooksConfig(p.hooks, { path: "pack.hooks", source: `pack:${name || "unnamed"}` });
    errors.push(...validated.errors);
    hooks = validated.hooks;
  }

  const claimsRaw = (p.claims ?? {}) as Record<string, unknown>;
  if (typeof claimsRaw.recordDir !== "string" || !claimsRaw.recordDir) errors.push("pack.claims.recordDir: must name where claim records live (outside the fleet tree)");
  if (typeof claimsRaw.scopeRule !== "string" || !claimsRaw.scopeRule) errors.push("pack.claims.scopeRule: must state the scope-claim rule");

  const convRaw = (p.conventions ?? {}) as Record<string, unknown>;
  if (typeof convRaw.scopedWhileIterating !== "boolean") errors.push("pack.conventions.scopedWhileIterating: must be a boolean");
  if (typeof convRaw.fullBatteryBeforeClose !== "boolean") errors.push("pack.conventions.fullBatteryBeforeClose: must be a boolean");
  const notes = Array.isArray(convRaw.notes) ? (convRaw.notes as unknown[]) : [];
  if (!notes.every((n) => typeof n === "string")) errors.push("pack.conventions.notes: must be a string array");

  let inventory: ProjectPack["inventory"];
  if (p.inventory !== undefined) {
    const invRaw = (p.inventory ?? {}) as Record<string, unknown>;
    const itemsRaw = Array.isArray(invRaw.items) ? (invRaw.items as unknown[]) : [];
    if (!itemsRaw.length) errors.push("pack.inventory.items: must declare at least one inventory item");
    const items: PackInventoryItem[] = [];
    const seenIds = new Set<string>();
    itemsRaw.forEach((raw, i) => {
      const path = `pack.inventory.items[${i}]`;
      if (raw == null || typeof raw !== "object") {
        errors.push(`${path}: must be an object`);
        return;
      }
      const it = raw as Record<string, unknown>;
      const id = typeof it.id === "string" ? it.id : "";
      if (!NAME_RE.test(id)) errors.push(`${path}.id: '${id}' must match ${NAME_RE}`);
      if (seenIds.has(id)) errors.push(`${path}.id: duplicate inventory id '${id}'`);
      seenIds.add(id);
      if (typeof it.label !== "string" || !it.label) errors.push(`${path}.label: must be a non-empty string`);
      if (typeof it.group !== "string" || !NAME_RE.test(it.group)) errors.push(`${path}.group: must match ${NAME_RE}`);
      const kind = it.kind;
      if (kind !== "glob" && kind !== "tool" && kind !== "read") {
        errors.push(`${path}.kind: must be "glob", "tool" or "read"`);
        return;
      }
      const item: PackInventoryItem = {
        id,
        label: typeof it.label === "string" ? it.label : "",
        group: typeof it.group === "string" ? it.group : "",
        kind,
        countLabel: typeof it.countLabel === "string" ? it.countLabel : undefined,
      };
      if (kind === "glob") {
        if (typeof it.pattern !== "string" || !it.pattern) errors.push(`${path}.pattern: glob items must declare a pattern`);
        else if (it.pattern.split("/").includes("..")) errors.push(`${path}.pattern: must not contain a '..' segment`);
        else item.pattern = it.pattern;
      }
      if (kind === "tool") {
        const toolName = typeof it.tool === "string" ? it.tool : "";
        const tool = tools.find((t) => t.name === toolName);
        if (!tool) errors.push(`${path}.tool: '${toolName}' is not a declared pack tool`);
        else if (tool.class !== "read") errors.push(`${path}.tool: '${toolName}' is write-class — inventory items run read-only, so the tool must be read-class`);
        else {
          item.tool = toolName;
          const argsRaw = (it.args ?? {}) as Record<string, unknown>;
          if (typeof argsRaw !== "object" || Array.isArray(argsRaw) || !Object.values(argsRaw).every((v) => typeof v === "string")) {
            errors.push(`${path}.args: must be a string-valued object`);
          } else {
            item.args = argsRaw as Record<string, string>;
            try {
              substituteArgs(tool, item.args);
            } catch (e) {
              errors.push(`${path}.args: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        }
      }
      if (kind === "read") {
        if (typeof it.file !== "string" || !it.file) errors.push(`${path}.file: read items must declare a file`);
        else if (it.file.split("/").includes("..")) errors.push(`${path}.file: must not contain a '..' segment`);
        else item.file = it.file;
        if (it.maxLines != null) {
          if (typeof it.maxLines !== "number" || it.maxLines <= 0 || it.maxLines > 500) errors.push(`${path}.maxLines: must be a positive number ≤ 500`);
          else item.maxLines = it.maxLines;
        }
      }
      items.push(item);
    });
    inventory = { items };
  }
  if (p.template !== undefined && typeof p.template !== "boolean") errors.push("pack.template: must be a boolean");

  if (errors.length) return { errors };
  return {
    errors,
    pack: {
      name,
      version: p.version as number,
      description: p.description as string,
      root,
      languages: languages as string[],
      lead,
      tools,
      suites: { scoped, battery: battery! },
      ...(inventory ? { inventory } : {}),
      ...(p.template === true ? { template: true } : {}),
      ...(hooks ? { hooks } : {}),
      claims: { recordDir: claimsRaw.recordDir as string, scopeRule: claimsRaw.scopeRule as string },
      conventions: {
        scopedWhileIterating: convRaw.scopedWhileIterating as boolean,
        fullBatteryBeforeClose: convRaw.fullBatteryBeforeClose as boolean,
        notes: notes as string[],
      },
    },
  };
}

export interface PackLoadResult {
  packs: ProjectPack[];
  /** file → errors, for packs that failed to load or validate. */
  failures: { file: string; errors: string[] }[];
}

/** Load + validate every *.json pack in a directory. */
export function loadPacks(packsDir: string = defaultPacksDir()): PackLoadResult {
  const packs: ProjectPack[] = [];
  const failures: PackLoadResult["failures"] = [];
  if (!existsSync(packsDir)) return { packs, failures: [{ file: packsDir, errors: ["packs directory does not exist"] }] };
  let scan: { names: string[]; truncated: boolean };
  try { scan = readDirNamesBounded(packsDir, PACKS_DIR_SCAN_MAX); }
  catch { return { packs, failures: [{ file: packsDir, errors: ["packs directory is not a readable directory"] }] }; }
  if (scan.truncated) failures.push({ file: packsDir, errors: [`packs directory has more than ${PACKS_DIR_SCAN_MAX} entries — too many to load completely; only the first ${PACKS_DIR_SCAN_MAX} scanned entries were considered, trim it or raise the cap deliberately`] });
  for (const file of scan.names.filter((f) => f.endsWith(".json")).sort()) {
    const bounded = readJsonFileBounded(join(packsDir, file), PACK_FILE_MAX_BYTES);
    if (!bounded.ok) {
      failures.push({ file, errors: [bounded.reason === "too_large"
        ? `pack: too large to read whole (${bounded.size} bytes exceeds the ${PACK_FILE_MAX_BYTES}-byte cap); not loaded`
        : bounded.reason === "invalid"
          ? "pack: invalid JSON"
          : `pack: ${bounded.reason} (not a readable regular file); not loaded`] });
      continue;
    }
    const raw: unknown = bounded.value;
    const { pack, errors } = validatePack(raw);
    if (errors.length || !pack) failures.push({ file, errors });
    else packs.push(pack);
  }
  return { packs, failures };
}

export function findPack(name: string, packsDir: string = defaultPacksDir()): ProjectPack {
  const { packs, failures } = loadPacks(packsDir);
  const pack = packs.find((p) => p.name === name);
  if (pack) return pack;
  const known = packs.map((p) => p.name).join(", ") || "none";
  const failNote = failures.length ? `; invalid packs: ${failures.map((f) => f.file).join(", ")}` : "";
  throw new Error(`unknown pack '${name}' (known: ${known}${failNote})`);
}

/** Absolute, home-expanded project root for a pack. */
export function packRoot(pack: ProjectPack): string {
  return resolve(expandHome(pack.root));
}

/** Substitute declared args into a command template, enforcing patterns.
 *  Delegates to the shared Legion substitution path so direct and
 *  bridged execution enforce identical allowlists. */
export function substituteArgs(tool: PackTool, args: Record<string, string>): string[] {
  return substituteTemplate(tool.command, tool.args, args, `pack tool '${tool.name}'`);
}

export interface PackToolOutcome {
  summary: string;
  code: number;
  testStatus: "pass" | "fail";
}

/**
 * Execute one pack tool/suite by name. In read-only mode a write-class
 * tool is refused before anything spawns — the offline proof's core
 * guarantee. Output is tailed to the tool's cap.
 */
export async function runPackTool(
  pack: ProjectPack,
  name: string,
  args: Record<string, string> = {},
  opts: { readOnly?: boolean } = {},
): Promise<PackToolOutcome> {
  const tool = [...pack.tools, ...pack.suites.scoped, pack.suites.battery].find((t) => t.name === name);
  if (!tool) throw new Error(`pack '${pack.name}': unknown tool '${name}'`);
  if (opts.readOnly && tool.class !== "read") {
    throw new Error(`pack '${pack.name}': tool '${name}' is write-class and refused in read-only mode`);
  }
  const argv = substituteArgs(tool, args);
  argv[0] = expandHome(argv[0]!);
  const cwd = resolve(packRoot(pack), tool.cwd ?? ".");
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), resolveProcTimeoutMs(tool.timeoutMs, 120_000));
  try {
    const [out, err] = await Promise.all([readProcOutputCapped(proc.stdout).then((o) => o.text), readProcOutputCapped(proc.stderr).then((o) => o.text)]);
    const code = await proc.exited;
    const lines = `${out}${err ? `\n${err}` : ""}`.trim().split("\n");
    const cap = tool.outputCapLines ?? 40;
    const summary = lines.length <= cap ? lines.join("\n") : `…\n${lines.slice(-cap).join("\n")}`;
    return { summary, code, testStatus: code === 0 ? "pass" : "fail" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Bridge a pack into a Legion config. Every pack tool becomes a
 * Legion local tool carrying its template args + subdir cwd through
 * the shared substitution path (allowArgv:false — the template and
 * its patterns are the whole contract, raw argv cannot smuggle
 * flags). In read-only mode write-class tools are excluded entirely,
 * so the lead cannot even name them.
 */
export function packToLegionConfig(pack: ProjectPack, opts: { readOnly?: boolean } = {}): Partial<LegionConfig> & Record<string, unknown> {
  const tools: Record<string, LocalToolDef> = {};
  for (const tool of pack.tools) {
    if (opts.readOnly && tool.class !== "read") continue;
    const command = [...tool.command];
    command[0] = expandHome(command[0]!);
    tools[tool.name] = {
      command,
      description: tool.description,
      timeoutMs: tool.timeoutMs,
      outputCapLines: tool.outputCapLines,
      cwd: tool.cwd,
      args: tool.args,
      allowArgv: false,
    };
  }
  // Suites bridge as tools too (live-readiness): scoped suites + the
  // battery are test executions, always write-class, so read-only
  // bridges exclude them. A pack tool with the same name wins.
  for (const suite of [...pack.suites.scoped, pack.suites.battery]) {
    if (opts.readOnly) continue;
    if (tools[suite.name]) continue;
    const command = [...suite.command];
    command[0] = expandHome(command[0]!);
    tools[suite.name] = {
      command,
      description: suite.description,
      timeoutMs: suite.timeoutMs,
      outputCapLines: suite.outputCapLines,
      cwd: suite.cwd,
      args: suite.args,
      allowArgv: false,
    };
  }
  return {
    tools,
    shellAllowlist: [],
    maxSubagents: pack.lead.maxSubagents ?? 128,
    llmConcurrency: pack.lead.llmConcurrency ?? 4,
    toolConcurrency: pack.lead.toolConcurrency ?? 16,
    projectBudgetTokens: pack.lead.projectBudgetTokens ?? 2_000_000,
  };
}

/**
 * Read-only task gate for proof runs: every tool task must name a
 * read-only global or a read-class pack tool. Returns named errors.
 */
export function readOnlyTaskErrors(pack: ProjectPack, toolNames: string[]): string[] {
  const errors: string[] = [];
  const readPackTools = new Set(pack.tools.filter((t) => t.class === "read").map((t) => t.name));
  for (const name of toolNames) {
    if (READ_ONLY_GLOBALS.includes(name) || readPackTools.has(name)) continue;
    const known = pack.tools.find((t) => t.name === name);
    errors.push(
      known
        ? `read-only proof: tool '${name}' is write-class in pack '${pack.name}'`
        : `read-only proof: tool '${name}' is neither a read-only global (${READ_ONLY_GLOBALS.join(", ")}) nor a read-class pack tool`,
    );
  }
  return errors;
}
