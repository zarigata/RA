---
name: promptup
description: Turn a rough request into a clear, buildable prompt — goal, context, constraints, acceptance criteria — and show what changed and why.
when-to-use: A request is vague, one line long, or missing the details an agent would otherwise guess at.
---

# PromptUp

## Purpose

Most failed agent runs start as underspecified prompts: the agent guesses
the scope, the stack, and what "done" means, then builds the guess.
PromptUp rewrites a rough request into a prompt that can be executed and
checked: a clear goal, the context that matters, explicit constraints,
and acceptance criteria someone could verify. The rewrite is always shown
before it is used — PromptUp never silently replaces what the user wrote.

The input to improve: $ARGUMENTS

## When to use

- The request is one vague line ("make it better", "fix the UI", "add auth").
- The task touches existing code but names no files, stack, or conventions.
- There is no way to tell, afterwards, whether the result is right.
- A beginner is driving and does not yet know what detail agents need.

Do not use it when the request is already specific, or when the user is
thinking out loud and wants a conversation, not a work order.

## Method

1. **Find the goal.** One sentence: what exists or works afterwards that
   does not now. If the input has no goal, ask — do not invent one.
2. **Add the context the agent cannot see.** Repo or folder, stack and
   versions, relevant files, existing patterns to follow, prior decisions
   that bind the work. Name paths, not vibes.
3. **State the constraints.** Scope boundaries (what not to touch),
   budget or time limits, compatibility requirements, style rules,
   things that need approval before they happen (publishing, spending,
   deleting).
4. **Write acceptance criteria.** Checks a sceptic could run: tests that
   pass with exact numbers, a screenshot of a named screen, a command
   whose output proves it. "Works well" is not a criterion.
5. **Name the unknowns.** Anything still ambiguous becomes an explicit
   question or a labelled assumption, never a silent guess buried in
   fluent prose.
6. **Show the before/after.** Present the original and the rewrite side
   by side, with one plain-language line per change saying what was
   added and why. The user accepts, edits, or rejects — their words win.
7. **Keep it as short as the task allows.** A small fix gets three lines,
   not a template with empty sections. Length is not quality.

In RA this method is also a built-in tool: `ra promptup "..."` on the CLI
and the PromptUp button in the Board composer apply the same rules
locally and deterministically first, with small-model polish only when a
model is available. Offline, the local rules still run.

## Anti-patterns

- Silently replacing the user's prompt with the rewrite. The diff is the
  product; hiding it teaches nothing and breaks trust.
- Padding: restating the request in fancier words, adding sections the
  task does not need, "as an expert" role-play lines.
- Inventing constraints, deadlines, or acceptance criteria the user
  never implied. Label assumptions or ask.
- Turning a question into a work order. If they asked "how does X
  work", the improved prompt still asks that.
- Criteria nobody can check ("polished", "professional", "fast")
  without a number, a test, or a named screen attached.

## Done when

- [ ] The rewrite has a goal, context, constraints, and checkable
      acceptance criteria — or says plainly which part is still unknown.
- [ ] The user saw the before/after and what changed, in plain language.
- [ ] Nothing in the rewrite contradicts or quietly expands the original.
- [ ] A fresh agent could start work from the rewrite without guessing
      the scope.
