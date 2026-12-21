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
  // Enumerated keys scanned, own or inherited: for-in over a hostile
  // prototype chain must not scan unboundedly while producing no nodes.
  scanned: number;
  chars: number;
  redactions: number;
  truncated: boolean;
}

/** Redact secret-shaped substrings from every string in the payload, bounded. Never throws. */
export function redactHookValue<T>(value: T): T {
  return redactHookValueCounted(value).value;
}

/**
 * Counted variant for callers that must know whether anything changed
 * (e.g. plugins/host.ts keeps clean tool args identical and fails
 * closed with the bounded copy when part of the input was unscannable:
 * truncated=true means a named marker replaced real content).
 */
export function redactHookValueCounted<T>(value: T): { value: T; redactions: number; truncated: boolean } {
  const budget: Budget = { nodes: 0, scanned: 0, chars: 0, redactions: 0, truncated: false };
  const out = walk(value, 0, new Set(), budget) as T;
  return { value: out, redactions: budget.redactions, truncated: budget.truncated };
}

function walk(value: unknown, depth: number, ancestors: Set<object>, budget: Budget): unknown {
  if (++budget.nodes > HOOK_PAYLOAD_MAX_NODES) { budget.truncated = true; return "[truncated: node budget]"; }
  if (typeof value === "string") {
    if (value.length > HOOK_PAYLOAD_MAX_STRING_CHARS || budget.chars + value.length > HOOK_PAYLOAD_MAX_TOTAL_CHARS) {
      budget.truncated = true;
      return `[truncated: ${value.length} chars]`;
    }
    budget.chars += value.length;
    const r = redact(value);
    budget.redactions += r.count;
    return r.text;
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") { budget.truncated = true; return String(value); }
  if (typeof value !== "object") { budget.truncated = true; return "[unserializable]"; } // function | symbol
  if (ancestors.has(value)) { budget.truncated = true; return "[circular]"; }
  if (depth >= HOOK_PAYLOAD_MAX_DEPTH) { budget.truncated = true; return "[truncated: depth]"; }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        if (budget.nodes > HOOK_PAYLOAD_MAX_NODES) {
          budget.truncated = true;
          out.push("[truncated: node budget]");
          break;
        }
        let item: unknown;
        try {
          item = value[i];
        } catch {
          budget.truncated = true;
          out.push("[unreadable]");
          continue;
        }
        out.push(walk(item, depth + 1, ancestors, budget));
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    // for-in enumerates without materialising Object.keys first: on a
    // hostile huge object (or Proxy) Object.keys fired the descriptor
    // trap for every key (200,000 measured) before the node budget
    // could break the loop at 10,000 values. Own enumerable string
    // keys only, matching Object.keys; scanned counts inherited keys
    // too so a wide prototype chain cannot scan unboundedly.
    try {
    for (const k in value as Record<string, unknown>) {
      if (++budget.scanned > HOOK_PAYLOAD_MAX_NODES || budget.nodes > HOOK_PAYLOAD_MAX_NODES) {
        budget.truncated = true;
        out["[truncated]"] = "[truncated: node budget]";
        break;
      }
      let own: boolean;
      try {
        own = Object.prototype.hasOwnProperty.call(value, k);
      } catch {
        budget.truncated = true;
        continue;
      }
      if (!own) continue;
      // Key names are payload too: a secret used as a key must not
      // leak (pre-fix only values were redacted). Overlong keys are
      // dropped whole so no partial secret fragment survives, and an
      // unbounded key cannot defeat the total-char budget at stringify.
      // Two keys redacting to the same placeholder collide; the later
      // value wins (named placeholders make the loss visible).
      let key: string;
      if (k.length > 1024 || budget.chars + k.length > HOOK_PAYLOAD_MAX_TOTAL_CHARS) {
        budget.truncated = true;
        key = `[truncated key: ${k.length} chars]`;
      } else {
        budget.chars += k.length;
        const kr = redact(k);
        budget.redactions += kr.count;
        key = kr.text;
      }
      let v: unknown;
      try {
        v = (value as Record<string, unknown>)[k];
      } catch {
        budget.truncated = true;
        setOwn(out, key, "[unreadable]");
        continue;
      }
      setOwn(out, key, walk(v, depth + 1, ancestors, budget));
    }
    } catch {
      // Enumeration itself threw (hostile Proxy ownKeys/descriptor
      // invariants): unreadable whole if nothing was captured yet,
      // otherwise keep the captured prefix with a named marker.
      budget.truncated = true;
      if (Object.keys(out).length === 0) return "[unreadable]";
      out["[truncated]"] = "[unreadable]";
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/** Assign without letting a "__proto__" key mutate the output's prototype. */
function setOwn(out: Record<string, unknown>, key: string, v: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
  } else {
    out[key] = v;
  }
}
