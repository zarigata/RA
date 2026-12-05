# Fleet pilot — design for the director's pick (P6.2)

Status: **project decided; task + ceiling proposed below.** No
fleet tree has been written to. RA proposes; the director
decides; the owning fleet crew lands under its own claim.

## Director decision (recorded 2026-12-04)

- **2026-12-04 22:38 -03 — "Pilot MMORPG first (recommended)"**
  (director tap on the pilot-pick options). Pilot project =
  **mmorpg**. Rollout order after a green pilot stays
  zaryville → fuse-racers → erathia (boundary-gated).
- Task class: the recommendation below (scoped bug-fix with test
  pin, candidate 1) is the proposed pick — director confirmation
  still open.
- Spend ceiling: proposed below in lane-window terms
  (PROVISIONAL until P5.1 gateway caps land) — director
  confirmation still open.

Board state at pilot-prep (live stores, 2026-12-04): 100
profiles, smoke 2197/2197, Opus 5 profile ready for the
leverage lane, no live runs yet — the pilot is what turns the
trend brass.

![Board at pilot-prep](../assets/ra-board-pilotprep-2026-12-04.png)

## Readiness ranking (recorded-lane pack proofs, 2026-12-04)

Pack proofs ran a read-only test-suite inventory through Legion vs
a single-agent recorded baseline (`benchmarks/RESULTS.md`); every
fleet tree came back snapshot-identical (HEAD + porcelain sha256).
LLM lanes were recorded, not live — these deltas rank readiness,
they are not live quality claims.

| Rank | Project | Pack proof delta (Legion vs baseline) | Why this rank |
|---|---|---|---|
| 1 | **mmorpg** | 4,482 → 2,080 tok (**−54%**) | Biggest proven delta; richest pack (9 tools: Go + GDScript + Python suites); evidence is large and split across groups, where Legion's tool-first routing wins most |
| 2 | zaryville | 1,652 → 1,491 tok (**−10%**) | Large tree (85 suites / 7,776 check() sites); modest delta — scout overhead eats more of the win |
| 3 | fuse-racers | 1,542 → 1,434 tok (**−7%**) | Same shape as zaryville, smaller margin |
| 4 | erathia | 1,382 → 1,557 tok (**+13%**) | Legion *loses* on the 21-Luau-file tree — scout/cross-check overhead dominates at this size. Honest boundary: small trees stay single-agent until live numbers say otherwise |

## Recommendation

**First pilot: mmorpg.** Biggest recorded delta, richest tool
pack, and its battery discipline (scoped suites while iterating,
full battery before close-out, quiet-box rules) is already encoded
in the pack. If Legion cannot win live on mmorpg, it will not win
anywhere yet — that makes it the sharpest test.

## Task class (proposed: scoped bug-fix with test pin)

A real open defect in one subsystem; Legion lead decomposes
(scout locates, builder fixes, critic reviews), scoped suite
green, full battery before close-out. Closest to everyday crew
work, and the sharpest live test of the recorded −54% claim.
(The two lower-risk classes from the design draft — live
inventory/drift audit, content/data addition — remain available
if the director prefers a gentler first run.)

## Candidate tasks (verified read-only against the mmorpg tree, 2026-12-04)

Scouted read-only (grep/read only; no test runs — MMORPG crew #85
owns the P6 battery verdict under queue ticket 1). Every
candidate avoids P6 vault-entrance close-out scope. Ranked:

### 1. PRIMARY — NPC leash: dragged automaton camps the player spawn

- **Defect (still real):** the NPC brain chases the nearest
  living player within 12 m with **no leash** — a player can drag
  a mob arbitrarily far from its spawn (including onto the player
  spawn), where it then aggros fresh spawns; return home is only
  via 1.0 m/s wander re-picks. Evidence: `server/main.go:206`
  (`npcAggroRange = 12.0`), `server/main.go:3558` (`stepNPCs` —
  target selection by distance only, no spawn-distance bound),
  `server/main.go:210` (`npcChaseSpeed = 3.5`),
  `server/main.go:211` (`npcWanderSpeed = 1.0`),
  `server/main.go:212` (`npcWanderRadius = 5.0` — wander is
  spawn-bound, chase is not). The spawn automaton sits ~20 m from
  player spawn (`server/main.go:1976`), inside drag range.
- **Scope fence:** `server/main.go` `stepNPCs` + the NPC
  constants block (~lines 200–215) + one new test file. The task
  statement names the defect + the bar (a dragged mob must not
  camp/aggro at player spawn; normal chase/attack/respawn
  behaviour unchanged), not the mechanism — both legs choose
  their own fix (leash radius, spawn grace, or both).
- **Test pin shape:** new Go unit test (`server/npc_leash_test.go`,
  in-package like `server/island_test.go`): build a minimal world
  (one zone, one NPC, players at spawn + dragged positions), step
  the brain, assert no attack on a spawn-standing player after a
  drag, and assert ordinary chase still engages in range. Parity:
  `go test ./...` + scoped `server/test_chat_npc.py` + full
  battery via queue ticket.
- **Blast radius:** the brain is shared with dungeon NPCs
  (`server/main.go:383`) — the fence must keep dungeon chases
  intact (per-zone or radius-aware bound); the pin covers the
  world-zone case and the battery covers the rest. Player-facing
  defect, everyday crew shape, fast deterministic pin. **This is
  the recommended pilot task.**

### 2. FALLBACK — Oasis S4 leg flake hardening (test-only)

- **Defect (still real):** `server/test_regions3.py` S4 Oasis leg
  reads quest-talk/accept results after a fixed `time.sleep(0.3)`
  + single drain (`server/test_regions3.py:441` region) — the
  classic load-flake shape on this shared 1.5-CPU VM; the same
  file already uses poll-until-condition loops elsewhere (husk
  poll, 8 s deadline).
- **Scope fence:** `server/test_regions3.py` only — convert the
  fixed-sleep reads to deadline polls; no game code touched.
- **Test pin shape:** the suite itself, run scoped repeatedly
  under load; parity = same checks, same assertions, no retries
  that mask real failures (poll reads state, never re-sends).
- **Blast radius:** minimal. Ranked second because a test-only
  change measures Legion's editing economy but not its
  defect-fixing judgement.

### 3. Chunk residency breaks the ≤25 law (defer until P6 verdict lands)

- **Defect (still real):** `docs/ONE_ISLAND.md:213` law: ≤25
  chunks resident. The builders load at 400 m and unload at
  480 m on a 160 m grid (`godot/scripts/island_meadows.gd:29`
  and five sibling builders) — geometry alone puts 29–32 chunk
  centres inside 480 m, so the hysteresis band holds residency
  above the law (matches the recorded 23–29 forest-pocket
  residual).
- **Scope fence:** the shared `LOAD_R`/`UNLOAD_R` constants in
  six `godot/scripts/island_*.gd` builders (thornwild's 40 m
  scatter cells are a separate system) + residency stats in
  `godot/scripts/main.gd`.
- **Test pin shape:** headless Godot route run asserting
  `resident_chunks ≤ 25` across biome borders (IROUTE/CINDERSTAT
  lines already print it) + capture proof that tighter unload
  does not pop visibly.
- **Blast radius:** visual (pop-in risk), proof is heavier, and
  the fence touches `island_emberscar.gd` — P6's biome. Ranked
  third; revisit after the P6 verdict.

**Verified dead:** `test_content_pack7.py` missing from the
battery runner — no longer true; it is listed at
`server/run_battery.py:78`. Struck from the candidate list.

## Proposed spend ceiling (PROVISIONAL until P5.1 caps land)

In lane-window terms (provisional caps per `docs/PROVIDERS.md`:
leverage 5h/2M tok/400 req, volume 1h/5M/2000):

- **Legion leg total ≤ 25% of one leverage window (≤500k tok)
  + ≤ 50% of one volume window (≤2.5M tok)**, leverage spent on
  synthesis/critic-final only; scouts/builders on volume.
- The router enforces before spawn (`paceWave` + spawn budgets):
  a leg that would exceed the ceiling queues to reset or stops
  with a named denial — a denial ends the leg and is published,
  never retried around.
- Baseline leg ceiling: none (fleet crew's normal spend is the
  comparator), but its tokens are recorded the same way.
- Re-cut from real gateway caps the moment P5.1 probe folds them
  into the ledger (`capSource: gateway`).

## Measurement protocol

Same task, two runs, one verdict:

- **Baseline:** a single-agent crew run (today's fleet pattern) on
  the picked task, in a worktree at the same base commit.
- **Pilot:** RA Legion lead under the mmorpg pack on the identical
  task text, same base commit, claims + worktrees honoured.
- **Measured:** total tokens (provider-reported, per lane),
  wall-clock, cost (price-table labelled), scoped-suite result,
  full-battery result, files touched, defects found by the critic
  pass. Both runs publish numbers in `benchmarks/RESULTS.md` with
  honesty labels (live lanes, model + profile per lane).
- **Success bar (all three):** (a) Legion tokens ≤ baseline
  tokens; (b) test parity — every suite the baseline leaves green
  stays green, battery verdict identical; (c) no out-of-scope
  writes (tree diff confined to the task's declared scopes).
- **Wall-clock is reported, not gated** — recorded proofs lost
  wall-clock while winning tokens; the live verdict states both.

## Abort criteria

Stop the pilot and publish the failure if any of these fire:

- A write lands outside the declared scopes, or a fleet tree is
  touched without a claim record.
- The full battery goes red on the pilot branch where the
  baseline branch is green, and one repair round does not restore
  parity.
- Lane spend exceeds the pre-agreed ceiling (set in lane windows
  before spawn; the router queues or denies rather than blowing a
  window — a denial is a stop, not a retry loop).
- Live numbers contradict the recorded delta by >2× in the wrong
  direction (tokens ≥ 2× baseline) — the recorded proof is then
  re-labelled and the pilot design re-cut before any rollout.

## Rollout order after a green pilot

mmorpg → zaryville → fuse-racers → erathia (erathia only if live
numbers move its boundary; otherwise it stays single-agent with
pack tool workers for inventories). Each rollout repeats the
protocol at smaller scale (one task class, parity bar) — no
project inherits mmorpg's verdict.

## Decisions: settled and open

1. **Project: mmorpg** — decided 2026-12-04 (above).
2. **Task: candidate 1 (NPC leash)** — proposed; director
   confirmation open (fallback: candidate 2).
3. **Ceiling: ≤25% leverage window + ≤50% volume window** —
   proposed above; director confirmation open.
4. **Baseline: fresh crew run** on the identical task text (the
   runbook's default — recorded numbers from a different task
   would not be a controlled comparator).

Entry gates before anything runs: P5.1 live numbers landed
(working feverdream token → probe → bench cells), mmorpg RA.md
landed by the mmorpg crew (`docs/adoption/mmorpg/LANDING.md` +
`LANDING_HANDOFF.md`), task + ceiling confirmed, and the P6
battery verdict landed (the pilot never jumps the battery
queue). Execution sequence: `docs/adoption/PILOT_RUNBOOK.md`.
