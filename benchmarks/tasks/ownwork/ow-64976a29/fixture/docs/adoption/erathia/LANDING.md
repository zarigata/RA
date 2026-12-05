# erathia — RA adoption landing checklist

For the erathia crew. RA proposes; your crew lands. RA never
writes into the erathia tree directly — this bundle
(`~/workspace/projects/ra/docs/adoption/erathia/`) is the
proposal, and every write below happens under your claim, by your
hand. Note the pack root: the erathia tree lives at
`~/workspace/projects/heroes-clone` (pack name `erathia`, tree
dir `heroes-clone`).

Bundle contents: `RA.md` (Legion lead brief, rendered from the
shipped `erathia` pack), `pack.json` (byte-identical copy of
`packs/erathia.json` in the RA repo — the pack you validate
against; if the two ever drift, the RA repo copy wins and this
bundle is re-cut), and this checklist.

## Landing steps

1. **Claim the tree first.** File your claim record under
   `~/workspace/goals/ra-relic-agent-evolution-programme/hidden_files/claims`
   (outside the tree) before touching anything. Pack scope rule:
   "Claim the tree before editing; disjoint scopes parallel,
   overlapping serialise; verify no other crew's run landed
   under you before committing; push per verified batch."
2. **Copy the brief.** Copy `RA.md` from this bundle to the repo
   root: `~/workspace/projects/heroes-clone/RA.md`. If the tree
   already carries an `AGENTS.md`, keep the two consistent —
   `AGENTS.md` stays the human/crew brief, `RA.md` is the Legion
   lead's.
3. **Validate the pack.** From the RA repo run
   `ra pack validate erathia` — it must exit 0. This checks the
   pack schema (tool classes, arg patterns, suite commands,
   claim rules), not your tree.
4. **Prove read-only.** Run `ra pack proof erathia`. The proof
   inventories the tree through read-class tool workers only
   (Luau file counts, 3 `tests/*.luau` test files, assertion
   sites, Rojo project validation of `default.project.json`,
   git HEAD/log) and snapshots HEAD + porcelain before/after —
   your tree must come back snapshot-identical. No suite
   executes in the proof; Studio proof and deploy stay
   director-side gates on the Windows box.
5. **Commit by explicit path.** Stage only the brief:
   `git add RA.md && git commit -m "Adopt RA project brief (P5.3)" -- RA.md`
   in `~/workspace/projects/heroes-clone`. Never stage other
   files in the adoption commit.
6. **Report numbers.** Report the proof numbers (Luau counts,
   assertion sites, Rojo validation verdict, snapshot-identical
   verdict) and the commit hash back to the RA crew so
   `docs/PACKS.md` can flip erathia from "bundle ready, awaiting
   fleet crew" to "landed".

## What adoption changes (and does not)

- RA's Legion can now work the tree through the pack's tool
  workers: scoped suites `luau-tests`
  (`~/workspace/tools/luau/luau tests/run_tests.luau`) and
  `rf-tests` (`sh tests/run_rf_tests.sh` — write-class: it
  concatenates a combined chunk and deletes it after), full
  battery = both in sequence.
- Nothing about your test discipline changes: scoped while
  iterating, full battery before close-out, headless tests via
  the Luau CLI exercising the pure shared modules exactly as the
  Roblox server uses them, no Rojo binary on this VM (JSON +
  tree-path validation only; real Rojo sync is box-side).
- The pack is data in the RA repo. If a command or convention
  changes, edit `packs/erathia.json` there and re-run
  `ra pack validate erathia`; the bundle copy is refreshed
  from it.
