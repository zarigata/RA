# Providers — lanes and routing policy

Director order, 2026-12-04. This file is the provider/lane contract;
ROADMAP P5.1 implements it once the gateway token lands.

## Gateway

RA's AI endpoint is the feverdream gateway:
`https://ia.feverdream.cloud/v1` (OpenAI-compatible). The bearer
token lives in the Secure Vault (`custom.feverdream`) and reaches RA
only via `{env:VAR}` config templating — never in files or chat.
Until a working token is entered, RA runs on fake providers and
recorded lanes, labelled as such.

**Cloudflare wiring requirement (captain-verified 2026-12-04):**
the gateway sits behind Cloudflare, which answers bare library
user-agents with 403/1010 before the request reaches the gateway.
Every RA provider HTTP call therefore sends the browser-like
`RA_USER_AGENT` (`anubis/src/provider-error.ts`): the OpenAI-compat
client (list/chat/stream), the Anthropic client, `pingCloud`, and
`ra provider probe` — pinned by `ra/tests/provider-probe.test.ts`
(the fake gateway records the UA) and
`anubis/tests/provider-error.test.ts`. A 403/1010 on token day
means this header regressed, not that the token is wrong. Token
state at P6 scoping: vault connection live, stored value rejected
by the gateway (401 with credential attached); reconnect issued by
the captain — no live wave fires until the captain's re-probe of
`/v1/models` succeeds. The connector helper
(`~/workspace/custom-connectors/custom.feverdream/bin/feverdream.py`,
models/chat/usage) is the captain-side probe path.

## Lanes

| Lane | Models | Used for |
|---|---|---|
| **leverage** | Opus 5 only | architecture, hard debugging, final synthesis, bench frontier cells — never volume |
| **volume** | free gateway models (incl. Ollama Cloud) | scans, summaries, routine fixes, critics, drafting |
| **local** | LAN/local runtimes (Ollama LAN, LM Studio, llama.cpp) | volume overflow + near-cap degradation target |

LAN Ollama was probed unreachable from the build VM (localhost and
the tailnet box), so free gateway models carry volume until
`OLLAMA_LAN_URL` is set — that env var remains the local unblock.

Lane attribution is mechanical (`ra/src/lanes.ts`): Opus-5-family
model ids (plus `RA_LEVERAGE_MODELS` overrides) are leverage;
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
and writes `benchmarks/feverdream-model-map.json`. Failures are
named with contract exits: 3 unconfigured, 4 token missing /
401 / unreachable. Today's expected state is the exit-4
missing-token failure, pinned by `ra/tests/provider-probe.test.ts`
against the in-process fake gateway (`ra/tests/fake-gateway.ts`).

## Status

- P5.6 (landed): typed errors with pacing hints, per-lane MoA
  accounting, Board lane column.
- P5.1-prep (landed 2026-12-04): usage ledger, usage-aware router
  (Legion spawn routing + bench wave pacing), provider probe,
  Board Band lane strip — all pinned offline against the fake
  gateway (`ra/tests/usage-lanes.test.ts`,
  `ra/tests/router-lanes.test.ts`, `ra/tests/provider-probe.test.ts`).
- P5.1 execution (gated on token): fire sequence in ROADMAP P5.1 —
  probe → map review → paced bench cells → tuned transitions →
  Legion live re-run → Ponytail A/B → hook-reaction proof. The
  parked ≤$50 paid frontier ask is superseded for models the
  gateway serves.
