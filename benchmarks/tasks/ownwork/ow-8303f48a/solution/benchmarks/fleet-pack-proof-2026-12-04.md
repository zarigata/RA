# Fleet pack proof — mmorpg test-suite inventory (2026-12-04)

Task: inventory the MMORPG test surface (suite files, assertion
totals, battery composition) through the `mmorpg` pack, read-only.
Single-agent recorded baseline vs Legion, same task, same tools.

Honesty labels: LLM lanes recorded (no model endpoint reachable from
the build VM; tokens = chars/4 over real prompts; latency model =
120ms base + output/20 per call). Tool workers fully real. No suite
was executed — test execution is write-class and refused in
read-only mode.

## Inventory (from Legion tool-worker artifacts)

MMORPG test surface: 46 Python integration suites (1314 check() calls) driving a freshly built Go server, 3 Go test files (29 go test functions), and 31 gdscript files in the Godot client. Full battery: python3 server/run_battery.py --skip-soak (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only proof.

- Python suites (46): `server/test_accounts.py`, `server/test_aoi.py`, `server/test_bank_market.py`, `server/test_chat_npc.py`, `server/test_economy.py`, `server/test_gather.py`, `server/test_hitreg.py`, `server/test_housing.py`, `server/test_inventory.py`, `server/test_lobby.py`, `server/test_moderation.py`, `server/test_netcode.py`, `server/test_persistence.py`, `server/test_protocol.py`, `server/test_quests.py`, `server/test_soak.py`, `server/test_zones.py`, `server/test_interiors.py`, `server/test_content_pack.py`, `server/test_personalization.py`, `server/test_creature_wiring.py`, `server/test_hero_wiring.py`, `server/test_fuzz.py`, `server/test_stress.py`, `server/test_persistence_edges.py`, `server/test_economy_fuzz.py`, `server/test_content_pack2.py`, `server/test_content_pack3.py`, `server/test_content_pack4.py`, `server/test_content_pack5.py`, `server/test_content_pack6.py`, `server/test_regions2.py`, `server/test_regions3.py`, `server/test_regions4.py`, `server/test_regions5.py`, `server/test_worldmap.py`, `server/test_store_integrity.py`, `server/test_kill_restart.py`, `server/test_backup_restore.py`, `server/test_content_pack7.py`, `server/test_content_pack8.py`, `server/test_content_pack9.py`, `server/test_content_pack10.py`, `server/test_content_pack11.py`, `server/test_content_pack12.py`, `server/test_label_fade.py`
- Go test files (3): `server/quests_test.go`, `server/island_test.go`, `server/persistence_hardening_test.go`
- Test functions: 1314 Python `def test_`, 29 Go `func Test`
- GDScript files in client: 31
- Battery: `python3 server/run_battery.py --skip-soak` (pack `suites.battery`, write-class)

## Numbers

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 6 | 14 |
| Tool workers | 4 | 9 |
| LLM calls | 2 | 5 |
| Tokens total | 6,405 | 1,560 (-76%) |
| Wall clock (recorded lanes) | 326ms | 546ms |
| Cache hits | 0 | 1 |
| Denied | 0 | 0 |

## Fleet-tree untouched evidence

- HEAD before: `39faee0c9f086e1e787e5c9d894384035a6053c1`
- HEAD after: `39faee0c9f086e1e787e5c9d894384035a6053c1`
- Porcelain before: 492 lines · after: 492 lines
- Identical: **yes**

- Snapshots taken with `git --no-optional-locks` (no index refresh).

## Proven / not proven

Proven: pack load + validation, read-only enforcement (write-class
refused by name and excluded from the Legion bridge), Legion
scheduling + cache over a foreign tree, compressed-return assembly
into a real inventory artifact.

Not proven: live-model quality or wall-clock, any write path, suite
pass/fail state. The live fleet Legion pilot stays gated on live
self-hosting numbers + the director's project pick (ROADMAP P4.7).
