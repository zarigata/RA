// Board run execution (P9 queue #1, 2026-12-13) — the starter
// composer's Run/Stop, wired through the same machinery as `ra run`:
// runFullDevTask pipeline + ApprovalBroker. The Board IS the approval
// surface: every `ask` permission (and edit review) parks here as a
// pending approval the page decides (allow once / session / always /
// deny). Nothing auto-approves from the web: Board runs always use
// permission mode "ask" (persisted rules the user already granted
// still apply), even if the config mode is "auto" — PROVISIONAL
// safety call, director eyeball owns it.
//
// One Board run at a time (409 while busy). Stop denies every pending
// approval and cancels the active agent run (execution.ts cancelRuns;
// the daemon is its own process, so this cannot kill a TUI run).
// Snapshots are secret-redacted and size-capped before they leave.

import { ApprovalBroker, brokerFromConfig, type ApprovalDecision, type ApprovalRequest, type ApprovalSurface } from "../approvals.ts";
import { BRAND } from "../brand.ts";
import { cancelRuns } from "../execution.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { appendMessage, attributionFromModels, loadSession, saveSession, type SessionToolCall } from "./session.ts";
import { plainApprovalText, plainFileName, plainMessageText } from "./plain-words.ts";
import { normalizeSteerer, serviceIdentityFor, type SharedRunStamp, type SharedSurfaceRunOptions } from "../shared-surface.ts";

export type BoardRunStatus = "idle" | "running" | "waiting-approval" | "done" | "failed" | "stopped";

export interface PendingApproval {
  id: string;
  tool: string;
  summary: string;
  detail?: string;
  diffPreview?: string;
  bashPrefix?: string;
  reason: ApprovalRequest["reason"];
  requestedAt: number;
  /** Starter plain-words summary (plain-words.ts): no raw path/username. */
  plainSummary: string;
  plainDetail?: string;
  plainDiffPreview?: string;
  /** A secret-looking file is involved — starter must warn plainly. */
  privateFile: boolean;
  /** Starter plain "always allow" label (bashPrefix can be a path). */
  plainBashPrefix?: string;
}

// W1-m (2026-12-23): delegate core read opts/input/executor shapes
// directly — null opts, throwing getters, non-function/throwing
// busyElsewhere/cancel, hostile executor results/stamps and string
// failures crashed raw or stuck the run (proven live); Infinity
// approval timeout would deny instantly. PROVISIONAL deny/default:
// snapshot opts once, unusable executor/cancel/record delegates
// fail closed (never the real pipeline/cancel/session store),
// throwing busy fails closed, timeout defaults + 1h cap, executor
// outcome sanitized. Normal behaviour identical.
const UNREADABLE = Symbol("unreadable");
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return UNREADABLE; }
};
const validDir = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : undefined;
const strOf = (v: unknown, cap: number): string =>
  typeof v === "string" ? v.slice(0, cap) : "";
const strListOf = (v: unknown, maxItems: number, cap: number): string[] => {
  try {
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const item of v.slice(0, maxItems)) if (typeof item === "string") out.push(item.slice(0, cap));
    return out;
  } catch { return []; }
};
const busyFnOf = (v: unknown): (() => boolean) =>
  v === UNREADABLE ? () => true
  : typeof v === "function"
    ? () => { try { return Boolean((v as () => unknown)()); } catch { return true; } }
    : () => false;

/**
 * Build the pending-approval snapshot entry shared by the composer
 * run and the workflow launcher: raw fields redacted+capped for
 * advanced, plain fields precomputed for starter (starter render
 * never reads the raw ones, test-pinned).
 */
export function makePendingApproval(id: string, req: ApprovalRequest): PendingApproval {
  const safeId = strOf(id, 128) || "ap-unknown";
  const tool = strOf(snapField(req, "tool"), 128) || "?";
  const reasonRaw = snapField(req, "reason");
  const reason: ApprovalRequest["reason"] =
    reasonRaw === "edit-review" || reasonRaw === "check-ask" || reasonRaw === "host-approval"
      ? reasonRaw : "permission-ask";
  const summary = clean(strOf(snapField(req, "summary"), 4000) || "unreadable approval request", 500);
  const detailRaw = strOf(snapField(req, "detail"), DETAIL_MAX * 2);
  const diffRaw = strOf(snapField(req, "diffPreview"), DIFF_MAX * 2);
  const bashPrefixRaw = strOf(snapField(req, "bashPrefix"), 500);
  const detail = detailRaw ? clean(detailRaw, DETAIL_MAX) : undefined;
  const diffPreview = diffRaw ? clean(diffRaw, DIFF_MAX) : undefined;
  const plainSummary = plainApprovalText(summary);
  const plainDetail = detail ? plainApprovalText(detail) : undefined;
  const plainDiff = diffPreview ? plainApprovalText(diffPreview) : undefined;
  return {
    id: safeId,
    tool,
    summary,
    ...(detail ? { detail } : {}),
    ...(diffPreview ? { diffPreview } : {}),
    ...(bashPrefixRaw ? { bashPrefix: bashPrefixRaw } : {}),
    reason,
    requestedAt: Date.now(),
    plainSummary: plainSummary.text,
    ...(plainDetail ? { plainDetail: plainDetail.text } : {}),
    ...(plainDiff ? { plainDiffPreview: plainDiff.text } : {}),
    privateFile: plainSummary.privateFile || !!plainDetail?.privateFile || !!plainDiff?.privateFile,
    ...(bashPrefixRaw ? { plainBashPrefix: plainApprovalText(bashPrefixRaw).text } : {}),
  };
}

export interface BoardRunSnapshot {
  status: BoardRunStatus;
  runId: string | null;
  /** Truncated, redacted prompt title — never the full prompt echo. */
  title: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  /** Plain-language status line for starter mode. */
  message: string;
  summary: string | null;
  /** Starter plain summary (plain-words.ts): no raw path/URL/secret name. */
  plainSummary: string | null;
  filesWritten: string[];
  /** Starter plain changed-file names (never raw paths/secret names). */
  plainFilesWritten: string[];
  pendingApprovals: PendingApproval[];
  approvalsDecided: number;
  error: string | null;
  /** Starter plain error (plain-words.ts): no raw path/URL/secret name. */
  plainError: string | null;
  /** Summary/error named a secret-looking file — starter must warn. */
  privateFile: boolean;
  /** Skill this run follows (Board "Use this skill"), else null. */
  skill: { name: string; source: string; plainName: string } | null;
  /** ROADMAP 506: service identity id on shared-surface (remote
   *  Board) runs, e.g. "svc:board-remote"; null on local runs. */
  serviceIdentity: string | null;
  /** Human who launched a shared-surface run, when named. */
  launchedBy: string | null;
  /** Personal-secret env names dropped for the run (names only). */
  personalSecretEnvRemoved: string[];
  /** Per-human steering attribution recorded for the run. */
  steeringAttribution: Array<{ steerer: string; ts: number }>;
  /** W1-M4 residual: image paths attached from @mentions in the
   *  user's words (empty when none). Refusals are named in message. */
  attachedImages: string[];
}

export interface BoardRunResult {
  summary: string;
  filesWritten: string[];
  /** ROADMAP 801: actual model(s) that produced the summary, stamped
   *  on the recorded assistant turn. Absent = unattributed. */
  model?: string;
  /** ROADMAP 506 stamp from the pipeline, on shared-surface runs. */
  sharedSurface?: SharedRunStamp;
  /** P11.2 residual: tool calls the run executed, stamped on the
   *  recorded assistant turn (session store redacts+caps). */
  toolCalls?: SessionToolCall[];
}

export type BoardRunExecutor = (ctx: {
  prompt: string;
  cwd: string;
  approvals: ApprovalBroker;
  /** W1-M4 residual: images attached from @mentions in the user's
   *  words (placeholder text is already in prompt). */
  images?: import("../../../anubis/src/ollama.ts").ChatImage[];
  /** ROADMAP 506: present when this Board is a shared surface
   *  (remote bind) — the run executes under the service identity. */
  sharedSurface?: SharedSurfaceRunOptions;
}) => Promise<BoardRunResult>;

export interface BoardRunManagerOptions {
  cwd: string;
  /** Injectable for tests; default runs the real pipeline. */
  executor?: BoardRunExecutor;
  /** Injectable for tests; default cancels active agent runs. */
  cancelActive?: () => boolean;
  /** Injectable for tests; default appends to the cwd session store. */
  recordSession?: (role: "user" | "assistant", content: string, model?: string, toolCalls?: SessionToolCall[]) => void;
  /** A pending approval nobody decides is denied after this long. */
  approvalTimeoutMs?: number;
  /** True while another Board run owns the page (workflow launcher). */
  busyElsewhere?: () => boolean;
  /** ROADMAP 506: true when the daemon serves a shared surface
   *  (non-loopback/remote Board). Runs then execute under the
   *  svc:board-remote service identity with personal-secret env
   *  dropped; loopback Board runs stay local and unchanged. */
  sharedSurface?: boolean;
  /** Operator-declared service credential env names for remote runs. */
  serviceEnvNames?: string[];
}

export const APPROVAL_DECISIONS: readonly ApprovalDecision[] = [
  "allow-once",
  "allow-session",
  "allow-always",
  "deny",
];

const DEFAULT_APPROVAL_TIMEOUT_MS = 15 * 60_000;
const SUMMARY_MAX = 8_000;
const DETAIL_MAX = 4_000;
const DIFF_MAX = 8_000;
const TITLE_MAX = 200;

function clean(text: string, max: number): string {
  if (typeof text !== "string") text = "";
  const safe = redact(text).text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe;
}

let runSeq = 0;

/** Default executor: the real `ra run` pipeline, Board broker attached. */
async function defaultExecutor(ctx: { prompt: string; cwd: string; approvals: ApprovalBroker; sharedSurface?: SharedSurfaceRunOptions; images?: import("../../../anubis/src/ollama.ts").ChatImage[] }): Promise<BoardRunResult> {
  const { runFullDevTask } = await import("../../../anubis/src/runner.ts");
  const result = await runFullDevTask(ctx.prompt, {
    root: ANUBIS_HOME,
    cwd: ctx.cwd,
    quiet: true,
    approvals: ctx.approvals,
    ...(ctx.images?.length ? { images: ctx.images } : {}),
    ...(ctx.sharedSurface ? { sharedSurface: ctx.sharedSurface } : {}),
  });
  const model = attributionFromModels((result.outputs ?? []).map((o) => o.model));
  return { summary: result.summary ?? "", filesWritten: result.filesWritten ?? [], ...(model ? { model } : {}), ...(result.sharedSurface ? { sharedSurface: result.sharedSurface } : {}), ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}) };
}

interface ParkedApproval {
  pending: PendingApproval;
  resolve: (decision: ApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Executor outcome is a delegate return: sanitize every field. */
function sanitizeRunResult(raw: unknown): BoardRunResult {
  const summary = strOf(snapField(raw, "summary"), SUMMARY_MAX * 2);
  const model = strOf(snapField(raw, "model"), 500);
  const toolCallsRaw = snapField(raw, "toolCalls");
  const stampRaw = snapField(raw, "sharedSurface");
  let sharedSurface: SharedRunStamp | undefined;
  if (stampRaw && typeof stampRaw === "object") {
    const steeringRaw = snapField(stampRaw, "steering");
    const steering: Array<{ steerer: string; ts: number }> = [];
    try {
      if (Array.isArray(steeringRaw)) {
        for (const entry of steeringRaw.slice(0, 256)) {
          const steerer = strOf(snapField(entry, "steerer"), 200);
          const ts = snapField(entry, "ts");
          if (steerer && typeof ts === "number" && Number.isFinite(ts)) steering.push({ steerer, ts });
        }
      }
    } catch { /* sanitized empty below */ }
    sharedSurface = {
      identity: snapField(stampRaw, "identity") as SharedRunStamp["identity"],
      personalSecretEnvRemoved: strListOf(snapField(stampRaw, "personalSecretEnvRemoved"), 256, 128),
      steering,
      steeringOverflow: (() => { const n = snapField(stampRaw, "steeringOverflow"); return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0; })(),
    };
  }
  return {
    summary,
    filesWritten: strListOf(snapField(raw, "filesWritten"), 512, 1000),
    ...(model ? { model } : {}),
    ...(sharedSurface ? { sharedSurface } : {}),
    ...(Array.isArray(toolCallsRaw) && toolCallsRaw.length ? { toolCalls: toolCallsRaw.slice(0, 256) as SessionToolCall[] } : {}),
  };
}

export class BoardRunManager {
  private status: BoardRunStatus = "idle";
  private runId: string | null = null;
  private title: string | null = null;
  private startedAt: number | null = null;
  private finishedAt: number | null = null;
  private message = "Nothing is running from this page yet.";
  private summary: string | null = null;
  private filesWritten: string[] = [];
  private error: string | null = null;
  private approvalsDecided = 0;
  private skill: { name: string; source: string; plainName: string } | null = null;
  private launchedBy: string | null = null;
  private attachedImages: string[] = [];
  private mentionNote = "";
  private sharedStamp: SharedRunStamp | null = null;
  private parked = new Map<string, ParkedApproval>();
  private stopRequested = false;
  private approvalSeq = 0;

  private readonly cwd: string;
  private readonly executor: BoardRunExecutor | null;
  private readonly cancelActive: () => boolean;
  private readonly recordDelegate: BoardRunManagerOptions["recordSession"] | null;
  private readonly approvalTimeoutMs: number;
  private readonly busyElsewhere: () => boolean;
  private readonly sharedSurface: boolean;
  private readonly serviceEnvNames: string[];

  constructor(opts: BoardRunManagerOptions) {
    this.cwd = validDir(snapField(opts, "cwd")) ?? "";
    const executor = snapField(opts, "executor");
    this.executor = executor === undefined ? defaultExecutor
      : typeof executor === "function" ? (executor as BoardRunExecutor) : null;
    const cancel = snapField(opts, "cancelActive");
    this.cancelActive = cancel === undefined ? cancelRuns
      : typeof cancel === "function" ? (cancel as () => boolean) : () => false;
    const record = snapField(opts, "recordSession");
    this.recordDelegate = record === undefined ? undefined
      : typeof record === "function" ? (record as BoardRunManagerOptions["recordSession"]) : null;
    const timeout = snapField(opts, "approvalTimeoutMs");
    this.approvalTimeoutMs = typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
      ? Math.min(Math.floor(timeout), 60 * 60_000) : DEFAULT_APPROVAL_TIMEOUT_MS;
    this.busyElsewhere = busyFnOf(snapField(opts, "busyElsewhere"));
    this.sharedSurface = snapField(opts, "sharedSurface") === true;
    this.serviceEnvNames = strListOf(snapField(opts, "serviceEnvNames"), 64, 128);
  }

  get busy(): boolean {
    return this.status === "running" || this.status === "waiting-approval";
  }

  snapshot(): BoardRunSnapshot {
    // Starter plain words precomputed here: summary is model-authored
    // and error is exception text — both can carry raw home/windows
    // paths, signed-query URLs, secret file names past redact().
    const plainSummary = this.summary ? plainMessageText(this.summary) : null;
    const plainError = this.error ? plainMessageText(this.error) : null;
    return {
      status: this.status,
      runId: this.runId,
      title: this.title,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      message: this.message,
      summary: this.summary,
      plainSummary: plainSummary?.text ?? null,
      filesWritten: [...this.filesWritten],
      plainFilesWritten: this.filesWritten.map(plainFileName),
      pendingApprovals: [...this.parked.values()].map((p) => ({ ...p.pending })),
      approvalsDecided: this.approvalsDecided,
      error: this.error,
      plainError: plainError?.text ?? null,
      privateFile: !!plainSummary?.privateFile || !!plainError?.privateFile,
      skill: this.skill ? { ...this.skill } : null,
      serviceIdentity: this.sharedSurface ? serviceIdentityFor("board-remote").id : null,
      launchedBy: this.launchedBy,
      personalSecretEnvRemoved: this.sharedStamp ? [...this.sharedStamp.personalSecretEnvRemoved] : [],
      steeringAttribution: this.sharedStamp ? this.sharedStamp.steering.map((a) => ({ ...a })) : [],
      attachedImages: [...this.attachedImages],
    };
  }

  /** The approval surface handed to the broker: park and wait for the page. */
  private surface: ApprovalSurface = (req) =>
    new Promise<ApprovalDecision>((resolve) => {
      const id = `ap-${++this.approvalSeq}`;
      const timeoutMs = this.approvalTimeoutMs;
      const timer = setTimeout(() => {
        if (this.parked.delete(id)) {
          this.approvalsDecided++;
          this.refreshWaiting();
          resolve("deny");
        }
      }, timeoutMs);
      timer.unref?.();
      this.parked.set(id, { pending: makePendingApproval(id, req), resolve, timer });
      this.refreshWaiting();
    });

  private refreshWaiting(): void {
    if (!this.busy) return;
    if (this.parked.size > 0) {
      this.status = "waiting-approval";
      this.message = `${BRAND.proseName} needs your okay before it goes on. Nothing happens until you decide below.${this.mentionNote}`;
    } else {
      this.status = "running";
      this.message = `${BRAND.proseName} is working on it. This page updates itself — you can stop it any time.${this.mentionNote}`;
    }
  }

  private broker(): ApprovalBroker {
    try {
      // Mode forced to "ask": the web never auto-approves (see header).
      return brokerFromConfig(loadRaConfig(ANUBIS_HOME), { mode: "ask", surface: this.surface });
    } catch {
      return new ApprovalBroker({ mode: "ask", surface: this.surface });
    }
  }

  private record(role: "user" | "assistant", content: string, model?: string, toolCalls?: SessionToolCall[]): void {
    try {
      if (this.recordDelegate === null) return; // unusable delegate: never the real store
      if (this.recordDelegate) return this.recordDelegate(role, content, model, toolCalls);
      const session = loadSession(this.cwd);
      appendMessage(session, role, content.slice(0, 4000), role === "assistant" && (model || toolCalls?.length) ? { ...(model ? { model } : {}), ...(toolCalls?.length ? { toolCalls } : {}) } : undefined);
      if (role === "user") {
        session.inProgress = { task: content.slice(0, 500), ts: Date.now() };
        saveSession(session);
      } else if (session.inProgress) {
        delete session.inProgress;
        saveSession(session);
      }
    } catch {
      // Session bookkeeping must never break the run itself.
    }
  }

  /**
   * Start a run. Returns the snapshot, or null when one is already
   * running (caller answers 409 — never queue silently).
   */
  start(
    prompt: string,
    opts: {
      /** Display title when the executor prompt is not the user's words (skill body). */
      title?: string;
      /** Skill this run follows, named in the snapshot (never the body). */
      skill?: { name: string; source: string; plainName: string };
      /** Session-record words when they differ from the executor prompt. */
      recordPrompt?: string;
      /** Human launching a shared-surface run (attribution, ROADMAP 506). */
      launchedBy?: string;
      /** W1-M4 residual: images attached from @mentions in the user's
       *  words + their paths + honest refusal notes. */
      images?: import("../../../anubis/src/ollama.ts").ChatImage[];
      attachedImages?: string[];
      refusedMentions?: string[];
    } = {},
  ): BoardRunSnapshot | null {
    if (typeof prompt !== "string") return null;
    const startOpts = {
      title: strOf(snapField(opts, "title"), 4000) || undefined,
      skill: (() => {
        const sk = snapField(opts, "skill");
        if (!sk || typeof sk !== "object") return undefined;
        const name = strOf(snapField(sk, "name"), 128);
        return name ? { name, source: strOf(snapField(sk, "source"), 64), plainName: strOf(snapField(sk, "plainName"), 200) } : undefined;
      })(),
      recordPrompt: typeof snapField(opts, "recordPrompt") === "string" ? strOf(snapField(opts, "recordPrompt"), 100_000) : undefined,
      launchedBy: typeof snapField(opts, "launchedBy") === "string" ? strOf(snapField(opts, "launchedBy"), 200) : undefined,
      images: (() => { const v = snapField(opts, "images"); return Array.isArray(v) ? v.slice(0, 16) : undefined; })(),
      attachedImages: strListOf(snapField(opts, "attachedImages"), 32, 500),
      refusedMentions: strListOf(snapField(opts, "refusedMentions"), 32, 500),
    };
    opts = startOpts as typeof opts;
    if (this.busy || this.busyElsewhere()) return null;
    this.runId = `board-${Date.now().toString(36)}-${++runSeq}`;
    this.title = clean((opts.title ?? prompt).trim().replace(/\s+/g, " "), TITLE_MAX);
    this.skill = opts.skill ? { ...opts.skill } : null;
    // Shared-surface attribution names the human; a reserved/empty
    // name is refused by name before anything runs. Local runs keep
    // no launcher record (unchanged).
    this.launchedBy = this.sharedSurface && opts.launchedBy !== undefined
      ? normalizeSteerer(opts.launchedBy, { requireHuman: true })
      : null;
    this.sharedStamp = null;
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.summary = null;
    this.filesWritten = [];
    this.error = null;
    this.approvalsDecided = 0;
    this.stopRequested = false;
    this.status = "running";
    this.attachedImages = (opts.attachedImages ?? []).map((f) => clean(String(f), 200));
    const notes: string[] = [];
    if (this.attachedImages.length) notes.push(`Attached image${this.attachedImages.length === 1 ? "" : "s"}: ${this.attachedImages.join(", ")}.`);
    for (const r of (opts.refusedMentions ?? []).slice(0, 4)) notes.push(`Could not attach ${clean(String(r), 200)}.`);
    this.mentionNote = notes.length ? ` ${notes.join(" ")}` : "";
    this.message = `${BRAND.proseName} is working on it. This page updates itself — you can stop it any time.${this.mentionNote}`;
    this.record("user", opts.recordPrompt ?? prompt);

    const executor = this.executor;
    void (async () => {
      try {
        if (!executor) throw new Error("the run executor is unavailable — nothing was run");
        const rawResult: unknown = await executor({
          prompt,
          cwd: this.cwd,
          approvals: this.broker(),
          ...(opts.images?.length ? { images: opts.images } : {}),
          ...(this.sharedSurface
            ? { sharedSurface: { surface: "board-remote" as const, ...(this.launchedBy ? { launchedBy: this.launchedBy } : {}), ...(this.serviceEnvNames.length ? { serviceEnvNames: this.serviceEnvNames } : {}) } }
            : {}),
        });
        const result = sanitizeRunResult(rawResult);
        if (result.sharedSurface) this.sharedStamp = result.sharedSurface;
        this.filesWritten = result.filesWritten.map((f) => clean(f, 500));
        this.summary = result.summary ? clean(result.summary, SUMMARY_MAX) : null;
        if (this.stopRequested) {
          this.status = "stopped";
          this.message = `Stopped. Anything ${BRAND.proseName} already changed stays changed — Undo above can put files back.${this.mentionNote}`;
        } else if (!this.summary) {
          this.status = "failed";
          this.error = `The run finished without a summary, so ${BRAND.proseName} cannot say what it did. Check Recent work, or run it again from the terminal for full output.`;
          this.message = `That did not finish cleanly.${this.mentionNote}`;
        } else {
          this.status = "done";
          this.message = (this.filesWritten.length
            ? `Done — ${this.filesWritten.length} file${this.filesWritten.length === 1 ? "" : "s"} changed. Read the result below.`
            : "Done — no files were changed. Read the result below.") + this.mentionNote;
        }
        if (this.summary) this.record("assistant", this.summary, result.model, result.toolCalls);
      } catch (e) {
        let rawText = "";
        try { rawText = e instanceof Error ? String(e.message ?? "") : typeof e === "string" ? e : "the run failed"; }
        catch { rawText = "the run failed"; }
        const text = clean(rawText, 1000) || "the run failed";
        if (this.stopRequested) {
          this.status = "stopped";
          this.message = `Stopped. Anything ${BRAND.proseName} already changed stays changed — Undo above can put files back.${this.mentionNote}`;
        } else {
          this.status = "failed";
          this.error = text;
          this.message = `That did not finish cleanly. The reason is below — nothing was hidden.${this.mentionNote}`;
        }
      } finally {
        // No approval may outlive its run.
        for (const [id, parked] of this.parked) {
          clearTimeout(parked.timer);
          parked.resolve("deny");
          this.parked.delete(id);
        }
        this.finishedAt = Date.now();
      }
    })();
    return this.snapshot();
  }

  /** Decide one pending approval. False when the id is unknown/stale. */
  decide(id: string, decision: ApprovalDecision): boolean {
    if (typeof id !== "string" || !id || id.length > 128) return false;
    if (!APPROVAL_DECISIONS.includes(decision)) return false;
    const parked = this.parked.get(id);
    if (!parked) return false;
    this.parked.delete(id);
    clearTimeout(parked.timer);
    this.approvalsDecided++;
    parked.resolve(decision);
    this.refreshWaiting();
    return true;
  }

  /** Stop the current run: deny pending approvals, cancel the agent. */
  stop(): boolean {
    if (!this.busy) return false;
    this.stopRequested = true;
    for (const [id, parked] of this.parked) {
      clearTimeout(parked.timer);
      this.approvalsDecided++;
      parked.resolve("deny");
      this.parked.delete(id);
    }
    try { this.cancelActive(); } catch { /* stop still denies + reports */ }
    this.message = `Stopping… ${BRAND.proseName} will wind down and report what it had already changed.`;
    return true;
  }
}
