// Compaction survival contract (P6.4 video lessons).
//
// What the harness throws away decides what the model can still do.
// Claude Code's compaction drops conversation-only rules (the pnpm
// example); pi keeps the newest messages verbatim. RA's contract:
//
// 1. Structured summary — six named sections, never a freeform blob:
//    intent, decisions, files touched, errors+fixes, pending, and a
//    verbatim rules block. Deterministic parts (files, errors,
//    rules) are computed from the span, not paraphrased by a model.
// 2. Verbatim rules block — rule-shaped lines from user messages in
//    the folded span are carried byte-for-byte, so a rule stated
//    once in conversation survives the fold.
// 3. Re-injection set — after folding, project instructions
//    (AGENTS.md/RA.md chain + rules), the active plan (TODO list /
//    .ra/plan.md), and up to N most-recently edited files are
//    re-read from disk and re-injected, Claude Code style.
// 4. Keep-newest-verbatim — the newest messages are never
//    paraphrased (pi); the fold only touches the middle.
// 5. Threshold per profile (harness/wiring.ts
//    compactionThresholdTokens) — a cost/quality tradeoff, not a
//    constant; mega-windows compact at ≤40% (NoLiMa context rot).
//
// Every compaction leaves a CompactionEvent (run record + Board
// tree node + PreCompact hook payload carries the re-injection
// set), so a fold is never silent.

import { join } from "node:path";
import { loadMemoryChain, loadRules } from "./rules.ts";
import { readJsonFileBounded, readTextFileHead } from "./server/bounded-json.ts";

export interface CompactionMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** W1-M4: attached images ride the task-anchor message; head/tail
   *  are kept by reference through compaction and prune, so images
   *  survive the fold (pinned in image-mention-surfaces.test.ts). */
  images?: import("../../anubis/src/ollama.ts").ChatImage[];
}

export interface CompactionPlanV2 {
  /** System message + first user message (the task anchor). Never folded. */
  head: CompactionMessage[];
  /** Middle span folded into the structured summary. */
  summarize: CompactionMessage[];
  /** Newest messages, kept byte-for-byte (pi). */
  verbatimTail: CompactionMessage[];
}

/**
 * Pure: plan a contract compaction. Returns null when the prompt is
 * under threshold or there is no middle span worth folding (head +
 * verbatim tail already cover everything).
 */
/** W1-m core bounds (PROVISIONAL, 2026-12-22): null messages/opts/
 *  entries crashed plan/extract/prune/assemble/reinjection; a NaN
 *  threshold folded anyway; cap=0 still returned a row (rules) or
 *  every row (errors, slice(-0)); a string filesWritten/editedFiles
 *  char-split into fake paths; a throwing toString escaped the
 *  policy refusal; COMPACTION_SECTIONS/POLICY_KINDS accepted pushed
 *  poison. Deny/default: unreadable shapes read as empty, an
 *  unreadable threshold never folds, caps clamp (0 means 0, NaN the
 *  default), registries frozen. Normal behaviour byte-identical. */
const isMsg = (m: unknown): m is CompactionMessage =>
  !!m && typeof m === "object"
  && typeof (m as CompactionMessage).role === "string"
  && typeof (m as CompactionMessage).content === "string";
const safeMessages = (v: unknown): CompactionMessage[] =>
  Array.isArray(v) ? v.filter(isMsg) : [];
const safeCap = (v: unknown, dflt: number, max: number): number =>
  typeof v !== "number" || Number.isNaN(v) ? dflt
    : Math.min(max, Math.max(0, Math.floor(v)));
const safeTail = (v: unknown): number =>
  v === Infinity ? Infinity
    : typeof v !== "number" || Number.isNaN(v) ? 2
    : Math.max(2, Math.floor(v));
const safeGetC = (obj: unknown, key: string): unknown => {
  try { return obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined; }
  catch { return undefined; }
};

export function planCompactionV2(
  messages: CompactionMessage[],
  opts: { thresholdChars: number; verbatimTail: number },
): CompactionPlanV2 | null {
  const msgs = safeMessages(messages);
  const threshold = safeGetC(opts, "thresholdChars");
  if (typeof threshold !== "number" || Number.isNaN(threshold)) return null;
  const total = msgs.reduce((n, m) => n + m.content.length, 0);
  if (total <= threshold) return null;
  messages = msgs;
  const head: CompactionMessage[] = [];
  let idx = 0;
  if (messages[0]?.role === "system") {
    head.push(messages[0]);
    idx = 1;
  }
  // Task anchor: the first user message states the objective; it is
  // never paraphrased either.
  const firstUser = messages.findIndex((m, i) => i >= idx && m.role === "user");
  if (firstUser >= 0) {
    head.push(messages[firstUser]!);
    idx = firstUser + 1;
  }
  const tailCount = safeTail(safeGetC(opts, "verbatimTail"));
  const tailStart = Math.max(idx, messages.length - tailCount);
  const verbatimTail = messages.slice(tailStart);
  const summarize = messages.slice(idx, tailStart);
  if (summarize.length < 2) return null;
  return { head, summarize, verbatimTail };
}

// ------------------------------------------------------------ extraction

const RULE_VERB_RE = /\b(use|run|install|write|edit|commit|push|call|name|keep|avoid|prefer|never|always|must|do not|don't|only|required|forbidden|instead)\b/i;
const RULE_MARK_RE = /\b(never|always|must|must not|do not|don't|only|instead|required|forbidden|avoid|prefer|not)\b/i;

/**
 * Verbatim rules block: rule-shaped lines from user messages in the
 * folded span, byte-for-byte. Heuristic by design (imperative verb +
 * rule marker); the strong path for file-based rules is the
 * re-injection set below. A line like "Use pnpm, never npm" matches;
 * "the test is not passing" does not (no imperative verb).
 */
export function extractVerbatimRules(messages: CompactionMessage[], cap = 20): string[] {
  cap = safeCap(cap, 20, 1_000);
  if (cap === 0) return [];
  messages = safeMessages(messages);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== "user") continue;
    if (m.content.startsWith("Tool result:")) continue; // tool output is not instruction
    for (const rawLine of m.content.split("\n")) {
      const line = rawLine.trim().replace(/^[-*]\s+/, "");
      if (line.length < 8 || line.length > 240) continue;
      if (!RULE_VERB_RE.test(line) || !RULE_MARK_RE.test(line)) continue;
      if (seen.has(line)) continue;
      seen.add(line);
      out.push(line);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

const EDIT_VERB_RE = /^(WRITE|EDIT|MULTIEDIT)\s+(\S+)/gm;

/** Files touched in the span: run-record writes ∪ edit verbs in assistant turns. */
export function extractFilesTouched(messages: CompactionMessage[], filesWritten: string[] = []): string[] {
  // W2: Map-backed recency order (delete+set is O(1)); the old
  // indexOf+splice was O(n²) in distinct files on long sessions.
  // Capped at the 200 most recent so the folded summary stays
  // bounded no matter how many files a session touched.
  const order = new Map<string, true>();
  const touch = (p: unknown) => {
    if (typeof p !== "string" || p.length > 8_192) return;
    const clean = p.replace(/^["'`]|["'`]$/g, "");
    if (!clean) return;
    order.delete(clean);
    order.set(clean, true);
  };
  for (const m of safeMessages(messages)) {
    if (m.role !== "assistant") continue;
    for (const match of m.content.matchAll(EDIT_VERB_RE)) touch(match[2]!);
  }
  for (const f of Array.isArray(filesWritten) ? filesWritten : []) touch(f);
  return [...order.keys()].slice(-200);
}

export interface ErrorFix {
  error: string;
  fixed: boolean;
}

/** Tool errors in the span, and whether a later tool result succeeded. */
export function extractErrorsAndFixes(messages: CompactionMessage[], cap = 10): ErrorFix[] {
  cap = safeCap(cap, 10, 1_000);
  if (cap === 0) return [];
  const out: ErrorFix[] = [];
  let lastErrorIdx = -1;
  safeMessages(messages).forEach((m, i) => {
    if (m.role !== "user" || !m.content.startsWith("Tool result:")) return;
    const errLine = m.content.split("\n").find((l) => l.startsWith("Error:"));
    if (errLine) {
      out.push({ error: errLine.slice(0, 200), fixed: false });
      lastErrorIdx = i;
    } else if (lastErrorIdx >= 0 && out.length) {
      out[out.length - 1]!.fixed = true;
      lastErrorIdx = -1;
    }
  });
  return out.slice(-cap);
}

// ------------------------------------------------------------ summary schema

export const COMPACTION_SECTIONS = Object.freeze(["Intent", "Decisions", "Files touched", "Errors and fixes", "Pending", "Verbatim rules"] as const);

export interface StructuredSummary {
  intent: string;
  decisions: string[];
  filesTouched: string[];
  errorsAndFixes: string[];
  pending: string[];
  verbatimRules: string[];
}

/** Schema prompt for the compaction model: narrative sections only. */
export const COMPACTION_NARRATIVE_PROMPT = [
  "Summarize the agent conversation span below so work can continue with full fidelity.",
  "Output EXACTLY these three sections, in this order, nothing else:",
  "## Intent",
  "One short paragraph: the task goal and its acceptance conditions.",
  "## Decisions",
  "Bullet lines: decisions made and their reasons. One per line, starting with '- '.",
  "## Pending",
  "Bullet lines: open items, blockers, and the exact next step. One per line, starting with '- '.",
  "Drop pleasantries and redundant tool output. Keep one line on why each abandoned approach was abandoned.",
].join("\n");

function sectionBody(text: string, name: string): string | null {
  const re = new RegExp(`^##\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^##\s+/m);
  return (next >= 0 ? rest.slice(0, next) : rest).trim();
}

function bulletLines(body: string): string[] {
  return body.split("\n").map((l) => l.trim().replace(/^[-*]\s+/, "")).filter(Boolean).slice(0, 1_000);
}

/** Parse the model's three narrative sections. Null when any is missing. */
export function parseNarrativeSections(text: string): { intent: string; decisions: string[]; pending: string[] } | null {
  if (typeof text !== "string") return null;
  const intent = sectionBody(text, "Intent");
  const decisions = sectionBody(text, "Decisions");
  const pending = sectionBody(text, "Pending");
  if (intent == null || decisions == null || pending == null) return null;
  return { intent, decisions: bulletLines(decisions), pending: bulletLines(pending) };
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): summary/reinjection
 *  fields echoed whole, rows uncapped, threw on null — 10K-char
 *  fields x 1K rows rendered summary 50,025,089 / reinjection
 *  20,013,177 chars on 03d98b1 (10K rows OOM-killed the probe).
 *  Intent/narrative prose 8,192 (upstream fallback slice is 2,000;
 *  headroom so a real intent is never clipped), bullets 2,048,
 *  rows 100/section mirror prior render caps; reinjection body
 *  262,144 matches the instruction-cap ceiling, total render
 *  budget 1,048,576, so a legitimate re-injection is never clipped. Truncation/omission named,
 *  normal output byte-identical, already-marked text
 *  un-re-truncated, hostile shapes render. */
export const SUMMARY_RENDER_INTENT_MAX_CHARS = 8_192;
export const SUMMARY_RENDER_BULLET_MAX_CHARS = 2_048;
export const SUMMARY_RENDER_ROWS_MAX = 100;
export const REINJECTION_RENDER_NAME_MAX_CHARS = 512;
export const REINJECTION_RENDER_BODY_MAX_CHARS = 262_144;
export const REINJECTION_RENDER_ROWS_MAX = 100;
export const REINJECTION_RENDER_TOTAL_MAX_CHARS = 1_048_576;
const COMPACTION_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundCompactionRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && COMPACTION_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
const compactionArr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Render the full six-section structured summary. */
export function renderStructuredSummary(s: StructuredSummary): string {
  const sum: any = s ?? {};
  const bullets = (raw: unknown, empty: string, label: string) => {
    const xs = compactionArr(raw);
    if (!xs.length) return `- ${empty}`;
    const shown = xs.slice(0, SUMMARY_RENDER_ROWS_MAX).map((x) => `- ${boundCompactionRender(x, label, SUMMARY_RENDER_BULLET_MAX_CHARS)}`);
    if (xs.length > shown.length) shown.push(`- (${xs.length - shown.length} more ${label}(s) omitted in render: ${SUMMARY_RENDER_ROWS_MAX}-row cap)`);
    return shown.join("\n");
  };
  return [
    "## Intent",
    boundCompactionRender(sum.intent, "intent", SUMMARY_RENDER_INTENT_MAX_CHARS) || "(not recorded)",
    "## Decisions",
    bullets(sum.decisions, "(none recorded)", "decision"),
    "## Files touched",
    bullets(sum.filesTouched, "(none)", "file"),
    "## Errors and fixes",
    bullets(sum.errorsAndFixes, "(none)", "error"),
    "## Pending",
    bullets(sum.pending, "(none recorded)", "pending"),
    "## Verbatim rules",
    bullets(sum.verbatimRules, "(none stated)", "rule"),
  ].join("\n");
}

/** Validate a rendered summary carries all six schema sections. */
export function parseStructuredSummary(text: string): StructuredSummary | null {
  if (typeof text !== "string") return null;
  const intent = sectionBody(text, "Intent");
  const decisions = sectionBody(text, "Decisions");
  const files = sectionBody(text, "Files touched");
  const errors = sectionBody(text, "Errors and fixes");
  const pending = sectionBody(text, "Pending");
  const rules = sectionBody(text, "Verbatim rules");
  if ([intent, decisions, files, errors, pending, rules].some((x) => x == null)) return null;
  return {
    intent: intent!,
    decisions: bulletLines(decisions!),
    filesTouched: bulletLines(files!),
    errorsAndFixes: bulletLines(errors!),
    pending: bulletLines(pending!),
    verbatimRules: bulletLines(rules!),
  };
}

/**
 * Assemble the structured summary for a plan: deterministic sections
 * computed from the span, narrative sections from the model text.
 * A schema-missing model reply degrades honestly: the raw text lands
 * under Intent and `schemaOk` is false on the event.
 */
export function assembleStructuredSummary(
  plan: CompactionPlanV2,
  narrativeText: string,
  filesWritten: string[] = [],
): { summary: StructuredSummary; text: string; schemaOk: boolean } {
  const narrative = parseNarrativeSections(narrativeText);
  const summarize = safeMessages(safeGetC(plan, "summarize"));
  const errors = extractErrorsAndFixes(summarize);
  const summary: StructuredSummary = {
    intent: narrative?.intent ?? (typeof narrativeText === "string" ? narrativeText.trim().slice(0, 2000) : ""),
    decisions: narrative?.decisions ?? [],
    filesTouched: extractFilesTouched(summarize, filesWritten),
    errorsAndFixes: errors.map((e) => `${e.error}${e.fixed ? " — fixed (later tool result succeeded)" : " — unresolved at fold time"}`),
    pending: narrative?.pending ?? [],
    verbatimRules: extractVerbatimRules(summarize),
  };
  return { summary, text: renderStructuredSummary(summary), schemaOk: narrative != null };
}

// ------------------------------------------------------------ re-injection

export interface ReinjectionItem {
  kind: "instructions" | "plan" | "file";
  name: string;
  body: string;
}

export interface ReinjectionOptions {
  cwd: string;
  /** Files edited this run (oldest → newest); the newest maxFiles re-inject. */
  editedFiles: string[];
  maxFiles: number;
  charCapPerFile?: number;
  /** Total instruction cap (memory chain + rules). */
  instructionCap?: number;
}

/**
 * The post-compaction re-injection set, re-read from disk NOW (not
 * from the folded conversation): project instructions (AGENTS.md /
 * RA.md chain + rules), the active plan (open TODOs + .ra/plan.md),
 * and up to maxFiles most-recently edited files. Missing/deleted
 * files are named, never silently dropped.
 */
/** W1-m residual (2026-12-20): stat-first caps, PROVISIONAL.
 *  Re-injection read todos.json / plan.md / edited files whole and
 *  sliced after, so a huge file OOM'd compaction and a fifo blocked
 *  it; the rendered open-todo list was uncapped too. Now todos are
 *  bounded JSON (oversize named, file untouched), plan/edited files
 *  are head reads sized to the char cap, non-files never opened,
 *  and caller caps are clamped so the guard cannot be disabled. */
export const COMPACTION_TODOS_MAX_BYTES = 1024 * 1024;
export const COMPACTION_PER_FILE_CHAR_CAP_MAX = 65_536;
export const COMPACTION_INSTRUCTION_CHAR_CAP_MAX = 262_144;

const clampCap = (v: number | undefined, dflt: number, max: number) =>
  v === undefined || !Number.isFinite(v) ? dflt : Math.min(max, Math.max(0, Math.floor(v)));

export function buildReinjectionSet(opts: ReinjectionOptions): ReinjectionItem[] {
  if (!opts || typeof opts !== "object" || typeof opts.cwd !== "string" || !opts.cwd) return [];
  const editedFiles = (Array.isArray(opts.editedFiles) ? opts.editedFiles : [])
    .filter((f): f is string => typeof f === "string" && !!f && f.length <= 8_192);
  opts = { ...opts, editedFiles };
  const items: ReinjectionItem[] = [];
  const perFile = clampCap(opts.charCapPerFile, 4_000, COMPACTION_PER_FILE_CHAR_CAP_MAX);
  let instructionBudget = clampCap(opts.instructionCap, 16_000, COMPACTION_INSTRUCTION_CHAR_CAP_MAX);
  const take = (body: string) => {
    const slice = body.slice(0, Math.max(0, instructionBudget));
    instructionBudget -= slice.length;
    return slice;
  };
  for (const m of loadMemoryChain(opts.cwd)) {
    if (instructionBudget <= 0) break;
    items.push({ kind: "instructions", name: m.name, body: take(m.body) });
  }
  for (const r of loadRules(opts.cwd, opts.editedFiles)) {
    if (instructionBudget <= 0) break;
    items.push({ kind: "instructions", name: `Rule ${r.name}`, body: take(r.body) });
  }
  // Active plan: open TODOs, then a plan file when the project keeps one.
  const todos = readJsonFileBounded(join(opts.cwd, ".ra", "todos.json"), COMPACTION_TODOS_MAX_BYTES);
  if (todos.ok && Array.isArray(todos.value)) {
    const open = todos.value.filter(
      (t): t is { id: number; text: string; done: boolean } =>
        !!t && typeof t === "object" && typeof (t as { text?: unknown }).text === "string" && !(t as { done?: unknown }).done,
    );
    if (open.length) {
      let body = open.map((t) => `- [ ] ${t.id}. ${t.text}`).join("\n");
      if (body.length > perFile) body = `${body.slice(0, perFile)}\n\u2026 (truncated at ${perFile} chars; ${open.length} open todos total)`;
      items.push({ kind: "plan", name: ".ra/todos.json (open)", body });
    }
  } else if (!todos.ok && todos.reason === "too_large") {
    items.push({ kind: "plan", name: ".ra/todos.json (open)", body: `(todos.json too large to re-inject \u2014 ${todos.size} bytes over the ${COMPACTION_TODOS_MAX_BYTES}-byte cap; file untouched)` });
  } else if (!todos.ok && todos.reason === "unreadable") {
    items.push({ kind: "plan", name: ".ra/todos.json (open)", body: "(todos.json unreadable at re-injection time)" });
  } // missing/invalid: as before, a corrupt todo file must not break compaction
  const plan = readTextFileHead(join(opts.cwd, ".ra", "plan.md"), perFile * 4);
  if (plan.ok) {
    const body = plan.text.slice(0, perFile);
    items.push({ kind: "plan", name: ".ra/plan.md", body: plan.truncated || plan.text.length > perFile ? `${body}\n\u2026 (truncated at ${perFile} chars; READ for the rest)` : body });
  } else if (plan.reason === "unreadable") {
    items.push({ kind: "plan", name: ".ra/plan.md", body: "(unreadable at re-injection time)" });
  }
  const maxFiles = Number.isFinite(opts.maxFiles) ? Math.min(100, Math.max(0, Math.floor(opts.maxFiles))) : 0;
  const recent = maxFiles ? [...new Set(opts.editedFiles)].slice(-maxFiles) : [];
  for (const rel of recent) {
    const head = readTextFileHead(join(opts.cwd, rel), perFile * 4);
    if (!head.ok) {
      items.push({ kind: "file", name: rel, body: head.reason === "missing" ? "(deleted since edit \u2014 re-read found nothing)" : "(unreadable at re-injection time)" });
      continue;
    }
    const body = head.text.slice(0, perFile);
    items.push({ kind: "file", name: rel, body: head.truncated || head.text.length > perFile ? `${body}\n\u2026 (truncated at ${perFile} chars; READ for the rest)` : body });
  }
  return items;
}

/** Render the re-injection set as the post-compaction user message. */
export function renderReinjection(items: ReinjectionItem[]): string {
  const list = compactionArr(items);
  const parts: string[] = [];
  let total = 0;
  let shown = 0;
  for (const raw of list.slice(0, REINJECTION_RENDER_ROWS_MAX)) {
    const i: any = raw ?? {};
    const part = `### ${boundCompactionRender(i.kind, "kind", REINJECTION_RENDER_NAME_MAX_CHARS)}: ${boundCompactionRender(i.name, "name", REINJECTION_RENDER_NAME_MAX_CHARS)}\n${boundCompactionRender(i.body, "body", REINJECTION_RENDER_BODY_MAX_CHARS)}`;
    if (shown > 0 && total + part.length > REINJECTION_RENDER_TOTAL_MAX_CHARS) break;
    parts.push(part);
    total += part.length;
    shown++;
  }
  if (list.length > shown) parts.push(`(${list.length - shown} more reinjection item(s) omitted in render: ${REINJECTION_RENDER_ROWS_MAX}-row / ${REINJECTION_RENDER_TOTAL_MAX_CHARS}-char total cap)`);
  return [
    "[RA compaction re-injection — project instructions, active plan, and recently edited files, re-read from disk after compaction. These override anything the summary paraphrased.]",
    ...parts,
  ].join("\n\n");
}

// ------------------------------------------------------------ event record

export interface CompactionEvent {
  at: string;
  step: number;
  /** Messages folded into the summary. */
  summarized: number;
  /** Newest messages kept verbatim. */
  keptVerbatim: number;
  /** Re-injection set names (instructions/plan/files), in order. */
  reinjected: string[];
  thresholdTokens: number;
  /** False when the compaction model missed the narrative schema. */
  schemaOk: boolean;
  /** Verbatim rules carried through the fold. */
  verbatimRules: number;
}

// ------------------------------------------------- compaction policy (P11.3)
//
// Live enforcement of the compaction-policy ablation variable.
// Default (unset / "auto-threshold") is the summary compaction above,
// unchanged. The two opt-in arms exist so a one-variable ablation
// measures a real behaviour difference, not a record-only label:
//
// - "none": no compaction at either trigger site (mini-swe fragment).
//   Safety is NOT removed with it: the adaptive loop's
//   critical-pressure checkpoint (and low-context wrap-up) still
//   fire, so a none-arm run checkpoints/resumes instead of silently
//   overflowing the window.
// - "prune": at the same trigger points, old tool-output bodies are
//   pruned instead of summary-compacted (opencode-inspired fragment;
//   RA's arm is prune-ONLY — no summary fallback, or the variable
//   would measure two changes). If nothing is prunable the history
//   is left untouched and the critical checkpoint remains the guard.

/** Compaction policy kinds a run can enforce (P11.3). */
export type CompactionPolicyKind = "auto-threshold" | "none" | "prune";
export const COMPACTION_POLICY_KINDS: readonly CompactionPolicyKind[] = Object.freeze(["auto-threshold", "none", "prune"]);

/**
 * Validate an opt-in compaction policy by name. Unset resolves to
 * the default "auto-threshold"; a present-but-unknown value is
 * REFUSED (throws, naming the value) — never silently coerced to a
 * valid arm, which would mislabel the run record.
 */
export function resolveCompactionPolicy(value: unknown): CompactionPolicyKind {
  if (value === undefined) return "auto-threshold";
  if (value === "auto-threshold" || value === "none" || value === "prune") return value;
  let shown: string;
  try { shown = JSON.stringify(String(value)).slice(0, 80); }
  catch { shown = `<unreadable ${typeof value}>`; }
  throw new Error(
    `Invalid compactionPolicy: ${shown} (expected "auto-threshold" | "none" | "prune")`,
  );
}

/** Tool-result bodies at or below this size are never pruned: small
 * results (errors, confirmations) carry signal out of proportion to
 * their size. PROVISIONAL bound, retunable from ablation traces. */
export const PRUNE_MIN_TOOL_RESULT_CHARS = 1_000;

export interface PruneResult {
  messages: CompactionMessage[];
  /** Tool-result messages whose body was replaced by a marker. */
  pruned: number;
  /** Characters removed across all pruned bodies. */
  charsRemoved: number;
}

/**
 * Pure: prune old tool outputs from the middle of the history.
 *
 * Precise contract (message shapes are the loop's {role, content}[]):
 * - Head anchor (system + first user/task message) and the verbatim
 *   tail (newest `verbatimTail` messages, min 2 — same rule as
 *   planCompactionV2) are kept byte-for-byte.
 * - In the middle span, ONLY user messages shaped "Tool result:\n…"
 *   with content longer than PRUNE_MIN_TOOL_RESULT_CHARS are pruned.
 *   User/assistant turns are never dropped or rewritten wholesale.
 * - A pruned body is replaced by an honest marker naming the policy,
 *   the removed size, and the body's first line (identity), so the
 *   model knows output was removed and can re-run the tool. A
 *   trailing loop instruction ("Continue …" / "Watchdog: …") after
 *   the tool body is preserved verbatim.
 * - Already-pruned markers are left alone (idempotent).
 * Returns null when nothing is prunable. Input is never mutated.
 */
export function pruneToolOutputs(
  messages: CompactionMessage[],
  opts: { verbatimTail: number },
): PruneResult | null {
  if (!Array.isArray(messages)) return null;
  let idx = 0;
  if (isMsg(messages[0]) && messages[0].role === "system") idx = 1;
  const firstUser = messages.findIndex((m, i) => i >= idx && isMsg(m) && m.role === "user");
  if (firstUser >= 0) idx = firstUser + 1;
  const tailCount = safeTail(safeGetC(opts, "verbatimTail"));
  const tailStart = Math.max(idx, messages.length - tailCount);
  let pruned = 0;
  let charsRemoved = 0;
  const out = messages.map((m, i) => {
    if (i < idx || i >= tailStart || !isMsg(m)) return m;
    if (m.role !== "user" || !m.content.startsWith("Tool result:\n")) return m;
    if (m.content.length <= PRUNE_MIN_TOOL_RESULT_CHARS) return m;
    if (m.content.startsWith("Tool result:\n[pruned")) return m;
    const body = m.content.slice("Tool result:\n".length);
    // Preserve a trailing loop instruction appended after the body.
    const suffixAt = body.search(/\n(?:Continue |Watchdog:)/);
    const kept = suffixAt >= 0 ? body.slice(suffixAt) : "";
    const removed = suffixAt >= 0 ? body.slice(0, suffixAt) : body;
    const firstLine = removed.split("\n", 1)[0]!.slice(0, 120);
    const marker =
      `Tool result:\n[pruned by compaction policy "prune": ${removed.length} chars of old tool output removed` +
      `${firstLine ? `; began: ${firstLine}` : ""}. Re-run the tool if you need it again.]${kept}`;
    pruned++;
    charsRemoved += m.content.length - marker.length;
    return { role: m.role, content: marker };
  });
  if (pruned === 0) return null;
  return { messages: out, pruned, charsRemoved };
}
