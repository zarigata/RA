---
name: refactor-safe
description: Refactor without changing behaviour — characterise first, move in small reversible steps, keep tests green after every step, never mix behaviour change into the refactor.
when-to-use: Restructuring, renaming, extracting, or untangling code that must keep doing exactly what it does today.
---

# Refactor safe

## Purpose

A refactor changes the shape of code, never its behaviour. The moment
behaviour changes inside a refactor, you can no longer tell which edit
broke what, and review becomes archaeology. Refactor-safe keeps the two
kinds of change separate and proves behaviour held at every step, so a
large restructure is a series of boring, reversible moves.

The refactor to make: $ARGUMENTS

## When to use

- Renaming, extracting, moving, or splitting code that works today.
- Untangling a module before adding a feature to it.
- Paying down structure that makes the next change expensive.

Do not use it to smuggle in a feature or a fix. If you find a bug
mid-refactor, note it, finish or park the refactor, then fix the bug as
its own change with its own test. Do not use it on code with no tests
and no way to run it — characterise first (step 2), or the refactor is
a rewrite wearing a safer name.

## Method

1. **State the invariant.** One sentence: what must be observably true
   before and after — same outputs, same errors, same files written,
   same exit codes. If you cannot state it, you are redesigning; use
   plan-first instead.
2. **Characterise before touching.** Run the existing tests covering
   the area and record exact numbers. Where coverage is thin, add
   characterisation tests that pin current behaviour — including the
   ugly parts — before moving anything. A test added after the move
   proves nothing about the move.
3. **One mechanical step at a time.** Rename, then extract, then move —
   never all three in one edit. Prefer the editor's or compiler's
   rename over find-and-replace; grep for the old name afterwards,
   including strings, docs, and config.
4. **Green after every step.** Run the scoped tests after each step,
   not at the end. A step that turns tests red is reverted or fixed
   before the next step starts; red carried forward hides which step
   broke it.
5. **Keep the diff reviewable.** Formatting churn, import reordering,
   and line-ending flips go in their own commit or not at all. A
   reviewer should be able to see the move without wading through
   noise. Generated files are regenerated, never hand-edited.
6. **Watch the seams.** Public API, serialised formats, file paths,
   environment variables, and error text are behaviour. Changing any
   of them is a behaviour change: separate commit, named as such,
   with whoever consumes it considered.
7. **Prove the invariant at the end.** Full relevant suite, exact
   numbers, compared against the baseline from step 2. Same tests
   passing is the claim; "looks equivalent" is not. Report anything
   that could not be verified as unverified.

## Anti-patterns

- "While I was in there" fixes folded into the refactor diff.
- Refactoring first and writing the tests after, from the new code.
- One giant commit that moves, renames, reformats, and re-logics.
- Deleting the weird-looking branch nobody understands — it is usually
  load-bearing; find out why before removing it.
- Claiming behaviour is unchanged when no test exercised the changed
  path before or after.
- Leaving both the old and new path alive "for safety" with no removal
  date; now there are two behaviours to maintain.

## Done when

- [ ] The invariant was stated and the baseline numbers recorded.
- [ ] Characterisation tests existed before the first move.
- [ ] Tests were green after every step, and the final suite matches
      or beats the baseline with exact counts.
- [ ] The diff contains shape changes only; behaviour changes, if any,
      are separate commits named as such.
- [ ] Old names are gone from code, strings, and docs (grep-verified).
