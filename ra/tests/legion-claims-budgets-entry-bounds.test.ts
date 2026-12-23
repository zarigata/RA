// W1-m (2026-12-23): legion/claims.ts + legion/budgets.ts entry bounds.
// Pre-fix proven live: scopesOverlap(null/number) raw TypeError,
// acquire(null) crashed, junk scope entry stored, mutating the
// caller's scopes array rewrote the held claim (overlapping writer
// granted), duplicate id overwrote held scopes; NaN budget granted
// a 1e9 reserve, negative cap inflated remaining past the budget,
// settle(NaN) poisoned the ledger (later reserves all granted),
// Infinity budget made remaining/headroom NaN, string estimates
// coerced. Fix (PROVISIONAL deny/default): junk scopes = whole tree,
// snapshots + per-acquire tokens, junk budget = 0, junk
// estimate/cap/id denies, junk actuals settle at cap. Normal
// disjoint/overlap + reserve/settle identical (pinned below +
// legion.test.ts).

import { describe, expect, test } from "bun:test";
import { ScopeClaims, scopesOverlap, CLAIM_SCOPES_MAX } from "../src/legion/claims.ts";
import { BudgetLedger } from "../src/legion/budgets.ts";

const tick = () => new Promise((r) => setTimeout(r, 10));

describe("claims entry bounds", () => {
  test("junk overlap shapes are whole-tree, never crash", () => {
    for (const junk of [null, undefined, 42, {}, [], "x".repeat(5000)])
      expect(scopesOverlap(junk as any, "src/a.ts")).toBe(true);
    expect(scopesOverlap(".", "src/a.ts")).toBe(true);
    expect(scopesOverlap("./", "src/a.ts")).toBe(true);
    expect(scopesOverlap("../etc", "src/a.ts")).toBe(true);
    expect(scopesOverlap("src/../etc", "other.ts")).toBe(true);
    // normal prefix semantics identical
    expect(scopesOverlap("src/", "src/cli.ts")).toBe(true);
    expect(scopesOverlap("src", "src2/cli.ts")).toBe(false);
    expect(scopesOverlap("a.ts", "b.ts")).toBe(false);
  });

  test("junk acquire serialises as whole tree; empty claims nothing", async () => {
    const claims = new ScopeClaims();
    const releaseFree = await claims.acquire("free", []);
    expect(claims.heldCount()).toBe(0);
    releaseFree();
    const releaseJunk = await claims.acquire("junk", null as any);
    expect(claims.heldCount()).toBe(1);
    let granted = false;
    const p = claims.acquire("b", ["src/b.ts"]).then((r) => { granted = true; return r; });
    await tick();
    expect(granted).toBe(false); // whole tree excludes everything
    releaseJunk();
    (await p)();
    // junk entry / oversize list / throwing getter all whole-tree
    for (const scopes of [[42], Array(CLAIM_SCOPES_MAX + 1).fill("src/a.ts")]) {
      const c = new ScopeClaims();
      const rel = await c.acquire("a", scopes as any);
      let g = false;
      const q = c.acquire("b", ["elsewhere.ts"]).then((r) => { g = true; return r; });
      await tick();
      expect(g).toBe(false);
      rel();
      (await q)();
    }
    const evil: any = ["src/a.ts"];
    Object.defineProperty(evil, "0", { get() { throw new Error("boom-secret"); } });
    const c2 = new ScopeClaims();
    const rel2 = await c2.acquire("a", evil);
    expect(c2.heldCount()).toBe(1);
    rel2();
  });

  test("snapshot: mutating caller array cannot rewrite the claim", async () => {
    const claims = new ScopeClaims();
    const scopes = ["src/a.ts"];
    const releaseA = await claims.acquire("a", scopes);
    scopes[0] = "other.ts";
    scopes.push("src/b.ts");
    let bGranted = false;
    const bP = claims.acquire("b", ["src/a.ts"]).then((r) => { bGranted = true; return r; });
    await tick();
    expect(bGranted).toBe(false);
    releaseA();
    (await bP)();
  });

  test("duplicate ids exclude independently; release is own-claim + idempotent", async () => {
    const claims = new ScopeClaims();
    const r1 = await claims.acquire("x", ["src/a.ts"]);
    const r2 = await claims.acquire("x", ["src/b.ts"]);
    expect(claims.heldCount()).toBe(2);
    let granted = false;
    const p = claims.acquire("y", ["src/a.ts"]).then((r) => { granted = true; return r; });
    await tick();
    expect(granted).toBe(false); // first x claim still excludes
    r2(); // frees only src/b.ts claim
    await tick();
    expect(granted).toBe(false);
    r2(); // idempotent: frees nothing else
    await tick();
    expect(granted).toBe(false);
    expect(claims.heldCount()).toBe(1);
    r1();
    (await p)();
    // public release(id) frees oldest matching, unknown id is a no-op
    const c2 = new ScopeClaims();
    await c2.acquire("a", ["src/a.ts"]);
    c2.release("nope");
    c2.release(null as any);
    expect(c2.heldCount()).toBe(1);
    c2.release("a");
    expect(c2.heldCount()).toBe(0);
  });
});

describe("budgets entry bounds", () => {
  test("junk project budget is zero and denies", () => {
    for (const junk of [NaN, Infinity, -100, "1000", null, undefined, {}]) {
      const b = new BudgetLedger(junk as any);
      expect(b.projectBudget).toBe(0);
      expect(b.remaining()).toBe(0);
      expect(b.headroom()).toBe(0);
      expect(b.reserve("a", 1, 1)).toBe(false);
    }
  });

  test("junk estimate/cap/id denies; negative cap cannot inflate remaining", () => {
    const b = new BudgetLedger(1000);
    for (const [est, cap] of [[NaN, 100], [100, NaN], [Infinity, Infinity],
      [100, -500], [-5, 100], ["900", "900"], [null, 100], [100, undefined]])
      expect(b.reserve("a", est as any, cap as any)).toBe(false);
    expect(b.reserve(null as any, 100, 100)).toBe(false);
    expect(b.reserve("", 100, 100)).toBe(false);
    expect(b.reserve("x".repeat(600), 100, 100)).toBe(false);
    expect(b.remaining()).toBe(1000);
    expect(b.totalReserved()).toBe(0);
  });

  test("junk actuals settle at cap, ledger never NaN-poisoned", () => {
    const b = new BudgetLedger(1000);
    expect(b.reserve("a", 100, 100)).toBe(true);
    expect(b.settle("a", NaN)).toBe(0);
    expect(b.spentBy("a")).toBe(100); // at cap, not 0, not NaN
    expect(b.remaining()).toBe(900);
    expect(b.reserve("b", 99_999, 99_999)).toBe(false);
    expect(b.settle(null as any, 50)).toBe(0);
    expect(b.spentBy(null as any)).toBe(0);
    expect(b.capFor(null as any)).toBeUndefined();
    // huge actual capped finite, overspend still reported
    const b2 = new BudgetLedger(10_000);
    b2.reserve("a", 100, 100);
    const over = b2.settle("a", 1e15);
    expect(Number.isFinite(over)).toBe(true);
    expect(over).toBeGreaterThan(0);
    expect(Number.isFinite(b2.remaining())).toBe(true);
  });

  test("normal reserve/settle identical; duplicate reserve accumulates cap", () => {
    const b = new BudgetLedger(1000);
    expect(b.reserve("a", 800, 800)).toBe(true);
    expect(b.reserve("b", 300, 300)).toBe(false);
    expect(b.settle("a", 500)).toBe(0);
    expect(b.remaining()).toBe(500);
    expect(b.reserve("b", 300, 300)).toBe(true);
    expect(b.headroom()).toBeCloseTo(0.2);
    const dup = new BudgetLedger(10_000);
    dup.reserve("a", 100, 100);
    dup.reserve("a", 100, 100);
    expect(dup.capFor("a")).toBe(200);
    expect(dup.settle("a", 260)).toBe(60);
  });
});
