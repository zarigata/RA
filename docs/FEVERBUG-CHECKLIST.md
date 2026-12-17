# FEVERBUG doc test checklist — actual results

P12.5(d) checklist executed 2026-12-17 (slice 18) against HEAD `c29e8fd`
plus the one defect fix below. Same fixture/hardware throughout: this VM,
temp `HOME` per probe, no paid model runs (mocked/recorded lanes only,
labelled where used). "Before" = the legacy compat surfaces as they stood
at `c29e8fd`; the rebrand slices 1–17 changed visible labels only, so
before/after here means: every compat surface below still behaves exactly
as the legacy name did. Director eyeball is the craft gate; crew eyeball
provisional.

## Defect found and fixed by this checklist

`./anubis/bin/{anubis,feverbug,ra} --version` (relative-path invocation)
printed `cd: can't cd to .../anubis/bin/./anubis/bin/..` to stderr before
the version output — the launcher resolved a non-symlink relative `$0`
against its own directory instead of the cwd. Absolute-path invocation
(the only mode earlier tests used) was clean. Fixed in all three
identical launchers: symlink targets resolve against the link's
directory, direct relative paths against the cwd, bare names via
`command -v`. Pinned by `ra/tests/feverbug-checklist.test.ts` (relative,
absolute, absolute-symlink, relative-symlink, and PATH invocation all
stderr-empty, stdout byte-identical across launchers).

## Results

| # | Checklist item | Result |
|---|---|---|
| 1 | Same fixture/hardware before/after | PASS with limit: single VM, temp-HOME fixtures; no second hardware available. Legacy surfaces below unchanged vs `c29e8fd` except the launcher stderr fix. |
| 2 | CLI `--help` / `--version` (feverbug + ra + anubis) | PASS after fix. All five launchers (`ra/bin/{feverbug,ra}`, `anubis/bin/{anubis,feverbug,ra}`) print identical `FeverBug 26961.0 (formerly RA)` + machine `RA prefer …` line, exit 0, stderr empty in every invocation mode. `--help` header `FEVERBUG — Terminal Coding Agent (formerly RA)`, exit 0. Unknown command: exit 2, `FeverBug: unknown command …`. |
| 3 | JSON / NDJSON output shape unchanged | PASS. `status/sessions/agents/history/cost/usage --json` all parse, top-level keys as before (`ok,command,cwd,profile,model,small,harness,last` for status; no brand fields injected). `last --json` with no prior run: literal `null`, exit 1. NDJSON: `run --format ndjson` with no reachable model emitted 4/4 parseable JSON lines (`run.start`, …), exit 4 provider-dead, honest stderr — no simulated success. |
| 4 | Legacy + new commands both work | PASS. Legacy `prefer` (exit 0, `RA prefer small@…`), `intent`/`result`/`lane` with no prior run exit 1 with clean messages, `home`/`which`/`env`/`palette`/`splash`/`roles` exit 0; `help run|daemon|status` exit 0. `feverbug` and `ra` dispatch the same CLI. |
| 5 | PTY snapshots 40/80/120 cols | PASS with note. `--help` and `splash` under a real PTY at 40/80/120 cols: exit 0, no garble/replacement chars at any width. Help does not rewrap (longest line 356 chars; the terminal wraps it — known since slice 4, not corruption). Captures: `docs/assets/feverbug-checklist-2026-12-17-pty-{help,splash}-{40,80,120}.txt`. |
| 6 | Browser 375/768/1440, dark/light/CRT, a11y | PASS. Board on local daemon (temp HOME): dark@375, light@768, CRT@1440, dark@1440, light@375, CRT@768 — horizontal overflow 0 and zero console errors in all six; pressed theme matches stored choice each time; title `FEVERBUG Board — formerly RA`. AA contrast for every text pairing is computed in `ra/tests/board-feverbug.test.ts` (dark/light/CRT). Captures: `docs/assets/feverbug-checklist-2026-12-17-board-{dark,light,crt}-{375,768,1440}.png` (six combos above). |
| 7 | Offline launch | PASS. Clean env (only `HOME`+`PATH`, temp HOME): `--version` and `status --json` exit 0, JSON parses, stderr empty. No network needed to launch or inspect. |
| 8 | Security / approval / cancel / resume | PASS (mocked/recorded only). Scoped suites approvals + permission + permission-matrix + board-security-headers + board-approval-focus + hybrid-resume + security-secret-scan + run-events: green within the full run below. `headless-flags` session-continuity fails under temp HOME on clean `c29e8fd` too (pre-existing env sensitivity, not this slice) and passes 10/0 under real HOME. No live approval/cancel probe against a paid model was run — none authorized. |
| 9 | Upgrade from current RA state | PASS. `~/.ra` seeded via the legacy `ra` launcher (history/last-run/usage files from a real provider-dead run), then `feverbug status/sessions/history --json` + `home`: all exit 0, JSON parses, seeded files byte-unchanged, none removed, none added. No destructive migration. Pinned in `ra/tests/feverbug-checklist.test.ts`. |
| 10 | `bash scripts/verify-release.sh` | FAIL at the test step on the committed tree (`cc00386`), exit 1: hygiene + locked install PASS, offline tests 3,839 pass / 10 fail — 2 `sessions --json` spawn-buffer (real-HOME session volume, pre-existing, temp-HOME runs green), 7 five-second timeouts under real-HOME/contention, 1 brand-inventory tracked-count drift (scanner counts tracked files; this slice's new files only counted after commit — fixed by regen in the follow-up commit). Compile/install steps never reached by the script; run manually: install smoke PASS (isolated HOME/bin, `ra`+`feverbug`+`anubis` launchers, `--version` exit 0), but `bun build --compile ra/src/cli.ts` FAILS pre-existing on clean HEAD (parse error reported at `ra/src/tui/legacy.ts:93`, bun 1.4.4; file untouched by this slice) — queued in ROADMAP, not fixed here. |
| 11 | Published before/after screenshots + actual results | This doc + the captures above + ROADMAP slice-18 entry. Before captures for each surface live with slices 1–17 (`docs/assets/feverbug-*-2026-12-16/17-*`); this slice's captures are the after-state checklist evidence. |

## Residuals (not closed by this checklist)

- Model-prompt identity lines still carry legacy naming in places
  (tracked under P12.5). Agent/profile prose data closed slice 20
  (2026-12-17).
- Flow-SVG legacy filename closed slice 21 (2026-12-17): successor
  `docs/assets/feverbug-vibecoding-flow.svg` (byte-copy; content was
  already FeverBug), README repointed. Legacy
  `docs/assets/ra-vibecoding-flow.svg` and Egyptian
  `docs/assets/ra-hero.svg` stay byte-untouched for external link
  compat (mirror cannot carry deletions); no live in-repo doc
  references either legacy name.
- Help rewrap closed slice 23 (2026-12-17): global + per-command help
  rewrap to TTY width (or explicit COLUMNS, capped 120, floor 20);
  piped output byte-identical. PTY 40/80/120 max line = width.
  Captures: `docs/assets/feverbug-help-rewrap-2026-12-17-{help,bench}-{40,80,120}.txt`.
- Director eyeball on slices 1–18 still owed; P12.5 stays open until the
  residuals above and the eyeball close.
