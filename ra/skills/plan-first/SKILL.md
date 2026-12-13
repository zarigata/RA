---
name: plan-first
description: Write the plan before the code — scope, files, order, verification, risks — so the work can be checked against intent instead of reconstructed afterwards.
when-to-use: A task spans multiple files, has more than one plausible approach, or would be expensive to undo.
---

# Plan first

## Purpose

Code written before the shape of the work is clear turns every surprise
into a rewrite. Plan-first spends a few minutes making the work legible:
what is in scope, which files change, in what order, how each step is
verified, and where the risk sits. The plan is a working document, not
ceremony — if it does not change a decision, it was too vague.

The task to plan: $ARGUMENTS

## When to use

- The change touches several files or crosses a module boundary.
- Two or more approaches are plausible and the choice has consequences.
- The work is hard to reverse: migrations, public APIs, data formats,
  anything published.
- Someone else will review, continue, or parallelise the work.

Do not use it for a one-line fix with an obvious shape, or as a way to
delay starting. A plan for trivial work is its own kind of slop.

## Method

1. **Restate the goal and the non-goals.** One or two sentences each.
   Non-goals are where scope creep goes to die: name the adjacent work
   this task deliberately does not do.
2. **Read before writing.** Find the existing code that does something
   similar; note the patterns, helpers, and tests to reuse. A plan that
   ignores the codebase plans a second, competing codebase.
3. **List the files.** Every file to create or change, with one line on
   what changes there. If the list surprises you, the scope is wrong.
4. **Order the steps.** Each step small enough to verify on its own,
   sequenced so the tree stays working between steps where possible.
   Mark which steps can run in parallel and which block others.
5. **Attach verification to each step.** The exact test command, the
   screenshot, the manual check. "Test it later" is not a step.
6. **Name the risks and the unknowns.** What could invalidate the
   approach, what needs a human decision, what is assumed. Decide the
   cheap unknowns by reading; surface the expensive ones before code
   depends on them.
7. **Set the stop condition.** What "done" looks like in checkable
   terms, and what would make you abandon the approach mid-way.
8. **Keep the plan where the work is.** A file in the repo or the task
   thread, updated when reality disagrees — a stale plan is worse than
   none because people trust it.

## Anti-patterns

- A plan that is a restated task list ("implement feature, test
  feature") with no files, no order, no verification.
- Planning in a vacuum: no reading of existing code, so the plan
  duplicates helpers that already exist.
- Estimating in vibes. If a number appears, say what it is based on.
- Treating the plan as a contract that cannot change when the code
  disagrees. Update it and say what changed.
- Planning the whole cathedral when the next step is a door. Plan to
  the next verifiable milestone in detail; sketch the rest.

## Done when

- [ ] Goal, non-goals, file list, ordered steps, and per-step
      verification are written down.
- [ ] Risks, unknowns, and needed human decisions are named, not
      implied.
- [ ] A second person could pick up the plan and start step one
      without asking what the task is.
- [ ] The stop condition is checkable by someone other than the author.
