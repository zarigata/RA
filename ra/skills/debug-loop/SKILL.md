---
name: debug-loop
description: Debug by evidence — reproduce, narrow, hypothesise, test one change at a time — instead of guessing patches until the symptom moves.
when-to-use: Something fails and the cause is not already proven: a crash, a wrong result, a flake, a hang.
---

# Debug loop

## Purpose

Guessing is the slowest way to debug: each speculative patch changes the
system you are trying to understand, and when the symptom moves you have
learned nothing. The loop is boring on purpose — reproduce the failure,
narrow where it lives, form one hypothesis, test it with the smallest
change, repeat. Evidence first, edits second.

The failure to chase: $ARGUMENTS

## When to use

- A test fails, a program crashes, output is wrong, a run hangs.
- The failure is intermittent and nobody knows the trigger.
- A previous fix "worked" but nobody can say why.

Do not use it when the cause is already proven by a stack trace pointing
at the exact line — fix that, with a regression test.

## Method

1. **Reproduce it.** Exact command, exact input, exact failure output.
   If it will not reproduce, collect the conditions (versions, load,
   timing, data) until it does, or say plainly that it is unreproduced
   and instrument instead of patching.
2. **Read the error literally.** The message, the stack, the exit code,
   the last good log line. Half of all bugs are named in their own
   error text; the other half are one frame up.
3. **Narrow the blast radius.** Bisect: by commit, by input size, by
   disabling halves of the system. Find the smallest case that still
   fails. Check what changed recently — the bug usually arrived with
   a change, not with the phase of the moon.
4. **Write the hypothesis down.** One sentence: "X happens because Y,
   so changing Z should make the failure move in this specific way."
   A hypothesis you cannot falsify is a mood.
5. **Test one change at a time.** Smallest experiment that distinguishes
   the hypothesis from its rivals: a log line, a probe, a unit test, a
   flag. Observe; keep or revert based on what you saw, not on hope.
6. **Suspect your own test path.** Wrong binary, stale build, cached
   artifact, the other checkout, the fixture that is not what you
   think. Verify the instrument before blaming the system — and when
   someone reports a defect in their own system, check your probe
   first.
7. **Fix the cause, pin the regression.** The fix addresses the proven
   mechanism, and a test that failed before the fix passes after it.
   If the root cause is out of scope, say so and name the workaround
   as a workaround.
8. **Report the chain.** Symptom, reproduction, cause, fix, proof —
   with real numbers. "Fixed it" without the chain teaches nobody and
   convinces nobody.

## Anti-patterns

- Shotgun patches: three changes at once, symptom gone, cause unknown,
  regression guaranteed.
- Retrying until green and calling a flake fixed. A flake is a bug with
  a timing trigger; find the trigger or label it honestly.
- Adding retries, sleeps, or try/catch around the symptom to make the
  failure quieter.
- Debugging by reading code for an hour when a two-minute experiment
  would answer the question.
- Blaming the platform, the network, or the user before checking your
  own harness, cache, and assumptions.
- Closing the report with the fix but no reproduction, so the next
  person cannot tell whether it ever worked.

## Done when

- [ ] The failure reproduces on demand, or its trigger conditions are
      named and instrumented.
- [ ] The cause is stated as a mechanism, not a correlation.
- [ ] A regression test failed before the fix and passes after.
- [ ] The report carries symptom, cause, fix, and exact test numbers.
