---
name: docs-writer
description: Write docs that match the shipped behaviour — verified against the code, task-first structure, runnable examples, no filler — and update them in the same change as the code.
when-to-use: Writing or fixing README, guides, help text, or reference docs, or when behaviour changed and the docs now lie.
---

# Docs writer

## Purpose

Docs fail in two ways: they describe a product that no longer exists,
or they describe it in marketing fog nobody can act on. Docs-writer
treats every claim as checkable against the code and every page as a
task a reader is trying to finish. If a sentence cannot be verified or
does not help the reader do something, it does not ship.

The docs to write or fix: $ARGUMENTS

## When to use

- A feature shipped and the README, help text, or guide is behind.
- New users keep asking the question the docs were supposed to answer.
- Reference docs (flags, config, API) drifted from the implementation.

Do not use it to document behaviour that does not exist yet as if it
did — planned work is labelled planned, with its status. Do not use it
to pad: a short accurate page beats a long stale one, and deleting a
wrong paragraph is documentation work.

## Method

1. **Verify against the source, not memory.** Read the code, run the
   command, check `--help`. Flag names, defaults, exit codes, file
   paths, and version numbers are copied from the real surface, never
   recalled. Where docs and code disagree, the code is the truth and
   the disagreement is a finding to fix, not paper over.
2. **Write for the reader's task.** Lead with what the reader can do
   and the shortest path to doing it. Structure by task ("install",
   "configure", "fix a broken run"), not by internal architecture.
   Reference material (every flag, every field) goes in tables after
   the narrative, complete and boring.
3. **Examples must run.** Every command block is executed before it is
   committed, with output trimmed to what the reader needs to
   recognise success. Placeholder values look like placeholders
   (`<your-token>`), never like real secrets. An example that errors
   teaches the reader that the docs lie.
4. **Say the limits plainly.** What it does not do, what breaks, what
   costs money, what needs a human step. Failure modes and their
   error messages belong in the docs, searchable by the exact text
   the user will paste into a search box.
5. **Cut the fog.** No "seamless", "powerful", "simply", "just".
   Short sentences, concrete nouns, second person for instructions.
   One term per concept, used consistently; define jargon at first
   use or replace it with the plain word.
6. **Same change as the code.** Docs land with the behaviour change,
   in the same commit or batch. "Docs later" is how drift starts;
   ship-it checks this, docs-writer does the work.
7. **Check the links and the rendering.** Internal links resolve,
   anchors exist, tables render, code fences carry a language. Read
   the rendered page once as a stranger: could you finish the task
   without asking anyone?

## Anti-patterns

- Documenting from the design doc instead of the shipped binary.
- Screenshots of a UI that has since changed, with no date or version.
- A changelog entry that claims more than the diff does.
- "Simply run the installer" above a 40-line failure-prone procedure.
- Copying the same paragraph into three pages, where it will drift
  three ways; link to one source of truth.
- Burying the one destructive warning below the fold.

## Done when

- [ ] Every factual claim was checked against code or a real run.
- [ ] Examples were executed and their shown output is real.
- [ ] Limits, failure modes, and human-only steps are stated plainly.
- [ ] No filler adjectives; one term per concept; jargon defined.
- [ ] Docs landed with the code change; links and rendering checked.
