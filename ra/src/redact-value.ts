// redact-value.ts — bounded secret redaction for hook stdin payloads
// (W1-m residual, 2026-12-21). Both hook paths (native hooks/runner.ts,
// imported plugins/hook-shim.ts) previously carried identical unbounded
// recursive redactValue copies: a cyclic/deep payload threw RangeError
// out of the never-throws runHookCommand, a wide payload sync-blocked
// the event loop for seconds (starving the hook timeout timer), and a
// native cyclic payload stalled the full hook timeout behind a
// misleading "timed out" reason. Current callers pass shallow strings,
// so this is contract-level hardening of exported entry points — the
// bounds below make "never throws, never stalls" true for any input.
//
// Caps PROVISIONAL: generous vs the 64 KB hook output cap; truncation
// is always a named marker, never silent. Overlong strings are dropped
// whole rather than head-truncated so no partial secret fragment can
// survive at the cut boundary.
import { redact } from "../../anubis/src/redact.ts";

export const HOOK_PAYLOAD_MAX_DEPTH = 32;
export const HOOK_PAYLOAD_MAX_NODES = 10_000;
export const HOOK_PAYLOAD_MAX_STRING_CHARS = 65_536;
export const HOOK_PAYLOAD_MAX_TOTAL_CHARS = 262_144;

interface Budget {
  nodes: number;
  chars: number;
}

/** Redact secret-shaped substrings from every string in the payload, bounded. Never throws. */
export function redactHookValue<T>(value: T): T {
  const budget: Budget = { nodes: 0, chars: 0 };
  return walk(value, 0, new Set(), budget) as T;
}

function walk(value: unknown, depth: number, ancestors: Set<object>, budget: Budget): unknown {
  if (++budget.nodes > HOOK_PAYLOAD_MAX_NODES) return "[truncated: node budget]";
  if (typeof value === "string") {
    if (value.length > HOOK_PAYLOAD_MAX_STRING_CHARS || budget.chars + value.length > HOOK_PAYLOAD_MAX_TOTAL_CHARS) {
      return `[truncated: ${value.length} chars]`;
    }
    budget.chars += value.length;
    return redact(value).text;
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value !== "object") return "[unserializable]"; // function | symbol
  if (ancestors.has(value)) return "[circular]";
  if (depth >= HOOK_PAYLOAD_MAX_DEPTH) return "[truncated: depth]";
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        if (budget.nodes > HOOK_PAYLOAD_MAX_NODES) {
          out.push("[truncated: node budget]");
          break;
        }
        let item: unknown;
        try {
          item = value[i];
        } catch {
          out.push("[unreadable]");
          continue;
        }
        out.push(walk(item, depth + 1, ancestors, budget));
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    let keys: string[];
    try {
      keys = Object.keys(value as Record<string, unknown>);
    } catch {
      return "[unreadable]";
    }
    for (const k of keys) {
      if (budget.nodes > HOOK_PAYLOAD_MAX_NODES) {
        out["[truncated]"] = "[truncated: node budget]";
        break;
      }
      let v: unknown;
      try {
        v = (value as Record<string, unknown>)[k];
      } catch {
        out[k] = "[unreadable]";
        continue;
      }
      // Keys are field names, not redacted (pre-existing), but an
      // unbounded key would defeat the total-char budget at stringify.
      const key = k.length > 1024 ? `[truncated key: ${k.length} chars]` : k;
      out[key] = walk(v, depth + 1, ancestors, budget);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}
