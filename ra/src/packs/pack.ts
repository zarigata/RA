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

// W1-m (2026-12-23): entry null/hostile bounds. Callers hand these
// entry points unvalidated objects (CLI/board/JSON neighbours), so
// junk denies to defaults or a named refusal — never a raw TypeError,
// a char-spread string command, or a poisoned cap. Ceilings below are
// PROVISIONAL and generous vs the real packs (3 llm / 8 tool / 64
// subagents / 2M budget, <20 tools).
export const PACK_TOOLS_MAX = 512;
export const PACK_SCOPED_SUITES_MAX = 512;
export const PACK_INVENTORY_ITEMS_MAX = 1024;
export const PACK_LANGUAGES_MAX = 64;
export const PACK_NOTES_MAX = 512;
export const PACK_COMMAND_PARTS_MAX = 256;
export const PACK_COMMAND_PART_CHARS_MAX = 8_192;
export const PACK_TOOL_ARGS_MAX = 64;
export const PACK_ARG_PATTERN_CHARS_MAX = 2_048;
export const PACK_LLM_CONCURRENCY_MAX = 64;
export const PACK_TOOL_CONCURRENCY_MAX = 256;
export const PACK_PROJECT_BUDGET_TOKENS_MAX = 1_000_000_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
/** Truncated echo of junk input for error messages. */
function echo(v: unknown): string {
  const t = typeof v === "string" ? v : String(v);
  return t.length > 128 ? `${t.slice(0, 128)}…` : t;
}
/** Finite floored cap in [min, max]; junk/non-positive falls back to def. */
function clampCap(v: unknown, def: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.min(max, Math.max(min, Math.floor(v)))
    : def;
}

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
  if (typeof p !== "string") return "";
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
  if (!NAME_RE.test(name)) errors.push(`${path}.name: '${echo(name)}' must match ${NAME_RE}`);
  const command = Array.isArray(t.command) ? (t.command as unknown[]) : [];
  if (!command.length || command.length > PACK_COMMAND_PARTS_MAX
    || !command.every((c) => typeof c === "string" && c.length && c.length <= PACK_COMMAND_PART_CHARS_MAX)) {
    errors.push(`${path}.command: must be a non-empty string array (max ${PACK_COMMAND_PARTS_MAX} parts, ${PACK_COMMAND_PART_CHARS_MAX} chars each)`);
    return undefined;
  }
  const argv = command as string[];
  if (argv[0]!.split("/").includes("..")) errors.push(`${path}.command[0]: '${echo(argv[0])}' must not contain a '..' segment`);
  const cls = t.class;
  if (cls !== "read" && cls !== "write") errors.push(`${path}.class: must be "read" or "write"`);
  if (suite && cls !== "write") {
    errors.push(`${path}.class: test execution is never read-only (suites spawn processes and write logs) — class must be "write"`);
  }
  const argsRaw: unknown = t.args ?? {};
  if (!isRecord(argsRaw)) errors.push(`${path}.args: must be an object`);
  const args: Record<string, unknown> = isRecord(argsRaw) ? argsRaw : {};
  if (Object.keys(args).length > PACK_TOOL_ARGS_MAX) errors.push(`${path}.args: at most ${PACK_TOOL_ARGS_MAX} declared args`);
  const declared = new Set(Object.keys(args));
  for (const ph of placeholders(argv)) {
    if (!declared.has(ph)) errors.push(`${path}.command: placeholder {${ph}} is not declared in ${path}.args`);
  }
  const toolArgs: Record<string, PackToolArg> = {};
  for (const [argName, argRaw] of Object.entries(args)) {
    const a = argRaw as Record<string, unknown>;
    if (typeof a?.pattern !== "string" || !a.pattern || a.pattern.length > PACK_ARG_PATTERN_CHARS_MAX) {
      errors.push(`${path}.args.${echo(argName)}.pattern: must be a non-empty regex string (max ${PACK_ARG_PATTERN_CHARS_MAX} chars)`);
      continue;
    }
    try {
      new RegExp(a.pattern);
    } catch {
      errors.push(`${path}.args.${echo(argName)}.pattern: '${echo(a.pattern)}' is not a valid regex`);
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
        errors.push(`${path}.cwd: '${echo(t.cwd)}' escapes the pack root`);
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
  if (!NAME_RE.test(name)) errors.push(`pack.name: '${echo(name)}' must match ${NAME_RE}`);
  if (typeof p.version !== "number" || !Number.isInteger(p.version) || p.version <= 0) errors.push("pack.version: must be a positive integer");
  if (typeof p.description !== "string" || !p.description) errors.push("pack.description: must be a non-empty string");
  const root = typeof p.root === "string" ? p.root : "";
  if (!root) errors.push("pack.root: must be a non-empty string");
  const languages = Array.isArray(p.languages) ? (p.languages as unknown[]) : [];
  if (!languages.length || languages.length > PACK_LANGUAGES_MAX || !languages.every((l) => typeof l === "string" && l)) errors.push(`pack.languages: must be a non-empty string array (max ${PACK_LANGUAGES_MAX})`);

  if (p.lead !== undefined && !isRecord(p.lead)) errors.push("pack.lead: must be an object");
  const leadRaw: Record<string, unknown> = isRecord(p.lead) ? p.lead : {};
  const lead: ProjectPack["lead"] = {};
  const roleTiersRaw: unknown = leadRaw.roleTiers ?? {};
  if (!isRecord(roleTiersRaw)) errors.push("pack.lead.roleTiers: must be an object");
  const roleTiers: Record<string, unknown> = isRecord(roleTiersRaw) ? roleTiersRaw : {};
  if (isRecord(roleTiersRaw)) {
    lead.roleTiers = {};
    for (const [role, tiers] of Object.entries(roleTiers)) {
      if (!PACK_ROLES.includes(role as SubagentRole)) {
        errors.push(`pack.lead.roleTiers.${echo(role)}: unknown role (known: ${PACK_ROLES.join(", ")})`);
        continue;
      }
      if (!Array.isArray(tiers) || !tiers.length || !tiers.every((t) => PACK_TIERS.includes(t as HarnessTier))) {
        errors.push(`pack.lead.roleTiers.${echo(role)}: must be a non-empty array of tiers (${PACK_TIERS.join(", ")})`);
        continue;
      }
      lead.roleTiers[role as SubagentRole] = tiers as HarnessTier[];
    }
  }
  const modelPinsRaw: unknown = leadRaw.modelPins ?? {};
  if (!isRecord(modelPinsRaw)) errors.push("pack.lead.modelPins: must be an object");
  const modelPins: Record<string, unknown> = isRecord(modelPinsRaw) ? modelPinsRaw : {};
  if (isRecord(modelPinsRaw)) {
    lead.modelPins = {};
    for (const [role, model] of Object.entries(modelPins)) {
      if (!PACK_ROLES.includes(role as SubagentRole)) errors.push(`pack.lead.modelPins.${echo(role)}: unknown role`);
      else if (typeof model !== "string" || !model) errors.push(`pack.lead.modelPins.${echo(role)}: must be a non-empty model id`);
      else lead.modelPins[role as SubagentRole] = model;
    }
  }
  const leadCeilings = {
    projectBudgetTokens: PACK_PROJECT_BUDGET_TOKENS_MAX,
    llmConcurrency: PACK_LLM_CONCURRENCY_MAX,
    toolConcurrency: PACK_TOOL_CONCURRENCY_MAX,
    maxSubagents: 128,
  } as const;
  for (const key of ["projectBudgetTokens", "llmConcurrency", "toolConcurrency", "maxSubagents"] as const) {
    const v = leadRaw[key];
    if (v == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > leadCeilings[key]) {
      errors.push(key === "maxSubagents" && typeof v === "number" && v > 128
        ? "pack.lead.maxSubagents: hard-capped at 128"
        : `pack.lead.${key}: must be a positive number ≤ ${leadCeilings[key]}`);
    } else lead[key] = Math.floor(v);
  }

  const toolsRawAll = Array.isArray(p.tools) ? (p.tools as unknown[]) : [];
  if (!toolsRawAll.length) errors.push("pack.tools: must declare at least one tool worker");
  if (toolsRawAll.length > PACK_TOOLS_MAX) errors.push(`pack.tools: at most ${PACK_TOOLS_MAX} tool workers`);
  const toolsRaw = toolsRawAll.slice(0, PACK_TOOLS_MAX);
  const tools: PackTool[] = [];
  const seenNames = new Set<string>();
  toolsRaw.forEach((t, i) => {
    const tool = validateTool(t, `pack.tools[${i}]`, root, errors, false);
    if (!tool) return;
    if (seenNames.has(tool.name)) errors.push(`pack.tools[${i}].name: duplicate tool name '${tool.name}'`);
    seenNames.add(tool.name);
    tools.push(tool);
  });

  if (p.suites !== undefined && !isRecord(p.suites)) errors.push("pack.suites: must be an object");
  const suitesRaw: Record<string, unknown> = isRecord(p.suites) ? p.suites : {};
  const scopedRawAll = Array.isArray(suitesRaw.scoped) ? (suitesRaw.scoped as unknown[]) : [];
  if (!scopedRawAll.length) errors.push("pack.suites.scoped: must declare at least one scoped suite command");
  if (scopedRawAll.length > PACK_SCOPED_SUITES_MAX) errors.push(`pack.suites.scoped: at most ${PACK_SCOPED_SUITES_MAX} scoped suites`);
  const scopedRaw = scopedRawAll.slice(0, PACK_SCOPED_SUITES_MAX);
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

  if (p.claims !== undefined && !isRecord(p.claims)) errors.push("pack.claims: must be an object");
  const claimsRaw: Record<string, unknown> = isRecord(p.claims) ? p.claims : {};
  if (typeof claimsRaw.recordDir !== "string" || !claimsRaw.recordDir) errors.push("pack.claims.recordDir: must name where claim records live (outside the fleet tree)");
  if (typeof claimsRaw.scopeRule !== "string" || !claimsRaw.scopeRule) errors.push("pack.claims.scopeRule: must state the scope-claim rule");

  if (p.conventions !== undefined && !isRecord(p.conventions)) errors.push("pack.conventions: must be an object");
  const convRaw: Record<string, unknown> = isRecord(p.conventions) ? p.conventions : {};
  if (typeof convRaw.scopedWhileIterating !== "boolean") errors.push("pack.conventions.scopedWhileIterating: must be a boolean");
  if (typeof convRaw.fullBatteryBeforeClose !== "boolean") errors.push("pack.conventions.fullBatteryBeforeClose: must be a boolean");
  const notes = Array.isArray(convRaw.notes) ? (convRaw.notes as unknown[]) : [];
  if (notes.length > PACK_NOTES_MAX || !notes.every((n) => typeof n === "string")) errors.push(`pack.conventions.notes: must be a string array (max ${PACK_NOTES_MAX})`);

  let inventory: ProjectPack["inventory"];
  if (p.inventory !== undefined) {
    if (!isRecord(p.inventory)) errors.push("pack.inventory: must be an object");
    const invRaw: Record<string, unknown> = isRecord(p.inventory) ? p.inventory : {};
    const itemsRawAll = Array.isArray(invRaw.items) ? (invRaw.items as unknown[]) : [];
    if (!itemsRawAll.length) errors.push("pack.inventory.items: must declare at least one inventory item");
    if (itemsRawAll.length > PACK_INVENTORY_ITEMS_MAX) errors.push(`pack.inventory.items: at most ${PACK_INVENTORY_ITEMS_MAX} inventory items`);
    const itemsRaw = itemsRawAll.slice(0, PACK_INVENTORY_ITEMS_MAX);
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
      if (!NAME_RE.test(id)) errors.push(`${path}.id: '${echo(id)}' must match ${NAME_RE}`);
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
          const argsRaw: Record<string, unknown> = isRecord(it.args) ? it.args : {};
          if ((it.args != null && !isRecord(it.args)) || !Object.values(argsRaw).every((v) => typeof v === "string")) {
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
          if (typeof it.maxLines !== "number" || !Number.isFinite(it.maxLines) || it.maxLines <= 0 || it.maxLines > 500) errors.push(`${path}.maxLines: must be a positive number ≤ 500`);
          else item.maxLines = Math.floor(it.maxLines);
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
  if (typeof packsDir !== "string" || !packsDir) {
    return { packs, failures: [{ file: "(invalid packs directory)", errors: ["packs directory must be a non-empty string path"] }] };
  }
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
  const pack = typeof name === "string" ? packs.find((p) => p.name === name) : undefined;
  if (pack) return pack;
  const known = packs.map((p) => p.name).join(", ") || "none";
  const failNote = failures.length ? `; invalid packs: ${failures.map((f) => f.file).join(", ")}` : "";
  throw new Error(`unknown pack '${echo(name)}' (known: ${known}${failNote})`);
}

/** Absolute, home-expanded project root for a pack. */
export function packRoot(pack: ProjectPack): string {
  const root = isRecord(pack) ? pack.root : undefined;
  if (typeof root !== "string" || !root) {
    throw new Error("pack root must be a non-empty string (validate the pack before use)");
  }
  return resolve(expandHome(root));
}

/** Substitute declared args into a command template, enforcing patterns.
 *  Delegates to the shared Legion substitution path so direct and
 *  bridged execution enforce identical allowlists. */
export function substituteArgs(tool: PackTool, args: Record<string, string>): string[] {
  if (!isRecord(tool)) throw new Error("pack tool '(invalid)': tool must be an object (validate the pack before use)");
  const label = typeof tool.name === "string" && tool.name ? tool.name : "unnamed";
  return substituteTemplate(tool.command as string[], tool.args as PackTool["args"], args, `pack tool '${echo(label)}'`);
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
  const packRec: Record<string, unknown> = isRecord(pack) ? pack : {};
  const packName = typeof packRec.name === "string" && packRec.name ? packRec.name : "unnamed";
  const suites: Record<string, unknown> = isRecord(packRec.suites) ? packRec.suites : {};
  const candidates: unknown[] = [
    ...(Array.isArray(packRec.tools) ? packRec.tools.slice(0, PACK_TOOLS_MAX) : []),
    ...(Array.isArray(suites.scoped) ? suites.scoped.slice(0, PACK_SCOPED_SUITES_MAX) : []),
    suites.battery,
  ];
  const tool = candidates.find((t): t is PackTool => isRecord(t) && typeof name === "string" && t.name === name);
  if (!tool) throw new Error(`pack '${echo(packName)}': unknown tool '${echo(name)}'`);
  if (isRecord(opts) && opts.readOnly && tool.class !== "read") {
    throw new Error(`pack '${echo(packName)}': tool '${echo(name)}' is write-class and refused in read-only mode`);
  }
  const argv = substituteArgs(tool, isRecord(args) ? args : (args == null ? {} : args));
  argv[0] = expandHome(argv[0]!);
  const cwd = resolve(packRoot(pack), typeof tool.cwd === "string" && tool.cwd ? tool.cwd : ".");
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), resolveProcTimeoutMs(tool.timeoutMs, 120_000));
  try {
    const [out, err] = await Promise.all([readProcOutputCapped(proc.stdout).then((o) => o.text), readProcOutputCapped(proc.stderr).then((o) => o.text)]);
    const code = await proc.exited;
    const lines = `${out}${err ? `\n${err}` : ""}`.trim().split("\n");
    const cap = clampCap(tool.outputCapLines, 40, 1, 500);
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
  const packRec: Record<string, unknown> = isRecord(pack) ? pack : {};
  const readOnly = isRecord(opts) && opts.readOnly === true;
  const suites: Record<string, unknown> = isRecord(packRec.suites) ? packRec.suites : {};
  const lead: Record<string, unknown> = isRecord(packRec.lead) ? packRec.lead : {};
  const tools: Record<string, LocalToolDef> = {};
  const bridge = (raw: unknown): void => {
    if (Object.keys(tools).length >= PACK_TOOLS_MAX + PACK_SCOPED_SUITES_MAX + 1) return;
    if (!isRecord(raw)) return;
    if (typeof raw.name !== "string" || !raw.name || tools[raw.name]) return;
    if (!Array.isArray(raw.command) || !raw.command.length
      || !raw.command.every((c) => typeof c === "string" && c.length)) return;
    const command = [...(raw.command as string[])];
    command[0] = expandHome(command[0]!);
    tools[raw.name] = {
      command,
      description: typeof raw.description === "string" ? raw.description : undefined,
      timeoutMs: typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
        ? Math.min(raw.timeoutMs, 3_600_000) : undefined,
      outputCapLines: raw.outputCapLines == null ? undefined : clampCap(raw.outputCapLines, 40, 1, 500),
      cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
      args: isRecord(raw.args) ? (raw.args as PackTool["args"]) : undefined,
      allowArgv: false,
    };
  };
  for (const tool of Array.isArray(packRec.tools) ? packRec.tools.slice(0, PACK_TOOLS_MAX) : []) {
    if (readOnly && !(isRecord(tool) && tool.class === "read")) continue;
    bridge(tool);
  }
  // Suites bridge as tools too (live-readiness): scoped suites + the
  // battery are test executions, always write-class, so read-only
  // bridges exclude them. A pack tool with the same name wins.
  if (!readOnly) {
    for (const suite of Array.isArray(suites.scoped) ? suites.scoped.slice(0, PACK_SCOPED_SUITES_MAX) : []) bridge(suite);
    bridge(suites.battery);
  }
  return {
    tools,
    shellAllowlist: [],
    maxSubagents: clampCap(lead.maxSubagents, 128, 1, 128),
    llmConcurrency: clampCap(lead.llmConcurrency, 4, 1, PACK_LLM_CONCURRENCY_MAX),
    toolConcurrency: clampCap(lead.toolConcurrency, 16, 1, PACK_TOOL_CONCURRENCY_MAX),
    projectBudgetTokens: clampCap(lead.projectBudgetTokens, 2_000_000, 1, PACK_PROJECT_BUDGET_TOKENS_MAX),
  };
}

/**
 * Read-only task gate for proof runs: every tool task must name a
 * read-only global or a read-class pack tool. Returns named errors.
 */
export function readOnlyTaskErrors(pack: ProjectPack, toolNames: string[]): string[] {
  // Safety gate: junk input is a named error, never a silent pass.
  if (!Array.isArray(toolNames)) {
    return ["read-only proof: tool names must be an array of tool name strings"];
  }
  const packRec: Record<string, unknown> = isRecord(pack) ? pack : {};
  const packName = typeof packRec.name === "string" && packRec.name ? packRec.name : "unnamed";
  const packTools = (Array.isArray(packRec.tools) ? packRec.tools.slice(0, PACK_TOOLS_MAX) : [])
    .filter((t): t is PackTool => isRecord(t) && typeof t.name === "string");
  const errors: string[] = [];
  const readPackTools = new Set(packTools.filter((t) => t.class === "read").map((t) => t.name));
  for (const name of toolNames.slice(0, PACK_TOOLS_MAX)) {
    if (typeof name === "string" && (READ_ONLY_GLOBALS.includes(name) || readPackTools.has(name))) continue;
    const known = typeof name === "string" ? packTools.find((t) => t.name === name) : undefined;
    errors.push(
      known
        ? `read-only proof: tool '${echo(name)}' is write-class in pack '${echo(packName)}'`
        : `read-only proof: tool '${echo(name)}' is neither a read-only global (${READ_ONLY_GLOBALS.join(", ")}) nor a read-class pack tool`,
    );
  }
  if (toolNames.length > PACK_TOOLS_MAX) {
    errors.push(`read-only proof: at most ${PACK_TOOLS_MAX} tool names per check`);
  }
  return errors;
}
