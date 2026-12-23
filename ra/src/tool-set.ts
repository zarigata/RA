// Tool-set preset policy (P11.3 Lens-audit delta): which tool verbs a
// run is offered at all — generic typed set vs minimal
// read/search/edit/execute/test vs bash-only (mini-swe-agent's single
// bash tool). Enforced live as a runTaskAgent opt-in.
//
// How tools are actually restricted live (measured 2026-12-17,
// agent.ts + permission.ts): there are NO native tool definitions
// sent to the provider — the loop sends messages only and tools ride
// the text-dialect hint (buildToolHint) in the system prompt.
// Enforcement is the capabilities set: resolveCapabilities builds it
// from the whitelist (agent frontmatter `tools:` intersected with
// --allowedTools), role/config permission denies, the parent run's
// capabilities, and read-only exclusions; the hint advertises only
// capability verbs (further narrowed by the P6.4 role subset), MCP
// runtime loads only when `mcp` is a capability, and execToolBlock
// refuses any verb outside the capabilities (assertTool) or outside
// the role subset (subsetRefusal) before dispatch. So a preset is
// enforced by INTERSECTING its verb list into the whitelist fed to
// resolveCapabilities — hint, MCP gating, and execution refusal all
// follow from that one set, and the preset can only narrow: role
// denies, config denies, parent capabilities, read-only mode, and
// bash permission/sandbox rules all still apply on top (a read-only
// role + bash-only gains no write power beyond existing rules).
//
// Verb lists are single-sourced from harness/arms.ts (the arm /
// ablation presets); this module only names and validates them.
// Note the generic preset is the bench generic set: opting into it
// narrows a normal run (no task/mcp/web/skill/todo/question verbs).
// `done` rides along in every preset as the completion verb.
//
// Arms (opt-in only; unset = current behaviour byte-identical):
// - "generic": GENERIC_ARM_TOOLS intersected with the run's tools.
// - "minimal": MINIMAL_ARM_TOOLS intersected.
// - "bash-only": BASH_ONLY_ARM_TOOLS intersected — bash is the one
//   work tool; a model emitting READ/EDIT/etc. is refused, not run.

import {
  BASH_ONLY_ARM_TOOLS,
  GENERIC_ARM_TOOLS,
  MINIMAL_ARM_TOOLS,
} from "./harness/arms.ts";

/** Tool-set presets a run can enforce (P11.3). */
export type ToolSetPreset = "generic" | "minimal" | "bash-only";
// W1-m: frozen registries — pushed poison must never mint a preset
// or widen a preset's verb list.
export const TOOL_SET_PRESETS: readonly ToolSetPreset[] = Object.freeze(["generic", "minimal", "bash-only"]);

/** Preset verb lists — the arms.ts constants themselves, never copies. */
export const TOOL_SET_VERBS: Readonly<Record<ToolSetPreset, readonly string[]>> = Object.freeze({
  generic: GENERIC_ARM_TOOLS,
  minimal: MINIMAL_ARM_TOOLS,
  "bash-only": BASH_ONLY_ARM_TOOLS,
});

/**
 * Validate an opt-in tool-set preset by name. Unset stays unset
 * (undefined = not opted in, current behaviour, run record
 * unchanged); a present-but-unknown value is REFUSED (throws, naming
 * the value) — never silently coerced to a valid preset, which
 * would mislabel the run record.
 */
export function resolveToolSet(value: unknown): ToolSetPreset | undefined {
  if (value === undefined) return undefined;
  if (value === "generic" || value === "minimal" || value === "bash-only") return value;
  let shown: string;
  try { shown = JSON.stringify(String(value)).slice(0, 80); } catch { shown = `(${typeof value})`; }
  throw new Error(
    `Invalid toolSet: ${shown} (expected "generic" | "minimal" | "bash-only")`,
  );
}

/**
 * Pure: intersect a run's tool whitelist with a preset. No preset =
 * the whitelist unchanged (identity, including undefined = no
 * whitelist). With a preset the result is the preset verbs that the
 * whitelist also allows (case-insensitive; no whitelist = the whole
 * preset, still subject to resolveCapabilities' role/config/parent/
 * read-only narrowing). Never widens: every result verb is in both
 * the preset and (when present) the whitelist.
 */
export function intersectToolSet(
  whitelist: readonly string[] | undefined,
  preset: ToolSetPreset | undefined,
): string[] | undefined {
  // W1-m: present-but-unreadable whitelist/preset narrows to empty
  // (deny-all) — a string whitelist must never char-split, a bogus
  // preset must never fall back to the un-narrowed whitelist.
  if (preset === undefined) {
    if (whitelist === undefined) return undefined;
    return Array.isArray(whitelist) ? whitelist.filter((t) => typeof t === "string") : [];
  }
  if (preset !== "generic" && preset !== "minimal" && preset !== "bash-only") return [];
  const verbs = TOOL_SET_VERBS[preset];
  if (whitelist === undefined) return [...verbs];
  if (!Array.isArray(whitelist)) return [];
  const allowed = new Set(
    whitelist.filter((t) => typeof t === "string").map((t) => t.toLowerCase()),
  );
  return verbs.filter((v) => allowed.has(v));
}
