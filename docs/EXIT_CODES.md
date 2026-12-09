# RA — Exit-Code Contract (P4.5)

Every `ra` command exits with one of these codes, so scripts and CI can
branch on *why* a run failed. Implemented in `ra/src/exit-codes.ts`
(`EXIT` + `classifyError`), pinned by `ra/tests/exit-codes.test.ts`.

| Code | Meaning | Fix first |
| --- | --- | --- |
| 0 | Success | — |
| 1 | Runtime failure: task/verify/smoke failed, not-found state (no session, no checkpoint), MoA partial | Read the output; re-run |
| 2 | Usage error: unknown command/subcommand/flag, missing argument, bad flag value, unknown pack/team name, interactive mode without a terminal | Fix the invocation (`ra help <cmd>`) |
| 3 | Config error: `ra.json` missing/invalid, pack file invalid, harness profile data invalid (`HarnessWiringError`) | Fix the file (`ra config validate` names file + key + expected shape) |
| 4 | Provider/auth failure: model endpoint unreachable, 401/403, missing/invalid API key, catalog/warm/setup provider failures | Fix the provider or key |
| 5 | Budget/denial: spend cap exceeded, permission/budget denial, write-class tool refused in read-only mode, a check that could not run (`CheckUnavailableError`, `RA_CHECK_FAILURE=stop`) | Raise the budget or narrow the run; fix the check, or choose `RA_CHECK_FAILURE=ask\|proceed` |
| 130 | Cancelled by SIGINT (shell convention) | — |

## Rules

- **Classification order** (`classifyError`): typed errors win
  (`ConfigError` → 3, `HarnessWiringError` → 3, `UsageError` → 2,
  `BudgetError` → 5); legacy message shapes classify by pattern
  (`Usage: …` → 2, budget-exceeded → 5, 401/ECONNREFUSED → 4);
  anything else is a runtime failure (1).
- **Harness wiring errors are config-class (3)**, not runtime: the
  shipped profile data is invalid, so the fix is in the data, and a
  task retry cannot help.
- **MoA partial is 1**, not 2: partial completion is a runtime
  outcome. (Pre-contract MoA used 2 for partial; changed 2026-12-04.)
- **Doctor exits by worst check severity**: any `config.*` failure →
  3, else any `network.*`/`models.*`/`auth.*` failure → 4, else any
  failure → 1, all pass → 0. The JSON report's `exitCode` field always
  equals the process exit code.
- **`ra sandbox exec` passes through the child command's exit code**
  (it is a command runner, not an RA outcome).
- **Uncaught failures** (e.g. `loadRaConfig` throwing in
  `ra status`) print one clean `RA: …` line to stderr and exit with
  the contract code — never a stack trace. The stack stays available
  for debugging behind `RA_DEBUG=1` (W2 reliability sweep).
- **Config errors name file + key + expected shape** everywhere:
  `RA configuration invalid: /path/ra.json: model: expected a string,
  got number`. `ra config validate` lists them all; `ra config path`
  shows the search order; `ra config show` shows the resolved config
  with per-key provenance and secrets masked.

## Examples

```sh
ra boguscmd            # → 2, suggests the nearest command
ra config validate     # → 3 on schema errors, naming file + key
ra status              # → 3 when ra.json is broken (clean one-liner)
ra doctor --json       # → 4 when only provider checks fail
ra moa "x" --budget 0  # → 5 when the estimate exceeds the budget
ra setup --check       # → 4 when no provider is reachable
```
