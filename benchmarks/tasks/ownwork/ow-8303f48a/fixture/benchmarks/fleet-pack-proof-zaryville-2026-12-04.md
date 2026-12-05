# Fleet pack proof — zaryville test-surface inventory (2026-12-04)

Task: inventory the zaryville test surface through the `zaryville`
pack's inventory spec, read-only. Single-agent recorded baseline vs
Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode. Inventory counts come from tool-worker
artifacts/results, not from LLM prose.

## Inventory (from Legion tool workers)

zaryville test surface: GDScript suites: 33 suites; Suite count: 85 suite files; check() sites: 7776 check() call sites | GDScript files: 478 gdscript files | Tree HEAD: 6e4043b70b2bdee052e41334a93f1a71aa5dac8a; Recent commits: 6e4043b Grotsville piece B rescue: confront/panic pre-empt f. Every counter traced to a tool-worker block. Full battery: bash -lc for s in tests/test_*.gd; do echo "=== $s ==="; timeout 600 "$HOME/workspace/tools/godot/Godot_v4.7.2-stable_linux.x86_64" --headless --path . -s "res://$s" 2>&1 | grep -E '^TESTS:' | tail -1; done (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.

| Item | Group | Kind | Count | Detail |
|---|---|---|---|---|
| GDScript suites | suites | glob | 85 suites | godot/game/tests/test_integration.gd, godot/game/tests/test_heat.gd, godot/game/tests/test_quests.gd, +82 more |
| Suite count | suites | tool | 85 suite files | 85 |
| check() sites | suites | tool | 7,776 check() call sites | 7776 |
| GDScript files | client | tool | 478 gdscript files | 478 |
| Tree HEAD | tree | tool | — | 6e4043b70b2bdee052e41334a93f1a71aa5dac8a |
| Recent commits | tree | tool | — | 6e4043b Grotsville piece B rescue: confront/panic pre-empt face beat (_face_timer clear); pieceb live section uses prove |

- Battery: `bash -lc for s in tests/test_*.gd; do echo "=== $s ==="; timeout 600 "$HOME/workspace/tools/godot/Godot_v4.7.2-stable_linux.x86_64" --headless --path . -s "res://$s" 2>&1 | grep -E '^TESTS:' | tail -1; done` (pack `suites.battery`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 8 | 12 |
| Tool workers | 6 | 7 |
| LLM calls | 2 | 5 |
| Tokens total | 1,652 | 1,491 (-10%) |
| Wall clock (recorded lanes) | 382ms | 466ms |
| Cache hits | 0 | 1 |
| Denied | 0 | 0 |

## Fleet-tree untouched evidence

- HEAD before: `6e4043b70b2bdee052e41334a93f1a71aa5dac8a`
- HEAD after: `6e4043b70b2bdee052e41334a93f1a71aa5dac8a`
- Porcelain before: 191 lines · sha256 `5ee0b3dee8cb4638…`
- Porcelain after: 191 lines · sha256 `5ee0b3dee8cb4638…`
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
