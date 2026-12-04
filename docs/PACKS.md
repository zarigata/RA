# Project runtime packs (P4.7)

A pack is declarative JSON in `packs/` describing how RA's Legion
works on one fleet project: where it lives, which local tool workers
exist, which commands count as scoped suites vs the full battery,
and the claim/budget conventions. Packs are data in the RA repo —
never code paths into fleet trees.

## Format

```jsonc
{
  "name": "mmorpg",              // ^[a-z0-9][a-z0-9-]*$
  "version": 1,
  "description": "…",
  "root": "~/workspace/projects/mmorpg",
  "languages": ["go", "gdscript", "python"],
  "lead": {
    "roleTiers": { "builder": ["code-specialized", "mid-cloud"] },
    "modelPins": {},             // optional hard pins per role
    "projectBudgetTokens": 2000000,
    "llmConcurrency": 3, "toolConcurrency": 8, "maxSubagents": 64
  },
  "tools": [
    { "name": "git-head", "command": ["git", "rev-parse", "HEAD"], "class": "read" },
    { "name": "py-suite", "command": ["python3", "server/{suite}"], "class": "write",
      "args": { "suite": { "pattern": "test_[a-z0-9_]+\\.py" } } }
  ],
  "suites": {
    "scoped": [ /* PackTool + optional "pattern" glob for inventory */ ],
    "battery": { "name": "battery", "command": ["…"], "class": "write" }
  },
  "claims": { "recordDir": "…", "scopeRule": "…" },
  "conventions": { "scopedWhileIterating": true, "fullBatteryBeforeClose": true, "notes": [] }
}
```

Lead lane prefs are **matrix role tiers** (provider-agnostic): a live
endpoint binds its models through the harness matrix without pack
changes. `modelPins` exists for hard per-role pins but shipped packs
do not use it.

## Safety rules (enforced in `ra/src/packs/pack.ts`)

- Every tool/suite declares `class: "read" | "write"`. Test execution
  is always `write` — a suite claiming `read` fails validation
  (suites spawn processes and write logs).
- Read-only mode refuses write-class tools by name **and** excludes
  them from the Legion bridge config, so a lead cannot even name one.
- Commands are argv templates. `{arg}` placeholders must be declared
  with a regex the substituted value must match — flag smuggling and
  path escapes are rejected before anything spawns.
- Tool `cwd` must resolve inside the pack root; argv[0] may not
  contain a `..` segment. `~/` in root/argv[0] expands at load.
- Validation errors are named (`pack.tools[2].class: …`); a malformed
  pack fails loudly, never silently defaults.

## CLI

- `ra pack list [--json]` — packs, tool/suite counts, invalid packs
- `ra pack show <name> [--json]` — full pack + resolved root + read-only Legion tools
- `ra pack validate [<name>]` — schema gate (exit 1 on any failure)
- `ra pack proof [<name>] [--port N]` — offline fleet proof (below)

## Shipped packs (2026-12-04, from inspected layouts)

| Pack | Root | Tools (read/total) | Scoped suites | Battery |
|---|---|---|---|---|
| mmorpg | `~/workspace/projects/mmorpg` | 7/9 | py-suite, go-test | `python3 server/run_battery.py --skip-soak` |
| zaryville | `~/workspace/projects/zaryville` | 4/5 | godot-suite (85 suites) | headless loop over `tests/test_*.gd`, TESTS: lines |
| fuse-racers | `~/workspace/projects/fuse-racers` | 4/5 | godot-suite (65 suites), battery-filter | `bash tests/run_battery.sh` |

## Offline fleet proof

`ra pack proof mmorpg` runs a read-only test-suite inventory through
the pack: Legion (14 subagents, 9 tool workers) vs a single-agent
recorded baseline. Result 2026-12-04: Legion **1,560 tokens (−76%)**
vs baseline 6,405; inventory 46 Python suites / 1,314 `check()` call
sites, 3 Go test files / 29 tests, 31 GDScript files; fleet tree
snapshot-identical before/after. Full report:
`benchmarks/fleet-pack-proof-2026-12-04.md`. LLM lanes are recorded
(no endpoint wired in this wave); the live fleet pilot stays gated
on live self-hosting numbers + the director's project pick.
