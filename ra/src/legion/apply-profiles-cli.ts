// Apply drafted profile entries to matrix.ts (Legion pilot tool worker).
// argv: <matrixPath> <testPath> <draftsDir>. Reads group-*.ts drafts,
// inserts entries whose ids are not already present, updates the test
// count pins to the new total, prints "inserted:id1,id2" + totals.
//
// W1-m residual (2026-12-20): matrix/drafts/test were read whole-file
// unbounded (fifo blocked, huge file OOM'd) and the test file was read
// AFTER the matrix write, so a bad test read left a partial apply.
// Now stat-first caps (PROVISIONAL), refuse BY NAME with no writes,
// and every input is read before any file is written.
//
// W1-m hostile re-read (2026-12-26): argv/file inputs carry no hostile
// getters, but draft CONTENT was trusted past the byte caps — a
// duplicate id inside one batch inserted repeatedly (pins then count
// duplicates), >256 entries / an oversize entry died as an uncaught
// stack dump, and updateCountPins ran AFTER the matrix write, so its
// throw (e.g. total >100k) left a partial apply. Now batch ids are
// deduped and BOTH outputs are fully computed (refuse by name, nothing
// written) before either file is written.

import { existsSync, writeFileSync } from "node:fs";
import { readDirNamesOrRefuse } from "../server/bounded-dir.ts";
import { join } from "node:path";
import { insertMatrixEntries, updateCountPins, MATRIX_SOURCE_MAX_BYTES, DRAFT_MAX_BYTES, MATRIX_TEST_MAX_BYTES, DRAFTS_DIR_SCAN_MAX, DraftsDirTooLargeError } from "./pilot.ts";
import { readTextFileBounded } from "../server/bounded-json.ts";


function readOrRefuse(path: string, cap: number, label: string): string {
  const r = readTextFileBounded(path, cap);
  if (!r.ok) {
    console.error(`apply-profiles: ${label} ${path}: ${r.reason === "too_large" ? `too large (${r.size} bytes, cap ${cap})` : r.reason === "missing" ? "missing" : "not a readable file"} — refusing, nothing written`);
    process.exit(1);
  }
  return r.text;
}

const [matrixPath, testPath, draftsDir] = process.argv.slice(2);
if (!matrixPath || !testPath || !draftsDir) {
  console.error("usage: apply-profiles-cli <matrixPath> <testPath> <draftsDir>");
  process.exit(2);
}

let source = readOrRefuse(matrixPath, MATRIX_SOURCE_MAX_BYTES, "matrix");
if (insertMatrixEntries(source, []) === null) {
  console.error("matrix insertion marker not found");
  process.exit(1);
}

let draftNames: string[] = [];
if (existsSync(draftsDir)) {
  try {
    draftNames = readDirNamesOrRefuse(draftsDir, DRAFTS_DIR_SCAN_MAX, () => new DraftsDirTooLargeError(draftsDir, DRAFTS_DIR_SCAN_MAX));
  } catch (e) {
    console.error(`apply-profiles: ${e instanceof Error ? e.message : String(e)} — refusing, nothing written`);
    process.exit(1);
  }
}
const drafts = draftNames
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => readOrRefuse(join(draftsDir, f), DRAFT_MAX_BYTES, "draft").trim())
      .filter(Boolean);
// Read the test file before any write (partial-apply hazard above).
const testSource = readOrRefuse(testPath, MATRIX_TEST_MAX_BYTES, "test");

const inserted: string[] = [];
const entries: string[] = [];
const seen = new Set<string>();
for (const draft of drafts) {
  for (const block of draft.split(/\n(?=  profile\()/)) {
    const id = block.match(/profile\("([a-z0-9.-]+)"/)?.[1];
    if (!id || seen.has(id) || source.includes(`profile("${id}"`)) continue;
    seen.add(id);
    entries.push(block.trimEnd());
    inserted.push(id);
  }
}

// Compute both outputs before writing either (partial-apply hazard).
let total: number;
let newTestSource: string;
try {
  if (entries.length) source = insertMatrixEntries(source, entries)!;
  total = (source.match(/profile\("/g) ?? []).length;
  newTestSource = updateCountPins(testSource, total);
} catch (e) {
  console.error(`apply-profiles: ${e instanceof Error ? e.message : String(e)} — refusing, nothing written`);
  process.exit(1);
}

if (entries.length) writeFileSync(matrixPath, source);
writeFileSync(testPath, newTestSource);

console.log(`inserted:${inserted.join(",")}`);
console.log(`total profiles: ${total}`);
