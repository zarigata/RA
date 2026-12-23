// pack-inventory expansion (P5.4): derive a workflow's steps from the
// bound pack's inventory spec — the same spec `ra pack proof` executes
// (P4.7 remainder) — so one workflow inventories ANY pack instead of
// hard-coding the mmorpg test surface.
//
// Derived shape (mirrors the hand-written P4.9 original):
//   inv-<item> tool steps (read-class only; the pack validator already
//     refuses write-class inventory tools)
//   → parallel scouts, one per inventory group, each carrying only its
//     group's labelled evidence sections
//   → cross-check (verify) restating every ITEM line, PASS/FAIL
//   → gate on PASS → report (docs)
//
// Recorded handlers parse the labelled evidence in their prompts and
// count with the proof's own helpers (glob → path count, counter tool
// → bare number, read → evidence lines) — counts come from tool
// artifacts, never from model prose. Live lanes get the same prompts.

import type { PackInventoryItem, ProjectPack } from "../packs/pack.ts";
import { itemLine } from "../packs/proof.ts";
import { WorkflowConfigError, type WorkflowDef, type WorkflowStep, type RecordedHandler } from "./types.ts";

const SCOUT_BUDGET = 20_000;
const VERIFY_BUDGET = 30_000;
const REPORT_BUDGET = 30_000;

// W1-m entry bounds (2026-12-23, PROVISIONAL caps): junk def/pack
// shapes refuse by name instead of raw TypeError / silent expansion
// (5 MB labels, junk kind falling through to read, regex-hostile ids
// crashing recorded handlers, throwing getters leaking their value).
export const PACK_INVENTORY_ITEMS_MAX = 256;
export const PACK_INVENTORY_STRING_MAX = 1024;
const LABEL_MAX = 512;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  v != null && typeof v === "object" && !Array.isArray(v);
const bad = (msg: string): never => { throw new WorkflowConfigError(`pack-inventory: ${msg}`); };
function boundedStr(v: unknown, what: string, max = PACK_INVENTORY_STRING_MAX): string {
  if (typeof v !== "string" || !v || v.length > max) bad(`${what} must be a non-empty string of at most ${max} chars`);
  return v as string;
}
function sanitizeItem(raw: unknown, i: number): PackInventoryItem {
  const at = `pack.inventory.items[${i}]`;
  if (!isObj(raw)) bad(`${at} must be an object`);
  const id = boundedStr(raw.id, `${at}.id`, 64);
  if (!SLUG_RE.test(id)) bad(`${at}.id must match ${SLUG_RE}`);
  const group = boundedStr(raw.group, `${at}.group`, 64);
  if (!SLUG_RE.test(group)) bad(`${at}.group must match ${SLUG_RE}`);
  const item: PackInventoryItem = {
    id, group,
    label: boundedStr(raw.label, `${at}.label`, LABEL_MAX),
    kind: raw.kind as PackInventoryItem["kind"],
  };
  if (raw.countLabel !== undefined) item.countLabel = boundedStr(raw.countLabel, `${at}.countLabel`, LABEL_MAX);
  if (raw.kind === "glob") {
    item.pattern = boundedStr(raw.pattern, `${at}.pattern`);
    if (item.pattern.split("/").includes("..")) bad(`${at}.pattern must not contain a '..' segment`);
  } else if (raw.kind === "tool") {
    item.tool = boundedStr(raw.tool, `${at}.tool`, 128);
    if (raw.args !== undefined) {
      if (!isObj(raw.args) || Object.keys(raw.args).length > 32) bad(`${at}.args must be a string-valued object of at most 32 entries`);
      item.args = {};
      for (const [k, v] of Object.entries(raw.args)) item.args[boundedStr(k, `${at}.args key`, 128)] = boundedStr(v, `${at}.args value`);
    }
  } else if (raw.kind === "read") {
    item.file = boundedStr(raw.file, `${at}.file`);
    if (item.file.split("/").includes("..")) bad(`${at}.file must not contain a '..' segment`);
    if (raw.maxLines !== undefined) {
      if (!Number.isInteger(raw.maxLines) || (raw.maxLines as number) < 1 || (raw.maxLines as number) > 10_000)
        bad(`${at}.maxLines must be an integer between 1 and 10000`);
      item.maxLines = raw.maxLines as number;
    }
  } else bad(`${at}.kind must be "glob", "tool" or "read"`);
  return item;
}
const boundedPrompt = (prompt: unknown): string =>
  typeof prompt === "string" ? prompt.slice(0, 1_048_576) : "";

const escRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function section(prompt: string, itemId: string): string | undefined {
  const m = prompt.match(new RegExp(`ITEM ${escRe(itemId)} \\([^\\n]*\\):\\n([\\s\\S]*?)(?=\\nITEM |\\nARTIFACTS |\\n[A-Z][a-z]+ |$)`));
  return m?.[1];
}

function artifactsSection(prompt: string, itemId: string): string | undefined {
  const m = prompt.match(new RegExp(`ARTIFACTS ${escRe(itemId)}:\\n([\\s\\S]*?)(?=\\nITEM |\\nARTIFACTS |\\n[A-Z][a-z]+ |$)`));
  return m?.[1];
}

/**
 * Expand a `packInventory` workflow definition against a bound pack.
 * Throws WorkflowConfigError (exit 3) when the pack cannot drive an
 * inventory: template pack, missing inventory spec, or a step-budget
 * sum above the workflow budget.
 */
export function expandPackInventory(def: WorkflowDef, pack: ProjectPack): WorkflowDef {
  let defName: string, packName: string, items: PackInventoryItem[];
  let ownHandlers: Record<string, RecordedHandler>;
  try {
    if (!isObj(def)) bad("workflow definition must be an object");
    if (!isObj(pack)) bad("pack must be a loaded project pack object");
    defName = boundedStr(def.name, "workflow.name", 128);
    packName = boundedStr(pack.name, "pack.name", 128);
    if (!Number.isInteger(def.budgetTokens) || def.budgetTokens <= 0)
      bad("workflow.budgetTokens must be a positive integer");
    if (pack.template !== undefined && typeof pack.template !== "boolean") bad("pack.template must be a boolean");
    if (def.recordedHandlers !== undefined && !isObj(def.recordedHandlers))
      bad("workflow.recordedHandlers must be an object");
    ownHandlers = { ...((def.recordedHandlers ?? {}) as Record<string, RecordedHandler>) };
    if (Object.keys(ownHandlers).length > PACK_INVENTORY_ITEMS_MAX ||
        !Object.values(ownHandlers).every((h) => typeof h === "function"))
      bad("workflow.recordedHandlers values must be functions (at most 256)");
    if (pack.template) {
      throw new WorkflowConfigError(`workflow '${defName}': pack '${packName}' is a template (no real tree bound) — bind a real pack with --pack`);
    }
    if (pack.inventory !== undefined && !isObj(pack.inventory)) bad("pack.inventory must be an object");
    const rawItems = (pack.inventory as { items?: unknown } | undefined)?.items;
    if (rawItems !== undefined && !Array.isArray(rawItems)) bad("pack.inventory.items must be an array");
    if (!rawItems?.length) {
      throw new WorkflowConfigError(`workflow '${defName}': pack '${packName}' declares no inventory spec (pack.inventory.items) — add one or bind another pack`);
    }
    if (rawItems.length > PACK_INVENTORY_ITEMS_MAX)
      bad(`pack.inventory.items exceeds the ${PACK_INVENTORY_ITEMS_MAX}-item cap`);
    items = rawItems.map(sanitizeItem);
    const seen = new Set<string>();
    for (const it of items) { if (seen.has(it.id)) bad(`pack.inventory.items duplicate id '${it.id}'`); seen.add(it.id); }
  } catch (e) {
    if (e instanceof WorkflowConfigError) throw e;
    bad("definition or pack could not be read (a property access threw)");
  }
  const groups = [...new Set(items!.map((i) => i.group))];
  const totalBudget = groups.length * SCOUT_BUDGET + VERIFY_BUDGET + REPORT_BUDGET;
  if (totalBudget > def.budgetTokens) {
    throw new WorkflowConfigError(
      `workflow '${defName!}': pack '${packName!}' inventory needs ${totalBudget} step-budget tokens (${groups.length} groups) above the workflow budget ${def.budgetTokens} — raise budgetTokens`,
    );
  }

  const toolSteps: WorkflowStep[] = items.map((item) => {
    if (item.kind === "glob") {
      return { kind: "tool", id: `inv-${item.id}`, title: `${item.label} (glob ${item.pattern})`, tool: "glob", args: { pattern: item.pattern! } };
    }
    if (item.kind === "tool") {
      return { kind: "tool", id: `inv-${item.id}`, title: `${item.label} (pack tool ${item.tool})`, tool: item.tool!, args: { ...(item.args ?? {}) } };
    }
    return {
      kind: "tool", id: `inv-${item.id}`, title: `${item.label} (read ${item.file})`, tool: "read",
      args: { file: item.file!, maxLines: item.maxLines ?? 80 }, deps: [item.file!],
    };
  });

  const scoutSteps = groups.map((group) => {
    const groupItems = items.filter((i) => i.group === group);
    // Summaries are compressed returns (head+tail); glob counts must
    // come from the full artifact list, exactly as the pack proof
    // counts them (extractInventory) — so both ride in the packet.
    const evidence = groupItems.map((i) => `ITEM ${i.id} (${i.label}):\n{inv-${i.id}.summary}\nARTIFACTS ${i.id}:\n{inv-${i.id}.artifacts}`).join("\n");
    return {
      kind: "agent" as const,
      id: `scout-${group}`,
      title: `summarise ${group} inventory`,
      role: "scout",
      prompt: `Summarise the ${group} inventory items for pack ${packName!} from this tool evidence. Restate each item on its own line exactly as "ITEM <id>: <label>: <count> <countLabel>" when the evidence gives a count, else "ITEM <id>: <label>: <evidence head>". Name what was not checked.\n${evidence}`,
      inputs: groupItems.map((i) => `inv-${i.id}`),
      budgetTokens: SCOUT_BUDGET,
    };
  });

  const steps: WorkflowStep[] = [
    ...toolSteps,
    {
      kind: "parallel",
      id: "scouts",
      title: "summarise the inventory in parallel",
      inputs: toolSteps.map((s) => s.id),
      steps: scoutSteps,
    },
    {
      kind: "agent",
      id: "cross-check",
      title: "cross-check inventory counts",
      role: "verify",
      prompt: `Cross-check the scout inventory for pack ${packName!}: restate every ITEM line with its count, flag any item missing evidence or with a zero count, and end with PASS or FAIL.\nSCOUTS:\n{scouts.summary}`,
      inputs: ["scouts"],
      budgetTokens: VERIFY_BUDGET,
    },
    {
      kind: "gate",
      id: "cross-check-gate",
      title: "cross-check passed",
      check: { kind: "step-summary", step: "cross-check", includes: "PASS" },
      inputs: ["cross-check"],
    },
    {
      kind: "agent",
      id: "report",
      title: "compose inventory report",
      role: "docs",
      prompt: `Compose the compressed inventory report for pack ${packName!} from the cross-checked numbers. Name what was not checked (no suite executed — read-only inventory).\nCROSS_CHECK:\n{cross-check.summary}`,
      inputs: ["cross-check", "cross-check-gate"],
      budgetTokens: REPORT_BUDGET,
    },
  ];

  const handlers: Record<string, RecordedHandler> = {};
  for (const group of groups) {
    const groupItems = items.filter((i) => i.group === group);
    handlers[`scout-${group}`] = (rawPrompt) => {
      const prompt = boundedPrompt(rawPrompt);
      const lines = groupItems.map((item) => {
        if (item.kind === "glob") {
          const files = (artifactsSection(prompt, item.id) ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
          return `ITEM ${item.id}: ${item.label}: ${files.length}${item.countLabel ? ` ${item.countLabel}` : ""}`;
        }
        return `ITEM ${item.id}: ${itemLine(item, section(prompt, item.id))}`;
      });
      return `${lines.join("\n")}\nSkipped: executing any suite (read-only inventory). Not checked: suite pass/fail state.`;
    };
  }
  handlers["cross-check"] = (rawPrompt) => {
    const prompt = boundedPrompt(rawPrompt);
    const lines: string[] = [];
    let ok = true;
    for (const item of items) {
      const m = prompt.match(new RegExp(`ITEM ${escRe(item.id)}: ([^\\n]+)`));
      if (!m) {
        ok = false;
        lines.push(`ITEM ${item.id}: ${item.label}: MISSING evidence`);
        continue;
      }
      lines.push(`ITEM ${item.id}: ${m[1]}`);
      // Counted items (glob / counter tool with a countLabel) must show
      // a positive count in the scout's restated line.
      const n = Number(m[1].match(/:\s(\d+)\b/)?.[1] ?? NaN);
      if ((item.kind === "glob" || (item.kind === "tool" && item.countLabel)) && !(n > 0)) ok = false;
    }
    return `Cross-check ${ok ? "PASS" : "FAIL"}:\n${lines.join("\n")}\nCounts come from independent tool workers (glob vs counter totals). Not checked: live suite results.`;
  };
  handlers.report = (rawPrompt) => {
    const prompt = boundedPrompt(rawPrompt);
    const m = prompt.match(/Cross-check PASS:\n([\s\S]*?)\nCounts come from/);
    const body = (m?.[1] ?? "").split("\n").map((l) => l.replace(/^ITEM [^:]+: /, "")).join("; ");
    return `Test surface for pack ${packName!}: ${body}. Inventory only — no suite was executed in this read-only run.`;
  };

  let base: WorkflowDef;
  try { base = { ...def }; } catch { bad("definition could not be read (a property access threw)"); }
  return {
    ...base!,
    packInventory: undefined,
    requiresPack: packName!,
    steps,
    recordedHandlers: { ...handlers, ...ownHandlers! },
  };
}
