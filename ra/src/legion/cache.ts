// Tool-result cache (P4.11 token law). Repeated deterministic queries
// (same tool, same args, same dependency state) return the cached
// result at zero cost. The key folds in each dep file's mtime+size, so
// a changed file invalidates naturally — no TTL guessing.
//
// W1-m bounds (2026-12-21): the old key was
// `${tool}:${JSON.stringify(args)}:${deps}` retained forever in an
// unbounded Map. Cyclic/BigInt/throwing-getter/toJSON args threw raw
// out of get() (getter messages could carry secrets) and the tool
// never ran; a 5 MB arg retained a 5 MB key per entry; NaN collided
// with null and {a:undefined} with {} (wrong-result hits). Now the
// key is a bounded sha256 over a canonical, budgeted walker:
// uncacheable args (cyclic, non-JSON values, non-plain objects,
// over-budget) simply miss — the tool still runs, nothing throws,
// no error text is echoed. Retention is LRU-capped and oversized
// results are not stored. Caps are PROVISIONAL.

import { createHash, type Hash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";

export interface CachedToolResult {
  summary: string;
  artifacts: string[];
  testStatus?: "pass" | "fail" | "unknown";
}

/** PROVISIONAL caps; over-cap means "do not cache", never an error. */
export const TOOL_CACHE_MAX_ENTRIES = 256;
export const TOOL_CACHE_MAX_ARG_CHARS = 1_048_576;
export const TOOL_CACHE_MAX_NODES = 10_000;
export const TOOL_CACHE_MAX_DEPTH = 64;
export const TOOL_CACHE_MAX_DEPS = 1_024;
export const TOOL_CACHE_MAX_SUMMARY_CHARS = 262_144;
export const TOOL_CACHE_MAX_ARTIFACTS = 1_024;
export const TOOL_CACHE_MAX_ARTIFACT_CHARS = 262_144;

const HASH_CHUNK = 65_536;

interface Budget {
  chars: number;
  nodes: number;
}

/** Hash a string in slices; false when it would bust the char budget
 *  (checked by length first, so a huge string is refused unhashed). */
function hashString(hash: Hash, budget: Budget, s: string): boolean {
  budget.chars += s.length;
  if (budget.chars > TOOL_CACHE_MAX_ARG_CHARS) return false;
  hash.update(`s${s.length}:`);
  for (let i = 0; i < s.length; i += HASH_CHUNK) {
    hash.update(s.slice(i, i + HASH_CHUNK));
  }
  hash.update(";");
  return true;
}

type Frame =
  | { kind: "value"; value: unknown; depth: number }
  | { kind: "exit"; value: object }
  | { kind: "close"; tag: string }
  | { kind: "key"; key: string };

/**
 * Fold `args` into `hash` canonically (object keys sorted, every
 * scalar type-tagged so NaN != null, -0 != 0). Returns false for
 * anything uncacheable: cycles, BigInt/function/symbol/undefined
 * values, non-plain objects (Date, class instances — toJSON is never
 * invoked), symbol keys, unreadable getters/proxies, over-budget.
 * Iterative, so deep input cannot overflow the stack.
 */
function hashValue(hash: Hash, budget: Budget, root: unknown): boolean {
  const ancestors = new Set<object>();
  const stack: Frame[] = [{ kind: "value", value: root, depth: 0 }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "exit") {
      ancestors.delete(frame.value);
      continue;
    }
    if (frame.kind === "close") {
      hash.update(frame.tag);
      continue;
    }
    if (frame.kind === "key") {
      hash.update("k");
      if (!hashString(hash, budget, frame.key)) return false;
      hash.update("=");
      continue;
    }
    const { value, depth } = frame;
    if (++budget.nodes > TOOL_CACHE_MAX_NODES) return false;
    if (value === null) {
      hash.update("z;");
    } else if (typeof value === "string") {
      if (!hashString(hash, budget, value)) return false;
    } else if (typeof value === "number") {
      const tag = Number.isNaN(value)
        ? "NaN"
        : value === Infinity
          ? "Inf"
          : value === -Infinity
            ? "-Inf"
            : Object.is(value, -0)
              ? "-0"
              : String(value);
      hash.update(`n${tag};`);
    } else if (typeof value === "boolean") {
      hash.update(value ? "b1;" : "b0;");
    } else if (typeof value === "object") {
      if (depth > TOOL_CACHE_MAX_DEPTH) return false;
      if (ancestors.has(value)) return false; // cycle
      if (Array.isArray(value)) {
        // Length read exactly once (W1-m hostile re-read, 2026-12-26):
        // a flipping length getter changed the verdict between the
        // cap check, the own-key count and the element loop.
        const len = value.length;
        if (!Number.isInteger(len) || len < 0 || len > TOOL_CACHE_MAX_NODES) return false;
        // Extra own properties on an array would be invisible to the
        // key (JSON ignores them too) -> uncacheable, no collision.
        let ownKeys = 0;
        for (const k in value) {
          if (Object.prototype.hasOwnProperty.call(value, k)) {
            if (++ownKeys > len) return false;
          }
        }
        if (ownKeys !== len) return false;
        ancestors.add(value);
        hash.update(`a${len}[`);
        stack.push({ kind: "close", tag: "];" });
        stack.push({ kind: "exit", value });
        for (let i = len - 1; i >= 0; i--) {
          // Holes read as undefined -> uncacheable, never a collision.
          stack.push({ kind: "value", value: value[i], depth: depth + 1 });
        }
      } else {
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) return false;
        if (Object.getOwnPropertySymbols(value).length > 0) return false;
        // Collect own enumerable keys with early abort instead of
        // materialising Object.keys on a hostile huge object first.
        const keys: string[] = [];
        for (const k in value) {
          if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
          keys.push(k);
          if (keys.length > TOOL_CACHE_MAX_NODES) return false;
        }
        keys.sort();
        ancestors.add(value);
        hash.update(`o${keys.length}{`);
        stack.push({ kind: "close", tag: "};" });
        stack.push({ kind: "exit", value });
        for (let i = keys.length - 1; i >= 0; i--) {
          const k = keys[i]!;
          // Read the value now (getter runs once, may throw ->
          // caught by caller); key frame pops before its value.
          const v = (value as Record<string, unknown>)[k];
          stack.push({ kind: "value", value: v, depth: depth + 1 });
          stack.push({ kind: "key", key: k });
        }
      }
    } else {
      return false; // undefined, bigint, function, symbol
    }
  }
  return true;
}

/**
 * One-read index snapshot of a string array (W1-m hostile re-read,
 * 2026-12-26): length read once, elements by index, the iterator
 * protocol never consumed — a Proxy whose length said 1 but whose
 * iterator yielded unbounded entries used to sail past the caps in
 * key() (deps) and set() (artifacts, where the spread re-iteration
 * stored values validation never saw). Null = uncacheable/no-store.
 */
function snapshotStrings(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const len = value.length;
  if (!Number.isInteger(len) || len < 0 || len > max) return null;
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    const v: unknown = value[i];
    if (typeof v !== "string") return null;
    out.push(v);
  }
  return out;
}

export class ToolCache {
  private store = new Map<string, CachedToolResult>();
  hits = 0;
  misses = 0;

  /**
   * Bounded cache key (`v2:<sha256 hex>`), or null when the args/deps
   * are uncacheable. Never throws and never echoes input or error
   * text: any hostile shape is a plain miss.
   */
  key(cwd: string, tool: string, args: Record<string, unknown>, deps: string[] = []): string | null {
    try {
      if (typeof cwd !== "string" || typeof tool !== "string") return null;
      const depList = snapshotStrings(deps, TOOL_CACHE_MAX_DEPS);
      if (depList === null) return null;
      const hash = createHash("sha256");
      const budget: Budget = { chars: 0, nodes: 0 };
      hash.update("tool:");
      if (!hashString(hash, budget, tool)) return null;
      hash.update("cwd:");
      if (!hashString(hash, budget, cwd)) return null;
      hash.update("args:");
      if (!hashValue(hash, budget, args)) return null;
      hash.update(`deps${depList.length}:`);
      for (const d of depList) {
        if (!hashString(hash, budget, d)) return null;
        let stamp: string;
        try {
          const s = statSync(join(cwd, d));
          stamp = `@${s.mtimeMs}:${s.size};`;
        } catch {
          stamp = "@missing;";
        }
        hash.update(stamp);
      }
      return `v2:${hash.digest("hex")}`;
    } catch {
      return null; // throwing getter/proxy/stat: miss, never propagate
    }
  }

  get(cwd: string, tool: string, args: Record<string, unknown>, deps: string[] = []): CachedToolResult | null {
    const k = this.key(cwd, tool, args, deps);
    const hit = k === null ? undefined : this.store.get(k);
    if (!hit || k === null) {
      this.misses++;
      return null;
    }
    this.hits++;
    // LRU refresh; hand back a copy so callers cannot mutate the entry.
    this.store.delete(k);
    this.store.set(k, hit);
    return { summary: hit.summary, artifacts: [...hit.artifacts], testStatus: hit.testStatus };
  }

  set(cwd: string, tool: string, args: Record<string, unknown>, deps: string[], value: CachedToolResult): void {
    // Entry bounds (W1-m 2026-12-23): a throwing getter/proxy on the
    // value used to propagate raw out of set() (message could carry
    // secrets); junk testStatus was stored and handed back verbatim.
    // Now any hostile shape is a plain no-store, testStatus is
    // whitelist-only, and each field is read exactly once.
    try {
      const k = this.key(cwd, tool, args, deps);
      if (k === null) return;
      if (!value || typeof value !== "object") return;
      const summary = value.summary;
      if (typeof summary !== "string") return;
      if (summary.length > TOOL_CACHE_MAX_SUMMARY_CHARS) return;
      const artifacts = snapshotStrings(value.artifacts, TOOL_CACHE_MAX_ARTIFACTS);
      if (artifacts === null) return;
      let artifactChars = 0;
      for (const a of artifacts) {
        artifactChars += a.length;
        if (artifactChars > TOOL_CACHE_MAX_ARTIFACT_CHARS) return;
      }
      // Read once: a flipping getter used to store a later value
      // than the one the whitelist first saw.
      const rawStatus: unknown = value.testStatus;
      const testStatus =
        rawStatus === "pass" || rawStatus === "fail" || rawStatus === "unknown"
          ? rawStatus
          : undefined;
      this.store.delete(k);
      this.store.set(k, { summary, artifacts, testStatus });
      while (this.store.size > TOOL_CACHE_MAX_ENTRIES) {
        const oldest = this.store.keys().next().value;
        if (oldest === undefined) break;
        this.store.delete(oldest);
      }
    } catch {
      return; // throwing getter/proxy: no-store, never propagate
    }
  }

  get size(): number {
    return this.store.size;
  }
}

