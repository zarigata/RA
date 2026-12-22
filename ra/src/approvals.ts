// Interactive approvals (P8 W1-B1) — the surface behind every `ask`
// permission, every pre-apply edit review (W1-B3), and every
// cannot-check ask-mode routing (P6.4 HookRuntime onCheckAsk seam).
//
// Before this module, `ask` silently denied: the agent path called
// canRunTool(config, tool) with no onAsk, so a user who configured
// `ask` got refusals, never a prompt. Now the agent asks an
// ApprovalBroker. The broker owns:
//   - the permission mode (ask / auto / read-only / plan),
//   - session grants ("allow for this session"),
//   - persisted rules ("always": tool-level allow, or a bash prefix,
//     written to the resolved config file),
//   - the approval event log (NDJSON + Board read it),
//   - the interactive surface seam (TUI modal in app.ts; tests inject
//     a scripted surface; headless has NO surface and fails closed
//     BY NAME — never a silent deny, never a silent allow).

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";

/** W1-m residual (2026-12-20), PROVISIONAL: config read before an
 * "always" grant merge. Oversize/non-file refuses by name and the
 * file is left untouched — never merged-as-empty and overwritten. */
export const APPROVALS_CONFIG_MAX_BYTES = 16 * 10216 * 1024;
import { dirname } from "node:path";
import type { RaConfig } from "../../anubis/src/config.ts";
import { resolveConfigPath } from "../../anubis/src/config.ts";
import { diffLines, formatDiffWithLines } from "./diff.ts";

export type PermissionMode = "ask" | "auto" | "read-only" | "plan";
export const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "auto", "read-only", "plan"];

export function isPermissionMode(v: string): v is PermissionMode {
  return (PERMISSION_MODES as readonly string[]).includes(v);
}

export type ApprovalDecision = "allow-once" | "allow-session" | "allow-always" | "deny";

export interface ApprovalRequest {
  /** Tool verb asking (write/edit/bash/…), or "check" for cannot-check routing. */
  tool: string;
  /** One-line args summary shown to the user (path, command, …). */
  summary: string;
  /** Full detail (bash command, MCP args, check detail). */
  detail?: string;
  /** Unified diff preview for edits (rendered with line numbers). */
  diffPreview?: string;
  /** Bash prefix an "always" grant would persist (first word(s) of the command). */
  bashPrefix?: string;
  /** Why approval is needed: permission rule, edit review, or cannot-check. */
  reason: "permission-ask" | "edit-review" | "check-ask" | "host-approval";
}

export interface ApprovalEvent {
  type: "approval.requested" | "approval.decided";
  at: string;
  tool: string;
  summary: string;
  reason: ApprovalRequest["reason"];
  decision?: ApprovalDecision;
  /** How the decision was reached: surface prompt, session grant, persisted rule, mode, headless fail-closed. */
  via?: "prompt" | "session-grant" | "persisted-rule" | "mode-auto" | "headless-deny";
}

/** The interactive surface: TUI modal, or a scripted test double. */
export type ApprovalSurface = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export interface ApprovalBrokerOptions {
  mode?: PermissionMode;
  surface?: ApprovalSurface;
  /** Config file "always" grants persist to. Default: resolved ra.json. */
  configPath?: string;
  /** Event sink (NDJSON run events / Board). */
  onEvent?: (event: ApprovalEvent) => void;
  /** Persisted rules already in config (tool allows + bash prefixes). */
  persistedTools?: ReadonlySet<string>;
  persistedBashPrefixes?: readonly string[];
  /** Skip disk writes for "always" (tests that assert the write use a tmp configPath). */
  persist?: boolean;
}

/** The bash prefix an "always" grant covers: first segment, first two words max. */
export function bashPrefixFor(command: string): string {
  const seg = command.trim().split(/&&|\|\||;|\|/)[0]!.trim();
  const words = seg.split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  // `git status` style: keep the subcommand for known multi-word tools.
  const twoWord = new Set(["git", "bun", "npm", "npx", "go", "cargo", "docker", "kubectl", "ra"]);
  return words.length > 1 && twoWord.has(words[0]!) ? `${words[0]} ${words[1]}` : words[0]!;
}

export function bashPrefixMatches(prefixes: readonly string[], command: string): boolean {
  const seg = command.trim();
  return prefixes.some((p) => p && (seg === p || seg.startsWith(`${p} `) || seg.startsWith(`${p}\t`)));
}

/** Persist an "always" grant into the config file (atomic tmp+rename). */
export function persistApprovalRule(configPath: string, rule: { tool?: string; bashPrefix?: string }): void {
  let cfg: Record<string, unknown> = {};
  const bounded = readJsonFileBounded(configPath, APPROVALS_CONFIG_MAX_BYTES);
  if (bounded.ok) {
    cfg = bounded.value as Record<string, unknown>;
  } else if (bounded.reason === "too_large" || bounded.reason === "unreadable") {
    throw new Error(`approval grant not persisted: config ${configPath} is ${bounded.reason === "too_large" ? `too large (${bounded.size} bytes, cap ${APPROVALS_CONFIG_MAX_BYTES})` : "not a readable regular file"} — left untouched, grant applies to this session only`);
  } // missing/corrupt keep prior semantics: start from {}
  const permission = (typeof cfg.permission === "object" && cfg.permission !== null ? cfg.permission : {}) as Record<string, unknown>;
  if (rule.tool) {
    const tool = (typeof permission.tool === "object" && permission.tool !== null ? permission.tool : {}) as Record<string, string>;
    tool[rule.tool] = "allow";
    permission.tool = tool;
  }
  if (rule.bashPrefix) {
    const prefixes = Array.isArray(permission.bashPrefixes) ? (permission.bashPrefixes as string[]) : [];
    if (!prefixes.includes(rule.bashPrefix)) prefixes.push(rule.bashPrefix);
    permission.bashPrefixes = prefixes;
  }
  cfg.permission = permission;
  mkdirSync(dirname(configPath), { recursive: true });
  const tmp = `${configPath}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8");
  renameSync(tmp, configPath);
}

/** Read persisted approval rules out of a loaded config. */
export function persistedRulesFromConfig(config: RaConfig): { tools: Set<string>; bashPrefixes: string[] } {
  const tools = new Set<string>();
  for (const [k, v] of Object.entries(config.permission?.tool ?? {})) if (v === "allow") tools.add(k);
  const raw = (config.permission as { bashPrefixes?: unknown } | undefined)?.bashPrefixes;
  const bashPrefixes = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
  return { tools, bashPrefixes };
}

export class ApprovalBroker {
  readonly events: ApprovalEvent[] = [];
  private sessionGrants = new Set<string>();
  private sessionBashPrefixes: string[] = [];
  private persistedTools: Set<string>;
  private persistedBashPrefixes: string[];
  mode: PermissionMode;

  constructor(private opts: ApprovalBrokerOptions = {}) {
    this.mode = opts.mode ?? "ask";
    this.persistedTools = new Set(opts.persistedTools ?? []);
    this.persistedBashPrefixes = [...(opts.persistedBashPrefixes ?? [])];
  }

  get hasSurface(): boolean {
    return typeof this.opts.surface === "function";
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  /** Session/persisted grant lookup without prompting (bash prefix aware). */
  granted(req: ApprovalRequest): "session-grant" | "persisted-rule" | null {
    if (this.sessionGrants.has(req.tool)) return "session-grant";
    if (this.persistedTools.has(req.tool)) return "persisted-rule";
    if (req.tool === "bash" && req.detail) {
      if (bashPrefixMatches(this.sessionBashPrefixes, req.detail)) return "session-grant";
      if (bashPrefixMatches(this.persistedBashPrefixes, req.detail)) return "persisted-rule";
    }
    return null;
  }

  private emit(event: ApprovalEvent): void {
    this.events.push(event);
    this.opts.onEvent?.(event);
  }

  /**
   * Ask for approval. Returns true when the action may proceed.
   * Denial reasons are the caller's to phrase; `lastDenial` carries
   * the named headless fail-closed text so no denial is ever silent.
   */
  lastDenial: string | null = null;

  /** Persist "always" best-effort: an oversize/unreadable config
   * refuses by name (console) but the session grant already given
   * stands — never crash the approval, never clobber the config. */
  private persistBestEffort(rule: { tool?: string; bashPrefix?: string }): void {
    try {
      persistApprovalRule(this.opts.configPath ?? resolveConfigPath(), rule);
    } catch (e) {
      console.warn(e instanceof Error ? e.message : String(e));
    }
  }

  async ask(req: ApprovalRequest): Promise<boolean> {
    this.lastDenial = null;
    this.emit({ type: "approval.requested", at: new Date().toISOString(), tool: req.tool, summary: req.summary, reason: req.reason });
    const decide = (decision: ApprovalDecision, via: ApprovalEvent["via"]): boolean => {
      this.emit({ type: "approval.decided", at: new Date().toISOString(), tool: req.tool, summary: req.summary, reason: req.reason, decision, via });
      return decision !== "deny";
    };
    if (this.mode === "auto") return decide("allow-once", "mode-auto");
    if (this.mode === "read-only" && req.reason !== "check-ask") {
      this.lastDenial = `tool '${req.tool}' denied: permission mode is read-only (fix: switch mode with /mode ask, or re-run without --permission-mode read-only)`;
      return decide("deny", "headless-deny");
    }
    const grant = this.granted(req);
    if (grant) return decide("allow-session", grant);
    if (!this.hasSurface) {
      // Headless law (W2): ask fails closed BY NAME. The old behaviour
      // was a silent deny indistinguishable from a config deny; this
      // names the missing surface and the exact unblock.
      this.lastDenial =
        `tool '${req.tool}' requires approval (${req.reason}: ${req.summary}) and no interactive approval surface is attached — denied. ` +
        `Next: run in the TUI to approve interactively, or pass --auto-approve / --permission-mode auto for headless runs.`;
      return decide("deny", "headless-deny");
    }
    const decision = await this.opts.surface!(req);
    if (decision === "allow-session") {
      this.sessionGrants.add(req.tool);
      if (req.tool === "bash" && req.bashPrefix) this.sessionBashPrefixes.push(req.bashPrefix);
    } else if (decision === "allow-always") {
      this.sessionGrants.add(req.tool);
      if (req.tool === "bash" && req.bashPrefix) {
        this.sessionBashPrefixes.push(req.bashPrefix);
        this.persistedBashPrefixes.push(req.bashPrefix);
        if (this.opts.persist !== false) this.persistBestEffort({ bashPrefix: req.bashPrefix });
      } else if (req.tool !== "check") {
        this.persistedTools.add(req.tool);
        if (this.opts.persist !== false) this.persistBestEffort({ tool: req.tool });
      }
    } else if (decision === "deny") {
      this.lastDenial = `tool '${req.tool}' denied by user at the approval prompt (${req.summary}). Next: adjust the request, or approve it when prompted again.`;
    }
    return decide(decision, "prompt");
  }

  /** P6.4 cannot-check ask-mode seam (HookRuntime onCheckAsk). Sync surface required. */
  checkAsk(check: string, detail: string): boolean {
    if (this.mode === "auto") return true;
    if (!this.hasSurface) {
      this.lastDenial = `check '${check}' could not run (${detail.slice(0, 160)}) and no interactive approval surface is attached — stopped by name. Next: fix the check, or run in the TUI / with --auto-approve to approve proceeding.`;
      return false;
    }
    // The hook seam is synchronous; the broker records the request and
    // denies by name unless a synchronous decision is already granted.
    // Interactive surfaces resolve cannot-check prompts through
    // askCheckAsync in the agent path; here a prior session grant for
    // "check" is the only sync approval.
    if (this.sessionGrants.has("check")) return true;
    this.emit({ type: "approval.requested", at: new Date().toISOString(), tool: "check", summary: check, reason: "check-ask" });
    this.lastDenial = `check '${check}' could not run (${detail.slice(0, 160)}) and no synchronous approval is granted — stopped by name. Next: fix the check, or grant check approvals for the session.`;
    return false;
  }

  /** Async cannot-check approval (agent path, TUI surface). */
  async askCheck(check: string, detail: string): Promise<boolean> {
    return this.ask({ tool: "check", summary: check, detail, reason: "check-ask" });
  }
}

/** Build the broker for a run from config + run options. */
export function brokerFromConfig(
  config: RaConfig,
  opts: { mode?: PermissionMode; surface?: ApprovalSurface; onEvent?: (e: ApprovalEvent) => void; configPath?: string } = {},
): ApprovalBroker {
  const persisted = persistedRulesFromConfig(config);
  const mode = opts.mode ?? ((config.permission as { mode?: string } | undefined)?.mode as PermissionMode | undefined) ?? "ask";
  return new ApprovalBroker({
    mode: isPermissionMode(mode) ? mode : "ask",
    surface: opts.surface,
    onEvent: opts.onEvent,
    configPath: opts.configPath,
    persistedTools: persisted.tools,
    persistedBashPrefixes: persisted.bashPrefixes,
  });
}

// ------------------------------------------------------------------
// Prompt rendering (shared by TUI modal, legacy readline, screenshots)

export const APPROVAL_CHOICES = [
  { key: "y", decision: "allow-once" as const, label: "Allow once" },
  { key: "s", decision: "allow-session" as const, label: "Allow for session" },
  { key: "a", decision: "allow-always" as const, label: "Always allow (persist rule)" },
  { key: "n", decision: "deny" as const, label: "Deny" },
];

export function parseApprovalKey(key: string): ApprovalDecision | null {
  const k = key.trim().toLowerCase();
  if (k === "y" || k === "yes" || k === "enter" || k === "") return "allow-once";
  if (k === "s" || k === "session") return "allow-session";
  if (k === "a" || k === "always") return "allow-always";
  if (k === "n" || k === "no" || k === "escape" || k === "esc") return "deny";
  return null;
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): tool/summary/
 *  bashPrefix echoed whole, so a model-supplied 100K summary (or
 *  tool+prefix pair) rendered a 100,224/200,261-char approval
 *  prompt, flooding the very surface meant to gate it; detail/diff
 *  line slices dropped lines silently. Identifier cap 512 / prose
 *  cap 2,048 mirror prior render slices; truncation/omission
 *  named, normal prompts byte-identical, already-marked text
 *  un-re-truncated, request data untouched. */
export const APPROVAL_RENDER_ID_MAX_CHARS = 512;
export const APPROVAL_RENDER_SUMMARY_MAX_CHARS = 2_048;
const APPROVAL_RENDER_TRUNCATED_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundApprovalText(text: string, cap: number, what: string): string {
  if (typeof text !== "string") text = String(text ?? "");
  if (text.length <= cap) return text;
  if (text.length <= cap + 128 && APPROVAL_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${what} truncated in approval render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/** Render the approval prompt as plain lines (ink/stone/brass language). */
export function renderApprovalPrompt(req: ApprovalRequest, width = 72): string[] {
  const rule = "─".repeat(Math.max(20, Math.min(width, 72)));
  const lines = [
    `╭─ RA approval ${rule.slice(14)}`,
    `│ tool: ${boundApprovalText(req.tool, APPROVAL_RENDER_ID_MAX_CHARS, "tool")} — ${boundApprovalText(req.summary, APPROVAL_RENDER_SUMMARY_MAX_CHARS, "summary")}`,
  ];
  if (req.detail && req.detail !== req.summary) {
    const detailLines = String(req.detail).split("\n");
    for (const l of detailLines.slice(0, 6)) lines.push(`│   ${l.slice(0, width - 6)}`);
    if (detailLines.length > 6) lines.push(`│   … ${detailLines.length - 6} more detail line(s) omitted in approval render (6-line cap)`);
  }
  if (req.diffPreview) {
    lines.push("│ diff preview:");
    const diffLines = String(req.diffPreview).split("\n");
    for (const l of diffLines.slice(0, 24)) lines.push(`│ ${l.slice(0, width - 4)}`);
    if (diffLines.length > 24) lines.push(`│ … ${diffLines.length - 24} more diff line(s) omitted in approval render (24-line cap)`);
  }
  if (req.bashPrefix) lines.push(`│ always = persist bash prefix rule: ${boundApprovalText(req.bashPrefix, APPROVAL_RENDER_ID_MAX_CHARS, "bash prefix")} *`);
  lines.push("│ [y] allow once   [s] allow session   [a] always   [n] deny");
  lines.push(`╰${rule}`);
  return lines;
}

/** Unified diff preview with line numbers for an edit (old → new). */
export function editDiffPreview(oldText: string, newText: string, maxLines = 40): string {
  return formatDiffWithLines(diffLines(oldText, newText), { maxLines });
}
