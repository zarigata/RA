# RA — Roadmap

> Persistent backlog. Priorities: **P0** broken build/tests > **P1** opencode parity gap > **P2** RA-PLUS differentiators > **P3** polish/perf/DX > **P4** Meta Harness Programme.
> Read-then-update. Never invent work outside this file — add it here first.

## Up Next (queue)

P7 queue first (director directive 2026-12-07), then the P6 queue
worked top-down (see P6 below). P5's gated items carry forward
explicitly — they are P6's entry gates, not dropped work. P4/P5
records sit underneath.

**P7 — Adaptive Hybrid Intelligence (director directive 2026-12-07):**
local-first hybrid intelligence through the production pipeline
(runner/Legion/MoA/workflows/bench). Philosophy: LOCAL FIRST · TOOLS
BEFORE TOKENS · EVIDENCE BEFORE CONFIDENCE · CLOUD ONLY WHEN
JUSTIFIED · KNOWLEDGE RETURNS TO LOCAL. Gap map:
`docs/ADAPTIVE_HYBRID.md` (every directive § → existing asset with
file:line evidence → gap → milestone). Release gate = directive §20
(runtime-enforced local-first routing; levels operate; objective
triggers; cloud returns to local; verified knowledge persisted +
retrieved; offline blocks external; budgets enforced; existing
functionality intact; stall detection; checkpoint recovery;
independent validation gates completion; provider compatibility
documented; security boundaries tested; suite passes; real
integration tests where infra permits; limitations transparent;
benchmarks reproducible). Code existence ≠ done — pipeline-connected
+ independently verified.

- [x] **M1 — Ladder + routing engine** (wave 1, LANDED 2026-12-07): intelligence levels
  L0 Scarab / L1 Anubis / L2 Horus / L3 Thoth / L4 RA as config slots
  (provider/model per level, never hardcoded vendors); L0 formalizes
  Legion tool-workers + runner tool-first routing with token-free
  evidence records; L1 small-model duties (classify/compress/
  route-assist/error-classify) wired where the small model already
  runs; capability registry fed by bench evidence (eval-status.json +
  runs summaries: pass@1 per suite, median tokens/ms, tool-call
  reliability incl. repair/dialect stats where recorded, cost class,
  context, provider health); routing engine extends router-lanes
  (never replaces): level+model from evidence (complexity, context
  fit, failure history, budget state, privacy/mode, health, registry
  success rates); every decision emits a journal record (inputs,
  candidates, chosen, rejected reasons) persisted to the run record
  and queryable. *Acceptance:* registry builds from real bench files
  with sources labelled; routing decisions journalled in Legion +
  agent runs; `ra intelligence route` explains a sample decision;
  tests: registry + journal + routing matrix green; suite green.
- [x] **M2 — Policy + modes** (wave 1, LANDED 2026-12-07): modes OFFLINE / LOCAL-FIRST /
  HYBRID / PERFORMANCE / CLOUD-ONLY enforced at ONE provider-gateway
  choke point every provider call passes (runner, Legion, MoA,
  workflows, bench live — inside the provider client, so fallbacks,
  plugins and direct calls cannot bypass); OFFLINE = zero external
  requests (fallback chains policy-filtered); LOCAL-FIRST = cloud
  needs explicit authorization, else denied by name; budgets
  per-task/session/daily/monthly + escalation caps enforced pre-call
  (extends usage-lanes accounting); exhaustion → local fallback or
  checkpoint + named blocker, never silent overspend; `intelligence:`
  config block (mode, routing, tiers, memory, cloud, budgets,
  verification) validated by `ra config validate`, secret literals
  refused; `ra intelligence show|mode|route` CLI (+ `--json`, help
  registry, completions). *Acceptance:* directive §17 D (offline zero
  external incl. fallback/plugin paths, fake-provider counters), E
  (budget exhaustion blocks cloud, local continues/checkpoints), F
  (provider failure classified, approved alternative, state
  preserved), L (suite green) all pass, mocked vs real labelled.
- [x] **M3 — Escalation + mentor** (wave 2, LANDED 2026-12-07): evidence triggers (error
  fingerprints + semantic similarity, stall detection, regression
  growth, capability gaps; earlier than 3 retries when evidence
  warrants; never escalate a productive agent for slowness);
  escalation records (why/prev/selected/evidence/est+actual cost/
  guidance/resolved); anti-storm + anti-recursive-cloud + spend caps;
  sanitized escalation package + structured mentor reply; local
  implements; stronger-model implementation only for the blocked
  component under policy+budget; return to local. *Acceptance:*
  §17 B (local fail → sanitized escalation → local resumes →
  verified → strategy saved), I (unproductive-loop watchdog), J
  (secrets + malicious instructions excluded/ignored) — all pass
  (scripted fake provider, mocked + labelled; H false-completion
  rejection also landed here as completion discipline). Detail:
  `docs/ADAPTIVE_HYBRID.md` wave-2 section.
- [x] **M4 — Experience** (wave 2, LANDED 2026-12-07): verified-solution records
  (category, root cause, failed/successful strategies, test
  procedure, evidence, verification-based confidence, scope,
  reusability); search before escalation; memory classes
  (preferences, architecture, experience, verified solutions, failure
  patterns, conventions, tech skills, temp context);
  versioning/dedupe/expiry/provenance/contradiction detection;
  unverified output never becomes knowledge; repo content never
  becomes trusted instructions; optional disabled-by-default
  training-data export (SFT/LoRA/DPO), never auto-train.
  *Acceptance:* §17 C (repeat problem → memory retrieved, cloud
  avoided), G (compaction preserves requirements), K (restart
  recovery without duplicating work) — all pass. `ra experience
  list|show|search|export` CLI live; store at
  `~/.ra/experience/experience.jsonl`.
- [x] **M5 — Tribunal + observability + bench** (wave 3, LANDED
  2026-12-07): quality tribunal (`ra/src/tribunal.ts`) — independent
  code/testing/security/visual reviewers over the run diff
  (tool-baseline capture), deterministic L0 evidence first,
  selective budget-gated model review (L1/L3), self-judging blocked
  by name, test-weakening guard (removed/loosened assertions block
  completion unless waived in config, waiver journalled), planted-
  secret + dangerous-command scans, visual capture-rig seam
  (honest not-applicable otherwise); verdict in run record +
  journal; completion requires tribunal pass when
  `intelligence.verification.independent_review` is on (default
  when configured). Observability (§15): Board Intelligence
  section + Band strip + `ra intelligence
  observe|tribunal|providers|hardware` — ladder, why-this-model,
  escalation reasons, budget burn, memories, tribunal, registry
  success rates, provider health (persisted probe records,
  staleness labelled), hardware + labelled fit estimates;
  compatibility matrix from adapter code (docs/PROVIDERS.md).
  §18 hybrid bench (`ra bench hybrid plan|run|summary`): 4 arms on
  identical tasks/verifiers, arms enforced at the gateway choke
  point, held-out seeding (8 seed / 15 eval, disjoint pinned);
  recorded proof `hybrid-2026-12-07T04-20-18`: hybrid = cloud-only
  completion 0.933 at ~1/19 cost/done; hybrid+experience cloud
  calls/done 0.86→0.14, repeat resolution 1.000, measured
  local-execution share 0.951. *Acceptance:* §17 A end-to-end pin
  (local success → tribunal-verified → zero cloud counters →
  experience recorded), §17 H re-proven through the tribunal,
  tribunal/hybrid/observability tests green; reproducible
  published results in benchmarks/RESULTS.md (recorded lane
  labelled; live lane captain-fired). Detail:
  `docs/ADAPTIVE_HYBRID.md` wave-3 section.

Wave-1 scope = M1 + M2 + gap map. QUEUED beyond M3–M5: full §18
corpus, visual game journeys, training beyond the exporter, new
provider adapters, hardware-fit recommendations. LAN Ollama is
unreachable from the VM (OLLAMA_LAN_URL unblock) — local tiers are
proven with fake/recorded endpoints + feverdream local-class models
until LAN lands; labelled honestly.

**P7 wave-1 close-out (2026-12-07, M1–M5 landed):** proven —
ladder L0–L4 as config slots with evidence-ranked routing +
journal (M1); modes + budgets enforced at one gateway choke point,
offline = zero external incl. fallback paths (M2, §17 D/E/F);
evidence-triggered escalation + sanitized mentor packages +
return-to-local (M3, §17 B/I/J); verified-solution experience with
search-before-escalation (M4, §17 C/G/K); tribunal-gated
completion with test-weakening guard (M5, §17 A/H re-proven);
observability on Board + CLI from real stores (M5); §18 four-arm
bench with held-out discipline + recorded published results (M5);
full suite green (§17 L: ra 1441/0, anubis 394/5skip/0,
cli-smoke 33/33). QUEUED (not proven, stated plainly): §18 corpus
expansion (Rust/C++/DB/API/game journeys beyond tb/pro/ownwork),
visual game journeys (capture seam exists; journeys unbuilt),
training beyond the exporter (exporter only, never auto-train),
new provider adapters (matrix documents current three), live
local-inference proof — LAN Ollama unreachable from the VM, live
hybrid cells captain/director-gated (exact commands in
benchmarks/RESULTS.md), structured-output native modes
(UNSUPPORTED on all adapters today), Anthropic native tool_use
mapping.

**Carried-forward P5 gates (exact state, 2026-12-04 evening):**

- [ ] P5.1 Live wave execution — **GATE CLEARED 2026-12-05 ~16:30 -03**: feverdream gateway LIVE (captain-verified HTTP 200 via curl/Bun; earlier 401s were a Python-urllib client-fingerprint issue — Cloudflare strips/blocks Authorization for that client, not bad token values). Served model list captured; P6.1 live-fire fix (wire-model pinning + served-id mapping + coder-first wave on served ids) lands before the captain fires cells. Wiring requirement landed (`be79ed4`): every provider HTTP call sends the browser-like `RA_USER_AGENT` — the gateway is behind Cloudflare and 403/1010s bare library UAs. Live-readiness landed 2026-12-05 (director order "use coder models please to test"): `ra legion run` CLI, coder-first bench subset (`plan --coder` / `run --coder-first`), pilot-fix workflow, cli-smoke gate — the first live test is coder-models-first and one command away (see P5.1 fire sequence). **FIRST CELLS FIRED 2026-12-05/06** (captain, 14 runs, landed `f211563`): bonsai profile beats generic both suites (clean +0.106 tb / +0.247 pro), glm-flash wins tb loses pro, glm-5.3 REWORK both (dialect root cause, repair landed `5a26d28`), qwen4 120/120 provider 502 + opus deadline-bound = unjudged. RESULTS.md live table filled; remaining: glm-5.3 gate re-run, opus runs=3 re-fire, coder-subset locals (qwen3-coder-30b/devstral/qwen2.5-coder/minimax — not served by feverdream; LAN Ollama or paid ask), Legion pilot re-run, Ponytail A/B, hook proof, workflow re-runs, `ra provider probe` model-map file (captain token step).
- [x] P5.2 First live iteration — CLOSED GREEN 2026-12-06 (glm-5.3 dialect repair; gate PASS pro +83.3 pts; see P5.2 section). Iteration 2 queued there.
- [ ] P5.3 RA.md landings — bundles ready for all four fleet projects; each landing awaits its fleet crew's LANDING.md run under its own claim. Meta-watch live invocation **LIVE 2026-12-05**: sources configured + daily driver + first live fetch (26 rows, delta=0 vs seed) — see P5.3 below; the daily evolution crew runs it each day and lands the META_LOG entry as the operator step.
- [ ] P5.3 Live fleet pilot — gated on P5.1 numbers + director's pick; design ready for one-read approval in `docs/adoption/PILOT.md` (recommended: mmorpg).

**P6 — Live-proven, fleet-deployed, self-improving (scoped 2026-12-04):**

- [x] P6.1 Live-fire fix (2026-12-05, gateway LIVE captain-verified): wire-model pinning (provider-echoed canonical id must never become the next request's model — captain-reproduced 400 "Unknown model" on step 2), explicit provider/model selection never substitutes via probe fallbacks, provider-aware fallback chain (gateway models never fall back to Ollama small path), bench live model pinning (no mid-cell model swap), feverdream served-id → profile mapping + coder-first wave on served ids, slow/cold local-model pacing tolerance (longer bench timeout, 429 retry). Proof: fake-gateway tests; captain fires live cells. **LANDED 2026-12-05** (`d3a8e6b`..`637611b`, pushed; ra 1338/0 at landing) and **proven live 2026-12-05/06**: 14 captain-fired runs completed with zero model swaps; cell failures isolated per cell (qwen4 502s failed cells, never the wave). Residual found by the wave: 420s run deadline sat below the 600s chat leash (opus timeouts) — 900s live floor landed 2026-12-06 (`5a26d28`).
- [ ] P6.1 Live iteration cadence — weekly delta-triggered bench refresh, gate-enforced (entry: P5.1 + P5.2 first iteration)
- [ ] P6.2 Fleet deployment — RA.md landings + live pilot + rollout order (entry: director pick in `docs/adoption/PILOT.md`)
- [ ] P6.3 Provider expansion — second gateway / Ollama LAN onboarding + cross-gateway failover (entry: one live gateway proven)
- [ ] P6.4 TUI/Board round 4 — scoped candidates only, no build without a P5-residual or director call
- [ ] P6.5 Self-improvement loop — scheduled meta-watch + profile-iterate; human gate = apply-proposal only (entry: P6.1 cadence running)

- [x] P5.4 CLI/TUI round 3 — COMPLETE 2026-12-04: NDJSON run events, doctor categories + `--summary`/`--category`/`--no-color`, `ra config edit`, TUI hook panel, command grouping (Run/Inspect/Configure/Extend/Bench)
- [x] P5.5 Board round 2 — POLISH, not gates (director approved Board craft 2026-12-04): bench score trends, workflow run comparison, narrow-viewport Band truncation fix, seeded-shot harness panel freshness — landed 2026-12-04 (ra 1179/0 at batch 1; screenshots in docs/WEB_UI.md)
- [x] P5.6 Hardening — COMPLETE 2026-12-04: typed provider errors (+ rate-limit pacing hints), fallback prompt-hint refresh, MoA provider-usage accounting with per-lane attribution, forEach artifact budgeting

---

## P0 — Broken build/tests

- [x] Build green (`bun test` 143 pass in anubis, 12 pass in ra runtime)
- [x] Full gate green (`./test.sh` passes end-to-end, cloud + local)

## P1 — OpenCode Parity Backlog

### Architecture Core
- [x] Client/server split: background daemon owns sessions, state, FS ops; TUI is a thin client (done: `ra daemon` HTTP server + `ra --remote URL` TUI client mode via `RemoteClient`; sessions sync over HTTP)
- [x] Sessions persist across terminal disconnects; `ra` reattaches cleanly (done: `session.ts` persists to disk + TUI shows reattach summary; daemon syncs session state over HTTP)
- [x] Multi-session: parallel sessions on same project, list/switch/kill (`ra sessions` + `--kill ID` + `--switch ID`)
- [x] Headless/non-interactive mode: `ra run "task"` for CI/scripting (added `ra run` with `--quick/--verify/--json/--cwd`, no TUI splash)
- [x] JSON config file (`ra.json`) + env var overrides + sane defaults (`ra.json` loads; added `RA_MODEL`/`RA_SMALL_MODEL`/`ANUBIS_MODEL`/`ANUBIS_SMALL_MODEL` env overrides)

### Model Layer
- [x] Provider abstraction (`resolveProviderClient` resolves custom `provider/*` config to OpenAI-compatible clients with `{env:VAR}` templating; built-in Ollama path preserved)
- [x] 75+ provider compatibility via OpenAI-compatible endpoints + models.dev catalog ingestion (added `catalog.ts` + `ra catalog`; 193 providers, 167 OpenAI-compatible, converted to `provider` config)
- [x] Local models: Ollama + LM Studio auto-discovery (added `discoverLocalOpenAI` for LM Studio/llama.cpp OpenAI-compatible servers + `fromOpenAI` client)
- [x] Per-agent model assignment in config (`agent.<role>.model` in `anubis.json`)
- [x] Model router: automatic fallback chain cloud→local on failure/rate-limit, with per-request cost + latency logging (added `fallbackChain` + `runWithFallback` with per-attempt host/latency logging; `runner.ts` refactored to use it)

### Agent System
- [x] Primary agents: Build (ptah, full tools) and Plan (thoth, read-only)
- [x] Subagents: General, Explore, Scout — spawnable, visible in TUI with subagent tree (done: `general`/`explore`/`scout` agent defs + `TASK` spawn tool + `SubagentTree` tracker + `/tree` TUI command)
- [x] Custom agents as Markdown files with frontmatter (`permission`/`steps`/`temperature`/`model`/`tools` frontmatter honored)
- [x] Tool set: read/write/edit (diff-based), multi-edit, bash, grep, glob, ls, webfetch, todo tracking, task (subagent spawn)
- [x] Permission engine: per-tool allow/ask/deny rules, per-session approvals (`permission.tool` + agent frontmatter `permission` enforced; `ask` mode supports `autoApprove` and `onAsk` callback)

### Code Intelligence
- [x] LSP integration: auto-detect language, spawn server, feed diagnostics after every edit (done: `diagnostics.ts` runs compiler/linter + `DIAGNOSE` tool + `LspClient` with JSON-RPC over stdio for native LSP server protocol; `findLspServer` + `BUILTIN_LSP_SERVERS` for TS/Python/Go/Rust)
- [x] Tree-sitter or equivalent for symbol outline + navigation (added regex-based `symbols.ts` outline + `OUTLINE` tool; no native tree-sitter dep)
- [x] AGENTS.md / RA.md project memory auto-loaded into system context (added `loadProjectMemory`, injected into agent + orchestrator system prompts)

### MCP + Extensibility
- [x] MCP client: stdio, SSE/HTTP, OAuth; per-agent server config (done: stdio client + `mcp` config block + `loadMcpTools`; SSE/HTTP client via `McpHttpClient`; OAuth 2.1 with PKCE via `McpOAuthManager`)
- [x] MCP Tool Search: lazy-load tool definitions (added `searchMcpTools` — connects on demand and filters by name/description)
- [x] Plugin system + hooks (done: 9 tier-1 plugins + expanded hook surface: `tui.prompt.append`, `tui.command.execute`, `tool.execute.before/after`, `tool.write.before/after`, `tool.edit.before/after`, `message.part.updated`, `agent.turn.start/end`, `session.save`, `model.fallback`; `PluginHost.KNOWN_HOOKS` for discoverability)
- [x] Custom slash commands (Markdown-defined), keybinds, themes (Markdown commands in `.anubis/commands/*.md`; keybinds from `ra.json` config + theme override via `config.theme`)

### TUI Experience
- [x] Multi-pane TUI (done: single-pane chat + command palette + @-mention file picker + live token/cost sidebar + diff viewer via `ra diff`)
- [x] Session share/export (sanitized transcript) — `ra export` writes a vibeguard-redacted Markdown transcript
- [x] Undo/checkpoint: snapshot before each agent edit batch (added `checkpoint.ts` + `ra undo`/`ra checkpoints`; `toolWrite`/`toolEdit` snapshot before modifying)

### Integrations
- [x] GitHub Action: `/ra` comment on PRs triggers agent (added `.github/workflows/ra-agent.yml` — `/ra` comment runs `ra run` headless and posts the result)
- [x] IDE extension host protocol (VS Code JSON-RPC bridge) (added `ide.ts` + `ra ide` — JSON-RPC 2.0 over stdio with `ra/health`, `ra/sessions`, `ra/session`, `ra/message`, `ra/run`)

## P2 — RA-PLUS (Beyond Parity)

- [x] EVAL HARNESS: 20+ real coding tasks against every configured model (done: 21 tasks covering Python, JS, TS, HTML, CSS, bug-fix, JSON, algorithms)
- [x] SWARM MODE: N parallel agents on git worktrees + merge/conflict resolution (added `swarm.ts` — parallel worktrees + merge pass)
- [x] Semantic code search: local embeddings + vector index, incremental re-index (added `search.ts` — TF-IDF vector index + cosine similarity + incremental reindex)
- [x] Cost dashboard: per-session/per-model token + USD analytics in TUI (added per-session usage store + `ra cost --session`; TUI sidebar still pending)
- [x] Air-gapped mode: single flag → 100% local, zero telemetry (added `airgap` config + `RA_AIRGAP` env; localizes cloud models and blocks non-local webfetch)
- [x] Session replay + time-travel debugging (added `replay.ts` — timeline, replay-up-to, transcript, find-step)
- [x] Web dashboard reading from daemon API (added `GET /` HTML dashboard to the daemon)
- [x] Self-healing loops: on test failure, auto-diagnose + retry (max 3), log to BUGS.md (added `selfheal.ts`)

## P3 — Polish / Perf / DX

- [x] `ra run` alias for headless mode (added in Cycle 2)
- [x] Live token/cost sidebar in TUI (added a context sidebar showing per-model token + USD totals after each reply)
- [x] Diff viewer in TUI (added `diff.ts` + `ra diff <file>` showing checkpoint → current)
- [x] @-mention file picker (added in Cycle 19)
- [x] LM Studio auto-discovery (added in Cycle 20)

## P4 — Meta Harness Programme (director order 2026-12-04)

> Frontier models have converged on raw coding ability; the **harness** is where
> scores move (Terminal-Bench scores harness+model pairs; same model ±10 pts by
> loop). RA becomes the best coding tool by (1) tracking the daily meta,
> (2) shipping a tuned harness per top model, (3) a superb CLI, (4) a web
> control plane, (5) a mini agentic runtime for the director's fleet.
> Standing rules: tests green before every commit; small commits by explicit
> path; never spend on paid model APIs for evals without the director's word
> (local/Ollama + free tiers first, paid asks parked with the exact ask);
> screenshots on every visual report; silence never stalls — PROVISIONAL
> defaults recorded here and in docs/.

### P4.1 — Daily meta watch
- [x] `docs/META_LOG.md` created; 2026-12-04 snapshot live-verified (seed: Opus 4.5 79.2% official + Opus 4.7 83.5% Epoch CONFIRMED; "Codex leads Terminal-Bench" CORRECTED — TB 4.1: Copilot Fusion 71.2%, Claude Code #2/#3, Codex #6)
- [x] Daily scheduled run in the RA evolution chat: meta watch + one upgrade step + short bullet report
- [ ] Each day: log findings, convert actionable items into this queue, implement the highest-leverage item

### P4.2 — Top-100 LLM harness matrix (v1: top 25)
- [x] Design doc `docs/HARNESS_MATRIX.md` (tiers: frontier cloud / mid cloud / code-specialized / local large / local small; family defaults + per-model overrides)
- [x] Registry `ra/src/harness/matrix.ts`: context budget + pressure thresholds, prompt style, tool-call format + repair, edit format, temperature/reasoning, retry + self-review strictness, role fit, cost/latency tier
- [x] Top-25 profiles implemented; `ra harness list|show|resolve|smoke [--json]` CLI
- [x] Eval gate v1: offline harness smoke (tool-call repair corpus + edit-format corpus + schema/budget checks per profile), results in `benchmarks/RESULTS.md`; live-model evals are P4.3
- [x] Expand 25 → 50 ranked by real usage (P4.3 slice 1, 2026-12-04; smoke 1090/1090)
- [x] Expand 50 → 75 ranked by real usage (P4.3 slice 2, 2026-12-04, landed by the Legion pilot; smoke 1641/1641)
- [x] Expand 75 → 100 ranked by real usage (P4.3 slice 3, 2026-12-04, Legion recorded run; smoke 2197/2197 — top-100 matrix complete; evidence tiers + exclusions in `docs/HARNESS_MATRIX.md`)

### P4.3 — Live harness evals
- [ ] `ra eval` per profile on benchmarks/ tasks, local/Ollama models first; record pass/latency/cost in `benchmarks/RESULTS.md` (plan recorded 2026-12-04; unblock path is now the director-provided feverdream endpoint `https://ia.feverdream.cloud/v1` — live wave runs evals → tuned, live Legion re-run, Ponytail A/B once the Secure Vault token lands; `OLLAMA_LAN_URL` remains the local alternative)
- [x] Paid-API eval set prepared + parked with exact ask (model, tasks, est. cost) until director approves spend (`benchmarks/RESULTS.md`, P4.3 slice 1)
- [x] A profile counts as "tuned" only with a recorded eval result; untested profiles stay labelled provisional (enforced + test-pinned: all 100 profiles `smoke-passed`, none tuned, inferred stay provisional — `ra/tests/harness-matrix.test.ts`)

### P4.4 — Harness auto-selection in the runtime (2026-12-04)
One shared wiring layer (`ra/src/harness/wiring.ts`): `resolveRunHarness` resolves + validates a model's profile (exact/alias/inferred source reported; corrupted profile throws `HarnessWiringError`, never silently defaults). Runner, Provider Mosaic fallback, MoA, Legion, `ra status`, and the Board all resolve through it — no parallel re-derivations.
- [x] Router/runner resolve the harness profile per model automatically (context budget, repair strategy, edit format, retry/self-review) — `executeTaskAgent` enforces: profile temperature (agent frontmatter wins), tool hint advertises the profile's edit/tool-call format, ContextLedger window capped by `contextBudget` + pressure watermarks from the profile (explicit ra.json watermarks win), repair in `execToolBlock` under the profile strategy with the `maxRepairAttempts` streak budget, EDIT/MULTIEDIT cross-format payloads rejected (diff profiles apply via `toolApplyEdit`; whole-file profiles are sent to WRITE), transient retries from `retry.maxAttempts`, DONE honours `selfReview` (one review turn). Assistant lane + MoA synthesis wired the same way.
- [x] MoA role fit: planner/builder/critic/scout assignment reads profile role scores — layer-1 proposers dispatch in builder-fit order (all models still run), layer-2 critics forced onto the highest critic-fit model, synthesis on the highest planner-fit model; Legion's `pickModelForRole` delegates to the same scorer (`scoreProfileForRole`).
- [x] Provider Mosaic fallback chains carry the profile of the fallback model, not the primary's — fallback re-resolves the candidate's profile (budget/pressure/repair/edit/retry/temperature), resets the repair streak, stamps `FallbackEvent.profile` + `TaskResult.harness`; cost logging records the profile id per attempt (`UsageEntry`/`CostReport`, `runWithFallback` attempts via `profileFor`).
- [x] Surface: `ra status [--json]` reports the resolved harness per configured model; Board session harness/node detail/band show the resolved profile + match source via the same resolver; `ra harness resolve` prints the match source.
- Residuals (honest): system-prompt tool hint reflects the PRIMARY profile (enforcement switches per fallback attempt; the prompt is already sent); profiles remain `smoke-passed`, none `tuned` — wiring is proven offline (29 wiring tests), live quality still waits on the eval endpoint (P4.3). Prompt-style framing (xml-sections/markdown/compact) is hint-level only, grammar unchanged.

### P4.5 — Superb CLI (audit: `docs/CLI_AUDIT.md`)
- [x] Per-command help: `ra help <cmd>` + `ra <cmd> --help`; unknown command suggests nearest match (did-you-mean)
- [x] Shell completions: `ra completions bash|zsh|fish` generated from the command taxonomy
- [x] `--json` coverage: `ra status`, `ra doctor`, `ra sessions` join the structured-output set (stable schemas, tests pinned)
- [x] Config UX pass: `ra config show|path|validate` — resolved config with per-key provenance (default/file/profile/project/env/flag), secrets masked by key pattern ({env:VAR} templates visible), search order shared with the loader (`configCandidates`), schema validation naming file + key + expected shape (unknown keys warn, plaintext apiKey errors); config failures throw `ConfigError` (exit 3) everywhere, incl. the legion config parse that used to swallow bad JSON
- [x] Startup-speed budget + regression test: median-of-10 cold spawns, budgets help 150ms / status+harness 200ms, hard fail at 3× (`ra/scripts/startup-perf.ts`); lazy-loading TUI/runner/benchmark/doctor cut medians ~30% (--help 66→43ms, status 66→50ms, harness 68→45ms, 2026-12-04)
- [x] Non-TTY behaviour matrix: piped stdout/stderr carries no ANSI (guard strips at CLI start; NO_COLOR/TERM=dumb honoured), --json parseable, progress on stderr, exit codes unchanged — pinned across help/status/harness/pack/doctor/config/sessions/splash/completions
- [x] Exit-code contract doc (`docs/EXIT_CODES.md`): 0 ok · 1 runtime · 2 usage · 3 config · 4 provider/auth · 5 budget/denial · 130 SIGINT; `classifyError` maps every dispatch path; doctor exits by worst severity (config 3 > provider 4 > runtime 1) + `config.valid` check; MoA partial 2→1; setup no-provider → 4
- Residuals (honest): NDJSON run events, doctor categories/`--summary`, and `ra config edit` moved to P5.4 and landed there 2026-12-04; command grouping pass + doctor `--no-color` still queued (P5.4 remainder); provider classification is message-pattern based for legacy client errors (typed provider errors → P5.6)

### P4.6 — Web UI v2 "the Board" (architecture: `docs/WEB_UI.md`; Wave 1)
Reference: Ponytail v5.3's band + board (DietrichGebert/ponytail, MIT) — RA writes its own. Stack (CONFIRMED by director, 2026-12-04): zero-dependency Bun + server-rendered HTML + SSE + small vanilla TS modules. No framework.
- [x] Slice 1 (Wave 0): daemon-served page — live session list, live agent/subagent tree (event API + polling), harness profile per session model, health; HTML-escaped (fixes unescaped dashboard interpolation)
- [x] `ra web`: starts the daemon if needed and opens the browser (`--no-open`, `--port`); loopback bind by default
- [x] Token auth: non-loopback binds require a token (header/cookie/query, constant-time compare); closes the slice-1 auth gap. Tests pin: no token → 401, token → 200, loopback default
- [x] SSE live push (`/api/events`) replaces 2s polling; server-rendered first paint kept (JS-off truthful)
- [x] BAND: persistent telemetry strip — live task cost, tokens in/out, elapsed, model+harness in use, test status (real daemon data only; unpriced models labelled, never $0)
- [x] BOARD: past tasks — per-task cost/tokens/time/reuse/tests, filterable; reuse = zero-token tool-worker share, defined on screen
- [x] TREE: readable at 128 nodes (collapse finished branches, status colours, click → node detail: role/model/harness/budget/result); 128-node fixture test + screenshots
- [x] Views: MoA proposals/critics/synthesis · swarm worktrees · checkpoint/diff viewer · provider health + cost/latency · harness matrix browser with smoke scores (live-eval scores join when P4.3 runs land)
- [x] Anti-slop craft law: hand-crafted CSS, ink/stone/brass restraint, dense dev-tool layout, no AI-template look; screenshots at 1280×720 + narrow viewport in `docs/WEB_UI.md`; director's eyeball gate CLOSED — "Board craft approved" (director verdict, 2026-12-04); remaining Board items are P5.5 polish, not gates, and no Board rework is authorised
- [ ] TUI/remote client posts live tree events to the daemon (slice 1 ships the API + seeded tree)

### P4.7 — Mini agentic runtime for the fleet
- [x] Pack format + loader/validator + `ra pack list|show|validate|proof` (`ra/src/packs/pack.ts`, `docs/PACKS.md`): read/write tool classes (test execution always write-class), arg-pattern allowlists, root confinement, loud named validation errors; lead lane prefs are provider-agnostic matrix role tiers
- [x] Fleet packs from inspected layouts: mmorpg (Go + GDScript + Python suites, 9 tools), zaryville (GDScript, 85 suites), fuse-racers (GDScript, 65 suites) — local tool workers, scoped + battery suites, claim/battery conventions per pack
- [x] Tree-claim coordination compatible with Muse crews (pack claims block: record dir outside the fleet tree, disjoint-parallel scope rule, commit-time recheck) + battery-gate discipline encoded per pack (scoped while iterating, full battery before close-out, quiet-box notes)
- [x] Offline fleet proof: Legion read-only test-suite inventory on MMORPG vs single-agent recorded baseline — Legion 1,560 tokens (−76%) vs 6,405, 14 subagents incl. 9 tool workers, fleet tree snapshot-identical before/after (`benchmarks/fleet-pack-proof-2026-12-04.md`; recorded LLM lanes, baseline won recorded wall-clock)
- [ ] Live fleet pilot on ONE project — gated on live self-hosting numbers (director endpoint provided 2026-12-04; live wave runs pilot re-run + P4.3 evals + Ponytail A/B) + director's project pick; then roll out to the remaining fleet projects
- [x] Luau (Roblox/Erathia) + TypeScript/SaaS packs; RA.md/AGENTS.md pack templates; proof-task generalisation beyond the mmorpg inventory (done 2026-12-04: inventory spec + full bridge — arg-taking/subdir tools with allowlists intact; proofs on zaryville −10%, fuse-racers −7%, erathia +13% (small tree, baseline wins — stated), mmorpg re-run −54%, all trees snapshot-identical HEAD + porcelain sha256; erathia pack from inspected layout + ts-saas-template; `ra pack init` detectors + RA.md scaffold refusing overwrites; bench cwd defect fixed — paths anchor at repo root. Residuals: pack-inventory workflow still mmorpg-shaped; live fleet pilot gated as above)

### P4.8 — Blocking hooks parity
- [x] Audit RA hook events vs Claude Code's lifecycle surface; add missing events — native surface: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreEdit, Stop, SubagentStart, SubagentStop, PreCompact, TaskComplete (docs/HOOKS.md); imported plugin hooks keep their opt-in runtime alongside
- [x] Deterministic block semantics (hook exit/decision blocks tool/session actions), hook timeouts + audit log — exit 2 / JSON block; blocking hooks fail closed, observers fail open; timeouts 5s default/60s max; JSONL audit (`~/.ra/hooks-audit.jsonl`) + Board hook nodes; PreToolUse modify-input with grammar validation; Stop loop guard (3/task); wired into runner, Legion (tool workers + LLM subagents), MoA, pack runs; `ra hooks list|validate|test`; 3 tested examples in docs/examples/hooks/
  - Residuals: live-model reaction to blocks unproven until the live wave; modify validation is grammar-level; runner SubagentStart payload lacks the child's resolved model (Legion/MoA carry it); TUI has no hook panel (Board is the surface)

### P4.9 — Saved workflow scripts
- [x] Workflow = script holding the plan (fan-out, verify, synthesize) over swarm/MoA primitives; saved, named, re-runnable (done 2026-12-04: `ra/src/workflows/` — typed TS modules in `workflows/` or `~/.ra/workflows/`; agent/tool/moa/parallel/gate/branch steps with typed refs; runner on the Legion scheduler with hook seams; `ra workflow list|show|validate|new|run|runs` with dry-run plans and contract exit codes; 3 shipped workflows — matrix-refresh, pack-inventory, review-change — exercised recorded end-to-end, numbers in `benchmarks/RESULTS.md`; docs/WORKFLOWS.md. Residuals: live-lane runs unproven until the feverdream live wave; MoA-step token counts are the MoA layer's chars/4 estimates; forEach over step artifacts budgets at maxItems)
- [x] One result back to the parent context (isolation), per-step budget + checkpoint (done: run record `~/.ra/workflows/runs/<id>.json` checkpointed after every wave, final step summary is the single result; per-step budgets validated against the workflow budget and enforced by wave pre-check + lead caps, denial exits 5; Board shows workflow → steps → subagents live and merges run records into past tasks)

### P4.10 — Benchmark programme (machinery landed 2026-12-04)
- [x] Terminal-Bench-style terminal task set (12) + SWE-bench-Pro-style multi-file set (8) under `benchmarks/tasks/` — meta + instruction + fixture + reference solution + deterministic verifier per task; verify controls 20/20 (solution passes, fixture fails), re-run before every bench
- [x] Constant-scaffold comparisons: `ra bench run --suite tb|pro --model <id> [--profile <id>] [--generic] [--runs K] [--live]` — scaffold `ra-bench-scaffold-v1` (fixed role/tools/loop limits/prompt; only the profile varies, forced through P4.4 wiring incl. across fallbacks); pass@1/pass@k + median tokens/time per profile; JSONL + summaries in `benchmarks/runs/`; Board shows bench runs + per-profile scores
- [x] Tuned-labelling enforcement: `live-eval` only from a live full-suite summary with scaffold provenance (`benchmarks/eval-status.json`); partial/recorded/generic runs refused with named reasons (test-pinned)
- [x] Offline proof: recorded-lane TB + Pro runs (2 profiles + generic, 3 runs) — machinery numbers in `benchmarks/RESULTS.md`, no quality claims; `ra bench plan` prints the feverdream live matrix (88 cells, ~2.86M est. tokens)
- [ ] Live scores: run the feverdream wave when the Secure Vault token lands (profiles move smoke-passed → tuned only on live numbers); grow task sets from real failure logs

### P4.11 — Legion runtime (Wave 1)
Many agents, one project, token-efficient. One lead per project; the Board (P4.6) shows the Legion working.
- [x] Lead agent + scheduler: hard cap 128 subagents (configurable), effective concurrency bounded by provider rate limits + local resources with backpressure queue and priorities (`ra/src/legion/lead.ts`, `scheduler.ts`)
- [x] LLM subagents: role + model + harness profile from the matrix (scout/builder/critic/verify/docs/planner; role-fit lane choice, cheap lanes for volume roles)
- [x] TOOL WORKERS: deterministic zero-token executors (grep/glob/read, test runner, git ops, allowlisted shell); GLOBAL registry + LOCAL project-scoped tools from project config (schema + validation, `ra legion tools`). webfetch/MCP workers not yet built — add when a project needs them
- [x] Token laws in code: tool-first routing · scoped context packets · compressed returns (summary + artifact refs) · per-subagent + project token budgets enforced by the lead (reserve-before-spawn, denial tested) · cheap lanes for volume, frontier for leverage · result cache keyed + invalidated on file change
- [x] Coordination: scope claims (disjoint parallel, overlapping serialise), worktree isolation for writers, live tree events on every spawn/finish, checkpoint + handoff under budget pressure
- [x] Ponytail reuse ladder in the builder harness (own text; map callers/tests/config before writing; end with what was skipped/not checked) + A/B harness on `benchmarks/` (lines/tokens/cost/time/pass rate; dry-run verified, live run parked on endpoint — default-on only inside Legion builders until live numbers land)
- [x] PROOF: self-hosting pilot — lead ran P4.3 slice 2 (50 → 75) with 12 subagents incl. 6 tool workers vs single-agent baseline; both numbers in `benchmarks/RESULTS.md` (Legion −35% tokens; recorded LLM lanes — live-lane pilot parked on a reachable endpoint); fleet-project pilot after live numbers land

---

## P5 — Live-proven and fleet-deployed (scoped 2026-12-04)

> P4 built the machinery and proved it on recorded lanes. P5 converts every
> recorded-lane proof into live numbers and puts RA to work on the fleet.
> Standing rules carry over from P4: tests green before every commit; small
> commits by explicit path; no paid-API spend without the director's word
> (the feverdream endpoint is director-provided; the ≤$50 ask in
> `benchmarks/RESULTS.md` covers only models it does not serve); screenshots
> on every visual report; every item below is falsifiable — a checkbox ticks
> only with its named evidence in the repo.

### P5.1 — Live wave execution — **GATED: working feverdream token**
Gate: a bearer token for `https://ia.feverdream.cloud/v1` that the gateway
accepts, entered via Secure Vault (never chat, never files). State
2026-12-04 evening (captain-verified): the vault connection
`custom.feverdream` is live, but the stored value is rejected (401
"Invalid gateway token" with credential attached); a reconnect entry was
issued in the main chat. On reconnect the captain re-probes `/v1/models`
(via `~/workspace/custom-connectors/custom.feverdream/bin/feverdream.py`)
and sends the served model list — the fire sequence runs only after that
probe succeeds. No live wave fires on an unverified token. Until then the
live items below stay open and recorded-lane numbers are never
re-labelled live. The prep items (router, Band strip, probe scaffolding)
are built and pinned against a fake gateway (2026-12-04) so a working
token is probe-and-fire. Wiring requirement landed (`be79ed4`): the
gateway sits behind Cloudflare and 403/1010s bare library user-agents —
every provider HTTP call sends the browser-like `RA_USER_AGENT`
(`docs/PROVIDERS.md`); a 403/1010 on token day means that header
regressed, not that the token is wrong.

**Fire sequence (token lands → live numbers; coder-first since
2026-12-05, director order "use coder models please to test"):**
1) director enters the token via Secure Vault, `FEVERDREAM_TOKEN`
exported for RA · 2) `ra provider probe feverdream` — served models
mapped to profiles + lanes, gateway caps folded into the ledger,
`benchmarks/feverdream-model-map.json` written · 3) map reviewed
(inferred mappings get profiles or named exclusions; mapping table
into `docs/HARNESS_MATRIX.md`) · 4) **coder smoke cell**:
`ra bench run --suite tb --model qwen3-coder-30b --profile
qwen3-coder-30b --runs 3 --live` (first cell of `ra bench plan
--coder`; proves token + provider + scaffold at ~15.6k est. tokens)
· 5) **coder subset**: `ra bench run --coder-first --live --runs 3`
(16 cells, ~461k est. tokens, paced; profile+generic legs on
qwen3-coder-30b / devstral-24b / qwen2.5-coder-7b /
minimax-m3.1-flash) → first `live-eval`/`tuned` transitions through
the P4.10 gate · 6) `ra legion run "<task>" --live` smoke on a
scratch repo (live Legion lanes end-to-end) · 7) full 88-cell wave
paced per lane (`ra bench plan` + `ra bench run --live` waves;
pacing on by default, `--no-pace` opts out) · 8) Legion live re-run
vs the recorded pair · 9) Ponytail A/B verdict · 10) live
hook-reaction proof.
- [x] Connector + provider wiring: feverdream provider block in ra.json (`{env:VAR}` template only), `ra doctor` provider check green against the live endpoint, `ra setup --check` recognises the lane — scaffolding DONE 2026-12-04 (provider block + `ra provider probe` with clean missing-token exit 4, fake-gateway pinned); live doctor/setup checks ride the token. **Live-proven 2026-12-05/06**: 14 captain-fired bench runs executed through this wiring end-to-end (served-id pinning, cell isolation, lane pacing); the `ra doctor` live check + probe model-map file ride the captain's next token session (daily crew sandbox cannot hold the vault surrogate — authd 403, verified 2026-12-06).
- [ ] Model→profile mapping: enumerate the endpoint's served models (`/v1/models`), map each to a matrix profile (exact/alias/inferred labelled), record the mapping table in `docs/HARNESS_MATRIX.md`; unmapped served models get profiles or a named exclusion — probe built + mapping pinned on the fake gateway (exact/alias/inferred, leverage-first); the live enumeration runs on token landing
- [ ] 88-cell bench (`ra bench plan`): profile + generic legs × tb/pro × 3 runs on served models; summaries in `benchmarks/runs/`; first profiles move `smoke-passed` → `live-eval` only through the P4.10 tuned-labelling gate; RESULTS.md live table filled with pass@1/pass@3, median tokens/time, cost. **PARTIAL 2026-12-06**: RESULTS.md live table filled from the first wave (glm-flash, glm-5.3, bonsai paired tb+pro runs=3; opus tb runs=1 deadline-bound; qwen4 provider-dead; 5 profiles `live-eval`, none `tuned`). Owed: opus runs=3 re-fire under the 900s floor, qwen4 re-fire when its route recovers, sonnet-5.5 + inkling/nemotron served legs, ownwork glm-flash leg, coder-subset locals via LAN Ollama (P6.3) or the parked paid ask.
- [ ] Live Legion pilot re-run (`ra legion pilot` live lanes): tokens/cost/wall-clock vs the recorded baseline pair (4,475 vs 6,880 tok); live wall-clock verdict stated either way
- [ ] Ponytail A/B verdict (`bun benchmarks/ponytail-ab.ts` live): lines/tokens/cost/time/pass-rate, layer on vs off; default-on beyond Legion builders only if the numbers earn it; verdict recorded in RESULTS.md
- [ ] Live hook-reaction proof: a live run where a blocking PreToolUse/Stop hook fires and the model visibly adapts (audit log + transcript evidence); fail-closed behaviour under a live model confirmed
- [ ] Workflow live re-runs: matrix-refresh, pack-inventory, review-change on live lanes; run records + token deltas vs recorded runs in RESULTS.md
- [x] Usage-aware router: per-lane window tracking (leverage vs volume) fed by provider usage + typed rate-limit hints; spawn-time pacing (wait-for-reset or downgrade-to-volume) pinned by tests with a fake gateway clock; a run never fails mid-flight from a window cap (2026-12-04 prep: `~/.ra/usage-lanes.json` ledger — windowed tokens+requests per lane, provisional caps from ra.json `lanes` until gateway headers override, resets from `retry-after`/`x-ratelimit-reset` hints else window arithmetic; `routeWork` decision matrix — leverage-class (planner/synthesis/architect + frontier bench cells) never downgrades and queues to reset, volume-class never routes to leverage (named denial, exit 5), ≥80% degrades to the freest lane, at-cap queues with wait-until-reset; Legion spawn routing + bench wave pacing (`paceWave` over `ra bench plan` estimates, refusal carries the exact reset) wired and pinned by `ra/tests/usage-lanes.test.ts` + `ra/tests/router-lanes.test.ts` incl. fake-gateway end-to-end; `ra usage` shows used/cap/remaining/reset-in. Live pacing proof rides P5.1 execution)
- [x] Board Band lane strip: per-lane usage vs window + time-to-reset rendered from the router's ledger (data addition on the approved Band; no Board rework) (2026-12-04: `BandState.lanes` from the ledger, server + client render with brass usage bars (hot-red ≥80%), SSE telemetry re-renders; `ra/tests/board.test.ts` pins the data shape; seeded proof capture `docs/assets/ra-board-lanes-p51prep-2026-12-04.png` — leverage 62% / volume 83% / local 12% with reset countdowns, labelled seeded)
- [x] Live-readiness (2026-12-05, director order "continue to make RA good and test in your VM using CLI… use coder models please to test"): `ra legion run "<task>" [--pack] [--cwd] [--live|--recorded] [--budget] [--json|--format ndjson]` — tool-first scout → planner (leverage) → builder (volume, worktree-isolated) → verify, usage-paced lane routing, scope claims, run records in `~/.ra/legion/runs/` merged into Board past tasks, tree events to the daemon; `--live` fails clean exit 4 naming the missing env (keyless loopback providers must answer a probe) before any spawn; recorded proof 593 tok / 1 tool worker / 3 LLM calls (`ra/tests/legion-run.test.ts`, Board capture `docs/assets/ra-board-legionrun-liveready-2026-12-05.png`, recorded lanes labelled). Coder-first bench subset: `ra bench plan --coder` (16 cells, ~461k est. tokens, TB first, cheapest first; coder family derived from matrix tier/id) + `ra bench run --coder-first` (fire order, paced, budget carries across groups). CLI smoke gate: `scripts/cli-smoke.sh` (25 director-surface checks, spawn-pinned by `ra/tests/cli-smoke.test.ts`; caught + fixed workflow discovery missing the shipped set from `ra/` — discovery now anchors at the repo root). Pilot-fix workflow: P6.2 below.

### P5.2 — Tuned-profile iteration loop
- [x] Bench-delta report (2026-12-04): `ra harness deltas [--json]` renders per-profile profile-vs-generic pass@1/token/time deltas from the latest paired summaries; ≤0 on both suites flags REWORK (test-pinned); Board harness view shows bench scores + gate state
- [x] Profile edit loop machinery (2026-12-04): `ra harness iterate` classifies failures (tool-call-malformed / edit-format-reject / context-overflow / timeout / wrong-answer) and drafts field-level proposals under `benchmarks/proposals/`; `apply-proposal` smoke-gates in the full matrix, refuses stale/synthetic, records provenance in `docs/HARNESS_MATRIX.md`, never touches evalStatus; `revert-proposal` restores byte-identical; `workflows/profile-iterate.ts` runs the loop end-to-end recorded (planted drop caught, shipped matrix pinned unchanged)
- [x] First live iteration — **CLOSED GREEN 2026-12-06**: flagged glm-5.3 (REWORK both suites); root cause = unrepaired `<tool_call>` wrapper dialect (65/96 failures), fix landed `5a26d28` (dialect repair + provider-error class + clean pass@1 + partial usage + 900s deadline floor; ra 1322/0, smoke 3417/3417). Captain fired the re-run (systemd `ra-glm-gate`): tb 0.194 → **0.444**, pro 0.125 → **0.958**; `ra harness gate glm-5.3` **PASS** (+83.3 pts pro, tokenWarning false). `edit-format-reject` eliminated both legs (profile tb 11→0, pro 19→0). Before/after in RESULTS.md P5.2 section. Provider-death tuned guard landed with the publish (all-provider-error legs can no longer earn `live-eval`). **Iteration 2 queued**: glm-5.3 tb strict→aggressive repair trial (profile still −0.139 vs generic on tb; `tb-dedupe` 3/3 profile-only), glm-5.3-flash pro token discipline (−0.083, generic dominates), bonsai token cost (~2× generic at equal-or-better pass) — old-key lane, superseded for live firing by the director's 2026-12-10 NVIDIA+TSDATA policy. **Iteration-2 (NVIDIA wave) repairs LANDED 2026-12-11** (commits 9fe73de..148de21; ra 1653/0): TOOL:/bold-verb dialects, completion-repair bound, kimi retry raise, minimax search-replace pacing, laguna token discipline, nemotron aggressive repair. Re-gates captain-fired per `benchmarks/ITERATION2_FIRE_LIST.md`; tuned labels wait for those gates.
- [x] Regression gate (2026-12-04): `ra harness gate <profile>` — live summaries only (recorded refused exit 3), same suite/scaffold/runs required (named refusals), pass@1 drop beyond tolerance (`--tolerance` / `harness.gate_tolerance` / 0) fails exit 1 with flipped tasks named, >20% token growth warns; verdicts persist to `benchmarks/gate-state.json` (Board Gate column); negative controls pin every refusal
- [x] Matrix refresh cadence (2026-12-04): meta-watch above-threshold route emits matrix-refresh AND profile-iterate candidates in the same daily cycle (movers with dedicated profiles, slug-resolved exact/alias only); cadence documented in `docs/HARNESS_MATRIX.md` (meta-watch delta ≥ threshold or monthly; every refresh re-runs smoke + records evidence tier)

### P5.3 — Fleet deployment
- [ ] Live fleet pilot on ONE project — **GATED: P5.1 live numbers + director's project pick**; Legion lead runs a real scoped task in that tree under its pack (claims + worktrees honoured), tokens/cost/time vs single-agent baseline published; rollout to remaining fleet projects only after the pilot verdict
- [x] pack-inventory workflow generalised: steps derived from the bound pack's inventory spec (any pack), proven recorded on zaryville with counts matching the P4.7 proof (85 suites / 7,776 check() sites / 478 gd files), run record saved (2026-12-04, P5.4 slice)
- [x] RA.md adoption bundles ready (2026-12-04): `docs/adoption/<project>/` for mmorpg, zaryville, fuse-racers, erathia — RA.md rendered from the shipped pack (battery + scoped commands + claim rules, spot-checked read-only against each fleet tree), byte-identical `pack.json`, LANDING.md checklist addressed to each fleet crew (claim → copy → `ra pack validate` → `ra pack proof` → commit by explicit path); all four validate with zero errors, pinned by `ra/tests/adoption-meta-watch.test.ts`; adoption state tracked per pack in `docs/PACKS.md`
- [ ] RA.md adoption landed in fleet repos: each fleet crew runs its LANDING.md checklist under its own claim and reports proof numbers — RA never writes into a fleet tree directly; PACKS.md state flips per pack as landings report back
- [x] Daily meta-watch as a saved workflow (2026-12-04): `workflows/meta-watch.ts` — zero-token snapshot-normalize tool → scout delta vs previous snapshot → branch drafts a dated META_LOG entry + matrix-refresh candidates (above threshold) or records no-change (below) → per-path gates; recorded-proven both routes (881 tok above / 636 tok below, run records persisted); live seam: scout webfetch passes the snapshot as input
- [x] Daily cron invokes meta-watch — LIVE 2026-12-05: live sources configured (`workflows/meta-watch.sources.json`, BenchLeader usage board) and the daily driver shipped (`scripts/meta-watch-daily.ts` + `ra/src/meta-watch/daily.ts`, run by the ra-daily-evolution crew): per-board workflow run, movement vs yesterday's persisted snapshot (`benchmarks/meta-watch/<board>/<date>.json`), today's snapshot saved; a failed fetch surfaces as a failed board + exit 1, never a silent skip. First live fetch 2026-12-05: 26 rows, top-5 unchanged vs the 2026-12-04 seed (delta=0 < threshold 3, run `wf-mxado3vi-meta-watch`). The live run exposed a seam defect — step summaries compress to ~1200 chars and truncated the rows JSON (rows=0 saved silently) — fixed same day: snapshots travel by file (`snapshotFile` input), movement math is the deterministic `snapshot-scout` tool, zero-row live fetches fail by name and save nothing, HTML parsing is table-aware (Model-header tables only). Pinned by `ra/tests/meta-watch-daily.test.ts` (9 tests incl. 40-row board + zero-row failure). Landing the drafted entry in META_LOG stays the operator step (P6.5 human gate)

### P5.4 — CLI/TUI round 3
- [x] NDJSON run events: `ra run --format ndjson` streams one JSON object per line (`run.start`, `step.tool`, `step.edit`, `step.done`, `run.end` with tokens/cost/exit); schema in `ra/src/run-events.ts` + `docs/CLI_AUDIT.md`; spawn-tested (parseable lines, non-TTY clean, exit codes per contract); human format unchanged by default (2026-12-04)
- [x] Doctor round 2: checks grouped by category (runtime/config/providers/harness/packs/hooks), `ra doctor --summary` (counts by severity, failures worst-first), `--category <name>` filter; JSON gains `category` per check + summary block (stable IDs unchanged); exit behaviour per contract unchanged (2026-12-04)
- [x] `ra config edit <key> <value>`: sets a scalar key in the resolved project config file with schema validation BEFORE write (invalid → exit 3, file untouched), atomic write, `--unset` support, secrets refused (secret-pattern keys must use `{env:VAR}` — error names the rule); refusal + atomicity test-pinned (2026-12-04)
- [x] TUI hook panel: live hook firings (allow/block/annotate) visible in the TUI, not only the Board + audit log (2026-12-04: process-wide firing listener in `hooks/runtime.ts` feeds a status-area strip above the input box; blocks/fail-closed in the error style; pure `buildHookStrip` unit-pinned + listener seam test with a real blocking hook, `ra/tests/tui-hooks.test.ts`)
- [x] Command grouping pass: flat 50+ commands grouped in help/completions taxonomy (aliases kept, drift tests green); doctor `--no-color` rides along (2026-12-04: all 60 registry commands carry a group — Run 14 / Inspect 34 / Configure 6 / Extend 3 / Bench 3; `ra help` renders groups in order; completions coverage unchanged; `ra doctor --no-color` forces ANSI stripping on a TTY; drift + grouping tests green)

### P5.5 — Board round 2 (polish, not gates)
Director verdict 2026-12-04: "Board craft approved" — the anti-slop design is accepted as-is and the eyeball gate is closed (see P4.6). Everything in this section is polish on an approved surface; none of it gates P5.1–P5.4 or authorises Board rework.
- [x] Bench score trends: per-profile pass@1/token trend across bench runs over time (from `benchmarks/runs/` summaries), recorded vs live lanes visually distinct (2026-12-04: hand-computed SVG sparklines in the harness browser, live brass / recorded grey, honest "no live runs yet" state; `readBenchTrends` + `sparklineSvg` in `ra/src/server/web.ts`, pinned by `ra/tests/board-p55.test.ts`; proof `docs/assets/ra-board-trends-p55-2026-12-04.png`)
- [x] Workflow run comparison: two run records side by side (per-step tokens/time/status deltas), reachable from past tasks (2026-12-04: pure diff in `ra/src/server/run-compare.ts`, `/api/workflow-runs` + `/api/workflow-compare`, server-rendered `?compare=a,b` + client picker on the Board; proof `docs/assets/ra-board-compare-p55-2026-12-04.png` — real mmorpg-vs-zaryville pack-inventory records)
- [x] Narrow-viewport Band truncation fix: Band labels stop truncating at 420px (known residual from Wave 1 screenshots); before/after captures at 420×800 (2026-12-04: ≤560px two-column Band grid, short labels, wrapping values with full-text titles, lane strips stacked full-width; capture rig asserts 0 truncated stat values; after-shot `docs/assets/ra-board-narrow-p55-2026-12-04.png`, before = Wave 1 `ra-board-narrow-2026-12-04.png`)
- [x] Seeded-shot harness panel freshness: Board proof captures regenerate from current matrix state (the Wave 1 seeded shots show the pre-slice-2 50-profile panel); a freshness check (profile count in shot == matrix count) pinned in the capture rig notes (2026-12-04: freshness pin in `ra/tests/board-p55.test.ts` — rendered harness count == live matrix count, every profile id present; P5.5 captures regenerate from live stores and show 100 profiles)
- [x] MoA Model column wrap at 1280px (P5.6 residual): model cells single-line with ellipsis + full-model title, agent column nowrap — within the approved design language (2026-12-04, test-pinned)

### P5.6 — Hardening — **COMPLETE 2026-12-04** (ra 1132/0, anubis 389/5skip/0; baseline ra 1100/0)
- [x] Typed provider errors: provider failures classified by typed error (status/kind from the client layer), replacing message-pattern classification for legacy client errors; exit-code mapping unchanged, pinned by tests (2026-12-04: `ProviderError` kind auth|rate-limit|unreachable|timeout|server|bad-request thrown at every OpenAI-compat + Ollama + Anthropic client site; `classifyError`/`isTransientError`/`isAuthError`/`isQuotaError` read the type first — a 401 whose body says "timeout" still classifies auth and never retries; message patterns demoted to a labelled legacy fallback; rate-limit errors carry `retryAfterMs`/`resetAt` parsed from headers and retries honour them — the P5.1 router's pacing inputs; `anubis/tests/provider-error.test.ts` + `ra/tests/provider-errors.test.ts`)
- [x] Fallback prompt-hint refresh: on failover, the tool hint re-renders for the fallback model's profile (P4.4 residual: hint currently reflects the primary); test pins the refreshed hint reaching the fallback attempt (2026-12-04: in-band system note naming both profiles + the fallback's hint lines, injected before the fallback attempt's first chat; `FallbackEvent.hintRefreshed` records it; recorded-lane proof with a scripted 503→success fake provider — primary bodies carry search-replace, fallback body carries the unified-diff refresh; `ra/tests/fallback-hint.test.ts`. Residual: the assistant lane has no fallback chain, so nothing to refresh there)
- [x] MoA token accounting from provider usage: MoA step tokens come from provider-reported usage when available (chars/4 only as labelled fallback), run records mark the source (2026-12-04: `TaskResult.tokensEstimated` provenance threaded from per-chat usage; MoA cards carry tokensIn/Out + estimated flag + feverdream lane; result totals split measured/estimated and per-lane; Board MoA view shows Tokens (`~… est` when estimated) + Lane columns — proof `docs/assets/ra-board-p56-2026-12-04.png`, seeded board, logic-step proof; fixed en route: MoA board cards never completed (addCard/completeCard id mismatch). Residual: cost figures remain price-table derivations from the token counts, labelled as estimates where the tokens are)
- [x] forEach artifact budgeting: `forEach` over step artifacts budgets from the actual artifact count at wave time (P4.9 residual: budgets at maxItems), denial still exits 5 with the record saved (2026-12-04: wave-time resolution — array sources directly, glob-pattern string inputs via the zero-token glob pre-pass, `<step>.artifacts` from the artifact list; unresolvable sources reserve the maxItems cap, run no instances, and warn `forEach-count-unknown:<step>` in the run record; overflow caps on items, not chunks; static validation now checks the minimum viable sum so exact-count workflows are authorable; `ra/tests/workflows-foreach.test.ts`)


---

## P6 — Live-proven, fleet-deployed, self-improving (scoped 2026-12-04)

> P5 built every offline half of the live programme: the router
> paces by lane windows, the probe maps served models, the gate
> refuses regressions, adoption bundles wait for fleet crews, and
> the meta-watch fetch seam is fixture-proven. P6 runs the live
> programme on a cadence and puts RA to work on the fleet. Every
> item names its entry gate, its proof standard (numbers, not
> vibes), its owner, and what it must never do. Standing rules
> carry over: tests green before every commit; small commits by
> explicit path; no paid-API spend without the director's word
> (feverdream lanes per `docs/PROVIDERS.md`); screenshots on every
> visual report; recorded/fixture numbers are never re-labelled
> live; RA never writes into a fleet tree directly.

### P6.1 — Live iteration cadence
- Entry gate: P5.1 live numbers landed + P5.2 first live iteration recorded (before/after in `benchmarks/RESULTS.md`).
- Owner: RA crew (daily cron proposes, crew executes).
- [ ] Weekly bench refresh on **changed profiles only**: meta-watch above-threshold movers + profiles whose models moved (P5.2 cadence) get their cells re-run (`ra bench run --live`, paced); unchanged profiles are not re-benched. A refresh with zero movers is a recorded no-op, not a silent skip.
- [ ] Every refresh is gate-enforced: `ra harness gate <id>` must pass before any edit lands; a gate FAIL publishes the flipped tasks and blocks the edit (the proposal returns for rework, the profile does not move).
- [ ] RESULTS.md before/after per iteration: pass@1/pass@3, median tokens/time, cost, lane spend — the trend sparklines (P5.5) gain live points; recorded points stay grey and labelled.
- [ ] Cost ceiling per refresh, set in lane windows before spawn: the wave estimate (`ra bench plan`) must fit the remaining windows or the refresh schedules after reset (`paceWave`); a refresh never starts a wave it cannot finish inside the windows.
- Proof standard: two consecutive weekly refreshes recorded with gate verdicts + before/after tables; at least one profile's pass@1 or median tokens measurably improved by an applied proposal, or an honest "no improvement found" with the failure-class evidence.
- Must never: tune on recorded lanes; apply a proposal without a post-edit live gate PASS; spend leverage lane on volume refresh cells.

### P6.2 — Fleet deployment
- Entry gate: director's pick recorded (project + task class + spend ceiling) from `docs/adoption/PILOT.md`; P5.1 numbers landed; the picked project's RA.md landed by its fleet crew.
- Owner: director (pick) → fleet crews (landings) → RA crew (pilot measurement).
- [x] Director pick recorded 2026-12-04 22:38 -03: "Pilot MMORPG first (recommended)" — pilot project = mmorpg. Candidate tasks verified read-only + ranked in PILOT.md (primary: NPC leash/spawn-camp fix, `server/main.go` `stepNPCs`; fallback: Oasis S4 flake hardening; chunk-residency deferred past P6). Proposed ceiling ≤25% leverage window + ≤50% volume window (PROVISIONAL). Execution runbook: `docs/adoption/PILOT_RUNBOOK.md`; mmorpg landing handoff: `docs/adoption/mmorpg/LANDING_HANDOFF.md`.
- [x] Pilot workflow authored (runbook step 2a, 2026-12-05): `workflows/pilot-fix.ts` — scout → pre-fix pin test (pack `go-test`; pack suites now bridge as write-class tools) → builder (volume, scope-claimed to the fence) → fence gate (`git diff` vs fence, violation stops the run) → post-fix test → critic → planner synthesis; recorded-proven on a synthetic mini-repo (pin red → fix → gate pass → pin green, 1,410 tok; fence-violation fixture caught). Pack tools bind to the pilot worktree via `packRootOverride` (explicit `--cwd` with `--pack`), never the fleet main tree. Exact live command in the runbook.
- [ ] RA.md landings: each fleet crew runs its `docs/adoption/<project>/LANDING.md` under its own claim; `docs/PACKS.md` adoption state flips per pack with proof numbers reported back. RA writes nothing into fleet trees.
- [ ] Live pilot on mmorpg (recorded −54%, richest pack): same task, crew baseline vs RA Legion, success = tokens ≤ baseline **and** test parity **and** no out-of-scope writes; wall-clock reported either way; abort criteria in PILOT.md are binding. Gated on: P5.1 numbers, mmorpg RA.md landing, director task+ceiling confirmation, P6 battery verdict (pilot never jumps the battery queue).
- [ ] Rollout order mmorpg → zaryville → fuse-racers → erathia, each repeating the protocol at smaller scale; erathia (+13% recorded boundary) rolls out only if live numbers move its boundary — no project inherits another's verdict.
- Proof standard: pilot numbers published in RESULTS.md (tokens/wall/cost/test parity, per-lane, live-labelled) + the picked project's battery verdict identical to baseline's.
- Must never: write into a fleet tree without that crew's claim; widen pilot scope mid-run; publish a rollout claim from recorded deltas alone.

### P6.3 — Provider expansion
- Entry gate: one live gateway proven end-to-end (P5.1 probe + bench cells on feverdream). **MET 2026-12-05/06** (14 live bench runs through feverdream; probe model-map file still rides the captain's token session).
- Owner: RA crew; any new paid gateway needs the director's word first.
- [ ] Second-gateway onboarding path, generalised from the feverdream seam: provider block (`{env:VAR}` only) → `ra provider probe` → model→profile map review → lane assignment → caps folded from gateway headers. Browser-like `RA_USER_AGENT` on every call (Cloudflare lesson, `be79ed4`); a gateway that 403/1010s gets the UA check before the token is blamed.
- [ ] Ollama LAN onboarding: `OLLAMA_LAN_URL` set → local lane discovery (`discoverLocalOpenAI` + native `/api/tags`) → local models mapped to profiles → local lane becomes the volume overflow target the router already prefers near caps.
- [ ] Cross-gateway failover with per-gateway lane accounting: ledger keys usage by (gateway, lane); fallback re-resolves the fallback model's own profile (P4.4) **and** its gateway's window state; a capped gateway queues or fails over by the same decision matrix — never mid-flight failure.
- Proof standard: a second endpoint (gateway or LAN Ollama) probed, mapped, and bench-celled live; a scripted cap-exhaustion on gateway A fails over to B with ledger entries proving per-gateway accounting.
- Must never: store a token outside Secure Vault / `{env:VAR}`; treat a 401 as a UA problem or a 403/1010 as a token problem (typed errors keep them distinct); spend on a paid gateway the director has not approved.

### P6.4 — TUI/Board round 4 (candidates, scoped not built)
- Entry gate: a P5 residual with live evidence, or a director call. Nothing here builds on speculation.
- Owner: RA crew, Board craft rules unchanged (extend, never rework).
- [ ] MoA cost price-table freshness: cost figures are price-table derivations (P5.6 residual) — refresh cadence + staleness label when the table ages past a threshold; proof = Board shows table date + stale state pinned by test.
- [ ] Trend live-data density: sparklines with ≥5 live points get min/max annotations; proof = seeded 5-point live trend renders annotations, recorded points stay grey.
- [ ] Narrow tree view: 128-node tree at 420px (Band fixed in P5.5; tree unproven narrow) — proof = 420×800 capture with 0 clipped node labels, rig-asserted like the Band fix.
- [x] Blank-reply loop guard (2026-12-05 meta-watch, live evidence): a provider content filter blanking every reply made Fable 5.2 retry to the 2-hour limit on Kaggle's Verified board (98.9% of finished tasks, ranked 9th at 87.8%). RA's loop must classify consecutive empty/blank completions as a provider-side failure class: bounded retries, then fail over or stop by name — never blind-retry to the wall clock. Proof = recorded-lane test with a scripted blank-reply provider: run stops/fails over inside the bound with the failure class named in the record. **Classification half LANDED 2026-12-06** (`5a26d28`): bench `provider-error` class (502/chatStream/DOCTYPE/zero-token death) + clean pass@1 — RA's own wave supplied the live evidence (qwen4 120/120, opus pro 16/16). **Runner half LANDED 2026-12-07**: typed `blank-reply` provider-error kind (`blankReplyError`/`isBlankReplyError`, incl. client-layer empty-payload conversion); consecutive-blank streak in the task loop with bound `BLANK_REPLY_BOUND=3` (PROVISIONAL) — below bound bounded transient retries, at bound non-retryable → fallback walk or named stop; healthy completion and fallback picks reset the streak; every blank fingerprinted `provider-error` in the run record, fallback reasons name the class, `TaskResult.blankReplyGuard` carries bound/replies/maxStreak. Proof = `ra/tests/blank-reply-guard.test.ts` 5/5 (always-blank fails over at exactly 3 primary calls with class named; no-fallback stops by name at 3 calls; blank,blank,healthy resets and never trips). Residual: MoA synthesis blank has no streak guard (single bounded call, class naming only via client errors).
- [ ] Signed plugin verification (2026-12-05 meta-watch): Codex 0.174 verifies digest + signature of signed plugin archives before extraction; Claude Code 2.1.337 installs plugins from a git address. RA plugins install unsigned. Scope: manifest digest pinning for git-installed plugins (verify before load, mismatch refuses by name). Proof = tampered-archive fixture refused, intact archive loads, both pinned.
- [ ] Shadow-mode hook verdicts (2026-12-05 meta-watch): Devin's Autoapprover shadow mode posts per-rule verdicts without approving — a trust ramp for blocking hooks (P4.8). Scope: hook config `mode: shadow` records would-block verdicts in the run record/Board without blocking. Proof = shadow hook on a would-block call records the verdict and the call proceeds; enforce mode still blocks.
- [ ] Cross-harness session import (2026-12-05 meta-watch): Grok Build (ex-Cursor) imports Claude Code settings and resumes Claude Code/Codex sessions. Scope: `ra session import` reads a foreign harness's settings/session transcript into an RA session (read-only, named field mapping, unknown fields dropped by name). Proof = fixture foreign session imports with transcript + settings mapped, original untouched.
- [x] Matrix-refresh candidates from the 2026-12-05 live snapshot + meta watch (offline, smoke-gated via workflows/matrix-refresh.ts): `jev-1.13` + `jev-1.14` (Typesafe — usage #17/#18, new family, no profile), `qwen3.5:9b` (local-small; 89.4 tok/s M4 Max but Epoch TB 9.2% — profile must pin the terminal-weak caveat). Proof = profiles land through the smoke gate (2197→new count), matrix doc rows carry the evidence.
- [x] Matrix-refresh wave 2026-12-06 (meta-watch delta=4 + release sweep): profiles `step-5` (StepFun 600B/27B, $1.00/$2.70, AA 40.4), `minimax-m4` (2.74T/66B, $0.80/$3.10, Index 70.0 #22), `flint-1.1` (free coder MoE 39.8B/2.5B — profile must pin the context-floor finding: 15.6% field format failures below 64K ctx), `solar-mini-4.5` (promo $0.01/$0.04 through 15 Dec — bench inside the window), `tinsel-alpha` (stealth tool-call specialist); evidence refresh `mimo-v2.6-flash` (usage 25→21) + `ergo-1.0` (usage #23 week one, TB 33.9%); `qwen4-35b-a3b` caveat pin (AA TB 21.2% — volume/chat-coder until RA bench refutes). Proof = profiles land through the smoke gate (3417→new count), HARNESS_MATRIX.md rows carry dated evidence tiers, coder-first subset extended where served. **LANDED 2026-12-06**: +minimax-m4/flint-1.1/tinsel-alpha (112 profiles, smoke 3515/3515), step-5/solar-mini-4.5 already profiled (evidence refreshed in place, solar family generic→upstage), mimo/ergo/qwen4/bonsai notes refreshed. Coder-first subset unchanged (new profiles unserved by feverdream; Flint local bench rides P6.3 LAN lane).
- [x] Fail-closed unchecked actions (2026-12-06 meta-watch; EXTENDED 2026-12-08; **landed 2026-12-08**): when a permission/hook check cannot run (classifier unreachable, hook error, unparseable shell under deny policy), the run stops by name with a nonzero exit — "unable to check" never becomes "allow" (Claude Code 2.1.337 exits 1/`is_error`; Codex `onFailure: block`). 2026-12-08 extension: Claude Code 2.1.339 / Agent SDK `askWhenAutoModeCannotCheck` adds the second meta shape — route to the human (canUseTool) instead of refusing where a human surface exists. RA shape: named stop by default; opt-in ask-mode on interactive surfaces; explicit opt-out env restores proceed-with-warning, labelled in the run record. Proof = fault-injection tests: broken checker → named stop + exit code, zero silent passes; ask-mode routes to the approval surface; opt-out proceeds with the label pinned. **Evidence (2026-12-08):** `ra/src/check-failure.ts` (`CheckUnavailableError` → exit 5; `RA_CHECK_FAILURE=stop|ask|proceed`, unknown value = stop); three cannot-check surfaces closed — blocking-hook unparseable verdicts fail closed (observers fail open, named), bash policy checks per shell segment (substitution/unbalanced quotes stop by name; `git status && rm -rf /` no longer rides a `git*` allow), malformed rule `paths:` globs stop by name (proceed keeps the rule active, labelled); cannot-check in the agent bash path rethrows past the tool-error catch so the run stops. `ra/tests/check-failure.test.ts` 18 tests incl. pre-fix negative controls; full ra suite 1474/0, anubis 394/0 (5 skip), `./test.sh` gate green (harness smoke 3515/3515). Residuals: ask-mode has no wired approval surface yet in headless paths (HookRuntime `onCheckAsk` seam ready; TUI wiring is the follow-up); redirections inside a segment remain the sandbox's job, not the policy matcher's.
- [ ] Cache-boundary-aware routing + per-turn effort (2026-12-08 meta-watch): Copilot Fusion's AA Coding Agent Index win (60 @ $4.13/task vs Claude Code 58 @ $12.61) is a routing win — per-prompt model+workflow+effort choice, model switches only at cache boundaries so the prompt cache is never re-paid. RA's router switches at spawn/fallback granularity. Scope: Provider Mosaic/Legion routing gains (a) switch-at-cache-boundary rule (a mid-prefix model switch must justify its cache re-pay in the run record), (b) per-turn effort tiers on the runner (cheap turns stay cheap without a respawn). Proof = recorded-lane bench: cost/task drops measurably vs spawn-granularity routing with zero pass@1 regression; a forced mid-cache switch is named in the run record.
- [ ] Shared-surface service identity (2026-12-08 meta-watch): Cursor Cloud Agents multiplayer runs under team service accounts with per-steerer auth/attribution/billing and never loads personal secrets on shared surfaces. RA fleet runtime shape: runs launched from shared surfaces (Board remote, chat bridges) execute under a service identity; every steering input is attributed to its human in the run record; personal-secret env is not loaded into shared-surface runs. Proof = fixture shared run: two steerers attributed separately, personal-secret env absent by name, service identity stamped on the run record.
- [ ] Write optimistic-concurrency + patch-move guard (2026-12-06 meta-watch): WRITE/EDIT refuse when the target changed since read (named reason), patch-move requires destination approval and refuses moves onto agent state, whole-file writes serialize against concurrent edits (Kilo/OpenCode). Proof = parallel-agent clobber test fails closed by name; single-agent flows unchanged (existing edit suites green).
- [ ] MCP resilience + supply-chain guard (2026-12-06 meta-watch; EXTENDED 2026-12-08; EXTENDED 2026-12-09): sessions start without waiting on slow MCP servers (saved tool lists, reconnect-on-call, gone servers dropped by name, 401 starts sign-in flow); one shared pooled connection per remote MCP server across sessions/subagents (OpenCode 2.5.0, Dec 9 — hundreds of per-session connections collapse to one, with per-session tool-list isolation preserved); URL-fetching MCP tools refuse loopback/private destinations and re-check redirects (PinePaper SSRF; MCPJungle CVE-2026-145359; MIOU fake-server stealer); MCP server versions pinned with a named staleness warning (reference servers v2.7.0 patched 32 advisories, 5 critical — an unpinned server is a silent supply-chain drift). Proof = dead/slow/auth-walled MCP suite: session starts in budget, tools reconnect or drop by name, SSRF corpus blocked by name, stale server version named at startup.
- [x] Unexecutable-rate bench reporting (2026-12-06 meta-watch; **landed 2026-12-09**): bench summaries report per-leg unexecutable-tool-call rate (repair failures / total calls) beside pass@1 — Flint's maker 0.1% vs field 15.6% is a harness/context effect RA must measure on its own profiles. W3 shipped the row-level proxy + exact-rate function; the 2026-12-09 slice wires the exact half end-to-end: wiring `RepairTotals` counters (attempted/failed, streak-reset-proof, shared across continuations + subagents + bench failure paths) → `TaskResult.toolCallAttempts/Failures` → live-lane `BenchRow` counters → `ProfileScore.unexecutableExact` (`legExactUnexecutableRate`; counter-less rows excluded, unmeasured legs report null, never 0%) → CLI + Board trend prefer exact and label it, proxy retained as the labelled fallback for recorded/legacy summaries. Proof = planted dialect failures count exactly (clean 1/0, strict-rejected 2/1, prose uncounted, budget-exhaustion +1 failure, totals survive streak reset); scoreRows planted counters 3/15 = 0.2 exact beside proxy 1/3; Board trend prefers exact 0.05 over proxy 0.25 and labels legacy proxy. Residual: recorded lane replays solutions (no repair pass) so recorded legs stay proxy-only by design; hybrid bench rows do not yet carry call counters (hybrid arms count calls differently — follow-up if §18 needs the rate).
- [ ] Subagent usage accounting (2026-12-06 meta-watch): Legion subagent token usage that session messages don't carry is recorded and reconciled in run totals (Pi `appendUsage()` pattern) — no invisible spend. Proof = Legion run token total reconciles subagent-reported usage to the token in test.
- [ ] Tool-catalog economy (2026-12-06 meta-watch): omit echoed tool catalogs, defer tool-search indexing, pinned-tools + search discovery for large catalogs (Codex 0.174, OpenCode Code Mode). Proof = per-turn catalog tokens drop measurably on bench with zero task-success regression.
- [ ] Matrix-refresh candidates 2026-12-07 (meta-watch delta=2 below threshold + web sweep; EXTENDED 2026-12-08): `mai-code-1-flash` (Microsoft MAI, 5B active, Copilot/VS Code built-in — new family, no profile), `jev-router` (Typesafe router product at usage #7 / 5.74T — router-class profile, extends jev-1.13/1.14), `nemotron-cascade-14b` (NVIDIA open 14B, NeurIPS Best Paper, beats R1-0528 teacher on coding [maker numbers] — local-lane candidate, bench on LAN Ollama via P6.3); `minimax-m4` evidence refresh (API live, Agent Arena #1 open 1,194 pts $0.35/task [secondary], weights release claims conflicting — bench only on a served route). Proof = profiles land through the smoke gate, HARNESS_MATRIX.md rows carry dated evidence tiers.
- [ ] Code Mode slice — programmatic tool composition (2026-12-07 meta-watch): model-authored ephemeral JS tool script (parallel calls, chained results, only script output returns to context) behind a pre-run classifier review, with per-call permission rules + PreToolUse hooks still enforced inside and hook-timeout fail-closed (Claude Code Code Mode shape; independent measurements 15–77% input-token drops, task-dependent, Anthropic publishes none). RA's saved workflows are lead-authored plan-in-code; this is the model-authored ephemeral form. Proof = recorded-lane bench: same tasks via script vs direct calls, token delta measured with zero task-success regression; hook-timeout-inside-script refuses by name (test).
- [ ] MCP Tasks + Skills client (2026-12-07 meta-watch, extends MCP resilience item): Skills-over-MCP client (`skills/list`/`skills/get`, SEP-2640 Beta) with digest-bound approval — approving a server approves instructions it can rewrite, so skill content is pinned by digest and revoked on change (512-entry / 16 MiB limits enforced); Tasks client (SEP-2663 Beta→Core) for long server ops (ticket + poll, agent keeps working). Proof = fake MCP server suite: skill loads only after digest approval, changed skill re-prompts, task ticket completes out-of-band and is collected by name.
- [x] Org effort-lock ceiling (2026-12-09 meta-watch; **DONE 2026-12-10**, `8674ee2`): `intelligence.effort_ceiling` (alias `effortCeiling`; disagreeing spellings refused by name) caps profile floors and user `--effort` alike in `effortFor`; clamps named in the decision label, the TaskResult effort record (`clampedByCeiling`/`requestedLevel`/`ceiling`) and the Board Band; under-ceiling labels byte-identical; `ra config validate` names every profile whose reasoning exceeds the ceiling. Proof = model-effort tests (leverage max→medium named, user-high→low wire proof, under-ceiling untouched, validate naming); full ra 1646/0, anubis 394/5skip/0.
- [ ] Portable-context conformance (2026-12-10 meta-watch): OpenAI/Microsoft/Nvidia/Notion's Dec 7 Interoperable Context letter commits to MCP + AGENTS.md + Agent Skills + Agent Plugins portability. RA reads AGENTS.md and ships skills/plugins; the gap is proof. Scope: foreign skill/plugin/session import fixtures (Claude Code + Codex shapes) import losslessly with unknown fields dropped by name; RA skills export in the portable folder shape. Proof = fixture foreign skill + session import with transcript/settings mapped, originals untouched (extends the Dec 5 cross-harness session import item).
- [x] Profile-staleness audit (2026-12-10 meta-watch; **DONE 2026-12-11**): `ra harness audit [--served-file F|--provider NAME] [--max-age-days N] [--json]` — evidence-bearing profiles (live bench summaries or live-eval claim) checked for stale evidence (cap 14d PROVISIONAL), missing evidence, superseded served ids (newer stem-version served, own id unresolvable), retirement (not-served), and unmapped served ids (inference-only resolution named); fresh served profiles silent; exit 1 on findings. Proof = `ra/tests/harness-audit.test.ts` 13/13 (fixture bumped id names stale profile, current silent; CLI exit codes); live run on this repo: 9 evidence-bearing profiles clean on evidence age, and against the stale Dec-5 model map correctly named kimi-k3.1-pro/laguna-s-2.1/minimax-m3.1-flash as not-served (map predates the NVIDIA catalogue — refresh via `ra provider probe` on the captain's key route). Dialect-drift detection remains future scope (needs per-dialect evidence dates).
- [ ] Provider-reported rate limits on status (2026-12-10 meta-watch): Codex 0.175 `/status` shows rate limits reported by custom providers. RA shape: lane windows fold provider-reported limit headers (remaining/reset) into `ra status` + Board Band beside the local ledger, labelled provider-reported vs ledger-derived. Proof = fake gateway with limit headers renders both numbers labelled; absent headers stay ledger-only.
- [ ] Harness-adapter evidence tier (2026-12-10 meta-watch): Inkling-2-Mini-codex-adapted (LoRA trained inside Codex, Dec 3) shows harness tuning at weight level (+8 pass@3 Pro hard, −33% tokens [maker card]). Scope: matrix gains an adapter evidence tier — adapter scores labelled harness-paired with adapter id + training harness, never bare-model; the existing `inkling-2-mini` profile gains the adapter evidence row. Proof = adapter row renders its tier + pairing in HARNESS_MATRIX.md; tuned-labelling gate refuses adapter numbers as bare-model evidence.
- [ ] Matrix evidence refresh 2026-12-10 (meta-watch; profiles already exist, evidence is stale): `ergo-1.0` (DeepSWE 74.2 [maker], verbose 141K out/task — tool-output shaping target), `glm-5.4` (Loop Transformer flagship, GLM Coding Plan included), `step-5` (600B/27B, $1/$2.70). Proof = HARNESS_MATRIX.md rows carry dated Dec-10 evidence tiers with maker numbers labelled; smoke gate stays green.
- [ ] Mergeability bench set (2026-12-10 meta-watch): FrontierCode 2.0 (maintainer-merge grading, Fable 5.2 50.2%) + CursorBench 4.1 mark mergeability as a third discriminator beside TB/Pro. Scope: held-out bench tasks graded on scope discipline + test-passing (patch touches only needed files, no test weakening, style-consistent), scored beside pass@1 in summaries. Proof = planted scope-creep solution passes tests but fails mergeability by name; clean solution passes both.
- [ ] Quota-error classification (2026-12-11 meta-watch): OpenCode 2.5.1 reports plan limits as quota errors with reset time instead of retrying them. RA shape: provider errors classified quota vs transient — quota/plan-limit responses (429 with reset/plan markers, provider quota codes) surface the reset time in the run record and Board, fail over or queue by lane rules, and are never retried in a storm; transient 429s keep bounded backoff. Proof = fake gateway quota response: zero retries, reset time named in record; transient 429 still retries within budget (extends the Dec 10 provider-reported rate-limits item).
- [ ] Sandbox credential denial (2026-12-11 meta-watch): Claude Code 2.1.341 sandboxed commands no longer read saved SSH/cloud logins by default. RA shape: sandboxed tool execution denies reads of credential stores (~/.ssh, cloud CLI config dirs, keychain files) by default with a named opt-in per path; denial names the path and the opt-in. Proof = sandboxed read of a fixture credential file refused by name; opt-in path reads; non-credential reads unaffected (extends W1-M5 sandbox depth).
- [ ] Install-source plugin policy (2026-12-11 meta-watch): OpenCode 2.5.0 `plugin.use` checks what npm actually installs — git/URL plugins need an allow rule for their exact source, wildcard allows no longer match them. RA shape: plugin install policy keyed on resolved source (registry name+version, git URL+ref, tarball digest); wildcard allows never match non-registry sources. Proof = git-sourced plugin under wildcard-only policy refused by name; exact-source allow installs (extends the Dec 5 signed-plugin verification item).
- [x] Failure-classifier honesty (iteration-2 B5 lever; **DONE 2026-12-12**): step-limit verifyErrors embed the last tool result + sandbox banner (`network=shared`), which tripped the bare `/network/` provider pattern — 10 rows across 5 live runs classified provider-error and excluded from clean pass@1 as infra when they were agent behaviour. Fix: check-unavailable and step-limit patterns win first, provider patterns require a failure word (bare provider/gateway/network/socket in tool output is not death), new `check-unavailable` infra class (bash-policy verifier refusals — 8 rows in B5 scattered across timeout/edit/tool/wrong-answer) counted separately in `ProfileScore.checkUnavailable`, excluded from clean pass@1/reliability/tuned-transition guard via `isInfraFailureClass`, note-not-edit in proposeEdits. Proof = real B5 row shapes pinned in harness-iterate + bench tests.
- [x] Matrix-refresh candidate 2026-12-12 (meta-watch; **DONE 2026-12-13**: profile landed, 119 profiles, smoke 5712/5712, vendor tier labelled, alias pins vs gpt-6 catch-all): `gpt-6.3-astra` (OpenAI flagship Dec 11; vendor TB 4.1 67.3% @ $4.40/task, $8/$40 per Mtok, persistent mode) — no profile yet, resolution is inference-only. Proof = profile lands through smoke gate, HARNESS_MATRIX.md row carries vendor-evidence tier labelled.
- [ ] Decision-model lane (2026-12-13 meta-watch): Copilot `decisions.ask` + Cloudflare Clef 2 + aiXdecision-4B shipped structured probability decisions in 48h. RA shape: cheap decision call type for routing/tool-choice/compaction-trigger/review-gating with probability thresholds and full-model fallback; hard rule — a decision model never lowers a safety/review lane. Proof = recorded-lane bench: routing decisions match full-model router on the fixture set at a fraction of tokens; below-threshold probability falls back by name.
- [ ] Board/daemon drive-by hardening audit (2026-12-13 meta-watch): OpenCode GHSA-6rrh-crf8-pfvx — RCE via paired local web UI file-read. RA shape: token auth on every daemon route, pairing expiry, CORS/local-network checks. Proof = drive-by file-read fixture refused by name on every route; paired session still works; expired pairing refused.
- [ ] Effort-aware routing + $/task table (2026-12-13 meta-watch): Astra vendor sweep (medium 62.4%/$1.31 vs max 67.3%/$4.40, low regresses) — effort is a routing axis with a knee, not a max-by-default. RA shape: lane selection encodes per-profile effort knees; run records + Board carry $/task per lane, vendor numbers labelled vendor until RA bench reproduces them. Proof = recorded-lane bench: knee-effort routing cuts $/task vs max-effort with zero pass@1 regression on the fixture set.
- [ ] Pinned-model removal-date watcher (2026-12-13 meta-watch): Copilot removals due 2026-12-14; `ra harness audit` names superseded ids after the fact. RA shape: catalog carries scheduled-removal dates; audit warns before the date and suggests the successor lane. Proof = fixture catalog with a removal inside the warn window names model + date + successor; past-date removal is a finding, not a warning.
- [ ] Persistent-mode long-horizon audit (2026-12-12 meta-watch): Codex persistent mode runs up to 24h/problem. RA shape: long-horizon runs checkpoint/resume across process death with budget caps (wall/tokens/cost) named in the run record and enforced by name, never silent overrun. Proof = kill-and-resume fixture: run resumes from checkpoint, cap breach stops by name with totals reconciled.
- [ ] Matrix-refresh candidates 2026-12-09 (meta-watch): `swe-2` (Devin SWE-2, TB 2.1 92.8 — new family, no profile; harness-paired evidence tier), evidence refresh `deepseek-v4.1-flash-1017` (TB 2.1 95.5 with TransHarness [paper]; OpenRouter coding tokens #1 77.3T) + `gemini-4-neon` (OpenRouter coding spend #2 11.9% through Dec 7). Proof = profiles land through the smoke gate, HARNESS_MATRIX.md rows carry dated evidence tiers; harness-paired scores never cited as bare-model scores.
- [ ] Local-lane context-floor assertion (2026-12-09 meta-watch): Ollama defaults to 4k context under 24 GiB VRAM while agent use needs ≥64k; Flint's 15.6% field format failures below 64K are the same trap. RA shape: local discovery (P6.3) reads the served context per model and refuses/warns by name below a 64K floor (PROVISIONAL threshold) before a profile binds; the served context lands in the run record. Proof = fake Ollama `/api/tags`+show fixture at 4k refused by name, 64k binds, record carries served context.
- [ ] Tribunal formal-reviewer slice (2026-12-07 meta-watch): deterministic L0 formal/property checks where the project provides them (AWS C2 shape: LLM + automated reasoning found 800 bugs / 22 projects; Copilot multi-model review productised the tribunal pattern). Scope: tribunal gains a formal reviewer role that runs project-declared property/formal commands over the diff, labelled insufficient-evidence when none are declared — never a fabricated pass. Proof = planted logic-bug fixture caught by the formal reviewer while code/testing reviewers pass it; no-declared-checks fixture renders insufficient-evidence.
- [x] Hybrid live v2 captain token fire — CLOSED 2026-12-08/09: token-bearing fire `hybrid-2026-12-08T15-55-25` published §18 live (60/60 eval + 8 seed, controls 23/23, 1,777,110 eval tokens; recomputed from raw rows 2026-12-09: cloud-only 13/15 clean 12/12, local-only 10/15 clean 6/7, hybrid+experience 8/15 clean 6/7, hybrid 6/15 clean 3/4; hybrid losses are deadline/provider-error artifacts, labelled as such). Remaining §18 follow-up is the 900s-deadline re-fire (director decision, V1_FIRE_LIST), not this gate.
- **Video-lessons wave (director call 2026-12-05 — entry gate met; BUILT 2026-12-05, video-lessons crew).** Proof record: ra 1312/0 (baseline 1255/0), anubis 385 pass/5 skip/0; compaction survival + middle-error + defaults-diff + subset refusal + Pareto frontier + 3 harvested tasks (controls 23/23) + 108-profile coverage + identity resolution, all test-pinned; Board captures `docs/assets/ra-board-p64-compaction-2026-12-05.png` + `ra-board-p64-pareto-2026-12-05.png` (seeded tree events, labelled; Band effort live). Study: "Warp Beat Claude Code by 6 Points on Claude's Own Model" (The Hype Kevin), cross-checked vs Anthropic's April postmortem, NoLiMa, IBM VAKRA/CUGA, Artificial Analysis. Lesson → mechanism map: [docs/HARNESS_LESSONS.md](docs/HARNESS_LESSONS.md); META_LOG 2026-12-05 video-study entry.
  - [x] Compaction survival contract: structured summary schema (intent, decisions, files touched, errors+fixes, pending, verbatim rules block); post-compaction re-injection set = RA.md + active plan + ≤5 most-recently edited files re-read from disk; keep-newest-verbatim tail (per profile); per-profile compaction threshold (~40% of window for ≥1M models — cost/quality tradeoff, rationale recorded); compaction events visible (Board + session record + PreCompact payload carries the re-injection set). Proof = pnpm-rule survival test (conversation rule survives via verbatim block; RA.md rule survives via re-injection), re-injection set exact, schema fields present, threshold honoured.
  - [x] Error-visibility fidelity: per-profile tool-output policy — head+tail budget PLUS error-line extraction (error lines always preserved), truncation labelled in-band with a retrieval hint, full output stored session-side and retrievable by range via an OUTPUT tool verb. Proof = build error printed mid-output survives shaping; retrieval returns the exact omitted range; budget honoured.
  - [x] Defaults discipline (April-proofing): (a) effort/thinking budget explicit per profile+role (leverage high, volume standard), mapped to provider params where supported and labelled where not, shown in `ra status` + Band; (b) no silent default drift — `ra harness defaults-diff` lists profile-default changes since the last bench snapshot; a change needs a bench delta or a recorded rationale; (c) thinking-history invariant — reasoning history trimmed at most once per session resume, never per-turn (test-pinned); (d) prompt lint — shipped coding prompts must not carry verbosity/length caps.
  - [x] Task-fit tool subsetting (IBM 28%→53%): per role/task-class tool subsets in Legion + runner (scout read/search, builder edit+test, critic read+diff); the model is handed only fitting tools; subset recorded in the run record. Proof = subset per role exact; out-of-subset call refused by name.
  - [x] Pareto bench reporting: bench summaries + Board trends gain a correctness-vs-cost frontier per model (pass@1 vs median tokens/cost, Pareto-optimal legs marked, cheapest good-enough callout). Proof = recorded-data frontier computed + rendered, RESULTS.md format updated.
  - [x] Own-work bench harvest: `ra bench harvest --repo <path>` turns small real commits (single-concern, tests exist) into bench tasks — parent commit as fixture, commit subject as task, verify = the commit's tests pass on solution / fail on parent (controls re-run; failures dropped with reason). Proof = 3 tasks harvested from the RA repo itself with controls green, listed by `ra bench plan --ownwork`.
  - [x] Family coverage fill (director addition): GLM/Kimi/MiniMax/DeepSeek/Qwen audited against live rankings; missing profiles added (incl. cheap/small Qwen volume variants — Qwen 4, Qwen 3.8, Qwen Coder line verified), smoke-gated, coder bench subset extended. Proof = coverage table in HARNESS_MATRIX.md, smoke green at the new count.
  - [x] Fake-Claude identity resolution (director addition): `--assume-model` flag + per-provider `identity` config resolve the harness for the assumed real model; suspicion heuristics (served id + gateway metadata) emit a labelled "suspected: <family> (inferred)" warning in probe output and `ra harness resolve`, never silently overriding. Proof = declared-claude + assume-qwen resolves the qwen profile labelled; planted-metadata suspicion fires; no flag + no suspicion = declared resolution unchanged.
- Must never: rework the approved Board design; add a framework or runtime dependency.

### P6.5 — Self-improvement loop
- Entry gate: P6.1 cadence running (two recorded refreshes) + daily cron invoking meta-watch with live sources. **Second half landed 2026-12-05**: the daily evolution crew invokes meta-watch live via `scripts/meta-watch-daily.ts` (first fetch 26 rows, delta=0); P6.5 still waits on the P6.1 cadence, and META_LOG landing remains the operator act until the loop's human gate is wired.
- Owner: RA itself (cron → workflows); the human gate is singular and explicit.
- [ ] Scheduled loop: daily cron runs `meta-watch` (live sources) → above-threshold movers emit matrix-refresh + profile-iterate candidates (P5.2 cadence) → `profile-iterate` drafts proposals → gate-dry + smoke → proposals queue for review. Every step leaves a run record; a failed step is a failed record, never a silent skip.
- [ ] **Human gate = apply-proposal only.** The loop may fetch, measure, draft, and gate-check unattended; it may never apply a profile edit, land a META_LOG entry, or spend beyond the pre-set lane ceilings without the operator act. `apply-proposal` remains the single human decision point, and it still requires the post-edit live gate PASS.
- [ ] Loop health surface: Board shows last loop run, candidates queued, gate verdicts pending — data addition on the approved Board.
- Proof standard: one full unattended cycle (fetch → candidates → proposal → gate-dry) with run records for every step, ending in a queued proposal awaiting apply; zero unattended applies (pinned by test: the loop's apply path is unreachable without the operator command).
- Must never: auto-apply; auto-land META_LOG entries; widen its own spend ceilings; treat fixture/recorded evidence as live.

### P8 — V1.0 Programme (director order 2026-12-08)

Director's words: "MAKE SURE ra at V1.0 is AS GOOD as many CLI coding tools, like open code and codex and claude code WITHOUT considering what model we are using... create as many harness to make them BETTER and smarter BUT we need a RELIABLE SOLID and bugfree and GOOD LOOKING CLI" + "make ALL TESTS to see all that you can improve". Model-agnostic parity: the harness, reliability and CLI quality carry the claim, not the model behind it.

- [x] W1 AUDIT vs OpenCode / Codex / Claude Code (live sources): feature matrix — CLI UX (help, completions, exit codes), TUI (streaming, diffs, approvals, themes), tools (edit/search/bash/subagents), permissions/sandbox, sessions/resume, MCP, skills/plugins, config, model switching, cost display, error surfaces. Every gap a ROADMAP item rated blocker/major/minor. Output: docs/V1_AUDIT.md. **DONE 2026-12-08** (`docs/V1_AUDIT.md`, HEAD d1f429e; audited vs OpenCode v2, Muse Code 1.4.x as tasked + Codex cross-checks, Claude Code 2.1.336): **5 blockers · 12 majors · 10 minors**. Verdict: runtime ahead (harness matrix, hybrid ladder, tribunal, Legion, Board), front door behind. Gap sub-items below; minors grouped as one item.
  - [x] **W1-B1 [blocker] Interactive approvals UX** **DONE 2026-12-09 (W4):** `ApprovalBroker` (ask/auto/read-only/plan modes; once/session/always-prefix; persisted bash-prefix + tool rules; headless fail-closed BY NAME with unblock text — root cause was capability-level ask exclusion, fixed in `permission.ts`); TUI modal + CLI readline surface + HookRuntime `onCheckAsk` wired to the same broker; `/mode` switches live. Tests: `approvals.test.ts` (broker + scripted-provider prompt flows, headless no-write). Residual: approval events recorded in broker log + NDJSON tool events; no interactive approval prompt inside the Board UI yet. — `ask` currently silent-denies (`canRunTool` without `onAsk`, `ra/src/agent.ts:657`). *Proof:* TUI prompt (once / always-prefix / reject) wired through `onAsk`; prefix rules persist to config; mode surface (plan/ask/auto-edits/read-only) switchable in TUI; headless = deny-by-default + explicit auto-approve flag; approval events in NDJSON + Board; tests pin prompt flow, persistence, and fail on the old silent-deny.
  - [x] **W1-B2 [blocker] Session continuity** **DONE 2026-12-09 (W4):** `--continue/--session/--fork` launch; `ra session list|show|fork|rewind|redo|import|export|delete`; TUI `/fork /rewind /redo`; rewind restores file state via named checkpoints (created-after-mark files deleted, redo restores them); atomic save (tmp+rename) + `.bak` recovery. Tests: `sessions-v2.test.ts` (fork independence, rewind restoration, redo, corrupt-store recovery, crash marker). — `--continue/--session` launch, fork, rewind-to-message (code + conversation), redo, import. *Proof:* each verb works TUI + CLI; session writes atomic (tmp+rename); corrupt store recovers with named error, never a launch crash; tests pin fork independence, rewind file restoration, redo, corrupt-store recovery.
  - [x] **W1-B3 [blocker] Pre-apply diff review + plan approval** **DONE 2026-12-09 (W4):** edit previews never touch disk; review mode gates write/edit/multi_edit/apply_edit per file (accept/reject/session-auto) after permission + PreEdit hooks (order test-pinned); plan mode: thoth proposes → gate (approve/edit-via-$EDITOR/reject) → execute; `/plan` + `--plan/--approve-plan`; `/diff` stays, now line-numbered. Tests: `plan-edit-review.test.ts` (rejected edit never touches disk, plan gate fail-closed by name). — edits wait for review in approval modes; plan mode produces a reviewable plan artifact with approve→execute. *Proof:* no file write before approve in gated modes (test-pinned); accept/reject per file (hunk if feasible); plan artifact editable/rejectable; `/diff` stays as post-hoc view.
  - [x] **W1-B4 [blocker] Headless flag contract** **DONE 2026-12-09 (W4):** `--model/--agent/--max-turns/--max-budget-usd/--prompt-file`+stdin/`--session|--continue/--allowedTools/--permission-mode/--auto-approve/--edit-review/--effort/--plan/--output-schema/--bare/--config K=V`; exit codes per `docs/EXIT_CODES.md` (cap→5, schema violation→1 with JSON paths, usage→2); budget caps now price from config overrides. Tests: `headless-flags.test.ts` spawn suite vs dual-protocol fake gateway (10/10). — `ra run` gains `--model/--agent/--max-turns/--max-budget-usd/--prompt-file` + stdin prompt/`--session|--continue/--allowedTools` + permission mode/`--output-schema/--bare`. *Proof:* spawn tests per flag incl. cap-exceeded exit 5, schema-conforming final JSON, bare-mode config isolation; NDJSON + exit contract unchanged.
  - [x] **W1-B5 [blocker] Model + effort switching** **DONE 2026-12-09 (W4):** `--model` on run + TUI launch, picker over 118 harness profiles + Ollama catalog, switch persists to session config and survives restart; `--effort low|standard|high` + `/effort`, mapped per profile in `effortFor`, shown in status line + Board Band; unknown model = named exit-2. Tests: `model-effort.test.ts` (wire-pinned reasoning_effort/thinking), `headless-flags.test.ts` (unknown→2, effort on wire). — `--model` on `ra run`/TUI launch; TUI switch persisted, picker over catalog models; reasoning-effort control mapped to harness profile fields. *Proof:* switch survives restart; run honours `--model` with harness re-resolution; effort changes reach provider request (fake-gateway pinned); unknown model = named exit-2/4 error.
  - [x] **W1-M1 [major] MCP management** **DONE 2026-12-09 (W4):** `ra mcp list|status|add|remove|debug|auth` (auth writes `{env:VAR}` header template); status probes live servers and names down ones; TUI elicitation prompt wired (absent surface = decline by name). MCP-server-mode decision: RA is an MCP client; `ra ide` JSON-RPC stays internal (README scope note). Tests: `init-trust-mcp.test.ts` (add→list→probe round-trip on fixture server). — `ra mcp add|list|auth|debug`, connection-status surface, TUI elicitation prompt, MCP-server mode decision. *Proof:* add→list→call round-trip on a fixture server; status shows down servers by name; elicitation prompt test.
  - [ ] **W1-M2 [major] IDE integration** — *scoped out of V1.0 (2026-12-09): no IDE-parity claim; `ra ide` JSON-RPC documented internal in README V1.0 scope notes. Stays open for a post-V1.0 wave.* — installable VS Code extension (selection context, inline diff, session resume) or ACP server; JSON-RPC stub documented as internal until then. *Proof:* extension loads RA in a fixture workspace, sends selection, renders a diff; or ACP conformance run. (Becomes blocker if V1.0 claims IDE parity.)
  - [ ] **W1-M3 [major] Distribution** — *W4 progress 2026-12-09: `ra update [--apply]` (git ff-only, dirty-tree refusal) + `docs/INSTALL.md` (macOS/Linux one-liner, Windows WSL2 + native Bun with `ra/bin/ra.cmd` shim, sandbox consent disclosed). NOT done: packaged binary/brew/npm release + fresh-machine CI install proof — no CI in this environment; stays open.* — packaged release (binary or brew/npm), `ra update`/update check, Windows install path. *Proof:* fresh-machine install from package (not clone) on macOS+Linux CI; update check names new version; Windows path documented + smoke-tested or explicitly scoped out.
  - [ ] **W1-M4 [major] TUI input depth** — *W4 progress 2026-12-09: `config.keybinds` (ctrl+key → command), `$EDITOR` compose (ctrl+g + `/editor`), `!cmd` interpolation, `@file#L37-42` ranges, message queueing while busy — all landed. NOT done: image attach reaching provider payloads (paths render as placeholders; named in README scope notes) — stays open on that proof.* — `config.keybinds` in main TUI, `$EDITOR` compose, `!cmd` interpolation, image/file attach, `@file#L` ranges, message queueing while busy. *Proof:* keybind remap test; editor round-trip; attach reaches provider payload (fake gateway); queue delivers after turn ends.
  - [x] **W1-M5 [major] Sandbox depth** **DONE 2026-12-09 (W4):** per-host webfetch approval (`sandbox.hosts` allowlist, exact + `*.suffix`; unapproved host asks, headless denies by name); Windows = explicit unsupported-with-consent (`allow_unsandboxed`, test-pinned per platform); `ra permissions` discloses MCP/hooks run outside the sandbox. Tests: `front-door-misc.test.ts` host decisions + platform notes. — per-host network approval (proxy allowlist), Windows backend or explicit unsupported-with-consent UX, in-UX disclosure that MCP/hooks run outside sandbox. *Proof:* unapproved host blocked + named; approved host passes; Windows behaviour test-pinned per platform.
  - [x] **W1-M6 [major] Config trust & policy** **DONE 2026-12-09 (W4):** workspace-trust gate strips hooks/mcp/plugin from untrusted project overrides (named warning, `ra trust` to grant); published `docs/ra.schema.json` (drift-pinned, `$schema` on init); per-run `--config K=V` (secret-pattern keys refused); `/permissions` + `ra permissions` viewer with sources. Tests: `init-trust-mcp.test.ts`, `front-door-misc.test.ts`. — workspace-trust gate before project hooks/MCP/config execute; published JSON Schema (`$schema`); per-run `--config KEY=VALUE`; `/permissions` viewer. *Proof:* untrusted fixture repo loads no hooks/MCP until trusted (test-pinned); schema validates shipped examples; viewer lists rules with sources.
  - [x] **W1-M7 [major] Recovery verbs** **DONE 2026-12-09 (W4):** `/compact` (structured summary, plan preserved via compaction machinery); crash-mid-turn resume via session `inProgress` marker (saved pre-turn, named on relaunch, cleared on completion — kill-simulated test-pinned); usage-limit watchdog = pre-existing usage-aware lane pacing with reset display on the Board. Tests: `sessions-v2.test.ts` crash marker + compaction suites. — manual `/compact`, crash-mid-turn resume path, usage-limit retry-watchdog semantics. *Proof:* `/compact` shrinks context + preserves plan (compaction tests); kill -9 mid-turn → resume completes without duplicating writes; limit-wait caps and names reset.
  - [x] **W1-M8 [major] Subagent steering** **DONE 2026-12-09 (W4):** file-mailbox steering (`~/.ra/steer/`, `/steer`, `steerPoll` drains mid-run into the agent loop as steering notes); finished-subagent resume helper keeps prior output as context; per-subagent model pick via `modelOverride` threading (harness re-resolves). Tests: `front-door-misc.test.ts` steer mailbox (each note delivered once). — message/steer running subagents, resume finished ones, per-subagent model pick in TUI/Board. *Proof:* steer lands mid-run (tree event + transcript); resumed subagent keeps context; model pick re-resolves harness.
  - [x] **W1-M9 [major] Question tool + background bash** **DONE 2026-12-09 (W4):** `QUESTION` verb with TUI/CLI surfaces; headless auto-resolves by policy (first option / named decline, never hangs); `BASH_BG`/`BASH_POLL` with output polling, 16-job cap, kill semantics test-pinned. Tests: `front-door-misc.test.ts`, approvals/agent suites. — structured ask-user tool; background bash with output polling + completion notice. *Proof:* headless question auto-resolves by policy (never hangs); background job output retrievable; timeout/kill semantics pinned.
  - [x] **W1-M10 [major] Tool leftovers** **DONE 2026-12-09 (W4):** keyless DuckDuckGo-lite websearch (named key hint on failure); `LSPDEFS`/`LSPREFS` with labelled outline/grep fallback when no server runs; `/verbose` collapses tool output, `/thinking` toggles thinking blocks. Tests: `front-door-misc.test.ts` (DDG parse, LSP fixture defs/refs). — bundled websearch path (no key required, or provider-native search), LSP navigation tools (defs/refs), TUI tool-output verbosity toggle. *Proof:* search works keyless or names the exact key needed; LSP tool returns fixture defs/refs; toggle collapses tool output.
  - [x] **W1-M11 [major] Plugin/skill lifecycle** **DONE 2026-12-09 (W4):** `ra plugin validate|list` (broken fixture rejected by name; install/update via the pre-existing store import); skills slash-invocable with `$ARGUMENTS`/`$N` substitution; hook parity: `PermissionRequest` (blockable) + `Notification` events added — remaining Claude-33 delta is event-name coverage, documented in hooks. Tests: `init-trust-mcp.test.ts`, `hooks.test.ts`. — RA-native plugin install/list/update/validate, skills slash-invocable with `$ARGUMENTS`, hook-event parity review vs Claude's 33 (add PermissionRequest-class events or document the delta). *Proof:* fixture plugin installs, validates, fires; `/skill args` injects with substitution; validate rejects a broken fixture by name.
  - [x] **W1-M12 [major] Provider auth + `/init`** **DONE 2026-12-09 (W4):** documented key flow branch: `ra auth login|list` guided setup writing `{env:VAR}` templates (subscription/OAuth explicitly named unsupported); `ra init` scans the repo (languages, real build/test/run commands), writes config + `.ra/project.json` + generated AGENTS.md, idempotent. Tests: `init-trust-mcp.test.ts` (AGENTS.md names fixture commands). — subscription/OAuth login flows for cloud providers (or documented key flow with guided setup), `ra init` generates AGENTS.md from a repo scan. *Proof:* login flow completes against a fake OAuth provider; generated AGENTS.md names real build/test commands from the fixture repo.
  - [x] **W1-m [minor, grouped] Polish bundle** **DONE 2026-12-09 (W4):** landed + test-pinned: PowerShell completions (generated from help registry), `diff_style` config (stacked/side-by-side), statusline template config, `ra github install` wizard (writes `/ra` workflow), turn-complete notifications (pre-existing, verified), thinking-visibility toggle. Scoped out + named in README V1.0 scope notes: share links, desktop/web coding surface (Board is the visual surface), voice input. `doctor --no-color` + user theme files not landed (named residual). — PowerShell + dynamic completions; doctor `--no-color`; user theme files + `diff_style`; provider-plan usage view + statusline config; share links (privacy-reviewed); `ra github install` wizard; desktop/web coding surface decision (build or explicit non-goal); voice input decision; turn-complete notifications verified; thinking-visibility toggle (with W1-B5). *Proof:* each landed item test-pinned; scoped-out items named in README/CHANGELOG so the V1.0 claim stays honest.
- [x] W2 RELIABILITY SWEEP (LANDED 2026-12-09: ra 1563/0, CLI fuzz 298 cases 47→0, 12 store-corruption + 8 provider-chaos classes pinned, stress bounds, Board narrow fixes; test.sh E2E unproven in VM — needs live Ollama/keys): ("ALL TESTS"): full suites ra+anubis+smoke+cli-smoke+test.sh; CLI fuzz (every command --help, bad flags, missing args, malformed config, corrupt stores); chaos (provider 500s/timeouts/malformed streams/empty replies mid-task); TUI/Board screenshot QA narrow+wide. Every defect fixed + pinned by a test that fails on old behaviour. Zero known crash paths at close.
- [x] W3 HARNESS MAXIMISATION (LANDED 2026-12-09: 20/20 served ids exact/alias, 118 profiles, smoke 5672/5672, 14 dialect cases, fire list benchmarks/V1_FIRE_LIST.md; captain live cells pending): every gateway-served family (glm, bonsai, qwen, kimi, minimax, deepseek, nemotron, mistral...) has a tuned profile or a queued live cell; per-family repair dialects (tool-call wrappers, XML, JSON drift); context/compaction tuning per context size; effort defaults per role. Live fire list prepared for captain: profile vs generic TB+Pro, regression-gated.
- [x] W4 CLI/TUI POLISH: **DONE 2026-12-09:** ink/stone/brass terminal language — aligned tables (`formatTable`), line-numbered diffs with context (stacked + side-by-side), spinner with elapsed on stderr, errors end with next-step hints (`hintForError`), `ra init` first-run, completions verified by test, unexecutable-rate wired into bench summary + Board trend (labelled proxy). Screenshot proof: `docs/assets/ra-w4-{approval,plan,diff-review,init,help,board}-2026-12-09.png`. Egyptian ink/stone/brass language in terminal — help formatting, tables, spinners/progress, diff rendering, error messages with next-step hints, `ra init`/doctor first-run, shell completions verified. Screenshot proof (TUI + Board).
- [ ] W5 V1.0 GATE (IN PROGRESS 2026-12-11: fresh-clone proof 1635/0, CHANGELOG.md written; NVIDIA wave complete 8/8 with 0/5 tuned earned — iteration-2 repairs landed 2026-12-11 (TOOL:/bold-verb dialects, completion-repair bound, kimi retry raise, minimax search-replace pacing, laguna token discipline, nemotron aggressive repair; ra 1653/0, anubis 394/5skip/0, smoke 5672/5672); remaining = captain re-gates per benchmarks/ITERATION2_FIRE_LIST.md (≥4 tuned families) + hybrid 900s, then version 1.0.0): release criteria — all suites green; audit blockers zero; live tuned cells for ≥4 families; hybrid 900s re-fire evidence; docs complete; install path clean (`ra` runs from fresh clone); CHANGELOG. Version 1.0.0 only when the gate passes. Repairs landed ≠ tuned earned.
- Constraints: zero runtime deps stays; no paid API spend by crews (captain fires live); recorded vs live always labelled with provenance; PROVISIONAL where the director's silence leaves a choice.

## P9 — Web UI + Native Skills (director order 2026-12-13)

Director's words: "use skills like de slop and others to IMPROVE The web UI make it VERY nice and like a simple starter at vibe coder will use our software, and also advanced for people that know how to work with AI, also make skills like promptup NATIVE for RA, make this NON STOP and MAAAAAAAAAAANY tests so that we can have a good software". Two audiences, one Board; skills built into RA itself; evidence-gated like everything (P7 law: local first, tools before tokens, no simulated metrics — every number on screen from real stores). Zero-dep vanilla stays (Bun + SSE + vanilla TS). Ink/stone/brass identity kept (director-approved 2026-12-04), elevated: real type hierarchy, spacing system, no purple gradients/glassmorphism/emoji icons (drawn SVG/CSS marks), body-text contrast readable (dim-brown weakness judged 2026-12-13), hieroglyphs with graceful fallback, reduced-motion respected, narrow viewport first-class. Director eyeball is the craft gate; crew eyeball provisional.

### P9.1 — Board starter mode (default for new users)
- [x] **DONE 2026-12-13 (wave 1):** starter composer/templates/PromptUp button/plain status/stop+undo/teaching empties; jargon-absence + hostile-starter cases test-pinned; screenshots `docs/assets/ra-board-p9-starter{,-narrow}-2026-12-13.png`. Residual closed same day by queue #1 below (real Run/Stop + approval surface).
- Big friendly composer ("What do you want to build?"), starter templates/examples, one-click run, plain-language status (no lanes/harness/pass@1 jargon without plain-English labels), human-words progress, readable results + diffs, obvious stop/undo, teaching empty states. PromptUp button in composer (P9.4). *Proof:* render tests (empty/populated), hostile starter QA pinned (empty prompt, huge prompt, offline, no models configured), desktop+narrow screenshots.
### P9.2 — Board advanced mode + de-slop pass
- [x] **DONE 2026-12-13 (wave 1):** sections+nav, Ctrl+K palette (15 commands), skills registry, contrast computed in test (13 pairs ≥4.5:1), no-emoji/no-external-URL scans, narrow rules; screenshots `docs/assets/ra-board-p9-advanced{,-narrow}-2026-12-13.png`.
- Full Board power reorganised (Band, tree-128, MoA/swarm, harness matrix + gate, bench trends/Pareto, intelligence, usage lanes, providers, workflows, checkpoints/diffs), keyboard-first command palette in web, dense but legible, Band narrow-truncation residual dead. *Proof:* render tests per section, SSE/auth regressions green, contrast ratios computed in test, focus order + aria labels pinned, desktop+narrow screenshots.
### P9.3 — Mode toggle
- [x] **DONE 2026-12-13 (wave 1):** header toggle both modes, localStorage `ra-board-mode`, `?mode=` override server-rendered.
- Obvious starter/advanced toggle, persisted (localStorage + server pref if trivial); neither mode hides the door to the other. *Proof:* toggle + persistence tests, screenshot both modes.
### P9.4 — Native skills system
- [x] **DONE 2026-12-13 (wave 1):** bundled `ra/skills/` + user + project (`.ra/skills` added), precedence + malformed-refusal-by-name, `ra skills list|show|run|new`, TUI `/skills` + palette, Board cards/registry via `GET /api/skills`. 52 tests.
- Bundled skills in repo + user `~/.ra/skills` + project `.ra/skills` (extends existing SKILL runtime in `ra/src/skills.ts`); folder per skill, `SKILL.md` frontmatter (name, description, when-to-use), optional scripts. Loader, registry, `ra skills list|show|run|new` CLI, TUI slash surfacing, Board skills panel (starter friendly cards / advanced full registry). Context injection only when relevant (low-context law), provenance labelled. *Proof:* loader/registry/CLI tests, precedence + malformed-skill refusal by name, injection-scope test.
### P9.5 — PromptUp (flagship native skill)
- [x] **DONE 2026-12-13 (wave 1):** `ra/src/promptup.ts` deterministic local rules + injected-polish fallback, Board composer before/after, TUI `/promptup` overlay, `ra promptup` CLI. 45 golden + 5 CLI tests; detail-preservation + idempotence pinned.
- One-click prompt improvement in Board composer, TUI, and `ra promptup "..."` CLI. Local-first deterministic rewrite rules (structure, context, constraints, acceptance criteria); small-model polish when available; never silently replaces — before/after diff, user accepts/edits; teaches in plain language (what changed and why). *Proof:* golden-case transform tests, no-silent-replace test, offline/no-model behaviour pinned.
### P9.6 — Seed bundled skills
- [x] **DONE 2026-12-13 (wave 1):** promptup, de-slop, plan-first, test-first, debug-loop, ship-it bundled with when-to-use frontmatter; loader/trigger/render tests in skills-native suite.
- promptup, de-slop (UI/code anti-slop review), plan-first, test-first, debug-loop, ship-it (verify+commit+push checklist) — written to de-slop quality, each with loader/trigger/render tests. A skill claiming an effect needs a test; no simulated metrics.
### P9.7 — Tests, many (director)
- [x] **DONE 2026-12-13 (wave 1):** +175 tests (skills 52, promptup 45+5, board-p9 36, tui-p9 31 + registration); full suites ra **1846/0** (133 files), anubis **394/5skip/0**, harness smoke PASS. Baseline 1671 (6 load-timeout fails under crew contention).
- Unit + integration: skills loader/registry, promptup goldens, Board render (starter/advanced × empty/populated × narrow), SSE/auth regressions, CLI surfaces, a11y basics (contrast computed, focus order, aria). Full ra/ + anubis suites green before close-out; exact numbers reported.
### P9.8 — Docs
- [x] **DONE 2026-12-13 (wave 1):** docs/WEB_UI.md + docs/SKILLS.md current, CHANGELOG entry, screenshots committed. Director eyeball = craft gate, still owed.
- `docs/WEB_UI.md` + `docs/SKILLS.md` current; ROADMAP checkboxes ticked with proof; CHANGELOG entry.
### P9 queue (non-stop loop picks top-down after wave 1)
- [x] Board run execution route: **DONE 2026-12-13 (loop iteration):** starter Run/Stop wired through session/permission machinery — `BoardRunManager` runs the real pipeline, broker forced `ask` (web never auto-approves, PROVISIONAL), Board approval panel (once/run/always/no, diff preview, 15-min deny timeout), busy 409, stop denies+cancels, snapshots redacted/capped, session recorded. 17 new board-run tests (scripted executor, recorded lane), full ra 1884/0 (137 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-run-approval{,-narrow}-2026-12-13.png` (scripted approval state, labelled). Residual: no live model run from Board yet (director's first Run is the proof); Undo still terminal `ra undo`.
- [x] TUI parity polish for skills/promptup: **DONE 2026-12-13 (loop iteration):** palette entries already landed wave 1; PromptUp overlay now a real unified diff (− your words · + improved, hunks, real +/− stats, success/error colours), body scrolls (↑↓/pgup/pgdn/wheel) with accept/keep pinned — fixes huge drafts pushing the decision off-screen; diff capped 600 lines/side, labelled; /skills gains selected-skill detail pane (description + when, wrapped). +3 tui-p9 tests (34/0 scoped; full ra/tests 1866/0 across 134 files — note queue-#1's 1884 counted 3 benchmark-solution files outside ra/tests; anubis 394/5skip/0); screenshots `docs/assets/ra-tui-promptup-diff{,-narrow}-2026-12-13.png` + `ra-tui-skills-detail-2026-12-13.png` (scripted frames from real overlay code + local engine, labelled).
- [x] Onboarding persistence: **DONE 2026-12-13 (wave 1):** root cause was stale-snapshot prefs save wiping `onboarded`; merge-on-save atomic prefs (`ra/src/tui/prefs.ts`), theme-step confirm persists immediately, pinned in tui-p9 tests. TUI contrast fixed same wave (Pharaonic muted 1.47:1 → 4.70:1, all 11 themes ≥4.5:1).
- [x] More bundled skills: **DONE 2026-12-13 (loop iteration):** refactor-safe, review-diff, docs-writer, release-notes, perf-hunt bundled in `ra/skills/` (11 total), same frontmatter/section contract, each evidence-gated (load-bearing rule pinned by name in tests; distinctness, $ARGUMENTS render, malformed-project-copy refusal with no bundled fallback, valid-copy shadow without duplication, CLI run/show). Scoped skills 89/0 (was 84/0), full ra/tests 1892/0 (137 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-wave2{,-narrow}-2026-12-13.png` (Board registry live from daemon, all five visible as bundled; crew eyeball provisional). Residual: registry name column wraps mid-word on desktop (pre-existing table layout, not this slice).
- [ ] Board: session transcript viewer polish, approval prompt inside Board (W1-B1 residual), workflow run launcher from starter mode.
- [ ] PromptUp: per-project prompt memory (learns repo conventions from AGENTS.md), A/B evidence vs raw prompts on bench tasks.
- [ ] Skills marketplace/import (validate-then-install, provenance shown), skill usage telemetry on Board (real counts only).
