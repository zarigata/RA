// Store save/load byte-cap symmetry, ledger family (2026-12-26):
// quota / budget / lane / usage loaders bound UTF-8 bytes, but the
// writers serialised unbounded (pretty JSON expands a just-under-cap
// compact seed past the cap; quota appends past it), so the next
// load took the corrupt/fresh path and ALL state was lost (proven
// live on ba83000: quota p0+newprov both healthy after reload,
// budget daily $2 -> $0 + corrupt backup, lane tokens -> 0,
// usage 32.6 MB written / reload 0 rows).
// Fix: pretty-if-bytes-fit -> compact -> refuse by name, prior file
// byte-identical; quota sheds expired/oldest-inserted first.
import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isExhausted, markExhausted, QUOTA_ENTRIES_MAX, QUOTA_STORE_MAX_BYTES } from "../src/quota.ts";
import { BudgetLedger, BUDGET_LEDGER_MAX_BYTES } from "../src/provider-gateway.ts";
import { addUsage, loadUsage, USAGE_LEDGER_MAX_BYTES } from "../src/cost.ts";
import { LaneLedger, LANE_LEDGER_MAX_BYTES } from "../../ra/src/usage-lanes.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-ledger-cap-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  delete process.env.RA_QUOTA_PATH;
  delete process.env.RA_USAGE_PATH;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Compact JSON of obj padded with multibyte junk to cap-margin. */
function seedNearCap(obj: Record<string, unknown>, cap: number, margin = 0): string {
  obj.junk = "";
  const base = Buffer.byteLength(JSON.stringify(obj));
  obj.junk = "é".repeat(Math.max(0, Math.floor((cap - margin - base) / 2)));
  if (Buffer.byteLength(JSON.stringify(obj)) < cap - margin) obj.junk += "x";
  return JSON.stringify(obj);
}

describe("ledger writers never write past the loader byte cap", () => {
  test("quota: mark past cap sheds oldest, store reloads (not bricked)", () => {
    const p = join(tmp(), "quota.json");
    process.env.RA_QUOTA_PATH = p;
    const seed: Record<string, unknown> = { p0: { until: Date.now() + 9e8, reason: "r", hits: 1 } };
    seed.pad = { until: Date.now() + 9e8, reason: "", hits: 1 };
    const base = Buffer.byteLength(JSON.stringify(seed));
    (seed.pad as { reason: string }).reason = "é".repeat(Math.floor((QUOTA_STORE_MAX_BYTES - 40 - base) / 2));
    writeFileSync(p, JSON.stringify(seed));
    markExhausted("newprov", "429 rate limit");
    expect(statSync(p).size).toBeLessThanOrEqual(QUOTA_STORE_MAX_BYTES);
    expect(isExhausted("newprov")).toBe(true); // newest mark persists, reload works
    expect(Object.keys(JSON.parse(readFileSync(p, "utf-8")))).toContain("newprov");
  });

  test("quota: expired entries shed so a live mark fits", () => {
    const p = join(tmp(), "quota.json");
    process.env.RA_QUOTA_PATH = p;
    const seed: Record<string, unknown> = { p0: { until: Date.now() + 9e8, reason: "r", hits: 1 } };
    seed.pad = { until: Date.now() - 1000, reason: "", hits: 1 }; // expired
    const base = Buffer.byteLength(JSON.stringify(seed));
    (seed.pad as { reason: string }).reason = "é".repeat(Math.floor((QUOTA_STORE_MAX_BYTES - 40 - base) / 2));
    writeFileSync(p, JSON.stringify(seed));
    markExhausted("newprov", "429 rate limit");
    expect(statSync(p).size).toBeLessThanOrEqual(QUOTA_STORE_MAX_BYTES);
    expect(isExhausted("newprov")).toBe(true);
    expect(isExhausted("p0")).toBe(true);
  });

  test("quota: mark beyond entries cap is not silently dropped on reload", () => {
    const p = join(tmp(), "quota.json");
    process.env.RA_QUOTA_PATH = p;
    const seed: Record<string, unknown> = {};
    for (let i = 0; i < QUOTA_ENTRIES_MAX; i++)
      seed["p" + i] = { until: Date.now() + 9e8 + i, reason: "r", hits: 1 };
    writeFileSync(p, JSON.stringify(seed));
    markExhausted("newprov", "429 rate limit");
    expect(isExhausted("newprov")).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(p, "utf-8"))).length).toBeLessThanOrEqual(QUOTA_ENTRIES_MAX);
  });

  test("quota: normal mark still persists byte-compatibly", () => {
    const p = join(tmp(), "quota.json");
    process.env.RA_QUOTA_PATH = p;
    markExhausted("prov", "429");
    expect(isExhausted("prov")).toBe(true);
    expect(statSync(p).size).toBeLessThan(1024);
  });

  test("budget: record past cap refuses, spend survives reload, no corrupt backup", () => {
    const d = tmp();
    const p = join(d, "budgets.json");
    const now = new Date();
    const seed = seedNearCap({
      version: 1,
      day: { date: now.toISOString().slice(0, 10), usd: 1, tokens: 2, calls: 3 },
      month: { month: now.toISOString().slice(0, 7), usd: 1, tokens: 2, calls: 3 },
    }, BUDGET_LEDGER_MAX_BYTES);
    writeFileSync(p, seed);
    new BudgetLedger(p).record({ usd: 1, tokens: 10 });
    expect(statSync(p).size).toBeLessThanOrEqual(BUDGET_LEDGER_MAX_BYTES);
    expect(new BudgetLedger(p).state({}).daily.usd).toBe(1); // prior file intact, not reset
    expect(readdirSync(d).filter((f) => f.includes("corrupt"))).toEqual([]);
  });

  test("budget: normal record persists", () => {
    const p = join(tmp(), "budgets.json");
    new BudgetLedger(p).record({ usd: 2, tokens: 10 });
    expect(new BudgetLedger(p).state({}).daily.usd).toBe(2);
  });

  test("lane: record past cap refuses, window survives reload", () => {
    const d = tmp();
    const p = join(d, "lanes.json");
    const t = Date.now();
    const win = { windowStart: t, tokensIn: 1, tokensOut: 1, estimatedTokensIn: 0, estimatedTokensOut: 0, requests: 1, updatedAt: t };
    const seed = seedNearCap({ version: 1, lanes: { leverage: { ...win }, volume: { ...win }, local: { ...win } } }, LANE_LEDGER_MAX_BYTES);
    writeFileSync(p, seed);
    new LaneLedger(p).record("local-model", { tokensIn: 500000, tokensOut: 5, estimated: false });
    expect(statSync(p).size).toBeLessThanOrEqual(LANE_LEDGER_MAX_BYTES);
    expect(readFileSync(p, "utf-8")).toBe(seed);
    expect(new LaneLedger(p).state("local").usedTokens).toBe(2); // prior window intact
  });

  test("usage: add past cap refuses (compact fallback first), rows survive reload", () => {
    const p = join(tmp(), "usage.json");
    process.env.RA_USAGE_PATH = p;
    const seed: Record<string, unknown> = {};
    for (let i = 0; i < 8000; i++) seed["m" + i + "é".repeat(1000)] = { model: "x", inputTokens: 1, outputTokens: 2 };
    const before = JSON.stringify(seed);
    expect(Buffer.byteLength(before)).toBeLessThan(USAGE_LEDGER_MAX_BYTES);
    writeFileSync(p, before);
    addUsage("newmodel", 10, 10);
    expect(statSync(p).size).toBeLessThanOrEqual(USAGE_LEDGER_MAX_BYTES);
    expect(Object.keys(loadUsage()).length).toBeGreaterThan(0); // not backed-up-fresh
  });

  test("usage: empty/normal add persists", () => {
    const p = join(tmp(), "usage.json");
    process.env.RA_USAGE_PATH = p;
    addUsage("model-a", 10, 5);
    expect(loadUsage()["model-a"]?.inputTokens).toBe(10);
  });
});
