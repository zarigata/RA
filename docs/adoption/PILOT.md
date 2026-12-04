# Fleet pilot — design for the director's pick (P6.2)

Status: **proposal only.** No fleet tree has been written to, and
none will be until the director picks the project + task class and
the P5.1 live numbers exist. RA proposes; the director decides;
the owning fleet crew lands under its own claim.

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

## Task class shortlist (director picks one)

1. **Scoped bug-fix with test pin** — a real open defect in one
   subsystem; Legion lead decomposes (scout locates, builder fixes,
   critic reviews), scoped suite green, full battery before
   close-out. Closest to everyday crew work.
2. **Test-suite inventory + drift audit** — the proven pack task,
   live: inventory counts vs the recorded proof, drift named.
   Lowest risk, measures live-vs-recorded honesty directly.
3. **Content/data addition** — e.g. a new quest/NPC data entry with
   validation suites. Exercises write paths + worktree isolation
   without touching engine code.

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

## What the director is being asked to decide

1. Project (recommended: mmorpg) and task class (1/2/3 above, or
   a named real task).
2. Lane-spend ceiling for the pilot (default: one volume window +
   leverage for synthesis only, per `docs/PROVIDERS.md`).
3. Whether the baseline run is a fresh crew run or the last
   comparable crew task's recorded numbers.

Entry gates before anything runs: P5.1 live numbers landed
(working feverdream token → probe → bench cells), mmorpg RA.md
landed by the mmorpg crew (`docs/adoption/mmorpg/LANDING.md`),
and this pick recorded in ROADMAP P6.2.
