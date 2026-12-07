# P7 — Adaptive Hybrid Intelligence: gap map

Director directive 2026-12-07 (adaptive hybrid intelligence, local-first).
Philosophy (binding): **LOCAL FIRST · TOOLS BEFORE TOKENS · EVIDENCE BEFORE
CONFIDENCE · CLOUD ONLY WHEN JUSTIFIED · KNOWLEDGE RETURNS TO LOCAL.**
Implementation operates through RA's production pipeline (runner / Legion /
MoA / workflows / bench), never as scaffolding beside it.

This document maps every directive requirement to the RA asset that already
covers part of it (file:line evidence), the remaining gap, and the P7
milestone that closes it. Milestones M1–M5 are defined in `ROADMAP.md`
(P7 programme). Wave 1 (this build) delivers M1 + M2; M3–M5 are queued
with seams left in place (routing journal, capability registry, provider
gateway choke point).

## §3 — Intelligence ladder (L0–L4)

| Level | Existing asset (evidence) | Gap | Milestone |
|---|---|---|---|
| L0 Scarab (deterministic) | Legion zero-token tool workers, "routes to before any LLM call" (`ra/src/legion/tool-workers.ts:1`); lead tool-first scout (`ra/src/legion/lead.ts` runToolTask); agent tool loop (`ra/src/agent.ts` execToolBlock) | Tool work is not named/levelled as L0; no token-free evidence record tying a decision to L0; runner has no deterministic-task classification | M1: `scarab.ts` classification + L0 journal records from tool workers and routing |
| L1 Anubis (small model duties) | `small_model` config slot (`anubis/src/config.ts` RaConfig.small_model); small-model summarise/compress calls (`ra/src/agent.ts:995`, `:1023`); typed provider-error classification (`anubis/src/provider-error.ts`, `providerKindOf`) | Duties are implicit; no routing-assist classification, no L1 evidence records, error classification not journalled | M1: L1 duty records (classify / compress / error-classify) in routing journal |
| L2 Horus (default engineering) | `model` slot + role routing (`anubis/src/router.ts` resolveRoleModel); harness matrix 112 profiles (`ra/src/harness/matrix.ts`) | No named level; selection is role-table + lane pacing only, not evidence-ranked | M1: tier slots + registry-ranked routing |
| L3 Thoth (stronger local → affordable cloud) | Capability chain / Provider Mosaic (`ra/src/agent.ts:1415` fallback assembly; `capability_router` config `anubis/src/config.ts`); escalationChain (agent.ts) | Escalation is failure-driven only, unjournalled, no level semantics | M1 (level + routing), M3 (evidence triggers) |
| L4 RA (frontier) | Leverage lane = Opus-5 family, leverage-only policy (`ra/src/lanes.ts:24` LEVERAGE_PATTERN, `eligibleLanes`) | Lane exists; no level contract ("never default worker, execution returns to local") | M1 (level slot), M3 (mentor return-to-local) |

Levels must be config slots (provider/model per level), never hardcoded
vendors — today model choice is scattered across `model`, `small_model`,
role tables and lane regexes. M1 unifies them under `intelligence.tiers`.

## §4 — Adaptive routing engine

Existing: usage-aware lane router — pure decision function over
(work class, candidates, ledger, estimate, clock) with queue/deny/degrade
semantics (`ra/src/router-lanes.ts:59` routeWork, `:148` paceWave);
persistent per-lane windows with provider-hint override
(`ra/src/usage-lanes.ts:183` LaneLedger.state); Legion consumes it before
spawn (`ra/src/legion/lead.ts:409`).

Gap: routing sees lanes, not evidence. No capability registry (measured
pass@1 / tokens / latency / tool-call reliability per model), no task
complexity signals, no context-fit check, no failure history, no privacy/
mode input, and decisions are not journalled ("why this model" is not
answerable after the fact). M1 extends routeWork with a registry + journal;
routeWork remains the lane-pacing inner step.

## §5 — Local-first lifecycle

Existing: pipeline stages plan→implement→review→critique→document
(`anubis/src/runner.ts:26` ROLE_PROMPTS, advisory-stage degradation);
completion guard — an agent that ends without edits is refused
(`ra/src/agent.ts` needsEdit repair); self-review turn before DONE
(agent.ts, P4.4); verify stages in Legion lead; compaction survival
contract (`ra/src/compaction.ts:51` planCompactionV2, verbatim rules
`:90`).

Gap: lifecycle is stage-shaped, not level-shaped; "completion = acceptance
criteria + independent verification" is partially enforced (edit guard +
self-review) but there is no tribunal (M5) and no lifecycle record tying
L0→L1→L2→verify per task. M1 journals the level path; M5 adds the tribunal.

## §6 — Intelligent escalation

Existing: same-kind fallback chain (`anubis/src/ollama.ts:795`
fallbackChain), cross-kind escalation + capability chain appended at the
agent layer (`ra/src/agent.ts:1415`); quota → markExhausted + lane hint
(agent.ts:1597); typed errors (`anubis/src/provider-error.ts`).

Gap: escalation triggers are single-failure reactive; no error
fingerprints, no stall detection, no escalation record (why / prev /
selected / evidence / cost), no anti-storm caps. M3. Wave 1 leaves the
journal + budget escalation counter as the seam.

## §7 — Cloud as mentor

Existing: MoA aggregation with disagreement surfacing
(`ra/src/agent.ts:1956`); handoff packets (`ra/src/resume.ts:61`
buildHandoff) prove compact state transfer works.

Gap: no sanitized escalation package, no structured mentor reply contract,
no "local implements, return to local" rule. M3.

## §8 — Experience system

Existing: project memory auto-load (RA.md), session history
(`anubis/src/history.ts`), compaction re-injection set (compaction.ts),
bench own-work harvesting (`ra/src/benchmark/runner.ts` harvest).

Gap: no verified-solution store, no memory classes, no
search-before-escalation, no provenance/expiry/contradiction handling, no
training-data exporter. M4 (exporter only; training itself queued).

## §9 — Quality tribunal

Existing: review stages (maat/sekhmet), self-review (P4.4), bench two-way
controls (solution passes / fixture fails — `benchmarks/runs/*-summary.json`
controls), gate (`ra/src/harness/iterate.ts:154` evaluateGate).

Gap: reviewers are pipeline stages, not independent tribunal roles with
deterministic-evidence-first rules; no "agents may not weaken tests"
enforcement. M5.

## §10 — Providers & hardware

Existing: Provider Mosaic — OpenAI-compatible custom providers with
`{env:VAR}` templating (`anubis/src/ollama.ts:652` resolveProviderClient),
Ollama native + cloud, Anthropic native (`anubis/src/anthropic.ts:311`),
LM Studio/llama.cpp discovery (ollama.ts discoverLocalOpenAI), models.dev
catalog 193 providers (`anubis/src/catalog.ts`), typed ProviderError +
browser-like UA for gateways (`anubis/src/provider-error.ts:23`
RA_USER_AGENT), provider probe (`ra/src/provider-probe.ts`), identity
resolution for fake-Claude gateways (`ra/src/harness/identity.ts`).

Gap: no hardware detection / fit recommendations; health is probe-time
only, not registry-persisted. M1 persists health into the registry;
hardware fit + new adapters are QUEUED (wave 2+).

## §11 — Modes

Existing: airgap flag localizes models + blocks non-local fetch
(`ra/src/airgap.ts:8` isAirgapped, `:18` localizeModel); routing modes
local-first/quality-first/balanced/economy (config `routing.mode`);
lane policy denies volume→leverage by name (`ra/src/router-lanes.ts:66`).

Gap: airgap is a model-rewrite at selection time, not an unbypassable
gateway — a fallback chain, plugin, or direct client call can still reach
an external endpoint; there is no LOCAL-FIRST authorization gate, no
PERFORMANCE/CLOUD-ONLY semantics, and no single choke point every provider
call passes. M2 builds the gateway choke point inside the provider client
itself (every fetch path: chat, stream, probe, list, warm) plus
policy-filtered fallback chains.

## §12 — Cost controller

Existing: per-lane token/request windows with caps, degradation, pacing
(`ra/src/usage-lanes.ts`); cost ledger + price table
(`anubis/src/cost.ts:108` estimateCost); MoA per-lane attribution (P5.6);
session USD ceiling config (`budget.session_usd`).

Gap: caps are lane windows, not per-task/session/daily/monthly budgets;
no pre-call budget enforcement at a choke point; exhaustion behaviour is
downshift-by-config, not "local fallback or checkpoint + named blocker".
M2 adds the budget ledger + pre-call enforcement.

## §13 — Autonomous loop

Existing: Legion scheduler + reserve-before-spawn budgets + scope claims +
worktrees (`ra/src/legion/lead.ts`, `budgets.ts`, `claims.ts`); checkpoint/
resume with continuation caps (`ra/src/resume.ts:20` HandoffReason);
run deadline + call budgets (execution.ts reserveCall); hooks (10 events,
`ra/src/hooks/types.ts:16`).

Gap: watchdogs cover deadline/steps/context, not semantic stalls (repeated
errors, same-file churn, no-progress). M3/M5. Wave 1 adds policy-blocked
checkpointing so budget/mode exhaustion joins the existing resume machinery.

## §14 — Security

Existing: secret masking + literal-secret refusal in config edit
(`ra/src/config-cli.ts:43` SECRET_KEY, `:490` refusal); `{env:VAR}`-only
credentials; sandbox modes (config `sandbox`); permission engine
(`ra/src/permission.ts`); redaction (`anubis/src/redact.ts`).

Gap: no pre-transmission secret stripping on escalation packages (M3), no
injection boundary stated for routing/budget inputs (repo/web/tool content
must not alter routing, permissions, or budgets). M2 states + tests the
boundary for routing inputs (routing reads config/registry/ledger only,
never repo content); M3 adds package sanitization.

## §15 — Observability

Existing: Board v2 + Band lane strip (lane state rendered from
usage-lanes), NDJSON run events (`ra/src/run-events.ts`), `ra usage`,
doctor categories, legion run records (`~/.ra/legion/runs/`).

Gap: no "why this model" surface; no routing journal; Board shows lanes,
not levels/escalations/spend-per-task. M1 journal + `ra intelligence`
CLI; M5 Board surfaces.

## §16 — Config

Existing: `ra.json` + env overrides + profiles (`anubis/src/config.ts`);
`ra config show|path|validate|edit` with provenance + secret refusal
(`ra/src/config-cli.ts:522`); hooks validated at config validate
(config-cli.ts:228).

Gap: no `intelligence:` block. M2 adds it (mode, routing, tiers
scarab/anubis/horus/thoth/ra, memory, cloud, budgets, verification),
validated by `ra config validate`, secret literals refused as today.

## §17 — Mandatory tests A–L

Existing coverage: L (full suite: ra 1324/0, anubis 394/5skip/0, smoke
3515/3515 at P7 entry); F partially (fallback chain tests, typed-error
tests); G (compaction survival tests); D partially (airgap tests
`ra/test/airgap.test.ts` — selection-level, not gateway-level).

Wave 1 adds: D at gateway strength (cloud configured + OFFLINE → zero
external requests incl. fallback/plugin paths, fake-provider counters),
E (budget exhaustion blocks cloud; local continues / checkpoints), F
(provider failure classified, approved alternative selected, state
preserved), plus routing-journal and registry tests. A/B/C/H/I/J/K land
with M3–M5. Mocked vs real always labelled; no fabricated results.

## §18 — Benchmark

Existing: bench suites tb/pro/ownwork on constant scaffold
`ra-bench-scaffold-v1`, two-way controls, Pareto reporting, regression
gate (`ra/src/harness/iterate.ts:154`), live evidence in
`benchmarks/eval-status.json` + `benchmarks/runs/*-summary.json`
(pass@1, medianTokens, medianWallMs, providerErrors, perTask).

Gap: no local-only vs cloud-only vs hybrid vs hybrid+experience
comparison; no local-execution % metric. M5 builds the comparison on the
existing bench; the full §18 corpus (Rust/C++/DB/game journeys) is QUEUED.

## Wave-1 scope vs queued

Wave 1 (LANDED 2026-12-07): gap map (this file), ROADMAP P7, M1
(ladder slots `ra/src/intelligence-config.ts`, capability registry
`ra/src/capability-registry.ts`, routing engine + journal
`ra/src/routing-engine.ts` + `ra/src/routing-journal.ts`, L0 Scarab
`ra/src/scarab.ts`, L1 duty records), M2 (gateway choke point
`anubis/src/provider-gateway.ts` inside both provider clients,
budgets, `intelligence:` config, `ra intelligence` CLI), tests
D/E/F/L + journal/registry/config/CLI (34 new; ra 1358/0, anubis
394/5skip/0, smoke 3515/3515). All provider tests mocked (stubbed
fetch counters, labelled); local tiers proven against fake local
endpoints until LAN Ollama lands.

Queued: M5 tribunal+observability+bench comparison; full §18 corpus,
visual game journeys, training beyond the exporter, new provider
adapters, hardware-fit recommendations.

## Wave-2 scope (M3 + M4, LANDED 2026-12-07)

M3 — Escalation + mentor (`ra/src/failure-fingerprint.ts`,
`ra/src/stall-detector.ts`, `ra/src/escalation.ts`, wired into the
agent loop in `ra/src/agent.ts` — Legion subagents run through the
same loop, so they inherit it):

- Failure fingerprinting: bench failure classes + runtime classes
  (test-failure / compile-error / tool-error), normalized signatures
  (paths/lines/ids/timestamps stripped → stable sha256 hash), recorded
  per attempt in the run record (`TaskResult.failureFingerprints`).
- Stall detection per step: repeated fingerprints, dead-approach
  early escalation (same fingerprint + identical tool call + zero
  edits), no-progress cycles, regression growth (failing-test count
  rising), reasoning loops. A productive agent (edits landing / tests
  improving) is never stalled for slowness. Thresholds configurable
  via `intelligence.routing` (`max_repeated_failures` etc.).
- Escalation engine: next level up, stronger local first (tier slots
  + registry locals with stronger evidence), frontier only when no
  admissible local exists; anti-storm per-task cap + cooldown +
  anti-recursion (a mentor call cannot escalate); every escalation
  journalled (`escalation` / `escalation-denied` /
  `escalation-outcome` records: why, previous/selected model,
  fingerprint evidence, estimated + actual cost, guidance, resolved).
  OFFLINE denies cloud escalation by name and the watchdog forces a
  local strategy change (§17 I).
- Sanitized package: objective, problem, minimized excerpts,
  repo summary, attempted solutions, errors, hypotheses, acceptance
  criteria, constraints. Secrets stripped (vibeguard patterns,
  key=value, bearer tokens, literal env values), `.gitignore` +
  `intelligence.cloud.confidential_paths` honoured, instruction-
  shaped lines in untrusted content quarantined and labelled data —
  repo content never becomes instructions and never touches policy.
  The mentor call passes through the M2 gateway choke point.
- Mentor contract: structured JSON reply (root cause, strategy,
  files, steps, optional patches, verification, regressions,
  lessons) parsed + validated; malformed replies degrade to labelled
  fallback guidance, never blind-applied. The local agent implements;
  direct implementation of the blocked component only under
  `intelligence.cloud.mentor_direct_implementation` (default off),
  applying parseable search-replace patches through the normal edit
  tool. Execution returns to local; independent verification decides
  resolved.
- Completion discipline (§5/H): DONE is accepted only when acceptance
  + independent verification pass (`intelligence.verification.command`
  exit 0, else latest test evidence); false completion is rejected
  and journalled, the loop continues within
  `max_completion_rejections`, then ends partial — never fake-done.

M4 — Experience (`ra/src/experience-store.ts`, `ra experience` CLI):

- Verified-solution store (`~/.ra/experience/experience.jsonl`,
  append-only records + reinforce/contradict/expire events folded on
  load): directive §8 schema (category, description, technology,
  root cause, failed/successful strategies, verified solution, test
  procedure, constraints, model, timestamp, evidence refs,
  verification-based confidence, project scope, reusability class,
  provenance). Written ONLY from independently-verified outcomes —
  unverified model output is refused by name.
- Memory classes: user-preferences, project-architecture,
  engineering-experience, verified-solution, failure-pattern,
  coding-conventions, technology-skills, temporary-context (expires
  after `temp_ttl_hours`). Retrieval before escalation (fingerprint
  exact > class > category > technology > text similarity); a hit is
  applied locally first and journalled (`memory-hit`), escalation
  only if it fails (§17 C).
- Deduplication reinforces (same fingerprint + strategy), contradiction
  detection flags both records and retrieval prefers stronger
  evidence; restart recovery folds the JSONL without duplication
  (§17 K).
- Training export: `ra experience export --training`, disabled by
  default (`intelligence.memory.training_export_enabled`), sanitized
  SFT-style JSONL from verified records only, header labelled
  "training-data export — not training; no weights modified".
  `automatic_weight_training: true` is refused by config validation;
  no code path trains.

Interventions arm when an `intelligence:` block is configured (the
M1/M2 convention); fingerprints are recorded regardless. Tests
(39 new, all provider interactions mocked + labelled): §17 B (loop:
fail → stall → escalation → mentor → local implements → verified →
experience saved), C (repeat → memory hit, zero mentor calls), H
(false completion rejected, unit + loop), I (offline watchdog
strategy change), J (secrets/injections excluded, policy unchanged),
G pin (compaction keeps the task anchor + acceptance criteria
verbatim), K (restart recovery without duplication), L (full suite
green: ra 1397/0, anubis 394/5skip/0, cli-smoke 28/28).
