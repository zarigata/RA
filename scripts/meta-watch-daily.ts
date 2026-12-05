#!/usr/bin/env bun
// meta-watch-daily — the daily cron invocation for the meta watch
// (P5.3). Fetches the configured live ranking sources through the
// meta-watch workflow, measures rank movement against yesterday's
// persisted snapshot, and saves today's snapshot under
// benchmarks/meta-watch/<board>/<date>.json.
//
// Usage:
//   bun scripts/meta-watch-daily.ts [--date YYYY-MM-DD]
//     [--sources workflows/meta-watch.sources.json]
//     [--store benchmarks/meta-watch] [--show-result]
//
// Exit codes (docs/EXIT_CODES.md): 0 every board completed ·
// 1 a board's fetch failed (named in the output; no snapshot saved
// for it) · 2 usage error · 3 sources config invalid.
//
// The drafted META_LOG entry / no-change note is printed with
// --show-result; landing it in docs/META_LOG.md stays a same-day
// operator step (the META_LOG contract — the loop never lands
// entries unattended, P6.5).

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MetaWatchConfigError,
  formatDailyReport,
  loadSourcesConfig,
  runDailyMetaWatch,
} from "../ra/src/meta-watch/daily.ts";
import { defaultRunsDir } from "../ra/src/workflows/index.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usageFail(detail: string): never {
  console.error(`meta-watch-daily: ${detail}`);
  console.error("Usage: bun scripts/meta-watch-daily.ts [--date YYYY-MM-DD] [--sources PATH] [--store DIR] [--show-result]");
  process.exit(2);
}

const args = process.argv.slice(2);
let date = new Date().toISOString().slice(0, 10);
let sourcesPath = join(repoRoot, "workflows", "meta-watch.sources.json");
let storeDir = join(repoRoot, "benchmarks", "meta-watch");
let showResult = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--date") {
    const value = args[++i];
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) usageFail("--date: expected YYYY-MM-DD");
    date = value;
  } else if (arg === "--sources") {
    const value = args[++i];
    if (!value) usageFail("--sources: expected a path");
    sourcesPath = resolve(value);
  } else if (arg === "--store") {
    const value = args[++i];
    if (!value) usageFail("--store: expected a directory");
    storeDir = resolve(value);
  } else if (arg === "--show-result") {
    showResult = true;
  } else {
    usageFail(`unknown argument '${arg}'`);
  }
}

try {
  const config = loadSourcesConfig(sourcesPath);
  const results = await runDailyMetaWatch({
    config,
    date,
    storeDir,
    runsDir: defaultRunsDir(),
    cwd: repoRoot,
  });
  console.log(formatDailyReport(results));
  if (showResult) {
    for (const r of results) {
      if (r.result) console.log(`\n--- ${r.board} drafted result (operator lands in docs/META_LOG.md) ---\n${r.result}`);
    }
  }
  process.exit(results.every((r) => r.status === "completed") ? 0 : 1);
} catch (err) {
  if (err instanceof MetaWatchConfigError) {
    console.error(err.message);
    process.exit(3);
  }
  throw err;
}
