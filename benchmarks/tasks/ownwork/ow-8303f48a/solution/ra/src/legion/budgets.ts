// Token budgets (P4.11 token law). The lead reserves a subagent's
// estimated spend against the project budget before spawning; a spawn
// that cannot reserve is denied (or queued by the caller), never
// allowed to discover the limit mid-flight. Actuals settle the
// reservation afterwards; overspend beyond the per-subagent cap is
// recorded and the subagent's remaining budget goes to zero.

export class BudgetLedger {
  private reserved = new Map<string, number>();
  private spent = new Map<string, number>();
  private caps = new Map<string, number>();

  constructor(private projectBudgetTokens: number) {}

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
    const amount = Math.min(Math.max(0, estimate), cap);
    if (amount > this.remaining()) return false;
    this.caps.set(id, cap);
    this.reserved.set(id, (this.reserved.get(id) ?? 0) + amount);
    return true;
  }

  /** Settle actual spend; releases the reservation. Returns tokens over cap. */
  settle(id: string, actualTokens: number): number {
    this.reserved.delete(id);
    this.spent.set(id, (this.spent.get(id) ?? 0) + Math.max(0, actualTokens));
    const cap = this.caps.get(id) ?? Number.POSITIVE_INFINITY;
    return Math.max(0, (this.spent.get(id) ?? 0) - cap);
  }

  spentBy(id: string): number {
    return this.spent.get(id) ?? 0;
  }

  capFor(id: string): number | undefined {
    return this.caps.get(id);
  }

  /** Fraction of the project budget still unspent+unreserved (0..1). */
  headroom(): number {
    if (this.projectBudgetTokens <= 0) return 0;
    return Math.max(0, Math.min(1, this.remaining() / this.projectBudgetTokens));
  }
}
