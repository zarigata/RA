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

**M5 landed (2026-12-07):** independent code/testing/security/visual
tribunal (`ra/src/tribunal.ts`) with deterministic-evidence-first
rules, test-weakening guard (journalled waivers), self-judging
blocked, verdict in run record + journal; completion gated on pass.
Visual game journeys remain QUEUED (capture seam only).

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

**M5 landed (2026-12-07):** probe outcomes persist to
`~/.ra/provider-health.jsonl` with staleness labels; OS hardware
detection (VRAM only via nvidia-smi, else unknown) + labelled fit
estimator; compatibility matrix from adapter code in
docs/PROVIDERS.md. New adapters + native structured-output modes
stay QUEUED.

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

**M5 landed (2026-12-07):** Board Intelligence section + Band strip
+ `ra intelligence observe|tribunal|providers|hardware` from real
stores: ladder, why-this-model, escalation reasons, budget burn,
memories retrieved, tribunal verdicts, registry success rates,
provider health, hardware. §10 hardware/health/matrix also landed
in M5 (see wave-3 section).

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

**M5 landed (2026-12-07):** `ra bench hybrid` 4-arm comparison with
gateway-enforced arms + held-out seeding; recorded results in
benchmarks/RESULTS.md (hybrid+experience local-execution share
0.951 measured); live lane captain-fired. Full §18 corpus expansion
stays QUEUED.

**Live §18 measurement (2026-12-08).** Provenance: run
`hybrid-2026-12-08T15-55-25` · meta `lane: live` · local
`feverdream/tsdata-bonsai-code-27b` (local-class-via-gateway,
not true-local) · cloud `feverdream/glm-coding-plan` ·
scaffold `ra-bench-scaffold-v1` · controls 23/23 · 60/60 eval
cells (15/arm) + 8 seed · eval tokens (in+out) 1,777,110,
nonzero · completed via `--resume` · rows in
`benchmarks/runs/hybrid-2026-12-08T15-55-25.jsonl`. Full
detail in benchmarks/RESULTS.md ("Live v6 measurement").
Clean rates exclude every cellError row; error cells are
never scores.

| Arm | Verified (summary, pass/15) | cellError rows excluded | Clean pass / non-error rows | Local-exec share | Cloud calls | Mean wall |
|---|---|---|---|---|---|---|
| local-only | 10/15 (0.667) | 8 (provider×3, other×5) | 6/7 | 1.000 | 0 | 34,150 ms |
| cloud-only | 13/15 (0.867) | 3 (other×3) | 12/12 | 0.000 | 15 | 60,337 ms |
| hybrid | 6/15 (0.400) | 11 (9× 420s run-deadline, 2× bash-policy) | 3/4 | 0.800 | 2 | 302,873 ms |
| hybrid+experience | 8/15 (0.533) | 8 (3× 420s run-deadline, 2× step limit, 2× bash-policy, 1× broken symlink) | 6/7 | 0.682 | 7 | 198,156 ms |

Read: first complete live four-arm measurement for the
local-class-via-gateway lane (true-local still owed, LAN
Ollama). Hybrid completion trails cloud-only and local-only
live because Bonsai-paced cells hit the 420s run deadline
before escalation fires (hybrid 9/15 deadline cells, 7 of
them zero-token); experience fired 2/2 useful live, not the
recorded lane's 10/10. `costUsd` is $0 on all live rows
(feverdream unpriced) — no live cost claim. Next gate:
deadline/fallback fix (earlier escalation or faster local
lane), then re-fire.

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

## Wave-3 scope (M5, LANDED 2026-12-07) — P7 wave 1 complete

M5 — Tribunal + observability + provider/hardware + hybrid bench.
All M1–M5 acceptance criteria are now proven; §17 A–L coverage is
complete (A/H landed here, B/C/G/I/J/K in M3/M4, D/E/F in M2, L
throughout).

Tribunal (§9, `ra/src/tribunal.ts`, wired into the agent DONE gate
— Legion inherits via the same loop):

- Independent reviewer roles over the run's diff (pre-write tool
  baseline capture in `ra/src/tools/index.ts`; git-diff fallback):
  **code** (conflict markers + debugger block; console/TODO/long-
  line/empty-catch/nesting warn), **testing** (runs/consumes
  independent verification, checks acceptance evidence, enforces
  the test-weakening guard), **security** (secret scan on added
  lines — findings never echo the secret — dangerous-command +
  permission checks, dependency-risk flags incl. install scripts
  and URL deps), **visual** (capture-rig seam:
  `intelligence.verification.visual_command` + optional artifact;
  honest "not applicable" when unconfigured), **formal**
  (project-declared property/formal checks in
  `intelligence.verification.formal_commands`, run over the diff
  with `RA_FORMAL_DIFF_FILES` in the environment; a failing or
  timed-out declared check blocks, none declared = honest
  "insufficient-evidence", never a fabricated pass).
- Deterministic L0 evidence first; selective model review
  (`model_review: anubis|thoth`) is budget-gated at the M2 gateway
  and can add findings but never override a deterministic block.
  Self-judging blocked by name: reviewer model == builder model
  (incl. wire-id basename equality) refuses before any call.
- Test-weakening guard: net assertion/test-definition loss, added
  skip/only markers, strict→loose swaps, deleted test files block
  completion unless `allow_test_weakening: true` — the waiver is
  journalled (`tribunal-waiver`).
- Verdict (per-role status + findings + evidence) recorded in the
  run record (`TaskResult.tribunal`) and journalled (`tribunal`
  kind). Completion requires tribunal pass when
  `intelligence.verification.independent_review` is on (default
  when an intelligence block is configured). §17 H re-proven
  through this path (false DONE → testing role FAIL → rejected →
  fixed → PASS), plus a loop-level test-weakening rejection where
  the verification command passes but the tribunal blocks.

Observability (§15, `ra/src/observability.ts`):

- One real-data snapshot behind the Board Intelligence section,
  the Band intelligence strip (mode/level, escalations, tribunal),
  and `ra intelligence observe`: ladder with local/external
  routes, active level+model+objective, why-this-model (latest
  routing-journal record), retries + escalation reasons (journal
  kinds escalation*), budget burn (caps + spend + lane windows),
  memories retrieved (memory-hit journal) + experience counts,
  tribunal verdicts, registry success rates, provider health,
  hardware. Absent data renders as absent — no simulated metrics.
- CLI: `ra intelligence observe|tribunal|providers|hardware`
  (+ M5 lines in `show`). Board screenshots (seeded journal data,
  labelled `[seeded]` in-frame):
  `docs/assets/ra-board-p7-band-2026-12-07.png`,
  `ra-board-p7-intelligence-2026-12-07.png`,
  `ra-board-p7-escalation-2026-12-07.png`,
  `ra-board-p7-intelligence-narrow-2026-12-07.png` (registry
  success-rate rows in the shots are real bench evidence).

Provider/hardware (§10, `ra/src/provider-health.ts`,
`ra/src/hardware.ts`, `ra/src/provider-compat.ts`):

- Probe outcomes persist with timestamps to
  `~/.ra/provider-health.jsonl`; reads fold to latest per
  provider/model and label stale (>24 h) health as stale.
- Hardware: RAM/CPU from the OS; VRAM only via `nvidia-smi` when
  present, otherwise "unknown" (never fabricated). Fit estimator:
  weights (params × bits/8) + KV cache (exact GQA math with arch,
  stated ~12 KB/token/1B heuristic without) + 10% overhead vs
  VRAM/RAM — labelled estimate with assumptions.
- Compatibility matrix from actual adapter code (streaming /
  tool-calls / structured-output / cancellation / usage):
  Anthropic native tool_use and native structured output are
  UNSUPPORTED on every adapter today (RA parses JSON from text);
  matrix in docs/PROVIDERS.md, pinned against source by tests.
  No new provider adapters (queued).

Hybrid bench (§18, `ra/src/bench/hybrid.ts`, `ra bench hybrid
plan|run|summary`):

- Four arms (local-only offline / cloud-only / hybrid /
  hybrid+experience) on identical tb/pro/ownwork tasks +
  verifiers (controls 23/23); arms differ only in
  `intelligence.mode` + `memory.enabled` and are enforced at the
  M2 gateway choke point — the offline arm's cloud attempts are
  gateway-denied and counted, external calls stay 0.
- Held-out discipline: deterministic split (every 3rd sorted task
  seeds experience; 8 seed / 15 eval on the full corpus),
  disjointness pinned by tests; repeat-problem eval tasks share a
  fingerprint category with seed tasks.
- Recorded proof `hybrid-2026-12-07T04-20-18` (scripted fake
  providers, labelled recorded; completion by real verify.ts):
  hybrid matches cloud-only verified completion (0.933) at ~1/19
  cost per completed task ($0.0063 vs $0.1202 at sonnet price
  table); hybrid+experience cuts cloud calls/done 0.86 → 0.14,
  repeat-problem resolution 1.000, measured local-execution share
  **0.951** (plain hybrid 0.765 — below the 80–95% target band;
  experience retrieval is what closes the gap). Full table +
  captain live-fire commands in `benchmarks/RESULTS.md`.
- Live lane (`--live`): real agent loop per arm, usage-ledger
  token split by endpoint class, completion by verify.ts.
  Captain-fired only — the M5 crew ran no live cells.
- Live-lane fix (2026-12-07, after the first captain fire produced
  60 silent zero-token cells): arm configs now pin every model
  slot the runner consults (`agent.ptah`, `tier_models`,
  `small_model`) — the inherited profile's `agent.ptah.model` had
  silently overridden the arm models; live env defaults to
  `loadEnv()`; rows record `cellError` by class
  (policy-denial/provider/config/other) for throws and
  policy-blocked checkpoints, printed per arm in the summary —
  no silent catches in the live lane. Endpoint-class semantics:
  `intelligence.tiers.<level>.endpoint_class` (bench:
  `--local-endpoint-class`) explicitly designates a self-hosted
  model behind a remote gateway as local-class
  (**local-class-via-gateway** — bytes leave the machine to the
  operator's gateway; never true-local); absent an override the
  URL decides, so OFFLINE still denies truly-external endpoints
  (§17 D). Proven by fake-gateway live-lane tests
  (`ra/tests/hybrid-live-lane.test.ts`); recorded proof re-run
  identical. Full defect record in `benchmarks/RESULTS.md`.

§17 A end-to-end pin (`ra/tests/p7-section17a.test.ts`): local
agent fails once, recovers locally in OFFLINE mode (mentor/cloud
counters 0, no escalation journalled), tribunal verifies
independently, experience recorded from the verified outcome.

Tests (44 new): tribunal roles + self-judging + weakening +
planted secret + visual seam (20), §17 A/H/weakening loop proofs
(3), hardware/health/compat honesty (9), observability snapshot +
Board + CLI (5), hybrid arms/held-out/recorded run (7). Full
suite: ra **1441/0**, anubis 394/5skip/0, cli-smoke 33/33.

### P7 wave-1 close-out: proven vs queued

Proven (pipeline-connected + independently verified, §20):
runtime-enforced local-first routing (L0–L4 operate, journalled);
objective escalation triggers with return-to-local; verified
knowledge persisted + retrieved before escalation; offline blocks
external at the gateway (unit + bench-path counters); budgets
enforced pre-call; stall detection + checkpoint recovery;
tribunal-gated completion (builder never judges own work);
provider compatibility documented from code; security boundaries
tested (§17 J + tribunal secret scan); suite green; reproducible
recorded bench results published.

Queued (stated plainly, not claimed): §18 corpus expansion
(Rust/C++/DB/API/game journeys beyond tb/pro/ownwork); visual
game journeys (capture seam only); training beyond the exporter;
new provider adapters; native structured-output modes; Anthropic
tool_use mapping; **live local-inference proof** — LAN Ollama is
unreachable from the VM (OLLAMA_LAN_URL unblock), so local tiers
stand proven against fake/recorded endpoints + feverdream
local-class models; live hybrid cells are captain/director-gated
(exact commands in benchmarks/RESULTS.md).

### Hybrid bench resumability (2026-12-08)

Live fires v3/v4/v5 died mid-run with zero rows banked: VM
reboots kill transient systemd units, 60 slow cells exceed the
~2h reboot cadence, and rows were only written at the end. Fix
(`ra/src/bench/hybrid.ts`): every completed cell appends its row
to `benchmarks/runs/hybrid-<runid>.jsonl` with fsync before the
next cell starts; a meta sidecar (`hybrid-<runid>-meta.json`:
lane, models, endpoint class, suite, held-out split, controls)
is written before the first cell. `ra bench hybrid run --resume
<runid> [--live]` re-runs only missing cells (arm × task ×
phase), refuses config mismatches by name
(`hybrid resume config mismatch: <field> meta=… requested=…`),
and tolerates torn trailing rows (kill mid-write re-runs that
cell). Experience seeding is idempotent: the recorded lane
rebuilds its store deterministically from checkpointed seed
rows; the live lane keeps its per-run store (dedupe-reinforce
covers a seed cell lost mid-write). Summaries compute from
meta + rows on demand; partial runs print `PARTIAL: X/Y` and
are non-measurements for default summary selection — never
presented as full results. Proven by kill-mid-run tests
(recorded resume == uninterrupted run, metrics and rows
identical; live fake-gateway resume re-runs no checkpointed
seed cells): `ra/tests/hybrid-resume.test.ts`.

**Captain fire pattern** (token via env, never in files):

```sh
cd ~/workspace/projects/ra/ra
# fire (transient unit is fine now — a reboot costs one cell, not the run)
systemd-run --unit=ra-hybrid-live /path/to/fire.sh   # exports FEVERDREAM_TOKEN, runs:
bun run src/cli.ts bench hybrid run --suite all --live \
  --local-model feverdream/tsdata-bonsai-code-27b \
  --cloud-model feverdream/glm-coding-plan --local-endpoint-class local
# if a reboot kills it, re-fire with --resume <run-id from the log/meta>:
bun run src/cli.ts bench hybrid run --resume <run-id> --live
# progress any time:
bun run src/cli.ts bench hybrid summary --run <run-id>   # PARTIAL X/Y until done
```

### §20 release-gate checklist — live evidence status (2026-12-07 publish audit)

Per-item status against the directive's §20 gate. "Live" means a
real-model run through the production pipeline; recorded and
fake-gateway proofs are named as such, never upgraded.

| §20 item | Status | Evidence |
|---|---|---|
| Local-first routing enforced in runtime | PROVEN (recorded + fake-gateway live lane) | M2 gateway choke point; offline arm 0 external calls in recorded bench + fake-gateway live-lane tests |
| Multiple intelligence levels operate | PROVEN (recorded/fake endpoints) | L0–L4 ladder routing journalled; live true-local levels gated on LAN Ollama (below) |
| Objective escalation triggers function | PROVEN (recorded) | Escalation journal + recorded hybrid arms (12 mentor calls hybrid, 2 with experience) |
| Cloud assistance returns execution to local | PROVEN (recorded) | hybrid arm: cloud mentors, local implements (local-exec share 0.765 call-share) |
| Verified knowledge persisted + retrieved | PROVEN (recorded) | hybrid+experience: memoryHit/useful 10/10 on repeat problems, cloud calls/done 0.86 → 0.14 |
| Offline mode prevents external requests | PROVEN (unit + bench path) | Gateway denials counted in bench; §17 D tests |
| Cloud budgets enforced | PROVEN (unit) | Pre-call budget denial tests; no live spend yet to audit against |
| Existing functionality remains operational | PROVEN | Full ra suite green at publish: 1456 pass / 0 fail (113 files) |
| Stalled execution detected | PROVEN (unit) | Watchdog/stall tests (§17 I) |
| Checkpoint recovery works | PROVEN (unit) | §17 K recovery tests |
| Independent validation controls completion | PROVEN (unit + recorded bench) | Tribunal gates completion; bench completion by real verify.ts, controls 23/23 |
| Provider compatibility documented | PROVEN (docs pinned to code) | docs/PROVIDERS.md matrix; native structured output + Anthropic tool_use UNSUPPORTED, stated |
| Security boundaries tested | PROVEN (unit) | §17 J + tribunal secret scan; escalation-package sanitisation tests |
| Automated test suite passes | PROVEN | ra 1456/0 at publish (incl. summary-selection + Board hybrid-block pins) |
| Real integration tests where infrastructure permits | PARTIAL — live measurement LANDED, error-heavy (2026-12-08) | Run `hybrid-2026-12-08T15-55-25` (lane live, 60/60 eval cells, 1,777,110 eval tokens): cloud-only 13/15, local-only 10/15, hybrid+experience 8/15, hybrid 6/15 summary rates, with 30/60 cellError rows excluded from clean rates (hybrid 9× 420s run-deadline). Earlier fires 04-43-43 / 12-14-02 remain non-measurements; recorded numbers are NOT live evidence |
| Remaining limitations transparently documented | PROVEN | This checklist + RESULTS publish audit |
| Benchmark results reproducible | PROVEN (recorded + live rows) | Recorded and live runs reproducible from rows in benchmarks/runs/; live re-fire after the deadline/fallback fix still owed |

Live-evidence gaps that keep §20 from a full pass, stated
plainly: (1) the live hybrid arms trail cloud-only/local-only
because Bonsai-paced cells hit the 420s run deadline before
escalation (hybrid 9/15 deadline cells) — deadline/fallback
fix + re-fire owed; (2) true-local live proof is gated on LAN Ollama
(`OLLAMA_LAN_URL` unreachable from the VM) — feverdream
local-class arms are local-class-via-gateway, never true-local;
(3) §18 corpus expansion (Rust/C++/DB/API/game journeys) is
queued — current corpus is tb/pro/ownwork (23 tasks). Summary
selection honesty (2026-12-07): `ra bench hybrid summary`
defaults to the newest measurable run and names skipped
provider-dead runs; `--run <id>` inspects any run with its
non-measurement reason printed.
