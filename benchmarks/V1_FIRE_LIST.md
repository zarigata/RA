# RA V1.0 — Live Fire List (W3 harness maximisation, 2026-12-08)

Captain-fired live cells. The W3 crew had no gateway key; every
command below is exact and ready to run. Ordering is cheapest-first.
Each cell is **paired**: the tuned profile leg and the generic
constant-scaffold leg on the same served model, same suite, runs=3 —
one command, one runId, both legs.

Rules that govern every cell (unchanged):

- A profile tunes (`live-eval`) only from a **live full-suite**
  summary with scaffold provenance. Partial/recorded/generic legs
  never tune; provider-death legs never tune.
- After each suite, run the gate. `ra harness gate` compares the
  latest live summary against the previous live summary (same
  suite/scaffold/runs); a first-ever live summary has no predecessor,
  so the gate verdict is n/a and the tuned transition is judged from
  the summary + `ra harness deltas`.
- Publish results in `benchmarks/RESULTS.md` with provenance
  (runId, served model, live lane, nonzero tokens) — never bare
  numbers, never recorded numbers as live.
- **Checkpointing (2026-12-09):** every `ra bench run` cell fsyncs
  its row to `benchmarks/runs/bench-<runid>.jsonl` as it completes,
  with a `bench-<runid>-meta.json` sidecar written before the first
  cell. Fire pattern: fire → reboot → resume, never re-fire from
  zero:
  `ra bench run --resume <runid> --live` re-runs only the missing
  (profile × task × runIndex) cells; config mismatch against the
  meta refuses by name. Progress anytime:
  `ra bench summary --run <runid>` (PARTIAL x/y until complete).
  A partial run never tunes; the tuned transition applies only
  when the resumed run completes the full suite.
- Cost: feverdream models are unpriced in the ledger ($0 gw in
  RESULTS.md). The real cost is lane-window pacing + wall time.
  Token estimates below are median-per-cell × cells from the
  2026-12-05/06 live legs where measured; unmeasured legs use the
  recorded-scaffold basis scaled by the nearest measured sibling
  (labelled est.). TB paired cell = 12 tasks × 3 runs × 2 legs = 72
  cells; Pro paired = 8 × 3 × 2 = 48 cells.

## Wave 0 — probes (no bench spend; run first)

```bash
# Refresh the served-model map (rewrites benchmarks/feverdream-model-map.json)
ra provider probe feverdream

# Confirm every served id now resolves exact/alias (W3: zero inferred)
for m in codder-claude-opus-5-5 bonsai codder-claude-sonnet-5-5 glm-coding-plan \
  glm-coding-plan-flash inkling loop9b nemotron-bolt qwen-agent qwen-deep \
  qwen-fast qwen-local qwen38-super qwen4 tsdata-bonsai-code-27b \
  tsdata-inkling-2-mini tsdata-qwen3.8 tsdata-qwen3.8-27b-uncensored \
  tsdata-qwen4 tsdata-qwen4-uncensored; do ra harness resolve "feverdream/$m" | head -1; done

# Offline gate must be green before any live spend
ra harness smoke        # expect: 118 profiles, 5672/5672
ra harness defaults-diff  # expect: no uncovered default changes
bun benchmarks/unexecutable-proof.ts  # expect: PASS
```

Route re-probes (curl or Bun only — Python urllib 401s are a
Cloudflare client-fingerprint artifact, never a token verdict).
Skip the dependent cells if the route is still dead; a skipped cell
is unjudged, never a capability result:

- **qwen4 / tsdata-qwen4** — last state 502 (120/120 provider-error
  rows, 2026-12-05). Probe one chat completion; fire §2.11 only on
  HTTP 200 with nonzero tokens.
- **codder-claude-opus-5-5** — last state 403 `access_denied`
  (Codder IP allowlist, 2026-12-06) + deadline-bound runs=1 tb.
  Director-side IP allowlist step first; fire §2.13 only on 200.
- **tsdata-qwen3.8** — route broken ("model qwen3.8 does not
  exist"). Use `qwen38-super` for qwen3.8-27b cells (§2.10); do not
  fire tsdata-qwen3.8 until the probe lists it clean.

## Wave 1 — regression re-gate of the three tuned profiles

W3 changed the repair machinery under these profiles (dialects,
hint lines, clean-repair set). Their tuned labels stand on
pre-W3 summaries; re-fire paired TB+Pro and gate after each suite
before trusting the labels under the new machinery.

### 1.1 glm-5.3-flash (est. ~0.54M tok total; measured medians tb 3.2k/2.9k, pro 7.7k/5.8k)

```bash
ra bench run --suite tb  --model feverdream/glm-coding-plan-flash --profile glm-5.3-flash --generic --runs 3 --live
ra harness gate glm-5.3-flash --suite tb
ra bench run --suite pro --model feverdream/glm-coding-plan-flash --profile glm-5.3-flash --generic --runs 3 --live
ra harness gate glm-5.3-flash --suite pro
```

Watch: pro token discipline (generic dominated pro pre-W3:
0.875 @ 5.8k vs profile 0.792 @ 7.7k).

### 1.2 glm-5.3 (est. ~0.82M tok; medians tb 4.1k/5.0k, pro 11.2k/9.3k)

```bash
ra bench run --suite tb  --model feverdream/glm-coding-plan --profile glm-5.3 --generic --runs 3 --live
ra harness gate glm-5.3 --suite tb
ra bench run --suite pro --model feverdream/glm-coding-plan --profile glm-5.3 --generic --runs 3 --live
ra harness gate glm-5.3 --suite pro
```

Watch: tb deficit (−0.139 pre-W3; iteration-2 target). The W3
dialect set should hold `edit-format-reject` at 0; check the
row-proxy unexecutable rate (`tool-call-malformed` rows / clean
rows) in the summary rows.

### 1.3 bonsai-code-27b (est. ~1.3M tok; medians tb 15.5k/7.9k, pro 13.2k; gateway-local, slow/cold)

```bash
ra bench run --suite tb  --model feverdream/tsdata-bonsai-code-27b --profile bonsai-code-27b --generic --runs 3 --live
ra harness gate bonsai-code-27b --suite tb
ra bench run --suite pro --model feverdream/tsdata-bonsai-code-27b --profile bonsai-code-27b --generic --runs 3 --live
ra harness gate bonsai-code-27b --suite pro
```

Watch: token cost (~2× generic at better pass pre-W3).

## Wave 2 — served, not yet tuned (cheapest-first)

Estimates are est. (recorded basis × nearest measured sibling);
gateway-local legs run slower/cold. Fire TB first; fire Pro only
when TB completes with clean (non-provider-error) rows.

### 2.1 qwen-fast → qwen-fast (new W3 profile; est. ~0.3M tok)

```bash
ra bench run --suite tb  --model feverdream/qwen-fast --profile qwen-fast --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen-fast --profile qwen-fast --generic --runs 3 --live
ra harness deltas
```

### 2.2 inkling → inkling-2-small (est. ~0.3M tok)

```bash
ra bench run --suite tb  --model feverdream/inkling --profile inkling-2-small --generic --runs 3 --live
ra bench run --suite pro --model feverdream/inkling --profile inkling-2-small --generic --runs 3 --live
ra harness deltas
```

### 2.3 nemotron-bolt → nemotron-3-ultra (est. ~0.4M tok)

```bash
ra bench run --suite tb  --model feverdream/nemotron-bolt --profile nemotron-3-ultra --generic --runs 3 --live
ra bench run --suite pro --model feverdream/nemotron-bolt --profile nemotron-3-ultra --generic --runs 3 --live
ra harness deltas
```

Watch: `<TOOLCALL>` dialect rows — W3 repair should keep
`tool-call-malformed` near 0 if the lane emits its native envelope.

### 2.4 qwen-local → qwen-local (new W3 profile; est. ~0.5M tok, gateway-local pacing)

```bash
ra bench run --suite tb  --model feverdream/qwen-local --profile qwen-local --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen-local --profile qwen-local --generic --runs 3 --live
ra harness deltas
```

### 2.5 bonsai → bonsai (new W3 profile; est. ~0.5M tok)

```bash
ra bench run --suite tb  --model feverdream/bonsai --profile bonsai --generic --runs 3 --live
ra bench run --suite pro --model feverdream/bonsai --profile bonsai --generic --runs 3 --live
ra harness deltas
```

### 2.6 qwen-agent → qwen-agent (new W3 profile; est. ~0.6M tok)

```bash
ra bench run --suite tb  --model feverdream/qwen-agent --profile qwen-agent --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen-agent --profile qwen-agent --generic --runs 3 --live
ra harness deltas
```

### 2.7 loop9b → loop9b (new W3 profile, local-small; est. ~0.6M tok, whole-file edits are token-heavy)

```bash
ra bench run --suite tb  --model feverdream/loop9b --profile loop9b --generic --runs 3 --live
ra bench run --suite pro --model feverdream/loop9b --profile loop9b --generic --runs 3 --live
ra harness deltas
```

Watch: 24k budget on Pro multi-file tasks — `context-overflow`
rows here mean the served window is smaller than the tier
assumption; iterate budget/pressure before judging capability.

### 2.8 qwen-deep → qwen-deep (new W3 profile; est. ~0.8M tok, slow lane)

```bash
ra bench run --suite tb  --model feverdream/qwen-deep --profile qwen-deep --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen-deep --profile qwen-deep --generic --runs 3 --live
ra harness deltas
```

Watch: thinking-tag leakage — W3 `thinking-strip` repairs should
appear in telemetry instead of `tool-call-malformed` rows.

### 2.9 tsdata-inkling-2-mini → inkling-2-mini (est. ~0.6M tok, gateway-local)

```bash
ra bench run --suite tb  --model feverdream/tsdata-inkling-2-mini --profile inkling-2-mini --generic --runs 3 --live
ra bench run --suite pro --model feverdream/tsdata-inkling-2-mini --profile inkling-2-mini --generic --runs 3 --live
ra harness deltas
```

### 2.10 qwen38-super → qwen3.8-27b (est. ~0.7M tok, gateway-local)

```bash
ra bench run --suite tb  --model feverdream/qwen38-super --profile qwen3.8-27b --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen38-super --profile qwen3.8-27b --generic --runs 3 --live
ra harness deltas
```

### 2.11 qwen4 → qwen4-35b-a3b — PROBE-GATED (skip while 502)

```bash
ra bench run --suite tb  --model feverdream/qwen4 --profile qwen4-35b-a3b --generic --runs 3 --live
ra bench run --suite pro --model feverdream/qwen4 --profile qwen4-35b-a3b --generic --runs 3 --live
ra harness deltas
```

### 2.12 codder-claude-sonnet-5-5 → claude-sonnet-5.5 (assumed identity; est. ~0.8M tok)

Identity is gateway-claimed (156k ctx matches no Claude window —
suspicion labelled in the profile). Fire only with the assumption
recorded; a tuned label here tunes the *assumed* profile, and
RESULTS.md must carry the identity caveat in the same row.

```bash
ra bench run --suite tb  --model feverdream/codder-claude-sonnet-5-5 --profile claude-sonnet-5.5 --generic --runs 3 --live
ra bench run --suite pro --model feverdream/codder-claude-sonnet-5-5 --profile claude-sonnet-5.5 --generic --runs 3 --live
ra harness deltas
```

### 2.13 codder-claude-opus-5-5 → claude-opus-5.5 — PROBE-GATED (skip while 403; runs=3 re-fire owed)

The pre-W3 opus tb leg was runs=1 under the old 420s deadline
(10 timeouts, unjudged). Bench live cells now carry the 900s
run-deadline floor (`ra/src/bench/run.ts`), so this re-fire is the
judged cell.

```bash
ra bench run --suite tb  --model feverdream/codder-claude-opus-5-5 --profile claude-opus-5.5 --generic --runs 3 --live
ra bench run --suite pro --model feverdream/codder-claude-opus-5-5 --profile claude-opus-5.5 --generic --runs 3 --live
ra harness gate claude-opus-5.5 --suite tb
ra harness gate claude-opus-5.5 --suite pro
```

## Wave 3 — matrix families not gateway-served (queued live cells)

Kimi, MiniMax, DeepSeek, Mistral and the coder locals have tuned-
shape profiles and W3 dialect coverage but no feverdream route.
These cells are queued, not fireable, until a LAN Ollama endpoint
(`OLLAMA_LAN_URL`) or a paid endpoint is bound. Commands are exact
for the LAN route; `--model` carries the Ollama id the profile
aliases name. Do not substitute a gateway model and call it these
families.

```bash
# Kimi (dialect: kimi-toolcall)
ra bench run --suite tb  --model ollama-lan/kimi-k3.1-pro --profile kimi-k3.1-pro --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/kimi-k3.1-pro --profile kimi-k3.1-pro --generic --runs 3 --live
# MiniMax
ra bench run --suite tb  --model ollama-lan/minimax-m3.1-flash --profile minimax-m3.1-flash --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/minimax-m3.1-flash --profile minimax-m3.1-flash --generic --runs 3 --live
# DeepSeek (dialect: deepseek-toolsep + thinking-strip)
ra bench run --suite tb  --model ollama-lan/deepseek-v4.1-flash --profile deepseek-v4.1-flash --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/deepseek-v4.1-flash --profile deepseek-v4.1-flash --generic --runs 3 --live
# Mistral (dialect: mistral-toolcalls)
ra bench run --suite tb  --model ollama-lan/codestral --profile codestral-2508 --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/codestral --profile codestral-2508 --generic --runs 3 --live
# Coder locals (coder-first subset remainder)
ra bench run --suite tb  --model ollama-lan/qwen3-coder:30b --profile qwen3-coder-30b --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/qwen3-coder:30b --profile qwen3-coder-30b --generic --runs 3 --live
ra bench run --suite tb  --model ollama-lan/devstral --profile devstral-24b --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/devstral --profile devstral-24b --generic --runs 3 --live
ra bench run --suite tb  --model ollama-lan/qwen2.5-coder:7b --profile qwen2.5-coder-7b --generic --runs 3 --live
ra bench run --suite pro --model ollama-lan/qwen2.5-coder:7b --profile qwen2.5-coder-7b --generic --runs 3 --live
```

## Hybrid 900s re-fire (P7 §18; v6 was deadline-heavy)

The v6 live hybrid run lost 9/15 hybrid cells to the 420s run
deadline. Bench-run cells have the 900s floor; the hybrid path
does **not** — its deadline comes from `agent_limits.timeout_ms`
in ra.json and its chat leash defaults to 600s. Until the hybrid
floor lands (queued, bench/hybrid.ts), re-fire with both raised:

```bash
# ra.json: agent_limits.timeout_ms -> 900000 (captain-side config)
RA_CHAT_TIMEOUT_MS=900000 ra bench hybrid run --suite all --live \
  --local-model feverdream/tsdata-bonsai-code-27b \
  --cloud-model feverdream/glm-coding-plan \
  --local-endpoint-class local
ra bench hybrid summary
```

Interrupted runs resume from checkpointed rows:
`ra bench hybrid run --suite all --live --resume <run-id>` (same
env). Judge on the clean column (cellError rows excluded); the
summary rate counts pass-and-error rows and must not be quoted
alone. True-local proof still waits on LAN Ollama — this re-fire
is local-class-via-gateway, labelled as such.

## After the wave

```bash
ra harness deltas            # profile-vs-generic; ≤0 on both suites = REWORK
ra bench summary             # Pareto frontier for RESULTS.md
ra harness defaults-diff     # must stay clean; bench runs re-snapshot
```

Record per profile: pass@1 + clean pass@1, median tokens, row-proxy
unexecutable rate (tool-call-malformed / clean rows), gate verdict,
runId. A profile at ≤0 delta on both suites goes to
`ra harness iterate <profile>` — proposals never auto-apply.
