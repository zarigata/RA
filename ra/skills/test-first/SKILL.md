---
name: test-first
description: Write the failing test before the fix or feature, so the test proves the behaviour exists instead of ratifying whatever the code happens to do.
when-to-use: Fixing a bug, adding behaviour with a checkable outcome, or touching code whose regressions would be silent.
---

# Test first

## Purpose

A test written after the code tends to assert what the code does, bugs
included. A test written first asserts what the behaviour should be, and
its initial failure proves the test can actually catch the problem.
That red-to-green sequence is the evidence that the fix works and that
the test is worth keeping.

The behaviour to pin: $ARGUMENTS

## When to use

- Every bug fix: reproduce in a test before touching the cause.
- New behaviour with a definite expected outcome (parsing, math,
  state transitions, CLI output, exit codes).
- Refactors of code with silent-failure modes: pin current behaviour
  first, then move it.

Do not force it where the outcome is genuinely exploratory — visual
design, feel, copy. There, build the thing, look at it, then pin the
parts that became definite (contrast ratios, layout invariants).

## Method

1. **State the behaviour in one sentence.** "Unknown skill exits 2 and
   names the skill." If you cannot state it, you are not ready to test
   or to build.
2. **Write the smallest test that fails for the right reason.** Run it.
   Read the failure: it must fail because the behaviour is missing, not
   because of a typo, a bad import, or a broken fixture. A test that
   never ran red proves nothing.
3. **For bugs, reproduce before fixing.** The failing test is the
   reproduction. If you cannot reproduce it, say so plainly and gather
   evidence instead of patching on a guess.
4. **Write the least code that turns it green.** No extra features, no
   speculative generality. Then refactor with the test as the net.
5. **Cover the edges the behaviour implies.** Boundaries (empty, zero,
   max, one-past-max), malformed input refused by name, the error path
   and its exit code, the second call (idempotence), the concurrent
   call if that is realistic.
6. **Keep tests honest and fast.** No network, no wall-clock sleeps,
   no dependence on test order or on the developer's home directory —
   use temp dirs and explicit fixtures. A flaky test gets fixed or
   deleted, never retried into silence.
7. **Report exact numbers.** Suites and counts from the actual run
   ("312 pass, 0 fail"), scoped runs labelled scoped. Never present a
   partial or recorded run as a full green battery.

## Anti-patterns

- Writing the implementation, then a test that mirrors it line by line.
- Asserting on implementation details (private fields, exact internal
  call order) so every refactor breaks tests without breaking behaviour.
- Mocking so much that the test verifies the mock.
- A test named for the happy path that also silently covers three
  other behaviours — when it fails, nobody knows which broke.
- Deleting or weakening a failing test to get green. That is the one
  unforgivable move; fix the code or argue the test is wrong, in the
  open, with evidence.
- "Tests pass" with no numbers, or numbers from a run you did not do.

## Done when

- [ ] The test failed first, for the stated reason, and now passes.
- [ ] Edge and error cases implied by the behaviour are covered.
- [ ] The full relevant suite is green, with exact counts reported.
- [ ] Removing the fix would make the test fail again (spot-check if
      in doubt).
