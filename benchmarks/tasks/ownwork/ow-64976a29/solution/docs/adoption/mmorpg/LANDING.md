# mmorpg — RA adoption landing checklist

For the mmorpg crew. RA proposes; your crew lands. RA never writes
into the mmorpg tree directly — this bundle
(`~/workspace/projects/ra/docs/adoption/mmorpg/`) is the proposal,
and every write below happens under your claim, by your hand.

Bundle contents: `RA.md` (Legion lead brief, rendered from the
shipped `mmorpg` pack), `pack.json` (byte-identical copy of
`packs/mmorpg.json` in the RA repo — the pack you validate against;
if the two ever drift, the RA repo copy wins and this bundle is
re-cut), and this checklist.

## Landing steps

1. **Claim the tree first.** File your claim record under
   `~/workspace/goals/ra-relic-agent-evolution-programme/hidden_files/claims`
   (outside the tree) before touching anything. Pack scope rule:
   "Claim the tree before editing; disjoint scopes parallel,
   overlapping serialise; verify no other crew's run landed under
   you before committing; push per verified batch."
2. **Copy the brief.** Copy `RA.md` from this bundle to the repo
   root: `~/workspace/projects/mmorpg/RA.md`. If the tree already
   carries an `AGENTS.md`, keep the two consistent — `AGENTS.md`
   stays the human/crew brief, `RA.md` is the Legion lead's.
3. **Validate the pack.** From the RA repo run
   `ra pack validate mmorpg` — it must exit 0. This checks the
   pack schema (tool classes, arg patterns, suite commands, claim
   rules), not your tree.
4. **Prove read-only.** Run `ra pack proof mmorpg`. The proof
   inventories the tree through read-class tool workers only
   (46 `server/test_*.py` suites, `check()` sites, 3 Go test files,
   GDScript count, battery runner head, git HEAD/log) and
   snapshots HEAD + porcelain before/after — your tree must come
   back snapshot-identical. No suite executes in the proof.
5. **Commit by explicit path.** Stage only the brief:
   `git add RA.md && git commit -m "Adopt RA project brief (P5.3)" -- RA.md`
   in `~/workspace/projects/mmorpg`. Never stage other files in
   the adoption commit.
6. **Report numbers.** Report the proof numbers (suite counts,
   `check()` sites, snapshot-identical verdict) and the commit
   hash back to the RA crew so `docs/PACKS.md` can flip mmorpg
   from "bundle ready, awaiting fleet crew" to "landed".

## What adoption changes (and does not)

- RA's Legion can now work the tree through the pack's tool
  workers: scoped suites `py-suite`
  (`python3 server/{suite}`) and `go-test` (`go test ./...` in
  `server/`), full battery `python3 server/run_battery.py --skip-soak`
  (quiet-box window required — isolated ports do not isolate CPUs
  on this VM).
- Nothing about your test discipline changes: scoped while
  iterating, full battery before close-out, online two-player
  tests skipped by director order, server binary at
  `~/workspace/builds/mmorpg/mmorpg-server` (never `/tmp`).
- The pack is data in the RA repo. If a command or convention
  changes, edit `packs/mmorpg.json` there and re-run
  `ra pack validate mmorpg`; the bundle copy is refreshed from it.
