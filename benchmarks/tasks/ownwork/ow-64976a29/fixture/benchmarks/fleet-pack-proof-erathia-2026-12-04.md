# Fleet pack proof — erathia test-surface inventory (2026-12-04)

Task: inventory the erathia test surface through the `erathia`
pack's inventory spec, read-only. Single-agent recorded baseline vs
Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode. Inventory counts come from tool-worker
artifacts/results, not from LLM prose.

## Inventory (from Legion tool workers)

erathia test surface: Luau files: 21 luau files; Shared modules: 16 shared modules | Luau test files: 3 test files; Assertion sites: 2173 check()/eq() call sites | Rojo project valid: rojo project: valid JSON, 3 tree paths, 0 missing; Rojo project file: evidence captured (1 lines) | Tree HEAD: 6a6a71421596fa5ec1447348dab7819d6cfab5f1; Recent commits: 6a6a714 Upgrade portraits complete: Astral + Ebon — 84/84 up. Every counter traced to a tool-worker block. Full battery: bash -lc ~/workspace/tools/luau/luau tests/run_tests.luau && sh tests/run_rf_tests.sh (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.

| Item | Group | Kind | Count | Detail |
|---|---|---|---|---|
| Luau files | code | tool | 21 luau files | 21 |
| Shared modules | code | tool | 16 shared modules | 16 |
| Luau test files | tests | glob | 3 test files | tests/rf_stub.luau, tests/rf_driver.luau, tests/run_tests.luau |
| Assertion sites | tests | tool | 2,173 check()/eq() call sites | 2173 |
| Rojo project valid | config | tool | — | rojo project: valid JSON, 3 tree paths, 0 missing |
| Rojo project file | config | read | — | 1 lines captured from default.project.json |
| Tree HEAD | tree | tool | — | 6a6a71421596fa5ec1447348dab7819d6cfab5f1 |
| Recent commits | tree | tool | — | 6a6a714 Upgrade portraits complete: Astral + Ebon — 84/84 upgrade medallions, 168 total; headless 6530/0 |

- Battery: `bash -lc ~/workspace/tools/luau/luau tests/run_tests.luau && sh tests/run_rf_tests.sh` (pack `suites.battery`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 10 | 15 |
| Tool workers | 8 | 9 |
| LLM calls | 2 | 6 |
| Tokens total | 1,382 | 1,557 (13%) |
| Wall clock (recorded lanes) | 383ms | 560ms |
| Cache hits | 0 | 1 |
| Denied | 0 | 0 |

## Fleet-tree untouched evidence

- HEAD before: `6a6a71421596fa5ec1447348dab7819d6cfab5f1`
- HEAD after: `6a6a71421596fa5ec1447348dab7819d6cfab5f1`
- Porcelain before: 19 lines · sha256 `1213fb59f2e50c68…`
- Porcelain after: 19 lines · sha256 `1213fb59f2e50c68…`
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
