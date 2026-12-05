// Apply drafted profile entries to matrix.ts (Legion pilot tool worker).
// argv: <matrixPath> <testPath> <draftsDir>. Reads group-*.ts drafts,
// inserts entries whose ids are not already present, updates the test
// count pins to the new total, prints "inserted:id1,id2" + totals.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateCountPins } from "./pilot.ts";

const [matrixPath, testPath, draftsDir] = process.argv.slice(2);
if (!matrixPath || !testPath || !draftsDir) {
  console.error("usage: apply-profiles-cli <matrixPath> <testPath> <draftsDir>");
  process.exit(2);
}

let source = readFileSync(matrixPath, "utf-8");
const marker = "  }),\n];\n\n/** Bare model id";
if (!source.includes(marker)) {
  console.error("matrix insertion marker not found");
  process.exit(1);
}

const drafts = existsSync(draftsDir)
  ? readdirSync(draftsDir)
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => readFileSync(join(draftsDir, f), "utf-8").trim())
      .filter(Boolean)
  : [];

const inserted: string[] = [];
const entries: string[] = [];
for (const draft of drafts) {
  for (const block of draft.split(/\n(?=  profile\()/)) {
    const id = block.match(/profile\("([a-z0-9.-]+)"/)?.[1];
    if (!id || source.includes(`profile("${id}"`)) continue;
    entries.push(block.trimEnd());
    inserted.push(id);
  }
}

if (entries.length) {
  source = source.replace(marker, `  }),\n${entries.join("\n")}\n];\n\n/** Bare model id`);
  writeFileSync(matrixPath, source);
}

const total = (source.match(/profile\("/g) ?? []).length;
const testSource = readFileSync(testPath, "utf-8");
writeFileSync(testPath, updateCountPins(testSource, total));

console.log(`inserted:${inserted.join(",")}`);
console.log(`total profiles: ${total}`);
