# zaryville — RA adoption landing checklist

For the zaryville crew. RA proposes; your crew lands. RA never
writes into the zaryville tree directly — this bundle
(`~/workspace/projects/ra/docs/adoption/zaryville/`) is the
proposal, and every write below happens under your claim, by your
hand.

Bundle contents: `RA.md` (Legion lead brief, rendered from the
shipped `zaryville` pack), `pack.json` (byte-identical copy of
`packs/zaryville.json` in the RA repo — the pack you validate
against; if the two ever drift, the RA repo copy wins and this
bundle is re-cut), and this checklist.

## Landing steps

1. **Claim the tree first.** File your claim record under
   `~/workspace/goals/ra-relic-agent-evolution-programme/hidden_files/claims`
   (outside the tree) before touching anything. Pack scope rule:
   "Claim the tree before editing; check the running-crew list
   before any dispatch (chat crews and build-loop crews collide
   otherwise); verify no loop run landed under you before
   committing." Check the running-crew list first — the build
   loop counts as a crew.
2. **Copy the brief.** Copy `RA.md` from this bundle to the repo
   root: `~/workspace/projects/zaryville/RA.md`. If the tree
   already carries an `AGENTS.md`, keep the two consistent —
   `AGENTS.md` stays the human/crew brief, `RA.md` is the Legion
   lead's.
3. **Validate the pack.** From the RA repo run
   `ra pack validate zaryville` — it must exit 0. This checks the
   pack schema (tool classes, arg patterns, suite commands, claim
   rules), not your tree.
4. **Prove read-only.** Run `ra pack proof zaryville`. The proof
   inventories the tree through read-class tool workers only
   (85 `godot/game/tests/test_*.gd` suites, `check()` sites,
   GDScript count, git HEAD/log) and snapshots HEAD + porcelain
   before/after — your tree must come back snapshot-identical.
   No suite executes in the proof.
5. **Commit by explicit path.** Stage only the brief:
   `git add RA.md && git commit -m "Adopt RA project brief (P5.3)" -- RA.md`
   in `~/workspace/projects/zaryville`, then push through the API
   mirror script as usual (the mirror cannot carry file
   deletions — this adoption adds one file, so no squash needed).
   Never stage other files in the adoption commit.
6. **Report numbers.** Report the proof numbers (suite count,
   `check()` sites, snapshot-identical verdict) and the commit
   hash back to the RA crew so `docs/PACKS.md` can flip zaryville
   from "bundle ready, awaiting fleet crew" to "landed".

## What adoption changes (and does not)

- RA's Legion can now work the tree through the pack's tool
  workers: scoped suite `godot-suite` (one headless GDScript
  suite under `godot/game/tests/`, verdict is its `TESTS:` line),
  full battery = headless loop over every `tests/test_*.gd` from
  `godot/game`, gated by the quiet-box rule (20s polls +
  fire-moment recheck; strict godot/xvfb/pytests=0 + load1<1.0).
  A run with no `TESTS:` line is unproven.
- Nothing about your test discipline changes: scoped while
  iterating, full battery before close-out, visual proof on
  every report graded harshly, pushes via the API mirror.
- The pack is data in the RA repo. If a command or convention
  changes, edit `packs/zaryville.json` there and re-run
  `ra pack validate zaryville`; the bundle copy is refreshed
  from it.
