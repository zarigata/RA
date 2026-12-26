// Scope claims (P4.11 coordination law). Writers claim path scopes
// before running: disjoint scopes proceed in parallel, overlapping
// scopes serialise FIFO. Overlap is path-prefix overlap on normalized
// paths, so "src/" overlaps "src/cli.ts" but not "src2/".

// Entry bounds (W1-m residual, 2026-12-23; PROVISIONAL deny/default):
// junk shapes broke the exclusion guarantee (all proven live) —
// scopesOverlap(null/number) crashed raw, acquire(null) crashed, a
// junk scope entry was stored and crashed later conflicts, mutating
// the caller's scopes array after acquire rewrote the held claim
// (an overlapping writer was granted), and a duplicate id overwrote
// the held scopes so the first claim silently stopped excluding.
// Fix: junk/oversize/traversal scopes count as the whole tree
// (overlap everything, serialise), scopes are snapshotted, every
// acquire holds under its own token (duplicate ids exclude
// independently, release closures are idempotent and free only
// their own claim), and queued waiters never jump an earlier
// overlapping waiter. Empty scope list still claims nothing
// (read-only tasks); normal disjoint/overlap behaviour identical.

export const CLAIM_SCOPES_MAX = 256;
export const CLAIM_SCOPE_CHARS_MAX = 4096;
export const CLAIM_ID_CHARS_MAX = 512;

function normalize(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\.\//, "");
}

/** Whole-tree scope: junk, oversize, "."-ish, or traversal shapes. */
function isWholeTree(p: unknown): boolean {
  if (typeof p !== "string" || p.length > CLAIM_SCOPE_CHARS_MAX) return true;
  const n = normalize(p);
  return n === "" || n === "." || n.split("/").includes("..");
}

export function scopesOverlap(a: string, b: string): boolean {
  if (isWholeTree(a) || isWholeTree(b)) return true;
  const x = normalize(a);
  const y = normalize(b);
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/** Snapshot caller scopes; any junk shape degrades to whole-tree.
 *  Hostile re-read bounds (W1-m, 2026-12-26; PROVISIONAL): length is
 *  read ONCE and elements are read by index, never via the iterator
 *  protocol — a Proxy whose length said 1 but whose iterator yielded
 *  100k scopes (or never ended) copied unbounded past CLAIM_SCOPES_MAX,
 *  and a length getter flipping between reads changed the verdict
 *  mid-snapshot. Non-integer/negative length is whole-tree. */
function snapshotScopes(scopes: string[]): string[] | null {
  try {
    if (!Array.isArray(scopes)) return [""];
    const len: unknown = scopes.length;
    if (typeof len !== "number" || !Number.isInteger(len) || len < 0) return [""];
    if (len === 0) return null; // claims nothing
    if (len > CLAIM_SCOPES_MAX) return [""];
    const copy: string[] = [];
    for (let i = 0; i < len; i++) {
      const s: unknown = scopes[i];
      if (isWholeTree(s)) return [""];
      copy.push(s as string);
    }
    return copy;
  } catch {
    return [""]; // throwing getter/proxy: whole tree, never crash
  }
}

function saneId(id: unknown): string {
  return typeof id === "string" && id.length > 0 && id.length <= CLAIM_ID_CHARS_MAX
    ? id
    : "";
}

interface Waiter {
  token: number;
  id: string;
  scopes: string[];
  grant: () => void;
}

interface Held {
  id: string;
  scopes: string[];
}

export class ScopeClaims {
  private held = new Map<number, Held>();
  private queue: Waiter[] = [];
  private nextToken = 1;

  private conflicts(scopes: string[]): boolean {
    for (const held of this.held.values()) {
      for (const h of held.scopes) {
        for (const s of scopes) {
          if (scopesOverlap(h, s)) return true;
        }
      }
    }
    return false;
  }

  /** Acquire all scopes; resolves to a release function. */
  acquire(id: string, scopes: string[]): Promise<() => void> {
    const snapshot = snapshotScopes(scopes);
    if (snapshot === null) return Promise.resolve(() => {});
    const token = this.nextToken++;
    const claimId = saneId(id);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.releaseToken(token);
    };
    // Grant immediately when disjoint from current holds AND from every
    // queued waiter (a later overlapping request must not jump the queue,
    // but a disjoint one need not wait behind an unrelated conflict).
    const queuedConflict = this.queue.some((w) =>
      w.scopes.some((ws) => snapshot.some((s) => scopesOverlap(ws, s))),
    );
    if (!this.conflicts(snapshot) && !queuedConflict) {
      this.held.set(token, { id: claimId, scopes: snapshot });
      return Promise.resolve(release);
    }
    return new Promise((resolve) => {
      this.queue.push({
        token,
        id: claimId,
        scopes: snapshot,
        grant: () => resolve(release),
      });
    });
  }

  private releaseToken(token: number): void {
    if (!this.held.delete(token)) return;
    this.grantWaiters();
  }

  /** Release the oldest held claim with this id (compat; prefer the
   *  release closure returned by acquire, which frees only its own). */
  release(id: string): void {
    const claimId = saneId(id);
    if (!claimId) return;
    for (const [token, held] of this.held) {
      if (held.id === claimId) {
        this.releaseToken(token);
        return;
      }
    }
  }

  private grantWaiters(): void {
    // Grant waiters in FIFO order while they fit alongside current
    // holds and do not overlap any earlier still-queued waiter.
    for (let i = 0; i < this.queue.length; ) {
      const w = this.queue[i]!;
      const jumpsQueue = this.queue
        .slice(0, i)
        .some((earlier) =>
          earlier.scopes.some((es) => w.scopes.some((s) => scopesOverlap(es, s))),
        );
      if (jumpsQueue || this.conflicts(w.scopes)) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.held.set(w.token, { id: w.id, scopes: w.scopes });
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
