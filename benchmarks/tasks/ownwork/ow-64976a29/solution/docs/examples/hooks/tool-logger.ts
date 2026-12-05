// Example hook: append every tool call to a JSONL audit file (P4.8).
// Wire as a PostToolUse observer (see docs/HOOKS.md):
//   { "name": "tool-logger", "event": "PostToolUse",
//     "command": ["bun", "docs/examples/hooks/tool-logger.ts"] }
// Writes <cwd>/.ra/tool-use.jsonl — metadata only (tool name, status,
// session); the payload RA sends is already secret-redacted.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const input = JSON.parse(await new Response(Bun.stdin.stream()).text());
const cwd: string = input.cwd ?? process.cwd();
const file = join(cwd, ".ra", "tool-use.jsonl");
mkdirSync(dirname(file), { recursive: true });
appendFileSync(
  file,
  `${JSON.stringify({
    at: input.timestamp,
    sessionId: input.sessionId,
    tool: input.tool?.name,
    status: input.result?.status,
    agent: input.agent?.role,
    model: input.agent?.model,
  })}\n`,
);
