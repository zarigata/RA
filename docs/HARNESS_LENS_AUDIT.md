# Harness Lens audit (P11.3) — partial, honestly bounded

Director order 2026-12-16: read the HF Harness Leaderboard's
companion **Harness Lens** entries for the top pack (mini-swe,
opencode, claude-code, pi, grok-build) — prompts / tools /
compaction vs RA generic — and queue each delta as a P10.4
one-variable ablation candidate. Never copy wholesale; language
and measurements only. External numbers are **theirs**, never RA
results. No paid/live runs were made for this audit.

## Access result (2026-12-16)

- The leaderboard README (crawled 2026-12-16) confirms Lens is
  "a dictionary of coding-agent harnesses that includes every one
  here except fx, with every claim linked to its source",
  covering system prompt, tools, edit format, compaction,
  permissions: <https://huggingface.co/spaces/harness-hub/harness-lens>
- The Lens Space itself is a JS app; text fetch returned only its
  name. **Per-entry Lens detail was not readable offline**, so
  this audit does not claim to have read the entries. What follows
  is only what could be verified from public sources on
  2026-12-16, each labelled with its source. P11.3 stays open for
  the full per-entry read (needs a live browser session or a
  Lens data export).

## Verified fragments vs RA generic

RA generic control (measured in-repo, `ra/src/harness/arms.ts` +
generic profile): 11 typed verbs
(write/edit/multiedit/read/outline/diagnose/glob/grep/bash/test/done),
24-step bench bound, search-replace edits, native tool calls with
lenient repair (max 2), compaction auto-threshold at 0.55 of a
160k budget (verbatim tail 6, reinject 5 files), tool-output
head/tail 10,000 chars, temperature 0.2, self-review on-failure,
max 3 attempts. The bare arm keeps tools+budget with one
instruction; the minimal arm is read/grep/edit/bash/test/done.

| Harness | Verified fragment (source) | Delta vs RA generic |
|---|---|---|
| mini-swe-agent | Single bash tool, no context management; preamble ≈0.8k tokens (arXiv "What Does a Harness Buy?", pinned versions differ from board) | Tool set 1 vs 11; no compaction vs auto-threshold; tiny preamble |
| pi | Lens-described "minimal, extension-first… four default tools" (HF dataset quoting Lens, 2026-12-15) | Tool set 4 vs 11; extension-first vs built-in verbs |
| claude-code | Typed file tools, long system prompt, automatic compaction; preamble ≈16.6k tokens; keeps model reasoning in history (arXiv, as above) | Preamble far larger; reasoning-in-history (RA: not recorded as a knob) |
| opencode | Typed tools, long prompt, automatic compaction; preamble ≈7.0k tokens; prune + auto-compaction in that study's config (arXiv, as above) | Preamble larger; prune-then-compact vs threshold-only |
| grok-build | Board numbers only (brief: GLM-high 0.660); one settings bug fragment (sends opened images to text-only models). Prompt/tools/compaction **unverified** | Unknown — do not guess |

Board context (theirs, from the 2026-12-16 brief): all-models
mini-swe 0.525 / opencode 0.524 top with overlapping CIs; Qwen4
high claude-code 0.619, pi 0.536 at $0.019 (efficiency bar).
Top-pack differences are small vs noise — which is exactly why
deltas below are ablation candidates, not adoptions.

## Deltas queued as P10.4 one-variable ablations

Recorded/mocked only; no live run without director budget.
`ra harness ablate --arm generic --variable <kind> --value <v>`
plans each and proves pinning from resolved-config diffs.

1. **Tool-set size** (mini-swe 1 / pi 4 vs RA 11): `tool-set`
   variable (`generic|minimal|bash-only` presets). Bash-only
   (`bash` + `done` completion verb) landed 2026-12-16 as an
   ablation preset; no live scaffold runs bash-only yet.
2. **Compaction threshold/policy** (mini-swe none vs RA 0.55;
   opencode prune+compact): `compaction` variable (threshold
   fraction) plus `compaction-policy` kinds
   (`auto-threshold|none|prune`) landed 2026-12-16 as a
   settings-record/ablation scaffolding knob. The live compaction
   loop does not yet enforce none/prune — residual, not claimed.
3. **Preamble size** (0.8k / 7.0k / 16.6k vs RA tool-hint section):
   existing `prompt` variable; bare-vs-generic already isolates
   generic overhead. Full-prompt preamble measurement is the
   P10.3 residual (role/project sections not yet stamped).
4. **Edit protocol / tool dialect**: existing `edit-protocol` and
   `tool-dialect` variables; Lens per-entry edit formats unread,
   so no target values are claimed yet.
5. **Reasoning-in-history** (claude-code fragment): landed
   2026-12-16 as settings-record field
   (`settings.reasoningInHistory`, default `not-recorded` — RA's
   actual mode is not assumed) plus `reasoning-in-history`
   ablation variable (`keep|strip`). Live-loop enforcement is a
   residual.
6. **Loop bound**: board runs uncapped steps (brief); RA bench
   bound is 24. `max-steps` variable (integer 1..256) landed
   2026-12-16; uncapped is deliberately not represented — budget
   gates own that call.

## Re-attempt 2026-12-18 (loop iteration) — still no per-entry read

Sources tried this iteration, public text only: the Lens Space
page (README text only — views listed, no entry bodies), the
leaderboard raw README (crawled 2026-12-18; confirms Lens covers
every board harness except fx, claims source-linked; board
settings live in its `docs/harness-settings.md`, not fetched as
an entry), and web search for per-entry files (no indexed entry
bodies returned). **Per-entry Lens detail remains unread**; the
fragments below are secondary public sources, labelled as such,
language/measurements only — nothing copied wholesale, no live
or paid runs.

New verified fragments vs the 2026-12-16 table:

- **grok-build** (was entirely unverified): a secondary source-code
  read (Substack deep-dive, crawled 2026-12-18) reports no
  default turn budget, auto-compaction at 85% of window with the
  summary prepared in the background, a stationarity guard
  (identical consecutive steps hashed order-insensitively; nudge
  at 8, stop at 12; reads/planning at 4/8; succeeding-but-
  changeless calls stop at 4), and six permission modes. Board
  pin per a secondary summary: Grok Build 1.0.77. Prompt text
  and exact tool list still **unverified** — do not guess.
- **pi**: four default tools are read/write/edit/bash; no
  permission prompts, sandbox, subagents or plan mode by design
  (Lens-author summary + profile essay, secondary). Auto-
  compaction on by default and reasoning is kept in history
  (`reasoning_content` resent) per the HF harness-adapters
  correction reported 2026-12-01-ish (InfoQ summary) — this
  resolves pi's reasoning-in-history as `keep`, directional.
- **opencode**: 17 tools, model-aware edit surface (apply_patch
  for GPT-family, search/replace otherwise), system prompt
  selected by model-id substring (secondary source audit
  summary). Compaction reports **conflict**: the arXiv fragment
  said prune+auto-compaction in that study's config; HF adapter
  reporting says OpenCode does not auto-compact by default.
  Recorded as a conflict, not resolved — config-dependent.
- **mini-swe-agent**: ~100-line core loop, single bash tool,
  history never compacted, step+cost caps (secondary audit
  summary; consistent with the arXiv fragment).
- **claude-code**: no new fragment this iteration beyond the
  2026-12-16 table.

Deltas queued from this re-attempt:

7. **Stationarity guard** (grok-build): RA's stall triggers all
   reset on mutation, so an identical succeeding write loop was
   invisible until the step bound. Landed 2026-12-18 as the
   `stationarity` stall trigger (8 consecutive identical tool
   signatures, PROVISIONAL bound matching the reported nudge
   point; intervention resets the streak). Ablation variable +
   resolved-config field + bench seam landed same day (below).
8. **Model-aware edit protocol / prompt selection** (opencode):
   candidate `edit-protocol` target values now exist
   (apply-patch vs search-replace by model family); RA profiles
   already pin edit format per profile, so this is a profile-
   authoring delta, not a new kind. No change claimed.
9. **Compaction threshold value** (grok-build 0.85 vs RA 0.55):
   existing `compaction` variable can plan 0.85; recorded/mocked
   only until director budgets a live arm.


## Residuals

- Full Lens per-entry read (all five, prompts/tools/compaction/
  permissions with source links) — blocked on JS-only Space
  offline; retry with live browser or Lens export.
- grok-build prompt text + exact tool list unverified
  (compaction/stationarity/permissions secondary-sourced above).
- arXiv preamble/compaction fragments are that study's pinned
  versions, not the board's current versions — directional only.
- Stationarity ablation variable landed 2026-12-18: integer
  2..256 or `off`, moves `settings.stationarity` (+ derived
  `disabledFeatures` when off), bench scaffold policy, live
  enforcement via `runTaskAgent stationarity` (opt-in arms a
  local watchdog nudge when intelligence is unconfigured;
  configured runs use the existing intervention path).
- Live ablation runs of any kind above need director budget;
  planning/recorded lanes only.
