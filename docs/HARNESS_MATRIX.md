# RA — Harness Matrix (P4.2)

> The harness is where scores move. Terminal-Bench scores harness+model
> pairs; the same model swings 10+ points by agent loop, and Epoch's
> constant-scaffold board understates models tuned for a different loop.
> RA's answer: a tuned harness profile per top model, resolved
> automatically, eval-gated before it counts as tuned.
> Evidence: [META_LOG.md](META_LOG.md) 2026-12-04.

## Design

**Tiers** (maintainability: 100 profiles stay manageable as tier defaults +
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

## Eval gate

**v1 (shipped, offline):** `ra harness smoke` runs, per profile: schema
validation, budget floor, pressure-threshold firing, a tool-call repair
corpus (13 cases: clean/fenced/XML/RA-text at strict; trailing commas
and prose extraction at lenient; single-quotes/truncation/lowercase at
aggressive; garbage must be rejected at every level), and an edit corpus
(own-format apply + reject cases + cross-format corruption guard).
A case above a profile's repair rank is an expected miss, not a failure.
Results: `benchmarks/RESULTS.md`.

**P4.3 (live):** `ra eval` per profile on `benchmarks/` tasks — local/
Ollama and free tiers first; paid-API evals prepared with the exact ask
(model, tasks, estimated cost) and parked until the director approves
spend. Constant-scaffold comparisons (profile on/off, same tasks) prove
each tuning pays (P4.10).

## CLI

```bash
ra harness list [--json]              # all profiles
ra harness show <model> [--json]      # one profile (resolves model ids)
ra harness resolve <model> [--json]   # model id → profile it will run under
ra harness smoke [--json]             # offline eval gate (exit 1 on failure)
```

## Roadmap

- P4.3: live evals + matrix expansion 25 → 100 (ranked by OpenRouter
  usage, models.dev, Ollama pulls, benchmark presence; next candidates:
  llama3.1:8b, deepseek-r1:14b, gemma4 family, gpt-5.4-mini, grok-class,
  codestral, nemotron-3.5).
- P4.4: runner/router/MoA consume profiles automatically (budget,
  repair, edit format, retry/self-review, role fit; fallback chains
  carry the fallback model's profile).
