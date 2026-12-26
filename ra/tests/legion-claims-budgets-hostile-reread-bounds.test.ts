// W1-m delegate beyond legion/context (2026-12-26): legion/claims.ts
// + legion/budgets.ts hostile re-read bounds. Pre-fix proven live:
// a Proxy scopes array whose length said 1 but whose iterator yielded
// 100k scopes copied unbounded past CLAIM_SCOPES_MAX (an endless
// iterator would hang acquire); a length getter flipping between
// reads changed the snapshot verdict mid-flight; BudgetLedger.settle
// called twice double-counted spend (100 -> 200, phantom over-cap)
// and settling a never-reserved id recorded spend from nowhere.
// Fix (PROVISIONAL): claims snapshot reads length once and elements
// by index (never the iterator protocol), junk length is whole-tree;
// settle only against an outstanding reservation. Sane shapes
// unchanged.

import { describe, expect, test } from "bun:test";
import { ScopeClaims, CLAIM_SCOPES_MAX } from "../src/legion/claims.ts";
import { BudgetLedger } from "../src/legion/budgets.ts";

describe("claims hostile re-read bounds", () => {
  test("iterator protocol is never consumed; length+index bound the copy", async () => {
    let yielded = 0;
    const evil = new Proxy(["src/"], {
      get(t, p, r) {
        if (p === Symbol.iterator) {
          return function* () {
            while (yielded < 100_000) { yielded++; yield "src/"; }
          };
        }
        return Reflect.get(t, p, r);
      },
    });
    const c = new ScopeClaims();
    const release = await c.acquire("a", evil as string[]);
    expect(yielded).toBe(0);
    expect(c.heldCount()).toBe(1);
    // The one real scope still excludes an overlapping writer.
    let granted = false;
    void c.acquire("b", ["src/cli.ts"]).then(() => { granted = true; });
    await Bun.sleep(10);
    expect(granted).toBe(false);
    release();
    await Bun.sleep(10);
    expect(granted).toBe(true);
  });

  test("length read once; flipping getter cannot change the verdict", async () => {
    let reads = 0;
    const flip = new Proxy(["src/"], {
      get(t, p, r) {
        if (p === "length") { reads++; return reads === 1 ? 1 : 999_999; }
        return Reflect.get(t, p, r);
      },
    });
    const c = new ScopeClaims();
    const release = await c.acquire("a", flip as string[]);
    expect(reads).toBe(1);
    expect(c.heldCount()).toBe(1);
    release();
  });

  test("junk length shapes degrade to whole-tree, never crash or claim nothing", async () => {
    for (const len of ["1", NaN, -1, 1.5, null, undefined, {}]) {
      const evil = new Proxy(["src/"], {
        get(t, p, r) {
          if (p === "length") return len;
          return Reflect.get(t, p, r);
        },
      });
      const c = new ScopeClaims();
      const release = await c.acquire("a", evil as unknown as string[]);
      expect(c.heldCount()).toBe(1); // whole-tree hold, not empty claim
      let granted = false;
      void c.acquire("b", ["elsewhere/"]).then(() => { granted = true; });
      await Bun.sleep(5);
      expect(granted).toBe(false); // whole tree overlaps everything
      release();
      await Bun.sleep(5);
      expect(granted).toBe(true);
    }
  });

  test("throwing index getter degrades to whole-tree; sane scopes unchanged", async () => {
    const evil = new Proxy(["src/"], {
      get(t, p, r) {
        if (p === "0") throw new Error("secret-bearing boom");
        return Reflect.get(t, p, r);
      },
    });
    const c = new ScopeClaims();
    const release = await c.acquire("a", evil as string[]);
    expect(c.heldCount()).toBe(1);
    release();
    expect(c.heldCount()).toBe(0);
    // Sane: exactly CLAIM_SCOPES_MAX disjoint scopes still acquire.
    const many = Array.from({ length: CLAIM_SCOPES_MAX }, (_, i) => `d${i}/`);
    const r2 = await c.acquire("many", many);
    expect(c.heldCount()).toBe(1);
    r2();
    // Empty list still claims nothing.
    const r3 = await c.acquire("ro", []);
    expect(c.heldCount()).toBe(0);
    r3();
  });
});

describe("budgets hostile re-read bounds", () => {
  test("duplicate settle records nothing twice", () => {
    const b = new BudgetLedger(1000);
    expect(b.reserve("a", 100, 100)).toBe(true);
    expect(b.settle("a", 100)).toBe(0);
    expect(b.settle("a", 100)).toBe(0); // pre-fix: over=100, spent=200
    expect(b.spentBy("a")).toBe(100);
    expect(b.remaining()).toBe(900);
  });

  test("settle of a never-reserved id records no spend", () => {
    const b = new BudgetLedger(1000);
    expect(b.settle("ghost", 500)).toBe(0);
    expect(b.spentBy("ghost")).toBe(0);
    expect(b.remaining()).toBe(1000);
    expect(b.totalSpent()).toBe(0);
  });

  test("re-reserving the id re-arms settle; zero-estimate reserve settles", () => {
    const b = new BudgetLedger(1000);
    b.reserve("a", 100, 100);
    b.settle("a", 90);
    expect(b.reserve("a", 100, 100)).toBe(true);
    expect(b.settle("a", 130)).toBe(20); // spent 220 vs accumulated cap 200
    expect(b.spentBy("a")).toBe(220);
    const z = new BudgetLedger(1000);
    expect(z.reserve("z", 0, 50)).toBe(true);
    expect(z.settle("z", 40)).toBe(0);
    expect(z.spentBy("z")).toBe(40);
  });

  test("sane reserve/settle arithmetic unchanged", () => {
    const b = new BudgetLedger(10_000);
    b.reserve("a", 100, 100);
    b.reserve("a", 100, 100); // duplicate reserve accumulates
    expect(b.capFor("a")).toBe(200);
    expect(b.settle("a", 260)).toBe(60);
    expect(b.remaining()).toBe(9740);
  });
});
