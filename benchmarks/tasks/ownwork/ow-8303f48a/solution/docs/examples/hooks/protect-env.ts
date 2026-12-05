// Example hook: block writes to .env files (P4.8).
// Wire as a blocking PreEdit hook (see docs/HOOKS.md):
//   { "name": "protect-env", "event": "PreEdit", "matcher": "write|edit|multiedit",
//     "command": ["bun", "docs/examples/hooks/protect-env.ts"] }
// Exit 2 blocks the edit; stderr is the reason the model sees.
const input = JSON.parse(await new Response(Bun.stdin.stream()).text());
const path: string = input.edit?.path ?? "";
if (/(^|\/)\.env(\.|$)/.test(path) || /(^|\/)\.env$/.test(path)) {
  console.error(`writes to ${path} are blocked by policy (edit secrets by hand)`);
  process.exit(2);
}
