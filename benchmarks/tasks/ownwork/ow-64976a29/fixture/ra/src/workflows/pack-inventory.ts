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

import type { ProjectPack } from "../packs/pack.ts";
import { groupsOf, itemLine } from "../packs/proof.ts";
import { WorkflowConfigError, type WorkflowDef, type WorkflowStep, type RecordedHandler } from "./types.ts";

const SCOUT_BUDGET = 20_000;
const VERIFY_BUDGET = 30_000;
const REPORT_BUDGET = 30_000;

function section(prompt: string, itemId: string): string | undefined {
  const m = prompt.match(new RegExp(`ITEM ${itemId} \\([^\\n]*\\):\\n([\\s\\S]*?)(?=\\nITEM |\\nARTIFACTS |\\n[A-Z][a-z]+ |$)`));
  return m?.[1];
}

function artifactsSection(prompt: string, itemId: string): string | undefined {
  const m = prompt.match(new RegExp(`ARTIFACTS ${itemId}:\\n([\\s\\S]*?)(?=\\nITEM |\\nARTIFACTS |\\n[A-Z][a-z]+ |$)`));
  return m?.[1];
}

/**
 * Expand a `packInventory` workflow definition against a bound pack.
 * Throws WorkflowConfigError (exit 3) when the pack cannot drive an
 * inventory: template pack, missing inventory spec, or a step-budget
 * sum above the workflow budget.
 */
export function expandPackInventory(def: WorkflowDef, pack: ProjectPack): WorkflowDef {
  if (pack.template) {
    throw new WorkflowConfigError(`workflow '${def.name}': pack '${pack.name}' is a template (no real tree bound) — bind a real pack with --pack`);
  }
  const items = pack.inventory?.items ?? [];
  if (!items.length) {
    throw new WorkflowConfigError(`workflow '${def.name}': pack '${pack.name}' declares no inventory spec (pack.inventory.items) — add one or bind another pack`);
  }
  const groups = groupsOf(pack);
  const totalBudget = groups.length * SCOUT_BUDGET + VERIFY_BUDGET + REPORT_BUDGET;
  if (totalBudget > def.budgetTokens) {
    throw new WorkflowConfigError(
      `workflow '${def.name}': pack '${pack.name}' inventory needs ${totalBudget} step-budget tokens (${groups.length} groups) above the workflow budget ${def.budgetTokens} — raise budgetTokens`,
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
      prompt: `Summarise the ${group} inventory items for pack ${pack.name} from this tool evidence. Restate each item on its own line exactly as "ITEM <id>: <label>: <count> <countLabel>" when the evidence gives a count, else "ITEM <id>: <label>: <evidence head>". Name what was not checked.\n${evidence}`,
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
      prompt: `Cross-check the scout inventory for pack ${pack.name}: restate every ITEM line with its count, flag any item missing evidence or with a zero count, and end with PASS or FAIL.\nSCOUTS:\n{scouts.summary}`,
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
      prompt: `Compose the compressed inventory report for pack ${pack.name} from the cross-checked numbers. Name what was not checked (no suite executed — read-only inventory).\nCROSS_CHECK:\n{cross-check.summary}`,
      inputs: ["cross-check", "cross-check-gate"],
      budgetTokens: REPORT_BUDGET,
    },
  ];

  const handlers: Record<string, RecordedHandler> = {};
  for (const group of groups) {
    const groupItems = items.filter((i) => i.group === group);
    handlers[`scout-${group}`] = (prompt) => {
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
  handlers["cross-check"] = (prompt) => {
    const lines: string[] = [];
    let ok = true;
    for (const item of items) {
      const m = prompt.match(new RegExp(`ITEM ${item.id}: ([^\\n]+)`));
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
  handlers.report = (prompt) => {
    const m = prompt.match(/Cross-check PASS:\n([\s\S]*?)\nCounts come from/);
    const body = (m?.[1] ?? "").split("\n").map((l) => l.replace(/^ITEM [^:]+: /, "")).join("; ");
    return `Test surface for pack ${pack.name}: ${body}. Inventory only — no suite was executed in this read-only run.`;
  };

  return {
    ...def,
    packInventory: undefined,
    requiresPack: pack.name,
    steps,
    recordedHandlers: { ...handlers, ...(def.recordedHandlers ?? {}) },
  };
}
