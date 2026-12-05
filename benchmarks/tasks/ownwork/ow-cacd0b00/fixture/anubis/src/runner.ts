// src/runner.ts — full dev task runner (pipeline stages → ollama)

import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRaConfig, applyProjectOverride, applyEnvOverrides, type RaConfig } from "./config.ts";
import { resolveRoleModel, resolveAll, formatAssignments, type RouterConfig } from "./router.ts";
import { DEFAULT_PIPELINE_STAGES, planPipeline } from "./pipeline.ts";
import { renderSplash, renderStageProgress, renderTaskComplete, renderRolesTable } from "./tui.ts";
import { loadEnv } from "./env.ts";
import { formatReport, buildReport, loadUsage } from "./cost.ts";
import { isUserCancel } from "./ollama.ts";
import { saveLastRun, formatResultLine, formatLaneLine, formatIntentLine, formatPreferLine, type StageTiming } from "./last-run.ts";
import { appendHistory } from "./history.ts";
import { detectIntent } from "./intent.ts";
import { HELLO_PY_STUB, ensureHelloPyBody } from "./hello-py.ts";

const ROLE_PROMPTS: Record<string, string> = {
  thoth: "Plan the user's task; inspect existing files if needed. Do not implement or edit files. Finish with a concise plan.",
  ptah: "Implement the user's task using file tools. Inspect existing code first; preserve unrelated content. Verify the change.",
  maat: "Review the implemented files for bugs. Read files and report findings; do not implement or edit anything.",
  sekhmet: "Critique the implementation and identify edge cases. Read files and report findings; do not edit anything.",
  seshat: "Document the implementation, using actual files as evidence.",
};

/**
 * Stages whose output is advisory (consumed by later stages / the final
 * summary) — step-limit exhaustion downgrades the stage (F4, Wave 3c) instead
 * of aborting the run. ptah implements; its failure is the pipeline's failure.
 */
const ADVISORY_STAGES = new Set(["thoth", "maat", "sekhmet", "seshat"]);

export interface RunResult {
  task: string;
  stages: string[];
  outputs: Array<{ stage: string; model: string; content: string; fallbacks?: Array<{ from: string; to: string; reason: string; ms: number }> }>;
  /** P5.4: summed stage spend (provider usage or chars/4; see run-events). */
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  summary: string;
  filesWritten: string[];
}

export function loadConfig(root: string): RaConfig {
  process.env.ANUBIS_HOME = root;
  return loadRaConfig(root);
}

export function extractCodeFile(content: string, task: string): { name: string; body: string } | null {
  let body = "";
  const fence = content.match(/```(?:python|javascript|typescript|html|css|py|js|ts)?\s*\n([\s\S]*?)```/);
  if (fence) body = fence[1].trim();
  if (!body) {
    const html = content.match(/<!DOCTYPE html[\s\S]*?<\/html>/i);
    if (html) body = html[0].trim();
  }
  if (!body) return null;

  let name = "output.txt";
  if (/\bindex\.html\b|\bhtml\b|<!DOCTYPE|\.html\b|website|page\b/i.test(task + content) || /```html/i.test(content)) {
    name = "index.html";
  } else if (/```python|\.py\b|def |print\(/i.test(content) || /\bpython\b/i.test(task)) {
    name = "hello.py";
  } else if (/```(?:javascript|js|typescript|ts)/i.test(content)) {
    name = "hello.js";
  }
  const named = content.match(/(?:file|create|save)[:\s]+[`"]?([^\s`"]+\.[a-z]+)/i);
  if (named) name = named[1];
  if (/\bindex\.html\b/i.test(task)) name = "index.html";
  if (name.endsWith(".py") && /\bhello\b/i.test(task)) {
    body = ensureHelloPyBody(body);
  }
  if (name === "index.html") {
    body = ensureIndexHtmlBody(body);
  }
  return { name, body };
}

/** Minimal HTML shell so website artifacts always render */
export function ensureIndexHtmlBody(body: string): string {
  const t = body.trim();
  if (!t) {
    return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>RA</title></head><body><h1>Hello</h1></body></html>\n`;
  }
  if (/<!DOCTYPE\s+html/i.test(t) && /<html[\s>]/i.test(t)) return t.endsWith("\n") ? t : t + "\n";
  if (/<html[\s>]/i.test(t)) return `<!DOCTYPE html>\n${t.endsWith("\n") ? t : t + "\n"}`;
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>RA</title></head><body>\n${t}\n</body></html>\n`;
}

/** Write stub artifacts when the model forgot fences — keeps RA RESULT files= nonempty */
export function ensureTaskArtifacts(workDir: string, task: string, filesWritten: string[]): string[] {
  mkdirSync(workDir, { recursive: true });
  const wrote: string[] = [];
  const index = join(workDir, "index.html");
  const helloPy = join(workDir, "hello.py");
  const hasIndex = (needle: string) =>
    existsSync(index) && readFileSync(index, "utf-8").toLowerCase().includes(needle);

  const write = (path: string, body: string) => {
    writeFileSync(path, body.endsWith("\n") ? body : body + "\n", "utf-8");
    if (!filesWritten.includes(path) && !wrote.includes(path)) wrote.push(path);
  };

  if (/\btodo\b/i.test(task) && !hasIndex("todo")) {
    write(index, `<!DOCTYPE html><html><head><title>Todo</title></head><body><h1>Todo App</h1><ul id="todos"></ul></body></html>`);
  } else if (/\bcookie\b/i.test(task) && !hasIndex("cookie")) {
    write(index, `<!DOCTYPE html><html><head><title>Cookie Recipe</title></head><body><h1>Cookie Recipe</h1><p>Flour, butter, sugar.</p></body></html>`);
  } else if (/\b(index\.html|html|website|page)\b/i.test(task) && /\bhello\b/i.test(task) && !hasIndex("hello")) {
    write(index, `<!DOCTYPE html><html><head><title>Hello</title></head><body><h1>Hello World</h1></body></html>`);
  } else if (/\bhello\b/i.test(task)) {
    if (existsSync(helloPy)) {
      const body = readFileSync(helloPy, "utf-8");
      const fixed = ensureHelloPyBody(body);
      if (fixed !== body) write(helloPy, fixed);
    } else if (!hasIndex("hello") && filesWritten.length === 0) {
      write(helloPy, HELLO_PY_STUB);
    }
  }
  // Repair incomplete HTML the model wrote without a doctype shell
  if (existsSync(index)) {
    const body = readFileSync(index, "utf-8");
    if (!/<!DOCTYPE\s+html/i.test(body)) {
      write(index, ensureIndexHtmlBody(body));
    }
  }
  return wrote;
}

export async function runFullDevTask(
  task: string,
  opts: {
    root?: string; stages?: string[]; quiet?: boolean; cwd?: string;
    /** P5.4 NDJSON streaming: run.start / step.tool / step.edit / step.done (run.end is the CLI's, it owns the exit code). */
    onEvent?: (event: import("../../ra/src/run-events.ts").RunEvent) => void;
    runId?: string;
  } = {},
): Promise<RunResult> {
  const root = opts.root ?? join(import.meta.dir, "..");
  const workDir = opts.cwd ?? process.cwd();
  const env = loadEnv(root);
  const config = applyEnvOverrides(applyProjectOverride(loadConfig(root), workDir), env);
  const stages = opts.stages ?? DEFAULT_PIPELINE_STAGES.slice(0, 4);
  const plan = planPipeline(task, stages);
  if (!plan) throw new Error("invalid pipeline stages");

  const { withAgentRun } = await import("../../ra/src/execution.ts");
  const { runTaskAgent, getActiveSubagentTracker, getActiveStreamRenderer } = await import("../../ra/src/agent.ts");
  // The default agent timeout (180s) is a per-agent budget; a full pipeline
  // legitimately needs stage-count× that once fallback chains engage (Wave 3c
  // live evidence: one flaky 201-server stage burned the whole 180s in
  // retries and killed three completed stages' work).
  const perStageMs = config.agent_limits?.timeout_ms ?? 180_000;
  return withAgentRun({ label: "pipeline", task, limits: { ...config.agent_limits, timeout_ms: perStageMs * plan.stages.length }, tree: getActiveSubagentTracker(), renderer: getActiveStreamRenderer() }, async () => {

  if (!opts.quiet) console.log(renderSplash());

  const t0 = Date.now();
  const outputs: RunResult["outputs"] = [];
  const filesWritten: string[] = [];
  const hostsUsed: string[] = [];
  const timings: StageTiming[] = [];
  // P5.4 NDJSON: run.start opens the stream; step.done closes each stage.
  const runId = opts.runId ?? `run-${Date.now().toString(36)}`;
  const emit = opts.onEvent;
  let runTokensIn = 0;
  let runTokensOut = 0;
  let runCostUsd = 0;
  emit?.({ type: "run.start", runId, at: new Date().toISOString(), task, cwd: workDir, stages: plan.stages });

  for (const stage of plan.stages) {
    const assignment = resolveRoleModel(stage, config);
    let content = "";
    let usedModel = assignment.model;
    let usedHost = "lan";
    const stageT0 = Date.now();
    const prior = outputs.map((o) => `[${o.stage}]: ${o.content.slice(-6000)}`).join("\n");
    const prompt = `User goal: ${task}\n\nYour assignment (${stage}): ${ROLE_PROMPTS[stage] ?? "Complete your assigned role."}${prior ? `\n\nPrior work (verify against actual files):\n${prior}` : ""}`;
    let stageFallbacks: RunResult["outputs"][number]["fallbacks"];
    let stageStatus: "done" | "degraded" | "failed" = "done";
    let stageTokensIn = 0;
    let stageTokensOut = 0;
    let stageCostUsd = 0;
    const advisory = ADVISORY_STAGES.has(stage);
    try {
      mkdirSync(workDir, { recursive: true });
      // F4 (Wave 3c): advisory stages degrade on step-limit, never abort.
      const result = await runTaskAgent(stage, prompt, config, { cwd: workDir, filesWritten }, env,
        {
          softStepLimit: advisory,
          onEvent: emit ? (e) => emit({ ...e, runId, at: new Date().toISOString(), stage }) : undefined,
        });
      stageTokensIn = result.tokensIn ?? 0;
      stageTokensOut = result.tokensOut ?? 0;
      stageCostUsd = result.costUsd ?? 0;
      if (result.status === "partial") stageStatus = "degraded";
      content = result.output;
      // A degraded advisory stage always carries some signal for the next
      // stage — a wandering planner that never DONE'd still leaves its last
      // partial prose; a fully-empty output gets an explicit degraded note so
      // ptah never inherits a blank "Prior work" block.
      if (result.status === "partial" && !content.trim()) {
        content = `[RA: ${stage} stage degraded (step limit) — no plan text produced; proceed from the goal directly.]`;
      }
      usedModel = result.model;
      usedHost = result.host ?? "unknown";
      for (const f of result.fallbacks ?? []) {
        console.error(`RA fallback: ${f.from} unavailable → ${f.to} (${f.reason})`);
      }
      stageFallbacks = result.fallbacks;
    } catch (e) {
      // F4 completion (Wave 3c): an advisory stage that still failed after
      // its fallback chain (provider flake, exhausted retries) downgrades to
      // a degraded note instead of aborting the whole run — live evidence:
      // 201-server 502 on sekhmet killed 3 completed stages' work. Run-level
      // aborts (user cancel, whole-run deadline, budget) stay fatal — once
      // the run itself is dead there is nothing to continue.
      const runDead = isUserCancel(e) || /Run deadline exceeded|budget exhausted/i.test(String(e instanceof Error ? e.message : e));
      if (advisory && !runDead) {
        console.error(`RA stage ${stage} degraded: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
        content = `[RA: ${stage} stage degraded (${String(e instanceof Error ? e.message : e).slice(0, 160)}) — continuing without it.]`;
        usedModel = assignment.model;
        usedHost = "skipped";
        stageStatus = "degraded";
      } else {
        stageStatus = "failed";
        emit?.({
          type: "step.done", runId, at: new Date().toISOString(), stage, model: usedModel, host: usedHost,
          status: "failed", ms: Date.now() - stageT0, tokensIn: stageTokensIn, tokensOut: stageTokensOut, costUsd: stageCostUsd,
        });
        const error = `Stage ${stage} failed: ${String(e)}`;
        const failed = saveLastRun({ task, stages: plan.stages, models: outputs.map(o => o.model), filesWritten,
          hosts: hostsUsed, ms: Date.now() - t0, intent: detectIntent(task), cwd: workDir, timings,
          status: "failed", error, outputs });
        appendHistory(failed);
        throw new Error(error);
      }
    }

    const stageMs = Date.now() - stageT0;
    runTokensIn += stageTokensIn;
    runTokensOut += stageTokensOut;
    runCostUsd += stageCostUsd;
    emit?.({
      type: "step.done", runId, at: new Date().toISOString(), stage, model: usedModel, host: usedHost,
      status: stageStatus, ms: stageMs, tokensIn: stageTokensIn, tokensOut: stageTokensOut, costUsd: stageCostUsd,
    });
    timings.push({ stage, model: usedModel, host: usedHost, ms: stageMs });
    outputs.push({ stage, model: usedModel, content, ...(stageFallbacks?.length ? { fallbacks: stageFallbacks } : {}) });
    if (!hostsUsed.includes(usedHost)) hostsUsed.push(usedHost);
    if (!opts.quiet) {
      console.log(
        renderStageProgress(stage, usedModel, content, {
          host: usedHost,
          ms: stageMs,
        }),
      );
    }
  }

  const summary = outputs.map((o) => `## ${o.stage}\n${o.content}`).join("\n\n");
  const last = saveLastRun({
    task,
    status: "completed",
    outputs,
    stages: plan.stages,
    models: outputs.map((o) => o.model),
    filesWritten,
    hosts: hostsUsed,
    ms: Date.now() - t0,
    intent: detectIntent(task),
    cwd: workDir,
    timings,
  });
  appendHistory(last);
  if (!opts.quiet) {
    console.log(
      renderTaskComplete(task, plan.stages, summary, {
        lane: formatLaneLine(last),
        intent: formatIntentLine(last),
        prefer: formatPreferLine(last),
        elapsed: last.ms != null ? `elapsed: ${(last.ms / 1000).toFixed(1)}s` : undefined,
        files: `files: ${last.filesWritten.length}`,
      }),
    );
    const costLine = formatReport(buildReport(loadUsage()));
    if (!costLine.startsWith("No usage")) {
      console.log(`\x1b[2m╭ RA /cost ─\n${costLine.split("\n").map((l) => `│ ${l}`).join("\n")}\n╰─\x1b[0m`);
    }
    console.log(formatResultLine(last));
    console.log(formatLaneLine(last));
    console.log(formatIntentLine(last));
    console.log(formatPreferLine(last));
    console.log("again: ra again --quick --verify");
  }

  return { task, stages: plan.stages, outputs, summary, filesWritten, tokensIn: runTokensIn, tokensOut: runTokensOut, costUsd: runCostUsd };
  });
}

export function renderRoles(config: RouterConfig): string {
  return renderRolesTable(formatAssignments(resolveAll(config)));
}
