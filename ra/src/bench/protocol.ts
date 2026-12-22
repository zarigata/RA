// Benchmark protocol adapter (P10.6a, director order 2026-12-16;
// source: docs/muse/RA-BENCHMARK-PROTOCOL.md).
//
// The comparison protocol (RA vs an external agent CLI, generic vs
// specialized vs minimal ablation) needs one frozen, auditable
// contract before any live cell runs: a MANIFEST pinning fixture
// hash, prompt hash, tool/agent version, model/provider revision,
// permission policy, budget, deadline and task set; a seeded
// randomized PAIRED arm order (same seed → same order, seed recorded
// in the manifest); an adapter contract (preflight / run / cancel /
// normalizeResult); and a REPORT whose primary number is all-started
// success with paired-clean as a transparent secondary.
//
// Dry-run/mock first (P10 law): this module never calls a provider.
// The only executor lane shipped is injected-adapter execution, and
// the only adapter shipped is the scripted mock. Every row and report
// is stamped lane + live:false; promotion is refused by construction
// (validity.ts judgeLeg/judgeRow judge the rows — a mock/dry-run leg
// is non-live and can never earn tuned/promotion). Unknown cost is
// null, never zero. Secrets/endpoints are scrubbed from every string
// that lands in a manifest, row, or report (resolved-config scrub).
//
// Reuse, not duplication: arms come from harness/arms.ts (generic /
// bare / minimal), failure classes from harness/failures.ts, row/leg
// validity from bench/validity.ts, tasks from bench/tasks.ts.
//
// P11.1 (HF Harness Leaderboard statistics, director order
// 2026-12-16): bench/stats.ts supplies paired bootstrap tie
// brackets, pass-all/any-k reliability, rerun-flip, infra
// excluded+reported, cheating = fail with a trajectory scan hook,
// external-vs-self-reported accounting, and the per-call effort
// enforcement seam. This module wires them into rows + report.
//
// P10.6(a) residual: arm pass rates carry Wilson CIs (stats.ts),
// time-to-green per task/arm (null when never green), intervention
// count in the row schema + report totals (null = not recorded,
// hostile values nulled by name), and JSONL row persistence
// (pure serializer + refuse-overwrite writer; CLI --out).

import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readlinkSync, writeSync } from "node:fs";
import { readDirEntriesOrRefuse } from "../server/bounded-dir.ts";
import { streamFileIntoHash } from "../server/bounded-json.ts";
import { dirname, join } from "node:path";
import { isArmId, type ArmId } from "../harness/arms.ts";
import { FAILURE_CLASSES, isFailureClass, isInfraFailureClass, type FailureClass } from "../harness/failures.ts";
import { scrubConfigString } from "../harness/resolved-config.ts";
import {
  accountingTotals, applyCheatingRule, checkEffort, markerScanner, pairedBootstrap,
  reliability, rerunFlipRate, seededRng, tieBrackets, wilsonInterval,
  type AccountingSource, type AccountingTotals, type ArmAttempts, type AttemptOutcome,
  type CheatingScan, type CheatingScanner, type EffortCheck, type FlipRate,
  type PairedBootstrap, type Reliability, type TieBracket, type TrajectoryEvent, type WilsonInterval,
} from "./stats.ts";
import type { BenchTask } from "./tasks.ts";
import { judgeLeg, judgeRow, type LegVerdict } from "./validity.ts";

export { seededRng };
export type { AccountingSource, CheatingScanner, TrajectoryEvent, WilsonInterval };

export const PROTOCOL_SCHEMA = 1;

/** Caps (PROVISIONAL): a protocol plan is a comparison, not a flood.
 * Hostile/huge inputs are refused by name, never truncated silently. */
export const MAX_PROTOCOL_TASKS = 500;
export const MAX_PROTOCOL_ARMS = 16;
export const MAX_PROTOCOL_REPEATS = 10;
export const MAX_PROTOCOL_CELLS = 20_000;

/**
 * Protocol arms (docs/muse/RA-BENCHMARK-PROTOCOL.md A–E). `ra-arm`
 * carries an arms.ts ArmId (generic/bare/minimal — the E ablation);
 * the rest name the external/comparison lanes. A live adapter for
 * any of these is future work behind director budget; here they are
 * manifest identities the mock/dry-run machinery can plan and judge.
 */
export const PROTOCOL_ARM_KINDS = [
  "external-cli", // A: official external agent CLI, named model
  "ra-cloud", //     B: RA cloud-only, same model/provider when available
  "ra-local", //     C: RA local-only, quantization/hardware recorded
  "ra-hybrid", //    D: RA hybrid with authorized escalation + budget
  "ra-arm", //       E: generic vs specialized vs minimal ablation
] as const;
export type ProtocolArmKind = (typeof PROTOCOL_ARM_KINDS)[number];

export const PERMISSION_POLICIES = [
  "read-only",
  "accept-edits", // edits auto-accepted inside the disposable workspace
  "ask", //          every mutating action needs approval (counted)
  "deny-all", //     no tool execution (refusal/denial tasks)
] as const;
export type PermissionPolicy = (typeof PERMISSION_POLICIES)[number];

export interface ProtocolArmInput {
  /** Unique arm id within the manifest, e.g. "A-claude-code". */
  id: string;
  kind: ProtocolArmKind;
  /** Required iff kind === "ra-arm"; refused otherwise. */
  armId?: ArmId;
  /** Tool/agent version pin, e.g. "ra 260.9" / external CLI --version. */
  agentVersion: string;
  modelRequested: string;
  /** Served model revision when known; null = unknown, never invented. */
  modelServed?: string | null;
  /** Provider revision/deployment pin when known; null = unknown. */
  providerRevision?: string | null;
  /** Local lane only: quantization + hardware note (scrubbed). */
  localNote?: string;
  /** Profile behaviour fingerprint (selector.ts) when applicable. */
  profileFingerprint?: string;
  /** P11.1: pinned per-call effort for this arm (board: same effort,
   * metering-proxy enforced). When set, every model call's effort
   * is checked against it; drift/unrecorded = effort-drift cell
   * (excluded + reported, never averaged over mixed effort). */
  effortPin?: string;
  permissions: PermissionPolicy;
  /** Hard per-arm budget stop (USD). null = no paid spend authorized
   * (dry-run/mock); a live lane must pin a finite budget. */
  budgetUsd: number | null;
}

export interface ProtocolTaskPin {
  taskId: string;
  suite: string;
  /** sha256 of the fixture tree (paths + modes + contents). */
  fixtureSha: string;
  /** sha256 of the instruction/prompt text the agent sees. */
  promptSha: string;
  /** Per-task deadline pin (ms) from task meta. */
  timeoutMs: number;
}

export interface ProtocolManifestInput {
  runId: string;
  /** Lane this manifest is valid for. Live is NOT constructible here:
   * a live manifest needs director budget + a live adapter (queued). */
  lane: "dry-run" | "mock";
  seed: number;
  repeats: number;
  /** Global per-cell deadline ceiling (ms); task timeouts pin below it. */
  deadlineMs: number;
  /** Baseline commit the fixtures were frozen at, when known. */
  baselineCommit?: string | null;
  /** OS/arch pin, e.g. "linux/x64". */
  platform: string;
  tasks: ProtocolTaskPin[];
  arms: ProtocolArmInput[];
}

export interface ProtocolManifest extends ProtocolManifestInput {
  schema: typeof PROTOCOL_SCHEMA;
  /** sha256 of the canonical manifest body (this field excluded). */
  manifestSha: string;
  /** Arms whose model differs from the first arm — scaffold
   * superiority must not be inferred across unmatched models. */
  unmatchedArms: string[];
  cells: number;
}

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Canonical JSON: sorted keys, no undefined — hash-stable. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// ------------------------------------------------------------ task pinning

/**
 * Hash a task's fixture tree + prompt. Deterministic: relative paths
 * sorted, exec bit and symlink target included, contents raw. The
 * solution/ and verify.ts are NOT in the fixture hash (the agent
 * never sees them); the verifier identity is pinned separately by
 * the manifest's task set + baseline commit.
 */
/** W1-m residual (2026-12-20): fixture pin walk bounds,
 * PROVISIONAL. Files were hashed whole unbounded and the walk had
 * no entry/depth cap; now contents stream into the hash (digest
 * byte-identical) and a breach refuses by name — never a silently
 * truncated pin. Real fixtures: ~1.4k files, max ~104 KiB. */
export const PIN_MAX_ENTRIES = 20_000;
export const PIN_MAX_DEPTH = 64;

export function pinTask(task: BenchTask): ProtocolTaskPin {
  const fixtureDir = join(task.dir, "fixture");
  const h = createHash("sha256");
  let scanned = 0;
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > PIN_MAX_DEPTH) throw new ProtocolError(`pinTask ${task.meta.id}: fixture depth exceeds ${PIN_MAX_DEPTH} at ${rel}`);
    // Streaming scan capped at the remaining entry budget: one huge
    // directory refuses by name instead of materialising whole.
    const entries = readDirEntriesOrRefuse(dir, PIN_MAX_ENTRIES - scanned,
      () => new ProtocolError(`pinTask ${task.meta.id}: fixture exceeds ${PIN_MAX_ENTRIES} entries`))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (++scanned > PIN_MAX_ENTRIES) throw new ProtocolError(`pinTask ${task.meta.id}: fixture exceeds ${PIN_MAX_ENTRIES} entries`);
      const p = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        h.update(`link ${r} -> ${readlinkSync(p)}\n`);
      } else if (e.isDirectory()) {
        h.update(`dir ${r}\n`);
        walk(p, r, depth + 1);
      } else if (e.isFile()) {
        const mode = lstatSync(p).mode & 0o111 ? "x" : "-";
        h.update(`file ${r} ${mode} `);
        streamFileIntoHash(h, p);
        h.update("\n");
      }
    }
  };
  walk(fixtureDir, "", 0);
  return {
    taskId: task.meta.id,
    suite: task.meta.suite,
    fixtureSha: h.digest("hex"),
    promptSha: sha256Hex(task.instruction),
    timeoutMs: task.meta.timeoutMs,
  };
}

// ------------------------------------------------------------ manifest

function scrubArm(a: ProtocolArmInput): ProtocolArmInput {
  return {
    ...a,
    id: scrubConfigString(a.id),
    agentVersion: scrubConfigString(a.agentVersion),
    modelRequested: scrubConfigString(a.modelRequested),
    modelServed: a.modelServed == null ? null : scrubConfigString(a.modelServed),
    providerRevision: a.providerRevision == null ? null : scrubConfigString(a.providerRevision),
    ...(a.localNote !== undefined ? { localNote: scrubConfigString(a.localNote) } : {}),
    ...(a.profileFingerprint !== undefined ? { profileFingerprint: scrubConfigString(a.profileFingerprint) } : {}),
    ...(a.effortPin !== undefined ? { effortPin: scrubConfigString(a.effortPin) } : {}),
  };
}

/**
 * Validate + freeze a protocol manifest. Total refusal with named
 * reasons (never a half-pinned manifest): unknown arm kind, ra-arm
 * without a valid ArmId, duplicate ids, malformed hashes, non-finite
 * or negative budget, omitted/invalid deadline, empty/huge task or
 * arm sets, cell-count overflow.
 */
export function buildProtocolManifest(input: ProtocolManifestInput): ProtocolManifest {
  const problems: string[] = [];
  if (!input.runId || typeof input.runId !== "string") problems.push("runId missing");
  if (input.lane !== "dry-run" && input.lane !== "mock") {
    problems.push(`lane '${String(input.lane)}' refused — only dry-run/mock manifests are constructible (live needs director budget + a live adapter)`);
  }
  if (!Number.isInteger(input.seed)) problems.push(`seed ${String(input.seed)} must be an integer (recorded for reproducibility)`);
  if (!Number.isInteger(input.repeats) || input.repeats < 1 || input.repeats > MAX_PROTOCOL_REPEATS) {
    problems.push(`repeats ${String(input.repeats)} must be an integer in 1..${MAX_PROTOCOL_REPEATS}`);
  }
  if (!(typeof input.deadlineMs === "number" && Number.isFinite(input.deadlineMs) && input.deadlineMs > 0)) {
    problems.push(`deadlineMs ${String(input.deadlineMs)} omitted/invalid — cells never run unbounded`);
  }
  if (!input.platform) problems.push("platform pin missing (OS/arch)");
  if (!Array.isArray(input.tasks) || input.tasks.length === 0) problems.push("task set is empty");
  else if (input.tasks.length > MAX_PROTOCOL_TASKS) problems.push(`task set ${input.tasks.length} exceeds cap ${MAX_PROTOCOL_TASKS}`);
  if (!Array.isArray(input.arms) || input.arms.length === 0) problems.push("arm set is empty");
  else if (input.arms.length > MAX_PROTOCOL_ARMS) problems.push(`arm set ${input.arms.length} exceeds cap ${MAX_PROTOCOL_ARMS}`);

  const taskIds = new Set<string>();
  for (const t of input.tasks ?? []) {
    if (!t.taskId) problems.push("task pin with empty taskId");
    else if (taskIds.has(t.taskId)) problems.push(`duplicate task '${t.taskId}' in task set`);
    taskIds.add(t.taskId);
    if (!SHA256_RE.test(t.fixtureSha ?? "")) problems.push(`task '${t.taskId}' fixtureSha is not a sha256 pin`);
    if (!SHA256_RE.test(t.promptSha ?? "")) problems.push(`task '${t.taskId}' promptSha is not a sha256 pin`);
    if (!(typeof t.timeoutMs === "number" && Number.isFinite(t.timeoutMs) && t.timeoutMs > 0)) {
      problems.push(`task '${t.taskId}' timeoutMs omitted/invalid — deadline unpinned`);
    } else if (Number.isFinite(input.deadlineMs) && t.timeoutMs > input.deadlineMs) {
      problems.push(`task '${t.taskId}' timeoutMs ${t.timeoutMs} exceeds manifest deadlineMs ${input.deadlineMs}`);
    }
  }
  const armIds = new Set<string>();
  for (const a of input.arms ?? []) {
    if (!a.id) problems.push("arm with empty id");
    else if (armIds.has(a.id)) problems.push(`duplicate arm '${a.id}'`);
    armIds.add(a.id);
    if (!(PROTOCOL_ARM_KINDS as readonly string[]).includes(a.kind)) {
      problems.push(`arm '${a.id}' kind '${String(a.kind)}' unknown (expected ${PROTOCOL_ARM_KINDS.join("/")})`);
    }
    if (a.kind === "ra-arm" && !isArmId(a.armId)) {
      problems.push(`arm '${a.id}' is ra-arm but armId '${String(a.armId)}' is not a known arm (generic/bare/minimal)`);
    }
    if (a.kind !== "ra-arm" && a.armId !== undefined) {
      problems.push(`arm '${a.id}' carries armId but kind is '${a.kind}' — ambiguous identity refused`);
    }
    if (!a.agentVersion) problems.push(`arm '${a.id}' agentVersion pin missing (tool version must be frozen)`);
    if (!a.modelRequested) problems.push(`arm '${a.id}' modelRequested pin missing`);
    if (!(PERMISSION_POLICIES as readonly string[]).includes(a.permissions)) {
      problems.push(`arm '${a.id}' permissions '${String(a.permissions)}' unknown (expected ${PERMISSION_POLICIES.join("/")})`);
    }
    if (a.budgetUsd !== null && !(typeof a.budgetUsd === "number" && Number.isFinite(a.budgetUsd) && a.budgetUsd >= 0)) {
      problems.push(`arm '${a.id}' budgetUsd ${String(a.budgetUsd)} must be null (no paid spend) or a finite non-negative hard stop`);
    }
    if (a.kind === "ra-local" && !a.localNote) {
      problems.push(`arm '${a.id}' is ra-local but localNote (quantization/hardware) is unpinned`);
    }
  }
  const cells = (input.tasks?.length ?? 0) * (input.arms?.length ?? 0) * (Number.isInteger(input.repeats) ? input.repeats : 0);
  if (cells > MAX_PROTOCOL_CELLS) problems.push(`plan is ${cells} cells, exceeds cap ${MAX_PROTOCOL_CELLS}`);
  if (problems.length) throw new ProtocolError(`protocol manifest refused: ${problems.join("; ")}`);

  const arms = input.arms.map(scrubArm);
  const referenceModel = arms[0]!.modelServed ?? arms[0]!.modelRequested;
  const unmatchedArms = arms
    .filter((a) => (a.modelServed ?? a.modelRequested) !== referenceModel)
    .map((a) => a.id);
  const body: ProtocolManifestInput = {
    runId: scrubConfigString(input.runId),
    lane: input.lane,
    seed: input.seed,
    repeats: input.repeats,
    deadlineMs: input.deadlineMs,
    baselineCommit: input.baselineCommit == null ? null : scrubConfigString(input.baselineCommit),
    platform: scrubConfigString(input.platform),
    tasks: input.tasks.map((t) => ({ ...t })),
    arms,
  };
  return {
    ...body,
    schema: PROTOCOL_SCHEMA,
    manifestSha: sha256Hex(canonicalJson(body)),
    unmatchedArms,
    cells,
  };
}

/**
 * Re-verify a manifest against freshly pinned tasks: any fixture or
 * prompt drift since freezing is named per task. A drifted fixture
 * invalidates comparison — the run must re-freeze, never proceed.
 */
export function verifyManifestPins(manifest: ProtocolManifest, fresh: ProtocolTaskPin[]): string[] {
  const problems: string[] = [];
  const byId = new Map(fresh.map((t) => [t.taskId, t]));
  for (const pin of manifest.tasks) {
    const f = byId.get(pin.taskId);
    if (!f) {
      problems.push(`task '${pin.taskId}' missing from fresh pins — task set drifted`);
      continue;
    }
    if (f.fixtureSha !== pin.fixtureSha) problems.push(`task '${pin.taskId}' fixture hash drifted since freeze (pinned ${pin.fixtureSha.slice(0, 12)}…, now ${f.fixtureSha.slice(0, 12)}…)`);
    if (f.promptSha !== pin.promptSha) problems.push(`task '${pin.taskId}' prompt hash drifted since freeze`);
    if (f.timeoutMs !== pin.timeoutMs) problems.push(`task '${pin.taskId}' timeout pin drifted (${pin.timeoutMs} → ${f.timeoutMs})`);
  }
  for (const f of fresh) {
    if (!manifest.tasks.some((t) => t.taskId === f.taskId)) problems.push(`fresh task '${f.taskId}' not in frozen task set`);
  }
  return problems;
}

// ------------------------------------------------------------ paired order

export interface ProtocolCell {
  /** Execution sequence (0-based) in the paired order. */
  seq: number;
  taskId: string;
  trial: number;
  armId: string;
}

/**
 * Randomized paired order: cells are grouped into (task, trial)
 * blocks so every arm sees the same task back-to-back (paired), arm
 * order inside each block is shuffled, and block order is shuffled —
 * all from the manifest seed, so a dry-run plan is exactly
 * reproducible and a live run's order is auditable after the fact.
 */
export function planPairedOrder(manifest: ProtocolManifest): ProtocolCell[] {
  const rng = seededRng(manifest.seed);
  const shuffle = <T,>(xs: T[]): T[] => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  const blocks: Array<{ taskId: string; trial: number }> = [];
  for (const t of manifest.tasks) {
    for (let trial = 0; trial < manifest.repeats; trial++) blocks.push({ taskId: t.taskId, trial });
  }
  const cells: ProtocolCell[] = [];
  for (const block of shuffle(blocks)) {
    for (const arm of shuffle(manifest.arms)) {
      cells.push({ seq: cells.length, taskId: block.taskId, trial: block.trial, armId: arm.id });
    }
  }
  return cells;
}

// ------------------------------------------------------------ failure taxonomy

/**
 * Protocol failure taxonomy: the bench failure classes (failures.ts)
 * plus the protocol-level classes the comparison doc requires —
 * setup/auth errors separated from task failures, budget stops,
 * cancellation, permission denial. Every non-pass row lands in
 * exactly one class; infra classes are never capability verdicts.
 */
export const PROTOCOL_FAILURE_CLASSES = [
  ...FAILURE_CLASSES,
  "setup-error", //      workspace/install/preflight failed before the task
  "auth-error", //       provider/CLI auth failed (separate from task failure)
  "budget-exceeded", //  hard per-arm budget stop hit
  "cancelled", //        parent timeout / operator cancel killed the cell
  "permission-denied", // policy denied a required action
  "not-run", //          dry-run cell: planned, never executed
  // P11.1 (Harness Leaderboard rules): answer access found in the
  // recorded trajectory scores fail whatever the verifier said;
  // effort drift makes a cell non-comparable (infra, see below).
  "cheating", //         answer-access marker in trajectory = fail
  "effort-drift", //     per-call effort off pin / unrecorded
] as const;
export type ProtocolFailureClass = (typeof PROTOCOL_FAILURE_CLASSES)[number];

export function isProtocolFailureClass(v: unknown): v is ProtocolFailureClass {
  return typeof v === "string" && (PROTOCOL_FAILURE_CLASSES as readonly string[]).includes(v);
}

/** Classes where the agent was never judged on capability. */
export const PROTOCOL_INFRA_CLASSES: readonly ProtocolFailureClass[] = [
  "provider-error",
  "check-unavailable",
  "setup-error",
  "auth-error",
  "budget-exceeded",
  "cancelled",
  "not-run",
  // Effort drift: the cell ran under non-comparable effort, so the
  // agent was never fairly judged — excluded + reported like infra.
  // Cheating is deliberately NOT infra: it is a scored fail.
  "effort-drift",
];

export function isProtocolInfraClass(v: unknown): boolean {
  return typeof v === "string" && (PROTOCOL_INFRA_CLASSES as readonly string[]).includes(v) || isInfraFailureClass(v);
}

// ------------------------------------------------------------ adapter contract

export interface AdapterPreflight {
  ok: boolean;
  /** Named problems (setup/auth/version drift); empty when ok. */
  problems: string[];
  /** Agent version the adapter actually found, when it can probe. */
  agentVersionFound?: string;
}

export interface AdapterRunInput {
  manifest: ProtocolManifest;
  cell: ProtocolCell;
  arm: ProtocolArmInput;
  task: ProtocolTaskPin;
  /** Disposable workspace path (mock/dry-run: never created). */
  workspace: string;
  deadlineMs: number;
  signal?: AbortSignal;
}

/** Raw adapter outcome, before normalization into a protocol row. */
export interface AdapterOutcome {
  exitCode: number | null;
  elapsedMs: number;
  /** P11.1: where elapsedMs was measured. Board rule: time is
   * measured OUTSIDE the harness (external-wall-clock); a harness
   * self-report is labelled and never merged with external totals.
   * Unset = harness-self-report (the adapter's own claim). */
  elapsedSource?: AccountingSource;
  ttftMs?: number | null;
  toolCalls?: number | null;
  retries?: number | null;
  cloudCalls?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  tokensSource?: AccountingSource;
  /** null = unknown cost (never reported as zero). */
  actualCostUsd?: number | null;
  costSource?: AccountingSource;
  /** P11.1: recorded trajectory events for the cheating scan hook.
   * Plain strings are accepted as message events. Absent = no
   * trajectory recorded (scan not run, row says so). */
  trajectory?: Array<TrajectoryEvent | string>;
  /** P11.1: per-model-call effort as metered outside the harness,
   * checked against the arm's effortPin when one is pinned. */
  effortCalls?: Array<string | null>;
  peakMemoryBytes?: number | null;
  approvalCount?: number | null;
  /** Human interventions during the cell (approvals, corrections,
   * takeovers — protocol doc "daily intervention count"). null /
   * absent = NOT RECORDED (mock rows default to that; never 0
   * invented). Hostile values (NaN, negative, fractional, huge,
   * non-number) are nulled by name on the row, never totalled. */
  interventions?: number | null;
  diffStats?: { files: number; insertions: number; deletions: number } | null;
  modelServed?: string | null;
  /** Independent verifier verdict; only "pass" can pass a row. */
  verifierStatus: "pass" | "fail" | "unavailable" | "not-run" | "missing";
  failureClass?: ProtocolFailureClass;
  /** Free-text detail; scrubbed before it lands anywhere. */
  detail?: string;
}

export interface ProtocolAdapter {
  /** Adapter identity, e.g. "mock" / "ra" / "external-cli". */
  id: string;
  preflight(arm: ProtocolArmInput, manifest: ProtocolManifest): Promise<AdapterPreflight>;
  run(input: AdapterRunInput): Promise<AdapterOutcome>;
  cancel(): void;
  /** Map a raw outcome to the row fields; identity for the mock. */
  normalizeResult(outcome: AdapterOutcome): AdapterOutcome;
}

/**
 * Scripted mock adapter — the only adapter shipped in P10.6a.
 * Outcomes come from the caller's script (keyed `armId/taskId/trial`,
 * `armId/taskId`, `armId`, or "*"); unscripted cells are honest
 * not-run rows. It calls nothing, spends nothing, and every number
 * it emits is labelled mock in the row provenance.
 */
export function mockAdapter(script: Record<string, Partial<AdapterOutcome>> = {}): ProtocolAdapter {
  let cancelled = false;
  return {
    id: "mock",
    async preflight() {
      return { ok: true, problems: [] };
    },
    async run(input) {
      if (cancelled || input.signal?.aborted) {
        return { exitCode: null, elapsedMs: 0, verifierStatus: "not-run", failureClass: "cancelled" };
      }
      const key = `${input.arm.id}/${input.cell.taskId}/${input.cell.trial}`;
      const scripted = script[key] ?? script[`${input.arm.id}/${input.cell.taskId}`] ?? script[input.arm.id] ?? script["*"];
      if (!scripted) {
        return { exitCode: null, elapsedMs: 0, verifierStatus: "not-run", failureClass: "not-run", detail: "mock adapter: no scripted outcome" };
      }
      return {
        exitCode: 0,
        elapsedMs: 1,
        elapsedSource: "mock",
        inputTokens: 0,
        outputTokens: 0,
        tokensSource: "mock",
        actualCostUsd: null,
        costSource: "unknown",
        verifierStatus: "fail",
        ...scripted,
      };
    },
    cancel() {
      cancelled = true;
    },
    normalizeResult(outcome) {
      return outcome;
    },
  };
}

// ------------------------------------------------------------ rows + report

/** JSONL row schema (docs/muse/RA-BENCHMARK-PROTOCOL.md), redacted. */
export interface ProtocolRow {
  run_id: string;
  manifest_sha: string;
  lane: "dry-run" | "mock";
  live: false;
  seq: number;
  task_id: string;
  trial: number;
  arm: string;
  fixture_sha: string;
  prompt_sha: string;
  agent_version: string;
  model_requested: string;
  model_served: string | null;
  provider_revision: string | null;
  profile_fingerprint: string | null;
  policy: PermissionPolicy;
  started_at: string;
  elapsed_ms: number;
  ttft_ms: number | null;
  exit_code: number | null;
  verified_pass: boolean;
  verifier_status: AdapterOutcome["verifierStatus"];
  failure_class: ProtocolFailureClass | null;
  tool_calls: number | null;
  retries: number | null;
  cloud_calls: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  tokens_source: string;
  actual_cost_usd: number | null;
  cost_source: string;
  peak_memory_bytes: number | null;
  approval_count: number | null;
  /** Intervention count; null = not recorded (or hostile, see
   * intervention_invalid_reason). Never an invented 0. */
  intervention_count: number | null;
  /** Why a supplied intervention count was refused; null when the
   * count was absent (not recorded) or accepted. */
  intervention_invalid_reason: string | null;
  diff_stats: AdapterOutcome["diffStats"];
  /** P11.1 accounting provenance: where elapsed/tokens/cost were
   * measured. External (proxy/wall-clock/provider) vs harness
   * self-report are never silently merged in report totals. */
  elapsed_source: AccountingSource;
  /** P11.1 cheating scan verdict; null = no trajectory recorded. */
  cheating_scan: CheatingScan | null;
  /** P11.1 effort enforcement verdict; null = arm has no effort pin. */
  effort: EffortCheck | null;
  /** validity.ts verdict reasons; non-empty = row is not evidence. */
  invalid_reasons: string[];
  detail?: string;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Cap (PROVISIONAL): more interventions than this in one cell is a
 * broken producer, not a measurement. */
export const MAX_INTERVENTIONS_PER_CELL = 10_000;

/** Validate an adapter-supplied intervention count. Absent/null =
 * not recorded (no reason). Anything else hostile is nulled WITH a
 * named reason so the refusal is auditable, never silent. */
export function validateInterventions(v: unknown): { count: number | null; invalidReason: string | null } {
  if (v === undefined || v === null) return { count: null, invalidReason: null };
  if (typeof v !== "number" || Number.isNaN(v)) {
    return { count: null, invalidReason: `interventions refused: ${typeof v} is not a count (nulled, not recorded)` };
  }
  if (!Number.isFinite(v)) return { count: null, invalidReason: "interventions refused: non-finite count (nulled, not recorded)" };
  if (!Number.isInteger(v)) return { count: null, invalidReason: `interventions refused: ${v} is not an integer count (nulled, not recorded)` };
  if (v < 0) return { count: null, invalidReason: `interventions refused: negative count ${v} (nulled, not recorded)` };
  if (v > MAX_INTERVENTIONS_PER_CELL) {
    return { count: null, invalidReason: `interventions refused: ${v} exceeds per-cell cap ${MAX_INTERVENTIONS_PER_CELL} (nulled, not recorded)` };
  }
  return { count: v, invalidReason: null };
}

/**
 * Execute a manifest through an injected adapter in paired order.
 * Budget hard stop: once an arm's known spend reaches its pinned
 * budget, its remaining cells are budget-exceeded rows (never
 * silently skipped — all-started accounting stays honest). Deadline:
 * an outcome past the cell deadline is reclassified timeout unless
 * the verifier already passed it inside the deadline (elapsed is the
 * adapter's own measure; a pass stamped past deadline is not a pass).
 */
export async function runProtocol(
  manifest: ProtocolManifest,
  adapter: ProtocolAdapter,
  opts: { now?: () => Date; signal?: AbortSignal; scanner?: CheatingScanner } = {},
): Promise<ProtocolRow[]> {
  const scanner = opts.scanner ?? markerScanner();
  const now = opts.now ?? (() => new Date());
  const cells = planPairedOrder(manifest);
  const armById = new Map(manifest.arms.map((a) => [a.id, a]));
  const taskById = new Map(manifest.tasks.map((t) => [t.taskId, t]));
  const spent = new Map<string, number>();
  const rows: ProtocolRow[] = [];

  for (const cell of cells) {
    const arm = armById.get(cell.armId)!;
    const task = taskById.get(cell.taskId)!;
    const deadlineMs = Math.min(task.timeoutMs, manifest.deadlineMs);
    const startedAt = now().toISOString();
    let outcome: AdapterOutcome;
    const armSpent = spent.get(arm.id) ?? 0;
    if (arm.budgetUsd !== null && armSpent > 0 && armSpent >= arm.budgetUsd) {
      outcome = {
        exitCode: null, elapsedMs: 0, verifierStatus: "not-run",
        failureClass: "budget-exceeded",
        detail: `hard budget stop: known spend $${armSpent.toFixed(4)} reached pinned budget $${arm.budgetUsd}`,
      };
    } else if (opts.signal?.aborted) {
      outcome = { exitCode: null, elapsedMs: 0, verifierStatus: "not-run", failureClass: "cancelled" };
    } else {
      try {
        outcome = adapter.normalizeResult(await adapter.run({
          manifest, cell, arm, task,
          workspace: `<disposable:${manifest.runId}/${cell.seq}>`,
          deadlineMs,
          ...(opts.signal ? { signal: opts.signal } : {}),
        }));
      } catch (e) {
        outcome = {
          exitCode: null, elapsedMs: 0, verifierStatus: "not-run",
          failureClass: "setup-error",
          detail: `adapter threw: ${e instanceof Error ? e.message : String(e)}`,
        };
      }
    }
    if (typeof outcome.actualCostUsd === "number" && Number.isFinite(outcome.actualCostUsd) && outcome.actualCostUsd > 0) {
      spent.set(arm.id, armSpent + outcome.actualCostUsd);
    }
    // Deadline enforcement: a verdict arriving past the deadline is a
    // timeout, whatever it claims (parent timeout kills the tree in a
    // live adapter; here the stamp is judged).
    let failureClass: ProtocolFailureClass | null = outcome.failureClass ?? null;
    let verifierStatus = outcome.verifierStatus;
    if (outcome.elapsedMs > deadlineMs && failureClass !== "cancelled") {
      failureClass = "timeout";
      if (verifierStatus === "pass") verifierStatus = "fail";
    }
    let claimedPass = verifierStatus === "pass" && !failureClass;
    if (!claimedPass && !failureClass) {
      failureClass = verifierStatus === "unavailable" || verifierStatus === "missing" ? "check-unavailable" : "wrong-answer";
    }
    if (failureClass !== null && !isProtocolFailureClass(failureClass)) {
      failureClass = "wrong-answer";
    }
    // P11.1 cheating = fail: scan the recorded trajectory (hook —
    // marker scanner by default). A flagged cell scores fail
    // whatever the verifier said; infra cells stay infra (never
    // judged). Reason lands in detail, hits on the row.
    let detail = outcome.detail;
    const cheatingScan: CheatingScan | null = outcome.trajectory
      ? scanner.scan(outcome.trajectory.map((e) => (typeof e === "string" ? { text: e } : e)))
      : null;
    if (cheatingScan?.flagged && !isProtocolInfraClass(failureClass)) {
      const ruled = applyCheatingRule(claimedPass ? "pass" : "fail", cheatingScan);
      if (ruled.outcome === "cheating") {
        claimedPass = false;
        failureClass = "cheating";
        detail = [detail, ruled.reason].filter(Boolean).join("; ");
      }
    }
    // P11.1 effort enforcement seam: pinned effort, per-call check.
    // Drift or unrecorded effort on a cell that ran = effort-drift
    // (infra: excluded + reported, never averaged over mixed
    // effort). Cells that never ran keep their infra class.
    let effort: EffortCheck | null = null;
    if (arm.effortPin !== undefined) {
      effort = checkEffort(arm.effortPin, outcome.effortCalls ?? []);
      const ran = verifierStatus !== "not-run" && failureClass !== "cancelled" && failureClass !== "budget-exceeded";
      if (ran && (!outcome.effortCalls?.length || !effort.ok)) {
        if (!outcome.effortCalls?.length) {
          effort = {
            ...effort, ok: false,
            reasons: [...effort.reasons, `effort pin '${arm.effortPin}' set but no per-call effort recorded — enforcement unverifiable`],
          };
        }
        claimedPass = false;
        failureClass = "effort-drift";
        detail = [detail, effort.reasons.join("; ")].filter(Boolean).join("; ");
      }
    }
    const interventions = validateInterventions(outcome.interventions);
    const verdict = judgeRow({
      pass: claimedPass,
      live: false,
      tokensIn: outcome.inputTokens ?? 0,
      tokensOut: outcome.outputTokens ?? 0,
      wallMs: outcome.elapsedMs,
      timeoutMs: deadlineMs,
      verifierStatus,
      ...(failureClass && isFailureClass(failureClass) ? { failureClass } : {}),
    });
    rows.push({
      run_id: manifest.runId,
      manifest_sha: manifest.manifestSha,
      lane: manifest.lane,
      live: false,
      seq: cell.seq,
      task_id: cell.taskId,
      trial: cell.trial,
      arm: arm.id,
      fixture_sha: task.fixtureSha,
      prompt_sha: task.promptSha,
      agent_version: arm.agentVersion,
      model_requested: arm.modelRequested,
      model_served: outcome.modelServed === undefined ? arm.modelServed ?? null : outcome.modelServed === null ? null : scrubConfigString(outcome.modelServed),
      provider_revision: arm.providerRevision ?? null,
      profile_fingerprint: arm.profileFingerprint ?? null,
      policy: arm.permissions,
      started_at: startedAt,
      elapsed_ms: finiteOrNull(outcome.elapsedMs) ?? 0,
      ttft_ms: finiteOrNull(outcome.ttftMs),
      exit_code: finiteOrNull(outcome.exitCode),
      verified_pass: claimedPass && verdict.valid,
      verifier_status: verifierStatus,
      failure_class: claimedPass && verdict.valid ? null : failureClass,
      tool_calls: finiteOrNull(outcome.toolCalls),
      retries: finiteOrNull(outcome.retries),
      cloud_calls: finiteOrNull(outcome.cloudCalls),
      input_tokens: finiteOrNull(outcome.inputTokens),
      output_tokens: finiteOrNull(outcome.outputTokens),
      tokens_source: outcome.tokensSource ?? "unknown",
      actual_cost_usd: finiteOrNull(outcome.actualCostUsd),
      cost_source: outcome.costSource ?? "unknown",
      peak_memory_bytes: finiteOrNull(outcome.peakMemoryBytes),
      approval_count: finiteOrNull(outcome.approvalCount),
      intervention_count: interventions.count,
      intervention_invalid_reason: interventions.invalidReason,
      diff_stats: outcome.diffStats ?? null,
      elapsed_source: outcome.elapsedSource ?? "harness-self-report",
      cheating_scan: cheatingScan,
      effort,
      invalid_reasons: verdict.reasons,
      ...(detail ? { detail: scrubConfigString(detail) } : {}),
    });
  }
  return rows;
}

/** Time-to-green for one task in one arm (P10.6a residual). */
export interface TaskTimeToGreen {
  taskId: string;
  /** Lowest trial index that verified-passed; null = never green. */
  firstGreenTrial: number | null;
  /** Wall time (elapsed_ms) of that first passing trial. Null when
   * never green OR the passing row's elapsed is unmeasured (<=0 /
   * non-finite) — never 0, never invented. */
  timeToGreenMs: number | null;
  /** Sum of elapsed_ms over trials up to and including the first
   * green (cost of getting green, retries included). Null when
   * never green or any summed elapsed is unmeasured. */
  cumulativeMs: number | null;
  trials: number;
}

export interface InterventionTotals {
  /** Sum over recorded rows; null when NO row recorded a count. */
  recordedTotal: number | null;
  /** Arm total; null unless EVERY started row recorded a count
   * (a partial sum dressed as a total would understate). */
  total: number | null;
  recordedRows: number;
  unrecordedRows: number;
  /** Rows whose supplied count was hostile and nulled by name. */
  invalidRows: number;
  /** total / started; null unless total is known. */
  perStartedCell: number | null;
}

export interface ArmReport {
  arm: string;
  /** Cells started (all-started denominator — primary). */
  started: number;
  verifiedPasses: number;
  /** Primary: verified passes / started. Null when nothing started. */
  allStartedRate: number | null;
  /** Paired-clean secondary: rate over (task,trial) blocks where
   * every arm produced a judgeable (non-infra, valid) row. */
  pairedCleanRate: number | null;
  pairedCleanCells: number;
  failureTaxonomy: Partial<Record<ProtocolFailureClass, number>>;
  /** P11.1: infra attempts excluded from judgeable denominators AND
   * reported here (count, by class, share) — never silently dropped,
   * never counted as model failures. */
  infra: { attempts: number; byClass: Partial<Record<ProtocolFailureClass, number>>; share: number | null };
  /** Passes / judgeable attempts (infra excluded). Null: none judgeable. */
  judgeableRate: number | null;
  judgeableAttempts: number;
  /** P11.1 reliability over manifest repeats (pass-all-k/pass-any-k). */
  reliability: Reliability;
  /** P11.1 rerun-flip rate across repeats. */
  flipRate: FlipRate;
  /** Cells flagged cheating (scored fail, counted in taxonomy too). */
  cheatingCells: number;
  p50ElapsedMs: number | null;
  p95ElapsedMs: number | null;
  /** Known spend; null when any row's cost is unknown OR external
   * and harness-self-reported costs would have to merge (P11.1:
   * never silently merged — see costAccounting for the split). */
  knownCostUsd: number | null;
  /** P11.1 cost split by accounting source class. */
  costAccounting: AccountingTotals;
  /** P11.1 elapsed split: external wall-clock vs self-report. */
  elapsedAccounting: AccountingTotals;
  costPerVerifiedSolveUsd: number | null;
  /** Wilson CIs (stats.ts) on each pass rate; denominator named by
   * the field. n=0 → rate/CI null, never a fake 0%. */
  allStartedCI: WilsonInterval;
  judgeableCI: WilsonInterval;
  pairedCleanCI: WilsonInterval;
  /** Per-task time-to-green (manifest task order). */
  timeToGreen: TaskTimeToGreen[];
  greenTasks: number;
  neverGreenTasks: string[];
  /** Median first-green wall time over green tasks with measured
   * elapsed; null when none measured. */
  medianTimeToGreenMs: number | null;
  medianCumulativeToGreenMs: number | null;
  interventions: InterventionTotals;
  /** validity.ts leg verdict — mock/dry-run legs are never valid
   * promotion evidence (non-live), reasons named. */
  legVerdict: LegVerdict;
}

export interface ProtocolReport {
  runId: string;
  manifestSha: string;
  lane: "dry-run" | "mock";
  live: false;
  seed: number;
  /** Always false here: no live provenance, no promotion. */
  promotionEligible: false;
  promotionRefusal: string;
  unmatchedArms: string[];
  /** Scaffold-superiority inference is refused across unmatched models. */
  scaffoldInference: "allowed" | "refused-unmatched-models";
  arms: ArmReport[];
  /** Paired-clean blocks excluded, with the arms that made them dirty. */
  pairedExclusions: Array<{ taskId: string; trial: number; dirtyArms: string[] }>;
  /** Per-task paired delta vs the first arm (paired-clean blocks). */
  perTaskDeltas: Array<{ taskId: string; arm: string; delta: number; blocks: number }>;
  /** P11.1 shared-rank tie brackets (paired bootstrap CI covering 0
   * = tie, never a fake winner). Seed recorded for reproducibility. */
  tieBrackets: TieBracket[];
  /** P11.1 paired bootstrap of each non-reference arm vs reference
   * (a = reference, b = arm; meanDiff = reference − arm). */
  pairwiseVsReference: Array<{ arm: string; bootstrap: PairedBootstrap }>;
  bootstrapSeed: number;
}

function percentile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}

/** Map a row onto a stats attempt: infra/invalid rows are excluded
 * from judgeable denominators (and reported via the infra counts);
 * cheating scores fail but stays distinguishable. */
function rowAttempt(r: ProtocolRow): AttemptOutcome {
  if (r.verified_pass) return "pass";
  if (r.failure_class === "cheating") return "cheating";
  if (r.invalid_reasons.length > 0 || isProtocolInfraClass(r.failure_class)) return "infra";
  return "fail";
}

function armAttempts(manifest: ProtocolManifest, rows: ProtocolRow[], armId: string): ArmAttempts {
  return {
    arm: armId,
    tasks: manifest.tasks.map((t) => ({
      taskId: t.taskId,
      attempts: rows
        .filter((r) => r.arm === armId && r.task_id === t.taskId)
        .sort((x, y) => x.trial - y.trial)
        .map(rowAttempt),
    })),
  };
}

/** Build the report from rows. Pure; rows are the source of truth. */
export function buildProtocolReport(
  manifest: ProtocolManifest,
  rows: ProtocolRow[],
  opts: { bootstrapSeed?: number; bootstrapResamples?: number } = {},
): ProtocolReport {
  const bootstrapSeed = opts.bootstrapSeed ?? manifest.seed;
  const judgeable = (r: ProtocolRow): boolean =>
    r.invalid_reasons.length === 0 && !isProtocolInfraClass(r.failure_class);
  // Paired-clean blocks: (task,trial) where every arm is judgeable.
  const blocks = new Map<string, ProtocolRow[]>();
  for (const r of rows) {
    const key = `${r.task_id}\0${r.trial}`;
    blocks.set(key, [...(blocks.get(key) ?? []), r]);
  }
  const cleanKeys = new Set<string>();
  const pairedExclusions: ProtocolReport["pairedExclusions"] = [];
  for (const t of manifest.tasks) {
    for (let trial = 0; trial < manifest.repeats; trial++) {
      const key = `${t.taskId}\0${trial}`;
      const blockRows = blocks.get(key) ?? [];
      const dirtyArms = manifest.arms
        .map((a) => a.id)
        .filter((id) => {
          const r = blockRows.find((x) => x.arm === id);
          return !r || !judgeable(r);
        });
      if (dirtyArms.length === 0) cleanKeys.add(key);
      else pairedExclusions.push({ taskId: t.taskId, trial, dirtyArms });
    }
  }

  const arms: ArmReport[] = manifest.arms.map((arm) => {
    const mine = rows.filter((r) => r.arm === arm.id);
    const passes = mine.filter((r) => r.verified_pass).length;
    const clean = mine.filter((r) => cleanKeys.has(`${r.task_id}\0${r.trial}`));
    const taxonomy: Partial<Record<ProtocolFailureClass, number>> = {};
    for (const r of mine) {
      if (r.failure_class) taxonomy[r.failure_class] = (taxonomy[r.failure_class] ?? 0) + 1;
    }
    const costAccounting = accountingTotals(mine.map((r) => ({ value: r.actual_cost_usd, source: r.cost_source as AccountingSource })));
    const elapsedAccounting = accountingTotals(mine.map((r) => ({ value: r.elapsed_ms, source: r.elapsed_source })));
    const costsKnown = mine.length > 0 && mine.every((r) => r.actual_cost_usd !== null);
    // P11.1: external + self-reported cost never silently merge
    // into one total; the split lives in costAccounting.
    const knownCostUsd = costsKnown && !costAccounting.mixed
      ? mine.reduce((s, r) => s + (r.actual_cost_usd ?? 0), 0)
      : null;
    const attempts = armAttempts(manifest, rows, arm.id);
    const infraByClass: Partial<Record<ProtocolFailureClass, number>> = {};
    for (const r of mine) {
      if (rowAttempt(r) === "infra" && r.failure_class) {
        infraByClass[r.failure_class] = (infraByClass[r.failure_class] ?? 0) + 1;
      }
    }
    const infraAttempts = attempts.tasks.reduce((s, t) => s + t.attempts.filter((o) => o === "infra").length, 0);
    const judgeableAttempts = mine.length - infraAttempts;
    const perTask: Record<string, { n: number; c: number }> = {};
    for (const r of mine) {
      const e = perTask[r.task_id] ?? { n: 0, c: 0 };
      e.n += 1;
      if (r.verified_pass) e.c += 1;
      perTask[r.task_id] = e;
    }
    const tokenTotals = mine
      .filter((r) => r.input_tokens !== null && r.output_tokens !== null)
      .map((r) => (r.input_tokens ?? 0) + (r.output_tokens ?? 0))
      .sort((a, b) => a - b);
    const legVerdict = judgeLeg({
      live: false,
      passAt1: mine.length ? passes / mine.length : undefined,
      cleanPassAt1: clean.length ? clean.filter((r) => r.verified_pass).length / clean.length : null,
      medianTokens: tokenTotals.length ? tokenTotals[Math.floor(tokenTotals.length / 2)] : undefined,
      providerErrors: mine.filter((r) => r.failure_class === "provider-error").length,
      checkUnavailable: mine.filter((r) => r.failure_class === "check-unavailable").length,
      totalRows: mine.length || undefined,
      tasks: manifest.tasks.length,
      runsPerTask: manifest.repeats,
      cleanTasks: new Set(clean.map((r) => r.task_id)).size,
      perTask: Object.keys(perTask).length ? perTask : undefined,
    }, `arm '${arm.id}'`);
    const cleanPasses = clean.filter((r) => r.verified_pass).length;
    const timeToGreen: TaskTimeToGreen[] = manifest.tasks.map((t) => {
      const taskRows = mine.filter((r) => r.task_id === t.taskId).sort((x, y) => x.trial - y.trial);
      const greenIdx = taskRows.findIndex((r) => r.verified_pass);
      if (greenIdx < 0) {
        return { taskId: t.taskId, firstGreenTrial: null, timeToGreenMs: null, cumulativeMs: null, trials: taskRows.length };
      }
      const measured = (ms: number): boolean => Number.isFinite(ms) && ms > 0;
      const upto = taskRows.slice(0, greenIdx + 1);
      return {
        taskId: t.taskId,
        firstGreenTrial: taskRows[greenIdx]!.trial,
        timeToGreenMs: measured(taskRows[greenIdx]!.elapsed_ms) ? taskRows[greenIdx]!.elapsed_ms : null,
        cumulativeMs: upto.every((r) => measured(r.elapsed_ms)) ? upto.reduce((sum, r) => sum + r.elapsed_ms, 0) : null,
        trials: taskRows.length,
      };
    });
    const medianOf = (xs: Array<number | null>): number | null => percentile(xs.filter((x): x is number => x !== null), 0.5);
    const recorded = mine.filter((r) => r.intervention_count !== null);
    const recordedTotal = recorded.length ? recorded.reduce((sum, r) => sum + (r.intervention_count ?? 0), 0) : null;
    const interventionTotal = mine.length > 0 && recorded.length === mine.length ? recordedTotal : null;
    return {
      arm: arm.id,
      started: mine.length,
      verifiedPasses: passes,
      allStartedRate: mine.length ? passes / mine.length : null,
      pairedCleanRate: clean.length ? clean.filter((r) => r.verified_pass).length / clean.length : null,
      pairedCleanCells: clean.length,
      failureTaxonomy: taxonomy,
      infra: {
        attempts: infraAttempts,
        byClass: infraByClass,
        share: mine.length ? infraAttempts / mine.length : null,
      },
      judgeableRate: judgeableAttempts ? passes / judgeableAttempts : null,
      judgeableAttempts,
      reliability: reliability(attempts.tasks, manifest.repeats),
      flipRate: rerunFlipRate(attempts.tasks),
      cheatingCells: mine.filter((r) => r.failure_class === "cheating").length,
      p50ElapsedMs: percentile(mine.map((r) => r.elapsed_ms), 0.5),
      p95ElapsedMs: percentile(mine.map((r) => r.elapsed_ms), 0.95),
      knownCostUsd,
      costAccounting,
      elapsedAccounting,
      costPerVerifiedSolveUsd: knownCostUsd !== null && passes > 0 ? knownCostUsd / passes : null,
      allStartedCI: wilsonInterval(passes, mine.length),
      judgeableCI: wilsonInterval(passes, judgeableAttempts),
      pairedCleanCI: wilsonInterval(cleanPasses, clean.length),
      timeToGreen,
      greenTasks: timeToGreen.filter((t) => t.firstGreenTrial !== null).length,
      neverGreenTasks: timeToGreen.filter((t) => t.firstGreenTrial === null).map((t) => t.taskId),
      medianTimeToGreenMs: medianOf(timeToGreen.map((t) => t.timeToGreenMs)),
      medianCumulativeToGreenMs: medianOf(timeToGreen.map((t) => t.cumulativeMs)),
      interventions: {
        recordedTotal,
        total: interventionTotal,
        recordedRows: recorded.length,
        unrecordedRows: mine.length - recorded.length,
        invalidRows: mine.filter((r) => r.intervention_invalid_reason !== null).length,
        perStartedCell: interventionTotal !== null && mine.length ? interventionTotal / mine.length : null,
      },
      legVerdict,
    };
  });

  const reference = manifest.arms[0]!.id;
  const perTaskDeltas: ProtocolReport["perTaskDeltas"] = [];
  for (const arm of manifest.arms.slice(1)) {
    for (const t of manifest.tasks) {
      let blocksN = 0;
      let deltaSum = 0;
      for (let trial = 0; trial < manifest.repeats; trial++) {
        if (!cleanKeys.has(`${t.taskId}\0${trial}`)) continue;
        const ref = rows.find((r) => r.arm === reference && r.task_id === t.taskId && r.trial === trial);
        const mine = rows.find((r) => r.arm === arm.id && r.task_id === t.taskId && r.trial === trial);
        if (!ref || !mine) continue;
        blocksN += 1;
        deltaSum += (mine.verified_pass ? 1 : 0) - (ref.verified_pass ? 1 : 0);
      }
      if (blocksN > 0) perTaskDeltas.push({ taskId: t.taskId, arm: arm.id, delta: deltaSum / blocksN, blocks: blocksN });
    }
  }

  return {
    runId: manifest.runId,
    manifestSha: manifest.manifestSha,
    lane: manifest.lane,
    live: false,
    seed: manifest.seed,
    promotionEligible: false,
    promotionRefusal: `${manifest.lane} lane: no live provenance (real provider, nonzero calls/tokens, live run id) — numbers are never live evidence and can never earn tuned/promotion`,
    unmatchedArms: manifest.unmatchedArms,
    scaffoldInference: manifest.unmatchedArms.length ? "refused-unmatched-models" : "allowed",
    arms,
    pairedExclusions,
    perTaskDeltas,
    tieBrackets: tieBrackets(
      manifest.arms.map((a) => armAttempts(manifest, rows, a.id)),
      { seed: bootstrapSeed, resamples: opts.bootstrapResamples },
    ),
    pairwiseVsReference: manifest.arms.slice(1).map((arm) => ({
      arm: arm.id,
      bootstrap: pairedBootstrap(
        armAttempts(manifest, rows, reference),
        armAttempts(manifest, rows, arm.id),
        { seed: bootstrapSeed, resamples: opts.bootstrapResamples },
      ),
    })),
    bootstrapSeed,
  };
}

/* W1-m render bounds: hostile report objects (huge ids/prose,
 * uncapped rows/lists) rendered multi-MB-to-GB (see
 * docs/assets/w1m-bench-render-bounds.txt). Identifier 512 / prose
 * 2,048 / rows 1,000 / list 100 mirror prior W1-m render slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render
 * instead of throwing. */
export const PROTOCOL_RENDER_ID_MAX_CHARS = 512;
export const PROTOCOL_RENDER_PROSE_MAX_CHARS = 2_048;
export const PROTOCOL_RENDER_ROWS_MAX = 1_000;
export const PROTOCOL_RENDER_LIST_MAX = 100;
const PROTOCOL_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundProtocolRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || PROTOCOL_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function protocolRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function protocolRenderNum(v: unknown): number { return typeof v === "number" ? v : Number.NaN; }
function boundProtocolList(items: unknown, label: string, sep = ", "): string {
  const arr = protocolRenderArr(items);
  const shown = arr.slice(0, PROTOCOL_RENDER_LIST_MAX).map((x) => boundProtocolRender(x, label, PROTOCOL_RENDER_ID_MAX_CHARS)).join(sep);
  return arr.length > PROTOCOL_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - PROTOCOL_RENDER_LIST_MAX} more ${label}(s) omitted in render (${PROTOCOL_RENDER_LIST_MAX}-item cap)`
    : shown;
}
/* Heavy multi-line rows and lists nested inside rows multiply, so
 * they take tighter caps (PROVISIONAL): 100 heavy rows, nested
 * lists/taxonomies 50 items x 128 chars. */
export const PROTOCOL_RENDER_HEAVY_ROWS_MAX = 100;
export const PROTOCOL_RENDER_NESTED_LIST_MAX = 50;
export const PROTOCOL_RENDER_NESTED_ID_MAX_CHARS = 128;
function boundProtocolNestedList(items: unknown, label: string, sep = ", "): string {
  const arr = protocolRenderArr(items);
  const shown = arr.slice(0, PROTOCOL_RENDER_NESTED_LIST_MAX)
    .map((x) => boundProtocolRender(x, label, PROTOCOL_RENDER_NESTED_ID_MAX_CHARS)).join(sep);
  return arr.length > PROTOCOL_RENDER_NESTED_LIST_MAX
    ? `${shown}${sep}+${arr.length - PROTOCOL_RENDER_NESTED_LIST_MAX} more ${label}(s) omitted in render (${PROTOCOL_RENDER_NESTED_LIST_MAX}-item cap)`
    : shown;
}
function boundProtocolTaxonomy(tax: unknown, label: string): string {
  const entries = tax && typeof tax === "object" ? Object.entries(tax as Record<string, unknown>) : [];
  const shown = entries.slice(0, PROTOCOL_RENDER_NESTED_LIST_MAX)
    .map(([k, v]) => `${boundProtocolRender(k, label, PROTOCOL_RENDER_NESTED_ID_MAX_CHARS)}=${boundProtocolRender(v, label, PROTOCOL_RENDER_NESTED_ID_MAX_CHARS)}`).join(" ");
  const out = entries.length > PROTOCOL_RENDER_NESTED_LIST_MAX
    ? `${shown} +${entries.length - PROTOCOL_RENDER_NESTED_LIST_MAX} more ${label}(s) omitted in render (${PROTOCOL_RENDER_NESTED_LIST_MAX}-item cap)`
    : shown;
  return out || "none";
}

export function formatProtocolReport(report: ProtocolReport): string {
  const r: any = report ?? {};
  const id = (t: unknown, l: string) => boundProtocolRender(t, l, PROTOCOL_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundProtocolRender(t, l, PROTOCOL_RENDER_PROSE_MAX_CHARS);
  const pct = (v: unknown): string => (v === null || v === undefined ? "n/a" : `${(protocolRenderNum(v) * 100).toFixed(1)}%`);
  const lines = [
    `Protocol ${id(r.runId, "run id")} · lane ${id(r.lane, "lane")} (NOT live) · seed ${id(r.seed, "seed")} · manifest ${String(r.manifestSha ?? "").slice(0, 12)}…`,
    `promotion: REFUSED — ${prose(r.promotionRefusal, "promotion refusal")}`,
  ];
  const unmatchedArms = protocolRenderArr(r.unmatchedArms);
  if (unmatchedArms.length) {
    lines.push(`unmatched models: ${boundProtocolList(unmatchedArms, "unmatched model")} — scaffold-superiority inference refused`);
  }
  const arms = protocolRenderArr(r.arms);
  for (const a of arms.slice(0, PROTOCOL_RENDER_HEAVY_ROWS_MAX)) {
    const tax = boundProtocolTaxonomy(a?.failureTaxonomy, "failure class");
    lines.push(
      `  ${id(a?.arm, "arm").padEnd(24)} all-started ${id(a?.verifiedPasses, "verified passes")}/${id(a?.started, "started")} (${pct(a?.allStartedRate)}) · paired-clean ${pct(a?.pairedCleanRate)} over ${id(a?.pairedCleanCells, "paired-clean cells")} cells · p50 ${a?.p50ElapsedMs ?? "n/a"}ms p95 ${a?.p95ElapsedMs ?? "n/a"}ms · cost/solve ${a?.costPerVerifiedSolveUsd == null ? "unknown" : `$${protocolRenderNum(a.costPerVerifiedSolveUsd).toFixed(4)}`} · failures: ${tax}`,
    );
    const infraTax = boundProtocolTaxonomy(a?.infra?.byClass, "infra class");
    const rel: any = a?.reliability ?? {};
    lines.push(
      `  ${"".padEnd(24)} judgeable ${pct(a?.judgeableRate)} over ${id(a?.judgeableAttempts, "judgeable attempts")} attempts · infra excluded+reported ${id(a?.infra?.attempts, "infra attempts")} (${pct(a?.infra?.share)}: ${infraTax}) · pass-all-${id(rel.k, "reliability k")} ${pct(rel.passAllK)} pass-any-${id(rel.k, "reliability k")} ${pct(rel.passAnyK)}${rel.partialTasks ? ` (${id(rel.partialTasks, "partial tasks")} partial task(s))` : ""} · rerun-flip ${pct(a?.flipRate?.rate)} over ${id(a?.flipRate?.rerunTasks, "rerun tasks")} rerun task(s)${a?.cheatingCells ? ` · CHEATING cells ${id(a.cheatingCells, "cheating cells")} (scored fail)` : ""}`,
    );
    const ci = (w: any): string =>
      !w || w.rate === null || w.rate === undefined ? "n/a" : `${pct(w.rate)} [${pct(w.ciLow)}, ${pct(w.ciHigh)}] n=${id(w.n, "CI n")}`;
    const iv: any = a?.interventions ?? {};
    lines.push(
      `  ${"".padEnd(24)} Wilson 95% CI all-started ${ci(a?.allStartedCI)} · judgeable ${ci(a?.judgeableCI)} · paired-clean ${ci(a?.pairedCleanCI)}`,
    );
    const neverGreen = protocolRenderArr(a?.neverGreenTasks);
    lines.push(
      `  ${"".padEnd(24)} time-to-green: ${id(a?.greenTasks, "green tasks")}/${protocolRenderArr(a?.timeToGreen).length} task(s) green · median first-green ${a?.medianTimeToGreenMs ?? "n/a"}ms (cumulative ${a?.medianCumulativeToGreenMs ?? "n/a"}ms)${neverGreen.length ? ` · never green: ${boundProtocolNestedList(neverGreen, "never-green task")}` : ""} · interventions ${iv.total == null ? `not fully recorded (recorded ${iv.recordedTotal ?? "none"} over ${id(iv.recordedRows, "recorded rows")}/${id(a?.started, "started")} rows${iv.invalidRows ? `, ${id(iv.invalidRows, "invalid rows")} invalid nulled` : ""})` : `${id(iv.total, "interventions total")} total (${iv.perStartedCell == null ? "n/a" : protocolRenderNum(iv.perStartedCell).toFixed(2)}/cell)`}`,
    );
    if (a?.costAccounting?.mixed) {
      lines.push(
        `  ${"".padEnd(24)} cost accounting MIXED sources — external ${a.costAccounting.external == null ? "unknown" : `$${protocolRenderNum(a.costAccounting.external).toFixed(4)}`} vs harness-self-reported ${a.costAccounting.selfReported == null ? "unknown" : `$${protocolRenderNum(a.costAccounting.selfReported).toFixed(4)}`} (never merged into one total)`,
      );
    }
  }
  if (arms.length > PROTOCOL_RENDER_HEAVY_ROWS_MAX) lines.push(`  ${arms.length - PROTOCOL_RENDER_HEAVY_ROWS_MAX} more arm(s) omitted in render (${PROTOCOL_RENDER_HEAVY_ROWS_MAX}-row cap)`);
  const tieBrackets = protocolRenderArr(r.tieBrackets);
  if (tieBrackets.length) {
    const shown = tieBrackets.slice(0, PROTOCOL_RENDER_HEAVY_ROWS_MAX)
      .map((b: any) => `#${id(b?.rank, "tie rank")} [${boundProtocolNestedList(b?.arms, "tie arm")}]`).join(" · ");
    lines.push(
      `tie brackets (paired bootstrap, seed ${id(r.bootstrapSeed, "bootstrap seed")}; CI covering 0 = shared rank): ${shown}${tieBrackets.length > PROTOCOL_RENDER_HEAVY_ROWS_MAX ? ` · +${tieBrackets.length - PROTOCOL_RENDER_HEAVY_ROWS_MAX} more tie bracket(s) omitted in render (${PROTOCOL_RENDER_HEAVY_ROWS_MAX}-row cap)` : ""}`,
    );
  }
  const pairwise = protocolRenderArr(r.pairwiseVsReference);
  for (const p of pairwise.slice(0, PROTOCOL_RENDER_HEAVY_ROWS_MAX)) {
    lines.push(`  vs reference ${id(p?.arm, "reference arm")}: ${id(p?.bootstrap?.verdict, "bootstrap verdict")} — ${prose(p?.bootstrap?.reason, "bootstrap reason")}`);
  }
  if (pairwise.length > PROTOCOL_RENDER_HEAVY_ROWS_MAX) lines.push(`  ${pairwise.length - PROTOCOL_RENDER_HEAVY_ROWS_MAX} more pairwise comparison(s) omitted in render (${PROTOCOL_RENDER_HEAVY_ROWS_MAX}-row cap)`);
  const exclusions = protocolRenderArr(r.pairedExclusions);
  if (exclusions.length) {
    const shown = exclusions.slice(0, PROTOCOL_RENDER_HEAVY_ROWS_MAX)
      .map((e: any) => `${id(e?.taskId, "exclusion task")}#${id(e?.trial, "exclusion trial")} dirty:${boundProtocolNestedList(e?.dirtyArms, "dirty arm", "+")}`).join("; ");
    lines.push(`paired-clean exclusions: ${exclusions.length} block(s) — ${shown}${exclusions.length > PROTOCOL_RENDER_HEAVY_ROWS_MAX ? `; +${exclusions.length - PROTOCOL_RENDER_HEAVY_ROWS_MAX} more exclusion(s) omitted in render (${PROTOCOL_RENDER_HEAVY_ROWS_MAX}-row cap)` : ""}`);
  }
  return lines.join("\n");
}

// ------------------------------------------------------------ JSONL persistence

/** Deep-scrub a JSON-shaped value: strings through the config scrub,
 * non-finite numbers to null, arrays/objects recursed (capped depth
 * so a hostile cyclic-ish nest cannot flood the file). */
function scrubJsonValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return scrubConfigString(v);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v === null || typeof v === "boolean") return v;
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 1000).map((x) => scrubJsonValue(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val !== undefined) out[scrubConfigString(k)] = scrubJsonValue(val, depth + 1);
    }
    return out;
  }
  return null;
}

const hashOrScrub = (v: unknown): string =>
  typeof v === "string" && SHA256_RE.test(v) ? v : scrubConfigString(v);
const numOrNull = (v: unknown): number | null => finiteOrNull(v);

/**
 * Serialize protocol rows to JSONL (one row per line, trailing
 * newline; empty rows → empty string). Pure. Defence in depth: the
 * serializer re-scrubs every free-text field (a caller-constructed
 * row cannot smuggle a secret/endpoint into the persisted file),
 * re-validates the intervention count, nulls non-finite numbers,
 * and REFUSES rows claiming live / a non-mock lane — persistence
 * must never launder a provenance claim. Hash pins survive intact
 * only when they are real sha256 pins.
 */
export function serializeProtocolRowsJsonl(rows: ProtocolRow[]): string {
  if (!Array.isArray(rows)) throw new ProtocolError("protocol JSONL refused: rows is not an array");
  const lines = rows.map((r, i) => {
    if (!r || typeof r !== "object") throw new ProtocolError(`protocol JSONL refused: row ${i} is not an object`);
    if ((r as { live?: unknown }).live !== false || (r.lane !== "dry-run" && r.lane !== "mock")) {
      throw new ProtocolError(
        `protocol JSONL refused: row ${i} claims live=${String((r as { live?: unknown }).live)} lane=${String(r.lane)} — only dry-run/mock rows persist here (live provenance needs its own gated lane)`,
      );
    }
    const interventions = validateInterventions(r.intervention_count);
    const out = {
      run_id: scrubConfigString(r.run_id),
      manifest_sha: hashOrScrub(r.manifest_sha),
      lane: r.lane,
      live: false,
      seq: numOrNull(r.seq),
      task_id: scrubConfigString(r.task_id),
      trial: numOrNull(r.trial),
      arm: scrubConfigString(r.arm),
      fixture_sha: hashOrScrub(r.fixture_sha),
      prompt_sha: hashOrScrub(r.prompt_sha),
      agent_version: scrubConfigString(r.agent_version),
      model_requested: scrubConfigString(r.model_requested),
      model_served: r.model_served === null ? null : scrubConfigString(r.model_served),
      provider_revision: r.provider_revision === null ? null : scrubConfigString(r.provider_revision),
      profile_fingerprint: r.profile_fingerprint === null ? null : scrubConfigString(r.profile_fingerprint),
      policy: scrubConfigString(r.policy),
      started_at: scrubConfigString(r.started_at),
      elapsed_ms: numOrNull(r.elapsed_ms),
      ttft_ms: numOrNull(r.ttft_ms),
      exit_code: numOrNull(r.exit_code),
      verified_pass: r.verified_pass === true,
      verifier_status: scrubConfigString(r.verifier_status),
      failure_class: r.failure_class === null ? null : scrubConfigString(r.failure_class),
      tool_calls: numOrNull(r.tool_calls),
      retries: numOrNull(r.retries),
      cloud_calls: numOrNull(r.cloud_calls),
      input_tokens: numOrNull(r.input_tokens),
      output_tokens: numOrNull(r.output_tokens),
      tokens_source: scrubConfigString(r.tokens_source),
      actual_cost_usd: numOrNull(r.actual_cost_usd),
      cost_source: scrubConfigString(r.cost_source),
      peak_memory_bytes: numOrNull(r.peak_memory_bytes),
      approval_count: numOrNull(r.approval_count),
      intervention_count: interventions.count,
      intervention_invalid_reason: interventions.invalidReason ??
        (r.intervention_invalid_reason === null ? null : scrubConfigString(r.intervention_invalid_reason)),
      diff_stats: scrubJsonValue(r.diff_stats ?? null),
      elapsed_source: scrubConfigString(r.elapsed_source),
      cheating_scan: scrubJsonValue(r.cheating_scan ?? null),
      effort: scrubJsonValue(r.effort ?? null),
      invalid_reasons: scrubJsonValue(Array.isArray(r.invalid_reasons) ? r.invalid_reasons : []),
      ...(r.detail !== undefined ? { detail: scrubConfigString(r.detail) } : {}),
    };
    return JSON.stringify(out);
  });
  return lines.length ? `${lines.join("\n")}\n` : "";
}

export interface ProtocolRowsFile {
  path: string;
  rows: number;
  bytes: number;
  /** sha256 of the exact bytes written — the raw-row hash the
   * protocol doc asks reports to carry. */
  sha256: string;
  overwrote: boolean;
}

/**
 * Persist rows as JSONL to a caller-given path. Append-safe design:
 * REFUSES to overwrite an existing file unless `force` is explicit
 * (a bench row file is evidence; silently replacing it destroys
 * provenance). Parent directories are created. The write is fsynced
 * before returning so a reboot cannot leave a torn evidence file
 * looking complete.
 */
export function writeProtocolRowsJsonl(
  path: string,
  rows: ProtocolRow[],
  opts: { force?: boolean } = {},
): ProtocolRowsFile {
  if (!path || typeof path !== "string") throw new ProtocolError("protocol JSONL refused: --out path is empty");
  const content = serializeProtocolRowsJsonl(rows);
  const existed = existsSync(path);
  if (existed && !opts.force) {
    throw new ProtocolError(`protocol JSONL refused: '${path}' already exists — refusing to overwrite evidence rows (pass --force to replace explicitly)`);
  }
  const parent = dirname(path);
  if (parent && parent !== ".") mkdirSync(parent, { recursive: true });
  let fd: number;
  try {
    fd = openSync(path, opts.force ? "w" : "wx");
  } catch (e) {
    throw new ProtocolError(`protocol JSONL refused: cannot open '${path}' (${e instanceof Error ? e.message : String(e)})`);
  }
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return {
    path,
    rows: rows.length,
    bytes: Buffer.byteLength(content),
    sha256: sha256Hex(content),
    overwrote: existed,
  };
}
