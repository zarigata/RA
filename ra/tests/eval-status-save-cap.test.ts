// eval-status-save-cap.test.ts — saveEvalStatusStore must never write
// a store loadEvalStatusStore refuses (EVAL_STATUS_MAX_BYTES). Pre-fix:
// a compact near-cap store loaded, then the bench-run final save
// re-serialised pretty past the cap and every later load refused —
// earned tuned labels bricked short of hand-pruning/deleting.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEvalStatusStore, saveEvalStatusStore, EVAL_STATUS_MAX_BYTES, type EvalStatusStore } from "../src/bench/status.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempPath(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-eval-cap-"));
  dirs.push(d);
  return join(d, "eval-status.json");
}
const rec = (i: number, model: string) => ({
  profileId: `p${i}`, status: "live-eval" as const, suite: "core" as never,
  date: "2026-12-26", model, endpoint: "h", scaffoldVersion: "s",
  passAt1: 1, runsPerTask: 1, tasksCovered: 1,
});
function storeOf(n: number, model: string): EvalStatusStore {
  const tuned: EvalStatusStore["tuned"] = {};
  for (let i = 0; i < n; i++) tuned[`p${i}`] = rec(i, model);
  return { version: 1, tuned };
}

describe("eval status store save cap", () => {
  test("save of compact near-cap store stays loadable, records intact", () => {
    const p = tempPath();
    writeFileSync(p, JSON.stringify(storeOf(200, "m".repeat(5000))));
    expect(statSync(p).size).toBeLessThanOrEqual(EVAL_STATUS_MAX_BYTES);
    // Pretty form of this store crosses the cap; compact must be used.
    expect(Buffer.byteLength(JSON.stringify(storeOf(200, "m".repeat(5000)), null, 2) + "\n")).toBeGreaterThan(EVAL_STATUS_MAX_BYTES);
    saveEvalStatusStore(loadEvalStatusStore(p), p);
    expect(statSync(p).size).toBeLessThanOrEqual(EVAL_STATUS_MAX_BYTES);
    expect(Object.keys(loadEvalStatusStore(p).tuned).length).toBe(200);
  });

  test("crossing save refuses by name, existing store byte-identical", () => {
    const p = tempPath();
    saveEvalStatusStore(storeOf(1, "m"), p);
    const before = readFileSync(p, "utf-8");
    expect(() => saveEvalStatusStore(storeOf(300, "m".repeat(5000)), p)).toThrow(/eval status store.*bytes.*cap|refusing/);
    expect(readFileSync(p, "utf-8")).toBe(before);
    expect(Object.keys(loadEvalStatusStore(p).tuned).length).toBe(1);
  });

  test("multibyte counted as UTF-8 bytes, not chars", () => {
    const p = tempPath();
    // ~600k chars (under cap as chars) but ~1.2 MB as UTF-8 bytes.
    const store = storeOf(1, "é".repeat(600_000));
    expect(JSON.stringify(store).length).toBeLessThan(EVAL_STATUS_MAX_BYTES);
    expect(() => saveEvalStatusStore(store, p)).toThrow(/bytes/);
    expect(existsSync(p)).toBe(false);
  });

  test("normal save byte-identical to pretty form", () => {
    const p = tempPath();
    const store = storeOf(2, "model-x");
    saveEvalStatusStore(store, p);
    expect(readFileSync(p, "utf-8")).toBe(JSON.stringify(store, null, 2) + "\n");
    expect(loadEvalStatusStore(p)).toEqual(store);
  });
});
