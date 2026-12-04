// Example hook: run the scoped test for an edited file (P4.8).
// Wire as a PostToolUse observer (see docs/HOOKS.md):
//   { "name": "post-edit-tests", "event": "PostToolUse", "matcher": "write|edit|multiedit",
//     "command": ["bun", "docs/examples/hooks/post-edit-tests.ts"], "timeoutMs": 60000 }
// PostToolUse cannot undo the edit — it annotates the tool result so
// the model sees the scoped verdict in the same turn.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

const input = JSON.parse(await new Response(Bun.stdin.stream()).text());
const edited: string = input.edit?.path ?? "";
const cwd: string = input.cwd ?? process.cwd();
const base = basename(edited).replace(/\.(ts|tsx|js|jsx)$/, "");
const candidates = [
  join(cwd, "tests", `${base}.test.ts`),
  join(cwd, "test", `${base}.test.ts`),
  join(cwd, `${base}.test.ts`),
];
const testFile = candidates.find((c) => existsSync(c));
if (!testFile) {
  console.log(JSON.stringify({ annotation: `no scoped test found for ${edited}` }));
  process.exit(0);
}
const proc = Bun.spawn(["bun", "test", testFile], { cwd, stdout: "pipe", stderr: "pipe" });
const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
const code = await proc.exited;
const tail = `${out}\n${err}`.trim().split("\n").slice(-3).join(" · ");
console.log(
  JSON.stringify({
    annotation: code === 0 ? `scoped tests PASS (${base}.test.ts)` : `scoped tests FAIL (${base}.test.ts): ${tail.slice(0, 300)}`,
  }),
);
