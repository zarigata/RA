// Workflow discovery + loading (P4.9). Workflows are TypeScript
// modules in `<project>/workflows/*.ts` or `~/.ra/workflows/*.ts`
// (RA_WORKFLOWS_DIR overrides both — tests and demos). Loading a
// workflow executes its module top-level: same trust as hooks and
// ra.json plugins — the user's own code. Structure is validated
// after load; a module that fails to import or validate is reported
// by name, never silently skipped.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { readDirNamesBounded } from "../server/bounded-dir.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { UsageError } from "../exit-codes.ts";
import { RA_ROOT } from "../paths.ts";
import { validateWorkflow, type ValidateOptions } from "./validate.ts";
import { WorkflowConfigError, type WorkflowDef } from "./types.ts";

/**
 * Directories searched for workflow modules, in priority order:
 * the project's own workflows/, then RA's shipped workflows/
 * (anchored at the repo root — `ra workflow list` from ra/ must
 * still find the shipped set; cli-smoke caught this), then
 * ~/.ra/workflows. RA_WORKFLOWS_DIR overrides all (tests/demos).
 */
/** W1-m entry bounds (PROVISIONAL, 2026-12-23): junk cwd/name/def/
 *  raw crashed load entry points (path TypeErrors, resolveInputs
 *  null def/raw + numeric boolean value, scaffoldWorkflow(null)
 *  coerced to "null" and WROTE workflows/null.ts, workflowTemplate
 *  interpolated an unvalidated name into generated code, unknown-
 *  input/findWorkflow echoed 100k-char names whole). Deny/default
 *  below; normal inputs byte-identical. */
const LOAD_ECHO_MAX = 512;
const echoLoad = (v: unknown): string => {
  const str = typeof v === "string" ? v : String(v);
  return str.length <= LOAD_ECHO_MAX ? str
    : `${str.slice(0, LOAD_ECHO_MAX)}… [truncated: ${str.length} chars exceeds the ${LOAD_ECHO_MAX}-char echo cap]`;
};
const isLoadObj = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const safeCwd = (cwd: unknown): string =>
  typeof cwd === "string" && cwd.length > 0 ? cwd : process.cwd();
const NAME_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const isSlugName = (v: unknown): v is string =>
  typeof v === "string" && v.length <= LOAD_ECHO_MAX && NAME_SLUG_RE.test(v);

export function workflowDirs(cwd = process.cwd()): string[] {
  if (process.env.RA_WORKFLOWS_DIR) return [process.env.RA_WORKFLOWS_DIR];
  return [...new Set([join(safeCwd(cwd), "workflows"), join(RA_ROOT, "workflows"), join(homedir(), ".ra", "workflows")])];
}

/** W1-m residual PROVISIONAL: streaming scan cap per workflow dir
 *  (real shipped 7); past it a named failure is reported and no
 *  further modules are imported — a subset is never silent. */
export const WORKFLOW_DIR_SCAN_MAX = 4096;

export interface LoadedWorkflow {
  def: WorkflowDef;
  file: string;
}

export interface WorkflowLoadResult {
  workflows: LoadedWorkflow[];
  failures: { file: string; errors: string[] }[];
}

async function importWorkflow(file: string): Promise<WorkflowDef> {
  const mtime = statSync(file).mtimeMs;
  const mod = (await import(`${file}?t=${mtime}`)) as Record<string, unknown>;
  const def = (mod.default ?? mod.workflow) as WorkflowDef | undefined;
  if (!isLoadObj(def)) {
    throw new Error("module must export a workflow definition (export default defineWorkflow({ ... }))");
  }
  return def;
}

/** Load + validate every workflow module in the search dirs. */
export async function loadWorkflows(cwd = process.cwd(), opts: ValidateOptions = {}): Promise<WorkflowLoadResult> {
  const safeOpts = isLoadObj(opts) ? opts : {};
  const workflows: LoadedWorkflow[] = [];
  const failures: WorkflowLoadResult["failures"] = [];
  const seen = new Set<string>();
  for (const dir of workflowDirs(cwd)) {
    if (!existsSync(dir)) continue;
    let scan: { names: string[]; truncated: boolean };
    try { scan = readDirNamesBounded(dir, WORKFLOW_DIR_SCAN_MAX); }
    catch { failures.push({ file: dir, errors: ["workflow directory is not a readable directory"] }); continue; }
    if (scan.truncated) failures.push({ file: dir, errors: [`workflow directory has more than ${WORKFLOW_DIR_SCAN_MAX} entries — too many to load completely; only the first ${WORKFLOW_DIR_SCAN_MAX} scanned entries were considered, trim it or raise the cap deliberately`] });
    for (const file of scan.names.filter((f) => f.endsWith(".ts")).sort()) {
      const path = join(dir, file);
      try {
        const def = await importWorkflow(path);
        const { errors } = validateWorkflow(def, safeOpts);
        if (errors.length) {
          failures.push({ file: path, errors });
          continue;
        }
        if (seen.has(def.name)) {
          failures.push({ file: path, errors: [`workflow.name: duplicate workflow '${echoLoad(def.name)}' (first definition wins)`] });
          continue;
        }
        seen.add(def.name);
        workflows.push({ def, file: path });
      } catch (e) {
        failures.push({ file: path, errors: [echoLoad(e instanceof Error ? e.message : String(e))] });
      }
    }
  }
  return { workflows, failures };
}

/** Find one workflow by name or throw a usage error naming the known set. */
export async function findWorkflow(name: string, cwd = process.cwd(), opts: ValidateOptions = {}): Promise<LoadedWorkflow> {
  if (!isSlugName(name)) {
    throw new UsageError(`unknown workflow '${echoLoad(name)}' (workflow names are slugs: a-z, 0-9, -)`);
  }
  const { workflows, failures } = await loadWorkflows(cwd, opts);
  const found = workflows.find((w) => w.def.name === name);
  if (found) return found;
  const invalid = failures.find((f) => f.file.endsWith(`/${name}.ts`));
  if (invalid) throw new WorkflowConfigError(`workflow '${name}' is invalid: ${invalid.errors.map(echoLoad).join("; ")} (run \`ra workflow validate ${name}\`)`);
  const known = workflows.map((w) => w.def.name).join(", ") || "none";
  throw new UsageError(`unknown workflow '${name}' (known: ${known}; scaffold one with \`ra workflow new ${name}\`)`);
}

/**
 * Resolve `--input k=v` pairs against the declared schema: coerce by
 * type, apply defaults, refuse unknown keys and missing requireds.
 */
export function resolveInputs(def: WorkflowDef, raw: Record<string, string>): Record<string, unknown> {
  if (!isLoadObj(def)) throw new UsageError("workflow definition must be an object — cannot resolve inputs");
  if (!isLoadObj(raw)) throw new UsageError(`workflow '${echoLoad(def.name)}': inputs must be key=value pairs`);
  if (def.inputs != null && !isLoadObj(def.inputs)) {
    throw new UsageError(`workflow '${echoLoad(def.name)}': inputs definition must be an object`);
  }
  const schema = isLoadObj(def.inputs) ? def.inputs : {};
  const declared = Object.keys(schema);
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(schema, key)) {
      const shown = declared.slice(0, 32).join(", ") || "none";
      const more = declared.length > 32 ? `, … (${declared.length - 32} more)` : "";
      throw new UsageError(`workflow '${echoLoad(def.name)}': unknown input '${echoLoad(key)}' (declared: ${shown}${more})`);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(schema)) {
    if (!isLoadObj(field)) throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' has an invalid field definition`);
    if (!["string", "number", "boolean", "json"].includes(field.type)) {
      throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' has unknown type '${echoLoad(field.type)}' (string|number|boolean|json)`);
    }
    const value = raw[name];
    if (value !== undefined && typeof value !== "string") {
      throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' must be a string value (got ${typeof value})`);
    }
    if (value === undefined) {
      if (field.default !== undefined) out[name] = field.default;
      else if (field.required) throw new UsageError(`workflow '${echoLoad(def.name)}': missing required input '${echoLoad(name)}' (--input ${echoLoad(name)}=...)`);
      continue;
    }
    switch (field.type) {
      case "string":
        out[name] = value;
        break;
      case "number": {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' needs a number (got '${echoLoad(value)}')`);
        out[name] = n;
        break;
      }
      case "boolean": {
        if (["true", "1", "yes"].includes(value.toLowerCase())) out[name] = true;
        else if (["false", "0", "no"].includes(value.toLowerCase())) out[name] = false;
        else throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' needs a boolean (got '${echoLoad(value)}')`);
        break;
      }
      case "json": {
        try {
          out[name] = JSON.parse(value);
        } catch {
          throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' needs valid JSON (got '${value.slice(0, 60)}')`);
        }
        break;
      }
      default:
        throw new UsageError(`workflow '${echoLoad(def.name)}': input '${echoLoad(name)}' has unknown type '${echoLoad(field.type)}' (string|number|boolean|json)`);
    }
  }
  return out;
}

/** The `ra workflow new` scaffold — passes validation as written. */
export function workflowTemplate(name: string): string {
  // The name is interpolated into generated code — slug only, never
  // raw caller text.
  if (!isSlugName(name)) {
    throw new UsageError(`workflow name '${echoLoad(name)}' must be a slug (a-z, 0-9, -)`);
  }
  // Absolute import so the scaffold loads from any workflows dir;
  // in the RA repo the relative "../ra/src/workflows/index.ts" also works.
  const indexPath = join(import.meta.dir, "index.ts");
  return `// ${name} — a saved RA workflow (P4.9). Plan in code: fan out,
// verify, synthesize. Docs: docs/WORKFLOWS.md.
import { defineWorkflow } from "${indexPath}";

export default defineWorkflow({
  name: "${name}",
  description: "TODO: what this workflow does, in one line",
  inputs: {
    topic: { type: "string", default: "the codebase", description: "What to investigate" },
  },
  budgetTokens: 200_000,
  steps: [
    {
      kind: "tool",
      id: "inventory",
      title: "list source files",
      tool: "glob",
      args: { pattern: "src/**/*.ts" },
    },
    {
      kind: "agent",
      id: "analyse",
      title: "analyse the inventory",
      role: "scout",
      prompt: "Analyse {input.topic} from this file inventory:\\n{inventory.summary}\\nName the three most important files and why.",
      inputs: ["inventory"],
      budgetTokens: 40_000,
    },
    {
      kind: "gate",
      id: "check",
      title: "analysis produced output",
      check: { kind: "step-status", step: "analyse", status: "done" },
    },
    {
      kind: "agent",
      id: "report",
      title: "write the report",
      role: "docs",
      prompt: "Write a short report on {input.topic} from this analysis:\\n{analyse.summary}",
      inputs: ["analyse", "check"],
      budgetTokens: 40_000,
    },
  ],
});
`;
}

/** Scaffold workflows/<name>.ts under cwd. Refuses to overwrite. */
export function scaffoldWorkflow(name: string, cwd = process.cwd()): string {
  if (!isSlugName(name)) throw new UsageError(`workflow name '${echoLoad(name)}' must be a slug (a-z, 0-9, -)`);
  if (typeof cwd !== "string" || cwd.length === 0) throw new UsageError("workflow scaffold directory is missing — refusing to write");
  const dir = process.env.RA_WORKFLOWS_DIR ?? join(cwd, "workflows");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.ts`);
  if (existsSync(file)) throw new UsageError(`workflow '${name}' already exists at ${file}`);
  writeFileSync(file, workflowTemplate(name));
  return file;
}
