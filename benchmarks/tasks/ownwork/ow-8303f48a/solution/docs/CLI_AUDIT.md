# RA — CLI Audit (P4.5, Wave 0)

> RA's CLI/TUI audited against Claude Code, Codex, and OpenCode on
> 2026-12-04. Method: direct probes of the RA binary (`ra run --help`,
> `ra status --json`, unknown-command handling, startup timing) plus
> peer documentation. Top-3 gaps fixed in Wave 0; the rest are queued
> in ROADMAP P4.5.

## Scorecard

| Dimension | Peers (2026 meta) | RA before Wave 0 | Verdict |
| --- | --- | --- | --- |
| Per-command help | OpenCode: every command accepts `--help` with its full flag list (`opencode run --help`) | `ra run --help` printed the **global** help; no per-command topics | **GAP — fixed** |
| Shell completions | Codex ships `codex completion <shell>`; completion generation is table stakes | none | **GAP — fixed** |
| Structured output | OpenCode `--format json` (NDJSON events), `stats --json`, `session list --format json`; Codex `doctor --json` (redacted, stable check IDs) | `--json` on some commands; `status`/`sessions`/`doctor`/`cost` ignored it (probed: human text) | **GAP — fixed** for status/sessions/doctor/cost; NDJSON run events queued |
| Error messages | peers suggest corrections for mistyped commands | `unknown command 'boguscmd'. Try: ra help` — no suggestion | **GAP — fixed** (did-you-mean, bundled with help) |
| Doctor depth | Codex doctor v0.135: categories (runtime/auth/terminal/network/config/state), `--summary`, `--json`, `--all`, `--no-color`, redacted shareable reports | `ra doctor [--fix]`: solid checks + self-repair, text only, no categories/IDs | PARTIAL — `--json` + stable check IDs fixed; categories/`--summary` queued |
| Exit codes | documented 0/1 (+130 SIGINT conventions) | mostly 0/1; MoA distinguishes 130 cancelled / 2 partial — good, but **undocumented** as a contract | **FIXED (round 2)** — contract in `docs/EXIT_CODES.md` |
| Startup speed | native binaries ~instant; Node CLIs 100–300ms | `ra version` ≈ **60ms** (Bun) | **FIXED (round 2)** — budget + regression test |
| Non-TTY behaviour | headless run modes exit 0/1, JSON to stdout, warnings to stderr | `ra run` headless + `--json`; interactive refuses non-TTY with a teaching error | **FIXED (round 2)** — matrix pinned; NDJSON event stream still queued |
| Help integrity | help text drifts from handlers everywhere | **help-drift guard test** (two-way: listed⇔dispatched) — peers don't ship this | STRENGTH — extended to the new help registry |
| Command taxonomy | grouped subcommands (`session list/delete/export`) | flat 50+ commands, several one-line report aliases (`lane`/`intent`/`prefer`/`result`…) | QUEUED (grouping pass; aliases kept) |
| Config UX | `codex` config diagnostics flag unknown keys; OpenCode config docs + `--standalone` | `ra.json` + env overrides + `ra setup`; no `ra config` inspect command | **FIXED (round 2)** — `ra config show|path|validate` |

Sources: [OpenCode CLI commands](https://opencode.ai/docs/cli/commands) ·
[Codex doctor v0.135](https://codex.danielvaughan.com/2026/05/31/codex-doctor-comprehensive-diagnostics-troubleshooting-v0135/) ·
[OpenCode headless run](https://everpod.ai/guides/opencode-run-headless-schedule)

## Wave 0 fixes (top 3)

1. **Per-command help + did-you-mean** (`ra/src/cli-help.ts`): a single
   command registry (name, summary, usage, flags, examples) drives
   `ra help <cmd>`, `ra <cmd> --help`, unknown-command suggestions
   (Levenshtein), and completions — one source of truth, drift-tested
   against `cli.ts` dispatch like the existing help guard.
2. **Shell completions** (`ra/src/completions.ts`): `ra completions
   bash|zsh|fish`, generated from the registry (commands + per-command
   flags). Install: `ra completions zsh > ~/.zsh/completions/_ra` etc.
3. **`--json` coverage**: `ra status --json`, `ra sessions --json`
   (metadata only — same privacy contract as daemon `/sessions`, never
   transcript bodies), `ra cost --json`, and `ra doctor --json`
   (stable check IDs, `pass|fail|info`, redacted by construction: check
   names/fixes only, never key material — safe to paste into an issue).

## Round 2 fixes (P4.5 remainder, 2026-12-04)

1. **Config UX** (`ra/src/config-cli.ts`, `anubis/src/config.ts`):
   `ra config show [--json]` prints the resolved config with per-key
   provenance (`default` / `file:<path>` / `profile:<name>` /
   `project:<path>` / `env:<VAR>` / `flag:--model`); literal secrets
   are masked by key-name pattern, `{env:VAR}` templates stay visible.
   `ra config path` lists the search order (`$RA_CONFIG` →
   `<root>/ra.json` → legacy `anubis.json`, plus the
   `cwd/.ra/project.json` override and env overrides) — the same
   `configCandidates()` the loader uses, so inspector and loader
   cannot drift. `ra config validate` schema-checks with named errors
   (file + key + expected shape; unknown top-level keys warn,
   plaintext `apiKey` errors). Config failures anywhere now throw
   `ConfigError` naming file/key/shape and exit 3 — including the
   legion config parse that previously swallowed bad JSON silently.
2. **Exit-code contract** (`docs/EXIT_CODES.md`, `ra/src/exit-codes.ts`):
   0 ok · 1 runtime · 2 usage · 3 config · 4 provider/auth · 5
   budget/denial · 130 SIGINT. `classifyError` maps typed errors and
   legacy message shapes onto the contract at every dispatch catch;
   uncaught classified failures print one clean line instead of a
   stack. Doctor exits by worst check severity (config 3 > provider
   4 > runtime 1) and gained a `config.valid` check. MoA partial moved
   2 → 1 (partial is a runtime outcome, not usage). `ra sandbox exec`
   passes through the child exit code.
3. **Non-TTY matrix** (`ra/src/cli-output.ts`): when stdout/stderr is
   piped (or `NO_COLOR`, or `TERM=dumb`), ANSI escapes are stripped
   from `console.log`/`console.error` at CLI start, so every command
   inherits the contract. Verified piped: help, status, harness,
   pack, doctor, config, sessions, splash, completions — no ESC
   bytes on either stream, `--json` parses, progress stays on stderr,
   exit codes unchanged. Interactive mode without a TTY exits 2.
4. **Startup-speed budget** (`ra/scripts/startup-perf.ts`,
   `ra/tests/startup-perf.test.ts`): median of 10 cold spawns.
   Measured 2026-12-04 on the dev VM (warm page cache):

   | Command | Before | After lazy-load | Budget |
   | --- | --- | --- | --- |
   | `ra --help` | 66ms | 43ms | 150ms |
   | `ra status --json` | 66ms | 50ms | 200ms |
   | `ra harness list` | 68ms | 45ms | 200ms |
   | `ra version` | 65ms | 44ms | — |

   The fix: TUI/runner/benchmark/doctor modules load lazily at their
   dispatch sites instead of statically at CLI start (~30% faster).
   The test hard-fails above 3× budget and warns above budget.

Current-state Board proof (logic-step screenshot, daemon idle):
`docs/assets/ra-board-p45-2026-12-04.png`.

## Round 3 fixes (P5.4 offline slice, 2026-12-04)

1. **NDJSON run events** (`ra/src/run-events.ts`): `ra run --format
   ndjson` streams one JSON object per line on stdout — `run.start`
   (task/cwd/stages), `step.tool` (stage, agent-loop step, tool,
   done|error), `step.edit` (files mutated), `step.done` (stage,
   model, host, done|degraded|failed, ms, tokensIn/Out, costUsd),
   `run.end` (status, exit, ms, token/cost totals, filesWritten,
   error?). Every event carries `runId` + ISO `at`. `run.end.exit`
   always equals the process exit code; human lines go to stderr in
   NDJSON mode; the human default and `--json` final-object contracts
   are unchanged. Unknown formats and `--json` + `--format ndjson`
   are usage errors (exit 2). Spawn-tested end-to-end against a
   scripted fake Ollama (success + provider-failure paths).
2. **Doctor round 2** (`ra/src/doctor.ts`): every check carries a
   `category` (runtime/config/providers/harness/packs/hooks, derived
   from the stable check id so they cannot drift). New checks:
   `harness.smoke` (offline gate over the matrix), `harness.resolve`
   (configured models → profiles), `packs.valid`, `hooks.valid`.
   `--summary` prints counts by severity with failures worst-first
   (config > provider > runtime) grouped by category; `--category
   <name>` filters displayed checks (text + JSON) while the exit
   code still reflects the full report. JSON gains `category` per
   check and a `summary` block; stable IDs unchanged.
3. **`ra config edit <key> <value>` / `--unset`**: sets one scalar key
   in the resolved config file. The candidate document is
   schema-validated BEFORE any write — invalid edits exit 3 with the
   file byte-identical; writes are atomic (tmp + rename).
   Secret-pattern keys refuse literal values (exit 3, error names
   the `{env:VAR}` rule, the literal is never echoed). Bad key
   syntax, non-scalar values, and unsetting an absent key exit 2.
   Unknown top-level keys warn but write (forward-compat).

Current-state Board proof: `docs/assets/ra-board-p54-2026-12-04.png`.

## Queued (residuals)

- Doctor `--no-color` (non-TTY stripping already covers pipes).
- Command grouping pass (P5.4 remainder); TUI hook panel (P5.4).
