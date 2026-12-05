// Startup-speed budget (P4.5): cold-start wall-clock for the commands
// scripts and shells hit most. Method: spawn `bun src/cli.ts <argv>`
// 10 times, take the median (warm page cache; first-run JIT noise is
// why the median, not the min). Budgets carry ~2-3x headroom over the
// 2026-12-04 measurements on the dev VM (help/status/harness medians
// 66-68ms); a median above budget prints a warning, above 3x budget
// fails. Run: bun ra/scripts/startup-perf.ts

import { spawnSync } from "node:child_process";
import { join } from "node:path";

export const STARTUP_BUDGETS: Array<{ argv: string[]; budgetMs: number }> = [
  { argv: ["--help"], budgetMs: 150 },
  { argv: ["status", "--json"], budgetMs: 200 },
  { argv: ["harness", "list"], budgetMs: 200 },
];

export const STARTUP_RUNS = 10;

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

export interface StartupMeasurement {
  argv: string[];
  budgetMs: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
  exitCode: number;
}

export function measureStartup(
  cliPath: string,
  runs = STARTUP_RUNS,
  budgets = STARTUP_BUDGETS,
): StartupMeasurement[] {
  return budgets.map(({ argv, budgetMs }) => {
    const times: number[] = [];
    let exitCode = -1;
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const r = spawnSync(process.execPath, [cliPath, ...argv], { encoding: "utf-8", timeout: 60_000 });
      times.push(performance.now() - t0);
      exitCode = r.status ?? -1;
    }
    return { argv, budgetMs, medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), exitCode };
  });
}

if (import.meta.main) {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const results = measureStartup(cli);
  let failed = false;
  for (const r of results) {
    const label = `ra ${r.argv.join(" ")}`;
    const line = `${label}: median ${r.medianMs.toFixed(0)}ms (min ${r.minMs.toFixed(0)}, max ${r.maxMs.toFixed(0)}, budget ${r.budgetMs}ms, exit ${r.exitCode})`;
    if (r.medianMs > r.budgetMs * 3) {
      console.log(`${line} — FAIL (>3x budget)`);
      failed = true;
    } else if (r.medianMs > r.budgetMs) {
      console.log(`${line} — WARNING (over budget)`);
    } else {
      console.log(`${line} — ok`);
    }
  }
  process.exit(failed ? 1 : 0);
}
