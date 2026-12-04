// tests/startup-perf.test.ts — P4.5 startup-speed budget. Median of
// 10 cold spawns per command (method in ra/scripts/startup-perf.ts).
// Hard fail above 3x budget (CI-noise tolerant); over-budget medians
// print a warning line instead of failing.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { measureStartup, STARTUP_BUDGETS } from "../scripts/startup-perf.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("startup-speed budget", () => {
  test("help/status/harness medians stay within 3x budget", () => {
    const results = measureStartup(CLI);
    for (const r of results) {
      const label = `ra ${r.argv.join(" ")}`;
      if (r.medianMs > r.budgetMs) {
        console.warn(`startup WARNING: ${label} median ${r.medianMs.toFixed(0)}ms over budget ${r.budgetMs}ms (min ${r.minMs.toFixed(0)}, max ${r.maxMs.toFixed(0)})`);
      }
      expect(r.exitCode).toBe(0);
      expect(r.medianMs).toBeLessThan(r.budgetMs * 3);
    }
    expect(results.length).toBe(STARTUP_BUDGETS.length);
  }, 120_000);
});
