// Code Mode recorded-lane proof (ROADMAP 2026-12-07 meta-watch).
//
// Same fixture task two ways: direct tool calls (every call text +
// full note returns to context) vs one CODE script (script text +
// script output only). Inner tool notes are canned/recorded — no
// model is run, no live task success is claimed, token counts are
// chars/4 estimates. The script answer must equal the direct answer
// (zero success regression on this fixture) or the proof fails.
//
//   bun benchmarks/code-mode-proof.ts [--json]

import { formatCodeModeNote, runCodeScript } from "../ra/src/code-mode.ts";

const estTokens = (text: string) => Math.ceil(text.length / 4);
const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
const notes: Record<string, string> = {};
for (const [i, f] of files.entries()) {
  notes[`READ ${f}`] = `// ${f}\n${"export const x = 1; // filler line\n".repeat(60)}TODO marker ${i}\n`;
}
const script = `const texts = await Promise.all(${JSON.stringify(files)}.map((f) => tool("READ " + f)));
return texts.map((t, i) => ${JSON.stringify(files)}[i] + ": " + (t.includes("TODO") ? "has TODO" : "clean")).join("\\n");`;

const result = await runCodeScript({ cwd: process.cwd() }, script,
  async (text) => ({ done: false, note: notes[text] ?? `note:${text}` }));
const directAnswer = files.map((f) => `${f}: ${notes[`READ ${f}`]!.includes("TODO") ? "has TODO" : "clean"}`).join("\n");
const directTokens = files.reduce((sum, f) => sum + estTokens(`READ ${f}`) + estTokens(notes[`READ ${f}`]!), 0);
const scriptTokens = estTokens(script) + estTokens(formatCodeModeNote(result));
const report = {
  lane: "recorded (canned tool notes, no model run)",
  tokenBasis: "chars/4 estimate",
  task: `read ${files.length} files, report which contain TODO`,
  answerMatchesDirect: result.ok && result.output === directAnswer,
  directEstTokens: directTokens,
  scriptEstTokens: scriptTokens,
  fewerByPercent: Math.round((1 - scriptTokens / directTokens) * 100),
  ledger: result.ledger.map((e) => `${e.verb}:${e.status}`),
  sandbox: result.sandbox ?? null,
};
if (!report.answerMatchesDirect) {
  console.error("code-mode proof FAILED: script answer differs from direct answer");
  process.exit(1);
}
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Code Mode recorded-lane proof (${report.lane}; ${report.tokenBasis})`);
  console.log(`task: ${report.task}`);
  console.log(`answer matches direct calls: ${report.answerMatchesDirect}`);
  console.log(`direct: ${report.directEstTokens} est tokens returned to context`);
  console.log(`script: ${report.scriptEstTokens} est tokens returned to context (${report.fewerByPercent}% fewer)`);
  console.log(`ledger: ${report.ledger.join(", ")}; sandbox: ${report.sandbox}`);
}
