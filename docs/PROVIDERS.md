# Providers — lanes and routing policy

Director order, 2026-12-04. This file is the provider/lane contract.
**Gateway LIVE since 2026-12-05 ~16:30 -03** (captain-verified);
P6.1 live-fire fix landed the same day.

## Gateway

RA's AI endpoint is the feverdream gateway:
`https://ia.feverdream.cloud/v1` (OpenAI-compatible). The bearer
token lives in the Secure Vault (`custom.feverdream`) and reaches RA
only via `{env:VAR}` config templating — never in files or chat.

**Cloudflare wiring requirement (captain-verified 2026-12-04):**
the gateway sits behind Cloudflare, which answers bare library
user-agents with 403/1010 before the request reaches the gateway.
Every RA provider HTTP call therefore sends the browser-like
`RA_USER_AGENT` (`anubis/src/provider-error.ts`): the OpenAI-compat
client (list/chat/stream), the Anthropic client, `pingCloud`, and
`ra provider probe` — pinned by `ra/tests/provider-probe.test.ts`
(the fake gateway records the UA) and
`anubis/tests/provider-error.test.ts`. A 403/1010 means this header
regressed, not that the token is wrong.

**Client-fingerprint lesson (captain-verified 2026-12-05):** the
long 401 saga was a client issue, not token values — Python urllib
requests to `ia.feverdream.cloud` get 401 (Cloudflare
strips/blocks the Authorization header for that client
fingerprint), while curl and Bun fetch succeed (HTTP 200) with the
same token. RA is Bun, so live calls work; the Python connector
helper (`feverdream.py`) 401s are this fingerprint effect. Probe
the gateway with curl/Bun/`ra provider probe`, never urllib.

**Wire-model contract (P6.1):** the gateway serves ALIAS ids
(e.g. `glm-coding-plan-flash`) and echoes the CANONICAL name
(`glm-5.3-flash`) in response `model` fields. RA sends the served
id verbatim on every request (`ChatResult.model` = requested id;
the echo rides `reportedModel`, accounting/display only) —
feeding the echo back as the next request's model 400s with
"Unknown model". Explicit `provider/model` selections never
substitute via probe fallbacks, gateway primaries fall back only
within the same provider, and bench live pins the model (no
mid-cell swap; provider failures fail the cell, not the wave).
Pinned by `ra/tests/bench-livefire.test.ts`.

## Served models (captain-verified 2026-12-05)

| Served id | Profile | Lane | Identity |
|---|---|---|---|
| `glm-coding-plan-flash` | glm-5.3-flash | volume | alias |
| `glm-coding-plan` | glm-5.3 | volume | alias |
| `codder-claude-opus-5-5` | claude-opus-5.5 | leverage | gateway-claimed (owned_by codder, 156k ctx) — suspected, assumed |
| `codder-claude-sonnet-5-5` | claude-sonnet-5.5 | leverage | gateway-claimed (owned_by codder, 156k ctx) — suspected, assumed |
| `qwen4`, `tsdata-qwen4`, `tsdata-qwen4-uncensored` | qwen4-35b-a3b | volume | inferred |
| `qwen38-super`, `tsdata-qwen3.8-27b-uncensored` | qwen3.8-27b | volume | inferred |
| `tsdata-bonsai-code-27b` | bonsai-code-27b | volume | inferred profile (no public ranking evidence) |
| `bonsai`, `inkling`, `loop9b` | generic (inferred) | volume | family label only |
| `tsdata-inkling-2-mini` | inkling-2-mini | volume | alias |
| `nemotron-bolt` | nemotron-3-ultra | volume | inferred |
| `qwen-local`, `qwen-agent`, `qwen-fast`, `qwen-deep` | qwen family (inferred) | volume | family label only |
| `tsdata-qwen3.8` | — | — | **UNAVAILABLE: broken route** (gateway: model 'qwen3.8' does not exist); use `qwen38-super` |

Local amdserver/tsdata models can be slow/cold (timeouts, one
concurrency-limit 429 seen): bench live allows a 10-minute chat
leash (`RA_CHAT_TIMEOUT_MS`), typed 429s retry with backoff, and
lane pacing gates waves. The mapping lives in code:
`SERVED_MODEL_FOR_PROFILE` (`ra/src/bench/run.ts`), matrix aliases
(`ra/src/harness/matrix.ts`), provider models + `identity.assume`
(`anubis/ra.json`); `ra provider probe feverdream` regenerates
`benchmarks/feverdream-model-map.json` from the live list.

## Lanes

| Lane | Models | Used for |
|---|---|---|
| **leverage** | Opus 5 family + feverdream codder-claude-* (gateway-claimed Opus/Sonnet 5.5) | architecture, hard debugging, final synthesis, bench frontier cells — never volume |
| **volume** | free gateway models (GLM coding-plan pair, Qwen, Bonsai-Code, incl. Ollama Cloud) | scans, summaries, routine fixes, critics, drafting |
| **local** | LAN/local runtimes (Ollama LAN, LM Studio, llama.cpp) | volume overflow + near-cap degradation target |

LAN Ollama was probed unreachable from the build VM (localhost and
the tailnet box), so free gateway models carry volume until
`OLLAMA_LAN_URL` is set — that env var remains the local unblock.

Lane attribution is mechanical (`ra/src/lanes.ts`): Opus-5-family
and codder-claude model ids (plus `RA_LEVERAGE_MODELS` overrides) are leverage;
local-runtime prefixes (`ollama-lan`, `ollama`, `lmstudio`,
`llamacpp`, plus `RA_LOCAL_MODELS`) are local; everything else is
volume. Every MoA card, usage total, and Board row carries its
lane from P5.6 on, so pacing needs no re-instrumentation later.

## Usage-aware routing (the director's condition)

- Per-lane usage is tracked against its window; the Board Band
  shows per-lane usage and time-to-reset.
- Big waves are paced after resets; budgets are enforced **before
  spawn** (Legion reserve-before-spawn already does this).
- Near a cap, work degrades gracefully to free/local lanes.
- A run that would blow a window **waits or downgrades — it never
  fails mid-flight**.
- Typed `ProviderError`s carry the pacing inputs: `rate-limit`
  kind, `retryAfterMs`, and `resetAt` parsed from `retry-after` /
  `x-ratelimit-reset` headers (P5.6). Retries never fire sooner
  than the provider's retry-after.

## Usage windows and the router (P5.1-prep, landed 2026-12-04)

The router's memory is `~/.ra/usage-lanes.json` (`ra/src/usage-lanes.ts`):
per lane (leverage / volume / local) it records windowed tokens
(measured from provider usage when reported, chars/4 estimates
labelled otherwise — the P5.6 accounting) and request counts.
Every provider call records into its lane; a typed rate-limit
`ProviderError` folds its reset hint in at the same seams.

**Windows and caps.** Defaults are PROVISIONAL (leverage 5h /
2M tok / 400 req; volume 1h / 5M / 2000; local 1h uncapped) and
configurable per lane in ra.json `lanes` (`window_ms`, `token_cap`,
`request_cap`, `degrade_at`, `queue_reset_threshold_ms`, plus
`confirmed: true` once the numbers are real). Gateway evidence
overrides both: `x-ratelimit-limit-tokens` /
`x-ratelimit-limit-requests` headers replace the caps
(`capSource: gateway`, provisional cleared), and `retry-after` /
`x-ratelimit-reset` set the reset time — a 429 marks the lane
exhausted until that reset whatever local arithmetic says. A stale
reset already in the past loses to a fresh `retry-after`. Window
rollover aligns to the effective reset, then steps whole windows.
`ra usage [--lane x] [--json]` shows used/cap/remaining/reset-in;
the Board Band renders the same states as usage bars.

**Work classes** (`ra/src/lanes.ts`, director policy in comments):
leverage-class = planner / synthesis / architect roles + frontier
bench cells; everything else is volume-class. Routing
(`ra/src/router-lanes.ts`, consulted before spawn):

| class × lane state | decision |
|---|---|
| leverage × fits | route to leverage |
| leverage × capped / estimate > remaining | queue until reset (never downgrades) |
| leverage × no leverage candidate | deny by name |
| volume × calm | first volume candidate (leverage skipped) |
| volume × any eligible lane ≥ 80% | degrade to the freest lane (volume → local) |
| volume × volume capped, local fits | route local |
| volume × all capped | queue to the earliest reset |
| volume × only leverage candidates | deny — volume never spends the leverage lane |
| estimate > every cap (none uncapped) | deny — split the work |

Queued Legion spawns wait (injected sleep) and re-route once; a
still-queued spawn is denied by name with the reset time. Bench
waves pace upfront (`paceWave` over `ra bench plan` cell
estimates): start, wait inline when the reset is ≤ 15 min out,
else refuse with the exact reset (exit 5) — a wave never starts
only to die mid-flight on a window cap. `--no-pace` opts out;
recorded runs never pace.

## Provider probe (token-day seam)

`ra provider probe feverdream [--json] [--no-write]`
(`ra/src/provider-probe.ts`): resolves the ra.json provider block
(`apiKey: "{env:FEVERDREAM_TOKEN}"` — the value is read from the
environment at call time and never printed or written), GETs
`/models`, maps each served id to a matrix profile via the P4.4
resolver (exact / alias / inferred), prints the lane map
(leverage first), folds gateway limit headers into the ledger,
and writes `benchmarks/feverdream-model-map.json`. Identity
labels ride along: `identity.assume` declarations resolve the
real model's profile (labelled `assumed`), and suspicion
heuristics (owned_by contradiction, Claude window mismatch,
unverifiable foreign provider) label `suspected: … (inferred)` —
inference never overrides. Failures are named with contract
exits: 3 unconfigured, 4 token missing / 401 / unreachable.

## Compatibility matrix (P7 M5, §10)

What each adapter actually supports, from the adapter code
(`ra/src/provider-compat.ts`; `ra intelligence providers` prints
the same matrix; tests pin the load-bearing facts against the
source). Unsupported is marked UNSUPPORTED — never claimed. No
adapter wires a native structured-output mode today; structured
replies (mentor contract, tribunal model review) are parsed and
validated from text by RA. New provider adapters are queued
(P7 wave 2+); existing adapters are normalized through the shared
ChatResult/ChatUsage contract + typed ProviderError.

| Adapter | Providers | streaming | tool-calls | structured-output | cancellation | usage-reporting |
|---|---|---|---|---|---|---|
| ollama-native | Ollama (local/LAN, /api/chat NDJSON) | supported | partial | UNSUPPORTED | partial | supported |
| openai-compatible | Ollama Cloud, LM Studio, llama.cpp server, vLLM, OpenAI-compatible gateways (feverdream), OpenRouter-style endpoints | supported | supported | UNSUPPORTED | partial | partial |
| anthropic-native | Anthropic (/v1/messages) | supported | UNSUPPORTED | UNSUPPORTED | partial | supported |

**ollama-native**

- streaming: supported — anubis/src/ollama.ts nativeChatStream NDJSON path + parseNativeChatLine
- tool-calls: partial — streaming collects message.tool_calls (parseNativeChatLine → collectToolCalls); non-streaming nativeChat returns content only
- structured-output: UNSUPPORTED — no format/json-mode field is sent (nativeChat body: model/messages/stream/options); RA parses JSON from text itself
- cancellation: partial — nativeChatStream honours opts.signal; non-streaming nativeChat is timeout-abort only
- usage-reporting: supported — prompt_eval_count/eval_count mapped to ChatUsage (nativeChat + stream done frame)

**openai-compatible**

- streaming: supported — anubis/src/ollama.ts openai SSE stream + parseOpenAIStreamLine
- tool-calls: supported — chat() and the SSE stream collect message/delta tool_calls (collectToolCalls)
- structured-output: UNSUPPORTED — no response_format is sent (chat body: model/messages/max_tokens/temperature); RA parses JSON from text itself
- cancellation: partial — SSE stream honours opts.signal; non-streaming chat() is timeout-abort only
- usage-reporting: partial — usage parsed when the provider sends it (data.usage); absent usage stays null and RA estimates chars/4, labelled estimated

**anthropic-native**

- streaming: supported — anubis/src/anthropic.ts nativeChatStream SSE over /v1/messages
- tool-calls: UNSUPPORTED — native Anthropic tool_use blocks are not mapped (anthropic.ts ponytail note) — RA's text tool loop carries tools instead
- structured-output: UNSUPPORTED — no output-format/tool-schema structured mode is sent; RA parses JSON from text itself
- cancellation: partial — nativeChatStream honours opts.signal; non-streaming chat() is timeout-abort only
- usage-reporting: supported — input_tokens/output_tokens mapped to ChatUsage (response + stream usage frames)

**Health + hardware (P7 M5):** every `ra provider probe` outcome
persists to `~/.ra/provider-health.jsonl` with a timestamp
(`ra/src/provider-health.ts`); `ra intelligence providers` and
the Board Intelligence section show latest health per provider
with staleness labelled (>24 h = STALE). Hardware facts come from
the OS (`ra/src/hardware.ts`): RAM/CPU always, VRAM only via
`nvidia-smi` when present (otherwise "unknown", never fabricated).
`ra intelligence hardware --params 27 --quant 4 --context 8192`
prints a labelled fit estimate (weights + KV cache + overhead vs
VRAM/RAM, KV assumption stated).

## Status

- P5.6 (landed): typed errors with pacing hints, per-lane MoA
  accounting, Board lane column.
- P5.1-prep (landed 2026-12-04): usage ledger, usage-aware router
  (Legion spawn routing + bench wave pacing), provider probe,
  Board Band lane strip — all pinned offline against the fake
  gateway (`ra/tests/usage-lanes.test.ts`,
  `ra/tests/router-lanes.test.ts`, `ra/tests/provider-probe.test.ts`).
- P6.1 live-fire fix (landed 2026-12-05): gateway LIVE; wire-model
  pinning, explicit-selection passthrough, provider-aware
  fallbacks, bench model pinning + cell-failure isolation,
  served-id mapping (109 profiles), coder-first wave on served
  ids + leverage frontier cell. Proof: `ra/tests/bench-livefire.test.ts`
  (canonical-echo fake gateway). Captain fires the live cells:
  `ra bench plan --coder` prints the exact commands.
- P5.1 execution (gate cleared): fire sequence in ROADMAP P5.1 —
  probe → map review → paced bench cells → tuned transitions →
  Legion live re-run → Ponytail A/B → hook-reaction proof. The
  parked ≤$50 paid frontier ask is superseded for models the
  gateway serves.
