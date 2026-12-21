// src/aggregator.ts — moa output aggregation (pure, testable)

export interface RoleResult {
  role: string;
  model: string;
  output: string;
}

export interface MoaConfig {
  roles: string[];
  parallel: boolean;
}

export const DEFAULT_MOA_CONFIG: MoaConfig = {
  roles: ["thoth", "ptah", "maat", "sekhmet"],
  parallel: true,
};

/** Per-role output cap in the synthesis prompt (W1-m residual,
 *  PROVISIONAL): role outputs are model-supplied (upstream provider
 *  chat cap 16 MiB each) and were embedded whole — 16 roles x 8 Mi
 *  chars built a 134M-char prompt, proven live 2026-12-21. Layered
 *  MoA already digests critics at 3,000/role; synthesis keeps more
 *  substance at 32Ki/role. Truncation is named in-section with the
 *  original length; normal/at-cap outputs are byte-identical. */
export const AGGREGATE_ROLE_OUTPUT_MAX_CHARS = 32_768;
/** Total role-output budget across the synthesis prompt
 *  (PROVISIONAL): roles past the budget keep their header plus a
 *  named omission (never silently dropped — the aggregation rules
 *  require reporting which roles ran). */
export const AGGREGATE_OUTPUTS_MAX_CHARS = 131_072;

export function buildAggregatePrompt(task: string, results: RoleResult[]): string {
  let remaining = AGGREGATE_OUTPUTS_MAX_CHARS;
  const parts = results.map((r) => {
    const header = `## ${r.role} (model: ${r.model})`;
    if (remaining <= 0) {
      return `${header}\n[output omitted: ${r.output.length} chars exceeds the ${AGGREGATE_OUTPUTS_MAX_CHARS}-char aggregate outputs budget]`;
    }
    const cap = Math.min(AGGREGATE_ROLE_OUTPUT_MAX_CHARS, remaining);
    remaining -= Math.min(r.output.length, cap);
    if (r.output.length <= cap) return `${header}\n${r.output}`;
    const why = cap < AGGREGATE_ROLE_OUTPUT_MAX_CHARS
      ? `the ${AGGREGATE_OUTPUTS_MAX_CHARS}-char aggregate outputs budget`
      : `the ${AGGREGATE_ROLE_OUTPUT_MAX_CHARS}-char per-role cap`;
    return `${header}\n${r.output.slice(0, cap)}\n[output truncated: ${r.output.length} chars exceeds ${why}; tail not shown to the aggregator]`;
  }).join("\n\n");
  return `Task: ${task}

The following role agents worked on this task. Aggregate their outputs into one coherent, correct answer.

${parts}

Aggregation rules:
- Resolve conflicts; prefer the most defensible answer.
- Keep the best of each role's contribution.
- Flag anything the roles disagreed on.
- Report which roles ran and which models they used.`;
}

export function parseRoleOverride(arg: string): string[] | null {
  // accepts "@thoth @ptah @maat" trailing tokens
  const matches = arg.match(/@([a-z][a-z0-9-]*)/g);
  if (!matches || matches.length === 0) return null;
  return matches.map((m) => m.slice(1));
}

export function stripRoleOverride(arg: string): string {
  return arg.replace(/@[a-z][a-z0-9-]*/g, "").trim();
}
