// Hook config validation (P4.8). Errors are named (hooks[i].field:
// problem) and config-class (exit 3) — a hook the user declared wrong
// must fail loudly at load, never silently not-fire. Shared by
// `ra config validate`, `ra hooks validate`, pack validation, and the
// runtime builder, so the four can never disagree.

import {
  BLOCKABLE_EVENTS,
  HOOK_EVENTS,
  HOOK_TIMEOUT_DEFAULT_MS,
  HOOK_TIMEOUT_MAX_MS,
  TOOL_MATCHER_EVENTS,
  defaultBlocking,
  type HookDef,
  type HookEventName,
  type HookMode,
} from "./types.ts";
import { globMatch } from "../glob-match.ts";

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Tool-name glob → RegExp. `*` wildcard, `|` alternation, anchored, case-insensitive. */
export function matcherToRegExp(matcher: string): RegExp {
  // W1-m: unreadable matcher matches everything — a gate whose
  // matcher cannot be read must fire, never silently skip.
  if (typeof matcher !== "string") return /^.*$/s;
  const alts = matcher.split("|").map((part) => {
    const escaped = part.trim().replace(/[.+?^${}()[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return `(?:${escaped})`;
  });
  return new RegExp(`^(?:${alts.join("|")})$`, "i");
}

/** Does this hook's matcher accept the tool name? No matcher = every tool. */
export function matcherMatches(matcher: string | undefined, toolName: string): boolean {
  if (!matcher) return true;
  // W1-m: unreadable matcher/tool name fires the gate (see above).
  if (typeof matcher !== "string" || typeof toolName !== "string") return true;
  // Linear glob per alternative (W1-m: many-star matchers backtracked
  // exponentially as RegExp); case-insensitive like the old `i` flag.
  const target = toolName.toLowerCase();
  return matcher.split("|").some((part) => globMatch(part.trim().toLowerCase(), target));
}

/**
 * Validate a raw `hooks` value (ra.json key or pack field).
 * `path` prefixes error names ("hooks" for ra.json, "pack.hooks" for packs).
 */
export function validateHooksConfig(
  raw: unknown,
  opts: { path?: string; source?: string } = {},
): { hooks: HookDef[]; errors: string[] } {
  // W1-m: hostile opts/entry shapes are named errors, never raw throws.
  const safeOpts = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  const path = typeof safeOpts.path === "string" && safeOpts.path ? safeOpts.path : "hooks";
  const source = typeof safeOpts.source === "string" && safeOpts.source ? safeOpts.source : "ra.json";
  const errors: string[] = [];
  if (raw === undefined) return { hooks: [], errors };
  if (!Array.isArray(raw)) {
    return { hooks: [], errors: [`${path}: must be an array of hook objects`] };
  }
  const hooks: HookDef[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    try { validateEntry(entry, at); } catch {
      errors.push(`${at}: unreadable hook entry (throwing getter or hostile shape)`);
    }
  });
  return { hooks, errors };

  function validateEntry(entry: unknown, at: string): void {
    if (entry == null || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`${at}: must be an object { name, event, command, matcher?, timeoutMs?, blocking?, mode? }`);
      return;
    }
    const h = entry as Record<string, unknown>;
    const name = typeof h.name === "string" ? h.name : "";
    if (!NAME_RE.test(name)) errors.push(`${at}.name: '${name}' must match ${NAME_RE}`);
    else if (seen.has(name)) errors.push(`${at}.name: duplicate hook name '${name}'`);
    seen.add(name);

    const event = typeof h.event === "string" ? h.event : "";
    const knownEvent = (HOOK_EVENTS as readonly string[]).includes(event);
    if (!knownEvent) {
      errors.push(`${at}.event: '${event}' is not a hook event (known: ${HOOK_EVENTS.join(", ")})`);
    }
    const ev = event as HookEventName;

    let matcher: string | undefined;
    if (h.matcher !== undefined) {
      if (typeof h.matcher !== "string" || !h.matcher.trim()) {
        errors.push(`${at}.matcher: must be a non-empty tool-name glob`);
      } else if (knownEvent && !TOOL_MATCHER_EVENTS.has(ev)) {
        errors.push(`${at}.matcher: matchers apply to tool events only (${[...TOOL_MATCHER_EVENTS].join(", ")}); ${ev} has no tool name`);
      } else {
        matcher = h.matcher;
        try {
          matcherToRegExp(matcher);
        } catch {
          errors.push(`${at}.matcher: '${matcher}' is not a valid glob`);
        }
      }
    }

    const command = Array.isArray(h.command) ? (h.command as unknown[]) : [];
    if (!command.length || !command.every((c) => typeof c === "string" && c.length)) {
      errors.push(`${at}.command: must be a non-empty argv array of strings (no shell strings)`);
      return;
    }
    const argv = command as string[];

    let timeoutMs = HOOK_TIMEOUT_DEFAULT_MS;
    if (h.timeoutMs !== undefined) {
      if (typeof h.timeoutMs !== "number" || !Number.isFinite(h.timeoutMs) || h.timeoutMs <= 0 || h.timeoutMs > HOOK_TIMEOUT_MAX_MS) {
        errors.push(`${at}.timeoutMs: must be a number in (0, ${HOOK_TIMEOUT_MAX_MS}]`);
      } else {
        timeoutMs = Math.floor(h.timeoutMs);
      }
    }

    let blocking = knownEvent ? defaultBlocking(ev) : false;
    if (h.blocking !== undefined) {
      if (typeof h.blocking !== "boolean") {
        errors.push(`${at}.blocking: must be a boolean`);
      } else if (h.blocking && knownEvent && !BLOCKABLE_EVENTS.has(ev)) {
        errors.push(`${at}.blocking: ${ev} fires after the fact and cannot block (blocking events: ${[...BLOCKABLE_EVENTS].join(", ")})`);
      } else {
        blocking = h.blocking;
      }
    }

    let mode: HookMode = "enforce";
    if (h.mode !== undefined) {
      if (h.mode !== "enforce" && h.mode !== "shadow") {
        errors.push(`${at}.mode: must be "enforce" or "shadow" (shadow records would-block verdicts without blocking)`);
      } else if (h.mode === "shadow" && knownEvent && !BLOCKABLE_EVENTS.has(ev)) {
        errors.push(`${at}.mode: shadow needs a blockable event — ${ev} fires after the fact, so there is no verdict to shadow (blocking events: ${[...BLOCKABLE_EVENTS].join(", ")})`);
      } else if (h.mode === "shadow" && h.blocking === false) {
        errors.push(`${at}.mode: shadow computes a blocking verdict, so it cannot combine with blocking: false — drop one`);
      } else {
        mode = h.mode;
        // Shadow verdicts are computed exactly as a blocking hook's,
        // even on events whose default is observer (SessionStart,
        // PreCompact): the ramp must preview the real gate.
        if (mode === "shadow") blocking = true;
      }
    }

    if (knownEvent && NAME_RE.test(name)) {
      hooks.push({ name, event: ev, matcher, command: argv, timeoutMs, blocking, mode, source });
    }
  }
}
