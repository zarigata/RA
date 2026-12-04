// Scope claims (P4.11 coordination law). Writers claim path scopes
// before running: disjoint scopes proceed in parallel, overlapping
// scopes serialise FIFO. Overlap is path-prefix overlap on normalized
// paths, so "src/" overlaps "src/cli.ts" but not "src2/".

function normalize(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\.\//, "");
}

export function scopesOverlap(a: string, b: string): boolean {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return true; // empty scope = whole tree, overlaps everything
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

interface Waiter {
  id: string;
  scopes: string[];
  grant: () => void;
}

export class ScopeClaims {
  private held = new Map<string, string[]>();
  private queue: Waiter[] = [];

  private conflicts(scopes: string[]): boolean {
    for (const held of this.held.values()) {
      for (const h of held) {
        for (const s of scopes) {
          if (scopesOverlap(h, s)) return true;
        }
      }
    }
    return false;
  }

  /** Acquire all scopes; resolves to a release function. */
  acquire(id: string, scopes: string[]): Promise<() => void> {
    if (!scopes.length) return Promise.resolve(() => {});
    // Grant immediately when disjoint from current holds AND from every
    // queued waiter (a later overlapping request must not jump the queue,
    // but a disjoint one need not wait behind an unrelated conflict).
    const queuedConflict = this.queue.some((w) =>
      w.scopes.some((ws) => scopes.some((s) => scopesOverlap(ws, s))),
    );
    if (!this.conflicts(scopes) && !queuedConflict) {
      this.held.set(id, scopes);
      return Promise.resolve(() => this.release(id));
    }
    return new Promise((resolve) => {
      this.queue.push({
        id,
        scopes,
        grant: () => resolve(() => this.release(id)),
      });
    });
  }

  release(id: string): void {
    this.held.delete(id);
    // Grant waiters in FIFO order while they fit alongside current holds.
    for (let i = 0; i < this.queue.length; ) {
      const w = this.queue[i]!;
      if (this.conflicts(w.scopes)) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.held.set(w.id, w.scopes);
      w.grant();
    }
  }

  heldCount(): number {
    return this.held.size;
  }

  queuedCount(): number {
    return this.queue.length;
  }
}
