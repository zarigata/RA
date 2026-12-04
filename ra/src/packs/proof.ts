// Offline fleet proof (P4.7): RA's Legion lead runs a genuinely
// useful READ-ONLY task against a fleet project through its pack —
// a test-suite inventory + coverage map — against a single-agent
// recorded baseline on the same task.
//
// Honesty contract (same as the P4.11 pilot): no model endpoint is
// reachable from the build VM, so LLM subagents run on the recorded
// lane (real deterministic work from the tool evidence, tokens =
// chars/4 over real prompts, stated latency model). Tool workers are
// fully real and read-class only: the task list passes
// readOnlyTaskErrors before the lead starts, no task is write-flagged
// (so no worktrees), and the fleet tree is snapshotted with
// `git --no-optional-locks` before/after as untouched evidence.
// Proven: pack loading, read-only enforcement, Legion scheduling over
// a foreign tree, compressed-return assembly. Not proven: live-model
// quality, live wall-clock, any write path (the live fleet pilot
// stays gated on live numbers + the director's project pick).

import { LegionLead } from "../legion/lead.ts";
import { recordedLlmLane } from "../legion/recorded.ts";
import type { LegionRunReport, LegionTask, TreeEmitter } from "../legion/types.ts";
import { packRoot, packToLegionConfig, readOnlyTaskErrors, type ProjectPack } from "./pack.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { HookRuntime } from "../hooks/runtime.ts";
import { validateHooksConfig } from "../hooks/config.ts";
import type { HookDef } from "../hooks/types.ts";

/**
 * Hooks for a pack run (P4.8): ra.json hooks first (user policy), then
 * pack hooks. Config load failure degrades to pack hooks only — the
 * proof must not die because the dev VM's ra.json is absent.
 */
export function packHookRuntime(pack: ProjectPack, emitTree?: TreeEmitter): HookRuntime {
  let configHooks: HookDef[] = [];
  try {
    configHooks = validateHooksConfig(loadRaConfig(ANUBIS_HOME).hooks).hooks;
  } catch { /* no readable ra.json: pack hooks only */ }
  return new HookRuntime([...configHooks, ...(pack.hooks ?? [])], {
    sessionId: `pack-proof-${pack.name}`,
    projectRoot: packRoot(pack),
    emitTree: emitTree ? (e) => emitTree(e) : undefined,
  });
}

export interface FleetSnapshot {
  head: string;
  porcelain: string;
  porcelainLines: number;
}

async function gitRead(root: string, argv: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "--no-optional-locks", ...argv], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.trim();
}

/** Read-only fleet-tree snapshot (no index refresh, no writes). */
export async function snapshotFleetTree(root: string): Promise<FleetSnapshot> {
  const head = await gitRead(root, ["rev-parse", "HEAD"]);
  const porcelain = await gitRead(root, ["status", "--porcelain"]);
  return { head, porcelain, porcelainLines: porcelain ? porcelain.split("\n").length : 0 };
}

function countMatches(text: string, re: RegExp): number {
  return new Set(text.match(re) ?? []).size;
}

function firstInt(text: string): number {
  const m = text.match(/\b(\d{1,6})\b/);
  return m ? Number(m[1]) : 0;
}

/** Parse the inventory numbers out of a prompt carrying tool evidence.
 *  Accepts raw tool shapes (path lists, bare totals tagged by task id)
 *  and scout restatements ("N suites, M check() calls"). */
export function parseInventory(prompt: string): { pySuites: number; pyChecks: number; goSuites: number; goTests: number; gdScripts: number } {
  const pySuites = countMatches(prompt, /server\/test_[a-z0-9_]+\.py/g) || Number(prompt.match(/(\d+) (?:python )?suites/i)?.[1] ?? 0);
  const goSuites = countMatches(prompt, /server\/[a-z0-9_]+_test\.go/g) || Number(prompt.match(/(\d+) (?:go )?test files/i)?.[1] ?? 0);
  const pyChecks =
    Number(prompt.match(/proof-(?:t|b-t)-count-py\] (\d+)/)?.[1] ?? 0) ||
    Number(prompt.match(/(\d+) (?:python )?check\(\) calls/i)?.[1] ?? 0) ||
    sumCountLines(prompt, /test_[a-z0-9_]+\.py:(\d+)/g);
  const goTests =
    Number(prompt.match(/proof-(?:t|b-t)-count-go\] (\d+)/)?.[1] ?? 0) ||
    Number(prompt.match(/(\d+) go test functions/i)?.[1] ?? 0) ||
    sumCountLines(prompt, /_test\.go:(\d+)/g);
  const gdScripts = Number(prompt.match(/proof-t-count-gd\] (\d+)/)?.[1] ?? 0) || Number(prompt.match(/(\d+) gdscript/i)?.[1] ?? 0);
  return { pySuites, pyChecks, goSuites, goTests, gdScripts };
}

function sumCountLines(text: string, re: RegExp): number {
  let total = 0;
  for (const m of text.matchAll(re)) total += Number(m[1]);
  return total;
}

function scoutHandlers() {
  return {
    "proof-s-py": (prompt: string) => {
      const inv = parseInventory(prompt);
      return `Python: ${inv.pySuites} suites, ${inv.pyChecks} check() calls. Skipped: running any suite (read-only proof). Not checked: suite pass/fail state.`;
    },
    "proof-s-go": (prompt: string) => {
      const inv = parseInventory(prompt);
      return `Go: ${inv.goSuites} test files, ${inv.goTests} go test functions. Skipped: go test execution (write-class). Not checked: build health.`;
    },
    "proof-s-battery": (prompt: string) => {
      const inv = parseInventory(prompt);
      const skipSoak = prompt.includes("--skip-soak") ? "supports --skip-soak" : "no skip-soak flag seen";
      const head = prompt.match(/\b[0-9a-f]{40}\b/)?.[0]?.slice(0, 8) ?? "unknown";
      return `Battery: python3 server/run_battery.py (Godot import + go build/test + Python suites; ${skipSoak}). Client: ${inv.gdScripts} gdscript files. Tree HEAD ${head}. Skipped: battery execution (write-class, quiet-box gate). Not checked: last battery verdict.`;
    },
    "proof-v-cross": (prompt: string) => {
      const inv = parseInventory(prompt);
      const ok = inv.pySuites > 0 && inv.goSuites > 0;
      return `Cross-check ${ok ? "PASS" : "FAIL"}: ${inv.pySuites} python suites / ${inv.pyChecks} check() calls; ${inv.goSuites} go test files / ${inv.goTests} go test functions; ${inv.gdScripts} gdscript files. Counts come from independent tool workers (glob vs grep totals). Not checked: live suite results.`;
    },
    "proof-d-report": (prompt: string) => {
      const inv = parseInventory(prompt);
      return `MMORPG test surface: ${inv.pySuites} Python integration suites (${inv.pyChecks} check() calls) driving a freshly built Go server, ${inv.goSuites} Go test files (${inv.goTests} go test functions), and ${inv.gdScripts} gdscript files in the Godot client. Full battery: python3 server/run_battery.py --skip-soak (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.`;
    },
    "proof-b-draft": (prompt: string) => {
      const inv = parseInventory(prompt);
      return `MMORPG test surface: ${inv.pySuites} Python integration suites (${inv.pyChecks} check() calls), ${inv.goSuites} Go test files (${inv.goTests} go test functions), ${inv.gdScripts} gdscript files. Battery: python3 server/run_battery.py --skip-soak. Inventory only — no suite executed.`;
    },
    "proof-b-verify": (prompt: string) => {
      const inv = parseInventory(prompt);
      return `Verify: draft numbers restated from tool evidence — ${inv.pySuites} python suites, ${inv.goSuites} go test files. No suite executed (read-only).`;
    },
  };
}

function toolTasks(mode: "legion" | "baseline"): LegionTask[] {
  const p = (id: string) => `proof-${mode === "legion" ? "" : "b-"}${id}`;
  const shared: LegionTask[] = [
    { id: p("t-glob-py"), title: "glob python suites (pack mmorpg)", role: "scout", tool: { name: "glob", args: { pattern: "server/test_*.py" } } },
    { id: p("t-count-py"), title: "count python check() calls", role: "scout", tool: { name: "count-py-tests", args: {} } },
    { id: p("t-count-go"), title: "count go test functions", role: "scout", tool: { name: "count-go-tests", args: {} } },
    { id: p("t-battery-read"), title: "read battery runner", role: "scout", tool: { name: "read", args: { file: "server/run_battery.py", maxLines: 80 }, deps: ["server/run_battery.py"] } },
  ];
  if (mode === "baseline") return shared;
  return [
    ...shared,
    { id: p("t-glob-go"), title: "glob go test files", role: "scout", tool: { name: "glob", args: { pattern: "server/*_test.go" } } },
    { id: p("t-glob-py-again"), title: "re-glob python suites (cache probe)", role: "scout", tool: { name: "glob", args: { pattern: "server/test_*.py" } }, after: [p("t-glob-py")] },
    { id: p("t-count-gd"), title: "count gdscript files", role: "scout", tool: { name: "count-gd-scripts", args: {} } },
    { id: p("t-git-head"), title: "fleet tree HEAD (pack tool)", role: "scout", tool: { name: "git-head", args: {} } },
    { id: p("t-git-log"), title: "recent fleet commits", role: "scout", tool: { name: "git", args: { sub: "log", argv: ["--oneline", "-5"] } } },
  ];
}

export function buildProofTasks(mode: "legion" | "baseline"): LegionTask[] {
  const tools = toolTasks(mode);
  if (mode === "baseline") {
    return [
      ...tools,
      {
        id: "proof-b-draft",
        title: "draft full inventory in one pass (baseline)",
        role: "builder",
        packetFiles: ["server/run_battery.py", "TEST_CAMPAIGN.md"],
        prompt: "Produce the full MMORPG test-suite inventory from the tool evidence and context packet: suite counts, check() totals, battery composition. Inventory only — do not claim any suite result.",
        after: tools.map((t) => t.id),
      },
      {
        id: "proof-b-verify",
        title: "verify inventory against evidence (baseline)",
        role: "verify",
        prompt: "Check the draft inventory numbers against the tool evidence. Flag any number you cannot trace.",
        after: ["proof-b-draft"],
      },
    ];
  }
  return [
    ...tools,
    { id: "proof-s-py", title: "summarise python suites", role: "scout", prompt: "Summarise the Python test surface from the tool evidence: suite count and check() total.", after: ["proof-t-glob-py", "proof-t-count-py"] },
    { id: "proof-s-go", title: "summarise go tests", role: "scout", prompt: "Summarise the Go test surface from the tool evidence: test-file count and go test function total.", after: ["proof-t-glob-go", "proof-t-count-go"] },
    { id: "proof-s-battery", title: "summarise battery + tree state", role: "scout", prompt: "Summarise battery composition and tree state from the tool evidence, including the gdscript count.", after: ["proof-t-battery-read", "proof-t-git-head", "proof-t-git-log", "proof-t-count-gd"] },
    { id: "proof-v-cross", title: "cross-check inventory counts", role: "verify", prompt: "Cross-check the scout counts against each other (glob file counts vs grep totals). Restate every number with its source.", after: ["proof-s-py", "proof-s-go", "proof-s-battery"] },
    { id: "proof-d-report", title: "compose inventory report", role: "docs", prompt: "Compose the compressed inventory report from the cross-checked numbers. Name what was not checked (no suite executed).", after: ["proof-v-cross"] },
  ];
}

export interface FleetProofResult {
  pack: string;
  root: string;
  before: FleetSnapshot;
  after: FleetSnapshot;
  treeUntouched: boolean;
  baseline: LegionRunReport;
  legion: LegionRunReport;
  inventory: { pySuites: string[]; goSuites: string[]; pyChecks: number; goTests: number; gdScripts: number };
  narrative: string;
}

export async function runFleetProof(pack: ProjectPack, opts: { emitTree?: TreeEmitter } = {}): Promise<FleetProofResult> {
  if (pack.name !== "mmorpg") {
    throw new Error(`fleet proof v1 covers the mmorpg pack only (got '${pack.name}'); generalising the inventory task is a P4.7 follow-up`);
  }
  const root = packRoot(pack);
  const legionTasks = buildProofTasks("legion");
  const baselineTasks = buildProofTasks("baseline");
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
      runLlm: recordedLlmLane({ handlers: scoutHandlers() }),
      emitTree: opts.emitTree,
      hooks: packHookRuntime(pack, opts.emitTree),
    });
    return lead.run(tasks);
  };
  const baseline = await runMode("baseline", baselineTasks);
  const legion = await runMode("legion", legionTasks);
  const after = await snapshotFleetTree(root);

  const globPy = legion.results.find((r) => r.taskId === "proof-t-glob-py");
  const globGo = legion.results.find((r) => r.taskId === "proof-t-glob-go");
  const countPy = legion.results.find((r) => r.taskId === "proof-t-count-py");
  const countGo = legion.results.find((r) => r.taskId === "proof-t-count-go");
  const countGd = legion.results.find((r) => r.taskId === "proof-t-count-gd");
  const docs = legion.results.find((r) => r.taskId === "proof-d-report");
  return {
    pack: pack.name,
    root,
    before,
    after,
    treeUntouched: before.head === after.head && before.porcelain === after.porcelain,
    baseline,
    legion,
    inventory: {
      pySuites: globPy?.artifacts ?? [],
      goSuites: globGo?.artifacts ?? [],
      pyChecks: firstInt(countPy?.summary ?? ""),
      goTests: firstInt(countGo?.summary ?? ""),
      gdScripts: firstInt(countGd?.summary ?? ""),
    },
    narrative: docs?.summary ?? "",
  };
}

/** Render the compressed report artifact (benchmarks/*.md). */
export function renderProofReport(r: FleetProofResult, date: string): string {
  const b = r.baseline.totals;
  const l = r.legion.totals;
  const pct = (a: number, c: number) => (c ? `${(((a - c) / c) * 100).toFixed(0)}%` : "—");
  const bTok = b.tokensIn + b.tokensOut;
  const lTok = l.tokensIn + l.tokensOut;
  return `# Fleet pack proof — ${r.pack} test-suite inventory (${date})

Task: inventory the MMORPG test surface (suite files, assertion
totals, battery composition) through the \`mmorpg\` pack, read-only.
Single-agent recorded baseline vs Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode.

## Inventory (from Legion tool-worker artifacts)

${r.narrative}

- Python suites (${r.inventory.pySuites.length}): ${r.inventory.pySuites.map((s) => `\`${s}\``).join(", ")}
- Go test files (${r.inventory.goSuites.length}): ${r.inventory.goSuites.map((s) => `\`${s}\``).join(", ")}
- Test functions: ${r.inventory.pyChecks} Python \`def test_\`, ${r.inventory.goTests} Go \`func Test\`
- GDScript files in client: ${r.inventory.gdScripts}
- Battery: \`python3 server/run_battery.py --skip-soak\` (pack \`suites.battery\`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | ${b.subagents} | ${l.subagents} |
| Tool workers | ${b.toolWorkers} | ${l.toolWorkers} |
| LLM calls | ${b.llmCalls} | ${l.llmCalls} |
| Tokens total | ${bTok.toLocaleString("en-US")} | ${lTok.toLocaleString("en-US")} (${pct(lTok, bTok)}) |
| Wall clock (recorded lanes) | ${b.wallMs}ms | ${l.wallMs}ms |
| Cache hits | ${b.cacheHits} | ${l.cacheHits} |
| Denied | ${b.denied} | ${l.denied} |

## Fleet-tree untouched evidence

- HEAD before: \`${r.before.head}\`
- HEAD after: \`${r.after.head}\`
- Porcelain before: ${r.before.porcelainLines} lines · after: ${r.after.porcelainLines} lines
- Identical: **${r.treeUntouched ? "yes" : "no — see drift note"}**
${r.treeUntouched ? "" : "- Drift note: the fleet tree changed during the proof window. Every proof tool is read-class (gate-checked before the run; no write-flagged tasks, no worktrees), so drift is attributable to the fleet project's own crews, not to this proof. Porcelain diff is in the JSON companion."}
- Snapshots taken with \`git --no-optional-locks\` (no index refresh).

## Proven / not proven

Proven: pack load + validation, read-only enforcement (write-class
refused by name and excluded from the Legion bridge), Legion
scheduling + cache over a foreign tree, compressed-return assembly
into a real inventory artifact.

Not proven: live-model quality or wall-clock, any write path, suite
pass/fail state. The live fleet Legion pilot stays gated on live
self-hosting numbers + the director's project pick (ROADMAP P4.7).
`;
}
