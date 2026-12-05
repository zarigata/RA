# Fleet pack proof — mmorpg test-surface inventory (2026-12-04)

Task: inventory the mmorpg test surface through the `mmorpg`
pack's inventory spec, read-only. Single-agent recorded baseline vs
Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode. Inventory counts come from tool-worker
artifacts/results, not from LLM prose.

## Inventory (from Legion tool workers)

mmorpg test surface: Python suites: 46 suites; Python check() sites: 1314 check() call sites | Go test files: 3 test files; Go test functions: 29 func Test | GDScript files: 31 gdscript files | Battery runner: evidence captured (32 lines) | Tree HEAD: bc01541925faee918279f05a0ad4d8f025106aa1; Recent commits: bc01541 docs: P6 slice 1 remainder — crew #81 takeover (gate. Every counter traced to a tool-worker block. Full battery: python3 server/run_battery.py --skip-soak (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.

| Item | Group | Kind | Count | Detail |
|---|---|---|---|---|
| Python suites | python | glob | 46 suites | server/test_accounts.py, server/test_aoi.py, server/test_bank_market.py, +43 more |
| Python check() sites | python | tool | 1,314 check() call sites | 1314 |
| Go test files | go | glob | 3 test files | server/quests_test.go, server/island_test.go, server/persistence_hardening_test.go |
| Go test functions | go | tool | 29 func Test | 29 |
| GDScript files | client | tool | 31 gdscript files | 31 |
| Battery runner | battery | read | — | 32 lines captured from server/run_battery.py |
| Tree HEAD | tree | tool | — | bc01541925faee918279f05a0ad4d8f025106aa1 |
| Recent commits | tree | tool | — | bc01541 docs: P6 slice 1 remainder — crew #81 takeover (gate standing down behind Fuse, seed stands) |

- Battery: `python3 server/run_battery.py --skip-soak` (pack `suites.battery`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 10 | 16 |
| Tool workers | 8 | 9 |
| LLM calls | 2 | 7 |
| Tokens total | 4,482 | 2,080 (-54%) |
| Wall clock (recorded lanes) | 1586ms | 646ms |
| Cache hits | 0 | 1 |
| Denied | 0 | 0 |

## Fleet-tree untouched evidence

- HEAD before: `bc01541925faee918279f05a0ad4d8f025106aa1`
- HEAD after: `bc01541925faee918279f05a0ad4d8f025106aa1`
- Porcelain before: 492 lines · sha256 `4a497e07728744b3…`
- Porcelain after: 492 lines · sha256 `4a497e07728744b3…`
- Identical: **yes**

- Snapshots taken with `git --no-optional-locks` (no index refresh).

## Proven / not proven

Proven: pack load + validation, read-only enforcement (write-class
refused by name and excluded from the Legion bridge), arg-taking and
subdir-cwd pack tools through the bridge with allowlists intact,
Legion scheduling + cache over a foreign tree, compressed-return
assembly into a real inventory artifact.

Not proven: live-model quality or wall-clock, any write path, suite
pass/fail state. The live fleet Legion pilot stays gated on live
self-hosting numbers + the director's project pick (ROADMAP P4.7).
