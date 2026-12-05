# Fleet pack proof — fuse-racers test-surface inventory (2026-12-04)

Task: inventory the fuse-racers test surface through the `fuse-racers`
pack's inventory spec, read-only. Single-agent recorded baseline vs
Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode. Inventory counts come from tool-worker
artifacts/results, not from LLM prose.

## Inventory (from Legion tool workers)

fuse-racers test surface: GDScript suites: 37 suites; Suite count: 65 suite files; check() sites: 4589 check() call sites | GDScript files: 409 gdscript files | Tree HEAD: 2d422df1c293fccc7fbe6ecdd9dcc65732f67312; Recent commits: 2d422df W5S122par: close-out — step-doc par addendum + MANIF. Every counter traced to a tool-worker block. Full battery: bash tests/run_battery.sh (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.

| Item | Group | Kind | Count | Detail |
|---|---|---|---|---|
| GDScript suites | suites | glob | 65 suites | godot/tests/test_kart_physics.gd, godot/tests/test_hub.gd, godot/tests/test_race.gd, +62 more |
| Suite count | suites | tool | 65 suite files | 65 |
| check() sites | suites | tool | 4,589 check() call sites | 4589 |
| GDScript files | client | tool | 409 gdscript files | 409 |
| Tree HEAD | tree | tool | — | 2d422df1c293fccc7fbe6ecdd9dcc65732f67312 |
| Recent commits | tree | tool | — | 2d422df W5S122par: close-out — step-doc par addendum + MANIFEST record (battery 8,464/2, re-par derived, negctl both way |

- Battery: `bash tests/run_battery.sh` (pack `suites.battery`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 8 | 12 |
| Tool workers | 6 | 7 |
| LLM calls | 2 | 5 |
| Tokens total | 1,542 | 1,434 (-7%) |
| Wall clock (recorded lanes) | 1044ms | 450ms |
| Cache hits | 0 | 1 |
| Denied | 0 | 0 |

## Fleet-tree untouched evidence

- HEAD before: `2d422df1c293fccc7fbe6ecdd9dcc65732f67312`
- HEAD after: `2d422df1c293fccc7fbe6ecdd9dcc65732f67312`
- Porcelain before: 0 lines · sha256 `e3b0c44298fc1c14…`
- Porcelain after: 0 lines · sha256 `e3b0c44298fc1c14…`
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
