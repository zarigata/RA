# Providers — lanes and routing policy

Director order, 2026-12-04. This file is the provider/lane contract;
ROADMAP P5.1 implements it once the gateway token lands.

## Gateway

RA's AI endpoint is the feverdream gateway:
`https://ia.feverdream.cloud/v1` (OpenAI-compatible). The bearer
token lives in the Secure Vault (`custom.feverdream`) and reaches RA
only via `{env:VAR}` config templating — never in files or chat.
Until the token is entered, RA runs on fake providers and recorded
lanes, labelled as such.

## Lanes

| Lane | Models | Used for |
|---|---|---|
| **leverage** | Opus 5 only | architecture, hard debugging, final synthesis, bench frontier cells — never volume |
| **volume** | free gateway models + Ollama | scans, summaries, routine fixes, critics, drafting |

LAN Ollama was probed unreachable from the build VM (localhost and
the tailnet box), so free gateway models carry volume until
`OLLAMA_LAN_URL` is set — that env var remains the local unblock.

Lane attribution is mechanical (`ra/src/lanes.ts`): Opus-5-family
model ids (plus `RA_LEVERAGE_MODELS` overrides) are leverage;
everything else is volume. Every MoA card, usage total, and Board
row carries its lane from P5.6 on, so pacing needs no
re-instrumentation later.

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

## Status

- P5.6 (landed): typed errors with pacing hints, per-lane MoA
  accounting, Board lane column.
- P5.1 (gated on token): wire `provider/feverdream`, probe
  `/v1/models`, map served models to matrix profiles, implement
  the usage-aware router (window tracking, pacing, degradation),
  run the live eval wave. The parked ≤$50 paid frontier ask is
  superseded for models the gateway serves.
