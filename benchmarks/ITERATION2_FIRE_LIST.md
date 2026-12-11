# RA Iteration-2 — Live Re-Gate Fire List (2026-12-11)

Captain-fired live cells. The iteration-2 crew repaired the five
NVIDIA-wave profiles from wave row evidence (commits 9fe73de, 1db5f0d,
d2838fd, 260f1ed, 3891749, 5cfdd54, 148de21); no live cell was fired
from the crew sandbox. Every command below is exact and ready to run.
Ordering is cheapest-first. Each cell is **paired**: profile leg +
generic constant-scaffold leg on the same served model, same suite,
runs=3 — one command, one runId, both legs.

Rules that govern every cell (unchanged):

- Director model policy (2026-12-10): NVIDIA-catalogue subset + TSDATA
  local only. No old-key models in this list.
- A profile tunes (`live-eval`) only from a **live full-suite** summary
  with scaffold provenance. Partial/recorded/generic legs never tune;
  provider-death legs never tune; a gate PASS resting on a
  provider-dead baseline is void (qwen4 Dec-5 precedent).
- After each cell: `ra harness gate <profile> --suite <suite>` compares
  the new live summary against the previous live summary (same
  suite/scaffold/runs). Publish in `benchmarks/RESULTS.md` with
  provenance (runId, served model, live lane, nonzero tokens; name
  provider-error/zero-token exclusions; clean rates recomputed from
  raw rows).
- Checkpointing: fire → reboot → `ra bench run --resume <runid> --live`,
  never re-fire from zero. Progress: `ra bench summary --run <runid>`.
- Fire from `~/workspace/projects/ra` with the anubis config resolved
  (RA_CONFIG or cwd per wave precedent); bench cells run with cwd
  pinned to the repo root. TB paired = 72 cells; Pro paired = 48.
- Offline gate before any live spend: `ra harness smoke` (expect 118
  profiles, all pass) and `bun test` in `ra/` green.

## Wave A — verdicts already banked, one clean re-fire each

### A1. Qwen4 Pro re-fire vs banked baseline (leading tuned candidate)

Wave cell 7 (bench-2026-12-11T00-20-03): clean 93.8% vs generic 54.2%
(+39.6); gate PASS voided only because the Dec-5 baseline was
provider-dead. Iteration-2 changed no qwen4 profile field (Pro
strength must not regress); the completion-repair bound (3 nudges)
and bold-verb dialect ride along. A clean re-fire gates against the
banked cell-7 summary and earns or refuses tuned honestly.

```bash
ra bench run --suite pro --model feverdream/tsdata-qwen4 --profile qwen4-35b-a3b --generic --runs 3 --live
ra harness gate qwen4-35b-a3b --suite pro
```

### A2. MiniMax TB second summary (positive, unjudged)

Wave cell 2 (bench-2026-12-09T17-16-34): clean 25.0% vs 6.7% (+18.3),
gate REFUSED (first live TB summary — no predecessor to judge). This
re-fire is the second live TB summary the gate needs. Note: the
profile now runs search-replace (iteration-2 pacing); the gate
compares live-vs-live, so a TB regression from the format change
fails by name here.

```bash
ra bench run --suite tb --model feverdream/nvidia/minimaxai/minimax-m3.1-flash --profile minimax-m3.1-flash --generic --runs 3 --live
ra harness gate minimax-m3.1-flash --suite tb
```

### A3. Kimi Pro scoreable re-fire

Wave cell 5 (bench-2026-12-10T15-31-37) was NOT SCOREABLE: 36/48
provider-error rows (gateway 503 queue overloads). Iteration-2 raised
transient retries (maxAttempts 5). Re-fire for the first scoreable
Pro verdict; if the route 503s again at >25% rows, type the cell
provider-degraded again rather than judging it.

```bash
ra bench run --suite pro --model feverdream/nvidia/moonshotai/kimi-k3.1-pro --profile kimi-k3.1-pro --generic --runs 3 --live
ra harness gate kimi-k3.1-pro --suite pro
```

## Wave B — repaired-profile re-gates (TB + Pro per family)

### B1. Nemotron Pro (narrow lever: parser dialect)

Wave cell 8: clean −12.5, entirely pro-py-parser 0/3 on the
`TOOL: READ` dialect. Dialect repairs since 9fe73de; profile now
aggressive. Expect parser rows to execute; gate vs cell-8 summary.

```bash
ra bench run --suite pro --model feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b --profile nemotron-3-ultra --generic --runs 3 --live
ra harness gate nemotron-3-ultra --suite pro
```

### B2. Kimi TB (retry lever)

Wave cell 1: clean −25, 23/27 profile rows 503-timeout deaths.
Retry raise (4 transient retries vs generic 2) is the lever; gate vs
cell-1 summary. If 503s recur at wave rates, the cell types
provider-degraded — judge on clean rows only.

```bash
ra bench run --suite tb --model feverdream/nvidia/moonshotai/kimi-k3.1-pro --profile kimi-k3.1-pro --generic --runs 3 --live
ra harness gate kimi-k3.1-pro --suite tb
```

### B3. MiniMax Pro (pacing lever)

Wave cell 6: clean 6.7% vs 70.8%, profile median clean wall 900s
(the deadline). Search-replace pacing is the lever; gate vs cell-6
summary. Watch median clean wall: a healthy profile leg finishes
near generic's ~114s, not at the deadline.

```bash
ra bench run --suite pro --model feverdream/nvidia/minimaxai/minimax-m3.1-flash --profile minimax-m3.1-flash --generic --runs 3 --live
ra harness gate minimax-m3.1-flash --suite pro
```

### B4. Qwen4 TB (completion-discipline lever)

Wave cell 3: clean −13.9 with 9 edit-format-reject prose stops
(shared 9 with generic). Completion-repair bound (3 nudges) +
bold-verb dialect are the levers; profile fields unchanged. Gate vs
cell-3 summary (itself resting on a void Dec-5 baseline — the gate
compares against cell 3 as the previous live summary; if the gate
still anchors to Dec-5, judge from cell-3-vs-new deltas and say so).

```bash
ra bench run --suite tb --model feverdream/tsdata-qwen4 --profile qwen4-35b-a3b --generic --runs 3 --live
ra harness gate qwen4-35b-a3b --suite tb
```

### B5. Laguna TB (token-discipline lever)

Wave cell 4: clean −6.5 at ~6.7× median tokens, 21/36 timeouts.
Tool-output budget halved, earlier pressure wrap-up, on-failure
review, search-replace. Gate vs cell-4 summary; watch median tokens
(target: near generic's ~8.7k, not 26.8k) and timeout count.

```bash
ra bench run --suite tb --model feverdream/nvidia/poolside/laguna-xs-2.1 --profile laguna-s-2.1 --generic --runs 3 --live
ra harness gate laguna-s-2.1 --suite tb
```

## Wave C — completeness cells (after A+B verdicts)

Families with no wave cell on the missing suite; fire only if the
≥4 tuned-families count still needs them after Waves A–B:

```bash
ra bench run --suite tb  --model feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b --profile nemotron-3-ultra --generic --runs 3 --live
ra harness gate nemotron-3-ultra --suite tb
ra bench run --suite pro --model feverdream/nvidia/poolside/laguna-xs-2.1 --profile laguna-s-2.1 --generic --runs 3 --live
ra harness gate laguna-s-2.1 --suite pro
```

## Gate accounting

≥4 tuned families = four of {kimi-k3.1-pro, minimax-m3.1-flash,
qwen4-35b-a3b, laguna-s-2.1, nemotron-3-ultra} holding a live gate
PASS on a non-void baseline after this list. Repairs landed ≠ tuned
earned: no profile in this list is tuned until its re-gate passes.
1.0.0 bumps only on the gate passing (director's call).
