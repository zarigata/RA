import { describe, expect, test } from "bun:test";
import {
  capLastRunField, capLastRunList, formatIntentLine, formatLaneLine,
  formatLastRun, formatPreferLine, formatRaFiles, formatRaSummary,
  formatRaTimings, formatResultLine, formatShow, formatTimings,
  isLastRunShape, normalizeLastRun, type LastRun,
} from "../../anubis/src/last-run.ts";
import { formatHistory, loadHistory } from "../../anubis/src/history.ts";

// W1-m residual (2026-12-23): last-run/history delegate cores read
// fields directly — throwing getters/proxy arrays crashed every
// formatter, isLastRunShape, normalizeLastRun (proven live); cap
// maxima NaN/negative/Infinity unbounded or "[+NaN more]";
// loadHistory(-1) returned nearly all runs. Offline, no models.

const base = (): Record<string, unknown> => ({
  task: "t", stages: ["a"], models: ["m"], filesWritten: ["/x"],
  hosts: ["local"], intent: "i", cwd: "/c", ms: 1000, at: 1_700_000_000_000,
  status: "completed",
  timings: [{ stage: "thoth", model: "m", host: "local", ms: 5 }],
});
const evil = (k: string) => {
  const o = base();
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o as unknown as LastRun;
};
const KEYS = ["at", "task", "stages", "models", "filesWritten", "hosts", "intent", "cwd", "ms", "status", "timings"];

describe("last-run/history core bounds", () => {
  test("throwing getters never crash any formatter", () => {
    for (const k of KEYS) {
      const r = evil(k);
      for (const f of [formatLastRun, formatRaSummary, formatRaTimings, formatRaFiles, formatIntentLine, formatPreferLine])
        expect(typeof f(r)).toBe("string");
      expect(typeof formatResultLine(r)).toBe("string");
      expect(typeof formatLaneLine(r)).toBe("string");
      expect(typeof formatShow(r)).toBe("string");
      expect(typeof formatHistory([r])).toBe("string");
      expect(isLastRunShape(r)).toBe(!["at","task","stages","models","filesWritten"].includes(k));
      expect(() => normalizeLastRun(r)).not.toThrow();
    }
  });
  test("proxy arrays and timing-entry getters degrade to absent", () => {
    const proxy = new Proxy([], { get() { throw new Error("proxy"); } });
    const r = { ...base(), stages: proxy, timings: proxy } as unknown as LastRun;
    expect(formatLastRun(r)).toContain("stages: \n");
    expect(formatHistory(proxy as unknown as LastRun[])).toContain("No ");
    const entry = { stage: "a", model: "m", host: "h", get ms(): number { throw new Error("ms"); } };
    expect(formatTimings([entry] as never)).toContain("=0.0s");
  });
  test("cap maxima sanitized: NaN/negative/Infinity fall back to defaults", () => {
    expect(capLastRunField("x".repeat(10), NaN)).toBe("x".repeat(10));
    expect(capLastRunField("abcdef", -1)).toBe("abcdef");
    expect(capLastRunField("x".repeat(100_000), Infinity).length).toBeLessThan(600);
    expect(capLastRunList(["a", "b"], ",", NaN)).toBe("a,b");
    expect(capLastRunList(["a", "b", "c"], ",", -1)).toBe("a,b,c");
    expect(capLastRunList(["a", "b"], null as never)).toBe("a,b");
  });
  test("exact omission totals beyond the 4096 scan cap", () => {
    const r = { ...base(), stages: Array(5000).fill("s") } as unknown as LastRun;
    expect(formatLastRun(r)).toContain("[+4900 more omitted");
    const many = Array.from({ length: 150 }, () => base()) as unknown as LastRun[];
    expect(formatHistory(many)).toContain("[+50 more runs omitted");
  });
  test("loadHistory limit sanitized", () => {
    expect(loadHistory(-1)).toEqual([]);
    expect(loadHistory(0)).toEqual([]);
    expect(loadHistory(NaN).length).toBeLessThanOrEqual(10);
    expect(loadHistory("2" as never).length).toBeLessThanOrEqual(10);
  });
  test("normalize drops non-string optional fields, keeps shape fields", () => {
    const r = { ...base(), intent: 42, cwd: null, status: {}, error: [] } as unknown as LastRun;
    const n = normalizeLastRun(r);
    expect(n.intent).toBeUndefined();
    expect(n.cwd).toBeUndefined();
    expect(n.task).toBe("t");
    expect(normalizeLastRun(evil("timings")).task).toBe("t");
  });
  test("normal render unchanged", () => {
    const out = formatLastRun(base() as unknown as LastRun);
    expect(out).toContain("task: t");
    expect(out).toContain("stages: a");
    expect(out).toContain("intent: i");
    expect(formatResultLine(base() as unknown as LastRun)).toContain("status=completed");
    expect(isLastRunShape(base())).toBe(true);
  });
});
