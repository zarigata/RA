// Tool-result cache (P4.11 token law). Repeated deterministic queries
// (same tool, same args, same dependency state) return the cached
// result at zero cost. The key folds in each dep file's mtime+size, so
// a changed file invalidates naturally — no TTL guessing.

import { statSync } from "node:fs";
import { join } from "node:path";

export interface CachedToolResult {
  summary: string;
  artifacts: string[];
  testStatus?: "pass" | "fail" | "unknown";
}

function depsFingerprint(cwd: string, deps: string[]): string {
  return deps
    .map((d) => {
      try {
        const s = statSync(join(cwd, d));
        return `${d}@${s.mtimeMs}:${s.size}`;
      } catch {
        return `${d}@missing`;
      }
    })
    .join("|");
}

export class ToolCache {
  private store = new Map<string, CachedToolResult>();
  hits = 0;
  misses = 0;

  key(cwd: string, tool: string, args: Record<string, unknown>, deps: string[] = []): string {
    return `${tool}:${JSON.stringify(args)}:${depsFingerprint(cwd, deps)}`;
  }

  get(cwd: string, tool: string, args: Record<string, unknown>, deps: string[] = []): CachedToolResult | null {
    const hit = this.store.get(this.key(cwd, tool, args, deps));
    if (hit) this.hits++;
    else this.misses++;
    return hit ?? null;
  }

  set(cwd: string, tool: string, args: Record<string, unknown>, deps: string[], value: CachedToolResult): void {
    this.store.set(this.key(cwd, tool, args, deps), value);
  }

  get size(): number {
    return this.store.size;
  }
}
