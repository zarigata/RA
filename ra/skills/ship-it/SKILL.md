---
name: ship-it
description: The verify-commit-push checklist — tests green with numbers, diff reviewed, docs current, small commits pushed — so finished work never sits unshipped or unproven.
when-to-use: Work is believed finished and about to be committed, pushed, released, or handed over.
---

# Ship it

## Purpose

"Done" has failure modes: tests never actually ran, the diff contains a
debug file, the docs describe last week's behaviour, the commit sits
unpushed on one machine. Ship-it is the short checklist that closes
those gaps in order, with evidence at each step. It is deliberately
unexciting; shipping should be.

The work to ship: $ARGUMENTS

## When to use

- Before committing or pushing any non-trivial change.
- Before a release, a handover, or telling a human "it is ready".
- After a long session, when nobody remembers exactly what changed.

Do not use it to rush: if a step fails, the checklist stops there. A
red test or an unreviewed diff is information, not an obstacle to
route around.

## Method

1. **Read the whole diff.** Every file, every hunk. Look for debug
   output, commented-out code, accidental files, secrets, and changes
   you do not remember making. If a hunk cannot be explained, it does
   not ship.
2. **Run the tests that cover the change — then the wider suite.**
   Exact numbers from the actual run. Scoped runs are labelled scoped;
   a partial battery is never reported as a full green. Flakes are
   named as flakes with their evidence, not silently re-run away.
3. **Check the surfaces a human will touch.** Run the command, open
   the page, take the screenshot. Help text, error messages, and exit
   codes match the behaviour you just changed.
4. **Update the docs in the same change.** README, changelog, the
   design doc that describes this area. Docs updated "later" describe
   a product that no longer exists.
5. **Commit small and say why.** One logical change per commit; the
   message states the reason and the proof (test counts), not just the
   what. Never commit generated junk, credentials, or another crew's
   in-progress files.
6. **Push and verify the remote.** Finished work never sits unpushed.
   Confirm the remote head equals your local head after pushing; a
   push that "probably worked" is not verified.
7. **Report with residuals.** What shipped, the proof numbers, and
   what is knowingly left: weak spots, follow-ups, the gate only a
   human can clear. Honest residuals are part of the deliverable.

## Anti-patterns

- Committing everything in the tree because sorting it out is tedious.
- "Tests pass" from memory, from a run before the last edit, or from
  a scoped run presented as the battery.
- Force-pushing over someone else's work, or pushing to a shared
  branch without checking what landed while you worked.
- Shipping the fix without the regression test that proves it.
- A changelog entry that claims more than the diff does.
- Declaring done while the only copy of the work lives on one disk.

## Done when

- [ ] The full diff was read and every hunk is explainable.
- [ ] Tests are green with exact counts from the final tree.
- [ ] Docs and changelog match the shipped behaviour.
- [ ] Commits are small, pushed, and the remote head is verified.
- [ ] The report names residuals and any human gate still open.
