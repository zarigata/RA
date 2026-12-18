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

/**
 * Build the pending-approval snapshot entry shared by the composer
 * run and the workflow launcher: raw fields redacted+capped for
 * advanced, plain fields precomputed for starter (starter render
 * never reads the raw ones, test-pinned).
 */
export function makePendingApproval(id: string, req: ApprovalRequest): PendingApproval {
  const summary = clean(req.summary, 500);
  const detail = req.detail ? clean(req.detail, DETAIL_MAX) : undefined;
  const diffPreview = req.diffPreview ? clean(req.diffPreview, DIFF_MAX) : undefined;
  const plainSummary = plainApprovalText(summary);
  const plainDetail = detail ? plainApprovalText(detail) : undefined;
  const plainDiff = diffPreview ? plainApprovalText(diffPreview) : undefined;
  return {
    id,
    tool: req.tool,
    summary,
    ...(detail ? { detail } : {}),
    ...(diffPreview ? { diffPreview } : {}),
    ...(req.bashPrefix ? { bashPrefix: req.bashPrefix } : {}),
    reason: req.reason,
    requestedAt: Date.now(),
    plainSummary: plainSummary.text,
    ...(plainDetail ? { plainDetail: plainDetail.text } : {}),
    ...(plainDiff ? { plainDiffPreview: plainDiff.text } : {}),
    privateFile: plainSummary.privateFile || !!plainDetail?.privateFile || !!plainDiff?.privateFile,
    ...(req.bashPrefix ? { plainBashPrefix: plainApprovalText(req.bashPrefix).text } : {}),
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

  constructor(private opts: BoardRunManagerOptions) {}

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
      serviceIdentity: this.opts.sharedSurface ? serviceIdentityFor("board-remote").id : null,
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
      const timeoutMs = this.opts.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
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
      if (this.opts.recordSession) return this.opts.recordSession(role, content, model, toolCalls);
      const session = loadSession(this.opts.cwd);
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
    if (this.busy || this.opts.busyElsewhere?.()) return null;
    this.runId = `board-${Date.now().toString(36)}-${++runSeq}`;
    this.title = clean((opts.title ?? prompt).trim().replace(/\s+/g, " "), TITLE_MAX);
    this.skill = opts.skill ? { ...opts.skill } : null;
    // Shared-surface attribution names the human; a reserved/empty
    // name is refused by name before anything runs. Local runs keep
    // no launcher record (unchanged).
    this.launchedBy = this.opts.sharedSurface && opts.launchedBy !== undefined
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

    const executor = this.opts.executor ?? defaultExecutor;
    void (async () => {
      try {
        const result = await executor({
          prompt,
          cwd: this.opts.cwd,
          approvals: this.broker(),
          ...(opts.images?.length ? { images: opts.images } : {}),
          ...(this.opts.sharedSurface
            ? { sharedSurface: { surface: "board-remote" as const, ...(this.launchedBy ? { launchedBy: this.launchedBy } : {}), ...(this.opts.serviceEnvNames ? { serviceEnvNames: this.opts.serviceEnvNames } : {}) } }
            : {}),
        });
        if (result.sharedSurface) this.sharedStamp = result.sharedSurface;
        this.filesWritten = (result.filesWritten ?? []).map((f) => clean(String(f), 500));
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
        const text = clean(e instanceof Error ? e.message : String(e), 1000);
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
    (this.opts.cancelActive ?? cancelRuns)();
    this.message = `Stopping… ${BRAND.proseName} will wind down and report what it had already changed.`;
    return true;
  }
}
