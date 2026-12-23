// Pack proof (P4.7, generalised): RA's Legion lead runs a read-only
// test-surface inventory against ANY pack declaring an `inventory`
// spec — glob listings, counter tools, and evidence reads executed
// by tool workers through the Legion bridge (arg-taking and
// subdir-cwd pack tools included, allowlists intact) — against a
// single-agent recorded baseline on the same task.
//
// Honesty contract (same as the P4.11 pilot): no model endpoint is
// reachable from the build VM, so LLM subagents run on the recorded
// lane (deterministic restatements of the tool evidence, tokens =
// chars/4 over real prompts, stated latency model). Tool workers are
// fully real and read-class only: the task list passes
// readOnlyTaskErrors before the lead starts, no task is write-flagged
// (so no worktrees), and the fleet tree is snapshotted with
// `git --no-optional-locks` before/after (HEAD + porcelain hash) as
// untouched evidence. The structured inventory numbers come from
// tool-worker artifacts/results, never from LLM prose. Proven: pack
// loading, read-only enforcement, Legion scheduling over a foreign
// tree, compressed-return assembly. Not proven: live-model quality,
// live wall-clock, any write path (the live fleet pilot stays gated
// on live numbers + the director's project pick).

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { LegionLead } from "../legion/lead.ts";
import { recordedLlmLane } from "../legion/recorded.ts";
import type { LegionRunReport, LegionTask, TreeEmitter } from "../legion/types.ts";
import { packRoot, packToLegionConfig, readOnlyTaskErrors, type PackInventoryItem, type ProjectPack } from "./pack.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { HookRuntime } from "../hooks/runtime.ts";
import { validateHooksConfig } from "../hooks/config.ts";
import type { HookDef } from "../hooks/types.ts";
import { armProcKill, readProcOutputCapped } from "../proc-output.ts";

/** Fleet-snapshot git read kill bound. PROVISIONAL. */
export const PROOF_GIT_TIMEOUT_MS = 30_000;
/** PROVISIONAL entry bounds (W1-m, 2026-12-23): junk roots silently
 *  snapshotted cwd, junk mode silently ran legion, parsers raw
 *  TypeError on null, bareCount returned Infinity, 100k inventory
 *  items hung buildProofTasks O(n^2). Named refusal / deny-to-
 *  default / caps; normal behaviour identical. */
export const PROOF_ITEMS_MAX = 1024;
export const PROOF_TEXT_MAX_CHARS = 4_000_000;
const proofItems = (pack: any): PackInventoryItem[] =>
  (Array.isArray(pack?.inventory?.items) ? pack.inventory.items : [])
    .filter((i: any) => i && typeof i === "object")
    .slice(0, PROOF_ITEMS_MAX);

/**
 * Hooks for a pack run (P4.8): ra.json hooks first (user policy), then
 * pack hooks. Config load failure degrades to pack hooks only — the
 * proof must not die because the dev VM's ra.json is absent.
 */
export function packHookRuntime(pack: ProjectPack, emitTree?: TreeEmitter): HookRuntime {
  if (!pack || typeof pack !== "object" || typeof pack.name !== "string" || !pack.name) {
    throw new Error("pack proof: pack with a name is required for hook runtime");
  }
  if (pack.hooks !== undefined && (!Array.isArray(pack.hooks) || pack.hooks.some((h: any) => !h || typeof h !== "object"))) {
    throw new Error("pack proof: pack hooks must be an array of hook objects — refusing to silently drop hook policy");
  }
  let configHooks: HookDef[] = [];
  try {
    configHooks = validateHooksConfig(loadRaConfig(ANUBIS_HOME).hooks).hooks;
  } catch { /* no readable ra.json: pack hooks only */ }
  return new HookRuntime([...configHooks, ...(pack.hooks ?? [])], {
    sessionId: `pack-proof-${pack.name}`,
    projectRoot: packRoot(pack),
    emitTree: typeof emitTree === "function" ? (e) => emitTree(e) : undefined,
  });
}

export interface FleetSnapshot {
  head: string;
  porcelain: string;
  porcelainLines: number;
  /** sha256 of the porcelain text — drift evidence without dumping paths. */
  porcelainHash: string;
}

async function gitRead(root: string, argv: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "--no-optional-locks", ...argv], { cwd: root, stdout: "pipe", stderr: "pipe" });
  // W1-m: a wedged git (fsmonitor/lock) held the snapshot forever.
  const kill = armProcKill(proc, PROOF_GIT_TIMEOUT_MS);
  let out;
  try {
    [out] = await Promise.all([readProcOutputCapped(proc.stdout), readProcOutputCapped(proc.stderr), proc.exited]);
  } finally { kill.clear(); }
  if (kill.timedOut()) throw new Error(`git ${argv[0]} timed out after ${PROOF_GIT_TIMEOUT_MS}ms — snapshot refused, not partial`);
  // A truncated porcelain would hash as false drift evidence — refuse
  // by name instead of returning partial truth.
  if (out.truncated) throw new Error(`git ${argv[0]} output exceeded ${out.totalBytes} bytes cap — snapshot refused, not partial`);
  return out.text.trim();
}

/** Read-only fleet-tree snapshot (no index refresh, no writes). */
export async function snapshotFleetTree(root: string): Promise<FleetSnapshot> {
  if (typeof root !== "string" || !root.trim() || root.length > 4096) {
    throw new Error("pack proof: snapshot root must be a non-empty string path (junk roots never snapshot cwd)");
  }
  const head = await gitRead(root, ["rev-parse", "HEAD"]);
  const porcelain = await gitRead(root, ["status", "--porcelain"]);
  return {
    head,
    porcelain,
    porcelainLines: porcelain ? porcelain.split("\n").length : 0,
    porcelainHash: createHash("sha256").update(porcelain).digest("hex"),
  };
}

function firstInt(text: string): number {
  const m = text.match(/\b(\d{1,7})\b/);
  return m ? Number(m[1]) : 0;
}

/**
 * Parse the lead's evidence format (`[taskId] summary` blocks) out of
 * an LLM prompt. Summaries are multi-line; a block runs until the
 * next `[proof-…]` header.
 */
export function parseEvidenceBlocks(prompt: string): Map<string, string> {
  const blocks = new Map<string, string>();
  if (typeof prompt !== "string") return blocks;
  const parts = prompt.slice(0, PROOF_TEXT_MAX_CHARS).split(/\n(?=\[proof-[^\]]+\] )/);
  for (const part of parts) {
    const m = part.match(/^\[(proof-[^\]]+)\] ([\s\S]*)$/);
    if (m) blocks.set(m[1]!, m[2]!.trim());
  }
  return blocks;
}

/** Count path-like lines in a glob summary (evidence may truncate; the
 *  structured inventory uses artifacts, scouts restate what they see). */
export function countPaths(text: string): number {
  const paths = new Set<string>();
  if (typeof text !== "string") return 0;
  for (const line of text.slice(0, PROOF_TEXT_MAX_CHARS).split("\n")) {
    const t = line.trim();
    if (/^[\w./-]+\.\w+$/.test(t) && !t.startsWith("…")) paths.add(t);
  }
  return paths.size;
}

/** Counter tools print a bare number; anything else (git log, HEAD sha)
 *  is evidence, not a count. */
export function bareCount(text: string): number | null {
  if (typeof text !== "string") return null;
  const t = text.trim();
  return /^\d{1,15}$/.test(t) ? Number(t) : null;
}

export function itemCountFromBlock(item: PackInventoryItem, block: string | undefined): number | null {
  if (!item || typeof item !== "object" || typeof block !== "string") return null;
  if (item.kind === "tool") return bareCount(block);
  if (item.kind === "glob") return countPaths(block);
  return null;
}

export function itemLine(item: PackInventoryItem, block: string | undefined): string {
  const it: any = item && typeof item === "object" ? item : {};
  const label = boundProofRender(it.label, "label", PROOF_RENDER_ID_MAX_CHARS);
  const text = typeof block === "string" ? block : undefined;
  if (it.kind === "read") return `${label}: evidence captured (${text ? text.slice(0, PROOF_TEXT_MAX_CHARS).split("\n").length : 0} lines)`;
  const n = itemCountFromBlock(it, text);
  if (n != null) return `${label}: ${n}${it.countLabel ? ` ${boundProofRender(it.countLabel, "countLabel", PROOF_RENDER_ID_MAX_CHARS)}` : ""}`;
  const head = (text ?? "").split("\n")[0]?.slice(0, 60) || "no evidence";
  return `${label}: ${head}`;
}

export function groupsOf(pack: ProjectPack): string[] {
  return [...new Set(proofItems(pack).map((i) => i.group).filter((g) => typeof g === "string" && g))];
}

function toolTaskId(mode: "legion" | "baseline", itemId: string): string {
  return `proof-${mode === "legion" ? "" : "b-"}t-${itemId}`;
}

function itemToolTask(mode: "legion" | "baseline", item: PackInventoryItem): LegionTask {
  const id = toolTaskId(mode, item.id);
  if (item.kind === "glob") {
    return { id, title: `${item.label} (glob ${item.pattern})`, role: "scout", tool: { name: "glob", args: { pattern: item.pattern! } } };
  }
  if (item.kind === "tool") {
    return { id, title: `${item.label} (pack tool ${item.tool})`, role: "scout", tool: { name: item.tool!, args: { ...(item.args ?? {}) } } };
  }
  return {
    id,
    title: `${item.label} (read ${item.file})`,
    role: "scout",
    tool: { name: "read", args: { file: item.file!, maxLines: item.maxLines ?? 80 }, deps: [item.file!] },
  };
}

export function buildProofTasks(pack: ProjectPack, mode: "legion" | "baseline"): LegionTask[] {
  if (!pack || typeof pack !== "object") throw new Error("pack proof: pack is required to build proof tasks");
  if (mode !== "legion" && mode !== "baseline") throw new Error(`pack proof: mode '${String(mode).slice(0, 128)}' must be legion or baseline`);
  const items = proofItems(pack);
  const tools = items.map((item) => itemToolTask(mode, item));
  if (mode === "baseline") {
    const packetFiles = items.filter((i) => i.kind === "read").map((i) => i.file!);
    return [
      ...tools,
      {
        id: "proof-b-draft",
        title: `draft full ${pack.name} inventory in one pass (baseline)`,
        role: "builder",
        packetFiles,
        prompt: `Produce the full ${pack.name} test-surface inventory from the tool evidence and context packet: every item count with its label. Inventory only — do not claim any suite result.`,
        after: tools.map((t) => t.id),
      },
      {
        id: "proof-b-verify",
        title: "verify inventory against evidence (baseline)",
        role: "verify",
        // The baseline has no compressed-return layer: verifying means
        // re-reading the raw tool evidence alongside the draft. The
        // Legion cross-check instead reads scout summaries — that
        // asymmetry is the token law this proof measures.
        prompt: "Check the draft inventory numbers against the tool evidence. Flag any number you cannot trace.",
        after: ["proof-b-draft", ...tools.map((t) => t.id)],
      },
    ];
  }
  const firstGlob = items.find((i) => i.kind === "glob");
  const legionTools: LegionTask[] = [...tools];
  if (firstGlob) {
    legionTools.push({
      id: `${toolTaskId("legion", firstGlob.id)}-again`,
      title: `re-run ${firstGlob.label} (cache probe)`,
      role: "scout",
      tool: { name: "glob", args: { pattern: firstGlob.pattern! } },
      after: [toolTaskId("legion", firstGlob.id)],
    });
  }
  const scouts: LegionTask[] = groupsOf(pack).map((group) => ({
    id: `proof-s-${group}`,
    title: `summarise ${group} inventory`,
    role: "scout",
    prompt: `Summarise the ${group} inventory items from the tool evidence: restate each item's count with its label. Name what was not checked.`,
    after: items.filter((i) => i.group === group).map((i) => toolTaskId("legion", i.id)),
  }));
  return [
    ...legionTools,
    ...scouts,
    {
      id: "proof-v-cross",
      title: "cross-check inventory counts",
      role: "verify",
      prompt: "Cross-check the scout counts: every group present, every counter traced to a tool block. Restate every number with its source.",
      after: scouts.map((s) => s.id),
    },
    {
      id: "proof-d-report",
      title: "compose inventory report",
      role: "docs",
      prompt: `Compose the compressed ${pack.name} inventory report from the cross-checked numbers. Name what was not checked (no suite executed).`,
      after: ["proof-v-cross"],
    },
  ];
}

function proofHandlers(pack: ProjectPack) {
  const items = proofItems(pack);
  const handlers: Record<string, (prompt: string) => string> = {};
  for (const group of groupsOf(pack)) {
    handlers[`proof-s-${group}`] = (prompt) => {
      const blocks = parseEvidenceBlocks(prompt);
      const lines = items
        .filter((i) => i.group === group)
        .map((item) => itemLine(item, blocks.get(toolTaskId("legion", item.id))));
      return `${group}: ${lines.join("; ")}. Skipped: executing any suite (read-only proof). Not checked: suite pass/fail state.`;
    };
  }
  handlers["proof-v-cross"] = (prompt) => {
    const blocks = parseEvidenceBlocks(prompt);
    const problems: string[] = [];
    const restated: string[] = [];
    for (const group of groupsOf(pack)) {
      const scout = blocks.get(`proof-s-${group}`);
      if (!scout) {
        problems.push(`group '${group}' scout missing`);
        continue;
      }
      restated.push(scout.replace(/^[^:]+: /, "").replace(/\. Skipped:.*$/, ""));
      for (const item of items.filter((i) => i.group === group && i.kind === "tool" && i.countLabel)) {
        const m = scout.match(new RegExp(`${item.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\d+)`));
        if (!m) problems.push(`counter '${item.id}' not restated by scout`);
        else if (Number(m[1]) <= 0) problems.push(`counter '${item.id}' restated as 0`);
      }
    }
    return `Cross-check ${problems.length ? "FAIL" : "PASS"}: ${restated.join(" | ")}.${problems.length ? ` Problems: ${problems.join("; ")}.` : " Every counter traced to a tool-worker block."} Not checked: live suite results.`;
  };
  handlers["proof-d-report"] = (prompt) => {
    const blocks = parseEvidenceBlocks(prompt);
    const cross = blocks.get("proof-v-cross") ?? "";
    const body = cross.replace(/^Cross-check (PASS|FAIL): /, "").replace(/\. Not checked:.*$/, "");
    return `${pack.name} test surface: ${body}. Full battery: ${pack.suites.battery.command.join(" ")} (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.`;
  };
  handlers["proof-b-draft"] = (prompt) => {
    const blocks = parseEvidenceBlocks(prompt);
    const lines = items.map((item) => itemLine(item, blocks.get(toolTaskId("baseline", item.id))));
    return `${pack.name} test surface: ${lines.join("; ")}. Battery: ${pack.suites.battery.command.join(" ")}. Inventory only — no suite executed.`;
  };
  handlers["proof-b-verify"] = (prompt) => {
    const blocks = parseEvidenceBlocks(prompt);
    const draft = blocks.get("proof-b-draft") ?? "";
    const traced = items.filter((i) => i.kind !== "read" && draft.includes(`${i.label}:`)).length;
    return `Verify: draft restates ${traced}/${items.filter((i) => i.kind !== "read").length} counted items from tool evidence. No suite executed (read-only).`;
  };
  return handlers;
}

export interface InventoryItemResult {
  id: string;
  label: string;
  group: string;
  kind: PackInventoryItem["kind"];
  /** Exact count from tool artifacts/results; null for read items. */
  count: number | null;
  countLabel?: string;
  /** glob: matched files (worker-capped); tool/read: summary head. */
  detail: string;
  files?: string[];
}

/** Structured inventory from Legion tool results — never from LLM prose. */
export function extractInventory(pack: ProjectPack, legion: LegionRunReport): InventoryItemResult[] {
  const results: any[] = Array.isArray((legion as any)?.results)
    ? (legion as any).results.filter((x: any) => x && typeof x === "object") : [];
  return proofItems(pack).map((item) => {
    const r = results.find((x) => x.taskId === toolTaskId("legion", item.id));
    if (item.kind === "glob") {
      const files: string[] = Array.isArray(r?.artifacts) ? r.artifacts.filter((f: any) => typeof f === "string") : [];
      return { id: item.id, label: item.label, group: item.group, kind: item.kind, count: files.length, countLabel: item.countLabel, detail: files.slice(0, 3).join(", ") + (files.length > 3 ? `, +${files.length - 3} more` : ""), files };
    }
    if (item.kind === "tool") {
      return { id: item.id, label: item.label, group: item.group, kind: item.kind, count: r ? bareCount(r.summary) : null, countLabel: item.countLabel, detail: (typeof r?.summary === "string" ? r.summary : "").split("\n")[0]?.slice(0, 120) ?? "" };
    }
    return { id: item.id, label: item.label, group: item.group, kind: item.kind, count: null, countLabel: item.countLabel, detail: r ? `${(typeof r.summary === "string" ? r.summary : "").slice(0, PROOF_TEXT_MAX_CHARS).split("\n").length} lines captured from ${item.file}` : "missing" };
  });
}

export interface FleetProofResult {
  pack: string;
  root: string;
  before: FleetSnapshot;
  after: FleetSnapshot;
  treeUntouched: boolean;
  baseline: LegionRunReport;
  legion: LegionRunReport;
  inventory: { items: InventoryItemResult[] };
  narrative: string;
}

export async function runFleetProof(pack: ProjectPack, opts: { emitTree?: TreeEmitter } = {}): Promise<FleetProofResult> {
  if (!pack || typeof pack !== "object" || typeof pack.name !== "string" || !pack.name) {
    throw new Error("pack proof: pack with a name is required");
  }
  opts = opts && typeof opts === "object" ? opts : {};
  if (pack.template) {
    throw new Error(`pack '${pack.name}' is a template (root '${pack.root}' is a placeholder) — bind a real root before proof`);
  }
  if (!Array.isArray(pack.inventory?.items) || !pack.inventory.items.length) {
    throw new Error(`pack '${pack.name}' declares no inventory spec — add pack.inventory.items (see docs/PACKS.md) before proof`);
  }
  const root = packRoot(pack);
  if (!existsSync(root)) throw new Error(`pack '${pack.name}': root ${root} does not exist on this machine`);
  const legionTasks = buildProofTasks(pack, "legion");
  const baselineTasks = buildProofTasks(pack, "baseline");
  const toolNames = [...legionTasks, ...baselineTasks].filter((t) => t.tool).map((t) => t.tool!.name);
  const gateErrors = readOnlyTaskErrors(pack, toolNames);
  if (gateErrors.length) throw new Error(`read-only gate refused the proof task list: ${gateErrors.join("; ")}`);
  if ([...legionTasks, ...baselineTasks].some((t) => t.write)) throw new Error("read-only proof: write-flagged tasks are forbidden (worktrees write to .git)");

  const before = await snapshotFleetTree(root);
  const runMode = async (mode: "legion" | "baseline", tasks: LegionTask[]) => {
    const lead = new LegionLead({
      project: `pack-${pack.name}-proof-${mode}`,
      cwd: root,
      config: {
        ...packToLegionConfig(pack, { readOnly: true }),
        llmConcurrency: mode === "legion" ? 3 : 1,
        toolConcurrency: mode === "legion" ? 8 : 1,
      },
      runLlm: recordedLlmLane({ handlers: proofHandlers(pack) }),
      emitTree: opts.emitTree,
      hooks: packHookRuntime(pack, opts.emitTree),
    });
    return lead.run(tasks);
  };
  const baseline = await runMode("baseline", baselineTasks);
  const legion = await runMode("legion", legionTasks);
  const after = await snapshotFleetTree(root);

  const docs = legion.results.find((r) => r.taskId === "proof-d-report");
  return {
    pack: pack.name,
    root,
    before,
    after,
    treeUntouched: before.head === after.head && before.porcelainHash === after.porcelainHash,
    baseline,
    legion,
    inventory: { items: extractInventory(pack, legion) },
    narrative: docs?.summary ?? "",
  };
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): proof fields echoed
 *  whole, inventory rows uncapped, threw on null — 10K-char fields x
 *  1K rows rendered 50,100,772 chars on 03d98b1. Identifier 512 /
 *  detail 2,048 / narrative 8,192 / rows 100 mirror prior render
 *  caps; truncation/omission named, normal reports byte-identical,
 *  already-marked text un-re-truncated, hostile shapes render. */
export const PROOF_RENDER_ID_MAX_CHARS = 512;
export const PROOF_RENDER_DETAIL_MAX_CHARS = 2_048;
export const PROOF_RENDER_NARRATIVE_MAX_CHARS = 8_192;
export const PROOF_RENDER_ROWS_MAX = 100;
const PROOF_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundProofRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && PROOF_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
const proofNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const proofCell = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : boundProofRender(v, "number", PROOF_RENDER_ID_MAX_CHARS);

/** Render the compressed report artifact (benchmarks/*.md). */
export function renderProofReport(r: FleetProofResult, date: string, batteryCommand: string): string {
  const rep: any = r ?? {};
  const b: any = rep.baseline?.totals ?? {};
  const l: any = rep.legion?.totals ?? {};
  const before: any = rep.before ?? {};
  const after: any = rep.after ?? {};
  const pack = boundProofRender(rep.pack, "pack", PROOF_RENDER_ID_MAX_CHARS);
  const pct = (a: number, c: number) => (c ? `${(((a - c) / c) * 100).toFixed(0)}%` : "—");
  const bTok = proofNum(b.tokensIn) + proofNum(b.tokensOut);
  const lTok = proofNum(l.tokensIn) + proofNum(l.tokensOut);
  const items: any[] = Array.isArray(rep.inventory?.items) ? rep.inventory.items : [];
  const rowLines = items.slice(0, PROOF_RENDER_ROWS_MAX).map((raw) => {
    const i: any = raw ?? {};
    const count = i.count == null ? "—" : typeof i.count === "number" && Number.isFinite(i.count) ? i.count.toLocaleString("en-US") : boundProofRender(i.count, "count", PROOF_RENDER_ID_MAX_CHARS);
    return `| ${boundProofRender(i.label, "label", PROOF_RENDER_ID_MAX_CHARS)} | ${boundProofRender(i.group, "group", PROOF_RENDER_ID_MAX_CHARS)} | ${boundProofRender(i.kind, "kind", PROOF_RENDER_ID_MAX_CHARS)} | ${count}${i.countLabel ? ` ${boundProofRender(i.countLabel, "countLabel", PROOF_RENDER_ID_MAX_CHARS)}` : ""} | ${boundProofRender(i.detail, "detail", PROOF_RENDER_DETAIL_MAX_CHARS).replace(/\|/g, "\\|")} |`;
  });
  if (items.length > PROOF_RENDER_ROWS_MAX) rowLines.push(`| (${items.length - PROOF_RENDER_ROWS_MAX} more inventory item(s) omitted in render: ${PROOF_RENDER_ROWS_MAX}-row cap) | | | | |`);
  const rows = rowLines.join("\n");
  return `# Fleet pack proof — ${pack} test-surface inventory (${boundProofRender(date, "date", PROOF_RENDER_ID_MAX_CHARS)})

Task: inventory the ${pack} test surface through the \`${pack}\`
pack's inventory spec, read-only. Single-agent recorded baseline vs
Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode. Inventory counts come from tool-worker
artifacts/results, not from LLM prose.

## Inventory (from Legion tool workers)

${boundProofRender(rep.narrative, "narrative", PROOF_RENDER_NARRATIVE_MAX_CHARS)}

| Item | Group | Kind | Count | Detail |
|---|---|---|---|---|
${rows}

- Battery: \`${boundProofRender(batteryCommand, "batteryCommand", PROOF_RENDER_ID_MAX_CHARS)}\` (pack \`suites.battery\`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | ${proofCell(b.subagents)} | ${proofCell(l.subagents)} |
| Tool workers | ${proofCell(b.toolWorkers)} | ${proofCell(l.toolWorkers)} |
| LLM calls | ${proofCell(b.llmCalls)} | ${proofCell(l.llmCalls)} |
| Tokens total | ${bTok.toLocaleString("en-US")} | ${lTok.toLocaleString("en-US")} (${pct(lTok, bTok)}) |
| Wall clock (recorded lanes) | ${proofCell(b.wallMs)}ms | ${proofCell(l.wallMs)}ms |
| Cache hits | ${proofCell(b.cacheHits)} | ${proofCell(l.cacheHits)} |
| Denied | ${proofCell(b.denied)} | ${proofCell(l.denied)} |

## Fleet-tree untouched evidence

- HEAD before: \`${boundProofRender(before.head, "head", PROOF_RENDER_ID_MAX_CHARS)}\`
- HEAD after: \`${boundProofRender(after.head, "head", PROOF_RENDER_ID_MAX_CHARS)}\`
- Porcelain before: ${proofCell(before.porcelainLines)} lines · sha256 \`${boundProofRender(before.porcelainHash, "porcelainHash", PROOF_RENDER_ID_MAX_CHARS).slice(0, 16)}…\`
- Porcelain after: ${proofCell(after.porcelainLines)} lines · sha256 \`${boundProofRender(after.porcelainHash, "porcelainHash", PROOF_RENDER_ID_MAX_CHARS).slice(0, 16)}…\`
- Identical: **${rep.treeUntouched ? "yes" : "no — see drift note"}**
${rep.treeUntouched ? "" : "- Drift note: the fleet tree changed during the proof window. Every proof tool is read-class (gate-checked before the run; no write-flagged tasks, no worktrees), so drift is attributable to the fleet project's own crews, not to this proof. Porcelain text is in the JSON companion."}
- Snapshots taken with \`git --no-optional-locks\` (no index refresh).

## Proven / not proven

Proven: pack load + validation, read-only enforcement (write-class
refused by name and excluded from the Legion bridge), arg-taking and
subdir-cwd pack tools through the bridge with allowlists intact,
Legion scheduling + cache over a foreign tree, compressed-return
assembly into a real inventory artifact.

Not proven: live-model quality or wall-clock, any write path, suite
pass/fail state. The live fleet Legion pilot stays gated on live
self-hosting numbers + the director's project pick (ROADMAP P4.7).
`;
}
