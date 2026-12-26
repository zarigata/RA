// Token budgets (P4.11 token law). The lead reserves a subagent's
// estimated spend against the project budget before spawning; a spawn
// that cannot reserve is denied (or queued by the caller), never
// allowed to discover the limit mid-flight. Actuals settle the
// reservation afterwards; overspend beyond the per-subagent cap is
// recorded and the subagent's remaining budget goes to zero.

// Entry bounds (W1-m residual, 2026-12-23; PROVISIONAL deny/default):
// junk numbers defeated the budget (all proven live) — a NaN project
// budget granted a 1e9 reserve (remaining NaN), a negative cap made
// remaining grow past the budget, settle(NaN) poisoned spent/remaining
// to NaN and every later reserve was granted, an Infinity budget
// made remaining/headroom NaN, and string estimates were coerced.
// Fix: only finite non-negative numbers count (floored, magnitude-
// capped); a junk budget is zero (deny), junk estimate/cap/id denies
// the reserve, junk actuals settle at the cap (never under-counted,
// never NaN), duplicate reserves accumulate cap with reservation.
// Normal reserve/settle arithmetic identical.

export const BUDGET_TOKENS_MAX = 1_000_000_000_000;
export const BUDGET_ID_CHARS_MAX = 512;

/** Finite non-negative token count, or null for junk shapes. */
function saneTokens(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.min(Math.floor(v), BUDGET_TOKENS_MAX);
}

function saneId(id: unknown): string | null {
  return typeof id === "string" && id.length > 0 && id.length <= BUDGET_ID_CHARS_MAX
    ? id
    : null;
}

export class BudgetLedger {
  private reserved = new Map<string, number>();
  private spent = new Map<string, number>();
  private caps = new Map<string, number>();
  private projectBudgetTokens: number;

  constructor(projectBudgetTokens: number) {
    this.projectBudgetTokens = saneTokens(projectBudgetTokens) ?? 0;
  }

  get projectBudget(): number {
    return this.projectBudgetTokens;
  }

  totalSpent(): number {
    let s = 0;
    for (const v of this.spent.values()) s += v;
    return s;
  }

  totalReserved(): number {
    let s = 0;
    for (const v of this.reserved.values()) s += v;
    return s;
  }

  remaining(): number {
    return this.projectBudgetTokens - this.totalSpent() - this.totalReserved();
  }

  /** Reserve `estimate` for a subagent under `cap`. False = spawn denied. */
  reserve(id: string, estimate: number, cap: number): boolean {
    const key = saneId(id);
    const est = saneTokens(estimate);
    const capTokens = saneTokens(cap);
    if (key === null || est === null || capTokens === null) return false;
    const amount = Math.min(est, capTokens);
    if (amount > this.remaining()) return false;
    this.caps.set(key, Math.min((this.caps.get(key) ?? 0) + capTokens, BUDGET_TOKENS_MAX));
    this.reserved.set(key, (this.reserved.get(key) ?? 0) + amount);
    return true;
  }

  /** Settle actual spend; releases the reservation. Returns tokens over cap. */
  settle(id: string, actualTokens: number): number {
    const key = saneId(id);
    if (key === null) return 0;
    // Hostile re-read bound (W1-m, 2026-12-26; PROVISIONAL): settle
    // only against an outstanding reservation. A duplicate settle
    // double-counted spend (100 settled twice -> 200 spent, phantom
    // over-cap), and settling a never-reserved id recorded spend
    // from nowhere. Both now record nothing and return 0; reserving
    // the id again re-arms settle. Sane reserve->settle unchanged.
    if (!this.reserved.has(key)) return 0;
    this.reserved.delete(key);
    const cap = this.caps.get(key);
    // Junk actuals settle at the cap: spend is never under-counted
    // or NaN-poisoned by a malformed usage report.
    const actual = saneTokens(actualTokens) ?? cap ?? 0;
    this.spent.set(key, Math.min((this.spent.get(key) ?? 0) + actual, BUDGET_TOKENS_MAX));
    if (cap === undefined) return 0;
    return Math.max(0, (this.spent.get(key) ?? 0) - cap);
  }

  spentBy(id: string): number {
    const key = saneId(id);
    return key === null ? 0 : (this.spent.get(key) ?? 0);
  }

  capFor(id: string): number | undefined {
    const key = saneId(id);
    return key === null ? undefined : this.caps.get(key);
  }

  /** Fraction of the project budget still unspent+unreserved (0..1). */
  headroom(): number {
    if (this.projectBudgetTokens <= 0) return 0;
    return Math.max(0, Math.min(1, this.remaining() / this.projectBudgetTokens));
  }
}
