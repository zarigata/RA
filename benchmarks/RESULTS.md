# RA × External Benchmarks — RESULTS (Wave 5)

## NVIDIA live wave (V1.0 ≥4 tuned-families gate) — cells 8/8 banked, wave complete (2026-12-09/11)

Live lane, recomputed from raw rows (`benchmarks/runs/bench-2026-12-09T12-46-38.jsonl`,
bank commit `c933ec4`). Provenance: runId `bench-2026-12-09T12-46-38`,
served model `feverdream/nvidia/moonshotai/kimi-k3.1-pro` on 72/72
rows, live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls
12/12 ok, runs=3, tokens profile 82,327 + generic 82,422 = 164,749,
tool attempts 80/78 with 0 failures. **Exclusions: 20 provider-error
zero-token rows (9 profile + 11 generic), all gateway 503 router-queue
/ overloaded — excluded from clean rates below.** Timeout rows
(profile 23, generic 17) stay in: deadline-shaped, not provider death.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-09 | tb | feverdream/nvidia/moonshotai/kimi-k3.1-pro | kimi-k3.1-pro | 0.111 (4/36) | 0.333 | 0.111 (4/27 clean) | 9 | 1547.5 | 120247ms | $0 gw | bench-2026-12-09T12-46-38 |
| 2026-12-09 | tb | feverdream/nvidia/moonshotai/kimi-k3.1-pro | generic | 0.222 (8/36) | 0.583 | 0.361 (8/25 clean) | 11 | 1219 | 112706.5ms | $0 gw | bench-2026-12-09T12-46-38 |

**Read: profile loses to generic — Δ −0.111 raw, −0.250 clean p@1 —
at more tokens and more wall time. REPAIR TARGET, not tuned.** The
runner stamped a tuned transition on suite completion and
`eval-status.json` records `live-eval`; the governing check,
`ra harness gate kimi-k3.1-pro`, **REFUSED (exit 3)**: only one live
tb summary exists, no previous live summary to compare against
(`benchmarks/gate-state.json`). The tuned label is therefore **not
earned** on this cell — a label resting on 20 excluded provider-error
rows and a first-ever summary would be void. Failure shape: timeout
dominates the profile leg (23/36) vs generic (17/36) — post-wave
iteration target (timeout → retry/reasoning lever); no profile edit
mid-wave, so the remaining 7 cells stay comparable. The v1 Kimi
generic 13.9% from the 02:33Z log stays **VOID** (raw rows lost in a
VM reboot) and is not cited here. Cells banked after cell 1: **1/8**.

### Cell 2 — TB minimax-m3.1-flash (banked 2026-12-10)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-09T17-16-34.jsonl`, bank commit
`af728be`). Provenance: runId `bench-2026-12-09T17-16-34`, served
model `feverdream/nvidia/minimaxai/minimax-m3.1-flash` on 72/72 rows,
live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls 12/12 ok,
runs=3, tokens profile 463,285 + generic 161,951 = 625,236 (excluding
one anomalous 57,537,046-token parse on the profile
tb-checksum-manifest r1 timeout row — excluded from token totals
only; the row stays in the rates as a timeout fail), tool attempts
540/170 with failures 33/19. **Exclusions: 10 provider-error
zero-token rows, all generic (tb-csv-transform r2+r3, tb-dedupe
r1–r3, tb-env-merge r1–r3, tb-fix-script r1+r2), all in a 27-second
gateway 502 burst at 2026-12-10T04:40:56Z–04:41:23Z — excluded from
clean rates below; tb-dedupe and tb-env-merge have no clean generic
rows, so the generic clean rate covers 10 of 12 tasks.** Timeout rows
(profile 27, generic 24) stay in: deadline-shaped, not provider
death. One profile zero-token timeout row (tb-build-fix r2) also
stays in as a fail.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-10 | tb | feverdream/nvidia/minimaxai/minimax-m3.1-flash | minimax-m3.1-flash | 0.250 (9/36) | 0.500 | 0.250 (9/36 clean) | 0 | 8806 | 592482ms | $0 gw | bench-2026-12-09T17-16-34 |
| 2026-12-10 | tb | feverdream/nvidia/minimaxai/minimax-m3.1-flash | generic | 0.056 (2/36) | 0.167 | 0.067 (2/26 clean, 10 tasks) | 10 | 2874 | 324831.5ms | $0 gw | bench-2026-12-09T17-16-34 |

**Read: profile beats generic — Δ +0.194 raw, +0.183 clean p@1 —
but at ~3× median tokens and ~1.8× median wall, with 27/36 profile
rows timing out.** Profile passes land on 6 tasks (tb-config-repair,
tb-csv-transform, tb-dedupe, tb-json-extract, tb-log-count,
tb-rename-batch) vs generic's 2. The runner stamped a tuned
transition on suite completion and `eval-status.json` records
`live-eval`; the governing check, `ra harness gate
minimax-m3.1-flash`, **REFUSED (exit 3)**: only one live tb summary
exists, no previous live summary to compare against
(`benchmarks/gate-state.json`). The tuned label is therefore **not
yet earned** — the profile-vs-generic delta is real and positive,
but the gate needs a second live tb summary for this profile before
it can judge, and a label resting on 10 excluded provider-error
generic rows would be void. Minimax is the wave's first positive
candidate; a tb re-fire (or the Pro cell's suite-matched comparison)
is what unlocks the gate verdict. Failure shape: timeout dominates
both legs (profile 27/36, generic 24/36) — the same post-wave
iteration target as cell 1 (timeout → retry/reasoning lever); no
profile edit mid-wave, so the remaining 6 cells stay comparable.
Cells banked: **2/8**; cell 3 (TB qwen4-35b-a3b,
`bench-2026-12-10T07-47-02`) banked next — see Cell 3 below. ≥4
tuned-families gate: **0 earned** — kimi repair target, minimax
positive but gate-unjudged.

### Cell 3 — TB qwen4-35b-a3b on TSDATA (banked 2026-12-10)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-10T07-47-02.jsonl`, bank commit
`35b459b`). Provenance: runId `bench-2026-12-10T07-47-02`, served
model `feverdream/tsdata-qwen4` on 72/72 rows (TSDATA local lane,
local-class-via-gateway — never true-local), live=true 72/72,
scaffold `ra-bench-scaffold-v1`, controls 12/12 ok, runs=3, cell
span 2026-12-10T07:48:25Z–08:20:49Z, tokens profile 366,840 +
generic 295,686 = 662,526 (excluding two anomalous token parses on
profile tb-dedupe rows — r2 PASS at 12,522,643 tokens and r3
provider-error at 40,009,483 tokens, both tokensEstimated=false
gateway accounting artifacts: excluded from token totals only; the
r2 pass stays in the rates, the r3 row is excluded as
provider-error below), tool attempts 157/142 with failures 4/11.
**Exclusions: 11 provider-error rows (6 profile + 5 generic), all
TSDATA mid-stream deaths with nonzero tokens (inference-server
stream errors, HTTP 500s, blank-reply aborts) — profile:
tb-build-fix r3, tb-csv-transform r2, tb-dedupe r3, tb-log-count
r1, tb-rename-batch r2, tb-symlink-repair r2; generic: tb-build-fix
r1, tb-csv-transform r1+r2, tb-json-extract r2, tb-log-forensics
r2 — excluded from clean rates below; both clean rates still cover
12/12 tasks.** Timeout rows are rare here (profile 1, generic 2)
and stay in.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-10 | tb | feverdream/tsdata-qwen4 | qwen4-35b-a3b | 0.278 (10/36) | 0.500 | 0.306 (10/30 clean) | 6 | 9775.5 | 17486ms | $0 gw | bench-2026-12-10T07-47-02 |
| 2026-12-10 | tb | feverdream/tsdata-qwen4 | generic | 0.361 (13/36) | 0.500 | 0.444 (13/31 clean) | 5 | 4558.5 | 22557.5ms | $0 gw | bench-2026-12-10T07-47-02 |

**Read: profile loses to generic — Δ −0.083 raw, −0.139 clean p@1
— winning 1 task head-to-head vs generic's 5 (6 ties), at ~2.1×
median tokens.** The governing check, `ra harness gate
qwen4-35b-a3b`, returned **PASS (exit 0)** — "pass@1 improved 0.0%
→ 27.8%" vs previous summary `bench-2026-12-05T21-34-48`
(`benchmarks/gate-state.json`). That baseline is **void**: the
previous run's 72 rows carry **0 tokens in total** (all
wrong-answer, P6.1 lane-throw cells) — every row is excluded under
the provenance rule, so the improvement claim rests on a
provider-dead comparator and proves nothing. The tuned label is
therefore **not earned** on this cell despite the mechanical gate
PASS; the gate verdict is recorded as-is in `gate-state.json` and
voided here until a clean comparison earns it. Failure shape is
not timeout this time — the TSDATA lane is fast (median wall
~17–23s vs minimax's ~592s) — but edit-format-reject (9 profile +
9 generic) and wrong-answer (8 + 7): the post-wave iteration
target for qwen4 is the edit-format lever. No profile edit
mid-wave, so the remaining 5 cells stay comparable. Cells banked:
**3/8**; cell 4 (TB laguna-xs-2.1, `bench-2026-12-10T08-20-50`)
resumed under wave v13 after a VM reboot killed v12 at ~08:31Z.
≥4 tuned-families gate: **0 earned** — kimi and qwen4 repair
targets, minimax positive but gate-unjudged.

### Cell 4 — TB laguna-xs-2.1 (banked 2026-12-10)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-10T08-20-50.jsonl`, bank commit
`69c6171`). Provenance: runId `bench-2026-12-10T08-20-50`, served
model `feverdream/nvidia/poolside/laguna-xs-2.1` on 72/72 rows,
live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls 12/12 ok,
runs=3, cell span 2026-12-10T08:44:54Z–15:31:36Z (resumed across VM
reboots under waves v13–v16 from per-row checkpoints; no re-fire),
tokens profile 906,051 + generic 497,558 = 1,403,609 (excluding one
anomalous 115,082,050-token parse on the profile tb-symlink-repair
r2 timeout row — excluded from token totals only; the row stays in
the rates as a timeout fail), tool attempts 420/273 with failures
2/0. **Exclusions: 12 provider-error rows (2 profile + 10 generic)
— profile: tb-dedupe r1 (40,026 tok) + r3 (47,226 tok); generic:
tb-build-fix r3 (41,310 tok), tb-csv-transform r1 (529 tok) +
r2+r3 (zero-token), tb-dedupe r1–r3 (zero-token), tb-env-merge
r1–r3 (zero-token), the generic zero-token rows all in a 23-second
gateway 502 burst at 2026-12-10T13:47:01Z–13:47:24Z — excluded
from clean rates below; tb-csv-transform, tb-dedupe and
tb-env-merge have no clean generic rows, so the generic clean rate
covers 9 of 12 tasks.** Timeout rows (profile 21, generic 12) stay
in: deadline-shaped, not provider death — including 7 zero-token
900s-deadline timeout rows (profile tb-log-forensics r1+r3,
tb-symlink-repair r1+r3; generic tb-symlink-repair r1–r3), named
here and counted as fails, as in cells 1–3.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-10 | tb | feverdream/nvidia/poolside/laguna-xs-2.1 | laguna-s-2.1 | 0.194 (7/36) | 0.417 | 0.194 (7/34 clean) | 2 | 26028.5 | 48677ms | $0 gw | bench-2026-12-10T08-20-50 |
| 2026-12-10 | tb | feverdream/nvidia/poolside/laguna-xs-2.1 | generic | 0.194 (7/36) | 0.417 | 0.259 (7/26 clean, 9 tasks) | 10 | 3894 | 41086ms | $0 gw | bench-2026-12-10T08-20-50 |

**Read: profile ties generic raw and loses clean — Δ 0.000 raw,
−0.065 clean p@1 — at ~6.7× median tokens, with 21/36 profile
rows timing out vs generic's 12/36.** On the 9 tasks both legs
have clean rows for, the head-to-head is 3 profile wins
(tb-build-fix, tb-checksum-manifest, tb-log-count) vs 3 generic
wins (tb-fix-script, tb-json-extract, tb-rename-batch), 3 ties
(Δ −0.037 on that common-task subset) — the profile buys no
pass-rate advantage for its token spend on this cell. The runner
stamped a tuned transition on suite completion and
`eval-status.json` records `live-eval`; the governing check,
`ra harness gate laguna-s-2.1`, **REFUSED (exit 3)**: only one live
tb summary exists, no previous live summary to compare against
(`benchmarks/gate-state.json`). The tuned label is therefore **not
earned** — a label resting on 12 excluded provider-error rows and
a raw tie at 6.7× median tokens would be void. Laguna joins kimi
and qwen4 as a repair target; the shared post-wave iteration
target is the timeout lever (21/36 profile timeouts is the
dominant failure class, ahead of wrong-answer 3 and
edit-format-reject 3). No profile edit mid-wave, so the remaining
4 cells stay comparable. Cells banked: **4/8**; cell 5 (Pro
kimi-k3.1-pro, `bench-2026-12-10T15-31-37`) in flight under wave
v16. ≥4 tuned-families gate: **0 earned** — kimi, qwen4 and
laguna repair targets, minimax positive but gate-unjudged.

### Cell 5 — Pro kimi-k3.1-pro (banked 2026-12-10, provider-degraded)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-10T15-31-37.jsonl`, bank commit
`20ebe21`). Provenance: runId `bench-2026-12-10T15-31-37`, served
model `feverdream/nvidia/moonshotai/kimi-k3.1-pro` on 48/48 rows,
live=true 48/48, scaffold `ra-bench-scaffold-v1`, controls 8/8 ok,
runs=3, cell span 2026-12-10T15:33:41Z–17:28:54Z (resumed across a
VM reboot under waves v16–v17 from per-row checkpoints; no
re-fire), tokens profile 82,940 + generic 69,847 = 152,787
(excluding one anomalous 57,502,400-token parse on the profile
pro-py-queue r2 provider-error row — excluded from token totals
only; the row is excluded from clean rates as provider-error
below), tool attempts 40/60 with failures 0/0. **Exclusions: 36
provider-error rows (19 profile + 17 generic) — 34 chatStream 503
router-queue `max_wait_ms` overloads, 1 service-overloaded 503, 1
blank reply; 14 of them zero-token (6 profile + 8 generic) —
profile: pro-py-inventory r1–r3, pro-py-ledger r1–r3,
pro-py-parser r1+r3, pro-py-queue r1–r3, pro-ts-cart r2,
pro-ts-duration r1+r3, pro-ts-refactor r1–r3, pro-ts-retry r1+r2;
generic: pro-py-inventory r2, pro-py-ledger r1+r3, pro-py-parser
r2+r3, pro-py-queue r1+r3, pro-ts-cart r1+r2, pro-ts-duration
r1–r3, pro-ts-refactor r1–r3, pro-ts-retry r1+r2 — excluded from
clean rates below. Only 12 clean rows survive (profile 5 rows over
4/8 tasks; generic 7 rows over 6/8 tasks; only 3 tasks —
pro-py-parser, pro-ts-cart, pro-ts-retry — have clean rows on both
legs).** Timeout rows (profile 4, generic 5) stay in:
deadline-shaped, not provider death — and they are every clean
non-pass row in the cell.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-10 | pro | feverdream/nvidia/moonshotai/kimi-k3.1-pro | kimi-k3.1-pro | 0.042 (1/24) | 0.125 | 0.125 (1/5 clean, 4 tasks) | 19 | 1170 | 93743ms | $0 gw | bench-2026-12-10T15-31-37 |
| 2026-12-10 | pro | feverdream/nvidia/moonshotai/kimi-k3.1-pro | generic | 0.083 (2/24) | 0.250 | 0.250 (2/7 clean, 6 tasks) | 17 | 1491.5 | 102822.5ms | $0 gw | bench-2026-12-10T15-31-37 |

**Read: provider-degraded — not a scoreable tuned verdict.** Raw
Δ −0.042 and clean Δ −0.125 compare different surviving task
sets (profile clean covers 4/8 tasks, generic 6/8); on the 3
common-clean tasks the profile leads 0.167 vs 0.000 (1 profile
pass, pro-ts-cart r3, vs 0 generic passes in 3 clean rows) — a
single pass carrying the whole common-task delta. Neither
direction is evidence at this sample size: 75% of the cell died
in the gateway queue before either harness could be judged. The
runner stamped a tuned transition on suite completion and
`eval-status.json` records `live-eval`; the governing check,
`ra harness gate kimi-k3.1-pro --suite pro`, **REFUSED (exit 3)**:
only one live pro summary exists, no previous live summary to
compare against (`benchmarks/gate-state.json`). The tuned label
is therefore **not earned** — a label resting on 36 excluded
provider-error rows would be void. Kimi stays a repair target
(cell 1 TB verdict stands; among the 12 clean rows here, all 9
non-pass rows are timeouts — the same timeout lever), and a Pro
re-fire is owed post-wave for a scoreable Pro verdict. No profile
edit mid-wave, so the remaining 3 cells stay comparable. Cells
banked: **5/8**; cell 6 (Pro minimax-m3.1-flash,
`bench-2026-12-10T17-28-55`) in flight under wave v17. ≥4
tuned-families gate: **0 earned** — kimi, qwen4 and laguna repair
targets, minimax positive but gate-unjudged.

### Cell 6 — Pro minimax-m3.1-flash (banked 2026-12-10/11)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-10T17-28-55.jsonl`, bank commit
`7c18b9d`). Provenance: runId `bench-2026-12-10T17-28-55`, served
model `feverdream/nvidia/minimaxai/minimax-m3.1-flash` on 48/48
rows, live=true 48/48, scaffold `ra-bench-scaffold-v1`, controls
8/8 ok, runs=3, cell span 2026-12-10T17:34:48Z–2026-12-11T00:20:02Z
(resumed across three VM reboots under waves v17–v20 from per-row
checkpoints; no re-fire), tokens profile 102,167 + generic 422,639
= 524,806 (excluding one anomalous 57,512,840-token parse on the
profile pro-py-ledger r1 timeout row — excluded from token totals
only; the row stays in rates as a timeout fail), tool attempts
72/263 with failures 16/29. **Exclusions: 26 rows (13 profile + 13
generic) — profile: 13 zero-token timeout rows (12 chatStream 504
gateway HTML + 1 ECONNRESET) on pro-py-inventory r1+r2,
pro-py-ledger r2+r3, pro-py-parser r1–r3, pro-py-queue r1–r3,
pro-ts-cart r1–r3; generic: 13 provider-error rows (all chatStream
429 rate-limit) on pro-py-ledger r3, pro-ts-cart r1–r3,
pro-ts-duration r1–r3, pro-ts-refactor r1–r3, pro-ts-retry r1–r3
— excluded from clean rates below. 22 clean rows survive (profile
11 rows over 5/8 tasks; generic 11 rows over 4/8 tasks; only 2
tasks — pro-py-inventory, pro-py-ledger — have clean rows on both
legs).** The runner's own cleanPassAt1 for the profile leg (0.0417)
excludes only provider-error rows (the profile 504s classify as
timeout, not provider-error); the provenance method here also
excludes zero-token rows, giving 0.067 — the conclusion below is
unchanged on either method. Timeout rows with nonzero tokens
(profile 10, generic 3) stay in: deadline-shaped, not provider
death — and they are every clean non-pass row in the cell.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-10 | pro | feverdream/nvidia/minimaxai/minimax-m3.1-flash | minimax-m3.1-flash | 0.042 (1/24) | 0.125 | 0.067 (1/11 clean, 5 tasks) | 0 | 0 | 351718ms | $0 gw | bench-2026-12-10T17-28-55 |
| 2026-12-10 | pro | feverdream/nvidia/minimaxai/minimax-m3.1-flash | generic | 0.333 (8/24) | 0.500 | 0.708 (8/11 clean, 4 tasks) | 13 | 8184 | 113892ms | $0 gw | bench-2026-12-10T17-28-55 |

**Read: profile loses to generic on every cut — REPAIR TARGET, not
tuned.** Δ −0.292 raw, −0.642 clean (on non-common surviving task
sets: profile clean covers 5/8 tasks, generic 4/8), and −0.417 on
the 2 common-clean tasks (profile 0.000, 0 passes in 2 clean rows;
generic 0.417, 2 passes in 5 clean rows). Unlike cell 5, the
direction is consistent and the mechanism is visible in the clean
rows themselves: all 10 clean profile non-pass rows are timeouts
with a median clean wall of 900,012ms — the profile leg runs into
the 900s deadline on nearly every surviving row — while generic
passes 8 of its 11 clean rows at a 113,892ms median wall. The
minimax profile harness is actively hurting this model on Pro
tasks (long stalls where the generic scaffold finishes); the TB
cell-2 positive-but-unjudged reading stands for TB only and does
not transfer. Honest caveat: the common-clean comparison rests on
2 tasks / 7 rows, and the generic leg's TS tasks are fully burned
by the 429 burst, so the size of the deficit on TS tasks is
unmeasured — a Pro re-fire is owed post-wave to size it, but no
re-fire is needed to see the direction. The runner stamped a tuned
transition on suite completion and `eval-status.json` records
`live-eval`; the governing check, `ra harness gate
minimax-m3.1-flash --suite pro`, **REFUSED (exit 3)**: only one
live pro summary exists, no previous live summary to compare
against (`benchmarks/gate-state.json`). The tuned label is
therefore **not earned** — a label resting on 13 excluded
zero-token profile rows, a first-ever pro summary, and a profile
leg that loses to generic would be void. Minimax joins the repair
targets (profile pacing/timeout lever: deadline-bound stalls, tool
failures 16/72 vs generic 29/263). No profile edit mid-wave, so
the remaining 2 cells stay comparable. Cells banked: **6/8**; cell
7 (Pro qwen4-35b-a3b on TSDATA, `bench-2026-12-11T00-20-03`) in
flight under wave v20. ≥4 tuned-families gate: **0 earned** —
kimi, qwen4, laguna and minimax all repair targets, 2 cells
remain (both Pro).

### Cell 7 — Pro qwen4-35b-a3b on TSDATA (banked 2026-12-11)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T00-20-03.jsonl`, bank commit
`b2fa82f`). Provenance: runId `bench-2026-12-11T00-20-03`, served
model `feverdream/tsdata-qwen4` on 48/48 rows (TSDATA local lane,
local-class-via-gateway — never true-local), live=true 48/48,
scaffold `ra-bench-scaffold-v1`, controls 8/8 ok, runs=3, cell
span 2026-12-11T00:21:05Z–01:55:47Z (resumed under wave v21 after
a VM reboot; no re-fire), tokens profile 932,519 + generic
717,519 = 1,650,038 (excluding three anomalous generic token
parses — pro-py-ledger r1 PASS at 57,572,819, pro-py-parser r2
PASS at 57,540,388, pro-ts-cart r1 edit-format-reject at
55,015,252: excluded from token totals only; the rows stay in
the rates), tool attempts 291/268 with failures 24/55.
**Exclusions: 9 provider-error rows (5 profile + 4 generic) —
profile: pro-py-inventory r2 (68,600 tok; a 24-step-limit exit
the runner classifies provider-error — named separately below),
pro-py-ledger r1+r2, pro-ts-cart r2, pro-ts-duration r2
(zero-token), all TSDATA inference-stream errors; generic:
pro-py-inventory r2, pro-py-ledger r2, pro-ts-refactor r2
(stream errors) + pro-ts-retry r1 (blank reply) — excluded from
clean rates below. 39 clean rows survive and both legs cover
8/8 tasks, so raw, clean and common-clean are the same task
set.** Clean non-pass rows stay in: profile 1 edit-format-reject;
generic 3 edit-format-reject, 3 wrong-answer, 3 timeout.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/tsdata-qwen4 | qwen4-35b-a3b | 0.750 (18/24) | 1.000 | 0.938 (18/19 clean, 8 tasks) | 5 | 29614.5 | 59066ms | $0 gw | bench-2026-12-11T00-20-03 |
| 2026-12-11 | pro | feverdream/tsdata-qwen4 | generic | 0.458 (11/24) | 0.875 | 0.542 (11/20 clean, 8 tasks) | 4 | 37448.5 | 46405ms | $0 gw | bench-2026-12-11T00-20-03 |

**Read: profile beats generic on every cut — the wave's
strongest profile result.** Δ +0.292 raw, +0.396 clean p@1
(per-task mean over clean tasks, re-verified against cells
3–6), head-to-head 5 wins / 0 losses / 3 ties, pass@3 1.000 vs
0.875, at fewer median tokens (29,614.5 vs 37,448.5) and far
fewer tool failures (24/291 vs 55/268); median wall is slower
(59,066ms vs 46,405ms). Sensitivity: the one debatable
exclusion — profile pro-py-inventory r2, a step-limit exit
classified provider-error — changes nothing: kept in as a
fail, clean p@1 is 0.896, still +0.354 over generic. The
governing check, `ra harness gate qwen4-35b-a3b --suite pro`,
returned **PASS (exit 0)** — "pass@1 improved 0.0% → 75.0%" vs
previous summary `bench-2026-12-05T22-11-53`
(`benchmarks/gate-state.json`). That baseline is **void**, the
same defect as cell 3's: its 48 rows carry **0 tokens in
total** (gateway 502s classified wrong-answer) — every row is
excluded under the provenance rule, so the gate's improvement
claim rests on a provider-dead comparator. The tuned label is
therefore **not yet earned** despite the mechanical PASS; but
unlike cell 3, this cell's own profile-vs-generic evidence is
scoreable and positive on full clean coverage. Qwen4-Pro is
the wave's leading tuned candidate: one clean Pro re-fire
(a second live pro summary judged against this one) is what
earns or refuses the label. The TB cell-3 repair-target
reading stands for TB only. Cells banked: **7/8**.

### Cell 8 — Pro nemotron-3-ultra (banked 2026-12-11)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T01-55-48.jsonl`, bank commit
`42ed46f`). Provenance: runId `bench-2026-12-11T01-55-48`,
served model `feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b`
on 48/48 rows, live=true 48/48, scaffold
`ra-bench-scaffold-v1`, controls 8/8 ok, runs=3, cell span
2026-12-11T01:56:16Z–02:34:53Z (single uninterrupted run under
wave v21), tokens profile 225,096 + generic 252,758 = 477,854
(no anomalous parses), tool attempts 260/254 with **0 failures
on both legs**. **Exclusions: 4 provider-error rows, all
generic, all chatStream 429 rate-limit — pro-ts-duration r3,
pro-ts-refactor r1+r2, pro-ts-retry r2 — excluded from clean
rates below; the profile leg has zero exclusions. 44 clean
rows survive, both legs cover 8/8 tasks.** Clean non-pass rows
stay in: profile 3 edit-format-reject + 1 wrong-answer
(pro-py-parser 0/3 is the profile leg's only task loss);
generic 1 edit-format-reject.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b | nemotron-3-ultra | 0.833 (20/24) | 0.875 | 0.833 (20/24 clean, 8 tasks) | 0 | 8709 | 32138.5ms | $0 gw | bench-2026-12-11T01-55-48 |
| 2026-12-11 | pro | feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b | generic | 0.792 (19/24) | 1.000 | 0.958 (19/20 clean, 8 tasks) | 4 | 10518 | 50420.5ms | $0 gw | bench-2026-12-11T01-55-48 |

**Read: the model is strong, the profile adds nothing clean —
NOT tuned, a repair target of the mild kind.** Raw Δ is +0.042
for the profile, but that edge is entirely generic's 4 burned
429 rows: clean p@1 is 0.833 vs 0.958, Δ −0.125, head-to-head
3 wins / 1 loss / 4 ties, pass@3 0.875 vs 1.000. The profile
leg is cheaper and faster (median 8,709 vs 10,518 tok;
32,138.5ms vs 50,420.5ms) and both legs are tool-clean, so
the repair lever is narrow: pro-py-parser (profile 0/3 vs
generic 2/3) plus edit-format-reject (3 vs 1). The runner
stamped a tuned transition on suite completion and
`eval-status.json` records `live-eval`; the governing check,
`ra harness gate nemotron-3-ultra --suite pro`, **REFUSED
(exit 3)**: only one live pro summary exists
(`benchmarks/gate-state.json`). The tuned label is **not
earned** — a label resting on a first-ever summary and a
clean-rate loss to generic would be void. Nemotron's first
live summary is banked as the baseline a re-fire can be
judged against. Cells banked: **8/8 — wave complete.**

### NVIDIA wave final table (2026-12-11)

All eight cells banked with verifiable live rows (runId,
served model, live=true, nonzero-token provenance recomputed
per cell above; the v1 Kimi generic 13.9% stays VOID and is
not cited). Clean p@1 is the per-task mean over clean tasks
after excluding provider-error and zero-token rows, each
named in its cell section.

| Cell | Suite | Profile | pass@1 prof/gen | clean p@1 prof/gen | Δ clean | Excluded | Gate | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | tb | kimi-k3.1-pro | 0.111 / 0.222 | 0.111 / 0.361 | −0.250 | 20 | REFUSED | repair target |
| 2 | tb | minimax-m3.1-flash | 0.250 / 0.056 | 0.250 / 0.067 | +0.183 | 10 | REFUSED | positive, unjudged |
| 3 | tb | qwen4-35b-a3b | 0.278 / 0.361 | 0.306 / 0.444 | −0.139 | 11 | PASS (void baseline) | repair target (TB) |
| 4 | tb | laguna-s-2.1 | 0.194 / 0.194 | 0.194 / 0.259 | −0.065 | 12 | REFUSED | repair target |
| 5 | pro | kimi-k3.1-pro | 0.042 / 0.083 | 0.125 / 0.250 | −0.125 | 36 | REFUSED | provider-degraded, re-fire owed |
| 6 | pro | minimax-m3.1-flash | 0.042 / 0.333 | 0.067 / 0.708 | −0.642 | 26 | REFUSED | repair target |
| 7 | pro | qwen4-35b-a3b | 0.750 / 0.458 | 0.938 / 0.542 | +0.396 | 9 | PASS (void baseline) | positive candidate, re-fire earns/refuses |
| 8 | pro | nemotron-3-ultra | 0.833 / 0.792 | 0.833 / 0.958 | −0.125 | 4 | REFUSED | repair target (narrow lever) |

**≥4 tuned-families gate: NOT MET.** Earned under the
governing gate plus provenance: **0 of the wave's 5 families**
(kimi, minimax, qwen4, laguna, nemotron). Two mechanical gate
PASSes (qwen4 TB + Pro) both rest on void zero-token Dec-5
baselines and earn nothing. Two families carry genuinely
positive profile-vs-generic evidence awaiting one clean
re-fire each: qwen4-Pro (Δ +0.396 clean, full 8/8 coverage)
and minimax-TB (Δ +0.183 clean, generic TS tasks partly
burned). Kimi (both suites), laguna, minimax-Pro and
nemotron-Pro are repair targets with named levers (timeout/
pacing, edit-format, parser task). Pre-wave, glm-5.3 holds a
gate PASS on Pro (2026-12-06, old-key lane, outside the
director's NVIDIA-only policy) — even counting it, 1 < 4.
The V1.0.0 bump is not made here; the gate needs post-wave
profile repairs plus clean re-fires (qwen4-Pro first — its
baseline is now banked and scoreable).


## Iteration-2 re-gate wave (2026-12-11, in progress)

Post-NVIDIA-wave repairs (dialects, completion bound, per-family
profile repairs; HEAD `49cca8e`, ra 1653/0) re-gated live: 8 paired
cells from `benchmarks/ITERATION2_FIRE_LIST.md`, each
`bench run --generic --runs 3 --live`, per-cell banking, then
`ra harness gate <profile> --suite <suite>`. A tuned label is
earned only on a gate PASS against a non-void live-vs-live
baseline, recomputed from raw rows under the provenance rule.

### Cell A1 — Pro qwen4-35b-a3b (banked 2026-12-11)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T03-04-45.jsonl`, bank commit
`92529fd`). Provenance: runId `bench-2026-12-11T03-04-45`, served
model `feverdream/tsdata-qwen4` on 48/48 rows, live=true 48/48,
scaffold `ra-bench-scaffold-v1`, controls 8/8 ok, runs=3, cell
span 2026-12-11T03:05:32Z–04:39:55Z (1 row banked pre-reboot,
47 after the v2 `--resume` — same runId, checkpointed rows),
tokens profile 1,018,007 + generic 777,066 = 1,795,073, tool
attempts 351/283 with 43/41 failures. **Exclusions: 8
provider-error rows (16.7% of 48, under the 25% degraded line) —
profile: pro-py-ledger r2 (blank reply), pro-py-parser r1+r2+r3
(TSDATA inference-stream errors, r1+r3 zero-token); generic:
pro-py-inventory r2 (stream error, zero-token), pro-py-inventory
r3 (step-limit exit classified provider-error — debatable, see
sensitivity), pro-py-ledger r2 (stream error), pro-ts-cart r1
(blank reply) — excluded from clean rates below. 40 clean rows
survive; the profile leg's clean set covers 7/8 tasks
(pro-py-parser is entirely provider-burned), generic covers
8/8.** Clean non-pass rows stay in: profile 2 timeout (24-step
limit) + 2 wrong-answer (bash-policy check-unavailable refusals);
generic 2 edit-format-reject.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/tsdata-qwen4 | qwen4-35b-a3b | 0.667 (16/24) | 0.875 | 0.810 (16/20 clean, 7 tasks) | 4 | 42949.5 | 77800.5ms | $0 gw | bench-2026-12-11T03-04-45 |
| 2026-12-11 | pro | feverdream/tsdata-qwen4 | generic | 0.750 (18/24) | 1.000 | 0.917 (18/20 clean, 8 tasks) | 4 | 27839.5 | 48808.5ms | $0 gw | bench-2026-12-11T03-04-45 |

**Read: the re-fire refuses the label the first fire could not
earn — qwen4-Pro is NOT tuned.** The governing check,
`ra harness gate qwen4-35b-a3b --suite pro`, returned **FAIL
(exit 1)** — "pass@1 dropped 75.0% → 66.7% (tolerance 0.0%);
flipped pass→fail: pro-py-parser, pro-py-queue, pro-ts-refactor,
pro-ts-retry" — judged against the previous live pro summary
`bench-2026-12-11T00-20-03` (NVIDIA wave cell 7), a non-void
live-vs-live baseline, so this FAIL is a real verdict, not a
refusal (`benchmarks/gate-state.json`). The profile-vs-generic
evidence agrees: Δ −0.083 raw, Δ −0.095 common-clean (0.810 vs
0.905 over the 7 shared clean tasks; head-to-head 1 win / 2
losses / 4 ties), pass@3 0.875 vs 1.000, at 1.54× median tokens
and 1.59× median wall. Sensitivity: keeping the one debatable
exclusion (generic pro-py-inventory r3) in as a fail moves
generic common-clean to 0.857 — the profile still loses.
Cell 7's +0.396 clean reading does not survive its re-fire:
generic recovered from 0.458 to 0.750 raw while the profile fell
from 0.750 to 0.667, with pro-py-parser provider-burned on the
profile leg (3/3 stream errors) and pro-ts-retry the clean loss
(1/3 vs 3/3). The runner's suite-completion tuned transition is
void against the gate FAIL. Next lever for qwen4-Pro, from row
evidence: step-limit timeouts (2) and the pro-ts-retry clean
loss; the parser task needs a provider-clean re-fire to judge at
all. Cells banked: **1/8**. Tuned families earned: **0/5**.

### Cell A2 — TB minimax-m3.1-flash (banked 2026-12-11) — PROVIDER-DEGRADED, NOT SCOREABLE

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T04-39-56.jsonl`, bank commit
`9c8b898`). Provenance: runId `bench-2026-12-11T04-39-56`, served
model `feverdream/nvidia/minimaxai/minimax-m3.1-flash` on 72/72
rows, live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls
12/12 ok, runs=3, cell span 2026-12-11T04:43:43Z–06:35:16Z (23
rows banked pre-reboot, 49 after the v3 `--resume` — same runId,
checkpointed rows), tokens profile 60,285,494 + generic 103,129
(provider-error-contaminated — not a cost comparison; the profile
leg's pre-resume rows burned retry context against 429s), tool
attempts 171/125 with 32/17 failures. **Exclusions: 55/72 rows
(76.4%) carry a `chatStream` provider error — profile 26/36
(all 429 Too Many Requests: 18 classed provider-error + 8
timeout-with-429), generic 29/36 (28× 429 + 1× 502: 21
provider-error + 8 timeout-with-429) — far past the 25%
degraded line, so this cell is typed provider-degraded / not
scoreable and no quality delta is judged from it.** Only 17
provider-clean rows survive (profile 10 rows / 7 tasks, generic
7 rows / 5 tasks); 6 zero-token rows sit inside the excluded set
(profile tb-checksum-manifest r3, tb-dedupe r2; generic
tb-build-fix r2, tb-csv-transform r1, tb-fix-script r2,
tb-symlink-repair r1). Clean non-pass rows stay in: profile 3
timeout + 6 wrong-answer (incl. 3 bash-policy
check-unavailable), generic 1 timeout + 3 wrong-answer. The
minimax route rate-limits under sustained bench streaming load
while light probes pass (Bun 8-token probes returned HTTP 200 ×5
at 2026-12-11T05:44Z, minutes before resumed row 24 hit 429
again) — a provider-capacity fact, not a profile verdict.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | tb | feverdream/nvidia/minimaxai/minimax-m3.1-flash | minimax-m3.1-flash | 0.028 (1/36) | 0.083 | 0.100 (1/10 clean, 7 tasks) | 26 | 2202.5 | 46741.5ms | $0 gw | bench-2026-12-11T04-39-56 |
| 2026-12-11 | tb | feverdream/nvidia/minimaxai/minimax-m3.1-flash | generic | 0.083 (3/36) | 0.167 | 0.429 (3/7 clean, 5 tasks) | 29 | 1933 | 50948.5ms | $0 gw | bench-2026-12-11T04-39-56 |

**Read: NOT SCOREABLE — minimax-TB is neither tuned nor
refused on this cell; it is unjudged.** The raw numbers
(0.028 vs 0.083) and the common-clean reading (0.250 vs 0.250,
Δ 0.000 over the 4 shared clean tasks — tb-checksum-manifest,
tb-dedupe, tb-log-count, tb-symlink-repair, on 1–3 rows per
task-arm) are recorded for provenance only and carry no quality
claim at this sample size. The governing check, `ra harness
gate minimax-m3.1-flash --suite tb`, returned **FAIL (exit 1)**
— "pass@1 dropped 25.0% → 2.8% (tolerance 0.0%)" against the
previous live tb summary `bench-2026-12-09T17-16-34` (NVIDIA
wave cell 2) — but the 2.8% rests on 26 excluded provider-error
rows, so the FAIL is **void as a quality verdict** under the
provenance rule: a gate judgment cannot stand on a
provider-dead leg. The runner's suite-completion tuned
transition is likewise void. Tuned NOT earned, and no repair
lever is read from this cell — the minimax pacing repair
(`260f1ed`) remains unjudged until a provider-clean re-fire.
Next lever: re-fire A2 (and judge B3 pro minimax with the same
429 caution) when the minimax route holds under bench load —
paced/serialised firing or a quieter window; the profile-clean
rows that did run (1 pass, tb-log-count r1) are too few to aim
a repair. Cells banked: **2/8**. Tuned families earned:
**0/5**.

### Cell A3 — Pro kimi-k3.1-pro (banked 2026-12-11) — SCOREABLE TIE; GATE PASS VOID FOR TUNED (provider-dead baseline)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T06-35-18.jsonl`, bank commit
`65a1990`). Provenance: runId `bench-2026-12-11T06-35-18`, served
model `feverdream/nvidia/moonshotai/kimi-k3.1-pro` on 48/48
rows, live=true 48/48, scaffold `ra-bench-scaffold-v1`, controls
8/8 ok, runs=3, cell span 2026-12-11T06:37:56Z–09:02:57Z (12
rows banked pre-reboot, 36 after the v4 `--resume` — same runId,
checkpointed rows), tool attempts 171/164 with 0/0 failures, no
zero-token rows (min 794 tok). **Exclusions: 3/48 rows (6.3%)
classed provider-error — profile 1/24 (pro-py-ledger r2,
blank-reply guard bound), generic 2/24 (pro-py-ledger r2+r3,
gateway 503 queue max_wait) — well under the 25% degraded line,
so this cell is scoreable.** One further profile non-pass
(pro-ts-cart r3) is classed timeout but carries a `chatStream
429` verify error; it is provider-tainted and named as such
below. Token accounting is not credible on 3 profile rows
(pro-py-parser r1+r2, pro-py-queue r3 report ~60M tokens each,
48M in / 12M out — a provider accounting artifact; all three
rows pass task verification, so pass verdicts stand, but no
token or cost comparison is drawn from this cell; profile
median 11,006.5 tok is reported for provenance only).

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/nvidia/moonshotai/kimi-k3.1-pro | kimi-k3.1-pro | 0.917 (22/24) | 1.000 | 0.957 (22/23 clean, 8 tasks) | 1 | 11006.5 | 140671ms | $0 gw | bench-2026-12-11T06-35-18 |
| 2026-12-11 | pro | feverdream/nvidia/moonshotai/kimi-k3.1-pro | generic | 0.917 (22/24) | 1.000 | 1.000 (22/22 clean, 8 tasks) | 2 | 10574 | 132582ms | $0 gw | bench-2026-12-11T06-35-18 |

**Read: the kimi profile TIES generic — it does not beat it.**
Raw Δ 0.000 (22/24 vs 22/24); excluding the 3 provider-error
rows, profile 22/23 (0.957) vs generic 22/22 (1.000), Δ −0.043,
and the single profile clean fail is the 429-tainted timeout
above — excluding it too, 22/22 vs 22/22, Δ 0.000. Common-clean
covers all 8 tasks. Generic's clean 1.000 rests on one clean
ledger row (1/1; its other two ledger rows are the excluded
503s), so the clean gap is one tainted row deep, not a profile
deficit. The governing check, `ra harness gate kimi-k3.1-pro
--suite pro`, returned **PASS (exit 0)** — "pass@1 improved
4.2% → 91.7%" against the previous live pro summary
`bench-2026-12-10T15-31-37` — but that baseline is
provider-degraded: 36/48 provider-error rows (75%; profile
19/24, clean cover 5 rows / 4 tasks, 6 zero-token rows), typed
not scoreable when published. Under the provenance rule a gate
PASS earns tuned only on a non-void live-vs-live baseline, so
this PASS is **void as tuned-earning evidence**: the 87.5-point
jump is mostly the gateway 503 queue clearing, not proven
harness gain, and the paired generic leg in this same cell
recovered to 0.917 alongside the profile. The runner's
suite-completion tuned transition is likewise void. Tuned NOT
earned. What A3 does prove: the kimi 503-ride-out repair
(`d2838fd`) plus a recovered route carries the profile to
8/8 tasks at pass@3 with zero tool-call failures, and A3 now
stands as a non-void baseline — the next kimi pro gate
comparison (or a B2 tb win against a clean baseline) can earn
tuned honestly. Next lever: pro-ts-cart timeout row is
provider-tainted, no clean profile loss to repair from this
cell; judge kimi on B2 (tb) next. Cells banked: **3/8**. Tuned
families earned: **0/5**.

### Cell B1 — Pro nemotron-3-ultra (banked 2026-12-11) — PROVIDER-DEGRADED, NOT SCOREABLE

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T09-02-58.jsonl`, bank commit
`21d8419`). Provenance: runId `bench-2026-12-11T09-02-58`, served
model `feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b` on
48/48 rows, live=true 48/48, scaffold `ra-bench-scaffold-v1`,
controls 8/8 ok, runs=3, cell span 2026-12-11T09:03:48Z–
10:52:39Z (6 rows banked pre-reboot under v4, 42 after the v5
`--resume` at 09:51:48Z — same runId, checkpointed rows), tokens
profile 136,820 + generic 108,132 = 244,952, tool attempts
176/137 with 0/0 failures. **Exclusions: 29/48 rows (60.4%)
classed provider-error — profile 14/24 (13× `chatStream 429` +
1× ECONNRESET on pro-py-ledger r3), generic 15/24 (all 429) —
far past the 25% degraded line, so this cell is typed
provider-degraded / not scoreable and no quality delta is judged
from it.** Only 19 provider-clean rows survive (profile 10 rows /
5 tasks — pro-py-ledger, pro-py-queue and pro-ts-refactor are
entirely provider-burned 9/9 on the profile leg; generic 9 rows /
7 tasks, pro-ts-refactor burned 3/3); 4 zero-token rows sit
inside the excluded set (profile pro-py-inventory r3,
pro-py-ledger r2; generic pro-py-ledger r1, pro-ts-duration r3).
Clean non-pass rows stay in: 2 edit-format-reject per arm, all
four on pro-py-parser (agent ended without applying edits) — a
shared task-level loss, not profile-specific evidence. The
nemotron route rate-limits under sustained bench streaming load
while light probes pass (Bun probes returned HTTP 200 ×5 at
2026-12-11T09:51Z, before the resumed rows hit 429 again) — a
provider-capacity fact, not a profile verdict.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b | nemotron-3-ultra | 0.333 (8/24) | 0.500 | 0.800 (8/10 clean, 5 tasks) | 14 | 5393.5 | 67916.5ms | $0 gw | bench-2026-12-11T09-02-58 |
| 2026-12-11 | pro | feverdream/nvidia/nvidia/nemotron-3-ultra-550b-a55b | generic | 0.292 (7/24) | 0.750 | 0.778 (7/9 clean, 7 tasks) | 15 | 3144.5 | 54067.5ms | $0 gw | bench-2026-12-11T09-02-58 |

**Read: NOT SCOREABLE — nemotron-Pro is neither tuned nor
refused on this cell; it is unjudged.** The raw numbers (0.333
vs 0.292) and the common-clean reading (0.800 vs 0.714, Δ
+0.086 over the 5 shared clean tasks — pro-py-inventory,
pro-py-parser, pro-ts-cart, pro-ts-duration, pro-ts-retry, on
1–3 rows per task-arm) are recorded for provenance only and
carry no quality claim at this sample size. The governing
check, `ra harness gate nemotron-3-ultra --suite pro`, returned
**FAIL (exit 1)** — "pass@1 dropped 83.3% → 33.3% (tolerance
0.0%); flipped pass→fail: pro-py-inventory, pro-py-ledger,
pro-py-queue, pro-ts-duration, pro-ts-retry" — against the
previous live pro summary `bench-2026-12-11T01-55-48` (NVIDIA
wave cell 8), itself a non-void baseline (profile 20/24,
provider-error 0 profile / 4 generic, clean cover 8/8 tasks
both arms, recomputed). But B1's 33.3% rests on 14 excluded
provider-error rows on the latest leg, so the FAIL is **void as
a quality verdict** under the provenance rule: a gate judgment
cannot stand on a provider-dead leg. The runner's
suite-completion tuned transition is likewise void. Tuned NOT
earned, and the nemotron aggressive repair (`148de21`) remains
unjudged until a provider-clean re-fire. Next lever: re-fire B1
when the nemotron route holds under bench load — paced/
serialised firing or a quieter window; the one clean signal
worth carrying is pro-py-parser, where both arms lose 0/2 clean
to edit-format-reject, so the parser edit-format lever is
shared, not nemotron-specific. Wave C completeness (nemotron
TB) fires only if the tuned count still needs it — flagged at
the final report, not fired here. Cells banked: **4/8**. Tuned
families earned: **0/5**.

### Cell B2 — TB kimi-k3.1-pro (banked 2026-12-11) — SCOREABLE PROFILE WIN; GATE PASS VOID FOR TUNED (provider-dead baseline)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T10-52-45.jsonl`, bank commit
`5db6a53`). Provenance: runId `bench-2026-12-11T10-52-45`, served
model `feverdream/nvidia/moonshotai/kimi-k3.1-pro` on 72/72 rows,
live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls 12/12
ok, runs=3, cell span 2026-12-11T10:53:44Z–14:39:33Z (44 rows
banked pre-reboot under v6, 28 after the v7 `--resume` fired
13:46:59Z — same runId, checkpointed rows), tool attempts 160/126
with 0/0 failures. **Exclusions: 13/72 rows (18.1%) classed
provider-error — profile 3/36 (1× `chatStream 503` queue on
tb-log-count r1, 2× blank-reply guard on tb-csv-transform r3 and
tb-log-forensics r3), generic 10/36 (6× `chatStream 503` queue,
3× `chatStream 429`, 1× blank-reply guard on tb-rename-batch
r2) — under the 25% degraded line, so this cell is scoreable.**
Zero-token rows: 0. Provider-clean cover is 12/12 tasks on both
arms. One shared harness class is named, not excluded: 18 rows
(9 profile, 9 generic) fail on the verifier's bash-policy
"check unavailable" refusal (substitution/unbalanced-quote check
commands the policy cannot segment — tb-checksum-manifest,
tb-symlink-repair, tb-log-forensics, tb-build-fix, tb-log-count,
tb-rename-batch) — a verifier lever hitting both arms equally,
inflating timeouts on both sides; it is RA-side work owed, not a
provider fact. Three profile rows carry the provider's
~60M-token accounting artifact (profile token total is therefore
not claimed; passes stand on their rows).

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | tb | feverdream/nvidia/moonshotai/kimi-k3.1-pro | kimi-k3.1-pro | 0.556 (20/36) | 0.667 | 0.606 (20/33 clean, 12 tasks) | 3 | 3921 | 115303ms | $0 gw | bench-2026-12-11T10-52-45 |
| 2026-12-11 | tb | feverdream/nvidia/moonshotai/kimi-k3.1-pro | generic | 0.333 (12/36) | 0.500 | 0.462 (12/26 clean, 12 tasks) | 10 | 3183 | 102479ms | $0 gw | bench-2026-12-11T10-52-45 |

**Read: SCOREABLE — the kimi profile beats generic on TB,
clean Δ +0.144 (0.606 vs 0.462), raw Δ +0.222 (0.556 vs 0.333),
common-clean 12/12 tasks.** The governing check, `ra harness
gate kimi-k3.1-pro --suite tb`, returned **PASS (exit 0)** —
"pass@1 improved 11.1% → 55.6%; degraded tasks:
tb-csv-transform" — against the previous live tb summary
`bench-2026-12-09T12-46-38` (NVIDIA wave cell 1). That baseline
is provider-degraded on recompute: 51/72 rows (70.8%) carry
chatStream/blank-reply provider errors (profile 26/36, generic
25/36; 20 zero-token rows inside the excluded set), leaving the
baseline profile leg at 10 clean rows over 7/12 tasks. The
11.1% → 55.6% jump is therefore gateway recovery, not a proven
harness gain — the paired generic leg also recovered (raw 0.222
→ 0.333) — so the PASS is **void for tuned** under the
provenance rule: tuned is earned only on a non-void
live-vs-live baseline. The runner's suite-completion tuned
transition is likewise void. Tuned NOT earned. What B2 does
prove: on a scoreable leg the profile outruns generic on every
reading (raw, clean, common-clean), and B2 now stands as a
non-void TB baseline (clean cover 12/12 both arms) — the next
kimi TB gate against B2 can earn tuned honestly. Next levers
from row evidence: (1) the bash-policy verifier class (18 rows,
both arms) is the single largest loss pool — fixing the
segment-wise check refusal lifts both arms and sharpens every
future TB reading; (2) tb-csv-transform is the profile's one
clean task loss (0/2 clean + 1 blank-reply) where generic also
scores 0/2 clean — shared task lever; (3) profile timeouts with
failedChecks (tb-env-merge r1, tb-rename-batch r3) are the
remaining profile-specific losses. Cells banked: **5/8**. Tuned
families earned: **0/5**.

### Cell B3 — Pro minimax-m3.1-flash (banked 2026-12-11) — PROVIDER-DEGRADED, NOT SCOREABLE; GATE PASS VOID FOR TUNED

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T14-39-34.jsonl`, bank commit
`c4bd3e9`). Provenance: runId `bench-2026-12-11T14-39-34`,
served model `feverdream/nvidia/minimaxai/minimax-m3.1-flash`
on 48/48 rows, live=true 48/48, scaffold
`ra-bench-scaffold-v1`, controls 8/8 ok, runs=3, cell span
2026-12-11T14:40:38Z–16:57:54Z (9 rows banked pre-reboot under
v7, 39 after the v8 `--resume` fired 15:45:57Z — same runId,
checkpointed rows), tool attempts 157/135 with 27/16 failures.
**Exclusions: 39/48 rows (81.2%) are provider-caused — 35
classed provider-error (profile 16/24, generic 19/24; 38×
`chatStream 429` + 1× `chatStream 502` across the cell) plus 4
timeout rows whose verifyError is itself a `chatStream 429`
(profile 3: pro-py-inventory r2+r3, pro-ts-cart r3; generic 1:
pro-ts-duration r3) — far over the 25% degraded line, so this
cell is provider-degraded and not scoreable.** Zero-token rows:
6 (3 profile, 3 generic), all inside the provider-error set.
Provider-clean cover collapses to 9 rows total: profile 5 rows
over 3/8 tasks, generic 4 rows over 3/8 tasks; common-clean is
2 tasks (pro-py-parser, pro-py-queue) on 4 vs 3 rows. One
profile row (pro-py-inventory r3, itself a timeout-429 row)
carries a ~48M-token provider accounting artifact; no token
claim is made for this cell. This is A2's minimax 429 storm
repeating on the Pro suite: the minimax route rate-limits
under bench load on both suites.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | pro | feverdream/nvidia/minimaxai/minimax-m3.1-flash | minimax-m3.1-flash | 0.167 (4/24) | 0.250 | 0.800 (4/5 strict-clean, 3 tasks) | 19 | 3353 | 59149ms | $0 gw | bench-2026-12-11T14-39-34 |
| 2026-12-11 | pro | feverdream/nvidia/minimaxai/minimax-m3.1-flash | generic | 0.083 (2/24) | 0.250 | 0.500 (2/4 strict-clean, 3 tasks) | 20 | 1250.5 | 44367ms | $0 gw | bench-2026-12-11T14-39-34 |

Clean p@1 above is strict provider-clean (provider-error,
timeout-429 and zero-token rows excluded); the summary's
provider-error-only clean reads 0.400 vs 0.375. Raw pass@1
(0.167 vs 0.083) is provenance-only — it measures the 429
storm, not the harness. **Read: NOT SCOREABLE.** The governing
check, `ra harness gate minimax-m3.1-flash --suite pro`,
returned **PASS (exit 0)** — "pass@1 improved 4.2% → 16.7%;
degraded tasks: pro-ts-refactor" — against the previous live
pro summary `bench-2026-12-10T17-28-55`. The PASS is **void
for tuned**: the latest leg is provider-degraded (81.2%
provider-caused rows), and the baseline cell is degraded too
on recompute (profile 23/24 timeout rows + 1 pass; generic
13/24 provider-error) — neither leg supports a live-vs-live
quality claim. The runner's suite-completion tuned transition
is likewise void. Tuned NOT earned. The minimax pacing repair
(`260f1ed`) remains unjudged: A2 (tb) and B3 (pro) both
429-stormed before the repair could be measured. The few
clean rows lean profile (parser 3/3 + queue r1 vs generic
parser r2 + queue r2; profile's one strict-clean fail is a
900s deadline timeout on pro-ts-refactor r2) — 5 vs 4 rows is
a hint, not evidence. Next lever: provider-clean re-fire of
minimax when the route holds under bench load (paced /
serialised requests or a quieter gateway window); until then
minimax cannot earn or lose tuned honestly. Cells banked:
**6/8**. Tuned families earned: **0/5**.

### Cell B4 — TB qwen4-35b-a3b (banked 2026-12-11) — SCOREABLE PROFILE WIN; GATE PASS NON-VOID — QWEN4 TUNED EARNED (tb)

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T16-58-00.jsonl`, bank commit
`67ad2ed`). Provenance: runId `bench-2026-12-11T16-58-00`,
served model `feverdream/tsdata-qwen4` on 72/72 rows,
live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls
12/12 ok, runs=3, cell span 2026-12-11T16:58:31Z–18:12:33Z
(26 rows banked pre-reboot under v8, killed 17:10Z; 46 after
the v9 `--resume` fired 17:54:26Z — same runId, checkpointed
rows), tokens profile 502,096 + generic 303,496 = 805,592,
tool attempts 208/173 with 4/3 failures. **Exclusions: 11/72
provider-error rows (15.3%, under the 25% degraded line) —
profile 4 (tb-build-fix r3, tb-csv-transform r2, tb-dedupe r2,
tb-rename-batch r1 — all TSDATA inference-stream errors);
generic 7 (6 stream errors + tb-fix-script r1 blank reply) —
excluded from clean rates below; 1 zero-token row sits inside
the excluded set (generic tb-csv-transform r1).** 61 clean
rows survive, covering 12/12 tasks on both arms; common-clean
is the full 12 tasks. Clean non-pass rows stay in: profile 15
(9 wrong-answer, 4 edit-format-reject, 1 timeout on
tb-symlink-repair r1, 1 tool-call-malformed on
tb-symlink-repair r2); generic 15 (10 edit-format-reject, 5
wrong-answer). A `bash-policy` check-unavailable verifyError
rides on 23 rows (profile 15, generic 8) across failure
classes — named, not excluded: the verifier-refusal lever is
shared, but the profile arm trips it nearly twice as often.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | tb | feverdream/tsdata-qwen4 | qwen4-35b-a3b | 0.472 (17/36) | 0.917 | 0.531 (17/32 clean, 12 tasks) | 4 | 11520 | 27752.5ms | $0 gw | bench-2026-12-11T16-58-00 |
| 2026-12-11 | tb | feverdream/tsdata-qwen4 | generic | 0.389 (14/36) | 0.750 | 0.483 (14/29 clean, 12 tasks) | 7 | 6504.5 | 18435ms | $0 gw | bench-2026-12-11T16-58-00 |

**Read: SCOREABLE profile win, modest — and the first
non-void gate PASS of the iteration-2 wave.** Raw Δ +0.083,
clean Δ +0.048 (common-clean = clean here, 12/12 tasks),
pass@3 0.917 vs 0.750, at 1.77× median tokens and 1.51×
median wall. The governing check, `ra harness gate
qwen4-35b-a3b --suite tb`, returned **PASS (exit 0)** —
"pass@1 improved 27.8% → 47.2%; degraded tasks: tb-dedupe,
tb-log-forensics" — against the previous live tb summary
`bench-2026-12-10T07-47-02` (NVIDIA wave cell 3). The PASS
is **non-void**: the baseline recomputes clean (11/72
provider-error, 15.3%; clean cover 12/12 tasks both arms —
profile clean 10/30 = 0.333 vs generic 13/31 = 0.419, so the
profile trailed generic at baseline; the baseline profile
leg carries ~40M-token provider accounting-artifact rows —
passes stand, no token claim), and the latest leg is
scoreable at the same 15.3%. Both legs live-vs-live, so the
PASS **earns tuned for qwen4 on the tb suite** — the profile
also flipped its within-run standing, from clean −0.086 vs
generic at baseline to +0.048 here. Named plainly: the A1
pro gate FAIL against its non-void baseline (75.0% → 66.7%)
still stands, so qwen4's family verdict is mixed across
suites — tuned rests on tb, and a pro re-fire against the A1
baseline (`bench-2026-12-11T00-20-03`) is the resolving
lever. Per-task vs baseline, the profile gained on 8 tasks
(tb-env-merge 0/3→2/3 the largest) and regressed on 2
(tb-dedupe 1/3→0/3, tb-log-forensics 2/3→1/3 — the gate's
degraded pair). Next levers, from row evidence: the
bash-policy verifier fix (23 tainted rows, profile-heavier
15 vs 8 — substitution/unbalanced-quote commands the checker
refuses segment-wise), the dedupe/log-forensics regressions,
and the pro re-fire. Cells banked: **7/8**. Tuned families
earned: **1/5** (qwen4, tb).

### Cell B5 — TB laguna-s-2.1 (banked 2026-12-11/12) — SCOREABLE PROFILE LOSS; GATE FAIL — TUNED NOT EARNED

Live lane, recomputed from raw rows
(`benchmarks/runs/bench-2026-12-11T18-12-37.jsonl`, bank commits
`e746dd2` + gate-state `464eeb3`). Provenance: runId
`bench-2026-12-11T18-12-37`, served model
`feverdream/nvidia/poolside/laguna-xs-2.1` on 72/72 rows,
live=true 72/72, scaffold `ra-bench-scaffold-v1`, controls
12/12 ok, runs=3, row span 2026-12-11T18:27:38Z–
2026-12-12T01:30:55Z (checkpointed across VM reboots under
v9/v10/v11, completed by the v12 `--resume` fired
2026-12-12T00:44:26Z — same runId), 0 zero-token rows, tool
attempts 394/319 with 2/0 failures. **Exclusions: 4/72 rows
labelled provider-error (5.6%, well under the 25% degraded
line) — profile 3 (tb-checksum-manifest r2, tb-dedupe r2,
tb-log-count r3), generic 1 (tb-build-fix r1) — excluded from
clean rates below; named plainly, all 4 carry 24-step-limit
verifyError text at ~46–57k tokens each, i.e. agent step-limit
behaviour misclassified as provider-error, not provider death.
Reclassifying them as step-limit losses changes nothing in the
verdict: clean-as-labelled Δ −0.047, raw Δ −0.056, profile
trails either way.** 68 clean rows survive, covering 12/12
tasks on both arms; common-clean is the full 12 tasks. Clean
non-pass rows: profile 27 (17 timeout, 6 wrong-answer, 4
edit-format-reject); generic 27 (14 timeout, 7 wrong-answer, 5
edit-format-reject, 1 tool-call-malformed). A `bash-policy`
check-unavailable verifyError rides on 8 rows (profile 5,
generic 3) — named, not excluded. One profile row
(tb-config-repair) carries a ~60M-token provider accounting
artifact — passes stand, no token claim.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | tb | feverdream/nvidia/poolside/laguna-xs-2.1 | laguna-s-2.1 | 0.167 (6/36) | 0.333 | 0.182 (6/33 clean, 12 tasks) | 3 | 38480.5 | 38449.5ms | $0 gw | bench-2026-12-11T18-12-37 |
| 2026-12-11 | tb | feverdream/nvidia/poolside/laguna-xs-2.1 | generic | 0.222 (8/36) | 0.500 | 0.229 (8/35 clean, 12 tasks) | 1 | 32128.5 | 30722.5ms | $0 gw | bench-2026-12-11T18-12-37 |

**Read: SCOREABLE profile loss — generic beats the laguna
profile on its own suite.** Raw Δ −0.056, clean Δ −0.047,
pass@3 0.333 vs 0.500, at higher median tokens and wall. The
governing check, `ra harness gate laguna-s-2.1 --suite tb`,
returned **FAIL (exit 1)** — "pass@1 dropped 19.4% → 16.7%;
degraded tasks: tb-build-fix, tb-checksum-manifest,
tb-config-repair, tb-log-count" — against the previous live tb
summary `bench-2026-12-10T08-20-50`. The FAIL stands: the
latest leg is scoreable (5.6% labelled provider-error, all
step-limit text), and the baseline profile leg recomputes
without provider death (7/36 passes; its 2 provider-error rows
are the same step-limit misclassification, plus 4 zero-token
timeout rows on tb-log-forensics/tb-symlink-repair, named; the
baseline generic leg was the provider-burned one — 9 chatStream
502 rows — which does not touch the profile-vs-previous gate).
The runner's suite-completion tuned transition is void against
a gate FAIL with the profile trailing generic. Tuned NOT
earned. Per-task vs baseline, profile gained tb-csv-transform
1/3→2/3 and tb-rename-batch 0/3→2/3, regressed on the gate's
four degraded tasks (net −1 pass). The loss pool is timeouts:
17/36 profile rows timed out — the laguna repair
(`3891749`+`5cfdd54`) did not move the timeout lever, and
edit-format-reject (4) plus wrong-answer (6) stack behind it.
Next levers, from row evidence: step/timeout economy for
laguna (finish-or-fail-fast inside the step budget), the
bash-policy verifier fix (8 tainted rows), and fixing the
provider-error classifier so step-limit rows stop wearing a
provider label. Cells banked: **8/8**. Tuned families earned:
**1/5** (qwen4, tb).

### Iteration-2 re-gate wave — FINAL (8/8 banked, 2026-12-11/12)

| Cell | Suite / profile | Live runId | Raw profile vs generic | Clean Δ | Gate verdict | Tuned |
|---|---|---|---|---|---|---|
| A1 | pro qwen4-35b-a3b | bench-2026-12-11T03-04-45 | 0.667 vs 0.750 | −0.095 common-clean | FAIL vs non-void baseline (75.0% → 66.7%) | NOT earned |
| A2 | tb minimax-m3.1-flash | bench-2026-12-11T04-39-56 | 0.028 vs 0.083 | provider-degraded (76.4% excluded) | FAIL void (rests on excluded rows) | NOT earned, unjudged |
| A3 | pro kimi-k3.1-pro | bench-2026-12-11T06-35-18 | 0.917 vs 0.917 | −0.043 (Δ 0.000 excl. 429-tainted timeout) | PASS void-for-tuned (baseline degraded) | NOT earned |
| B1 | pro nemotron-3-ultra | bench-2026-12-11T09-02-58 | 0.333 vs 0.292 | provider-degraded (60.4% excluded) | FAIL void (latest leg provider-dead) | NOT earned, unjudged |
| B2 | tb kimi-k3.1-pro | bench-2026-12-11T10-52-45 | 0.556 vs 0.333 | +0.144 | PASS void-for-tuned (baseline degraded) | NOT earned |
| B3 | pro minimax-m3.1-flash | bench-2026-12-11T14-39-34 | 0.167 vs 0.083 | provider-degraded (81.2% excluded) | PASS void-for-tuned (both legs degraded) | NOT earned, unjudged |
| B4 | tb qwen4-35b-a3b | bench-2026-12-11T16-58-00 | 0.472 vs 0.389 | +0.048 | PASS NON-VOID (27.8% → 47.2%) | **EARNED (tb)** |
| B5 | tb laguna-s-2.1 | bench-2026-12-11T18-12-37 | 0.167 vs 0.222 | −0.047 | FAIL (19.4% → 16.7%), stands | NOT earned |

**Tuned families: 1/5 (qwen4 on tb) — the ≥4 gate for the
1.0.0 bump is NOT met.** What the wave proved: one non-void
earned family (qwen4 tb), two scoreable profile wins whose
gate PASSes are void only because their baselines were
provider-degraded (kimi A3 tie/B2 win — B2 and A3 now stand as
non-void baselines for the next kimi gate), one scoreable
profile loss (laguna B5, timeout lever unmoved), one non-void
FAIL (qwen4 pro A1), and three cells the provider never let us
judge (minimax A2+B3 429 storms, nemotron B1 429 storm). Next
levers per family, from row evidence: kimi — next gate vs the
B2/A3 non-void baselines, bash-policy verifier fix (18 tainted
rows on B2); nemotron — provider-clean re-fire (paced/
serialised or quieter window), pro-py-parser edit-format
shared loss; minimax — provider-clean re-fire, pacing repair
still unjudged; qwen4 — pro re-fire vs the A1 baseline
(`bench-2026-12-11T00-20-03`), bash-policy rows profile-heavier
15 vs 8 on B4; laguna — step/timeout economy, provider-error
classifier fix for step-limit rows. Wave C completeness cells
(nemotron TB, laguna Pro) were not fired by this collector;
they only matter if the tuned count still needs them after the
re-fires above.

## P6.1 live wave — FIRST NUMBERS LANDED (2026-12-05/06)

Feverdream gateway is LIVE (captain-verified; urllib 401s were a
Cloudflare client-fingerprint effect — see docs/PROVIDERS.md).
Live-fire fix landed: wire-model pinning (served alias on every
request; canonical echo is accounting-only), bench model pinning,
cell-failure isolation, served-id mapping (109 profiles). Proof:
`ra/tests/bench-livefire.test.ts` against a canonical-echo fake
gateway. The captain fired the first live cells 2026-12-05 19:53Z →
2026-12-06 01:36Z (14 runs, landed `f211563`); the 2026-12-06 daily
crew reclassified every failed row under the new provider-error
classifier (below) — raw pass@1 is as stamped, clean pass@1 excludes
provider-error rows. Caveat: this wave recorded 0 tokens/wall on
lane-throw cells (fixed 2026-12-06, partial usage now recorded), so
medians on death-heavy legs understate true cost.

| Date | Suite | Served model | Profile | pass@1 | pass@k | clean p@1 | prov-err | median tok | median wall | cost | ★ | runId |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-05 | tb | feverdream/tsdata-bonsai-code-27b | bonsai-code-27b | 0.778 | 1.000 | 0.833 | 3 | 15537.5 | 30105ms | $0 gw | ★ | bench-2026-12-05T19-59-23 |
| 2026-12-05 | tb | feverdream/tsdata-bonsai-code-27b | generic | 0.611 | 0.833 | 0.727 | 6 | 7892.5 | 14374.5ms | $0 gw | | bench-2026-12-05T19-59-23 |
| 2026-12-05 | tb | feverdream/glm-coding-plan-flash | glm-5.3-flash | 0.472 | 0.583 | 0.472 | 1 | 3169.5 | 8057.5ms | $0 gw | ★ | bench-2026-12-05T20-45-32 |
| 2026-12-05 | tb | feverdream/glm-coding-plan-flash | generic | 0.417 | 0.667 | 0.455 | 3 | 2863 | 7828.5ms | $0 gw | | bench-2026-12-05T20-45-32 |
| 2026-12-05 | tb | feverdream/glm-coding-plan | glm-5.3 | 0.194 | 0.333 | 0.208 | 3 | 2010.5 | 6924.5ms | $0 gw | | bench-2026-12-05T20-58-47 |
| 2026-12-05 | tb | feverdream/glm-coding-plan | generic | 0.250 | 0.500 | 0.250 | 1 | 1825.5 | 6274.5ms | $0 gw | ★ | bench-2026-12-05T20-58-47 |
| 2026-12-05 | pro | feverdream/glm-coding-plan-flash | glm-5.3-flash | 0.792 | 1.000 | 0.792 | 0 | 7656 | 13898.5ms | $0 gw | | bench-2026-12-05T21-52-26 |
| 2026-12-05 | pro | feverdream/glm-coding-plan-flash | generic | 0.875 | 1.000 | 0.875 | 0 | 5830.5 | 11450.5ms | $0 gw | ★ | bench-2026-12-05T21-52-26 |
| 2026-12-05 | pro | feverdream/tsdata-bonsai-code-27b | bonsai-code-27b | 0.542 | 0.875 | 0.771 | 6 | 13221.5 | 22024ms | $0 gw | | bench-2026-12-05T22-23-59 |
| 2026-12-05 | pro | feverdream/tsdata-bonsai-code-27b | generic | 0.417 | 0.625 | 0.524 | 8 | 706 | 1404ms | $0 gw | | bench-2026-12-05T22-23-59 |
| 2026-12-05 | pro | feverdream/glm-coding-plan | glm-5.3 | 0.125 | 0.375 | 0.125 | 1 | 0† | 0† | $0 gw | | bench-2026-12-05T22-03-42 |
| 2026-12-05 | pro | feverdream/glm-coding-plan | generic | 0.167 | 0.500 | 0.167 | 0 | 0† | 0† | $0 gw | | bench-2026-12-05T22-03-42 |
| 2026-12-06 | tb | feverdream/codder-claude-opus-5-5 | claude-opus-5.5 | 0.083 | 0.083 | 0.083 | 0 | 0† | 0† | $0 gw | | bench-2026-12-06T01-36-44 |
| 2026-12-06 | tb | feverdream/codder-claude-opus-5-5 | generic | 0.083 | 0.083 | 0.083 | 0 | 0† | 0† | $0 gw | | bench-2026-12-06T01-36-44 |
| 2026-12-06 | tb | feverdream/glm-coding-plan | glm-5.3 | 0.444 | 0.583 | 0.444 | 0 | 4084.5 | 12825.5ms | $0 gw | | bench-2026-12-06T12-29-00 |
| 2026-12-06 | tb | feverdream/glm-coding-plan | generic | 0.583 | 0.750 | 0.583 | 0 | 4973 | 16545.5ms | $0 gw | ★ | bench-2026-12-06T12-29-00 |
| 2026-12-06 | pro | feverdream/glm-coding-plan | glm-5.3 | 0.958 | 1.000 | 0.958 | 0 | 11223.5 | 25829ms | $0 gw | | bench-2026-12-06T12-57-11 |
| 2026-12-06 | pro | feverdream/glm-coding-plan | generic | 0.958 | 1.000 | 1.000 | 1 | 9269.5 | 21213.5ms | $0 gw | ★ | bench-2026-12-06T12-57-11 |

† Median 0 = pre-fix recording (lane-throw cells recorded 0 tokens/wall);
not a cost claim. Unjudged legs (provider death, clean p@1 undefined —
excluded from the frontier, never capability evidence): qwen4 tb+pro
120/120 rows `chatStream 502` gateway HTML (bench-2026-12-05T21-34-48,
bench-2026-12-05T22-11-53); claude-opus-5.5 pro 16/16 provider-error
(bench-2026-12-06T01-36-26); bonsai ownwork 18/18 provider-error
(bench-2026-12-06T01-36-28). Opus tb ran runs=1 under the old 420s
run deadline (10 timeouts) — deadline-bound, re-fire owed.

**Frontier read.** tb: bonsai profile ★ (0.778, clean 0.833) and
glm-flash profile ★ (0.472 at ⅕ the tokens) — cheapest good-enough
within 5 points of best is bonsai only. pro: glm-flash **generic**
★ dominates its own profile (0.875 @ 5830 tok vs 0.792 @ 7656 tok) —
the flash profile earns its keep on tb (+0.056) and not yet on pro
(−0.083). Bonsai's profile beats generic on both suites (clean
+0.106 tb, +0.247 pro) at ~2× tokens. glm-5.3 loses both suites —
root cause below. First `live-eval` transitions landed in
`benchmarks/eval-status.json` (glm-5.3-flash, bonsai-code-27b,
glm-5.3, qwen4-35b-a3b, claude-opus-5.5); none `tuned` — the P4.10
gate still governs that label, and qwen4/opus entries carry
provider-death provenance, not capability.

### P5.2 first live iteration — glm-5.3 dialect repair (2026-12-06)

Flagged profile: **glm-5.3** (REWORK: Δ −0.056 tb, −0.042 pro vs
generic). Failure logs: `edit-format-reject` 65/96 glm-5.3-model
failures across both legs — verifier text shows the model emitting
its native wrapper around RA verb text
(`<tool_call>GLOB tests/**/*.py</arg_value></tool_call>`), which no
repair path resolved; the agent ended without applying edits. The
iterate machinery's editFormat proposal is the wrong lever (both
legs hit the dialect; the profile already runs aggressive repair) —
root-cause fix landed instead (`5a26d28`): `normalizeToolText`
resolves the `<tool_call>` dialect (verb form, arg_key/arg_value
pairs, JSON form, unterminated), smoke corpus +6 cases
(3417/3417), provider-error classification + clean pass@1, partial
usage on failed cells, 900s live run-deadline floor. Tests: ra
1322/0, anubis 394/5skip/0.

**Before → after — GATE PASS (fired by the captain 2026-12-06,
systemd `ra-glm-gate`):** tb 0.194 → **0.444** (generic 0.250 →
0.583; profile Δ −0.139 but −889 median tokens), pro 0.125 →
**0.958** (generic 0.167 → 0.958 raw / 1.000 clean; profile
23/24, generic 23/24 with 1 provider-error). Gate: **PASS** on pro
(+83.3 pts, tokenWarning false; `benchmarks/gate-state.json`).
The dialect class is eliminated: `edit-format-reject` profile tb
11→0, pro 19→0; generic tb 15→1, pro 20→0. Both legs lifted
because `normalizeToolText` is shared lane code — the repair is a
lane-level win, and the profile's remaining tb deficit (wrong-answer
16, timeout 2, tool-call-malformed 2; `tb-dedupe` 3/3 profile-only;
`tb-log-count`/`tb-log-forensics` fail both legs 3/3) is iteration
2's target: glm-5.3 strict repair vs generic aggressive. The
provider-death tuned guard also landed with this publish: an
all-provider-error leg can no longer earn `live-eval`
(`bench/status.ts`, tests in `ra/tests/bench.test.ts`).

## P8 W3 harness maximisation — recorded results (2026-12-08)

Offline/recorded lane only (no gateway key in the crew sandbox);
live cells are queued in `benchmarks/V1_FIRE_LIST.md` for the
captain. Numbers below prove machinery, never live model quality.

- **Coverage:** 20/20 feverdream-served ids resolve exact/alias
  (was 14/20; `bonsai`, `loop9b`, `qwen-agent`, `qwen-deep`,
  `qwen-fast`, `qwen-local` were inference-only, `loop9b`
  mis-inferred mid-cloud). Matrix 112 → **118 profiles**.
- **Smoke gate:** **5672/5672** checks (was 3515/3515) — +14
  planted family-dialect cases (Kimi, DeepSeek, Mistral, Nemotron,
  Qwen function-tag, thinking/Harmony stripping, pythonic,
  JS-object drift, reject guards), +compaction-ratio and
  hint-format invariants per profile.
- **Unexecutable-rate proof** (`bun benchmarks/unexecutable-proof.ts`):
  planted dialect failures report exactly — aggressive legs
  3/20 = 0.15, lenient leg 4/20 = 0.20, prose excluded from the
  denominator. The proof caught one real gap before passing:
  pythonic unknown-tool calls were not counted as attempts.
- **Defaults:** `defaults-diff` clean after re-snapshot; the
  pre-snapshot diff showed exactly one real default change
  (phi-4 tool output 6000→3000 chars) plus the fingerprint repair
  (retry fields were stored as `retry:{}` and drift-invisible).
- **Tests:** ra harness/bench suites green (see commit log);
  full-suite numbers in the W3 crew report. Tuned labels unchanged
  (glm-5.3, glm-5.3-flash, bonsai-code-27b) pending Wave-1
  regression re-gate under the new repair machinery.

## P7 §18 hybrid bench — recorded proof (2026-12-07)

Four arms on identical tasks + verifiers (`ra bench hybrid`):
**local-only** (offline), **cloud-only**, **hybrid** (local-first +
mentor escalation), **hybrid+experience** (hybrid + verified-
solution retrieval before escalation). Arms differ only in
`intelligence.mode` + `memory.enabled` and are enforced at the M2
provider-gateway choke point — the offline arm's cloud attempts
are denied by the gateway itself (counted as denied, never as
external calls). Held-out discipline: 8 seed tasks seed experience
only; 15 disjoint eval tasks are scored (split pinned by
`ra/tests/hybrid-bench.test.ts`). Controls 23/23 (every verifier
passes its solution and fails its fixture). Run
`hybrid-2026-12-07T04-20-18` (60 rows; summary + JSONL in
`benchmarks/runs/`).

**Lane honesty:** RECORDED lane — scripted fake providers behind
the real gateway (arm enforcement is real; model behaviour is
scripted by difficulty class: easy = local-solvable, medium =
mentor-unlocked, hard = mentor-unlocked with extra retries, a
deterministic share unsolvable). Completion is decided by each
task's real `verify.ts` after recorded solution replay. Tokens are
chars/4 estimates (output modelled on `meta.expectedFiles` bytes);
cost uses the price table for `anthropic/claude-sonnet-4-5`; wall
time uses the recorded-lane model (120 ms + out/20 per call).
Regressions are 0 by script construction — the live lane measures
real regressions. **These numbers prove the machinery and the
arm economics shape; they are not live model-quality claims.**

| Arm | Verified | Local-only done | Cloud-assisted | Local-exec share | Cloud calls/done | Cloud tok/done | Cost/done | Mean wall | Retries | Memory useful | Repeat resolved | Ctx util |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| local-only | 0.200 | 0.200 | 0.000 | 1.000 | 0.00 | 0 | $0.0000 | 334 ms | 24 | n/a | 0.000 | 0.034 |
| cloud-only | 0.933 | 0.000 | 0.933 | 0.000 | 1.14 | 8,403 | $0.1202 | 498 ms | 1 | n/a | 0.000 | 0.014 |
| hybrid | 0.933 | 0.200 | 0.733 | 0.765 | 0.86 | 1,003 | $0.0063 | 804 ms | 13 | n/a | 0.000 | 0.055 |
| hybrid+experience | 0.933 | 0.867 | 0.067 | 0.951 | 0.14 | 167 | $0.0011 | 713 ms | 13 | 1.000 | 1.000 | 0.038 |

**Read.** Hybrid matches cloud-only completion (0.933) at ~1/19
the cost per completed task ($0.0063 vs $0.1202) because the cloud
only mentors (compact package + guidance) while local models do
the implementation tokens. Experience retrieval then removes most
remaining cloud spend: repeat-problem eval tasks (same fingerprint
category as seed tasks) resolve locally from memory (repeat
resolved 1.000 vs hybrid 0.000), cloud calls per completed task
fall 0.86 → 0.14, and measured local-execution share rises
0.765 → **0.951** — inside the directive's 80–95% design target
band, *measured from call counters, not assumed*. Plain hybrid at
0.765 sits below the target band on this corpus: the gap is
exactly what experience retrieval closes. Local-only completes
only the easy class (0.200) with zero external calls (gateway
denials recorded) — the offline guarantee holds under the bench
path, not just in unit tests.

**Captain live-fire (live lane — real agent loop per arm; the M5
crew ran no live cells, token stays with the captain):**

```sh
cd ~/workspace/projects/ra/ra
# gateway token in env (Secure Vault route; never in chat/files):
#   export FEVERDREAM_TOKEN=...   (per docs/PROVIDERS.md)
bun run src/cli.ts bench hybrid plan --suite all
bun run src/cli.ts bench hybrid run --suite all --live \
  --local-model feverdream/tsdata-bonsai-code-27b \
  --cloud-model feverdream/glm-coding-plan
bun run src/cli.ts bench hybrid summary
```

Live-lane honesty: completion by `verify.ts`; tokens/cost from
the usage ledger split by endpoint class; cloud calls = mentor
escalations (+ cloud-primary deltas in cloud-only); held-out
seeding identical to recorded. LAN Ollama remains unreachable
from the VM — a true local-model live arm needs `OLLAMA_LAN_URL`
or a captain-side local endpoint; feverdream local-class models
(bonsai/qwen) are the interim local arm, labelled as such.

**Live-lane defect + fix (2026-12-07).** The first captain-fired
live run (`hybrid-2026-12-07T04-43-43`) produced 60 silent
zero-token cells — an RA defect, not a model result. Root cause,
three stacked: (1) arm configs set `model`/`small_model` but
inherited the base profile's `agent.ptah.model` + `tier_models`
(ollama-cloud), which `resolveRoleModel` prefers — every arm tried
the profile model, not the pinned arm models; (2) the CLI passed
no env, so provider auth templates never resolved
(`ProviderError: OLLAMA_API_KEY not set` at client pick); (3)
`runLiveTask` swallowed the throw in a bare `catch {}` — rows
recorded 0 calls / 0 tokens with no reason, violating RA's
error-visibility law. A fourth latent issue: feverdream-hosted
self-hosted models are URL-external, so the OFFLINE arm would have
denied the "local" model even after (1)–(3).

Fix (commits `6cac8b3`, `de363ef`): arm configs pin `agent.ptah`,
`tier_models` and `small_model` per arm (like `bench/run.ts`
liveLane); live env defaults to `loadEnv()`; rows record
`cellError` (policy-denial / provider / config / other + message)
for throws and policy-blocked checkpoints, and the summary prints
per-arm error classes — no silent catches in the live lane.
Endpoint-class semantics are now explicit: `--local-endpoint-class
local` (or `intelligence.tiers.<level>.endpoint_class`) designates
a self-hosted model behind a remote gateway as local-class,
labelled **local-class-via-gateway** (bytes still leave the
machine to the operator's gateway — never true-local); without
the override the URL decides and OFFLINE denies external locals
by name. Fake-gateway live-lane tests
(`ra/tests/hybrid-live-lane.test.ts`, external-classified
loopback host) prove local-class-via-gateway completes the
local-only arm, URL-external locals are denied with named
cellErrors, cloud-only makes cloud calls, and a 500ing provider
surfaces provider cellErrors. Recorded proof re-run after the fix
(`hybrid-2026-12-07T04-57-50`): identical arm metrics — no
regression. **Captain re-fire (supersedes the command above):**

```sh
cd ~/workspace/projects/ra/ra
bun run src/cli.ts bench hybrid run --suite all --live \
  --local-model feverdream/tsdata-bonsai-code-27b \
  --cloud-model feverdream/glm-coding-plan \
  --local-endpoint-class local
```

The `--local-endpoint-class local` flag is what makes the
bonsai arm local-class-via-gateway; omit it and the local-only
arm honestly reports policy-denial cellErrors instead of running.

**Live v2 re-fire (2026-12-07, daily evolution run).** Re-fired
as a systemd transient service at `fdd20c0`
(`hybrid-2026-12-07T12-14-02`, 60 rows, controls 23/23): every
cell recorded a typed `provider` cellError —
`chatStream 401: {"error":{"message":"Invalid gateway token"}}`
(×15 per arm, first message printed per arm). Route state was
probed fresh the same hour with Bun and curl: the gateway
answers 401 (up, auth required — never claimed down). The
token reachable from the scheduled sandbox is invalid, and the
Secure Vault surrogate is authd-403 for sandbox runs, so this
fire proves the live-lane fix in production shape (typed
errors, no silent zeros) but is **not a live measurement** —
the 0.000 arm scores are auth-blocked cells, never model
scores. The live measurement remains owed: captain fire with a
fresh key (director creates it via the secure page; the three
chat-exposed keys are revoked only after the fresh key probes
live), same command as above. Until that summary exists, the
§18 live claim stays exactly as labelled here.

**P7 live publish audit (2026-12-07, publish crew).** The publish
crew recomputed every arm metric from the raw JSONL rows instead
of trusting summaries. Finding, stated plainly: run
`hybrid-2026-12-07T04-57-50` — the run briefed to the crew as
"the completed live run" — is the **recorded-lane re-run** after
the live-lane fix (`lane: recorded`, `localModel:
recorded/local-horus`, cloud costed at the sonnet price table).
Its numbers are real recorded-lane numbers, identical to the
04-20-18 proof; they are **not live model measurements** and are
published below only as recorded. No live hybrid measurement
exists yet: both live fires are non-measurements (04-43-43
pre-fix silent zeros; 12-14-02 401 auth-blocked). The table
therefore puts recorded and live side by side without blending
them.

Recorded lane, recomputed from
`hybrid-2026-12-07T04-57-50.jsonl` (60 rows, 15 eval tasks/arm;
local-execution share = local calls ÷ all calls, token share in
parentheses):

| Arm | Verified | Total tok | Cloud tok | Cloud calls | Cost | Cost/done | Cloud tok/done | Local-exec share |
|---|---|---|---|---|---|---|---|---|
| local-only | 3/15 | 23,408 | 0 | 0 | $0.0000 | $0.0000 | 0 | 1.000 (1.000) |
| cloud-only | 14/15 | 117,648 | 117,648 | 16 | $1.6826 | $0.1202 | 8,403 | 0.000 (0.000) |
| hybrid | 14/15 | 145,749 | 14,040 | 12 | $0.0882 | $0.0063 | 1,003 | 0.765 (0.904) |
| hybrid+experience | 14/15 | 134,049 | 2,340 | 2 | $0.0147 | $0.0011 | 167 | 0.951 (0.983) |

Cost math: hybrid cost/done is cloud-only ÷ 19.1; hybrid+
experience is cloud-only ÷ 114.5 and hybrid ÷ 6.0. Experience
retrieval fired on all 10 repeat-problem eval tasks (memoryHit
10/10, useful 10/10) — that is where the cloud calls went away.
Held-out note: the 8 seed tasks seed experience only; the 15
eval tasks are disjoint (split pinned by tests), so the
experience arm's advantage is measured on tasks it never seeded
from, though repeat-problem eval tasks deliberately share a
fingerprint category with seed tasks — the metric under test is
category-level reuse, not unseen-category generalisation.

Live lane, both fires (evidence, not scores):

| Run | Lane config | Result | Status |
|---|---|---|---|
| `hybrid-2026-12-07T04-43-43` | live, bonsai + glm via feverdream | 60 rows, 0 tok, 0 verified, no cellErrors | RA defect (pre-fix silent zeros) — non-measurement |
| `hybrid-2026-12-07T12-14-02` | live, bonsai (local-class-via-gateway) + glm | 60 rows, 60 provider cellErrors (401 Invalid gateway token), 0 tok | auth-blocked — non-measurement |

`ra bench hybrid summary` no longer defaults to the newest run
blindly: it selects the newest **measurable** run and names any
newer provider-dead runs it skipped (inspect them with
`--run <run-id>`, which prints the non-measurement reason).
Until a captain fire with a fresh key lands, the §18 live claim
remains: machinery proven recorded + fake-gateway live-lane
tests; live four-arm measurement owed. True-local live proof
additionally needs a LAN Ollama endpoint (`OLLAMA_LAN_URL`) —
feverdream local-class arms are labelled local-class-via-gateway,
never true-local.

**Live v6 measurement (2026-12-08) — first complete live
four-arm run, error-heavy.** Provenance: run
`hybrid-2026-12-08T15-55-25` · meta `lane: live` · local
`feverdream/tsdata-bonsai-code-27b` (local-class-via-gateway,
not true-local) · cloud `feverdream/glm-coding-plan` · scaffold
`ra-bench-scaffold-v1` · controls 23/23 · 60/60 eval cells
(15/arm) + 8 seed cells · eval tokens (in+out) 1,777,110,
nonzero · completed via `--resume` after interruption
(summary `resumed: true`, `partial: false`) · raw rows
`benchmarks/runs/hybrid-2026-12-08T15-55-25.jsonl`, summary
`hybrid-2026-12-08T15-55-25-summary.json` (regenerated by
`bun run src/cli.ts bench hybrid summary`, 2026-12-08).
Recomputed from the raw rows: the summary's verified rate
counts every `pass: true` row, including rows that also carry
a `cellError`; the clean column below excludes all cellError
rows, and error cells are never presented as scores.

| Arm | Verified (summary, pass/15) | cellError rows excluded | Clean pass / non-error rows | Local-exec share | Cloud calls | Total tok (in+out) | Mean wall | Regressions |
|---|---|---|---|---|---|---|---|---|
| local-only | 10/15 (0.667) | 8 (provider×3, other×5) | 6/7 | 1.000 | 0 | 371,365 | 34,150 ms | 0 |
| cloud-only | 13/15 (0.867) | 3 (other×3) | 12/12 | 0.000 | 15 | 445,016 | 60,337 ms | 0 |
| hybrid | 6/15 (0.400) | 11 (other×11: 9× 420s run-deadline, 2× bash-policy check unavailable) | 3/4 | 0.800 | 2 | 235,056 | 302,873 ms | 5 |
| hybrid+experience | 8/15 (0.533) | 8 (other×8: 3× 420s run-deadline, 2× step limit, 2× bash-policy, 1× broken symlink) | 6/7 | 0.682 | 7 | 725,673 | 198,156 ms | 5 |

Pass-and-error rows (counted in the summary rate, excluded
from the clean column): local-only 4, cloud-only 1, hybrid 3,
hybrid+experience 2 — mostly bash-policy "check unavailable"
cells whose verifier still passed. Local-only error detail:
2× provider stream error (XML syntax, upstream_error),
3× bash-policy, 1× step limit, 1× path escapes project,
1× ended without applying edits. Cloud-only: 1× 420s
run-deadline, 1× 12-step limit, 1× bash-policy.

**Read (live, this run only).** This supersedes "live
measurement owed" for the local-class-via-gateway lane: a
complete live four-arm measurement now exists. True-local
proof remains owed (LAN Ollama / `OLLAMA_LAN_URL`). Cloud-only
is the strongest clean arm (12/12 non-error rows). The hybrid
arms underperform local-only on the summary rate (6/15 and
8/15 vs 10/15) because of deadline failures, not verifier
failures: hybrid lost 9/15 cells to the 420s run deadline
(Bonsai local lane slow + fallback chain; 7 hybrid cells
record 0 tokens / 0 calls at the deadline, mean wall
302,873 ms), and hybrid+experience lost 3/15 the same way.
Hybrid's 0.800 local-exec share rests on only 10 counted
calls (8 local, 2 cloud) — most cells died before escalation
could fire. Experience retrieval fired rarely live
(memoryHit 2, useful 2; repeat resolved 0.375 vs hybrid
0.250), far from the recorded lane's 10/10 — the recorded
0.951 local-exec share does not transfer live yet. Cost:
`costUsd` is $0 on every live row (feverdream models unpriced
in the ledger), so this run makes **no live cost claim** and
its cost/done must not be compared with the recorded lane's
sonnet-priced figures. Regressions 5 per hybrid arm are
tasks local-only passed that the hybrid arms lost, mostly to
deadline cells. Next gate: fix the deadline/fallback path
(earlier escalation or a faster local lane) and re-fire;
until then the honest live claim is "hybrid machinery runs
live end-to-end; Bonsai-paced hybrid completion trails
cloud-only and local-only on this corpus."

## Reporting format (P6.4)

Every bench summary now reports the **correctness-vs-cost Pareto
frontier**, not just a leaderboard: per model×profile leg — pass@1,
median tokens, median cost/task — with Pareto-optimal legs marked
★ and the **cheapest good-enough** leg (within 5 points of the best
pass@1) called out by name. The video lesson (Warp 81% @ $5.50,
pi 76% @ $4.30, Claude Code 75% @ $4.70 on the same model) is that
"best harness" is a frontier choice, not a rank. `ra bench summary`
prints the frontier; the Board marks ★ on Pareto-optimal trend
legs; each summary JSON carries the `pareto` block. When no leg is
priced, the cost axis is median tokens and is named as such.

Date: 2026-11-10 · CLI: `bun ra/src/cli.ts` at commit `5cf2d24` (+ adapter commits
below) · Harness: `ra bench external` (see [EXTERNAL-BENCH.md](EXTERNAL-BENCH.md))

## Methodology

- **Suites**: HumanEval+ v0.1.10 (OriginFmt, 164 tasks) and Aider polyglot
  benchmark — python slice only (34 Exercism practice exercises).
- **Model/lane**: `codder/claude-sonnet-5-5` via a private cloud gateway (redacted)
  (OpenAI-compatible provider block in `RA_CONFIG=/tmp/ra-e2e/ra-codder.json`,
  key from gitignored `anubis/.env`), model pinned across tier/role/router
  surfaces by the harness so results are attributable. `RA_LOCAL_ONLY=1` on
  every run — no localhost fallback.
- **Prompt**: HumanEval+ = task prompt + "save the complete function in
  solution.py"; polyglot = `.docs/instructions.md` (+append) + "replace the
  stub in <file>, tests are in this directory, don't modify them".
- **Verify**: HumanEval+ = candidate appended to the task prompt + the suite's
  own `test` payload + `check(entry_point)` in a sandboxed python3 subprocess
  (60 s timeout); polyglot = the exercise's PRISTINE `*_test.py` (from the
  cache, immune to agent tampering) run against the agent's implementation
  (30 s timeout). One attempt per task (Aider's harness allows two; ours is
  stricter, noted below).
- **Environment**: macOS system python3 3.9.6 (numpy 2.0.2 available);
  verifier prepends a PEP-263 UTF-8 header (HE+/12 and /14 embed non-ASCII).
- **Spend cap**: $2.50 declared for the wave; **$1.67 actually spent**
  (plus ~$0.02 on canaries). The polyglot run hit its own $1.20 sub-cap after
  9 tasks and stopped (10th task not attempted).

## Results

| Suite | N | Model | pass@1 | mean latency | cost |
| --- | --- | --- | --- | --- | --- |
| HumanEval+ (first 20) | 20 | codder/claude-sonnet-5-5 | **20/20 (100%)** | 14.7 s (median 13.5) | $0.3631 |
| Polyglot python | 9* | codder/claude-sonnet-5-5 | **9/9 (100%)** | 47.4 s (median 47.1) | $1.3104 |

\* budget-capped before task 10; N is attempted tasks only.

Per-task JSON: `runs/external-*.json` (committed). Raw run logs (redacted):
`/tmp/ra-parity/wave5-logs/`.

## Failure taxonomy

Final scored runs: **zero model failures** — no syntax errors, no wrong-logic,
no timeouts, no harness misses. The taxonomy machinery was exercised anyway:

- Earlier run (discarded, HE+/12–19): 8 tasks failed as `error → harness
  "solution.py missing/empty"` — root cause was an upstream Codder outage
  (`503 system cpu overloaded 99%+`), not the model. That entire report was
  deleted and re-run after recovery. This is the same 503/overload endpoint
  flakiness Wave 3b documented; budget caps + re-run discipline handle it.
- Unit tests (`ra/tests/bench-external.test.ts`) pin all four failure buckets
  (syntax / wrong-logic / timeout / harness) with fixture tasks.

## Honest caveats

1. **First-attempt-only**: Aider's official polyglot protocol gives the model
   two attempts (test feedback shown after attempt 1). Our harness allows one —
   so 9/9 here is not directly comparable to Aider leaderboard "%" (theirs can
   only be ≥ ours on the same model).
2. **Slice selection**: first-20 (HumanEval+) / alphabetical-first-10
   (polyglot) — not a random sample; fine for smoke-level pass@1, not a
   leaderboard claim.
3. **Codder pricing** comes from the provider block in `ra-codder.json`
   (sonnet $3/$15 per M) — actual billing is whatever Codder does; treat costs
   as estimates.
4. **Sandbox**: verifier runs are plain subprocesses, not OS-level sandboxes —
   same trust posture as `ra eval` (trusted benchmark data + own machine).
5. **py3.9 verifier**: HumanEval+ canonical solutions target ≥3.10 in places
   (e.g. /15's perf-heavy tests are fine, but any solution using 3.10+ syntax
   would fail as `syntax` — a verifier-environment artifact; none hit in these
   20 tasks).
6. **MBPP+ adapter** exists and is tested offline, but was not run live —
   spend went to the edit-style suite instead (more signal diversity).

## Reproduce

```bash
source /tmp/ra-e2e/env-codder-sonnet.sh && export RA_LOCAL_ONLY=1
bun ra/src/cli.ts bench external humanevalplus --model codder/claude-sonnet-5-5 --limit 20 --budget 2 --cwd benchmarks
bun ra/src/cli.ts bench external polyglot-py   --model codder/claude-sonnet-5-5 --limit 10 --budget 1.2 --cwd benchmarks
```

---

# RA Harness Matrix — Smoke Gate (P4.2, Wave 0)

Date: 2026-12-04 · CLI: `bun ra/src/cli.ts harness smoke` · Design:
[docs/HARNESS_MATRIX.md](../docs/HARNESS_MATRIX.md)

## Methodology

- **Gate**: offline, deterministic, zero spend. Per profile (25): schema
  validation, context-budget floor (≥8192), role-fit sanity, pressure
  thresholds firing at the profile's own low/critical watermarks, a
  13-case tool-call repair corpus (clean/fenced/XML/RA-text at strict;
  trailing commas + prose extraction at lenient; single-quotes +
  truncated JSON + lowercase verbs at aggressive; garbage/unknown-tool/
  empty must be rejected at every level), and an edit corpus (own-format
  apply + reject cases + cross-format corruption guard).
- **Applicability**: a repair case above a profile's repair rank is an
  expected miss (strict profiles legitimately reject aggressive-only
  garbage), so strict profiles run 18 checks, lenient 21, aggressive 24,
  local-small 23.
- **Negative control**: a deliberately corrupted profile (budget 10)
  fails the gate — pinned in `ra/tests/harness-matrix.test.ts`.

## Results

**545/545 checks passed, 0 failed — all 25 profiles PASS** (exit 0).
Per profile: 18/18 (OpenAI strict ×3), 21/21 (lenient ×12), 24/24
(aggressive ×9), 23/23 (local-small ×1).

## Honest caveats

1. This proves the **harness machinery** per profile (repair, edits,
   budgets, thresholds) — it says nothing about any live model's coding
   quality. Profiles are `smoke-passed`, not `live-eval`; "tuned"
   requires P4.3 live evals with recorded pass/latency/cost.
2. Corpora are small (13 tool cases, 8 edit cases) and authored by the
   same crew that wrote the repair code — P4.10 grows them from real
   failure logs and external task sets.
3. No live model was called; no API spend. Paid-API evals are parked
   for the director's word (P4.3).

## Reproduce

```bash
bun ra/src/cli.ts harness smoke          # human table, exit 1 on failure
bun ra/src/cli.ts harness smoke --json   # machine report
bun ra/src/cli.ts harness resolve ollama-lan/qwen3.8:latest
```

---

# RA Harness Matrix — P4.3 Slice 1 (profiles 26–50 + live-eval plan)

Date: 2026-12-04 · Crew: P4.3 slice 1 (single-agent baseline; Legion pilot
compares against these numbers) · Ranking: [docs/HARNESS_MATRIX.md](../docs/HARNESS_MATRIX.md)

## Smoke gate, expanded matrix

Slice 3 (2026-12-04, Legion recorded run): **2197/2197 checks
passed, 0 failed — all 100 profiles PASS** (exit 0; the pilot runs
themselves gated at 2191/2191 before the post-pilot family-default
additions below raised two profiles to aggressive repair, +6
checks). Profiles 76–100 are `smoke-passed`, **not tuned**: no
live model was called.

Slice 2 record: 1641/1641 checks across 75 profiles.

Slice 1 record: 1090/1090 checks across 50 profiles. Per profile:
18/18 (strict ×8), 21/21 (lenient ×17), 24/24 (aggressive ×20),
23/23 (local-small aggressive ×3), 20/20 (local-small lenient ×2).

Reproduce: `bun ra/src/cli.ts harness smoke [--json]`

## Legion self-hosting pilot (P4.11 Phase D) — 2026-12-04

Task: P4.3 slice 2 — expand the harness matrix 50 → 75 (25 profiles:
queued candidates + ranking refresh), insert into `matrix.ts`, pass
the smoke gate and the harness test suite. Run twice on the same
task: single-agent baseline, then the Legion. Full machine-readable
report: `benchmarks/legion-pilot-2026-12-04.json`
(`ra legion pilot` reproduces it).

**LLM lanes were recorded, not live.** No model endpoint is reachable
from the build VM (verified 2026-12-04: localhost refused, no
`OLLAMA_LAN_URL`). Recorded lanes do the real file work from
templates; token counts are chars/4 over the actual prompts each
lane received; latency model = 120ms + output-tokens/20 per call.
Tool workers, the smoke gate (1641/1641), and the test suite are
fully real in both runs. Cost reads $0.00 because the recorded lanes
ran on free-local/unpriced profiles — token counts are the honest
currency here.

| | Baseline (single agent) | Legion |
| --- | --- | --- |
| Subagents | 5 (1 LLM call, 4 tool workers) | 12 (6 LLM calls, 6 tool workers) |
| Tokens in | 6,736 | 4,134 |
| Tokens out | 144 | 341 |
| Tokens total | 6,880 | 4,475 (−35%) |
| Wall clock | 751ms | 1,044ms |
| Cache hits | 0 | 1 (repeat grep served free) |
| Profiles inserted | 25 | 25 |
| Smoke gate | PASS (1641/1641) | PASS (1641/1641) |
| Harness tests | PASS | PASS |

Reading the numbers honestly:

- **Tokens: Legion wins (−35%).** The baseline's single drafting
  call carried the whole matrix + ranking doc in one packet
  (6,736 in). Legion drafters each carried only their group's brief
  plus compressed scout returns. Scoped packets + compressed
  returns are the mechanism; the cache probe saved one grep.
- **Wall clock: baseline wins on this recorded run.** The Legion
  did strictly more work (extra ranking scout, cache probe,
  verify-summary) and its 5 drafters ran in 2 waves under the
  3-lane LLM cap. With live models the draft calls dominate and
  parallelism pays; the recorded latency model (120ms/call) is too
  small to show it. Live wall-clock remains unproven.
- **Verification caught real defects.** The pilot's own smoke/test
  workers failed the first runs: Phi-4's 16k window vs the 24k
  local-small budget (fixed: budget 12k), stale count pins, and a
  resolution expectation that slice 2 legitimately changed
  (glm-5.2). All fixed in the pilot machinery, then both runs went
  green end-to-end.
- **Proven:** scheduling with lane caps + backpressure, budget
  reserve/deny, scope claims, tool-first routing, cache
  hit/invalidation, compressed returns, tree events on the Board
  (screenshot in `docs/WEB_UI.md`), and a real 25-profile landing
  with gates green. **Not proven:** live-model drafting quality,
  live wall-clock, live cost. Unblock: a reachable Ollama endpoint
  (or the parked paid ask below), then re-run `ra legion pilot`
  with live lanes.

Slice-1 reference (captain-recorded): single-agent ~4.5 min
wall-clock for 25 profiles including live ranking research and 2
commits. The pilot task above excludes the research step (candidate
evidence was pre-gathered in `docs/HARNESS_MATRIX.md`), so the
same-task baseline in the table is the honest comparison.

## Legion pilot — slice 3 (75 → 100) — 2026-12-04

Same machinery, same honesty contract (`bun
benchmarks/legion-pilot-slice3.ts`; candidates in
`benchmarks/slice3-candidates.ts`; full report
`benchmarks/legion-pilot-slice3-2026-12-04.json`). Ranking refresh
checked live 2026-12-04 (sources in `docs/HARNESS_MATRIX.md`); the
task both runs executed is the insertion + gates, as in slice 2.
**LLM lanes recorded, not live** — no live endpoint token yet; the
director-provided feverdream endpoint (`https://ia.feverdream.cloud/v1`,
token via Secure Vault) is the unblock path for the live wave,
which re-runs this pilot live plus the P4.3 evals and the Ponytail
A/B. Token counts are chars/4 over real prompts; latency model
120ms + output-tokens/20 per call; cost $0.00 on unpriced recorded
lanes.

| | Baseline (single agent) | Legion |
| --- | --- | --- |
| Subagents | 5 (1 LLM call, 4 tool workers) | 12 (6 LLM calls, 6 tool workers) |
| Tokens in | 7,484 | 4,352 |
| Tokens out | 136 | 334 |
| Tokens total | 7,620 | 4,686 (−39%) |
| Wall clock | 772ms | 1,022ms |
| Cache hits | 0 | 1 (repeat grep served free) |
| Profiles inserted | 25 | 25 |
| Smoke gate | PASS (2191/2191) | PASS (2191/2191) |
| Harness tests (in-pilot) | 18 pass / 1 fail | 18 pass / 1 fail |

Reading the numbers honestly:

- **Tokens: Legion wins again (−39%, vs −35% on slice 2).** Same
  mechanism: the baseline's single drafting call carried the whole
  matrix + ranking doc (7,484 in); Legion drafters carried only
  their group's brief. Two slices, same direction — scoped packets
  + compressed returns hold up as the matrix grows.
- **Wall clock: baseline wins on the recorded run, again.** The
  Legion does strictly more work (ranking scout, cache probe,
  verify-summary) across 2 drafter waves under the 3-lane cap; the
  recorded 120ms/call latency model is too small for parallelism
  to pay. Live wall-clock remains unproven until the feverdream
  live wave.
- **The 1 in-pilot test failure was real and instructive:** the
  harness suite's pin expected `deepseek-v4.1-flash-1017` to
  resolve to the base V4.1 Flash profile; slice 3 gives the 1017
  checkpoint its own profile, so the pin legitimately changes
  (same pattern as glm-5.2 in slice 2). The pilot's smoke gate
  passed both runs; the pin — plus the `llama3.2` catch-all
  aliases slice 1 had parked on `llama3.1-8b`, now owned by the
  new `llama3.2-3b` profile — was fixed after the pilot, and the
  suite went green: harness 20/20, full ra suite 932/0, anubis
  374 pass / 5 skip / 0 fail. The same post-pilot pass added
  `stepfun`/`ornith`/`poolside` family defaults (compact +
  aggressive repair), moving step-5 and ornith-1.5-397b from
  lenient (21 checks) to aggressive (24) and the final gate to
  2197/2197.
- **Proven (recorded lanes):** the slice-2 machinery generalises
  to a second task instance with no runtime changes — budgets,
  claims, cache, tool-first routing, tree events, and a real
  25-profile landing at 100 profiles with the smoke gate green.
  **Not proven:** live drafting quality, live wall-clock, live
  cost — all three wait on the feverdream token.

## Ponytail reuse-ladder A/B (P4.11) — harness built, live run parked

`benchmarks/ponytail-ab.ts` runs the eval task set with RA's
reuse-first builder layer on vs off (lines, tokens, cost, time,
pass rate). Dry-run verified 2026-12-04: the ladder adds ~184
prompt tokens per task. The live run is parked on the same
endpoint blocker as the pilot: unblock is a reachable Ollama
endpoint or the paid ask below, then
`bun benchmarks/ponytail-ab.ts`. Until live numbers exist, the
ladder ships as an optional builder layer (default-on inside
Legion builder subagents only, where scoped packets bound its
cost); it does not claim Ponytail's published −53% code / −26%
cost — those are Ponytail's numbers on Ponytail's bench, credited
in `ra/src/legion/reuse-ladder.ts`.

## Live-eval plan (P4.3)

Harness: `ra eval` runs the 21 `EVAL_TASKS` in `ra/src/eval.ts` per model
and records pass/latency/cost; external suites via
`ra bench external <humanevalplus|mbppplus|polyglot-py> --model <id>
--limit N --budget USD`. Each profile also gets a constant-scaffold A/B
(profile on vs generic mid-cloud, same tasks) so a tuning must *pay* to
count (P4.10). A profile becomes `live-eval` ("tuned") only with its
row recorded in the results table below.

**Order of runs:**

1. **Local/Ollama profiles ($0)** — `qwen3-coder-30b`, `qwen3.8-27b`,
   `devstral-24b`, `gpt-oss-20b`, `qwen2.5-coder-7b`, `llama3.1-8b`,
   `deepseek-r1-14b`, `gemma4-e4b`, `qwen3-8b`:
   `bun ra/src/cli.ts eval --model ollama-lan/<tag>` per profile.
2. **Cheap hosted profiles (~$0.40 total at list prices)** —
   `deepseek-v4.1-flash`, `glm-5.3-flash`, `minimax-m3.1-flash`,
   `gpt-6-luna`, `qwen3.8-flash` via OpenRouter.
3. **Paid frontier set (parked, see ask below)** — `claude-opus-5.5`,
   `claude-fable-5.2`, `gpt-6.2-astra`, `gemini-4-carbon`,
   `gemini-4-argon`, `muse-spark-1.1`, `grok-4.7`, `copilot-fusion`.

Cost basis for estimates: 21 tasks × ~25k input / ~8k output tokens per
task ≈ 525k in / 168k out per profile-run (RA eval tasks are small;
Aider Polyglot's published run costs — GPT-5 $29.08/225 exercises,
DeepSeek V3.2 $1.30/225 — bracket the same order of magnitude).

## Parked paid-API ask (director's word required)

| Profile | List price (in/out per 1M) | Est. cost, 21 tasks |
| --- | --- | --- |
| claude-opus-5.5 | $4 / $20 | ~$5.50 |
| claude-fable-5.2 | ~$16 blended | ~$11 |
| gpt-6.2-astra | $10 in (out TBD at run time) | ~$10.50 |
| gemini-4-carbon | $3 / $15 | ~$4.10 |
| gemini-4-argon | TBD (price scheduled to double 2026-12-01) | cap $6 |
| muse-spark-1.1 | TBD from models.dev at run time | cap $6 |
| grok-4.7 | $2 / $6 | ~$2.10 |
| copilot-fusion | subscription-gated | TBD |

**Ask: approve a ≤$50 cap** for the 8-profile frontier set (21 tasks
each, A/B included at 2× → ≤$100 worst case; A/B second leg runs only
where the first leg shows a profile effect worth proving). Nothing runs
until the director approves; the local + cheap sets above need no spend
approval beyond an Ollama endpoint (local) and ~$0.40 (cheap hosted).

**Update 2026-12-04 (P4.10):** the director provided a live endpoint
(`https://ia.feverdream.cloud/v1`, token via Secure Vault), which
supersedes this ask for every model it serves — the P4.10 live wave
(`ra bench plan`, 88 cells) runs there first. This ≤$50 ask now covers
only frontier models the endpoint does not serve.

## Harness wiring (P4.4) — 2026-12-04

Profiles now drive the runtime, through one shared layer
(`ra/src/harness/wiring.ts`); every consumer resolves the same way
(exact → longest alias → labelled inference), and an invalid profile
fails the run loudly instead of defaulting.

| Enforced | Where |
| --- | --- |
| Context budget caps the ledger window; profile pressure sets watermarks (explicit ra.json watermarks win) | `agent.ts` refreshLedger + `wiring.effectiveWindowTokens/watermarksFor` |
| Repair strategy + `maxRepairAttempts` streak budget on every tool reply | `agent.ts` execToolBlock + `wiring.repairForRun` |
| Edit format: cross-format EDIT/MULTIEDIT rejected; diffs applied; whole-file → WRITE | `agent.ts` + `tools.toolApplyEdit` + `wiring.editFormatError` |
| Temperature, transient retries, one self-review turn before DONE | `agent.ts` run loop + `wiring.transientRetriesFor/selfReviewDue` |
| Fallback re-resolves the fallback model's profile; profile id on fallback events + cost/latency logs | `agent.ts` chatWithFallback, `anubis/cost.ts`, `anubis/ollama.ts` runWithFallback |
| MoA: builder-fit proposer order, critic-fit critics, planner-fit synthesis; Legion shares the scorer | `moa/layers.ts`, `legion/lead.ts`, `wiring.scoreProfileForRole` |
| Resolved profile in force on `ra status`, Board sessions/nodes/band, `/api/harness`, `ra harness resolve` | `cli.ts`, `server/web.ts`, `server/daemon.ts` |

Proof: `ra/tests/harness-wiring.test.ts` (29 tests: resolution sources
+ longest-match pins, fallback re-resolution, strict-vs-lenient repair
through execToolBlock, edit-format application/rejection, ledger
budget/pressure, role-fit ordering + live MoA assignment, corrupted
profile negative control). **Wiring ≠ tuned:** all 75 profiles remain
`smoke-passed`; whether the enforced settings beat the generic profile
on real tasks is exactly what the P4.3 live evals will measure once an
endpoint is reachable (blocker below).

## Blocker (live runs, 2026-12-04)

No Ollama is reachable from the build VM: `http://localhost:11434`
refused and `OLLAMA_LAN_URL` is unset in `anubis/.env` (verified
2026-12-04). `./test.sh` stops at the same wall (`ra doctor`). **Unblock:**
set `OLLAMA_LAN_URL=http://<lan-host>:11434` in `anubis/.env`, or run
the eval commands on a host with Ollama. No live results are claimed
until then.

## Fleet pack proof (P4.7) — 2026-12-04

Task: inventory the MMORPG test surface through the `mmorpg` pack
(`ra pack proof mmorpg`) — suite files, assertion totals, battery
composition — read-only. Single-agent recorded baseline vs Legion,
same task, same tools. Full artifact:
`benchmarks/fleet-pack-proof-2026-12-04.md` (+ JSON companion).

Inventory found: **46 Python suites, 1,314 `check()` call sites**
(script-style suites — no `def test_` functions), **3 Go test files,
29 `func Test`**, **31 GDScript files** in the client. Battery:
`python3 server/run_battery.py --skip-soak` (write-class).

| | Baseline (single agent) | Legion |
|---|---|---|
| Subagents | 6 | 14 |
| Tool workers | 4 | 9 |
| LLM calls | 2 | 5 |
| Tokens total | 6,405 | 1,560 (−76%) |
| Wall clock (recorded lanes) | 326ms | 546ms |
| Cache hits | 0 | 1 |

Honesty labels: LLM lanes recorded (tokens = chars/4 over real
prompts; latency model 120ms base + output/20). The baseline's token
cost is dominated by its fat context packet (battery runner + test
campaign doc, ~24k chars) — the single-agent "read everything"
pattern the Legion's scoped packets + compressed returns replace.
Baseline won recorded wall-clock (fewer waves); live wall-clock
remains unproven. Tool workers fully real and read-class only:
write-class refused by name and excluded from the Legion bridge
before the run; no write-flagged tasks (no worktrees). Fleet tree
untouched, snapshot-proven: HEAD `39faee0` and 492 porcelain lines
identical before/after (`git --no-optional-locks`).

Proven: pack load/validation, read-only enforcement, Legion
scheduling + cache over a foreign tree, compressed-return assembly
into a real artifact. Not proven: live-model quality/wall-clock, any
write path, suite pass/fail state. Director provided a live endpoint
2026-12-04 — the live re-run (fleet pilot, P4.3 evals, Ponytail A/B)
runs as its own wave; pack lead prefs are matrix role tiers
(provider-agnostic), so live models bind without pack changes.

## Generalised pack proof (P4.7 remainder) — 2026-12-04

`ra pack proof` is now spec-driven: each pack declares an
`inventory` (glob / counter-tool / read items in groups), executed
by tool workers through the Legion bridge — arg-taking (`git-log
{count}`) and subdir-cwd tools included, allowlists intact, raw
argv refused for bridged tools. Counts come from tool artifacts,
never LLM prose. Snapshots record HEAD + porcelain sha256. Full
artifacts: `benchmarks/fleet-pack-proof-<pack>-2026-12-04.md`.

| Pack | Inventory | Baseline tok | Legion tok | Δ | Tree |
|---|---|---|---|---|---|
| mmorpg (re-run) | 46 py suites · 1,314 check() · 3 go files · 29 func Test · 31 gd | 4,482 | 2,080 | **−54%** | untouched |
| zaryville | 85 gd suites · 7,776 check() sites · 478 gd files | 1,652 | 1,491 | **−10%** | untouched |
| fuse-racers | 65 gd suites · 4,589 check() sites · 409 gd files | 1,542 | 1,434 | **−7%** | untouched |
| erathia | 21 luau files · 16 shared modules · 3 test files · 2,173 assertion sites | 1,382 | 1,557 | **+13%** | untouched |

Honest read: the token law (scoped packets + compressed returns vs
one agent carrying all evidence twice — draft + verify) wins where
evidence is large or split across groups (mmorpg −54%). On
erathia's small tree (21 Luau files) scout/cross-check overhead
exceeds the saving and the baseline wins by 13% — a Legion is not
free on tiny inventories, and the numbers say so. Baseline verify
re-reads raw evidence (no compressed-return layer); Legion
cross-check reads scout summaries — that asymmetry is the measured
mechanism. Recorded lanes throughout; live fleet pilot stays gated
on live numbers + director pick.

Also landed: bench cwd defect fixed (paths anchor at the RA repo
root, `ra bench controls` 20/20 from any cwd); erathia +
ts-saas-template packs; `ra pack init` scaffolds pack + RA.md from
detected layout (Godot/Go/TS/Luau/Python), refusing overwrites.

## Lifecycle hooks (P4.8) — 2026-12-04

Native blocking hooks landed (`ra/src/hooks/`, docs/HOOKS.md):
10-event surface (SessionStart → TaskComplete), argv commands,
typed redacted payloads, exit-2/JSON block semantics, blocking
hooks fail closed / observers fail open, PreToolUse modify-input
with grammar validation, Stop loop guard (3 refusals/task), JSONL
audit + Board hook annotation nodes. Wired into the runner tool
path (PreToolUse/PreEdit/PostToolUse/Stop/PreCompact/lifecycle),
Legion tool workers + LLM subagents (SubagentStart/Stop with
role+profile payloads), MoA proposer/critic/synthesis gates, and
pack runs (ra.json hooks first, then pack hooks). `ra hooks
list|validate|test` honors the exit-code contract (blocked test
firing = 5). Three shipped examples (protect-env, post-edit-tests,
tool-logger) are test-covered. Board proof:
docs/assets/ra-board-hooks-p48-2026-12-04.png (recorded-lane Legion
run: builder spawn denied, grep denied, glob annotated — hook nodes
with ALLOW/BLOCK/ANNOTATE badges). What blocks where is pinned by
tests/hooks.test.ts; live-model reaction to hook blocks remains
unproven until the live wave on a reachable endpoint.

## Saved workflows (P4.9) — 2026-12-04

Three shipped workflows exercised end-to-end in recorded-lane mode
(tokens = chars/4 over real prompts; latency model 120 ms base +
output/20; tool workers, gates, and file work fully real). Full
records: `benchmarks/workflow-runs-2026-12-04.json`; per-run records
in `~/.ra/workflows/runs/`. Board proof:
`docs/assets/ra-board-workflow-p49-2026-12-04.png` (workflow →
steps → subagents, live tree).

| Workflow | Tokens | Wall (recorded) | Hand-run equivalent |
|---|---|---|---|
| `pack-inventory --pack mmorpg` | **1,382** | 1,051 ms | `ra pack proof mmorpg` Legion: 1,560 tok → **workflow −11%** |
| `matrix-refresh` (3 candidates, worktree copy) | 1,426 | 808 ms | Legion pilot slice 2: 4,475 tok / 25 profiles |
| `review-change` (HEAD~1..HEAD) | 4,410 | 1,401 ms | no recorded ad-hoc equivalent |

- **pack-inventory** reproduced the proof's inventory exactly (46
  Python suites / 1,314 check() calls / 3 Go test files / 29 go
  tests / 31 GDScript) at 11% fewer tokens: scout prompts carry
  only their labelled evidence sections, where the hand-run proof's
  compressed returns carried broader dep summaries. Same 5 LLM
  calls, same read-class tool set.
- **matrix-refresh** inserted 3/3 candidates into a worktree copy
  (100 → 103 profiles; smoke + matrix-test gates PASS; shipped
  matrix untouched). Draft cost 399 tok/profile vs the pilot's
  179/profile run-average: the workflow fans out one builder per
  candidate (full candidate JSON per prompt), the pilot chunked 5
  candidates per builder prompt. Finer fan-out buys per-candidate
  scope claims and parallelism at prompt-overhead cost; `chunk: 5`
  in the forEach matches pilot economics. Honest trade-off, not a
  regression in the machinery.
- **review-change**: MoA step 4,192 of 4,410 tokens (2 proposers +
  2 critics + synthesis, estimated chars/4 by the MoA layer);
  scoped-test gate PASS → branch routed to verdict, failure-note
  skipped. No hand-run MoA baseline exists yet — absolute numbers
  only.

Proven: validation (named errors), wave scheduling on the Legion
lead, budget pre-check + denial (exit 5), gate stop/route, branch
exclusivity, scope-claim serialisation, MoA-as-step, run-record
persistence + Board merge. Not proven: live-lane quality or
wall-clock (recorded lanes throughout; the live wave on the
feverdream endpoint re-runs these three).

## Benchmark programme (P4.10) — machinery landed 2026-12-04

Task sets under `benchmarks/tasks/`: **tb** — 12 Terminal-Bench-style
terminal tasks (log counting/forensics, config repair, CSV transform,
batch rename, script/build fixes, env merge, dedupe, JSON extract,
symlink repair, checksum manifest); **pro** — 8 SWE-bench-Pro-style
multi-file tasks (TS cart pricing, duration feature, retry helper,
validation refactor; Python ledger, inventory CSV export, INI parser,
priority queue). Each task: `meta.json` + `task.md` + `fixture/` +
`solution/` (reference solved state, never shown to the agent) +
`verify.ts` (deterministic, prints one JSON line, exit 0/1; Pro
verifiers hash-pin their test files so test tampering fails).

**Verify controls: 20/20.** Every verifier passes on its `solution/`
and fails on its untouched `fixture/` (`ra bench controls`; also pinned
in `ra/tests/bench.test.ts`). The runner re-runs controls before every
bench and aborts on any failure — broken tasks never score. One real
defect found en route: Bun's `cpSync` rewrites relative symlink targets
to absolute source paths, which would have silently repaired the
symlink task's fixture; `copyTree` now copies links verbatim.

**Constant scaffold `ra-bench-scaffold-v1`:** role `ptah`, tool set
write/edit/multiedit/read/outline/diagnose/glob/grep/bash/test/done
(no network, no delegation), max 24 steps, one user-prompt template,
model pinned with the capability router disabled. ONLY the harness
profile varies (tool-hint edit section + profile hint lines + P4.4
enforcement: budget/pressure/repair/edit-format/retry/self-review).
Scaffold constancy is test-pinned (prompt identical modulo the hint
block). A forced profile sticks across provider fallbacks
(`harnessProfileId`), so a failover cannot confound a cell.

**Scoring:** per profile — pass@1 (mean c/n), unbiased pass@k
(1 − C(n−c,k)/C(n,k), k = runs), median tokens/wall per task-run,
total cost. Rows land as JSONL in `benchmarks/runs/`; summaries carry
controls, scores, and tuned-transition decisions with reasons.

**Tuned labelling, enforced in code** (`ra/src/bench/status.ts`): a
profile becomes `live-eval` only from a LIVE summary covering a FULL
suite under a named scaffold version, with provenance (suite, date,
model, endpoint, scaffold, pass@1) written to
`benchmarks/eval-status.json`. Partial suites, recorded-lane runs, and
generic-baseline runs are refused with named reasons (all pinned by
tests, including synthetic live-flagged summaries).

### Offline proof (recorded lanes, 2026-12-04)

Recorded lanes replay reference solutions — they prove machinery, never
model quality. Tokens are chars/4 over the real scaffold prompts;
latency model 120ms + out/20 (the pilot contract). Model label
`qwen3-coder-30b`, 3 runs/task, profiles `qwen3-coder-30b`
(search-replace), `qwen3-coder-480b` (diff), `generic`:

| Suite | Run | qwen3-coder-30b | qwen3-coder-480b | generic |
| --- | --- | --- | --- | --- |
| tb (12 tasks) | bench-2026-12-04T21-21-38 | pass@1/@3 100% · median 434.5 tok | 100% · 397.5 tok | 100% · 434.5 tok |
| pro (8 tasks) | bench-2026-12-04T21-21-56 | pass@1/@3 100% · median 875.5 tok | 100% · 839.5 tok | 100% · 875.5 tok |

Reading honestly: 100% is the replay doing its job (scoring math,
fixture isolation, verify plumbing, JSONL/summary writing, Board
merge all exercised end-to-end). The token medians differ only by
profile hint-block size (diff-format hints are shorter) — that delta
is real prompt accounting, not a quality signal. Transitions all
refused correctly: recorded lanes and generic never tune; the store
stays empty. **Not proven:** any live model's pass rate, live
wall-clock, live cost, or whether a tuned profile beats generic —
that is exactly the feverdream live wave.

### Live wave (feverdream)

`ra bench plan` prints the exact matrix: 22 profiles (local 9, cheap
hosted 5, frontier 8) × 2 suites × (profile leg + generic leg on the
same model) × 3 runs = **88 cells, est. ~2.86M tokens** from recorded
medians (live will differ). The director-provided endpoint
`https://ia.feverdream.cloud/v1` supersedes the ≤$50 paid ask below
for every model it serves; the ask remains only for models the
endpoint does not serve. When the Secure Vault token lands, each cell
is one command (`ra bench run --suite tb --model <id> --profile <id>
--runs 3 --live`, plus its `--generic` leg). Board proof:
`docs/assets/ra-board-bench-p410-2026-12-04.png` (harness browser with
bench scores + recorded-lane labelling).

## P5.4 offline slice — CLI round 3 + generalised pack-inventory (2026-12-04)

**NDJSON run events** (`ra run --format ndjson`, schema in
`ra/src/run-events.ts`): spawn-tested against a scripted fake Ollama
— success stream `run.start → step.done(thoth) → step.tool(write) →
step.edit(hello.txt) → step.done(ptah) → run.end(exit 0)` with
provider-usage tokens (2,400 in / 300 out on the sample run);
provider-failure stream ends `step.done(failed) → run.end(exit =
process exit, status failed)`. Human default output unchanged
(`RA RESULT …` pinned by test).

**pack-inventory workflow generalised** (steps derived from the
pack inventory spec; recorded lanes, tool workers real):

| Pack | Workflow tokens | Counts | Pack-proof Legion tokens (P4.7) |
|---|---|---|---|
| zaryville | **2,444** (495 ms recorded) | 85 suites · 7,776 check() sites · 478 gd — **matches P4.7 proof exactly** | 1,491 |
| mmorpg | **2,729** (658 ms recorded) | 46 py suites · 1,314 check() · 3 go files · 29 func Test · 31 gd — matches P4.9 | 2,080 (re-run) |

Honest read: the generalised workflow costs more tokens than the
hand-tuned P4.9 mmorpg original (1,382) and the pack proof — derived
scout packets carry full artifact lists (needed for exact glob
counts; summaries are compressed head+tail) plus per-item evidence
sections, where the hand-written prompts carried only the sections
each scout needed. The trade buys one workflow for every pack with
counts proven identical; narrowing derived packets per group is a
recorded optimisation candidate, not a correctness gap. Run records:
`wf-mx9ilv1l-pack-inventory` (zaryville), `wf-mx9ilysx-pack-inventory`
(mmorpg) under `~/.ra/workflows/runs/`.

**Doctor round 2 + config edit**: category/summary/filter and
validated atomic edits are test-pinned (`ra/tests/doctor-categories.test.ts`,
`ra/tests/config-edit.test.ts`); no benchmark numbers claimed.

## Iteration loop (P5.2) — machinery + synthetic proof (2026-12-04)

The tuned-profile iteration loop is built and proven offline; the
first live iteration fires when P5.1 numbers land. All numbers
below are from **synthetic live-flagged fixtures** (test data with
known failure mixes) — machinery proof, never quality claims. No
profile was retuned on synthetic data: apply proofs ran against
temp matrix copies and reverted, with the shipped matrix hash
pinned unchanged.

**Regression gate** (`ra harness gate`, `ra/src/harness/iterate.ts`):
latest live summary vs previous live summary, same suite/scaffold/
runs or a named refusal (exit 3). Decision matrix, test-pinned
(`ra/tests/harness-iterate.test.ts`, 24 tests): pass@1 drop → FAIL
exit 1 with flipped tasks named (`dedupe` in the fixture); equal
pass@1 → PASS, +40% median tokens → token warning without failure;
tolerance 0.2 absorbs a 16.7% drop that tolerance 0 refuses;
recorded-only pair → REFUSED exit 3; scaffold v1→v2 and
runs 3→1 mismatches → named refusals. On the real repo today the
gate refuses honestly: `qwen3-coder-30b` has only recorded-lane
summaries (exit 3, verified by hand).

**Proposal mapping** (failure class → governing fields, asserted
field-by-field): tool-call-malformed → repair strict→lenient +
maxRepairAttempts 2→3; edit-format-reject → editFormat
diff→search-replace; context-overflow → contextBudget ×0.8 +
pressure.low −0.05 / critical −0.03; timeout → retry.maxAttempts
3→4 + reasoning high→medium; wrong-answer → temperature 0.20→0.15
+ selfReview none→on-failure. Exhausted ladders produce notes, not
fake edits. Apply: candidate smoke-gated inside the full matrix
(2197/2197 required), stale-hash and synthetic proposals refused,
smoke-failing candidate (budget 1000) refused exit 1 with no
write; revert restores the prior `profile(...)` call
byte-identical (temp-copy proof). `renderProfileCall` round-trips
through a real module import (profile hash identical, 100
profiles).

**Workflow proof** (`workflows/profile-iterate.ts`, recorded):
synthetic pair bench-synth-a (100%) → bench-synth-b (33.3%):
scout classified 4 failures (wrong-answer×2, edit-format-reject,
tool-call-malformed); builder drafted `prop-qwen3-coder-30b-…-1`
with 3 edits (temperature, editFormat, maxRepairAttempts);
gate-dry returned **fail** naming the flipped task; smoke gate
green; report states nothing was applied. Meta-watch's
above-threshold route now also emits profile-iterate candidates
(Claude Opus 4.5 → `ra harness iterate claude-opus-4.8`, alias
match via slug resolution).

**Live sequence (on P5.1 numbers):** `ra bench run --suite tb
--model <id> --profile <id> --generic --runs 3 --live` →
`ra harness gate <id>` → `ra harness iterate <id> --from <runId>`
→ apply only after a post-edit bench passes the gate. Until then
every profile stays `smoke-passed` and the gate refuses recorded
data by design.

Board Gate column (seeded demo state, labelled — verdicts from a
hand-seeded `gate-state.json`, restored after capture):

![Board harness gate column, seeded demo state](../docs/assets/ra-board-gate-p52-2026-12-04.png)

## Live-readiness (2026-12-05 — recorded proofs, token pending)

Director order: "use coder models please to test". Everything below
is recorded-lane proof (offline, labelled); live execution waits on
the working feverdream token.

**Coder-first subset** (`ra bench plan --coder`): 16 cells · 4 coder
profiles (qwen3-coder-30b, devstral-24b, qwen2.5-coder-7b,
minimax-m3.1-flash — derived from matrix tier/id, not hardcoded) +
generic legs · est. **461,466 tokens** (runs=3). Fire order: TB
first, cheapest first, profile leg before its generic control.
First live smoke (cell 1, est. 15,642 tok):
`ra bench run --suite tb --model qwen3-coder-30b --profile qwen3-coder-30b --runs 3 --live`.
Whole subset: `ra bench run --coder-first --live --runs 3` (paced;
profile+generic legs grouped per model; budget carries across
groups). Recorded run of the subset: all cells pass (replay),
TB-before-pro order pinned (`ra/tests/bench-coder.test.ts`).

**`ra legion run` recorded proof** (scratch repo, fix add()):
completed · 593 tok · 1 tool worker (glob scout) · 3 LLM calls ·
571 ms. Planner routed claude-opus-5.5 (leverage), builder
qwen3-coder-30b (volume coder), verify claude-opus-4.8. Run record
in `~/.ra/legion/runs/`; tree events on the Board (capture below,
recorded lanes). `--live` today exits 4 naming FEVERDREAM_TOKEN
before any spawn; budget denial exits 5.

**Pilot-fix workflow recorded proof** (synthetic mini-repo, planted
`a - b` bug + pin test): pin red pre-fix → builder fix inside fence
→ fence gate pass → pin green → completed · 1,410 tok · 737 ms ·
5 LLM calls · 4 tool steps. Fence-violation fixture (fix outside
fence) caught by the gate, run failed, post-fix test skipped.

**CLI smoke** (`scripts/cli-smoke.sh`): **25/25 checks pass**
(help/version/doctor shape/config/usage/harness/packs/workflows/
bench/probe/legion recorded+ndjson+denial+live-gate). It caught one
real defect: `ra workflow list` from `ra/` found no workflows —
discovery now anchors at the repo root.

Board tree from the recorded `ra legion run` (recorded lanes,
builder on qwen3-coder-30b):

![Board legion-run tree, recorded lanes](../docs/assets/ra-board-legionrun-liveready-2026-12-05.png)

## Live results (2026-12-05/06 wave — full table in P6.1 section above)

| Profile | Suite | Pass@1 (profile vs generic) | Clean p@1 | A/B delta vs generic | Date |
| --- | --- | --- | --- | --- | --- |
| bonsai-code-27b | tb | 0.778 vs 0.611 | 0.833 vs 0.727 | +0.167 (profile earns it, ~2× tokens) | 2026-12-05 |
| bonsai-code-27b | pro | 0.542 vs 0.417 | 0.771 vs 0.524 | +0.125 | 2026-12-05 |
| glm-5.3-flash | tb | 0.472 vs 0.417 | 0.472 vs 0.455 | +0.056 | 2026-12-05 |
| glm-5.3-flash | pro | 0.792 vs 0.875 | 0.792 vs 0.875 | −0.083 (generic dominates) | 2026-12-05 |
| glm-5.3 | tb | 0.444 vs 0.583 | 0.444 vs 0.583 | −0.139 (was −0.056 pre-repair; both legs lifted, profile −889 tok) → iteration 2: strict-repair trial | 2026-12-06 |
| glm-5.3 | pro | 0.958 vs 0.958 | 0.958 vs 1.000 | 0.000 raw (was −0.042) — GATE PASS +83.3 pts vs own previous | 2026-12-06 |
| claude-opus-5.5 | tb | 0.083 vs 0.083 (runs=1, deadline-bound) | 0.083 | 0.000 — unjudged, re-fire owed | 2026-12-06 |
| qwen4-35b-a3b | tb+pro | 0.000 (120/120 provider 502) | — | unjudged — provider death | 2026-12-05 |
| kimi-k3.1-pro | tb | 0.111 vs 0.222 | 0.111 vs 0.361 | −0.250 clean — REPAIR TARGET; harness gate REFUSED (no previous live summary), tuned not earned; 20 prov-err rows excluded | 2026-12-09 |
| minimax-m3.1-flash | tb | 0.250 vs 0.056 | 0.250 vs 0.067 | +0.183 clean — profile wins at ~3× median tokens, 27/36 timeouts; harness gate REFUSED (no previous live summary), tuned not yet earned; 10 generic prov-err rows excluded (502 burst), generic clean covers 10/12 tasks | 2026-12-10 |
| qwen4-35b-a3b | tb | 0.278 vs 0.361 | 0.306 vs 0.444 | −0.139 clean — REPAIR TARGET (edit-format lever); harness gate PASS voided (zero-token baseline), tuned not earned; 11 prov-err rows excluded | 2026-12-10 |
| laguna-s-2.1 | tb | 0.194 vs 0.194 | 0.194 vs 0.259 | −0.065 clean — REPAIR TARGET (timeout lever, 21/36 profile timeouts at ~6.7× median tokens); harness gate REFUSED (no previous live summary), tuned not earned; 12 prov-err rows excluded, generic clean covers 9/12 tasks | 2026-12-10 |
| kimi-k3.1-pro | pro | 0.042 vs 0.083 | 0.125 vs 0.250 | provider-degraded, not scoreable — 36/48 prov-err rows excluded (gateway 503 queue overload); clean covers profile 4/8 tasks vs generic 6/8, common-clean 3 tasks 0.167 vs 0.000 on one pass; harness gate REFUSED (no previous live pro summary), tuned not earned; Pro re-fire owed post-wave | 2026-12-10 |
| qwen4-35b-a3b | pro (iteration-2 A1) | 0.667 vs 0.750 | 0.810 vs 0.917 | −0.095 common-clean — harness gate FAIL vs non-void cell-7 baseline (75.0% → 66.7%), tuned NOT earned; 8 prov-err rows excluded, profile clean covers 7/8 tasks (pro-py-parser provider-burned) | 2026-12-11 |
| minimax-m3.1-flash | tb (iteration-2 A2) | 0.028 vs 0.083 | 0.100 vs 0.429 | provider-degraded, not scoreable — 55/72 chatStream 429/502 rows excluded (76.4%); clean covers profile 7/12 tasks vs generic 5/12, common-clean 4 tasks Δ 0.000 on 1–3 rows/arm; harness gate FAIL (25.0% → 2.8%) void as quality verdict (rests on excluded rows), tuned NOT earned; pacing repair unjudged, provider-clean re-fire owed | 2026-12-11 |
| kimi-k3.1-pro | pro (iteration-2 A3) | 0.917 vs 0.917 | 0.957 vs 1.000 | Δ 0.000 raw / −0.043 clean (single profile clean fail is a 429-tainted timeout; Δ 0.000 excluding it) — profile ties generic, does not beat it; harness gate PASS (4.2% → 91.7%) void for tuned (baseline bench-2026-12-10T15-31-37 provider-degraded 36/48), tuned NOT earned; 3 prov-err rows excluded, clean covers 8/8 tasks both arms; A3 stands as non-void baseline for the next kimi gate | 2026-12-11 |
| nemotron-3-ultra | pro (iteration-2 B1) | 0.333 vs 0.292 | 0.800 vs 0.778 | provider-degraded, not scoreable — 29/48 provider-error rows excluded (60.4%; profile 14, generic 15, mostly chatStream 429); clean covers profile 5/8 tasks vs generic 7/8, common-clean 5 tasks Δ +0.086 on 1–3 rows/arm; harness gate FAIL (83.3% → 33.3%) void as quality verdict (latest leg provider-dead; baseline bench-2026-12-11T01-55-48 non-void), tuned NOT earned; nemotron repair unjudged, provider-clean re-fire owed | 2026-12-11 |
| kimi-k3.1-pro | tb (iteration-2 B2) | 0.556 vs 0.333 | 0.606 vs 0.462 | SCOREABLE profile win — clean Δ +0.144, raw Δ +0.222, common-clean 12/12 tasks; 13/72 provider-error rows excluded (18.1%: profile 3, generic 10 — chatStream 503/429 + blank-reply guard), 0 zero-token rows; 18 bash-policy verifier-refusal rows named (9/9 both arms, shared verifier lever, not excluded); harness gate PASS (11.1% → 55.6%) void for tuned (baseline bench-2026-12-09T12-46-38 provider-degraded 51/72), tuned NOT earned; B2 stands as non-void TB baseline for the next kimi gate | 2026-12-11 |
| minimax-m3.1-flash | pro (iteration-2 B3) | 0.167 vs 0.083 | 0.800 vs 0.500 | provider-degraded, not scoreable — 39/48 provider-caused rows excluded (81.2%: 35 provider-error + 4 timeout-429, chatStream 429 storm; 6 zero-token rows inside the excluded set); strict-clean covers profile 3/8 tasks vs generic 3/8, common-clean 2 tasks on 4 vs 3 rows; harness gate PASS (4.2% → 16.7%) void for tuned (latest leg provider-degraded; baseline bench-2026-12-10T17-28-55 degraded too), tuned NOT earned; minimax pacing repair still unjudged (A2 + B3 both 429-stormed), provider-clean re-fire owed | 2026-12-11 |
| qwen4-35b-a3b | tb (iteration-2 B4) | 0.472 vs 0.389 | 0.531 vs 0.483 | SCOREABLE profile win — clean Δ +0.048, raw Δ +0.083, common-clean 12/12 tasks; 11/72 provider-error rows excluded (15.3%: profile 4, generic 7 — TSDATA inference-stream errors + 1 blank reply; 1 zero-token row inside the excluded set); 23 bash-policy verifier-refusal rows named (profile 15, generic 8, shared verifier lever, not excluded); harness gate PASS (27.8% → 47.2%) NON-VOID (baseline bench-2026-12-10T07-47-02 recomputes clean: 11/72 prov-err, 12/12 clean tasks both arms), tuned EARNED for qwen4 on tb — first non-void PASS of iteration-2; A1 pro FAIL vs non-void baseline stands, pro re-fire vs bench-2026-12-11T00-20-03 is the resolving lever; degraded vs baseline: tb-dedupe, tb-log-forensics | 2026-12-11 |
| laguna-s-2.1 | tb (iteration-2 B5) | 0.167 vs 0.222 | 0.182 vs 0.229 | SCOREABLE profile loss — clean Δ −0.047, raw Δ −0.056, common-clean 12/12 tasks; 4/72 provider-error-labelled rows excluded (5.6%: profile 3, generic 1 — all 24-step-limit verifyError text, agent behaviour misclassified, verdict unchanged if reclassified), 0 zero-token rows; 8 bash-policy check-unavailable rows named (profile 5, generic 3, not excluded); harness gate FAIL (19.4% → 16.7% vs bench-2026-12-10T08-20-50) stands, tuned NOT earned; 17/36 profile timeouts — timeout lever unmoved; iteration-2 wave FINAL 8/8, tuned families 1/5 (qwen4 tb), ≥4 gate NOT met | 2026-12-11 |
