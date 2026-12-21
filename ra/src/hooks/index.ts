// Lifecycle hooks (P4.8) — public surface. See docs/HOOKS.md.
export * from "./types.ts";
export { matcherMatches, matcherToRegExp, validateHooksConfig } from "./config.ts";
export { HOOK_ENV_SECRET_RE, runHook, scrubHookEnv, type HookRunResult } from "./runner.ts";
export {
  HookRuntime,
  buildHookRuntime,
  daemonHookTreeEmitter,
  newHookSessionId,
  summarize,
  summarizeToolArgs,
  type HookRuntimeOptions,
  type HookTreeEmitter,
  type HookTreeEvent,
} from "./runtime.ts";
