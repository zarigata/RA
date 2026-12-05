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
  "inventory": {               // read-only proof spec (below)
    "items": [
      { "id": "gd-suites", "label": "GDScript suites", "group": "suites",
        "kind": "glob", "pattern": "godot/game/tests/test_*.gd", "countLabel": "suites" },
      { "id": "check-sites", "label": "check() sites", "group": "suites",
        "kind": "tool", "tool": "count-check-sites", "countLabel": "check() call sites" },
      { "id": "git-log", "label": "Recent commits", "group": "tree",
        "kind": "tool", "tool": "git-log", "args": { "count": "5" } }
    ]
  },
  "template": false,           // true = unbound placeholder root; proof refuses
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
- The Legion bridge carries **every** pack tool — arg-taking and
  subdir-cwd included — through one substitution path
  (`substituteTemplate`): declared args only, patterns enforced,
  raw argv appending refused for bridged tools, cwd escape-checked
  against the pack root at run time.
- Inventory `tool` items must reference read-class tools (the proof
  is read-only); their arg values are pattern-checked at validation.
- Commands are argv templates. `{arg}` placeholders must be declared
  with a regex the substituted value must match — flag smuggling and
  path escapes are rejected before anything spawns.
- Tool `cwd` must resolve inside the pack root; argv[0] may not
  contain a `..` segment. `~/` in root/argv[0] expands at load.
- Validation errors are named (`pack.tools[2].class: …`); a malformed
  pack fails loudly, never silently defaults.

## CLI

- `ra pack list [--json]` — packs, tool/suite/inventory counts, invalid packs
- `ra pack show <name> [--json]` — full pack + resolved root + read-only Legion tools
- `ra pack validate [<name>]` — schema gate (exit 1 on any failure)
- `ra pack proof [<name>] [--port N]` — generalised inventory proof (below)
- `ra pack init <dir> [--name NAME] [--packs-dir DIR]` — scaffold a pack + RA.md from the detected layout (below)

## Shipped packs (2026-12-04, from inspected layouts)

| Pack | Root | Tools (read/total) | Scoped suites | Battery |
|---|---|---|---|---|
| mmorpg | `~/workspace/projects/mmorpg` | 7/9 | py-suite, go-test | `python3 server/run_battery.py --skip-soak` |
| zaryville | `~/workspace/projects/zaryville` | 6/7 | godot-suite (85 suites) | headless loop over `tests/test_*.gd`, TESTS: lines |
| fuse-racers | `~/workspace/projects/fuse-racers` | 6/7 | godot-suite (65 suites), battery-filter | `bash tests/run_battery.sh` |
| erathia | `~/workspace/projects/heroes-clone` | 6/6 | luau-tests, rf-tests | luau run_tests + rf tests |
| ts-saas-template | placeholder (template) | 3/4 | ts-test, typecheck | `bunx tsc --noEmit && bun test` |

## Generalised inventory proof

`ra pack proof <pack>` executes the pack's `inventory` spec
read-only through the Legion: one tool task per item (glob → file
list + count, tool → counter output, read → evidence head), one
scout per group, a cross-check over the scouts' compressed returns,
and a docs report — vs a single-agent baseline whose verify step
re-reads the raw evidence (no compressed-return layer; that
asymmetry is the measured token law). Counts in the report come
from tool-worker artifacts, never LLM prose. The fleet tree is
snapshotted before/after (HEAD + porcelain sha256,
`git --no-optional-locks`); template packs and packs without an
inventory spec are refused by name.

Results 2026-12-04 (recorded lanes; full artifacts
`benchmarks/fleet-pack-proof-<pack>-2026-12-04.md`):

| Pack | Inventory | Baseline | Legion | Δ |
|---|---|---|---|---|
| mmorpg | 46 py suites · 1,314 check() · 3 go files · 29 func Test · 31 gd | 4,482 | 2,080 | −54% |
| zaryville | 85 gd suites · 7,776 check() sites · 478 gd files | 1,652 | 1,491 | −10% |
| fuse-racers | 65 gd suites · 4,589 check() sites · 409 gd files | 1,542 | 1,434 | −7% |
| erathia | 21 luau files · 16 shared modules · 3 test files · 2,173 assertion sites | 1,382 | 1,557 | +13% |

Erathia's small tree honestly shows the Legion overhead exceeding
the saving — scoped packets win when evidence is large or split.
All four fleet trees snapshot-identical before/after. The live
fleet pilot stays gated on live self-hosting numbers + the
director's project pick. Board proof:
`docs/assets/ra-board-pack-proof-zaryville-2026-12-04.png` (baseline
lead 8 subagents + Legion lead 12 subagents expanded: glob/counter
tool workers, per-group scouts, cross-check, docs).

## Scaffolding: `ra pack init` + RA.md

`ra pack init <dir>` detects the layout — Godot (`project.godot` +
tests dir), Go (`go.mod`), TypeScript (package.json: runner from
lockfile, test/typecheck scripts, eslint + typescript deps),
Luau/Rojo (`*.luau` + `default.project.json`), Python (`test_*.py`)
— and writes `packs/<name>.json` plus an `RA.md` project brief in
the tree (test commands, claim rules, visual-proof law, detected
notes). Commands are derived from what exists, never assumed:
eslint is only declared when a config/dep is present, typecheck
only with TypeScript, the Godot battery only with a tests dir.
Init refuses to overwrite an existing pack file or RA.md. RA.md is
the Legion lead's brief; where a tree also carries AGENTS.md, that
stays the human/crew brief — keep the two consistent. The
`ts-saas-template` pack is the hand-bound alternative for the
director's SaaS: bind its root, or run init on the real tree.

## Adoption state (P5.3 prep, 2026-12-04)

Each fleet pack has an adoption bundle in `docs/adoption/<pack>/`:
`RA.md` (rendered from the shipped pack via `renderRaMd` over a
pack-derived layout, spot-checked read-only against the fleet
tree), `pack.json` (byte-identical copy of `packs/<pack>.json`),
and `LANDING.md` (the fleet crew's claim-first landing checklist).
RA never writes into a fleet tree directly — the owning crew
claims its tree, copies `RA.md` to the repo root, runs
`ra pack validate` + `ra pack proof`, commits by explicit path,
and reports numbers back. Bundle/pack drift is pinned by
`ra/tests/adoption-meta-watch.test.ts` (byte-identity + validation
+ brief contents).

| Pack | Bundle | State |
|---|---|---|
| mmorpg | `docs/adoption/mmorpg/` | bundle ready, awaiting fleet crew |
| zaryville | `docs/adoption/zaryville/` | bundle ready, awaiting fleet crew |
| fuse-racers | `docs/adoption/fuse-racers/` | bundle ready, awaiting fleet crew |
| erathia | `docs/adoption/erathia/` | bundle ready, awaiting fleet crew |
| ts-saas-template | — | template (unbound root; no bundle until bound or `ra pack init` runs on the real tree) |

