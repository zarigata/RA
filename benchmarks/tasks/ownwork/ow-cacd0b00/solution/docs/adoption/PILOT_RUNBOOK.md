# Fleet pilot runbook — mmorpg (P6.2 execution sequence)

The exact sequence for the first live fleet pilot. Design +
candidates + ceiling live in `docs/adoption/PILOT.md`; this file
is the operator script. Nothing here runs until every entry
gate is green:

- [ ] P5.1 live numbers landed (feverdream probe → model map →
      bench cells; gateway caps folded into the usage ledger)
- [ ] mmorpg RA.md landed by the mmorpg crew
      (`docs/adoption/mmorpg/LANDING.md` + `LANDING_HANDOFF.md`)
- [ ] Director confirmed task (proposed: candidate 1, NPC leash)
      + ceiling (proposed: ≤25% leverage window + ≤50% volume)
- [ ] MMORPG P6 battery verdict landed (the pilot never jumps
      the battery queue; both legs' batteries take queue tickets)

## 0. Freeze the task (identical for both legs)

Write the task statement once, to a file both legs consume
verbatim (`pilot-task.md`, kept with the run records):

- Defect statement + observable bar (what must be true after),
  scope fence (files that may change), suites that must stay
  green, and the pin requirement (a new/changed test that fails
  on the unfixed code). No solution mechanism prescribed.
- Record `BASE_HEAD` = mmorpg `main` HEAD at freeze time. Both
  legs start from this exact commit in fresh worktrees:

```
git -C ~/workspace/projects/mmorpg worktree add ~/workspace/builds/mmorpg-pilot-baseline <BASE_HEAD>
git -C ~/workspace/projects/mmorpg worktree add ~/workspace/builds/mmorpg-pilot-legion <BASE_HEAD>
```

## 1. Baseline leg (mmorpg crew, normal pattern)

The fleet crew runs the task the way it runs every task —
claim, scoped suites while iterating, battery before close-out —
inside the baseline worktree, under its own claim. The only
pilot-specific duty is the record: fill `pilot-record.json`
(baseline) with

- `task_sha256` (of `pilot-task.md`), `base_head`, leg = baseline
- tokens by lane (captain-reported session accounting, labelled
  `provenance: captain-reported`), wall-clock seconds
- scoped suites run + verdicts; battery ticket id + verdict
- `git diff --name-only <BASE_HEAD>` file list; commit hashes
- pin test name + proof it fails on unfixed code (run it against
  `BASE_HEAD` code once, record the failure)

Battery discipline: the baseline battery takes a single-flight
queue ticket like any other; the pilot never runs a battery
outside its queue slot, and never during another crew's slot.

## 2. Legion leg (RA crew)

### 2a. Author the pilot workflow — DONE 2026-12-05 (live-readiness)

`workflows/pilot-fix.ts` is authored and recorded-proven
(`ra/tests/pilot-fix-workflow.test.ts`): scout (git status tool +
agent reads the fence) → pre-fix pin test (pack `go-test`,
write-class suite tool) → builder (volume lane, scope-claimed to
the fence, edits in place inside this leg's dedicated worktree)
→ fence gate (`git diff` vs the fence; violation stops the run
by name) → post-fix test → branch on the test outcome → critic
reviews the diff against the fence → planner synthesis verdict
(leverage lane only there). Recorded proof on a synthetic
mini-repo: pin red pre-fix → builder fix inside fence → fence
gate pass → pin green → verdict; a fence-violation fixture is
caught and stops the run. Per-step budgets sum to 760k of the
3M workflow budget (the ≤25% leverage + ≤50% volume ceiling).

Pack tools execute in the pilot worktree, not the mmorpg main
tree: `--cwd` with `--pack` binds the pack root to the worktree
(`packRootOverride`, live-readiness).

```
cd ~/workspace/projects/ra/ra
bun run src/cli.ts workflow validate pilot-fix
bun run src/cli.ts workflow run pilot-fix --pack mmorpg --dry-run --json --input task="$(cat pilot-task.md)" --input 'fence=["server/main.go","server/npc_leash_test.go"]' --input fixFile=server/main.go
bun run src/cli.ts workflow run pilot-fix --pack mmorpg --cwd ~/workspace/builds/mmorpg-pilot-legion --input task="$(cat pilot-task.md)" --input 'fence=["server/main.go","server/npc_leash_test.go"]' --input fixFile=server/main.go
```

The recorded-lane run must complete with the plan inside the
ceiling before any live spend. A dry-run plan that exceeds the
ceiling is re-cut, never run. (The fence above is candidate 1's;
the frozen task file is authoritative.)

### 2b. Live run (usage-paced)

```
bun run src/cli.ts usage --json > /tmp/pilot-usage-before.json
bun run src/cli.ts workflow run pilot-fix --pack mmorpg --live --cwd ~/workspace/builds/mmorpg-pilot-legion --input task=pilot-task.md --json
bun run src/cli.ts usage --json > /tmp/pilot-usage-after.json
bun run src/cli.ts cost --session --json
```

The usage-aware router paces spawns against lane windows; a
named denial (exit 5) stops the leg — it is published as the
result, never retried around. Fill `pilot-record.json` (legion)
from the workflow run record (`~/.ra/workflows/runs/`) + the
usage deltas: tokens by lane (`provenance: provider-reported`),
wall-clock, suites + verdicts, diff file list, critic findings.

### 2c. Fence + parity checks (both legs, same commands)

```
git -C ~/workspace/builds/mmorpg-pilot-legion diff --name-only <BASE_HEAD>
git -C ~/workspace/builds/mmorpg-pilot-baseline diff --name-only <BASE_HEAD>
```

Every listed path must sit inside the task fence. Scoped suites
per the pack (`python3 server/{suite}`, `go test ./...` in
`server/`), then the full battery
(`python3 server/run_battery.py --skip-soak`) under a queue
ticket in a quiet-box window. The pin test runs against
`BASE_HEAD` code (must fail) and leg code (must pass).

## 3. Scoring (all three, or the pilot fails)

1. **Tokens:** Legion total ≤ baseline total (per-lane table
   published; provenance labels kept — captain-reported vs
   provider-reported is stated, not smoothed over).
2. **Test parity:** every suite green on the baseline leg is
   green on the Legion leg; battery verdicts identical.
3. **No out-of-scope writes:** both diffs confined to the fence;
   claims + worktrees honoured throughout.

Wall-clock is reported, not gated. Defects the critic caught
that the baseline missed (or vice versa) are named in the
report either way.

## 4. Abort criteria (binding; from PILOT.md)

Stop the leg and publish the failure if: a write lands outside
the fence or without a claim; the battery goes red on one leg
where the other is green and one repair round does not restore
parity; lane spend would exceed the ceiling (router denial =
stop); live tokens run ≥2× baseline (recorded proof re-labelled,
design re-cut before any rollout).

## 5. Publish (win or lose)

- `benchmarks/RESULTS.md` gains a "Fleet pilot — mmorpg (live)"
  section: both legs' tables (tokens/lane, wall, cost labelled,
  suites, battery verdicts, files), the three-part verdict, and
  honesty labels (live lanes, model + profile per lane, token
  provenance per leg).
- The winning leg's fix lands in mmorpg through the mmorpg
  crew's normal close-out (their claim, their push); the losing
  worktree is discarded. RA writes nothing into the mmorpg tree.
- `docs/PACKS.md` adoption state for mmorpg flips to the pilot
  verdict; ROADMAP P6.2 ticks the pilot item with the numbers.
- Board screenshot of the Legion leg's tree + lane strip
  attached to the report (seeded-vs-live labelled honestly).
