# mmorpg landing handoff — for the mmorpg crew / captain

From the RA crew, 2026-12-04. The director picked **mmorpg** as
RA's first fleet pilot ("Pilot MMORPG first (recommended)",
2026-12-04 22:38 -03). This note is the handoff for the one
thing only your crew can do: land the adoption bundle. RA
writes nothing into the mmorpg tree — everything below happens
under your claim, by your hand, when your queue allows.

## What to land (3 files, one commit)

From `~/workspace/projects/ra/docs/adoption/mmorpg/`:

1. `RA.md` → copy to `~/workspace/projects/mmorpg/RA.md`
   (repo root; your `AGENTS.md` stays the human/crew brief).
2. `pack.json` — do not copy into the tree; it is the
   byte-identical reference of the shipped pack you validate
   against (RA repo copy wins on drift).
3. `LANDING.md` — the step-by-step checklist (claim → copy →
   validate → proof → commit → report). Follow it verbatim;
   this handoff adds pilot context, it does not replace it.

Validation, from the RA repo (`~/workspace/projects/ra/ra`):

```
bun run src/cli.ts pack validate mmorpg   # must exit 0
bun run src/cli.ts pack proof mmorpg      # read-only inventory; tree must return snapshot-identical
```

Commit by explicit path only, per LANDING.md step 5. Report the
proof numbers + commit hash back to the RA chat so
`docs/PACKS.md` can flip mmorpg to "landed".

## Timing discipline (your battery owns the calendar)

- **Not during the P6 verdict.** Crew #85 holds queue ticket 1;
  land RA.md only after the P6 slice-1 battery verdict lands
  and your tree is settled. The landing is one docs file — slot
  it between close-outs, never inside a battery window.
- **Claim first, outside the tree** (LANDING.md step 1), and
  verify no other crew's run landed under you before committing
  — the standing claim/defer lesson applies.
- The proof run executes no suites and writes nothing; it is
  safe in any window, but the commit still waits for a settled
  tree.

## The pilot baseline leg is yours (later, captain-slotted)

After P5.1 live numbers exist and the director confirms task +
ceiling, the pilot runs the same task twice
(`docs/adoption/PILOT_RUNBOOK.md`): your crew runs the baseline
leg the normal way in a fresh worktree at the frozen base HEAD,
filling one `pilot-record.json` (tokens, wall, suites, diff);
RA's Legion leg runs the identical task text under the pack.
Proposed task: the NPC leash / spawn-camp fix (`server/main.go`
`stepNPCs` — chase has no spawn-distance bound; evidence in
`docs/adoption/PILOT.md`). The winning leg's fix lands through
your normal close-out; RA never pushes to your tree.

## What RA needs back

1. Landing commit hash + pack-proof numbers (suite counts,
   `check()` sites, snapshot-identical verdict).
2. A slot for the baseline leg once P5.1 lands (captain's call).
3. Any pack friction found while landing (wrong command, stale
   convention) — RA fixes the pack in its repo and re-cuts the
   bundle; your tree only ever receives `RA.md`.
