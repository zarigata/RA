// W1-m provider-health direct entry bounds: hostile records/opts/rows
// degrade honestly, never throw, never pollute the health store or
// label NaN age fresh. Local temp files only, no model calls.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatProviderHealth, latestProviderHealth, readProviderHealthRecords, recordProviderHealth } from "../src/provider-health.ts";
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "ra-ph-")); dirs.push(d); return join(d, "h.jsonl"); };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const AT = "2026-01-01T00:00:00.000Z";
describe("provider-health entry bounds", () => {
  test("null/getter/circular record: no throw, invalid core never written", () => {
    const p = tmp();
    expect(recordProviderHealth(null as never, p).provider).toBe("");
    const evil = Object.defineProperty({}, "provider", { get() { throw new Error("boom"); } });
    expect(() => recordProviderHealth(evil as never, p)).not.toThrow();
    expect(existsSync(p)).toBe(false);
    const circ: Record<string, unknown> = { provider: "x", at: AT, ok: true, source: "probe" };
    circ.self = circ;
    expect(recordProviderHealth(circ as never, p).provider).toBe("x");
    expect(readProviderHealthRecords(p)).toHaveLength(1);
    expect(recordProviderHealth({ provider: "x", at: AT, ok: true, source: "probe" }, null as never).provider).toBe("x");
  });
  test("huge/NaN fields capped/dropped, unknown source downgraded, normal byte-identical", () => {
    const p = tmp();
    recordProviderHealth({ provider: "p".repeat(100_000), at: AT, ok: true, latencyMs: NaN, source: "evil" as never, detail: "d".repeat(100_000) }, p);
    const [rec] = readProviderHealthRecords(p);
    expect(rec!.provider).toHaveLength(512);
    expect(rec!.detail).toHaveLength(2_048);
    expect(rec!.latencyMs).toBeUndefined();
    expect(rec!.source).toBe("manual");
    const p2 = tmp();
    const normal = { provider: "openai", at: AT, ok: true, latencyMs: 12, source: "probe" as const, detail: "3 served models @ host" };
    recordProviderHealth(normal, p2);
    expect(readFileSync(p2, "utf-8")).toBe(`${JSON.stringify(normal)}\n`);
  });
  test("hostile store rows sanitized; null/getter/NaN opts yield finite age", () => {
    const p = tmp();
    writeFileSync(p, [
      JSON.stringify({ provider: "a", model: 123, at: AT, ok: true, source: { x: 1 }, latencyMs: "fast", detail: 42 }),
      JSON.stringify({ provider: "a", model: "m2", at: AT, ok: false, source: "bench", errorKind: 9 }),
      JSON.stringify({ provider: "b".repeat(50_000), at: AT, ok: true, source: "probe" }),
      "null", "{}",
    ].join("\n") + "\n");
    const rows = latestProviderHealth(p, null as never);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => Number.isFinite(r.ageMs))).toBe(true);
    const nan = latestProviderHealth(p, { now: NaN, staleAfterMs: NaN });
    expect(nan.every((r) => Number.isFinite(r.ageMs) && r.stale)).toBe(true);
    const evil = Object.defineProperty({}, "now", { get() { throw new Error("boom"); } });
    expect(() => latestProviderHealth(p, evil as never)).not.toThrow();
    expect(readProviderHealthRecords(null as never)).toEqual([]);
  });
  test("getter rows / throwing toString format without throwing; normal unchanged", () => {
    const evil = Object.defineProperty({}, "provider", { get() { throw new Error("boom"); } });
    expect(() => formatProviderHealth([evil as never])).not.toThrow();
    const bad = { provider: { toString() { throw new Error("boom"); } }, at: AT, ok: true, source: "probe", ageMs: 60_000, stale: false };
    expect(() => formatProviderHealth([bad as never])).not.toThrow();
    expect(formatProviderHealth([{ provider: "openai", model: "gpt-x", at: AT, ok: true, latencyMs: 12, source: "probe", ageMs: 60_000, stale: false }]))
      .toBe("provider health (latest probe per provider/model; stale = older than 24h):\n  openai/gpt-x: OK · 1m ago · 12ms · via probe");
  });
});
