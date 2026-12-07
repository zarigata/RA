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

export function formatCompatMatrix(): string {
  const lines = ["provider compatibility (from adapter code; unsupported is never claimed):"];
  for (const a of PROVIDER_COMPAT) {
    lines.push(`  ${a.adapter} — ${a.providers.join(", ")}`);
    for (const f of COMPAT_FEATURES) {
      const cell = a.features[f];
      lines.push(`    ${f}: ${SUPPORT_LABEL[cell.support]} — ${cell.evidence}`);
    }
  }
  lines.push("  structured output note: no adapter wires a native JSON/structured mode today; structured replies (mentor contract, tribunal model review) are parsed+validated from text by RA. New provider adapters are queued (P7 wave 2+).");
  return lines.join("\n");
}

export function compatMatrixMarkdown(): string {
  const head = `| Adapter | Providers | ${COMPAT_FEATURES.join(" | ")} |`;
  const sep = `|---|---|${COMPAT_FEATURES.map(() => "---").join("|")}|`;
  const rows = PROVIDER_COMPAT.map((a) =>
    `| ${a.adapter} | ${a.providers.join(", ")} | ${COMPAT_FEATURES.map((f) => SUPPORT_LABEL[a.features[f].support]).join(" | ")} |`,
  );
  const evidence = PROVIDER_COMPAT.flatMap((a) => [
    `**${a.adapter}**`,
    ...COMPAT_FEATURES.map((f) => `- ${f}: ${SUPPORT_LABEL[a.features[f].support]} — ${a.features[f].evidence}`),
  ]);
  return [head, sep, ...rows, "", ...evidence].join("\n");
}
