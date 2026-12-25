// provider-compat.ts — provider compatibility matrix (P7 M5, §10).
//
// What each adapter ACTUALLY supports, from the adapter code —
// unsupported is marked unsupported, never claimed. Every cell
// carries its code evidence (file + function/marker) so the matrix
// can be audited against the source; tests pin the load-bearing
// facts (e.g. Anthropic native tool_use is not mapped). Rendered by
// `ra intelligence providers` and mirrored in docs/PROVIDERS.md.

export type CompatFeature = "streaming" | "tool-calls" | "structured-output" | "cancellation" | "usage-reporting";
export type CompatSupport = "supported" | "partial" | "unsupported";

export interface CompatCell {
  support: CompatSupport;
  evidence: string;
}

export interface AdapterCompat {
  adapter: string;
  providers: string[];
  features: Record<CompatFeature, CompatCell>;
}

export const COMPAT_FEATURES: CompatFeature[] = ["streaming", "tool-calls", "structured-output", "cancellation", "usage-reporting"];

export const PROVIDER_COMPAT: AdapterCompat[] = [
  {
    adapter: "ollama-native",
    providers: ["Ollama (local/LAN, /api/chat NDJSON)"],
    features: {
      streaming: { support: "supported", evidence: "anubis/src/ollama.ts nativeChatStream NDJSON path + parseNativeChatLine" },
      "tool-calls": { support: "partial", evidence: "streaming collects message.tool_calls (parseNativeChatLine → collectToolCalls); non-streaming nativeChat returns content only" },
      "structured-output": { support: "unsupported", evidence: "no format/json-mode field is sent (nativeChat body: model/messages/stream/options); RA parses JSON from text itself" },
      cancellation: { support: "partial", evidence: "nativeChatStream honours opts.signal; non-streaming nativeChat is timeout-abort only" },
      "usage-reporting": { support: "supported", evidence: "prompt_eval_count/eval_count mapped to ChatUsage (nativeChat + stream done frame)" },
    },
  },
  {
    adapter: "openai-compatible",
    providers: ["Ollama Cloud", "LM Studio", "llama.cpp server", "vLLM", "OpenAI-compatible gateways (feverdream)", "OpenRouter-style endpoints"],
    features: {
      streaming: { support: "supported", evidence: "anubis/src/ollama.ts openai SSE stream + parseOpenAIStreamLine" },
      "tool-calls": { support: "supported", evidence: "chat() and the SSE stream collect message/delta tool_calls (collectToolCalls)" },
      "structured-output": { support: "unsupported", evidence: "no response_format is sent (chat body: model/messages/max_tokens/temperature); RA parses JSON from text itself" },
      cancellation: { support: "partial", evidence: "SSE stream honours opts.signal; non-streaming chat() is timeout-abort only" },
      "usage-reporting": { support: "partial", evidence: "usage parsed when the provider sends it (data.usage); absent usage stays null and RA estimates chars/4, labelled estimated" },
    },
  },
  {
    adapter: "anthropic-native",
    providers: ["Anthropic (/v1/messages)"],
    features: {
      streaming: { support: "supported", evidence: "anubis/src/anthropic.ts nativeChatStream SSE over /v1/messages" },
      "tool-calls": { support: "unsupported", evidence: "native Anthropic tool_use blocks are not mapped (anthropic.ts ponytail note) — RA's text tool loop carries tools instead" },
      "structured-output": { support: "unsupported", evidence: "no output-format/tool-schema structured mode is sent; RA parses JSON from text itself" },
      cancellation: { support: "partial", evidence: "nativeChatStream honours opts.signal; non-streaming chat() is timeout-abort only" },
      "usage-reporting": { support: "supported", evidence: "input_tokens/output_tokens mapped to ChatUsage (response + stream usage frames)" },
    },
  },
];

const SUPPORT_LABEL: Record<CompatSupport, string> = {
  supported: "supported",
  partial: "partial",
  unsupported: "UNSUPPORTED",
};

// W1-m entry bounds (loop 1746Z, PROVISIONAL): PROVIDER_COMPAT /
// COMPAT_FEATURES are exported mutable data, so the formatters are
// entry delegates over shapes they do not control. A junk row or
// throwing getter raw-threw and masked every valid adapter; an
// unknown support rendered "undefined"; control escapes and
// unbounded evidence/provider strings smuggled into the terminal
// and docs. Now: known features only (deduped, canonical fallback),
// junk rows/cells skipped or read as UNSUPPORTED with no evidence
// (support is never claimed on unreadable data), labels string-only
// control-stripped and capped. Valid matrix renders byte-unchanged.
export const COMPAT_ROW_SCAN_MAX = 64;
export const COMPAT_ROWS_MAX = 32;
export const COMPAT_FEATURE_SCAN_MAX = 64;
export const COMPAT_PROVIDERS_MAX = 16;
export const COMPAT_LABEL_MAX_CHARS = 128;
export const COMPAT_EVIDENCE_MAX_CHARS = 512;

const KNOWN_FEATURES: CompatFeature[] = ["streaming", "tool-calls", "structured-output", "cancellation", "usage-reporting"];

function cleanLabel(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Strip C0/C1/DEL controls (incl. ESC and newlines) so a label can
  // never inject terminal escapes or extra matrix rows.
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, max);
}

function safeFeatures(): CompatFeature[] {
  const out: CompatFeature[] = [];
  try {
    const raw: unknown = COMPAT_FEATURES;
    if (Array.isArray(raw)) {
      for (const f of raw.slice(0, COMPAT_FEATURE_SCAN_MAX)) {
        if (typeof f === "string" && (KNOWN_FEATURES as string[]).includes(f) && !out.includes(f as CompatFeature)) {
          out.push(f as CompatFeature);
        }
      }
    }
  } catch { /* unreadable feature list falls back to canonical */ }
  return out.length > 0 ? out : [...KNOWN_FEATURES];
}

interface SafeCell { label: string; evidence: string }
interface SafeRow { adapter: string; providers: string[]; cells: Map<CompatFeature, SafeCell> }

function safeCell(features: unknown, feature: CompatFeature): SafeCell {
  try {
    const cell: unknown = (features as Record<string, unknown>)[feature];
    if (cell !== null && typeof cell === "object") {
      const support: unknown = (cell as Record<string, unknown>).support;
      const label = support === "supported" || support === "partial" || support === "unsupported"
        ? SUPPORT_LABEL[support]
        : SUPPORT_LABEL.unsupported;
      return { label, evidence: cleanLabel((cell as Record<string, unknown>).evidence, COMPAT_EVIDENCE_MAX_CHARS) };
    }
  } catch { /* unreadable cell reads as unsupported, never claimed */ }
  return { label: SUPPORT_LABEL.unsupported, evidence: "" };
}

function safeRows(features: CompatFeature[]): SafeRow[] {
  const rows: SafeRow[] = [];
  let raw: unknown;
  try { raw = PROVIDER_COMPAT; } catch { return rows; }
  if (!Array.isArray(raw)) return rows;
  for (const entry of raw.slice(0, COMPAT_ROW_SCAN_MAX)) {
    if (rows.length >= COMPAT_ROWS_MAX) break;
    try {
      if (entry === null || typeof entry !== "object") continue;
      const adapter = cleanLabel((entry as Record<string, unknown>).adapter, COMPAT_LABEL_MAX_CHARS);
      if (adapter === "") continue;
      const providers: string[] = [];
      const rawProviders: unknown = (entry as Record<string, unknown>).providers;
      if (Array.isArray(rawProviders)) {
        for (const p of rawProviders.slice(0, COMPAT_FEATURE_SCAN_MAX)) {
          const cleaned = cleanLabel(p, COMPAT_LABEL_MAX_CHARS);
          if (cleaned !== "" && providers.length < COMPAT_PROVIDERS_MAX) providers.push(cleaned);
        }
      }
      const rawFeatures: unknown = (entry as Record<string, unknown>).features;
      const cells = new Map<CompatFeature, SafeCell>();
      for (const f of features) cells.set(f, safeCell(rawFeatures, f));
      rows.push({ adapter, providers, cells });
    } catch { /* one junk row never masks the valid adapters */ }
  }
  return rows;
}

export function formatCompatMatrix(): string {
  const features = safeFeatures();
  const lines = ["provider compatibility (from adapter code; unsupported is never claimed):"];
  for (const a of safeRows(features)) {
    lines.push(`  ${a.adapter} — ${a.providers.join(", ")}`);
    for (const f of features) {
      const cell = a.cells.get(f)!;
      lines.push(`    ${f}: ${cell.label} — ${cell.evidence}`);
    }
  }
  lines.push("  structured output note: no adapter wires a native JSON/structured mode today; structured replies (mentor contract, tribunal model review) are parsed+validated from text by RA. New provider adapters are queued (P7 wave 2+).");
  return lines.join("\n");
}

export function compatMatrixMarkdown(): string {
  const features = safeFeatures();
  const rows = safeRows(features);
  // Escape pipes so a label cannot break out of its table cell;
  // canonical labels carry none, so valid output is byte-unchanged.
  const md = (s: string) => s.replace(/\|/g, "\\|");
  const head = `| Adapter | Providers | ${features.join(" | ")} |`;
  const sep = `|---|---|${features.map(() => "---").join("|")}|`;
  const tableRows = rows.map((a) =>
    `| ${md(a.adapter)} | ${md(a.providers.join(", "))} | ${features.map((f) => a.cells.get(f)!.label).join(" | ")} |`,
  );
  const evidence = rows.flatMap((a) => [
    `**${md(a.adapter)}**`,
    ...features.map((f) => `- ${f}: ${a.cells.get(f)!.label} — ${md(a.cells.get(f)!.evidence)}`),
  ]);
  return [head, sep, ...tableRows, "", ...evidence].join("\n");
}
