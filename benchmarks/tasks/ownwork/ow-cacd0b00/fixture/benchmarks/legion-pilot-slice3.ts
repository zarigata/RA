// P4.3 slice 3 through the Legion pilot machinery (P4.11 pattern):
// single-agent baseline, then the Legion, same task (matrix 75 →
// 100), recorded LLM lanes (no live endpoint token yet — the
// feverdream live wave re-runs this with live lanes). Reuses
// runPilot from ra/src/legion/pilot.ts unchanged; the slice-3
// candidate set lives in benchmarks/slice3-candidates.ts.
//
//   bun benchmarks/legion-pilot-slice3.ts [--json]
//
// Writes benchmarks/legion-pilot-slice3-2026-12-04.json. The Legion
// run's insertion is the one that stays in the tree.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { revertPilotFiles, runPilot } from "../ra/src/legion/pilot.ts";
import { CANDIDATES_76_100 } from "./slice3-candidates.ts";

const cwd = process.cwd();
const asJson = process.argv.includes("--json");
const emitTree = async (event: Record<string, unknown>) => {
  try {
    await fetch("http://127.0.0.1:8080/api/tree/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
  } catch {
    /* no daemon listening: the pilot still runs */
  }
};

console.log("Legion pilot slice 3: single-agent baseline on P4.3 slice 3 (75 → 100)…");
const baseline = await runPilot("baseline", { cwd, candidates: CANDIDATES_76_100, emitTree });
await revertPilotFiles(cwd);
console.log("Legion pilot slice 3: Legion run on the same task…");
const legion = await runPilot("legion", { cwd, candidates: CANDIDATES_76_100, emitTree });

const summary = {
  task: "P4.3 slice 3: harness matrix 75 → 100",
  llmLanes:
    "recorded (no live endpoint token yet; tokens = chars/4 over real prompts; latency model stated in RESULTS.md; feverdream live wave re-runs live)",
  baseline: { totals: baseline.report.totals, inserted: baseline.inserted.length, smoke: baseline.smokeLine },
  legion: { totals: legion.report.totals, inserted: legion.inserted.length, smoke: legion.smokeLine },
};
writeFileSync(
  join(cwd, "benchmarks", "legion-pilot-slice3-2026-12-04.json"),
  JSON.stringify({ summary, baseline: baseline.report, legion: legion.report }, null, 2),
);
console.log(
  asJson
    ? JSON.stringify(summary, null, 2)
    : `baseline: ${baseline.report.totals.wallMs}ms · ${baseline.report.totals.tokensIn}+${baseline.report.totals.tokensOut} tok · $${baseline.report.totals.costUsd.toFixed(4)} · inserted ${baseline.inserted.length}\nlegion:   ${legion.report.totals.wallMs}ms · ${legion.report.totals.tokensIn}+${legion.report.totals.tokensOut} tok · $${legion.report.totals.costUsd.toFixed(4)} · inserted ${legion.inserted.length} · cache hits ${legion.report.totals.cacheHits}\nfull report: benchmarks/legion-pilot-slice3-2026-12-04.json`,
);
process.exit(legion.inserted.length ? 0 : 1);
