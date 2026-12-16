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

1. **Tool-set size** (mini-swe 1 / pi 4 vs RA 11): new `tool-set`
   variable (`generic|minimal` preset) landed with this audit.
   A bash-only preset is a further candidate — not yet a kind,
   because RA's recorded lane has no bash-only scaffold semantics.
2. **Compaction threshold** (mini-swe none vs RA 0.55; opencode
   prune+compact): new `compaction` variable (threshold fraction)
   landed with this audit. "No compaction" and "prune-then-compact"
   are policy kinds, not fractions — queued, needs a policy knob.
3. **Preamble size** (0.8k / 7.0k / 16.6k vs RA tool-hint section):
   existing `prompt` variable; bare-vs-generic already isolates
   generic overhead. Full-prompt preamble measurement is the
   P10.3 residual (role/project sections not yet stamped).
4. **Edit protocol / tool dialect**: existing `edit-protocol` and
   `tool-dialect` variables; Lens per-entry edit formats unread,
   so no target values are claimed yet.
5. **Reasoning-in-history** (claude-code fragment): no RA knob
   records this; queued as a settings-record field first
   (measure, then ablate), not implemented here.
6. **Loop bound**: board runs uncapped steps (brief); RA bench
   bound is 24. Queued as a candidate variable (`max-steps`),
   not landed — changing the bound interacts with budget gates
   and needs its own slice.

## Residuals

- Full Lens per-entry read (all five, prompts/tools/compaction/
  permissions with source links) — blocked on JS-only Space
  offline; retry with live browser or Lens export.
- grok-build prompt/tools/compaction entirely unverified.
- arXiv preamble/compaction fragments are that study's pinned
  versions, not the board's current versions — directional only.
- Bash-only preset, compaction policy kinds, reasoning-in-history
  knob, max-steps variable: queued above, none claimed done.
