# Saved workflow scripts (P4.9)

A workflow is a TypeScript module holding the plan for a multi-agent
run — fan-out, verify, synthesize — saved, named, and re-runnable.
Workflows execute on the Legion scheduler (P4.11): lanes with
backpressure, reserve-before-spawn budgets, scope claims, worktree
isolation for writers, the result cache, and lifecycle hooks (P4.8)
at their seams. Every step posts Board tree events
(workflow → steps → subagents) and each run leaves a deterministic
record under `~/.ra/workflows/runs/`.

## Quick start

```sh
ra workflow list                       # discovered workflows
ra workflow new nightly-audit          # scaffold workflows/nightly-audit.ts
ra workflow validate                   # named structural errors, exit 3
ra workflow run matrix-refresh --dry-run   # resolved plan, nothing executes
ra workflow run pack-inventory --pack mmorpg
ra workflow runs                       # past run records
```

Workflows are discovered in `<project>/workflows/*.ts` and
`~/.ra/workflows/*.ts` (`RA_WORKFLOWS_DIR` overrides both). A module
exports its definition as the default export (or a named `workflow`
export):

```ts
import { defineWorkflow } from "../ra/src/workflows/index.ts";

export default defineWorkflow({
  name: "nightly-audit",
  description: "Inventory the test surface and report drift",
  inputs: {
    scope: { type: "string", default: "server", description: "Directory to audit" },
  },
  budgetTokens: 200_000,
  steps: [
    { kind: "tool", id: "inv", tool: "glob", args: { pattern: "{input.scope}/test_*.py" } },
    {
      kind: "agent", id: "analyse", role: "scout",
      prompt: "Analyse this inventory:\n{inv.summary}",
      budgetTokens: 40_000,
    },
  ],
});
```

## Format

### Inputs

`inputs` declares typed fields (`string | number | boolean | json`)
with optional defaults and descriptions. `--input k=v` values are
coerced by type; unknown keys and missing required fields are usage
errors (exit 2). Steps read inputs as `{input.<field>}` in templates
or `{ ref: "input.<field>" }` in tool args.

### Steps and typed dataflow

Steps reference prior outputs **by name** — there is no string soup.
`{stepId.summary}`, `{stepId.artifacts}`, and `{stepId.status}`
substitute a prior step's compressed return; `inputs: [...]`
declares dependencies a step needs without interpolating them.
Dependencies (from `inputs`, template refs, gate/branch pointers)
form a DAG; the runner executes topological waves. A step whose
dependency failed or was skipped is skipped, transitively — except
through gate routing (below).

| Kind | What it does | Key fields |
|---|---|---|
| `agent` | One LLM subagent; lane picked by matrix role fit (P4.4) | `role`, `prompt`, `model?`, `packetFiles?`, `write?`, `budgetTokens` (required) |
| `tool` | One deterministic tool-worker call (zero tokens) | `tool`, `args?`, `deps?`, `write?` |
| `moa` | Proposals → critics → synthesis as one step | `prompt`, `models?` (1–8), `critics?`, `layers?`, `budgetUsd?`, `budgetTokens` (required) |
| `parallel` | Fan-out: static `steps[]`, or `forEach` over `input.<field>` / `<stepId>.artifacts` | `steps` or `forEach: { over, chunk?, maxItems?, step }` |
| `gate` | Deterministic check: `command`, `test`, `file-exists`, `file-contains`, `step-summary`, `step-status` | `check`, `onFail: "stop" \| { routeTo }` |
| `branch` | Route on a prior output (`status`, `summaryIncludes`, `testStatus`) | `on`, `when`, `then`, `else?` |

Inside a `forEach`, `{item}`, `{item.<field>}`, and `{index}` read
the current item (chunked when `chunk > 1`). Parallel children may
reference siblings; overlapping write scopes serialise through
Legion scope claims, disjoint scopes run concurrently. A `forEach`
child's output is addressable by its template id (the aggregated
fan-out return) and per instance (`<childId>-<index>`).

### Budgets and scopes

Every agent/MoA step declares `budgetTokens`. Validation refuses a
workflow whose minimum viable sum (parallel children per instance,
`forEach` at one instance) exceeds the workflow `budgetTokens`.
At run time the runner pre-checks each wave against the remaining
budget and the Legion lead enforces per-task caps underneath.
`forEach` waves budget the **actual item count** (P5.6): array
sources directly, a glob-pattern string input via the zero-token
glob pre-pass, `<stepId>.artifacts` from the artifact list. An
unresolvable source reserves the `maxItems` cap, runs no instances,
and warns `forEach-count-unknown:<step>` in the run record. A
denial saves the run record, then exits **5** (budget/denial,
`docs/EXIT_CODES.md`).

Write steps (`write: true` on agent/tool steps) must declare
`scopes` (paths) and run in an isolated git worktree. Scope claims
serialise overlapping writers; validation refuses scope-less writes.

### Gates and branches

A gate failure with `onFail: "stop"` (default) ends the run as
failed (exit 1); remaining steps are recorded skipped. With
`{ routeTo: "<stepId>" }` the run recovers: the target (and its
downstream) treats the gate as satisfied, steps that depended on
the gate without the rescue are skipped, and the record annotates
the routing. A branch evaluates its condition on the named step's
output: the chosen target runs, the rejected target is skipped
immediately (its dependencies are satisfied, so the cascade alone
would let it run — the runner removes it from the pending set).

### Tools

Tool steps name a global worker (`grep`, `glob`, `read`, `git`,
`test`, `shell`), a workflow-declared tool (`tools: { name:
{ command: [...] } }`, `{cwd}` substitutes the run root), or a pack
tool when the workflow declares `requiresPack`. Pack-bound
workflows defer pack-tool validation at discovery; the runner
re-validates strictly against the bound pack and refuses a missing
or mismatched pack. `--pack` binds explicitly; a `requiresPack`
workflow auto-binds its pack when the flag is absent.

### Hooks

Lifecycle hooks (P4.8) fire at the workflow seams: `SessionStart`
(blocking — aborts the run as a denial), `SubagentStart` /
`SubagentStop` and `PreToolUse` / `PostToolUse` inside the Legion
lead per subagent, `TaskComplete` at the end, and `Stop` through
the loop guard (a block within the guard denies completion, exit 5;
guard exhaustion annotates). Pack hooks ride after `ra.json` hooks,
as in pack proofs.

## Trust model

Workflow definitions are **the user's own code**, with the same
trust as hooks and `ra.json` plugins: loading a module executes its
top level, and recorded-mode handlers run with the user's
privileges. RA validates structure — refs, cycles, scopes, budgets,
roles, tools — and enforces budgets and claims at run time; it does
not sandbox the definition. Determinism and visibility are RA's
job: named validation errors, a dry-run plan that matches
execution, Board events for every step, and a run record for every
run (checkpointed after each wave, so a crashed run still leaves an
honest partial record).

## Recorded vs live lanes

Without `--live`, LLM steps run on the recorded lane: deterministic
handlers (the workflow's `recordedHandlers`, keyed by step id, or
`moa:<stepId>` / `moa:<stepId>:synthesis` for MoA steps) do real
file work from the actual prompts, with tokens accounted chars/4
and a stated latency model (120 ms base + output/20 per call) —
the same contract as the Legion pilot and pack proof. Recorded runs
prove scheduling, budgets, claims, routing, and tool work; they do
not prove live-model quality or wall-clock. `--live` routes LLM
steps through the real agent runner (token counts estimated
chars/4 until the runner reports usage — the live wave refines
this).

## Run records and the Board

Each run writes `~/.ra/workflows/runs/<id>.json`: inputs, per-step
summaries + artifact refs, tokens/cost/time per step, totals, and
the final result (the one result back to the parent context — step
transcripts never flow upward). `ra workflow runs [--json]` lists
them. The Board's past-tasks view merges run records with live tree
roots (live wins on id clash), so finished workflow runs stay
visible across daemon restarts, and the live tree shows
workflow → steps → subagents while a run executes.

## The shipped workflows

- **`matrix-refresh`** — the P4.3 slice pattern: grep existing ids →
  parallel builders draft one profile entry per candidate
  (`forEach` over `input.candidates`) → apply tool inserts drafts →
  smoke + matrix-test gates → docs summary. Re-runnable per refresh:
  swap the candidates input.
- **`meta-watch`** — the daily meta watch (P5.3, live since
  2026-12-05): a zero-token `snapshot-fetch` tool worker GETs the
  ranking pages named in the `sources` input (JSON array or HTML
  table, browser-like UA, per-source deadline) and writes rows to
  the `snapshotFile` (snapshots travel by file — step summaries
  compress to ~1200 chars and cannot carry a full ranking; the
  first live fetch proved it) → `snapshot-normalize` validates +
  rank-sorts in place (fetched rows, or the `snapshot` input when
  `sources` is empty) → the deterministic `snapshot-scout` tool
  measures rank movement vs the previous snapshot and prints
  bounded verdict lines (delta, top-10 movers with sources,
  entrants/dropouts) → branch on `verdict=above` drafts a dated
  META_LOG entry + matrix-refresh candidates, else records "no
  ranking change above threshold" → per-path gates pin the dated
  entry. HTML parsing is table-aware: only tables whose header
  names a Model column contribute rows (rank = first cell, model =
  second, first occurrence wins), so sibling apps/labs/30-day
  tables never enter a model snapshot. A fetch failure (HTTP
  error, timeout) routes to a gate that cannot pass: the run ends
  **failed** with the named `snapshot-fetch:` error in the record
  and no draft is produced. **Daily invocation:**
  `bun scripts/meta-watch-daily.ts` reads
  `workflows/meta-watch.sources.json` (BenchLeader usage board),
  runs one workflow per board against yesterday's persisted
  snapshot, and saves today's under
  `benchmarks/meta-watch/<board>/<date>.json`; a zero-row live
  fetch fails by name and saves nothing (exit 1; config errors
  exit 3). First live fetch 2026-12-05: 26 rows, delta=0 vs the
  2026-12-04 seed (run `wf-mxado3vi-meta-watch`). Proven by
  `ra/tests/meta-watch-fetch.test.ts` (fixture seam) and
  `ra/tests/meta-watch-daily.test.ts` (driver: config, previous
  resolution, 40-row file-channel board, zero-row + 404 honesty).
  Landing the drafted entry in `docs/META_LOG.md` stays a
  same-day operator step.
- **`profile-iterate`** — one P5.2 tuned-profile iteration:
  `summary-read` tool loads a bench summary + its failed rows →
  scout analyses failure classes (tool-call-malformed,
  edit-format-reject, context-overflow, timeout, wrong-answer) →
  builder drafts an edit proposal via the deterministic generator
  (`ra harness iterate`, `ra/src/harness/iterate.ts`) into
  `benchmarks/proposals/` → `gate-dry` judges the profile's live
  pair without writing state → smoke gate → report with the exact
  live validation commands. **Never applies** — `apply-proposal`
  is an operator act after the regression gate passes on live
  numbers. Recorded-proven on synthetic live-flagged summaries
  (2026-12-04): planted pass@1 drop caught by gate-dry, proposal
  edits map classes to fields, shipped matrix pinned unchanged.
  Run: `ra workflow run profile-iterate --input profile=<id>
  --input runId=<bench-run> --input date=<YYYY-MM-DD>`.
- **`pack-inventory`** — the P4.7 proof pattern, generalised in
  P5.4: the definition declares `packInventory: true` and no steps;
  at run time the steps are **derived from the bound pack's
  inventory spec** (`ra/src/workflows/pack-inventory.ts`) — one
  read-class tool step per inventory item, one scout per inventory
  group (carrying its labelled evidence + full artifact lists, so
  glob counts come from artifacts exactly as `ra pack proof` counts
  them), a cross-check, a `step-summary` gate, and a report. Run
  with any pack: `ra workflow run pack-inventory --pack zaryville`
  (`--pack` wins; the `pack` input default binds mmorpg). Template
  packs and packs without an inventory spec are refused by name.
  Proven recorded on zaryville: 85 suites / 7,776 check() sites /
  478 gd files — identical to the P4.7 pack proof (numbers in
  `benchmarks/RESULTS.md`).
- **`review-change`** — MoA review over a git diff: diff tool
  workers → MoA step → scoped-test gate (routes to a failure note
  on failure) → branch on the gate's test status → verdict.
- **`pilot-fix`** — the MMORPG fleet pilot's Legion leg (P6.2,
  `docs/adoption/PILOT_RUNBOOK.md` step 2a): scout reads the
  scope fence → pre-fix pin test via the pack's `go-test` suite
  tool (pack suites bridge as write-class tools) → builder
  (volume lane, scope-claimed to the fence, edits in place inside
  the pilot worktree) → **fence gate** (`git diff` vs the fence;
  a violation stops the run by name) → post-fix test → branch on
  the test outcome → critic reviews the diff against the fence →
  planner synthesis verdict (the only leverage-class step).
  Recorded-proven on a synthetic mini-repo (2026-12-05,
  `ra/tests/pilot-fix-workflow.test.ts`): pin red pre-fix → fix
  inside fence → gate pass → pin green; a fence-violation fixture
  is caught. Recorded builder applies the declared edit spec
  (`fixFile`/`fixFrom`/`fixTo`); live, the model builds from the
  task + scout summary. `--cwd` with `--pack` binds pack tools to
  that root (`packRootOverride`) so the pilot leg never writes in
  the fleet main tree. Run: `ra workflow run pilot-fix --pack
  mmorpg --cwd <pilot-worktree> --input task=… --input
  'fence=[…]' --input fixFile=…`.

Exit codes: 0 ok · 1 gate/runtime failure · 2 usage (unknown
workflow/input) · 3 invalid definition · 5 budget/policy denial.
