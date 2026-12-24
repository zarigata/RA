import { ProviderError } from "./provider-error.ts";

/** Normalize provider tool encodings into RA's permission-checked tool grammar.
 * Unsupported calls remain visible to the agent; they are never executed.
 *
 * W1-m entry bounds: this is a provider/model-output funnel, so junk
 * degrades visibly instead of throwing — non-string name/content and
 * non-object args are absent, hostile getters read as absent keys,
 * inherited (prototype-chain) arg values never leak in, single-line
 * fields are flattened so an arg cannot inject a second verb block
 * (the agent splits blocks at line-initial verbs), and stream
 * collection accumulation is capped. Caps PROVISIONAL; the args cap
 * aligns with PROVIDER_CHAT_MAX_BYTES (16MiB, provider-body.ts).
 */
export const TOOL_CALL_NAME_MAX_CHARS = 128;
export const TOOL_CALL_ARGS_MAX_CHARS = 16_777_216;
export const TOOL_CALL_INDEX_MAX = 1023;
export const TOOL_CALL_BATCH_MAX = 4096;

const singleLine = (s: string): string => s.replace(/[\r\n]+/g, " ");

export function toolCallText(name: string, args: Record<string, unknown>): string {
  const safeName = typeof name === "string" ? name : "";
  const tool = safeName.toUpperCase();
  const bag: Record<string, unknown> =
    args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const value = (...keys: string[]): string => {
    for (const key of keys) {
      try {
        if (!Object.prototype.hasOwnProperty.call(bag, key)) continue;
        const v = bag[key];
        if (typeof v === "string") return v;
      } catch { /* hostile getter: key reads as absent */ }
    }
    return "";
  };
  const path = singleLine(value("path", "file_path", "filename", "file"));
  switch (tool) {
    case "READ": case "OUTLINE": case "DIAGNOSE": return `${tool} ${path}`;
    case "WRITE": {
      const body = value("content", "contents", "text");
      let longest = 0;
      for (const m of body.matchAll(/`+/g)) if (m[0].length > longest) longest = m[0].length;
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `WRITE ${path}\n${fence}\n${body}\n${fence}`;
    }
    case "EDIT": return `EDIT ${path}\n<<<<<<< OLD\n${value("old", "old_string", "old_text")}\n=======\n${value("new", "new_string", "new_text")}\n>>>>>>> NEW`;
    case "BASH": return `BASH ${value("command", "cmd")}`;
    case "GLOB": return `GLOB ${singleLine(value("pattern", "glob"))}`;
    case "GREP": return `GREP ${singleLine(value("pattern"))} ${singleLine(value("glob", "include"))}`.trim();
    case "WEBFETCH": return `WEBFETCH ${singleLine(value("url"))}`;
    case "TODO": return `TODO ${singleLine(value("command", "action"))}`;
    case "TASK": return `TASK ${singleLine(value("role", "agent"))} ${value("task", "prompt")}`;
    case "DONE": return `DONE ${value("summary", "message")}`;
    default: return `UNSUPPORTED_TOOL ${singleLine(safeName).slice(0, TOOL_CALL_NAME_MAX_CHARS)}`;
  }
}

export function normalizeToolText(content: string): string {
  if (typeof content !== "string") return "";
  // Past the provider chat cap the content is hostile/broken; leave it
  // visible and unnormalized rather than regex-scanning unbounded text.
  if (content.length > TOOL_CALL_ARGS_MAX_CHARS) return content;
  const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const invoke = content.match(/<invoke\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/invoke>/i);
  if (invoke) {
    const args: Record<string, string> = Object.create(null);
    for (const p of invoke[2].matchAll(/<parameter\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/parameter>/gi)) args[p[1]] = decode(p[2]);
    return toolCallText(invoke[1], args);
  }
  return normalizeToolCallWrapper(content, decode);
}

/** RA verbs that may lead a `<tool_call>` body verbatim (mirrors the repair corpus verb set). */
const WRAPPER_VERBS = new Set([
  "READ", "WRITE", "EDIT", "MULTIEDIT", "BASH", "GLOB", "GREP", "WEBFETCH",
  "WEBSEARCH", "TODO", "TASK", "MCP", "SKILL", "REPOMAP", "TEST", "OUTPUT",
  "DONE", "OUTLINE", "DIAGNOSE",
]);

/** Primary argument key per tool for positional `<tool_call>name arg</tool_call>` bodies. */
const PRIMARY_ARG: Record<string, string> = {
  READ: "path", OUTLINE: "path", DIAGNOSE: "path", BASH: "command",
  GLOB: "pattern", GREP: "pattern", WEBFETCH: "url", TODO: "command",
  TASK: "task", DONE: "summary",
};

/** Strip orphan GLM arg tags outside fenced blocks (the live degraded shape glues `</arg_value>` to the arg). */
function stripOrphanArgTags(s: string): string {
  return s.split(/(```[\s\S]*?```)/g).map((seg, i) =>
    i % 2 === 1 ? seg : seg.replace(/<\/?arg_(?:key|value)>/gi, ""),
  ).join("");
}

/**
 * Normalize the GLM/Qwen `<tool_call>` wrapper dialect (P5.2 live
 * iteration, 2026-12-06): GLM served live emits its native wrapper
 * around RA verb text (`<tool_call>GLOB tests/**</arg_value></tool_call>`),
 * the arg_key/arg_value pair form, or a JSON object (Qwen form).
 * Unresolvable bodies return the original content — visible to the
 * agent, never executed.
 */
function normalizeToolCallWrapper(content: string, decode: (s: string) => string): string {
  const wrapped = content.match(/<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/i);
  if (!wrapped) return content;
  const inner = wrapped[1]!.trim();
  if (!inner) return content;

  // JSON form: <tool_call>{"name":…,"arguments":{…}}</tool_call>
  if (inner.startsWith("{")) {
    try {
      const obj = JSON.parse(inner) as Record<string, unknown>;
      const name = String(obj.name ?? obj.tool ?? obj.function ?? "");
      if (!name) return content;
      let args: Record<string, unknown> = {};
      const rawArgs = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? {};
      if (typeof rawArgs === "string") {
        const parsed = JSON.parse(rawArgs) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return content;
        args = parsed as Record<string, unknown>;
      } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
        args = rawArgs as Record<string, unknown>;
      }
      const text = toolCallText(name, args);
      return text.startsWith("UNSUPPORTED_TOOL") ? content : text;
    } catch {
      return content;
    }
  }

  // GLM native pair form: name<arg_key>k</arg_key><arg_value>v</arg_value>…
  if (/<arg_key>/i.test(inner)) {
    const name = inner.split(/<arg_key>/i, 1)[0]!.trim();
    if (!name) return content;
    const args: Record<string, string> = Object.create(null);
    for (const p of inner.matchAll(/<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/gi)) {
      args[decode(p[1]!.trim())] = decode(p[2]!);
    }
    if (!Object.keys(args).length) return content;
    const text = toolCallText(name, args);
    return text.startsWith("UNSUPPORTED_TOOL") ? content : text;
  }

  // Verb / positional form: VERB rest… (rest verbatim, orphan arg tags stripped).
  const cleaned = stripOrphanArgTags(inner).trim();
  const firstLine = cleaned.split("\n", 1)[0] ?? "";
  const firstToken = firstLine.split(/\s+/, 1)[0] ?? "";
  const verb = firstToken.toUpperCase();
  if (WRAPPER_VERBS.has(verb)) {
    return verb + cleaned.slice(firstToken.length);
  }
  const primary = PRIMARY_ARG[verb];
  if (primary) {
    const rest = cleaned.slice(firstToken.length).trim();
    if (!rest) return content;
    const text = toolCallText(verb, { [primary]: rest });
    return text.startsWith("UNSUPPORTED_TOOL") ? content : text;
  }
  return content;
}

export interface StreamToolCall { index?: number; function?: { name?: string; arguments?: string | Record<string, unknown> } }
export function collectToolCalls(target: Map<number, { name: string; args: string }>, calls: StreamToolCall[]): void {
  if (!(target instanceof Map) || !Array.isArray(calls)) return;
  const batch = Math.min(calls.length, TOOL_CALL_BATCH_MAX);
  for (let k = 0; k < batch; k++) {
    try {
      const call = calls[k]!;
      if (!call || typeof call !== "object") continue; // drifted entries never crash collection
      const rawIndex = call.index;
      const i = typeof rawIndex === "number" && Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex <= TOOL_CALL_INDEX_MAX
        ? rawIndex : 0;
      const prior = target.get(i);
      const entry = {
        name: prior && typeof prior.name === "string" ? prior.name : "",
        args: prior && typeof prior.args === "string" ? prior.args : "",
      };
      const fn = call.function;
      if (fn && typeof fn === "object") {
        if (typeof fn.name === "string" && entry.name.length < TOOL_CALL_NAME_MAX_CHARS) {
          entry.name = (entry.name + fn.name).slice(0, TOOL_CALL_NAME_MAX_CHARS);
        }
        const args = fn.arguments;
        if (typeof args === "string") {
          // Cap accumulation: past the cap the args JSON is truncated
          // and collectedToolText raises the typed drift error.
          if (entry.args.length < TOOL_CALL_ARGS_MAX_CHARS) {
            entry.args = (entry.args + args).slice(0, TOOL_CALL_ARGS_MAX_CHARS);
          }
        } else if (args && typeof args === "object") {
          try {
            entry.args = (entry.args + JSON.stringify(args)).slice(0, TOOL_CALL_ARGS_MAX_CHARS);
          } catch {
            entry.args += "\u0000"; // unserializable (circular/BigInt): typed drift downstream
          }
        }
      }
      target.set(i, entry);
    } catch { /* hostile getters skip the call, never crash collection */ }
  }
}
export function collectedToolText(calls: Map<number, { name: string; args: string }>): string {
  if (!(calls instanceof Map)) return "";
  const first = calls.values().next().value;
  if (!first || typeof first !== "object") return "";
  if (first.args != null && typeof first.args !== "string") {
    throw new ProviderError(
      "server",
      `Invalid tool arguments for ${typeof first.name === "string" && first.name ? first.name : "(unnamed tool)"}: provider tool-call arguments are not text (got ${typeof first.args}) — retrying/failing over by name`,
    );
  }
  if (typeof first.args === "string" && first.args.length > TOOL_CALL_ARGS_MAX_CHARS) {
    throw new ProviderError(
      "server",
      `Invalid tool arguments for ${typeof first.name === "string" && first.name ? first.name : "(unnamed tool)"}: provider tool-call arguments exceed ${TOOL_CALL_ARGS_MAX_CHARS} chars (${first.args.length}) — retrying/failing over by name`,
    );
  }
  // Tool-call JSON drift (W2): truncated/drifted argument JSON is a
  // typed, retryable provider failure — never an untyped throw and
  // never a half-parsed tool execution.
  let parsed: unknown;
  try {
    parsed = JSON.parse(first.args || "{}");
  } catch {
    throw new ProviderError(
      "server",
      `Invalid tool arguments for ${first.name || "(unnamed tool)"}: provider tool-call JSON drifted (unparseable arguments, ${first.args.length} chars) — retrying/failing over by name`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProviderError(
      "server",
      `Invalid tool arguments for ${first.name || "(unnamed tool)"}: provider tool-call arguments are not a JSON object (got ${Array.isArray(parsed) ? "array" : typeof parsed}) — retrying/failing over by name`,
    );
  }
  return toolCallText(first.name, parsed as Record<string, unknown>);
}
