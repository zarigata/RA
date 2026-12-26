import { withAgentRun, withAgentScope, currentScope, checkRun, runSignal, reserveCall, scopedRenderer, cancelRuns } from "./execution.ts";
import { normalizeToolText } from "../../anubis/src/tool-call.ts";
import { postTreeEvent } from "./tree-event.ts";
import { globMatch } from "./glob-match.ts";
import { AnthropicClient } from "../../anubis/src/anthropic.ts";
import { anthropicSentMaxTokens } from "../../anubis/src/thinking-budget.ts";
import { join } from "node:path";
import { AGENTS_DIR, ANUBIS_HOME } from "./paths.ts";
import { runImportedHooksFor } from "./plugins/hook-shim.ts";
import { pickOllamaEndpoint, pickModel, pickClientForModel, resolveModelFallbacks, isAuthError, isUserCancel, isContextOverflowError, providerKindOf } from "../../anubis/src/ollama.ts";
import { blankReplyError, isBlankReplyError } from "../../anubis/src/provider-error.ts";
import { recordChatUsage, estimateCost, estimateTokensFromChars } from "../../anubis/src/cost.ts";
import { recordLaneFromChat, recordLaneHintFromError, sharedLaneLedger } from "./usage-lanes.ts";
import { appendSideCallUsage, budgetBreachMessage, type UsageTotals } from "./side-call-usage.ts";
import { installIntelligencePolicy, endpointClassForModel, type Level, type ResolvedIntelligence } from "./intelligence-config.ts";
import { routeIntelligence, recordProviderFailure, recordDuty, candidatePolicyRejection } from "./routing-engine.ts";
import { buildCapabilityRegistry, type CapabilityRegistry } from "./capability-registry.ts";
import { sharedRoutingJournal, type RoutingJournalRecord } from "./routing-journal.ts";
import { currentBudgetLedger, isPolicyDenial, recordProviderSpend } from "../../anubis/src/provider-gateway.ts";
import { fingerprintFailure, parseFailingTestCount, type FailureFingerprint } from "./failure-fingerprint.ts";
import { StallTracker, toolSignatureOf } from "./stall-detector.ts";
import {
  EscalationController,
  evaluateCompletion,
  recordEscalationOutcome,
  runEscalation,
  runIndependentVerification,
  type MentorTransport,
  type VerificationResult,
} from "./escalation.ts";
import { renderMemoryGuidance, sharedExperienceStore, type ExperienceStore } from "./experience-store.ts";
import { formatTribunalVerdict, runTribunal, type ModelReviewTransport, type TribunalVerdict } from "./tribunal.ts";
import { newJournalId } from "./routing-journal.ts";
import type { AgentRunEvent } from "./run-events.ts";
import { contextPolicy, modelMaxContext, modelMaxContextLive, usableContext, modelKind, ContextLedger, assessLocalContextFloor, type ContextInfo, type ContextPressure, type LocalFloorAssessment } from "../../anubis/src/context-limits.ts";
import { resolveRoleModel } from "../../anubis/src/router.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import type { ToolContext } from "./tools/index.ts";
import * as tools from "./tools/index.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { classifyTier, tierModel } from "./tier.ts";
import { canRunTool, toolPermission, resolveCapabilities, assertTool, assertBash, splitShellSegments } from "./permission.ts";
import { CheckUnavailableError, guardCheck, checkFailureMode } from "./check-failure.ts";
import { ApprovalBroker, brokerFromConfig, bashPrefixFor, editDiffPreview, type ApprovalRequest, type PermissionMode } from "./approvals.ts";
import { BudgetError } from "./exit-codes.ts";
import { agentCheckpoint, checkCaps, hasCaps, readCheckpoint, remainingCaps, resolveCaps, writeCheckpoint, type LongHorizonCaps, type LongHorizonRecord, type LongHorizonTotals } from "./long-horizon.ts";
import { assessModelSwitch, classifyTurn, prefixTokensEst, turnEffort } from "./cache-routing.ts";
import { attributeSteering, beginSharedSurfaceRun, normalizeSteerer, type SharedRunStamp, type SharedSurfaceRunOptions } from "./shared-surface.ts";
import type { SteerNote } from "./steer.ts";

/** Steering poll yield: legacy plain text (local "user") or an attributed note. */
export type SteerPollResult = Array<string | SteerNote>;
import { isAirgapped, localizeModel } from "./airgap.ts";
import { formatCodeModeNote, runCodeScript } from "./code-mode.ts";
import { loadMcpTools, callMcpPooled, mcpConfigFingerprint, mcpToolCachePath, refreshMcpToolsOnCall, toolFilterOf, toolAllowed } from "./mcp.ts";
import type { McpServerEntry, McpTool } from "./mcp.ts";
import { renderMcpCatalog, searchMcpCatalog } from "./tool-catalog.ts";
import { AGENT_FILE_MAX_BYTES, resolveAgentFile, searchAgentCatalog, taskCatalogHint, visibleCatalog } from "./agents/catalog.ts";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { discoverSkills, toolSkill } from "./skills.ts";
import { renderSkillCatalog, searchSkillCatalog, type CatalogSkill } from "./skill-catalog.ts";
import { toolRepoMap } from "./repomap.ts";
import { loadRules, loadMemoryChain } from "./rules.ts";
import { resolveLane, assistantCapabilities, ASSISTANT_TOOLS, assistantSystemPrompt, resolveAssistantModel } from "./lane.ts";
import { applyRoutingMode, downshiftForBudget, escalationChain } from "../../anubis/src/routing.ts";
import { jobForRole } from "../../anubis/src/profiles.ts";
import { pickForJobLive } from "../../anubis/src/capability.ts";
import { isQuotaError, markExhausted } from "../../anubis/src/quota.ts";
import { hostTag } from "../../anubis/src/tui.ts";
import { languageDirective } from "./i18n.ts";
import { buildHandoff, saveHandoff, buildContinuationTask, resumeStepBudget, lowContextNotice, pickContextEscalation, todoState, type ContextStats, type HandoffReason } from "./resume.ts";
import {
  compactionThresholdTokens,
  editFormatError,
  effectiveWindowTokens,
  effortFor,
  providerEffortParams,
  providerKindForProfile,
  harnessHintLines,
  newRepairRunState,
  repairForRun,
  resolveForcedHarness,
  resolveRunHarness,
  completionRepairBound,
  selfReviewDue,
  transientRetriesFor,
  watermarksFor,
  type RepairRunState,
  type ResolvedHarness,
} from "./harness/wiring.ts";
import { StageTimer, type StageTimings } from "./harness/resolved-config.ts";
import {
  assembleStructuredSummary,
  buildReinjectionSet,
  COMPACTION_NARRATIVE_PROMPT,
  planCompactionV2,
  pruneToolOutputs,
  renderReinjection,
  resolveCompactionPolicy,
  type CompactionEvent,
  type CompactionPlanV2,
  type CompactionPolicyKind,
} from "./compaction.ts";
import { shapeToolOutput, ToolOutputStore } from "./tool-output.ts";
import {
  resolveReasoningInHistory,
  stripReasoningBlocks,
  stripReasoningFromHistory,
  type ReasoningInHistory,
} from "./reasoning-history.ts";
import { subsetAllows, subsetRefusal, toolSubsetForRole, type ToolSubset } from "./tool-subsets.ts";
import { intersectToolSet, resolveToolSet, type ToolSetPreset } from "./tool-set.ts";
import { resolveStationarity, stationarityThreshold, type StationarityBound } from "./stationarity.ts";
import { resolveSystemInstruction, systemInstructionFingerprint } from "./system-instruction.ts";
import {
  applyProfileOverrides,
  profileOverridesLabel,
  resolveProfileOverrides,
  type ProfileOverrides,
} from "./profile-overrides.ts";
import { profileFingerprint } from "./harness/selector.ts";
import { assumedModelFor, type IdentityConfig } from "./harness/identity.ts";
import type { HarnessProfile } from "./harness/matrix.ts";
import { appendRuntimeFeatureWarning, assessRuntimeFeatures, verifiedRuntimeFeatures } from "./harness/runtime-features.ts";
import {
  buildHookRuntime,
  daemonHookTreeEmitter,
  newHookSessionId,
  summarize,
  type HookRuntime,
} from "./hooks/index.ts";

/** Host tag for a local base URL: last IPv4 octet, hostname, or "local". */
function hostTagOf(baseURL: string): string {
  return hostTag(baseURL, "local");
}

/** Global hook registry — allows agent code to emit events without a PluginHost reference. */
type GlobalHookFn = (input: Record<string, unknown>) => void;
const globalHooks = new Map<string, GlobalHookFn[]>();

export function onGlobalHook(event: string, fn: GlobalHookFn): void {
  // W1-m: an unreadable event/handler registers nothing — a poisoned
  // entry would otherwise sit in the registry for the process life.
  if (typeof event !== "string" || !event || typeof fn !== "function") return;
  if (!globalHooks.has(event)) globalHooks.set(event, []);
  globalHooks.get(event)!.push(fn);
}

export function emitGlobalHook(event: string, input: Record<string, unknown>): void {
  if (typeof event !== "string" || !event) return;
  const payload = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  for (const fn of [...(globalHooks.get(event) ?? [])]) {
    try { fn(payload); } catch { /* ignore hook errors */ }
  }
  // Imported Claude-Stop handlers ride agent.turn.end (Wave B). Fire-and-
  // forget: the turn already ended, decisions are non-blocking by design.
  // ponytail: cwd = process.cwd() — emitGlobalHook call sites don't carry one.
  if (event === "agent.turn.end") {
    void runImportedHooksFor(event, payload, process.cwd());
  }
}

export interface TaskResult {
  role: string;
  model: string;
  output: string;
  host?: string;
  /** Populated when the primary model failed on a provider error and an explicit fallback candidate completed the work. */
  fallbacks?: FallbackEvent[];
  /** Silent-substitution audit (2026-12-21 meta-watch): every pre-call
   *  model substitution (airgap localize, frontmatter pin, capability
   *  router, budget downshift, model override, intelligence routing)
   *  named from→to+reason in the run record. Absent = the configured
   *  model ran as assigned. Provider failover rides `fallbacks`. */
  substitutions?: ModelSubstitutionEvent[];
  /** Harness profile in force at completion (P4.4) — the fallback model's after a failover. */
  harness?: string;
  /** P6.4 effort surface: the reasoning effort in force for this run
   *  (profile reasoning × role floor), how it was applied to the
   *  provider, and whether the provider could honour it. When the
   *  org ceiling (intelligence.effort_ceiling) clamped the level,
   *  clampedByCeiling/requestedLevel/ceiling name it — never silent. */
  effort?: { level: string; applied: string; supported: boolean; decision?: string; clampedByCeiling?: boolean; requestedLevel?: string; ceiling?: string;
    /** ROADMAP 628 effort knee summary, when the profile carries sweep evidence ($/task rides with its evidence tier). */
    knee?: { level: string; evidence: string; applied: boolean; usdPerTaskAtKnee?: number; usdPerTaskAtRequested?: number };
    /** ROADMAP 504 per-turn tiers: turns run / mechanical turns capped to low. */
    perTurn?: { turns: number; cheapTurns: number } };
  /** P6.4 task-fit tool subset in force for this run. */
  toolSubset?: { role: string; verbs: string[] | "full"; label: string };
  /**
   * Adaptive low-context runs (ra.78): "done" (default) | "resumable" (handoff
   * ready — runTaskAgent continues it) | "partial" (context exhausted, no
   * bigger model available — output says so honestly).
   */
  status?: "done" | "resumable" | "partial";
  /** Handoff packet carried onto the continuation run. */
  handoff?: string;
  /** Where the handoff packet was persisted (~/.ra/handoffs/...). */
  handoffPath?: string;
  /** Context telemetry for /context, eval and benchmark reports. */
  context?: ContextStats;
  /** Context-pressure escalations to a bigger-window model (reason recorded). */
  escalations?: Array<{ from: string; to: string; reason: string }>;
  /** Token/cost totals across every chat in the run (P5.4 NDJSON step.done). Provider usage when reported, chars/4 otherwise. */
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  /** True when any chat in the run lacked provider usage, so the token
   *  totals above include chars/4 estimates (P5.6 MoA accounting). */
  tokensEstimated?: boolean;
  /** P6.4 (2026-12-09): attempted tool calls across the run (exact
   * unexecutable-rate denominator). Absent when no repair pass ran. */
  toolCallAttempts?: number;
  /** P10.3: measured stage timings (generation/ttft/tool/retry/
   * verification). Only stages that actually ran appear — an absent
   * stage was never measured, never a simulated 0. */
  stageTimings?: StageTimings;
  /** Attempted calls repair could not make executable (numerator). */
  toolCallFailures?: number;
  /** P11.2 residual: executed tool calls, populated only by wrappers
   *  that collected them via onEvent (MoA layers/team, swarm) or a
   *  test seam. Absent = not collected / none executed; recording
   *  surfaces sanitize before persist. Never invented. */
  toolCalls?: import("./run-events.ts").CollectedToolCall[];
  /** P7: the routing decision that selected this run's level+model
   *  (inputs, candidates, chosen, rejected reasons) — "why this model". */
  routing?: RoutingJournalRecord;
  /** P7: intelligence level in force for this run. */
  level?: Level;
  /** P7 M3: failure fingerprints observed per attempt (class + stable hash + count). */
  failureFingerprints?: Array<{ hash: string; cls: string; signature: string; count: number }>;
  /** P7 M3: mentor escalations taken this run (journal-linked, resolved after verification). */
  mentorEscalations?: Array<{ journalId: string; from: string; to: string; trigger: string; resolved?: boolean }>;
  /** P7 M4: experience-memory hits applied this run. */
  memoryHits?: Array<{ experienceId: string; score: number }>;
  /** P7 M3: independent-verification verdict that gated completion. */
  verification?: VerificationResult;
  /** P7 M5: quality-tribunal verdict (per-role, builder judged independently). */
  tribunal?: TribunalVerdict;
  /** P7 M4: experience record written from this run's verified outcome. */
  experienceRecorded?: string;
  /** P6.4 blank-reply guard evidence: blank completions seen this
   *  run, the longest consecutive streak, and the bound in force.
   *  Present only when at least one blank reply occurred. */
  blankReplyGuard?: { bound: number; replies: number; maxStreak: number };
  /** ROADMAP 506: present only on shared-surface runs — service
   *  identity stamp, personal-secret env names dropped (names
   *  only), append-only per-human steering attribution. Absent on
   *  local runs, whose records are unchanged. */
  sharedSurface?: SharedRunStamp;
  /** ROADMAP 632: long-horizon caps + totals (+ checkpoint/resume
   *  provenance, breach) — present only when caps/checkpoint opted
   *  in; default run record unchanged. */
  longHorizon?: LongHorizonRecord;
}

export interface ModelSubstitutionEvent {
  from: string;
  to: string;
  /** Named cause: airgap-localize | agent-frontmatter-pin |
   *  capability-router | session-budget-breached | model-override |
   *  intelligence-routing. */
  reason: string;
}

export interface FallbackEvent {
  from: string;
  to: string;
  reason: string;
  ms: number;
  /** Harness profile re-resolved for the fallback model (P4.4) — never the primary's. */
  profile?: string;
  /** True when the in-band hint refresh note was injected for this failover (P5.6). */
  hintRefreshed?: boolean;
  /** ROADMAP 504 cache-boundary accounting for this switch. */
  cacheBoundary?: "same-model" | "cache-boundary" | "mid-prefix";
  cacheRepayTokensEst?: number;
  switchJustification?: string;
}

/** W1-m: hint lines for a shaped profile only — a partial/hostile
 * profile yields no lines instead of a raw throw mid-prompt. */
function safeHarnessHintLines(profile: unknown, opts: { editTools?: boolean }): string[] {
  if (!profile || typeof profile !== "object") return [];
  try {
    const lines = harnessHintLines(profile as HarnessProfile, opts);
    return Array.isArray(lines) ? lines.filter((l) => typeof l === "string") : [];
  } catch { return []; }
}

/**
 * Build the tool-grammar hint appended to every agent system prompt.
 * - `allowed`: frontmatter `tools:` whitelist (lowercase tool names); verbs
 *   outside the list are omitted from the hint.
 * - `mcpTools`: MCP tools discovered from config; advertised in their own
 *   section so the model knows it can call them via `MCP <server.tool>`.
 */
export function buildToolHint(
  allowed?: readonly string[],
  mcpTools?: Array<McpTool & { server: string }>,
  profile?: HarnessProfile,
  subset?: ToolSubset,
  opts?: { editTools?: boolean; skills?: CatalogSkill[] },
): string {
  // P6.4: the hint only advertises verbs the role's task-fit subset
  // allows (intersected with the agent frontmatter whitelist).
  // W1-m: undefined allowed = unrestricted (legacy); any other
  // unreadable shape (a bare string substring-matched the whitelist)
  // advertises nothing. Non-string entries never match a verb.
  const allowedSet = allowed === undefined ? null
    : new Set(Array.isArray(allowed) ? allowed.filter((a) => typeof a === "string").map((a) => a.toLowerCase()) : []);
  const want = (verb: string) =>
    (!allowedSet || allowedSet.has(verb.toLowerCase())) && (!subset || subsetAllows(subset, verb));
  const sections: string[] = [];
  if (want("WRITE")) {
    sections.push(`WRITE path/to/file
\`\`\`
file contents
\`\`\``);
  }
  if (want("EDIT")) {
    if (profile?.editFormat === "diff") {
      sections.push(`EDIT path/to/file
@@ -1,3 +1,3 @@
 context
-old text
+new text
 context`);
    } else if (profile?.editFormat === "whole-file") {
      sections.push(`EDIT is not available under this harness — rewrite the whole file with WRITE.`);
    } else {
      sections.push(`EDIT path/to/file
<<<<<<< OLD
exact old text
=======
exact new text
>>>>>>> NEW`);
    }
  }
  if (want("MULTIEDIT") && profile?.editFormat !== "diff" && profile?.editFormat !== "whole-file") {
    sections.push(`Or: MULTIEDIT path/to/file
<<<<<<< OLD
old text 1
=======
new text 1
>>>>>>> NEW
<<<<<<< OLD
old text 2
=======
new text 2
>>>>>>> NEW`);
  }
  if (want("EDIT")) sections.push("Or: MOVE old/path new/path   (rename a file; destination approval required, never onto agent state like .ra/)");
  if (want("READ")) sections.push("Or: READ path/to/file");
  if (want("OUTPUT")) sections.push("Or: OUTPUT <id> [start-end]   (retrieve exact omitted lines of a shaped tool output; ids appear in [RA tool-output ...] markers)");
  if (want("OUTLINE")) sections.push("Or: OUTLINE path/to/file");
  if (want("DIAGNOSE")) sections.push("Or: DIAGNOSE path/to/file");
  if (want("GLOB")) sections.push("Or: GLOB **/*.py");
  if (want("GREP")) sections.push("Or: GREP pattern [optional/glob]");
  if (want("BASH")) sections.push("Or: BASH command here");
  if (want("BASH_BG")) sections.push("Or: BASH_BG command here   (background job for long builds/servers; poll with BASH_POLL <id>)");
  if (want("BASH_POLL")) sections.push("Or: BASH_POLL <id> [kill]   (background job output/status)");
  if (want("CODE")) sections.push("Or: CODE then a fenced js script that composes tool() calls in code (parallel via Promise.all, chained results, only the script return value comes back):\nCODE\n```js\nconst hits = await tool(\"GREP TODO\"); return hits.split('\\n').length + ' hits';\n```\nEvery tool() call is permission- and hook-gated exactly like a direct call; a refused call throws inside the script. No import/process/fetch — compose tools only.");
  if (want("QUESTION")) sections.push("Or: QUESTION <question>\\nOPTIONS: a | b | c   (ask the user a structured question; headless runs auto-resolve)");
  if (want("LSPDEFS")) sections.push("Or: LSPDEFS path/to/file SymbolName   (go-to-definition via LSP, outline fallback)");
  if (want("LSPREFS")) sections.push("Or: LSPREFS path/to/file SymbolName   (find references via LSP, grep fallback)");
  if (want("WEBFETCH")) sections.push("Or: WEBFETCH https://example.com");
  if (want("WEBSEARCH")) sections.push("Or: WEBSEARCH <query>   (web search; keyless works, BRAVE_SEARCH_API_KEY/TAVILY_API_KEY improve it)");
  if (want("SKILL")) {
    // ROADMAP 516 residual: bounded skill catalog in the hint so
    // skills are discoverable without a guessed SKILL list turn;
    // no catalog supplied (bench/legacy callers) keeps the old line.
    const skillList = opts && typeof opts === "object" && Array.isArray(opts.skills)
      ? opts.skills.filter((sk) => sk && typeof sk === "object" && typeof sk.name === "string" && typeof sk.description === "string")
      : null;
    const catalog = skillList?.length ? renderSkillCatalog(skillList) : null;
    sections.push(catalog ?? "Or: SKILL name|list   (load a skill's instructions)");
  }
  if (want("REPOMAP")) sections.push("Or: REPOMAP   (ranked repo overview: files + symbols)");
  if (want("TEST")) sections.push("Or: TEST [target]   (run the project test suite in the sandbox)");
  if (want("TODO")) sections.push("Or: TODO add <text> / TODO done <id> / TODO list");
  if (want("TASK")) sections.push(`Or: TASK <role> <task>   (spawn a subagent)
Agents: ${taskCatalogHint()}`);
  const mcpList = Array.isArray(mcpTools)
    ? mcpTools.filter((t) => t && typeof t === "object" && typeof t.server === "string" && typeof t.name === "string")
    : [];
  if (mcpList.length) {
    // ROADMAP 516: large catalogs pin a head + MCPSEARCH discovery
    // instead of silently truncating at 20 (small = legacy verbatim).
    const catalog = renderMcpCatalog(mcpList);
    if (catalog) sections.push(catalog);
  }
  if (want("DONE")) sections.push("Or: DONE — when finished, with a short summary.");
  const footer = [
    ...(want("WRITE") || want("EDIT") ? ["Use WRITE for new files and EDIT for changes, so edits are tracked and undoable. Do not create or edit files with BASH."] : []),
    // P11.3: a tool-set preset run offered no edit verb must not be
    // told how EDIT works; unset runs keep the legacy hint verbatim.
    ...safeHarnessHintLines(profile, { editTools: opts && typeof opts === "object" && typeof opts.editTools === "boolean" ? opts.editTools : undefined }),
    "Return exactly one tool call, then stop and wait for the real result. Never simulate tool results or claim a file was written before the tool confirms it.",
    "Always produce real content.",
  ].join(" ");
  return `
You may call tools with this exact format (one at a time):
${sections.join("\n\n")}

${footer}
`;
}

/**
 * In-band system note injected when a fallback attempt switches harness
 * profile (P5.6). The original system prompt already went out with the
 * primary profile's tool/edit hint; this note supersedes that hint for
 * the fallback model so prompt guidance and P4.4 enforcement agree.
 */
export function fallbackHintNote(fromProfileId: string, toProfile: HarnessProfile, candidate: string, opts: { editTools?: boolean } = {}): string {
  // W1-m: unreadable ids name themselves unknown, never coerce or
  // raw-throw mid-failover; an unreadable profile carries no hint
  // lines rather than fabricated guidance.
  const named = (v: unknown) => (typeof v === "string" && v ? v : "(unknown)");
  const profile = toProfile && typeof toProfile === "object" ? toProfile : null;
  return [
    `[RA harness update: the previous model became unavailable; this turn now runs on ${named(candidate)} under harness profile ${named(profile?.id)} (was ${named(fromProfileId)}).`,
    `The tool/edit-format guidance below supersedes the earlier hint for the rest of this run:`,
    ...safeHarnessHintLines(profile, opts && typeof opts === "object" ? opts : {}),
    `]`,
  ].join("\n");
}

/** Default hint with every built-in tool (no MCP, no restrictions). */
export const TOOL_HINT = buildToolHint();

/**
 * Bounded agent-file read (W1-m residual, 2026-12-21): the catalog
 * capped agent markdown at AGENT_FILE_MAX_BYTES, but prompt/meta/
 * permission loading re-read the winning file whole unbounded — a
 * project-supplied oversize file OOM'd / flooded the system prompt
 * and a fifo agent file blocked the run forever on open. Same cap
 * as the catalog (PROVISIONAL). `refused` = file exists but is
 * oversize/non-file/unreadable; callers fail closed by name, never
 * silently loosen (a refused permission file must not drop a deny).
 */
export type AgentFileRead =
  | { kind: "ok"; raw: string }
  | { kind: "missing" }
  | { kind: "refused"; reason: string };

export function readAgentFile(role: string, cwd = process.cwd()): AgentFileRead {
  // W1-m: an unreadable role is refused (permission callers fail
  // closed on refused), never coerced into a "null.md" lookup; an
  // unreadable cwd falls back to the process cwd.
  if (typeof role !== "string" || !role) return { kind: "refused", reason: "agent role is unreadable (a non-empty string is required)" };
  const dir = typeof cwd === "string" && cwd ? cwd : process.cwd();
  const p = resolveAgentFile(role, dir) ?? join(AGENTS_DIR, `${role}.md`);
  const bounded = readTextFileBounded(p, AGENT_FILE_MAX_BYTES);
  if (bounded.ok) return { kind: "ok", raw: bounded.text };
  if (bounded.reason === "missing") return { kind: "missing" };
  const reason = bounded.reason === "too_large"
    ? `${p} is ${bounded.size} bytes, over the ${AGENT_FILE_MAX_BYTES}-byte agent-file cap`
    : `${p} is not a readable regular file`;
  console.error(`\x1b[2m[agents] ${role}: ${reason} — refused whole, never truncated\x1b[0m`);
  return { kind: "refused", reason };
}

export function loadAgentPrompt(role: string, cwd = process.cwd()): string {
  const fallback = typeof role === "string" && role ? `You are ${role}.` : "You are an agent.";
  const read = readAgentFile(role, cwd);
  if (read.kind !== "ok") return fallback;
  const body = read.raw.split("---").slice(2).join("---").trim();
  return body || fallback;
}

export interface BashPatternRule {
  pattern: string;
  level: "allow" | "ask" | "deny";
}

/**
 * Parse an agent's frontmatter `permission` block (e.g. thoth: edit/bash deny).
 * Returns a map of tool → allow/ask/deny, or null if no frontmatter permission.
 * Nested maps (e.g. `bash:` with `"git diff*": allow` entries) collapse to
 * their `"*"` default — or the most restrictive entry when no `"*"` exists —
 * with the full pattern list available via `loadAgentBashPatterns`.
 */
export function loadAgentPermissions(role: string): Record<string, "allow" | "ask" | "deny"> | null {
  const detail = loadAgentPermissionDetail(role);
  return detail ? detail.tools : null;
}

/** Full permission detail including per-command bash pattern rules. */
export function loadAgentPermissionDetail(role: string, cwd = process.cwd()): {
  tools: Record<string, "allow" | "ask" | "deny">;
  bashPatterns: BashPatternRule[];
} | null {
  const read = readAgentFile(role, cwd);
  if (read.kind === "missing") return null;
  if (read.kind === "refused") {
    // Fail closed: an unreadable/oversize permission file may carry
    // denies we cannot see — dropping to null would loosen them.
    const tools: Record<string, "allow" | "ask" | "deny"> = {};
    for (const t of ["read", "write", "edit", "multiedit", "move", "bash", "bash_bg", "bash_poll", "task", "mcp", "webfetch", "websearch", "code", "test", "diagnose", "glob", "grep", "outline", "repomap", "lspdefs", "lsprefs", "skill", "todo", "output", "question", "agentsearch", "mcpsearch", "skillsearch"]) tools[t] = "deny";
    return { tools, bashPatterns: [{ pattern: "*", level: "deny" }] };
  }
  const raw = read.raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/); // CRLF-tolerant (Wave 3a)
  if (!fm) return null;
  const RANK: Record<string, number> = { deny: 0, ask: 1, allow: 2 };
  const out: Record<string, "allow" | "ask" | "deny"> = {};
  const bashPatterns: BashPatternRule[] = [];
  const lines = fm[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^permission:\s*$/);
    if (!m) continue;
    // Parse the permission block until the next top-level key.
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (/^[a-zA-Z]/.test(l)) break; // next top-level key ends the block
      const flat = l.match(/^\s*([a-zA-Z]+):\s*(allow|ask|deny)\s*$/);
      if (flat) {
        out[flat[1]] = flat[2] as "allow" | "ask" | "deny";
        continue;
      }
      const nested = l.match(/^\s*([a-zA-Z]+):\s*$/);
      if (nested) {
        // Nested map (e.g. bash: with "pattern": level entries).
        const tool = nested[1];
        const rules: BashPatternRule[] = [];
        for (let k = j + 1; k < lines.length; k++) {
          const nl = lines[k];
          if (!/^\s+"/.test(nl)) {
            j = k - 1;
            break;
          }
          const rm = nl.match(/^\s*"([^"]+)":\s*(allow|ask|deny)\s*$/);
          if (rm) rules.push({ pattern: rm[1], level: rm[2] as BashPatternRule["level"] });
        }
        if (rules.length) {
          if (tool === "bash") bashPatterns.push(...rules);
          const star = rules.find((r) => r.pattern === "*");
          out[tool] = star
            ? star.level
            : rules.reduce((min, r) => (RANK[r.level] < RANK[min.level] ? r : min)).level;
        }
      }
    }
    break;
  }
  if (!Object.keys(out).length && !bashPatterns.length) return null;
  return { tools: out, bashPatterns };
}

/** Shell-style glob match (`*` wildcard) for bash permission patterns. */
export function bashPatternMatches(pattern: string, command: string): boolean {
  // W1-m: unreadable pattern/command never matches (never raw-throws
  // at the permission gate).
  if (typeof pattern !== "string" || typeof command !== "string") return false;
  return globMatch(pattern, command.trim());
}

/** Resolve the effective bash level for a command: first matching pattern wins
 *  (`"*"` acts as the default, not a pattern, so it can't shadow the rest).
 *  Compound commands resolve per segment (P6.4): the most restrictive
 *  segment decides, so `git status && rm -rf /` cannot ride a `git*`
 *  allow. A command that cannot be segmented (substitution, unbalanced
 *  quotes) is a cannot-check moment — RA_CHECK_FAILURE governs. */
export function resolveBashLevel(
  command: string,
  patterns: BashPatternRule[],
  fallback?: "allow" | "ask" | "deny" | undefined,
): "allow" | "ask" | "deny" | undefined {
  // W1-m: unreadable command/patterns cannot be checked — deny,
  // never raw-throw and never return a bogus level to the gate. A
  // matching rule with an unreadable level denies (fail closed).
  if (typeof command !== "string" || !Array.isArray(patterns)) return "deny";
  const LEVELS = new Set(["allow", "ask", "deny"]);
  const safeFallback = fallback !== undefined && LEVELS.has(fallback) ? fallback : fallback === undefined ? undefined : "deny";
  const resolveOne = (cmd: string): "allow" | "ask" | "deny" | undefined => {
    for (const r of patterns) {
      if (!r || typeof r !== "object" || typeof r.pattern !== "string") continue;
      if (r.pattern === "*") continue;
      if (bashPatternMatches(r.pattern, cmd)) return LEVELS.has(r.level) ? r.level : "deny";
    }
    return safeFallback;
  };
  const segments = splitShellSegments(command);
  if (segments === null) {
    guardCheck("bash-policy", `command cannot be checked segment-wise (substitution or unbalanced quotes): ${command.trim().slice(0, 120)}`);
    return resolveOne(command);
  }
  const levels = segments.map(resolveOne);
  if (levels.includes("deny")) return "deny";
  if (levels.includes("ask")) return "ask";
  if (levels.length && levels.every((l) => l === "allow")) return "allow";
  return levels.find((l) => l !== undefined);
}

export interface AgentMeta {
  steps?: number;
  temperature?: number;
  /** Override the model for this agent role. */
  model?: string;
  /** Restrict available tools (comma-separated list in frontmatter). */
  tools?: string[];
  /** Library category from frontmatter (research/review/ops/…). */
  category?: string;
}

/**
 * Parse an agent's frontmatter `steps` and `temperature` (used to bound the
 * tool loop and set sampling). Returns empty object if absent.
 */
export function loadAgentMeta(role: string, cwd = process.cwd()): AgentMeta {
  const read = readAgentFile(role, cwd);
  if (read.kind !== "ok") return {};
  const raw = read.raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/); // CRLF-tolerant (Wave 3a)
  if (!fm) return {};
  const out: AgentMeta = {};
  const steps = fm[1].match(/^steps:\s*(\d+)\s*$/m);
  if (steps) out.steps = Number(steps[1]);
  const temp = fm[1].match(/^temperature:\s*([\d.]+)\s*$/m);
  if (temp) out.temperature = Number(temp[1]);
  const model = fm[1].match(/^model:[ \t]*([^\r\n]+)[ \t]*$/m);
  if (model) out.model = model[1].trim();
  const tools = fm[1].match(/^tools:[ \t]*([^\r\n]*)$/m);
  if (tools) out.tools = tools[1].split(",").map((t) => t.trim()).filter(Boolean);
  const category = fm[1].match(/^category:[ \t]*(\S+)[ \t]*$/m);
  if (category) out.category = category[1];
  return out;
}

/**
 * Load project memory: AGENTS.md/RA.md chain (global → root → cwd, one file
 * per level, 32 KiB cap) plus imported rules from .ra/rules/ (Cline imports
 * land there). Injected into the system prompt so the agent follows project
 * conventions. Rules with `paths:` frontmatter are always injected at this
 * layer — tools that know the touched-file set can filter via loadRules().
 */
export function loadProjectMemory(cwd: string): string {
  // W1-m: unreadable cwd injects no memory, never raw-throws.
  if (typeof cwd !== "string" || !cwd) return "";
  // P8 W1-B4 --bare: minimal predictable start — no project memory,
  // no rules injection. The flag travels via env so every layer
  // (runner, agent, assistant lane) honours it identically.
  if (process.env.RA_BARE === "1") return "";
  const parts: string[] = [];
  for (const m of loadMemoryChain(cwd)) parts.push(`Project memory (${m.name}):\n${m.body}`);
  // ponytail: paths-conditional rules inject always at prompt-assembly time —
  // filtering needs the session's touched-file list which this layer doesn't
  // have. Ceiling noted; upgrade = pass ctx.mutations/files into loadRules.
  const rules = loadRules(cwd);
  for (const r of rules) parts.push(`Rule (${r.name}${r.paths.length ? `, paths: ${r.paths.join(", ")}` : ""}):\n${r.body}`);
  return parts.length ? `\n\n${parts.join("\n\n")}` : "";
}

/**
 * Split a reply that batches multiple tool calls into individual blocks.
 * A block starts at a line-initial tool verb (WRITE/EDIT/BASH/...) and runs
 * until the next one (or DONE). Fences inside a block are preserved verbatim,
 * so a WRITE body containing "BASH" text is never split. Replies with a
 * single verb (the normal case) return [content] unchanged.
 */
export function splitToolBlocks(content: string): string[] {
  // W1-m: unreadable content has no blocks (never raw-throw, never coerce).
  if (typeof content !== "string") return [];
  const verb = /^(WRITE|EDIT|MULTIEDIT|MOVE|READ|OUTLINE|DIAGNOSE|GLOB|GREP|CODE|BASH_BG|BASH_POLL|BASH|WEBFETCH|WEBSEARCH|TODO|AGENTSEARCH|TASK|MCPSEARCH|MCP|SKILLSEARCH|SKILL|REPOMAP|TEST|OUTPUT|QUESTION|LSPDEFS|LSPREFS)\b/m;
  const lines = content.split("\n");
  const starts: number[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i]!)) inFence = !inFence;
    if (!inFence && verb.test(lines[i]!)) starts.push(i);
  }
  if (starts.length <= 1) return [content];
  const blocks: string[] = [];
  for (let b = 0; b < starts.length; b++) {
    const end = b + 1 < starts.length ? starts[b + 1]! : lines.length;
    blocks.push(lines.slice(starts[b]!, end).join("\n"));
  }
  // Prose before the first verb is planning text, not a tool call — drop it.
  return blocks;
}

/** Harness context threaded into tool execution (P4.4): profile + repair streak. */
export interface HarnessToolContext {
  profile: HarnessProfile;
  repairState: RepairRunState;
  /** P6.4 task-fit tool subset for this run's role. */
  toolSubset?: ToolSubset;
  /** Native lifecycle hooks (P4.8): PreToolUse/PreEdit/PostToolUse gates. */
  hooks?: HookRuntime;
  /** Agent identity for hook payloads (role + model in force). */
  hookAgent?: { role: string; model: string };
  /** Internal: hook notes (modifications) collected for the wrapper to append. */
  hookNotes?: string[];
  /** P8 W1-B1: interactive approval broker (ask prompts, edit review). */
  approvals?: ApprovalBroker;
  /** P8 W1-B3: pre-apply edit review mode for this run. */
  editReview?: "review" | "auto";
  /** P8 W1-M9: structured question surface (TUI prompt); absent = headless policy. */
  questionSurface?: (question: string, options: string[]) => Promise<string | null>;
  /** P8 W1-M8: steer inbox poll — returns queued steering notes for this run. */
  steerPoll?: () => SteerPollResult;
  /** ROADMAP 516: full MCP catalog for MCPSEARCH discovery. */
  mcpTools?: Array<McpTool & { server: string }>;
}

const TOOL_VERB_RE = /^(WRITE|EDIT|MULTIEDIT|MOVE|READ|OUTLINE|DIAGNOSE|GLOB|GREP|CODE|BASH_BG|BASH_POLL|BASH|WEBFETCH|WEBSEARCH|TODO|AGENTSEARCH|TASK|MCPSEARCH|MCP|SKILLSEARCH|SKILL|REPOMAP|TEST|OUTPUT|QUESTION|LSPDEFS|LSPREFS)\b/i;

/**
 * Validate a PreToolUse hook's updatedInput against the tool grammar:
 * same verb as the original call, exactly one tool block, non-empty.
 * A hook may rewrite arguments, never smuggle a different tool.
 */
export function validateUpdatedInput(originalVerb: string, updated: string): string | null {
  // W1-m: unreadable verb/input is invalid, never valid (null).
  if (typeof originalVerb !== "string" || !originalVerb || typeof updated !== "string") {
    return "updatedInput is unreadable (verb and input must be strings)";
  }
  const verb = updated.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
  if (!verb) return "updatedInput is not a tool call";
  if (verb !== originalVerb.toLowerCase()) return `updatedInput changes the tool (${originalVerb} → ${verb})`;
  if (splitToolBlocks(updated).length !== 1) return "updatedInput must contain exactly one tool call";
  return null;
}

/**
 * W1-m dispatch entry bound (PROVISIONAL deny/default): every argument
 * the dispatcher dereferences must be readable and shaped, or no tool
 * runs. Hostile shapes previously raw-threw (null ctx/content, string
 * bashPatterns, empty harness) or GRANTED (agentPerms "deny" as a
 * string ran bash; invalid permission values fell through to allow).
 * Returns the unreadable part's name, or null when dispatch may proceed.
 * Normal internal callers pass shaped values and are unaffected.
 */
function dispatchUnreadable(
  ctx: unknown, content: unknown, config: unknown, agentPerms: unknown,
  spawn: unknown, bashPatterns: unknown, mcpCall: unknown, harness: unknown,
): string | null {
  const rec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const get = (v: Record<string, unknown>, k: string): unknown => {
    try { return v[k]; } catch { return DISPATCH_THROW; }
  };
  try {
    if (!rec(ctx)) return "tool context";
    const cwd = get(ctx, "cwd");
    if (typeof cwd !== "string" || !cwd) return "tool context (missing project directory)";
    const signal = get(ctx, "signal");
    if (signal === DISPATCH_THROW) return "tool context signal";
    if (signal != null && (!rec(signal) || typeof get(signal, "throwIfAborted") !== "function")) return "tool context signal";
    const caps = get(ctx, "capabilities");
    if (caps === DISPATCH_THROW) return "tool context capabilities";
    if (caps != null && (!rec(caps) || !(get(caps, "tools") instanceof Set))) return "tool context capabilities";
    if (get(ctx, "toolOutputs") === DISPATCH_THROW) return "tool context outputs";
    if (typeof content !== "string") return "tool call";
    if (config !== undefined) {
      if (!rec(config)) return "config";
      for (const k of ["permission", "permissions", "edit_review", "sandbox", "airgap", "question_policy", ...Object.getOwnPropertyNames(config)]) {
        if (get(config, k) === DISPATCH_THROW) return "config";
      }
    }
    if (agentPerms != null) {
      if (!rec(agentPerms)) return "agent permissions";
      for (const k of Object.getOwnPropertyNames(agentPerms)) {
        const v = get(agentPerms, k);
        if (v !== "allow" && v !== "ask" && v !== "deny") return "agent permissions";
      }
    }
    if (spawn !== undefined && typeof spawn !== "function") return "subagent spawn";
    if (mcpCall !== undefined && typeof mcpCall !== "function") return "MCP caller";
    if (bashPatterns !== undefined) {
      if (!Array.isArray(bashPatterns)) return "bash permission patterns";
      for (const r of bashPatterns) {
        if (!rec(r) || typeof get(r, "pattern") !== "string"
          || !["allow", "ask", "deny"].includes(get(r, "level") as string)) {
          return "bash permission patterns";
        }
      }
    }
    if (harness !== undefined) {
      if (!rec(harness)) return "harness context";
      const profile = get(harness, "profile");
      const repairState = get(harness, "repairState");
      if (!rec(profile) || typeof get(profile, "id") !== "string" || !get(profile, "id")
        || !rec(get(profile, "toolCall")) || typeof get(profile, "editFormat") !== "string"
        || !rec(get(profile, "toolOutput"))) return "harness profile";
      if (!rec(repairState) || typeof get(repairState, "attempts") !== "number") return "harness repair state";
      const hooks = get(harness, "hooks");
      if (hooks === DISPATCH_THROW) return "harness hooks";
      if (hooks != null && (!rec(hooks) || typeof get(hooks, "hasHooks") !== "function"
        || typeof get(hooks, "fire") !== "function")) return "harness hooks";
      const approvals = get(harness, "approvals");
      if (approvals === DISPATCH_THROW) return "approval broker";
      if (approvals != null && (!rec(approvals) || typeof get(approvals, "ask") !== "function"
        || typeof get(approvals, "mode") !== "string")) return "approval broker";
      const qs = get(harness, "questionSurface");
      if (qs !== undefined && typeof qs !== "function") return "question surface";
      const subset = get(harness, "toolSubset");
      if (subset === DISPATCH_THROW || (subset !== undefined && !rec(subset))) return "tool subset";
      const mcpTools = get(harness, "mcpTools");
      if (mcpTools !== undefined && !Array.isArray(mcpTools)) return "MCP catalog";
      const editReview = get(harness, "editReview");
      if (editReview !== undefined && editReview !== "review" && editReview !== "auto") return "edit review mode";
      // The wrapper spreads harness; a throwing getter anywhere in it
      // (or the profile) must refuse here, not raw-throw mid-dispatch.
      for (const k of Object.getOwnPropertyNames(harness)) if (get(harness, k) === DISPATCH_THROW) return "harness context";
      for (const k of Object.getOwnPropertyNames(profile)) if (get(profile, k) === DISPATCH_THROW) return "harness profile";
    }
    return null;
  } catch {
    return "tool dispatch arguments";
  }
}
const DISPATCH_THROW = Symbol("dispatch-throw");

export async function execToolBlock(
  ctx: ToolContext,
  content: string,
  config?: RaConfig,
  agentPerms?: Record<string, "allow" | "ask" | "deny"> | null,
  spawn?: (role: string, task: string) => Promise<string>,
  bashPatterns?: BashPatternRule[],
  mcpCall?: (name: string, args: Record<string, unknown>) => Promise<string>,
  harness?: HarnessToolContext,
): Promise<{ done: boolean; note: string }> {
  const unreadable = dispatchUnreadable(ctx, content, config, agentPerms, spawn, bashPatterns, mcpCall, harness);
  if (unreadable) {
    return { done: false, note: `Error: unreadable ${unreadable}; no tool executed` };
  }
  const hookNotes: string[] = [];
  const rawInner = await execToolBlockInner(ctx, content, config, agentPerms, spawn, bashPatterns, mcpCall, harness ? { ...harness, hookNotes } : harness);
  // W1-m shape defense: the dispatch contract is {done, note:string}.
  const inner = rawInner && typeof rawInner.note === "string"
    ? rawInner
    : { done: false, note: "Error: tool dispatch returned an unreadable result" };
  // P6.4 error-visibility fidelity: shape oversized tool results
  // under the profile policy (head+tail + preserved error lines +
  // labelled, retrievable cut). OUTPUT retrievals are never shaped —
  // exact lines are the point. Done/DONE notes pass through.
  const shapedVerb = content.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
  const result = harness && inner.note && !inner.done && shapedVerb !== "output" && ctx.toolOutputs
    ? { ...inner, note: shapeToolOutput(inner.note, harness.profile.toolOutput, ctx.toolOutputs).text }
    : inner;
  // Imported PostToolUse handlers fire after every tool execution (Wave B).
  // Non-blocking by design — the tool already ran; decision output is ignored.
  const verb = content.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
  if (verb) void runImportedHooksFor("tool.execute.after", { tool_name: verb, tool_input: { command: content }, tool_response: result.note, cwd: ctx.cwd }, ctx.cwd);
  // Native PostToolUse (P4.8): observe + annotate. Fires only when a tool
  // actually executed — a PreToolUse/PreEdit block means nothing ran, so
  // there is nothing to observe. Annotations ride the tool result so the
  // model sees them; they cannot undo the tool.
  if (verb && harness?.hooks && !result.done && !result.note.startsWith("Error: hook '")) {
    const post = await harness.hooks.fire("PostToolUse", {
      tool: { name: verb, inputSummary: summarize(content) },
      agent: harness.hookAgent ? { role: harness.hookAgent.role, model: harness.hookAgent.model, harnessProfile: harness.profile.id } : undefined,
      result: { status: result.note.startsWith("Error:") ? "error" : "done", summary: summarize(result.note) },
      nodeId: currentScope()?.node?.id,
    });
    hookNotes.push(...post.annotations);
  }
  if (hookNotes.length && result.note) return { ...result, note: `${result.note}\n${hookNotes.join("\n")}` };
  return result;
}

async function execToolBlockInner(
  ctx: ToolContext,
  content: string,
  config?: RaConfig,
  agentPerms?: Record<string, "allow" | "ask" | "deny"> | null,
  spawn?: (role: string, task: string) => Promise<string>,
  bashPatterns?: BashPatternRule[],
  mcpCall?: (name: string, args: Record<string, unknown>) => Promise<string>,
  harness?: HarnessToolContext,
): Promise<{ done: boolean; note: string }> {
  ctx.signal?.throwIfAborted();
  checkRun();
  // P4.4: repair the reply under the resolved profile's strategy before
  // grammar dispatch. A failed repair of an attempted tool call is an
  // error the model must hear about (naming the strategy); plain prose
  // passes through untouched.
  if (harness) {
    const repaired = repairForRun(content, harness.profile, harness.repairState);
    if (repaired.ok && repaired.text) {
      content = repaired.text;
    } else if (repaired.attempted) {
      return {
        done: false,
        note: `Error: tool call rejected by harness ${harness.profile.id} (${harness.profile.toolCall.repair} repair): ${repaired.error ?? "unparseable tool call"}. Emit exactly one clean tool call using the grammar from the system prompt.`,
      };
    }
  }
  content = normalizeToolText(content);
  // Imported-hook runtime (Wave A): emit tool.execute.before for every
  // well-formed tool call. No-op (one manifest stat, cached) when no hooks
  // are enabled, so emissions without listeners stay cheap.
  const verbMatch = content.trim().match(/^(WRITE|EDIT|MULTIEDIT|MOVE|READ|OUTLINE|DIAGNOSE|GLOB|GREP|CODE|BASH_BG|BASH_POLL|BASH|WEBFETCH|WEBSEARCH|TODO|AGENTSEARCH|TASK|MCPSEARCH|MCP|SKILLSEARCH|SKILL|REPOMAP|TEST|OUTPUT|QUESTION|LSPDEFS|LSPREFS)\b/i);
  // P6.4 task-fit subsetting: refuse out-of-subset verbs by name
  // before any hook or dispatch sees them.
  if (verbMatch && harness?.toolSubset && !subsetAllows(harness.toolSubset, verbMatch[1]!.toLowerCase() === "mcpsearch" ? "MCP" : verbMatch[1]!.toLowerCase() === "agentsearch" ? "TASK" : verbMatch[1]!.toLowerCase() === "skillsearch" ? "SKILL" : verbMatch[1]!)) {
    return { done: false, note: subsetRefusal(harness.toolSubset, verbMatch[1]!) };
  }
  if (verbMatch) {
    const guard = await runImportedHooksFor("tool.execute.before", { tool: verbMatch[1]!.toLowerCase(), tool_input: { command: content }, cwd: ctx.cwd }, ctx.cwd);
    if (guard.blocked) return { done: false, note: `Error: imported hook blocked: ${guard.reason ?? "denied"}` };
  }
  // Models sometimes batch several tool calls in one reply despite the
  // "one at a time" grammar. Execute every well-formed block sequentially,
  // stopping at DONE or the first error; results are joined for the next turn.
  const blocks = splitToolBlocks(content);
  if (blocks.length > 1) {
    const notes: string[] = [];
    for (const block of blocks) {
      const r = await execToolBlock(ctx, block, config, agentPerms, spawn, bashPatterns, mcpCall, harness);
      if (r.done) return { done: true, note: r.note };
      if (r.note.startsWith("Error:") || r.note.startsWith("RA permission denied")) return r;
      if (r.note) notes.push(r.note);
    }
    return { done: false, note: notes.join("\n---\n") };
  }
  // Native PreToolUse gate (P4.8): fires on the repaired, normalized,
  // single-block call. A block returns a tool error the model can react
  // to (never a crash); updatedInput is validated against the grammar
  // (same verb, one block) and the modification is logged into the
  // result note. Batched replies recurse above, so each block gates
  // individually.
  if (verbMatch && harness?.hooks?.hasHooks("PreToolUse", verbMatch[1]!.toLowerCase())) {
    const verb = verbMatch[1]!.toLowerCase();
    const pre = await harness.hooks.fire("PreToolUse", {
      tool: { name: verb, inputSummary: summarize(content), input: content },
      agent: harness.hookAgent ? { role: harness.hookAgent.role, model: harness.hookAgent.model, harnessProfile: harness.profile.id } : undefined,
      nodeId: currentScope()?.node?.id,
    });
    if (pre.blocked) return { done: false, note: `Error: hook '${pre.blockedBy}' blocked ${verb}: ${pre.reason ?? "denied"}` };
    if (pre.updatedInput !== undefined) {
      const invalid = validateUpdatedInput(verb, pre.updatedInput);
      if (invalid) return { done: false, note: `Error: hook '${pre.updatedBy}' returned invalid updatedInput: ${invalid}` };
      content = normalizeToolText(pre.updatedInput);
      harness.hookNotes?.push(`[hook:${pre.updatedBy} modified tool input]`);
    }
  }
  if (/^UNSUPPORTED_TOOL|<tool_calls>/i.test(content.trim())) return { done: false, note: "Error: unsupported tool call. Use the exact tool grammar from the system prompt." };
  const requestedVerb = content.trim().match(/^(WRITE|EDIT|MULTIEDIT|MOVE|READ|OUTLINE|DIAGNOSE|GLOB|GREP|CODE|BASH_BG|BASH_POLL|BASH|WEBFETCH|WEBSEARCH|TODO|AGENTSEARCH|TASK|MCPSEARCH|MCP|SKILLSEARCH|SKILL|REPOMAP|TEST|OUTPUT|QUESTION|LSPDEFS|LSPREFS)\b/i)?.[1]?.toLowerCase();
  if (requestedVerb) {
    try { assertTool(ctx.capabilities, requestedVerb === "move" ? "edit" : requestedVerb === "mcpsearch" ? "mcp" : requestedVerb === "agentsearch" ? "task" : requestedVerb === "skillsearch" ? "skill" : requestedVerb); }
    catch (error) { console.error(`RA permission denied: ${String(error)}`); return { done: false, note: `Error: ${String(error)}` }; }
  }
  // P8 W1-B1: the approval gate. `ask` (agent frontmatter or config)
  // routes to the ApprovalBroker — TUI prompt when a surface is
  // attached, named fail-closed denial headless. The old path called
  // canRunTool with no onAsk and silently denied every ask rule.
  const broker: ApprovalBroker = harness?.approvals ?? (config ? brokerFromConfig(config) : new ApprovalBroker());
  const approvalSummary = (tool: string) => summarize(content.split("\n")[0] ?? tool, 120);
  const askApproval = async (req: ApprovalRequest): Promise<string | null> => {
    // PermissionRequest hooks (W1-M11) gate the prompt itself.
    if (harness?.hooks?.hasHooks("PermissionRequest", req.tool)) {
      const out = await harness.hooks.fire("PermissionRequest", {
        tool: { name: req.tool, inputSummary: req.summary, input: content },
        agent: harness.hookAgent ? { role: harness.hookAgent.role, model: harness.hookAgent.model, harnessProfile: harness.profile.id } : undefined,
        nodeId: currentScope()?.node?.id,
      });
      if (out.blocked) return `Error: hook '${out.blockedBy}' denied approval for ${req.tool}: ${out.reason ?? "denied"}`;
    }
    const ok = await broker.ask(req);
    return ok ? null : `Error: ${broker.lastDenial ?? `tool '${req.tool}' denied at the approval prompt`}`;
  };
  const denied = async (tool: string, verb = tool, diffPreview?: string): Promise<string | null> => {
    try { assertTool(ctx.capabilities, verb); } catch (e) { console.error(`RA permission denied: ${String(e)}`); return `Error: ${String(e)}`; }
    const agentLevel = agentPerms?.[tool] ?? (tool === "write" ? agentPerms?.edit : tool === "code" ? agentPerms?.bash : undefined);
    if (agentLevel === "deny") {
      return `Error: tool '${tool}' is not permitted for this agent`;
    }
    if (agentLevel === "ask") {
      return askApproval({ tool, summary: approvalSummary(tool), detail: summarize(content, 400), diffPreview, reason: "permission-ask" });
    }
    if (config) {
      const level = toolPermission(config, tool);
      if (level === "deny") return `Error: tool '${tool}' is not permitted by config`;
      if (level === "ask") {
        if (broker.mode === "auto") return null;
        return askApproval({ tool, summary: approvalSummary(tool), detail: summarize(content, 400), diffPreview, reason: "permission-ask" });
      }
    }
    if (broker.mode === "read-only" && ["write", "edit", "multiedit", "bash", "code", "test", "todo", "task", "mcp"].includes(verb)) {
      return `Error: tool '${tool}' denied: permission mode is read-only (fix: switch mode with /mode ask, or re-run without --permission-mode read-only)`;
    }
    return null;
  };
  /**
   * P8 W1-B3 edit gate: permission-ask prompts carry the diff
   * preview; review mode requires accept/reject per file before any
   * write. A rejection returns a named note and the file is never
   * touched (preview computed in memory by tools.preview*).
   */
  const gateEdit = async (tool: string, verb: string, path: string, preview: tools.EditPreview, preEditGate?: () => Promise<string | null>): Promise<string | null> => {
    // Order law (P4.8): permission gate → PreEdit hook → preview
    // validity → review prompt. Preview errors (incl. sandbox file
    // access) surface only after hooks had their say.
    const diffPreview = preview.ok ? editDiffPreview(preview.oldText, preview.newText) : undefined;
    const d = await denied(tool, verb, diffPreview);
    if (d) return d;
    if (preEditGate) {
      const pe = await preEditGate();
      if (pe) return pe;
    }
    if (!preview.ok) return preview.error;
    const review = (harness?.editReview ?? config?.edit_review ?? "auto") === "review";
    if (review) {
      return askApproval({ tool, summary: `edit ${path}`, detail: `Review edit to ${path} before it applies`, diffPreview, reason: "edit-review" });
    }
    return null;
  };

  // Native PreEdit gate (P4.8): fires after RA's own permission checks,
  // immediately before a write applies. A block leaves the file
  // untouched and returns a tool error the model can react to.
  const preEdit = async (verb: string, path: string): Promise<string | null> => {
    if (!harness?.hooks?.hasHooks("PreEdit", verb)) return null;
    const out = await harness.hooks.fire("PreEdit", {
      tool: { name: verb, inputSummary: summarize(content) },
      edit: { path, verb },
      agent: harness.hookAgent ? { role: harness.hookAgent.role, model: harness.hookAgent.model, harnessProfile: harness.profile.id } : undefined,
      nodeId: currentScope()?.node?.id,
    });
    return out.blocked ? `Error: hook '${out.blockedBy}' blocked ${verb} ${path}: ${out.reason ?? "denied"}` : null;
  };

  // Whole-file applies serialize per path (write-guard): concurrent
  // agents queue in arrival order; the stale-read check inside each
  // apply then decides who still holds a fresh baseline.
  const applyLocked = (path: string, fn: () => string): Promise<string> =>
    tools.withPathWriteLock(tools.safePath(ctx.cwd, path), fn);
  const write = content.match(/^WRITE[ \t]+([^\n]+)\n(`{3,})[^\n]*\n([\s\S]*)^\2[ \t]*$/im);
  if (write) {
    const writePath = write[1].trim().replace(/^["\']|["\']$/g, "");
    const d = await gateEdit("write", "write", writePath, tools.previewWrite(ctx, writePath, write[3].replace(/\n$/, "")), () => preEdit("write", writePath));
    if (d) return { done: false, note: d };
    return { done: false, note: await applyLocked(writePath, () => tools.toolWrite(ctx, writePath, write[3].replace(/\n$/, ""))) };
  }
  // P4.4 edit-format enforcement: the profile's format is the only one
  // accepted. Diff profiles apply via toolApplyEdit; whole-file profiles
  // are sent back to WRITE; search-replace profiles reject diff payloads.
  const editVerb = content.match(/^EDIT\s+(\S+)\s*\n([\s\S]*)/im);
  if (editVerb && harness) {
    const fmtErr = editFormatError(harness.profile, "EDIT", editVerb[2]);
    if (fmtErr) return { done: false, note: fmtErr };
    if (harness.profile.editFormat === "diff") {
      const d = await gateEdit("edit", "edit", editVerb[1], tools.previewApplyEdit(ctx, editVerb[1], editVerb[2], harness.profile), () => preEdit("edit", editVerb[1]));
      if (d) return { done: false, note: d };
      return { done: false, note: await applyLocked(editVerb[1], () => tools.toolApplyEdit(ctx, editVerb[1], editVerb[2], harness.profile)) };
    }
  }
  const edit = content.match(
    /^EDIT\s+(\S+)\s*\n<<<<<<<\s*OLD\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>>\s*NEW/im,
  );
  if (edit) {
    const d = await gateEdit("edit", "edit", edit[1], tools.previewEdit(ctx, edit[1], edit[2], edit[3]), () => preEdit("edit", edit[1]));
    if (d) return { done: false, note: d };
    return { done: false, note: await applyLocked(edit[1], () => tools.toolEdit(ctx, edit[1], edit[2], edit[3])) };
  }
  const multiedit = content.match(/^MULTIEDIT\s+(\S+)\s*\n([\s\S]*)/im);
  if (multiedit) {
    if (harness) {
      const fmtErr = editFormatError(harness.profile, "MULTIEDIT", multiedit[2]);
      if (fmtErr) return { done: false, note: fmtErr };
    }
    const ops: tools.EditOp[] = [];
    const re = /<<<<<<<\s*OLD\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>>\s*NEW/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(multiedit[2])) !== null) {
      ops.push({ old: m[1], new: m[2] });
    }
    if (!ops.length) return { done: false, note: "Error: MULTIEDIT had no edit blocks" };
    const d = await gateEdit("edit", "multiedit", multiedit[1], tools.previewMultiEdit(ctx, multiedit[1], ops), () => preEdit("multiedit", multiedit[1]));
    if (d) return { done: false, note: d };
    return { done: false, note: await applyLocked(multiedit[1], () => tools.toolMultiEdit(ctx, multiedit[1], ops)) };
  }
  const move = content.match(/^MOVE[ \t]+(\S+)[ \t]+(\S+)/im);
  if (move) {
    const d = await denied("edit", "edit");
    if (d) return { done: false, note: d };
    const pe = await preEdit("move", move[2]!);
    if (pe) return { done: false, note: pe };
    // Destination approval (patch-move guard): always routed through
    // the broker — prompt interactively, mode-auto in auto runs,
    // named fail-closed denial headless.
    const approved = await askApproval({
      tool: "move",
      summary: `move ${move[1]} -> ${move[2]}`,
      detail: `Rename ${move[1]} to ${move[2]}. The destination is approved explicitly; moves onto agent state are refused by the tool regardless.`,
      reason: "edit-review",
    });
    if (approved) return { done: false, note: approved };
    const note = await tools.withPathWriteLocks(
      [tools.safePath(ctx.cwd, move[1]!), tools.safePath(ctx.cwd, move[2]!)],
      () => tools.toolMove(ctx, move[1]!, move[2]!, { destinationApproved: true }),
    );
    return { done: false, note };
  }
  const read = content.match(/^READ\s+(\S+)/im);
  if (read) {
    const d = await denied("read");
    if (d) return { done: false, note: d };
    return { done: false, note: tools.toolRead(ctx, read[1]) };
  }
  // P6.4: retrieve exact lines of a shaped tool output by store id.
  const output = content.match(/^OUTPUT\s+(\S+)(?:\s+(\d+)\s*-\s*(\d+))?/im);
  if (output) {
    const store = ctx.toolOutputs;
    if (!store) return { done: false, note: "Error: no tool-output store in this session (nothing has been shaped yet)" };
    const id = output[1]!;
    const total = store.lineCount(id);
    if (total == null) return { done: false, note: `Error: unknown tool-output id '${id}' (ids look like out-1; they appear in [RA tool-output ...] markers; older outputs are evicted under memory pressure — re-run the tool to regenerate)` };
    const start = output[2] ? Number(output[2]) : 1;
    const end = output[3] ? Number(output[3]) : total;
    const text = store.get(id, start, end);
    return { done: false, note: `OUTPUT ${id} lines ${start}–${Math.min(end, total)} of ${total}:\n${text}` };
  }
  const outline = content.match(/^OUTLINE\s+(\S+)/im);
  if (outline) {
    const d = await denied("read", "outline");
    if (d) return { done: false, note: d };
    return { done: false, note: tools.toolOutline(ctx, outline[1]) };
  }
  const diagnose = content.match(/^DIAGNOSE\s+(\S+)/im);
  if (diagnose) {
    const d = await denied("bash", "diagnose");
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.toolDiagnose(ctx, diagnose[1]) };
  }
  const glob = content.match(/^GLOB\s+(.+)/im);
  if (glob) {
    const d = await denied("glob");
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.toolGlob(ctx, glob[1].trim()) };
  }
  const grep = content.match(/^GREP\s+(\S+)(?:\s+(\S+))?/im);
  if (grep) {
    const d = await denied("grep");
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.toolGrep(ctx, grep[1], grep[2] ?? "**/*") };
  }
  const codeBlock = content.match(/^CODE[ \t]*\n(`{3,})[^\n]*\n([\s\S]*)^\1[ \t]*$/im);
  if (/^CODE\b/i.test(content.trim())) {
    if (!codeBlock) {
      return { done: false, note: "Error: CODE needs a fenced js script: CODE on its own line, then a ```js fence containing a script that calls tool(\"...\") and returns its result." };
    }
    const d = await denied("code", "code");
    if (d) return { done: false, note: d };
    // Code Mode: every inner tool() call re-enters execToolBlock, so
    // per-call permissions, subset, capabilities and PreToolUse
    // hooks (incl. hook-timeout fail-closed) apply inside the script
    // exactly as for direct calls. Only script output returns.
    const result = await runCodeScript(ctx, codeBlock[2], (text) =>
      execToolBlock(ctx, text, config, agentPerms, spawn, bashPatterns, mcpCall, harness));
    return { done: false, note: formatCodeModeNote(result) };
  }
  const bash = content.match(/^BASH[ \t]+([\s\S]+)/im);
  if (bash) {
    const cmd = bash[1].trim();
    try { assertTool(ctx.capabilities, "bash"); assertBash(ctx.capabilities, cmd); }
    catch (e) {
      // Cannot-check stops the run by name (P6.4) — it is not a
      // tool error the model can route around. Ask mode (W1-B1)
      // routes it to the same approval surface as permission asks.
      if (e instanceof CheckUnavailableError) {
        if (checkFailureMode() === "ask" && broker.hasSurface) {
          const ok = await broker.askCheck(e.check, e.detail);
          if (!ok) throw e;
        } else throw e;
      } else {
        return { done: false, note: `Error: ${String(e)}` };
      }
    }
    const patterns = bashPatterns ?? [];
    // Pattern rules (when present) decide the agent layer; an explicit
    // pattern allow overrides the flat `bash: ask` default from `"*"`.
    const patternLevel = patterns.length ? resolveBashLevel(cmd, patterns) : undefined;
    if (patterns.length && patternLevel !== "allow") {
      return { done: false, note: `Error: bash '${cmd}' is not permitted for this agent (${patternLevel ?? "no matching rule"})` };
    }
    if (config && toolPermission(config, "bash") === "deny") {
      return { done: false, note: "Error: tool 'bash' is not permitted by config" };
    }
    if (patternLevel !== "allow") {
      const agentLevel = agentPerms?.bash;
      const configLevel = config ? toolPermission(config, "bash") : "allow";
      if (agentLevel === "ask" || configLevel === "ask") {
        if (broker.mode !== "auto") {
          const d = await askApproval({
            tool: "bash",
            summary: `bash: ${cmd.slice(0, 100)}`,
            detail: cmd,
            bashPrefix: bashPrefixFor(cmd),
            reason: "permission-ask",
          });
          if (d) return { done: false, note: d };
        }
      } else {
        const d = await denied("bash");
        if (d) return { done: false, note: d };
      }
    }
    return { done: false, note: await tools.toolBash(ctx, cmd) };
  }
  const mcpSearch = content.match(/^MCPSEARCH[ \t]+([\s\S]+?)\s*$/im) ?? (/^MCPSEARCH\s*$/im.test(content.trim()) ? [content, ""] : null);
  if (mcpSearch) {
    const d = await denied("mcp");
    if (d) return { done: false, note: d };
    return { done: false, note: searchMcpCatalog(harness?.mcpTools ?? [], mcpSearch[1] ?? "") };
  }
  const mcp = content.match(/^MCP\s+(\S+)(?:[ \t]+([\s\S]+?))?\s*$/im);
  if (mcp) {
    const d = await denied("mcp");
    if (d) return { done: false, note: d };
    if (!mcpCall) return { done: false, note: "Error: MCP tools not available" };
    try {
      const args = mcp[2] ? (JSON.parse(mcp[2]) as Record<string, unknown>) : {};
      const out = await mcpCall(mcp[1], args);
      if (typeof out !== "string") return { done: false, note: "Error: MCP call returned an unreadable result" };
      return { done: false, note: out };
    } catch (e) {
      return { done: false, note: `Error: MCP call failed: ${String(e)}` };
    }
  }
  const webfetch = content.match(/^WEBFETCH\s+(\S+)/im);
  if (webfetch) {
    const d = await denied("webfetch");
    if (d) return { done: false, note: d };
    const airgap = config ? isAirgapped(config) : false;
    // P8 W1-M5: per-host network approval — unapproved hosts prompt
    // (interactive) or block by name (headless); allowlisted pass.
    let host = "";
    try { host = new URL(webfetch[1].trim()).host; } catch { /* toolWebFetch names the bad URL */ }
    if (host && !airgap && config?.sandbox) {
      const { hostNetworkDecision } = await import("./sandbox.ts");
      if (hostNetworkDecision(config.sandbox, host) === "approve") {
        const hd = await askApproval({ tool: "webfetch", summary: `fetch ${host}`, detail: webfetch[1].trim(), reason: "host-approval" });
        if (hd) return { done: false, note: `Error: network host '${host}' is not approved (sandbox.network=deny, host not in sandbox.hosts). ${hd.replace(/^Error: /, "")} Next: add "${host}" to sandbox.hosts in ra.json, or approve it interactively.` };
      }
    }
    return { done: false, note: await tools.toolWebFetch(webfetch[1].trim(), 15000, airgap, ctx.signal) };
  }
  const websearch = content.match(/^WEBSEARCH\s+([\s\S]+)/im);
  if (websearch) {
    const d = await denied("websearch");
    if (d) return { done: false, note: d };
    const airgap = config ? isAirgapped(config) : false;
    return { done: false, note: await tools.toolWebSearch(websearch[1].trim(), process.env, airgap) };
  }
  const skillSearch = content.match(/^SKILLSEARCH[ \t]+([\s\S]+?)\s*$/im) ?? (/^SKILLSEARCH\s*$/im.test(content.trim()) ? [content, ""] : null);
  if (skillSearch) {
    const d = await denied("skill");
    if (d) return { done: false, note: d };
    return { done: false, note: searchSkillCatalog(discoverSkills(ctx.cwd).skills, skillSearch[1] ?? "") };
  }
  const skill = content.match(/^SKILL\s+(.+)/im);
  if (skill) {
    const d = await denied("skill");
    if (d) return { done: false, note: d };
    return { done: false, note: toolSkill(ctx, skill[1].trim(), config) };
  }
  const repomap = /^REPOMAP\s*$/im.test(content.trim());
  if (repomap) {
    const d = await denied("read", "repomap");
    if (d) return { done: false, note: d };
    return { done: false, note: toolRepoMap(ctx) };
  }
  const testRun = content.match(/^TEST\s*(.*)/im);
  if (testRun) {
    const d = await denied("bash", "test");
    if (d) return { done: false, note: d };
    try { assertTool(ctx.capabilities, "test"); }
    catch (e) { return { done: false, note: `Error: ${String(e)}` }; }
    return { done: false, note: await tools.toolTest(ctx, testRun[1].trim() || undefined) };
  }
  const todo = content.match(/^TODO\s+(.+)/im);
  if (todo) {
    const d = await denied("todo");
    if (d) return { done: false, note: d };
    return { done: false, note: tools.toolTodo(ctx, todo[1].trim()) };
  }
  const agentSearch = content.match(/^AGENTSEARCH[ \t]+([\s\S]+?)\s*$/im) ?? (/^AGENTSEARCH\s*$/im.test(content.trim()) ? [content, ""] : null);
  if (agentSearch) {
    const d = await denied("task");
    if (d) return { done: false, note: d };
    return { done: false, note: searchAgentCatalog(visibleCatalog(ctx.cwd), agentSearch[1] ?? "") };
  }
  const task = content.match(/^TASK\s+(\S+)\s+([\s\S]+)/im);
  if (task) {
    const d = await denied("task");
    if (d) return { done: false, note: d };
    if (!spawn) return { done: false, note: "Error: subagent spawn not available" };
    const role = task[1].trim();
    const sub = task[2].trim();
    try {
      const out = await spawn(role, sub);
      if (typeof out !== "string") return { done: false, note: `Error: subagent ${role} returned an unreadable result` };
      return { done: false, note: `Subagent ${role} result:\n${out}` };
    } catch (e) {
      // Budget/check-unavailable breaches stop the run by name —
      // they are not tool errors the model can route around.
      if (e instanceof BudgetError || e instanceof CheckUnavailableError) throw e;
      return { done: false, note: `Error: subagent ${role} failed: ${String(e)}` };
    }
  }
  // P8 W1-M9: structured question to the user. Interactive surface
  // answers; headless auto-resolves by policy — never hangs.
  const question = content.match(/^QUESTION\s+([\s\S]+)/im);
  if (question) {
    const d = await denied("question");
    if (d) return { done: false, note: d };
    const body = question[1].trim();
    const optLine = body.match(/^([\s\S]*?)\nOPTIONS:\s*(.+)$/im);
    const qText = (optLine ? optLine[1]! : body).trim();
    const options = optLine ? optLine[2]!.split("|").map((o) => o.trim()).filter(Boolean) : [];
    if (harness?.questionSurface) {
      const answer = await harness.questionSurface(qText, options);
      if (answer !== null) return { done: false, note: `User answered: ${answer}` };
      return { done: false, note: "User declined to answer. Proceed with your best judgment and state the assumption." };
    }
    const policy = (config as RaConfig & { question_policy?: string } | undefined)?.question_policy;
    if (policy === "deny") {
      return { done: false, note: "Error: QUESTION is disabled by config question_policy=deny in headless runs. Proceed without asking." };
    }
    return { done: false, note: `No interactive user is attached to answer: "${qText.slice(0, 200)}". Proceed with your best judgment and state the assumption in your final summary.` };
  }
  const bashBg = content.match(/^BASH_BG[ \t]+([\s\S]+)/im);
  if (bashBg) {
    const cmd = bashBg[1].trim();
    try { assertTool(ctx.capabilities, "bash_bg"); assertBash(ctx.capabilities, cmd); }
    catch (e) {
      if (e instanceof CheckUnavailableError) throw e;
      return { done: false, note: `Error: ${String(e)}` };
    }
    const d = await denied("bash", "bash_bg");
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.toolBashBackground(ctx, cmd) };
  }
  const bashPoll = content.match(/^BASH_POLL\s+(\S+)(?:\s+(kill))?/im);
  if (bashPoll) {
    return { done: false, note: tools.toolBashPoll(bashPoll[1]!, bashPoll[2]) };
  }
  const lsp = content.match(/^(LSPDEFS|LSPREFS)\s+(\S+)\s+(\S+)/im);
  if (lsp) {
    const d = await denied("read", lsp[1]!.toLowerCase());
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.toolLspNav(ctx, lsp[1]!.toLowerCase() === "lspdefs" ? "definition" : "references", lsp[2]!, lsp[3]!) };
  }
  if (/^DONE\b/im.test(content.trim())) {
    return { done: true, note: content.replace(/^DONE\s*/i, "").trim() || "done" };
  }
  // Fenced file with filename comment
  const fence = content.match(/(?:file|path)[:\s]+([^\s\n]+\.[a-zA-Z0-9]+).*?```(?:\w*\n)?([\s\S]*?)```/is);
  if (fence) {
    const d = await gateEdit("write", "write", fence[1], tools.previewWrite(ctx, fence[1], fence[2].trim()), () => preEdit("write", fence[1]));
    if (d) return { done: false, note: d };
    return { done: false, note: await tools.withPathWriteLock(tools.safePath(ctx.cwd, fence[1]), () => tools.toolWrite(ctx, fence[1], fence[2].trim())) };
  }
  // ponytail: bare-fence recovery — models that answer with a raw fenced file
  // (no WRITE verb, no "file:" label). Only when the agent may write and a
  // plausible filename appears in the reply; upgrade path is native tool-calls.
  if (ctx.capabilities?.tools.has("write")) {
    // Recovery shapes, worst-first: (a) the entire reply is a fence whose first
    // line is the WRITE verb itself ("```python\nWRITE hello.py\n…"), and (b) a
    // bare unlabeled fence with a plausible filename in the prose.
    const fenceAll = content.trim().match(/(^|\n)(`{3,})[\w.-]*\n([\s\S]*?)\n?\2\s*$/);
    const inner = fenceAll?.[3]?.trim() ?? "";
    const innerWrite = inner.match(/^WRITE[ \t]+(\S+)\n([\s\S]*)$/i);
    if (fenceAll && innerWrite && innerWrite[2].trim()) {
      const d = await gateEdit("write", "write", innerWrite[1]!, tools.previewWrite(ctx, innerWrite[1]!, innerWrite[2]), () => preEdit("write", innerWrite[1]!));
      if (!d) {
        return { done: false, note: await tools.withPathWriteLock(tools.safePath(ctx.cwd, innerWrite[1]!), () => tools.toolWrite(ctx, innerWrite[1]!, innerWrite[2])) + `\nRA: wrote ${innerWrite[1]} (WRITE was nested inside the fence)` };
      }
    }
    const name = content.match(/\b([\w.-]+\.(?:py|js|ts|tsx|jsx|sh|md|json|html|css|go|rs|java|c|cpp|rb|toml|yaml|yml))\b/);
    if (fenceAll && name && inner.trim() && !innerWrite) {
      const d = await gateEdit("write", "write", name[1]!, tools.previewWrite(ctx, name[1]!, inner), () => preEdit("write", name[1]!));
      if (!d) {
        return { done: false, note: await tools.withPathWriteLock(tools.safePath(ctx.cwd, name[1]!), () => tools.toolWrite(ctx, name[1]!, inner)) + `\nRA: wrote ${name[1]} from an unlabeled fence — use WRITE <path> for tracked edits.` };
      }
    }
  }
  if (requestedVerb) return { done: false, note: `Error: malformed ${requestedVerb.toUpperCase()} call. Follow the exact tool format, including fences or edit markers.` };
  return { done: false, note: "" };
}

// ---- MCP runtime (module-cached; connects only when servers are configured) ----

export interface McpRuntime {
  tools: Array<McpTool & { server: string }>;
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
}

let mcpRuntime: McpRuntime | null = null;
let mcpRuntimeKey: string | null = null;

/** Connect configured MCP servers once and cache the tool list + caller. */
export async function getMcpRuntime(config: RaConfig, context: ToolContext = { cwd: process.cwd() }): Promise<McpRuntime> {
  // W1-m: unreadable config/context = no servers configured (the
  // call path still refuses by name), never a raw throw at startup.
  const cfg = config && typeof config === "object" && !Array.isArray(config) ? config : ({} as RaConfig);
  const ctx = context && typeof context === "object" && typeof context.cwd === "string" && context.cwd
    ? context : { cwd: process.cwd() } as ToolContext;
  const servers = (cfg.mcp && typeof cfg.mcp === "object" && !Array.isArray(cfg.mcp) ? cfg.mcp : {}) as Record<string, McpServerEntry>;
  // Hash-only runtime key: raw server config (env/headers/secrets) is never retained as a plaintext key.
  const key = mcpConfigFingerprint(servers, ctx);
  // Saved tool lists: session start serves the persisted list without
  // waiting on slow/dead servers (background + on-call refresh keep it
  // current); cachePath null (RA_MCP_TOOL_CACHE_PATH=off) = live load.
  const list = mcpRuntime && mcpRuntimeKey === key ? mcpRuntime.tools : Object.keys(servers).length ? await loadMcpTools(servers, ctx, { cachePath: mcpToolCachePath() }) : [];
  mcpRuntime = {
    tools: list,
    call: async (name, args) => {
      if (typeof name !== "string" || !name) throw new Error("unknown MCP server: (unreadable tool name)");
      const callArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
      const dot = name.indexOf(".");
      const server = dot === -1 ? name : name.slice(0, dot);
      const tool = dot === -1 ? "" : name.slice(dot + 1);
      const cfg = servers[server];
      if (!cfg) throw new Error(`unknown MCP server: ${server}`);
      assertTool(ctx.capabilities, "mcp");
      // Per-server allowlist (Cline autoApprove / Codex enabled_tools): a
      // denied tool errors exactly like any other permission denial.
      if (!toolAllowed(toolFilterOf(cfg), tool)) {
        throw new Error(`MCP tool '${tool}' on server '${server}' is not permitted by the server's tool allowlist`);
      }
      // Pooled connection (one shared started client per server+config,
      // reused across calls/sessions). Allow/deny + capability checks above
      // run on EVERY call, so pooling shares transport, never permissions.
      // context.signal is per-call only inside the pool — it cannot poison
      // the shared client. A failed call is never silently re-executed;
      // the next call reconnects (see McpConnectionPool in mcp.ts).
      const result = await callMcpPooled(server, cfg, tool, callArgs, ctx);
      // Reconnect-on-call refreshes the saved list (throttled, background):
      // swap this server's in-session tools when the fresh list lands.
      void refreshMcpToolsOnCall(server, cfg, ctx).then((fresh) => {
        if (!fresh) return;
        const filter = toolFilterOf(cfg);
        const kept = list.filter((t) => t.server !== server);
        list.length = 0;
        list.push(...kept, ...fresh.filter((t) => toolAllowed(filter, t.name)).map((t) => ({ ...t, server })));
      }).catch(() => {});
      return result;
    },
  };
  mcpRuntimeKey = key;
  return mcpRuntime;
}

// ---- Streaming + interruption plumbing ----

let activeStreamRenderer: ((token: string) => void) | null = null;

/** Install a token renderer (the TUI prints tokens as they arrive). */
export function setActiveStreamRenderer(fn: ((token: string) => void) | null): void {
  // W1-m: only a function (or explicit null) is stored — poison
  // would crash the token path mid-stream.
  activeStreamRenderer = typeof fn === "function" ? fn : null;
}

export function getActiveStreamRenderer(): ((token: string) => void) | null { return activeStreamRenderer; }

// ---- Live context state (for the /context TUI command) ----

export interface LiveContextState {
  model: string;
  windowTokens: number;
  budgetTokens: number;
  usedTokens: number;
  pressure: ContextPressure;
}

let liveContextState: LiveContextState | null = null;

/** Most recent agent-loop context telemetry, or null outside a run. */
export function getLiveContextState(): LiveContextState | null {
  return liveContextState;
}

/** Abort the in-flight model turn (Phase 1 wires this to Esc). */
export function abortActiveTurn(): boolean {
  return cancelRuns();
}

/**
 * P6.4 blank-reply guard bound: consecutive empty completions from
 * one route before the runner stops retrying it and fails over (or
 * stops by name). Below the bound a blank is a bounded transient
 * retry; at the bound it is a named provider-side failure class —
 * never blind-retry to the wall clock. PROVISIONAL (2026-12-07):
 * 3 consecutive blanks; a single healthy completion resets the
 * streak, and a fallback route starts a fresh streak.
 */
export const BLANK_REPLY_BOUND = 3;

/** Transient failures worth one automatic retry (timeouts, resets, 5xx). */
export function isTransientError(e: unknown): boolean {
  // Typed provider errors carry their own retryable verdict (P5.6) —
  // a typed 401 is never retried even if its body mentions "timeout".
  const kind = providerKindOf(e);
  if (kind === "blank-reply") return (e as { blankBoundExceeded?: boolean }).blankBoundExceeded !== true;
  // Quota/plan-limit exhaustion is not transient: never retry-storm
  // the route — chatWithFallback fails over / lane queues instead.
  if (kind === "rate-limit" && (e as { quota?: boolean }).quota === true) return false;
  if (kind) return kind === "rate-limit" || kind === "unreachable" || kind === "timeout" || kind === "server";
  const msg = e instanceof Error ? e.message : String(e);
  return (
    /timeout|empty response/i.test(msg) ||
    /econnreset|econnrefused|socket hang up/i.test(msg) ||
    /\b(?:50[0234])\b/.test(msg) ||
    /internal server error|service unavailable|bad gateway|gateway timeout/i.test(msg) ||
    /fetch failed/i.test(msg)
  );
}

// P7: process-cached capability registry (bench evidence changes between
// runs, not within one). Rebuilt lazily; tests may reset via the export.
let registryCache: CapabilityRegistry | null = null;
export function sharedCapabilityRegistry(): CapabilityRegistry {
  if (!registryCache) registryCache = buildCapabilityRegistry();
  return registryCache;
}
export function resetCapabilityRegistry(): void {
  registryCache = null;
}

/** Record measured spend into the P7 budget ledger (beside lane accounting). */
function recordSpend(
  model: string,
  client: { baseURL: string; kind: "cloud" | "local" },
  usage: { prompt_tokens?: number; completion_tokens?: number } | null,
  approxChars?: { in: number; out: number },
): void {
  const tokensIn = usage?.prompt_tokens ?? (approxChars ? estimateTokensFromChars(approxChars.in) : 0);
  const tokensOut = usage?.completion_tokens ?? (approxChars ? estimateTokensFromChars(approxChars.out) : 0);
  recordProviderSpend({ baseURL: client.baseURL, kind: client.kind, model, tokensIn, tokensOut });
}

/** Provider-named quota reset (epoch ms) for markExhausted, when future. */
function quotaResetUntil(e: unknown): number | undefined {
  const resetAt = (e as { resetAt?: string })?.resetAt;
  const ms = resetAt ? Date.parse(resetAt) : NaN;
  return Number.isFinite(ms) && ms > Date.now() ? ms : undefined;
}

/** One retry with backoff on transient errors; permanent errors pass through. */
/** W1-m retry ceiling PROVISIONAL: no caller needs more; an
 * unreadable/Infinity count must never become a retry storm. */
export const WITH_RETRY_MAX = 10;
export async function withRetry<T>(fn: () => Promise<T>, retries = 1, delayMs = 600, opts?: { onWait?: (ms: number) => void }): Promise<T> {
  if (typeof fn !== "function") throw new TypeError("withRetry: fn is unreadable (a function is required)");
  const tries = Number.isFinite(retries) ? Math.min(WITH_RETRY_MAX, Math.max(0, Math.floor(retries))) : 0;
  // Unreadable delay = the 600 ms default; oversized clamps to the
  // 120 s pacing ceiling instead of collapsing to a 1 ms timer.
  const delay = Number.isFinite(delayMs) && delayMs >= 0 ? Math.min(delayMs, 120_000) : 600;
  try {
    return await fn();
  } catch (e) {
    // P7: policy/budget denials are decisions, not transients — never retry.
    if (isPolicyDenial(e)) throw e;
    if (tries > 0 && isTransientError(e)) {
      // Rate-limit pacing hint (P5.6 lane policy): never retry sooner
      // than the provider's retry-after; capped so a far reset fails
      // over to the next lane instead of stalling the run.
      const rawHint = providerKindOf(e) === "rate-limit" ? (e as { retryAfterMs?: number }).retryAfterMs : undefined;
      const hint = Number.isFinite(rawHint) && (rawHint as number) >= 0 ? rawHint : undefined;
      const wait = hint != null ? Math.min(Math.max(delay, hint), 120_000) : delay;
      // P10.3: the retry stage is the backoff wait itself, measured.
      const waitStart = Date.now();
      await new Promise((r) => setTimeout(r, wait));
      try { if (typeof opts?.onWait === "function") opts.onWait(Date.now() - waitStart); } catch { /* observer never breaks retry */ }
      return withRetry(fn, tries - 1, delay * 2, opts);
    }
    throw e;
  }
}

// ---- Subagent tracking (display-only; set by the TUI, read by /tree) ----

let activeTracker: SubagentTree | null = null;

export function setActiveSubagentTracker(tree: SubagentTree | null): void {
  activeTracker = tree && typeof tree === "object" ? tree : null;
}

export function getActiveSubagentTracker(): SubagentTree | null {
  return activeTracker;
}

// ---- Context compaction (hidden `compaction` system agent) ----

/** Prompt-size ceiling before the middle of the conversation gets compacted. */
export const COMPACTION_THRESHOLD_CHARS = 60_000;

export interface CompactionPlan {
  keep: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  summarize: Array<{ role: "user" | "assistant"; content: string }>;
}

/**
 * Pure: pick which middle messages to compact once the prompt is too large.
 * Always keeps the system message, the original task exchange area start, and
 * the last exchange (tool result + reply). Returns null when under threshold.
 */
export function planCompaction(
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  thresholdChars = COMPACTION_THRESHOLD_CHARS,
): CompactionPlan | null {
  // W1-m: unreadable messages/threshold never compact (a NaN
  // threshold previously compacted under-threshold conversations).
  if (!Array.isArray(messages)) return null;
  if (messages.some((m) => !m || typeof m !== "object" || typeof m.content !== "string")) return null;
  const threshold = Number.isFinite(thresholdChars) && thresholdChars >= 0 ? thresholdChars : COMPACTION_THRESHOLD_CHARS;
  const total = messages.reduce((n, m) => n + m.content.length, 0);
  if (total <= threshold || messages.length < 5) return null;
  const keep = [messages[0], messages[messages.length - 2], messages[messages.length - 1]].filter(Boolean);
  const keepSet = new Set(keep);
  const summarize = messages.slice(1, -2).filter((m) => !keepSet.has(m));
  if (!summarize.length) return null;
  return { keep, summarize };
}

/** Best-effort: run the hidden compaction agent on the small lane. */
async function compactConversation(plan: CompactionPlan, config: RaConfig, usageTotals?: UsageTotals): Promise<string> {
  const env = loadEnv(ANUBIS_HOME);
  const { client, model } = await pickClientForModel(config.small_model ?? config.model, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
  // The summarizer is a small model with its own (small!) window — cap the
  // transcript to what IT can read, and reserve num_ctx so it actually can.
  const policy = contextPolicy(config);
  const smallId = config.small_model ?? config.model;
  const smallUsable = usableContext(modelMaxContext(smallId, config), smallId, modelKind(smallId, config), policy).windowTokens;
  const cap = Math.min(40_000, Math.floor(smallUsable * 0.6 * 4));
  const transcript = plan.summarize.map((m) => `${m.role}: ${m.content}`).join("\n\n").slice(0, cap);
  const res = await withRetry(() => client.nativeChatStream(model, [
    { role: "system", content: loadAgentPrompt("compaction") },
    { role: "user", content: `Summarize this agent conversation so work can continue with full fidelity:\n\n${transcript}` },
  ], { signal: reserveCall(), contextTokens: smallUsable }));
  recordChatUsage(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, { in: transcript.length, out: res.content.length });
  recordLaneFromChat(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, { in: transcript.length, out: res.content.length }, undefined, res.rateLimit);
  recordSpend(res.reportedModel ?? res.model, client, res.usage, { in: transcript.length, out: res.content.length });
  appendSideCallUsage(usageTotals, { model: res.reportedModel ?? res.model, usage: res.usage, promptChars: transcript.length, contentChars: res.content.length });
  recordDuty({ taskSummary: "compaction summarize", duty: "compress", model: res.model, reason: "L1 Anubis compress duty: small-model conversation summary" }, sharedRoutingJournal());
  return res.content;
}

/**
 * P6.4 compaction survival contract: the small lane writes only the
 * narrative sections (Intent/Decisions/Pending); files, errors, and
 * verbatim rules are computed deterministically from the span.
 */
async function compactConversationV2(
  plan: CompactionPlanV2,
  config: RaConfig,
  filesWritten: string[],
  usageTotals?: UsageTotals,
): Promise<{ text: string; schemaOk: boolean; verbatimRules: number }> {
  const env = loadEnv(ANUBIS_HOME);
  const { client, model } = await pickClientForModel(config.small_model ?? config.model, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
  const policy = contextPolicy(config);
  const smallId = config.small_model ?? config.model;
  const smallUsable = usableContext(modelMaxContext(smallId, config), smallId, modelKind(smallId, config), policy).windowTokens;
  const cap = Math.min(40_000, Math.floor(smallUsable * 0.6 * 4));
  const transcript = plan.summarize.map((m) => `${m.role}: ${m.content}`).join("\n\n").slice(0, cap);
  const res = await withRetry(() => client.nativeChatStream(model, [
    { role: "system", content: COMPACTION_NARRATIVE_PROMPT },
    { role: "user", content: `Conversation span to summarize:\n\n${transcript}` },
  ], { signal: reserveCall(), contextTokens: smallUsable }));
  recordChatUsage(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, { in: transcript.length, out: res.content.length });
  recordLaneFromChat(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, { in: transcript.length, out: res.content.length }, undefined, res.rateLimit);
  recordSpend(res.reportedModel ?? res.model, client, res.usage, { in: transcript.length, out: res.content.length });
  appendSideCallUsage(usageTotals, { model: res.reportedModel ?? res.model, usage: res.usage, promptChars: transcript.length, contentChars: res.content.length });
  recordDuty({ taskSummary: "compaction narrative (survival contract)", duty: "compress", model: res.model, reason: "L1 Anubis compress duty: small-model narrative sections; deterministic parts computed locally" }, sharedRoutingJournal());
  const assembled = assembleStructuredSummary(plan, res.content, filesWritten);
  return { text: assembled.text, schemaOk: assembled.schemaOk, verbatimRules: assembled.summary.verbatimRules.length };
}

let compactionSeq = 0;

/** Best-effort Board tree node for a compaction (observability only). */
function emitCompactionTreeEvent(event: CompactionEvent, parentNodeId?: string): void {
  const port = Number(process.env.RA_DAEMON_PORT ?? 8080);
  const body = {
    id: `compact-${Date.now().toString(36)}-${++compactionSeq}`,
    parentId: parentNodeId,
    role: "compaction",
    task: `compacted ${event.summarized} messages · kept ${event.keptVerbatim} verbatim`,
    status: "done",
    kind: "compaction",
    result: `re-injected: ${event.reinjected.join(", ") || "none"} · rules carried: ${event.verbatimRules} · schema ${event.schemaOk ? "ok" : "missed (raw under Intent)"} · threshold ${event.thresholdTokens} tok`.slice(0, 500),
  };
  // Shared deadline-bounded poster (tree-event.ts): no daemon or a
  // wedged daemon is not an error; the run record carries the event.
  void postTreeEvent(port, body);
}

export interface RunTaskAgentOptions {
  maxSteps?: number;
  /** P7 M4: experience store override (tests / alternate store paths). */
  experienceStore?: ExperienceStore;
  /** P7 M3: mentor transport override (tests inject a labelled mock). */
  mentorTransport?: MentorTransport;
  /** P7 M5: tribunal model-review transport override (tests inject a labelled mock). */
  tribunalTransport?: ModelReviewTransport;
  /**
   * P4.10 bench: force this harness profile id (or "generic") for the whole
   * run, including across provider fallbacks. Constant-scaffold comparisons
   * vary ONLY the profile, so a fallback must not silently swap harnesses.
   */
  harnessProfileId?: string;
  /**
   * P6.1 bench: pin the wire model for the whole run — no fallback
   * chain, no context-escalation model swap, no budget downshift.
   * A bench cell measures ONE model under one profile; a mid-cell
   * model swap would confound the cell, so provider failures fail
   * the cell honestly instead.
   */
  pinModel?: boolean;
  /** P6.4: task-fit subset role (Legion subagent role); defaults to the agent role mapping. */
  toolRole?: string;
  /**
   * Wave 3c (F4): step-limit exhaustion degrades to the last model output
   * with `status: "partial"` instead of throwing. Advisory callers (pipeline
   * planner/review stages) set this — a wandering weak model on a tiny step
   * budget then downgrades the stage, never aborts the whole run.
   */
  softStepLimit?: boolean;
  /**
   * P5.4: streaming run events (step.tool / step.edit) for
   * `ra run --format ndjson`. The pipeline runner stamps runId/stage
   * and forwards to the NDJSON sink; absent = no events (default).
   */
  onEvent?: (event: AgentRunEvent) => void;
  /** P8 W1-B5: explicit model for this run (harness re-resolved; routing pinned). */
  modelOverride?: string;
  /** P8 W1-B5: user reasoning-effort override (low/standard/high). */
  effort?: import("./harness/wiring.ts").UserEffort;
  /** W1-M4: images attached to the task turn (@img.png mentions) — ride
   *  the first user message to the provider; never persisted to history.
   *  Subagent spawns inherit them (PROVISIONAL inherit-all, caps already
   *  bounded at attach time) so a delegated task referencing the image
   *  is not blind; the child task text names the inheritance. */
  images?: import("../../anubis/src/ollama.ts").ChatImage[];
  /** P8 W1-B1: approval broker for ask prompts + edit review. */
  approvals?: ApprovalBroker;
  /** P8 W1-B1: permission mode when no broker is supplied. */
  permissionMode?: PermissionMode;
  /** P8 W1-B3: pre-apply edit review for this run. */
  editReview?: "review" | "auto";
  /** P8 W1-B4: tool whitelist (--allowedTools); intersected with role capabilities. */
  allowedTools?: string[];
  /** P8 W1-B4: hard USD cap for this run; breach throws BudgetError (exit 5). */
  maxBudgetUsd?: number;
  /** P8 W1-M9: structured question surface. */
  questionSurface?: (question: string, options: string[]) => Promise<string | null>;
  /** P8 W1-M8: steer inbox poll for this run. */
  steerPoll?: () => SteerPollResult;
  /** P6.4 bench seam: caller-owned repair counters (attempted/failed
   * tool calls), accumulated across the run incl. failure paths. */
  repairTotals?: { attempts: number; failures: number };
  /** P10.3 bench seam: caller-owned stage timer (generation/ttft/
   * tool/retry/verification), accumulated across continuations and
   * readable even when the run throws. Absent = internal timer,
   * snapshot attached to the result. */
  stageTimings?: StageTimer;
  /**
   * P11.3 compaction-policy ablation variable, enforced live.
   * Absent / "auto-threshold" = summary compaction at the profile
   * threshold (default, unchanged). "none" = no compaction at either
   * trigger site; the critical-pressure checkpoint still guards
   * against silent overflow. "prune" = prune old tool outputs at the
   * same triggers instead of summary-compacting (no summary
   * fallback). Unknown values are refused by name before the run
   * starts — never coerced to a valid arm.
   */
  compactionPolicy?: CompactionPolicyKind;
  /**
   * P11.3 reasoning-in-history ablation variable, enforced live.
   * Absent = current behaviour, run record unchanged. "keep" =
   * explicit current behaviour (inline reasoning tags stay in the
   * assistant history copy; Anthropic thinking blocks re-emitted).
   * "strip" = inline reasoning blocks removed from the history copy
   * (seeded + each turn; the live completion is untouched) and
   * Anthropic thinking blocks neither re-emitted nor stored.
   * Unknown values are refused by name before the run starts.
   */
  reasoningInHistory?: ReasoningInHistory;
  /**
   * P11.3 tool-set ablation variable, enforced live. Absent =
   * current behaviour, run record unchanged. A preset INTERSECTS
   * with the run's tools (frontmatter whitelist, --allowedTools,
   * role/config permissions, parent capabilities, read-only mode) —
   * it only ever narrows: hint, MCP gating, and execution refusal
   * all follow the intersected capability set, so e.g. a bash-only
   * run is offered only BASH/DONE and a typed READ/EDIT call is
   * refused, not executed. "generic" is the bench generic set and
   * narrows a normal run (no task/mcp/web verbs). Unknown values
   * are refused by name before the run starts.
   */
  toolSet?: ToolSetPreset;
  /**
   * P11.3 prompt ablation variable, enforced live. Absent =
   * current behaviour, run record unchanged. Set = replaces ONLY
   * the role-prompt head of the system text; access-mode,
   * language directive, project memory, project files, and the
   * tool hint stay pinned. Non-empty string, at most 8000 chars
   * (planner cap); hostile values refused by name before the run
   * starts, raw text never echoed or stamped (hash+chars only).
   */
  systemInstruction?: string;
  /**
   * P11.3 profile-field ablation variables, enforced live. Absent =
   * the resolved registry/arm profile runs as-is, run record
   * unchanged. Set = the seven ablatable profile fields
   * (toolCall.format, editFormat, reasoning,
   * toolOutput.headTailChars, retry.selfReview, retry.maxAttempts,
   * compaction.thresholdFrac) override the resolved profile for
   * the whole run — hint, edit refusal, effort, shaping,
   * self-review, retry bounds, and compaction threshold all read
   * the effective profile; re-applied on provider fallback and
   * inherited by continuations/escalation/subagent spawns.
   * Hostile values refused by name before the run starts.
   */
  profileOverrides?: ProfileOverrides;
  /**
   * P11.3 stationarity ablation variable, enforced live. Absent =
   * current behaviour, run record unchanged (tracker default bound
   * 8, interventions only under a configured intelligence block).
   * Integer 2..256 = stall after that many consecutive identical
   * tool signatures; opting in arms a LOCAL watchdog nudge when
   * intelligence is unconfigured (no memory/mentor escalation, no
   * extra model call), and the existing intervention path at this
   * bound when configured. "off" = stationarity trigger disabled,
   * other stall triggers unchanged. Hostile values refused by
   * name before the run starts.
   */
  stationarity?: StationarityBound;
  /** ROADMAP 506: this run was launched from a shared surface
   *  (Board remote, chat bridge). It executes under the surface's
   *  service identity, personal-secret env is dropped by name
   *  before the run loads it, and every steering input must be
   *  attributed to a named human in the run record. Absent = local
   *  run, unchanged. */
  sharedSurface?: SharedSurfaceRunOptions;
  /** ROADMAP 632 persistent-mode long-horizon: opt-in caps
   *  (wall/tokens/cost, enforced by name per turn + between
   *  continuations), checkpoint file written after every segment
   *  (atomic; survives process death), and resume from an agent
   *  checkpoint (prior totals/elapsed reconciled into the caps;
   *  explicit caps override checkpoint caps per-field). Absent =
   *  unchanged behaviour and record. Subagent spawns inherit the
   *  REMAINING caps (wall/tokens/cost left after parent spend), never
   *  the checkpoint file. */
  longHorizon?: { caps?: LongHorizonCaps; checkpointPath?: string; resumeCheckpoint?: string };
}

/** ROADMAP 632 internal long-horizon state threaded through segments. */
interface LongHorizonState {
  caps: LongHorizonCaps;
  checkpointPath?: string;
  resumedFrom?: string;
  objective: string;
  prior: LongHorizonTotals;
  continuationsBase: number;
  startedAt: number;
}
const lhElapsed = (lh: LongHorizonState) => lh.prior.elapsedMs + (Date.now() - lh.startedAt);
const lhTotals = (lh: LongHorizonState, u: { tokensIn: number; tokensOut: number; costUsd: number }): LongHorizonTotals =>
  ({ tokensIn: u.tokensIn, tokensOut: u.tokensOut, costUsd: u.costUsd, elapsedMs: lhElapsed(lh) });

/**
 * W1-m run/orchestrator entry bound (PROVISIONAL deny/default): every
 * argument the run core dereferences must be readable and shaped, or
 * the run is refused by name before any model call or tool execution.
 * Hostile shapes previously raw-threw (null config/ctx/env/opts,
 * numeric cwd, throwing getters), reached the provider (null role
 * coerced to "null" past the role regex; null/numeric task; string
 * env/opts), or silently disarmed a guard (string allowedTools
 * substring-matched the whitelist; NaN/string maxBudgetUsd disabled
 * the budget cap; Infinity maxSteps unbounded the step loop; bogus
 * permissionMode fell back to "ask" instead of the intended
 * read-only; string steerPoll/onEvent crashed mid-run after spend).
 * Returns the unreadable part's name, or null when the run may
 * proceed. Ablation fields keep their own named resolvers below.
 * Normal internal callers pass shaped values and are unaffected.
 */
function runEntryUnreadable(
  role: unknown, task: unknown, config: unknown, ctx: unknown,
  env: unknown, maxStepsOrOpts: unknown,
): string | null {
  const rec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const get = (v: Record<string, unknown>, k: string): unknown => {
    try { return v[k]; } catch { return DISPATCH_THROW; }
  };
  const scan = (v: Record<string, unknown>): boolean =>
    Object.getOwnPropertyNames(v).every((k) => get(v, k) !== DISPATCH_THROW);
  try {
    if (typeof role !== "string") return "agent role";
    if (typeof task !== "string") return "task";
    if (!rec(config) || !scan(config)) return "config";
    if (!rec(ctx) || !scan(ctx)) return "tool context";
    const cwd = get(ctx, "cwd");
    if (typeof cwd !== "string" || !cwd) return "tool context (missing project directory)";
    const signal = get(ctx, "signal");
    if (signal != null && (!rec(signal) || typeof get(signal, "throwIfAborted") !== "function")) return "tool context signal";
    const caps = get(ctx, "capabilities");
    if (caps != null && (!rec(caps) || !(get(caps, "tools") instanceof Set))) return "tool context capabilities";
    const history = get(ctx, "history");
    if (history !== undefined && (!Array.isArray(history)
      || history.some((h) => !rec(h) || typeof get(h, "role") !== "string" || typeof get(h, "content") !== "string"))) {
      return "tool context history";
    }
    const filesWritten = get(ctx, "filesWritten");
    if (filesWritten !== undefined && !Array.isArray(filesWritten)) return "tool context filesWritten";
    const mutations = get(ctx, "mutations");
    if (mutations !== undefined && !rec(mutations)) return "tool context mutations";
    if (!rec(env) || !scan(env)) return "environment";
    for (const k of Object.getOwnPropertyNames(env)) {
      if (typeof get(env, k) !== "string") return "environment";
    }
    if (typeof maxStepsOrOpts === "number") {
      if (!Number.isFinite(maxStepsOrOpts) || maxStepsOrOpts <= 0) return "max steps";
      return null;
    }
    if (!rec(maxStepsOrOpts) || !scan(maxStepsOrOpts)) return "run options";
    return runOptsUnreadable(maxStepsOrOpts);
  } catch {
    return "run arguments";
  }
}

/** Shape-check the RunTaskAgentOptions fields the core dereferences. */
function runOptsUnreadable(opts: Record<string, unknown>): string | null {
  const rec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const get = (v: Record<string, unknown>, k: string): unknown => {
    try { return v[k]; } catch { return DISPATCH_THROW; }
  };
  try {
    const maxSteps = get(opts, "maxSteps");
    if (maxSteps !== undefined
      && (typeof maxSteps !== "number" || !Number.isFinite(maxSteps) || maxSteps <= 0)) return "max steps";
    const maxBudgetUsd = get(opts, "maxBudgetUsd");
    if (maxBudgetUsd !== undefined
      && (typeof maxBudgetUsd !== "number" || !Number.isFinite(maxBudgetUsd))) return "budget cap";
    const allowedTools = get(opts, "allowedTools");
    if (allowedTools !== undefined
      && (!Array.isArray(allowedTools) || allowedTools.some((t) => typeof t !== "string"))) return "allowed tools";
    const images = get(opts, "images");
    if (images !== undefined && (!Array.isArray(images)
      || images.some((im) => !rec(im) || typeof get(im, "mime") !== "string" || typeof get(im, "dataBase64") !== "string"))) {
      return "task images";
    }
    for (const k of ["onEvent", "questionSurface", "steerPoll", "mentorTransport", "tribunalTransport"]) {
      const v = get(opts, k);
      if (v !== undefined && typeof v !== "function") return `run option ${k}`;
    }
    for (const k of ["harnessProfileId", "toolRole", "modelOverride"]) {
      const v = get(opts, k);
      if (v !== undefined && typeof v !== "string") return `run option ${k}`;
    }
    for (const k of ["pinModel", "softStepLimit"]) {
      const v = get(opts, k);
      if (v !== undefined && typeof v !== "boolean") return `run option ${k}`;
    }
    const permissionMode = get(opts, "permissionMode");
    if (permissionMode !== undefined
      && !["ask", "auto", "read-only", "plan"].includes(permissionMode as string)) return "permission mode";
    const editReview = get(opts, "editReview");
    if (editReview !== undefined && editReview !== "review" && editReview !== "auto") return "edit review mode";
    const effort = get(opts, "effort");
    if (effort !== undefined && !["low", "standard", "high"].includes(effort as string)) return "effort";
    const repairTotals = get(opts, "repairTotals");
    if (repairTotals !== undefined && (!rec(repairTotals)
      || typeof get(repairTotals, "attempts") !== "number"
      || typeof get(repairTotals, "failures") !== "number")) return "repair totals";
    const stageTimings = get(opts, "stageTimings");
    if (stageTimings !== undefined && (!rec(stageTimings)
      || typeof get(stageTimings, "time") !== "function"
      || typeof get(stageTimings, "add") !== "function")) return "stage timings";
    const experienceStore = get(opts, "experienceStore");
    if (experienceStore !== undefined && !rec(experienceStore)) return "experience store";
    const approvals = get(opts, "approvals");
    if (approvals !== undefined && (!rec(approvals)
      || typeof get(approvals, "ask") !== "function"
      || typeof get(approvals, "mode") !== "string")) return "approval broker";
    const longHorizon = get(opts, "longHorizon");
    if (longHorizon !== undefined) {
      if (!rec(longHorizon)) return "long-horizon options";
      const lhCaps = get(longHorizon, "caps");
      if (lhCaps !== undefined && !rec(lhCaps)) return "long-horizon caps";
      for (const k of ["checkpointPath", "resumeCheckpoint"]) {
        const v = get(longHorizon, k);
        if (v !== undefined && typeof v !== "string") return "long-horizon checkpoint";
      }
    }
    const sharedSurface = get(opts, "sharedSurface");
    if (sharedSurface !== undefined && !rec(sharedSurface)) return "shared-surface options";
    return null;
  } catch {
    return "run options";
  }
}

export async function runTaskAgent(
  role: string, task: string, config: RaConfig, ctx: ToolContext,
  env: Record<string, string>, maxStepsOrOpts: number | RunTaskAgentOptions = 16,
): Promise<TaskResult> {
  const unreadable = runEntryUnreadable(role, task, config, ctx, env, maxStepsOrOpts);
  if (unreadable) {
    throw new Error(`unreadable ${unreadable}; run refused before any model call or tool execution`);
  }
  if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(role)) throw new Error(`Invalid agent role: ${role}`);
  const opts = typeof maxStepsOrOpts === "number" ? { maxSteps: maxStepsOrOpts } : maxStepsOrOpts;
  // P11.3: refuse a hostile/mistyped compaction policy by name before
  // any model call — a coerced arm would mislabel the run record.
  resolveCompactionPolicy(opts.compactionPolicy);
  resolveReasoningInHistory(opts.reasoningInHistory);
  resolveToolSet(opts.toolSet);
  resolveSystemInstruction(opts.systemInstruction);
  resolveProfileOverrides(opts.profileOverrides);
  resolveStationarity(opts.stationarity);
  const maxSteps = opts.maxSteps ?? 16;
  // ROADMAP 632: resolve long-horizon caps/checkpoint/resume before
  // any model call; hostile caps and mismatched/done/breached
  // checkpoints are refused by name, never silently restarted.
  let lh: LongHorizonState | undefined;
  let effectiveTask = task;
  if (opts.longHorizon) {
    const explicit = resolveCaps(opts.longHorizon.caps);
    let caps = explicit;
    let prior: LongHorizonTotals = { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 };
    let continuationsBase = 0;
    let objective = task;
    if (opts.longHorizon.resumeCheckpoint) {
      const cp = readCheckpoint(opts.longHorizon.resumeCheckpoint);
      if (cp.kind !== "agent") throw new Error(`Long-horizon resume refused: checkpoint '${opts.longHorizon.resumeCheckpoint}' is a ${cp.kind} checkpoint, not an agent checkpoint. Next: resume it with the pipeline runner, or point at an agent checkpoint.`);
      if (cp.role !== role) throw new Error(`Long-horizon resume refused: checkpoint role '${cp.role}' does not match run role '${role}'.`);
      if (task.trim() && task.trim() !== cp.objective.trim()) throw new Error(`Long-horizon resume refused: task does not match checkpoint objective (checkpoint: '${cp.objective.slice(0, 120)}'). Next: pass the original task, or start a fresh checkpoint.`);
      if (cp.status === "done") throw new Error(`Long-horizon resume refused: checkpoint '${opts.longHorizon.resumeCheckpoint}' is already done. Next: start a fresh run.`);
      caps = { ...cp.caps, ...explicit };
      prior = cp.totals;
      continuationsBase = cp.continuations;
      objective = cp.objective;
      const breach = checkCaps(caps, prior);
      if (breach) throw new BudgetError(`Long-horizon resume refused: checkpoint totals already breach the caps — ${breach.message}`);
      effectiveTask = cp.handoff
        ? buildContinuationTask(cp.objective, cp.handoff, cp.continuations + 1, cp.continuations + 1)
        : cp.objective;
    }
    lh = {
      caps,
      checkpointPath: opts.longHorizon.checkpointPath ?? opts.longHorizon.resumeCheckpoint,
      resumedFrom: opts.longHorizon.resumeCheckpoint,
      objective, prior, continuationsBase, startedAt: Date.now(),
    };
  }
  // ROADMAP 506: shared-surface runs load no personal-secret env
  // and stamp the service identity + per-human steering
  // attribution on the run record. The wrapper below is the only
  // steering door, so attribution cannot be skipped or rewritten:
  // an unnamed/reserved steerer on a shared surface is refused by
  // name before the note reaches the conversation.
  let sharedStamp: SharedRunStamp | undefined;
  let runEnv = env;
  let runOpts = opts;
  if (opts.sharedSurface) {
    const begun = beginSharedSurfaceRun(opts.sharedSurface, env);
    sharedStamp = begun.stamp;
    runEnv = begun.env;
    const innerPoll = opts.steerPoll;
    runOpts = {
      ...opts,
      steerPoll: () => {
        const notes = innerPoll ? innerPoll() : [];
        return notes.map((note) => {
          const from = typeof note === "string" ? "user" : note.from;
          const ts = typeof note === "string" ? Date.now() : note.ts;
          sharedStamp = attributeSteering(sharedStamp!, from, ts);
          return typeof note === "string" ? note : { ...note, from: normalizeSteerer(from, { requireHuman: true }) };
        });
      },
    };
  }
  const result = await withAgentRun({ limits: config.agent_limits, tree: activeTracker, renderer: activeStreamRenderer, signal: ctx.signal }, () =>
    withAgentScope(role, effectiveTask, () => runAdaptive(role, effectiveTask, config, ctx, runEnv, maxSteps, runOpts, lh)));
  return sharedStamp ? { ...result, sharedSurface: sharedStamp } : result;
}

/**
 * Adaptive run manager (ra.78): a run that ends "resumable" (context low,
 * overflow, or pressured step-limit) is continued by a fresh, SHORTER run
 * seeded with the handoff packet — the original objective restated verbatim.
 * After `context.resume_limit` continuations the task escalates once to a
 * bigger-window model with the reason recorded, or returns partial honestly.
 * Kill switch: RA_NO_ADAPTIVE=1 restores the old single-run behavior.
 */
async function runAdaptive(
  role: string, task: string, config: RaConfig, ctx: ToolContext,
  env: Record<string, string>, maxSteps: number, runOpts: RunTaskAgentOptions = {},
  lh?: LongHorizonState,
): Promise<TaskResult> {
  const policy = contextPolicy(config);
  const objective = lh?.objective ?? task;
  const adaptive = policy.adaptive && process.env.RA_NO_ADAPTIVE !== "1";
  // P5.4: token/cost totals accumulate across continuations so the
  // NDJSON step.done for the stage reports the whole stage's spend.
  // ROADMAP 632: resumed runs seed prior totals so caps reconcile
  // across process death — a resume never resets the meter.
  const usageTotals = { tokensIn: lh?.prior.tokensIn ?? 0, tokensOut: lh?.prior.tokensOut ?? 0, costUsd: lh?.prior.costUsd ?? 0, estimated: false };
  // P6.4: repair counters accumulate across continuations like usage.
  // Bench seam: a caller-owned totals object accumulates even when the
  // run throws mid-cell (dead cells still attempted tool calls).
  const repairTotals = runOpts.repairTotals ?? { attempts: 0, failures: 0 };
  const stageTimer = runOpts.stageTimings ?? new StageTimer();
  const lhRecord = (): LongHorizonRecord | undefined => lh ? {
    caps: lh.caps, totals: lhTotals(lh, usageTotals),
    ...(lh.checkpointPath ? { checkpointPath: lh.checkpointPath } : {}),
    ...(lh.resumedFrom ? { resumedFrom: lh.resumedFrom } : {}),
    ...(() => { const b = checkCaps(lh.caps, lhTotals(lh, usageTotals)); return b ? { breach: { kind: b.kind, cap: b.cap, actual: b.actual } } : {}; })(),
  } : undefined;
  const attachUsage = (r: TaskResult): TaskResult => ({ ...r, tokensIn: usageTotals.tokensIn, tokensOut: usageTotals.tokensOut, costUsd: usageTotals.costUsd, tokensEstimated: usageTotals.estimated, toolCallAttempts: repairTotals.attempts, toolCallFailures: repairTotals.failures, ...(stageTimer.measured ? { stageTimings: stageTimer.snapshot() } : {}), ...(lh ? { longHorizon: lhRecord() } : {}) });
  // ROADMAP 632: checkpoint after every segment (and on cap breach)
  // so process death loses at most the in-flight segment.
  let lhContinuations = lh?.continuationsBase ?? 0;
  const writeLhCheckpoint = (status: "resumable" | "done" | "partial" | "cap-breach", handoff: string) => {
    if (!lh?.checkpointPath) return;
    writeCheckpoint(lh.checkpointPath, agentCheckpoint({
      role, objective, handoff, caps: lh.caps, totals: lhTotals(lh, usageTotals),
      continuations: lhContinuations, status,
    }));
  };
  const runSegment = async (fn: () => Promise<TaskResult>): Promise<TaskResult> => {
    try {
      const r = await fn();
      writeLhCheckpoint(r.status === "resumable" ? "resumable" : r.status === "partial" ? "partial" : "done", r.handoff ?? "");
      return r;
    } catch (e) {
      if (lh && e instanceof BudgetError && checkCaps(lh.caps, lhTotals(lh, usageTotals))) {
        writeLhCheckpoint("cap-breach", "");
      }
      throw e;
    }
  };
  const stats: ContextStats = { windowTokens: 0, usedTokens: 0, source: "", resumes: 0, compactions: 0, escalations: 0,
    // P11.3: name the opt-in arm on the run record; absent = default
    // auto-threshold, record byte-identical to before.
    ...(runOpts.compactionPolicy && runOpts.compactionPolicy !== "auto-threshold"
      ? { compactionPolicy: runOpts.compactionPolicy }
      : {}),
    // P11.3: same opt-in stamping for reasoning-in-history (both arms
    // stamp when opted in; absent = record unchanged).
    ...(runOpts.reasoningInHistory ? { reasoningInHistory: runOpts.reasoningInHistory } : {}),
    // P11.3: same opt-in stamping for the tool-set preset.
    ...(runOpts.toolSet ? { toolSet: runOpts.toolSet } : {}),
    // P11.3: prompt opt-in stamps hash+chars only, never raw text.
    ...(runOpts.systemInstruction ? { systemInstruction: systemInstructionFingerprint(runOpts.systemInstruction) } : {}),
    // P11.3: profile-field opt-in stamps the overrides in force.
    ...(runOpts.profileOverrides ? { profileOverrides: runOpts.profileOverrides } : {}),
    // P11.3: stationarity opt-in stamps the bound in force.
    ...(runOpts.stationarity !== undefined ? { stationarity: runOpts.stationarity } : {}) };
  const attachStats = (r: TaskResult): TaskResult => attachUsage({ ...r, context: { ...stats } });
  // P6.4: stats ride both paths — legacy compaction events must land
  // in the run record too, never vanish with the non-adaptive branch.
  if (!adaptive) return attachStats(await runSegment(() => executeTaskAgent(role, task, config, ctx, env, maxSteps, { ...runOpts, continuation: 0, objective, stats, usageTotals, repairTotals, stageTimings: stageTimer, longHorizonState: lh })));
  let result = await runSegment(() => executeTaskAgent(role, task, config, ctx, env, maxSteps, { ...runOpts, continuation: 0, objective, stats, usageTotals, repairTotals, stageTimings: stageTimer, longHorizonState: lh }));
  let resumes = 0;
  while (result.status === "resumable" && resumes < policy.resumeLimit) {
    resumes++;
    stats.resumes = resumes;
    const contTask = buildContinuationTask(objective, result.handoff ?? "", resumes, policy.resumeLimit);
    lhContinuations = (lh?.continuationsBase ?? 0) + resumes;
    result = await runSegment(() => executeTaskAgent(role, contTask, config, ctx, env, resumeStepBudget(maxSteps, resumes), { continuation: resumes, objective, longHorizonState: lh, stats, harnessProfileId: runOpts.harnessProfileId, pinModel: runOpts.pinModel, toolRole: runOpts.toolRole, onEvent: runOpts.onEvent, usageTotals, repairTotals, stageTimings: stageTimer, experienceStore: runOpts.experienceStore, mentorTransport: runOpts.mentorTransport, tribunalTransport: runOpts.tribunalTransport, effort: runOpts.effort, approvals: runOpts.approvals, permissionMode: runOpts.permissionMode, editReview: runOpts.editReview, allowedTools: runOpts.allowedTools, maxBudgetUsd: runOpts.maxBudgetUsd, questionSurface: runOpts.questionSurface, steerPoll: runOpts.steerPoll, modelOverride: runOpts.modelOverride, compactionPolicy: runOpts.compactionPolicy, reasoningInHistory: runOpts.reasoningInHistory, toolSet: runOpts.toolSet, systemInstruction: runOpts.systemInstruction, profileOverrides: runOpts.profileOverrides, stationarity: runOpts.stationarity, images: runOpts.images }));
  }
  if (result.status === "resumable" && !runOpts.pinModel) {
    // Context exhausted even after continuations: escalate once to a model
    // with a larger usable window (reason recorded — the design pack's
    // "required context exceeds the practical local-server budget" trigger),
    // or return the partial result honestly when nothing bigger is reachable.
    const tier = classifyTier(task, role === "ptah" ? "code" : role === "thoth" ? "plan" : undefined);
    const currentWindow = stats.windowTokens || modelMaxContext(result.model, config).windowTokens;
    const esc = await pickContextEscalation(jobForRole(role, tier), config, env, result.model, currentWindow);
    if (esc) {
      stats.escalations++;
      const reason = `context exhausted after ${resumes} continuation${resumes === 1 ? "" : "s"}`;
      emitGlobalHook("model.fallback", { from: result.model, to: esc, reason });
      const escTask = buildContinuationTask(objective, result.handoff ?? "", resumes, policy.resumeLimit);
      const escalated = await runSegment(() => executeTaskAgent(role, escTask, config, ctx, env, maxSteps, { continuation: resumes + 1, objective, longHorizonState: lh, modelOverride: esc, stats, harnessProfileId: runOpts.harnessProfileId, toolRole: runOpts.toolRole, onEvent: runOpts.onEvent, usageTotals, repairTotals, stageTimings: stageTimer, experienceStore: runOpts.experienceStore, mentorTransport: runOpts.mentorTransport, tribunalTransport: runOpts.tribunalTransport, effort: runOpts.effort, approvals: runOpts.approvals, permissionMode: runOpts.permissionMode, editReview: runOpts.editReview, allowedTools: runOpts.allowedTools, maxBudgetUsd: runOpts.maxBudgetUsd, questionSurface: runOpts.questionSurface, steerPoll: runOpts.steerPoll, compactionPolicy: runOpts.compactionPolicy, reasoningInHistory: runOpts.reasoningInHistory, toolSet: runOpts.toolSet, systemInstruction: runOpts.systemInstruction, profileOverrides: runOpts.profileOverrides, stationarity: runOpts.stationarity, images: runOpts.images }));
      return attachStats({ ...escalated, escalations: [...(result.escalations ?? []), { from: result.model, to: esc, reason }] });
    }
    return attachStats({
      ...result,
      status: "partial",
      output: `${result.output}\n\n[RA: context exhausted after ${resumes} continuation${resumes === 1 ? "" : "s"} — partial result. Handoff saved: ${result.handoffPath ?? "not saved"}]`,
    });
  }
  if (result.status === "resumable" && runOpts.pinModel) {
    // Pinned bench run: no escalation swap — partial, honestly.
    return attachStats({
      ...result,
      status: "partial",
      output: `${result.output}\n\n[RA: context exhausted after ${resumes} continuation${resumes === 1 ? "" : "s"} — partial result (model pinned, no escalation). Handoff saved: ${result.handoffPath ?? "not saved"}]`,
    });
  }
  return attachStats(result);
}

async function executeTaskAgent(
  role: string, task: string, config: RaConfig, ctx: ToolContext,
  env: Record<string, string>, maxSteps: number,
  opts: { continuation?: number; modelOverride?: string; objective?: string; stats?: ContextStats; softStepLimit?: boolean; harnessProfileId?: string; pinModel?: boolean; toolRole?: string; onEvent?: (event: AgentRunEvent) => void; usageTotals?: { tokensIn: number; tokensOut: number; costUsd: number; estimated: boolean }; repairTotals?: { attempts: number; failures: number }; stageTimings?: StageTimer; experienceStore?: ExperienceStore; mentorTransport?: MentorTransport; tribunalTransport?: ModelReviewTransport; effort?: import("./harness/wiring.ts").UserEffort; approvals?: ApprovalBroker; permissionMode?: PermissionMode; editReview?: "review" | "auto"; allowedTools?: string[]; maxBudgetUsd?: number; questionSurface?: (question: string, options: string[]) => Promise<string | null>; steerPoll?: () => SteerPollResult; compactionPolicy?: CompactionPolicyKind; reasoningInHistory?: ReasoningInHistory; toolSet?: ToolSetPreset; systemInstruction?: string; profileOverrides?: ProfileOverrides; stationarity?: StationarityBound; longHorizonState?: LongHorizonState; images?: import("../../anubis/src/ollama.ts").ChatImage[] } = {},
): Promise<TaskResult> {
  // readFingerprints reset per run: optimistic-concurrency baselines are
  // per agent session, so a subagent never inherits (and silently
  // refreshes) its parent's read baseline.
  ctx = { ...ctx, filesWritten: ctx.filesWritten ?? [], mutations: ctx.mutations ?? { count: 0 }, toolOutputs: ctx.toolOutputs ?? new ToolOutputStore(), signal: runSignal(), readFingerprints: undefined };
  const initialWrites = ctx.mutations!.count;
  // Continuation runs inherit edits from earlier runs — the no-edits guard
  // only applies when nothing has been written for this task yet.
  let needsEdit = (opts.continuation ?? 0) === 0 && role === "ptah" && (canRunTool(config, "write") || canRunTool(config, "edit")) && /\b(create|write|update|fix|implement|build|change)\b/i.test(task) && !/no (?:tools|files)/i.test(task);
  let completionRepairs = 0;
  const assignment = resolveRoleModel(role, config);
  // Tier routing: ptah classifies the task's own tier (code work → BIG);
  // thoth is the planner so "plan" classifies as meta-tier (small/LAN) —
  // planning is small-model work and keeps the local-first lane honest.
  const tier = classifyTier(task, role === "ptah" ? "code" : role === "thoth" ? "plan" : undefined);
  const tierModels = (config as RaConfig & { tier_models?: Record<string, string> }).tier_models;
  // Hybrid routing (ra.76): the mode adjusts the tier decision before
  // airgap/frontmatter overrides — an agent that pins its model always wins.
      let configured = applyRoutingMode((tierModels ? tierModel(tier, tierModels) : undefined) ?? assignment.model, tier, config);
      // A tier entry that is missing must NEVER fall to a hardcoded model id —
      // it resolves to the configured small/BIG lane for that tier's kind.
      if (tierModels && !tierModels[tier]) {
        configured = tier === "code" || tier === "heavy"
          ? config.model ?? configured
          : config.small_model ?? configured;
      }
  const substitutions: ModelSubstitutionEvent[] = [];
  const substitute = (to: string, reason: string): void => {
    if (to && to !== configured) substitutions.push({ from: configured, to, reason });
    configured = to;
  };
  const airgap = isAirgapped(config, env);
  if (airgap) substitute(localizeModel(configured, config.small_model ?? "ollama-lan/qwen3.8:latest"), "airgap-localize");
  const meta = loadAgentMeta(role, ctx.cwd);
  // Frontmatter model override takes precedence over config/tier assignment —
  // must be applied BEFORE the client is picked, or it never takes effect.
  if (meta.model) substitute(meta.model, "agent-frontmatter-pin");
  // Provider Mosaic (ra.77): benchmark-driven capability routing. Picks the
  // best-profiled model for this agent's job across every configured
  // provider (local-biased), and returns a failover chain. Frontmatter pins
  // win; the budget guard keeps the last word on cost.
  let capabilityChain: string[] = [];
  if (!meta.model && config.capability_router?.enabled !== false && !airgap) {
    // Tier lanes win for cheap work (README: "cheap intelligence for volume"):
    // meta/light tiers (planning, chat, summarizing) never escalate to cloud
    // via the router — it only re-picks within the tier's own kind.
    const tierPinned = tier === "meta" || tier === "light";
    const routing = tierPinned ? null : await pickForJobLive(jobForRole(role, tier), config, env);
    if (routing) {
      substitute(routing.primary.model, "capability-router");
      capabilityChain = routing.chain;
    }
  }
  // Budget guard: past budget.session_usd, cloud work downshifts to the local lane.
  const budgetDownshift = opts.pinModel ? null : downshiftForBudget(configured, config, undefined, config.provider as Record<string, { options?: { baseURL?: string } }> | undefined);
  if (budgetDownshift) {
    const from = configured;
    substitute(budgetDownshift, "session-budget-breached");
    emitGlobalHook("model.fallback", { from, to: budgetDownshift, reason: "session budget breached" });
  }
  // Context escalation (ra.78) pins the bigger-window model above all routing.
  if (opts.modelOverride) substitute(opts.modelOverride, "model-override");
  // P7 M2: arm the provider-gateway choke point from config before any
  // provider call in this run (modes + budgets; the client enforces).
  const intelligence: ResolvedIntelligence = installIntelligencePolicy(config);
  if ((currentScope()?.depth ?? 0) === 0) currentBudgetLedger()?.beginTask(`task-${Date.now().toString(36)}`);
  // P7 M1: evidence-based routing. Pins always win (frontmatter model,
  // pinModel, modelOverride, forced bench profile) — the decision is
  // still journalled so the run explains itself. With routing enabled,
  // the engine's level+model replaces the role default; a lane queue or
  // a policy denial of the configured model checkpoints by name.
  const routingPinned = Boolean(meta.model || opts.pinModel || opts.modelOverride || opts.harnessProfileId);
  const routingDecision = routeIntelligence({
    task,
    role,
    candidates: [configured, ...capabilityChain],
    resolved: intelligence,
    config,
    registry: sharedCapabilityRegistry(),
    ledger: sharedLaneLedger(config),
    allowScarab: false,
    journal: sharedRoutingJournal(),
  });
  const routingRecord = routingDecision.journal;
  const runLevel: Level = routingDecision.level;
  if (!routingPinned && intelligence.routingEnabled) {
    if (routingDecision.action === "route" && routingDecision.model) {
      substitute(routingDecision.model, "intelligence-routing");
    } else if (
      routingDecision.action === "queue" ||
      (routingDecision.action === "deny" && candidatePolicyRejection(configured, intelligence, config))
    ) {
      const blocker = routingDecision.action === "queue"
        ? `lane window spent — queued until reset ${routingDecision.waitUntil ?? ""} (${routingDecision.reason})`
        : routingDecision.reason;
      const handoff = buildHandoff({
        role,
        objective: opts.objective ?? task,
        reason: "policy-blocked",
        continuation: opts.continuation ?? 0,
        model: configured,
        windowTokens: 0,
        usedTokens: 0,
        filesWritten: [...(ctx.filesWritten ?? [])],
        todos: todoState(ctx.cwd),
        lastAssistant: "",
        recent: [],
      });
      const handoffPath = saveHandoff(ctx.cwd, role, opts.continuation ?? 0, handoff);
      return {
        role,
        model: configured,
        output: `Run checkpointed (policy-blocked): ${blocker}. State preserved in the handoff packet; resume after the blocker clears.`,
        status: "resumable",
        handoff,
        handoffPath,
        routing: routingRecord,
        level: runLevel,
        ...(substitutions.length > 0 ? { substitutions: [...substitutions] } : {}),
      };
    }
  }
  if (currentScope()?.node) currentScope()!.node!.model = configured;
  emitGlobalHook("agent.turn.start", { role, task, model: configured });
  // Imported UserPromptSubmit handlers run at agent-turn start (Wave B): the
  // task text is the submitted prompt. A block decision aborts the turn
  // before any model call — Claude parity for prompt-guard hooks.
  const promptGuard = await runImportedHooksFor("tui.prompt.append", { prompt: task, cwd: ctx.cwd }, ctx.cwd);
  if (promptGuard.blocked) {
    return { role, model: configured, output: `Error: imported hook blocked the prompt: ${promptGuard.reason ?? "denied"}`,
      ...(substitutions.length > 0 ? { substitutions: [...substitutions] } : {}) };
  }
  // P8 W1-B1: one approval broker per run — ask prompts, edit
  // review, and cannot-check ask-mode all resolve through it.
  const approvals = opts.approvals ?? brokerFromConfig(config, { mode: opts.permissionMode });
  // Native lifecycle hooks (P4.8): one runtime per run. Invalid hook
  // config throws ConfigError (exit 3) here, before any model call.
  const hooks = buildHookRuntime(config, {
    sessionId: currentScope()?.node?.id ?? newHookSessionId(),
    projectRoot: ctx.cwd,
    emitTree: daemonHookTreeEmitter(),
    onCheckAsk: (check, detail) => approvals.checkAsk(check, detail),
    onCheckAskAsync: (check, detail) => approvals.askCheck(check, detail),
  });
  // P6.4 identity: provider identity config (fake-Claude gateways)
  // resolves the assumed real model's profile, labelled "assumed".
  const harnessForModel = (m: string) => {
    const providerName = m.includes("/") ? m.slice(0, m.indexOf("/")) : undefined;
    const identity = providerName ? (config.provider?.[providerName] as { identity?: IdentityConfig } | undefined)?.identity : undefined;
    const assumeModel = assumedModelFor(m, identity);
    return resolveRunHarness(m, undefined, assumeModel ? { assumeModel } : undefined);
  };
  const hookAgentBase = { role, model: configured, harnessProfile: harnessForModel(configured).profile.id };
  if (hooks.hasHooks("SessionStart")) {
    const started = await hooks.fire("SessionStart", { agent: hookAgentBase, nodeId: currentScope()?.node?.id });
    if (started.blocked) {
      return { role, model: configured, output: `Error: hook '${started.blockedBy}' blocked session start: ${started.reason ?? "denied"}` };
    }
  }
  if (hooks.hasHooks("UserPromptSubmit")) {
    const submitted = await hooks.fire("UserPromptSubmit", {
      prompt: { summary: summarize(task) },
      agent: hookAgentBase,
      nodeId: currentScope()?.node?.id,
    });
    if (submitted.blocked) {
      return { role, model: configured, output: `Error: hook '${submitted.blockedBy}' blocked the prompt: ${submitted.reason ?? "denied"}` };
    }
  }
  // P7: a policy/budget denial at pick time (pinned model, budget spent
  // between routing and pick) checkpoints by name — never a bare crash
  // that loses the run's state.
  let client: Awaited<ReturnType<typeof pickClientForModel>>["client"];
  let model: string;
  try {
    ({ client, model } = await pickClientForModel(configured, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined));
  } catch (e) {
    if (!isPolicyDenial(e)) throw e;
    const handoff = buildHandoff({
      role,
      objective: opts.objective ?? task,
      reason: "policy-blocked",
      continuation: opts.continuation ?? 0,
      model: configured,
      windowTokens: 0,
      usedTokens: 0,
      filesWritten: [...(ctx.filesWritten ?? [])],
      todos: todoState(ctx.cwd),
      lastAssistant: "",
      recent: [],
    });
    const handoffPath = saveHandoff(ctx.cwd, role, opts.continuation ?? 0, handoff);
    return {
      role,
      model: configured,
      output: `Run checkpointed (policy-blocked): ${e.message}. State preserved in the handoff packet; resume after the blocker clears.`,
      status: "resumable",
      handoff,
      handoffPath,
      routing: routingRecord,
      level: runLevel,
    };
  }
  const permDetail = loadAgentPermissionDetail(role, ctx.cwd);
  const agentPerms = permDetail?.tools ?? null;
  const bashPatterns = permDetail?.bashPatterns ?? [];
  const steps = Math.min(meta.steps ?? maxSteps, maxSteps);
  // P4.4: resolve the harness profile for the selected model once per run
  // and enforce it (context budget/pressure, repair, edit format, retry,
  // self-review). Throws on a corrupted profile — never silently defaults.
  // P4.10: a forced profile (bench constant-scaffold runs) wins over
  // per-model resolution and sticks across fallbacks below.
  // P11.3 profile-field overrides: applied to whichever profile
  // resolution produced (forced bench profile or per-model), with
  // the selection record re-stamped to the effective profile so
  // fingerprint/reason never claim the registry profile ran.
  const withProfileOverrides = (h: ResolvedHarness): ResolvedHarness => {
    if (!opts.profileOverrides) return h;
    const profile = applyProfileOverrides(h.profile, opts.profileOverrides);
    return {
      ...h,
      profile,
      selection: {
        ...h.selection,
        profile,
        reason: `${h.selection.reason}; profile overrides ${profileOverridesLabel(opts.profileOverrides)}`,
        fingerprint: profileFingerprint(profile),
      },
    };
  };
  let harness: ResolvedHarness = withProfileOverrides(opts.harnessProfileId
    ? resolveForcedHarness(opts.harnessProfileId)
    : harnessForModel(configured));
  const repairState: RepairRunState = newRepairRunState(opts.repairTotals);
  // P6.4 task-fit subset: Legion passes its subagent role via
  // opts.toolRole; standalone runs map the agent role.
  const toolSubset = toolSubsetForRole(opts.toolRole ?? role);
  let temperature = meta.temperature ?? harness.profile.temperature;
  // P8 W1-B4: --allowedTools intersects the agent whitelist (never widens).
  const baseWhitelist = opts.allowedTools?.length
    ? (meta.tools ? meta.tools.filter((t) => opts.allowedTools!.includes(t.toLowerCase())) : opts.allowedTools)
    : meta.tools;
  // P11.3 tool-set preset: intersect into the whitelist BEFORE
  // resolveCapabilities, so hint/MCP/execution refusal all enforce
  // it and role/config/parent/read-only narrowing still applies.
  const toolWhitelist = opts.toolSet ? intersectToolSet(baseWhitelist, opts.toolSet) : baseWhitelist;
  ctx = { ...ctx, capabilities: resolveCapabilities(config, agentPerms ?? {}, toolWhitelist, bashPatterns, ctx.capabilities), sandbox: config.sandbox };
  needsEdit = needsEdit && (ctx.capabilities!.tools.has("write") || ctx.capabilities!.tools.has("edit"));
  const mcpRt = ctx.capabilities!.tools.has("mcp") ? await getMcpRuntime(config, ctx) : { tools: [], call: async () => "Error: MCP is not permitted" };
  const allowed = [...ctx.capabilities!.tools];
  const hintSkills = allowed.includes("skill") ? discoverSkills(ctx.cwd).skills : undefined;
  const hint = buildToolHint(allowed, mcpRt.tools, harness.profile, toolSubset,
    { ...(opts.toolSet ? { editTools: allowed.includes("write") || allowed.includes("edit") } : {}), ...(hintSkills ? { skills: hintSkills } : {}) });
  const accessMode = ctx.capabilities!.readOnly ? "\nThis operation is read-only, including all delegated agents. Inspect and propose; do not modify files." : "";
  const system = `${opts.systemInstruction ?? loadAgentPrompt(role, ctx.cwd)}${accessMode}${languageDirective()}${loadProjectMemory(ctx.cwd)}\nProject files (top level):\n${tools.listDir(ctx, ".").slice(0, 4000)}\n${hint}`;

  let rootOutput = "";
  // The active client can change mid-loop: cross-provider failover (quota,
  // capability chain) re-picks per candidate. Used for the final host tag.
  let activeClient = client;
  // Adaptive context ledger (ra.78): plan against the model's USABLE window
  // (probed/tabled max clamped by the host's num_ctx cap), never the nominal
  // one. Registry failure disables adaptation for this run, never breaks it.
  const policy = contextPolicy(config);
  const adaptive = policy.adaptive && process.env.RA_NO_ADAPTIVE !== "1";
  let ledger: ContextLedger | null = null;
  const refreshLedger = async (m: string) => {
    try {
      const max = await modelMaxContextLive(activeClient, m, config);
      const usable: ContextInfo = usableContext(max, m, activeClient.kind, policy);
      // P4.4: the profile in force for THIS model caps the ledger window
      // and supplies pressure watermarks (explicit config watermarks win).
      const profile = resolveRunHarness(m).profile;
      const window = effectiveWindowTokens(profile, usable.windowTokens);
      ledger = new ContextLedger(m, window, watermarksFor(profile, config));
      if (opts.stats) {
        opts.stats.windowTokens = window;
        opts.stats.source = usable.source;
      }
    } catch {
      ledger = null;
    }
  };
  if (adaptive) await refreshLedger(configured);
  // Local-lane context floor (ROADMAP 2026-12-09): read the SERVED
  // window from the local host and judge it against the 64K floor
  // (PROVISIONAL, profile-budget-aware) BEFORE the profile binds to
  // the run loop. Known below-floor refuses by name; unknown warns
  // by name and binds; the served context + verdict land in the run
  // record (opts.stats → TaskResult.context). Cloud lanes skip —
  // the floor is a local-host trap, not a hosted-window judgement.
  const assessFloor = async (
    floorClient: typeof client, floorModel: string, profileBudgetTokens: number,
  ): Promise<LocalFloorAssessment | null> => {
    if (floorClient.kind !== "local") return null;
    const served = await floorClient.showServedContext(floorModel);
    const assessment = assessLocalContextFloor({
      model: floorModel,
      servedTokens: served.servedTokens,
      archTokens: served.archTokens,
      // RA raises native Ollama per request only when the adaptive
      // ledger will actually send num_ctx; OpenAI-compat local
      // servers fix context at load time.
      raCanRaise: !floorClient.openaiCompat && adaptive && ledger !== null,
      profileBudgetTokens,
      ...(served.detail ? { detail: served.detail } : {}),
    });
    if (opts.stats) {
      opts.stats.servedContextTokens = served.servedTokens;
      opts.stats.servedContextSource = served.source;
      opts.stats.localFloorVerdict = assessment.verdict;
      opts.stats.localFloorReason = assessment.reason;
    }
    if (assessment.verdict === "warn-unknown" || assessment.verdict === "warn-raised") {
      scopedRenderer()?.(`\n\x1b[2m[RA ${assessment.reason}]\x1b[0m\n`);
    }
    return assessment;
  };
  const floorAssessment = await assessFloor(client, model, harness.profile.contextBudget);
  // Local degraded-load warning (ROADMAP 796): a profile may require
  // a runtime feature stock local servers silently drop (LoopRes
  // class). Warn by name at bind + stamp the run record; never
  // refuse — the model still answers, bench numbers just under-rate
  // it until the operator verifies the patched runtime
  // (RA_VERIFIED_RUNTIME_FEATURES). Cloud/no-feature runs unchanged.
  // One warning per (model, feature) per run: the primary bind and
  // any fallback bind share this set, so failover to a degraded-load
  // model warns by name without repeating a warning the primary
  // already raised for the same serve. Budget-downshift and
  // context-escalation rebinds resolve before this bind (fresh
  // segment), so they warn here too; appendRuntimeFeatureWarning
  // dedupes against shared run stats across segments.
  const warnedRuntimeFeatures = new Set<string>();
  const warnRuntimeFeatures = (
    profile: Parameters<typeof assessRuntimeFeatures>[0]["profile"],
    modelId: string,
  ) => {
    const assessment = assessRuntimeFeatures({
      profile,
      model: modelId,
      lane: "local",
      verifiedFeatures: verifiedRuntimeFeatures(),
    });
    for (const warning of assessment.warnings) {
      const key = `${modelId}\0${warning.feature}`;
      if (warnedRuntimeFeatures.has(key)) continue;
      warnedRuntimeFeatures.add(key);
      // Dedupe against the SHARED run stats too: continuation /
      // escalation segments re-enter this bind with a fresh set
      // above, and the same warning must stamp + render once per
      // run. A rebind onto a different degraded model (budget
      // downshift / context escalation resolve before this bind;
      // fallback binds call in above) carries a distinct reason
      // and still warns by name.
      if (opts.stats) {
        const stamped = appendRuntimeFeatureWarning(
          opts.stats.runtimeFeatureWarnings,
          warning.reason,
        );
        if (!stamped) continue;
        opts.stats.runtimeFeatureWarnings = stamped;
      }
      scopedRenderer()?.(`\n\x1b[2m[RA ${warning.reason}]\x1b[0m\n`);
    }
  };
  if (client.kind === "local") {
    // Candidate, not selected: generic-default selection (P10.1)
    // must not mask a degraded-load hazard of the served weights.
    warnRuntimeFeatures(harness.selection.candidate, model);
  }
  if (floorAssessment?.verdict === "refuse") {
    return {
      role,
      model: configured,
      output: `Error: ${floorAssessment.reason}`,
      status: "partial",
      harness: harness.profile.id,
      routing: routingRecord,
      level: runLevel,
    };
  }
  const result = await runAgentLoop();
  if (currentScope()?.node) currentScope()!.node!.model = result.model;
  // Native TaskComplete (P4.8): observe-only; the task already ended.
  if (hooks.hasHooks("TaskComplete")) {
    await hooks.fire("TaskComplete", {
      agent: { role, model: result.model, harnessProfile: result.harness },
      result: { status: result.status ?? "done", summary: summarize(result.output) },
      nodeId: currentScope()?.node?.id,
    });
  }
  return { ...result, host: activeClient.kind === "cloud" ? "cloud" : hostTagOf(activeClient.baseURL) };

  async function runAgentLoop(): Promise<TaskResult> {
  // P5.6: profile whose hint the system prompt currently carries. A
  // fallback that re-resolves a different profile refreshes it in-band.
  let hintProfileId = harness.profile.id;
  // P11.3 strip arm: seeded assistant turns lose inline reasoning
  // before the first call (input history objects never mutated).
  const seededHistory = currentScope()?.depth === 0 ? ctx.history ?? [] : [];
  const strippedSeed = opts.reasoningInHistory === "strip"
    ? stripReasoningFromHistory(seededHistory)
    : null;
  if (strippedSeed && strippedSeed.strippedTurns > 0 && opts.stats) {
    opts.stats.reasoningStripped = (opts.stats.reasoningStripped ?? 0) + strippedSeed.strippedTurns;
  }
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string; images?: import("../../anubis/src/ollama.ts").ChatImage[] }> = [
    { role: "system", content: system },
    ...(strippedSeed ? strippedSeed.messages : seededHistory),
    { role: "user", content: `Task: ${task}\nProject cwd: ${ctx.cwd}`, ...(opts.images?.length ? { images: opts.images } : {}) },
  ];

  let last = "";
  let toolErrors = 0; // P4.4 self-review input
  let reviewsDone = 0; // P4.4: at most one self-review turn per run
  let compacted = false; // legacy single-shot compaction latch (non-adaptive)
  let lastCompactStep = -10; // adaptive: minimum 3 steps between compactions
  // P7 M3/M4: stall detection + escalation + experience. Fingerprints
  // are always recorded (run-record evidence); interventions (memory
  // retrieval, mentor escalation, completion gate) arm when an
  // intelligence block is configured — the M1/M2 convention that keeps
  // unconfigured runs byte-identical to legacy behaviour.
  const p7Active = intelligence.configured;
  const stallTracker = new StallTracker({
    maxRepeatedFailures: intelligence.stall.maxRepeatedFailures,
    maxNoProgressCycles: intelligence.stall.maxNoProgressCycles,
    maxReasoningWithoutEdits: intelligence.stall.maxReasoningWithoutEdits,
    regressionGrowthThreshold: intelligence.stall.regressionGrowthThreshold,
    // P11.3: opt-in stationarity bound ("off" = never fires);
    // absent = tracker default, unchanged.
    ...(opts.stationarity !== undefined
      ? { maxIdenticalSteps: stationarityThreshold(opts.stationarity) }
      : {}),
  });
  const escalationController = new EscalationController({
    maxEscalations: intelligence.stall.maxEscalations,
    cooldownSteps: intelligence.stall.escalationCooldownSteps,
  });
  const experienceStore: ExperienceStore | null = p7Active && intelligence.memory.enabled
    ? (opts.experienceStore ?? sharedExperienceStore(intelligence.memory.tempTtlHours))
    : null;
  const fingerprintAttempts: Array<{ hash: string; cls: string; signature: string; count: number }> = [];
  // P6.4 blank-reply guard: consecutive-blank streak for the route
  // currently serving (reset by any healthy completion and by a
  // fallback pick — a new route starts a fresh streak). Every blank
  // is fingerprinted as provider-error evidence in the run record.
  let blankStreak = 0;
  let blankReplies = 0;
  let blankMaxStreak = 0;
  const recordBlankReply = (model: string): void => {
    blankStreak++;
    blankReplies++;
    blankMaxStreak = Math.max(blankMaxStreak, blankStreak);
    const fp = fingerprintFailure(`Blank reply from ${model}: provider returned an empty completion (${blankStreak}/${BLANK_REPLY_BOUND} consecutive blank replies)`);
    const existing = fingerprintAttempts.find((f) => f.hash === fp.hash);
    if (existing) existing.count++;
    else fingerprintAttempts.push({ hash: fp.hash, cls: fp.cls, signature: fp.signature, count: 1 });
  };
  const mentorEscalations: NonNullable<TaskResult["mentorEscalations"]> = [];
  const memoryHits: NonNullable<TaskResult["memoryHits"]> = [];
  const attemptedStrategies: string[] = [];
  const recentErrors: string[] = [];
  const memoryTried = new Set<string>();
  let prevMutations = ctx.mutations!.count;
  let lastFailingTests: number | null = null;
  let failuresSeen = 0;
  let completionRejections = 0;
  let pendingEscalation: { journalId: string; strategy: string; rootCause: string; lessons: string[] } | null = null;
  let pendingMemory: { experienceId: string; strategy: string } | null = null;
  let lastVerification: VerificationResult | undefined;
  let lastTribunal: TribunalVerdict | undefined;
  let experienceRecorded: string | undefined;
  // P7 M5: tribunal baseline — pre-write file contents captured by the
  // file tools so the tribunal diffs the run's changes independently
  // of the builder's claims. Armed only when the tribunal gates.
  if (p7Active && intelligence.verification.independentReview && !ctx.baseline) {
    ctx.baseline = new Map<string, string | null>();
  }
  const rawTribunalTransport: ModelReviewTransport = opts.tribunalTransport ?? (async (reviewerModel, prompt) => {
    const picked = await pickClientForModel(reviewerModel, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
    const res = await picked.client.nativeChatStream(picked.model, [
      { role: "system", content: "You are an independent code reviewer. Reply with one JSON object only, matching the requested schema exactly." },
      { role: "user", content: prompt },
    ], { temperature: 0.1, signal: reserveCall() });
    recordChatUsage(res.reportedModel ?? picked.model, picked.client.kind === "cloud", res.usage, { in: prompt.length, out: res.content.length }, ctx.cwd);
    recordLaneFromChat(res.reportedModel ?? picked.model, picked.client.kind === "cloud", res.usage, { in: prompt.length, out: res.content.length }, undefined, res.rateLimit);
    recordSpend(picked.model, picked.client, res.usage, { in: prompt.length, out: res.content.length });
    return { content: res.content, model: picked.model, usage: res.usage };
  });
  // ROADMAP 509 residual: side-call spend enters the run totals
  // exactly once, whichever transport served it (injected mocks
  // included — they stand in for a real call). A failed call appends
  // nothing: no completion, no invented spend.
  // ROADMAP 509 residual: budget caps are enforced at EVERY spend
  // append, not only the main-turn accounting point — a tribunal /
  // mentor / compaction / subagent call that breaches the cap stops
  // the run by name at that call (BudgetError, exit 5), before any
  // further main turn spends. Pre-checks refuse side spend when the
  // run is already over (e.g. a long-horizon wall cap crossed while
  // tools ran). Exactly-at-cap stays allowed (strictly-over breach).
  const assertRunBudget = (context?: string): void => {
    if (opts.longHorizonState && hasCaps(opts.longHorizonState.caps) && opts.usageTotals) {
      const breach = checkCaps(opts.longHorizonState.caps, lhTotals(opts.longHorizonState, opts.usageTotals));
      if (breach) {
        const err = new BudgetError(context ? `budget exceeded during ${context}: ${breach.message}` : breach.message) as BudgetError & { longHorizonTotals?: LongHorizonTotals };
        // Stage-local spend rides the error so a pipeline runner can
        // reconcile its checkpoint totals even though no result landed.
        err.longHorizonTotals = lhTotals(opts.longHorizonState, opts.usageTotals);
        throw err;
      }
    }
    const usd = budgetBreachMessage(opts.usageTotals, opts.maxBudgetUsd, context);
    if (usd) throw new BudgetError(usd);
  };
  const tribunalTransport: ModelReviewTransport = async (reviewerModel, prompt) => {
    assertRunBudget("tribunal side call (refused before spend)");
    const reply = await rawTribunalTransport(reviewerModel, prompt);
    appendSideCallUsage(opts.usageTotals, { model: reply.model, usage: reply.usage, promptChars: prompt.length, contentChars: reply.content.length });
    assertRunBudget("tribunal side call");
    return reply;
  };
  const runRecordId = `run-${Date.now().toString(36)}-${role}`;
  const rawMentorTransport: MentorTransport = opts.mentorTransport ?? (async (mentorModel, prompt) => {
    const picked = await pickClientForModel(mentorModel, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
    const res = await picked.client.nativeChatStream(picked.model, [
      { role: "system", content: "You are a senior engineering mentor. Reply with one JSON object only, matching the requested schema exactly." },
      { role: "user", content: prompt },
    ], { temperature: 0.2, signal: reserveCall() });
    recordChatUsage(res.reportedModel ?? picked.model, picked.client.kind === "cloud", res.usage, { in: prompt.length, out: res.content.length }, ctx.cwd);
    recordLaneFromChat(res.reportedModel ?? picked.model, picked.client.kind === "cloud", res.usage, { in: prompt.length, out: res.content.length }, undefined, res.rateLimit);
    recordSpend(picked.model, picked.client, res.usage, { in: prompt.length, out: res.content.length });
    return { content: res.content, usage: res.usage, model: picked.model };
  });
  const mentorTransport: MentorTransport = async (mentorModel, prompt) => {
    assertRunBudget("mentor side call (refused before spend)");
    const reply = await rawMentorTransport(mentorModel, prompt);
    appendSideCallUsage(opts.usageTotals, { model: reply.model, usage: reply.usage, promptChars: prompt.length, contentChars: reply.content.length });
    assertRunBudget("mentor side call");
    return reply;
  };
  const p7ResultFields = (): Partial<TaskResult> => ({
    ...(fingerprintAttempts.length ? { failureFingerprints: fingerprintAttempts } : {}),
    ...(mentorEscalations.length ? { mentorEscalations } : {}),
    ...(memoryHits.length ? { memoryHits } : {}),
    ...(lastVerification ? { verification: lastVerification } : {}),
    ...(lastTribunal ? { tribunal: lastTribunal } : {}),
    ...(experienceRecorded ? { experienceRecorded } : {}),
    ...(blankReplies > 0 ? { blankReplyGuard: { bound: BLANK_REPLY_BOUND, replies: blankReplies, maxStreak: blankMaxStreak } } : {}),
  });
  /** Apply a mentor search-replace patch directly (policy-gated path only). */
  const applyDirectPatch = (patchPath: string, patch: string): boolean => {
    const m = patch.match(/<<<+\s*SEARCH\s*\n([\s\S]*?)\n===+\s*\n([\s\S]*?)\n>>>+\s*REPLACE/);
    if (!m) return false;
    const abs = patchPath.startsWith("/") ? patchPath : join(ctx.cwd, patchPath);
    try {
      // W1-m residual: model-named patch target was read whole
      // unbounded (fifo blocked, huge file OOM'd) before toolEdit's
      // own 8 MiB edit cap could refuse by name.
      const bounded = readTextFileBounded(abs, 8 * 1024 * 1024);
      if (!bounded.ok) return false;
      const current = bounded.text;
      if (!current.includes(m[1]!)) return false;
      const r = tools.toolEdit(ctx, patchPath, m[1]!, m[2]!);
      return !r.startsWith("Error:");
    } catch {
      return false;
    }
  };
  /** Record a failure pattern once, on run failure exits (evidence, not claims). */
  let failurePatternRecorded = false;
  const recordFailurePatternOnce = () => {
    if (!experienceStore || failurePatternRecorded) return;
    const dom = stallTracker.dominantFingerprint();
    if (!dom || dom.count < 2) return;
    failurePatternRecorded = true;
    try {
      experienceStore.recordFailurePattern({
        fingerprint: dom.fp.hash,
        fingerprintClass: dom.fp.cls,
        description: `Task stalled: ${task.slice(0, 300)} — fingerprint ${dom.fp.hash} (${dom.fp.cls}) repeated ${dom.count}×: ${dom.fp.signature.slice(0, 200)}`,
        failedStrategies: [...attemptedStrategies],
        evidenceRefs: [runRecordId, ...mentorEscalations.map((e) => e.journalId)],
        provenance: { source: "agent-run-failure", taskSummary: task.slice(0, 200), model: usedModel, runId: runRecordId },
        projectScope: ctx.cwd,
      });
    } catch { /* experience recording never breaks a run */ }
  };

  /**
   * P6.4 compaction survival contract, shared by both compaction
   * sites: plan (verbatim tail) → re-injection set from disk →
   * PreCompact hook (payload carries the set; block skips) →
   * structured summary → splice [head, summary, re-injection,
   * verbatim tail] → event record (stats + Board node). Best-effort:
   * a failed fold leaves messages untouched.
   */
  const performCompaction = async (
    plan: CompactionPlanV2,
    step: number,
    thresholdTokens: number,
    budget: { tokensUsed?: number; tokensRemaining?: number; contextPressure?: string } | undefined,
    renderer: ((text: string) => void) | undefined,
    trigger: string,
  ): Promise<void> => {
    const reinjection = buildReinjectionSet({
      cwd: ctx.cwd,
      editedFiles: ctx.filesWritten ?? [],
      maxFiles: harness.profile.compaction.reinjectFiles,
    });
    const preCompact = hooks.hasHooks("PreCompact")
      ? await hooks.fire("PreCompact", {
          agent: { role, model: usedModel, harnessProfile: harness.profile.id },
          budget,
          compact: {
            summarizeCount: plan.summarize.length,
            reinject: reinjection.map((i) => i.name),
            thresholdTokens,
          },
          nodeId: currentScope()?.node?.id,
        })
      : null;
    if (preCompact?.blocked) return;
    assertRunBudget("compaction side call (refused before spend)");
    try {
      const { text, schemaOk, verbatimRules } = await compactConversationV2(plan, config, ctx.filesWritten ?? [], opts.usageTotals);
      assertRunBudget("compaction side call");
      messages.splice(0, messages.length,
        ...plan.head,
        { role: "user", content: `[Earlier conversation compacted — structured summary (P6.4 survival contract)]\n${text}` },
        ...(reinjection.length ? [{ role: "user" as const, content: renderReinjection(reinjection) }] : []),
        ...plan.verbatimTail);
      const event: CompactionEvent = {
        at: new Date().toISOString(),
        step,
        summarized: plan.summarize.length,
        keptVerbatim: plan.verbatimTail.length,
        reinjected: reinjection.map((i) => i.name),
        thresholdTokens,
        schemaOk,
        verbatimRules,
      };
      if (opts.stats) {
        opts.stats.compactions++;
        (opts.stats.compactionEvents ??= []).push(event);
      }
      emitCompactionTreeEvent(event, currentScope()?.node?.id);
      renderer?.(`\n\x1b[2m[RA compaction: ${plan.summarize.length} messages folded · ${plan.verbatimTail.length} kept verbatim · re-injected ${reinjection.length} item(s) · ${verbatimRules} rule(s) carried]\x1b[0m\n`);
      void runImportedHooksFor("context.compact", { trigger, summarize: plan.summarize.length, cwd: ctx.cwd }, ctx.cwd);
    } catch (e) {
      // Compaction is best-effort, but a budget breach is a hard stop,
      // never a fold failure to swallow (ROADMAP 509 residual).
      if (e instanceof BudgetError) throw e;
    }
  };
  // P11.3: the opt-in arm in force for this run (validated in
  // runTaskAgent; unset = auto-threshold, the path above unchanged).
  const compactionPolicy = resolveCompactionPolicy(opts.compactionPolicy);
  /** P11.3 prune arm: replace old tool-output bodies with honest
   * markers at a compaction trigger point. No summary call, no
   * PreCompact hook (that payload is summary-specific); the pass is
   * counted on the run record and named to the renderer. Returns
   * false when nothing was prunable — history untouched, and the
   * critical-pressure checkpoint remains the overflow guard. */
  const performPrune = (renderer: ((text: string) => void) | undefined): boolean => {
    const result = pruneToolOutputs(messages, { verbatimTail: harness.profile.compaction.verbatimTail });
    if (!result) return false;
    messages.splice(0, messages.length, ...result.messages);
    if (opts.stats) opts.stats.prunes = (opts.stats.prunes ?? 0) + 1;
    renderer?.(`\n\x1b[2m[RA compaction policy "prune": ${result.pruned} old tool output(s) pruned · ${result.charsRemoved} chars removed · no summary compaction]\x1b[0m\n`);
    return true;
  };
  let lowWarned = false;
  let spawnDisabled = false;
  let effectiveSteps = steps;
  let usedModel = model;
  // Same-kind user chain first, then cross-kind escalation (balanced mode
  // local→cloud; budget breach cloud→local), then the Provider-Mosaic
  // capability chain (next-best models for this job, any provider).
  // fallbackChain itself stays same-kind by contract — escalation and
  // capability candidates are appended here, at the agent layer.
  // P7 M2: the fallback chain is policy-filtered BEFORE any attempt —
  // a mode/budget-denied candidate is never even probed. When the
  // primary is external and local fallback is policy-legal, the local
  // tier slots join the chain so budget/mode exhaustion degrades to
  // local instead of dying (directive §12).
  const localTierFallbacks =
    endpointClassForModel(configured, config) === "external" && intelligence.mode !== "cloud-only"
      ? [intelligence.tiers.horus.model, intelligence.tiers.anubis.model].filter(
          (m): m is string => Boolean(m) && m !== configured && endpointClassForModel(m!, config) === "local",
        )
      : [];
  const fallbackModels = opts.pinModel
    ? []
    : [...new Set([
        ...resolveModelFallbacks(configured, config.fallbacks, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined),
        ...escalationChain(configured, config),
        ...capabilityChain,
        ...localTierFallbacks,
      ])].filter((m) => !candidatePolicyRejection(m, intelligence, config));
  const fallbackEvents: FallbackEvent[] = [];
  // ROADMAP 504: cache-boundary + per-turn effort state. A fresh run
  // starts at a boundary; compaction rebuilds the prefix (boundary
  // again); every completed turn moves mid-prefix.
  let atCacheBoundary = true;
  let prevTurnVerb: string | undefined;
  let prevTurnNote: string | undefined;
  const turnEffortStats = { turns: 0, cheapTurns: 0 };
  const withFallbacks = (r: TaskResult): TaskResult => {
    const eff = effortFor(harness.profile, role === "thoth" ? "planner" : role, opts.effort ?? config.effort, intelligence.effortCeiling);
    const params = providerEffortParams(eff, providerKindForProfile(harness.profile));
    return {
      ...r,
      ...p7ResultFields(),
      routing: routingRecord,
      level: runLevel,
      harness: harness.profile.id,
      effort: {
        level: eff.level,
        applied: params.label,
        supported: params.supported,
        decision: eff.label,
        ...(eff.clampedByCeiling ? { clampedByCeiling: true, requestedLevel: eff.requestedLevel, ceiling: eff.ceiling } : {}),
        ...(eff.knee ? { knee: eff.knee } : {}),
        ...(turnEffortStats.turns > 0 ? { perTurn: { ...turnEffortStats } } : {}),
      },
      toolSubset: { role: toolSubset.role, verbs: toolSubset.verbs ? [...toolSubset.verbs].sort() : "full", label: toolSubset.label },
      ...(fallbackEvents.length > 0 ? { fallbacks: [...fallbackEvents] } : {}),
      ...(substitutions.length > 0 ? { substitutions: [...substitutions] } : {}),
    };
  };
  const spawn = async (subRole: string, subTask: string): Promise<string> => {
    if (spawnDisabled) return "Subagent spawn skipped: context is low — finish the current sub-step yourself with direct tools.";
    // Native SubagentStart/Stop (P4.8): a blocking start hook refuses
    // the spawn and the parent model hears why.
    if (hooks.hasHooks("SubagentStart")) {
      const start = await hooks.fire("SubagentStart", {
        subagent: { role: subRole, kind: "llm", taskId: subRole },
        agent: { role, model: usedModel, harnessProfile: harness.profile.id },
        nodeId: currentScope()?.node?.id,
      });
      if (start.blocked) return `Subagent spawn blocked by hook '${start.blockedBy}': ${start.reason ?? "denied"}`;
    }
    // P11.3: subagents inherit the arm — a compacting subagent inside
    // a none/prune run would confound the variable.
    // W1-M4 residual: subagents also inherit attached images — the
    // parent model may delegate precisely because of what it saw, and
    // a blind child would hallucinate the visual. PROVISIONAL
    // inherit-all (attach caps already bound count/size); the child
    // task text names it so the payload is never a silent surprise.
    // Nested spawns re-inherit through the child's own opts.images.
    assertRunBudget("subagent spawn (refused before spend)");
    const inherited = opts.images?.length ? opts.images : undefined;
    const childTask = inherited
      ? `${subTask}\n\n[${inherited.length} image(s) attached to the parent turn are included with this task.]`
      : subTask;
    // The child gets only the REMAINING budget, so its own main/side
    // turns stop at the parent's cap instead of re-spending it whole.
    const childBudgetUsd = opts.maxBudgetUsd !== undefined && opts.usageTotals
      ? Math.max(0, opts.maxBudgetUsd - opts.usageTotals.costUsd)
      : undefined;
    // ROADMAP 632 residual: long-horizon caps inherit the same way —
    // the child gets the wall/token/cost REMAINING after parent spend
    // (nested spawns re-derive from the child's own state), so a
    // child stops inside its own turns instead of the parent only
    // discovering the overrun at append time. No checkpoint file:
    // the parent's checkpoint stays the parent's.
    const childCaps = opts.longHorizonState && hasCaps(opts.longHorizonState.caps) && opts.usageTotals
      ? remainingCaps(opts.longHorizonState.caps, lhTotals(opts.longHorizonState, opts.usageTotals))
      : undefined;
    let result: TaskResult;
    try {
      result = await runTaskAgent(subRole, childTask, config, ctx, env,
        opts.compactionPolicy || opts.reasoningInHistory || opts.toolSet || opts.systemInstruction || opts.profileOverrides || opts.stationarity !== undefined || inherited || childBudgetUsd !== undefined || childCaps
          ? { maxSteps: 4, compactionPolicy: opts.compactionPolicy, reasoningInHistory: opts.reasoningInHistory, toolSet: opts.toolSet, systemInstruction: opts.systemInstruction, profileOverrides: opts.profileOverrides, stationarity: opts.stationarity, ...(inherited ? { images: inherited } : {}), ...(childBudgetUsd !== undefined ? { maxBudgetUsd: childBudgetUsd } : {}), ...(childCaps ? { longHorizon: { caps: childCaps } } : {}) }
          : 4);
    } catch (e) {
      // A child that breached its inherited cap still spent: append
      // its reconciled totals to the parent before rethrowing, or
      // the parent record/checkpoint under-reports the run.
      const childTotals = (e as { longHorizonTotals?: LongHorizonTotals })?.longHorizonTotals;
      if (opts.usageTotals && childTotals) {
        const clean = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
        opts.usageTotals.tokensIn += clean(childTotals.tokensIn);
        opts.usageTotals.tokensOut += clean(childTotals.tokensOut);
        opts.usageTotals.costUsd += clean(childTotals.costUsd);
      }
      if (e instanceof BudgetError && childCaps && !e.message.startsWith("budget exceeded during subagent spawn")) {
        const wrapped = new BudgetError(`budget exceeded during subagent spawn (inherited remaining caps): ${e.message}`) as BudgetError & { longHorizonTotals?: LongHorizonTotals };
        if (opts.longHorizonState && opts.usageTotals) wrapped.longHorizonTotals = lhTotals(opts.longHorizonState, opts.usageTotals);
        throw wrapped;
      }
      throw e;
    }
    if (hooks.hasHooks("SubagentStop")) {
      await hooks.fire("SubagentStop", {
        subagent: { role: subRole, kind: "llm", model: result.model, harnessProfile: result.harness, taskId: subRole },
        result: { status: result.status ?? "done", summary: summarize(result.output) },
        nodeId: currentScope()?.node?.id,
      });
    }
    // ROADMAP 509 (Pi appendUsage): the parent session messages carry
    // only this output string, never the subagent's chats — append
    // its reconciled usage to the parent run total or the spend is
    // invisible. Nested spawns already appended into the subagent's
    // own totals, so this adds each token exactly once.
    if (opts.usageTotals) {
      const clean = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
      opts.usageTotals.tokensIn += clean(result.tokensIn);
      opts.usageTotals.tokensOut += clean(result.tokensOut);
      opts.usageTotals.costUsd += clean(result.costUsd);
      if (result.tokensEstimated) opts.usageTotals.estimated = true;
    }
    assertRunBudget("subagent spawn");
    return result.output;
  };
  // Checkpoint: end this run cleanly carrying a handoff packet (objective,
  // progress, TODO state, next steps); the adaptive loop in runTaskAgent
  // resumes a fresh, shorter run seeded with it.
  const checkpoint = (reason: HandoffReason, note?: string): TaskResult => {
    const used = ledger?.usedTokens(messages) ?? 0;
    const handoff = buildHandoff({
      role,
      objective: opts.objective ?? task,
      reason,
      continuation: opts.continuation ?? 0,
      model: usedModel,
      windowTokens: ledger?.windowTokens ?? 0,
      usedTokens: used,
      filesWritten: [...(ctx.filesWritten ?? [])],
      todos: todoState(ctx.cwd),
      lastAssistant: last,
      recent: messages.map((m) => ({ role: m.role, content: m.content })),
    });
    const handoffPath = saveHandoff(ctx.cwd, role, opts.continuation ?? 0, handoff);
    emitGlobalHook("agent.turn.end", { role, model: usedModel, checkpoint: reason });
    return withFallbacks({
      role,
      model: usedModel,
      output: note
        ? `Run checkpointed (${reason}): ${note}. State preserved in the handoff packet; a continuation run resumes when the blocker clears.`
        : last || `Run checkpointed (${reason}) — a continuation run resumes from the handoff packet.`,
      status: "resumable",
      handoff,
      handoffPath,
    });
  };
  for (let i = 0; i < effectiveSteps; i++) {
    // Stream only at the root turn — subagent/parallel outputs would interleave.
    checkRun();
    const renderer = scopedRenderer();
    // Context compaction: fold the middle of the conversation into a summary
    // so long tool loops stay inside the small-model window. Adaptive runs
    // re-fire on window pressure (min 3 steps apart) with a per-model
    // threshold; legacy runs keep the single-shot fixed 60k-char behavior.
    if (adaptive && ledger) {
      const pressure = ledger.pressure(messages);
      liveContextState = {
        model: usedModel,
        windowTokens: ledger.windowTokens,
        budgetTokens: ledger.budgetTokens,
        usedTokens: ledger.usedTokens(messages),
        pressure,
      };
      // P6.4: per-profile threshold (window fraction vs budget
      // watermark, whichever fires first) + verbatim tail.
      const thresholdTokens = compactionThresholdTokens(harness.profile, ledger.budgetTokens, ledger.windowTokens);
      const plan = planCompactionV2(messages, {
        thresholdChars: Math.max(8_000, thresholdTokens * 4),
        verbatimTail: harness.profile.compaction.verbatimTail,
      });
      // P11.3 arms: "none" skips compaction entirely (the pressure
      // checks below still checkpoint at critical — no silent
      // overflow); "prune" prunes tool outputs at this same trigger
      // instead of summary-compacting.
      if (plan && i - lastCompactStep >= 3 && compactionPolicy !== "none") {
        lastCompactStep = i;
        if (compactionPolicy === "prune") {
          performPrune(renderer); atCacheBoundary = true;
        } else {
          atCacheBoundary = true; await performCompaction(plan, i, thresholdTokens, {
            tokensUsed: ledger.usedTokens(messages),
            tokensRemaining: ledger.remaining(messages),
            contextPressure: pressure,
          }, renderer, "auto");
        }
      }
      const after = ledger.pressure(messages);
      if (after === "critical") return checkpoint("low-context");
      if (after === "low" && !lowWarned) {
        // Shorter runs under pressure: wrap up within 2 steps, no subagents,
        // and tell the model to restate the objective + TODO state.
        lowWarned = true;
        spawnDisabled = true;
        effectiveSteps = Math.min(effectiveSteps, i + 2);
        const remaining = ledger.remaining(messages);
        messages.push({ role: "user", content: lowContextNotice(remaining) });
        renderer?.(`\n\x1b[2m[RA context low: ~${remaining} tokens left — wrapping up for a continuation run]\x1b[0m\n`);
      }
    } else if (!compacted && compactionPolicy !== "none") {
      // Legacy single-shot site; P11.3 arms apply here too ("none"
      // above, "prune" instead of the summary fold, same latch).
      const plan = planCompactionV2(messages, {
        thresholdChars: COMPACTION_THRESHOLD_CHARS,
        verbatimTail: harness.profile.compaction.verbatimTail,
      });
      if (plan) {
        compacted = true;
        if (compactionPolicy === "prune") {
          performPrune(renderer); atCacheBoundary = true;
        } else {
          atCacheBoundary = true; await performCompaction(plan, i, Math.floor(COMPACTION_THRESHOLD_CHARS / 4), undefined, renderer, "manual-threshold");
        }
      }
    }
    const keepAlive = env.OLLAMA_KEEP_ALIVE ?? "30m";
    // P6.4 effort surface: effort is explicit per profile+role and
    // mapped to provider params (Anthropic thinking budget /
    // OpenAI-compat reasoning_effort / Ollama think). The April
    // lesson: an effort default nobody can see is a silent nerf.
    const effortRole = role === "thoth" ? "planner" : role;
    const baseEffort = effortFor(harness.profile, effortRole, opts.effort ?? config.effort, intelligence.effortCeiling);
    // ROADMAP 504 per-turn tier: mechanical turns cap at low without
    // a respawn; explicit user effort and leverage roles never cap.
    const turnClass = classifyTurn({ step: i, prevVerb: prevTurnVerb, prevNote: prevTurnNote });
    const tier = turnEffort({
      baseLevel: baseEffort.level, kind: turnClass.kind, why: turnClass.why,
      explicitUserEffort: (opts.effort ?? config.effort) === "low" || (opts.effort ?? config.effort) === "high",
      leverageRole: baseEffort.workClass === "leverage",
    });
    turnEffortStats.turns++;
    if (tier.capped) turnEffortStats.cheapTurns++;
    const effort = tier.capped ? { ...baseEffort, level: tier.level, label: tier.label } : baseEffort;
    // Wire kind from the live client (a Claude model behind an
    // OpenAI-compat gateway takes reasoning_effort, not a thinking
    // budget); profile family is the fallback.
    const wireKind = activeClient instanceof AnthropicClient ? "anthropic" : activeClient.openaiCompat ? "openai-compat" : providerKindForProfile(harness.profile);
    const effortParams = providerEffortParams(effort, wireKind);
    const thinkingBudget = (effortParams.params.thinking as { budget_tokens?: number } | undefined)?.budget_tokens;
    const chat = async () => {
      const signal = reserveCall();
      // P10.3: generation = wall time in the model call (failed
      // attempts included — the time was spent in that stage); TTFT =
      // call start → first streamed token, recorded only when the
      // stream actually delivers one. Backoff waits are the separate
      // retry stage (withRetry onWait below).
      const genStart = Date.now();
      let ttftRecorded = false;
      const onToken = (token: string) => {
        if (!ttftRecorded) {
          ttftRecorded = true;
          opts.stageTimings?.add("ttft", Date.now() - genStart);
        }
        renderer?.(token);
      };
      // Anthropic thinking: the profile effort budget rides the
      // per-call seam; AnthropicClient still honours explicit
      // provider config (thinkingBudgetFor) when no budget is passed.
      let response;
      try {
        response = await activeClient.nativeChatStream(usedModel, messages, {
        temperature,
        keepAlive,
        signal,
        // P6.1: slow/cold gateway-local models need a longer leash
        // than the 180s client default; bench live sets this.
        ...(Number(env.RA_CHAT_TIMEOUT_MS) > 0 ? { timeoutMs: Number(env.RA_CHAT_TIMEOUT_MS) } : {}),
        onToken,
        // Anthropic requires budget_tokens < max_tokens: raise the
        // output cap with the budget or high effort crashes the call.
        ...(thinkingBudget != null ? { thinkingBudget, maxTokens: anthropicSentMaxTokens({ thinkingBudget }) } : {}),
        ...(typeof effortParams.params.reasoning_effort === "string" ? { reasoningEffort: effortParams.params.reasoning_effort } : {}),
        ...(typeof effortParams.params.think === "boolean" ? { think: effortParams.params.think } : {}),
        // P11.3 strip arm: Anthropic thinking blocks are not
        // re-emitted/stored (other clients ignore the flag; their
        // reasoning fields never enter history — reasoning-history.ts).
        ...(opts.reasoningInHistory === "strip" ? { stripReasoningHistory: true } : {}),
        // Reserve the window the registry promised (num_ctx) — without it
        // native Ollama silently truncates to its small server default.
        ...(adaptive && ledger ? { contextTokens: ledger.windowTokens } : {}),
        });
      } catch (e) {
        opts.stageTimings?.add("generation", Date.now() - genStart);
        // Client-layer blank: the stream produced no content and the
        // client threw its empty-payload error before a response
        // object existed. Same provider-side class, same guard.
        if (isBlankReplyError(e)) {
          recordBlankReply(usedModel);
          throw blankReplyError(usedModel, blankStreak, BLANK_REPLY_BOUND);
        }
        throw e;
      }
      // P6.4 blank-reply guard: a blank completion is a provider-side
      // failure class, not model output. Below the bound it retries
      // as a bounded transient; at the bound the typed error turns
      // non-retryable and chatWithFallback fails over (or the run
      // stops) with the class named — never blind-retry to the wall
      // clock. A healthy completion resets the streak.
      opts.stageTimings?.add("generation", Date.now() - genStart);
      if (!response.content.trim()) {
        recordBlankReply(usedModel);
        throw blankReplyError(usedModel, blankStreak, BLANK_REPLY_BOUND);
      }
      blankStreak = 0;
      return response;
    };
    // Explicit model fallback: provider errors try the chains. Auth failures
    // and user cancellations never fall back; quota errors mark the provider
    // exhausted (cooldown) and keep failing over — never silently abort work.
    const chatWithFallback = async () => {
      try {
        return await withRetry(chat, transientRetriesFor(harness.profile), 600, { onWait: (ms) => opts.stageTimings?.add("retry", ms) });
      } catch (e) {
        // Context overflow is not an outage and the fallback chain can't fix
        // an unsendable prompt — checkpoint + resume instead (ra.78).
        if (adaptive && isContextOverflowError(e)) throw e;
        const quotaHit = isQuotaError(e) && !isAuthError(e);
        // Mark under the CONFIGURED id (provider-prefixed): quotaKey derives the
        // provider from it, which is what pickForJob checks. usedModel here is
        // the bare wire id (e.g. "claude-sonnet-5-5") and would mark a key the
        // router never consults — a rate-limited provider would be re-picked.
        if (quotaHit) {
          markExhausted(configured, String(e instanceof Error ? e.message : e).slice(0, 120), quotaResetUntil(e));
          // P5.1-prep: the provider's reset hint paces the lane ledger.
          recordLaneHintFromError(e, configured);
        }
        const chain = fallbackModels;
        // P7: a policy/budget denial is fallback-eligible — the chain is
        // policy-filtered, so walking it can only reach approved
        // alternatives (local tiers included). With no chain, the denial
        // propagates and the outer catch checkpoints by name.
        const policyHit = isPolicyDenial(e);
        if (chain.length === 0 || isAuthError(e) || isUserCancel(e)) throw e;
        const primary = usedModel;
        const reason = (quotaHit ? "quota exhausted — " : "") + String(e instanceof Error ? e.message : e).slice(0, 160);
        let lastErr: unknown = e;
        for (const candidate of chain) {
          if (candidate === usedModel) continue;
          const t0 = Date.now();
          try {
            // Cross-provider candidates need their own client (own host/key).
            const picked = await pickClientForModel(candidate, env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
            usedModel = picked.model;
            activeClient = picked.client;
            // P6.4: a fallback route starts a fresh blank streak —
            // the primary's consecutive blanks must not count
            // against a different provider route.
            blankStreak = 0;
            // P4.4: the fallback model runs under ITS OWN harness profile —
            // re-resolve budget/pressure/repair/edit/retry, reset the repair
            // streak, and record the profile id on the fallback event.
            // P4.10 exception: a forced bench profile sticks (the profile is
            // the variable under test; swapping it would confound the cell).
            if (!opts.harnessProfileId) harness = withProfileOverrides(harnessForModel(candidate));
            // Local context floor: a fallback bind is a bind — a known
            // below-floor local candidate is skipped by name, never
            // silently bound (unknown warns inside assessFloor).
            const candFloor = await assessFloor(picked.client, picked.model, harness.profile.contextBudget);
            if (candFloor?.verdict === "refuse") {
              renderer?.(`\n\x1b[2m[RA fallback skipped: ${candFloor.reason}]\x1b[0m\n`);
              lastErr = new Error(candFloor.reason);
              continue;
            }
            // Local degraded-load: a fallback bind is a bind — failover
            // onto weights needing an unverified runtime feature warns
            // by name + stamps the record, never silently degrades.
            // Candidate profile (not a forced bench profile): the
            // hazard is in the served weights either way.
            if (picked.client.kind === "local") {
              warnRuntimeFeatures(harnessForModel(candidate).selection.candidate, picked.model);
            }
            repairState.attempts = 0;
            temperature = meta.temperature ?? harness.profile.temperature;
            // P5.6: the system prompt went out with the primary profile's
            // hint; when the fallback profile differs, correct it in-band
            // before the retry so guidance matches enforcement.
            let hintRefreshed = false;
            if (harness.profile.id !== hintProfileId) {
              messages.push({ role: "system", content: fallbackHintNote(hintProfileId, harness.profile, candidate,
                opts.toolSet ? { editTools: ctx.capabilities!.tools.has("write") || ctx.capabilities!.tools.has("edit") } : undefined) });
              hintProfileId = harness.profile.id;
              hintRefreshed = true;
            }
            const r = await withRetry(chat, transientRetriesFor(harness.profile), 600, { onWait: (ms) => opts.stageTimings?.add("retry", ms) });
            // ROADMAP 504: a fallback switch mid-prefix re-pays the
            // prompt cache — allowed here (provider failure/quota/
            // policy is the named justification) and recorded with
            // the estimated re-pay, never silent.
            const switchVerdict = assessModelSwitch({
              currentModel: primary, candidateModel: candidate,
              prefixTokensEst: prefixTokensEst(messages), atCacheBoundary,
              justification: quotaHit ? "quota-exhausted" : policyHit ? "policy-denial" : "provider-failure",
            });
            fallbackEvents.push({ from: primary, to: candidate, reason, ms: Date.now() - t0, profile: harness.profile.id, ...(hintRefreshed ? { hintRefreshed } : {}),
              cacheBoundary: switchVerdict.boundary, cacheRepayTokensEst: switchVerdict.cacheRepayTokensEst,
              ...(switchVerdict.justification ? { switchJustification: switchVerdict.justification } : {}) });
            // P7 §17 F: failure classified (L1), approved alternative
            // named, run state (messages) preserved across the fallback.
            recordProviderFailure(
              { taskSummary: task, model: primary, error: e, alternative: candidate, statePreserved: true },
              sharedRoutingJournal(),
            );
            renderer?.(`\n\x1b[2m[RA fallback: ${primary} unavailable (${reason}) — using ${candidate}]\x1b[0m\n`);
            return r;
          } catch (candErr) {
            lastErr = candErr;
            // P7: a candidate denied by policy/budget is skipped, never
            // fatal — later chain entries (local tiers) may still serve.
            if (isPolicyDenial(candErr)) continue;
            if (isAuthError(candErr) || isUserCancel(candErr)) break;
            if (isQuotaError(candErr)) {
              markExhausted(candidate, String(candErr instanceof Error ? candErr.message : candErr).slice(0, 120), quotaResetUntil(candErr));
              recordLaneHintFromError(candErr, candidate);
            }
          }
        }
        // P7: when policy/budget denied every route, propagate the named
        // denial — the outer catch checkpoints instead of failing the run.
        if (policyHit || isPolicyDenial(lastErr)) {
          recordProviderFailure(
            { taskSummary: task, model: primary, error: e, statePreserved: true },
            sharedRoutingJournal(),
          );
          throw isPolicyDenial(lastErr) ? lastErr : e;
        }
        throw new Error(`Model ${primary} failed (${reason}); fallbacks [${chain.join(", ")}] did not recover. Last error: ${String(lastErr instanceof Error ? lastErr.message : lastErr).slice(0, 200)}`);
      }
    };
    let res;
    try {
      res = await chatWithFallback();
    } catch (e) {
      // The provider refused the prompt as too large: checkpoint and let the
      // adaptive loop resume with a compact handoff instead of dying.
      if (adaptive && isContextOverflowError(e)) return checkpoint("context-overflow");
      // P7 §12: budget/mode exhaustion with no approved local route
      // checkpoints with the blocker named — never silent overspend,
      // never a bare failure that loses state.
      if (isPolicyDenial(e)) return checkpoint("policy-blocked", e.message);
      throw e;
    }
    atCacheBoundary = false;
    checkRun();
    renderer?.("\n");
    // Extended-thinking channel (Anthropic parity): thinking streams are
    // kept out of `content`; surface a one-line marker when one arrived.
    if (res.thinking) {
      const approx = Math.ceil(res.thinking.length / 4);
      renderer?.(`\x1b[2m· thinking (${approx} tokens)\x1b[0m\n`);
    }
    // P6.1 wire-model pinning: usedModel is the id RA sends and only
    // ever changes on an explicit fallback pick. The provider-echoed
    // res.reportedModel (canonical upstream name for an alias request)
    // is accounting/display only — feeding it back as the next
    // request's model 400s on alias gateways ("Unknown model").
    last = res.content;
    // Defensive: chat() already blank-checks every completion, so a
    // blank here would mean a future path bypassed the guard — name
    // the class anyway instead of a generic empty-response error.
    if (!last.trim()) throw blankReplyError(usedModel, BLANK_REPLY_BOUND, BLANK_REPLY_BOUND);
    if (adaptive && ledger) {
      // Re-resolve the window when the model changed mid-run (failover), then
      // calibrate the ledger with real token counts (messages.length here is
      // the prompt size the provider just reported on).
      if (ledger.model !== usedModel) await refreshLedger(usedModel);
      ledger.noteUsage(res.usage, messages.length);
      if (opts.stats) opts.stats.usedTokens = ledger.usedTokens([...messages, { role: "assistant", content: last }]);
    }
    const inChars = messages.reduce((n, m) => n + m.content.length, 0);
    const accountedModel = res.reportedModel ?? res.model;
    recordChatUsage(accountedModel, activeClient.kind === "cloud", res.usage, { in: inChars, out: last.length }, ctx.cwd, harness.profile.id);
    recordLaneFromChat(accountedModel, activeClient.kind === "cloud", res.usage, { in: inChars, out: last.length }, undefined, res.rateLimit);
    recordSpend(accountedModel, activeClient, res.usage, { in: inChars, out: last.length });
    // P5.4: accumulate the same accounting recordChatUsage persists, so
    // NDJSON step.done reports this stage's real spend.
    if (opts.usageTotals) {
      if (!res.usage) opts.usageTotals.estimated = true;
      const tin = res.usage?.prompt_tokens ?? estimateTokensFromChars(inChars);
      const tout = res.usage?.completion_tokens ?? estimateTokensFromChars(last.length);
      opts.usageTotals.tokensIn += tin;
      opts.usageTotals.tokensOut += tout;
      opts.usageTotals.costUsd += estimateCost(res.model, tin, tout);
    }
    // P8 W1-B4: --max-budget-usd hard cap. Breach stops the run by
    // name (BudgetError, exit 5) — never a silent overspend.
    // ROADMAP 632: long-horizon caps (wall/tokens/cost) enforced by
    // name at the same per-turn accounting point — breach is a
    // BudgetError (exit 5), never silent overrun.
    assertRunBudget();
    // P11.3 strip arm: the HISTORY copy loses inline reasoning; `last`
    // itself (tool execution, output, accounting) is untouched.
    if (opts.reasoningInHistory === "strip") {
      const stripped = stripReasoningBlocks(last);
      if (stripped.stripped && opts.stats) {
        opts.stats.reasoningStripped = (opts.stats.reasoningStripped ?? 0) + 1;
      }
      messages.push({ role: "assistant", content: stripped.content });
    } else {
      messages.push({ role: "assistant", content: last });
    }
    // P8 W1-M8: steering notes queued mid-run join the conversation
    // before the next tool call, labelled with their steerer
    // (ROADMAP 506 attribution; legacy plain text stays "user").
    if (opts.steerPoll) {
      for (const note of opts.steerPoll()) {
        if (typeof note === "string") {
          messages.push({ role: "user", content: `[steering from user mid-run] ${note}` });
        } else {
          messages.push({ role: "user", content: `[steering from ${normalizeSteerer(note.from)} mid-run] ${note.text}` });
        }
      }
    }

    const filesBefore = ctx.filesWritten?.length ?? 0;
    const execTool = () => execToolBlock(ctx, last, config, agentPerms, spawn, bashPatterns, mcpRt.call, { profile: harness.profile, repairState, hooks, hookAgent: { role, model: usedModel }, toolSubset, approvals, editReview: opts.editReview ?? config.edit_review ?? "auto", questionSurface: opts.questionSurface, steerPoll: opts.steerPoll, mcpTools: mcpRt.tools });
    const tool = await (opts.stageTimings ? opts.stageTimings.time("tool", execTool) : execTool());
    // P5.4 NDJSON events: one step.tool per executed tool call, plus a
    // step.edit when the call mutated files. DONE is stage completion
    // (the runner's step.done), not a tool event.
    if (opts.onEvent) {
      const verb = last.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
      if (verb && verb !== "done") {
        opts.onEvent({ type: "step.tool", step: i, tool: verb, status: tool.note.startsWith("Error:") ? "error" : "done", observation: tool.note.slice(0, 4000) });
        const edited = (ctx.filesWritten ?? []).slice(filesBefore);
        if ((verb === "write" || verb === "edit" || verb === "multiedit") && edited.length) {
          opts.onEvent({ type: "step.edit", step: i, tool: verb, files: edited });
        }
      }
    }
    prevTurnVerb = last.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
    prevTurnNote = tool.note;
    if (tool.note.startsWith("Error:")) toolErrors++;
    // P7 M3: fingerprint this attempt + stall observation. Test
    // evidence in the tool note (failing counts) feeds both stall
    // detection and the completion gate.
    const stepMutations = ctx.mutations!.count - prevMutations;
    prevMutations = ctx.mutations!.count;
    const observedFailing = parseFailingTestCount(tool.note);
    if (observedFailing != null) lastFailingTests = observedFailing;
    let stepFingerprint: FailureFingerprint | undefined;
    if (tool.note.startsWith("Error:") || (observedFailing != null && observedFailing > 0)) {
      stepFingerprint = fingerprintFailure(tool.note);
      failuresSeen++;
      recentErrors.push(tool.note.slice(0, 400));
      if (recentErrors.length > 5) recentErrors.shift();
      const existing = fingerprintAttempts.find((f) => f.hash === stepFingerprint!.hash);
      if (existing) existing.count++;
      else fingerprintAttempts.push({ hash: stepFingerprint.hash, cls: stepFingerprint.cls, signature: stepFingerprint.signature, count: 1 });
      const verb = last.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase() ?? "tool";
      attemptedStrategies.push(`${verb} attempt failed (${stepFingerprint.cls}): ${stepFingerprint.signature.slice(0, 120)}`);
    }
    const stallVerdict = stallTracker.observe({
      step: i,
      ...(stepFingerprint ? { fingerprint: stepFingerprint } : {}),
      toolSignature: toolSignatureOf(last.trim().match(TOOL_VERB_RE)?.[1] ?? "reply", last.slice(0, 200)),
      mutations: stepMutations,
      failingTests: observedFailing,
      reasoningChars: last.length,
    });
    // P7 M3/M4 intervention: memory first (verified strategy, local),
    // then mentor escalation, then watchdog strategy change. Runs on
    // stall evidence only — a productive agent is never interrupted.
    if (p7Active && stallVerdict.stalled && !tool.done && i < effectiveSteps - 1) {
      const dom = stallTracker.dominantFingerprint();
      let intervened = false;
      if (experienceStore && dom) {
        const hits = experienceStore.search({
          fingerprint: dom.fp.hash,
          fingerprintClass: dom.fp.cls,
          category: dom.fp.cls,
          text: task,
          projectScope: ctx.cwd,
          limit: 3,
        }).filter((h) => h.record.memoryClass === "verified-solution" && h.record.successfulStrategy && !memoryTried.has(h.record.id));
        const hit = hits[0];
        if (hit && hit.score >= intelligence.memory.retrievalThreshold) {
          memoryTried.add(hit.record.id);
          memoryHits.push({ experienceId: hit.record.id, score: hit.score });
          pendingMemory = { experienceId: hit.record.id, strategy: hit.record.successfulStrategy };
          sharedRoutingJournal().append({
            id: newJournalId(),
            at: new Date().toISOString(),
            kind: "memory-hit",
            taskSummary: task.slice(0, 200),
            level: runLevel,
            model: usedModel,
            reason: `stall (${stallVerdict.trigger}) answered from experience memory before escalation: ${hit.reasons.join(", ")}`,
            memory: { experienceId: hit.record.id, score: hit.score, fingerprintHash: dom.fp.hash, strategySummary: hit.record.successfulStrategy.slice(0, 200), applied: true },
          });
          messages.push({ role: "user", content: `Tool result:\n${tool.note}\n\n${renderMemoryGuidance(hit)}` });
          stallTracker.noteIntervention();
          intervened = true;
        }
      }
      if (!intervened) {
        const outcome = await runEscalation({
          step: i,
          taskSummary: task,
          verdict: stallVerdict,
          currentLevel: runLevel,
          currentModel: configured,
          resolved: intelligence,
          config,
          registry: sharedCapabilityRegistry(),
          controller: escalationController,
          packageInput: {
            objective: opts.objective ?? task,
            problem: `Local agent stalled (${stallVerdict.trigger}): ${stallVerdict.evidence.detail}. Latest error: ${recentErrors[recentErrors.length - 1] ?? "none recorded"}`,
            cwd: ctx.cwd,
            files: [...new Set([...(ctx.filesWritten ?? []), ...recentErrors.flatMap((e) => e.match(/[\w./-]+\.(?:ts|js|py|rs|cpp|c|go|gd|json|md)\b/g) ?? [])])],
            attemptedSolutions: [...attemptedStrategies],
            errors: [...recentErrors],
            acceptanceCriteria: [
              intelligence.verification.command ? `verification command exits 0: ${intelligence.verification.command}` : "task objective met with relevant tests passing",
              "no regressions in existing tests",
            ],
            env,
          },
          transport: mentorTransport,
          journal: sharedRoutingJournal(),
        });
        if (outcome.escalated && outcome.guidance && outcome.selection) {
          const applied: string[] = [];
          for (const p of outcome.directPatches) {
            if (applyDirectPatch(p.path, p.patch)) applied.push(p.path);
          }
          mentorEscalations.push({ journalId: outcome.journalId!, from: configured, to: outcome.selection.model, trigger: stallVerdict.trigger ?? "stall" });
          pendingEscalation = {
            journalId: outcome.journalId!,
            strategy: outcome.parsed?.ok ? outcome.parsed.response.strategy : "mentor guidance (unstructured)",
            rootCause: outcome.parsed?.ok ? outcome.parsed.response.rootCause : "unstructured mentor reply",
            lessons: outcome.parsed?.ok ? outcome.parsed.response.lessons : [],
          };
          const guidance = applied.length
            ? `${outcome.guidance}\nDirect implementation (intelligence.cloud.mentor_direct_implementation) applied patches to: ${applied.join(", ")}. Verify and finish locally.`
            : outcome.guidance;
          messages.push({ role: "user", content: `Tool result:\n${tool.note}\n\n${guidance}` });
          renderer?.(`\n\x1b[2m[RA escalation: ${configured} → ${outcome.selection.model} (${stallVerdict.trigger}) — mentor guidance received, local agent implements]\x1b[0m\n`);
        } else {
          // Watchdog (§17 I): escalation denied/unavailable → forced
          // strategy change instead of another identical retry.
          messages.push({
            role: "user",
            content: `Tool result:\n${tool.note}\n\nWatchdog: stall detected (${stallVerdict.trigger}: ${stallVerdict.evidence.detail}). Escalation denied: ${outcome.deniedBy ?? "unavailable"}. Change strategy now: re-read the relevant files, state a new hypothesis, and use a different approach/tool than the failed attempts (${attemptedStrategies.slice(-3).join(" · ") || "none"}). Do not repeat the identical failing call.`,
          });
          renderer?.(`\n\x1b[2m[RA watchdog: stall (${stallVerdict.trigger}) — escalation denied (${outcome.deniedBy ?? "unavailable"}), strategy change forced]\x1b[0m\n`);
        }
        stallTracker.noteIntervention();
      }
      continue;
    }
    // P11.3: opt-in stationarity with intelligence unconfigured —
    // local watchdog nudge only (no memory/mentor escalation, no
    // extra model call), so the ablated bound is actually enforced
    // instead of silently inert. Configured runs took the p7 path
    // above at this same bound; unset never reaches here.
    if (!p7Active && typeof opts.stationarity === "number"
      && stallVerdict.stalled && stallVerdict.trigger === "stationarity"
      && !tool.done && i < effectiveSteps - 1) {
      messages.push({
        role: "user",
        content: `Tool result:\n${tool.note}\n\nWatchdog: stationarity guard (${stallVerdict.evidence.detail}). Do not repeat the identical call — change approach, use a different tool, or finish with DONE.`,
      });
      stallTracker.noteIntervention();
      continue;
    }
    if ((tool.done || !tool.note) && needsEdit && ctx.mutations!.count === initialWrites) {
      if (completionRepairs++ >= (harness ? completionRepairBound(harness.profile) : 1) || i === steps - 1) { recordFailurePatternOnce(); throw new Error(`Agent ${role} ended without applying the requested edits. Last response: ${last.slice(0, 1200)}`); }
      messages.push({ role: "user", content: "No file edits were performed. Complete the requested change using WRITE or EDIT now; a description or simulated tool call is not completion." });
      continue;
    }
    if (tool.done) {
      // P7 M3 completion discipline (§5/H): DONE is accepted only when
      // acceptance criteria + independent verification pass. An agent
      // claiming success against failing tests is rejected and the
      // loop continues within limits; exhausting rejections ends the
      // run partial — never fake-done.
      if (p7Active) {
        lastVerification = opts.stageTimings ? opts.stageTimings.timeSync("verification", () => runIndependentVerification({ cwd: ctx.cwd, resolved: intelligence, lastFailingTests })) : runIndependentVerification({ cwd: ctx.cwd, resolved: intelligence, lastFailingTests });
        // P7 M5 quality tribunal (§9): independent code/testing/
        // security/visual reviewers judge the run's diff — the
        // builder never judges its own work. Completion requires a
        // tribunal pass whenever independent_review is on (default
        // when the intelligence system is configured). §17 H is
        // re-proven through this path: a false DONE fails the
        // tribunal's testing role.
        if (intelligence.verification.independentReview) {
          lastTribunal = await runTribunal({
            cwd: ctx.cwd,
            resolved: intelligence,
            builderModel: usedModel,
            builderRole: role,
            taskSummary: task,
            acceptanceCriteria: [
              intelligence.verification.command ? `verification command exits 0: ${intelligence.verification.command}` : "task objective met with relevant tests passing",
              "no regressions in existing tests",
              "tests not weakened to pass",
            ],
            verification: lastVerification,
            lastFailingTests,
            filesWritten: ctx.filesWritten ?? [],
            baseline: ctx.baseline,
            journal: sharedRoutingJournal(),
            modelReviewTransport: tribunalTransport,
          });
        }
        const verdict = evaluateCompletion({ claimedDone: true, verification: lastVerification });
        const tribunalBlocks = lastTribunal != null && lastTribunal.verdict === "fail";
        if (!verdict.accepted || tribunalBlocks) {
          completionRejections++;
          const rejectionReason = tribunalBlocks
            ? `tribunal FAIL (${lastTribunal!.roles.filter((r) => r.status === "fail").map((r) => r.role).join(", ")}): ${lastTribunal!.roles.flatMap((r) => r.findings.filter((f) => f.severity === "block").map((f) => f.detail)).join("; ")}`
            : verdict.reason;
          sharedRoutingJournal().append({
            id: newJournalId(),
            at: new Date().toISOString(),
            kind: "completion-rejected",
            taskSummary: task.slice(0, 200),
            level: runLevel,
            model: usedModel,
            reason: `${rejectionReason} (rejection ${completionRejections}/${intelligence.stall.maxCompletionRejections})`,
          });
          if (completionRejections > intelligence.stall.maxCompletionRejections || i >= effectiveSteps - 1) {
            recordFailurePatternOnce();
            emitGlobalHook("agent.turn.end", { role, model: usedModel, degraded: "completion-rejected" });
            return withFallbacks({
              role,
              model: usedModel,
              output: `[RA: completion rejected ${completionRejections}× — ${rejectionReason}. The task is NOT verified complete.]${lastTribunal ? `\n${formatTribunalVerdict(lastTribunal)}` : ""}${lastVerification.output ? `\nVerification output:\n${lastVerification.output}` : ""}\n${tool.note || last}`,
              status: "partial",
            });
          }
          messages.push({
            role: "user",
            content: `Completion rejected: ${rejectionReason}.${lastTribunal ? `\n${formatTribunalVerdict(lastTribunal)}` : ""}${lastVerification.output ? `\nVerification output:\n${lastVerification.output}` : ""}\nFix the failing verification/tribunal findings with tools, then return DONE again. Claiming success while independent review fails is not completion.`,
          });
          continue;
        }
        // Verified: close the escalation/memory loop and return the
        // knowledge to local (M4). Experience is recorded only from
        // independently-verified outcomes (method command/test-evidence).
        const verifiedIndependently = lastVerification.method !== "none";
        if (pendingEscalation) {
          recordEscalationOutcome(sharedRoutingJournal(), {
            escalationId: pendingEscalation.journalId,
            taskSummary: task,
            level: runLevel,
            model: usedModel,
            resolved: true,
            detail: `escalation resolved: local agent implemented mentor guidance and independent verification passed (${lastVerification.detail})`,
          });
          const rec = mentorEscalations.find((e) => e.journalId === pendingEscalation!.journalId);
          if (rec) rec.resolved = true;
        }
        if (experienceStore && verifiedIndependently && !experienceRecorded && (pendingEscalation || pendingMemory || failuresSeen > 0)) {
          try {
            const dom = stallTracker.dominantFingerprint();
            const strategy = pendingEscalation?.strategy ?? pendingMemory?.strategy ?? `local recovery after ${failuresSeen} failed attempt(s)`;
            const { record } = experienceStore.recordVerified({
              problemCategory: dom?.fp.cls ?? "task-completion",
              description: task.slice(0, 500),
              ...(dom ? { fingerprint: dom.fp.hash, fingerprintClass: dom.fp.cls } : {}),
              rootCause: pendingEscalation?.rootCause ?? (dom ? `failure fingerprint ${dom.fp.hash} (${dom.fp.cls}): ${dom.fp.signature.slice(0, 200)}` : "resolved locally after failed attempts"),
              failedStrategies: [...attemptedStrategies],
              successfulStrategy: strategy,
              verifiedSolution: (tool.note || last).slice(0, 2000),
              testProcedure: intelligence.verification.command ?? `independent verification (${lastVerification.method}): ${lastVerification.detail}`,
              modelUsed: usedModel,
              evidenceRefs: [runRecordId, ...(pendingEscalation ? [pendingEscalation.journalId] : []), ...(pendingMemory ? [pendingMemory.experienceId] : [])],
              verification: { testsPassed: true, method: lastVerification.method, detail: lastVerification.detail },
              projectScope: ctx.cwd,
              reusability: "project",
              provenance: { source: pendingEscalation ? "mentor-escalation-verified" : pendingMemory ? "memory-hit-verified" : "local-recovery-verified", taskSummary: task.slice(0, 200), model: usedModel, runId: runRecordId },
            });
            experienceRecorded = record.id;
          } catch { /* experience recording never breaks a verified run */ }
        }
        pendingEscalation = null;
        pendingMemory = null;
      }
      // P4.4 self-review: profiles with selfReview always/on-failure get
      // one review turn before DONE is accepted (when steps remain).
      if (
        i < effectiveSteps - 1 &&
        selfReviewDue(harness.profile, {
          mutations: ctx.mutations!.count - initialWrites,
          toolErrors,
          reviewsDone,
        })
      ) {
        reviewsDone++;
        messages.push({
          role: "user",
          content: `Self-review (harness ${harness.profile.id}, self-review ${harness.profile.retry.selfReview}): before finishing, re-read the files you changed, run the relevant checks with tools, and fix any defect you find. Then return DONE again with your summary.`,
        });
        continue;
      }
      // Native Stop gate (P4.8): a blocking Stop hook refuses completion
      // and the agent continues with the reason; the runtime loop guard
      // caps refusals at 3 per task. On the final step there is no room
      // to continue, so the block is annotated instead of honored.
      if (hooks.hasHooks("Stop")) {
        const stop = await hooks.fireStop({
          agent: { role, model: res.model, harnessProfile: harness.profile.id },
          result: { status: "done", summary: summarize(tool.note || last) },
          budget: ledger ? { tokensUsed: ledger.usedTokens(messages), tokensRemaining: ledger.remaining(messages), contextPressure: ledger.pressure(messages) } : undefined,
          nodeId: currentScope()?.node?.id,
        });
        if (stop.blocked && i < effectiveSteps - 1) {
          messages.push({
            role: "user",
            content: `A Stop hook ('${stop.blockedBy}') blocked completion: ${stop.reason ?? "denied"}. Address it with tools, then return DONE again with your summary.`,
          });
          continue;
        }
        if (stop.blocked) {
          emitGlobalHook("agent.turn.end", { role, model: res.model });
          rootOutput = `${tool.note || last}\n[RA: Stop hook '${stop.blockedBy}' blocked completion (${stop.reason ?? "denied"}) but no steps remain — completing]`;
          return withFallbacks({ role, model: res.model, output: rootOutput });
        }
        if (stop.guardExhausted) {
          emitGlobalHook("agent.turn.end", { role, model: res.model });
          rootOutput = `${tool.note || last}\n${stop.annotations.join("\n")}`;
          return withFallbacks({ role, model: res.model, output: rootOutput });
        }
      }
      emitGlobalHook("agent.turn.end", { role, model: res.model });
      rootOutput = tool.note || last;
      return withFallbacks({ role, model: res.model, output: rootOutput });
    }
    if (tool.note) {
      messages.push({ role: "user", content: `Tool result:\n${tool.note}\nContinue your assigned role using only permitted tools. Return DONE with your summary when finished.` });
      if (i === effectiveSteps - 1) {
        // Adaptive runs under context pressure checkpoint instead of dying —
        // a continuation run picks up from the handoff packet.
        const pressured = lowWarned || (ledger?.pressure(messages) ?? "ok") !== "ok";
        if (adaptive && pressured) return checkpoint("step-limit");
        // F4 (Wave 3c): advisory stages (pipeline planner/review roles) degrade
        // to the last model output instead of throwing — a wandering weak model
        // on a tiny budget downgrades the stage, never aborts the whole run.
        if (opts.softStepLimit) {
          emitGlobalHook("agent.turn.end", { role, model: usedModel, degraded: "step-limit" });
          return withFallbacks({
            role, model: usedModel,
            output: `[RA: ${effectiveSteps}-step limit reached — partial output]${last ? `\n${last}` : ""}`,
            status: "partial",
          });
        }
        recordFailurePatternOnce();
        throw new Error(`Agent ${role} reached its ${effectiveSteps}-step limit before finishing. Last tool result: ${tool.note.slice(0, 200)}`);
      }
      continue;
    }
    break;
  }
  emitGlobalHook("agent.turn.end", { role, model: usedModel });
  rootOutput = last;
  return withFallbacks({ role, model: usedModel, output: last });
  }
}

import { SubagentTree } from "./tui/tree.ts";

/** Track subagent spawns for TUI tree display. */
export function createSubagentTracker(): SubagentTree {
  return new SubagentTree();
}

export async function runOrchestratorTurn(
  userText: string,
  config: RaConfig,
  ctx: ToolContext,
  runOpts: RunTaskAgentOptions = {},
): Promise<string> {
  // W1-m: same entry bound as runTaskAgent — hostile shapes refuse by
  // name instead of raw-throwing (null userText/ctx/runOpts) or
  // executing a shortcut tool before crashing on a bogus callback.
  const unreadable = runEntryUnreadable("ptah", userText, config, ctx, {}, runOpts);
  if (unreadable) {
    throw new Error(`unreadable ${unreadable === "task" ? "user text" : unreadable}; turn refused before any model call or tool execution`);
  }
  const env = loadEnv(ANUBIS_HOME);

  // P11.2 residual: direct read/list shortcuts are executed tools —
  // record them on the turn like any other tool call. A shortcut tool
  // failure (e.g. path escaping the project) returns as an Error:
  // string like every other lane, never a raw throw.
  const shortcut = async (tool: "read" | "list", run: () => Promise<string>): Promise<string> => {
    let out: string;
    try {
      out = await run();
    } catch (e) {
      out = `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
    runOpts.onEvent?.({ type: "step.tool", step: 0, tool, status: out.startsWith("Error:") ? "error" : "done", observation: out.slice(0, 4000) });
    return out;
  };
  if (userText.startsWith("read ")) {
    return shortcut("read", () => tools.toolRead(ctx, userText.slice(5).trim()));
  }
  if (/^ls(?:\s|$)/.test(userText) || userText === "list") {
    return shortcut("list", () => tools.listDir(ctx, userText.replace(/^ls\s*/, "") || "."));
  }

  // Assistant lane (plan step 2): conversational/research asks take a cheap
  // single-shot path — no repo scan, no ptah pipeline — with read-only tools.
  // Edit-intent verbs route to the coding pipeline below instead.
  const lane = resolveLane(userText);

  // Coding / create tasks → ptah tool loop (edit intent, file+failure context,
  // or debug cues — a superset of the old create/write/make/build verb list)
  if (lane.lane === "coding") {
    let modelTag = "local";
    let output = "";
    try {
      const r = await runTaskAgent("ptah", userText, config, ctx, env, runOpts);
      modelTag = r.model;
      output = r.output;
    } catch (e) {
      output = `Error: ${String(e)}`;
    }
    return `## ptah (${modelTag})\n${output}`;
  }

  // Assistant lane (plan step 2): conversational/research asks answered
  // directly on the small model — no repo scan, no forced plan phase, no
  // subagents/MoA. Read-only tools (read/search/web) stay available in a
  // small tool loop; WRITE/EDIT/BASH are gated via assistantCapabilities.
  return runAssistantTurn(userText, config, ctx, env, lane.reason, runOpts.images, runOpts.onEvent);
}

/** One assistant-lane turn: conversational system prompt + read-only tool loop. */
async function runAssistantTurn(
  userText: string,
  config: RaConfig,
  ctx: ToolContext,
  env: Record<string, string>,
  laneReason: string,
  images?: import("../../anubis/src/ollama.ts").ChatImage[],
  onEvent?: (event: AgentRunEvent) => void,
): Promise<string> {
  return withAgentRun({ limits: config.agent_limits, tree: activeTracker, signal: ctx.signal, renderer: activeStreamRenderer }, () =>
    withAgentScope("general", userText, async scope => {
      installIntelligencePolicy(config); // P7: gateway armed for assistant turns too
      emitGlobalHook("agent.turn.start", { role: "general", task: userText, lane: "assistant", reason: laneReason });
      // Imported UserPromptSubmit handlers (Wave B) — same guard as task turns.
      const promptGuard = await runImportedHooksFor("tui.prompt.append", { prompt: userText, cwd: ctx.cwd }, ctx.cwd);
      if (promptGuard.blocked) {
        emitGlobalHook("agent.turn.end", { role: "general", lane: "assistant", blocked: "imported hook" });
        return `Error: imported hook blocked the prompt: ${promptGuard.reason ?? "denied"}`;
      }
      // Native lifecycle hooks (P4.8) in the assistant lane: same gates
      // as task turns (prompt, tool, stop), one runtime per turn.
      const hooks = buildHookRuntime(config, {
        sessionId: scope.node?.id ?? newHookSessionId(),
        projectRoot: ctx.cwd,
        emitTree: daemonHookTreeEmitter(),
      });
      if (hooks.hasHooks("UserPromptSubmit")) {
        const submitted = await hooks.fire("UserPromptSubmit", {
          prompt: { summary: summarize(userText) },
          agent: { role: "general" },
          nodeId: scope.node?.id,
        });
        if (submitted.blocked) {
          emitGlobalHook("agent.turn.end", { role: "general", lane: "assistant", blocked: "hook" });
          return `Error: hook '${submitted.blockedBy}' blocked the prompt: ${submitted.reason ?? "denied"}`;
        }
      }
      const { client, model } = await pickClientForModel(resolveAssistantModel(config), env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
      if (scope.node) scope.node.model = model;
      // ponytail: short asks are single-shot (1 model call + up to 2 tool
      // rounds); deep research naturally spills to the coding pipeline via
      // edit-verb routing or RA_LANE=coding. Ceiling is deliberate — a
      // general assistant turn should never need 16 steps.
      const capabilities = assistantCapabilities(config, ctx.capabilities);
      // P4.4: the assistant lane's small model also runs under its profile.
      const aHarness = resolveRunHarness(model);
      // Assistant lane has no run-level totals surface (bench forces the
      // ptah pipeline); its repair streak stays local to the turn.
      const aRepairState = newRepairRunState();
      const hint = buildToolHint(ASSISTANT_TOOLS, [], aHarness.profile);
      const system = `${assistantSystemPrompt(ctx.cwd)}\n${hint}`;
      const aCtx: ToolContext = { ...ctx, capabilities };
      const messages: Array<{ role: "system" | "user" | "assistant"; content: string; images?: import("../../anubis/src/ollama.ts").ChatImage[] }> = [
        { role: "system", content: system },
        ...(ctx.history ?? []),
        { role: "user", content: userText, ...(images?.length ? { images } : {}) },
      ];
      let last = "";
      // Small tool loop: the model may fetch (READ/WEBFETCH/WEBSEARCH/…) then
      // answer. Cap at 3 model calls — an assistant turn is bounded by design.
      for (let i = 0; i < 3; i++) {
        const res = await withRetry(() => client.nativeChatStream(model, messages, {
          temperature: aHarness.profile.temperature,
          signal: reserveCall(),
          onToken: scopedRenderer(),
        }), transientRetriesFor(aHarness.profile));
        // P6.4: blank completions carry the typed blank-reply class
        // in every lane (the assistant lane is single-turn bounded,
        // so it names the class and stops rather than streaking).
        if (!res.content.trim()) throw blankReplyError(model, 1, BLANK_REPLY_BOUND);
        // Extended-thinking channel (Anthropic parity): same one-line marker
        // as the coding loop; thinking stays out of the visible answer.
        if (res.thinking) scopedRenderer()?.(`\x1b[2m· thinking (${Math.ceil(res.thinking.length / 4)} tokens)\x1b[0m\n`);
        recordChatUsage(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, {
          in: messages.reduce((n, m) => n + m.content.length, 0),
          out: res.content.length,
        }, ctx.cwd, aHarness.profile.id);
        recordLaneFromChat(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, {
          in: messages.reduce((n, m) => n + m.content.length, 0),
          out: res.content.length,
        }, undefined, res.rateLimit);
        recordSpend(res.reportedModel ?? res.model, client, res.usage, {
          in: messages.reduce((n, m) => n + m.content.length, 0),
          out: res.content.length,
        });
        messages.push({ role: "assistant", content: res.content });
        last = res.content;
        const tool = await execToolBlock(aCtx, res.content, config, null, undefined, [], undefined, { profile: aHarness.profile, repairState: aRepairState, hooks, hookAgent: { role: "general", model: res.model } });
        // P11.2 residual: assistant-lane tool calls record on the
        // turn exactly like coding-loop ones (DONE is completion).
        if (onEvent) {
          const verb = res.content.trim().match(TOOL_VERB_RE)?.[1]?.toLowerCase();
          if (verb && verb !== "done") onEvent({ type: "step.tool", step: i, tool: verb, status: tool.note.startsWith("Error:") ? "error" : "done", observation: tool.note.slice(0, 4000) });
        }
        if (tool.done) {
          // Native Stop gate (P4.8): block → continue with the reason
          // (loop guard caps refusals; the 3-call lane cap bounds it too).
          if (hooks.hasHooks("Stop")) {
            const stop = await hooks.fireStop({
              agent: { role: "general", model: res.model, harnessProfile: aHarness.profile.id },
              result: { status: "done", summary: summarize(tool.note || last) },
              nodeId: scope.node?.id,
            });
            if (stop.blocked && i < 2) {
              messages.push({ role: "user", content: `A Stop hook ('${stop.blockedBy}') blocked completion: ${stop.reason ?? "denied"}. Address it, then return DONE again.` });
              continue;
            }
          }
          const out = tool.note || last;
          emitGlobalHook("agent.turn.end", { role: "general", model: res.model, lane: "assistant" });
          if (hooks.hasHooks("TaskComplete")) {
            await hooks.fire("TaskComplete", {
              agent: { role: "general", model: res.model, harnessProfile: aHarness.profile.id },
              result: { status: "done", summary: summarize(out) },
              nodeId: scope.node?.id,
            });
          }
          return `## general (${res.model})\n${out}`;
        }
        if (tool.note) {
          messages.push({ role: "user", content: `Tool result:\n${tool.note}\nContinue answering the user. Return DONE with your answer when finished.` });
          continue;
        }
        // Plain reply with no tool call: the answer itself.
        emitGlobalHook("agent.turn.end", { role: "general", model: res.model, lane: "assistant" });
        return `## general (${res.model})\n${last}`;
      }
      emitGlobalHook("agent.turn.end", { role: "general", model, lane: "assistant" });
      return `## general (${model})\n${last}`;
    }));
}

// ---- MoA aggregation (Phase 0.6) ----

export interface MoAResult {
  role: string;
  model: string;
  output: string;
}

const FILE_RE = /(?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|py|go|rs|md|json|html|css|ya?ml)\b/g;

/**
 * Heuristic disagreement detection across role outputs: conflicting file
 * targets, or some roles erroring while others succeed. Pure — unit-tested.
 */
export function surfaceDisagreements(results: MoAResult[]): string[] {
  // W1-m: unreadable input yields no notes, never a raw throw;
  // unreadable entries are skipped, readable ones judged as before.
  if (!Array.isArray(results)) return [];
  try {
    results = results.filter((r) => typeof r === "object" && r !== null
      && typeof r.role === "string" && typeof r.output === "string");
  } catch {
    return [];
  }
  const notes: string[] = [];
  const fileSets = results.map((r) => ({
    role: r.role,
    files: [...new Set((r.output.match(FILE_RE) ?? []).map((f) => f.replace(/^\.\//, "")))],
    errored: /\b(error|failed|cannot|unable)\b/i.test(r.output),
  }));
  const allFiles = new Set(fileSets.flatMap((f) => f.files));
  const contested = [...allFiles].filter((file) => {
    const touchers = fileSets.filter((f) => f.files.includes(file)).map((f) => f.role);
    return touchers.length > 0 && touchers.length < results.length && results.length > 1;
  });
  for (const file of contested.slice(0, 5)) {
    const touchers = fileSets.filter((f) => f.files.includes(file)).map((f) => f.role);
    notes.push(`${file}: only ${touchers.join(", ")} considered it`);
  }
  const errored = fileSets.filter((f) => f.errored).map((f) => f.role);
  const ok = fileSets.filter((f) => !f.errored).map((f) => f.role);
  if (errored.length && ok.length) {
    notes.push(`${errored.join(", ")} reported failures while ${ok.join(", ")} succeeded`);
  }
  return notes;
}

/** Synthesize MOA role outputs into one answer via the small model. */
export async function aggregateMoa(task: string, results: MoAResult[], config: RaConfig): Promise<string> {
  // W1-m: refuse unreadable shapes by name before any model call
  // (null task/results previously reached the provider; null config
  // raw-threw on agent_limits).
  const rec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  let moaUnreadable = typeof task !== "string" || !rec(config) || !Array.isArray(results);
  if (!moaUnreadable) {
    try {
      moaUnreadable = (results as MoAResult[]).some((r) => !rec(r) || typeof r.role !== "string"
        || typeof r.model !== "string" || typeof r.output !== "string");
    } catch {
      moaUnreadable = true;
    }
  }
  if (moaUnreadable) {
    throw new Error("unreadable MoA aggregation arguments; synthesis refused before any model call");
  }
  return withAgentRun({ limits: config.agent_limits, tree: activeTracker }, () => withAgentScope("synthesis", task, async scope => {
  installIntelligencePolicy(config); // P7: gateway armed for MoA synthesis too
  const env = loadEnv(ANUBIS_HOME);
  const { client, model } = await pickClientForModel(resolveAssistantModel(config), env, config.provider as Record<string, import("../../anubis/src/ollama.ts").ProviderDef> | undefined);
  const { buildAggregatePrompt } = await import("../../anubis/src/aggregator.ts");
  const prompt = buildAggregatePrompt(
    task,
    results.map((r) => ({ role: r.role, model: r.model, output: r.output })),
  );
  scope.node && (scope.node.model = model);
  // P4.4: synthesis sampling/retries come from the model's harness profile.
  const synthHarness = resolveRunHarness(model);
  const res = await withRetry(() => client.nativeChatStream(model, [
    {
      role: "system",
      content:
        "You are the RA Mixture-of-Agents aggregator. Merge the role outputs into one coherent, correct answer to the task. Resolve conflicts by preferring the most defensible output. Merge without duplication; do not mention the aggregation process.",
    },
    { role: "user", content: prompt },
  ], { temperature: synthHarness.profile.temperature, signal: reserveCall() }), transientRetriesFor(synthHarness.profile));
  recordChatUsage(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, {
    in: prompt.length,
    out: res.content.length,
  }, undefined, synthHarness.profile.id);
  recordLaneFromChat(res.reportedModel ?? res.model, client.kind === "cloud", res.usage, {
    in: prompt.length,
    out: res.content.length,
  }, undefined, res.rateLimit);
  recordSpend(res.reportedModel ?? res.model, client, res.usage, {
    in: prompt.length,
    out: res.content.length,
  });
  const disagreements = surfaceDisagreements(results);
  const notes = disagreements.length
    ? `\n\nDisagreements:\n${disagreements.map((d) => `- ${d}`).join("\n")}`
    : "";
  return `## MoA synthesis (${res.model})\n${res.content}${notes}`;
  }));
}
