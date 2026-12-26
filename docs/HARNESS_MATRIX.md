# RA — Harness Matrix (P4.2/P4.3)

> The harness is where scores move. Terminal-Bench scores harness+model
> pairs; the same model swings 10+ points by agent loop, and Epoch's
> constant-scaffold board understates models tuned for a different loop.
> RA's answer: a tuned harness profile per top model, resolved
> automatically, eval-gated before it counts as tuned.
> Evidence: [META_LOG.md](META_LOG.md) 2026-12-04.

## Coverage (2026-12-26, loop 1516Z)

133 profiles. +`llm-jp-4.2-8b-thinking` (NII Dec 25, ~8.6B
dense, Apache 2.0, FP8 + GGUF + EAGLE-3 draft [vendor via
secondary, not run]; local-small, genuinely home-runnable
unlike the Dec 26 datacentre drops; no independent coding
score yet; dated alias only, bare `llm-jp` claims no
checkpoint — pre-fix probe inferred generic). Smoke-passed
only — not tuned.

## Coverage (2026-12-26, daily meta-watch)

132 profiles. +`ling-3.3-flash` (Ant inclusionAI Dec 25, MIT
open weights 560B/25B active, 1M ctx, no hosted free API,
full-node self-deploy [secondary, not run]; never a local
lane; dated alias only, bare `ling` claims no checkpoint —
pre-fix probe inferred generic with no family hint) and
+`hy4.1-flash` (Tencent open weights 220B/~12B active, 1M
ctx, INT4, Tencent Hy License [secondary, not run]; never a
local lane; dated alias only — pre-fix probe resolved it to
`hy4` via the `hy4` substring alias, hy4/hy4-flash evidence
never transfers). `kimi-k3.2-flash` access notes refreshed:
OpenRouter + Vercel AI Gateway live Dec 25 at announced
rates, Moonshot direct still contact-sales, weights pending.
Smoke-passed only — not tuned. Smoke gate:
**6357/6357 across 132 profiles**.

## Coverage (2026-12-25, daily meta-watch)

130 profiles. +`kimi-k3.2-flash` (Dec 22, 1M ctx, announced
$0.30/$1.20 [vendor via secondary, not run]; API docs Dec 23
confirm pricing, self-serve keys not yet live, weights
pending; vendor limitations in notes — over-explains, Max
overthinking, out-of-scope file exploration; dated alias
only, never claims `kimi-k3.1-pro` via the `kimi-k3`
substring alias — pre-fix probe resolved Flash to Pro).
`glm-5.4` notes refreshed: open weights Dec 23, ~780 GB
datacentre-class, $1B MaaS licence gate — never a local
lane. Smoke-passed only — not tuned. Smoke gate:
**6258/6258 across 130 profiles**.

## Coverage (2026-12-24, daily meta-watch)

129 profiles. +`gemini-helium` (public Dec 18, adapted from
Gemini 4 Hydrogen, $1.50/$7.50 per Mtok, 1M ctx [vendor via
secondary, not run]; Neon-planner/Helium-executor positioning
is vendor, AA/SWE-sweep numbers harness-paired — never
bare-model; Hydrogen evidence never transfers; dated alias
only, bare gemini/helium claim no checkpoint). Smoke-passed
only — not tuned. Smoke gate: **6211/6211 across 129
profiles**.

## Coverage (2026-12-22, daily meta-watch)

128 profiles. +`claude-opus-5.6` +`claude-sonnet-5.6`
(Claude Code 2.1.354 defaults Dec 21, 1M ctx, $4/$20 and
$2/$10 per Mtok [secondary digest; not run]; no independent
benchmark row found — 5.5 evidence never transfers to the
5.6 checkpoints; dated aliases only, bare opus/sonnet claim
no checkpoint). Smoke-passed only — not tuned. Smoke gate:
**6164/6164 across 128 profiles**.

## Coverage (2026-12-20, daily meta-watch)

126 profiles. +`mistral-5-nano` (Mistral 5 Nano 95B-A7B MoE,
Ollama v0.40.25 Dec 19, MLX + GGUF; **preview licence** —
preview weights; q4 build 53 GB memory floor, workstation-
class local-large, planning budget stays 96k tier default;
1M ctx listed [secondary; not run by source], never cited as
verified). Flash sibling (422B-A24B, q4 232 GB) deliberately
not profiled; bare `mistral-5` is not an alias — ambiguous
between Nano and Flash, it infers the mistral family only and
claims neither lane (alias pins + negative control). Smoke-
passed only — not tuned. Smoke gate: **6070/6070 across 126
profiles**.

## Coverage (2026-12-18, matrix evidence refresh 2026-12-10 queue)

125 profiles (no new profiles; evidence refresh only, dated
2026-12-10 meta-watch). `ergo-1.0`: DeepSWE 74.2 [maker],
verbose 141K out/task [maker] — maker score never tunes;
verbosity flagged as tool-output shaping target, head+tail
tightened 10k -> 6k PROVISIONAL until live cells measure it.
`glm-5.4`: Loop Transformer flagship, included in GLM Coding
Plan [maker/plan tier] — distribution, not a benchmark score.
`step-5`: 600B/27B, $1/$2.70 per Mtok confirmed [maker pricing
tier]. Smoke-passed only — not tuned. Smoke gate:
**6018/6018 across 125 profiles**.

## Coverage (2026-12-18, matrix-refresh 2026-12-07 queue)

125 profiles. +`mai-code-1-flash` (Microsoft MAI, 5B active,
Copilot/VS Code built-in; new `microsoft` family,
code-specialized; maker/usage evidence only; bare `mai`/
`mai-code` are not aliases — future `mai-code-*` ids infer the
family only), +`jev-router` (Typesafe router product, usage
#7 / 5.74T [usage tier, secondary] — volume, not a benchmark
score; bare `jev` stays with `jev-1.14`), +`nemotron-cascade-14b`
(NVIDIA open 14B, NeurIPS Best Paper, beats R1-0528 teacher on
coding [maker numbers]; local-large lane, bench on LAN Ollama
via P6.3; future cascade sizes infer `nvidia` only). Evidence
refresh, dated 2026-12-07 meta-watch (EXTENDED 2026-12-08):
`minimax-m4` API live, Agent Arena #1 open 1,194 pts $0.35/task
[secondary], weights claims conflicting — bench only on a
served route. Smoke-passed only — not tuned. Smoke gate:
**6018/6018 across 125 profiles**.

## Coverage (2026-12-18, matrix-refresh 2026-12-09 queue)

122 profiles. +`swe-2` (Devin SWE-2, new `cognition` family,
code-specialized; TB 2.1 92.8 is **harness-paired** evidence —
model inside the Devin harness — never cited as a bare-model
score; bare `swe` is not an alias, so SWE-bench/unrelated
`swe-*` ids never claim it; future `devin-*` ids infer the
family only). Evidence refresh, dated 2026-12-09 meta-watch:
`deepseek-v4.1-flash-1017` TB 2.1 95.5 **harness-paired**
(1017 + TransHarness [paper]), OpenRouter coding tokens #1
77.3T; `gemini-4-neon` OpenRouter coding spend #2 at 11.9%
through Dec 7 (usage tier, not a benchmark score).
Smoke-passed only — not tuned. Smoke gate: **5865/5865
across 122 profiles**.

## Coverage (2026-12-18, daily meta-watch)

121 profiles. +`sabi-noema-1.5` (open-weight 27B, Apache 2.0,
Dec 17; Qwen3.8-27B + LoopRes second pass — stock runtimes
silently skip it without Sabi's patch; maker numbers only,
TB 2.1 78.7 vendor harness). Alias pins prove it does not fall
into its qwen3.8-27b base and bare `noema-1.5` (unrelated
NoemaAI namesakes) never claims it. Smoke-passed only — not
tuned. Smoke gate: **5814/5814 across 121 profiles**.

## Coverage (2026-12-17, daily meta-watch)

120 profiles. +`deepseek-v4.1-flash-1214` (Dec-14 checkpoint
swapped behind stable `deepseek-flash` id; official TB board
57.0% Claude Code harness read 2026-12-17, vendor 61.1%
corrected down; OpenRouter #2, 12.4% weekly tokens).
Checkpoint pin `1214`; alias pins prove it does not fall into
1017/base/floating lanes. Smoke-passed only — not tuned.
Smoke gate: **5763/5763 across 120 profiles**.

## Coverage (2026-12-13, matrix refresh)

119 profiles. +`gpt-6.3-astra` (OpenAI, shipped 2026-12-11;
TB 4.1 67.3% @ $4.40/task and the low/medium/max effort sweep
are **vendor evidence**, no independent reproduction yet —
META_LOG 2026-12-12/13). Reasoning floor `high` (medium is the
vendor $/point knee; low regresses vs 6.2) PROVISIONAL until RA
live cells. Resolution is exact/alias only — no served route on
the gateway yet. Smoke gate: **5712/5712 across 119 profiles**.

## Coverage (2026-12-08, W3 harness maximisation)

118 profiles. W3 (P8, 2026-12-08) audited every gateway-served id
(`benchmarks/feverdream-model-map.json`, 20 served ids) against the
registry: **6 resolved only by family+tier inference** — `bonsai`,
`loop9b`, `qwen-agent`, `qwen-deep`, `qwen-fast`, `qwen-local` — and
`loop9b` was mis-inferred mid-cloud (160k budget for a 9B-class id;
the size regex required a word boundary before `9b`). All six now
have registry profiles (exact resolution), the inference regex is
fixed, and served aliases are pinned explicitly (`nemotron-bolt`,
`tsdata-*-uncensored`). Smoke gate: **5672/5672 across 118
profiles** (was 3515/3515 at 112). Live cells for every served
profile are queued in `benchmarks/V1_FIRE_LIST.md` (captain-fired;
tuned labels still require live full-suite summaries).

| Served id | Profile | Resolution | Dialect coverage | Context verdict | Effort (volume / leverage) |
| --- | --- | --- | --- | --- | --- |
| `glm-coding-plan` | `glm-5.3` | alias | `<tool_call>` wrapper + arg pairs (live-proven), thinking-strip | 1M win / 320k budget, mega-window compaction 0.40 ✓ | medium / high floor |
| `glm-coding-plan-flash` | `glm-5.3-flash` | alias | same GLM set | 256k / 160k ✓ | medium / high floor |
| `tsdata-bonsai-code-27b` | `bonsai-code-27b` | alias | JSON/RA + aggressive (live-earned) | 256k / 160k ✓ | medium / high floor |
| `bonsai` | `bonsai` (new) | inferred → **exact** | aggressive generic; native dialect unproven until live cells | tier-default 256k/160k — served window unverified, probe owed | medium / high floor |
| `qwen38-super`, `tsdata-qwen3.8`, `tsdata-qwen3.8-27b-uncensored` | `qwen3.8-27b` | alias | `<tool_call>` JSON, `<function=…>`, thinking-strip, JS-object | 256k / 96k ✓ (tsdata-qwen3.8 route broken — fire qwen38-super) | medium (local keeps profile) / high floor |
| `qwen4`, `tsdata-qwen4`, `tsdata-qwen4-uncensored` | `qwen4-35b-a3b` | alias | Qwen set as above | nominal 1M vs served 131k — budget 96k stays under served ✓, compaction watermark-bound at 62.4k | medium / high floor |
| `qwen-agent` | `qwen-agent` (new) | inferred → **exact** | Qwen set, code-specialized shape | tier-default 256k/160k — unverified, probe owed | medium / high floor |
| `qwen-deep` | `qwen-deep` (new) | inferred → **exact** | Qwen set + thinking-strip (deep lane) | tier-default 256k/160k — unverified, probe owed | high / high |
| `qwen-fast` | `qwen-fast` (new) | inferred → **exact** | Qwen set | tier-default 256k/160k — unverified, probe owed | low→medium cloud floor / high floor |
| `qwen-local` | `qwen-local` (new) | inferred → **exact** | Qwen set, local-large shape | 256k / 96k, runtime-clamped by host num_ctx | medium / high floor |
| `nemotron-bolt` | `nemotron-3-ultra` | alias (pinned) | `<TOOLCALL>` envelope (new W3), aggressive | 256k / 160k ✓ | medium / high floor |
| `inkling` | `inkling-2-small` | alias | generic JSON/XML/RA, lenient | 256k / 160k ✓ | medium / high floor |
| `tsdata-inkling-2-mini` | `inkling-2-mini` | alias (pinned) | fenced JSON + aggressive | 1M win / 96k budget, watermark-bound 62.4k ✓ | medium / high floor |
| `loop9b` | `loop9b` (new) | inferred (mid-cloud ✗) → **exact local-small** | RA-text + aggressive, whole-file edits | 128k / 24k ✓ for 9B class | low / high floor |
| `codder-claude-opus-5-5` | `claude-opus-5.5` | alias (identity **assumed**, suspicion labelled) | XML invoke / `<function_calls>` | profile 1M/400k vs gateway-claimed 156k — **flagged**: runtime caps the ledger at the usable served window; profile stays for real Claude, probe refresh owed | max / max |
| `codder-claude-sonnet-5-5` | `claude-sonnet-5.5` | alias (identity **assumed**) | XML invoke / `<function_calls>` | same 156k flag as opus | medium / high floor |

Matrix families with profiles but **no gateway route** — kimi
(`kimi-toolcall` dialect added), minimax (aggressive generic paths;
no native envelope on file), deepseek (`deepseek-toolsep` +
thinking-strip added), mistral (`mistral-toolcalls` added) — hold
queued live cells in the fire list (Wave 3, LAN/paid endpoint
required). Llama pythonic calls and gpt-oss Harmony stripping also
landed in the W3 dialect set; every dialect is planted in the smoke
corpus (14 new cases) and native envelopes no longer consume the
repair-streak budget.

**Compaction/tool-output audit (W3).** Per-context-size ratios are
now smoke-pinned invariants: one tool result ≤8% of budget tokens,
budget ≤85% of window, effective compaction ≤65% of window. One
outlier fixed: `phi-4` tool output 6000→3000 chars (was 12.5% of
its 12k budget per result; now 6.25%, the local-small tier ratio).
`defaults-diff` is clean after re-snapshot — the pre-snapshot diff
showed exactly that one real default change; the fingerprint
previously stored `retry:{}` (it read fields no profile has), so
retry/self-review drift was invisible until W3.

**Unexecutable rate (W3).** `repairFailureRate` (call-level, exact)
and `legUnexecutableRate` (row-level proxy, provider-errors
excluded) live in `ra/src/harness/failures.ts`;
`benchmarks/unexecutable-proof.ts` plants dialect failures through
the real repair path and reports the planted rate exactly
(aggressive 3/20, lenient 4/20, prose excluded). Wiring the rate
into bench summaries + Board trend needs `bench/run.ts` and Board
surfaces — queued to W4; the row-proxy is computable from existing
summary rows today.

## Coverage (2026-12-06, matrix-refresh wave)

112 profiles. 2026-12-06 refresh (meta-watch delta=4 + Nov 29–Dec 6
release sweep, META_LOG 2026-12-06): +`minimax-m4`, +`flint-1.1`
(64K context-floor finding pinned), +`tinsel-alpha`; evidence
refresh `step-5` (AA 40.4), `solar-mini-4.5` (GA + promo window to
15 Dec, family generic→upstage), `mimo-v2.6-flash` (usage 25→21),
`ergo-1.0` (usage #23, TB 33.9%), `qwen4-35b-a3b` (AA TB 21.2%
caveat), `bonsai-code-27b` (first live verdict: beats generic both
suites). Prior audit 2026-12-05
(director-ordered family audit against the 2026-12-05 usage
snapshot, 26 rows):

| Family | Profiles | Notes |
| --- | --- | --- |
| anthropic | 7 | Opus 4.7 #3 CONFIRMED |
| openai | 16 | |
| google | 12 | |
| meta | 6 | |
| deepseek | 12 | V4.1 Flash #1; +deepseek-coder-v2-16b (P6.4) |
| zhipu-glm | 6 | GLM 5.3 Flash #3 (2026-12-06, was #4); +glm-4.7 (P6.4) |
| moonshot-kimi | 5 | Kimi K3.1 Pro #7 (2026-12-06); +kimi-k2-thinking (P6.4) |
| minimax | 4 | M3.1 Flash #8; +minimax-m4 (2026-12-06, Index 70.0 #22); M2.1 skipped — no ranking evidence on file |
| qwen | 17 | Qwen 4 + 3.8 + Coder line + cheap volume (qwen3.5-9b TB-weak caveat pinned, qwen3-4b, qwen2.5-coder-14b, qwen3-coder-flash) |
| typesafe | 1 | +jev-1.14 (BenchLeader #17/#18 gap closed) |
| stepfun | 1 | step-5 (AA 40.4 refresh 2026-12-06) |
| recursive | 1 | +flint-1.1 (2026-12-06, free coder MoE; 64K floor pinned) |
| upstage | 1 | solar-mini-4.5 (GA 2026-12-03, promo to 15 Dec) |
| mistral / tencent / nvidia / xiaomi / xai / baidu / ornith / poolside / generic | 5/2/2/2/2/1/1/1/7 | generic +tinsel-alpha (2026-12-06 stealth) |

Cheap/small Qwen variants route to the volume lane by default
(`ra/src/lanes.ts`); the coder bench subset now covers 7 coder
profiles (28 cells, est. 867,312 tokens). All 112 profiles are
`smoke-passed`; "tuned" still requires live bench (first live-eval
transitions landed 2026-12-05/06 — see benchmarks/RESULTS.md).

## Design

**Tiers** (maintainability: 112 profiles stay manageable as tier defaults +
family defaults + per-model overrides):

| Tier | Who | Shape |
| --- | --- | --- |
| `frontier-cloud` | Opus/Fable/GPT-6/Gemini 4/Muse Spark class | 1M-class windows, high/max reasoning, XML-section prompts, native tools |
| `mid-cloud` | Sonnet/Haiku/Flash/DeepSeek/GLM/Kimi value lanes | fast, mid cost, Markdown prompts, native tools |
| `code-specialized` | Qwen3 Coder 480B, MiniMax class | diff edits, aggressive repair, always self-review |
| `local-large` | qwen3-coder:30b, qwen3.8:27b, devstral, gpt-oss:20b | compact prompts, fenced-JSON tools, budget clamped by server num_ctx |
| `local-small` | qwen2.5-coder:7b class | minimal prompts, RA-text tools, whole-file edits, verify everything |

**Profile fields** (`ra/src/harness/matrix.ts`):

- `contextWindow` / `contextBudget` — nominal vs planned-against tokens.
  The runtime further clamps local budgets by the serving host's num_ctx
  ceiling (`anubis/src/context-limits.ts`); the profile budget is the
  planning ceiling, never the marketing number.
- `pressure.low` / `pressure.critical` — fractions of the budget where a
  run switches to wrap-up mode, then checkpoints and continues. Small
  local models wrap up earlier (0.60/0.85); frontier models run longer
  (0.75/0.92).
- `promptStyle` — `xml-sections` (Anthropic), `markdown` (OpenAI/Google),
  `compact` (open-weight cloud + local large), `minimal` (local small).
- `toolCall.format` + `repair` + `maxRepairAttempts` — how the model is
  asked to call tools, and how hard RA works to rescue malformed calls
  before giving up: `strict` (clean JSON/XML/RA-text only), `lenient`
  (+ trailing commas, prose extraction), `aggressive` (+ single-quoted
  JSON, truncated-JSON closing, lowercase RA verbs). Repair machinery:
  `ra/src/harness/repair.ts`; every repair is named for telemetry.
- `editFormat` — `search-replace` (RA's `<<<<<<< OLD` blocks), `diff`
  (unified hunks with context verification), `whole-file` (small models
  mangle diffs; one file per step). Cross-format payloads are rejected —
  a diff fed to a whole-file applier is corruption, not an edit.
- `temperature`, `reasoning` — sampling + effort defaults per role lane.
- `retry.maxAttempts`, `retry.selfReview` — `none` / `on-failure` /
  `always`. Weaker models self-review always; frontier models only after
  a failure (self-review costs a full extra pass).
- `roles` — planner/builder/critic/scout fit, 0–5. MoA assignment reads
  these (P4.4): Opus/Fable critic, Sonnet builder, Haiku/Flash scout,
  DeepSeek Flash volume builder.
- `costTier`, `latencyTier` — routing hints for Provider Mosaic.
- `evalStatus` — `provisional` → `smoke-passed` → `live-eval`. A profile
  is **tuned** only at `live-eval` with a recorded result in
  `benchmarks/RESULTS.md` (P4.3). Smoke-passed means the harness
  machinery works for that profile offline; it says nothing about the
  live model's coding quality, and the docs must never blur the two.

**Resolution** (`resolveHarness`): exact profile id → longest alias
substring match on the bare model id (provider prefix stripped) →
family+tier inference (size hints: `:7b` → local-small) → generic
mid-cloud. Longest-match matters: `qwen3-coder:30b` resolves to the
local 30B profile, not the hosted 480B; `deepseek-v4-pro` beats
`deepseek-v4`. Unknown models get an inferred profile labelled as such —
usable immediately, tuned never (until profile + eval land).

## Ranking — profiles 26–50 (P4.3 slice 1, 2026-12-04)

Ranked by real usage first (OpenRouter token share, Ollama pulls), then
benchmark presence (SWE-bench / Terminal-Bench / Aider Polyglot) and
models.dev catalog presence. Sources checked live 2026-12-04:
[OpenRouter top-50 (Tidelines archive)](https://tidelines.ai/openrouter-rankings),
[BenchLeader usage](https://www.benchleader.com/usage),
[Ollama pulls ranking](https://www.logeshwaran.org/2026/11/ollama-models-list-ranked.html),
[Morph Ollama guide](https://www.morphllm.com/best-ollama-models),
[Aider Polyglot (BenchLeader)](https://www.benchleader.com/benchmarks/aider_polyglot),
[coding-LLM comparison](https://nhimg.org/coding-llms-compared).

| # | Profile | Evidence | Tier |
| --- | --- | --- | --- |
| 26 | `gpt-6-luna` | OpenRouter #6, 3.21% of tokens, 33.4T/30d at $0.10/$0.50 | mid-cloud |
| 27 | `gpt-5.6-luna` | OpenRouter #8, 1.86%, fastest top-10 riser (+1.48pp/7d) | mid-cloud |
| 28 | `nemotron-3-ultra` | OpenRouter #9, 1.78%, 16.3T/30d; NVIDIA 550B-A55B open MoE | mid-cloud |
| 29 | `minimax-m3.1-flash` | OpenRouter #10, 1.75%; Pro V2 96.6% | code-specialized |
| 30 | `glm-5.3` | OpenRouter #13, 1.38%; 1M ctx full model above the Flash lane | mid-cloud |
| 31 | `muse-spark-1.3` | OpenRouter #15, 1.25%; Spark 1.1 holds Pro #1 (61.5%) | frontier-cloud |
| 32 | `gpt-6.2-sol` | OpenRouter #21, 1.11%, +0.90pp/30d | mid-cloud |
| 33 | `mimo-v2.6-flash` | OpenRouter #23, 0.85%; Nov-2026 Ollama local arrival | mid-cloud |
| 34 | `gpt-6.1-sol` | OpenRouter #24, 0.71%; provider-positioned coding model | mid-cloud |
| 35 | `gemini-3.8-flash` | OpenRouter #25, 0.70%; 1M-class Flash scout lane | mid-cloud |
| 36 | `gpt-6.1-terra` | OpenRouter #27, 0.64%; Terra value lane | mid-cloud |
| 37 | `glm-5.4` | OpenRouter #29, 0.60%, rising | mid-cloud |
| 38 | `qwen3.8-flash` | OpenRouter #33, 0.37%; hosted sibling of local 27B | mid-cloud |
| 39 | `hy4` | OpenRouter #35 daily, #5 over 30d (38.9T) | mid-cloud |
| 40 | `mimo-v2.6-pro` | OpenRouter #39, 0.29% | mid-cloud |
| 41 | `grok-4.7` | Aider Polyglot 79.6% (Grok 4), SWE-bench Verified 71.4%; xAI frontier, 500K ctx | frontier-cloud |
| 42 | `grok-build-0.1` | xAI dedicated coding model, 256K (early access) | code-specialized |
| 43 | `codestral-2508` | Mistral dedicated code model, 256K, FIM; models.dev catalog | code-specialized |
| 44 | `deepseek-v3.2` | Top open model on Aider Polyglot (74.2%); Verified 72.6% | code-specialized |
| 45 | `copilot-fusion` | Terminal-Bench 4.1 #1 (71.2%, GitHub Copilot hosted mix) | frontier-cloud |
| 46 | `gemini-4-argon` | SWE-Bench Pro V2 99.2%; efficient frontier reasoning | frontier-cloud |
| 47 | `llama3.1-8b` | Ollama #1 by pulls (121.4M) | local-small |
| 48 | `deepseek-r1-14b` | deepseek-r1 family 95.5M pulls; R1 0528 Aider 71.4% | local-small |
| 49 | `gemma4-e4b` | gemma4 family 29.9M pulls; small-end vision+audio leader | local-small |
| 50 | `qwen3-8b` | qwen3 family 44.9M pulls; default free 8GB pick (tools+thinking) | local-small |

## Ranking — profiles 51–75 (P4.3 slice 2, 2026-12-04)

Landed by the Legion self-hosting pilot (`ra legion pilot`, P4.11):
the queued candidates below plus a ranking refresh against the
OpenRouter top-50 (Tidelines archive, as of 2026-12-03). Smoke gate
after insertion: **1641/1641 checks across 75 profiles**. All 75 are
`smoke-passed`; none is tuned until live evals land.

| # | Profile | Evidence | Tier |
| --- | --- | --- | --- |
| 51 | `ernie-5.5-flash` | OpenRouter #20, 1.13% (free preview; thin coding record) | mid-cloud |
| 52 | `nemotron-3.5-super-vl` | OpenRouter #18, 1.16%; vision-first | mid-cloud |
| 53 | `muse-ember` | OpenRouter #28, 0.62%, +0.36pp/30d | mid-cloud |
| 54 | `inkling-2-small` | OpenRouter #30, 0.47% (Thinking Machines) | mid-cloud |
| 55 | `glm-4.7-flash` | Queued candidate; local GLM lane | local-large |
| 56 | `gpt-5.4-mini` | Queued candidate; OpenAI value lane | mid-cloud |
| 57 | `kimi-k2.5` | Queued candidate; K2 line | mid-cloud |
| 58 | `llama-3.3-70b` | Queued candidate; 70B local class | local-large |
| 59 | `qwen3-32b` | Queued candidate; mid-size Qwen local | local-large |
| 60 | `phi-4` | Queued candidate; 16k window caps budget at 12k | local-small |
| 61 | `ergo-1.0` | OpenRouter #16, 1.25%, new entrant (Amazon) | mid-cloud |
| 62 | `deepseek-v4-flash-0731` | OpenRouter #22, 1.00%; dated snapshot lane | mid-cloud |
| 63 | `deepseek-v4-flash-0423` | OpenRouter #26, 0.66%; earlier snapshot | mid-cloud |
| 64 | `glm-5.2` | OpenRouter #32, 0.38%; Epoch Verified 78.7% (max) | mid-cloud |
| 65 | `deepseek-v4-pro-0813` | OpenRouter #36, 0.32%; dated Pro snapshot | mid-cloud |
| 66 | `kimi-k3` | OpenRouter #37, 0.30%; K3 base | mid-cloud |
| 67 | `mistral-small-24b` | Ollama local staple, 24B class (Qwen3.8-27B already in slice 1) | local-large |
| 68 | `gemini-3-flash-preview` | OpenRouter #41, 0.27% | mid-cloud |
| 69 | `solar-mini-4.5` | OpenRouter #42, 0.27% (Upstage) | mid-cloud |
| 70 | `gpt-6-luna-pro` | OpenRouter #43, 0.27% | mid-cloud |
| 71 | `gemini-4-hydrogen` | OpenRouter #44, 0.26% | mid-cloud |
| 72 | `gemini-3.1-flash-lite` | OpenRouter #47, 0.25%; cheapest Gemini scout | mid-cloud |
| 73 | `gemma4-31b` | OpenRouter #48, 0.23% hosted; 31B local sibling | local-large |
| 74 | `minimax-m3` | OpenRouter #49, 0.22%; base M3 | code-specialized |
| 75 | `claude-sonnet-5` | OpenRouter #45, 0.26%; prior Sonnet generation | mid-cloud |

## Ranking — profiles 76–100 (P4.3 slice 3, 2026-12-04)

Landed by the Legion pilot machinery (`bun
benchmarks/legion-pilot-slice3.ts`, recorded lanes; numbers in
`benchmarks/RESULTS.md`). Ranking refresh checked live 2026-12-04:
[Tidelines OpenRouter top-50](https://tidelines.ai/openrouter-rankings)
(as of 2026-12-03), [BenchLeader usage](https://www.benchleader.com/usage)
(data as of 4 Dec 2026), [Ollama pulls](https://www.logeshwaran.org/2026/11/ollama-models-list-ranked.html)
(library read 2026-11-27), [Aider Polyglot](https://www.benchleader.com/benchmarks/aider_polyglot)
(read 4 Dec 2026), [Terminal-Bench 4.1 AA](https://www.benchleader.com/benchmarks/aa_terminalbench_41),
[BenchLM Ollama board](https://benchlm.ai/best/ollama-models). The
OpenRouter top-50 was already fully covered by slices 1–2 except
the lanes below, so the tail is filled by evidence tier — usage,
then Ollama pulls, then benchmark presence — labelled per pick.
Smoke gate after insertion: **2197/2197 checks across 100
profiles**. All 100 are `smoke-passed`; none is tuned until live
evals land. Board proof: `docs/assets/ra-board-harness-100-2026-12-04.png`
(1280×720, harness view showing 100 profiles at 2197/2197).

| # | Profile | Evidence | Tier |
| --- | --- | --- | --- |
| 76 | `deepseek-v4.1-flash-1017` | usage: OpenRouter #1, 36.94% daily share; BenchLeader weekly 43.0%; Oct-17 checkpoint lane | mid-cloud |
| 77 | `deepseek-v4-flash` | usage: BenchLeader weekly #19 (0.99%), 30d #16 (1.3%); Aider 70.2% | mid-cloud |
| 78 | `deepseek-v4-flash-0420` | usage: BenchLeader 30d #20, 0.93% (8.62T) | mid-cloud |
| 79 | `step-5` | usage: StepFun GA 2026-11-30 (Preview was Nov OR #7, 6.27T/wk; FrontierCode-AA 25.1%) | mid-cloud |
| 80 | `gpt-6-astra` | benchmark: Terminal-Bench 4.1 AA #15, 60.1% (xhigh) | frontier-cloud |
| 81 | `llama3.2-3b` | pulls: Ollama #4 (88.5M), tools | local-small |
| 82 | `qwen2.5-32b` | pulls: Ollama #5 (47.3M) | local-large |
| 83 | `gemma3-27b` | pulls: Ollama #7 (42.2M); Aider 4.9% — vision/scout lane, weak coding bench | local-large |
| 84 | `mistral-7b` | pulls: Ollama #9 (34.3M), tools, 32k window | local-small |
| 85 | `qwen3.5-27b` | pulls: Ollama #11 (27.6M); BenchLM 41.3 | local-large |
| 86 | `gpt-5` | benchmark: Aider Polyglot #1, 88.0% | frontier-cloud |
| 87 | `o3-pro` | benchmark: Aider Polyglot #3, 84.9% | frontier-cloud |
| 88 | `gemini-2.5-pro` | benchmark: Aider Polyglot 83.1% (thinking) | frontier-cloud |
| 89 | `o4-mini` | benchmark: Aider Polyglot 72.0% | mid-cloud |
| 90 | `deepseek-r1-671b` | benchmark: Aider Polyglot 71.4% (full R1) | mid-cloud |
| 91 | `qwen3-235b-a22b` | benchmark: Aider Polyglot 59.6% | mid-cloud |
| 92 | `kimi-k2` | benchmark: Aider Polyglot 59.1% (0711) | mid-cloud |
| 93 | `gpt-oss-120b` | benchmark: Aider Polyglot 41.8% | local-large |
| 94 | `ornith-1.5-397b` | benchmark: BenchLM Ollama #1, 63.2 (hosted lane) | mid-cloud |
| 95 | `qwen3.8-flash-next` | benchmark: BenchLM 60.3 | mid-cloud |
| 96 | `inkling-2-mini` | benchmark: BenchLM 55.4; 26B-A5B local; adapter evidence below | local-large |
| 97 | `qwen4-35b-a3b` | benchmark: BenchLM 52.3 | local-large |
| 98 | `qwen3.6-27b` | benchmark: BenchLM 43.2 | local-large |
| 99 | `laguna-s-2.1` | benchmark: BenchLM 42.7; Poolside coding lab | code-specialized |
| 100 | `mistral-medium-3.5` | benchmark: BenchLM 42.3; 128B | mid-cloud |

New families this slice: `stepfun`, `ornith`, `poolside` (compact
prompts, aggressive repair — the open-weight family shape).
Excluded as non-coding lanes: D1 Ultra — the queued hold is now
resolved (lab verified: Liquid AI), but it is a decision/
classification endpoint, the same class as Jev 1.13/1.14 and Pplx
Decider; nomic-embed-text (embedding). Step 5 Preview was
delisted 2026-12-03 and is superseded by Step 5 GA. Legacy pull
lanes (gemma2, llama3) and superseded flagships (Claude Opus 4)
were held: pulls alone do not earn a profile over a current
generation. RA profiles serve coding lanes; usage alone does not
earn a harness profile.

## Eval gate

**v1 (shipped, offline):** `ra harness smoke` runs, per profile: schema
validation, budget floor, pressure-threshold firing, compaction-ratio
invariants (W3), a format-true prompt-hint check (W3), a tool-call repair
corpus (33 cases: clean/fenced/XML/RA-text + native family encodings
— GLM/Qwen `<tool_call>`, Kimi tokens, DeepSeek tool-sep, Mistral
`[TOOL_CALLS]`, Nemotron `<TOOLCALL>`, Qwen `<function=…>` — at strict;
trailing commas, prose extraction, thinking/Harmony stripping and
pythonic calls at lenient; single-quotes, JS-object drift, truncation,
lowercase verbs and unclosed thinking tags at aggressive; garbage,
thinking-only and unknown-tool attempts must be rejected at every
level), and an edit corpus
(own-format apply + reject cases + cross-format corruption guard).
A case above a profile's repair rank is an expected miss, not a failure.
Results: `benchmarks/RESULTS.md`.

**P4.3 (live):** `ra eval` per profile on `benchmarks/` tasks — local/
Ollama and free tiers first; paid-API evals prepared with the exact ask
(model, tasks, estimated cost) and parked until the director approves
spend. Constant-scaffold comparisons (profile on/off, same tasks) prove
each tuning pays (P4.10). Slice 1 (2026-12-04): matrix expanded 25 → 50,
smoke gate 1090/1090; live-eval plan + parked paid ask in
`benchmarks/RESULTS.md` (live runs blocked on Ollama reachability from
the build VM — see RESULTS for the exact unblock).

**Evidence tiers (2026-12-17, ROADMAP 518):** every score states what
it measures — `bare-model` (model alone), `harness-paired`
(model+harness as a pair; RA's own profile-vs-generic bench legs), or
`adapter` (weights/LoRA trained inside a specific harness). Adapter
numbers belong to adapter+harness: they are never cited as bare-model
scores, do not transfer to a different harness, and the selector gate
refuses adapter-tier records as tuned/selection evidence by name.
Adapter rows live on the profile (`adapterEvidence`, rendered by
`ra harness show`) and must name adapter id + training harness +
date + claim with source label; incomplete rows fail schema
validation (smoke gate).

| profile | tier | adapter | training harness | date | claim |
|---|---|---|---|---|---|
| `inkling-2-mini` | adapter | `inkling-2-mini-codex-adapted` | codex | 2026-12-03 | LoRA trained inside Codex: +8 pass@3 Pro hard, −33% tokens [maker card] — harness-paired, not bare-model |

## CLI

```bash
ra harness list [--json]              # all profiles
ra harness show <model> [--json]      # one profile (resolves model ids)
ra harness resolve <model> [--json]   # model id → profile it will run under
ra harness smoke [--json]             # offline eval gate (exit 1 on failure)
ra harness gate <profile> [--suite tb|pro] [--tolerance N] [--dry-run] [--json]
ra harness iterate <profile> [--from <runId>] [--json]
ra harness apply-proposal <id> [--allow-synthetic]
ra harness revert-proposal <id>
ra harness deltas [--json]            # profile-vs-generic bench deltas
```

## Refresh cadence + iteration loop (P5.2)

The matrix is refreshed on the **meta-watch cadence**: whenever the
daily meta-watch (`workflows/meta-watch.ts`) reports ranking
movement at or above threshold, or monthly, whichever comes first.
An above-threshold run emits two candidate lists in its drafted
META_LOG entry: matrix-refresh candidates (new/changed models →
`workflows/matrix-refresh.ts`) and profile-iterate candidates
(movers with a dedicated profile → `ra harness iterate <id>`).
Every refresh re-runs the smoke gate and records the evidence tier
per pick in the ranking tables above; the last refresh date is the
newest dated META_LOG entry with candidates.

The iteration loop turns bench evidence into profile edits without
reviewer memory in the loop:

1. `ra harness gate <profile>` judges the latest **live** bench
   summary against its previous live summary (same suite, scaffold
   version, and runs-per-task — anything else is a named refusal,
   exit 3; recorded-lane summaries never gate). A pass@1 drop
   beyond tolerance (`--tolerance`, else `harness.gate_tolerance`
   in ra.json, else 0) fails with exit 1 and names the tasks that
   flipped pass→fail; >20% median-token growth at equal pass@1 is
   a warning. Verdicts persist to `benchmarks/gate-state.json`
   (the Board's Gate column reads it); `--dry-run` judges only.
2. `ra harness iterate <profile> --from <runId>` classifies the
   summary's failed rows (tool-call-malformed, edit-format-reject,
   context-overflow, timeout, wrong-answer) and drafts a
   field-level edit proposal under `benchmarks/proposals/` —
   repair ladder, edit format, budget/pressure, retry/reasoning,
   temperature/self-review — with the exact bench + gate commands
   that validate it. Proposals never auto-apply and never change
   `evalStatus` (only live bench tunes).
3. `ra harness apply-proposal <id>` smoke-gates the candidate
   inside the full matrix, refuses stale proposals (profile
   changed since drafting) and synthetic-sourced ones (without
   `--allow-synthetic`, for scratch matrices), rewrites the
   profile's `profile(...)` call, and appends provenance to the
   Profile changelog below. `ra harness revert-proposal <id>`
   restores the prior call byte-identical.
4. `ra harness deltas` renders profile-vs-generic pass@1/token/
   time deltas from the latest paired summaries; a profile at ≤0
   on both suites is flagged REWORK.
5. `workflows/profile-iterate.ts` runs steps 1–2 as one saved
   workflow (summary-read → scout → builder proposal → gate-dry →
   smoke gate → report) and applies nothing.

## Roadmap

- P4.3: live evals + matrix expansion 25 → 100. Slice 1 done 2026-12-04
  (25 → 50). Slice 2 done 2026-12-04 (50 → 75, landed by the Legion
  pilot; smoke 1641/1641). Slice 3 done 2026-12-04 (75 → 100, Legion
  recorded run; smoke 2197/2197) — the top-100 matrix is complete.
  Live-eval plan in RESULTS.md; runs wait on the feverdream endpoint
  token (director-provided live wave), then profiles move
  smoke-passed → tuned.
- P4.4: runner/router/MoA consume profiles automatically (budget,
  repair, edit format, retry/self-review, role fit; fallback chains
  carry the fallback model's profile).
