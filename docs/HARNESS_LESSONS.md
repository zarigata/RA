# Harness Lessons — what the meta taught RA, and where it lives in the code

> "Meta" here means the meta game — the overall top achievement, what is
> best — not the company Meta. (Director clarification, 2026-12-05.)

Source study: "Warp Beat Claude Code by 6 Points on Claude's Own Model"
(The Hype Kevin, 3 Dec 2026, [youtube.com/watch?v=LknSK2tOdws](https://www.youtube.com/watch?v=LknSK2tOdws)),
cross-checked against [Anthropic's April 23 postmortem](https://www.anthropic.com/engineering/april-23-postmortem),
[NoLiMa (arXiv:2502.05167)](https://arxiv.org/abs/2502.05167), IBM's
VAKRA/CUGA harness work, and Artificial Analysis harness comparisons.
Full study record: META_LOG 2026-12-05 video-study entry. Build queue: ROADMAP P6.4 video-lessons wave — **built 2026-12-05**
(video-lessons crew; ra 1312/0, anubis 385/5/0).

| # | Lesson (evidence) | RA mechanism | Status |
| --- | --- | --- | --- |
| 1 | Same Opus 5.5, 20 tasks: Warp 81% ($5.50/task), pi 76% ($4.30), Claude Code 75% ($4.70) — harness decides score **and** cost | Per-model harness matrix (`ra/src/harness/matrix.ts`) + constant-scaffold bench (P4.10) + Pareto reporting (pass@1 vs median tokens/cost) | Built (P6.4): `ra/src/bench/pareto.ts`, summary frontier + Board ★ |
| 2 | Best harness is model-conditional (AA: Codex best for GPT-6 Luna, worst for GLM 5.3 Flash) | Profiles resolved per model (`resolveRunHarness`), never one global harness; bench legs compare profile vs generic **per model** | Live (P4.4 wiring) |
| 3 | Compaction drops conversation-only rules (pnpm example); Claude Code re-reads CLAUDE.md + plan + ≤5 edited files after compacting | Compaction survival contract: structured summary + verbatim rules block + re-injection set (RA.md, active plan, ≤5 recently edited files re-read from disk) | Built (P6.4) |
| 4 | pi keeps newest messages verbatim, summarizes the rest | Keep-newest-verbatim tail, per-profile `compaction.verbatimTail` | Built (P6.4) |
| 5 | Claude Code compacts ~400k on 1M windows (Dec 1) — threshold is a per-model cost/quality tradeoff | Per-profile `compaction.thresholdFrac` (default 0.40 of window for ≥1M models; budget still caps) | Built (P6.4) |
| 6 | Context rot: NoLiMa GPT-4o retrieval 99/100 short → ~70 at 32k tokens; bigger window ≠ fill it | Context budgets sit well under nominal windows; pressure watermarks wrap up early; Legion subagents compress returns (tool-first routing) | Live (P4.4/P4.11); thresholds retuned by lesson 5 |
| 7 | Claude Code tool output: ~10k chars head+tail, middle cut unrecoverable; pi keeps last 2,000 lines | Error-visibility fidelity: head+tail budget + error-line extraction + in-band truncation label + session-side full output retrievable via `OUTPUT <id> <range>` | Built (P6.4) |
| 8 | April regression, model unchanged: effort default high→medium hurt | Effort explicit per profile+role (leverage high, volume standard), mapped to provider params, shown in `ra status` + Band | Built (P6.4) |
| 9 | April: session-cleanup bug deleted earlier thinking every turn | Thinking-history invariant: trim at most once per session resume, never per-turn; test-pinned | Built (P6.4) |
| 10 | April: verbosity-cap prompt hurt coding | Prompt lint over shipped coding prompts: no verbosity/length caps | Built (P6.4) |
| 11 | Defaults are load-bearing; silent changes feel like nerfs | `ra harness defaults-diff`: profile-default changes since last bench snapshot need a bench delta or a recorded rationale | Built (P6.4) |
| 12 | IBM: task-fit tool subsets (3 settings) took one open model 28%→53% | Per-role tool subsets in Legion + runner; subset recorded in run record; out-of-subset calls refused by name | Built (P6.4) |
| 13 | Own-work testing: revert a real commit, fresh copies, ×3 runs, read logs (which error lines seen? rules survived?), check cost | `ra bench harvest` (git-history tasks with two-way controls) + Pareto cost reporting + compaction/error-visibility proofs above | Built (P6.4) |
| 14 | Subagents compress (40k read → ~200 back) — compression is a feature when the lead keeps fidelity | Legion zero-token tool workers + compressed returns + scoped context packets | Live (P4.11) |
| 15 | Gateways may serve models that call themselves "Claude" but are really Qwen (director) | Identity resolution: `--assume-model` / provider `identity` config resolves the assumed model's profile; labelled suspicion heuristics in probe + `ra harness resolve`, never silent override | Built (P6.4) |
| 16 | Cheap/small Qwen variants are legitimate volume models (director) | Family coverage fill (GLM/Kimi/MiniMax/DeepSeek/Qwen incl. cheap Qwens) + lane policy: cheap Qwens route volume/local, never leverage | Built (P6.4) |
| 17 | A served model without a registry profile runs on family+tier inference — and inference misfires (W3: `loop9b`, a 9B id, inferred mid-cloud with a 160k budget) | Coverage audit per served id (`benchmarks/feverdream-model-map.json` source field); inferred ids get registry profiles or queued live cells; size inference must not require word boundaries gateway ids don't have | Built (W3, 2026-12-08): 118 profiles, zero inferred served ids |
| 18 | Families emit native tool envelopes gateways don't translate (Kimi tokens, DeepSeek tool-sep, Mistral `[TOOL_CALLS]`, Nemotron `<TOOLCALL>`, Qwen `<function=…>`); unrepaired, they read as capability failures (glm-5.3: 65/96 failures were one dialect) | Per-family dialect repair in `ra/src/harness/repair.ts`: native envelopes are encodings (never consume repair-streak budget), leakage (thinking tags, Harmony, pythonic, JS-object drift) gates by repair level; every dialect planted in the smoke corpus | Built (W3): 14 planted cases, smoke 5672/5672 |
| 19 | A defaults fingerprint that reads nonexistent fields stores `retry:{}` and diffs clean forever — silent-default protection with a hole in it | Fingerprint carries the real fields (`retry{maxAttempts,selfReview}`); pre-snapshot diff must show the change set explicitly before re-snapshotting | Built (W3): defaults-diff clean, one real change (phi-4) on record |
| 20 | Unexecutable tool calls are a harness/context effect (Flint maker 0.1% vs field 15.6%) — unmeasured, they hide inside pass@1 | `repairFailureRate` (call-level) + `legUnexecutableRate` (row proxy) in `failures.ts`; planted-failure proof reports the rate exactly; summary/Board wiring queued W4 | Built (W3, machinery + proof) |

## Reading guide

- Lessons 1–2 are RA's founding thesis with receipts; the matrix and
  the constant-scaffold bench exist because of them.
- Lessons 3–7 are about **fidelity under compression**: what the
  harness throws away (summary paraphrase, middle-of-output cuts,
  overfilled windows) decides what the model can still do.
- Lessons 8–11 are about **defaults discipline**: the April
  regression was three silent harness changes, zero model changes.
  Every default RA ships is a claim; changing one needs evidence.
- Lessons 12–14 are about **surface area**: fewer, fitting tools and
  compressed subagent returns beat maximal context.
- Lessons 15–16 are director additions from the same order: trust
  the served identity only as far as metadata proves it, and cover
  the cheap end of the Qwen family as first-class volume models.
