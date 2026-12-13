---
name: perf-hunt
description: Hunt performance problems by measurement — reproduce with numbers, profile to the hot spot, fix the proven cause, re-measure the same way — never optimise on a hunch.
when-to-use: Something is slow, hot, or heavy and the cause is not already proven by a profile.
---

# Perf hunt

## Purpose

Performance intuition is reliably wrong: the slow part is rarely the
part that looks slow, and optimising the wrong thing adds complexity
for zero gain. Perf-hunt is debug-loop for speed — measure first,
profile to the actual hot spot, change one thing, measure again the
same way. A speedup that was not measured before and after does not
exist.

The slowness to hunt: $ARGUMENTS

## When to use

- A command, page, or operation feels slow and users can feel it.
- Memory, CPU, or battery use grew after a change.
- A budget exists (startup time, frame time, response latency) and
  something is over it.

Do not use it to micro-optimise code nobody waits on; the fastest
code is the code path that does not run. Do not use it before the
behaviour is correct — a fast wrong answer is still wrong, and
correctness tests are the safety net for every change here.

## Method

1. **Define slow.** Which operation, which input size, which number
   matters: wall time, p95 latency, peak memory, bytes over the wire.
   State the target or budget if one exists. "Feels sluggish" becomes
   a command, an input, and a stopwatch.
2. **Measure the baseline honestly.** Same machine, same input,
   warm and cold runs distinguished, several repetitions, median
   reported — not the best run. Record the numbers before changing
   anything; they are the only proof the fix worked. Beware measuring
   under load from other work: a contended box manufactures slowness.
3. **Profile, do not guess.** Use the platform profiler, sampling,
   timing logs, or bisection by disabling halves. Find where the
   time actually goes: usually I/O waits, N+1 queries, repeated
   parsing, quadratic loops, or work done per-item that could be
   done once. The hot spot gets the fix; everything else is noise.
4. **Fix the cause at the right level.** Algorithm before micro-tweak:
   cache the repeated computation, batch the round trips, stream
   instead of loading whole, index instead of scanning. Local first —
   a local cache or a smaller payload beats a new service. Name the
   trade-off the fix makes (memory for time, staleness for speed).
5. **One change, re-measure the same way.** Same command, same input,
   same repetitions. Report before/after with the method, so the
   claim can be re-run. If the number did not move, revert the
   complexity — it was decoration.
6. **Check correctness and the neighbours.** Full relevant tests
   green; the fix did not move the cost somewhere else (startup,
   memory, another user). Caches get an invalidation story or they
   are future bugs with good latency.
7. **Pin it if it matters.** Where a budget exists, add a guard: a
   test, a benchmark in CI, or a logged metric with a threshold —
   labelled with what it measures. Unpinned performance regresses
   silently, one innocent commit at a time.

## Anti-patterns

- Optimising from code-reading without a profile.
- Reporting the best of N runs, or comparing cold-before to warm-after.
- Adding a cache with no invalidation and calling the staleness a
  trade-off nobody agreed to.
- Micro-optimising a cold path while the hot path waits on the network.
- Claiming "2x faster" from a single run on a contended machine.
- Trading correctness or readability for speed nobody measured needing.

## Done when

- [ ] Slow was defined as an operation, an input, and a number.
- [ ] Baseline and after-numbers come from the same method, median of
      repeated runs, machine/load conditions noted.
- [ ] A profile or bisection identified the hot spot that was fixed.
- [ ] Tests are green and the cost did not just move elsewhere.
- [ ] The trade-off is named, and a budget guard exists where one matters.
