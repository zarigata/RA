# fuse-racers — RA adoption landing checklist

For the fuse-racers crew. RA proposes; your crew lands. RA never
writes into the fuse-racers tree directly — this bundle
(`~/workspace/projects/ra/docs/adoption/fuse-racers/`) is the
proposal, and every write below happens under your claim, by your
hand.

Bundle contents: `RA.md` (Legion lead brief, rendered from the
shipped `fuse-racers` pack), `pack.json` (byte-identical copy of
`packs/fuse-racers.json` in the RA repo — the pack you validate
against; if the two ever drift, the RA repo copy wins and this
bundle is re-cut), and this checklist.

## Landing steps

1. **Claim the tree first.** File your claim record under
   `~/workspace/goals/ra-relic-agent-evolution-programme/hidden_files/claims`
   (outside the tree) before touching anything. Pack scope rule:
   "Claim the tree before editing; a fresh worktree needs
   `.import` files + `.godot/` copied from main (verify the copy
   did not nest); a log with no TESTS line is unproven — re-run
   it." If you land from a fresh worktree, do the `.import` +
   `.godot/` copy and verify it did not nest (`.godot/.godot/`
   breaks compile-time GLB preloads).
2. **Copy the brief.** Copy `RA.md` from this bundle to the repo
   root: `~/workspace/projects/fuse-racers/RA.md`. If the tree
   already carries an `AGENTS.md`, keep the two consistent —
   `AGENTS.md` stays the human/crew brief, `RA.md` is the Legion
   lead's.
3. **Validate the pack.** From the RA repo run
   `ra pack validate fuse-racers` — it must exit 0. This checks
   the pack schema (tool classes, arg patterns, suite commands,
   claim rules), not your tree.
4. **Prove read-only.** Run `ra pack proof fuse-racers`. The
   proof inventories the tree through read-class tool workers
   only (65 `godot/tests/test_*.gd` suites, `check()` sites,
   GDScript count, git HEAD/log) and snapshots HEAD + porcelain
   before/after — your tree must come back snapshot-identical.
   No suite executes in the proof; in particular the two netcode
   suites never run concurrently, and the proof runs neither.
5. **Commit by explicit path.** Stage only the brief:
   `git add RA.md && git commit -m "Adopt RA project brief (P5.3)" -- RA.md`
   in `~/workspace/projects/fuse-racers`. Never stage other
   files in the adoption commit. The demo branch stays
   unpublished — adoption does not touch it.
6. **Report numbers.** Report the proof numbers (suite count,
   `check()` sites, snapshot-identical verdict) and the commit
   hash back to the RA crew so `docs/PACKS.md` can flip
   fuse-racers from "bundle ready, awaiting fleet crew" to
   "landed".

## What adoption changes (and does not)

- RA's Legion can now work the tree through the pack's tool
  workers: scoped suites `godot-suite` (one headless GDScript
  suite under `godot/tests/`, verdict is its `TESTS:` line) and
  `battery-filter` (`bash tests/run_battery.sh {filter}` from
  `godot/`), full battery `bash tests/run_battery.sh`.
- Nothing about your test discipline changes: scoped while
  iterating, full battery before close-out, track rules from
  step 104 (climb + drop ≥8 m, crossover/tunnel, timed hazard,
  alternate route, signature moment), gold pars re-proven after
  track changes.
- The pack is data in the RA repo. If a command or convention
  changes, edit `packs/fuse-racers.json` there and re-run
  `ra pack validate fuse-racers`; the bundle copy is refreshed
  from it.
