// Catalog-economy recorded proof (ROADMAP 516 partial 3).
//
// Deterministic fixture catalogs rendered through current code vs
// legacy counterfactuals. Recorded evidence only: no model is run,
// no task success is claimed, token counts are chars/4 estimates.
//
//   bun benchmarks/catalog-economy-proof.ts [--json]

import { buildToolHint } from "../ra/src/agent.ts";
import { formatEconomyReport, measureCatalogEconomy } from "../ra/src/catalog-economy.ts";

// Native verb hint with every built-in verb but no TASK/agent
// catalog and no MCP — the bounded grammar block measured alone.
const nativeHint = buildToolHint([
  "write", "edit", "multiedit", "read", "output", "outline", "diagnose",
  "glob", "grep", "bash", "bash_bg", "bash_poll", "question", "lspdefs",
  "lsprefs", "webfetch", "websearch", "skill", "repomap", "test", "todo",
  "done",
]);

const report = measureCatalogEconomy(nativeHint);
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatEconomyReport(report));
}
