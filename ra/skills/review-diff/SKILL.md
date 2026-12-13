---
name: review-diff
description: Review a diff like an adversary — correctness, scope, missing tests, secrets, error paths — with findings tied to file and line, not vibes.
when-to-use: Before merging, committing, or trusting any change you did not write line by line yourself, including your own earlier work.
---

# Review diff

## Purpose

A diff is a claim: "this change does X and breaks nothing." Reviewing
is checking that claim against the code, not admiring the intention.
The failure mode is the friendly skim — names look right, tests are
green, merge — followed by the bug that was visible in the diff all
along. Review-diff reads for what can go wrong and reports findings a
fixer can act on without re-doing the review.

The diff to review: $ARGUMENTS

## When to use

- Before merging or committing someone else's change — human or agent.
- Before trusting your own long session's output (ship-it's first step,
  done properly).
- When a change touches auth, money, data deletion, migrations, or
  anything hard to undo.

Do not use it as a style tribunal. Naming taste and formatting are the
linter's job; a review that spends its budget there misses the null
dereference. Do not approve from the summary — if you did not read the
hunks, say so.

## Method

1. **Read the intent first, then distrust it.** Commit message or task:
   what is this change supposed to do, and what is explicitly out of
   scope? Every hunk is then either serving that intent or a finding.
2. **Read every hunk.** Files added, deleted, renamed; generated files
   and lockfiles explained; binary blobs questioned. Look for debug
   output, commented-out code, TODOs that replaced behaviour, and
   changes the author probably did not notice making.
3. **Hunt correctness.** Edge inputs: empty, huge, malformed, unicode,
   concurrent, offline, permission-denied. Error paths: what happens
   when the call fails halfway — partial writes, swallowed exceptions,
   retries that double-apply. Off-by-one, inverted conditions, and
   copy-paste with one variable not updated.
4. **Check the tests actually test.** New behaviour has a test that
   fails without the change; bug fixes have a regression test. Tests
   that assert the mock, snapshot whatever came out, or were weakened
   to pass are findings, not coverage. Run the suite yourself when
   you can; report exact numbers, and label scoped runs scoped.
5. **Check scope and blast radius.** Unrelated refactors, drive-by
   renames, dependency bumps hiding in the diff. Callers of changed
   functions: does the new contract hold for all of them, including
   the ones in other repos or saved data on disk?
6. **Secrets and safety.** Credentials, tokens, personal data, and
   internal URLs in code, fixtures, snapshots, or logs. New network
   calls, shell commands built from input, deserialisation of
   untrusted data, permissions widened "temporarily".
7. **Report findings, ranked.** Each finding: file and line, what goes
   wrong, a concrete input or scenario that triggers it, severity.
   Separate blockers from nits. If nothing is wrong, say what you
   checked — "read all 14 hunks, ran the suite 212/0, no findings" is
   a review; "looks good" is not.

## Anti-patterns

- Approving from the PR description and the green checkmark.
- Reviewing only the files you recognise and skipping the scary one.
- "Nit:" comments on commas while a migration drops a column.
- Demanding a rewrite for taste when the change is correct and scoped.
- Findings without a trigger scenario — unfalsifiable, unactionable.
- Re-reviewing your own fix in the same pass and calling it verified;
  the fix gets the same hostile read as the original.

## Done when

- [ ] Every hunk was read; unexplained hunks are findings, not ignored.
- [ ] Correctness, error paths, tests, scope, and secrets were each
      checked explicitly.
- [ ] Findings carry file, line, trigger scenario, and severity.
- [ ] Test numbers come from a run you made or are labelled as the
      author's, scoped or full.
- [ ] The verdict states what was checked, even when it is clean.
