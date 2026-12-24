// Reasoning-in-history policy (P11.3 Lens-audit delta): whether model
// reasoning text rides along in the history sent on later turns.
//
// How reasoning actually reaches later-turn history today (measured
// 2026-12-17, agent.ts + anubis clients):
// - Inline reasoning tags in the visible completion
//   (<think>/<thinking>/<reasoning> blocks, Harmony analysis channel —
//   Qwen/DeepSeek/Kimi thinking lanes) ARE history: the loop pushes
//   the assistant completion verbatim, and the repair layer strips
//   tags only for tool-call parsing, never for the history copy.
// - Anthropic extended thinking is separate (`res.thinking`, never in
//   `content`), but AnthropicClient stores the raw signed thinking
//   blocks keyed by answer text and re-emits them on later calls —
//   reasoning in history through the client store, invisible in the
//   agent's message list. The strip arm disables that re-emission via
//   the `stripReasoningHistory` chat option (anubis).
// - OpenAI-compat `reasoning_content` deltas and Ollama native
//   `message.thinking` are never parsed by the clients, so they never
//   enter history on either arm — nothing to strip, nothing invented.
//
// Arms (opt-in only; unset = current behaviour byte-identical):
// - "keep": explicit current behaviour (inline tags + Anthropic
//   blocks preserved).
// - "strip": inline reasoning blocks are removed from the assistant
//   history copy (seeded history and each new turn; the live
//   completion the tool layer executes is untouched) and Anthropic
//   thinking blocks are neither re-emitted nor stored. Visible
//   content and tool calls stay intact.

/** Reasoning-in-history modes a run can enforce (P11.3). */
export type ReasoningInHistory = "keep" | "strip";
export const REASONING_IN_HISTORY_MODES: readonly ReasoningInHistory[] = ["keep", "strip"];

/**
 * Validate an opt-in reasoning-in-history mode by name. Unset stays
 * unset (undefined = not opted in, current behaviour, run record
 * unchanged); a present-but-unknown value is REFUSED (throws, naming
 * the value) — never silently coerced to a valid arm, which would
 * mislabel the run record.
 */
export function resolveReasoningInHistory(value: unknown): ReasoningInHistory | undefined {
  if (value === undefined) return undefined;
  if (value === "keep" || value === "strip") return value;
  // W1-m entry bounds (PROVISIONAL, 2026-12-24): String(value) ran
  // foreign code — a hostile toString replaced the refusal with its
  // own error and a null-prototype object raw-threw TypeError — and
  // a multi-MB string was copied whole before slicing. Only a
  // bounded string slice is named; other types are named by typeof,
  // never coerced. Normal refusals byte-identical.
  const named = typeof value === "string"
    ? JSON.stringify(value.slice(0, 80)).slice(0, 80)
    : `<${value === null ? "null" : typeof value}>`;
  throw new Error(
    `Invalid reasoningInHistory: ${named} (expected "keep" | "strip")`,
  );
}

export interface StripReasoningResult {
  content: string;
  /** True when reasoning markup was removed. */
  stripped: boolean;
  /** Characters removed (markup + reasoning text). */
  charsRemoved: number;
}

/** History copy for a reasoning-only turn after stripping: an empty
 * assistant message is rejected by some providers and dishonest
 * besides — name what happened instead. */
export const REASONING_STRIPPED_MARKER = "[reasoning stripped by reasoning-in-history policy]";

// Closed inline reasoning blocks. Attributes tolerated
// (<think type="...">); tag names mirror harness/repair.ts.
const CLOSED_BLOCK = /<(think|thinking|reasoning)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi;
// Harmony analysis channel (gpt-oss style leakage, mirrors repair.ts).
const HARMONY_ANALYSIS =
  /<\|start\|>assistant<\|channel\|>analysis<\|message\|>[\s\S]*?(?:<\|end\|>|$)|<\|channel\|>analysis<\|message\|>[\s\S]*?(?=<\|end\|>|<\|start\|>|$)/g;
// Orphan closing tags left by nested/mismatched blocks.
const ORPHAN_CLOSE = /<\/(?:think|thinking|reasoning)\s*>/gi;
const OPEN_TAG = /<(?:think|thinking|reasoning)(?:\s[^>]*)?>/i;
// Tool-shaped line after an unclosed reasoning block (mirror of the
// repair layer's aggressive cut: the reasoning is never the tool
// call; what follows it is).
const TOOL_LINE =
  /\n\s*(?:READ|WRITE|EDIT|MULTIEDIT|BASH|GLOB|GREP|WEBFETCH|DONE|OUTLINE|DIAGNOSE|\{|<tool_call)/;

/**
 * Pure: remove inline reasoning blocks from one assistant completion,
 * keeping visible content / tool calls intact. Unclosed reasoning
 * runs to the first tool-shaped line (kept) or to end of text.
 * Content with no reasoning markup returns byte-identical
 * (stripped=false). A reasoning-only turn becomes the honest marker,
 * never an empty message.
 */
/** W1-m entry bounds (PROVISIONAL, 2026-12-24): junk content
 *  raw-threw out of the agent loop; many unclosed `<think` opens
 *  made the regexes quadratic (20k opens: 1.9s, `<think ` x20k:
 *  4.8s at 140K chars — model-supplied text). Fail closed to the
 *  honest marker (reasoning never leaks into history) past 64
 *  reasoning opens (far above any real completion) or past 4M
 *  chars carrying reasoning markup; markup-free text of any size
 *  and normal completions stay byte-identical. */
export const REASONING_STRIP_OPENS_MAX = 64;
export const REASONING_STRIP_MARKUP_MAX_CHARS = 4_194_304;
const REASONING_HINT = /<(?:\/?(?:think|thinking|reasoning)|\|(?:channel|start)\|>)/i;
const REASONING_OPEN_COUNT = /<(?:think|thinking|reasoning)|<\|channel\|>/gi;

export function stripReasoningBlocks(content: string): StripReasoningResult {
  if (typeof content !== "string") {
    return { content: REASONING_STRIPPED_MARKER, stripped: true, charsRemoved: 0 };
  }
  if (!REASONING_HINT.test(content)) {
    return { content, stripped: false, charsRemoved: 0 };
  }
  let opens = 0;
  for (const _m of content.matchAll(REASONING_OPEN_COUNT)) {
    if (++opens > REASONING_STRIP_OPENS_MAX) break;
  }
  if (opens > REASONING_STRIP_OPENS_MAX || content.length > REASONING_STRIP_MARKUP_MAX_CHARS) {
    return { content: REASONING_STRIPPED_MARKER, stripped: true, charsRemoved: content.length };
  }
  let out = content.replace(HARMONY_ANALYSIS, "");
  out = out.replace(CLOSED_BLOCK, "");
  // Unclosed block(s): cut from the open tag to the tool line / end.
  for (;;) {
    const open = out.search(OPEN_TAG);
    if (open < 0) break;
    const rest = out.slice(open);
    const toolAt = rest.search(TOOL_LINE);
    out = toolAt >= 0 ? out.slice(0, open) + rest.slice(toolAt) : out.slice(0, open);
  }
  out = out.replace(ORPHAN_CLOSE, "");
  if (out === content) return { content, stripped: false, charsRemoved: 0 };
  const cleaned = out.replace(/\n{3,}/g, "\n\n").trim();
  return {
    content: cleaned || REASONING_STRIPPED_MARKER,
    stripped: true,
    charsRemoved: content.length - cleaned.length,
  };
}

export interface StripHistoryResult<M> {
  messages: M[];
  /** Assistant turns that had reasoning removed. */
  strippedTurns: number;
  charsRemoved: number;
}

/**
 * Pure: strip reasoning from every assistant turn in a history list
 * (seeded history at loop start). Non-assistant turns and untouched
 * assistant turns keep object identity; input is never mutated.
 */
/** W1-m: seeded-history entries past this count pass through
 *  untouched (identity) rather than scanning unbounded lists. */
export const REASONING_STRIP_HISTORY_MAX = 10_000;

export function stripReasoningFromHistory<M extends { role: string; content: string }>(
  messages: readonly M[],
): StripHistoryResult<M> {
  // W1-m entry bounds (PROVISIONAL, 2026-12-24): null/junk entries
  // and hostile role/content getters raw-threw (foreign code ran)
  // out of loop start. Unreadable/non-assistant entries keep
  // identity; an assistant turn with junk content becomes the
  // marker. Normal histories byte-identical, identity preserved.
  if (!Array.isArray(messages)) return { messages: [], strippedTurns: 0, charsRemoved: 0 };
  let strippedTurns = 0;
  let charsRemoved = 0;
  const out = messages.map((m, i) => {
    if (i >= REASONING_STRIP_HISTORY_MAX) return m;
    let role: unknown;
    try { role = (m as { role?: unknown } | null)?.role; } catch { return m; }
    if (role !== "assistant") return m;
    let content: unknown;
    try { content = (m as { content?: unknown }).content; } catch { content = undefined; }
    const r = stripReasoningBlocks(content as string);
    if (!r.stripped) return m;
    strippedTurns++;
    charsRemoved += r.charsRemoved;
    try {
      return { ...m, content: r.content };
    } catch {
      return { role: "assistant", content: r.content } as M;
    }
  });
  return { messages: out, strippedTurns, charsRemoved };
}
