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
- [x] MoA cost price-table freshness (**DONE 2026-12-17**, `2b3e395`): cost figures are price-table derivations (P5.6 residual) — refresh cadence + staleness label when the table ages past a threshold; proof = Board shows table date + stale state pinned by test. **Evidence:** `anubis/src/cost.ts` table now carries `PRICE_TABLE_AS_OF=2026-11-10` (PROVISIONAL: last date repo evidence shows a price entry added/changed, git blame — core entries 2026-11-07; NOT a provider re-verification claim) + `PRICE_TABLE_STALE_AFTER_DAYS=30` (PROVISIONAL threshold; refresh cadence = re-verify entries against provider pricing and bump AS_OF in the same commit). `priceTableFreshness()` states fresh/stale/future/unknown — missing/invalid/impossible/future dates never read as fresh. Surfaces: Board Band task-cost sub-line (compact `prices 2026-11-10 · stale 37d`, server + SSE client), providers cost note (full label with age/threshold), starter latest-result plain-words date + rough-guide warning, workflow cost label (advanced exact + starter plain), CLI `ra cost` report/session lines. No prices changed, no paid runs. `ra/tests/price-table-freshness.test.ts` 11/11 (boundary day-30 fresh/day-31 stale, future, invalid corpus, empty cost data bare, Board+workflow+CLI labels); negative control stale-neutered 6 fail; scoped neighbours 96/0; full ra offline (temp HOME) 4045 pass / 7 fail / 4052 across 268 files — fails all outside slice and solo-proven: REPOMAP+WEBSEARCH contention timeouts (solo green), pack-inventory temp-HOME ×2 (solo real-HOME 7/0), tmp-leak (own mkdtemp, fixed to tracker, solo green), SSE-cap (solo green), brand-inventory (regen in close-out); anubis offline 385 pass / 2 skip / 0 fail. Captures `docs/assets/ra-board-price-table-freshness{,-narrow}-2026-12-17.png` (live daemon, advanced Band, stale label asserted in rig, narrow overflowX false; crew eyeball provisional, director eyeball owed). Residuals: prices themselves still unverified since 2026-11-10 — the stale label is the honest state until a refresh slice re-checks provider pricing; config price overrides carry no per-override date (table date still shown); MoA CLI estimate lines rely on Board/CLI-cost labels, no per-line date.
- [x] Trend live-data density: sparklines with ≥5 live points get min/max annotations; proof = seeded 5-point live trend renders annotations, recorded points stay grey. **DONE 2026-12-17** (`3e822f6`): `trendRangeAnnotation()` in `ra/src/server/web.ts` — at ≥5 finite LIVE values per metric the trend cell gains a violet mono `live range pass 40–90% · tok 700–1.2k` line under the last-point label; recorded points never count toward the threshold and never widen the range (grey dots/segments untouched); equal min=max collapses to `flat` per metric; NaN/Infinity values neither count nor print, and one poisoned metric omits only itself; pass display clamps to the sparkline [0,1] domain. Harness note names the 5+ rule. `ra/tests/trend-range-annotation.test.ts` 11/11 (empty/<5, all-recorded dense, mixed recorded extremes, flat, NaN/Inf, huge, seeded Board render with recorded extreme + 5 live); negative control pre-fix export absent (0 pass/1 fail); scoped neighbours 36/0; full ra offline (temp HOME) 4060 pass / 3 fail / 4063 across 269 files — fails all outside slice: pack-inventory temp-HOME ×2 (solo real-HOME 7/0), brand-inventory (regen in close-out); anubis offline 385 pass / 2 skip / 0 fail. Captures `docs/assets/ra-board-trend-range{,-narrow}-2026-12-17.png` (seeded daemon, advanced harness row, annotation + recorded-grey dots asserted in rig, narrow overflowX false; crew eyeball provisional, director eyeball owed). Residuals: annotation is cell text under the sparklines, not in-SVG labels (64px spark too small for legible in-chart text — PROVISIONAL craft call); range covers the retained ≤12-point trend window, not all history; unexecutable-rate range not annotated.
- [x] Narrow tree view: 128-node tree at 420px (Band fixed in P5.5; tree unproven narrow) — proof = 420×800 capture with 0 clipped node labels, rig-asserted like the Band fix. **DONE 2026-12-17** (`9cbc9dd`): rig reproduced first — seeded 128-node running chain (max depth, long + unbroken labels) clipped 271/384 labels at 420px and 153/384 on desktop (per-level indent accumulated past the viewport from ~node 36; unbroken labels never wrapped on desktop). CSS-only fix, same DOM both render paths: indent stops accumulating past 4 levels narrow / 8 desktop (guide border stays), task/model/status labels wrap anywhere at every width. Rig after: 128 nodes, 0 clipped, no overflowX at 420×800 and 1440px, 0 console errors. `ra/tests/board-tree-narrow.test.ts` 5/5 (128 render + open branches, indent-cap pins, wrap pins, hostile escaped, empty honest; pre-fix negative control 2 pass/3 fail + rig 271 clipped); scoped neighbours 20/0; full ra offline (temp HOME) 4043 pass / 4 fail / 4047 across 267 files — fails all outside slice: offline-registration (fixed same slice, solo green), pack-inventory temp-HOME ×2 (solo real-HOME green, combined solo 15/0), brand-inventory (regen in close-out); anubis 394 pass / 5 skip / 0 fail. Captures `docs/assets/ra-board-tree-narrow-2026-12-17-{desktop,narrow}.png` (live daemon seeded chain; crew eyeball provisional, director eyeball owed). Residual: past the indent cap, deep levels share one guide line — depth beyond 4/8 is read from branch nesting, not indent (PROVISIONAL).
- [x] Blank-reply loop guard (2026-12-05 meta-watch, live evidence): a provider content filter blanking every reply made Fable 5.2 retry to the 2-hour limit on Kaggle's Verified board (98.9% of finished tasks, ranked 9th at 87.8%). RA's loop must classify consecutive empty/blank completions as a provider-side failure class: bounded retries, then fail over or stop by name — never blind-retry to the wall clock. Proof = recorded-lane test with a scripted blank-reply provider: run stops/fails over inside the bound with the failure class named in the record. **Classification half LANDED 2026-12-06** (`5a26d28`): bench `provider-error` class (502/chatStream/DOCTYPE/zero-token death) + clean pass@1 — RA's own wave supplied the live evidence (qwen4 120/120, opus pro 16/16). **Runner half LANDED 2026-12-07**: typed `blank-reply` provider-error kind (`blankReplyError`/`isBlankReplyError`, incl. client-layer empty-payload conversion); consecutive-blank streak in the task loop with bound `BLANK_REPLY_BOUND=3` (PROVISIONAL) — below bound bounded transient retries, at bound non-retryable → fallback walk or named stop; healthy completion and fallback picks reset the streak; every blank fingerprinted `provider-error` in the run record, fallback reasons name the class, `TaskResult.blankReplyGuard` carries bound/replies/maxStreak. Proof = `ra/tests/blank-reply-guard.test.ts` 5/5 (always-blank fails over at exactly 3 primary calls with class named; no-fallback stops by name at 3 calls; blank,blank,healthy resets and never trips). Residual: MoA synthesis blank has no streak guard (single bounded call, class naming only via client errors).
- [x] Signed plugin verification (2026-12-05 meta-watch): Codex 0.174 verifies digest + signature of signed plugin archives before extraction; Claude Code 2.1.337 installs plugins from a git address. RA plugins install unsigned. Scope: manifest digest pinning for git-installed plugins (verify before load, mismatch refuses by name). Proof = tampered-archive fixture refused, intact archive loads, both pinned. **DONE 2026-12-17** (`6f2a480`, digest-pinning half; publisher signatures remain open below): RA has no git-clone plugin install, so pinning lands on its real surfaces. New `ra/src/plugins/digest.ts` deterministic tree pin `sha256:<hex>` (sorted POSIX relpaths, per-file sha256; `.git/` excluded by name so git-installed plugins digest stable across fetch/gc; symlinks/non-regular files refused by name, never followed; PROVISIONAL caps 4096 files / 64 MiB). (1) Declared pin: plugin.json `"digest"` verified in `ra plugin validate` before load — mismatch is a named error (exit 1), malformed pin an error, absent pin an unsigned warning carrying the exact pin to paste; the pin covers canonical plugin.json-minus-digest so manifest tampering (entry/hooks) breaks it too; CLI prints computed digest + verified/MISMATCH/unpinned. (2) Import pins: `ra plugins import` records originDigest + targetDigest + hookDigest in ~/.ra/imports.json (uncomputable pin reported by name, declarative import still proceeds); new `ra plugins verify [name]` re-checks installed bytes — ok/mismatch/missing/unpinned(legacy, never ok)/no-files, exit 1 on mismatch or missing; list-imported shows pin. (3) Runtime gate: hook-shim refuses hookDefs whose import-time pin no longer matches, by name — tampered hook commands never run; legacy unpinned records still load (PROVISIONAL compat, flagged by verify). Honest scope: a pin detects tampering vs pin time, it is not a publisher signature — whoever rewrites files + pin store can re-pin; Codex-style archive signatures stay queued. Proof: `ra/tests/plugin-digest.test.ts` +14 (registered offline; tampered payload + tampered manifest refused, intact pinned loads, symlink/caps/malformed hostile, import pin→tamper→missing states, hook gate refuse-by-name, legacy compat; negative control pre-fix 0 pass); scoped plugin suites 61/0 (baseline 47/0); hand-edited-hookDefs tests in plugin-runtime + parity-conformance now re-pin like a re-import (conformance solo 30/0); capture `docs/assets/plugin-digest-2026-12-17.txt` (unpinned→pinned→tampered exit 1). Full ra offline list temp-HOME 2 chunks 2,599+1,993 pass / 2 skip — fails all outside slice and solo-proven: pack-inventory temp-HOME x2 (real-HOME 7/0), WEBSEARCH 5s flakes x2 (solo 16/0), brand-inventory drift (regen, solo 12/0), conformance hook-edit (fixed above) -> effective 4,592 pass / 2 skip / 0; anubis full 410 pass / 5 skip / 0 across 43 files. Residuals: publisher/archive signatures, install-source policy (line 523 item), legacy unpinned hook records load until re-imported.
- [x] Shadow-mode hook verdicts (2026-12-05 meta-watch): Devin's Autoapprover shadow mode posts per-rule verdicts without approving — a trust ramp for blocking hooks (P4.8). Scope: hook config `mode: shadow` records would-block verdicts in the run record/Board without blocking. Proof = shadow hook on a would-block call records the verdict and the call proceeds; enforce mode still blocks. **DONE 2026-12-16 via P9 638 below** (native hooks; imported plugin hooks remain enforce/opt-in only).
- [x] Cross-harness session import (2026-12-05 meta-watch): Grok Build (ex-Cursor) imports Claude Code settings and resumes Claude Code/Codex sessions. Scope: `ra session import` reads a foreign harness's settings/session transcript into an RA session (read-only, named field mapping, unknown fields dropped by name). Proof = fixture foreign session imports with transcript + settings mapped, original untouched. **DONE 2026-12-17** (`03a5c77`): `ra session import` auto-detects Claude Code + Codex JSONL transcripts (--from claude-code|codex pins the shape, bad value exits 2) beside RA exports. New `ra/src/server/foreign-session.ts` read-only parser (text in, never opens/writes the source — sha256 byte-identical pinned by test): named field mapping (cwd/sessionId/model/permissionMode+approval_policy->ask|auto|plan, summary->system, tool_use/function_call->[tool call: name], tool_result/function_call_output->[tool result], developer->system, timestamps), unknown fields/blocks/line-types dropped BY NAME in the report (CLI text + --json `foreign` block), sidechain/reasoning/thinking dropped by name, secrets redacted before landing, 200-message + 100k-char caps truncate by name, id collision gets fresh id, hostile/empty/garbage refuse by name. Proof: `ra/tests/foreign-session-import.test.ts` 8/8 (both fixtures transcript+settings mapped, original untouched, RA export unchanged, hostile, redaction, huge, unknown permission never guessed; negative control parser-neutered 6 fail), scoped neighbours 23/0, full ra offline temp-HOME 3 chunks 4169 pass/4 fail — fails solo-proven outside slice (pack-inventory temp-HOME x2 real-HOME 7/0, WEBSEARCH flake solo 16/0, brand-inventory drift regen in close-out) -> effective 4173/0 across 278 files; anubis full 410 pass/5 skip/0 (43 files). Capture `docs/assets/foreign-session-import-2026-12-17.txt`. Residuals: settings files proper (Claude settings.json / Codex config.toml) not imported — settings mapped are the ones transcripts carry; line 515 portable-context extends this (foreign skill/plugin fixtures + RA skill export still open).
- [x] Matrix-refresh candidates from the 2026-12-05 live snapshot + meta watch (offline, smoke-gated via workflows/matrix-refresh.ts): `jev-1.13` + `jev-1.14` (Typesafe — usage #17/#18, new family, no profile), `qwen3.5:9b` (local-small; 89.4 tok/s M4 Max but Epoch TB 9.2% — profile must pin the terminal-weak caveat). Proof = profiles land through the smoke gate (2197→new count), matrix doc rows carry the evidence.
- [x] Matrix-refresh wave 2026-12-06 (meta-watch delta=4 + release sweep): profiles `step-5` (StepFun 600B/27B, $1.00/$2.70, AA 40.4), `minimax-m4` (2.74T/66B, $0.80/$3.10, Index 70.0 #22), `flint-1.1` (free coder MoE 39.8B/2.5B — profile must pin the context-floor finding: 15.6% field format failures below 64K ctx), `solar-mini-4.5` (promo $0.01/$0.04 through 15 Dec — bench inside the window), `tinsel-alpha` (stealth tool-call specialist); evidence refresh `mimo-v2.6-flash` (usage 25→21) + `ergo-1.0` (usage #23 week one, TB 33.9%); `qwen4-35b-a3b` caveat pin (AA TB 21.2% — volume/chat-coder until RA bench refutes). Proof = profiles land through the smoke gate (3417→new count), HARNESS_MATRIX.md rows carry dated evidence tiers, coder-first subset extended where served. **LANDED 2026-12-06**: +minimax-m4/flint-1.1/tinsel-alpha (112 profiles, smoke 3515/3515), step-5/solar-mini-4.5 already profiled (evidence refreshed in place, solar family generic→upstage), mimo/ergo/qwen4/bonsai notes refreshed. Coder-first subset unchanged (new profiles unserved by feverdream; Flint local bench rides P6.3 LAN lane).
- [x] Fail-closed unchecked actions (2026-12-06 meta-watch; EXTENDED 2026-12-08; **landed 2026-12-08**): when a permission/hook check cannot run (classifier unreachable, hook error, unparseable shell under deny policy), the run stops by name with a nonzero exit — "unable to check" never becomes "allow" (Claude Code 2.1.337 exits 1/`is_error`; Codex `onFailure: block`). 2026-12-08 extension: Claude Code 2.1.339 / Agent SDK `askWhenAutoModeCannotCheck` adds the second meta shape — route to the human (canUseTool) instead of refusing where a human surface exists. RA shape: named stop by default; opt-in ask-mode on interactive surfaces; explicit opt-out env restores proceed-with-warning, labelled in the run record. Proof = fault-injection tests: broken checker → named stop + exit code, zero silent passes; ask-mode routes to the approval surface; opt-out proceeds with the label pinned. **Evidence (2026-12-08):** `ra/src/check-failure.ts` (`CheckUnavailableError` → exit 5; `RA_CHECK_FAILURE=stop|ask|proceed`, unknown value = stop); three cannot-check surfaces closed — blocking-hook unparseable verdicts fail closed (observers fail open, named), bash policy checks per shell segment (substitution/unbalanced quotes stop by name; `git status && rm -rf /` no longer rides a `git*` allow), malformed rule `paths:` globs stop by name (proceed keeps the rule active, labelled); cannot-check in the agent bash path rethrows past the tool-error catch so the run stops. `ra/tests/check-failure.test.ts` 18 tests incl. pre-fix negative controls; full ra suite 1474/0, anubis 394/0 (5 skip), `./test.sh` gate green (harness smoke 3515/3515). Residuals: ask-mode has no wired approval surface yet in headless paths (HookRuntime `onCheckAsk` seam ready; TUI wiring is the follow-up); redirections inside a segment remain the sandbox's job, not the policy matcher's.
- [x] Cache-boundary-aware routing + per-turn effort (2026-12-08 meta-watch): Copilot Fusion's AA Coding Agent Index win (60 @ $4.13/task vs Claude Code 58 @ $12.61) is a routing win — per-prompt model+workflow+effort choice, model switches only at cache boundaries so the prompt cache is never re-paid. RA's router switches at spawn/fallback granularity. Scope: Provider Mosaic/Legion routing gains (a) switch-at-cache-boundary rule (a mid-prefix model switch must justify its cache re-pay in the run record), (b) per-turn effort tiers on the runner (cheap turns stay cheap without a respawn). Proof = recorded-lane bench: cost/task drops measurably vs spawn-granularity routing with zero pass@1 regression; a forced mid-cache switch is named in the run record.
  *Done 2026-12-17 (loop iteration, `b2b1050`):* gap verified first — no cache-boundary logic existed anywhere (`grep cache.bound|per-turn effort` empty), effort was fixed per run, fallback switches recorded no cache cost. New `ra/src/cache-routing.ts`: `assessModelSwitch` (same-model/boundary free; mid-prefix switch refused by name with estimated re-pay unless a recognised justification — provider-failure/quota-exhausted/policy-denial/user-pin/escalation — hostile strings never count), prefix fingerprint (hash only) + chars/4 estimate, `classifyTurn`/`turnEffort` per-turn tiers (PROVISIONAL mechanical set: harness repair-rejection re-emit, TODO bookkeeping, BASH_POLL echo cap at low; never raises, explicit user --effort and leverage roles never capped). Wired in `agent.ts`: fallback events carry `cacheBoundary`/`cacheRepayTokensEst`/`switchJustification` (forced mid-cache switch named in run record), boundary state resets on compaction/prune, effort result carries `perTurn {turns, cheapTurns}`. Recorded-lane proof is fixture arithmetic, labelled not-live: `compareRoutingPolicies` replays supplied outcomes — re-pay 50,000→30,000 est. tokens vs spawn granularity, outcomes identical by construction, no pass@1 claim. +14 tests `ra/tests/cache-routing.test.ts` (registered offline); negative control refusal-neutered 3 fail, restored 14/0; scoped neighbours 35/0; full ra offline (temp HOME) 4209 pass / 3 fail / 4212 across 281 files — fails: brand-inventory (regen `--write` in slice) + pack-inventory ×2 temp-HOME, solo real-HOME rerun 19/0; anubis 401 pass / 2 skip / 0 fail. No visible surface changed, no screenshots. Residual: cheap-turn set is conservative by design — widening needs recorded evidence; router-level (pre-spawn) switch deferral uses the same assessor but Legion spawn choice is unchanged this slice.
- [x] Shared-surface service identity (2026-12-08 meta-watch): Cursor Cloud Agents multiplayer runs under team service accounts with per-steerer auth/attribution/billing and never loads personal secrets on shared surfaces. RA fleet runtime shape: runs launched from shared surfaces (Board remote, chat bridges) execute under a service identity; every steering input is attributed to its human in the run record; personal-secret env is not loaded into shared-surface runs. Proof = fixture shared run: two steerers attributed separately, personal-secret env absent by name, service identity stamped on the run record.
  *Done 2026-12-17 (loop iteration, `78f978e`):* gap verified first — no service identity/shared-surface concept existed, steer drain dropped `from`, agent labelled all steering "user", no personal-secret env scrub for shared runs. New `ra/src/shared-surface.ts`: `svc:<surface>` identity stamp (board-remote/chat-bridge, unknown surfaces refused by name), steerer normalisation (empty/huge/control/bracket-hostile handled; reserved service/system/svc:* names refused — no impersonation; legacy "user" refused where a named human is required), personal-secret env scrub by name (hook-scrub name family; operator-declared `serviceEnvNames` kept; values never recorded), frozen append-only steering attribution (cap 256 + counted overflow). Wiring: steer mailbox preserves attribution (`drainSteerNotes`, malformed lines dropped individually), `runTaskAgent`/`runFullDevTask` `sharedSurface` opt scrubs env before load and stamps `TaskResult`/`RunResult.sharedSurface`, conversation labels name each steerer, remote (non-loopback, auth-enforced) Board runs execute as `svc:board-remote` with snapshot identity/launcher/removed-names/attribution; loopback/local runs byte-unchanged. Docs `docs/SHARED_SURFACE.md`; brand inventory regenerated. Proof fixture (scripted fake provider, mocked+labelled): two steerers (ana/bruno) attributed separately in record + labels, personal-secret env absent by name, service identity stamped, secret values nowhere in record; hostile suite covers spoof/overwrite/empty/huge. `ra/tests/shared-surface.test.ts` 18/18 (registered in offline list); negative control scrub-neutered 4 fail; neighbours board-run+front-door-misc+offline-list-drift 43/0. Full ra offline in 35-file chunks under heavy fleet contention (load ~13): chunks 01–07 complete 3,637 pass / 23 unique fails, chunk 00 timed out partial (203 pass) with remainder solo-completed (366 pass; blank-reply timing fails + hybrid-live-lane timeout solo); solo reruns cleared most chunk fails (legion, daemon, board-skills-remove, tool-set, sessions-v2, headless, SSE-cap, brand-inventory green solo); residual solo fails named honestly: sessions --json spawn-buffer (known), two-daemons merge timing, pipeline-stability timeout, WEBSEARCH keyless, model-effort wire timing — none on the shared-surface path. Anubis offline 401 pass / 0 fail / 4 skip. No UI rendering changed (Board snapshot JSON additive only), no captures. PROVISIONAL: attribution records who the surface names, not authentication — per-steerer auth/billing remains future work; undeclared personal provider keys fail closed on remote runs (declare service credentials by name).
- [x] Write optimistic-concurrency + patch-move guard (2026-12-06 meta-watch; **DONE 2026-12-17**, `4be2879`): WRITE/EDIT refuse when the target changed since read (named reason), patch-move requires destination approval and refuses moves onto agent state, whole-file writes serialize against concurrent edits (Kilo/OpenCode). Proof = parallel-agent clobber test fails closed by name; single-agent flows unchanged (existing edit suites green). **Evidence:** `ra/src/write-guard.ts` per-session read fingerprints (sha256 of raw bytes, never mtime; null = read-as-absent) recorded by READ and by dispatch previews only when no READ baseline exists (approval window guarded, newer external change never adopted); WRITE/EDIT/MULTIEDIT/profile-EDIT refuse `stale-read refused (optimistic-concurrency)` naming created/deleted/changed-since-read with re-READ as the unblock; own writes re-baseline; baselines reset per agent run so parallel agents never share one. New MOVE verb: destination approval always via ApprovalBroker (prompt / mode-auto / named headless denial), agent-state destinations (.ra/.git/.agents/.codex, AGENTS.md/RA.md) and credential paths refused by name, existing destination never clobbered, stale source refused. Whole-file applies serialize per resolved path at dispatch (async mutex, sorted multi-lock for MOVE). PROVISIONAL scope: never-read existing files stay writable (fence recovery/generated files; preview still guards the approval window); MOVE capability rides `edit` (no new verb, whitelists keep working), builder/docs subsets gain `move`. `ra/tests/write-occ.test.ts` 15/15 (parallel clobber, stale edit/multiedit, created/deleted, preview-window, 2 MB binary byte-flip, move approval/agent-state/exists/stale, lock order/failure isolation); negative control guard-neutered 8 fail, pre-fix tree cannot import the surface. Full ra offline 4030 pass / 5 fail / 4035 vs baseline 4017/3/4020 at HEAD (delta = +15 new tests green; fails are pre-existing/environmental: 2× keyless-WEBSEARCH network timeouts, 2× sessions --json also failing at baseline, 1× brand-inventory tracked-file count fixed by the regen in this commit); anubis offline 385 pass / 2 skip / 0 fail. Residuals: bash-mediated writes (sed/heredoc) bypass fingerprints by design (sandbox/policy territory); cross-process agents on one tree rely on the stale check, not the in-process lock.
- [x] MCP resilience + supply-chain guard (2026-12-06 meta-watch; EXTENDED 2026-12-08; EXTENDED 2026-12-09): sessions start without waiting on slow MCP servers (saved tool lists, reconnect-on-call, gone servers dropped by name, 401 starts sign-in flow); one shared pooled connection per remote MCP server across sessions/subagents (OpenCode 2.5.0, Dec 9 — hundreds of per-session connections collapse to one, with per-session tool-list isolation preserved); URL-fetching MCP tools refuse loopback/private destinations and re-check redirects (PinePaper SSRF; MCPJungle CVE-2026-145359; MIOU fake-server stealer); MCP server versions pinned with a named staleness warning (reference servers v2.7.0 patched 32 advisories, 5 critical — an unpinned server is a silent supply-chain drift). Proof = dead/slow/auth-walled MCP suite: session starts in budget, tools reconnect or drop by name, SSRF corpus blocked by name, stale server version named at startup.
  *Partial 2026-12-18 (loop iteration, `25fa0db`):* gap verified — sequential load (10s/server), no budget/drop naming, redirects followed unchecked, serverInfo discarded, 401 generic. Now `loadMcpTools` loads in parallel inside one startup budget (default 5000ms PROVISIONAL), dead/slow/auth-walled servers drop BY NAME with diagnostics (401/403 = `McpAuthError`, sign-in guidance), tool lists capped 512/server by name; SSRF hop guard (`classifyMcpHost`/`assertMcpHopAllowed`/`fetchMcpGuarded`) refuses public->private (loopback/RFC1918/link-local/CGNAT/metadata/ULA/mDNS/encoded-IP/mapped-IPv6 corpus), https downgrade, and non-307/308 POST redirects on HTTP+SSE+OAuth-token fetches and SSE endpoint events (user-configured private servers still allowed); `versionPin`/`minVersion` config with serverInfo captured on all three transports, stale/pin-mismatch named at startup and in `ra mcp status`. `ra/tests/mcp-resilience.test.ts` 8/8 (fake-server suite: slow 3s + 401 + dead dropped inside 1200ms budget while healthy stdio loads, SSRF corpus, stale named); negative control guard+stale neutered 3 fail, restored 8/0; neighbours mcp+parity-wavee+init-trust 54/0. Full ra offline temp-HOME 4635 pass/2 skip/4 fail across 324 files — pack-inventory temp-HOME x2 (solo real-HOME green) + 2 contention timeouts (WEBSEARCH solo green; sessions-pagination hostile-window still timing out solo under fleet load ~4, unrelated surface, NOT proven green); anubis 410 pass/5 skip/0. No UI changed, no screenshots. **Item stays open:** saved tool lists and 401 auto-starting the sign-in flow remain.
  *Partial 2 2026-12-18 (loop iteration, pooled connection):* gap verified — `agent.ts` created+started+closed a fresh client per MCP call, bound to that run's `context.signal`; transports verified multiplex-safe (stdio/SSE demux by JSON-RPC id, streamable HTTP stateless). Now `McpConnectionPool` (`ra/src/mcp.ts`): one shared started client per server + sha256 config fingerprint (command/args/env or url/headers/oauth incl. resolved `tokenEnvVar` value hashed only — raw config/secrets never in keys/logs; spawn cwd/sandbox/read-only in fingerprint), reused across calls/sessions/subagents; config change retires+closes the stale client (after in-flight settle), never serves stale headers/env; allow/deny + capability checks unchanged in `agent.ts` on EVERY call (pooling shares transport, never permissions); pooled clients built WITHOUT any run signal — an abort rejects only that caller, underlying call may complete server-side, pool unpoisoned; PROVISIONAL no silent retry (a failing tools/call may have executed — executed exactly once, transport failure evicts+closes, NEXT call reconnects; JSON-RPC error response proves liveness, no evict); bounded pool 32 PROVISIONAL (LRU-idle evict, refuse-by-name when all busy); no idle timer PROVISIONAL, `closeMcpPool()` wired into daemon graceful shutdown; `loadMcpTools` startup budget/diagnostics unchanged (not pooled). `ra/tests/mcp-pool.test.ts` 11/11 (factory-injected fakes + real stdio fixture + agent allow/deny path: reuse/concurrent-first-call, config-change eviction, token rotation fingerprint, dead/start-failure eviction + next-call reconnect, no re-execution, abort non-poisoning, cap/LRU/refuse, close/reset); negative control pool-hit neutered 5 fail, restored 11/0; neighbours mcp+mcp-resilience+pool 31/0. Full ra offline temp-HOME 4246 pass/3 fail across 284 files — pack-inventory temp-HOME x2 (solo real-HOME 7/0) + brand-inventory drift (regen in close-out); anubis full 410 pass/5 skip/0. No UI changed, no screenshots. **Item stays open:** saved tool lists and 401 auto-starting the sign-in flow remain.
  *Partial 3 2026-12-18 (loop iteration, saved tool lists):* gap verified — `loadMcpTools` always live-connected (budgeted, but session start still waited on slow servers and dead servers lost their tools). Now persisted per-server tool-list cache (`ra/src/mcp.ts`, default `~/.ra/mcp-tool-cache.json`, `RA_MCP_TOOL_CACHE_PATH` override/`off`): keyed by server name + sha256 config fingerprint (hash only — raw config/env/headers/tokens never written; server-supplied descriptions/schemas secret-scrubbed + size-capped, atomic 0600 write, 512 tools/server, 64 servers, 4MiB file cap). Agent session start (`getMcpRuntime`) serves a fingerprint-matching fresh (7d PROVISIONAL) saved list immediately without connecting, then background-refreshes it; reconnect-on-call refreshes over the pooled connection (60s throttle PROVISIONAL, in-session list swapped, failure named never thrown into the call). Config change / stale / corrupt / oversize cache handled BY NAME with budgeted live-load fallback and self-heal — never crashes session start; gone servers pruned by name; allow/deny re-applied on every cache read (tampered cache cannot resurrect a denied tool). `ra/tests/mcp-tool-cache.test.ts` 10/10 registered offline (dead-server cache hit + refresh-failure named, no-secrets-in-file, scrub, config-change, stale, corrupt x3 shapes, gone-prune, huge/tampered cap+deny, pool refresh-on-call+throttle, agent session start); negative control cache-hit neutered 4 fail, restored 10/0; neighbours 74/0. Full ra offline temp-HOME 4 chunks 4257 pass/2 fail across 282 files — both fails pack-inventory temp-HOME x2, solo real-HOME green (36/0) -> effective 4259/0; anubis full 410 pass/5 skip/0. Brand inventory regenerated. No UI changed, no screenshots. **Item stays open:** 401 auto-starting the sign-in flow remains (auth-walled still drops by name with sign-in guidance).
  *Partial 4 / DONE 2026-12-18 (loop iteration, 401 sign-in auto-start):* gap verified — `McpAuthError` was generic (raw URL slice could leak ?token=/userinfo), WWW-Authenticate never parsed, OAuth PKCE primitives had no runner, no named auth state, SSE open didn't send the oauth token. Now all three HTTP paths parse+sanitize the challenge (scheme/realm/error/scope/resource_metadata, capped, secret-scrubbed, hostile metadata URLs dropped, 401 body cancelled unread — huge bodies never buffered), URLs redacted in every error/diagnostic; a named `auth-required` state per server+config-fingerprint carries the exact next step and auto-starts the existing sign-in flow fire-and-forget (never blocks session start/call): oauth.clientId+metadataUrl or challenge resource_metadata chain -> guarded metadata discovery (hop-checked, 64KiB cap) -> PKCE authorization URL surfaced in state+diagnostic (PROVISIONAL: surfaced, not browser-opened — headless law), else `ra mcp auth <name> --env <NAME>_TOKEN` / env-token steps named verbatim (unset vs rejected distinguished, values never shown); 401-loop cooldown 5min PROVISIONAL (attempts counted); wired into loadMcpTools, pooled call/refresh (no retry — call never re-executed), and `ra mcp status` probe (`auth-required` row); success clears state (recovery via normal reconnect/fingerprint change). `ra/tests/mcp-auth.test.ts` 11/11 registered offline (fake 401 connect/list/call, oauth auto-start, resource-metadata chain, cooldown, huge body+malformed challenge, recovery x2, probe; secret-leak assertions); negative control note-neutered 7 fail, restored 11/0; neighbours 71/0 (one resilience assertion updated to the new auth-required wording). Full ra offline temp-HOME 4 chunks 4268 pass/2 fail across 283 files — both pack-inventory temp-HOME, solo real-HOME 7/0 -> effective 4270/0; anubis full 410 pass/5 skip/0. Brand inventory regenerated. No Board/TUI surface changed, no screenshots. **Item closed:** all four residuals (resilience/SSRF/stale, pooled, saved lists, 401 auto-start) landed.
- [x] Unexecutable-rate bench reporting (2026-12-06 meta-watch; **landed 2026-12-09**): bench summaries report per-leg unexecutable-tool-call rate (repair failures / total calls) beside pass@1 — Flint's maker 0.1% vs field 15.6% is a harness/context effect RA must measure on its own profiles. W3 shipped the row-level proxy + exact-rate function; the 2026-12-09 slice wires the exact half end-to-end: wiring `RepairTotals` counters (attempted/failed, streak-reset-proof, shared across continuations + subagents + bench failure paths) → `TaskResult.toolCallAttempts/Failures` → live-lane `BenchRow` counters → `ProfileScore.unexecutableExact` (`legExactUnexecutableRate`; counter-less rows excluded, unmeasured legs report null, never 0%) → CLI + Board trend prefer exact and label it, proxy retained as the labelled fallback for recorded/legacy summaries. Proof = planted dialect failures count exactly (clean 1/0, strict-rejected 2/1, prose uncounted, budget-exhaustion +1 failure, totals survive streak reset); scoreRows planted counters 3/15 = 0.2 exact beside proxy 1/3; Board trend prefers exact 0.05 over proxy 0.25 and labels legacy proxy. Residual: recorded lane replays solutions (no repair pass) so recorded legs stay proxy-only by design; hybrid bench rows do not yet carry call counters (hybrid arms count calls differently — follow-up if §18 needs the rate).
- [x] Subagent usage accounting (2026-12-06 meta-watch): Legion subagent token usage that session messages don't carry is recorded and reconciled in run totals (Pi `appendUsage()` pattern) — no invisible spend. Proof = Legion run token total reconciles subagent-reported usage to the token in test. **DONE 2026-12-17** (`802a38a`): gap was three paths — live Legion lane discarded `runTaskAgent` reported totals for chars/4 of first prompt+final output, `agent.ts` spawn returned only the output string (nested spend never appended to parent totals), and the Legion runner had no appended-usage channel/sanitisation (NaN poisoned totals, error path zeroed spend). Now `ra/src/legion/usage.ts` reconciles base + `appendedUsage` reports exactly once (duplicate ids / `inSession` / self re-reports ignored+counted; NaN/Infinity/negative→0, fractional ceils, huge caps at MAX_SAFE_INTEGER, malformed reports ignored+counted); lead totals/budget-settle/lane-ledger/tree/record all carry reconciled + appended portion; error-carried usage salvaged; appended spend without reported cost priced from table, never free, base never priced twice; live lane uses runner-reported totals (chars/4 only as labelled-estimated fallback); spawn appends subagent usage to parent run total. `ra/tests/legion-usage-accounting.test.ts` 12/12 (reconcile to the token 400/75 appended 100/15 cost $2.25 budget 475, dedupe, hostile corpus, error salvage 51/11, live-lane reported-vs-fallback, record fields); negative control appended-neutered 10 fail; neighbours legion+legion-run+new 41/0, moa-usage+packs+drift 37/0; full ra offline (temp HOME) 4122 pass / 3 fail / 4125 across 274 files — fails outside slice: pack-inventory temp-HOME ×2 (solo real-HOME 7/0), brand-inventory (regen in close-out); anubis offline 385 pass / 2 skip / 0 fail. Proof `docs/assets/ra-legion-usage-accounting-2026-12-17.txt` (recorded CLI run, appended fields present honest-zero; crew eyeball provisional, no UI surface). Residuals PROVISIONAL: tribunal/mentor side-call spend inside a run still not appended (spawn path only); lane-ledger `|0` truncation above 2^31 tokens untouched (pacing ledger, not run total); cross-task duplicate report ids dedupe per task, not run-wide.
  *Side-call residual closed 2026-12-18 (loop iteration, `4c0c431`):*
  tribunal model-review, mentor escalation and compaction summarization
  charged the provider-spend ledger but never entered run totals, so
  TaskResult tokens / --max-budget-usd / long-horizon caps / bench rows
  understated spend. Now `ra/src/side-call-usage.ts`
  (`appendSideCallUsage`: reported usage wins, absent -> chars/4 +
  estimated flag, hostile NaN/negative/fractional/huge sanitized,
  table-priced) wired exactly once per side call — tribunal + mentor
  transports wrapped in `agent.ts` (injected mocks included, failed
  call appends nothing; default transports also gained
  recordChatUsage/lane parity and tribunal now returns usage),
  compaction V2 (+ legacy) takes the totals sink. Proof:
  `ra/tests/side-call-usage.test.ts` +6 registered offline (pure
  reported/estimate/hostile/no-sink + fake-provider delta: same
  scripted loop with model_review thoth adds exactly the injected
  1000/500 to TaskResult tokens, transport called once; wiring pins);
  negative control tribunal append neutered 1 fail, restored 6/0;
  neighbours side-call+tribunal+escalation+legion-usage 68/0; full ra
  offline temp-HOME 4 chunks 4,586 pass / 4 fail — pack-inventory
  temp-HOME x2 + brand-inventory drift solo-proven/regen (19/0) ->
  effective 4,589 pass / 1 fail, the 1 fail a live-network webfetch
  test (example.com Cloudflare 403 via egress, solo repro, untouched
  surface); anubis offline 402 pass / 2 skip / 0 fail across 41 files.
  No UI changed, no screenshots. Residuals: lane-ledger `|0`
  truncation above 2^31 tokens; cross-task duplicate report ids;
  side-call budget breach surfaces at the next main-turn check, not
  mid-side-call.
  *Ledger/dedupe residuals closed 2026-12-18 (loop iteration,
  `f2e1ac1`):* the bitwise coercion in lane-ledger `record()` and
  cost-ledger `addUsage`/`recordSessionUsage` wrapped counts above
  2^31 negative, so the max(0, …) guard erased real spend exactly
  when a window was most spent. Now shared `sanitiseTokenCount`/
  `addTokenCounts` (`anubis/src/cost.ts`): NaN/Infinity/negative→0,
  fractional ceils, absurd caps + sums saturate at
  MAX_SAFE_INTEGER; persisted huge counters load capped.
  Cross-task dedupe: `reconcileUsage`/`usageFromError` take a
  shared run-wide report-id registry; `LegionLead` resets it per
  `run()` and shares it across tasks (success + error-salvage
  paths), first sight claims an id even when skipped as
  in-session/self — the same nested spend re-reported by a second
  task or a retry counts once (ids are run-unique by contract).
  Proof: +7 tests (legion-usage cross-task/run-reset, usage-lanes
  >2^31 + saturation, cost sanitise/saturate/load-cap; run-record
  same-id expectation updated to count-once); scoped 55/0,
  neighbours legion/legion-run/router-lanes/side-call/moa-usage
  58/0; negative control pre-fix 6 fail + 1 error; full ra offline
  temp-HOME 2 chunks 4,591 pass / 3 fail — pack-inventory
  temp-HOME x2 (solo real-HOME 7/0) + brand-inventory drift
  (regen, solo 12/0) -> effective 4,594/0; anubis full 414 pass /
  5 skip / 0 across 43 files. No UI changed, no screenshots.
  Residual: side-call budget breach surfaces at the next main-turn
  check, not mid-side-call.
  *Side-call budget residual closed 2026-12-18 (loop iteration,
  `49d0c12`):* caps were checked only at the main-turn accounting
  point, so a tribunal/mentor/compaction/subagent call could push
  the run over --max-budget-usd (or a long-horizon cap) and the
  breach surfaced one main turn later — or never, on the DONE turn.
  Now one `assertRunBudget(context)` in `executeTaskAgent` (USD via
  pure `budgetBreachMessage`, long-horizon via `checkCaps` with
  totals riding the error; exactly-at-cap allowed, main-turn
  message unchanged) runs pre-spend (refuse when already over) and
  post-append at every side-spend site: tribunal, mentor,
  compaction, subagent spawn. Spawn children inherit only the
  REMAINING budget. The three best-effort catches that would have
  swallowed the throw (tribunal skipped-review, escalation
  mentor-failed deny, compaction fold failure) rethrow BudgetError
  — a hard stop is not an unavailable reviewer. Proof: +5 tests
  `ra/tests/side-call-usage.test.ts` (11/0: pure at-cap/hostile-cap,
  fake-provider tribunal $10.50 over a $1 cap throws BudgetError
  naming the tribunal with zero further main turns, long-horizon
  token cap same, under-cap completes, wiring/rethrow pins);
  negative control side-asserts neutered 2 fail, restored 11/0;
  neighbours side-call+tribunal+escalation+long-horizon+
  compaction-policy+legion-usage 99/0; full ra offline temp-HOME
  2 chunks 5,050 pass / 2 skip / 3 fail — pack-inventory temp-HOME
  x2 (solo real-HOME 7/0) + brand-inventory drift (regen, solo
  12/0) -> effective 5,053/0, 2 skip; anubis 414 pass / 5 skip /
  0 fail across 43 files. No UI changed, no screenshots. Residual:
  a side call already in flight cannot be un-spent — breach stops
  the run when its usage lands, before any further spend; spawn
  children bound by remaining USD only (long-horizon caps assert
  on the parent at append).
- [ ] Tool-catalog economy (2026-12-06 meta-watch): omit echoed tool catalogs, defer tool-search indexing, pinned-tools + search discovery for large catalogs (Codex 0.174, OpenCode Code Mode). Proof = per-turn catalog tokens drop measurably on bench with zero task-success regression.
  *Partial 2026-12-18 (loop iteration, `d37d0a9`):* gap verified —
  MCP catalog silently truncated at 20 in the system prompt, tools
  past the cap invisible with no discovery. Now `ra/src/tool-catalog.ts`:
  catalogs <=20 render legacy-verbatim; larger pin first 8 (PROVISIONAL
  constants: inline 20 / pinned 8 / search 20), name the omitted count,
  and advertise `MCPSEARCH <query>` — ranked discovery over the full
  catalog (exact-name > prefix > substring > server > description,
  every term must match, 20-result cap with remainder named, hostile
  empty/huge query bounded). Verb wired through hint, split/hook/subset/
  capability gates (rides the `mcp` subset+capability entry; critic
  refused by name, scout allowed), dispatch, and the run call-site
  catalog. Proof: `ra/tests/tool-catalog.test.ts` +14 registered
  offline (legacy byte-identical, cap boundary, 200-tool render <1/5
  full-catalog chars with every sampled tool reachable by exact-name
  search, ranking, hostile); scoped neighbours 48/0; negative control
  threshold-neutered 2 fail; full ra offline temp-HOME 3 chunks
  1740/0 + 1348/2 + 1265/1 — fails all solo-proven outside slice
  (pack-inventory temp-HOME x2, solo real-HOME 7/0; brand-inventory
  drift regen, solo 12/0) -> effective 4356/0; anubis full 410 pass /
  5 skip / 0 fail across 43 files. No Board/TUI surface changed, no
  captures. Residuals: native verb catalog still echoed in full every
  turn; deferred search indexing for skills/agents catalogs; recorded-
  lane bench token-delta proof (no paid runs) still owed — item stays
  open on those.
  *Partial 2 2026-12-18 (loop iteration, `4ee54b9`, agent catalog):*
  gap verified — TASK hint echoed all 76 role names every turn
  (1101 chars / ~276 est. tokens), over-budget categories collapsed
  to a human-only /agents pointer, descriptions never shown; skills
  already deferred (SKILL list on demand, one hint line). Now
  `renderAgentCatalogHint`/`searchAgentCatalog`
  (`ra/src/agents/catalog.ts`): catalogs <=20 legacy grouped
  verbatim; larger pin the core head (8), name per-category counts,
  advertise `AGENTSEARCH <query>` — ranked discovery over
  role/category/description (exact > prefix > substring > category
  > description, every term must match, 20-result cap with
  remainder named, hostile empty/huge bounded, hidden system agents
  never surfaced even if passed in). Verb wired through split/hook/
  subset/capability gates (rides the `task` entry; critic refused
  by name, planner allowed) and dispatch over the visible catalog.
  Shipped hint 283 chars / ~71 est. tokens (was 1101/~276), every
  one of 76 agents reachable by exact-role search (test-pinned).
  Proof: `ra/tests/agent-catalog-economy.test.ts` +15 registered
  offline; scoped neighbours 44/0 + 48/0; negative control
  threshold-neutered 5 fail, restored 15/0; full ra offline
  temp-HOME 4 chunks 4774 pass / 2 skip / 3 fail — fails all
  solo-proven outside slice (pack-inventory temp-HOME x2, solo
  real-HOME 7/0; brand-inventory drift regen in slice, solo 12/0)
  -> effective 4777/0; anubis full 410 pass / 5 skip / 0 fail
  across 43 files. No Board/TUI surface changed, no captures.
  Residuals: native verb catalog still echoed in full every turn;
  recorded-lane bench token-delta proof (no paid runs) still owed —
  item stays open on those.
  *Partial 3 2026-12-18 (loop iteration, `a5566b3`, recorded
  proof + native decision):* both named residuals closed.
  `ra/src/catalog-economy.ts` + `benchmarks/catalog-economy-proof.ts`
  render deterministic fixture catalogs through current code vs
  legacy counterfactuals (recorded evidence, chars/4 estimated
  tokens, no model run): MCP current bounded ~227 est. tokens/turn
  at 512 tools vs legacy truncated 430 (492 tools invisible) vs
  naive full echo 10,804; agents current 71 vs legacy echo 1,390
  at 512 (76 shipped: 71 vs 197 fixture); small catalogs (<=20)
  current == legacy, no economy tax; every fixture entry reachable
  by exact-name search (reachability proxy, NOT task success).
  Native verb catalog measured 1836 chars / ~459 est. tokens and
  stays inline by decision (PROVISIONAL): it is the grammar itself,
  deferral would cost a discovery turn and strip format examples
  dialect models need; role whitelists/subsets already trim it per
  run; `NATIVE_HINT_BUDGET_CHARS` 2100 pin stops silent growth.
  Proof artifact `docs/assets/ra-catalog-economy-proof-2026-12-18.txt`;
  `ra/tests/catalog-economy.test.ts` +10 registered offline
  (boundedness, invisibility counts, reachability, budget pin,
  shipped-catalog delta, hostile size clamp, determinism);
  negative control renders neutered to legacy/full-echo 3 fail,
  restored 10/0; scoped neighbours 39/0; full ra offline
  temp-HOME 4 chunks 4378 pass / 3 fail — pack-inventory
  temp-HOME x2 + brand-inventory drift, all solo-proven outside
  slice (real-HOME 19/0 incl. regen) -> effective 4381/0 (first
  full run reboot-killed at chunk 3, re-run); anubis temp-HOME
  401 pass / 2 skip / 0 fail across 41 files. No Board/TUI surface
  changed, no captures. **Item stays open on one director-gated
  residual:** live task-success regression is unmeasured — recorded
  reachability is the proxy until a director-approved live lane
  benches catalog economy on real tasks.
  *Partial 4 2026-12-19 (loop iteration, `a070d32`, skill
  catalog):* gap verified — skills were invisible in the system
  prompt (hint said only `SKILL name|list`; the model had to guess
  skills exist, spend a turn listing, and `SKILL list` echoed the
  whole catalog unbounded). Now `ra/src/skill-catalog.ts` mirrors
  the MCP/agent partials: catalogs <=20 named inline with
  description + when-to-use, larger pin 8 + omitted count +
  `SKILLSEARCH <query>` ranked discovery (exact > prefix >
  substring > when-to-use > description, every term must match,
  20-result cap, hostile empty/huge bounded). Verb wired through
  split/hook/subset/capability gates (rides the `skill` entry;
  critic refused by name, scout allowed) and dispatch over
  discovered skills; run call-site passes the discovered catalog
  when the skill capability is present — bench/legacy callers that
  supply no catalog keep the legacy hint line byte-identical, so
  bench determinism and the native-hint budget pin are untouched.
  `SKILL list` echo bounded at 50 + remainder named with the
  SKILLSEARCH pointer (diagnostics likewise). Capture
  `docs/assets/feverbug-skill-catalog-2026-12-19.txt` (recorded
  fixture, no model run). Proof: `ra/tests/skill-catalog.test.ts`
  +13 registered offline (cap boundary, 200-skill render <1/5
  full echo with exact-name reachability, ranking, hostile,
  hint legacy/catalog, dispatch, subset gates, list bound);
  negative control pre-fix wiring 8 pass / 5 fail; scoped
  neighbours 136/0 across 8 files; bun build clean; brand
  inventory regen solo 12/0. Full ra offline temp-HOME 4 chunks
  5,105 pass / 2 skip / 8 fail across 361 files — 4 fails
  board-auth-audit-narrow proven pre-existing on 5611cff
  (worktree rerun 15/4, untouched by this slice), 1 chunk-02
  5 s contention timeout, 3 chunk-01 fails unnamed in the tail
  log (brand regen landed mid-battery; unproven, owed a settled
  rerun); anubis 414 pass / 5 skip / 0 fail across 43 files. No Board/TUI surface
  changed, no screenshots. Item stays open on the same
  director-gated live task-success residual above.
- [x] Matrix-refresh candidates 2026-12-07 (meta-watch delta=2 below threshold + web sweep; EXTENDED 2026-12-08): `mai-code-1-flash` (Microsoft MAI, 5B active, Copilot/VS Code built-in — new family, no profile), `jev-router` (Typesafe router product at usage #7 / 5.74T — router-class profile, extends jev-1.13/1.14), `nemotron-cascade-14b` (NVIDIA open 14B, NeurIPS Best Paper, beats R1-0528 teacher on coding [maker numbers] — local-lane candidate, bench on LAN Ollama via P6.3); `minimax-m4` evidence refresh (API live, Agent Arena #1 open 1,194 pts $0.35/task [secondary], weights release claims conflicting — bench only on a served route). Proof = profiles land through the smoke gate, HARNESS_MATRIX.md rows carry dated evidence tiers. **DONE 2026-12-18 (loop iteration):** `mai-code-1-flash` (new `microsoft` family + defaults/hint, code-specialized; bare `mai`/`mai-code` not aliases — future `mai-code-*` infer family only), `jev-router` (typesafe router-class, usage #7/5.74T [usage tier, not a score]; bare `jev` stays `jev-1.14`), `nemotron-cascade-14b` (nvidia local-large, [maker numbers], LAN-Ollama bench via P6.3 owed; future cascade sizes infer only) — 125 profiles, smoke 6018/6018; `minimax-m4` evidence refreshed (API live, Agent Arena #1 open 1,194 pts $0.35/task [secondary], weights conflicting, bench only on served route). Proof: harness-matrix 28/0 (1 new, alias-collision/hostile pins; negative control jev-router neutered 1 fail → restored), neighbours legion+iterate+selector+audit+resolved+brand-inventory 131/0, full ra offline 2 chunks 4,935 pass/2 skip/0 across 345 files, anubis 410 pass/5 skip/0 across 43 files, nice'd. No UI surface, no screenshots. Residual: all three smoke-passed only — live cells owed (director budget / LAN Ollama).
- [x] Code Mode slice — programmatic tool composition (2026-12-07 meta-watch): model-authored ephemeral JS tool script (parallel calls, chained results, only script output returns to context) behind a pre-run classifier review, with per-call permission rules + PreToolUse hooks still enforced inside and hook-timeout fail-closed (Claude Code Code Mode shape; independent measurements 15–77% input-token drops, task-dependent, Anthropic publishes none). RA's saved workflows are lead-authored plan-in-code; this is the model-authored ephemeral form. Proof = recorded-lane bench: same tasks via script vs direct calls, token delta measured with zero task-success regression; hook-timeout-inside-script refuses by name (test).
  **DONE 2026-12-18** (`42df4b4`): new `CODE` verb (fenced js script,
  builder subset only, permission falls back to bash) + `ra/src/code-mode.ts`.
  Pre-run classifier review refuses import/require/process/Bun/Deno/
  globalThis/fetch/eval/Function/constructor/__proto__/Reflect/Proxy by
  name (strings/comments stripped, template `${}` scanned; 64 KiB cap).
  Script runs in a `bun -e` child under the same OS sandbox as BASH
  (spawnCommand bwrap/Seatbelt, credential masks, scrubbed env, hard
  timeout kill — the boundary if the classifier is escaped; classifier
  is a review gate, labelled as such). Every `tool(text)` call inside
  re-enters execToolBlock, so per-call permission rules, capability/
  subset checks and PreToolUse hooks apply inside exactly as direct;
  a refused call throws inside the script with the refusal named
  (catchable; uncaught ends the script with it). Budgets PROVISIONAL:
  32 calls, 30 s wall, 32 KiB output (redacted, truncation named),
  nested CODE and DONE refused by name; only script output + per-call
  ledger return to context. Proof: recorded-lane fixture
  (`benchmarks/code-mode-proof.ts`, canned notes, chars/4 estimates,
  no model run) — same answer as direct calls, 2,144 → 98 est tokens
  returned (95% fewer), artifact
  `docs/assets/feverbug-code-mode-proof-2026-12-18.txt`;
  hook-timeout-inside-script refuses by name through real HookRuntime +
  execToolBlock (slow PreToolUse hook, tool never ran, marker absent).
  `ra/tests/code-mode.test.ts` 12/0 registered offline (classifier
  corpus, parallel/chained, refused-throw, budgets, infinite-loop
  kill, output cap/redaction, bash:deny denies CODE); negative
  controls classifier-neutered 2 fail, refused-throw-neutered 1 fail,
  restored 12/0; neighbours 131/0 effective (1 Board-hook contention
  timeout solo-green 44/0); full ra offline temp-HOME 4 chunks
  4,840 pass / 2 skip / 3 fail — pack-inventory temp-HOME x2 (solo
  real-HOME 7/0) + brand-inventory drift (regen, solo green) ->
  effective 4,843/0; anubis 410 pass / 5 skip / 0. No Board/TUI
  surface changed, no captures. Residuals PROVISIONAL: budgets and
  builder-only subset are defaults the director may overturn; live
  task-success/token delta on real tasks unmeasured (recorded fixture
  is the proxy until a director-approved live lane benches it);
  netns unavailable on this VM so sandbox network=shared here
  (classifier refuses fetch; WEBFETCH stays the gated network path).
- [x] MCP Tasks + Skills client (2026-12-07 meta-watch, extends MCP resilience item): Skills-over-MCP client (`skills/list`/`skills/get`, SEP-2640 Beta) with digest-bound approval — approving a server approves instructions it can rewrite, so skill content is pinned by digest and revoked on change (512-entry / 16 MiB limits enforced); Tasks client (SEP-2663 Beta→Core) for long server ops (ticket + poll, agent keeps working). Proof = fake MCP server suite: skill loads only after digest approval, changed skill re-prompts, task ticket completes out-of-band and is collected by name.
  *Partial 1 2026-12-18 (loop iteration, Skills-over-MCP):* generic
  pooled JSON-RPC request (`requestMethod` on stdio/HTTP/SSE transports +
  `McpConnectionPool.request`, same abort/liveness/evict bookkeeping as
  tool calls, method names validated) and `ra/src/mcp-skills.ts`:
  `skills/list` (512-entry cap, bad/duplicate names refused by name,
  descriptions secret-scrubbed, declared digest advisory only) +
  `skills/get` (16 MiB cap, name-mismatch/empty refused by name, tolerant
  Beta shapes PROVISIONAL). Digest-bound approval: content loads ONLY when
  fetched bytes match the sha256 pin from an explicit approve act
  (`~/.ra/mcp-skill-approvals.json`, 0600 atomic, bound to server +
  config fingerprint so repointing voids pins; corrupt store fails
  closed; changed bytes = content withheld + old/new digests named).
  CLI `ra mcp skills <server> (list|show|approve|revoke)` + help/completions
  registry. Proof: `ra/tests/mcp-skills.test.ts` 8/0 registered offline
  (fake pool + real stdio fixture: withhold/approve/load, changed-bytes
  re-prompt, revoke, config-void, corrupt-store, caps/hostile shapes,
  pool liveness); negative control pin-check neutered 5 fail, restored
  8/0; MCP neighbours 60/0 across 6 files; CLI end-to-end on fixture
  (list/show-withheld exit 1/approve/show/revoke) captured
  `docs/assets/feverbug-mcp-skills-2026-12-18.txt`; full ra offline
  temp-HOME 4 chunks 4,275 pass / 3 fail — pack-inventory temp-HOME x2
  (solo real-HOME 7/0) + tmp-leak on the new test file (fixed, solo
  13/0) -> effective 4,278/0; anubis offline-list 401 pass / 2 skip / 0
  across 41 files; brand-inventory regen. No Board/TUI surface changed,
  no screenshots. **Item stays open:** Tasks client (ticket + poll)
  remains; approved MCP skills are not yet auto-surfaced into agent
  context (explicit CLI load only, PROVISIONAL until director call).
  *Partial 2 / DONE 2026-12-18 (loop iteration, Tasks-over-MCP):*
  `ra/src/mcp-tasks.ts` mirroring Skills patterns over the pooled
  `requestMethod`: `tasks/create` returns a ticket at once (agent keeps
  working), `tasks/get` is one caller-driven poll (never a busy loop),
  `tasks/result` gated on completed status (never blocks on a running
  op), `tasks/cancel`. Tolerant Beta shapes PROVISIONAL ({task:{...}} or
  direct, taskId|id|ticket, status synonyms normalised, unknown status
  refused by name, id-mismatch refused). Tickets persist
  `~/.ra/mcp-tasks.json` (0600 atomic, server + config-fingerprint bound
  so repointing voids them; corrupt store fails closed by name and is
  never clobbered; duplicate label refused before the server call;
  unknown/expired refused by name; 512-ticket / 64 KiB args / 1 MiB
  secret-scrubbed result caps). CLI `ra mcp tasks <server>
  (start <operation> [label] [--args json]|status|collect|cancel|forget
  <ticket>|list)` + help/completions registry. Proof:
  `ra/tests/mcp-tasks.test.ts` 7/0 registered offline (fake pool + real
  stdio fixture: ticket issued, poll working->completed out-of-band,
  collect by name, not-ready collect never calls tasks/result, unknown/
  expired/config-voided, duplicate, failed/cancelled, corrupt-store,
  hostile/oversize, pool liveness); negative control collect-gate+expiry
  neutered 2 fail, restored 7/0; MCP neighbours 67/0 across 7 files;
  CLI end-to-end on fixture captured
  `docs/assets/feverbug-mcp-tasks-2026-12-18.txt`; full ra offline
  temp-HOME 4 chunks 4,730 pass / 2 skip / 5 fail — cli-help registry
  (fixed in slice, solo 24/0), pack-inventory temp-HOME x2 (solo
  real-HOME green), brand-inventory drift (regen in close-out),
  sessions-pagination hostile-window 5s timeout solo-repeated under
  fleet load (pre-existing, named in earlier iterations, NOT proven
  green); anubis full 410 pass / 5 skip / 0. No Board/TUI surface
  changed, no screenshots. **Item closed:** Skills + Tasks proof met.
- [ ] Approved MCP skills auto-surface (residual of MCP Tasks + Skills,
  2026-12-18): digest-approved MCP skills are explicit-CLI-load only;
  auto-surfacing them into agent context is PROVISIONAL until director
  call. Proof = approved skill appears in agent context, changed bytes
  withhold + re-prompt in-run.
- [x] Org effort-lock ceiling (2026-12-09 meta-watch; **DONE 2026-12-10**, `8674ee2`): `intelligence.effort_ceiling` (alias `effortCeiling`; disagreeing spellings refused by name) caps profile floors and user `--effort` alike in `effortFor`; clamps named in the decision label, the TaskResult effort record (`clampedByCeiling`/`requestedLevel`/`ceiling`) and the Board Band; under-ceiling labels byte-identical; `ra config validate` names every profile whose reasoning exceeds the ceiling. Proof = model-effort tests (leverage max→medium named, user-high→low wire proof, under-ceiling untouched, validate naming); full ra 1646/0, anubis 394/5skip/0.
- [x] Portable-context conformance (2026-12-10 meta-watch): OpenAI/Microsoft/Nvidia/Notion's Dec 7 Interoperable Context letter commits to MCP + AGENTS.md + Agent Skills + Agent Plugins portability. RA reads AGENTS.md and ships skills/plugins; the gap is proof. Scope: foreign skill/plugin/session import fixtures (Claude Code + Codex shapes) import losslessly with unknown fields dropped by name; RA skills export in the portable folder shape. Proof = fixture foreign skill + session import with transcript/settings mapped, originals untouched (extends the Dec 5 cross-harness session import item). **DONE 2026-12-18** (`66e49ec`+`090bab5`): gap reproduced first (Claude-shape import kept allowed-tools/disable-model-invocation/model/mystery-field silently, warnings []; `skills export` unknown subcommand). New `ra/src/skills-portable.ts` field rule (PROVISIONAL sets): import keeps name/description/when-to-use/license/compatibility/metadata verbatim, body byte-preserved; unhonoured foreign fields (allowed-tools, argument-hint, disable-model-invocation, user-invocable, model, context, agent, hooks, shell, paths) + unknown + duplicates dropped BY NAME in warnings, `--json` droppedFields, and provenance manifest; Codex agents/openai.yaml sidecar installed inert + named not-honoured; plugin-store skill import + Claude settings unknown keys same rule. New `ra skills export <name> <dest-dir> [--force] [--json]` (skills-export.ts): portable `<dest>/<name>/SKILL.md` + support files inert, when-to-use/unknown dropped by name, .ra-import.json excluded by name, missing name synthesized+named, collision/own-dir/traversal/symlink refused by name, stage-then-rename, original untouched, export→import round-trip lossless. Session half already DONE `03a5c77`. Proof: `ra/tests/portable-context.test.ts` 10/10 (Claude+Codex fixtures, originals sha256-untouched, hostile, CLI); neighbours 194 pass/1 contention timeout solo 8/0; full ra offline temp-HOME 3 chunks 4692 pass/2 skip/4 fail — all 4 solo-proven outside slice (pack-inventory temp-HOME x2 real-HOME 7/0, sessions-pagination solo 24/0, brand-inventory regen 12/0); anubis 410 pass/5 skip/0. No Board/TUI surface change, no captures. Residual: field sets PROVISIONAL (director may overturn); allowed-tools enforcement per-skill not built (dropped by name instead).
- [x] Profile-staleness audit (2026-12-10 meta-watch; **DONE 2026-12-11**): `ra harness audit [--served-file F|--provider NAME] [--max-age-days N] [--json]` — evidence-bearing profiles (live bench summaries or live-eval claim) checked for stale evidence (cap 14d PROVISIONAL), missing evidence, superseded served ids (newer stem-version served, own id unresolvable), retirement (not-served), and unmapped served ids (inference-only resolution named); fresh served profiles silent; exit 1 on findings. Proof = `ra/tests/harness-audit.test.ts` 13/13 (fixture bumped id names stale profile, current silent; CLI exit codes); live run on this repo: 9 evidence-bearing profiles clean on evidence age, and against the stale Dec-5 model map correctly named kimi-k3.1-pro/laguna-s-2.1/minimax-m3.1-flash as not-served (map predates the NVIDIA catalogue — refresh via `ra provider probe` on the captain's key route). Dialect-drift detection remains future scope (needs per-dialect evidence dates).
- [x] Provider-reported rate limits on status (2026-12-10 meta-watch): Codex 0.175 `/status` shows rate limits reported by custom providers. RA shape: lane windows fold provider-reported limit headers (remaining/reset) into `ra status` + Board Band beside the local ledger, labelled provider-reported vs ledger-derived. Proof = fake gateway with limit headers renders both numbers labelled; absent headers stay ledger-only. **DONE 2026-12-17** (`71f5778`): gap reproduced first — probe parsed `x-ratelimit-remaining-tokens` but `recordGatewayCaps` stored caps only (remaining discarded), no remaining-requests, no provenance labels, `ra status` had no lane section. Now: remaining-tokens/requests + reset fold as a labelled provider-reported snapshot in the lane ledger (`LaneState.providerReported`, structurally separate — never feeds ledger arithmetic/fraction/capped), rendered beside ledger-derived numbers on `ra status` (text+JSON `lanes`), `ra usage`, and Board Band (server+client); absent headers stay ledger-only with the absence named on CLI. Hostile: negative/NaN/huge (>1e15)/non-numeric headers and on-disk fields dropped individually, partial headers merge, snapshot drops whole once its provider reset passes (stale evidence), healthy-probe reset no longer marks lanes exhausted (only provider-reported zero remaining does). Proof: fake gateway headers render both numbers labelled (probe+ledger+Band+CLI tests), absent/hostile headers ledger-only; scoped 37/0, negative control 4 fail neutered; full ra temp-HOME 4089/3 (pack-inventory x2 temp-HOME solo real-HOME 7/0, brand-inventory regen solo 12/0), anubis 394/5skip/0; captures docs/assets/ra-board-provider-limits-2026-12-17-{desktop,narrow}.png (seeded snapshot, provisional eyeball — director eye is craft gate). Residuals: snapshot refreshes on probe only (chat-response headers not yet folded — follow-up if wanted); provider reset shown on CLI, Band shows remaining only for width. *Chat-header residual closed 2026-12-18 (loop iteration):* one parser `parseProviderRateLimit` (anubis endpoint-errors; x-ratelimit + anthropic-ratelimit families, hostile dropped, retry-after stays error pacing) now feeds probe (deduped) and every chat response — `ChatResult.rateLimit` on OpenAI-compat chat/stream + Anthropic chat/stream; all 7 agent accounting sites pass it to `recordLaneFromChat`, which folds cloud-only into the model's lane snapshot (local never; healthy zero-remaining never marks exhaustion; snapshot beside ledger, arithmetic untouched). Proof: `ra/tests/chat-rate-limit-headers.test.ts` +6 registered offline (parser matrix, fake-gateway chat/Anthropic/absent, fold/local/hostile, wiring pin); negative control fold-neutered 1 fail restored; neighbours usage-lanes/endpoint/quota/anthropic/stream/status green; artifact `docs/assets/feverbug-chat-rate-limit-headers-2026-12-18.txt` (fake gateway, no spend); full ra offline temp-HOME 4 chunks 4,572 pass / 4 fail — pack-inventory temp-HOME x2 + WEBSEARCH timeout + brand drift, all solo-proven (19/0 + 16/0) -> effective 4,576/0 (installer files excluded: execution-risk flag, untouched); anubis 414 pass / 5 skip / 0 fail, 43 files. No UI surface changed (Band/status already render the snapshot), no screenshots. Residual: Band still remaining-only for width; native-Ollama local responses carry no snapshot by design.
- [x] Harness-adapter evidence tier (2026-12-10 meta-watch): Inkling-2-Mini-codex-adapted (LoRA trained inside Codex, Dec 3) shows harness tuning at weight level (+8 pass@3 Pro hard, −33% tokens [maker card]). Scope: matrix gains an adapter evidence tier — adapter scores labelled harness-paired with adapter id + training harness, never bare-model; the existing `inkling-2-mini` profile gains the adapter evidence row. Proof = adapter row renders its tier + pairing in HARNESS_MATRIX.md; tuned-labelling gate refuses adapter numbers as bare-model evidence. **DONE 2026-12-17** (`70fc93a`): `EvidenceTier` (`bare-model|harness-paired|adapter`) + `AdapterEvidence` rows on profiles (`ra/src/harness/matrix.ts`); `inkling-2-mini` carries the `inkling-2-mini-codex-adapted` row (trained in codex, 2026-12-03, +8 pass@3 Pro hard / −33% tokens [maker card], labelled harness-paired, not bare-model, does not transfer; evalStatus untouched — adapter evidence never tunes). Rendered by `formatProfile`/`ra harness show` (capture `docs/assets/adapter-evidence-tier-2026-12-17.txt`) and in `docs/HARNESS_MATRIX.md` evidence-tier table. Schema validation refuses incomplete/hostile rows by name (empty adapter/harness, impossible date, oversize claim, 0 or >8 rows); proposal patch round-trip preserves rows. Selector gate (`judgeEvidence`): adapter-tier records refused by name (named pairing or unnamed), unknown tiers refused never coerced; `evidenceFromSummaries` stamps RA bench legs `harness-paired`; harness-paired/absent/bare-model evidence still earns selection. `ra/tests/adapter-evidence-tier.test.ts` 10/10 (registered offline; negative control gate-neutered 2 fail); scoped neighbours 68/0 + 42/0; full ra offline temp-HOME 2 chunks 4,586 pass / 3 fail / 2 skip — 2 pack-inventory temp-HOME (solo real-HOME 7/0) + 1 brand-inventory drift (regen close-out) -> effective 4,589/0; anubis 410 pass / 5 skip / 0 fail across 43 files. No UI changed, no screenshots. Residuals: other profiles' adapter rows only as evidence is read; bench summaries carry no adapter provenance field yet (selector refusal covers injected/hand-built records). *Summary-provenance residual closed 2026-12-19 (loop iteration):* gap was laundering — `evidenceFromSummaries` stamped every summary leg `harness-paired`, so a summary whose leg ran adapter weights would earn selection, and `evaluateTransition` had no adapter refusal at all. Now leaf `ra/src/bench/adapter-provenance.ts` (single source: shape, opt-in validation, tolerant disk reader): `runBench` opt-in `adapterProvenance` per leg (hostile/unknown-leg/oversize/control-char refused by name before controls/cells, raw values not echoed; PROVISIONAL caps 128-char labels / 64 legs), stamped on meta + summary only when opted in (plain runs byte-identical), resume under different provenance refuses by name; CLI `--adapter <profileId>=<adapterId>@<trainingHarness>` repeatable (space + `=` forms, duplicate refuses, resume defaults to meta stamp). `evidenceFromSummaries`: adapter profile leg OR adapter generic leg (contaminated comparison) reads adapter-tier with named pairing, refused by `judgeEvidence`; malformed provenance in on-disk summary JSON reads unnamed adapter, never laundered to harness-paired. `evaluateTransition` refuses adapter legs by name (malformed meta provenance still refuses unnamed in `buildBenchSummary`). Capture `docs/assets/feverbug-adapter-provenance-2026-12-19.txt` (recorded lane, temp cwd: stamp + tuned refusal named). Proof: `ra/tests/adapter-provenance-summary.test.ts` +12 registered offline (resolver hostile matrix, disk-reader matrix, evidence plain/adapter/generic/malformed, transition, recorded runBench stamp/plain/hostile/resume); negative control pre-fix src 6 pass / 6 fail; scoped neighbours adapter-tier+cli-help 34/0, selector+scaffold-policies 58/0; full ra offline temp-HOME 4 chunks 5,058 pass / 2 skip / 5 fail across 357 files — pack-inventory temp-HOME x2 + WEBSEARCH network timeout x2 (both files solo green 7/0 + 16/0) + brand-inventory drift (regen, solo 12/0) -> effective 5,063/0/2skip (installer files excluded: execution-risk flag, untouched); anubis 414 pass / 5 skip / 0 fail across 43 files. No UI changed, no screenshots. Residual: other profiles' adapter rows only as evidence is read; coder-first wave has no --adapter route (per-profile bench run does).
- [x] Matrix evidence refresh 2026-12-10 (meta-watch; profiles already exist, evidence is stale): `ergo-1.0` (DeepSWE 74.2 [maker], verbose 141K out/task — tool-output shaping target), `glm-5.4` (Loop Transformer flagship, GLM Coding Plan included), `step-5` (600B/27B, $1/$2.70). Proof = HARNESS_MATRIX.md rows carry dated Dec-10 evidence tiers with maker numbers labelled; smoke gate stays green. **DONE 2026-12-18 (loop iteration):** all three notes carry dated 2026-12-10 tiers (maker/plan/pricing labelled, none tunes); ergo verbosity acted on — tool-output head+tail 10k→6k PROVISIONAL until live cells measure it; HARNESS_MATRIX coverage section added, 125 profiles, smoke 6018/6018. Proof: harness-matrix 29/0 (1 new; negative control matrix stashed 1 fail → restored), neighbours iterate+legion+audit+brand-inventory 76/0, full ra offline temp-HOME 2 chunks 4,934 pass/2 skip/2 fail across 345 files — both pack-inventory temp-HOME, solo real-HOME 7/0 → effective 4,936/0; anubis 410 pass/5 skip/0 across 43 files, nice'd under fleet load. No UI surface, no screenshots. Residual: ergo shaping + all three smoke-passed only — live cells owed (director budget).
- [x] Mergeability bench set (2026-12-10 meta-watch): FrontierCode 2.0 (maintainer-merge grading, Fable 5.2 50.2%) + CursorBench 4.1 mark mergeability as a third discriminator beside TB/Pro. Scope: held-out bench tasks graded on scope discipline + test-passing (patch touches only needed files, no test weakening, style-consistent), scored beside pass@1 in summaries. Proof = planted scope-creep solution passes tests but fails mergeability by name; clean solution passes both. **DONE 2026-12-17 (loop iteration, `fb24af4`):** gap was real — no mergeability grading anywhere; `expectedFiles` existed but nothing graded scope/test-weakening/style. Now `ra/src/bench/mergeability.ts` diffs the candidate worktree against the task fixture deterministically (offline, no model judgement): scope-creep (created/modified outside `expectedFiles` + new `meta.mergeability.allowTouch` globs; new test files always in scope), test-weakening (existing test modified/deleted, or in-scope test losing assertions), scope-delete (fixture file deleted outside `allowDelete` globs), style (trailing whitespace/CRLF/missing final newline introduced; dirty-fixture style grandfathered). Every cell stamps `BenchRow.mergeability`; `ProfileScore.mergeability` reports the rate over verifier-passing graded rows beside pass@1 with violations by kind (legacy rows ungraded, rate null — never mergeable by default; grader errors named, never a pass). `tb-rename-batch` declares `allowDelete: [img_*.jpg]`; hostile meta shapes refused by name at load. Proof: planted scope-creep on pro-ts-cart passes verify.ts but fails mergeability by name (`scope-creep:src/unrelated.ts`), clean solution passes both, and EVERY shipped task's reference solution (tb+pro+ownwork) grades mergeable as a control. `ra/tests/bench-mergeability.test.ts` +15 registered offline (hostile: empty candidate, 200-violation cap with true count, symlink retarget, missing worktree, meta shapes); negative control scope-creep neutered 5 fail. Scoped neighbours bench+validity 76 pass/1 contention timeout (solo 2/0); full ra offline temp-HOME 2 chunks 4645 pass/3 fail/2 skip — fails outside slice and solo-proven (pack-inventory temp-HOME x2, solo real-HOME 7/0; brand drift regen, solo 40/0) → effective 4648/0; anubis 410 pass/5 skip/0 (43 files). No Board/TUI surface change, no captures. Residuals PROVISIONAL: style set is the three mechanical checks only (no indent/naming judgement); assertion counting is regex over expect/assert/check calls; mergeability does not gate tuned/promotion (reporting discriminator only — gating is a director call); protocol-lane rows not yet stamped.
- [x] Quota-error classification (2026-12-11 meta-watch): OpenCode 2.5.1 reports plan limits as quota errors with reset time instead of retrying them. RA shape: provider errors classified quota vs transient — quota/plan-limit responses (429 with reset/plan markers, provider quota codes) surface the reset time in the run record and Board, fail over or queue by lane rules, and are never retried in a storm; transient 429s keep bounded backoff. Proof = fake gateway quota response: zero retries, reset time named in record; transient 429 still retries within budget (extends the Dec 10 provider-reported rate-limits item, still open). **DONE 2026-12-17** (`3d31c11`): gap reproduced first — quota 429 (`insufficient_quota`, body `resets_at`) classified `quota-exhausted` for display but `retryable=true`, so `withRetry` made 3 gateway calls (and a reset header stalled it in capped 120s backoff); body reset ignored. Now: `ProviderError.quota` set when endpoint class is `quota-exhausted` (402, or 429 with quota/plan/usage-limit/billing markers — unknown/bare 429 and `rate_limit_exceeded` stay transient); quota errors are non-retryable (`isTransientError` false), kind `rate-limit` so existing failover + lane rules engage, `markExhausted` cooldown runs to the provider reset instead of the 15m default, and the lane ledger folds the reset (Board Band `resets in …` provider surface). Reset parsed from headers plus body fields (`resets_at`/`reset_at`/`reset_time` ISO/epoch, `retry_after_seconds`, "resets in 2h 30m"; bounded 16KiB scan, stale/absurd/malformed ignored) and named in the error message (`[quota exhausted — not retrying; resets at …]`) so run records/fallback reasons carry it. Proof: `ra/tests/quota-error-classification.test.ts` 8/0 (zero retries, transient retries in budget, lane fold, hostile malformed/huge/past reset + quota-on-400/401); negative control 2 pass/6 fail pre-fix; neighbours 97/0; full ra offline temp-HOME 2542/2 + 1998/2skip/2 across 310 files — fails: pack-inventory temp-HOME x2 (known env), brand-inventory drift (regen close-out), mkdtemp-cleanup pin on the new test (fixed close-out, solo tmp-leak 5/0, brand+new solo 20/0, pack-inventory solo real-HOME 7/0); anubis 394 pass/5 skip/0. Capture `docs/assets/feverbug-quota-error-classification-2026-12-17.txt`. Residuals PROVISIONAL: reset/retry-after header alone does not make a 429 quota (conservative — needs quota/plan markers); queue-until-reset is lane pacing + failover, no dedicated wait-queue; line 517 provider-reported limits on status remains open.
- [x] Sandbox credential denial (2026-12-11 meta-watch): Claude Code 2.1.341 sandboxed commands no longer read saved SSH/cloud logins by default. RA shape: sandboxed tool execution denies reads of credential stores (~/.ssh, cloud CLI config dirs, keychain files) by default with a named opt-in per path; denial names the path and the opt-in. Proof = sandboxed read of a fixture credential file refused by name; opt-in path reads; non-credential reads unaffected (extends W1-M5 sandbox depth). **DONE 2026-12-17** (`337b97d`): gap reproduced first — `assertFileAccess` allowed `~/.ssh/config` + `~/.gnupg/*`, and sandboxed `cat` read a fixture `~/.ssh/config` (bwrap ro-binds `/` for system tools, so absolute credential paths were readable). Now: credential stores denied by default at both layers — file tools refuse by name (`Access to credential store <path> is blocked by default; opt in per path with sandbox.allow_credential_paths: ["<path>"]`), bwrap masks each existing home store (`.ssh/.aws/.gnupg/.kube/.docker/.azure/.password-store/.config/gcloud|gh|op`, keyrings, `~/.netrc`/`~/.npmrc` files, repo-local `.ssh/.gnupg/.password-store`) with tmpfs/`/dev/null`, Seatbelt profile gains an explicit credential deny (defense where cwd==home/extraRead) with opt-in read grants + secret-file exemption inside opted stores. Named opt-in `sandbox.allow_credential_paths` (absolute or `~/`, config-validated, schema regenerated) reads exactly that store incl. key files; other stores stay masked in the same run. PROVISIONAL scope: `.ssh/.gnupg/.password-store` denied wherever they appear; broader stores (`.kube/.docker/.azure/.config/*`, keyrings) denied under home only, so project-local `.kube/` manifests stay readable; workspace inside a store is never masked (bind wins, file tools still guard). `ra sandbox status --json` reports `credentialStores {policy, masked, allowCredentialPaths}`; help text names the opt-in. Proof: `ra/tests/sandbox-credential-denial.test.ts` 6/0 (classification, denial-by-name, hostile opt-ins, mask list, live bwrap masked/opted/plain reads, Seatbelt profile, config validation); negative control 2 fail with denial+masking neutered; neighbours permission/config/module-prose 63/0, tools/cli-smoke 31/0; full ra offline temp-HOME 4097 pass / 5 fail / 4102 across 272 files — fails: offline-list registration + schema drift + brand-inventory (all fixed/regen in close-out, solo 26/0), pack-inventory temp-HOME x2 (solo real-HOME 7/0); anubis 394 pass / 5 skip / 0. Capture `docs/assets/feverbug-sandbox-credential-denial-2026-12-17.txt` (fixture HOME status + denied exec). Residuals: masking covers known home/workspace stores — a credential store at an unknown absolute path outside home is still readable by sandboxed bash (file tools deny `.ssh/.gnupg` segments anywhere); mode=off / allow_unsandboxed consent has no OS boundary to mask with (file-tool denial still applies); MCP servers/hooks run outside the sandbox by design (disclosed).
- [x] Install-source plugin policy (2026-12-11 meta-watch): OpenCode 2.5.0 `plugin.use` checks what npm actually installs — git/URL plugins need an allow rule for their exact source, wildcard allows no longer match them. RA shape: plugin install policy keyed on resolved source (registry name+version, git URL+ref, tarball digest); wildcard allows never match non-registry sources. Proof = git-sourced plugin under wildcard-only policy refused by name; exact-source allow installs (extends the Dec 5 signed-plugin verification item). **DONE 2026-12-17** (`1974698`): gap verified first — no install policy/allow rules existed; RA has no registry/git installer, so policy lands on its real install seam `ra plugins import`. New `ra/src/plugins/source-policy.ts`: resolved-source classification (registry name+version, git URL+ref incl. scp/github: forms normalized, tarball URL+sha256 digest, plain URL, local path; URL userinfo+query stripped from identities/refusals so rules never store credentials); wildcard allows (`*`, `name@*`, `@scope/*`, `name@1.*`) match registry sources ONLY; git/URL/tarball/local need exact-source identity (ref/digest/version mismatch refuses). Opt-in via ra.json `plugin_runtime.install_allow` (RA_CONFIG > project chain > ~/.ra/ra.json, first declaring file wins); absent policy = pre-policy behaviour (compat, PROVISIONAL opt-in default); present-but-malformed policy fails closed by name. Enforcement in `importEntry` before any file/manifest write (refused = status `refused`, CLI exit 1, refusal names kind+redacted source+exact rule to add); record carries `installSource`/`installRule`; manifest `source`/`repository` resolves git, name+version registry, OpenCode spec strings parsed, other entries local. `plugin_runtime` added to config-validate known keys + shape checks; `list-imported`/`verify` array-text print bug fixed in-surface. Proof: `ra/tests/plugin-source-policy.test.ts` 17/17 (wildcard-vs-git/url/tarball/local refusal, exact installs, credential redaction, hostile corpus, CLI exit 1, fail-closed config); negative control enforcement-stashed 7 fail/10 pass; scoped neighbours 167/0 (8 files) + config 41/0; full ra offline temp-HOME 2 chunks 2585+2024 pass, fails all outside slice and solo-proven (pack-inventory temp-HOME ×2 → real-HOME 7/0; 3 version-launcher fails = UTC-midnight stardate rollover mid-battery → solo 9/0 + 16/0; brand-inventory drift → regen in close-out 12/0); anubis full 410 pass/5 skip/0 (43 files). Capture `docs/assets/plugin-source-policy-2026-12-17.txt` (refused exit 1 → registry wildcard → exact-rule install → list-imported src; crew eyeball provisional). Residuals PROVISIONAL: policy opt-in (director may make it default-deny); sub-entries of a git-sourced plugin root resolve as local paths (declarative + digest-pinned, not source-gated); already-imported entries stay idempotent-skip under a later policy; query-stripping makes signed tarball URLs one source (digest distinguishes); publisher signatures remain open (Dec 5 item).
- [x] Failure-classifier honesty (iteration-2 B5 lever; **DONE 2026-12-12**): step-limit verifyErrors embed the last tool result + sandbox banner (`network=shared`), which tripped the bare `/network/` provider pattern — 10 rows across 5 live runs classified provider-error and excluded from clean pass@1 as infra when they were agent behaviour. Fix: check-unavailable and step-limit patterns win first, provider patterns require a failure word (bare provider/gateway/network/socket in tool output is not death), new `check-unavailable` infra class (bash-policy verifier refusals — 8 rows in B5 scattered across timeout/edit/tool/wrong-answer) counted separately in `ProfileScore.checkUnavailable`, excluded from clean pass@1/reliability/tuned-transition guard via `isInfraFailureClass`, note-not-edit in proposeEdits. Proof = real B5 row shapes pinned in harness-iterate + bench tests.
- [x] Matrix-refresh candidate 2026-12-12 (meta-watch; **DONE 2026-12-13**: profile landed, 119 profiles, smoke 5712/5712, vendor tier labelled, alias pins vs gpt-6 catch-all): `gpt-6.3-astra` (OpenAI flagship Dec 11; vendor TB 4.1 67.3% @ $4.40/task, $8/$40 per Mtok, persistent mode) — no profile yet, resolution is inference-only. Proof = profile lands through smoke gate, HARNESS_MATRIX.md row carries vendor-evidence tier labelled.
- [x] Decision-model lane (2026-12-13 meta-watch): Copilot `decisions.ask` + Cloudflare Clef 2 + aiXdecision-4B shipped structured probability decisions in 48h. RA shape: cheap decision call type for routing/tool-choice/compaction-trigger/review-gating with probability thresholds and full-model fallback; hard rule — a decision model never lowers a safety/review lane. Proof = recorded-lane bench: routing decisions match full-model router on the fixture set at a fraction of tokens; below-threshold probability falls back by name. EXTENDED 2026-12-16: Gemini Decision 2 + NVIDIA Nemotron 3.5 Decision 8B (free listing) are recorded-lane proof candidates — no paid spend needed to start.
  *Done 2026-12-18 (loop iteration, `b59468e`):* gap verified first —
  no decision-call type existed; routing was heuristic-only
  (`classifyLane`) with no probability/threshold/fallback contract.
  New `ra/src/decision-lane.ts`: `assessDecision` accepts a structured
  probability answer only when well-formed, at/above the per-kind
  threshold (PROVISIONAL: routing 0.80, tool-choice 0.85,
  compaction-trigger 0.75, review-gating 0.95; overrides clamp
  [0.5,1], hostile override keeps default), and never safety-lowering
  — HARD RULE: choosing below the caller-named baseline safety tier
  is refused by name at any probability, so a decision model can
  never skip review or downgrade a lane; raising the tier is allowed.
  Below-threshold/unknown/invalid answers fall back BY NAME to the
  full-model path. `parseDecisionAnswer` strictly parses untrusted
  endpoint output (no coercion). Wiring: `resolveLaneWithDecision`
  — heuristic is baseline (coding tier 1 > assistant tier 0), a
  decision answer may upgrade assistant→coding, never downgrade.
  Recorded-lane proof is fixture arithmetic, labelled not-live:
  `compareDecisionLane` replays 11 recorded fixtures — 8 accepted,
  8/8 matched the full-model router, fallbacks below-threshold 1 /
  safety-lowering 1 / invalid-answer 1, token fraction 400/8800
  (~4.5%). +19 tests `ra/tests/decision-lane.test.ts` (registered
  offline); negative control safety-rule-neutered 3 fail, restored
  19/0; scoped neighbours 45/0; full ra offline list 2 chunks
  temp-HOME 2600+2118 pass / 2 fail (pack-inventory temp-HOME env,
  solo real-HOME 7/0) / 2 skip; anubis 410 pass / 5 skip / 0 fail;
  brand inventory regenerated. No visible surface changed, no
  screenshots. Residual: no live decision endpoint wired — Gemini
  Decision 2 / Nemotron 3.5 Decision 8B free-listing candidates need
  a director-approved lane config before any live call; thresholds
  PROVISIONAL until recorded evidence from a served endpoint.
- [x] Dated-checkpoint pinning + floating-alias swap warning (2026-12-16 meta-watch): DeepSeek swapped the checkpoint behind stable `deepseek-flash` id Dec 14 (1214, vendor TB 4.1 39.2→61.1) with no id/price change — a profile keyed to a floating alias silently re-tunes. Scope: profiles record dated checkpoint where known, `ra harness audit` warns when a pinned alias is known-floating or its checkpoint date moved, bench rows stamp checkpoint date when provider reports it. Proof = audit fixture with floating alias warns by name, dated pin stays quiet, existing matrix smoke green. **DONE 2026-12-16 via P9 637 below.**
- [x] Board/daemon drive-by hardening audit (2026-12-13 meta-watch): OpenCode GHSA-6rrh-crf8-pfvx — RCE via paired local web UI file-read. RA shape: token auth on every daemon route, pairing expiry, CORS/local-network checks. Proof = drive-by file-read fixture refused by name on every route; paired session still works; expired pairing refused.
  **DONE 2026-12-17 (loop iteration; close-out of the 2026-12-15 drive-by slice at line ~700, whose named residual was pairing expiry):** audit found Host/Origin/Sec-Fetch guard, no-CORS, token auth (non-loopback/configured), rate limit and audit log already present — the real gaps were (1) pairing expiry was browser-side only: a replayed stamped cookie past 30 days still authenticated (proven live pre-fix: 200), and (2) no route-census proof that every route is covered. Fix: `isTokenCookieExpired` in `ra/src/server/auth.ts` + daemon refuses a correct token in an expired stamped cookie `401 pairing_expired` with plain-words re-pair note (valid `?token=` re-pair link overrides and issues a fresh cookie; wrong token in an expired stamp stays generic 401, no validity oracle; not counted as auth failure); `DAEMON_ROUTES` exported for census. *Proof:* +6 tests in `ra/tests/daemon-driveby.test.ts` (already registered) — expiry unit boundaries (Max-Age exact, future/legacy/header/query), huge/malformed Host/Origin bounded refusals, live census over all 45 daemon+Board routes (tables disjoint): drive-by file-read fixture (secret in session + `secret.txt` via `/api/diff` params) refused 403 by name on every route under evil Host, cross-origin, and cross-site shapes with secret absent and no CORS/PNA grant; token bind missing/wrong token 401 on every route except named `/health` (pid only, drive-by still covers it); paired cookie session reaches every route; expired pairing 401 `pairing_expired` on `/`, `/api/board`, `/session`, `/api/diff`, re-pair override + fresh cookie works. Scoped driveby+cookie-renewal 36/0 (baseline 30/0), neighbours 101/0 across 8 files; full ra offline list (temp HOME, 2 chunks) 2462 pass/2 fail + 1966 pass/1 fail/2 skip — fails are pack-inventory temp-HOME env (solo real-HOME 7/0 proven) and brand-inventory drift from the docs edit (regen in this commit); anubis 394 pass/5 skip/0. No UI surface change, no captures. Residuals PROVISIONAL: legacy unstamped cookies authenticate once and renew into stamped form (no issue time to judge); the raw token itself is a permanent credential until rotated (expiry bounds the pairing cookie, not the token); wildcard bind Host relies on enforced token; cross-site top-level GET navigation allowed (SameSite=Strict cookie withheld, CORP same-origin blocks embedding reads).
- [x] Effort-aware routing + $/task table (2026-12-13 meta-watch): Astra vendor sweep (medium 62.4%/$1.31 vs max 67.3%/$4.40, low regresses) — effort is a routing axis with a knee, not a max-by-default. RA shape: lane selection encodes per-profile effort knees; run records + Board carry $/task per lane, vendor numbers labelled vendor until RA bench reproduces them. Proof = recorded-lane bench: knee-effort routing cuts $/task vs max-effort with zero pass@1 regression on the fixture set.
  **DONE 2026-12-18** (loop iteration): gap reproduced first (no knee field on any profile, no $/task in decision/records/Board). PROVISIONAL defaults: `HarnessProfile.effortKnee {level, evidence vendor|recorded|live, source, points[]}` recorded ONLY where sweep evidence exists — shipped matrix carries exactly one, gpt-6.3-astra medium (vendor sweep 2026-12-11 TB 4.1: low 49.7%/$0.68, medium 62.4%/$1.31, max 67.3%/$4.40, all vendor-labelled); absent knee = byte-identical decision, no invented knees. `effortFor`: recorded/live knees cap volume-role DEFAULT effort at the knee (named in label + decision.knee with $/task at knee/requested); vendor knees never move routing until RA bench reproduces them; leverage roles keep the high floor (knee never lowers safety/review-class lanes); explicit user --effort honoured untouched; org effort_ceiling still caps everything incl. knee (both named). New `ra/src/effort-knee.ts`: `effortKneeTable` ($/task table, evidence+source per row, hostile points dropped by name) + `compareKneeRouting` recorded-lane proof — 20 recorded fixtures: pass@1 0.80 both arms, 0 regressions, $/task $4.40→$1.31 recorded (−70.2% recorded, fixture arithmetic not live). Run record `effort.knee`, resolved-config `reasoning.knee` (+ ablation reasoning-effort field), Board Band $/task stat + active-effort knee suffix, all tier-labelled; generic-default selector means no knee claim rides active effort until the profile is actually selected. Proof: `ra/tests/effort-knee.test.ts` 16/0 registered offline (hostile NaN/negative/huge/unknown/duplicate, ceiling-vs-knee, leverage/user/vendor rules); negative control knee-cap neutered 4 fail, restored 16/0; neighbours 128/0 (model-effort/decision-lane/resolved-config/ablation/matrix/selector); full ra offline temp-HOME 4 chunks 4,777 pass / 2 skip / 3 fail — pack-inventory temp-HOME x2 + brand-inventory drift, all 3 solo real-HOME green after brand regen (19/0); anubis 410 pass / 5 skip / 0. Screenshots desktop+narrow `docs/assets/feverbug-effort-knee-2026-12-18-{desktop,narrow}.png` PASS provisional (Band $/TASK stat, vendor label wraps clean at 420px). Residual: Astra knee stays vendor/not-routing until a director-budgeted RA bench reproduces the sweep; no other profile has sweep evidence yet.
- [x] Pinned-model removal-date watcher (2026-12-13 meta-watch): Copilot removals due 2026-12-14; `ra harness audit` names superseded ids after the fact. RA shape: catalog carries scheduled-removal dates; audit warns before the date and suggests the successor lane. Proof = fixture catalog with a removal inside the warn window names model + date + successor; past-date removal is a finding, not a warning.
  **DONE 2026-12-17 (loop iteration, commit 4c1ccc3):** gap reproduced first — fixture removals in 3d and 16d past both reported clean. `ProfileRemoval {date, successor?, note?}` on the catalog profile (strict real-calendar YYYY-MM-DD via `isRemovalDate`, `validateProfile` rejects impossible dates/self/blank successor/oversized note, `formatProfile` names it); audit kinds `removal-scheduled` (warning list `removalWarnings`, like floatingAliases — PROVISIONAL: inside the 30d default warn window, `--removal-warn-days`, it warns naming model + date + days + successor lane while lead time remains, exit stays 0), `removal-passed` (removal today/past = FINDING exit 1), `removal-date-invalid` (malformed catalog date = finding, never silently ignored). Removal checks fire for every annotated profile with or without live evidence (explicit catalog fact; a dead lane breaks routing unbenched or not — unlike staleness scope, and only annotated profiles can fire). Successor honesty: missing named missing, unresolvable named unresolvable (never suggested as a lane), self-successor refused, alias resolves to real profile id; far-future removal silent even with a bad successor (named when the window opens). No real catalog profile carries a removal date — repo evidence names none for current profiles (Copilot Dec-14 removals were Fable 5/Haiku 4.5/etc, no such profiles, successor unknown); a test pins that absence so no date is invented, update it with provenance when a vendor notice lands. *Proof:* new `ra/tests/harness-removal-watcher.test.ts` (registered in offline list) 28/0 — window edge (30d warns/31d silent), removal today, past, malformed ×11 + leap/impossible, missing/unresolvable/self/alias successor, no-evidence firing, custom/zero/negative/NaN window, CLI flag usage exit 2 + `--json` shape; negative control neutered watcher 21 fail → restored 28/0. Neighbours audit+checkpoint+matrix+offline-drift+new 86/0. Full ra offline list (temp HOME, 2 chunks) 2408 pass/2 fail + 1685 pass/1 fail — fails are pack-inventory temp-HOME ×2 (solo real-HOME 7/0 proven) and brand-inventory drift (regen in close-out commit); anubis 385 pass/2 skip/0. Capture `docs/assets/feverbug-removal-watcher-2026-12-17-audit.txt` (fixture, fixed today, before/after; CLI surface only, no Board change). Residuals PROVISIONAL: 30d warn window + warning-not-finding inside it; successor resolution is catalog-only (a successor served by a gateway but absent from the catalog reads unresolvable); removal dates are hand-entered catalog facts — no vendor-feed ingestion.
- [x] Persistent-mode long-horizon audit (2026-12-12 meta-watch): Codex persistent mode runs up to 24h/problem. RA shape: long-horizon runs checkpoint/resume across process death with budget caps (wall/tokens/cost) named in the run record and enforced by name, never silent overrun. Proof = kill-and-resume fixture: run resumes from checkpoint, cap breach stops by name with totals reconciled.
  **DONE 2026-12-18** (loop iteration, `3be2181`): gap verified first —
  only a USD cap existed (`--max-budget-usd`); no wall/token caps, caps
  absent from the run record, no checkpoint/resume across process
  death for agent or pipeline runs. New `ra/src/long-horizon.ts`:
  opt-in caps {maxWallMs, maxTokens, maxCostUsd} (hostile values
  refused by name, never coerced; absent = behaviour + record
  unchanged), `checkCaps` breach names kind/cap/actual/totals
  (exactly-at-cap allowed, matching budget semantics), atomic
  checkpoint files (stage+rename, 4MiB cap, schema v1 agent|pipeline,
  every defect refused by name). Agent: caps enforced per-turn at the
  usage-accounting point beside --max-budget-usd (BudgetError exit 5,
  zero further model calls), checkpoint after every segment incl.
  cap-breach, resume seeds prior totals/elapsed so the meter never
  resets (explicit caps override checkpoint caps per-field
  PROVISIONAL; role/objective mismatch, done, and already-breached
  checkpoints refused by name before any model call), run record
  stamps `longHorizon {caps, totals, checkpointPath?, resumedFrom?,
  breach?}` only when opted in. Pipeline runner: cumulative caps
  across stages (remaining budget passed into each stage, between-
  stage check), checkpoint after every stage, resume skips completed
  stages (task/stage-prefix validated), incomplete stage's spend
  reconciles via BudgetError-carried totals, cap breach keeps
  BudgetError identity (exit 5). CLI: `ra run --max-wall-seconds S
  --max-tokens N --checkpoint FILE --resume-checkpoint FILE`
  (unreadable/malformed resume checkpoint = usage exit 2 up front;
  help registry updated). Proof: `ra/tests/long-horizon.test.ts`
  12/0 registered offline (pure caps/checkpoint hostile, fake-provider
  agent breach + kill-and-resume with totals reconciled 900→1800 tok,
  pipeline in-stage and between-stage death + resume-skip); negative
  control checkCaps neutered 5 fail, restored 12/0; neighbours
  compaction/cli-help/headless-flags/run-command/exit-codes green
  (headless session test temp-HOME env fail, solo real-HOME 10/0);
  full ra offline temp-HOME 4 chunks 4,789 pass / 2 skip / 3 fail —
  2 pack-inventory temp-HOME (solo real-HOME 7/0) + 1 brand-inventory
  drift (regen, solo 12/0) -> effective 4,792/0; anubis 410 pass /
  5 skip / 0. No UI surface changed, no screenshots. Residuals:
  enforcement is per-turn/between-stage (one in-flight provider call
  can overrun the wall cap until it returns — named, not hidden);
  subagent spawns do not inherit caps; elapsed excludes dead time
  between death and resume (cap bounds work, not calendar,
  PROVISIONAL); plan-only pipeline checkpoint stays "running".
  *Subagent-inheritance residual closed 2026-12-19 (loop iteration,
  `c12633e`):* spawns inherit the REMAINING caps — `remainingCaps`
  (`ra/src/long-horizon.ts`) derives wall/token/cost left after
  parent spend (unset stays unset, exhausted floors at 0, hostile
  totals fail closed to 0, integer caps floor), wired in the spawn
  seam beside remaining-USD; nested spawns re-derive from the
  child's own state; the checkpoint file never inherits. A child
  breaching its inherited cap stops inside its own turn, its
  reconciled totals append to the parent before the named rethrow
  (`budget exceeded during subagent spawn (inherited remaining
  caps): ...`), so the parent checkpoint never under-reports.
  Proof: +5 tests `ra/tests/long-horizon.test.ts` 17/0 (pure
  remaining/hostile, fake-provider within-cap reconcile 2700 tok,
  child breach at remaining 600 with checkpoint totals 1800,
  nested grandchild bounded at 200); negative control wiring
  stashed 15 pass / 2 fail, restored; neighbours side-call-usage +
  image-subagent-inherit + legion-usage 28/0; full ra offline
  temp-HOME 4 chunks 5,209 pass / 2 skip / 2 fail — both
  pack-inventory temp-HOME env (solo temp-HOME 5/2, real-HOME 7/0)
  -> effective 5,211/0/2skip across 368 files; anubis 420 pass /
  5 skip / 0 fail across 44 files; brand-inventory regen 12/0.
  No UI surface changed, no screenshots. Residuals: in-flight call
  overrun, dead-time exclusion, plan-only checkpoint (above);
  escalation/budget-downshift runtime-feature re-warn (914, closed 2026-12-19).
- [x] Matrix-refresh candidate 2026-12-17 (daily meta-watch; **DONE same day**: `deepseek-v4.1-flash-1214` profile, checkpoint pin 1214, 120 profiles, smoke 5763/5763, official TB 57.0% vs vendor 61.1% labelled, alias pins vs 1017/base): Dec-14 checkpoint now #2 by OpenRouter tokens (12.4%) with no dated profile — floating-base evidence must never describe it. Watch queued: Sakana Fugu Max v2 independent numbers before any profile.
- [x] Matrix-refresh candidate 2026-12-18 (daily meta-watch; **DONE same day**: `sabi-noema-1.5` profile, 121 profiles, smoke 5814/5814; open-weight 27B on Qwen3.8-27B + LoopRes, maker numbers labelled vendor, bare `noema-1.5` namesake pin; baseline reds fixed same slice: cli-help/non-tty sessions spawns isolated/bounded after the 6,454-session real store passed spawnSync maxBuffer, brand-inventory regen). Smoke-passed only — not tuned.
- [x] Matrix-refresh candidate 2026-12-20 (daily meta-watch; **DONE same day**: `mistral-5-nano` profile, 126 profiles, smoke 6070/6070; preview licence + q4 53 GB memory floor in notes, 1M ctx listed [secondary; not run by source] never cited as verified, planning budget stays local-large 96k; Flash 422B-A24B not profiled, bare `mistral-5` not an alias — infers mistral family only, claims neither Nano nor Flash; alias pins + negative control (bare-alias mutation 1 fail → restored); harness-matrix 30/0, neighbours legion+iterate 51/0 combined scoped 81/0, brand-inventory 12/0 no drift; full ra offline temp-HOME 4 exact-path chunks 5,117 pass / 2 fail across 372 files — both pack-inventory temp-HOME env (solo real-HOME 7/0) → effective 5,119/0; anubis 481 pass / 2 skip / 0 fail across 47 files). Smoke-passed only — not tuned. Residual: live cells owed (workstation-class 53 GB lane; director budget / LAN route).
- [x] Matrix-refresh candidates 2026-12-22 (daily meta-watch; **DONE same day**: `claude-opus-5.6` + `claude-sonnet-5.6` dated profiles, 128 profiles, smoke 6164/6164; Claude Code 2.1.354 defaults Dec 21, 1M ctx, $4/$20 + $2/$10 per Mtok [secondary digest, not run]; no independent 5.6 benchmark row found, 5.5 evidence pinned non-transferring, bare opus/sonnet claim no checkpoint; harness-matrix+legion+iterate scoped 82/0). Smoke-passed only — not tuned. Proof: full ra offline temp-HOME chunk1 3,502 pass / 2 skip / 2 fail (known pack-inventory temp-HOME env, solo real-HOME 7/0), chunk2 2,643 pass / 1 fail (5s timeout flake in prior bounds test, solo 5/0) -> effective 6,148 pass / 2 skip / 0 fail; anubis 524 pass / 5 skip / 0 fail across 53 files; CLI capture `docs/assets/feverbug-matrix-56-2026-12-22.txt` (logic-only, no Board/TUI surface changed). Residual: live 5.6 cells owed (director budget).
- [x] MCP-skills GA parity audit (2026-12-20 meta-watch; **DONE same day**, `8913703`): audit `docs/MCP_SKILLS_GA_AUDIT.md` — RA spoke pre-GA Beta only (`skills/get {name}` inline content); GA SEP-2640 Final entries are `{uri, frontmatter, resources}` with bytes via `resources/read`. Implemented GA shape additively (legacy kept, GA-listed never downgrades): manifest validation (<=512 files, <=16 MiB, SKILL.md included, bad/dup refused by name), `resources:"dynamic"` named with content pin, get-by-URI refresh, resources/read text/blob with URI-mismatch refusal, host MUST size+SHA-256 verify + frontmatter field-by-field compare (mismatch = named refusal), approval binds complete URI+digest set (added supporting file = changed). Proof: mcp-skills 12/0 (4 new GA tests; negative control verify-neutered 1 fail -> restored), neighbours mcp/mcp-pool/mcp-resilience/skills-native/offline-drift 91/0 + mcp-tasks/brand-inventory 31/0 combined scoped, anubis full 490 pass/5 skip/0 (49 files), ra offline chunk 00 temp-HOME 1,751/0 (111 files; chunks 01-03 not run inside iteration clock under fleet load — no full-ra green claimed). No UI surface, no screenshots. Residuals queued below; auto-surface stays director-gated.
- [x] MCP-skills GA residuals (2026-12-20 audit; **DONE same day** except directory/read + client protocol revision, re-queued below): capability negotiation (initialize-negotiated protocol/capability/extension keys captured keys-only on stdio/HTTP/SSE transports + `pool.negotiated()`; extension declared = GA mode, GA-revision >=2026-07-28 without it gets one `server/discover` and declared-no-skills refuses by name, legacy servers never probed so a silent unknown-method server cannot stall the list — real stdio fixture proved it), `skills/list` pagination (cursor followed <=16 pages, 512 cap, cursor-loop/malformed cursor refused by name, cross-page dup refused, page-cap truncation named), supporting-file on-demand fetch (`fetchMcpSkillFile`: manifest-bound, approval-gated needs-approval/changed, size+SHA-256 verified, off-manifest/tamper refused, bytes only never context-loadable), URI-keyed approval identity (GA pin keyed `uri:<uri>`, legacy name pin does not satisfy it, revoke-by-name drops URI pin). Proof: mcp-skills 17/0 (5 new; negative control cursor-loop guard neutered 16/1 -> restored), neighbours mcp/mcp-pool/mcp-resilience/skills-native/mcp-tasks/brand-inventory 107/0 effective (brand doc regen), anubis full 490 pass/5 skip/0 (49 files); ra full offline not run inside iteration clock — no full-ra green claimed; no UI surface, no screenshots. Auto-surface stays director-gated.
- [x] MCP-skills GA residuals 2 (2026-12-20; **DONE same day** except per-file permission, director-gated auto-surface): client initializes protocol 2026-07-28 declaring `io.modelcontextprotocol/skills` client capability (all 3 transports, one legacy 2024-11-05 retry on JSON-RPC initialize error, transport failures never retry; real stdio fixture proves GA accept + strict-legacy retry); `resources.directoryRead` captured at initialize/discover; `resources/directory/read` consumed via `listMcpSkillDirectory` + `ra mcp skills <server> files <skill>` — declared-capability gated (undeclared refused by name, never probed), prefix-bound listing (out-of-directory/dup/bad entries refused by name, 512 cap, invalid size/digest dropped), listing only, no bytes loaded. Proof: mcp-skills 23/0 (6 new; negative control prefix-bind neutered 22/1 -> restored), neighbours mcp/pool/resilience/tasks/skills-native/cli-help 130 pass + brand-inventory regen, second batch brand/auth/http-offline/sse-bounds/tool-cache 55/0. No UI surface, no screenshots. PROVISIONAL: extension capability value {} + directory/read result shape tolerant until a GA server proves otherwise.
- [ ] Silent-substitution pin audit (2026-12-21 meta-watch): rival
  harnesses drew user reports of silent model downgrades (Codex) and
  silent MCP server approval (Gemini CLI) [community, unverified].
  Audit + hostile-pin RA: every fallback/model-pin substitution emits
  a named event in the run record, no MCP server/skill approval is
  ever implicit, external-memory import (Codex 0.179 default-on
  shape) never happens without a named opt-in. Proof: grep audit +
  pins per surface, scoped + full numbers.
- [ ] Watch 2026-12-21 meta: GPT-6.3 Astra independent replication
  (TB 4.1 board 68.2% vs vendor 67.3%); Codex 0.180 stable; Cline
  direction under Replit (acquired Dec 16 [secondary]).
- [x] W1-m residual: stdin prompt cap + undrained git pipes + spawnSync bounds (2026-12-20; **DONE same day**): `ra run` stdin prompt was the last unbounded input (`new Response(Bun.stdin.stream()).text()`) while --prompt-file was capped — now `readTextCappedStrict` (proc-output.ts) enforces the same 4 MiB `CLI_PROMPT_MAX_BYTES`, cancels the stream, refuses whole by name (a truncated prompt would silently change the task); live proof 5 MB stdin refused named. Legion lead `git worktree add` and pilot `git checkout` revert piped stdout/stderr and never read them, failures silent — lead now drains capped and names isolation loss on fallback, pilot revert throws named (CLI exits runtime, second mode never runs on a dirty tree faking the comparison). `ra update` git status/pull spawnSync gain timeout+16 MiB maxBuffer+named spawn errors; harvest generated verify gains 16 MiB maxBuffer (default 1 MiB ENOBUFS) + spawn-error detail. Proof: proc-output-bounds 13/0 (3 new; negative control cap-check neutered 12/1 -> restored), neighbours hooks 44/0 + legion-usage 14/0 + harvest 2/0 + bench-harvest-read-bounds 4/0 + update-check 10/0 solo, tmp-leak+brand-inventory regen 30/0 combined; full ra offline temp-HOME 4 chunks 5,679 pass/2 skip/4 fail — pack-inventory temp-HOME x2 (solo real-HOME 7/0), brand-inventory drift (regen 12/0), tmp-leak mkdtemp cleanup in the new test (fixed, solo green) -> effective 5,683/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots. Residuals: secret-scan 512 MiB maxBuffer deliberate (full-history scan); editor spawnSync inherit-stdio untouched.
- [x] W1-m residual: subprocess time bounds completeness (2026-12-20; **DONE same day**): capped output did not bound time — workflow gate command/test checks, pack-proof gitRead, legion worktree add and pilot revert had no kill timer (silent hang = caller held forever); polyglot git clone (network) + harvest git/archive/tar had no timeout, tribunal ls-files/hardware/TUI-branch rode the 1MiB default pipe. Now shared `armProcKill`/`resolveProcTimeoutMs` (proc-output.ts; hostile values fall back, oversized clamp 1h, never unbounded) wired PROVISIONAL: gate check 600s named in detail never a pass, proof git 30s snapshot refused, worktree 120s, pilot revert 60s, clone 600s+16MiB named failure, sparse 120s, harvest git 60s/archive+tar 300s, ls-files 4MiB, hardware 1MiB, branch 64KiB. Proof: proc-output-bounds 17/0 (4 new: real hanging child killed+named, clear() spares finishing child, hostile resolver table, source pins all sites; negative control pre-fix exports absent 0/1), neighbours 115/0 settled (first pass 114/1 5s contention), full ra offline temp-HOME 4 chunks 5,685 pass/2 skip/2 fail — both known pack-inventory temp-HOME (solo real-HOME 7/0) -> effective 5,687/0/2skip; anubis 490 pass/5 skip/0. No UI surface, no screenshots. Residuals: secret-scan deliberate long scan (no timeout by design), editor inherit-stdio.
- [x] W1-m residual: hostile timeout values on remaining kill timers (2026-12-20): audit found raw setTimeout kill timers taking caller/config/env timeouts — NaN/Infinity/>2^31 values collapse to a 1ms timer (proven bun), killing the child instantly with a false verdict; pack validation even passes NaN (both comparisons false). Sites: expandPreExec param, legion runArgv local.timeoutMs, pack runPackTool+validation, plugin hook handler.timeout, bench runVerify huge meta, external runPython env/opts, sandbox spawnCommand options. Wire resolveProcTimeoutMs (hostile fallback, 1h clamp PROVISIONAL) at each; hooks/runner already config-validated, untouched.
- [x] W1-m residual: run-deadline timer overflow (2026-12-20; **DONE same day**): `withAgentRun` (execution.ts) arms the central run deadline with raw `setTimeout(timeout)` where timeout is config `agent_limits.timeout_ms` (also runner per-stage x stages, moa --timeout, bench floor) — `limit()` accepts any positive safe integer, so a >2^31-1 value (e.g. 30 days = 2592000000, plausible long-horizon intent) collapses to a 1ms timer (proven bun TimeoutOverflowWarning) and the run aborts instantly with a false 'Run deadline exceeded'. Clamp to the timer-safe ceiling PROVISIONAL at the one funnel; invalid values keep the named positive-integer refusal; abort message names the effective bound. Proof: edge-concurrency 23/0 (1 new hostile; negative control pre-fix export absent + live 1ms-collapse proof), neighbours 104/0, full ra offline temp-HOME 4 chunks 5,689 pass/2 skip/4 fail — pack-inventory temp-HOME x2 + sessions-pagination 5s contention timeout (settled rerun both files 31/0) + brand-inventory drift (regen, 12/0) -> effective 5,693/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-run-deadline-overflow.txt`.
- [x] W1-m residual: lane pacing hostile epoch/window values (2026-12-21; **DONE same day**): disk `providerResetAt`/`windowStart` beyond Date range crashed `state()` (RangeError toISOString, proven live); tiny/fractional `window_ms` made rollover iterate elapsed/span (hang); hostile retry-after persisted absurd reset; 30d window+threshold armed >2^31-1 pacing waits in paceWave/legion queue (timer collapse, spawn into spent window). Fix: epoch-bounded load validation (lane resets by name, others preserved), O(1) arithmetic rollover, hint reset ceiling, `PACE_WAIT_CEILING_MS` — paceWave schedules-after-reset, legion denies by name, near resets still wait inline. Proof: usage-lanes+router-lanes 41/0 (5 new; negative control pre-fix 2 fail + tiny-window hang timeout), neighbours 51/0, full ra offline temp-HOME 4 chunks 5,695 pass/2 skip/3 fail — pack-inventory temp-HOME x2 (solo real-HOME 7/0) + brand-inventory drift (regen, 12/0) -> effective 5,698/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-lane-pacing-hostile.txt`. Residuals: config window/threshold magnitudes still user-trusted (bounded by behaviour above, no floor invented).
- [x] W1-m residual: hostile pacing/reset header values (2026-12-21; **DONE same day**): header parser `parseRetryHints` (endpoint-errors.ts) trusted network values — absurd `x-ratelimit-reset` epoch crashed `new Date(epochMs).toISOString()` RangeError while building the 429 error itself (proven live, incl. `providerErrorFromStatus`), same crash in `parseProviderRateLimit` healthy-response snapshot; `retry-after: 1e300` paced retries/lane resets by 1e303 ms. Body hints already capped 366d; headers now share `MAX_RETRY_HINT_AHEAD_MS` 366d PROVISIONAL — absurd hints dropped (never clamped/fabricated/thrown), sane hints unchanged, absurd retry-after does not mask a sane reset, hostile `now` falls back. Proof: endpoint-errors 14/0 (1 new hostile; negative control pre-fix live repro crash + export absent), neighbours 80/0, full ra offline temp-HOME 4 chunks 5,696 pass/2 skip/3 fail — pack-inventory temp-HOME x2 (solo real-HOME 7/0) + brand-inventory drift (regen, 12/0) -> effective 5,699/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-retry-hint-hostile.txt`.
- [x] W1-m residual: hostile session/checkpoint disk timestamps (2026-12-21; **DONE same day**): `normalizeSession` kept any finite `created`/message `ts` and any-number `updated` (NaN/Infinity included), session-index summaries and checkpoint manifests finite-only — a hand-mangled/hostile file with `created: 1e300` crashed export/list/Board render with Date RangeError (proven live). Now `saneEpochMs`/`EPOCH_MS_MAX` (bounded-json.ts, JS Date-max ceiling, lane precedent) at every funnel: message/redo/checkpoint-mark/inProgress ts degrade to 0-unknown, absurd `created` to now, absurd `updated` dropped, hostile index summaries dropped for reparse, absurd checkpoint-manifest entries dropped; renderable values incl. far-future clock-skew (year-2286 sort fixture) byte-identical — first cut at a 2100 ceiling broke that fixture and was corrected to Date-max. Proof: session-timestamp-hostile 4/0 registered offline (negative control pre-fix export absent + live crash), neighbours session-index+new 20/0, model-switch solo 24/0 (2 contention timeouts combined), full ra offline list temp-HOME 4 chunks 5,174 pass/4 fail — pack-inventory temp-HOME x2 + brand drift (regen) + session-index ceiling (fixed above), settled reruns pack+brand 19/0 real-HOME, startup-perf contention solo 1/0 -> effective 5,178/0; anubis offline list 481 pass/2 skip/0 (47 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-session-timestamp-hostile.txt`.
- [x] W1-m residual: hostile diff line-count quadratic (2026-12-21; **DONE same day**): `diffLines` (diff.ts) raw LCS table O(n·m) fed whole files with no line cap by approval preview (`editDiffPreview`, agent gateEdit old/new) and tribunal `linesOf` — checkpoint/daemon/commands/board-undo/TUI callers already guard line product, these did not; proven live on 0118f00: 8k×8k all-different lines 1.9s/518MB RSS, approval preview 11.3s rendering 40 lines, 20k-line pair extrapolates ~3GB OOM at the approval gate. Fix at funnel: common prefix/suffix trim (exact LCS add/remove counts preserved; huge file + small edit linear), middle above `DIFF_MAX_LINE_PRODUCT` 4_000_000 (checkpoint/board-undo precedent, PROVISIONAL) degrades to coarse remove-all/add-all valid transform, counts upper-bound in that regime only (exact-count callers already refuse/null upstream). Proof: diff-hostile-bounds 7/0 registered offline (20k-line 1-change exact, coarse-middle transform validity, prefix/suffix survival, preview bound; negative control pre-fix export absent + live quadratic repro), neighbours diff+checkpoint-diff+approvals+tribunal+board-undo+tui-upgrade 114/0, full ra offline list temp-HOME 4 chunks 5,706 pass/2 skip/4 fail — pack-inventory temp-HOME x2 + brand-inventory drift (regen --write) + 1 contention (chunk02 settled rerun 1,396/0), pack+brand solo real-HOME 19/0 -> effective 5,710/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-diff-hostile-bounds.txt`. Residual next: tribunal counts upper-bound above cap (documented); next W1-m audit surface.
- [x] W1-m residual: plugin digest hostile read bounds (2026-12-21; **DONE same day**): `treeDigest` (plugins/digest.ts) checked its 64 MiB byte cap only AFTER `readFileSync` loaded each member whole — proven live on 3226692: 300 MB member cost 1.35 s / +293 MB RSS before refusal, multi-GB member OOMs at the pin/verify gate; fifo root blocked on open; nesting recursed unnamed. Fix at funnel: stat-first named refusal (cumulative + `replaceRootFile` bytes), 64 KiB chunked hashing with in-flight budget re-check (file growing mid-read cannot outrun cap), non-regular root refused by name, `DIGEST_MAX_DEPTH` 64 PROVISIONAL; digest values byte-identical (multi-chunk equivalence pinned). Proof: plugin-digest-hostile-bounds 6/0 registered offline (oversize sparse refused <1 s named, exact-at-cap, cumulative, replace-bytes, fifo, depth; negative control pre-fix import-absent 0 pass + live RSS repro), plugin neighbours 100/0 (8 files), full ra offline temp-HOME 4 chunks 5,713 pass/2 skip/3 fail — pack-inventory temp-HOME x2 + brand drift (regen) solo-verified below -> effective 5,716/0/2skip (pack+brand solo real-HOME 19/0); anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-plugin-digest-hostile-bounds.txt`. Residual next: next W1-m audit surface.
- [x] W1-m residual: glob-regex exponential backtracking (2026-12-21; **DONE same day**): glob patterns compiled to RegExp (`*`→`.*`) at five sites — permission bash rules, agent `bashPatternMatches`, plugin source-policy wildcard, bench mergeability `scopeMatch`, hook `matcherMatches` — proven live on 20ee2d2: rule `*a`×12+`b` vs command `a`×48 hung the bash permission gate >10 s, and pattern `?foo` crashed it with RegExp SyntaxError (escape set missed `?`). Fix: shared linear matcher `ra/src/glob-match.ts` (greedy two-pointer, last-star backtrack, O(pattern×target); `*` any-but-newline as old `.*`, segment variant `*`/`**` = `[^/]*`/`.*`, all other chars literal — undocumented `?`-quantifier behaviour retired PROVISIONAL), all five sites rewired (`matcherToRegExp` export kept for compat, no longer the matching path). Proof: glob-match-hostile 6/0 registered offline (hostile timing, gate hang/crash pins, 4,000-case seeded differential fuzz vs old regex semantics, segment/hook pins), neighbours permission+matrix+hooks+source-policy+mergeability 113/0, full ra offline temp-HOME 4 chunks 5,719 pass/2 skip/3 fail — pack-inventory temp-HOME ×2 (solo real-HOME 7/0) + brand-inventory drift (regen --write, solo 12/0) -> effective 5,722/0/2skip; anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-glob-regex-hostile.txt`.
- [x] W1-m residual: agent-file bounded reads (2026-12-21; **DONE same day**): catalog capped agent markdown at `AGENT_FILE_MAX_BYTES` (256 KiB) but prompt/meta/permission loading in `ra/src/agent.ts` re-read the winning file whole unbounded, and the mentor direct-patch target likewise — proven live on eec61af: 400,042-byte project agent parsed whole past the cap, fifo agent file blocked `loadAgentMeta` forever (timeout exit 124). Fix: shared `readAgentFile` (same catalog cap PROVISIONAL, stat-first via `readTextFileBounded`, refused-whole named on stderr); prompt falls back to `You are <role>.`, meta `{}`, permissions FAIL CLOSED (all tools deny + bash `*` deny — refusing a permission file never loosens its denies); mentor patch target bounded at the 8 MiB edit cap; zero `readFileSync` left in agent.ts (source-pinned). Proof: agent-file-bounded 6/0 registered offline (normal unchanged, oversize fail-closed, exactly-at-cap loads, fifo fast-refuse, dir/missing semantics, source pin), neighbours 65/0 across 6 files, full ra offline temp-HOME 4 chunks 5,725 pass/2 skip/3 fail — pack-inventory temp-HOME x2 + brand-inventory drift (regen; solo real-HOME both files 19/0) -> effective 5,728/0/2skip (5,722 + 6 new); anubis 490 pass/5 skip/0 (49 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-agent-file-bounded-hostile.txt`.
- [x] W1-m residual: Board skill SKILL.md bounded reads (2026-12-21; **DONE same day**): loader caps SKILL.md at `SKILL_MD_MAX_BYTES` (1 MiB) but Board edit `resolveWinning`/save-recheck (`board-skills-edit.ts`) re-read the winning file whole unbounded and import `collisionMark` (`board-skills-import.ts`) hashed the existing SKILL.md whole-buffer — proven live on 5bd7351: 200 MiB user SKILL.md hung `loadBoardSkillEdit` >35 s (killed). Fix: edit load/save via `readTextFileBounded` at the loader cap, oversize locks honestly by name (size+cap, plain twin, fields/baseSha256 withheld, save 422 `skill_edit_locked`, file untouched, grown-huge recheck fails closed as changed); collision hash streamed via `streamFileIntoHash` (digest identical, same-size deep swap still refuses at confirm). Proof: `ra/tests/board-skill-md-bounded.test.ts` 6/0 registered offline (negative control pre-fix 5 pass/1 fail in 53 s vs 6/0 in 1.3 s); hostile proof `docs/assets/w1m-board-skill-md-bounded-hostile.txt`; full ra offline temp-HOME 4 chunks 5,731 pass / 2 skip / 3 fail — 2 pack-inventory temp-HOME (solo real-HOME green) + 1 brand-inventory drift (regen, solo green) -> effective 5,734/0/2skip; anubis 481 pass / 2 skip / 0 fail across 47 files; brand-inventory regen. No UI surface changed, no screenshots.
- [x] W1-m residual: anubis store bounded reads (2026-12-21; **DONE same day**): anubis `~/.ra` stores + `.env` were the last uncapped whole-file reads — env, history.jsonl, latency, quota, usage/session-usage ledgers, last-run (+ `/show` artifact), budget ledger — proven live on e6f9caf: fifo quota.json blocked `quotaHealth()` (timeout 124), 60 MB latency.json cost 2.0 s / 396 MB RSS. Fix via shared bounded helpers (caps PROVISIONAL: env/quota/latency/budget 1 MiB, history bounded tail 4 MiB newest-records, last-run 4 MiB, usage 16 MiB, `/show` head 64 KiB); oversize/non-regular takes each store's existing corrupt/fresh path by name (env ignored whole, never partially parsed; usage/budget backup-rename preserved), normal files unchanged. Proof: `anubis/tests/store-bounded.test.ts` 7/0 registered offline (oversize-but-valid per store, fifo subprocess fast-refuse; negative control pre-fix import-absent + live fifo/RSS repro), neighbours 83/0 across 5 files, full anubis temp-HOME 497 pass/5 skip/0 fail (50 files), full ra offline temp-HOME single run 5,206 pass/3 fail (381 files) — pack-inventory temp-HOME x2 + daemon SSE cap solo real-HOME both files 24/0 -> effective 5,209/0; brand-inventory regen. No UI surface, no screenshots; measured proof `docs/assets/w1m-anubis-store-bounded-hostile.txt`. Residual next: anubis setup ra.json merge read + runner/verify workspace-file reads, or next W1-m audit surface.
- [x] W1-m residual: anubis setup/runner/verify bounded reads (2026-12-21; **DONE same day**): the queued residual from the store slice — setup ra.json merge read, runner stub/repair artifact reads (index.html/hello.py), verify html/js/ts artifact reads were whole unbounded; proven live on a3a996e: fifo ra.json/index.html/page.html each blocked saveSetupChoice/ensureTaskArtifacts/verifyLastRun forever (timeout 124), 60 MB index.html read whole twice in the stub pass. Fix via shared bounded helpers (caps PROVISIONAL: setup merge 16 MiB, runner artifact 4 MiB, verify artifact 4 MiB, verify html head 64 KiB): oversize/non-regular ra.json refuses by name instead of the corrupt path silently overwriting the user's config (corrupt still fresh-merges); oversize/fifo artifacts present-and-untouchable, never stubbed over or repair-rewritten; verify fails by name with size/cap, huge html still doctype-checked via head read. Proof: `anubis/tests/artifact-bounded.test.ts` 13/0 registered offline (negative control pre-fix import-absent + live fifo repro), neighbours 49/0 across 5 files, full anubis temp-HOME 510 pass/5 skip/0 fail (51 files; offline-list subset 501/2skip/0), full ra offline temp-HOME single run 5,207 pass/2 fail (381 files) — pack-inventory temp-HOME x2 solo real-HOME 7/0 -> effective 5,209/0; brand-inventory regen. No UI surface, no screenshots; measured proof `docs/assets/w1m-anubis-artifact-bounded-hostile.txt`. Residual next: anubis ui.ts theme read TOCTOU grow (stat-capped, recheck absent) + config.ts CONFIG_FILE_MAX_BYTES=16*10216*1024 (~167 MiB, likely typo for 16 MiB — director/owner call before tightening), or next W1-m audit surface.
- [x] W1-m residual: IDE RPC stdio bounded lines (2026-12-21; **DONE same day**): `ra ide` JSON-RPC `serveRpc` used readline — a peer line buffered whole unbounded and request shape unvalidated; proven live on 5b5e7ca: 8 MiB no-newline line silently swallowed (no cap/refusal), `null\n` crashed the server exit 1 with later `ra/health` never answered. Fix: bounded byte-stream parser, `IDE_RPC_MAX_LINE_BYTES` 4 MiB PROVISIONAL (aligned CLI prompt cap), at most cap retained however chunked, oversize discarded to next newline + refused by name (-32600 cap named) + resync, CRLF terminator not counted, exactly-at-cap accepted/cap+1 refused, non-object/missing-method/bad-id refused -32600 and server keeps serving, malformed JSON still skipped, unterminated final line still served. Proof: `ra/tests/ide.test.ts` 11/0 (4 existing + 7 hostile, already offline-registered; negative control pre-fix export-absent + live CLI repro), post-fix live CLI oversize/null both refused then health answered exit 0, full offline list temp-HOME single run 5,714 pass/2 skip/3 fail (430 files) — pack-inventory temp-HOME x2 solo real-HOME 7/0 + brand-inventory drift (regen, solo 12/0) -> effective 5,717/2skip/0; anubis alone 510 pass/5 skip/0 (51 files). No UI surface, no screenshots; measured proof `docs/assets/w1m-ide-rpc-bounded-hostile.txt`. Residual next: anubis ui.ts theme read TOCTOU grow + config.ts CONFIG_FILE_MAX_BYTES ~167 MiB typo question (owner call), or next W1-m audit surface.
- [x] W1-m residual: bounded-read TOCTOU + theme read (2026-12-21; **DONE same day**): the named residual from the IDE RPC slice — shared `readFileBounded` and the anubis theme loader both stat-capped then read whole, so a file growing after stat (or lying about stat size) loaded whole past the cap before refusal; proven live on c0876db: theme symlink -> /proc/kallsyms (stat 0, 10,146,080 real bytes, 16 KiB cap) read whole in 143 ms and misnamed "malformed JSON", helper refused only after 10 MB in memory. Fix: fd read capped at cap+1 bytes (64 KiB chunks), O_NONBLOCK open + fstat recheck (swap-to-fifo/dir refuses unreadable, never blocks), invalid cap (negative/NaN/Infinity) fails closed as too_large, fractional caps floor; theme loader migrated to `readTextFileBounded` (oversize refuses over-cap by filename, valid siblings load). Post-fix same proof: over-cap refusal in 2 ms. Proof: `ra/tests/bounded-read-toctou.test.ts` 5/0 registered offline + `anubis/tests/user-themes.test.ts` +2 pins (negative control pre-fix src 11 pass/2 fail; helper procfs pin passes pre-fix on reason, bytes-read difference proven by timing/RSS), neighbours 45/0, full ra offline temp-HOME 5,218 pass/3 fail (382 files) — pack-inventory temp-HOME x2 solo real-HOME 7/0 + brand drift regen solo 12/0 -> effective 5,221/0; anubis full 512 pass/5 skip/0 (51 files), offline subset 503/2skip/0; brand-inventory regen. No UI surface, no screenshots; measured proof `docs/assets/w1m-bounded-read-toctou-hostile.txt`. Residual next: stat-then-whole-read sites not yet on the helper (session index, board-undo inspect, mcp tool-cache/approvals/tasks, long-horizon checkpoint, routing-journal) + head/tail/stream helper open-race; config.ts CONFIG_FILE_MAX_BYTES ~167 MiB typo question (owner call).
- [x] W1-m residual: stat-then-whole-read sites migration (2026-12-21; **DONE same day**): the named residual from the TOCTOU slice — session index, board-undo inspect, MCP tool-cache/approvals/tasks, long-horizon checkpoint and routing-journal tail all stat-capped then read whole; proven live on 283de34: fifo at approvals/tasks/cache/checkpoint/journal each hung past 3 s (rc=124), cache symlink -> /proc/kallsyms read whole misnamed "corrupt". Fix: all seven ride the fd-capped bounded helpers with per-site refusal semantics preserved (missing/oversize/unreadable named as before; undo preview refuses the entry by name instead of throw/hang; journal partial-first-line dropped per helper contract); head/tail/stream helpers got O_NONBLOCK+fstat open-race recheck, invalid-cap refusal, infinite-retain guard. Proof: `ra/tests/bounded-read-sites.test.ts` 6/0 registered offline, neighbours bounded-toctou 5/0, mcp-tool-cache 10/0, mcp-tasks 7/0, mcp-skills 23/0, long-horizon 17/0, board-undo 33/0, session-index 15/1 (5 s CLI timeout under multi-crew load); measured proof `docs/assets/w1m-bounded-read-sites-hostile.txt`; brand-inventory regen. No UI surface, no screenshots. Residual next: config.ts CONFIG_FILE_MAX_BYTES ~167 MiB typo question (owner call); remaining unbounded-reads audit.
- [x] Local degraded-load warning (2026-12-18 meta-watch): profiles may declare required runtime features (Sabi LoopRes class — stock llama.cpp/vLLM/SGLang silently run a third shallower); local discovery/doctor warns by name when a served local model needs a runtime feature RA cannot verify, instead of letting bench numbers under-rate it silently. Proof = fixture profile with required feature + stock-runtime discovery emits named warning; no-feature profiles unchanged.
  **DONE 2026-12-18 (loop iteration):** gap was real — the Noema-1.5 hazard lived only in profile notes; doctor/agent bind were silent. Now `HarnessProfile.requiredRuntimeFeatures` (feature slug + degraded + verify, validated 1..4 rows, no dups; declared on `sabi-noema-1.5` as `loopres-second-pass`, bare `noema-1.5` namesake does not inherit) + pure assessor `ra/src/harness/runtime-features.ts`: local lane warns BY NAME (model, profile, feature, degradation, verify step, bench under-rate note), never refuses (PROVISIONAL — degraded still answers; cloud lane out of scope PROVISIONAL, hosted runtime is the vendor's); operator verification via `RA_VERIFIED_RUNTIME_FEATURES=<slug>` silences exactly that feature (empty/hostile values verify nothing); hostile rows drop/sanitise (no terminal escapes). Wired: doctor discovery per-model warning + info row, agent bind (keyed on selector CANDIDATE so generic-default cannot mask the hazard; stamped `result.context.runtimeFeatureWarnings`), resolved-config `context.required/unverifiedRuntimeFeatures` (candidate union) + `ra harness config` line, `formatProfile`. Warning-only field excluded from profile fingerprint (evidence not voided). *Proof:* `ra/tests/runtime-features.test.ts` 12/0 registered offline (declaration/validation/hostile, assessor, env parse, resolved-config incl. generic-mask case, fake-local agent bind warn/verified/no-feature); negative control assessor neutered 4 fail → restored 12/0; neighbours 190/0 (matrix/resolved/selector/wiring/iterate/audit/checkpoint/floor/doctor) + brand-inventory regen 12/0; fake-Ollama doctor proof + CLI config proof in `docs/assets/feverbug-runtime-features-2026-12-18.txt` (recorded/mocked lane, crew eyeball provisional); `bun build` + `--version` clean. No Board/TUI surface changed, no screenshots. Residuals PROVISIONAL: verification is operator-recorded (no stock server reports the feature on the wire — a future probe seam could read it).
  *Residuals closed 2026-12-19 (loop iteration):* setup pick + fallback bind now warn by name. `setupRuntimeFeatureWarnings` (`ra/src/setup.ts`) judges the picked small/big lanes (candidate profile, deduped across lanes, verified-env silences, warn-never-refuse/re-pick PROVISIONAL): `ra setup --json` carries `warnings[]` (absent when none, shape unchanged), text flow logs them, TUI wizard names the feature on the pick screen before confirm. Agent fallback bind re-warns via a shared per-run (model, feature) dedupe set with the primary bind (candidate profile even under a forced bench profile — hazard is in the weights), stamping `runtimeFeatureWarnings` append-only. Proof: +6 tests (setup json/text/verified/no-feature in `ra/tests/setup.test.ts`; fake-local failover warn/verified in `ra/tests/runtime-features.test.ts`) scoped 23/0 across both files; neighbours fallback+hint 11/0, doctor+anubis-setup 34/0; anubis full 420 pass / 5 skip / 0 fail (44 files); ra offline chunk 00 (94 files) 1,457/0 temp-HOME — full ra offline NOT completed inside the iteration clock under fleet load, owed a settled run, no full green claimed; brand-inventory regen 12/0; bun build clean. No Board surface changed; TUI pick line is text-only, no screenshots (crew eyeball provisional). Residual: escalation/budget-downshift rebinds do not re-warn (fallback chain only); verification still operator-recorded.
  *Residual closed 2026-12-19 (loop iteration):* cross-segment dedupe + budget-downshift/escalation rebind re-warn. `appendRuntimeFeatureWarning` (`ra/src/harness/runtime-features.ts`, cap 16 PROVISIONAL, hostile/empty rows dropped) dedupes by exact reason against the SHARED run stats, so continuation/escalation segments re-entering the bind with a fresh per-segment set stamp + render each distinct warning once per run, while a rebind onto a different degraded model (budget downshift / context escalation resolve before the bind; fallback binds already covered) still warns by name. Root-cause find while proving it: the downshift test swapped `process.env.HOME` at runtime, but Bun `os.homedir()` ignores runtime HOME changes, so `sessionSpentUsd()` read the real ledger, no downshift fired, and the run retried the fake cloud until timeout — fixed per repo env-path convention: `usagePath()` honours `RA_USAGE_PATH` (like RA_LATENCY_PATH/RA_BUDGETS_PATH/RA_QUOTA_PATH), test isolates the ledger through it; explicit 20000ms timeouts on this file's 6 fake-serve tests (siblings 1.9-3.2s under fleet contention vs 5s default). Proof: scoped `ra/tests/runtime-features.test.ts` 16 pass / 0 fail / 192 expect (downshift test 137ms, was 5000ms timeout); full `bun test ra/tests` 4747 pass / 2 fail across 324 files — both fails settled-proven non-defects (sessions-v2 fork 5s contention timeout + brand-inventory doc stale from this diff's new env var; regen + settled rerun of both files 21 pass / 0 fail, effective 4749/0); anubis 420 pass / 5 skip / 0 fail across 44 files. No UI surface changed, no screenshots (crew eyeball provisional). Residual: verification still operator-recorded.
- [x] Mid-task model-switch parity (2026-12-18 meta-watch, Perplexity for Engineering): verify session state, harness re-resolution, budget/lane accounting and transcript identity survive switching model mid-task (writer+critic pairing is tribunal/MoA already); pin what works, queue the gap by name. Proof = scripted two-model session switch test. **DONE 2026-12-18 (loop iteration):** verified — TUI /model persists session.modelOverride and turns read config.model fresh; harness re-resolves per model (glm-5.3 exact vs qwen4 alias→qwen4-35b-a3b, selection reasons named); usage rows stay per-model. GAP FOUND + FIXED: assistant messages carried no model attribution, so after a switch the transcript/export could not say which model wrote earlier turns, and /model accepted typo'd ids silently. Now Message.model stamped at append (TUI app+legacy reply, CLI run --model, daemon/remote/IDE pass-through), sanitized at the seam (trim/200-cap/no control chars, hostile session files drop the field, message kept), preserved through normalize + redo stack, shown in exportSession headings and Board transcript payload (advanced data; unattributed stays unattributed, never back-filled). TUI /model warns by name when no profile matches (inferred/generic), never refuses (custom-endpoint ids legitimate). Proof: ra/tests/model-switch-parity.test.ts 8/0 registered offline (scripted two-model switch: id/history/effort/mode preserved, per-turn attribution across disk round-trip, export+transcript naming, harness re-resolution, per-model budget rows, hostile attribution); negative control stamp neutered 2 fail → restored 8/0; neighbours 112/0 across 7 files + brand-inventory regen 12/0 (scoped nice'd, box loaded, no full battery); bun build + --version clean. No Board/TUI visual surface changed (payload field + one warning line), no screenshots. Residuals PROVISIONAL: Board run/workflow executor results carry no model, so Board-recorded turns stay unattributed (never fabricated from session override); CLI run without --model unattributed; legacy /model has no unknown-id warning yet.
- [x] Legacy /model unknown-id warning parity (ROADMAP 800, 798 residual; **DONE 2026-12-18 loop iteration**): the main TUI warned by name on typo'd/unknown model ids (798) but the legacy TUI persisted them silently, and bare `/model` fell through. Now one shared `unknownModelWarning` in `ra/src/harness/matrix.ts` (exact/alias → null; inferred/generic incl. empty/huge → named warning, never a refusal — custom-endpoint ids legitimate) drives both front doors; legacy bare `/model` shows current model + usage. Proof: model-switch-parity 11/0 (3 new: exact/alias silent, unknown/empty/huge warn by name, both-TUI source pin); negative control helper neutered 1 fail → restored; neighbours 52/0 across 4 files (model-switch-parity + harness-matrix + legacy-tui-parse + brand-inventory after regen) scoped nice'd, raised timeout under fleet load (one 5s load-timeout solo-passed, named); bun build + --version clean. No visual surface, no screenshots. Residuals PROVISIONAL: Board-recorded turns + CLI run without --model still unattributed (798 residuals).
- [x] Board/CLI run model attribution (ROADMAP 801, 798/800 residual; **DONE 2026-12-18 loop iteration**): Board-recorded assistant turns and CLI `run` without `--model` were unattributed even though the pipeline result carries actual per-stage models (`outputs[].model`, fallbacks included). Now `attributionFromModels` in `ra/src/server/session.ts` (unique, order-preserving, ` + ` join PROVISIONAL, over-200-char lists collapse trailing to `+N more`, hostile/empty = unattributed never guessed) stamps Board assistant records (executor result `model`, `recordSession` third arg back-compatible) and CLI run records (actual outputs, `--model` fallback only when outputs empty). Proof: model-switch-parity 17/0 (6 new: join/dedupe, hostile corpus, cap collapse, Board stamp + unstamped user turn, no-model unattributed, executor/CLI source pins); negative control helper neutered 3 fail -> restored; neighbours board-run 40/0 combined, session+board-transcript+board-workflow 99/0, brand-inventory 12/0, scoped nice'd; bun build clean. No visual surface, no screenshots. Residual PROVISIONAL: Board workflow records stay unattributed until StepOutput carries per-step models.
- [x] Board workflow model attribution (ROADMAP 802, 801 residual; **DONE 2026-12-18 loop iteration**): StepOutput now carries `model` — agent steps stamp the lead result model only when a model actually ran (denied spawns may carry the would-be model; tool/gate/branch/skipped/denied stay unattributed), MoA stamps attribution over actual result models, parallel folds children. Attribution helpers moved to leaf `ra/src/model-attribution.ts` (session re-exports; `attributionFromStepOutputs` splits joins before dedupe, drops `+N more` tails, depth-bounded vs hostile/self-referential children). Board workflow executor result + assistant session record carry step attribution; user turn unstamped. Proof: model-switch-parity 21/0 (4 new: fold/hostile/loop, recorded tool+parallel+MoA+gate run, Board manager stamp, source pins); negative control helper neutered 2 fail -> restored; neighbours workflows+board-workflow+board-run 80/0, session+board-transcript+foreach 67/0, brand-inventory regen 33/0 combined, anubis full 410 pass/5 skip/0, scoped nice'd, bun build clean. No visual surface, no screenshots. Residual PROVISIONAL: MoA hard-error path unattributed (results lost); CLI workflow runs show attribution only via run record steps.
- [x] MoA hard-error + CLI workflow model attribution (ROADMAP 803, 802 residuals; **DONE 2026-12-18 loop iteration**): `LayeredMoaError` carries partial results when the layered mixture throws after work ran (pre-flight validation/budget/unknown-model refusals stay plain, no model ran); runner MoA catch stamps completed partials only via `attributionFromMoaError` (failed/cancelled would-be models never claimed, hostile shapes bare, bounded). Workflow run record gains top-level `model`, stamped at every checkpoint from actual step outputs (absent when no model ran, deleted if steps clear); CLI `workflow run` summary + `workflow runs` list print `models: ...`, pre-803 records derive from steps. Proof: model-switch-parity 24/0 (3 new: completed-only/hostile/huge, recorded MoA record + on-disk checkpoint + tool-only bare, source pins); negative control completed-filter neutered 1 fail -> restored; neighbours workflows+foreach+board-workflow+moa-layers/usage/args 116/0, brand-inventory regen 12/0, bun build --target=bun clean, scoped nice'd (one pre-existing 5s load-timeout flake, solo green at raised timeout; no full battery under fleet load). No visual surface, no screenshots. Residual PROVISIONAL: hard-error stamp is completed-only (normal MoA completion still stamps all result models per 802).
- [x] Matrix-refresh candidates 2026-12-09 (meta-watch; **DONE 2026-12-18 loop iteration**: `swe-2` profile + new `cognition` family, 122 profiles, smoke 5865/5865; TB 2.1 92.8 labelled harness-paired, bare `swe` not an alias; `deepseek-v4.1-flash-1017` refresh TB 2.1 95.5 harness-paired [TransHarness paper] + coding tokens #1 77.3T; `gemini-4-neon` refresh coding spend #2 11.9% usage tier; harness-matrix 27/0 incl. evidence-label pins, negative control profile neutered 1 fail → restored; neighbours legion+iterate 51/0, selector+audit+resolved-config 68/0, brand-inventory 12/0 no drift; scoped nice'd, no full battery under fleet load). Smoke-passed only — not tuned. Residual PROVISIONAL: cognition dialect unproven on a served route (compact + aggressive repair until live cells); no routing/effort knee derived from harness-paired scores.
- [x] Local-lane context-floor assertion (2026-12-09 meta-watch): Ollama defaults to 4k context under 24 GiB VRAM while agent use needs ≥64k; Flint's 15.6% field format failures below 64K are the same trap. RA shape: local discovery (P6.3) reads the served context per model and refuses/warns by name below a 64K floor (PROVISIONAL threshold) before a profile binds; the served context lands in the run record. Proof = fake Ollama `/api/tags`+show fixture at 4k refused by name, 64k binds, record carries served context.
  **DONE 2026-12-17 (loop iteration, commit 4b543e7):** gap was real — `showContext` read only the architecture `*.context_length`, no served-window read, no floor verdict, no served field in the run record. Now: `OllamaClient.showServedContext` + pure parsers (`parseOllamaShowServedContext`: Modelfile `num_ctx` pin in /api/show `parameters` is the served default, arch ceiling clamps; `parseOpenAIServedContext`: /v1/models annotation is the served window) with hostile values (zero/negative/non-numeric/>16M/malformed JSON/HTTP error/unreachable) returning named unknowns, never crashes, never trusted numbers. `assessLocalContextFloor` in context-limits: `LOCAL_CONTEXT_FLOOR_TOKENS=65536` PROVISIONAL, required = min(floor, profile contextBudget) PROVISIONAL (local-small 24k budget binds honestly to a 32k serve; a 4k serve still refuses it by name); known below-required refuses by name before the profile binds (agent primary bind + fallback candidates skipped by name; doctor names served+verdict per discovered model); native-Ollama pin below floor with arch headroom + RA num_ctx request in force = warn-raised by name; unknown served = warn-unknown bind PROVISIONAL (refusing would break non-reporting local servers; never silent OK). Served context + source + verdict + reason land in the run record (`ContextStats` → `TaskResult.context`) and resolved-config (`context.servedContextTokens/Source/localFloorVerdict`, null when unread). *Proof:* +21 tests (`anubis/tests/local-context-floor.test.ts` 17 + `ra/tests/local-context-floor-run.test.ts` 3 + resolved-config stamp 1, both new files registered in offline-tests.txt) — fake Ollama /api/tags+/api/show 4k refused by name / 64k binds, agent-run 4k refused before any chat call with record carrying served+verdict, 64k binds and completes, unannotated warn-unknown binds; neighbours 165/0 across 11 files; anubis full offline 401 pass/2 skip/0 (41 files); ra full offline 4,129 pass/5 fail in 3 chunks — fails are real-HOME session-volume (cli-help/session/sessions-pagination, temp-HOME solo 54/0) + brand-inventory drift (regen in close-out), none in slice, no single-run green claimed. No Board/TUI surface change, no captures. Residuals PROVISIONAL: 64K floor + profile-budget-aware required + warn-unknown bind are director-tunable; DEFAULT_LOCAL_CAP 32k usable clamp unchanged (VRAM guard — a 64k serve still plans at 32k unless `context.server_cap` raises it); setup pickDefaults does not yet floor-filter candidates (doctor + bind enforce).
- [x] Tribunal formal-reviewer slice (2026-12-07 meta-watch): deterministic L0 formal/property checks where the project provides them (AWS C2 shape: LLM + automated reasoning found 800 bugs / 22 projects; Copilot multi-model review productised the tribunal pattern). Scope: tribunal gains a formal reviewer role that runs project-declared property/formal commands over the diff, labelled insufficient-evidence when none are declared — never a fabricated pass. Proof = planted logic-bug fixture caught by the formal reviewer while code/testing reviewers pass it; no-declared-checks fixture renders insufficient-evidence.
  *Done 2026-12-17 (loop iteration, `3cdede5`):* tribunal gains a
  fifth deterministic role, `formal`. Projects declare property/
  formal checks in `intelligence.verification.formal_commands`
  (validated: array of ≤8 non-empty commands ≤1000 chars, hostile
  shapes refused by name); the role runs each in the project cwd
  under `command_timeout_ms`, diff file list in
  `RA_FORMAL_DIFF_FILES`/`RA_FORMAL_DIFF_FILE_COUNT` env, output
  sanitized. Failing declared check = block (`formal-check-failed`,
  exit + tail named); timeout = named block
  (`formal-check-timeout`), never a hang/pass. None declared =
  `insufficient-evidence` with the never-a-fabricated-pass wording,
  non-blocking (testing-role semantics: lacking formal checks is
  not a failure). Commands are never auto-discovered — only what
  the project declares runs (PROVISIONAL: config declaration only,
  no package.json/manifest guessing). `ra intelligence` status line
  names formal state; docs/ADAPTIVE_HYBRID.md updated. +5 tests
  `ra/tests/tribunal.test.ts` (25/0): planted negative-discount bug
  passes code+testing, declared property check catches + blocks;
  none-declared insufficient-evidence; passing checks + env diff
  list; one-of-three failure blocks; timeout named; hostile config
  refused. Negative control: 5 new tests fail on pre-fix code.
  Scoped neighbours (tribunal+intelligence+escalation) **114/0**;
  full ra offline list 2 chunks temp-HOME **2,559/2 + 2,002/1,
  2 skip** — 2 pack-inventory temp-HOME env fails (solo real-HOME
  **7/0**) + 1 brand-inventory drift (regen in close-out) →
  effective **4,564/0**, 2 skip; anubis full **394 pass / 5 skip /
  0 fail** across 42 files. No visible surface changed (CLI status
  line text only), no captures.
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
- [x] Loop health surface: Board shows last loop run, candidates queued, gate verdicts pending — data addition on the approved Board. **DONE 2026-12-19 (loop iteration, PROVISIONAL ahead of P6.1 cadence — read-only surface only; scheduled loop + human-gate items above stay open):** `ra/src/meta-watch/loop-health.ts` aggregator over meta-watch snapshots + proposals (candidates = latest verdict above; gate pending = proposed proposals awaiting apply-proposal; corrupt/oversize/hostile counted+skipped, validated scalars only), Board Advanced "Loop" section + nav, `GET /api/loop-health`, narrow stacked cards. Proof: `ra/tests/loop-health.test.ts` 10/0 (registered offline); neighbours board-live-state+meta-watch-daily+board-options+board-hook-history+board-auth-audit 60/0 scoped nice'd; screenshots `docs/assets/feverbug-board-loop-health-2026-12-19-{desktop,narrow}.png` (real usage board 2026-12-08, overflowX 0, zero console errors, crew eyeball provisional). *Follow-up 2026-12-19 (loop iteration):* loop-health insertion broke `board-auth-audit-narrow` (4 fails, named in 516 partial 4) — its section extractor sliced to the next section id (`harness-section`) and swallowed loop-health's labelled rows. Fixed test-only: all six next-id extractors in `board-*-narrow` tests now bound at the section's own `</section>` (harness/sessions pattern), +1 isolation pin (no neighbour bleed, exact label count); pre-fix solo 15 pass/4 fail, scoped narrow+loop-health 134/0 across 9 files; full ra offline temp-HOME 4 chunks 5,111 pass/2 skip/3 fail — pack-inventory temp-HOME x2 + brand-inventory drift, all solo-proven (real-HOME/regen 19/0) -> effective 5,114/0/2skip; anubis 414 pass/5 skip/0 across 43 files. No product/UI change, no screenshots.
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
  - [x] **W1-M4 [major] TUI input depth** **DONE 2026-12-18 (loop iteration):** image attach reaches provider payloads — `@img.png` mentions in both TUIs attach via `expandMentionsWithImages` (magic-byte sniff png/jpeg/gif/webp, never filename-trusted; caps PROVISIONAL 4 images / 5 MiB per turn; oversize/over-count/svg/bmp/fake-image/binary mentions become honest placeholders — binary garbage is no longer inlined as utf-8); `ChatMessage.images` encoded per client at the wire seam (OpenAI-compat `image_url` data-URL parts, native Ollama `images[]`, Anthropic base64 image blocks; image-only turns survive; text-only payloads byte-identical, same-object passthrough test-pinned); rides the task/assistant first user message via `RunTaskAgentOptions.images`, never persisted to history (placeholder text only); budget gate counts a PROVISIONAL flat 1024 tok/image. Proof: `ra/tests/image-attach.test.ts` 22/0 incl. localhost fake-gateway body capture for cloud + native shapes (registered in offline-tests.txt); neighbours runtime+anthropic+fallback+reasoning-in-history+ollama-routing+context-limits 188/0, compaction/legacy-tui/tui-p9/subagents/provider-chaos/intelligence-gateway 119/0 (scoped nice'd, box loaded — no full battery this iteration); `bun build` + `--version` clean. Residuals closed 2026-12-18 (loop 07:46): CLI `ra run`/`ra task`, slash roles (/code, /plan, /quick, /pipeline, /again) and Board composer now expand @mentions via the same seam — runner opt-in `expandMentions` (bench/IDE prompts stay literal, test-pinned; original task remains checkpoint/history identity, expanded text only in stage prompts, images ride every stage PROVISIONAL) + pre-attached `images` for Board (user words only, skill bodies never expanded, test-pinned); `ExpandedMentions.refused[]` names oversize/unsupported/fake/missing/project-escaping image mentions (missing/traversal now placeholder honestly, no outside-existence oracle; sentence punctuation trimmed); CLI names attached/refused on stderr, Board snapshot `attachedImages` + plain-words message note (screenshots `docs/assets/ra-board-image-mention-{starter,starter-narrow}-2026-12-18.png`, overflowX 0, zero console errors, crew eyeball provisional); compaction verified NOT dropping anchor images (head/tail kept by reference through fold + prune, now type-carried + pinned) and continuation/escalation segments re-ride images; README scope note updated. Proof: `ra/tests/image-mention-surfaces.test.ts` 15/0 (hostile expansion, compaction pins, fake-provider pipeline opt-in/default/refused/pre-attached, Board plain/missing/skill, CLI spawn payload+stderr; registered offline); neighbours scoped nice'd (box loaded, no full battery): 195 pass/1 fail across 11 files (the 1 = cli-help sessions --json spawn timeout, verified pre-existing on clean HEAD 92c81b0), pipeline/long-horizon 14/0 + brand-inventory regen 12/0, headless-flags 10/0, anthropic/board-live/workflow-help/tui-p9 124/0; `bun build` + `--version` clean. Subagent-inheritance residual closed 2026-12-18 (loop 08:16): TASK spawns inherit the parent turn's attached images (PROVISIONAL inherit-all, attach caps already bound count/size; child task text names the inheritance, nested spawns re-inherit through the child's own opts; no-image spawns byte-unchanged). Proof: `ra/tests/image-subagent-inherit.test.ts` 3/0 (scripted fake gateway: 2-image child payload + note, nested grandchild, no-image control; registered offline); neighbours image-attach+image-mention-surfaces+subagents 44/0, runtime+compaction-contract+pipeline-stability+long-horizon 76/0 (scoped nice'd, box loaded — no full battery); `bun build --target bun` + `--version` clean. Board composer attach residual closed 2026-12-18 (loop 08:46): Attach a picture button (crafted SVG, labelled) + file picker, drag/drop onto the composer, and paste feed one client add-path with removable name/size chips (aria-live, focus returns to the button on remove, narrow full-width chips, unsaved-work guard covers unsent pictures, cleared only on accepted Run); uploads ride `POST /api/run {attachments:[{name,dataBase64}]}` and validate server-side through the same seam as @mention (`validateUploadedImages`: magic-byte sniff, client mime/filename never trusted, svg/bmp/empty/fake/bad-base64/oversize/double-attach refused by name, 4-per-turn cap shared with mentions, placeholder-only in prompt/history, non-list attachments 400 plain-words); `/api/run` body cap raised 384 KiB -> 28 MiB sized to the 4x5 MiB base64 contract (PromptUp stays prompt-sized, PROVISIONAL). Proof: `ra/tests/board-image-attach.test.ts` 14/0 (registered offline; incl. CLIENT_JS parse pin after a template-literal regex escape broke the page in the first capture attempt); neighbours image-attach+mention-surfaces+subagent-inherit+body-cap+unsaved+api-timeout+connection 116/0, all board-* 1292 pass/1 fail (the 1 = skill-run client pin updated to the new runBody shape, then 28/0 with the new file), brand-inventory regen 12/0; negative control (validator neutered) 7 fail -> restored 14/0; screenshots `docs/assets/feverbug-board-image-attach-{starter,starter-narrow}-2026-12-18.png` (real upload chip, overflowX 0, zero console errors, removal+focus verified, crew eyeball provisional); `bun build` + `--version` clean. Remaining residuals: no live vision-model proof (director-gated spend); MoA/team/legion surfaces take no parent images (no image input seam there); full offline battery not run these iterations (scoped + all board-* only). — `config.keybinds` in main TUI, `$EDITOR` compose, `!cmd` interpolation, image/file attach, `@file#L` ranges, message queueing while busy. *Proof:* keybind remap test; editor round-trip; attach reaches provider payload (fake gateway); queue delivers after turn ends.
  - [x] **W1-M5 [major] Sandbox depth** **DONE 2026-12-09 (W4):** per-host webfetch approval (`sandbox.hosts` allowlist, exact + `*.suffix`; unapproved host asks, headless denies by name); Windows = explicit unsupported-with-consent (`allow_unsandboxed`, test-pinned per platform); `ra permissions` discloses MCP/hooks run outside the sandbox. Tests: `front-door-misc.test.ts` host decisions + platform notes. — per-host network approval (proxy allowlist), Windows backend or explicit unsupported-with-consent UX, in-UX disclosure that MCP/hooks run outside sandbox. *Proof:* unapproved host blocked + named; approved host passes; Windows behaviour test-pinned per platform.
  - [x] **W1-M6 [major] Config trust & policy** **DONE 2026-12-09 (W4):** workspace-trust gate strips hooks/mcp/plugin from untrusted project overrides (named warning, `ra trust` to grant); published `docs/ra.schema.json` (drift-pinned, `$schema` on init); per-run `--config K=V` (secret-pattern keys refused); `/permissions` + `ra permissions` viewer with sources. Tests: `init-trust-mcp.test.ts`, `front-door-misc.test.ts`. — workspace-trust gate before project hooks/MCP/config execute; published JSON Schema (`$schema`); per-run `--config KEY=VALUE`; `/permissions` viewer. *Proof:* untrusted fixture repo loads no hooks/MCP until trusted (test-pinned); schema validates shipped examples; viewer lists rules with sources.
  - [x] **W1-M7 [major] Recovery verbs** **DONE 2026-12-09 (W4):** `/compact` (structured summary, plan preserved via compaction machinery); crash-mid-turn resume via session `inProgress` marker (saved pre-turn, named on relaunch, cleared on completion — kill-simulated test-pinned); usage-limit watchdog = pre-existing usage-aware lane pacing with reset display on the Board. Tests: `sessions-v2.test.ts` crash marker + compaction suites. — manual `/compact`, crash-mid-turn resume path, usage-limit retry-watchdog semantics. *Proof:* `/compact` shrinks context + preserves plan (compaction tests); kill -9 mid-turn → resume completes without duplicating writes; limit-wait caps and names reset.
  - [x] **W1-M8 [major] Subagent steering** **DONE 2026-12-09 (W4):** file-mailbox steering (`~/.ra/steer/`, `/steer`, `steerPoll` drains mid-run into the agent loop as steering notes); finished-subagent resume helper keeps prior output as context; per-subagent model pick via `modelOverride` threading (harness re-resolves). Tests: `front-door-misc.test.ts` steer mailbox (each note delivered once). — message/steer running subagents, resume finished ones, per-subagent model pick in TUI/Board. *Proof:* steer lands mid-run (tree event + transcript); resumed subagent keeps context; model pick re-resolves harness.
  - [x] **W1-M9 [major] Question tool + background bash** **DONE 2026-12-09 (W4):** `QUESTION` verb with TUI/CLI surfaces; headless auto-resolves by policy (first option / named decline, never hangs); `BASH_BG`/`BASH_POLL` with output polling, 16-job cap, kill semantics test-pinned. Tests: `front-door-misc.test.ts`, approvals/agent suites. — structured ask-user tool; background bash with output polling + completion notice. *Proof:* headless question auto-resolves by policy (never hangs); background job output retrievable; timeout/kill semantics pinned.
  - [x] **W1-M10 [major] Tool leftovers** **DONE 2026-12-09 (W4):** keyless DuckDuckGo-lite websearch (named key hint on failure); `LSPDEFS`/`LSPREFS` with labelled outline/grep fallback when no server runs; `/verbose` collapses tool output, `/thinking` toggles thinking blocks. Tests: `front-door-misc.test.ts` (DDG parse, LSP fixture defs/refs). — bundled websearch path (no key required, or provider-native search), LSP navigation tools (defs/refs), TUI tool-output verbosity toggle. *Proof:* search works keyless or names the exact key needed; LSP tool returns fixture defs/refs; toggle collapses tool output.
  - [x] **W1-M11 [major] Plugin/skill lifecycle** **DONE 2026-12-09 (W4):** `ra plugin validate|list` (broken fixture rejected by name; install/update via the pre-existing store import); skills slash-invocable with `$ARGUMENTS`/`$N` substitution; hook parity: `PermissionRequest` (blockable) + `Notification` events added — remaining Claude-33 delta is event-name coverage, documented in hooks. Tests: `init-trust-mcp.test.ts`, `hooks.test.ts`. — RA-native plugin install/list/update/validate, skills slash-invocable with `$ARGUMENTS`, hook-event parity review vs Claude's 33 (add PermissionRequest-class events or document the delta). *Proof:* fixture plugin installs, validates, fires; `/skill args` injects with substitution; validate rejects a broken fixture by name.
  - [x] **W1-M12 [major] Provider auth + `/init`** **DONE 2026-12-09 (W4):** documented key flow branch: `ra auth login|list` guided setup writing `{env:VAR}` templates (subscription/OAuth explicitly named unsupported); `ra init` scans the repo (languages, real build/test/run commands), writes config + `.ra/project.json` + generated AGENTS.md, idempotent. Tests: `init-trust-mcp.test.ts` (AGENTS.md names fixture commands). — subscription/OAuth login flows for cloud providers (or documented key flow with guided setup), `ra init` generates AGENTS.md from a repo scan. *Proof:* login flow completes against a fake OAuth provider; generated AGENTS.md names real build/test commands from the fixture repo.
  - [x] **W1-m [minor, grouped] Polish bundle** **DONE 2026-12-09 (W4):** landed + test-pinned: PowerShell completions (generated from help registry), `diff_style` config (stacked/side-by-side), statusline template config, `ra github install` wizard (writes `/ra` workflow), turn-complete notifications (pre-existing, verified), thinking-visibility toggle. Scoped out + named in README V1.0 scope notes: share links, desktop/web coding surface (Board is the visual surface), voice input. `doctor --no-color` landed since (ra/src/cli-help.ts). **User theme files LANDED 2026-12-19 (W1-m residual closed, fc5884f):** `~/.ra/themes/*.json` user-tier only (no cwd/project tier — trust law), strict ColorPalette-only schema, `#rrggbb` hex, name regex, 32-file/16KiB caps, builtin collision + duplicates + extra/secret-shaped fields + malformed/oversize refused BY FILENAME via `loadUserThemes().problems`, foreground/background contrast <4.5:1 refused by name (PROVISIONAL: refusal over adaptation since anubis cannot import ra readablePalette; muted still adapted at TUI paint), picker/config surfaces see user themes via getPalette/listPalettes, no user themes = byte-identical builtin behaviour, stone default preserved. Proof: anubis/tests/user-themes.test.ts 6/6 (hostile matrix + negative control 5-fail neutered). — PowerShell + dynamic completions; doctor `--no-color`; user theme files + `diff_style`; provider-plan usage view + statusline config; share links (privacy-reviewed); `ra github install` wizard; desktop/web coding surface decision (build or explicit non-goal); voice input decision; turn-complete notifications verified; thinking-visibility toggle (with W1-B5). *Proof:* each landed item test-pinned; scoped-out items named in README/CHANGELOG so the V1.0 claim stays honest.
  - [x] **W1-m residual: user-theme refusals in doctor** **DONE 2026-12-19 (loop iteration):** refused `~/.ra/themes/*.json` files were API-only (`loadUserThemes().problems`) — a theme that silently never appears now names itself in `ra doctor` as `config.user-themes` (none = info named absence, loaded = pass with names, refused = config-class fail naming file + reason, detail capped at 8 with honest +N, filenames/reasons scrubbed so `doctor --json` stays paste-safe; PROVISIONAL severity, director may soften to info). New `docs/THEMES.md` (schema/rules/doctor surface — user themes had no docs). Proof: `ra/tests/doctor-user-themes.test.ts` 8/0 (none/loaded/refused/cap/hostile secret-shaped filename+field/control/huge/hostile-shape/loader integration/spawned doctor --json temp HOME), negative control 0 pass/1 fail pre-fix, scoped neighbours 39/0; full ra offline list 4 chunks temp-HOME nice'd 5,175 pass / 2 skip / 3 fail — 2 pack-inventory temp-HOME env (solo real-HOME 7/0) + 1 brand-inventory drift (regen) -> effective 5,178/2skip/0; anubis full 420 pass / 5 skip / 0 fail across 44 files. Capture `docs/assets/w1m-doctor-user-themes.txt` (temp HOME 1 valid + 1 malformed; crew eyeball provisional, director eyeball = craft gate). Residuals: muted contrast adapted only in TUI readablePalette.
  - [x] **W1-m residual: refused user themes inline in TUI picker** **DONE 2026-12-19 (loop iteration, c0afca6):** `/theme` palette + Themes menu now name refused `~/.ra/themes/*.json` files where the user looks for their theme — `themeProblemEntries` (ra/src/tui/palette.ts) adds informational `theme-refused:<file>` rows (reason + fix pointer, capped 8 with honest +N summary, scrubbed like doctor, activating explains and never switches; no problems = no rows, palette byte-identical), Themes menu detail counts refused files. Proof: `ra/tests/theme-problem-palette.test.ts` 7/0 (none/hostile-shape, row shape, /theme-query findability, cap, secret-shaped scrub, loader integration; registered offline), negative control 6 fail neutered -> restored, neighbours 93/0, `bun build` clean; full ra offline list 4 chunks temp-HOME nice'd 5,182 pass / 2 skip / 3 fail — 2 known pack-inventory temp-HOME env + 1 brand-inventory drift (regen, 18/0 with anubis user-themes) -> effective 5,183/2skip/0. Capture `docs/assets/w1m-theme-picker-refused.txt` (temp HOME malformed mine.json; crew eyeball provisional, director eyeball = craft gate). Residual: muted contrast adapted only in TUI readablePalette.
  - [x] **W1-m residual: muted-contrast adaptation surfaced honestly** **DONE 2026-12-19 (loop iteration, 222ddc4):** verified no raw-muted surface exists (Board = registry themes, legacy/anubis splash paint no palette colours) — the defect was silent adaptation: a user theme with muted/background below 4.5:1 loaded, doctor said plain pass, TUI recolored muted via readablePalette unexplained. Refusal rejected PROVISIONAL (builtins Pharaonic/Nord adapt identically; user themes not held stricter). Now `mutedAdaptation()` (ra/src/tui/theme.ts, hostile-safe null) feeds doctor config.user-themes detail (adapted user themes named + authored ratio, cap 8 + honest +N, scrubbed, status/severity unchanged) and /theme picker detail ("muted adapted for readability", builtins included); docs/THEMES.md documents adaptation. Proof: ra/tests/muted-adaptation.test.ts 11/0 (illegible/readable/builtin-parity/hostile null+garbage+huge/doctor pass+fail+cap+scrub/picker+docs pins; registered offline), negative control 6 fail neutered -> restored, scoped neighbours 63/0; full ra offline list 4 chunks temp-HOME nice'd 4,731 pass / 5 fail — 2 pack-inventory temp-HOME env (solo real-HOME 7/0) + 1 brand-inventory drift (regen, solo 12/0) + 2 WEBSEARCH keyless-network 5s timeouts (solo re-run still 14/2, environment egress, untouched by slice, residual named) -> effective 4,734 pass / 2 env fail; anubis full 420 pass / 5 skip / 0 fail across 44 files. Capture docs/assets/w1m-muted-adaptation-doctor.txt (temp HOME Dim 1.00:1 named, Fever readable unmarked; crew eyeball provisional, director eyeball = craft gate). Residual: WEBSEARCH offline-list tests depend on keyless network latency; director eyeball of picker/doctor wording.
  - [x] **W1-m residual: WEBSEARCH offline honesty** **DONE
    2026-12-19 (loop iteration):** gap verified — two offline-list
    tests hit live keyless DuckDuckGo (15s tool timeout vs 5s test
    timeout = battery flakes under egress latency, named in the
    muted-adaptation residual), hint still claimed a key was
    needed, keyed/timeout failures named no next step. Now
    `toolWebSearch` takes an injectable fetch seam (default global
    fetch, dispatch unchanged), query capped at 500 chars
    PROVISIONAL before the wire, timeouts named as timeouts with
    next step on keyless + keyed paths, Brave/Tavily HTTP errors
    name check-key/unset-to-keyless/WEBFETCH, hint says keyless
    works. Offline tests fake-fetch only: new
    `ra/tests/websearch-offline.test.ts` +10 registered offline
    (keyless parse/uddg, HTTP/no-results/timeout/throw guidance,
    brave+tavily success/failure, key never echoed, airgap/empty
    zero fetch calls, 100k-char query cap, hint pin); the two
    tools-ra76 live tests now stub global fetch + clear search
    keys. Negative control timeout/hint neutered 2 fail, restored
    10/0; scoped neighbours 46/0. Full ra offline list temp-HOME
    4 chunks 5,220 pass / 2 skip / 3 fail — 2 pack-inventory
    temp-HOME env (solo real-HOME 7/0) + 1 brand-inventory drift
    (regen, solo 12/0) -> effective 5,221 pass / 2 skip / 2 known
    env fail; anubis 420 pass / 5 skip / 0 fail across 44 files.
    No Board/TUI surface changed, no screenshots. Residual: live
    keyless quality unmeasured (mocked lane only, by design).
  - [x] **W1-m residual: WEBFETCH offline honesty** **DONE
    2026-12-19 (loop iteration):** gap verified — no fetch seam
    (offline-list runtime.test.ts hit live example.com, same
    flake class as WEBSEARCH), timeouts surfaced as bare
    `fetch failed: AbortError` with caller cancel conflated and
    no next step, body read unbounded before the 4k slice,
    hostile URL echoed unbounded. Now `toolWebFetch` takes an
    injectable fetch seam (dispatch unchanged), URL cap 2048 +
    bounded echo, body read capped at 256KiB streamed with
    truncation named (text-cap truncation named too), timeout /
    caller-cancel / network failure each named with next step,
    and the body read races the abort signal so a stalled body
    cannot hang past the timeout even if the fetch impl does
    not interrupt it (defect caught by the new stall test
    hanging pre-fix). Caps PROVISIONAL. Offline tests
    fake-fetch only: new `ra/tests/webfetch-offline.test.ts`
    +11 registered offline (strip/header, HTTP-error honesty,
    named timeout/cancel/failure, invalid/protocol/airgap zero
    fetch calls, airgap-local allowed, 100k URL cap, 1MB body
    cap, empty body, mid-body stall); runtime.test.ts live
    example.com test converted to the seam. Negative control
    pre-fix src 0 pass / 1 fail (seam absent); scoped
    webfetch+websearch+runtime 67/0. Full ra offline list
    temp-HOME 4 chunks 5,231 pass / 2 skip / 3 fail — 2
    pack-inventory temp-HOME env + 1 brand-inventory drift,
    solo real-HOME both files 19/0 after regen -> effective
    5,232 pass / 2 skip / 2 known env fail (baseline 5,221 +
    11 new); anubis 420 pass / 5 skip / 0 fail across 44
    files. No Board/TUI surface changed, no screenshots.
    Residual: live fetch quality unmeasured (mocked lane only,
    by design).
  - [x] **W1-m residual: external-bench download offline honesty**
    **DONE 2026-12-19 (loop iteration):** gap verified —
    `downloadCached` (HumanEval+/MBPP+ dataset fetch) had no fetch
    seam, no timeout, unbounded `arrayBuffer()` body, and wrote
    directly to the cache path, so an interrupted download left a
    partial file that `existsSync` trusted forever (cache poison).
    Now injectable fetch seam, named timeout with stalled-body abort
    race, streamed 64MiB cap + 120s timeout PROVISIONAL, empty body
    refused, zero-byte cache re-downloaded, atomic .part-then-rename
    with cleanup on failure, traversal file names refused pre-fetch,
    every failure names status/cause + next step and caches nothing.
    Proof: `ra/tests/bench-download-offline.test.ts` +6 registered
    offline (exact bytes + cache-hit zero fetch, zero-byte poison,
    HTTP error, stalled-body timeout, oversize, empty/throw/
    traversal; fake fetch only, mocked lane labelled), negative
    control pre-fix 0 pass / 6 fail (hit real network), scoped with
    bench-external 23/0. Full offline list temp-HOME 4 chunks
    5,237 pass / 2 skip / 3 fail — 2 pack-inventory temp-HOME env
    (solo real-HOME 7/0) + 1 brand-inventory drift (regen, solo
    12/0) -> effective 5,238 pass / 2 skip / 2 known env fail
    (baseline 5,232 + 6 new; anubis files ride the same list).
    No Board/TUI surface changed, no screenshots. Residual: live
    dataset download unmeasured (mocked lane only, by design);
    non-zero partial cache from pre-fix builds still trusted.
  - [x] **W1-m residual: models.dev catalog offline honesty**
    **DONE 2026-12-19 (loop iteration):** gap verified —
    `fetchCatalog` (`ra catalog`) was a bare `fetch(url)` + unbounded
    `res.json()`: no timeout (hangs forever offline/slow), no size
    cap, no fetch seam, bare `catalog fetch 503` error, malformed
    shape trusted downstream. Now injectable fetch seam, named 30s
    timeout racing a hanging fetch or stalled body even if the impl
    ignores the abort signal, streamed 16MiB cap PROVISIONAL,
    empty/malformed/non-object/no-provider bodies refused by name,
    non-object provider entries dropped, HTTP/network failures name
    status/cause (bounded) + next step, response body never echoed.
    Proof: `anubis/tests/catalog.test.ts` +8 (12/0 file; fake fetch
    only, mocked lane labelled), negative control pre-fix 4 pass /
    8 fail (seam ignored, hit real network). Full offline list
    temp-HOME: ra 4 chunks 4,772 pass / 4 fail — 2 pack-inventory
    temp-HOME env (solo real-HOME green) + 1 brand-inventory drift
    (regen, solo 24/0 with catalog) + 1 sessions-pagination 5s
    timeout under cross-crew load (solo re-run 24/0 with slice
    applied) -> effective 4,776/0 ra; anubis offline list 419 pass
    / 2 skip / 0 fail across 42 files. VM reboot wiped first
    battery logs mid-chunk-3; chunks 2-3 re-run, numbers above are
    the re-run for those chunks. No Board/TUI surface changed, no
    screenshots. Residual: live models.dev fetch unmeasured
    (mocked lane only, by design).
  - [x] **W1-m residual: MCP HTTP/OAuth offline honesty** **DONE
    2026-12-19 (loop iteration):** gap verified — `McpHttpClient`
    had no fetch seam, SSE buffer + JSON body unbounded, bare
    AbortError/HTTP errors (body/statusText unscrubbed, URL token
    unredacted), tools/list+call server errors unscrubbed;
    `McpOAuthManager.exchangeCode` had NO timeout (hangs forever),
    unbounded `res.json()`, unvalidated `access_token` cached
    as-is. Now injectable fetch seams on both, named deadline race
    (hanging impl ignoring abort still times out), streamed caps
    PROVISIONAL (HTTP/SSE 8MiB, token 64KiB, access_token
    non-empty string <=8192, hostile extra fields dropped),
    malformed/empty/non-object bodies refused by name, every
    failure names status/cause (scrubbed+bounded, URL redacted) +
    next step, response body/code/verifier/secret never echoed.
    Proof: `ra/tests/mcp-http-offline.test.ts` +13 registered
    offline (fake fetch only, mocked lane labelled); scoped MCP
    neighbours 80/0 across 8 files; full offline list chunk 1/4
    temp-HOME 1,410 pass / 0 fail — remaining chunks NOT run this
    iteration (hard clock, box loaded with MMORPG battery;
    residual named, next iteration completes or re-runs).
    No Board/TUI surface changed, no screenshots. Residual: live
    MCP HTTP/OAuth server unmeasured (mocked lane only, by design).
  - [x] **W1-m residual: endpoint-probe offline honesty** **DONE
    2026-12-19 (loop iteration):** gap verified — `pingUrl`/
    `pingCloud` (anubis/src/ping.ts) and `scanHost`
    (anubis/src/lan.ts) cleared their timeout timer when response
    HEADERS arrived, then awaited unbounded `res.json()`: a host
    that stalls mid-body hung doctor/setup/TUI ping paths past
    every deadline; hostile shapes were trusted (`models` non-array,
    null/huge entries); a credential-bearing base URL was echoed in
    `PingResult.url`; no fetch seam (lan tests hit real TEST-NET).
    Now shared `anubis/src/probe-fetch.ts`: injectable fetch seam,
    one named deadline racing fetch AND body read (hanging impl
    ignoring abort still times out), streamed 1MiB cap PROVISIONAL,
    empty/malformed bodies refused by name, HTTP errors named with
    body never echoed, network causes scrubbed+bounded (ECONNREFUSED
    text preserved for doctor classification), timeouts clamped,
    display URLs credential/query-redacted, model names validated
    (string, non-empty, <=256, capped 512; hostile entries dropped,
    non-array list = named malformed / scan null). Proof:
    `anubis/tests/probe-offline.test.ts` +16 registered offline
    (fake fetch only, mocked lane labelled), negative control
    pre-fix 0 pass / 1 fail, scoped neighbours 52/0 across 6 files.
    Full offline list temp-HOME nice'd: anubis 435 pass / 2 skip /
    0 fail across 43 files; ra 4 chunks 4,786 pass / 3 fail — 2
    pack-inventory temp-HOME env (solo real-HOME 7/0) + 1
    brand-inventory drift (regen staged, solo 12/0) -> effective
    4,787 pass / 2 known env fail. No Board/TUI surface changed,
    no screenshots. Residual: live endpoint probes unmeasured
    (mocked lane only, by design); remaining raw fetch surfaces:
    ollama.ts/anthropic.ts provider paths, remote.ts session body,
    tree-event posters.
  - [x] **W1-m residual: remote-daemon client offline honesty**
    **DONE 2026-12-19 (loop iteration; queued same iteration; audit of the three remaining
    raw fetch surfaces: ollama/anthropic chat paths stream legit
    long completions so blanket caps/deadlines there are unsafe
    this slice, tree-event posters are 8 scattered no-timeout sites
    needing a shared poster first — both stay residual; remote.ts
    is the smallest coherent gap): `RemoteClient` has AbortSignal
    timeouts but no fetch seam, unbounded `res.json()` buffering
    (a hostile/wedged daemon can stream a session body forever
    inside the timeout window), and hostile shapes trusted —
    `body.session` cast straight to `Session` bypassing
    `normalizeSession`, `body.sessions` entries returned unchecked.
    Fix: injectable fetch seam, one named deadline racing fetch AND
    body (hanging impl ignoring abort still falls back), streamed
    caps PROVISIONAL (health/delete 64KiB, list 4MiB, session
    32MiB), plain-object body required, session via
    `normalizeSession`, list entries validated/dropped, append body
    cancelled unread, existing fallbacks/APIs preserved, nothing
    echoed. Hostile pins + negative control; mocked lane only.
    Proof: `ra/tests/remote-offline.test.ts` +13 registered
    offline (fake fetch only, mocked lane labelled), negative
    control pre-fix 0 pass / 1 fail. Full offline list temp-HOME
    nice'd: ra 4 chunks 4,799 pass / 3 fail — 2 pack-inventory
    temp-HOME env + 1 brand-inventory drift (regen staged; solo
    real-HOME brand+pack+remote-offline 32/0) -> effective 4,800
    pass / 2 known env fail; anubis 435 pass / 2 skip / 0 fail
    across 43 files. No Board/TUI surface changed, no screenshots.
    Residual: live remote daemon unmeasured (mocked lane only, by
    design); remaining raw fetch surfaces: ollama.ts/anthropic.ts
    provider paths (streaming — needs per-path design), tree-event
    posters (8 no-timeout sites, shared poster first).
  - [x] **W1-m residual: tree-event posters offline honesty**
    **DONE 2026-12-19 (loop iteration; queued same iteration from
    the remote-daemon residual above):** all 8 hand-rolled
    /api/tree/event posters (cli.ts bench x2/pilot/legion/pack
    proof/workflow, hooks/runtime.ts annotations, agent.ts
    compaction nodes) had NO timeout, and the cli.ts emitters are
    awaited inline — a wedged daemon stalled the run itself. Fix:
    one shared poster `ra/src/tree-event.ts` (zero imports, cli
    startup budget held): named 1.5s PROVISIONAL deadline racing
    the fetch even if abort is ignored (injected values clamp to
    60s ceiling), response body cancelled unread, hostile
    port/non-plain-object/circular/BigInt dropped pre-fetch,
    serialized cap 65_536 matching the daemon route cap, fetch
    seam injectable, never throws/rejects, 2xx-only true. All 8
    sites rewired, APIs/ports preserved (pilot stays hardcoded
    8080). Proof: `ra/tests/tree-event-offline.test.ts` 13/0
    registered offline (fake fetch only, mocked lane labelled;
    incl. no-raw-poster source pin), negative control deadline
    neutered 10 pass / 3 fail -> restored 13/0, neighbours 37/0.
    Full offline list temp-HOME nice'd 4 chunks: 5,300 pass /
    2 skip / 3 fail — 2 pack-inventory temp-HOME env + 1
    brand-inventory drift (regen --write staged; solo real-HOME
    pack+brand+tree-event 32/0) -> effective 5,301 pass / 2 skip /
    2 known env fail; anubis 444 pass / 5 skip / 0 fail across
    45 files. No Board/TUI surface changed, no screenshots.
    Residual: remaining raw fetch surfaces: ollama.ts/anthropic.ts
    provider paths (streaming — needs per-path design); tui/app.ts
    ollama.com tags + skills-import.ts fetch already signalled,
    unaudited for body caps.
  - [x] **W1-m residual: ollama.com tags + skills-import fetch body-cap audit**
    **DONE 2026-12-19 (loop iteration; queued same iteration from
    the tree-event residual above):** tui/app.ts tags fetch had a
    signal but unbounded `res.json()`, no status check, trusted
    shape (non-string names polluted the palette catalog); fix is
    one shared probe `ra/src/ollama-tags.ts` (zero imports): named
    6s PROVISIONAL deadline racing fetch AND body, streamed 1MiB
    PROVISIONAL cap before parse, 2xx-only, plain-object/array/
    entry shape validation, count/name caps, dedupe, injectable
    fetch seam, never throws, key header-only never echoed.
    skills-import.ts already had deadline-racing-body + streamed
    cap + shape validation; gaps closed: injected timeoutMs
    clamped (invalid falls back, 60s PROVISIONAL ceiling),
    redirect/non-200 bodies cancelled unread, hostile chunk
    shapes refuse by name (cap checked on byteLength before copy),
    body iterator released on timeout/over-cap, fetcher error text
    sanitised so a signed query can never echo. Proof:
    `ra/tests/ollama-tags-offline.test.ts` 12/0 registered offline
    + 5 hostile cases in skills-import-url (fake fetch only,
    mocked lane labelled), negative control guards neutered
    45 pass / 3 fail -> restored 48/0, neighbours brand+tree-event
    +remote+skills-import 64/1 brand drift (regen --write staged;
    tracked-file count, solo 12/0 after). Full offline list
    temp-HOME nice'd 4 chunks: 5,316 pass / 2 skip / 4 fail — 2
    pack-inventory temp-HOME env (solo real-HOME green) + 1 brand
    tracked-count drift (regen staged) + 1 chunk timeout under
    fleet load (settled rerun 1,197/0) -> effective 5,318 pass /
    2 skip / 2 known env fail; anubis 444 pass / 5 skip / 0 fail
    across 45 files. No Board/TUI surface visibly changed (palette
    catalog contents only), no screenshots. Residual: live
    ollama.com tags unmeasured (mocked lane only, by design);
    remaining raw fetch surfaces: ollama.ts/anthropic.ts provider
    paths (streaming — needs per-path design).
  - [x] **W1-m residual: provider metadata fetch body-cap audit**
    **DONE 2026-12-19 (loop iteration, ae306ec; queued same
    iteration from the ollama-tags residual above):** anubis
    non-streaming metadata paths audited — listNativeModels had NO
    deadline (wedged host hung caller forever), probe cleared its
    timer before the body read (slow-drip body hung it) and trusted
    name shape, every path buffered res.json()/res.text()
    unbounded. Fix is one bounded reader `anubis/src/provider-body.ts`:
    streamed 1MiB PROVISIONAL metadata cap before parse, 64KiB
    error-body prefix, timeout clamp (invalid -> fallback, 60s
    PROVISIONAL ceiling), oversize/malformed named by kind, body
    never echoed. Wired into OllamaClient probe/listNativeModels
    (new 5s default deadline)/listModels/showContext/
    showServedContext + AnthropicClient listModels; old error
    semantics preserved (probe=false, list=typed ProviderError,
    show=null, served=unknown-with-detail, oversize named).
    Proof: `anubis/tests/provider-metadata-body.test.ts` 9/0
    hostile localhost servers (wedged, slow-drip, oversize,
    malformed, huge error body; mocked lane), registered in
    offline-tests.txt; negative control pre-fix clients 6 pass /
    3 fail -> restored 9/0; neighbours 159/0; bun build clean;
    anubis full 453 pass / 5 skip / 0 fail across 46 files; ra
    offline list 4 chunks temp-HOME nice'd 4,829 pass / 3 fail —
    2 pack-inventory temp-HOME env (solo real-HOME 19/0 with
    brand) + 1 offline-list registration for the new test file
    (fixed, solo 12/0) -> effective 4,830 pass / 2 known env
    fail. No visible surface changed, no screenshots. Residual:
    chat/streaming provider paths (ollama + anthropic chat/stream
    error-text and body bounds — per-path design: incremental
    parse, idle vs total deadline); legion defaultProbe + cli
    health probe leave bodies uncancelled (minor, deadline-bound).
  - [x] **W1-m residual: liveness probes cancel unread bodies**
    **DONE 2026-12-19 (loop iteration, 740341a; queued from the
    provider-metadata residual above):** legion defaultProbe and the
    `ra web` /health check awaited fetch and dropped the response —
    body never read or cancelled, so a headers-then-stream/stall
    host held the socket past the probe, and a signal-ignoring fetch
    could hang the caller. Fix is one shared probe
    `ra/src/liveness-probe.ts` (zero imports): deadline racing the
    fetch itself, body cancelled unread and unawaited (hostile
    cancel cannot block), redirects manual (any answer = listening,
    never probe a different host than asked), timeout clamp
    (invalid -> fallback, 60s PROVISIONAL ceiling), never throws,
    error text never echoed. Semantics preserved: legion any-status
    = up, cli health 2xx = already-up. Proof:
    `ra/tests/liveness-probe.test.ts` 9/0 registered offline (fake
    fetch only, mocked lane), negative control cancel neutered
    7 pass / 2 fail -> restored, neighbours legion 38/0, targeted
    offline-drift+brand+cli-help+legion-run 54/1 brand drift ->
    regen 12/0. Full ra offline list 4 chunks temp-HOME nice'd
    4,839 pass / 2 fail — both pack-inventory temp-HOME env (solo
    real-HOME 7/0) -> effective 4,841 pass / 0; anubis offline
    list 444 pass / 2 skip / 0 fail across 44 files.
    No visible surface changed, no screenshots. Residual:
    chat/streaming provider paths (ollama + anthropic chat/stream
    error-text and body bounds — per-path design: incremental
    parse, idle vs total deadline).
  - [x] **W1-m residual: chat non-streaming + warm body-cap audit**
    **DONE 2026-12-19 (loop iteration, 1b0bebf; queued from the
    liveness residual above):** ollama chat/nativeChat + anthropic
    chat buffered success `res.json()` and every chat/stream/warm
    error `res.text()` unbounded; `warmOllama` had no deadline at
    all and discarded an unbounded `res.json()`. Fix: error bodies
    via existing `readErrorBodyText` 64KiB prefix cap (all 7
    sites), non-streaming success JSON via `readCappedBodyJson`
    with `PROVIDER_CHAT_MAX_BYTES` 16MiB PROVISIONAL (oversize
    named distinctly from malformed, semantics otherwise
    preserved), warm gets 180s PROVISIONAL deadline (chat parity)
    + capped completion read. Proof:
    `anubis/tests/chat-body-cap.test.ts` 11/0 registered offline
    (localhost fixture, mocked lane: 40MiB success bodies named
    oversize on all 3 paths, hanging error bodies return at
    prefix cap fast incl. chatStream, malformed/small-valid
    preserved, warm + no-unbounded-read source pins), negative
    control pre-fix 2 pass / 5 fail (oversize + source pins),
    neighbours 96/0 across 4 files. Full ra offline list 4
    chunks temp-HOME nice'd 4,838 pass / 3 fail — 2 pack-inventory
    temp-HOME env + 1 brand-inventory drift (regen; both files
    solo real-HOME 19/0) -> effective 4,841 pass / 0; anubis
    offline list 455 pass / 2 skip / 0 fail across 45 files.
    No visible surface changed, no screenshots. Residual:
    streaming frame/content bounds (incremental parse, idle vs
    total deadline — per-path design).
  - [x] **W1-m residual: streaming frame/content bounds**
    **DONE 2026-12-19 (loop iteration, 13819fc; queued from the
    chat/warm residual above):** all three streaming paths audited
    (ollama native NDJSON, ollama/OpenAI-compat SSE, anthropic
    SSE) — each had only the 180s total deadline: unframed buffer
    unbounded (peer never sends a boundary), accumulated
    content/thinking/tool-call args unbounded, no idle-gap
    deadline (slow-drip held the turn to the total deadline),
    chatStream diagnostic frame-shape set unbounded. Fix is one
    shared guard `StreamBounds` in `anubis/src/provider-body.ts`:
    1MiB PROVISIONAL per-frame/line/remainder cap, 16MiB
    PROVISIONAL total wire cap (= chat cap; also bounds content/
    thinking/tool args, which cannot exceed wire bytes), 120s
    PROVISIONAL idle-gap deadline per read (prefill/thinking
    pauses + anthropic pings; `streamIdleMs` override seam,
    invalid falls back), non-byte chunk refused, reader cancelled
    + socket aborted on breach, named ProviderBodyError kinds
    (stream-frame-oversize/stream-total-oversize/stream-idle)
    distinct from malformed/provider errors, frame-shape set
    capped at 64. Well-behaved streams byte-identical (checks
    only). Proof: `anubis/tests/stream-bounds.test.ts` 16/0
    registered offline (localhost fixture, mocked lane: all 3
    paths x valid byte-identical, never-terminating oversize
    frame, idle gap at 300ms override, ~19MiB accumulated
    content, malformed mid-stream still malformed), negative
    control guard neutered SSE subset 1 pass / 3 fail ->
    restored, neighbours 102/0 across 5 files, anubis offline
    list 471 pass / 2 skip / 0 fail across 46 files; ra offline
    chunk 1/4 temp-HOME nice'd 1,419/0, remaining chunks not run
    (hard return clock; ra/ code untouched this slice),
    targeted brand-inventory+offline-drift 15/0 after brand
    regen. No visible surface changed, no screenshots.
    Residual: ra full-list chunks 2-4 unrun this iteration
    (clock); error-frame throw inside apply still leaves reader
    uncancelled until total deadline (pre-existing, all paths);
    idle default 120s unmeasured against live slow local models
    (mocked lane only, PROVISIONAL).
  - [x] **W1-m residual: apply-side stream throw teardown**
    **DONE 2026-12-19 (loop iteration, 709b182; named residual of
    the streaming-bounds slice above):** all three streaming
    paths (ollama native NDJSON, ollama/OpenAI-compat SSE,
    anthropic SSE) let an apply-side throw — provider error
    frame, caller `onToken` throw — escape the consume loop with
    the reader uncancelled and the socket held open until the
    180s total deadline. Fix: `StreamBounds.abandon()` in
    `anubis/src/provider-body.ts` (cancel reader + abort socket
    via the renamed `onTeardown` callback, idempotent,
    best-effort, never throws — original error propagates);
    each read loop wrapped try/catch -> abandon -> rethrow.
    Parity fix found in audit: native `parseOllamaStreamLine`
    swallowed `{"error":...}` frames as empty tokens where
    SSE/anthropic throw — now throws the same named
    ProviderError. Well-behaved streams byte-identical.
    Proof: `anubis/tests/stream-abandon.test.ts` 10/0 registered
    offline (localhost fixture, mocked lane: per path error
    frame + onToken throw against a hanging peer each reject
    fast AND server-observed disconnect; native parse parity;
    ok-stream controls), negative control abandon neutered
    6 fail / 4 pass -> restored 10/0, scoped stream trio 36/0,
    anubis offline list 481 pass / 2 skip / 0 fail across 47
    files; ra neighbours provider-chaos-w2+offline-drift 34/0,
    brand-inventory 12/0 (no regen needed), stream-touching ra
    suites 85/0 across 7 files; full ra offline list 4 chunks
    temp-HOME nice'd 4,837 pass / 4 fail — reruns identified
    2 known pack-inventory temp-HOME env fails + 1 contention
    flake green on rerun + 1 brand-inventory drift from the new
    test file (regen, 12/0) -> effective 4,839 pass / 2 known
    env fail. No visible surface changed, no screenshots.
    Residual: tail-apply throw after stream end needs no
    teardown (socket already closed).
  - [x] **W1-m residual: update-check fetch body-cap audit**
    **DONE 2026-12-19 (loop iteration, 0968ea3):** `ra update`'s
    GitHub releases check (`ra/src/update.ts`) awaited fetch with
    NO deadline and buffered `res.json()` unbounded — a wedged
    endpoint or captive portal could hang the command forever or
    stream until OOM; 404/non-ok dropped the body unread (socket
    held); error text echoed raw to the terminal. Now: named
    deadline (10s PROVISIONAL, 60s ceiling clamp) races fetch AND
    body even if the fetch impl ignores abort, streamed 1MiB cap
    (PROVISIONAL) enforced before parse, unread bodies cancelled,
    `tag_name` shape-validated (string, <=128 chars), empty/
    malformed/invalid-JSON named instead of silent up-to-date,
    error text control-stripped + length-capped; honest 404/
    offline wording byte-preserved. Proof:
    `ra/tests/update-check-offline.test.ts` 10/0 registered
    offline (mocked lane: happy/chunked, never-answering fetch,
    slow-drip body, oversize+reader-cancel, 404/403 body-cancel,
    hostile tag shapes, empty body, scrubbed offline error),
    negative control cap+cancel neutered 2 fail -> restored 10/0,
    neighbours init-trust-mcp+prose-residuals+offline-drift 29/0
    combined; full ra offline list 4 chunks temp-HOME nice'd
    4,848 pass / 3 fail — 2 pack-inventory (counts other projects'
    live trees, env) + 1 brand-inventory drift (regen, 12/0) ->
    effective 4,849 pass / 2 known env fail; anubis offline list
    481 pass / 2 skip / 0 fail across 47 files. Capture
    `docs/assets/w1m-update-check-bounds.txt` (mocked wedged/
    offline/newer; crew eyeball provisional, director eyeball =
    craft gate). Residual: none named for this surface.
  - [x] **W1-m residual: provider-probe fetch body-cap audit**
    **DONE 2026-12-19 (loop iteration):** `ra provider probe`
    (`ra/src/provider-probe.ts`) awaited fetch with NO deadline,
    buffered non-ok `res.text()` unbounded then sliced, buffered
    `res.json()` unbounded, coerced hostile ids via `String(m.id)`
    uncapped. Now: named deadline (10s PROVISIONAL, 60s ceiling)
    races fetch AND body even if abort ignored, streamed 1MiB cap
    (PROVISIONAL) before parse, error body 16KiB capped prefix +
    tail cancel, payload/data shape-validated, string ids only
    (<=256 chars, <=4096 models PROVISIONAL), bare host/key scrubbed
    from transport detail, exit-3/4 + classified wording preserved.
    Proof: `ra/tests/provider-probe-offline.test.ts` 8/0 registered
    offline (mocked lane: happy/chunked+signal, never-answering,
    slow-drip, oversize+cancel, non-ok prefix+cancel+scrub, hostile
    shapes, count cap, offline no-host/key), negative control
    cap+deadline neutered 2 fail -> restored 8/0, neighbours
    probe+endpoint-errors 27/0, router-lanes+identity+offline-drift
    31/0; full ra offline 4 chunks temp-HOME nice'd 4,854 pass /
    5 fail — 2 pack-inventory temp-HOME env (known), 1 brand drift
    (regen), 1 tmp-leak from this slice's test (fixed), 1 sessions-
    pagination 5s spawn flake under shared-box load (solo green;
    brand/tmp-leak solo green too) -> effective 4,857/2 known env;
    anubis offline 481 pass / 2 skip / 0 fail, 47 files. Capture
    `docs/assets/w1m-provider-probe-bounds.txt` (mocked wedged/
    oversize/honest; crew eyeball provisional, director = craft
    gate). Residual: MCP legacy-SSE pump buffer + POST res.json()
    remain candidates for a later residual audit.
  - [x] **W1-m residual: MCP legacy-SSE stream/POST body-cap audit**
    **DONE 2026-12-20 (loop iteration):** named residual of
    provider-probe slice. `McpSseClient` handshake+pump buffers
    were unbounded (no delimiter = OOM), handshake timeout leaked
    the reader, GET fetch had no deadline, POST `res.json()`
    buffered unbounded, unread bodies were not cancelled
    (202/non-JSON/auth/redirect hops), non-SSE error echoed raw
    config URL (secret query). Now: MCP_HTTP_CAPS.maxBodyBytes
    (8MiB PROVISIONAL) caps handshake+pump buffers and POST JSON
    (capped read before parse, shape-checked), GET deadline races
    fetch (late answer body cancelled), handshake timeout cancels
    reader, all unread bodies cancelled incl. guarded redirect
    hops, URLs redacted + errors scrubbed, fetch/maxBodyBytes
    test seam. Proof: `ra/tests/mcp-sse-bounds.test.ts` 9/0
    registered offline (mocked lane: happy, oversize handshake/
    pump/POST + cancel, timeout cancel, wedged GET, non-SSE
    redaction, 202 cancel, redirect-hop cancel), negative control
    caps neutered 3 fail -> restored 9/0; scoped neighbours
    mcp suite + offline-drift 67/0, parity-wavee (real localhost
    SSE) 25/0, brand-inventory drift regen -> 12/0. Full ra
    offline sweep NOT completed this iteration: chunk 00 hit
    240s cap under shared-box load with no summary — honest
    residual, scoped proof only; anubis untouched by slice.
    Capture `docs/assets/w1m-mcp-sse-bounds.txt` (mocked
    oversize/wedged/non-SSE; crew eyeball provisional, director
    = craft gate). Residual: WEBSEARCH Brave/Tavily/keyless
    bodies still unbounded `res.json()`/`res.text()` (deadline
    exists) — next fetch-audit candidate.
  - [x] **W1-m residual: WEBSEARCH body-cap audit**
    **DONE 2026-12-20 (loop iteration):** named residual of MCP
    legacy-SSE slice. Brave/Tavily `res.json()` and keyless
    DuckDuckGo `res.text()` buffered unbounded (deadline existed),
    non-ok bodies never cancelled, provider shape unchecked
    (non-array/garbage entries crashed into generic error),
    title/url echoed uncapped. Now: WEBSEARCH_BODY_CAP (1MiB
    PROVISIONAL) capped read on all three paths, over-cap
    discarded by name + stream cancelled (partial never parsed),
    non-ok unread bodies cancelled, malformed JSON / wrong shape
    named without raw-body echo, hits capped 5, title 200/url
    2048/snippet 200, keyless parse caps title/url, error echo
    redacted + capped 200. Proof:
    `ra/tests/websearch-bounds.test.ts` 8/0 registered offline
    (mocked lane: oversize x3 + cancel, non-ok cancel, malformed/
    shape, garbage entries + caps, stalled body deadline, honest
    no-results), negative control cap-check neutered 3 fail ->
    restored 8/0; scoped neighbours websearch/webfetch offline +
    drift 32/0. Full ra offline list temp-HOME nice'd 4,873 pass /
    3 fail — 2 pack-inventory temp-HOME env (solo real-HOME 7/0)
    + 1 brand-inventory drift (regen, solo 12/0) -> effective
    4,876/0 across 336 files; anubis offline list 534 pass /
    2 skip / 0 fail across 49 files. Capture
    `docs/assets/w1m-websearch-bounds.txt` (mocked oversize/
    malformed/keyless happy; crew eyeball provisional, director
    = craft gate). Non-UI slice, no Board screenshot. Residual:
    MCP `fetchMcpAuthJson` still `res.text()` unbounded before
    its 64KiB length check + non-ok body not cancelled — next
    fetch-audit candidate.
  - [x] **W1-m residual: MCP auth-metadata body-cap audit**
    **DONE 2026-12-20 (loop iteration):** named residual of
    WEBSEARCH slice. `fetchMcpAuthJson` buffered `res.text()`
    unbounded before its 64KiB length check, non-ok bodies never
    cancelled, malformed JSON threw raw, fetch failure could echo
    credentialed cause, stalled body hung past the abort signal.
    Now: exported `fetchMcpAuthJson` with MCP_AUTH_METADATA_CAP
    (65,536 bytes PROVISIONAL) capped streaming read (partial
    never parsed, stream cancelled), 5s deadline raced on fetch
    (late body cancelled) and enforced inside the capped read
    (`readMcpBodyCapped` deadlineMs: whole-read bound, reader
    cancelled on expiry — also wired into OAuth token, MCP HTTP
    JSON, legacy-SSE POST reads), non-ok cancelled unread,
    malformed/non-object refused by name without body echo,
    fetch cause never echoed. Sibling unread-body cancels same
    defect class: OAuth token non-ok, MCP HTTP non-ok + 202/204,
    MCP HTTP SSE matched-response reader. Proof:
    `ra/tests/mcp-auth-bounds.test.ts` 11/0 registered offline
    (mocked lane: oversize+cancel, at-cap/cap+1, non-ok cancel,
    malformed/empty/non-object, stalled body, never-answers +
    late cancel, secret non-echo, 3 sibling cancels), negative
    control cap neutered 2 fail -> restored 11/0; scoped MCP
    neighbours 64/0 (baseline subset 33/0). Full ra offline list
    temp-HOME nice'd 4 chunks 4,884 pass / 3 fail — 2
    pack-inventory temp-HOME env + 1 brand-inventory drift
    (regen; solo real-HOME both 19/0) -> effective 4,887/0;
    anubis offline-list entries 481 pass / 2 skip / 0 fail
    across 47 files. Capture
    `docs/assets/w1m-mcp-auth-bounds.txt` (mocked oversize/
    malformed/happy; crew eyeball provisional, director = craft
    gate). Non-UI slice, no Board screenshot. Residual: MCP HTTP
    SSE read stall still abandoned by outer deadline race (reader
    not cancelled on timeout); subprocess stdout/stderr
    `new Response(proc.stdout).text()` unbounded in
    commands/legion/packs/workflows/bench — next audit
    candidates.
  - [x] **W1-m residual: MCP HTTP SSE stall reader-cancel**
    **DONE 2026-12-20 (loop iteration):** named residual of MCP
    auth-metadata slice. Streamable-HTTP SSE `reader.read()` had
    no deadline/cancel: outer `raceMcpDeadline` rejected on
    timeout/caller-abort but abandoned the stream open (socket
    held, pending read leaked); a fetch answering after the
    deadline likewise left its body open. Now: `raceMcpDeadline`
    takes `onAbandon`, `McpHttpClient.send` keeps an abandon
    registry (late registration after abandon cancels
    immediately), body/reader cancel registered at fetch/SSE
    entry, SSE loop races each read against the whole-read
    deadline + caller signal (cancel + named timeout/cancelled,
    URL redacted). Proof:
    `ra/tests/mcp-http-sse-stall.test.ts` 6/0 registered offline
    (mocked lane: stalled, drip-then-stall, caller abort,
    late-fetch body cancel, happy control, closed-stream named;
    pre-fix 2 pass/4 fail), negative control registry-guard +
    inner deadline neutered 1 fail (outer abandon still saved
    stall cases) -> restored 6/0; scoped MCP neighbours 89/0,
    bounds trio 26/0. Full ra offline list temp-HOME nice'd
    4 chunks 4,889 pass / 4 fail — 2 pack-inventory temp-HOME
    env + 1 sessions-pagination 5s spawn flake + 1
    brand-inventory drift (regen; all solo green real-HOME:
    7/0, 24/0, 12/0) -> effective 4,893/0 across 335 files
    (VM reboot wiped sweep log mid-chunk-3; chunk 3 re-run
    1,024/1); anubis offline list 481 pass / 2 skip / 0 fail
    across 47 files. Capture
    `docs/assets/w1m-mcp-http-sse-stall.txt` (mocked stalled/
    happy; crew eyeball provisional, director = craft gate).
    Non-UI slice, no Board screenshot. Residual: subprocess
    stdout/stderr `new Response(proc.stdout).text()` unbounded
    in commands/legion/packs/workflows/bench — next audit
    candidate.
  - [x] **W1-m residual: subprocess stdout/stderr output caps**
    **DONE 2026-12-20 (loop iteration):** named residual of MCP HTTP
    SSE stall slice. Six `new Response(proc.stdout/stderr).text()`
    sites (commands pre-exec, legion tool-workers, packs tool +
    proof git, workflows check, bench verifier) plus both hook
    drains buffered child output unbounded before slicing — a
    spewing child could OOM RA before its timeout kill; commands/
    proof never drained stderr at all (chatty child pipe-blocked
    until kill). Now one bounded reader `ra/src/proc-output.ts`:
    drains to EOF (child never pipe-blocked, kill semantics
    unchanged), retains head+tail up to PROC_OUTPUT_CAP_BYTES
    (4MiB PROVISIONAL, hooks keep their 64KiB cap) with truncation
    marker + totalBytes, binary garbage -> U+FFFD, split multi-byte
    chars survive. Bench: truncated verifier output is unjudged,
    never parsed into a pass. Proof: truncated git porcelain
    refused by name, never hashed as false drift. Proof:
    `ra/tests/proc-output-bounds.test.ts` 10/0 registered offline
    (real local children: 8MiB spew drained+bounded, hanging child
    kill returns prefix; at-cap/cap+1, binary, split-char, source
    pins), negative control cap neutered 3 fail -> restored 10/0;
    scoped neighbours hooks/hook-matrix/packs/workflows/bench
    187/0. Full ra offline list temp-HOME nice'd 4 chunks 4,900
    pass / 3 fail — 2 pack-inventory temp-HOME env + 1
    brand-inventory drift (regen; solo real-HOME 19/0) ->
    effective 4,903/0 across 336 files; anubis offline list 481
    pass / 2 skip / 0 fail across 47 files. Capture
    `docs/assets/w1m-proc-output-bounds.txt` (real spewing/hanging
    children; crew eyeball provisional, director = craft gate).
    Non-UI slice, no Board screenshot. Residual: code-mode NDJSON
    line buffer + diagnostics LSP Content-Length buffer still
    unbounded protocol accumulators — next audit candidates.
  - [x] **W1-m residual: code-mode NDJSON + LSP Content-Length
    protocol accumulator bounds** **DONE 2026-12-20 (loop
    iteration):** named residual of subprocess-caps slice.
    Diagnostics LSP: string buffer grew unbounded on unterminated
    header / huge declared Content-Length, compared byte length
    against JS char length (multi-byte bodies mis-sliced), stderr
    pipe never drained (chatty server pipe-blocked), pending
    requests never rejected on EOF/protocol error. Now exported
    byte-accurate `LspMessageParser` (header cap 8KiB, body cap
    16MiB, both PROVISIONAL; missing/invalid length is a named
    protocol error, malformed JSON body skipped bounded), client
    fails by name rejecting all pending + killing the server,
    stderr drained/discarded, close rejects pending, `which`
    probe no longer leaked. Code-mode: host NDJSON buffer
    unbounded on a no-newline spew, call-message flood grew the
    ledger unbounded, child log/rendered output unbounded before
    the host cap. Now host line cap 1MiB PROVISIONAL (kill +
    named refusal), call flood past budget+1024 slack killed by
    name with ledger bounded (one over-budget entry), child logs
    + rendered each capped 16k chars with truncation/drop markers
    surviving the host output cap, child stdin buffer cap 4MiB,
    host stderr sliced to its cap. Proof:
    `ra/tests/protocol-bounds.test.ts` 14/0 registered offline
    (parser split-chunk/multi-byte/at-cap/hostile headers; fake
    local LSP servers: spew, huge declared length, instant exit,
    2MiB stderr; real sandboxed code child: 5MB return, log
    flood, 5000-call flood, normal control), negative control
    caps neutered 3 fail -> restored 14/0; scoped neighbours
    protocol+code-mode+diagnostics 37/0. Full ra offline list
    temp-HOME nice'd 4 chunks 4,913 pass / 4 fail — 2
    pack-inventory temp-HOME env + 1 brand-inventory drift
    (regen; solo real-HOME 7/0 + 12/0) + 1 sessions-pagination
    5s spawn timeout under load (named flake in MCP-SSE slice;
    solo reruns still timing out at load ~2, NOT claimed green)
    -> effective 4,916/1 across 337 files; anubis offline list
    481 pass / 2 skip / 0 fail across 47 files. Capture
    `docs/assets/w1m-protocol-bounds.txt` (local fake/real
    children; crew eyeball provisional, director = craft gate).
    Non-UI slice, no Board screenshot. Residual: daemon SSE
    slow-client write queue + store/session whole-file reads —
    next audit candidates (unverified).
  - [x] **W1-m residual: daemon SSE slow-client write queue +
    store/session whole-file reads audit** **DONE 2026-12-20
    (loop iteration):** SSE verdict already bounded (SseHub 64
    subscribers, 1 MiB queued-byte budget, slow consumer
    dropped+errored, disconnect frees slot, 2026-12-15) — pinned
    against a real non-reading stream, neighbour unaffected, no
    churn. Store verdict real: session bodies (load/list/
    summaries/find/delete) + active pointer + Board bench/
    legion/MoA record JSON were unbounded readFileSync+JSON.parse
    on hot paths. Now shared `readJsonFileBounded`
    (stat-first, non-file refused, post-read length re-check):
    session cap 32 MiB + pointer 64 KiB + Board record 16 MiB,
    all PROVISIONAL; oversize refused/skipped by name like
    corrupt, loadSession warns + backs up, normal sizes identical
    (BOM kept). Proof: `ra/tests/store-read-bounds.test.ts` 7/0
    registered offline (sparse oversize refused by stat, normal
    controls, SSE pin), negative control caps neutered 2 fail ->
    restored; scoped neighbours 78/2 load timeouts, solo rerun
    green. Full ra offline temp-HOME nice'd 4 chunks 4,921 pass /
    3 fail — 2 pack-inventory temp-HOME env + 1 brand-inventory
    drift (regen; solo real-HOME both 19/0) -> effective
    4,924/0 across 338 files; anubis 481/2skip/0 across 47.
    Capture `docs/assets/w1m-store-read-bounds.txt`. Non-UI, no
    Board screenshot. Residual: checkpoint-store + daemon
    /api/diff whole-file reads — next audit candidates
    (unverified).
  - [x] **W1-m residual: checkpoint-store + daemon /api/diff
    whole-file reads audit** **DONE 2026-12-20 (loop iteration):**
    named residual of store/session slice. Verdict real on both:
    checkpoint manifest unbounded read+parse on every list/
    snapshot/restore/diff; snapshot/restore buffered whole files
    in memory (fifo target blocks on open); checkpoint content +
    /api/diff current side (plus CLI diff surfaces) unbounded
    into quadratic LCS (dir threw, fifo blocked the daemon).
    Now: manifest stat-capped 16 MiB PROVISIONAL via shared
    bounded helper, oversize/non-file ignored by name like
    corrupt; snapshot/restore kernel-copy byte-identical (no
    size refusal losing the undo point), non-file refused by
    name; diff sides 512 KiB PROVISIONAL + 4M line-product cap
    (board-undo precedent), 413/400 named refusals, deleted
    current still diffs vs empty, normal sizes unchanged.
    Proof: `ra/tests/checkpoint-diff-bounds.test.ts` 10/0
    registered offline (sparse oversize, fifo/dir hostile,
    multi-MiB binary round-trip, daemon endpoint), negative
    control helper cap neutered -> fails -> restored; scoped
    neighbours 93/0. Full offline list (339 ra + 47 anubis files) temp-HOME
    nice'd 4 chunks 5,466 pass / 2 skip / 2 fail — both
    pack-inventory temp-HOME env (solo real-HOME pack+brand
    19/0) -> effective 5,468/0; parallel-chunk timeouts in
    chunks 02/03 solo-rerun 1,245/0 + 1,055/0; anubis dir
    separately 490/5skip/0 across 49. Capture
    `docs/assets/w1m-checkpoint-diff-bounds.txt`. Non-UI, no
    Board screenshot. Residual: agent file-read tool + repomap/
    search whole-file reads — next audit candidates
    (unverified).
  - [x] **W1-m residual: agent file-read + repomap/search
    whole-file reads audit** **DONE 2026-12-20 (loop iteration):**
    named residual of checkpoint/diff slice. Verdict real on all:
    READ/OUTLINE/LSPDEFS/LSPREFS loaded whole files unbounded
    before slicing (fifo blocked on open, huge file OOM'd);
    @mention text inlined unbounded into the prompt (per file and
    per turn); REPOMAP read up to 250 sources unbounded; search
    index read every match unbounded, followed symlinked dirs
    (loop = infinite recursion), one bad entry crashed the index;
    grep fallback likewise. Now stat-first caps, all PROVISIONAL:
    agent read 8 MiB + 2000-line clamp, mention 1 MiB/file +
    2 MiB/turn (sniffed images still attach under the 5 MiB image
    cap), repomap 1 MiB/file (oversize listed, no symbols),
    search 1 MiB/file + 5000 docs + 64 MiB total + depth 32,
    symlinked dirs never followed, non-files refused/skipped by
    name, normal sizes unchanged. Proof:
    `ra/tests/agent-read-bounds.test.ts` 8/0 registered offline
    (sparse oversize, fifo, mention total, repomap git fixture,
    symlink loop, limits seam), caps-neutered control fails ->
    restored; scoped neighbours 51/0 + 96/0. Full offline list
    temp-HOME nice'd 4 chunks 5,469 pass / 2 skip / 7 fail —
    2 pack-inventory temp-HOME env + 1 brand-inventory drift
    (regen) + 4 five-second contention timeouts; solo reruns
    recover 6, sessions-pagination hostile-window timeout also
    fails on clean HEAD under load (pre-existing, named).
    Capture `docs/assets/w1m-agent-read-bounds.txt`. Non-UI, no
    Board screenshot. Residual: edit/write-path whole-file reads
    (toolEdit/toolWrite baseline/previews/move) — next audit
    candidates (unverified).
  - [x] **W1-m residual: agent edit/write-path whole-file reads
    audit** **DONE 2026-12-20 (loop iteration):** named residual
    of the agent file-read slice. Verdict real on all:
    EDIT/APPLYEDIT/MULTIEDIT, edit previews, tribunal baseline +
    after-read, write-guard fingerprinting (every stale check)
    and MOVE loaded the whole target unbounded (fifo blocked on
    open, huge file OOM'd before any refusal). Now stat-first
    caps, all PROVISIONAL 8 MiB (= read cap): edit paths refuse
    BY NAME with size + cap + next step, no mutation; WRITE
    overwrite and MOVE stay allowed above the cap (content in
    memory / rename O(1), checkpoint snapshot is a kernel copy)
    with bounded capture — baseline/after-state named
    placeholders (never content, never null-claims-absent),
    fingerprint stat marker `oversize:size:mtimeMs` (same-size
    same-mtime rewrite above cap is the named blind spot; hash
    baseline vs marker never equal), non-files refused by name,
    normal sizes unchanged. Proof:
    `ra/tests/agent-edit-bounds.test.ts` 8/0 registered offline
    (literal cap pins, sparse oversize, fifo, write/move
    oversize, stale marker semantics, tribunal placeholder),
    caps-neutered control fails -> restored; scoped neighbours
    31/0 + 67/0. Full ra offline list temp-HOME nice'd 4,946
    pass / 4 fail — 2 pack-inventory temp-HOME env + 1
    brand-inventory drift (regen) + 1 pagination 5 s contention
    timeout; solo reruns recover all 4 (7/0, 36/0). Anubis
    481/2skip/0. Capture `docs/assets/w1m-agent-edit-bounds.txt`.
    Non-UI, no Board screenshot. Residual: tools/index remaining
    whole-file reads (package.json scripts, todo file) + startup
    config/state reads (rules/commands/agents catalog, tui
    history/prefs, i18n locale, auth token) — next audit
    candidates (unverified).
  - [x] **W1-m residual: tools/index remaining + startup/state
    whole-file reads audit** **DONE 2026-12-20 (loop iteration):**
    named residual of the agent edit-bounds slice. Verdict real on
    all: TEST package.json, TODO file, rules + AGENTS.md memory
    chain, custom-commands + agents catalogs, TUI history/prefs,
    i18n locale and daemon auth token were read whole unbounded
    (fifo blocked startup, huge file OOM'd); rule bodies entered
    the prompt uncapped; todo/prefs failures read as empty so the
    next save silently overwrote a file never parsed. Now
    stat-first caps, all PROVISIONAL: package.json 1 MiB / todos
    4 MiB / prefs 256 KiB refuse BY NAME with no overwrite
    (missing/small-corrupt recovery unchanged), rule files
    head-read 64 KiB + bodies cap 32 KiB labelled, memory chain
    head-read 32 KiB labelled (new `readTextFileHead`), command/
    agent markdown 256 KiB skip/default like malformed, history
    4 MiB / locale 64 KiB / token 4 KiB read as absent (token
    remints bounded). Normal sizes unchanged. Proof:
    `ra/tests/startup-read-bounds.test.ts` 10/0 registered offline
    (literal cap pins, sparse oversize, fifo per surface, no-wipe
    pins, spawned auth remint), cap-neutered control fails ->
    restored; scoped neighbours 136/0. Full ra offline list 4 chunks temp-HOME nice'd 4,957
    pass / 3 fail — 2 pack-inventory temp-HOME env (solo real-HOME
    7/0) + 1 brand-inventory drift (regen, solo 12/0) -> effective
    4,960/0. Anubis offline list 481/2skip/0 (first attempt hit
    /tmp ENOSPC 44 fail, identical on clean HEAD; cleaned, green). Capture
    `docs/assets/w1m-startup-read-bounds.txt`. Non-UI, no Board
    screenshot. Residual: remaining unbounded reads outside this
    audit (benchmark/eval/plugin/legion/packs stores) — next audit
    candidates (unverified); history oversize still overwritten
    on next add (disposable recall, named).
  - [x] **W1-m residual: plugin/packs store whole-file reads
    audit** **DONE 2026-12-20 (loop iteration):** named residual of
    the startup-bounds slice, plugin+packs subset. Verdict real:
    detectStores (manifests/settings/opencode/vscode JSON, markdown
    descriptions, .roomodes, codex config.toml), loadPacks,
    validatePluginPath and readInstallPolicy read foreign files
    whole unbounded (fifo blocked, huge file OOM'd); imports
    manifest + ra.json merge targets (applyMcp/applyPermission)
    read a failed parse as empty so the next save silently
    overwrote a file never parsed; imported markdown copied whole
    unbounded. Now stat-first caps, all PROVISIONAL: store JSON/
    text 1 MiB skip like malformed, descriptions head-read 64 KiB,
    pack 1 MiB named failure, manifest 4 MiB / ra.json 1 MiB /
    imported markdown 1 MiB refuse BY NAME with no overwrite
    (missing = fresh, unchanged), oversize/non-file install-policy
    config fails closed, plugin manifest 1 MiB named error +
    markdown empty-check head-read. Normal sizes unchanged. Proof:
    `ra/tests/plugin-pack-read-bounds.test.ts` 9/0 registered
    offline (literal cap pins, sparse oversize, fifo per surface,
    no-wipe pins), cap-neutered control 8/1 -> restored; scoped
    neighbours 216 pass + brand-inventory drift regen solo 12/0.
    Full ra offline list 4 chunks temp-HOME 5,499 pass / 2 skip /
    4 fail — 2 pack-inventory temp-HOME env + cli-smoke and
    pagination load flakes, all solo real-HOME green (31/0 + 1/0)
    -> effective 5,503/2skip/0. Anubis 490/5skip/0. Capture
    `docs/assets/w1m-plugin-pack-read-bounds.txt`. Non-UI, no
    Board screenshot. Residual: benchmark/eval/legion stores,
    hook-shim manifest/config reads, packs/init package.json,
    skill-dir cpSync tree copy, small-invalid install-policy
    config legacy skip — next audit candidates (unverified).
  - [x] **W1-m residual: benchmark/eval/legion store whole-file
    reads audit** **DONE 2026-12-20 (loop iteration):** named
    residual of the plugin/packs slice, benchmark/eval/legion
    subset. Verdict real: eval-status store, bench meta/rows/
    summary scan, hybrid meta/rows/latest+list+byRun summaries,
    bench task meta.json/task.md, legion context packets (read
    whole, then truncated) and grep/read tool workers (read whole,
    then sliced) all read unbounded (fifo blocked, huge file
    OOM'd); rows read as empty would silently re-run cells and
    append duplicates. Now stat-first caps, all PROVISIONAL:
    eval-status 1 MiB refuse BY NAME (no wipe of earned tuned
    labels), meta 1 MiB null like malformed, rows 16 MiB refuse
    BY NAME, summaries 8 MiB skip like malformed, task meta
    256 KiB / task.md 1 MiB named BenchTaskError, packet head-read
    1 MiB (exact char marker kept at/under cap, byte-labelled
    above), grep 4 MiB/file skip like unreadable, read worker
    head 1 MiB fifo/dir named unreadable. Normal sizes unchanged
    (real rows files ~50 KB). Proof:
    `ra/tests/bench-legion-read-bounds.test.ts` 11/0 registered
    offline (literal cap pins, sparse oversize, fifo per surface,
    no-wipe pins), cap-neutered control 9 pass / 2 fail ->
    restored 11/0; scoped neighbours 114/0. Full ra offline list
    4 chunks temp-HOME 4,977 pass / 3 fail — 2 pack-inventory
    temp-HOME env (solo real-HOME green) + 1 brand-inventory
    drift (regen, solo 12/0) -> effective 4,980/0. Anubis
    481/2skip/0. Capture
    `docs/assets/w1m-bench-legion-read-bounds.txt`. Non-UI, no
    Board screenshot. Residual: benchmark/external + benchmark/
    runner reads, eval.ts agent-file checks, legion pilot /
    apply-profiles own-source reads, hook-shim manifest/config
    reads, packs/init package.json, skill-dir cpSync tree copy,
    small-invalid install-policy config legacy skip — next audit
    candidates (unverified).
  - [x] **W1-m residual: benchmark/external+runner, eval, pilot
    whole-file reads audit** **DONE 2026-12-20 (loop iteration):**
    named residual of the bench/eval/legion slice. Verdict real:
    dataset .gz whole + gunzip expansion uncapped, polyglot
    instructions/stub, local fixture jsonl/json, agent solution.py,
    scenario yaml, file_contains targets, ~20 eval verify reads,
    pilot matrix + apply-profiles matrix/drafts/test all read
    unbounded (fifo blocked, huge file OOM'd); apply-profiles read
    the test file AFTER writing the matrix (partial-apply hazard).
    Now stat-first caps, all PROVISIONAL: dataset gz 64 MiB /
    decompressed+local 256 MiB refuse BY NAME (gunzip
    maxOutputLength), polyglot 1 MiB skip exercise like missing,
    solution 1 MiB named harness fail (missing keeps transcript
    fallback), scenario 256 KiB refuse BY NAME, file_contains
    4 MiB named check fail, eval file 1 MiB reads empty (task
    fails, never false pass), matrix 4 MiB / draft 1 MiB /
    matrix-test 4 MiB refuse BY NAME no writes, all inputs read
    before any write. Normal sizes unchanged. Proof:
    `ra/tests/bench-external-read-bounds.test.ts` 10/0 registered
    offline (literal cap pins, sparse oversize, fifo per surface,
    no-write/no-false-pass pins), bounded-helper-neutered control
    1 pass / 9 fail -> restored 10/0; scoped neighbours 88/0.
    Full ra offline list temp-HOME 4,988 pass / 2 fail — both pack-
    inventory temp-HOME env (solo real-HOME 7/0) -> effective
    4,990/0. Anubis 481/2skip/0. Capture
    `docs/assets/w1m-bench-external-read-bounds.txt`. Non-UI, no
    Board screenshot. Residual: hook-shim manifest/config reads,
    packs/init package.json, skill-dir cpSync tree copy,
    small-invalid install-policy config legacy skip, polyglotCheck
    cpSync scratch copy — next audit candidates (unverified).
  - [x] **W1-m residual: hook-shim, pack/init scan, tree-copy
    bounds** **DONE 2026-12-20 (loop iteration):** named residual
    of the bench/external slice, verdict real all five: hook-shim
    manifest + ra.json policy whole-file on per-tool-call path,
    packs/init + init scanRepo package.json/Makefile whole,
    skill-dir cpSync unbounded tree, polyglotCheck cpSync agent
    scratch (tmp leaked on throw), corrupt install-policy config
    silently skipped (intended install_allow dropped, fail-open).
    Now stat-first caps PROVISIONAL: hook manifest 4 MiB / config
    1 MiB (bad manifest = no hooks, refused by name; policy never
    enables from bad file), package.json 4 MiB presence-only
    fallback named, Makefile 1 MiB head, skill tree preflight
    64 MiB / 4096 entries symlinks lstat-counted never followed
    (refused record before copy), polyglot regular-files only
    4 MiB/file + 16 MiB total named harness fail + finally
    cleanup, install-policy invalid JSON fails closed. Proof:
    `ra/tests/hook-pack-copy-bounds.test.ts` 8/0 registered
    offline, pre-fix control fails (surfaces absent); scoped
    neighbours 139/0. Full ra offline temp-HOME 4,992 pass / 6
    fail — 2 pack-inventory temp-HOME env + 1 brand-inventory
    drift (regen) + 3 CLI-spawn 5s timeouts under contention;
    solo reruns of all five files real-HOME 50/0 -> effective
    4,998/0 (prior 4,990 + 8 new). Anubis 481/2skip/0. Capture
    `docs/assets/w1m-hook-pack-copy-bounds.txt`. Non-UI, no
    Board screenshot. Residual: remaining grep whole-file reads
    (teams/swarm/harness stores/workflows/meta-watch/compaction/
    experience/config-readers/skills-*/capability-registry/tui)
    — next audit candidates (unverified).
  - [x] **W1-m residual: teams/swarm/workflows read bounds**
    **DONE 2026-12-20 (loop iteration):** audit verdict real — every
    residual cluster still unbounded; this slice took teams/swarm/
    workflows: board.json + mailbox.jsonl whole-history + board scan,
    swarm manifest + .git/commondir pointers, user TASKS.json,
    workflow run-record scan + file-contains gate whole-file. Now
    stat-first caps PROVISIONAL: board 8 MiB (oversize throws by
    name, file untouched — resumable state never renamed/overwritten;
    corrupt still backs up + fresh), mailbox 4 MiB newest-tail (new
    readTextFileTail, partial line dropped, fifo/missing empty),
    scan oversize = unknown row, manifest 8 MiB refused by name,
    pointers 64 KiB head, TASKS 4 MiB named UsageError, run records
    8 MiB skip-oversize, file-contains 4 MiB head truncation named
    in gate detail. Proof: `ra/tests/team-swarm-workflow-read-
    bounds.test.ts` 8/0 registered offline, pre-fix control fails
    (surfaces absent); scoped neighbours 84/1 (CLI-spawn 5s timeout,
    solo 15/0, effective 85/0). Full ra offline temp-HOME 5,480
    pass / 2 skip / 7 fail — 2 pack-inventory temp-HOME env + 1
    daemon SSE cap (solo real-HOME 24/0) + 1 brand-inventory drift
    (regen, solo 12/0) + 3 CLI-spawn 5s timeouts under contention
    (named, not solo-verified this slice). Anubis 490/5skip/0.
    Capture `docs/assets/w1m-team-swarm-workflow-bounds.txt`.
    Non-UI, no Board screenshot. Residual: harness stores,
    meta-watch, compaction, experience-store, config-readers,
    skills-*, capability-registry, tui — next audit candidates
    (unverified).
  - [x] **W1-m residual: harness stores + capability-registry
    read bounds** **DONE 2026-12-20 (loop iteration):** audit
    verdict real — every residual cluster still unbounded; this
    slice took harness stores + capability-registry: defaults
    snapshot, audit/selector/iterate summary scans,
    selector/iterate/capability JSONL rows (selector+capability
    on hot routing/Board paths), gate-state, proposals, matrix
    source + changelog (apply/revert), eval-status + summaries.
    Now stat-first caps PROVISIONAL: defaults 4 MiB
    (oversize/fifo/corrupt/missing = null, untouched), summaries
    8 MiB skip-oversize like corrupt (iterate counts corrupt),
    rows 16 MiB skip-whole in selector/capability (no fabricated
    rows-mismatch / biased reliability; iterate refuses by
    name, missing stays empty), gate-state/proposal 4 MiB and
    matrix/changelog 8 MiB refused by name via IterateError,
    untouched, changelog pre-checked before apply/revert
    writes. Proof: `ra/tests/harness-capability-read-bounds.
    test.ts` 6/0 registered offline, pre-fix control fails
    (cap exports absent); scoped neighbours 133/0 (8 files).
    Full ra offline NOT completed this slice: killed at clock
    under Godot fleet contention (load ~5.7) at 1,273 pass /
    2 fail — both daemon/session 5s timeouts (10-21s wall,
    untouched surfaces, solo rerun still timing out under
    contention; named, NOT green). Anubis 481 pass / 2 skip /
    0 fail. Brand inventory regenerated. Capture
    `docs/assets/w1m-harness-capability-bounds.txt`. Non-UI,
    no Board screenshot. Residual: meta-watch daily/loop-
    health, compaction, experience-store, config-readers,
    skills-*, tui, bench/harvest, provider-health, steer,
    usage-lanes, escalation, sandbox pointers, cli.ts ad-hoc
    reads — next audit candidates (unverified).
  - [x] **W1-m residual: config-readers read bounds** **DONE
    2026-12-20 (loop iteration):** audit verdict real — anubis
    startup loader/project-override/trust mirror, approvals
    persist + mcp-cli merge reads (oversize would merge-as-empty
    and overwrite the config), trust store, brand marker,
    config-cli inspect/edit all unbounded; board-ui-settings/
    ui-optins stat-capped 1,000,000 but fifo-unsafe. Now
    stat-first caps PROVISIONAL: config file 16 MiB (pinned
    contract: 5 MB valid config loads — full run caught a 4 MiB
    cap breaking it, raised), project override + trust store
    1 MiB fail-closed (trust/untrust refuse to overwrite
    oversize), brand marker 64 KiB foreign-if-oversize,
    approvals session grant stands with named warning on
    refusal, inspect names too-large not invalid-JSON. Proof:
    `ra/tests/config-readers-read-bounds.test.ts` 7/0 registered
    offline, pre-fix cap exports absent; scoped neighbours 118
    tests 117 pass + 1 contention timeout (solo 17/0). Full ra
    offline 5,016 pass / 3 fail (2 session 5s contention
    timeouts + the 4 MiB cap hostile-config fail); after cap
    raise, settled rerun of all 3 failing files + new tests
    44/0 — full suite not re-run after the constant-only raise,
    named NOT a clean full green. Anubis 481 pass / 2 skip /
    0 fail. Brand inventory regenerated. Capture
    `docs/assets/w1m-config-readers-bounds.txt`. Non-UI, no
    Board screenshot. Residual: meta-watch daily/loop-health,
    compaction, experience-store, skills-*, tui, bench/harvest,
    provider-health, steer, usage-lanes, escalation, sandbox
    pointers, cli.ts ad-hoc reads — next audit candidates
    (unverified).
  - [x] **W1-m residual: compaction re-injection read bounds**
    **DONE 2026-12-20 (loop iteration):** audit verdict real —
    buildReinjectionSet read .ra/todos.json, .ra/plan.md and each
    edited file whole then sliced to 4,000 chars (huge file OOMs
    compaction, fifo blocks it), rendered open-todo list uncapped,
    NaN maxFiles re-injected every edited file. Now stat-first caps
    PROVISIONAL via shared helper: todos bounded JSON 1 MiB
    (oversize/unreadable named, file untouched, corrupt still
    non-fatal), plan/edited head reads sized 4x char cap (non-files
    never opened, truncation labelled), rendered todos capped +
    labelled, caller caps clamped (per-file 65,536 chars,
    instruction 262,144), NaN maxFiles = none. Normal sizes
    unchanged. Proof: `ra/tests/compaction-read-bounds.test.ts` 5/0
    registered offline, pre-fix cap exports absent; scoped with
    compaction-contract+policy 32/0. Full ra offline temp-HOME
    4 chunks (1 sequential, 3 parallel) 5,561 pass / 2 skip / 11
    fail — 2 pack-inventory temp-HOME env (known) + brand drift
    (regen --write, solo green) + 8 CLI-spawn 5s timeouts under
    parallel/fleet load; settled rerun of failing files 102/1,
    the 1 (sessions-pagination hostile windows) still 5s-timing
    out alone twice under load, untouched path — NOT a clean
    full green. Anubis 490 pass / 5 skip / 0 fail across 49 files.
    Capture `docs/assets/w1m-compaction-read-bounds.txt`.
    Non-UI, no Board screenshot. Residual: tui, bench/harvest,
    escalation, sandbox pointers, cli.ts ad-hoc reads — next
    audit candidates (unverified).
  - [x] **W1-m residual: TUI read bounds** **DONE 2026-12-20
    (loop iteration):** audit verdict real in part — prefs/history
    already stat-capped, but explorer preview read the selected file
    whole then sliced 60,000 chars, $EDITOR temp files (app
    compose/plan/skill, legacy plan) read whole unbounded, buildTree
    NaN/Infinity caps disabled the walk bound with hidden names
    uncounted, collectProjectFiles NaN limit unbound the depth-2
    walk, session-row limits unclamped. Now `ra/src/tui/read-bounds.ts`:
    preview head read (truncation labelled with real size, non-files
    never opened, missing still named unreadable), editor temp
    bounded 4 MiB PROVISIONAL (oversize/non-file null = draft kept /
    plan rejected), tree caps clamped (depth 32, scanned 20,000,
    every scanned name counts), palette limit clamped 4,000 + walk
    scan cap 20,000, session rows clamp 100. Normal sizes
    byte-identical. Proof: `ra/tests/tui-read-bounds.test.ts` 5/0
    registered offline; scoped neighbours 117/0 across 8 files.
    Full ra offline temp-HOME 4 parallel chunks 5,031 pass / 12
    fail — 2 pack-inventory temp-HOME env (known) + brand drift
    (regen --write) + startup-budget + 8 CLI-spawn 5s timeouts under
    parallel/fleet load; settled sequential rerun of 8 failing
    files 94 pass / 5 fail, all 5 still 5s CLI timeouts under load,
    untouched paths — NOT a clean full green. Anubis 481 pass /
    2 skip / 0 fail across 47 files. Capture
    `docs/assets/w1m-tui-read-bounds.txt`. Non-UI, no Board
    screenshot. Residual: readdirSync still materialises one
    directory's names before the scan bound; bench/harvest,
    escalation, sandbox pointers, cli.ts ad-hoc reads — next audit
    candidates (unverified).
  - [x] **W1-m residual: bench/harvest read bounds** **DONE
    2026-12-20 (loop iteration):** audit verdict real in part —
    bench JSON/meta/task.md/summary/rows reads already bounded and
    harvest git buffers already capped, but pinTask hashed fixture
    files whole unbounded with no entry/depth cap, mergeability
    snapshotTree read agent-written candidate files whole unbounded
    (dirs/depth uncounted), harvest scan/n unclamped (NaN/Infinity
    reached git), prune walk uncapped, generated task.md read back
    whole. Now `streamFileIntoHash` (64 KiB chunks, stat-first
    non-file refusal, retain-only-within-cap): pin/snapshot digests
    byte-identical to whole-read hashing, proven against the old
    algorithm; pin caps PROVISIONAL 20,000 entries / depth 64 named
    ProtocolError (never a truncated pin), snapshot 20,000 scanned /
    depth 64 named throw (grader error, never pass), text retained
    only within 1 MiB style cap, empty/binary semantics unchanged;
    harvest scan clamp 5,000, n clamp 50, NaN/Infinity fall back to
    defaults, prune caps 100,000 scanned / depth 64, task.md bounded
    1 MiB. Normal sizes unchanged. Proof:
    `ra/tests/bench-harvest-read-bounds.test.ts` 4/0 registered
    offline; scoped neighbours 51/0 across 3 files. Full ra offline
    temp-HOME 4 parallel chunks 5,571 pass / 2 skip / 10 fail — 2
    pack-inventory temp-HOME env (known) + brand drift (regen
    --write, solo 12/0) + 7 CLI-spawn 5s timeouts under parallel/
    fleet load; settled rerun of 6 failing files 79 pass / 5 fail,
    all 5 still 5s CLI timeouts under load, untouched paths — NOT a
    clean full green. Anubis 490 pass / 5 skip / 0 fail. Capture
    `docs/assets/w1m-bench-harvest-read-bounds.txt`. Non-UI, no Board
    screenshot. Residual: readdirSync still materialises one
    directory's names before scan bounds; copyTree/treeBytes walks
    (copy/stat only) uncapped; escalation, sandbox pointers, cli.ts
    ad-hoc reads — next audit candidates (unverified).
  - [x] **W1-m residual: escalation read bounds** **DONE
    2026-12-20 (daily evolution):** audit verdict real —
    .gitignore/.raignore read whole unbounded, excerpt candidates
    read whole then sliced to 2k chars (fifo blocked, huge file
    OOM), pattern/candidate/package/mentor arrays uncapped,
    maxPackageChars NaN/Infinity unclamped; git summary +
    verification buffers already capped. Now PROVISIONAL caps:
    ignore head-read 256 KiB, patterns 5,000x512 — truncated/
    over-cap ignore or confidential list degrades to exclude-all
    "*" (never silently drop an exclusion; excluded list capped
    100 + "+N more"), excerpt head-read <=4 bytes/wanted char
    stat-first non-file refusal, candidates 1,000, package
    arrays 50, budget finite-clamped (fallback 12,000, cap
    1,000,000), mentor arrays 100x1,000, patches 100x20,000.
    Normal sizes identical. Proof:
    `ra/tests/escalation-read-bounds.test.ts` 5/0 registered
    offline, negative control pre-fix 0/1 (exports absent) ->
    restored 5/0; neighbours escalation 25/0 (combined 30/0);
    anubis baseline 490 pass / 5 skip / 0 fail. Full ra offline
    not re-run this slice (recent 5,571/2skip/10 with CLI load
    timeouts stands, NOT clean green). Capture
    `docs/assets/w1m-escalation-read-bounds.txt` + Board capture
    dated 2026-12-20. Residual: sandbox pointers, cli.ts ad-hoc
    reads, copyTree/treeBytes walks, readdirSync one-directory
    materialisation — next audit candidates.
  - [x] **W1-m residual: sandbox pointers + cli.ts ad-hoc +
    copyTree/treeBytes walks** **DONE 2026-12-20 (loop
    iteration):** audit verdict real — gitMetadata read .git
    pointer + commondir whole unbounded (fifo blocked, huge
    OOM), tree walks recursed uncapped (duplicated treeBytes in
    bench run/hybrid), every cli.ts direct read unbounded (two
    checked only after whole read). Now PROVISIONAL caps:
    pointers head-read 64 KiB stat-first, truncated/non-file
    fails closed to no metadata grant; walks 10,000 entries /
    depth 32 / 64 MiB, named BenchTaskError, symlinks verbatim
    never followed, treeBytes deduped into bench/tasks.ts; cli
    stat-first via shared helper (config/served/schema/legion
    1 MiB, prompt/plan 4 MiB, session import 32 MiB, summary
    8 MiB, artifact 256 MiB; candidate/manifest refused before
    reading; zero readFileSync left in cli.ts). Normal sizes
    identical. Proof:
    `ra/tests/sandbox-cli-tree-read-bounds.test.ts` 7/0 offline,
    negative control pre-fix 0/1 -> 7/0; neighbours 82/0; full
    ra offline temp-HOME 5,056/3 (2 pack-inventory temp-HOME env,
    7/0 real HOME; 1 brand drift, regen + solo green) NOT clean
    green; anubis 481/2skip/0. Capture
    `docs/assets/w1m-sandbox-cli-tree-read-bounds.txt`. Non-UI,
    no screenshot. Residual: readdirSync one-directory
    materialisation — next audit candidate.
  - [x] **W1-m residual: readdirSync one-directory
    materialisation (untrusted cwd/config cluster)** **DONE
    2026-12-20 (loop iteration):** audit verdict real — ~70
    readdirSync sites materialise a whole directory before any
    cap/filter; highest-risk cluster is untrusted cwd / `.ra/`
    config scans (startup, TUI, agent tools). New shared
    `ra/src/server/bounded-dir.ts`: streaming opendirSync+
    readSync scan (Bun Dir not sync-iterable), scan cap +
    honest `truncated` flag, missing/not-dir throws like
    readdirSync, NaN cap fails closed. Migrated PROVISIONAL:
    tools listDir 1,000 + named truncation line (was: every
    entry lstat'd into model context; vanishing entry now "?"),
    search index 20,000/dir, palette walk global scan budget,
    explorer remaining-budget collect ("..." marker kept),
    init scanRepo 4,096 scanned / 24 visible early-stop,
    agent catalog / custom commands / rules 2,000/dir with
    logged truncation (commands non-dir now skips instead of
    crashing startup). Normal dirs identical. Proof:
    `ra/tests/readdir-bounds.test.ts` 6/0 offline registered,
    pre-fix helper absent at HEAD; neighbours 96/0; full ra
    offline temp-HOME 5,059/6 (2 pack-inventory temp-HOME env
    known, 4x 5s CLI/REPOMAP timeouts under fleet load, settled
    rerun 69/2 still timing out) NOT clean green; anubis
    481/2skip/0. Capture
    `docs/assets/w1m-readdir-bounds.txt`. Non-UI, no
    screenshot. Residual: remaining readdirSync sites in
    own-store/bench/plugin/skill trees where completeness
    matters — need refusal (not subset) semantics, next audit.
  - [x] **W1-m residual: readdirSync refusal semantics
    (integrity tree-walk cluster)** **DONE 2026-12-20 (loop
    iteration):** audit ~55 remaining sites classified
    (a) completeness-critical / (b) display / (c) own-tiny.
    Integrity walks already refused on total caps but one huge
    directory materialised whole before any cap fired. New
    bounded-dir `readDirNames/EntriesOrRefuse`: streaming scan,
    over-cap throws caller's named error, never a subset;
    NaN fails closed, missing/not-dir throws like readdirSync.
    Migrated PROVISIONAL: plugin treeDigest per-dir 8,192
    (PluginDigestError), bench pinTask/snapshotTree/copyTree/
    treeBytes capped at remaining total budget (same error
    types/messages; copy refuses before any partial copy),
    loadSuite 4,096 (no subset task load). Normal dirs
    identical. Proof: `ra/tests/readdir-refusal.test.ts` 5/0
    registered, pre-fix OrRefuse absent at d1feda5; neighbours
    25/0 + bench 80/1 load timeout solo 1/0; full ra offline
    temp-HOME 4 chunks 5,057/13 (2 pack-inventory env known,
    1 brand drift regen, 10 load timeouts/SSE; solo rerun
    126/5 all 5s spawn timeouts) NOT clean green; anubis
    481/2skip/0. Capture `docs/assets/w1m-readdir-refusal.txt`.
    Non-UI, no screenshot. Residual next: skill/plugin
    import-export-remove-validate walks, then bench-summary
    evidence scans (selector/iterate/audit/capability),
    packs/workflows/session-web own-store sites.
  - [x] **W1-m residual: readdirSync refusal semantics
    (skill/plugin import-export-remove-validate cluster)** **DONE
    2026-12-20 (loop iteration):** total caps existed but one huge
    directory materialised whole before any cap fired; remove
    enumeration could present a subset scan as "no such copy".
    Migrated PROVISIONAL streaming caps: skill import/export
    per-dir 512 (named SkillImport/ExportError, nothing written),
    remove inventory per-dir 2,000 (same too-large message),
    remove enumerate exact-name stream 4,096/source dir (match
    stops scan — unique name is complete; truncated-no-match
    refuses too-large; Board edit surfaces named 422, never false
    404), plugin validate root scan 4,096 early-stop +
    skills//commands/ per-dir 4,096 named error (file-as-subdir
    now named issue, was uncaught throw), plugin import copy
    preflight capped at remaining entry budget (NaN fails
    closed), provenance scripts/ scan 4,096 with truncated =
    "too many to verify" tamper flag. Zero readdirSync left in
    the six files; normal dirs identical. Proof:
    `ra/tests/skill-plugin-readdir-refusal.test.ts` 7/0 registered,
    pre-fix caps absent at aaed7cf; neighbours 129/0 + 28/0;
    full ra offline temp-HOME 4 chunks 5,607/2skip/4 (2
    pack-inventory env known, 1 brand drift regen, 1 5s CLI
    pagination load timeout; solo rerun 36/0) -> effective
    5,609/2skip/2env NOT clean green; anubis 490/5skip/0.
    Capture `docs/assets/w1m-skill-plugin-readdir-refusal.txt`.
    Non-UI, no screenshot. Residual next: bench-summary evidence
    scans (selector/iterate/audit/capability), then
    packs/workflows/session-web own-store sites.
  - [x] **W1-m residual: readdirSync refusal semantics
    (bench-summary evidence cluster)** **DONE 2026-12-20 (loop
    iteration):** selector/iterate/audit/capability materialised
    whole benchmarks/runs (real 104) before filtering; a capped
    subset would present partial evidence as complete. Streaming
    PROVISIONAL cap 4,096 scanned each: selector truncated =
    evidence dropped whole (generic default, never crash), iterate
    loadBenchSummaries + proposal-id count truncated = named
    IterateError refusal, audit truncated = named AuditError (CLI
    usage error), capability one scan feeds summary+rows sections,
    truncated = both dropped (eval-status only) + signature
    truncated marker. Zero readdirSync left in the four files;
    normal/empty/missing identical. Proof:
    `ra/tests/bench-evidence-readdir-refusal.test.ts` 7/0
    registered, pre-fix caps absent at 27c09bf; neighbours 81/0 +
    39/0; full ra offline temp-HOME 4 chunks 5,610/2skip/8 (2
    pack-inventory env known, 1 brand drift regen solo 12/0, 5x 5s
    load timeouts, 4 solo-recovered, sessions-pagination timeout
    persists solo x2 unrelated) -> effective 5,615/2skip/2env+
    1timeout NOT clean green; anubis 490/5skip/0. Capture
    `docs/assets/w1m-bench-evidence-readdir-refusal.txt`. Non-UI,
    no screenshot. Residual next: packs/workflows/session-web
    own-store readdir sites, then benchmark/external + bench/run
    summary scans.
  - [x] **W1-m residual: readdirSync refusal semantics
    (packs/workflows own-store cluster)** **DONE 2026-12-20 (loop
    iteration):** loadPacks/loadWorkflows/listWorkflowRuns
    materialised whole dirs (real 5/7/16) before filtering; a
    capped subset would present partial packs/workflows/run
    history as complete, and workflow loading imports (executes)
    every module found. Streaming PROVISIONAL cap 4,096 scanned
    each: packs/workflows truncated = named failure entry (subset
    never silent, no further modules imported), runs truncated =
    named WorkflowRunsError refusal (Board drops section whole,
    daemon workflow-runs/compare 500 named). Zero readdirSync
    left in the three files; normal/empty/missing identical.
    Proof: `ra/tests/packs-workflows-readdir-refusal.test.ts`
    4/0 registered, caps absent pre-fix at 682253b; neighbours
    packs+workflows 52/0; full ra offline temp-HOME 4 chunks
    5,566/2skip/3 (brand drift regen solo 12/0, 2 pack-inventory
    env known) -> effective 5,567/2skip/2env NOT clean green;
    anubis 490/5skip/0. Capture
    `docs/assets/w1m-packs-workflows-readdir-refusal.txt`.
    Non-UI, no screenshot. Residual next: session/web own-store
    readdir sites (real sessions ~11,000 — cap must exceed or
    stream), then benchmark/external + bench/run summary scans.
  - [x] **W1-m residual: readdirSync refusal semantics
    (session/web own-store cluster)** **DONE 2026-12-20 (loop
    iteration):** session store (real ~11,000) + Board teams/bench/
    legion/trends stores (real 4/109/1/104) materialised whole dirs
    before filtering. Streaming PROVISIONAL caps: sessions 100,000
    scanned — list/summaries refuse by name
    (SessionStoreTooLargeError; subset never presents as whole
    store, persistent index never pruned by a partial scan),
    find/delete stop at match, truncated-no-match refuses instead
    of false not-found, NaN cap fails closed; Board stores 4,096,
    truncated drops section whole (trends/rows never partial
    evidence). Zero readdirSync left in session.ts/web.ts;
    normal/empty/missing identical. Proof:
    `ra/tests/session-web-readdir-refusal.test.ts` 4/0 registered,
    caps absent pre-fix at 543643f; neighbours 74/0 (5 files);
    full ra offline temp-HOME 4 chunks
    5,086 pass / 6 fail (2 pack-inventory temp-HOME env, solo
    real-HOME 7/0; 2 load 5s timeouts, solo green; 1 brand drift,
    regen solo 12/0; 1 session-list pin updated for new signature,
    solo green) -> effective 5,092/0 NOT clean green; anubis
    481/2skip/0. Capture
    `docs/assets/w1m-session-web-readdir-refusal.txt`. Non-UI, no
    screenshot. Residual next: benchmark/external + bench/run
    summary scans, then remaining own-store sites (teams/board,
    swarm, skills discovery, meta-watch, legion drafts/tool-workers,
    packs/init, bench/harvest+hybrid, plugins/stores, anubis themes).
  - [x] **W1-m residual: readdirSync refusal semantics
    (benchmark/external + bench/run summary cluster)** **DONE
    2026-12-20 (loop iteration):** polyglot practice/exercise/
    scratch dirs + benchmarks/runs (real 104) materialised whole
    before filtering. Streaming PROVISIONAL cap 4,096 each:
    practice truncated = PolyglotDirTooLargeError (partial suite
    never complete), makeScratch collects test files before
    creating scratch (truncated refuses, nothing seeded),
    polyglotCheck truncated exercise/scratch = named harness
    failure (never false no-test / partial-copy verdict),
    buildLivePlan runs truncated = BenchRunsDirTooLargeError
    (stale "latest" summary never labelled recorded), recorded
    worktree clear batched bounded. Zero readdirSync left in
    benchmark/external/tasks.ts, verify.ts, bench/run.ts;
    normal/empty identical, NaN cap fails closed. Proof:
    `ra/tests/bench-external-run-readdir-refusal.test.ts` 5/0
    registered, caps absent pre-fix at 618548e; neighbours 47/0
    (bench-external, read-bounds, bench-coder, hook-pack-copy);
    full ra offline temp-HOME 4 chunks 5,093 pass / 4 fail (2
    pack-inventory temp-HOME env, solo real-HOME 7/0; 1 tmp-leak
    5s load timeout, solo 5/0; 1 brand drift, regen solo 17/0)
    -> effective 5,097/0 NOT clean green; anubis 481/2skip/0.
    Capture `docs/assets/w1m-bench-external-run-readdir-refusal.txt`.
    Non-UI, no screenshot. Residual next: remaining own-store
    sites (teams/board, swarm, skills discovery, meta-watch,
    legion drafts/tool-workers, packs/init, bench/harvest+hybrid,
    plugins/stores, anubis themes).
  - [x] **W1-m residual: readdirSync refusal semantics
    (teams/board + swarm own-store cluster)** **DONE 2026-12-20
    (loop iteration):** ~/.ra/teams (real 4) + swarm store
    materialised whole dirs before filtering. Streaming
    PROVISIONAL cap 4,096 each: truncated =
    TeamBoardsDirTooLargeError / SwarmDirTooLargeError (partial
    list never presented as whole store; Board readSwarms catches
    and drops the section whole), normal/empty/missing identical,
    NaN cap fails closed. Zero readdirSync left in
    teams/board.ts, swarm.ts. Proof:
    `ra/tests/teams-swarm-readdir-refusal.test.ts` 4/0 registered,
    caps absent pre-fix at 2b07a74; neighbours 39/0 (4 files);
    full ra offline temp-HOME 4 chunks 5,620 pass / 2 skip / 6
    fail (3 load 5s timeouts, 1 solo green + 2 unproven; 2
    pack-inventory temp-HOME env, solo real-HOME 7/0; 1 brand
    drift, regen solo 16/0) -> effective 5,624/2skip + 2 unproven
    NOT clean green; anubis 490/5skip/0. Capture
    `docs/assets/w1m-teams-swarm-readdir-refusal.txt`. Non-UI, no
    screenshot. Residual next: remaining own-store sites (skills
    discovery, meta-watch, legion drafts/tool-workers, packs/init,
    bench/harvest+hybrid, plugins/stores, anubis themes).
  - [x] **W1-m residual: readdirSync refusal/bounds semantics
    (legion drafts + tool-workers cluster)** **DONE 2026-12-20
    (loop iteration):** apply-profiles drafts dir materialised
    whole before filtering (partial subset would silently apply
    some drafts + pin wrong counts); grep/glob walk materialised
    every directory before its file cap. Drafts: streaming
    PROVISIONAL cap 4,096, truncated = DraftsDirTooLargeError,
    CLI exits 1 named with nothing written. Walk: streaming
    per-dir cap 4,096 + depth bound 64 PROVISIONAL (symlink
    cycles), truncated walk appends a partial-results note to
    grep/glob summaries, normal summaries unchanged, NaN caps
    fail closed. Zero readdirSync left in
    legion/apply-profiles-cli.ts, legion/tool-workers.ts. Proof:
    `ra/tests/legion-readdir-refusal.test.ts` 5/0 registered,
    cap exports absent pre-fix at bbe740a; neighbours 47/0
    (4 files); full ra offline temp-HOME 4 chunks 5,102 pass /
    4 fail (2 pack-inventory temp-HOME env, solo real-HOME 7/0;
    1 pagination 5s load timeout + 1 brand drift, solo after
    regen 36/0) -> effective 5,106/0; anubis offline list
    temp-HOME 481/2skip/0 (47 files). Capture
    `docs/assets/w1m-legion-readdir-refusal.txt`. Non-UI, no
    screenshot. Residual next: remaining own-store sites
    (skills discovery, meta-watch, packs/init,
    bench/harvest+hybrid, plugins/stores, anubis themes).
  - [x] **W1-m residual: readdirSync bounds semantics
    (skills discovery + meta-watch cluster)** **DONE 2026-12-20
    (loop iteration):** discoverSkills materialised every
    source dir whole before filtering; meta-watch daily
    materialised the snapshot dir before picking the latest
    baseline; loop-health materialised board/snapshot/proposal
    dirs before its downstream caps. Now streaming per-dir
    PROVISIONAL cap 4,096: skills truncation named in
    diagnostics (subset never presented as complete), daily
    refuses a partial baseline scan by name (no baseline),
    loop-health counts a truncated dir corrupt. Normal,
    exact-fit and missing dirs identical. Zero readdirSync
    left in skills.ts, meta-watch/daily.ts,
    meta-watch/loop-health.ts. Proof:
    `ra/tests/skills-meta-watch-readdir.test.ts` 4/0
    registered, cap exports absent pre-fix at 9d11404;
    neighbours 118/0 (6 files); full ra offline temp-HOME
    4 chunks 5,629 pass / 2 skip / 6 fail (1 brand drift +
    2 pack-inventory temp-HOME env, solo real-HOME after
    regen 19/0; 2 named 5s load timeouts + 1 chunk-01 fail
    unproven under contention) -> effective 5,632/2skip +
    3 unproven, NOT clean green; anubis full 490/5skip/0
    (49 files). Capture
    `docs/assets/w1m-skills-meta-watch-readdir.txt`.
    Non-UI, no screenshot. Residual next: remaining
    own-store sites (packs/init, bench/harvest+hybrid,
    plugins/stores, anubis themes).
  - [x] **W1-m residual: readdirSync bounds semantics
    (packs/init + plugins/stores + bench/harvest+hybrid +
    anubis themes — tail close)** **DONE 2026-12-20
    (loop iteration):** last own-store sites materialised
    whole dirs before filtering/caps. Now streaming per-dir
    PROVISIONAL cap 4,096: pack-init detection walks name
    truncation in layout notes (partial detection never
    presented as complete); store detection keeps its
    documented downstream caps, legacy .clinerules decided
    by stat not a whole-dir read; harvest prune bounded by
    remaining scanned budget, truncated dir refuses by
    name; hybrid worktree wipe + runs-dir summary scan
    refuse a truncated subset by name (partial wipe would
    overlay stale files, partial runs scan could present a
    stale run as latest; Board caller already catches to
    honest null); anubis themes truncation named in
    problems. Normal, exact-fit and missing dirs identical.
    Zero readdirSync left outside
    ra/src/server/bounded-dir.ts. Proof:
    `ra/tests/readdir-tail-bounds.test.ts` 5/0 registered,
    cap exports absent pre-fix at 6434b04; neighbours 81/0
    (8 files); full ra offline temp-HOME 4 chunks 5,635
    pass / 2 skip / 5 fail (2 pack-inventory temp-HOME env
    + 1 brand drift + 1 tmp-leak meta 5s timeout, solo
    real-HOME after regen 29/0 incl. new pins; 1 chunk-00
    5s timeout unnamed/unproven under contention) ->
    effective 5,639/2skip + 1 unproven, NOT clean green;
    anubis full 490/5skip/0 (49 files). Capture
    `docs/assets/w1m-readdir-tail-bounds.txt`. Non-UI, no
    screenshot. Residual next: readdir tail CLOSED; next
    W1-m audit candidates unverified (async readdir /
    opendir outside helper, glob walks) or next queued
    ROADMAP item.
  - [x] **W1-m residual: glob/grep walk bounds** **DONE
    2026-12-20 (loop iteration):** audit closed the named
    candidates — zero async readdir/opendir outside the
    bounded-dir helper; `Bun.Glob.scan()` was the unbounded
    traversal (non-matching entries never yield, so no counter
    could bound a huge cwd) and agent glob 100-match /
    grep-fallback 50-hit caps presented subsets as complete;
    legion walk file-cap + glob 200-slice likewise silent.
    Now a streaming bounded walk feeds `Bun.Glob.match`
    (PROVISIONAL caps: glob scanned 8,192, grep-fallback
    scanned 4,096, per-dir 4,096, depth 64); match/hit/walk
    truncation named in the result, exact fit silent,
    dot-entry/symlink semantics match Bun scan, absolute/`..`
    patterns refused by name. Legion file-cap + 200-slice
    truncation named with counts. Proof:
    `ra/tests/glob-walk-bounds.test.ts` 4/0 registered, cap
    exports absent pre-fix at 8b2e954; neighbours legion
    29/0, tools/agent-read/tool-catalog 38/0 (1 load timeout,
    rerun green); full ra offline temp-HOME 4 chunks 5,116
    pass / 3 fail (2 pack-inventory temp-HOME env solo
    real-HOME green, 1 brand drift regen + chunk rerun
    811/0) -> effective 5,119/0; anubis offline list
    temp-HOME 481/2skip/0 (47 files). Capture
    `docs/assets/w1m-glob-walk-bounds.txt`. Non-UI, no
    screenshot. Residual next: W1-m audit candidates
    exhausted for directory traversal; next queued ROADMAP
    item or fresh audit surface (e.g. rg-path grep hit
    honesty).
  - [x] **W1-m residual: rg-path grep honesty** **DONE
    2026-12-20 (loop iteration):** audit verdict MAJOR — the rg
    path never searched the tree: no path argument + runCommand's
    piped stdin made rg search the empty pipe, exit 1 trusted as
    "(no matches)", bounded fallback never ran; GREP (and the
    LSP-references grep fallback) silently found nothing whenever
    rg was installed (live proof: 60-hit tree -> "(no matches)"
    pre-fix, 60 hits with explicit "." path). Also none of the
    fallback's bounds: no 50-hit cap, runCommand 100k tail-slice
    dropped head hits silently, 10s timeout silently switched
    engines, empty pattern / absolute/`..` globs unrefused. Now
    explicit "." path (`./` stripped, fallback parity), shared
    50-hit cap + refusals, `CommandResult.stdoutTruncated/
    stderrTruncated` flags the tail-slice (grep drops the possible
    mid-path fragment, names dropped head), timeout returns
    partial hits named as partial (PROVISIONAL). Proof:
    `ra/tests/grep-rg-bounds.test.ts` 5/0 registered offline,
    pre-fix control fails (exports absent) + live pre-fix
    no-matches; neighbours glob-walk/agent-read/tool-catalog/
    tools-ra76/sandbox-credential-denial/diagnostics 59/0; full
    ra offline temp-HOME 4 chunks 5,121 pass / 3 fail (2
    pack-inventory temp-HOME env solo real-HOME 7/0, 1 brand
    drift regen solo 12/0) -> effective 5,124/0; anubis offline
    temp-HOME 481/2skip/0 (47 files). Capture
    `docs/assets/w1m-grep-rg-bounds.txt`. Non-UI, no screenshot.
    Residual next: mistral-5-nano profile / MCP-skills GA parity
    audit (2026-12-20 meta-watch queue) or next W1-m audit
    surface (other stdin-searching tools / silent tail-slice
    consumers).
  - [x] **W1-m residual: silent tail-slice consumers (BASH/BG/
    TEST/sandbox-exec)** **DONE 2026-12-20 (loop iteration):**
    audit verdict real — runCommand flags its 100k tail-slice
    (rg slice) but BASH, BASH_BG/poll, TEST and `ra sandbox exec`
    presented the tail as whole output; bg storage (64k), poll
    display (4k) and TEST last-15-lines summary sliced silently
    too, so dropped heads (early errors) were invisible to model
    and human. Now shared `commandTruncationNotes` in sandbox.ts
    names stdout/stderr truncation on all four surfaces; bg notes
    stored on the job (every poll names capture + storage caps),
    poll names shown-vs-stored chars, TEST names hidden lines
    and tail-only summary when capture truncated. Small outputs
    byte-clean (no notes). Proof:
    `ra/tests/command-truncation-honesty.test.ts` 7/0 registered
    offline (helper table, BASH huge stdout/stderr, bg+poll
    triple truncation + second poll, small-output cleanliness,
    TEST noisy/short, sandbox-exec text+data flags); negative
    control pre-fix 0 pass (helper absent); neighbours
    grep-rg/front-door/glob-walk 33/0; full ra offline temp-HOME
    4 chunks 5,653 pass / 3 fail / 2 skip (2 pack-inventory
    temp-HOME env + 1 brand drift; solo real-HOME brand+pack
    19/0 after regen) -> effective 5,656/0; anubis full dir
    temp-HOME 490/5skip/0 (49 files). Capture
    `docs/assets/w1m-command-truncation-honesty.txt`. Non-UI, no
    screenshot. Residual next: diagnostics.ts tail-slice parsing
    (early diagnostics dropped unnamed) / mistral-5-nano profile
    / MCP-skills GA parity audit (2026-12-20 meta-watch queue).
  - [x] **W1-m residual: diagnostics.ts tail-slice parsing**
    **DONE 2026-12-20 (loop iteration, 295f202):** audit verdict
    real, worse than queued — `diagnoseFile` ignored runCommand's
    truncation flags (early diagnostics dropped unnamed, tail
    presented as complete), parsed `stderr || stdout` (stderr noise
    hid stdout errors), ignored `timedOut`, dumped up to 100k chars
    as one fallback message, and parse/format were unbounded
    (reproduced: 5,000 diagnostics -> 142,782 formatted chars; one
    90,005-char message). Now `diagnosticsFromCommandResult` parses
    both streams (duplicates collapse), honesty notes first naming
    truncated stream / timeout-incomplete, fallback is a bounded
    named tail excerpt; `capDiagnostics` (PROVISIONAL 100 + named
    omission marker, 500-char messages) bounds parse, format, and
    LSP pull diagnostics. Small/clean results byte-clean. Proof:
    `ra/tests/diagnostics-truncation-honesty.test.ts` 8/0 registered
    offline (negative control pre-fix 0 pass, exports absent);
    neighbours diagnostics+selfheal+front-door+tool-output 57/0;
    full ra offline temp-HOME 4 chunks 5,661 pass / 3 fail / 2 skip
    (2 pack-inventory temp-HOME env + 1 brand drift; solo real-HOME
    brand+pack 19/0 after regen) -> effective 5,664/0 (prior 5,656
    + 8 new); anubis full dir temp-HOME 490/5skip/0 (49 files).
    Capture `docs/assets/w1m-diagnostics-truncation-honesty.txt`.
    Non-UI, no screenshot. Residual next: mistral-5-nano profile /
    MCP-skills GA parity audit (2026-12-20 meta-watch queue) or
    next W1-m audit surface.
  - [x] **W1-m residual: meta-watch daily/loop-health read
    bounds** **DONE 2026-12-20 (loop iteration):** audit verdict
    real — daily.ts read sources config, previous snapshot, and
    fetched rows file unbounded (huge file OOMs the daily run,
    fifo blocks it); loop-health stat cap fifo-unsafe (size 0
    passes, read blocks Board build). Now stat-first caps
    PROVISIONAL via shared helper: config 1 MiB (shipped 250 B,
    refused by name), snapshot/rows 8 MiB (real ~3 KiB; oversize
    baseline = named no-baseline, rows = named empty, files
    untouched), loop-health 2 MiB unchanged, fifo-safe.
    Proof: `ra/tests/meta-watch-read-bounds.test.ts` 5/0
    registered offline, pre-fix control fails (cap exports
    absent); scoped neighbours 25/0 (3 files). Full ra offline
    temp-HOME 4 chunks 5,563 pass / 2 skip / 4 fail — 2
    pack-inventory temp-HOME env (known) + brand drift (regen
    --write, solo green) + 1 daemon SSE-cap contention (solo
    rerun green with new file 22/0) -> effective 5,565/2skip/2
    env fail; anubis 490 pass / 5 skip / 0 fail across 49 files.
    Capture `docs/assets/w1m-meta-watch-read-bounds.txt`.
    Non-UI, no Board screenshot. Residual: compaction, tui,
    bench/harvest, escalation, sandbox pointers, cli.ts ad-hoc
    reads — next audit candidates (unverified).
  - [x] **W1-m residual: skills read bounds** **DONE
    2026-12-20 (loop iteration):** audit verdict real for
    discovery/provenance/usage/remove; import/export support
    walks already stat-capped + fifo-safe (audited, unchanged).
    discoverSkills/getSkill/checkSkillsStrict read SKILL.md
    unbounded, provenance read manifest + hash-read listed files
    unbounded, usage counts read whole JSONL, remove inventory
    read files before its cap check. Now stat-first caps
    PROVISIONAL: SKILL.md 1 MiB (import 256 KiB, injection 8k;
    oversize refused by name, still claims its name), manifest
    1 MiB absent-if-oversize, hash-verify 8 MiB with size-mismatch
    decided by stat alone, usage tail-read 16 MiB with
    truncated:true reported, remove stat-before-read, export
    SKILL.md bounded. Proof: `ra/tests/skills-read-bounds.test.ts`
    4/0 registered offline, pre-fix cap exports absent; scoped
    neighbours 226/0 (9 files). Full ra offline 5,017 pass / 6
    fail (5 contention 5s timeouts under fleet load ~4-6 on 1.5
    CPU + brand inventory stale, regenerated; settled rerun of
    failing files 72/2 still timing out, brand+new 16/0) — NOT a
    clean full green. Anubis not re-run (no anubis files touched;
    481/2skip/0 at e5f94c6). Capture
    `docs/assets/w1m-skills-bounds.txt`. Non-UI, no Board
    screenshot. Residual: meta-watch daily/loop-health,
    compaction, experience-store, tui, bench/harvest,
    provider-health, steer, usage-lanes, escalation, sandbox
    pointers, cli.ts ad-hoc reads — next audit candidates
    (unverified).
  - [x] **W1-m residual: experience/steer/lane read bounds**
    **DONE 2026-12-20 (loop iteration):** audit verdict real —
    experience-store append-only JSONL read whole on retrieval,
    steer mailbox whole between agent turns, usage-lanes ledger
    whole on routing path (oversize fell into corrupt-rename +
    fresh, destroying accounting); provider-health already
    tail-capped 1 MiB but fifo-unsafe (fixed via shared helper,
    cap unchanged). Now stat-first caps PROVISIONAL: experience
    tail 32 MiB (loadTruncated named, file untouched; 16 MiB
    broke the 50k-record ~21 MB scale pin, raised), steer tail
    1 MiB (oldest dropped, named), lane ledger 1 MiB (refused
    by name, never renamed/overwritten, in-memory pacing).
    Proof: `ra/tests/experience-steer-lane-read-bounds.test.ts`
    5/0 registered offline, pre-fix control fails (cap exports
    absent); scoped neighbours 104/0 (7 files). Full ra offline
    temp-HOME 5,023 pass / 5 fail — 2 pack-inventory temp-HOME
    env + brand drift (regen) + experience scale (cap raise
    above) + 1 CLI-spawn 5s contention timeout; settled rerun
    brand+new+stress 36/0 — NOT a clean full green. Anubis not
    re-run (no anubis files touched). Capture
    `docs/assets/w1m-experience-steer-lane-bounds.txt`. Non-UI,
    no Board screenshot. Residual: meta-watch daily/loop-health,
    compaction, tui, bench/harvest, escalation, sandbox
    pointers, cli.ts ad-hoc reads — next audit candidates
    (unverified).
  - [x] **W1-m residual: subprocess stdout/stderr unbounded-reads
    audit** **DONE 2026-12-21 (loop iteration 0716Z):** full sweep of
    spawn consumers (57 sites, 23 files, ra+anubis) — NO unbounded
    site remains. Async Bun.spawn piped output goes through
    `readProcOutputCapped` (proc-output.ts, 4 MiB head+tail) at every
    consumer; sync spawnSync/execFileSync/execSync all carry explicit
    maxBuffer (64 KiB–16 MiB; deliberate large caps: secret-scan git
    history 512 MiB, bench harvest tar 256 MiB) or stdio inherit/ignore
    (editors, sandbox probes, anubis launcher); node-spawn accumulators
    bounded (external verify kill-at-100k, sandbox runCommand tail cap,
    code-mode stderr 8 KiB); LSP stdout via capped LspMessageParser,
    stderr drained-discarded. No code change needed; audit is the proof.
    Same iteration: 0646 chunked-run fails closed solo (temp-HOME, one
    file at a time) — 9x 5s timeouts were bun default below N-spawn/scan
    cost, explicit 60s on the 9 named tests; headless-flags --session
    continuity was REAL (fixture inherited real HOME, --continue passed
    only against a pre-existing real session and mutated it) — fixture
    HOME pinned to temp dir, empty-store exit-2 contract pinned, session
    seeded in temp store. Solo green: cli-fuzz-w2 15/0, tmp-leak 5/0,
    module-prose-feverbug 9/0, sessions-pagination 24/0, session-index
    16/0, tools-ra76 16/0, headless-flags 10/0, security-secret-scan
    14/0, offline-list-drift 3/0. Commit 4d4f1c3 pushed.
  - [ ] **W1-m residual: CONFIG_FILE_MAX_BYTES owner call** —
    `anubis/src/config.ts:15` is `16 * 10216 * 1024` (~167 MiB), almost
    certainly a 1024 typo for 16 MiB, but shrinking a config cap is a
    behaviour change (a >16 MiB config that loads today would refuse),
    so crews pin/document/queue only. Director: confirm 16 MiB or keep.
  - [x] **W1-m residual: legion grep worker regex time budget**
    (**DONE 2026-12-21 loop iteration**): the grep tool worker
    tested a model-supplied `RegExp` in-process per line over up to
    4,000 files with no deadline. JSC's ~1 s regex watchdog caps
    one line (and silently returns false — a watchdog-aborted match
    reads as no-match), but N hostile lines multiply it: proven
    live on fd24d19, 20 lines of 60×`a`+`b` vs `(a+)+$` hung the
    worker past 8 s (rc=124). Fix: `GREP_WORKER_BUDGET_MS` 10 s
    PROVISIONAL (aligned with main grep rg timeout) checked between
    lines/files, expiry keeps hits and names results partial (never
    bare no-match); pattern cap 4,096 chars PROVISIONAL;
    invalid-regex named refusal (was raw SyntaxError); hostile
    budget values fall back to default. Main grep tool already safe
    (rg subprocess + literal fallback); sibling single-shot sites
    (workflow gate, output-schema, arg patterns, anubis ping) are
    operator/config patterns bounded by the watchdog — audit note
    in proof artifact, no change. Proof:
    `ra/tests/legion-grep-budget.test.ts` 7/0 registered offline
    (negative control pre-fix export-absent + live hang repro),
    neighbours legion/read-bounds/readdir 45/0, brand-inventory
    regen 12/0, full ra offline temp-HOME 5,230 pass / 4 fail
    (384 files) — pack-inventory temp-HOME ×2 known env +
    offline-list-drift + P12.5 prose 5 s contention timeout, both
    solo green (3/0, 8/0) -> effective 5,232/2-known-env; anubis
    untouched, not run this iteration (clock). No UI surface, no
    screenshots; measured proof
    `docs/assets/w1m-legion-grep-budget-hostile.txt`. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (above); remaining
    unbounded-surface audit.
  - [x] **W1-m residual: background-job registry retention**
    (**DONE 2026-12-21 loop iteration**): `BG_MAX_JOBS` capped only
    running jobs; finished jobs (64k output chars + full command
    each) retained forever and the unknown-id poll listed every id
    into model context — proven live on 02687fe, 4 batches of 16
    jobs with 60k output retained 64 jobs / 3,840,000 output chars
    (~1 MB per batch, unbounded over a long session). Fix:
    `BG_MAX_DONE_JOBS` 16 PROVISIONAL newest-finished retention
    (notice-delivered evicted before unpolled finishes),
    `BG_COMMAND_CAP` 2,000 PROVISIONAL stored/displayed command
    (full command still executes), unknown-id known-list bounded
    with eviction named. Proof: `ra/tests/bg-jobs-retention.test.ts`
    4/0 registered offline (negative control pre-fix 0 pass/1 fail
    import-absent + live repro), neighbours front-door-misc +
    command-truncation-honesty + offline-list-drift 27/0,
    brand-inventory regen 12/0, full ra offline temp-HOME hit the
    crew's 540 s timeout under multi-crew contention at
    5,708 pass / 2 skip / 2 fail in-log (pack-inventory temp-HOME
    known env, solo real-HOME 7/0) with the unreached tail closed
    solo temp-HOME: legion-grep-budget 7/0 + final 9 files 48/0 —
    no other red; anubis untouched, not run (clock). No UI surface,
    no screenshots; measured proof
    `docs/assets/w1m-bg-jobs-retention-hostile.txt`. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (above); remaining
    unbounded-surface audit (hook redactValue deep/cyclic payload
    noted: native payloads typed shallow, imported-hook input
    shallow strings — contract-level, unverified as reachable).
  - [x] **W1-m residual: hook redactValue deep/cyclic payload**
    (**DONE 2026-12-21 loop iteration**): contract-level as noted
    (callers pass shallow strings), but both never-throws entry
    points broke on hostile input — proven live on ca33363:
    imported-hook cyclic/deep input threw RangeError out of
    `runHookCommand`, 2M-node payload sync-blocked 13.3 s starving
    the hook timeout timer, native cyclic stalled the full timeout
    behind a misleading "timed out". Fix: one shared bounded
    `redactHookValue` (`ra/src/redact-value.ts`, both copies
    deleted); caps PROVISIONAL depth 32 / nodes 10,000 / string
    65,536 / total 262,144 chars / key 1,024; cycles, truncation,
    unreadable getters all named markers; overlong strings dropped
    whole (no partial secret fragment). Proof:
    `ra/tests/hook-redact-bounds.test.ts` 12/0 registered offline
    (negative control pre-fix 0/1 import-absent + live repro),
    neighbours hooks/plugin-runtime/hooks-shadow/hook-matrix +
    new 126/0, full ra offline temp-HOME 5,246 pass / 4 fail
    (386 files) — pack-inventory temp-HOME ×2 known env, tmp-leak
    (new test's mkdtemp cleanup, fixed) + brand-inventory
    (regen after commit so new files count as tracked), all four
    solo green 36/0 -> effective 5,248/2-known-env; measured proof
    `docs/assets/w1m-hook-redact-bounds-hostile.txt`. No UI
    surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (above); remaining
    unbounded-surface audit (`plugins/host.ts`
    redact(JSON.stringify(args)) cyclic-args throw + hook payload
    key-name redaction noted).
  - [x] **W1-m residual: plugin-host cyclic-args throw + hook
    key-name redaction** (**DONE 2026-12-21 loop iteration**):
    contract-level (no production `tool.execute.before` emitter on
    PluginHost today), proven live on a2650be: cyclic/BigInt bash
    args threw TypeError out of `PluginHost.emit` (no try/catch),
    5 MB arg stringified+scanned unbounded (110 ms, 5,000,039 chars
    retained), and `redactHookValue` leaked a secret used as a key
    name into hook payloads (values only were redacted). Fix: host
    routes args through new `redactHookValueCounted` — clean args
    keep identity, secret-bearing get the redacted copy, unscannable
    (truncated/circular/unreadable markers) fail closed PROVISIONAL
    with the bounded copy; walker redacts key names (overlong/
    over-budget keys dropped whole, keys count toward total budget,
    `__proto__` own-property). Caps unchanged PROVISIONAL. Proof:
    `ra/tests/plugin-host-redact-bounds.test.ts` 13/0 registered
    offline (negative control pre-fix 0/1 import-absent + live
    repro), neighbours hook-redact-bounds 12/0,
    plugins/plugin-runtime/hooks-shadow/offline-list-drift 47/0,
    brand-inventory regen post-commit, full ra offline temp-HOME
    hit the 540 s timeout under multi-crew contention at
    3,099 pass / 2 skip / 2 fail in-log (175 files reached;
    pack-inventory temp-HOME known env x2, one test 148.8 s
    contention-inflated) with the unreached tail closed solo
    temp-HOME 3,195 pass / 2 skip / 1 fail (260 files; sole red a
    5 s secret-scan contention timeout, solo green 14/0) — every
    offline file covered, no other red; measured proof
    `docs/assets/w1m-plugin-host-redact-hostile.txt`.
    No UI surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (above, director-gated,
    unchanged); remaining unbounded-surface audit (`PluginHost.emit`
    per-hook throw escape, `Object.keys` materialization before
    node budget, legion/cache + mcp-tasks JSON.stringify(args)
    contract sites).
  - [x] **W1-m residual: PluginHost.emit per-hook throw escape**
    (**DONE 2026-12-21 loop iteration**): proven live on c999ac8 —
    emit() awaited hooks with no try/catch while load() registers
    plugin hooks before the built-in vibeguard, so a throwing plugin
    hook skipped vibeguard redaction, crashed the awaited
    appendPrompt path, surfaced as unhandledRejection on void
    agent.turn.* emits, and propagated any secret in its error raw;
    the old plugins.test.ts isolation test asserted none of it.
    Fix PROVISIONAL: per-hook isolation — failed hook named on
    stderr with bounded redacted error (non-Error named by type,
    >65,536-char messages dropped whole, unreadable getters named),
    later hooks run, pre-throw mutations retained, hook list
    snapshotted. Proof:
    `ra/tests/plugin-host-emit-isolation.test.ts` 10/0 registered
    offline (negative control fix-stashed 0/10), vacuous pin fixed,
    scoped neighbours 64/0, full ra offline temp-HOME 5,270 pass /
    3 fail (388 files, 462 s) — pack-inventory temp-HOME known env
    x2 + brand-inventory drift from the new files (regen
    post-commit, solo-verified); measured proof
    `docs/assets/w1m-plugin-host-emit-isolation-hostile.txt`.
    No UI surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (above, director-gated,
    unchanged); `Object.keys` materialization before redact node
    budget, legion/cache key `JSON.stringify(args)` cyclic/BigInt
    throw + huge-arg key retention, mcp-tasks `startMcpTask`
    `JSON.stringify(args)` raw TypeError + stringify-before-cap.
  - [x] **W1-m residual: mcp-tasks startMcpTask args bounds**
    (**DONE 2026-12-21 loop iteration**): proven live on d4cf501 —
    `Buffer.byteLength(JSON.stringify(args))` materialised the whole
    payload before the 64 KiB cap (50 MB string serialised first) and
    cyclic/BigInt/throwing-getter/toJSON args escaped as raw
    TypeError/Error with secret-bearing messages, breaking the
    refused-by-name contract. Fix PROVISIONAL: bounded iterative
    pre-flight walker counting exact JSON bytes (escapes/unicode/lone
    surrogates, droppables, holes, DAG refs legal), aborting at the
    cap (huge strings refused by length), non-serialisable args
    refused by name without echoing errors, depth cap 256; stateful
    toJSON measure/send divergence noted, transport bounds backstop.
    Proof: `ra/tests/mcp-tasks-args-bounds.test.ts` 8/0 registered
    offline (negative control fix-stashed 4/4 fail on the defect
    pins), scoped mcp-tasks neighbours 15/0 across both files, full
    ra offline temp-HOME 5,278 pass / 3 fail (389 files, 406 s) —
    pack-inventory temp-HOME known env x2 + brand-inventory drift
    from the new files (regen post-commit, solo-verified), anubis
    offline 503 pass / 2 skip / 0 fail;
    measured proof `docs/assets/w1m-mcp-tasks-args-bounds-hostile.txt`.
    No UI surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated, unchanged);
    `Object.keys` materialization before redact/args node budget,
    legion/cache key `JSON.stringify(args)` cyclic/BigInt throw +
    huge-arg key retention.
  - [x] **W1-m residual: legion/cache key bounds + retention**
    (**DONE 2026-12-21 loop iteration**): proven live on 772184a —
    cyclic/BigInt/throwing-getter/toJSON args threw raw out of
    `ToolCache.get` (getter message could carry a secret; tool never
    ran), 5 MB arg retained a 5,000,014-char key, 5,000 sets retained
    5,001 entries, NaN collided with null, `{a:undefined}` with `{}`
    (wrong-result hits). Fix PROVISIONAL: key is `v2:<sha256>` over a
    canonical budgeted walker (sorted keys, type tags, DAG legal,
    cycles/non-plain/non-JSON/over-budget = plain miss, never throws,
    no error echo; caps chars 1 MiB / nodes 10,000 / depth 64 / deps
    1,024); LRU retention 256 entries, oversized summary/artifacts not
    stored, copies handed out; dep invalidation unchanged. Proof:
    `ra/tests/legion-cache-bounds.test.ts` 5/0 registered offline
    (negative control fix-stashed 0/1), neighbours legion combined
    27/0; full ra/anubis NOT run this iteration (hard clock, stated
    honestly — previous iteration full ra 5,278/3-known, anubis
    503/2skip/0 on parent tree); measured proof
    `docs/assets/w1m-legion-cache-bounds-hostile.txt`. No UI surface,
    no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated, unchanged);
    `lead.ts` `summarize(JSON.stringify(tool.args))` hook sites
    cyclic throw, `Object.keys` materialization before
    redact-value/mcp-tasks node budget.
  - [x] **W1-m residual: lead hook args summary bounds**
    (**DONE 2026-12-21 loop iteration**): proven live on 432de78 —
    `summarize(JSON.stringify(tool.args))` at both lead.ts hook
    sites materialised the whole payload before the 200-char cap
    (50 MB arg -> 50,000,011 chars) and threw raw on cyclic/BigInt/
    deep-100k args; throwing getter/toJSON escaped with their
    message, which runTask's catch echoed as the task summary
    (PreToolUse throw = tool never ran). Fix PROVISIONAL:
    `summarizeToolArgs` bounded walker in hooks/runtime.ts — exact
    JSON shape for ordinary small args, stops at cap (getter-count
    pinned), never calls toJSON, cycles/deep/unreadable named only,
    no error echo, depth 32 / string 256 caps; `summarize()` itself
    now a bounded scan with identical output. Proof:
    `ra/tests/lead-hook-args-summary-bounds.test.ts` 5/0 registered
    offline (negative control fix-stashed 0/1), neighbours hook+
    legion 222 pass / 1 contention timeout (file solo 12/0); full
    ra/anubis NOT run this iteration (hard clock, stated honestly —
    previous full ra 5,278/3-known, anubis 503/2skip/0); measured
    proof `docs/assets/w1m-lead-hook-args-hostile.txt`. No UI
    surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated, unchanged);
    `Object.keys` materialization before redact-value/mcp-tasks
    node budget.
  - [x] **W1-m residual: Object.keys materialisation before
    redact/mcp-tasks budget** (**DONE 2026-12-21 loop iteration**):
    proven live on db360a4 — `Object.keys` fired the Proxy
    descriptor trap 200,000x in redactHookValue before the
    10,000-node budget could break (gets capped at 10,000);
    mcp-tasks droppable/inherited keys add no JSON bytes, so byte
    accounting never aborted a millions-key scan. Fix PROVISIONAL
    mirroring legion/cache + lead precedent: for-in enumeration,
    own-enumerable only, scanned counter (own+inherited) capped —
    redact at HOOK_PAYLOAD_MAX_NODES with named truncation,
    mcp-tasks at MCP_TASK_ARGS_MAX_KEYS_SCANNED 65,536 refusing
    droppable bulk by name, pool untouched; enumeration throw
    named unreadable, getter order now JSON.stringify order.
    Post-fix descriptor calls 20,001 (2x node budget). Proof:
    `ra/tests/keys-materialization-bounds.test.ts` 8/0 registered
    offline (negative control fix-stashed 0/1), neighbours 58/0
    across 7 files; full ra offline temp-HOME 5,296 pass / 3 fail (392 files, 424 s) — pack-inventory temp-HOME known env x2 + brand-inventory drift from new files (regen post-commit, solo-verified); measured proof
    `docs/assets/w1m-keys-materialization-hostile.txt`. No UI
    surface, no screenshots; anubis untouched. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated, unchanged);
    `parseMcpTaskResult` stringify-before-1MiB-cap +
    entries-slice-after-materialise, mcp/mcp-skills entries-slice
    sites on bounded-file inputs (audit).
  - [x] **W1-m residual: parseMcpTaskResult stringify-before-cap**
    (**DONE 2026-12-21 daily evolution**): result payload was
    JSON.stringify-materialised whole before the 1 MiB cap could
    refuse, scrub Object.entries().slice(512) materialised every
    entry, array .map walked past the 10k node budget, and a
    stateful getter throwing on scrub re-read escaped raw. Fix:
    args byte-walker generalised to measureJsonBytes (exact JSON
    bytes, aborts past cap, never serialises; args messages
    unchanged), result measured at 1 MiB with scanned-key cap
    MCP_TASK_RESULT_MAX_KEYS_SCANNED 1,048,576 PROVISIONAL (~6x
    minimal entries fitting the cap, so under-cap results never
    refuse on key count; droppable bulk refuses by name), scrub
    for-in own-enumerable kept<=512/scanned-capped, array walk
    stops at node budget with one truncation marker, scrub
    re-read throw refuses by name. Depth byte-bounded (scrub
    still truncates >8; 5,000-deep result accepted-truncated as
    before). Proof: `ra/tests/mcp-task-result-bounds.test.ts`
    8/0 registered offline (negative control src-stashed 0/1
    export-absent), neighbours mcp-tasks+args-bounds 23/0
    combined, mcp/mcp-skills/keys-materialization/offline-drift
    46/0; baseline full ra 5,273 pass / 5 fail (389 files,
    overlapped edits+contention: 3 timeouts, brand drift since
    regen, SSE-cap settled green), final full ra 5,284 pass /
    2 fail (390 files, 579 s) — session-persistence 5 s
    contention timeout + brand drift from the daily capture,
    both settled green (18/0) -> effective 5,286/0; anubis
    512 pass / 5 skip / 0 fail (51 files). Capture
    `docs/assets/ra-board-daily-2026-12-21.png` (Board Starter,
    temp HOME, logic-only day). Residual next: CONFIG_FILE_MAX_BYTES owner call
    (director-gated); mcp/mcp-skills entries-slice sites on
    bounded-file inputs (audit).
  - [x] **W1-m residual: mcp/mcp-skills entries-slice + frontmatter
    retention + scrub depth bypass** (**DONE 2026-12-21 loop iteration**): proven
    live on 65c0793 — scrubMcpValue returns depth>6 subtrees RAW
    (secret shapes unscrubbed into persisted tool cache), cyclic/
    BigInt/throwing-getter schema throws raw out of sanitizeMcpTools
    (JSON.stringify length check), Object.entries().slice(128) and
    negotiatedOf keys().filter().slice(64) fire 200,000 Proxy
    descriptor traps before caps; GA frontmatter retained whole
    (100,001 keys) and frontmatterMismatches joins 100,000 names
    (788,888 chars) into the refusal; approvals/tool-cache
    entries().slice materialise bounded-file entries whole. Fix at
    funnels with PROVISIONAL caps (scrub nodes 16,384 / keys-scanned
    4,096, negotiated scanned 4,096, frontmatter fields 128 /
    scanned 4,096 / value 8,192; depth>6 named "[truncated]",
    oversize frontmatter refuses by name fail-closed, mismatch
    names capped 32 + counted remainder, sanitize/negotiated never
    throw or echo). Post-fix traps 257/128, secret absent.
    Proof: `ra/tests/mcp-entries-slice-bounds.test.ts` 8/0
    registered offline (negative control src-stashed 1/7),
    neighbours 48/0; full ra offline temp-HOME 5,815 pass /
    2 skip / 3 fail (443 files, 465 s) — pack-inventory temp-HOME
    known env x2 + brand drift from new files, both settled green
    solo real-HOME after regen (19/0) -> effective 5,818/0;
    anubis 512 pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-mcp-entries-slice-hostile.txt`. No UI surface,
    no screenshots. Residual next: CONFIG_FILE_MAX_BYTES owner
    call (director-gated); writeApprovals/writeMcpToolCache
    Object.keys on internally-bounded records (audit); next W1-m
    audit surface.
  - [x] **W1-m residual: last raw readFileSync sites** (**DONE
    2026-12-21 loop iteration**): the final six stat-cap-then-read-whole
    sites (skills-import x2, skills-export, skills-remove inventory,
    write-guard fingerprint, tribunal untracked) loaded lying-size /
    grown files whole past their caps before refusing. Proven live on
    f93e438: tribunal retained untracked symlink -> /proc/kallsyms as
    10,148,337 chars / 228,708 lines past its 200,000 cap; write-guard
    read 10.1 MB past its 8 MiB cap before the oversize marker. Fix:
    all six on fd-capped readFileBounded with existing caps/messages
    (remove capped at remaining byte budget; write-guard delete-race
    now absent-null instead of raw throw; import/export totals count
    actual bytes read). Zero raw `readFileSync(` call sites remain in
    ra/src + anubis/src, source-scan pinned. Proof:
    `ra/tests/bounded-read-last-sites.test.ts` 4/0 registered offline
    (negative control src-stashed 1/3), neighbours 107/0 (9 files),
    brand-inventory 12/0 after regen; full ra offline temp-HOME
    5,317 pass / 2 fail (395 files, 439 s) — both pack-inventory
    temp-HOME known env, settled 7/0 solo real-HOME -> effective
    5,319/0; anubis 512 pass / 5 skip / 0 fail (51 files);
    measured proof `docs/assets/w1m-bounded-read-last-sites-hostile.txt`.
    No UI surface, no screenshots. Residual next: CONFIG_FILE_MAX_BYTES
    owner call (director-gated); writeApprovals/writeMcpToolCache
    Object.keys on internally-bounded records (audit); next W1-m
    audit surface.
  - [x] **W1-m residual: writeApprovals/writeMcpToolCache
    Object.keys audit** (**DONE 2026-12-21 loop iteration**):
    audit verdict already bounded, no defect, no behaviour
    change — every caller feeds the writers only a reader-capped
    record plus at most one new entry (approvals read <=4,096
    of a <=4MiB file + 1 pin; tool-cache read <=64 + 1 entry;
    revoke/prune/load deletions only), so Object.keys on write
    sees at most 4,097 / 65 keys. Proven live on 96a4b57:
    6,000-entry approvals file reads 4,096, revoke writes 4,095
    (76 ms); 500-server cache file reads 64, save writes 64
    evicting oldest, prune gone 64. Pins
    `ra/tests/mcp-write-keys-bounds.test.ts` 5/0 registered
    offline (hostile counts, long-key near byte cap, prune cap,
    caller-set source scan forcing re-audit on a new caller);
    invariant comments at both writers; measured proof
    `docs/assets/w1m-mcp-write-keys-audit.txt`. Proof: scoped
    neighbours 38/0 (3 files); full ra offline temp-HOME 5,321
    pass / 3 fail (396 files, 448 s) — pack-inventory temp-HOME
    known env x2 + brand tracked-file recount, settled 19/0
    solo real-HOME after regen -> effective 5,324/0; anubis
    offline list 503 pass / 2 skip / 0 fail (49 files). No UI
    surface, no screenshots. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: subprocess output-overflow honesty**
    (**DONE 2026-12-21 loop iteration 1416Z**): spawn/exec sweep
    re-run confirms 0716 audit (capped/maxBuffer/inherit everywhere),
    but two node-spawn accumulators mislabelled/retained past cap.
    External verifier `runPython` set one `killed` flag for both
    timeout and 100k output-overflow — proven live on d328e64, a
    500k-char spew killed in 60 ms returned timedOut=true, taxonomy
    "timeout"; retention also appended until close, sliced only then.
    Fix: separate `outputOverflow`, hard retention cap during
    accumulation (`VERIFY_OUTPUT_CAP_CHARS`), new `output-limit`
    failure bucket naming the cap. `McpClient` never cleared its 1M
    buffer on overflow — later chunks kept appending past cap until
    SIGKILL; now cleared + stream ignored. Proof:
    `ra/tests/subprocess-output-overflow.test.ts` 7/0 registered
    offline (stdout/stderr spew, exactly-at-cap clean, loop still
    timeout, harness bucket, SIGTERM-ignoring MCP spewer buffer
    stays 0; negative control src-stashed 0/1 + live repro),
    neighbours 61/0, brand 12/0 after regen; full ra offline
    temp-HOME 5,831 pass / 2 skip / 3 fail (446 files) —
    pack-inventory temp-HOME known env x2 + brand drift from
    mid-run regen, settled 19/0 solo real-HOME -> effective
    5,834/0/2skip; anubis 503 pass / 2 skip / 0 fail (49 files);
    measured proof `docs/assets/w1m-subprocess-output-overflow.txt`.
    No UI surface, no screenshots. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: Codex config.toml parser recursion/retention
    bounds** (**DONE 2026-12-21 loop iteration 1516Z**): next surface
    `plugins/toml.ts`: caller caps file at 1 MiB but parser inside was
    unbounded — proven live on b5a0f26: nested arrays quadratic
    (n=1000 41 ms, 4000 551 ms, 16000 8,997 ms; 200k inside byte cap
    effectively never finishes), 50k [mcp_servers.*] sections retained,
    50k junk lines -> 50k warnings, 50k-deep dotted header -> 50k-deep
    table, 200k-item array retained. Fix caps PROVISIONAL, refusals
    always named, fail-closed (over-cap value = key skipped, over-cap
    section keys discarded to sink, never prior table):
    TOML_MAX_ARRAY_DEPTH=16, TOML_MAX_ARRAY_ITEMS=1024,
    TOML_MAX_SECTION_DEPTH=16, TOML_MAX_TABLES=4096,
    TOML_MAX_KEYS=8192, TOML_MAX_WARNINGS=100 + suppression summary.
    Proof: `ra/tests/toml-bounds.test.ts` 10/0 registered offline
    (200k nesting fast+labelled, at/past caps, floods, sink, real
    Codex shape untouched, empty/junk; negative control pre-fix
    timings above), neighbours parity-waveb/conformance/parser-corpus
    scoped 132/0 with new file; full ra offline temp-HOME 5,349 pass /
    2 fail (399 files) — pack-inventory temp-HOME known env x2,
    settled solo real-HOME 7/0 -> effective 5,351/0; anubis
    `bun test anubis/tests` 512 pass / 5 skip / 0 fail (51 files);
    measured proof `docs/assets/w1m-toml-bounds.txt`.
    No UI surface, no screenshots. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: .roomodes parser recursion/retention bounds**
    (**DONE 2026-12-21 loop iteration 1446Z**): stdin/SSE/fs.watch/
    timers/readdir-glob audit confirms already bounded (IDE RPC cap,
    capped SSE hub, no fs.watch, fixed intervals, bounded-dir).
    Next surface `plugins/roo-modes.ts`: caller caps file at 1 MiB
    but parser inside was unbounded — proven live on b523983:
    flow-list nesting quadratic (n=2000 139 ms, 8000 2,233 ms,
    20000 13,635 ms; 200k/400 KB never finished), dash nesting
    "- - -" n=50,000 threw RangeError out of parseRoomodes
    (fail-closed broken), JSON 100k bogus groups -> 100k warnings
    (each printed by store scanner), 20k modes retained. Fix caps
    PROVISIONAL, truncation always named: ROO_MAX_FLOW_DEPTH=16,
    ROO_MAX_FLOW_ITEMS=1024, ROO_MAX_BLOCK_DEPTH=64,
    ROO_MAX_MODES=512, ROO_MAX_GROUPS_PER_MODE=64,
    ROO_MAX_WARNINGS=100 + suppression summary. Proof:
    `ra/tests/roo-modes-bounds.test.ts` 10/0 registered offline
    (200k flow fast+labelled, at/past cap, real block tuple
    untouched, width, 50k dash, deep indent, JSON/YAML retention,
    empty/junk; negative control old-src RangeError + timings),
    neighbours parity-waveb/wavee/conformance scoped 99/0 with new
    file, brand 12/0 after regen; full ra offline temp-HOME
    5,841 pass / 2 skip / 3 fail (447 files) — pack-inventory
    temp-HOME known env x2 + brand drift from new files, settled
    solo real-HOME 7/0 + 12/0 -> effective 5,844/0/2skip; anubis
    `bun test anubis/tests` 512 pass / 5 skip / 0 fail (51 files);
    measured proof `docs/assets/w1m-roo-modes-bounds.txt`.
    No UI surface, no screenshots. Residual next:
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: foreign-session parser recursion/retention
    bounds** (**DONE 2026-12-21 loop iteration 1546Z**): next surface
    `server/foreign-session.ts`: CLI caps import at 32 MiB but parser
    inside was unbounded — proven live on 85ea520: 50k-deep
    tool_result nesting (1.75 MB) threw RangeError out of
    parseForeignSession, huge cwd/model retained verbatim (1M chars
    each), dropped-field names megabyte-sized, every message
    built+redacted before the 200 cap, block arrays joined whole
    before the 100k content cap. Fix caps PROVISIONAL, refusals
    always named: FOREIGN_MAX_BLOCK_DEPTH=16 (placeholder + named
    drop), FOREIGN_MAX_BLOCKS_PER_MESSAGE=1024, joinBounded at
    content cap, report names 128, sweep keys 1024, cwd 4096 /
    model 256 refused by name with fallback, tool names 128,
    message ring newest-200 with exact truncated count. Proof:
    `ra/tests/foreign-session-bounds.test.ts` 10/0 registered
    offline (50k nesting named, at-cap depth/cwd/model kept, floods,
    ring exact 4800/5000, junk null; negative control pre-fix
    RangeError probe + import fail), neighbours scoped 61/0
    (6 files), brand regen; anubis 512 pass / 5 skip / 0 fail
    (51 files); full ra offline chunk 1 timed out 280 s under crew
    contention, no full number claimed; measured proof
    `docs/assets/w1m-foreign-session-bounds.txt`.
    No UI surface, no screenshots. Residual next: parseLines rows
    retention (bounded by 32 MiB caller cap);
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: --output-schema validator recursion/
    retention bounds** (**DONE 2026-12-21 loop iteration 1616Z**):
    next surface `ra/src/output-schema.ts`: schema file capped
    1 MiB and value is model output, but validator inside was
    unbounded — proven live on 8359206: 50k-deep nesting threw
    RangeError out of checkOutputSchema (crash, no named violation),
    200k-item array retained 200k violations (9.3 MB formatted),
    1M-char enum mismatch embedded whole value in message (value
    re-stringified per enum entry), 1M-char key became 1M-char
    violation path. Fix caps PROVISIONAL, refusals named, totals
    exact: SCHEMA_MAX_DEPTH=64, SCHEMA_MAX_VIOLATIONS=100 + exact-
    total summary, enum serialized once + 200-char previews, path
    keys 128, SCHEMA_MAX_PATTERN_CHARS=1024 refused by name,
    formatSchemaViolations defense cap; normal messages unchanged.
    Proof: `ra/tests/output-schema-bounds.test.ts` 10/0 registered
    offline (deep named, at-cap clean, floods exact, previews,
    pattern, junk; negative control pre-fix RangeError + 200k
    retained), neighbours front-door-misc 17/0; full ra offline
    4 chunks temp-HOME 5,871 pass / 2 skip / 3 fail — 2
    pack-inventory temp-HOME env (solo real-HOME 7/0) + 1 brand
    drift (regen, solo 12/0) -> effective 5,874/0/2skip (450
    files); anubis 512 pass / 5 skip / 0 fail (51 files); measured
    proof `docs/assets/w1m-output-schema-bounds.txt`. No UI
    surface, no screenshots. Residual next: pattern ReDoS within
    cap (caller schema), extractJsonAnswer summary-size bound;
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: --output-schema answer summary-size
    bound** (**DONE 2026-12-21 loop iteration 1646Z**): residual
    named above, same surface `ra/src/output-schema.ts` — validator
    bounded at 1616Z but the model summary feeding it was not.
    Proven live on 94b6d1f: 20M-char summary parsed whole, value
    retained even on violation path, pretty-printed whole on
    success (runaway summary = OOM, no named refusal); fence regex
    measured linear (15MB unclosed 222 ms), no ReDoS defect. Fix
    cap PROVISIONAL: SCHEMA_MAX_ANSWER_CHARS=4Mi chars (4x schema-
    file cap); oversize refused by name with exact size, distinct
    from "no JSON answer"; at-cap unchanged. Proof:
    `ra/tests/output-schema-bounds.test.ts` 13/0 (3 new, negative
    control pre-fix fails), neighbours front-door-misc 17/0; full
    ra offline 4 chunks temp-HOME 5,371 pass / 3 fail — 2
    pack-inventory temp-HOME env (solo real-HOME 7/0) + 1
    secret-scan contention timeout (solo 14/0) -> effective
    5,374/0 (401 files as bun counted); anubis 512 pass / 5 skip /
    0 fail (51 files); measured proof
    `docs/assets/w1m-answer-size-bound.txt`. No UI surface, no
    screenshots. Residual next: pattern ReDoS within cap (caller
    schema); CONFIG_FILE_MAX_BYTES owner call (director-gated);
    next W1-m audit surface.
  - [x] **W1-m residual: --output-schema pattern ReDoS budget**
    (**DONE 2026-12-21 loop iteration 1716Z**): residual named
    above, same surface `ra/src/output-schema.ts` — pattern capped
    1024 chars but checks multiplied per array item. Proven live
    on 02fdd62: single `(a+)+$` vs 60 a's+b 692 ms (JSC watchdog,
    abort misreported as mismatch), 20 such items hung validation
    past 15 s. Fix PROVISIONAL: SCHEMA_PATTERN_BUDGET_MS=1000 total
    pattern time per validation, deadline between checks (legion
    grep shape); past-budget checks skipped + named once with exact
    skipped count (kept past retention cap, never silent pass);
    compiled-pattern cache per validation (128 entries, invalid
    still named per item); normal messages unchanged, 5,000 legit
    pattern items pass. Proof:
    `ra/tests/output-schema-bounds.test.ts` 15/0 (2 new, negative
    control pre-fix live hang), neighbours front-door-misc 17/0;
    full ra offline 4 chunks temp-HOME 5,875 pass / 2 skip / 4
    fail — 2 pack-inventory temp-HOME env + swarm/P12.5-CLI 5 s
    contention timeouts, solo real-HOME 17/0 -> effective
    5,879/0/2skip (450 files as bun counted); anubis 512 pass /
    5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-pattern-budget.txt`. No UI surface, no
    screenshots. Residual next: single-check watchdog abort still
    reads as mismatch (indistinguishable in JSC);
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: plan-mode step retention/render bounds**
    (**DONE 2026-12-21 loop iteration 1746Z**): audit of diff/
    glob-match/daemon-body+SSE/MCP/IDE-RPC/code-mode/update/repomap/
    transcript/session caps found them already bounded; plan-mode
    had zero bounds and was not in the W1-m DONE list. Proven live
    on 12724d0: 4 MiB "- x" body (inside $EDITOR temp cap; planner-
    model path has no ra-side body cap) retained 1,048,576 steps,
    renderPlan 1,048,581 lines / 12.5M chars, RSS 338 MB; one giant
    step line retained 4,194,304 chars. Fix PROVISIONAL:
    PLAN_MAX_STEPS=500, PLAN_STEP_TEXT_MAX_CHARS=2000 (named
    truncation suffix, exact total; file detection on retained
    head), parsePlanStepsCounted exact omitted count, marker step
    for direct consumers, PlanArtifact.stepsOmitted (makePlan +
    approve-edited, stale cleared), renderPlan true total +
    omission line; body kept whole (execution uses body), normal
    plans byte-identical. Post-fix: 501 steps, render 506 lines /
    4,741 chars, giant step 2,075 chars. Proof:
    `ra/tests/plan-edit-review.test.ts` 16/0 (5 new; negative
    control pre-fix live measurement); full ra offline 4 chunks
    temp-HOME 5,881 pass / 2 skip / 3 fail (450 files) — fail names
    lost to tail capture (chunk 2 x2, chunk 4 x1); pack-inventory
    solo real-HOME 36/0 (known temp-HOME env pattern), third fail
    not discriminated, none on the plan-mode path; anubis 512 pass
    / 5 skip / 0 fail (51 files);
    measured proof `docs/assets/w1m-plan-steps.txt`. No UI surface
    changed, no screenshots. Residual next: omitted-step counting
    scans body linearly (caller-capped); planner-model output has
    no ra-side body cap (next audit candidate); single-check JSC
    watchdog abort reads as mismatch (indistinguishable);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: plan-mode body cap** (**DONE 2026-12-21
    loop iteration 1816Z**): named residual of the step-bounds
    slice — planner output had no ra-side body cap (upstream
    provider chat cap 16 MiB) and the approved body embeds whole
    into the execution prompt. Proven live on e38b414:
    8,388,632-char body retained by makePlan + approve-edited,
    execution embed 8,388,661 chars. Fix PROVISIONAL:
    PLAN_BODY_MAX_CHARS=65,536, capPlanBody named in-body
    truncation (tail will not execute) + bodyTruncatedFrom exact
    (stale cleared) + renderPlan line; steps parsed from full
    body first (counts exact); normal/at-cap bodies
    byte-identical. Post-fix retained 65,703 chars. Proof:
    `ra/tests/plan-edit-review.test.ts` 19/0 (3 new, 1 prior
    body-whole assertion updated); full ra temp-HOME 5,381 pass /
    3 fail (401 files) — pack-inventory x2 + daemon-SSE-cap x1,
    both files solo real-HOME 24/0 (known env/contention pattern,
    none on plan path); anubis 512 pass / 5 skip / 0 fail
    (51 files); measured proof
    `docs/assets/w1m-plan-body-cap.txt`. No UI surface changed,
    no screenshots. Residual next: makePlan task string
    caller-bounded (render slices); CONFIG_FILE_MAX_BYTES owner
    call (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: MoA aggregate-prompt cap** (**DONE
    2026-12-21 loop iteration 1846Z**): buildAggregatePrompt
    (anubis/src/aggregator.ts, synthesis for aggregateMoa) embedded
    model-supplied role outputs whole — up to 16 roles (team) or
    proposals+critics (layered), each upstream-capped only at the
    16 MiB provider chat cap; layered critics already digest
    3,000/role. Proven live on 00c6026: 16 x 8,388,608 chars =
    134,218,369-char synthesis prompt. Fix PROVISIONAL:
    AGGREGATE_ROLE_OUTPUT_MAX_CHARS=32,768 +
    AGGREGATE_OUTPUTS_MAX_CHARS=131,072 total; truncation/omission
    named in-section with exact original length, omitted roles keep
    header (never silently dropped); normal/at-cap byte-identical
    (exact-string pin). Post-fix 16-role prompt 133,089 chars.
    Proof: anubis/tests/aggregator.test.ts 11/0 (4 new); full ra
    temp-HOME 5,888 pass / 2 skip / 3 fail (450 files) —
    pack-inventory x2 solo real-HOME pass (known env pattern) +
    brand-inventory regen (12/0 after); anubis 516 pass / 5 skip /
    0 fail (51 files); measured proof
    `docs/assets/w1m-moa-aggregate-cap.txt`. No UI surface changed,
    no screenshots. Residual next: formatTeam render + aggregate
    task string caller-bounded; CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: MoA formatTeam/formatLayered render
    bounds** (**DONE 2026-12-21 loop iteration 1916Z**): both
    human renders embedded model-supplied synthesis, no-synthesis
    proposal outputs, agreement notes and errors whole. Proven
    live on 1ab6b81: 16 x 8,388,608 chars rendered 134,218,218
    chars (formatTeam) / 150,995,994 (formatLayered + note +
    error). Fix PROVISIONAL in ra/src/team.ts (shared helpers,
    layers.ts imports): per-proposal 32,768 + proposals total
    131,072 (headers kept, omission named), synthesis 131,072,
    error/note 2,048, max 32 notes (overflow named); truncation
    named with exact lengths; normal/at-cap byte-identical;
    full outputs stay in structured result (--json). Post-fix
    133,506 / 138,295 chars. Proof: +7 tests
    ra/tests/moa-format-bounds.test.ts registered offline;
    scoped 47/0 (4 files); measured proof
    `docs/assets/w1m-moa-format-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatLayered card error
    silent slice(0,140) (bounded, unnamed); aggregate task
    string caller-bounded; CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: tribunal verdict render bounds** (**DONE
    2026-12-21 loop iteration 1946Z**): formatTribunalVerdict
    (ra/src/tribunal.ts) feeds agent fix-guidance context on
    completion rejection; finding details (incl. model-review
    detail joined whole from a provider reply), evidence (incl.
    acceptance criteria whole) and model-review reason embedded
    whole, finding/evidence/role counts unbounded. Chosen over
    the named formatLayered slice(0,140) residual (already
    bounded) as the larger surface. Proven live on 31cb69c:
    3 x 8,388,608 chars + 10,000 findings + 1,000 evidence
    rendered 30,849,895 chars. Fix PROVISIONAL: item 2,048,
    total item-text budget 131,072, findings 32/role (BLOCKs
    shown before warns on overflow, hidden counts named),
    evidence 32/role, roles 16; truncation/omission named with
    exact lengths; normal/at-cap byte-identical; full text in
    structured verdict. Post-fix 39,718 chars. Proof: +8 tests
    ra/tests/tribunal-format-bounds.test.ts registered offline;
    scoped 33/0 (2 files); full ra temp-HOME 5,396 pass / 3 fail
    (403 files) — pack-inventory x2 solo real-HOME 7/0 (known env
    pattern) + brand-inventory regen (12/0 after); anubis offline
    507 pass / 2 skip / 0 fail (49 files); measured proof
    `docs/assets/w1m-tribunal-format-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatLayered card error
    silent slice(0,140) (bounded, unnamed); tribunal model-review
    prompt joins + reply JSON.parse whole; journal tribunal
    findings retention; aggregate task string caller-bounded;
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: tribunal model-review prompt/reply
    bounds** (**DONE 2026-12-21 loop iteration 2016Z**): prompt
    joined task/criteria/deterministic findings whole, diff render
    built every part before slicing to 6,000, reply regex-matched,
    JSON-parsed and detail-joined whole. Proven live on 4b6310a:
    847,249,984-char prompt, 81,940,038-char retained finding
    detail, non-array `findings` reply threw TypeError out of
    runTribunal. Fix PROVISIONAL in ra/src/tribunal.ts: task
    2,048, criteria 16x512, deterministic findings 32x512, diff
    render early-bounded (exact total named), reply cap 65,536
    (over-cap/malformed skipped, deterministic verdict stands),
    reply findings retained 32x2,048 blocks-first (late block
    still fails), hostile shapes filtered, non-Error throw reason
    bounded; truncation/omission named, normal prompt
    byte-identical. Post-fix prompt 12,078 chars. Proof: +9 tests
    ra/tests/tribunal-review-bounds.test.ts registered offline;
    scoped 42/0 (3 files); full ra temp-HOME 5,405 pass / 3 fail
    (404 files) — pack-inventory x2 known temp-HOME env + brand
    inventory drift (regen, solo 12/0); anubis offline 507 pass /
    2 skip / 0 fail (49 files); measured proof
    `docs/assets/w1m-tribunal-review-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatLayered card error
    silent slice(0,140) (bounded, unnamed); journal tribunal
    findings retention; aggregate task string caller-bounded;
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next
    W1-m audit surface.
  - [x] **W1-m residual: tribunal journal findings retention**
    (**DONE 2026-12-21 loop iteration 2046Z**): both journal
    appends embedded every finding `rule: detail` whole (detail
    embeds the file path whole, file count unbounded), waiver
    reason joined weakening details whole, builder model / diff
    source / reviewer model whole; formatJournalRecord rendered
    legacy/hostile tribunal roles/findings whole. Proven live on
    8c4870c: 2,000 files x 4,000-char paths = 8,117,693-char
    journal line — alone exceeds the journal 8 MiB trim ceiling
    and 4 MiB read tail, cut mid-record on read, evidence lost.
    Fix PROVISIONAL: retention finding 512 chars, 32/role
    (BLOCKs retained before warns), weakening details same caps,
    builder/source/reviewer 512 in journal only; render roles
    16, findings 40/role, item 2,048; truncation/omission named
    with exact lengths/counts, normal records/renders
    byte-identical, structured verdict keeps every finding.
    Post-fix line 19,852 chars. Proof: +10 tests
    ra/tests/tribunal-journal-bounds.test.ts registered offline;
    scoped 52/0 (4 files); full ra temp-HOME 5,922 pass /
    2 skip / 3 fail (454 files) — pack-inventory x2 known
    temp-HOME env + brand-inventory drift (regen, solo 12/0);
    anubis 516 pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-tribunal-journal-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatLayered card error
    silent slice(0,140) (bounded, unnamed); aggregate task
    string caller-bounded; journal render non-tribunal fields
    (task/reason/candidates) whole; CONFIG_FILE_MAX_BYTES owner
    call (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: journal render non-tribunal fields +
    candidates retention** (**DONE 2026-12-21 loop iteration
    2116Z**): formatJournalRecord rendered task/reason/candidates/
    error/escalation/memory/tribunal-head strings whole (journal
    lines shape-checked only for string-ness), candidate pool
    retained unbounded (caller/config-sized). Proven live on
    c7ac79e: one hostile/legacy record rendered 20,131,131 chars
    (`ra journal` list + Board whyThisModel). Fix PROVISIONAL:
    render prose fields 2,048 chars, identifier fields 512,
    candidates 40 chosen-first, truncation/omission named, normal
    records byte-identical; retention pool 64 chosen-first with
    marker candidate, candidate model/rejection 512. Post-fix
    render 65,110 chars. Proof: +10 tests
    ra/tests/journal-render-bounds.test.ts registered offline;
    scoped 25/0 (3 files incl. registration + brand-inventory
    re-runs); full ra temp-HOME 5,424 pass / 4 fail (406 files) —
    pack-inventory x2 known temp-HOME env + registration/brand
    drift fixed and re-run green scoped; anubis 516 pass /
    5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-journal-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatLayered card error
    silent slice(0,140) (bounded, unnamed); journal append()
    chokepoint still trusts constructors (task/reason/reason-class
    fields capped at construction sites, not append);
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: journal append() chokepoint bounds +
    formatLayered card-error naming** (**DONE 2026-12-21 loop
    iteration 2146Z**): append() trusted constructors — task/
    reason/identifier fields capped at construction sites, not at
    the retention seam. Proven live on 646a356: one hostile record
    (200k-char fields, 100 candidates, 20x20 tribunal, unknown
    extra field) returned 141,208,002 JSON chars and the journal
    file trimmed itself to 1 byte (line past the 8 MiB ceiling cut
    as partial first line, evidence destroyed). Fix PROVISIONAL
    boundJournalRecordForAppend at append(): prose 2,048 (2116Z
    render cap), identifiers 512 (candidate retention cap), reason
    32,768 (tribunal-waiver 32x512 list headroom), candidates 64
    chosen-first, tools/signals 64, tribunal roles 16/findings 40
    at 512, unknown fields deep-bounded (depth 4, circular named),
    malformed candidates omitted by name; truncation/omission
    named, normal records byte-identical, already-bounded fields/
    markers un-re-truncated (idempotent). formatLayered card error
    silent slice(0,140) now names truncation (140 cap kept).
    Post-fix same input: 371,150 chars returned, file 372,245 B
    survives read-back. Proof: +6 tests
    ra/tests/journal-append-bounds.test.ts registered offline, +1
    card-error pin moa-format-bounds; scoped 34/0 (4 files),
    neighbours 19/0; full ra temp-HOME 5,428 pass / 7 fail (407
    files) — pack-inventory x2 known temp-HOME env, mkdtemp-cleanup
    + brand drift fixed/regen, daemon-SSE/P12.5/secret-scan load
    timeouts re-run green scoped (61/1 then secret solo 14/0);
    anubis offline 507 pass / 2 skip / 0 fail (49 files); measured
    proof `docs/assets/w1m-journal-append-bounds.txt`. No UI
    surface changed, no screenshots. Residual:
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: session-list render bounds** (**DONE
    2026-12-21 loop iteration 2216Z**): formatSessionSummaries
    rendered id/cwd whole (formatTable pads every row to the
    widest cell) and the /sessions command path is unpaged; index
    allows 100,000 entries x 4,096-char fields, summarizeSession
    id/cwd unbounded within the 32 MiB session file. Proven live
    on 41a7309: 1,000 rows with one 4,096-char id+cwd rendered
    4,142,242 chars; 20,000 normal unpaged rows 1,160,060; 11
    rows with one 1M-char id 12,000,472. Fix PROVISIONAL at the
    render seam: id 512 (identifier cap), cwd 2,048 (prose cap),
    rows 1,000 (= SESSION_PAGE_LIMIT_MAX, paged CLI untouched),
    truncation/omission named, normal lists byte-identical,
    already-marked cells un-re-truncated. Post-fix same inputs:
    623,754 / 56,197 / 7,504 chars. Proof: +6 tests
    ra/tests/session-render-bounds.test.ts registered offline;
    scoped 37/0 (3 files); full ra temp-HOME offline list 5,945
    pass / 2 skip / 3 fail (457 files) — pack-inventory x2 known
    temp-HOME env + brand-inventory drift (regen, solo 12/0);
    anubis 516 pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-session-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: exportSession transcript
    whole by design (explicit export, file-capped at read);
    formatTable pads to widest cell for other callers;
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: listing render bounds (agents catalog +
    TUI skills list)** (**DONE 2026-12-21 loop iteration 2246Z**):
    formatCatalog rendered agent description/category whole
    (single frontmatter lines in a 256 KiB-capped file, ~4,000
    visible agents by scan caps) and formatSkillsList rendered
    skill description/whenToUse whole (1 MiB-capped SKILL.md) and
    re-rendered a shared unknown source's group once per skill
    (quadratic); skills CLI list was already bounded. Proven live
    on 7f27531: 20 agents x 200K description + 50K category
    rendered 4,059,392 chars; 100 skills x 100K
    description+whenToUse 20,002,561; 12,000 normal skill rows
    372,960. Fix PROVISIONAL at the render seams: category/source
    512 (identifier cap), description/whenToUse 2,048 (prose cap),
    rows 1,000, unknown sources deduped, truncation/omission
    named, normal listings byte-identical, already-marked cells
    un-re-truncated; P12.5 huge-description pin updated to the
    bounded contract. Post-fix same inputs: 52,602 / 428,361 /
    30,099 chars. Proof: +8 tests
    ra/tests/listing-render-bounds.test.ts registered offline;
    scoped 72/0 (4 files) + affected-file rerun 49/1 (daemon SSE
    cap contention flake, solo green); full ra temp-HOME offline
    list 5,951 pass / 2 skip / 5 fail (458 files) — pack-inventory
    x2 known temp-HOME env, mkdtemp-cleanup + catalog-prose pin
    fixed and scoped-green after the run, SSE cap flake solo
    green; anubis 516 pass / 5 skip / 0 fail (51 files); brand
    inventory regen; measured proof
    `docs/assets/w1m-listing-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: formatTodos (4 MiB file
    cap, text whole), formatBoard (8 MiB board cap,
    mission/agent/model whole), formatOutline,
    formatEvalResults; CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: misc render bounds (todos + board +
    outline + eval)** (**DONE 2026-12-21 loop iteration 2316Z**):
    formatTodos text whole (4 MiB file cap), formatBoard
    name/mission/agent/model/updatedAt whole (8 MiB board cap;
    note already capped), formatOutline kind/name whole,
    formatEvalResults model/task whole per row + summary; no row
    caps. Proven live on f7f2eea: hostile todos 10,000,689 chars,
    board 10,601,948, outline 10,001,389, eval 10,054,030;
    12,000 normal rows 204,889 / 168,945 / 265,779 / 637,577.
    Fix PROVISIONAL at the render seams: identifier 512, prose
    2,048 (todo text, board mission), rows 1,000 (eval summary
    rows too; counts aggregate all), truncation/omission named,
    normal output byte-identical, already-marked cells
    un-re-truncated, hostile shapes no longer crash board/eval.
    Post-fix same inputs: 212,889/16,003, 122,246/13,039,
    60,089/19,877, 121,314/52,672 chars. Proof: +12 tests
    ra/tests/misc-render-bounds.test.ts registered offline;
    scoped 55/0 (5 files); full ra temp-HOME offline list 5,457 pass / 0 skip / 4 fail (410 files) — pack-inventory x2 known temp-HOME env, offline-list registration timeout flake (solo 3/0), brand-inventory drift (regen, solo 12/0); anubis 516 pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-misc-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: toolTodo list/add/done/rm
    echo paths render todo text whole; formatTable widest-cell
    padding for other callers; CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: table + toolTodo echo bounds** (**DONE
    2026-12-21 loop iteration 2346Z**): formatTable padded every
    row to the widest cell, rows/cols/header uncapped; toolTodo
    list/add/done/rm/no-such/unknown-op echoed text/arg/op whole.
    Proven live on 0d66b73: table 1x100K cell among 1,000 rows
    100,107,006 chars, 20,000 rows 380,014, 1M header 1,000,004;
    todo list 100x30K 3,000,891, add 1M arg 1,000,015, done/rm
    30K echoes, 100K arg/op echoes. Fix PROVISIONAL: table cell
    2,048 / rows 1,000 (= SESSION_PAGE_LIMIT_MAX, session output
    byte-identical) / cols 32; todo text reuses formatTodos
    2,048/1,000 caps, arg/op/id echoes 512; stored data untouched,
    truncation/omission named, normal output byte-identical,
    already-marked cells un-re-truncated. Post-fix same inputs:
    table 2,131,128/19,105/2,127; todo list 212,991, echoes
    <=2,140. Proof: +9 tests
    ra/tests/table-todo-echo-bounds.test.ts registered offline;
    scoped 55/0 (5 files); full ra temp-HOME offline list 5,973
    pass / 2 skip / 4 fail (460 files) — pack-inventory x2 known
    temp-HOME env, mkdtemp-cleanup in new test (fixed, solo
    14/0), brand-inventory drift (regen, solo 12/0); anubis 516
    pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-table-todo-echo-bounds.txt`. No UI surface
    changed, no screenshots. Residual: todo add stores caller
    text whole (echo bounded; oversize file refuses by name on
    load, pre-existing); CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: diff render bounds** (**DONE 2026-12-22
    loop iteration 0016Z**): formatDiffWithLines/renderDiffStyled
    capped line count (400) but echoed line text whole; formatDiff
    capped neither; editDiffPreview fed model old/new whole.
    Proven live on 14c9532: numbered/styled 400x100K lines
    39,904,423/39,901,231 chars, formatDiff 100x100K 10,000,299,
    20,000 normal rows 299,999, 1MB minified edit preview
    2,000,029; side-by-side already bounded (32,016). Fix
    PROVISIONAL at ra/src/diff.ts seams: line text 2,048,
    formatDiff rows 1,000, truncation/omission named, normal
    diffs byte-identical, already-marked lines un-re-truncated.
    Post-fix same inputs: 850,702/847,510/212,399/15,095/4,273.
    Proof: +9 tests ra/tests/diff-render-bounds.test.ts registered
    offline; scoped 59/0 (6 files); full ra temp-HOME offline list
    5,983 pass / 2 skip / 3 fail (461 files) — pack-inventory x2
    known temp-HOME env, brand-inventory drift (regen, solo
    12/0); anubis 516 pass / 5 skip / 0 fail (51 files); measured proof
    `docs/assets/w1m-diff-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: checkpoint `ra diff` over
    1,000 lines names omission (PROVISIONAL, director may
    revert); CONFIG_FILE_MAX_BYTES owner call (director-gated);
    next W1-m audit surface.
  - [x] **W1-m residual: prompt/status render bounds (approval +
    MCP rows/debug + provider health)** (**DONE 2026-12-22 loop
    iteration 0046Z**): renderApprovalPrompt echoed
    tool/summary/bashPrefix whole (model summary floods the
    gating prompt), detail/diff drops silent; formatMcpRows/
    mcpDebug echoed name/target/tools/error/warning/version/
    config whole, rows uncapped (tool names server-controlled);
    formatProviderHealth echoed all fields whole, rows uncapped.
    Proven live on b0ba2f9: approval 100,224/200,261 chars, MCP
    tools 10,102,061, MCP rows 368,910, health row 400,111,
    health rows 328,964. Fix PROVISIONAL: identifier 512, prose
    2,048, rows 1,000, MCP tools shown 100, truncation/omission
    named, normal output byte-identical, already-marked text
    un-re-truncated, hostile shapes no crash. Post-fix same
    inputs: 2,352/1,444, 59,617, 36,005, 4,041, 32,080 chars.
    Proof: +10 tests ra/tests/prompt-status-render-bounds.test.ts
    registered offline; scoped 33/0 (3 files); full ra temp-HOME offline list 5,486 pass / 3 fail (413 files) — pack-inventory x2 known temp-HOME env, brand-inventory drift (regen, solo 12/0); anubis offline list 507 pass / 2 skip / 0 fail (49 files); measured proof
    `docs/assets/w1m-prompt-status-render-bounds.txt`. No UI
    surface changed, no screenshots. Residual:
    formatPermissions prefix join, formatSmokeReport failures,
    formatScanReport, config-show echoes unaudited;
    CONFIG_FILE_MAX_BYTES owner call (director-gated); next W1-m
    audit surface.
  - [x] **W1-m residual: report render bounds (permissions +
    smoke + scan + config-show)** (**DONE 2026-12-22 loop
    iteration 0116Z**): formatPermissions joined persisted bash
    prefixes whole and echoed mode/edit_review/sandbox/path;
    formatSmokeReport echoed id/failures, rows uncapped;
    formatScanReport echoed repo/head/class/fingerprint/paths/
    lines/commits/reason, findings uncapped; formatConfigShow
    (+path/validate) echoed paths/issues/keys/values/sources,
    rows uncapped, formatValue crashed on circular/bigint,
    flattenKeys stack-overflowed on hostile nesting. Proven
    live on aaaffd5: permissions 100,505,151 chars, smoke
    200,207 / rows 5,195,200, scan 200,772,542 / rows
    10,295,492, config-show 405,324,995. Fix PROVISIONAL:
    identifier 512, prose 2,048, rows 1,000, list 100,
    truncation/omission named, normal output byte-identical,
    already-marked text un-re-truncated, hostile shapes no
    crash, config secrets stay masked, iterative depth-capped
    flatten twin. Post-fix same inputs: 64,677 / 2,911 /
    1,039,262 / 278,445 / 2,059,554 / 6,070,372 chars. Proof:
    +10 tests ra/tests/report-render-bounds.test.ts registered
    offline; scoped 49/0 (5 files); full ra temp-HOME offline
    list 5,496 pass / 3 fail (414 files) — pack-inventory x2
    known temp-HOME env, brand-inventory drift (regen, solo
    12/0); anubis offline list 507 pass / 2 skip / 0 fail
    (49 files); measured proof
    `docs/assets/w1m-report-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: next W1-m audit
    surface; CONFIG_FILE_MAX_BYTES owner call
    (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: harness report render bounds (audit +
    gate/delta/proposal + arm/profile/list + resolved-config)**
    (**DONE 2026-12-22 loop iteration 0146Z**): formatAuditReport,
    formatGateVerdict, formatDeltaReport, formatProposal,
    formatArm, formatProfile, formatProfileList,
    formatResolvedConfig/formatConfigDiff/formatStageTimings
    echoed ids/prose/lists whole, rows uncapped, all threw on
    null. Proven live on 08bbddd: audit 701,340,261 chars and
    gate 100,602,079 at 100K fields; scaled 10K set audit
    7,134,258 / delta 3,009,385 / proposal 5,103,029 / profile
    7,093,852 / resolved 5,502,239 / config-diff 102,050,640.
    Fix PROVISIONAL: identifier 512, prose 2,048, rows 1,000,
    list 100, truncation/omission named, normal output
    byte-identical, already-marked text un-re-truncated, hostile
    shapes (null, circular edit) no crash, matrix helpers local
    (import-free copy constraint). Post-fix same scaled inputs:
    740,258 / 64,030 / 338,185 / 918,662 / 59,578 / 895,245 /
    68,450 / 327,120 / 5,928,694. Proof: +6 tests
    ra/tests/harness-render-bounds.test.ts registered offline;
    scoped harness set 199 pass before threshold fixes, new file
    6/0; full ra temp-HOME offline list 5,501 pass / 4 fail
    (415 files) — pack-inventory x2 known temp-HOME env,
    brand-inventory drift + module-prose literal (both fixed,
    solo brand 12/0, scoped 21/0); anubis offline list 507 pass
    / 2 skip / 0 fail (49 files); measured proof
    `docs/assets/w1m-harness-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: next W1-m audit surface
    (bench report renders unaudited); CONFIG_FILE_MAX_BYTES
    owner call (director-gated); next W1-m audit surface.
  - [x] **W1-m residual: bench report render bounds (pareto +
    protocol + manifest + external bar/eval + hybrid
    summary/plan)** (**DONE 2026-12-22 loop iteration 0216Z**):
    the bench renders named as the harness slice's residual
    echoed ids/prose/lists whole, rows uncapped, all threw on
    null; formatExternalBar also threw with no score-bar row.
    Proven live on 7101d5d (10K fields): protocol 1,270,320,590
    chars, hybrid summary 1,040,874,488, hybrid plan 50,047,668,
    external eval 30,093,323, pareto 20,057,112, manifest
    20,145,110, external bar THREW. Fix PROVISIONAL: identifier
    512, prose 2,048, rows 1,000, list 100; heavy multi-line
    rows (protocol arms/pairwise/exclusions/tie brackets, hybrid
    metrics) 100 and nested lists/taxonomies 50 x 128 chars
    (nested lists multiply — first pass still 64-65M),
    truncation/omission named, normal output byte-identical,
    already-marked text un-re-truncated, hostile shapes render.
    Hostile-only honesty fixes: mixed-cost null source "$unknown"
    -> "unknown", null deltaMacro "undefined" -> "n/a", missing
    bar rows "not reported (null, never zero)". Post-fix same
    inputs: 1,884,741 / 3,537,930 / 3,428,481 / 6,422,810 /
    1,215,710 / 132,236 / 750,639. Proof: +6 tests
    ra/tests/bench-render-bounds.test.ts registered offline;
    negative control pre-fix worktree 1 pass / 5 fail;
    neighbours pareto+protocol+manifest+external-bar+hybrid
    88/0; full ra temp-HOME offline list 5,509 pass / 2 fail (416 files) — both known pack-inventory temp-HOME env (solo real-HOME 7/0) -> effective 5,511/0; anubis offline list 507 pass / 2 skip / 0 fail (49 files); brand-inventory regen; measured proof
    `docs/assets/w1m-bench-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: next W1-m audit surface;
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: ops render bounds (doctor summary + init/
    AGENTS.md + update + hardware/fit + provider probe)** (**DONE
    2026-12-22 loop iteration 0246Z**): the ops renders echoed
    ids/prose/lists whole, rows uncapped, all threw on null.
    Proven live on 3825d09 (10K fields, 10K rows): probe
    701,030,211 chars, AGENTS.md 500,210,319, doctor 400,339,007,
    init 300,110,251, fit 100,130,111, hardware 40,076, update
    20,109. Fix PROVISIONAL: identifier 512, prose 2,048, list
    100; heavy rows 100 (init sections/fit notes/probe models),
    doctor 50/section (failures + category duplicate rows),
    truncation/omission named, normal output byte-identical,
    already-marked text un-re-truncated, hostile shapes render
    (unknown doctor category/status coerced in render copy only).
    Post-fix same inputs: 574,790 / 757,205 / 196,134 / 485,894 /
    216,427 / 3,941 / 1,286. Proof: +6 tests
    ra/tests/ops-render-bounds.test.ts registered offline;
    negative control pre-fix worktree 1 pass / 5 fail; neighbours
    doctor/hardware/init/probe/update 53/0; full ra temp-HOME
    offline list 5,514 pass / 3 fail (417 files) — 2 known
    pack-inventory temp-HOME env (solo real-HOME 7/0) + brand
    inventory regen (solo 12/0) -> effective 5,517/0; anubis
    offline list 507 pass / 2 skip / 0 fail (49 files); measured
    proof `docs/assets/w1m-ops-render-bounds.txt`. No UI surface
    changed, no screenshots. Residual: next W1-m audit surface
    (swarm/eval/layers/catalog/session/symbols/tribunal/journal/
    economy/intelligence/daily/mcp/schema/code-mode/help renders
    remain); CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: orchestration render bounds (swarm +
    MoA layered/team)** (**DONE 2026-12-22 loop iteration
    0316Z**): eval/symbols already bounded earlier; swarm/MoA
    header+card fields echoed whole, rows uncapped, all threw on
    null. Proven live on 2df2c54 (10K fields, 10K rows): swarm
    600,510,118 chars, layered 402,480,322, team 221,240,119.
    Fix PROVISIONAL: identifier 512, prose 2,048 (swarm errors;
    MoA synthesis/proposal/note/error caps unchanged), list 100
    (models/critics), rows 100 (swarm results, MoA cards,
    proposals), truncation/omission named, normal output
    byte-identical, already-marked text un-re-truncated, hostile
    shapes render. Post-fix same inputs: 510,050 / 256,449 /
    328,150; nulls render 116/336/181. Brand inventory
    regenerated for the two new files. Proof: +5 tests
    ra/tests/orchestration-render-bounds.test.ts registered
    offline; negative control pre-fix worktree 1 pass / 4 fail;
    neighbours swarm/moa/team 71/0 + scoped 22/0; full ra
    temp-HOME offline list 5,519 pass / 3 fail (418 files) — 2
    known pack-inventory temp-HOME env + brand inventory (regen
    landed; solo real-HOME pack+brand 19/0) -> effective
    5,522/0; anubis offline list 507 pass / 2 skip / 0 fail
    (49 files); measured proof
    `docs/assets/w1m-orchestration-render-bounds.txt`. No UI
    surface changed, no screenshots. Residual: next W1-m audit
    surface (catalog/session/symbols/tribunal/journal/economy/
    intelligence/daily/mcp/schema/code-mode/help renders
    remain); CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: economy/daily/help render bounds**
    (**DONE 2026-12-22 loop iteration 0346Z**):
    catalog/session/tribunal/journal/mcp already bounded in
    earlier slices (residual list stale for those);
    formatEconomyReport/formatDailyReport/formatCommandHelp +
    unknownCommandMessage echoed fields whole, rows uncapped,
    all threw on null. Proven live on 0ceb89f (10K fields, 10K
    rows): economy 100,610,324 chars, daily 300,319,999, help
    300,120,066, unknown-command 10,042. Fix PROVISIONAL:
    identifier 512, prose 2,048, rows 100 (economy rows, daily
    boards, help flags/examples), truncation/omission named,
    normal output byte-identical (incl. typed-null
    snapshot/error literals), already-marked text
    un-re-truncated, hostile shapes render. Post-fix same
    inputs: 67,177 / 330,769 / 490,688 / 628; nulls render
    317/0/45/66. Brand inventory regenerated for the two new
    files. Proof: +5 tests
    ra/tests/economy-daily-help-render-bounds.test.ts
    registered offline; negative control pre-fix worktree 1
    pass / 4 fail; neighbours economy/daily/help 80/0; full ra
    temp-HOME offline list 5,524 pass / 3 fail (419 files) — 2
    known pack-inventory temp-HOME env + 1 daemon SSE cap
    (solo real-HOME pack+SSE+brand 36/0) -> effective 5,527/0;
    anubis offline list 507 pass / 2 skip / 0 fail (49 files);
    measured proof
    `docs/assets/w1m-economy-daily-help-render-bounds.txt`. No
    UI surface changed, no screenshots. Residual: next W1-m
    audit surface (intelligence/schema/code-mode renders +
    catalog hint/search renders remain);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: intelligence/schema/code-mode/catalog
    hint+search render bounds** (**DONE 2026-12-22 loop iteration
    0416Z**): formatIntelligenceSnapshot/formatSchemaViolations/
    formatCodeModeNote/renderAgentCatalogHint/searchAgentCatalog
    echoed fields whole, rows uncapped, all threw on null
    (formatCatalog already bounded). Proven live on 53ab75e
    (10K fields, 10K rows): intelligence 2,102,589,501 chars,
    code-mode 200,040,039, search no-match 100,059,008, schema
    2,020,546, hint huge-budget 210,070. Fix PROVISIONAL:
    identifier 512, prose 2,048, rows 100/section (code-mode
    output cap = upstream 32 KiB + marker headroom), truncation/
    omission named, normal output byte-identical, already-marked
    text un-re-truncated, hostile shapes render. Post-fix same
    inputs: 1,561,742 / 118,305 / 2,454 / 272,842 / 12,182.
    plain-defaults source pin updated to the bounded level route.
    Brand inventory regenerated. Proof: +5 tests
    ra/tests/intel-schema-codemode-catalog-render-bounds.test.ts
    registered offline; negative control pre-fix worktree 1
    pass / 4 fail; neighbours solo 53/0 across 5 files; full ra
    temp-HOME offline list 5,529 pass / 3 fail (420 files) — 2
    known pack-inventory temp-HOME env (solo real-HOME 7/0) + 1
    plain-defaults pin (updated, solo 24/0) -> effective
    5,532/0; anubis offline list 507 pass / 2 skip / 0 fail (49
    files); measured proof
    `docs/assets/w1m-intel-schema-codemode-catalog-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface; CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: plan/compaction/proof render bounds**
    (**DONE 2026-12-22 loop iteration 0446Z**):
    renderPlan/renderStructuredSummary/renderReinjection/
    renderProofReport echoed fields whole, rows uncapped, all
    threw on null (renderProfileEntry deliberately excluded —
    codegen, truncation would corrupt source). Proven live on
    03d98b1 (10K fields; plan 10 waves x 10 steps, others 1K
    rows): plan 165,089,737 chars, summary 50,025,089,
    reinjection 20,013,177, proof 50,100,772; 10K-row probe
    OOM-killed. Fix PROVISIONAL: identifier 512, prose 2,048
    (plan title 512/kind 128/lane 256/note+joined lists 1,024;
    intent/narrative 8,192; reinjection body 262,144 + total
    budget 1,048,576), rows 100/section (children 25/step),
    truncation/omission named, normal output byte-identical,
    already-marked text un-re-truncated, hostile shapes render.
    Post-fix same inputs: 2,800,037 / 1,068,418 / 1,048,770 /
    459,764; nulls render 54/173/177/2,024. Brand inventory
    regenerated. Proof: +5 tests
    ra/tests/plan-compaction-proof-render-bounds.test.ts
    registered offline; negative control pre-fix worktree 1
    pass / 4 fail; neighbours workflows/compaction/packs/brand
    75/0; full ra temp-HOME offline list 5,535 pass / 2 fail (421
    files) — 2 known pack-inventory temp-HOME env (solo
    real-HOME 7/0) -> effective 5,537/0; anubis offline list
    507 pass / 2 skip / 0 fail (49 files); measured proof
    `docs/assets/w1m-plan-compaction-proof-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface; CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: memory/mentor/plan render bounds**
    (**DONE 2026-12-22 loop iteration 0516Z**):
    renderMemoryGuidance/renderMentorPrompt/renderMentorGuidance/
    renderPlan (plan-mode) echoed fields whole into agent context,
    rows uncapped, all threw on null, hostile plan width defeated
    line slices. Proven live on a11e09c (10K fields, 1K rows):
    memory 20,047,378, prompt 70,070,986, guidance 50,046,288,
    unstructured 10,022,242, plan 92,196 (width 1e9: 20,237 for
    one step). Fix PROVISIONAL: identifier 512, prose 4,096
    (headroom over upstream builder/parser caps; verified
    solution keeps 2,000, patch preview keeps 1,500, both now
    named), items 1,024, rows 100/section (failed strategies
    25x512, reasons joined 1,024), plan status 128/step rows
    100/width clamped [20,200] NaN->72, truncation/omission
    named, normal output byte-identical, already-marked text
    un-re-truncated, hostile shapes render. Post-fix same
    inputs: 31,503 / 1,044,106 / 557,972 / 114,449 / 14,784
    (width 1e9: 751); nulls render 343/842/244/232. Brand
    inventory regenerated. Proof: +4 tests
    ra/tests/memory-mentor-plan-render-bounds.test.ts registered
    offline; negative control pre-fix worktree 2 pass / 2 fail;
    neighbours escalation/experience/plan 67/0; full ra
    temp-HOME offline list 5,538 pass / 3 fail (422 files) — 2
    known pack-inventory temp-HOME env + 1 offline-drift timeout
    flake under concurrent load (both solo real-HOME 10/0) ->
    effective 5,541/0; anubis offline list 507 pass / 2 skip /
    0 fail (49 files); measured proof
    `docs/assets/w1m-memory-mentor-plan-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface; CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: last-run/history render bounds**
    (**DONE 2026-12-22 loop iteration 0546Z**):
    formatLastRun/formatRaSummary/formatResultLine/formatTimings/
    formatRaTimings/formatLaneLine/formatIntentLine/
    formatPreferLine/formatShow/formatRaFiles (anubis last-run)
    + formatHistory echoed stages/models/files/hosts/intent/cwd/
    timings whole, rows uncapped, hostile shapes threw. Proven
    live on 46f79f8 (10K fields, 100 rows, 20 history runs):
    lastRun 6,022,381, summary 12,064,285, files 1,020,495,
    timings 2,001,197, result 4,030,579, history 60,218,103
    (100K x 1K rows: lastRun alone 600,222,181). Fix
    PROVISIONAL: field 512, items 100, status 128, history 100
    runs x per-run lists 25x256, task previews keep 80/60 with
    truncation named, omission named, normal output
    byte-identical, already-marked text un-re-truncated,
    hostile shapes render, formatShow index clamped. Post-fix
    same inputs: 341,263 / 682,735 / 57,821 / 113,797 /
    226,984 / 474,326. Brand inventory regenerated. Proof:
    +4 tests anubis/tests/last-run-history-render-bounds.test.ts
    registered offline; negative control pre-fix worktree
    1 pass / 3 fail; neighbours last-run/history 15/0;
    anubis offline list 511 pass / 2 skip / 0 fail (50 files);
    full ra temp-HOME offline list 5,538 pass / 3 fail
    (422 files) — 2 known pack-inventory temp-HOME env + 1
    daemon SSE cap flake under concurrent load (solo real-HOME
    both files 24/0) -> effective 5,541/0; measured proof
    `docs/assets/w1m-last-run-history-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface (anubis cost/providers/context/endpoint/
    discovery/lanes/pings/quota/validation renders, diagnostics
    file field, formatProviderReported observedAt);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: provider/ops render bounds** (**DONE
    2026-12-22 loop iteration 0616Z**): formatReport/
    formatSessionUsage/formatCost (cost), formatProviders +
    candidateModels hostile config (capability), formatContext,
    formatEndpointFailure, formatDiscovery, formatLanes,
    formatPings, formatProfile, formatQuota/quotaHealth,
    formatAssignments, formatRaHome, formatRaStatus,
    formatValidationErrors echoed config/store/provider fields
    whole, rows uncapped, hostile shapes threw; shared cap
    helpers now in anubis truncate.ts. Proven live on 511a32c
    (10K fields x 100 rows): discovery 102,021,449, assignments
    3,020,379, pings 3,001,145, session usage 2,003,119,
    validation 2,001,125, report 1,002,819. Fix PROVISIONAL:
    field 512 (sub-fields 128/32/60/70, composed usage 65,536,
    lane/intent lines 2,048), rows 100, nested lists 25x256,
    totals/counts over ALL rows, truncation/omission named,
    normal output byte-identical (diff vs 511a32c worktree),
    already-marked text un-re-truncated, non-finite cost reads
    "cost unknown". Post-fix same inputs: 865,449 / 90,119 /
    167,345 / 113,919 / 111,925 / 58,219. Proof: +4 tests
    anubis/tests/provider-ops-render-bounds.test.ts registered
    offline; negative control pre-fix 0 pass / 1 fail (helpers
    absent); neighbours 104/0 across 11 files; anubis offline
    list 515 pass / 2 skip / 0 fail (51 files); full ra temp-HOME offline list 5,538 pass / 3 fail
    (422 files) — 2 known pack-inventory temp-HOME env + 1
    brand-inventory drift (regen --write, solo real-HOME both
    files 19/0) -> effective 5,541/0;
    brand inventory regen; measured proof
    `docs/assets/w1m-provider-ops-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface (ra-env URL renders, ui formatBox, diagnostics
    file field, formatProviderReported observedAt, tui renders);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: env/box/tui/diag render bounds** (**DONE
    2026-12-22 loop iteration 0646Z**): formatRaEnv URLs,
    formatBox title/content (pad amplification), hostTag/
    preferLine, renderStageProgress/renderTaskComplete,
    formatDiagnostics file/severity/line, formatProviderReported
    observedAt echoed whole, hostile shapes threw, NaN/Infinity
    rendered as numbers. Proven live on 145d734 (10K fields):
    task-complete 13,004,031, box pad case 10,035,016, box
    1,020,715, diagnostics 1,065,751, stage 120,163, ra-env
    40,151, preferLine 10,050, provider-reported 10,041. Fix
    PROVISIONAL: field 512 (host 256, observedAt 128, severity
    32), box lines 4,096 x 200, stages 100, meta lines 2,048,
    truncation/omission named, normal output byte-identical
    (diff vs 145d734 worktree, 27 cases), already-marked text
    un-re-truncated (crafted marked mega-fields >8,192 no longer
    bypass), non-finite provider numbers never render;
    renderSplash passes its env to preferLine (hermeticity).
    Post-fix same inputs: 53,860 / 8,527 / 422,587 / 112,210 /
    6,811 / 2,111 / 348 / 211. Proof: +4 tests
    ra/tests/env-box-tui-diag-render-bounds.test.ts registered
    offline; negative control pre-fix 1 pass / 3 fail;
    neighbours 90/0 across 9 files; anubis offline list 515
    pass / 2 skip / 0 fail (51 files); full ra temp-HOME offline list 2 chunks 5,543 pass / 2 fail —
    2 known pack-inventory temp-HOME env (solo real-HOME 7/0)
    -> effective 5,545/0 (prior 5,541 + 4 new);
    brand inventory regen; measured proof
    `docs/assets/w1m-env-box-tui-diag-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface (remaining unbounded renders — audit
    ra/src/tui + commands/doctor/band renders next);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: tui markdown/chrome render bounds**
    (**DONE 2026-12-22 loop iteration 0716Z**): renderMarkdown/
    renderTable/wrap/truncateVisible, buildHeader/buildStatusLine/
    buildHookStrip/buildInputLabel/workspaceLabel/shortModel/
    spinnerFrame/contextPctFromLive, renderSplashFrame,
    renderImageBlock echoed model/config/store fields unwrapped or
    uncapped, hostile shapes threw, NaN spinner rendered
    "undefined", Infinity image size rendered. Proven live on
    89bdea8 (10K fields): md list 100 items 1,001,399 chars at
    width 100, quote 1,001,099, code block width 1e6 = 2,000,029,
    negative width threw, table 1,000 cols 38,009 / 10,000 rows
    80,039, narrow header 40,010, hook max 1e9 rendered all 1,000
    firings, input label 20,005, workspace label 30,008, image
    20,120, splash W x H loop uncapped. Fix PROVISIONAL: width
    clamps [10,512] (truncateVisible [0,1024]), every markdown line
    type wraps to width incl. hard-split overlong tokens (total
    lines proportional to input — scrollback legitimate, per-line
    width is the bound), code lang 32, table rows 200 / cols 32,
    chrome fields 512 (glyphs 32), hook rows 100, splash 512x256,
    image path 512, truncation/omission named, normal output
    byte-identical (diff vs 89bdea8, 23 cases). Post-fix: md lines
    <= width, code 1,053, table cols 1,271 / rows 1,683, header 60,
    hooks 101 lines, image 1,228. Proof: +4 tests
    ra/tests/tui-markdown-chrome-render-bounds.test.ts registered
    offline; negative control pre-fix 1 pass / 3 fail; neighbours
    148/0 across 9 files; anubis offline list 515 pass / 2 skip /
    0 fail (51 files); full ra temp-HOME offline list 2 chunks 5,547 pass / 2 fail — 2 known pack-inventory temp-HOME env -> effective 5,549/0 (prior 5,545 + 4 new);
    brand inventory regen; measured proof
    `docs/assets/w1m-tui-markdown-chrome-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface (commands/doctor/band + overlays/explorer/app
    renders); CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: tui overlays/explorer render bounds**
    (**DONE 2026-12-22 loop iteration 0746Z**): every overlay
    renderer (menu/shortcuts/onboarding/setup/skills/skill-view/
    skill-new/import/paste/previews/PromptUp) and explorer
    (renderExplorer/renderRightPane/flattenTree/parseWebResults)
    trusted caller screen dims, so hostile dims sized megabyte
    frames; menu base/entries, trustLines, PromptUp changes,
    skill body, explorer wrap/flatten/parse were uncapped, and
    skills selected=NaN threw. Proven live on 90bb223 (10K fields,
    1e6 dims): menu 10,062,028 chars, shortcuts 24,999,963 /
    1,000,000 rows, onboarding 19,000,037. Fix PROVISIONAL:
    clampScreenW/H [10,512]x[8,256] in tui/read-bounds, fit 1024,
    menu entries 256 + base truncated to screen, trustLines 16,
    changes 100/body 2,000, skill body 1,000 rendered lines named,
    wrapPlain/wrapBodyLine hard-split + caps, explorer field
    truncation, flatten depth 64/rows 20,000, web parse 200.
    Post-fix: menu 256 rows/135,577 chars, shortcuts 256/11,481,
    onboarding 255/8,446, max line <=512. Proof: +4 tests
    ra/tests/tui-overlays-explorer-render-bounds.test.ts registered
    offline; negative control pre-fix crash + OOM-killed hostile
    run; neighbours 156/0 across 8 files; anubis offline 515 pass / 2 skip /
    0 fail (51 files); full ra temp-HOME offline 2 chunks 5,551 pass /
    2 fail — 2 known pack-inventory temp-HOME env -> effective
    5,553/0 (prior 5,549 + 4 new); brand inventory regen;
    measured proof
    `docs/assets/w1m-tui-overlays-explorer-render-bounds.txt`.
    No UI surface changed, no screenshots. Residual: next W1-m
    audit surface (commands/doctor/band + app/native renders);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: commands/doctor/band + app/native render
    bounds** (**DONE 2026-12-22 loop iteration 0816Z**):
    listStoresText, swarm list, skillDetail/normalizeSkills,
    paletteItems/searchPalette/skill+session entries, doctor
    user-theme names + summarizeDoctor failures, band
    laneBandStates/bandIntelligenceOf/buildBand trusted hostile
    rows/fields/dims. Proven live on 78e8186 (5,000 rows, 100K
    fields): stores 1,000,655,093 chars, skillDetail 200,003,
    paletteItems 1,400,555, search limit Infinity = 5,000 rows,
    doctor names 33,915, lanes 5,000, band intelligence 700,123,
    buildBand 400,033 + NaN elapsed. Fix PROVISIONAL: identifier
    512 / prose 2,048 / rows 100 (plugins/swarm/doctor failures) /
    skills+palette rows 1,000 / search limit 400 / lanes 16 /
    kinds 32 / theme names 8; non-finite band numbers 0/null;
    hostile doctor shapes no longer throw; truncation/omission
    named, action payloads intact, normal output byte-identical.
    Proof: +5 tests
    ra/tests/commands-doctor-band-native-render-bounds.test.ts
    registered offline; negative control pre-fix fails (missing
    formatSwarmList export); neighbours 191/0 across 10 files;
    anubis whole-dir 524 pass / 5 skip / 0 fail (53 files); full ra
    temp-HOME offline 2 chunks 6,114 pass / 2 skip / 3 fail (2 known
    pack-inventory temp-HOME env + 1 unidentified under crew
    contention, count basis differs from prior 5,553 effective —
    re-verify next iteration); brand inventory regen; measured
    proof `docs/assets/w1m-commands-doctor-band-native-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: commands/index inline listings
    (diff files/team presets/boards), next W1-m audit surface;
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: commands/index inline listing render
    bounds** (**DONE 2026-12-22 loop iteration 0846Z**):
    /diff checkpoint files, /team presets, /board boards, /replay
    list, files-written joins (again/full-dev/critics), fallback
    notes, /verify lines, /context candidates, stage chain,
    /doctor capture, reply echoes (lang/ls/diff rel/connect url/
    again cwd/skill+custom+unknown names/model/team). Proven live
    on 08c8440: /diff list 5,000x100K = 1,000,065,003 chars.
    Fix PROVISIONAL: identifier 512 / prose 2,048 / rows 100
    (replay 200, stages 32, doctor capture 500); truncation/
    omission named, normal output byte-identical, action payloads
    untouched. Proof: +3 tests
    ra/tests/commands-index-render-bounds.test.ts registered
    offline; neighbours 164/0 across 11 files; full ra temp-HOME
    offline chunk1 3,465 pass / 2 skip / 2 fail (known
    pack-inventory temp-HOME env), chunk2 2,652 pass / 1 fail (brand-inventory drift, regen --write, solo green) -> effective 6,118 pass / 2 skip / 0 fail excluding the 2 known env fails; anubis not re-run this iteration (ra-only change); measured proof
    `docs/assets/w1m-commands-index-render-bounds.txt`. No visible
    surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface;
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts inline listing render bounds**
    (**DONE 2026-12-22 loop iteration 0916Z**): ra team list/mail,
    ra trust --list, ra auth list rendered disk/config rows whole
    uncapped (same hostile shape as commands/index). Fix
    PROVISIONAL in cli-output.ts formatters: identifier 512 / rows
    100 (mail 200); truncation/omission named, normal output
    byte-identical, --json untouched. Auth apiKey verified already
    redacted upstream (literal config key renders <redacted> text
    + --json) — no secret echo. Proof: +3 tests
    ra/tests/cli-listing-render-bounds.test.ts registered offline;
    neighbours 50/0 across 4 files; full ra temp-HOME offline
    chunk1 3,465 pass / 2 skip / 2 fail (known pack-inventory
    temp-HOME env), chunk2 2,656 pass / 0 fail -> effective 6,121
    pass / 2 skip / 0 fail excluding known env (prior 6,118 + 3);
    anubis not re-run (ra-only change); brand inventory regen;
    measured proof `docs/assets/w1m-cli-listing-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts bench/
    pack/hooks/skills inline joins); CONFIG_FILE_MAX_BYTES owner
    call (director-gated).
  - [x] **W1-m residual: cli.ts bench/pack/hooks/skills inline
    joins + listing render bounds** (**DONE 2026-12-22 loop
    iteration 0946Z**): bench list/controls/harvest/plan/summary/
    transitions, manifest+protocol error/drift/arms/paired joins,
    pack list/init/show/validate/proof-inventory, hooks
    list/validate/test (+error joins), skills list/show
    (+known-names join) rendered disk/config rows whole uncapped.
    Fix PROVISIONAL in cli-output.ts formatters: identifier 512 /
    prose 2,048 / rows 100, nested per-row joins 10 rows;
    truncation/omission named, normal output byte-identical,
    --json untouched; skill body left whole (requested content).
    Proof: +4 tests
    ra/tests/cli-bench-pack-hooks-skills-render-bounds.test.ts
    registered offline; neighbours 241/0 across 9 files; full ra
    temp-HOME offline chunk1 3,477 pass / 2 fail (known
    pack-inventory temp-HOME env), chunk2 2,088 pass / 1 fail
    (board-feverbug source pin moved with formatter, fixed, solo
    29/0) -> effective 5,566 pass / 0 fail excluding known env
    (split/list verified identical to offline-tests.txt; prior
    6,121 baseline not reproduced under this split — exact
    measured numbers stand); anubis not re-run (ra-only change);
    brand inventory regen; measured proof
    `docs/assets/w1m-cli-bench-pack-hooks-skills-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    mcp/harness/legion/workflow/session inline joins);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts mcp/harness/legion/workflow/session
    inline joins + listing render bounds** (**DONE 2026-12-22 loop
    iteration 1016Z**): session show/import, mcp skills list/files
    (+refused joins, approve/show headers), mcp tasks list/ticket,
    harness resolve/arms-problems/ablate/defaults-diff/apply+revert
    proposal, legion tools/run-results, workflow list/validate/runs
    (+run summary) rendered disk/config/server rows whole uncapped.
    Delegated formatMcpRows + formatSessionSummaries already bounded
    prior slices — proven by test, not churned. Fix PROVISIONAL in
    cli-output.ts formatters: identifier 512 / prose 2,048 / rows
    100, nested per-row joins 10 rows; truncation/omission named,
    normal output byte-identical, --json untouched; requested bodies
    (mcp skill content, session export, task collect result) left
    whole. Proof: +5 tests
    ra/tests/cli-mcp-harness-legion-workflow-session-render-bounds.test.ts
    registered offline; neighbours 218/0 across 15 files; full ra
    temp-HOME offline chunk1 3,183 pass / 2 fail (known
    pack-inventory temp-HOME env), chunk2 2,387 pass / 1 fail
    (model-switch-parity source pin moved with formatter, fixed,
    solo 29/0 with new file) -> effective 5,571 pass / 0 fail
    excluding known env (split 214+213=427 list lines verified);
    anubis not re-run (ra-only change); brand inventory regen;
    measured proof
    `docs/assets/w1m-cli-mcp-harness-legion-workflow-session-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (delegated
    harness formatters: matrix formatProfile/List, resolved-config,
    smoke/audit/iterate reports, workflow renderPlan, mcp debug);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts skills import/export/remove inline
    render bounds** (**DONE 2026-12-22 loop iteration 1046Z**):
    delegated harness formatters named in the 1016Z residual
    (matrix formatProfile/List, resolved-config, smoke/audit/
    iterate, workflow renderPlan, mcp debug) were already bounded
    in prior slices — audited, not churned. Remaining inline
    surface: skills remove plan/result + import/export results
    rendered disk-controlled name/description/dir/problem/
    provenance/scripts/tampered/underneath/warnings whole
    uncapped (old shape 400,837,107 chars at 100K fields x 1,000
    rows). Fix PROVISIONAL in cli-output.ts formatters:
    identifier 512 / prose 2,048 / rows 100, scripts join 10,
    confirm prompt bounded; truncation/omission named, normal
    output byte-identical, --json untouched. Proof: +6 tests
    ra/tests/cli-skills-import-export-remove-render-bounds.test.ts
    registered offline; neighbours 30/0 across 3 files; full ra
    temp-HOME offline chunk1 (240 list lines) 3,491 pass / 2 skip
    / 2 fail (known pack-inventory temp-HOME env) — chunk2 not
    run inside the iteration clock under fleet load, no full
    green claimed; anubis not re-run (ra-only change); brand
    inventory regen; measured proof
    `docs/assets/w1m-cli-skills-import-export-remove-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    remaining inline renders e.g. init doctor failing-id join,
    demo verify lines); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: cli.ts bench-run/init-doctor/verify inline
    render bounds** (**DONE 2026-12-22 loop iteration 1116Z**):
    bench-run + coder-first score/transition loops, init doctor
    failing-id join, and all five verify lines.join sites
    (verify/demo/again/run/task) rendered disk/runner rows whole
    uncapped. Fix PROVISIONAL in cli-output.ts formatters:
    identifier 512 / prose 2,048 / rows 100, coder-first groups
    nested-capped 10; truncation/omission named, normal output
    byte-identical, --json untouched. Proof: +5 tests
    ra/tests/cli-bench-run-init-verify-render-bounds.test.ts
    registered offline; neighbours 38/0 across 7 files; full ra
    temp-HOME offline chunk1 (240 list lines) 3,491 pass / 2 skip
    / 2 fail (known pack-inventory temp-HOME env), chunk2 (240)
    2,649 pass / 1 fail (brand-inventory drift, regen, solo 12/0)
    -> effective 6,141 pass / 2 skip / 0 fail excluding known env;
    anubis not re-run (ra-only change); measured proof
    `docs/assets/w1m-cli-bench-run-init-verify-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    remaining inline renders e.g. hybrid summary reason/skipped
    lines, bench manifest dry-run lines); CONFIG_FILE_MAX_BYTES
    owner call (director-gated).
  - [x] **W1-m residual: cli.ts hybrid summary/manifest dry-run inline
    render bounds** (**DONE 2026-12-22 loop iteration 1146Z**):
    hybrid non-measurement reason lines + skipped-newer-run loop and
    bench manifest dry-run headless/would-run/refusal lines rendered
    disk/task-file fields whole uncapped; adjacent hybrid/manifest
    flag echoes, resume lane, run rows line, catch error messages
    likewise. Fix PROVISIONAL in cli-output.ts formatters
    (formatHybridSkippedCli/formatManifestDryRunCli) + boundCliText:
    identifier 512 / prose 2,048 / rows 100; truncation/omission
    named, normal output byte-identical, --json untouched. Proof:
    +4 tests ra/tests/cli-hybrid-manifest-render-bounds.test.ts
    registered offline (incl. wiring negative control); neighbours
    42 pass + brand-inventory drift regen (solo 12/0); full ra
    temp-HOME offline chunk1 (240 list lines) 3,491 pass / 2 skip /
    2 fail (known pack-inventory temp-HOME env, solo real-HOME 7/0),
    chunk2 (241) 2,653 pass / 1 fail (5s timeout flake in prior
    mcp/harness bounds test, solo 5/0) -> effective 6,145 pass /
    2 skip / 0 fail excluding known env + flake; anubis not re-run
    (ra-only change); measured proof
    `docs/assets/w1m-cli-hybrid-manifest-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    remaining inline renders e.g. bench protocol/external lines);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts bench protocol/external inline
    render bounds** (**DONE 2026-12-22 loop iteration 1246Z**):
    protocol plan header (runId/lane/seed, seed flag feeds runId),
    dry-run rows-file --out path line, unknown subcommand/arm argv
    echoes, and bench/external-bar/protocol/external catch errors
    rendered whole uncapped; delegated formatProtocolReport /
    formatExternalBar(Evaluation) already bounded, untouched. Fix
    PROVISIONAL in cli-output.ts formatters
    (formatProtocolPlanHeaderCli/formatProtocolRowsFileCli) +
    boundCliText: identifier 512 / prose 2,048; truncation named,
    normal output byte-identical, --json untouched. Proof: +4 tests
    ra/tests/cli-protocol-external-render-bounds.test.ts registered
    offline (incl. wiring negative control); neighbours 80/0 across
    6 files; full ra temp-HOME offline chunk1 (241 list lines)
    3,502 pass / 2 skip / 2 fail (known pack-inventory temp-HOME
    env, solo real-HOME 7/0), chunk2 (241) 2,646 pass / 2 fail
    (brand-inventory drift, regen, solo 12/0; 5s timeout flake in
    prior mcp/harness bounds test, solo 5/0) -> effective 6,152
    pass / 2 skip / 0 fail excluding known env + flake; anubis not
    re-run (ra-only change); measured proof
    `docs/assets/w1m-cli-protocol-external-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    remaining inline renders); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: cli.ts session/mcp inline render bounds**
    (**DONE 2026-12-22 loop iteration 1316Z**): sessions --switch
    id/cwd, session subcommand/target/--at/--to/--from/fork/redo/
    delete echoes + rewind/import catch errors, and mcp subcommand/
    server/--env/auth echoes + config/skills/tasks/add catch errors
    rendered whole uncapped (argv- and disk-fed). Fix PROVISIONAL
    boundCliText at each site: identifier 512 / prose+cwd 2,048;
    truncation named, normal output byte-identical, --json
    untouched. Proof: +4 tests
    ra/tests/cli-session-mcp-render-bounds.test.ts registered
    offline (spawned hostile 100k argv session+mcp+show truncated,
    normal echoes unchanged, wiring negative control); scoped
    neighbours 12/0 across 3 files; full ra temp-HOME offline
    chunk1 (242 list lines) 3,506 pass / 2 skip / 3 fail, chunk2
    (241) 2,645 pass / 2 fail (one 5s timeout flake shown) ->
    6,151 pass / 2 skip / 5 fail total (= prior effective 6,152
    + 4 new); known classes solo-verified: pack-inventory
    temp-HOME env green real-HOME, brand-inventory drift regen
    solo 12/0; remaining fails load flakes, not re-proven solo
    inside clock — no effective-zero claim; anubis not re-run
    (ra-only change); measured proof
    `docs/assets/w1m-cli-session-mcp-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    remaining inline renders e.g. harness/legion/pack/hooks/skills
    unknown-subcommand + catch echoes, warm/update/trust paths);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts remaining inline render bounds**
    (**DONE 2026-12-22 loop iteration 1346Z**): harness/legion/
    pack/hooks/skills unknown-subcommand + usage/flag/positional
    echoes and catch errors (incl. bare pack/hooks/skills catches,
    harness audit/iterate, legion task/pack/record), warm model/
    keep_alive/error, trust dir, update git error/pull output/dir
    rendered whole uncapped (argv- and disk-fed). Fix PROVISIONAL
    boundCliText at each site: identifier 512 / prose+path 2,048;
    truncation named, normal output byte-identical, --json
    untouched. Proof: +5 tests
    ra/tests/cli-remaining-render-bounds.test.ts registered
    offline (spawned hostile 100k argv all five unknown-subcommand
    + ablate/legion-format/skills-list truncated, normal echoes
    unchanged, wiring negative control incl. bare-catch count);
    full ra temp-HOME offline chunk1 (242 list lines) 3,507 pass /
    2 skip / 2 fail, chunk2 (242) 2,651 pass / 1 fail -> 6,158
    pass / 2 skip / 3 fail raw; all 3 known classes solo-verified
    (pack-inventory temp-HOME env real-HOME 7/0, brand-inventory
    drift regen solo 12/0) -> effective 6,161/2/0; anubis not
    re-run (ra-only change); measured proof
    `docs/assets/w1m-cli-remaining-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes), no
    screenshots. Residual: next W1-m audit surface (cli.ts
    workflow/again/run/task bare catches + remaining inline
    renders e.g. catalog/security/workflow unknown-subcommand);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts workflow/again/run/task bare
    catches + security/catalog inline render bounds**
    (**DONE 2026-12-22 loop iteration 1416Z**): all four bare
    catches (workflow/again/run/task) plus fatal handler,
    security/catalog/plugins/permissions/usage/provider errors,
    workflow unknown-subcommand/show/new/run/progress, again cwd,
    run flag/model/session/image/plan/schema/denial echoes,
    lang/doctor/daemon-port/launch echoes rendered whole
    uncapped (argv-/disk-fed). Fix PROVISIONAL boundCliText at
    each site: identifier 512 / prose+path 2,048; truncation
    named, normal output byte-identical, --json untouched.
    Proof: +4 tests
    ra/tests/cli-workflow-run-render-bounds.test.ts registered
    offline (spawned hostile 100k workflow/security/run/lang/
    doctor/usage echoes truncated, normal unchanged, bare-catch
    count 0 negative control; prior remaining-bounds pin updated
    4->0); scoped new+remaining 9/0; full ra temp-HOME chunk1
    3,519 pass/2 skip/2 fail + chunk2 2,599/1 fail = 6,118/2/3
    raw (chunk2 fail brand-inventory drift, regen solo 12/0;
    pack-inventory solo real-HOME 7/0 — same known classes as
    1346Z slice); anubis 524 pass/5 skip/0; measured proof
    `docs/assets/w1m-cli-workflow-run-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    cli.ts inline renders e.g. undo/diff/history/cost/web/daemon
    listings + renderPlan/format* delegated renders);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts undo/diff/web/daemon inline
    render bounds** (**DONE 2026-12-22 loop iteration 1446Z**):
    audit found history (HISTORY_RENDER_RUNS_MAX), cost
    (RENDER_ITEMS_MAX) and delegated renderPlan (plan-mode +
    workflow boundPlanRender) already bounded — pinned as
    evidence in test. Genuinely unbounded: web/daemon host/url/
    token-path echoes, undo restored/deleted/refused rows+fields,
    diff file/reason, checkpoints id+rows, export --out, plus
    adjacent agents-new path, bench summary/run --run/--resume/
    --adapter echoes, github-install target, plugin-validate
    target/issues/digest. Fix PROVISIONAL boundCliText identifier
    512 / prose+path 2,048, rows 100 with named omission;
    truncation named, normal output byte-identical, --json
    untouched. Proof: +4 tests
    ra/tests/cli-undo-diff-web-daemon-render-bounds.test.ts
    registered offline (spawned hostile 100k bench/plugin argv
    truncated, normal echoes + empty history/cost/checkpoints/
    undo unchanged, wiring negative control, delegated-bounds
    evidence); scoped new 4/0; full ra temp-HOME chunk1 3,223
    pass/2 fail + chunk2 2,383 pass/2 fail = 5,606/4 raw, all
    solo-verified/fixed (pack-inventory real-HOME 7/0,
    brand-inventory regen 12/0, tmp-leak 5/0 after rmSync fix
    to new test); anubis not re-run (ra-only change); measured
    proof `docs/assets/w1m-cli-undo-diff-web-daemon-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    cli.ts delegated format* renders e.g. status/lanes/providers/
    models/env/ping/which/intelligence/experience result text);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli.ts delegated format*/result-text
    render bounds** (**DONE 2026-12-22 loop iteration 1516Z**):
    audit found status core (formatRaStatus), env, lanes, ping
    (formatPings), providers (formatProviders/formatProfile),
    cost (formatReport), last-run formats and intelligence
    observe/journal/provider-health/hardware delegated formatters
    already bounded — pinned as evidence in test. Genuinely
    unbounded: which baseURL/model rows/error, models config ids/
    model+notable rows/wanted/probe errors, intelligence show
    tier/budget/verification/health text + registry rows + argv/
    error echoes, experience record fields/joins + list/search
    rows + argv/export-path echoes, cli status harness/lane
    lines. Fix PROVISIONAL identifier 512 / prose+path 2,048,
    rows 100 (nested joins 10) with named omission; truncation
    named, normal output byte-identical, --json untouched,
    training-export JSONL body left whole (requested content).
    Proof: +5 tests
    ra/tests/cli-delegated-render-bounds.test.ts registered
    offline (hostile 100k fields x 150 rows, normal record/status/
    env/lanes byte-identical pins, spawned status/env/lanes/
    providers + hostile intelligence/experience argv, wiring
    negative control, already-bounded evidence); scoped new 5/0;
    full ra temp-HOME chunk1 2,940 pass/2 fail + chunk2 2,671
    pass/2 fail = 5,611/4 raw, all solo-verified/fixed
    (brand-inventory regen + harness timeout solo 17/0,
    pack-inventory real-HOME 7/0); anubis 524 pass/5 skip/0 fail;
    measured proof `docs/assets/w1m-cli-delegated-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    cli.ts delegated renders e.g. team formatTeam/formatLayered,
    config result text, usage inline lines); CONFIG_FILE_MAX_BYTES
    owner call (director-gated).
  - [x] **W1-m residual: cli team/config/usage render bounds**
    (**DONE 2026-12-22 loop iteration 1546Z**): audit found team
    formatTeam, layered formatLayered, board formatBoard, config
    formatConfigShow/Path/Validate and usage formatProviderReported
    already bounded — pinned as evidence in test. Genuinely
    unbounded: config result text (runConfigCommand argv echoes,
    edit key/value/file/warnings join, editConfigValue and
    --config override error echoes), usage inline lane/resetSource/
    capSource, team/agents argv echoes + agents/moa/team/swarm/
    sandbox catch error, help small/BIG model echoes. Fix
    PROVISIONAL identifier 512 / prose+path 2,048 / warning rows
    100 with named omission; truncation named, normal output
    byte-identical, data/--json and written config value whole.
    Proof: +4 tests
    ra/tests/cli-team-config-usage-render-bounds.test.ts registered
    offline (hostile 100k argv/value/warnings, normal edit/bogus/
    team/board byte-identical pins, spawned usage/config/team/
    agents/help, wiring negative control, already-bounded
    evidence); scoped new 4/0; full ra temp-HOME chunk1 2,944
    pass/2 fail + chunk2 2,671 pass/2 fail = 5,615/4 raw
    (chunk2 both pack-inventory temp-HOME, chunk1 brand-inventory/
    timeout class as prior slice; brand-inventory regen solo
    16/0 with new file, pack-inventory real-HOME solo 7/0); anubis
    524 pass/5 skip/0 fail; measured proof
    `docs/assets/w1m-cli-team-config-usage-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    cli.ts delegated renders e.g. swarm/sandbox/catalog result
    text); CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli swarm/sandbox/catalog render bounds**
    (**DONE 2026-12-22 loop iteration 1616Z**): audit found swarm
    formatSwarm/formatSwarmList, agents formatCatalog
    category/description/rows + searchAgentCatalog, sandbox exec
    stdout/stderr (100k tail + named notes, requested output) and
    cli catalog counts/error already bounded — pinned as evidence.
    Genuinely unbounded: sandbox argv echoes (action/--mode/
    --network/unknown option), sandbox status workspace cwd + exec
    label, swarm argv/target echoes (--concurrency value, unknown
    option/action, unexpected argument, tasks-file path/reason),
    swarm onProgress task/worktree/model/status/error, formatCatalog
    role cell. Fix PROVISIONAL identifier 512 / path+prose 2,048;
    truncation named, normal output byte-identical, data/--json
    whole. Proof: +5 tests
    ra/tests/cli-swarm-sandbox-catalog-render-bounds.test.ts
    registered offline (hostile 100k argv/cwd/manifest/catalog,
    normal byte-identical pins, spawned sandbox/swarm/agents,
    wiring negative control, already-bounded evidence); scoped
    new 5/0; full ra temp-HOME chunk0 3,587 pass/3 fail + chunk1
    2,033 pass/1 fail = 5,620/4 raw (pack-inventory temp-HOME x2,
    drift + cli-mcp-harness 5s-timeout class; solo reruns 8/0 +
    pack real-HOME 7/0); anubis 515 pass/2 skip/0 fail; measured
    proof `docs/assets/w1m-cli-swarm-sandbox-catalog-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    delegated renders e.g. setup/doctor/init result text);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli setup/doctor/init render bounds**
    (**DONE 2026-12-22 loop iteration 1646Z**): audit found doctor
    formatDoctorSummary, init formatInitReport and cli-output
    formatInitDoctorCli already bounded — pinned as evidence.
    Genuinely unbounded: anubis setupSummary host/name/models/
    choice + uncapped rows + hostile-shape throws, ra setup log
    echoes (host/name/label/subnet/scan progress/skipped reason/
    config path/small model/warnings) + uncapped found/target
    rows, doctor --fix lane/config-path/error echoes, cli
    validateFlags unknown-flag/unexpected-argument argv echoes
    (setup/doctor/init surface). Fix PROVISIONAL identifier 512 /
    path+prose 2,048 / rows 100; truncation/omission named,
    normal output byte-identical, result/--json data whole.
    Proof: +5 tests
    ra/tests/cli-setup-doctor-init-render-bounds.test.ts
    registered offline (hostile 100k summary/scan/argv, normal
    byte-identical pins, spawned setup/doctor/init, doctor --fix
    wiring negative control, already-bounded evidence); scoped
    new+setup 22/0; full ra temp-HOME chunk0 3,533 pass/2 skip/
    3 fail + chunk1 2,608 pass/0 fail = 6,141/3 raw (pack-inventory
    temp-HOME x2 + offline-list-drift 5s-timeout class; solo
    reruns drift 3/0, pack real-HOME 7/0); anubis 524 pass/5 skip/
    0 fail; measured proof
    `docs/assets/w1m-cli-setup-doctor-init-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    delegated renders e.g. completions/selfcheck/demo result
    text); CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: completions/selfcheck/demo render bounds**
    (**DONE 2026-12-22 loop iteration 1716Z**): audit found
    completions static scripts, selfcheck delegates (pings/which/
    lanes/models/last-run lines) and cli verify-line renders
    already bounded — pinned as evidence. Genuinely unbounded:
    verifyLastRun error/path echoes + uncapped file rows (proven
    520,645,091 chars) + hostile-shape throws, formatSelfcheck/
    models/which/pingAll cfg+env shape throws, notableRegex
    hostile config regex (100,006 / 562,785-char sources), cli
    demo cwd echo. Fix PROVISIONAL prose 2,048 / rows 100 /
    notable token 128x100; truncation/omission named, omitted
    files ok=false (not verified), normal output byte-identical,
    result/--json data whole. Proof: +6 tests
    ra/tests/cli-completions-selfcheck-demo-render-bounds.test.ts
    registered offline (hostile 100k, normal byte-identical pins,
    spawned completions/selfcheck, demo wiring negative control,
    already-bounded evidence); scoped new+verify+ping 15/0; full
    ra temp-HOME chunk0 3,899 pass/2 skip/2 fail + chunk1 2,248
    pass/1 fail = 6,147/3 raw (pack-inventory temp-HOME x2 +
    brand-inventory drift, regen applied; solo reruns 19/0);
    anubis 524 pass/5 skip/0 fail; measured proof
    `docs/assets/w1m-cli-completions-selfcheck-demo-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface (remaining
    delegated renders e.g. again/history/result text);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli again/history/result render bounds**
    (**DONE 2026-12-22 loop iteration 1746Z**): audit found
    formatHistory/formatResultLine/formatLastRun and again
    cwd/error/lane/intent already bounded — pinned as evidence.
    Genuinely unbounded/silent: again task 120-char preview
    silent truncation, journal formatJournalRecord kind/level
    whole (200,035 chars) + raw scalars + null throw,
    provider-health null-row throw + latencyMs whole (100,104),
    experience verifiedSolution silent 300 slice +
    reinforcements raw, router resolveAll null-config throw,
    stage-progress preview silent 200 slice. Fix PROVISIONAL
    identifier 512 / preview caps kept, truncation named,
    normal output byte-identical, --json data whole. Proof:
    +7 tests
    ra/tests/cli-again-history-result-render-bounds.test.ts
    registered offline (hostile 100k, normal byte-identical
    pins, spawned history/result/roles/last, again wiring
    negative control, already-bounded evidence); scoped new
    7/0, related 50/0; full ra temp-HOME chunk0 3,538 pass/
    2 skip/2 fail + chunk1 2,615 pass/2 fail = 6,153/4 raw
    (pack-inventory temp-HOME x2 + brand-inventory drift,
    regen applied + cli-mcp-harness 5s-timeout class; solo
    reruns 19/0 + 5/0); anubis 524 pass/5 skip/0 fail;
    measured proof
    `docs/assets/w1m-cli-again-history-result-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface
    (remaining delegated renders e.g. warm/status delegates);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: cli warm/status delegate render bounds**
    (**DONE 2026-12-22 loop iteration 1816Z**): audit found cli
    warm/status echoes, formatRaStatus fields + usage delegate
    cap, formatReport rows/fields and lane state already bounded
    — pinned as evidence. Genuinely unbounded/throwing:
    profileSummary candidateId/selectionReason echoed a hostile
    model id whole (proven 200,528 chars) + hostile shapes threw,
    buildReport null usage/entry threw and string/NaN counters
    passed whole into status/cost --json, keepAliveMs non-string
    raw TypeError + absurd digits Infinity (JSON null in warm
    body), warmOllama hostile model/env raw TypeErrors. Fix
    PROVISIONAL identifier 512 / prose 2,048; truncation named,
    normal output byte-identical, --json data whole (harness
    summary capped inside). Proof: +7 tests
    ra/tests/cli-warm-status-render-bounds.test.ts registered
    offline (hostile 100k, normal byte-identical pins, spawned
    status/warm, wiring negative control, already-bounded
    evidence); scoped new 7/0; full ra temp-HOME chunk0 3,539
    pass/2 skip/2 fail + chunk1 2,622 pass/1 fail = 6,161/3 raw
    (pack-inventory temp-HOME x2 solo real-HOME 7/0,
    brand-inventory drift regen solo 12/0); anubis 524 pass/
    5 skip/0 fail; measured proof
    `docs/assets/w1m-cli-warm-status-render-bounds.txt`.
    No visible surface changed (caps only bite hostile sizes),
    no screenshots. Residual: next W1-m audit surface
    (remaining delegated renders e.g. summary/timings + cost
    delegates); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: cli summary/timings + cost delegate
    bounds** (**DONE 2026-12-22 loop iteration 1846Z**): audit
    found formatRaSummary/formatRaTimings/formatTimings fields+
    rows and formatReport/formatSessionUsage rows already
    bounded — pinned as evidence. Genuinely throwing/dishonest
    in cost delegates: priceFor/isFree/tagModel hostile model
    raw TypeErrors, priceOverridesFromConfig null config threw,
    setPriceOverrides hostile map threw later / NaN-Infinity
    prices, estimateCost string/NaN/Infinity/negative counters
    NaN/Infinity/negative cost (JSON null), formatReport/
    formatSessionUsage overflowing or non-finite totals printed
    $Infinity or silent 0 undercount, addUsage null ledger /
    hostile entry threw, recordChatUsage hostile model/usage/
    approx/session threw or wrote junk rows. Fix: shape-normalize
    at delegate boundary, hostile counters read 0, absurd cost
    saturates finite (PROVISIONAL), unknown totals named
    "cost unknown", normal output byte-identical, --json data
    whole. Proof: +7 tests
    ra/tests/cli-summary-timings-cost-render-bounds.test.ts
    registered offline (hostile 100k, normal byte-identical
    pins, spawned summary/timings/cost, wiring negative control
    2 pass/5 fail pre-fix, already-bounded evidence); scoped
    new+cost neighbours 91/0; full ra temp-HOME chunk0 3,635 pass/2 fail (pack-inventory temp-HOME x2, known class; rerun identical after VM reboot wiped first log) + chunk1 2,019 pass/0 fail = 5,654/2 raw by size-split halves; anubis full 524 pass/5 skip/0 fail; measured proof
    `docs/assets/w1m-cli-summary-timings-cost-render-bounds.txt`.
    No visible surface changed (guards only bite hostile
    shapes), no screenshots. Residual: next W1-m audit surface
    (remaining delegated renders e.g. env/lanes/providers/
    models delegates); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: cli env/lanes/providers/models delegate
    bounds** (**DONE 2026-12-22 loop iteration 1916Z**): audit
    found env/lanes/providers/models top renders already bounded
    — pinned as evidence. Genuinely throwing/dishonest in the
    delegates behind them: pickForJob null config raw TypeError,
    hostile router/job NaN scores + 100k job echo + unbounded
    chain, modelMaxContext/usableContext/tableContext/modelKind
    non-string model TypeErrors, contextPolicy Infinity/NaN/
    string values passed through (Infinity windows via model
    overrides/server_cap/provider context, NaN watermarks),
    formatContext printed ctx 9.7e+304K, ContextLedger hostile
    window/policy/messages/usage NaN budget + throws,
    assessLocalContextFloor null input threw + 100k model/detail
    echoed in reason. Fix: shape-normalize at delegate boundary,
    token counts saturate CONTEXT_TOKENS_MAX 16Mi PROVISIONAL,
    junk map entries dropped, unknown job reads chat, normal
    output/routing byte-identical. Proof: +6 tests
    ra/tests/cli-env-lanes-providers-models-delegate-bounds.test.ts
    registered offline (hostile 100k, normal byte-identical
    pins, spawned env/lanes/providers, negative control 0/1
    pre-fix + live probe throws, already-bounded evidence);
    neighbours 104/0 (9 files); full ra offline temp-HOME
    5,657 pass/5 fail — pack-inventory temp-HOME x2 + brand
    drift (regen) + 2 contention 5s timeouts, all solo green
    real-HOME (15/0 + 12/0) -> effective 5,662/0 (447 files);
    anubis full 524 pass/5 skip/0 fail (53 files), offline list
    515/2skip/0; measured proof
    `docs/assets/w1m-cli-env-lanes-providers-models-delegate-bounds.txt`.
    No visible surface changed (guards only bite hostile
    shapes), no screenshots. Residual: next W1-m audit surface
    (remaining delegated renders e.g. ping/which/quota/profile
    delegates); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: cli ping/which/quota/profile delegate
    bounds** (**DONE 2026-12-22 loop iteration 1946Z**): audit
    found ping/which/formatQuota/formatProfile top renders
    already bounded — pinned as evidence. Genuinely throwing/
    dishonest in the delegates behind them: quotaKey/
    markExhausted/exhaustedUntil/clearExhausted null/non-string
    raw TypeErrors, 100k provider key + hostile-store reason
    echoed whole, string `until` stored and returned as string
    (exhausted ~forever), 1e308 until giant minutes-left,
    isQuotaError null-prototype TypeError, array store accepted;
    profileFor/scoreModel/rankForJob null/non-string TypeErrors,
    bogus job undefined/NaN scores, NaN localBonus NaN scores,
    100k candidates ranked whole; pingUrl/pingCloud null
    name/url TypeErrors, pingAnthropic null env TypeError.
    Fix: shape-normalize at delegate boundary, quota key cap
    512, minutes-left saturates 525,600 (1y), rank candidates
    cap 4,096, unknown job reads chat (all PROVISIONAL), normal
    output byte-identical. Proof: +4 tests
    ra/tests/cli-ping-which-quota-profile-delegate-bounds.test.ts
    registered offline (hostile 100k, normal byte-identical
    pins, spawned ping/which, negative control 1 pass/3 fail
    pre-fix, already-bounded evidence); neighbours 67/0
    (7 files); anubis offline 515/2skip/0, anubis full
    524/5skip/0 (53 files); ra offline split-run 5,628 pass/4 fail raw (3 contention 5s timeouts + brand-inventory drift regen; solo re-run 32/0) -> effective 5,632/0 (445 files); measured proof
    `docs/assets/w1m-cli-ping-which-quota-profile-delegate-bounds.txt`.
    No visible surface changed (guards only bite hostile
    shapes), no screenshots. Residual: next W1-m audit surface
    (remaining delegated renders, e.g. intelligence/experience
    delegates); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: intelligence/experience delegate bounds**
    (**DONE 2026-12-22 loop iteration 2016Z**): top renders
    already bounded; delegates behind them threw raw TypeErrors
    (estimateModelFit/detectHardware hostile probes,
    classifyComplexity, resolveIntelligence/levelForModel/
    endpointClassForModel/policyFromIntelligence null,
    buildIntelligenceSnapshot null journal/resolved/registry,
    ExperienceStore search/recordVerified/exportTraining null)
    or rendered dishonest values (fmtBytes NaN/negative/null/
    1e308 exponent GiB, NaN failureHistory signal, negative
    search limit slicing). Fix: shape-normalize at delegate
    boundary — fmtBytes unknown + TiB/PiB/EiB scale capped
    >9999 EiB, fit bytes saturated at MAX_SAFE_INTEGER, null
    config = local-first defaults (cloudAuthorized=false),
    named ExperienceError refusals, search limit cap 1,000,
    snapshot absent renders absent (all PROVISIONAL), normal
    output byte-identical. Proof: +4 tests
    ra/tests/cli-intelligence-experience-delegate-bounds.test.ts
    registered offline (hostile shapes, normal byte-identical
    pins, negative control 0 pass/4 fail pre-fix); neighbours
    45 pass/1 contention timeout (observability solo 6/0
    settled); anubis full 524 pass/5 skip/0 (53 files); full
    ra offline list NOT run this iteration (clock) — prior
    effective 5,632/0 + 4 new = 5,636 expected, unproven;
    measured proof
    `docs/assets/w1m-cli-intelligence-experience-delegate-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    routeIntelligence core null input/resolved (needs designed
    deny/default, next W1-m surface); CONFIG_FILE_MAX_BYTES
    owner call (director-gated).
  - [x] **W1-m residual: routeIntelligence core null/hostile
    bounds** (**DONE 2026-12-22 loop iteration 2046Z**): core
    threw raw TypeError/RangeError on null input/resolved,
    partial resolved (no tiers), null tier slots, non-string
    task/role/candidates, NaN/1e308 now, hostile registry
    record (string pass@1), throwing registry/journal, hostile
    ledger; worse, a bogus mode string fell through every
    policy check so external candidates were not rejected
    (cloud authorized by malformed shape), and the complexity
    file-mention regex backtracked quadratically on huge word
    runs (100k chars ~17s). Fix (PROVISIONAL deny/default):
    shape-normalize at boundary — absent/malformed resolved =
    local-first defaults, unrecognized mode = local-first with
    cloud authorization stripped, cloudAuthorized only literal
    true under a valid mode, tier/budget/minPassAt1 sanitized,
    candidates string-filtered+capped 256, task capped 100k
    (complexity regex scan 8k, taskChars honest), failures/
    context/est capped, privacy case-insensitive sensitive,
    registry unreadable = unmeasured (scores clamped 0..1),
    unreadable lane pacing denies by name (never routes
    unpaced), journal sink failure keeps in-memory record;
    candidatePolicyRejection/recordDuty/recordProviderFailure
    same guards; normal decision byte-identical (reason +
    journal inputs pinned). Proof: +5 tests
    ra/tests/routing-engine-core-bounds.test.ts registered
    offline (hostile shapes, normal pin, negative control
    1 pass/4 fail pre-fix); neighbours 46/0 + router-lanes
    20/0 + usage-lanes/journal/router-fallback 46/0; anubis
    full 524 pass/5 skip/0 (53 files); full ra offline NOT
    run this iteration (clock) — prior expected 5,636 + 5
    new = 5,641 expected, unproven; measured proof
    `docs/assets/w1m-routing-engine-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    routeWork/scarab core null shapes (next W1-m surface);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: routeWork/scarab core null/hostile
    bounds** (**DONE 2026-12-22 loop iteration 2116Z**):
    routeWork threw raw TypeError on null input/candidates
    string/ledger null/state throws/state null, routed UNPACED
    on NaN ledger state, and queued waitMs 1e308/waitUntil null
    on hostile capped state; paceWave threw on null/mixed
    cells and null ledger; recordScarabEvidence threw on null
    input/tools string/journal null/throws;
    classifyDeterministic was safe only by RegExp coercion
    with an unbounded scan. Fix (PROVISIONAL deny/default):
    unreadable routeWork input/ledger state denies by name
    (never unpaced), only literal "leverage" spends the
    leverage lane (bogus/case-variant work class = volume
    least-privilege), candidates string-filtered+capped 256,
    now/estTokens sanitized, ledger state validated
    (uncapped cap-0+Infinity remaining still routes);
    paceWave malformed cells/ledger refuse by name (dropping
    a cell would under-pace), saturating estimate sums;
    scarab non-string/oversize never deterministic,
    implementation veto scans the whole task while signals
    scan 8k, record sanitizes tools and survives a
    throwing/absent journal; LanePacingError constructor
    sanitized; normal decisions byte-identical. Proof: +9
    tests ra/tests/router-scarab-core-bounds.test.ts
    registered offline (134 expects, negative control
    1 pass/8 fail pre-fix); neighbours router-lanes+
    intelligence-routing+routing-engine-core+router-fallback+
    usage-lanes 82/0; anubis full 524 pass/5 skip/0
    (53 files); full ra offline NOT run this iteration
    (clock) — prior expected 5,641 + 9 new = 5,650
    expected, unproven; measured proof
    `docs/assets/w1m-router-scarab-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    lanes/usage-lanes core null shapes (laneForModel/
    classForRole/attributeUsage/record hostile args, next
    W1-m surface); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: lanes/usage-lanes core null/hostile
    bounds** (**DONE 2026-12-22 loop iteration 2146Z**):
    laneForModel threw raw on Symbol/throwing-toString,
    classForRole on null/number; attributeUsage threw on
    null record/missing bucket and NaN/string/negative
    counts poisoned buckets; laneWindowsFromConfig threw
    raw on null/circular/Symbol (not named LaneConfigError)
    and shared mutable defaults; LaneLedger state threw
    raw on hostile lane, NaN `now` WIPED the live pacing
    window (1000->2 tokens), huge now RangeError'd;
    recordHint null model exhausted the volume lane;
    recordGatewayCaps persisted "__proto__" lane;
    fmtResetIn NaN rendered "NaNh NaNm". Fix (PROVISIONAL
    deny/default): non-string model/role/tier = volume
    least-privilege, pattern scan capped 512; attribute
    counts sanitised saturating; config hostile =>
    fresh defaults or named LaneConfigError; unknown lane
    named refusal (never pace by wrong lane), invalid now
    falls back to ledger clock, unknown model/unreadable
    usage/hints record/exhaust nothing, hostile caps/ctor
    degrade field-wise in-memory; normal behaviour
    byte-identical. Proof: +11 tests
    ra/tests/lanes-usage-core-bounds.test.ts registered
    offline (110 expects, negative control 3 pass/8 fail
    pre-fix); neighbours 75/0; anubis full 524 pass/
    5 skip/0 (53 files); full ra offline RUN: 5,689/6
    of 5,695 pre-close-out — 4 load timeouts green scoped
    (20/0), brand-inventory regen'd green, tmp-leak
    pre-existing offenders (2 earlier W1-m files) fixed
    to tmp tracker green scoped; post-fix 5,695/0
    expected, full re-run unproven (clock); measured
    proof `docs/assets/w1m-lanes-usage-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    decision-lane/cache-routing/effort-knee core null
    shapes (next W1-m surface); CONFIG_FILE_MAX_BYTES
    owner call (director-gated).
  - [x] **W1-m residual: decision-lane/cache-routing/
    effort-knee core null/hostile bounds** (**DONE
    2026-12-22 loop iteration 2216Z**): throwing getters/
    null req crashed decision lane, DECISION_THRESHOLDS
    mutable (routing=0 poison accepted p=0.01), token
    sums overflowed Infinity; truthy atCacheBoundary
    "false" waved mid-prefix switches through, Symbol/
    null crashed switch/fingerprint/classify/turnEffort,
    bogus effort base capped to low; isKneeLevel
    "toString"/"__proto__" true via prototype `in`
    (junk levels entered $/task table), kneeLabel NaN
    "$NaN/task". Fix (PROVISIONAL deny/default): frozen
    thresholds + own-key lookup, option/id/fixture caps,
    refuse-by-name unreadable shapes, boolean-true-only
    boundary/explicit/leverage/passed, saturating sums,
    Set level membership, rejected-by-name table rows;
    normal behaviour byte-identical. Proof: +12 tests
    ra/tests/decision-cache-knee-core-bounds.test.ts
    registered offline (77 expects, negative control
    2 pass/10 fail pre-fix); neighbours 86/0 (brand
    inventory regen'd); anubis full 524 pass/5 skip/0
    (53 files); full ra offline not run (clock),
    5,707/0 expected unproven; measured proof
    `docs/assets/w1m-decision-cache-knee-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    lane/compaction core null shapes (next W1-m surface);
    CONFIG_FILE_MAX_BYTES owner call (director-gated).
  - [x] **W1-m residual: lane/compaction core null/hostile
    bounds** (**DONE 2026-12-22 loop iteration 2246Z**):
    null/non-string text, hostile env (non-string RA_LANE,
    throwing getter), empty/numeric model pins (empty pin
    beat small_model), null config, and a pushed "bash" in
    ASSISTANT_TOOLS crashed/poisoned the lane core; a huge
    single token backtracked quadratically in FILE_TOKEN_RE
    (16K chars 622ms, 262K hung); compaction plan/extract/
    assemble/reinjection/prune threw on null shapes, NaN
    threshold folded anyway, cap=0 returned 1 rule / every
    error (slice(-0)), string filesWritten/editedFiles
    char-split into fake paths, throwing toString escaped
    the policy refusal, section/policy registries accepted
    pushed poison. Fix (PROVISIONAL deny/default): unreadable
    = empty/auto/done-only-read-only, only non-empty string
    model names count, scan cap 65,536 + segment-bounded
    regex, frozen registries, NaN threshold never folds,
    caps clamp (0 means 0, NaN default), array-of-strings
    only; normal behaviour byte-identical. Proof: +12 tests
    ra/tests/lane-compaction-core-bounds.test.ts registered
    offline (90 expects, negative control 0 pass/12 fail
    pre-fix); neighbours 111/0, brand inventory regen'd
    12/0; full ra offline 6,231 pass/2 skip/3 fail (505
    files) — all 3 timing flakes under fleet load, scoped
    re-run 20/0; anubis full 524 pass/5 skip/0 (53 files);
    measured proof
    `docs/assets/w1m-lane-compaction-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    permission/escalation core null shapes (next W1-m
    surface); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: permission/escalation core
    null/hostile bounds** (**DONE 2026-12-22 loop iteration
    2316Z**): bogus permission value + autoApprove granted,
    string persisted grants char-split into single-letter
    tool/prefix grants, bogus approval-surface decision
    counted as allow, NaN escalation cap was unlimited, NaN
    failing-tests evidence passed verification, string ignore
    patterns silently missed exclusions, null shapes threw
    raw across permission/approvals/escalation cores,
    TOOL_VERBS/PERMISSION_MODES/APPROVAL_CHOICES accepted
    pushed poison. Fix (PROVISIONAL deny/default): unreadable
    = ask/deny/exclude-all/empty, only exact allow decisions
    and exact-true approvals grant, unreadable config/role =
    done-only read-only, hostile parent/whitelist/rules
    narrow, invalid mode = ask, controller unreadable cap =
    0, unreadable verification evidence fails; normal
    behaviour byte-identical. Proof: +14 tests
    ra/tests/permission-escalation-core-bounds.test.ts
    registered offline (148 expects, negative control
    0 pass/14 fail pre-fix); neighbours 102/0, brand
    inventory regen'd 12/0; full ra offline INCOMPLETE at 23:44Z hard clock (1,314 pass/0 fail banked when stopped; next iteration re-verify);
    anubis full 524 pass/5 skip/0 (53 files); measured proof
    `docs/assets/w1m-permission-escalation-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    hooks/tool-execution core null shapes (next W1-m
    surface); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: hooks/tool-execution core
    null/hostile bounds** (**DONE 2026-12-22 loop iteration
    2346Z**): blocking:0 hook block ignored (grant), string
    command char-split spawn, decision:123 silent allow,
    registries/subsets/presets accepted pushed poison
    (critic+"bash"), string pool items char-split, null role
    = full tool set, null shapes threw raw across
    hooks/execution/tool-set/tool-subsets. Fix (PROVISIONAL
    deny/default): unreadable = block/deny/empty/named
    refusal, only exact-false blocking is observer, only
    exact shadow withholds power, unreadable matcher fires
    the gate, garbage protocol = cannot-check failed-closed,
    frozen registries, caps clamp/default; normal behaviour
    byte-identical. Proof: +13 tests
    ra/tests/hooks-tool-execution-core-bounds.test.ts
    registered offline (139 expects, negative control
    0 pass/13 fail pre-fix); neighbours 191/0, brand
    inventory regen'd 12/0; full ra offline on combined
    tree (e1d4241 + slice, satisfies prev incomplete
    1,314/0 re-verify) 5,740 pass/6 fail (456 files) — all
    6 timing/version-drift flakes, scoped re-runs 40/0 +
    5/0; anubis full 524 pass/5 skip/0 (53 files);
    measured proof
    `docs/assets/w1m-hooks-tool-execution-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    tools/index.ts file-tool core null shapes (next W1-m
    surface); CONFIG_FILE_MAX_BYTES owner call
    (director-gated).
  - [x] **W1-m residual: tools/index.ts file-tool core
    null/hostile bounds** (**DONE 2026-12-23 loop iteration
    0016Z**): empty cwd resolved into the process cwd
    (escape grant), edit new:null wrote literal "null",
    destinationApproved:1 moved, NaN alreadyAttached
    defeated the image cap, plain array sniffed as PNG,
    hostile accounting threw after writes landed, truthy
    credential opt-in / throwing getters raw-threw, null
    shapes raw-threw across read/write/edit/multi/apply/
    previews/glob/grep/lsp/todo/mentions. Fix (PROVISIONAL
    deny/default): unreadable = named refusal/empty/deny,
    only exact-true approval + string-array credential
    opt-in grant, hostile fingerprints refuse mutation
    (reads served), accounting throw-safe; normal
    behaviour byte-identical. Proof: +13 tests
    ra/tests/file-tool-core-bounds.test.ts registered
    offline (126 expects, negative control 0 pass/13 fail
    pre-fix); neighbours 148/0 (14 files), brand
    inventory regen'd 12/0; full ra offline 5,758 pass/
    1 fail (457 files) — sole fail tmp-leak pin on the
    new test file, fixed, scoped re-run 18/0; anubis
    full 524 pass/5 skip/0 (53 files); measured proof
    `docs/assets/w1m-file-tool-core-bounds.txt`.
    No visible surface changed, no screenshots. Residual:
    tools/index.ts bash/background/test + web core null
    shapes (next W1-m surface); CONFIG_FILE_MAX_BYTES
    owner call (director-gated).
  - [x] **W1-m residual: tools/index.ts bash/background/
    test + web core null/hostile bounds** (**DONE
    2026-12-23 loop iteration 0046Z**): null ctx/command
    raw-threw, background bash with null ctx STARTED a
    job in the process cwd, numeric TEST target coerced
    into the shell command, poll echoed a 100k-char id
    whole, null query/env/url/id + throwing env getters
    raw-threw, numeric API key sent as credential,
    NaN/negative web timeouts collapsed to 1 ms abort.
    DEFECT fixed: TUI !cmd called toolBash(cmd, ctx)
    swapped, always errored. Fix (PROVISIONAL
    deny/default): unreadable = named refusal, no
    command/job/test/fetch; only exact strings run,
    exact "kill" kills, poll id echo capped 512, web
    timeouts resolve/clamp (300 s ceiling); normal
    behaviour byte-identical. Proof: +10 tests
    ra/tests/bash-web-tool-core-bounds.test.ts
    registered offline (52 expects, negative control
    1 pass/9 fail pre-fix); neighbours 107/1 (brand
    drift, regen'd 12/0) across 10 files; full ra
    offline 5,764 pass/5 fail (458 files), all 5
    contention 5 s timeouts, settled rerun 30/0 ->
    effective 5,769/0; anubis full 524 pass/5 skip/0
    (53 files); measured proof
    `docs/assets/w1m-bash-web-tool-core-bounds.txt`.
    No visible surface changed, no screenshots.
    Residual: agent.ts tool-dispatch core null shapes
    (next W1-m surface); CONFIG_FILE_MAX_BYTES owner
    call (director-gated).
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
- [x] Board session transcript viewer: **DONE 2026-12-13 (loop iteration):** starter "Your past conversations" (first-user-words preview, plain dates/counts, Read it) + advanced sessions Read buttons + Ctrl+K "Read a past conversation", one shared panel (plain You/RA/Setup-note vs raw roles+chars, search-inside + role filter with honest Showing X of Y, long-message collapse, Esc/focus-return). `GET /api/session-transcript?id=` via `ra/src/server/transcript.ts`: vibeguard redaction counted+shown, caps labelled (newest 200 msgs / 20k chars per msg / 400k total, `omittedMessages` + per-message `truncated`), id matched exactly against store scan never as path, unknown/hostile 404 by name, DOM via textContent only. Approval prompt inside Board already landed queue #1. +23 board-transcript tests (registered in offline-tests.txt), full ra/tests 1894/0 (135 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-{starter,starter-narrow,advanced}-2026-12-13.png` (scripted fixture session with fake secret redacted in-frame, labelled; crew eyeball provisional). Residual: starter meta raw-path residual closed same day (queue item below); no live director session read yet.
- [x] Board: workflow run launcher from starter mode: **DONE 2026-12-13 (loop iteration):** starter "Saved workflows" cards + advanced Workflows section (raw lanes/budgets/scopes/file) + Ctrl+K entry, one shared launcher (`ra/src/server/board-workflow.ts`). Safety contract: list (broken files named, empty teaching state; listing loads modules to read plans — labelled in UI, same trust as CLI/hooks) → plan preview in plain words (steps, write scopes, commands, honest cost class, no fake numbers) issuing a one-time approval token bound to the plan hash (10-min expiry) → launch re-loads + re-checks hash, so deny/expiry/changed plan run nothing; hostile names 404 by name never as path; inputs capped/re-validated; pack + pack-inventory binding. Practice (recorded, no models/no model cost, tool/check steps still real) is starter default, Real (live) explicit — PROVISIONAL; broker forced `ask` threaded through workflow runner into live agent steps (per-tool asks park on the page, 15-min deny), Stop denies+cancels, one Board job at a time across composer+workflows (409, approval kept), snapshots/progress/result redacted+capped+labelled, session recorded. +29 board-workflow tests (scripted executor+loader, recorded lane — no real workflow TS or model spend in tests), full ra/tests 1923/0 (136 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-launcher{,-narrow}-2026-12-13.png` (real shipped list + review-change preview, nothing launched; crew eyeball provisional). Residual: director's first real launch is the live proof; Stop cannot interrupt a command already running (result states what happened); starter card descriptions are workflow authors' own words (jargon possible).
- [x] PromptUp per-project prompt memory: **DONE 2026-12-13 (loop iteration):** project-root `AGENTS.md` (else `RA.md`, first-found like rules.ts; root only PROVISIONAL — agent already gets the full chain) conventions extracted deterministically (`extractConventions` in promptup.ts, fs+redaction in promptup-project.ts), relevance-ranked, ≤6 folded under labelled `## Project conventions (from AGENTS.md)` + teaching note quoting each line; wired CLI (`--cwd`/`--no-project`), Board `/api/promptup` (daemon cwd, no client path), TUI `/promptup` (opts.cwd). Hostile pins: missing file byte-identical, huge capped 32 KiB + labelled, binary/malformed skipped by name, secrets vibeguard-redacted (+ key=value assignments) before inclusion, user-words-win conflicts noted, `..` root refused (CLI exit 2), symlink escape refused, idempotent, polish dropping conventions rejected. +21 tests (promptup-project, registered offline-tests.txt), full ra/tests 1965/0 (bun-reported 140 files; 137 test files on disk — counting differs from dispatch baseline 1923/136, delta beyond +21 is discovery, not new tests), anubis 394/5skip/0; screenshots `docs/assets/ra-board-promptup-project{,-narrow}-2026-12-13.png` (fixture project AGENTS.md with fake secret redacted in-frame, labelled; crew eyeball provisional).
- [x] Board undo wired up: **DONE 2026-12-13 (loop iteration):** starter undo panel + advanced latest-checkpoint undo + Ctrl+K "Undo the last change" via preview → one-time confirm token (`ra/src/server/board-undo.ts`; bound to checkpoint id + current/snapshot hashes, 10-min expiry; changed/stale/expired/replayed/denied restores nothing, each named), per-file plain statuses with real +/− counts, busy 409 while a Board run/workflow is active (approval kept), token-only confirm (client can never name path/cwd/checkpoint). Hostile-manifest hardening in `checkpoint.ts` for Board + CLI alike: traversal/absolute/backslash entries, hostile checkpoint ids, store escapes and any symlinked component refused by name (PROVISIONAL: even inward links refuse); absent files deleted on restore (`ra undo` gained it + restored/removed/refused/remaining report); raw-byte snapshots (binary round-trips, labelled); display cap 100 / inspect cap 2,000 labelled. Older checkpoints view/diff-only (newest-first, PROVISIONAL). +28 board-undo tests (registered offline), full ra/tests 2051/0 (143 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-undo-{starter,starter-narrow,advanced}-2026-12-13.png` (fixture project, real checkpoint + edited/created/matching files, preview only — nothing undone in-frame; crew eyeball provisional). Residual: director's first real Board undo is the live proof; undo points covering >2,000 files stay terminal-only by design.
- [ ] PromptUp A/B evidence vs raw prompts on bench tasks. Split from the item above 2026-12-13: honest A/B needs live model runs on bench tasks (raw vs PromptUp brief, same model/task/verifier) — recorded/mocked lanes cannot measure prompt quality, and paid model spend is not authorised in the loop; remains queued for a director-approved live lane, no simulated numbers.
- [x] TUI "add a skill from a link" (P9 TUI parity + native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): Board ("Add a skill") and CLI (`ra skills import <https-url>`) can add a skill from a link with a plain-words preview; the TUI can list/read/edit/make/remove but not add, so a TUI user must leave to import. `i` in the skills browser (link form, tab picks personal-vs-project) and `/skills import <https-url> [project|user]` through the EXACT Board import core (`BoardSkillImportManager` preview → one-time token → confirm/deny): plain-words preview (what it does, where it came from, untrusted + secret warnings, collision/replace named, exact folder, short fingerprint), collision needs a second explicit replace preview (force re-preview, never silent), credential links refused un-echoed, busy turn refuses, cancel installs nothing and burns the token. PROVISIONAL confirm rule: `y` only — enter never adds an untrusted skill (same guard as remove). PROVISIONAL landing: read viewer of the added skill. Single-file link only; folder/multi-file stays CLI. *Proof:* hostile pins (credential/http/huge link, recorded-fetcher success/cancel, collision two-step + cancel-at-replace, secret warning redacted in preview, busy, missing core, form keys, narrow render), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer + real core preview, recorded fetcher labelled). **DONE 2026-12-16 (loop iteration; feat `3d17f8c`, close-out audited same day):** `i` link form (tab personal/project) + `/skills import <https-url> [project|user]` + palette entry through the exact Board import core; plain-words preview (what/when, source, untrusted + secret warnings redacted, exact folder, bytes, short fingerprint), collision = second explicit replace preview, credential links refused un-echoed + never fetched, busy refuses, cancel installs nothing and burns the token (deny; burn pinned at core). PROVISIONAL y-only confirm (enter never adds) + read-viewer landing. +20 tests (`ra/tests/tui-skill-import.test.ts`, registered offline; 1 tui-p9 footer pin updated); scoped 165/0 across 7 files (164/1 under crew load, the 1 a 5s render timeout; settled rerun of that file 32/0); full ra offline 3,565 pass / 5 fail / 2 skip across 245 listed files in 8 chunks under load up to ~10 (fails: 2 loop-integration + board-transcript + board-skills-import render timeouts, webfetch TLS under systemd without egress-proxy env — none in this slice; settled rerun of the 4 failed files 158/0 in shell context, no single-run green claimed); anubis 394 pass / 5 skip / 0 fail (42 files). Captures `docs/assets/ra-tui-skill-import-{form,preview,preview-narrow}-2026-12-16.png` + `ra-tui-skills-list-import-2026-12-16.png` (scripted frames, real renderer + real core preview, recorded fetcher labelled; crew eyeball provisional, narrow path wraps mid-word). Residual: single-file link only (folder/multi-file stays CLI); director eyeball = craft gate.
- [x] TUI "add a skill by pasting" (P9 TUI parity + native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): Board ("Add a skill" paste tab) can add a skill from pasted SKILL.md text; the TUI can now add from a link but not from text someone sent in chat/a forum, so a TUI user must save a file and use the CLI or leave to the Board. Paste entry in the skills browser (key TBD in-slice, e.g. `p`) and/or `/skills paste [project|user]` opening a paste-capture step (bracketed paste event, tab picks personal-vs-project, esc cancels) through the EXACT Board import core (`BoardSkillImportManager` preview `kind: "paste"` → one-time token → confirm/deny): same plain-words preview as link import (what/when, "pasted by you just now", untrusted + secret warnings redacted, collision/replace named, exact folder, short fingerprint), collision needs the second explicit replace preview, busy turn refuses, cancel installs nothing and burns the token. Hostile caps before core: pasted text capped at the core SKILL.md byte cap with a plain error (never unbounded buffer), terminal control/escape sequences in pasted text stripped before render and never echoed raw, empty/whitespace paste refuses by name, non-skill text refuses via core validation. PROVISIONAL confirm rule: `y` only — enter never adds an untrusted skill (same guard as link import/remove). PROVISIONAL landing: read viewer of the added skill. Single-file text only; folder/multi-file stays CLI. *Proof:* hostile pins (huge paste cap, escape-sequence paste un-echoed, empty paste, secret warning redacted in preview, collision two-step + cancel-at-replace, busy, missing core, form keys, narrow render), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer + real core preview, fixture paste labelled). **DONE 2026-12-16 (loop iteration; feat `9c79c3d`):** `p` paste-capture step (bracketed paste, tab personal/project, esc cancels) + `/skills paste [project|user]` + palette entry through the exact Board import core (preview kind:"paste" → one-time token → confirm/deny; provenance "pasted in the TUI" via new core `pasteSource` opt, Board default unchanged); same plain-words preview as link import (what/when, "pasted by you just now", untrusted + secret warnings redacted, exact folder, bytes, short fingerprint), collision = second explicit replace preview, busy refuses, cancel installs nothing and burns the token. Hostile caps: over-256KiB paste refused whole at capture and runner (bytes, multibyte counted, never truncated/unbounded), control/escape sequences stripped on capture + before core + in overlay render (never echoed/installed raw), empty/whitespace refuses by name, non-skill via core validation. PROVISIONAL y-only confirm (enter never adds) + read-viewer landing; browser footer width-tiered so p/d stay visible at 100 cols. +20 tests (`ra/tests/tui-skill-paste.test.ts`, registered offline; 1 tui-p9 palette pin updated); scoped 188/0 across 7 files; full ra offline 3,585 pass / 5 fail / 2 skip across 246 listed files in 8 chunks under load up to ~16 (fails: p7-section17a, legion-run, pipeline-stability, run-events, headless-flags — all 5s/60s timeouts, none in this slice; settled rerun of those 5 files 27/1, pipeline-stability 502-advisory timeout again, no single-run green claimed); anubis 394 pass / 5 skip / 0 fail (42 files). Captures `docs/assets/ra-tui-skill-paste-{form,preview,preview-narrow}-2026-12-16.png` + `ra-tui-skills-list-paste-2026-12-16.png` (scripted frames, real renderer + real core preview, fixture paste labelled; crew eyeball provisional, narrow path wraps mid-word). Residual: single-file text only; director's first real TUI paste is the live proof.
- [x] TUI skills browser search/filter (P9 TUI parity + native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): Board skills search and the palette can find a skill by words, but the TUI `/skills` browser is a plain ↑↓ list — with bundled+personal+project skills growing, finding one means scrolling. `/` (or typing) in the browser opens a filter line (plain words, matches name/description/when-to-use, selection clamps to matches, esc clears filter before closing, enter/v/e/d/n/i/p keep working on the filtered selection, empty result teaches + names the way back). Pure reducer over the already-loaded list (no new core, no model call); hostile caps (huge filter text capped, control/escape stripped never echoed, filter never mutates skills). PROVISIONAL: substring match on name+description+when, case-insensitive, no fuzzy ranking (palette already does fuzzy). *Proof:* hostile pins (huge/control filter, no-match state, selection clamp, esc layering, actions on filtered row, narrow render), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer, fixture list labelled). **DONE 2026-12-16 (loop iteration; feat `f7f5fdb`):** `/` or typing a plain letter opens the filter line (`skillBrowserKey`/`filterSkills` pure reducer in `ra/src/tui/native.ts`, overlay filter line + no-match teaching + footer tiers in `overlays.ts`, app wiring with back-state carrying the applied filter so view/edit/remove/new/import/paste return to the filtered list, mouse hits resolve through the filter). Plain words, case-insensitive substring on name+description+when-to-use, selection clamps to matches (keeping the same skill when it still matches), esc clears the filter before closing (typing and applied layers), enter/v/e/d/n/i/p act on the filtered row (n/i/p even at no match), empty result teaches + names the way back. PROVISIONAL: every typed word must match (multi-word AND, mirrors Board search), hyphens/underscores read as spaces, no fuzzy; while the filter line is open letters are filter text and enter applies the filter, then action keys work (so "review" can be typed); typing while browsing starts a fresh filter, `/` reopens the applied one; 200-char cap mirroring Board. Hostile caps: huge filter capped typed+pasted, control/escape/bidi stripped on capture and again in overlay echo (never echoed raw, long filter echoes its tail), filter never mutates skills. +23 tests (`ra/tests/tui-skill-filter.test.ts`, registered offline; 2 narrow footer pins updated for the letters tier), scoped 176/0 across 8 files; full ra offline 3,606 pass / 7 fail / 2 skip across 247 listed files in 8 chunks under load up to ~16 with a VM reboot killing chunk 5 mid-run and chunk 0 timeout-killed on first attempt (chunk 0 settled rerun 465/0; all 7 fails contention timeouts outside this slice, settled rerun of the 6 failed files 79/0, no single-run green claimed); anubis 394 pass / 5 skip / 0 fail (42 files). Captures `docs/assets/ra-tui-skills-filter-{typing,applied,typing-narrow,nomatch}-2026-12-16.png` (scripted frames, real renderer + real reducer, fixture list labelled; crew eyeball provisional). Residual: director first real filtered browse is the live proof; source/path are deliberately not searched (name+description+when only).
- [x] TUI skill detail provenance + usage parity (P9 TUI parity + native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** browser detail pane + read viewer header now state plain-words provenance + real usage through the existing cores (`skillTrustLines` in tui/native.ts over plainImportedSource/plainTampered/plainFileList/plainWhen + skills-usage counts; Board-card/remove-preview wording family): imported from where/when + untrusted/inert-scripts, edited-import flag kept, tamper Heads-up lines (3 named + honest remainder), script files named, bundled built-in wording, hand-written no-import-record honesty, private-file Careful line, Used N times (last used …) / never-used teaches / counts-unavailable never faked. Hostile provenance terminal-sanitised + capped, signed-URL query/full paths/secret names un-echoed; narrow wraps cap-3, tiny heights trim trust before body/footer; narrow viewer footer tier keeps esc back visible. +16 tests (`ra/tests/tui-skill-trust.test.ts`, registered offline), scoped 192/0 across 9 files, full offline 3,626/3/2skip across 248 listed files in 8 chunks (3 timeout fails outside slice, settled rerun of the 3 failed files 88/0, no single-run green claimed), anubis 394/5skip/0; captures `docs/assets/ra-tui-{skills-trust,skill-view-trust,skills-trust-narrow}-2026-12-16.png` (scripted frames, real renderer + loaders, fixture import labelled; crew eyeball provisional). Original queue text: Board skill cards/registry show where a skill came from (imported from where/when, tamper flags, inert scripts) and real usage counts, and the TUI remove preview states them — but the TUI browser detail pane and read viewer show only name/source/description/when, so a TUI user cannot see trust/usage without starting a removal. Surface the same plain-words provenance + usage lines in the browser detail pane and/or read viewer through the existing cores (skills-provenance + skills-usage, real counts only, never-used teaches), hostile names/paths redacted like Board starter, narrow render fits. *Proof:* hostile pins (tampered import flagged, never-used, huge/control provenance text un-echoed, bundled built-in wording, narrow), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer, fixture provenance labelled).
- [x] Board "Read this skill" usage parity (P9 native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** show payload + viewer now state real usage through the skills-usage core (`usage` + `usageAvailable` + `usagePlain` in board-skills-show.ts, shaped at the payload boundary): starter "Used so far — Used N times so far (last used …).", advanced exact total/last date/known surfaces, never-used teaches reading counts nothing, counts-unavailable said plainly and never faked as never-used; reading still records nothing (store byte-identical / never created, pinned). Hostile totals (huge/non-integer/string), control/oversized stamps and unknown surface names un-echoed; hostile store lines skipped; sub-millisecond ISO stamps earn date words; client date regex double-escaped for the template literal (shot-caught, test-pinned). +7 tests (board-skills-show 17/0; scoped 7 files 173/1 timeout outside slice, settled board-skills-import 32/0), full ra offline 3,201/1/0 across 208 listed files in 8 chunks (1 bench-surface timeout outside slice, settled rerun bench 32/0, no single-run green claimed), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skill-show-usage-{starter,starter-narrow,advanced}-2026-12-16.png` (temp-HOME fixture imported tampered skill, 3 recorded uses, leak-asserted, narrow overflow 0; crew eyeball provisional). Original queue text: Board cards/registry and now the TUI detail/read surfaces state real usage counts, but the Board Read viewer (`board-skills-show.ts`) returns provenance without usage — a starter user reading an imported skill cannot see whether it has ever been used without closing back to the card. Add real usage (skills-usage core, starter plain words + advanced exact, never-used teaches, reading still counts nothing) to the show payload + viewer render, hostile names/dates shaped like the TUI trust lines, narrow fits. *Proof:* hostile pins (tampered import + used/never-used, huge/control usage text un-echoed, bundled), scoped + full ra offline + anubis exact numbers, desktop starter + narrow + advanced screenshots (temp HOME fixture, leak-asserted).
- [x] Board advanced skills registry narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** at <=900px each registry row is a stacked card (same DOM/fields/buttons, keyboard order = visual order, column names on `data-label`, header row visually hidden not display:none, actions wrap under their own skill at 2.75rem targets, filtered rows stay hidden, huge name/path/provenance wraps un-clipped) in `ra/src/server/web.ts`. *Proof:* +14 tests `ra/tests/board-skills-registry-narrow.test.ts` (registered in `scripts/offline-tests.txt`); scoped 81/0 across 4 files (baseline 67/0 across 3); full ra/tests **3,194 pass / 1 fail** across 209 files — sole fail WEBSEARCH no-key 5s timeout under load, passes solo in 1.6s (unrelated flake, no green claimed for that run); anubis **394 pass / 5 skip / 0 fail** across 42 files; screenshots `docs/assets/ra-board-skills-registry-{advanced,narrow}-2026-12-16.png` (temp HOME hostile long-name/long-description user skill + 31 bundled, rig-asserted doc+registry overflow 0 at 390px, actions inside viewport; crew eyeball provisional, director eyeball = craft gate). Residual: other advanced tables (harness profiles 11 cols) still sideways-scroll narrow — queued next; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the advanced registry is a 10-column table (Skill/What it does/Source/Uses/Provenance/Path/Read/Edit/Use/Remove) inside a horizontally scrolling section — on a narrow viewport the Read/Edit/Use/Remove actions sit far off-screen right, so an AI-savvy user on a phone-width window must sideways-scroll per row and can lose which skill a button belongs to. Make narrow first-class (stacked rows/cards or sticky skill + actions, same exact fields and buttons, no data dropped, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass identity kept). *Proof:* hostile pins (huge name/path/provenance text wraps un-clipped, tampered + usage lines intact, empty registry), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME fixture, overflow rig-asserted).
- [x] Board advanced harness profiles table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** at <=900px each profile row is a stacked card (same DOM/fields, keyboard order = visual order, column names on `data-label` rendered server-side, header row visually hidden not display:none, profile id leads its card, numeric cells left-align, gate pill + trend sparkline wrap inside the card, huge profile/model text wraps un-clipped, recorded-vs-live trend labelling untouched) in `ra/src/server/web.ts`. *Proof:* +15 tests `ra/tests/board-harness-profiles-narrow.test.ts` (registered in `scripts/offline-tests.txt`; hostile huge id/model, escaped markup, PASS/REFUSED/not-gated, recorded+live trend, empty profiles); scoped 53/0 across 4 files; full ra offline **3,230 pass / 1 fail** across 213 files — sole fail WEBSEARCH no-key 5s timeout under load, settled solo rerun `tools-ra76` 16/0 (unrelated flake, no single-run green claimed); anubis **394 pass / 5 skip / 0 fail** across 42 files; screenshots `docs/assets/ra-board-harness-profiles-{advanced,narrow}-2026-12-16.png` (temp HOME, 119 profiles, rig-asserted doc+section overflow 0 at 390px, Gate/Trend inside viewport, desktop table-row unchanged; crew eyeball provisional, director eyeball = craft gate). Residual: other advanced tables (sessions 6 cols with Transcript action) still sideways-scroll narrow — queued next; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the profiles table is 11 columns (Profile/Model/Tier/Budget/Edit/Repair/Eval/Smoke/Bench pass@1/Trend/Gate) inside a horizontally scrolling region — same narrow defect the skills registry just fixed: Gate and trend sit far off-screen right at phone width and row identity can be lost mid-scroll. Apply the stacked-card pattern (same exact fields/buttons, data-label column names, header visually hidden, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass kept, recorded-vs-live trend labelling untouched). *Proof:* hostile pins (huge profile/model text wraps un-clipped, gate/trend states intact, empty profiles), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME fixture, overflow rig-asserted).
- [x] Board advanced sessions table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** at <=900px each session row is a stacked card (same DOM/fields/buttons, keyboard order = visual order, column names on `data-label` rendered server-side and carried by the client SSE re-render, header row visually hidden not display:none, session id leads its card, numeric cells left-align, Transcript Read action wraps under its own session at 2.75rem target with aria-label + focus key intact, filtered-out rows stay hidden, huge session id/cwd wraps un-clipped, empty sessions state unchanged) in `ra/src/server/web.ts`. *Proof:* +16 tests `ra/tests/board-sessions-narrow.test.ts` (registered in `scripts/offline-tests.txt`; hostile huge id/cwd, escaped markup, transcript aria, harness/default-lane, empty sessions, client-label parity); scoped 125/0 across 6 files; full ra offline **3,247 pass / 0 fail** across 214 files; anubis full **394 pass / 5 skip / 0 fail** across 42 files (offline-list subset 385/2skip/0 across 40); screenshots `docs/assets/ra-board-sessions-{advanced,narrow}-2026-12-16.png` (temp HOME, 3 seeded sessions incl. huge id/cwd, rig-asserted doc+section overflow 0 at 390px, Read button 44px inside viewport, desktop table-row unchanged; crew eyeball provisional, director eyeball = craft gate). Residual: other advanced tables still sideways-scroll narrow — Board past-tasks (8 cols) queued next; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the sessions table is 6 columns (Session/Msgs/Created/cwd/Harness profile/Transcript) inside a horizontally scrolling region — same narrow defect the skills registry (627) and harness profiles (628) just fixed: the Transcript action sits far off-screen right at phone width and row identity can be lost mid-scroll. Apply the stacked-card pattern (same exact fields/buttons, data-label column names, header visually hidden, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass kept). *Proof:* hostile pins (huge session id/cwd text wraps un-clipped, transcript button intact with its aria-label, empty sessions), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME fixture, overflow rig-asserted).
- [x] Board advanced past-tasks table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration):** at <=900px each past-task row is a stacked card (same DOM/fields, keyboard order = visual order, column names on `data-label` rendered server-side and carried by the client SSE re-render, header row visually hidden not display:none, task title leads its card, numeric cells left-align, status pill wraps, huge task text wraps un-clipped, reuse footnote + capped-count note intact, scoped to `#board` so the workflow-compare table sharing the section keeps its layout) in `ra/src/server/web.ts`. *Proof:* +16 tests `ra/tests/board-past-tasks-narrow.test.ts` (registered in `scripts/offline-tests.txt`; hostile huge title, escaped markup, all five status states, reuse/tests exact, footnote + capped note, empty tasks, client-label parity); scoped 115/0 across 6 files; full ra offline **3,262 pass / 1 fail** across 215 files — sole fail sessions-v2 fork 5s timeout under load, settled solo rerun 9/0 (unrelated flake, no single-run green claimed); anubis full **394 pass / 5 skip / 0 fail** across 42 files; screenshots `docs/assets/ra-board-past-tasks-{advanced,narrow}-2026-12-16.png` (temp HOME, 3 seeded tasks incl. long title + done/error + 67% reuse, rig-asserted doc+section+board overflow 0 at 390px, Nodes cell inside viewport, desktop table-row unchanged; crew eyeball provisional, director eyeball = craft gate). Residual: other advanced tables still sideways-scroll narrow — Board MoA proposals/critics (7 cols) queued next; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the Board past-tasks table is 8 columns (Task/Status/Cost/Tokens/Time/Reuse*/Tests/Nodes) inside a horizontally scrolling region — same narrow defect the skills registry (627), harness profiles (628) and sessions (629) just fixed: Tests/Nodes sit far off-screen right at phone width and row identity can be lost mid-scroll. Apply the stacked-card pattern (same exact fields, data-label column names server-rendered + client re-render parity, header visually hidden, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass kept, reuse footnote + capped-count note intact). *Proof:* hostile pins (huge task text wraps un-clipped, status states intact, empty tasks), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME fixture, overflow rig-asserted).
- [x] Board advanced MoA tables narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): the MoA proposals/critics tables are 7 columns (Agent/Model/Status/ms/Tokens/Lane/Note) inside horizontally scrolling regions — same narrow defect the skills registry (627), harness profiles (628), sessions (629) and past-tasks (630) just fixed: Lane/Note sit far off-screen right at phone width, the model cell ellipsises, and row identity can be lost mid-scroll. Apply the stacked-card pattern to both tables (same exact fields, data-label column names server-rendered — MoA has no client re-render, verify — header visually hidden, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass kept, mission + synthesis note intact). *Proof:* hostile pins (huge agent/model/note wraps un-clipped, escaped markup, empty proposals/critics, estimated-tokens labelling intact), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME fixture, overflow rig-asserted). **DONE 2026-12-16 (loop iteration):** both 7-column tables stacked cards at <=900px (`#moa-section` scope, data-label server-rendered — MoA has no client re-render, verified; agent leads, model un-ellipsises/wraps, mission + synthesis note intact, ~… est labelling intact). +16 tests (`ra/tests/board-moa-narrow.test.ts`, registered; hostile huge agent/model/note, escaped markup, empty proposals/critics/boards) + board-p55 pin updated for data-label; scoped 16/0, settled rerun p55+moa+sessions-v2 35/0; full ra offline **3,662 pass / 2 skip / 2 fail** across 256 files (fails: p55 pin since fixed, sessions-v2 fork flake green settled — no green claimed for the full run as-is); anubis **394 pass / 5 skip / 0 fail** across 42 files. Screenshots `docs/assets/ra-board-moa-advanced-2026-12-16.png` + `ra-board-moa-narrow-2026-12-16.png` (temp-HOME fixture, rig: 21/21 labels, td/doc overflow 0 both widths, 0 console errors; crew eyeball provisional). Residual: desktop half-width column still sideways-scrolls the proposals table with very long agent/model (pre-existing, chevron shows); director eyeball = craft gate.
- [x] Board advanced swarm table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): the swarm table is 6 columns (Swarm/Status/Tasks/Ready/Failed/Worktrees) inside a horizontally scrolling region — same narrow defect the skills registry (627), harness profiles (628), sessions (629), past-tasks (630) and MoA (631) just fixed: Failed/Worktrees sit far off-screen right at phone width and row identity can be lost mid-scroll. Apply the stacked-card pattern (same exact fields, data-label column names server-rendered — verify no client re-render — header visually hidden, keyboard order = visual order, focus visible, reduced-motion respected, ink/stone/brass kept). *Proof:* hostile pins (huge swarm id/worktree list wraps un-clipped, escaped markup, empty swarms), scoped + full ra offline + anubis exact numbers, desktop + narrow advanced screenshots (temp HOME/repo fixture, overflow rig-asserted). **DONE 2026-12-16 (loop iteration):** `renderSwarm` cells carry server-rendered `data-label`s (Swarm/Status/Tasks/Ready/Failed/Worktrees; server-rendered only, no client re-render) and a `#swarm-section`-scoped <=900px stacked-card block (627-631 pattern: same DOM/fields, header visually hidden not display:none, keyboard order = visual order, huge id/worktree list wraps un-clipped, ink/stone/brass, reduced-motion/focus untouched). +13 tests (`ra/tests/board-swarm-narrow.test.ts`, registered in offline list; hostile huge id/worktrees, escaped markup, empty swarms/no-worktrees); scoped swarm+moa+p55 **39/0** (baseline 26/0 settled); full ra offline-list **3,288 pass / 4 fail** across 217 files — all 4 are 5s timeouts (daemon list-sessions, session persistence, REPOMAP collect, sessions-v2 fork) under load, none in this slice; settled rerun of those 4 files **38/0**, no green claimed for the full run as-is; anubis **394 pass / 5 skip / 0 fail** across 42 files. Screenshots `docs/assets/ra-board-swarm-advanced-2026-12-16.png` + `ra-board-swarm-narrow-2026-12-16.png` (temp HOME/repo fixture, 2 seeded swarms, rig: 12/12 labels, td/doc overflow 0 both widths, 0 console errors; crew eyeball provisional). Residual: providers table (5 cols) is the next narrow candidate, queued below; director eyeball = craft gate.
- [x] Board advanced providers table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration; feat `f273478`):** at <=900px each provider row is a stacked card (627-632 pattern): same DOM/exact fields incl. unpriced + missing-latency dash honesty, column names on server-rendered `data-label` (Model/Tokens in/Tokens out/Cost/Avg latency; server-rendered only, no client re-render), header visually hidden not display:none, keyboard order = visual order, huge model name wraps un-clipped, ink/stone/brass, reduced-motion/focus untouched. +14 tests (`ra/tests/board-providers-narrow.test.ts`, registered in offline list; hostile huge model, escaped markup in model/configured, empty providers, unpriced/dash); scoped providers+swarm+moa **43/0**; full ra offline-list **3,304 pass / 2 fail** across 218 files — both 5s timeouts under load (daemon list-sessions, sessions-v2 fork), settled rerun of those 2 files **16/0**, no green claimed for the full run as-is; anubis **394 pass / 5 skip / 0 fail** across 42 files. Screenshots `docs/assets/ra-board-providers-advanced-2026-12-16.png` + `ra-board-providers-narrow-2026-12-16.png` (temp HOME usage-ledger fixture, 3 seeded models incl. huge name, rig: 15/15 labels, td/doc overflow 0 both widths, 0 console errors; crew eyeball provisional). Residual: sign-in guard (auth-audit) table is the next narrow candidate, queued below; intelligence tables (min-width 36rem) after that; director eyeball = craft gate.
- [x] Board advanced sign-in guard table narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration; feat `377b701`):** at <=900px each refusal row is a stacked card (627-633 pattern): same DOM/exact fields incl. category + unknown-method honesty, column names on `data-label` (At (UTC)/Refusal/Request/Client) set BOTH server-rendered and in the client re-render (`renderAuthAuditInto`, unlike providers — SSE re-render keeps labels, rig-proven 12/12 after settle), colspan=4 empty row carries no label and leads its card unlabelled, header visually hidden not display:none, keyboard order = visual order, huge path/client wraps un-clipped, ink/stone/brass, reduced-motion/focus untouched. +19 tests (`ra/tests/board-auth-audit-narrow.test.ts`, registered in offline list; hostile huge path/client, escaped markup, empty/null, capped-25 note, client-label + no-innerHTML pins); scoped narrow+audit+providers **49/0** (first scoped run 48/1 on a 5s live-daemon timeout, settled rerun green); full ra offline-list **3,319 pass / 6 fail** across 219 files — all 6 are 5s timeouts outside this slice (daemon list-sessions, session persistence x2, REPOMAP, board narrow-render pins, sessions-v2 fork), settled rerun of the 5 failed files **57/0**, no green claimed for the full run as-is; anubis **394 pass / 5 skip / 0 fail** across 42 files. Screenshots `docs/assets/ra-board-auth-audit-advanced-2026-12-16.png` + `ra-board-auth-audit-narrow-2026-12-16.png` (temp HOME, token daemon, 3 seeded wrong-token refusals incl. huge path, wrong guess absent from page, rig: 12/12 labels, td/doc overflow 0 both widths, 0 console errors; crew eyeball provisional). Residual: intelligence tables (min-width 36rem at narrow) are the next narrow candidate, queued below; director eyeball = craft gate.
- [x] Board advanced intelligence tables narrow viewport (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): **DONE 2026-12-16 (loop iteration; feat `0790277`):** all eight intelligence tables (ladder, escalations, tribunal, budget lanes, memories, success rates, provider health, hybrid bench) are stacked cards at <=900px (627-634 pattern): same DOM/exact fields incl. colspan empty rows unlabelled, dash/unrecorded/uncapped/stale/open honesty, column names on server-rendered `data-label` (no client re-render of this section, so SSE cannot drop labels), header visually hidden not display:none, keyboard order = visual order, huge model/lane names wrap un-clipped, ink/stone/brass, reduced-motion/focus untouched; no sparkline cells exist in these tables. +14 tests (`ra/tests/board-intelligence-narrow.test.ts`, registered in offline list; hostile huge model/lane, escaped markup, empty + null snapshot); scoped intelligence+auth-audit+providers **47/0**; full ra offline-list **3,720 pass / 2 skip / 4 fail** across 260 files — all 4 are 5s timeouts outside this slice (daemon list-sessions, session persistence, REPOMAP, sessions-v2 fork), settled rerun of those 4 files **38/0**, no green claimed for the full run as-is; anubis **394 pass / 5 skip / 0 fail** across 42 files. Screenshots `docs/assets/ra-board-intelligence-advanced-2026-12-16.png` + `ra-board-intelligence-narrow-2026-12-16.png` (temp HOME daemon, real registry/hybrid data, rig: 96 labelled cells, 8 tables, td/doc overflow 0 both widths, 0 console errors; crew eyeball provisional). Residual: remaining advanced sections (workflows/diff/tree) narrow audit queued below; director eyeball = craft gate.
- [x] Board advanced remaining sections narrow audit (P9 starter/advanced craft + a11y, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): intelligence (635) closed the last known wide-table family; workflows, diff/checkpoints and tree sections have no stacked-row block — audit each at 390px (tables vs lists/cards, sideways scroll, clipped labels, focus order), stack any wide table with the 627-635 pattern, pin overflow/labels by test + rig. *Proof:* hostile pins for any table found (huge names wrap, escaped markup, empty state), scoped + full ra offline + anubis exact numbers, desktop + narrow screenshots of each audited section. **DONE 2026-12-16 (daily crew; feat `0469a6e`):** audit found workflows/checkpoints/tree are lists/cards, but workflow compare table (board-section, outside #board) was last unstacked wide table — stacked cards <=900px, data-labels server + client (`renderCompareInto`), deep tree indent reduced, unbroken task/model/file/workflow labels wrap, node detail single-column, compare h3 wrap (eyeball-caught clip, re-shot). +7 tests (`ra/tests/board-remaining-narrow.test.ts`, offline-registered; hostile huge/escaped, empty states); scoped 24/0, full ra 3323 pass / 2 fail across 218 files — both 5s contention timeouts outside slice, solo rerun 28/0, total 3325 = baseline 3318 + 7, no green claimed as-is; anubis 394/5skip/0. Screenshots `docs/assets/ra-board-remaining-{advanced,narrow,tree-narrow}-2026-12-16.png` (temp HOME, fixture workflow runs, rig 12/12 labels, td/doc overflow 0 both widths, 0 console errors, daemon stopped; crew eyeball provisional). Residual: director eyeball = craft gate; next P9 pick from queue (shadow-mode hooks / checkpoint pinning).
- [x] Dated-checkpoint pinning + floating-alias swap warning (P9 honesty/reliability, queued 2026-12-16 loop iteration from meta-watch item above; PromptUp A/B above stays blocked on a director-approved live lane; captain priority: honesty/reliability above secret-grammar tail): DeepSeek swapped the checkpoint behind stable `deepseek-flash` id Dec 14 (1214, vendor TB 4.1 39.2→61.1, vendor numbers stay vendor) with no id/price change — a profile keyed to a floating alias silently re-tunes. Shape: profiles record dated checkpoint tag where known (never invented dates; unknown named unknown), `ra harness audit` warns by name when a pinned alias is known-floating or its checkpoint moved since tuning/smoke evidence, bench summaries stamp checkpoint tag when the served model id/provider reports it. *Proof:* hostile tests (floating alias warns, dated pin quiet, checkpoint-moved vs evidence + served id, malformed checkpoint refused, unknown named, huge/empty input), scoped + full ra + anubis exact numbers, terminal captures desktop+narrow (scripted, real CLI output). **DONE 2026-12-16 (loop iteration; queue `781f91f`, feat `9b6f039`):** audit first — `ra harness audit` existed (stale/superseded/not-served/unmapped) but profiles had no checkpoint field and bench summaries no stamp; that gap closed. `HarnessProfile.checkpoint {tag?, floating?, note?}` (validateProfile refuses malformed/conflicting/empty; tag verbatim MMDD/YYMM/YYYYMMDD/ISO, never invented dates); pins: deepseek 0731/0423/0813/1017/0420 + codestral 2508; `deepseek-v4-flash` marked known-floating (Dec 14 swap note, vendor numbers labelled vendor); all other profiles checkpoint unknown, named unknown. Audit: `floating-alias` finding when evidence-bearing, named warning without evidence; `checkpoint-moved` vs latest live evidence stamp and vs served-id dated suffix; `checkpointUnknown` named in report/JSON; bench summaries stamp `checkpoint` only when provider-reported (`meta.checkpoint`) or carried by dated model id, absent = unknown; `ra harness show` names checkpoint state. +16 tests `ra/tests/harness-checkpoint.test.ts` (registered `scripts/offline-tests.txt`; hostile: malformed tags, floating+pin conflict, huge/malformed served list, recorded-lane stamp never evidence, newer unstamped supersedes, CLI exit/warning/JSON). Scoped checkpoint+audit+matrix **55/0**, bench core **35/0**, harness smoke **5712/5712** (119 profiles), defaults-diff clean; full ra 4 chunks **3,339 pass / 2 fail** across 219 files (fails: offline-registry omission — fixed, drift+checkpoint rerun **19/0**; one 5s timeout in chunk 3 — settled rerun **838/0**; no single clean full-run claim), anubis **394 pass / 5 skip / 0 fail** across 42 files. Captures `docs/assets/ra-harness-checkpoint-audit-2026-12-16.png` + `-narrow-` (scripted terminal, real CLI output, fixture live evidence: floating-alias + checkpoint-moved findings exit 1, unknown named; crew eyeball provisional). Residuals: only 7 profiles carry checkpoint state — rest unknown until vendor evidence lands; provider-reported checkpoint not yet wired from live response headers/body (meta field + dated-id stamp only); director eyeball = craft gate.
- [x] Shadow-mode hook verdicts (P9 trust ramp/onboarding, queued 2026-12-16 loop iteration from meta-watch item above; PromptUp A/B above stays blocked on a director-approved live lane; captain priority: onboarding/reliability above secret-grammar tail): native blocking hooks (P4.8) are all-or-nothing today — a new rule either blocks real work from its first firing or is not declared at all, so there is no safe way to learn what a rule would have caught. Scope: per-hook `mode: "shadow"` in ra.json/pack hooks — the hook runs and its verdict is computed exactly as a blocking hook (exit 2 / JSON block / timeout / crash / unparseable all count), but a would-block is recorded as a `shadow-block` firing (audit JSONL + Board node + annotation) and the call proceeds; a shadow modify is recorded, never applied; later hooks still run (per-rule verdicts); enforce mode unchanged. Config errors named: unknown mode, shadow on a non-blockable observer event, shadow with explicit `blocking: false`. `ra hooks list` shows the mode; `ra hooks test` prints the shadow verdict and still exits 0 (nothing was blocked). Proof: shadow would-block records + proceeds, enforce still blocks, shadow modify unapplied, shadow timeout/unparseable would-block without prompting, config-error pins, CLI list/test pins, desktop+narrow terminal captures, full ra offline + anubis exact numbers. **DONE 2026-12-16 (loop iteration; queue `73d1f2e`, feat `156e692`, captures `6149c73`):** per-hook `mode: "shadow"` (types/config/runner/runtime) computes the blocking verdict exactly as enforce — exit 2, JSON block, timeout, crash, and unparseable output (cannot-check forced to stop in shadow: never prompts, never proceeds) all record `shadow-block`, a would-modify records `shadow-modify` with the replacement dropped and unchained; the call proceeds, later hooks still fire (per-rule verdicts), annotation + audit JSONL (`mode:"shadow"`) + Board node (brass badge, status done) + TUI strip (warn kind, shadow counted apart from blocked) all carry it; shadow Stop never refuses or spends the guard; enforce-after-shadow still blocks. Config errors named: unknown mode, shadow on non-blockable observer, shadow + `blocking: false`; shadow on observer-default gates (SessionStart/PreCompact) still previews the blocking verdict. `ra hooks list` shows `shadow` (+ JSON mode), `ra hooks test` prints the verdict and exits 0. +18 tests (`ra/tests/hooks-shadow.test.ts`, registered offline), scoped new 18/0, neighbours 127/2 timeouts (Board-render family, settled rerun pass); full ra offline 3,375 pass / 5 fail across 220 files in 4 chunks (all 5 load/timeout flakes outside the slice — bench/board-p55/board-transcript/daemon/webfetch — each rerun green settled, bench 470–634ms vs 19s in-chunk; log in goal hidden_files), anubis 394 pass / 5 skip / 0 fail across 42 files; harness smoke not run (matrix untouched). Captures `docs/assets/ra-hooks-shadow-2026-12-16.png` + `-narrow-` (scripted terminal, real CLI + real audit line; crew eyeball provisional). Residuals: imported plugin hooks (`plugin_runtime.hooks`) have no shadow policy yet; no Board/TUI aggregate "would have blocked N times" counter — verdicts are per-firing in audit/nodes/strip; director eyeball = craft gate.
- [x] Shadow-mode verdict aggregate on Board (P9 trust ramp/starter+advanced craft, queued 2026-12-16 loop iteration; residual named in shadow-mode slice above; PromptUp A/B above stays blocked on a director-approved live lane; captain priority — starter/advanced craft above secret-grammar tail): audit: TUI strip counts shadow firings, but Board shows only per-firing brass badges in the advanced tree and starter has no hook surface at all — the trust-ramp question "would this rule have blocked anything?" needs hand-counting badges. Build: one pure counter over real hook nodes in live Board state (recursive, cycle/huge-safe, counts only — hook names/reasons never enter the summary, so nothing secret can leak through it); advanced tree section gets an exact summary line (firings · blocked · shadow would-block/would-modify, promote-when-it-looks-right teaching); starter gets a plain-words practice-mode card only when shadow verdicts exist ("safety checks in practice mode would have stopped N actions — they stopped nothing"); both server-rendered + client re-rendered on SSE state, hidden when no hook firings. No simulated metrics: counts derive from the same hook nodes the tree renders, labelled as on-this-page/live-state counts. *Proof:* counter pins (empty/nested/unknown-decision/hostile result text/cycle/huge), render pins (starter plain + advanced exact, hidden-when-none, no name/reason leak), scoped + full ra/tests + anubis exact numbers, desktop starter+advanced + narrow screenshots with seeded hook nodes (temp HOME). **DONE 2026-12-16 (loop iteration):** `hookVerdictSummary`/`renderHookSummary`/`renderStarterHookPractice` in `ra/src/server/web.ts` + client mirror `hookCounts`/`renderHookSummaryInto` on SSE state — advanced exact line above agent tree (firings · blocked · shadow would-block/would-modify + promote teaching), starter plain-words "Safety checks in practice mode" card only when shadow verdicts exist, both hidden when nothing fired, counts only (names/reasons never enter summary). Battery caught a template-literal escape breaking served client JS + a pre-existing cooked-`\s` badge regex — both fixed, client-parse + mirror-parity pins added, live SSE update proven in browser (seed after load, no reload). *Proof:* +14 tests `ra/tests/board-hook-summary.test.ts` (empty/nested/unknown/hostile/cycle/50k, leak pins, jargon pins, client parity); scoped 39/0 then 70/0 + 46/0 + 56/0 settled reruns of every battery-failed file; full ra offline **3,767 pass / 2 skip / 11 fail** across 264 files (7 = the escape/mkdtemp defects since fixed, 4 = load timeouts, all rerun green settled — no other fails); anubis **394 pass / 5 skip / 0 fail** across 42 files; captures `docs/assets/ra-hooks-shadow-aggregate-{starter,advanced,narrow}-2026-12-16.png` (seeded 7 firings: 3 would-stop + 1 would-change starter, exact advanced counts, narrow overflow 0px; crew eyeball provisional). Residual: counts cover the live tree on this page only (audit JSONL history not aggregated — a per-rule historical would-block count is the next trust-ramp candidate); imported plugin hooks still have no shadow policy; director eyeball = craft gate.
- [x] TUI "remove this skill" (P9 TUI parity + native skills, queued 2026-12-16 loop iteration; PromptUp A/B above stays blocked on a director-approved live lane): Board (Remove…) and CLI (`ra skills remove`) can remove a skill with a preview of exactly what goes and what is underneath; the TUI can list/read/edit/make but not remove, so a TUI user must leave to undo a skill they made there. `d` in the skills browser + read viewer and `/skills remove <name> [project|user]` through the EXACT Board remove core (`BoardSkillRemoveManager` preview → one-time token → confirm/deny): plain-words preview (what it does, where it lives, shadow/reveal underneath, usage kept, warnings, exact folder), bundled/compat/symlink refuse by name, hash/identity-bound confirm, busy turn refuses, cancel/esc removes nothing and burns the token. PROVISIONAL destructive-confirm rule: `y` only — enter never removes (muscle-memory guard, unlike create-preview enter). PROVISIONAL landing: refreshed skills list, selection clamped. *Proof:* hostile pins (bundled lock, unknown/bad/path-like name, origin pick project-vs-personal, shadow reveal, cancel + enter-no-remove, changed-since-preview, busy, token replay via deny, missing core, narrow render), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer + real core preview). **DONE 2026-12-16 (loop iteration):** `d` in skills browser + read viewer, `/skills remove <name> [project|user]` (`removeSkillForTui`/`skillRemovePreviewDecision` in `ra/src/tui/native.ts`, wiring in `app.ts`, `renderSkillRemovePreviewOverlay` + width-aware footers in `overlays.ts`) through the exact Board core (`BoardSkillRemoveManager` preview → one-time token → confirm/deny): plain-words preview (what it does, where it lives, shadow/reveal underneath, usage kept, warnings, exact folder+files/bytes), bundled refuses before preview, origin pick project-vs-personal, identity-bound confirm (changed-since-preview removes nothing), busy refuses, cancel/decide-throw keeps + burns token, hostile names refuse un-echoed. PROVISIONAL y-only confirm (enter never removes) + refreshed-list landing (selection clamped). +13 tests (`ra/tests/tui-skill-remove.test.ts`, registered offline; 1 stale viewer-footer pin updated for the d-remove footer); scoped 137/0 (6 files; baseline 90/0); full ra offline 3,546 pass / 4 fail / 2 skip across 244 files in 8 chunks under load 4–8 (fails: bench surface, board transcript, headless budget 60s timeout, webfetch — none in this slice; settled rerun of those 4 files 143/0, no single-run green claimed); anubis 394 pass / 5 skip / 0 fail (42 files). Captures `docs/assets/ra-tui-skills-list-remove-2026-12-16.png`, `ra-tui-skill-remove-preview-2026-12-16.png`, `ra-tui-skill-remove-preview-narrow-2026-12-16.png` (scripted frames, real renderer + real core preview; narrow path-wrap fixed after eyeball; crew eyeball provisional). Residual: TUI still cannot import skills (Board/CLI only); director eyeball = craft gate.
- [x] TUI "make your own skill" (P9 TUI parity + native skills): **DONE 2026-12-15 (loop iteration):** `n` in the skills browser, `/skills new [plain-words name]`, and a palette entry open plain-words steps (name → what it does → when to use it, optional; pure form reducer, core field caps, esc cancels), then the instructions in $EDITOR as a labelled doc (Name/Description/When to use/`---`/instructions, editable there), then the EXACT Board create core (`BoardSkillNewManager` preview → one-time token → confirm in `board-skills-new.ts`, no parallel path): plain-words preview states where it lives and what it covers up/hides behind (bundled/compat shadowed not deleted, project copy still wins and result says so), duplicate personal folder never overwritten, secret-looking text refused un-echoed, 8,000-char instructions cap, busy turn refuses before the editor opens; cancel at form/editor/preview (deny burns token) and untouched template create nothing, no partial file. PROVISIONAL landing: new skill opens in the read viewer, esc returns to refreshed list; personal skills only like Board. Hostile pins: duplicate, bundled + project collision, invalid/empty name, cancel every step, huge paste/doc/instructions, editor missing/fails, raced creation + shadow change between preview/confirm, narrow footers/headers. +25 tests (`ra/tests/tui-skill-new.test.ts`, registered offline; baseline scoped 91/0, scoped after 173/0 across 6 files), full offline list (243 entries, 31-file chunks under load 5–13): chunks 2–8 3,070 pass/2 fail/2 skip, chunk 1 timeout-killed at 248 pass/1 fail with 8 files unrun — settled rerun of the 11 missing/failed files (incl. bench-trends + pipeline-stability contention fails) 228/0, no single-run green claimed; anubis 394/5skip/0; captures `docs/assets/ra-tui-skill-new-{form,preview,preview-narrow}-2026-12-15.png` (scripted frames, real renderer + real core preview cancelled; crew eyeball provisional). Residual: director first real TUI creation is the live proof; project-target creation stays import/CLI. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Skills marketplace/import (validate-then-install, provenance shown), skill usage telemetry on Board (real counts only). **DONE 2026-12-13 (loop iteration):** `ra skills import <dir|SKILL.md> [--project] [--force]` (`ra/src/skills-import.ts` + `skills-provenance.ts`): full contract validated before any write, hostile refusals by name with nothing installed (traversal names, symlinks anywhere, caps SKILL.md 256 KiB/file 1 MiB/total 8 MiB/64 files/depth 4, binary junk, missing description/body), collision with ANY visible same-name skill (incl. refused diagnostic) needs `--force` and names what shadows what, atomic stage-then-rename (force swaps old out only after new staged), scripts install inert (no exec bit; RA never runs them) + untrusted label, provenance manifest `.ra-import.json` (source as given, date, sha256/file) with tamper flags (changed/missing/added-script) in discovery, CLI list/show, Board cards (plain) + registry (raw). Telemetry (`ra/src/skills-usage.ts`): `~/.ra/skill-usage.jsonl` append-only, name+surface+timestamp only, surfaces cli/agent/slash (TUI via slash; Board display-only, labelled), `RA_NO_TELEMETRY=1` opt-out, malformed lines counted, never-used = teaching empty/`usage: null`. PROVISIONAL: collision-anywhere `--force`, caps, lone file must carry frontmatter name, user-dir default. +27 tests (skills-import, registered offline), full ra/tests 1992/0 (141 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-import-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture import + real CLI-run counts + edited-file tamper flag, labelled; crew eyeball provisional). Registry name-column wrap residual fixed (`#skills-registry td:first-child` nowrap).
- [x] Skills URL/marketplace import: **DONE 2026-12-13 (loop iteration):** `ra skills import <https-url> [--project] [--force] [--yes]` fetches ONE SKILL.md under the local validate-then-install + provenance contract (`importSkillFromUrl` in `ra/src/skills-import.ts`, shared collision/atomic-install core). Hash-before-install: plan printed first (name, description, source + final URL with query/fragment redacted, bytes, sha256), then TTY confirmation or `--yes` (non-TTY without `--yes` installs nothing; `--yes` still prints the plan; `--json` plan on stderr). Policy PROVISIONAL: https only except loopback http (127.0.0.1/localhost/[::1]), credential URLs refused un-echoed, non-http(s) schemes refused, max 5 manual redirects (downgrade/loop/overflow/credential/archive hops refused by name), 256 KiB cap enforced while streaming + 15 s timeout, non-200 named with status, Content-Type never trusted, archives refused by extension AND magic bytes (zip/gzip/xz/rar/bzip2/tar; multi-file skills stay local-import, nothing executable arrives via URL), binary/invalid-UTF-8/malformed refused, no silent update channel (collision rule shared, `--force` names shadowing), provenance manifest records redacted source + final URL + date + sha256, tamper flags + Board registry final-URL display. Fetcher injectable; tests recorded/mocked + loopback CLI only, no real network. +31 tests (skills-import-url, registered offline; scoped with skills-import 58/0), full ra/tests 2023/0 (142 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-url-import-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture: loopback redirect + fake signed query imported via real CLI, `?redacted` in-frame, no secret; crew eyeball provisional). Residual: registry/marketplace listing itself not built (URL import only); director's first real https import is the live proof.
- [x] Board "Add a skill" import (starter-friendly, reusing the CLI contract): **DONE 2026-12-13 (loop iteration):** starter skills section + advanced registry + Ctrl+K "Add a skill" (`ra/src/server/board-skills-import.ts`, shared panel in web.ts): paste a SKILL.md or give an https URL → plain-words preview (name, what it does, where it came from, short sha256, collision/shadowing + untrusted + secret warnings named, body preview redacted/capped) → one-time token (10-min, bound to content hash + target + force) installs exactly the previewed bytes (URL bytes cached server-side at preview, confirm never re-fetches; deny/expire/changed-collision/replay install nothing, each named; editing after preview cancels it). Client can never name a path (path fields refused by name; user dir default, project via daemon cwd only); collision preview issues NO token — checkbox naming what it replaces + force re-preview required, never silent. CLI validators reused unweakened via new byte/fetch seams in skills-import.ts (`validateSkillMdBytes`/`installSkillMdBytes`/`fetchSkillFromUrl`/`probeSkillCollision`; CLI URL import refactored onto them, 58/0 scoped); credential URLs refused un-echoed, https/loopback/redirect/archive/caps unchanged, secrets vibeguard-redacted before display, busy 409, textContent-only DOM, aria + focus return, narrow/reduced-motion. PROVISIONAL: paste provenance label `pasted in the Board` (sourceKind "paste"), force via checkbox + re-preview. +25 tests (board-skills-import, registered offline; paste+URL happy paths mocked fetcher only, token lifecycle, collision ± force, hostile paste, credential URL, client-path refusal, jargon-absence, advanced raw, a11y, served-JS parse pin), full ra/tests 2076/0 (144 files; baseline 2051/0 verified), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-import-ui-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture skill, temp HOME/project, preview in-frame, nothing installed; crew eyeball provisional). Residual: director's first real Board add (paste or https) is the live proof; multi-file skills stay terminal folder import by design.
- [x] Skill removal (CLI + Board, completing the import story; **landed 2026-12-13**): `ra skills remove <name> [--project] [--yes]` + Board Remove… on starter cards/advanced registry + Ctrl+K "Remove a skill", preview → one-time token (10-min, bound name+origin+folder+content identity; deny/expire/replay/changed remove nothing, each named; busy 409). Only RA-owned user/project copies removable — bundled refused by name, compat folders refused by name with path (PROVISIONAL: RA never deletes from other tools' folders), symlinked skill dir/SKILL.md refused never followed, hostile names exact-matched against discovery never treated as paths, client never names a path. Shadowed copies named in preview (removing the visible copy reveals underneath — stated before confirm; hidden-copy removal says visible is unchanged); provenance (imported from where/when, tamper flags, inert scripts) + real usage shown, usage history kept and labelled; broken RA-owned copies removable with problem named; exactly one folder deleted, inventory caps 2,000 files/256 MiB. Starter plain words ("Remove this skill? RA will forget how to do this. You can add it again later."), advanced raw (path/origin/sha). Proof: +39 tests (skills-remove core+CLI spawns, board-skills-remove manager/API/render; registered offline), full ra/tests 2115/0 (146 files; baseline 2076/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-remove-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture project copy shadowing personal copy, temp HOME/project, preview in-frame, nothing removed; crew eyeball provisional). Residual: director's first real removal (CLI or Board) is the live proof; compat-folder refusal is PROVISIONAL pending his word.
- [x] Starter transcript meta plain-words: **DONE 2026-12-13 (loop iteration):** starter "Your past conversations" meta is now plain project name + date words + count ("in bakery · yesterday · 4 messages") via `ra/src/server/plain-words.ts` (server-precomputed `starterTitle`/`starterMeta`, client renders those only; render fallback recomputes from the same helpers so no path can leak). Title fallback "Conversation in <name>" replaces the raw-path title; transcript panel plain meta "4 messages in bakery, today" (`projectLabel`/`whenWords` in payload); starter Recent work fixed in the same pass (path-like task titles → "Work in <name>", ISO dates → date words). Advanced keeps raw cwd + ISO timestamps everywhere. Hostile pins: home folder never leaks the username segment ("your home folder"), secret-looking folder names → "a private folder", root/missing/non-string → "no project folder", huge names capped 48, unicode kept, control chars stripped, windows/trailing-slash paths, date words today/yesterday/days/weeks/plain-date/no-date/clock-skew against an explicit `now`. PROVISIONAL: folder name verbatim (no hyphen humanising), >month = plain date ("1 Oct 2026"), any /home/<user> reads "your home folder". +19 tests (board-transcript 42/0 scoped; two 5s timeout flakes under crew contention, settled reruns green), full ra/tests 2134/0 (146 files; baseline 2115/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-meta-{starter,starter-panel,starter-narrow,advanced}-2026-12-13.png` (fixture sessions, fake paths, temp HOME; crew eyeball provisional). Residual: starter transcript message heads still show ISO time + char count (pre-existing, next plain-words pass); shared state/transcript payloads still carry raw cwd for advanced (starter render never reads it, test-pinned).
- [x] Starter transcript message heads plain-words: **DONE 2026-12-13 (loop iteration):** starter message heads read "yesterday at 2:49 am · 9 words" (`plainMessageWhen`/`plainMessageLength`/`countWords` in plain-words.ts, server-precomputed `plainWhen`/`words`/`plainLength` per message; starter client branch never reads chars/ISO, test-pinned; advanced keeps ISO timestamp + chars). Hostile pins: invalid/future ts ("no time saved"/skew-today/far-future date), 12-hour clock edges, empty/1-word/12,345-word lengths. +5 tests (board-transcript 47/0 scoped; one 5s timeout flake under crew contention, settled rerun green), full ra/tests 2139/0 (146 files; baseline 2134/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-head-{starter,starter-narrow,advanced}-2026-12-13.png` (fixture session, temp HOME; crew eyeball provisional).
- [x] Starter result/status/undo plain-words: **DONE 2026-12-14 (loop iteration):** `plainFileName`/`plainFileList` in plain-words.ts (basename only, secret-looking/key files → "a private file", capped 48, controls stripped, honest "and N more"); Latest result uses starter/plain task title, Working now uses server-precomputed `band.starterActiveTask` (SSE client reads only that, fallback "Your request"), undo-point lists (result card + undo panel) plain; advanced checkpoint list keeps raw paths. Hostile pins: windows paths, .env/token/id_rsa/.pem, missing/non-string, huge names, path title+active+files absent from starter slice. +6 tests (scoped board-p9+board-transcript 95/0; baseline 89/0), full ra/tests 2145 tests across 146 files — 2144 pass + 1 contention timeout flake (board narrow-render, settled rerun stress-w2 19/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-result-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture checkpoint incl. .env + scripted running node, temp HOME; crew eyeball provisional). Residual: approval-panel diff paths stay raw by design (decision-relevant); shared payloads still carry raw activeTask/files for advanced (starter render never reads them, test-pinned). Original queue text: the last starter surfaces still rendering raw values — "Latest result" task title, "Working now" active task (server + SSE client), and undo-point file lists (result card + undo panel) can show raw paths / secret-looking file names. Plain task title + plain file names only (basename, secret-looking → "a private file", capped, honest "and N more"); advanced keeps raw. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter approval + run-result plain-words: **DONE 2026-12-14 (loop iteration):** `plainApprovalText`/`plainPathLabel` in plain-words.ts (path tokens → "index.html in bakery" / "in your home folder", secret-looking → "a private file" + `privateFile` warning flag, commands/diff/URLs/prose slashes verbatim); shared `makePendingApproval` server-precomputes plainSummary/plainDetail/plainDiffPreview/plainBashPrefix for composer + workflow approvals, starter renders plain only + brass private-file warning, advanced workflow host keeps raw (warning shown both); run-result lists `plainFilesWritten` (cap 20 + honest more). Hostile pins: windows/home/relative paths, .env/id_rsa/secret.key, and/or + 1/2 prose, starter client slice never reads raw summary/diff/filesWritten. +6 tests (scoped board-run+board-transcript 74/0, board-workflow+board-p9 73/0), full ra/tests 2151/0 (146 files; baseline 2145), anubis 394/5skip/0; screenshots `docs/assets/ra-board-approval-plain-{starter,starter-narrow,result}-2026-12-14.png` (fixture snapshots via intercepted /api/run, leak-asserted in rig, temp HOME; crew eyeball provisional). Residual: shared payloads still carry raw summary/filesWritten for advanced (starter render never reads them, test-pinned); director's first real approval is the live proof. Original queue text: approval panel (composer run + workflow run, starter and advanced hosts share the renderer) still shows raw summary/detail/diff paths and secret-looking file names, and the starter run-result lists absolute `filesWritten` paths. Server-precompute plain approval text (file name + plain folder, secret-looking → "a private file" + explicit private-file warning, username/full path never shown) and plain changed-file names; starter renders plain only, advanced workflow host keeps raw. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter undo preview + result plain-words: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainFile` (plainPathLabel: "index.html in src" / "a private file") + `privateFile`/`privateFileCount` brass warning both modes, `plainSavedWhen` ("today at 4:18 am"), `plainReason` for refused entries (known checkpoint reasons in plain words — symlink path/jargon never reach starter; unknown reasons through plainApprovalText), binary → "not a text file" starter, plain result lists + `plainRefused` (starter capped 100 + honest more); starter client reads plain only (slice test-pinned), advanced keeps raw paths/reasons/ISO. Hostile pins: .env + api-token private+counted, traversal/absolute-home/backslash refused plain, symlink reason path-free, confirm result plain lists. +5 tests (board-undo 33/0 scoped; board-p9+board-undo 77/0), full ra/tests 2156/0 (146 files; baseline 2151), anubis 394/5skip/0; screenshots `docs/assets/ra-board-undo-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture checkpoint incl. .env, preview only, leak-asserted in rig, temp HOME; crew eyeball provisional). Residual: shared payloads still carry raw file/result lists for advanced (starter render never reads them, test-pinned); director's first real Board undo is the live proof. Original queue text: undo preview per-file rows (starter and advanced share the renderer) still show raw relative paths — including secret-looking names (`.env`, token files) and refused hostile entries — refused plain text embeds the raw reason (can carry a symlink path), starter saved time is a locale date string, counts say "binary", and the undo result lists raw restored/removed/refused paths. Server-precompute plain undo fields (`plainFile` via plainPathLabel + `privateFile` flag/warning, plain saved-when, plain result lists + plain refused reasons); starter renders plain only (client slice test-pinned never reading raw `file`/result lists), advanced keeps raw. *Proof:* hostile pins (.env/id_rsa/token path, traversal refused entry, symlink reason, huge name, private-file warning both modes), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture checkpoint, preview only). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan preview plain-words: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainCommands`/`plainWarnings`/`plainInputs`/`plainDescription`/`plainNote` (forEach jargon in plain words) + gate plain via plainApprovalText/plainPathLabel + failures `plainFile`/`plainErrors` + `privateFile` brass warning both modes; starter input defaults display plain (untouched field submits real default), budget/pack totals advanced-only, starter client reads plain only (slice test-pinned), advanced keeps raw commands/scopes/notes/file/errors. Hostile pins: .env + api-token write scopes, home/username + windows command paths, id_rsa check path, broken file with path-carrying error, private-file warning. +4 tests (board-workflow 33/0 scoped; board-workflow+board-p9 77/0), full ra/tests 2160/0 (146 files; baseline 2156 — 143-file run 2139/0 + 3 ownwork files 21/0, same tree), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture workflow + broken file, preview only, leak-asserted in rig incl. input values, temp HOME; crew eyeball provisional). Residuals: shared payloads still carry raw fields for advanced (starter render never reads them, test-pinned); workflow run progress/error/result and skills-card imported source still raw in starter (next slices); director's first real workflow approval is the live proof. Original queue text: workflow launcher is an approval surface (tool/check steps run real commands in both modes), yet starter plan preview still shows raw command lines (gate step plain embeds raw argv, check steps embed raw `check.path`), the writes warning embeds raw write scopes (can be a home/secret-looking path), the commands list and per-step notes render raw in both modes, the broken-workflow list shows raw file paths + raw loader errors in starter, and plan totals show budget tokens/pack jargon in starter. Server-precompute plain fields (`plainCommands`/`plainWarnings`/`plainInputs` via plainApprovalText, gate plain via plainApprovalText/plainPathLabel, `plainNote`, `plainDescription`, failures `plainFile`/`plainErrors`, `privateFile` warning both modes); starter client renders plain only (slice test-pinned), advanced keeps raw commands/scopes/notes/file/errors and budget/pack totals. *Proof:* hostile pins (.env/token write scope, home/username + windows command paths, secret-looking check path, broken file under home with path-carrying error, huge/control-char note, private-file warning both modes), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture workflow, preview only, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane; residuals noted: skills-card imported source + import collision path, workflow run progress/error/result raw in starter).
- [x] Starter workflow run + skills-card plain-words: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainProgress` (runner "wave:" jargon → "Working on steps: …", capped + honest more) / `plainResult` / `plainError` (failed status → plain steps-finished, exception paths plain) + `privateFile` brass warning both modes; token total + record id advanced-only; skills `plainSource` ("cool-skill in downloads on this computer" / "a web page at example.com", URL query never shown) + `plainTampered` + private-file warning, source words ("Your skill"/"Built into RA"), import collision path advanced-only; starter client reads plain only (slice test-pinned), advanced keeps raw progress/error/result/source/tampered + tokens/record. Hostile pins: .env/id_rsa/api-token + home/username + windows paths in progress/result/error/source, signed URL query, wave cap, prose slashes untouched, private-file warnings. +5 tests (scoped board-workflow+board-skills-import+board-p9 107/0), full ra/tests 2144/0 (143 files) + ownwork 21/0 (3 files) = 2165/0 (146 files; baseline 2160), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-run-plain-{starter,starter-narrow,advanced}-2026-12-14.png` + `ra-board-skills-card-plain-starter-2026-12-14.png` (fixture snapshot/skills via intercepted APIs, leak-asserted in rig, temp HOME; crew eyeball provisional). Residuals: shared payloads still carry raw fields for advanced (starter render never reads them, test-pinned); skill-remove preview hidden/underneath raw dirs both modes (next slice); director's first real workflow run/skill import is the live proof. Original queue text: post-launch workflow surface still renders raw in starter (`wfRenderRun`: progress lines incl. runner "wave: <step-ids>" jargon, raw exception/status error with record id, raw result text with paths/secret-looking names, token total + record id), and starter skill cards show raw imported source (home path / URL) + raw tampered entries, import collision checkbox appends raw existing path in starter. Server-precompute plain fields (`plainProgress`/`plainResult`/`plainError` + `privateFile` warning both modes; skills `plainSource`/`plainTampered`); starter renders plain only (slice test-pinned), advanced keeps raw progress/error/result/source/tampered + tokens/record. *Proof:* hostile pins (.env/id_rsa/token + home/username + windows paths in progress/result/error/source, wave jargon, huge/control chars, prose slashes untouched, private-file warning), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture snapshot/skills via intercepted APIs, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane; residual noted: skill-remove preview hidden/underneath raw dirs both modes).
- [x] Starter skill-remove preview plain-words completion: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainWarnings` (plainTampered/plainFileList, broken-copy warning without raw problem) + `plainDescription` (plainApprovalText) + provenance via `plainImportedSource` + date words ("a web page at example.com, 3 days ago") + usage date words ("last used yesterday") + path-safe shadow copy plain (broken = plain words, description paths plain) + `privateFile` brass warning both modes; starter client reads plain only (slice test-pinned), advanced keeps raw source/warnings/problem/description/ISO + hidden/underneath dirs (already advanced-only — dispatch residual overstated starter exposure there). Confirm result message already plain, revealed/dir + error detail advanced-only (audited, pinned). Hostile pins: signed-query + home/windows/private-file source, .env/id_rsa/api-token tampered + script names, problem/description home paths, huge/control-char source, prose and/or untouched. +4 tests (board-skills-remove 24/0 scoped; with board-skills-import+board-p9 94/0), full ra/tests 2169/0 (146 files; baseline 2165), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-remove-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture imported skill, signed-query source + tampered .env, preview only — nothing removed, leak-asserted in rig, temp HOME; crew eyeball provisional). Residuals: shared payload still carries raw fields for advanced (starter render never reads them, test-pinned); director's first real removal is the live proof. Original queue text: skill-remove preview still leaks raw values in starter — `provenancePlain` embeds raw imported source (home path/username, signed URL query) + ISO date, `warnings` render in both modes embedding raw tampered entries + script file names (secret-looking included) and raw broken-copy problem text, `shadowPlain` embeds copy plain text with raw problem/description (paths possible), target description renders raw in starter, `usagePlain` shows an ISO date. Server-precompute plain fields (`plainWarnings`, `plainDescription`, provenance via `plainImportedSource` + date words, path-safe copy plain, usage date words, `privateFile` brass warning both modes); starter renders plain only (slice test-pinned), advanced keeps raw source/warnings/problem/description/ISO + hidden/underneath dirs (already advanced-only). *Proof:* hostile pins (home/username + signed-query source, .env/id_rsa/api-token tampered + script names, problem/description carrying home/windows paths, huge/control-char values, prose slashes untouched, private-file warning both modes, confirm result/error detail advanced-only), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture imported skill, preview only, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter skill-import preview/result + skills-card description plain-words: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainDescription`/`plainWhenToUse`/`plainBodyPreview`/`plainWarnings`/`privateFile` (plainApprovalText) + `sourcePlain` via `plainImportedSource` site words (advanced keeps raw sourceUrl/finalUrl), refused-collision plain without raw problem (raw `problem` advanced-only), confirm `plainWarnings` (plainMessageText: addresses→site words, paths→labels), refusal `message` via plainMessageText + `--force`/CLI jargon mapped to Board words (detail raw advanced-only), skills-card `plainDescription`+private warning in `/api/skills`; starter renders plain only (slice test-pinned). +6 tests (board-skills-import 32/0 scoped), full ra/tests 2154/0 (143 files via `bun test tests/` in ra/) + ownwork 21/0 (3 files) = 2175/0 (146 files; baseline 2169 reconciled — 02:16 tick split 2144+21=2165, +4 remove, +6 import), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-import-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture leaky skill paste preview, preview only — nothing added, leak-asserted in rig, temp HOME; crew eyeball provisional). Residuals: shared payload still carries raw fields for advanced (starter render never reads them, test-pinned); director's first real import is the live proof. Original queue text: skill-import preview still leaks raw values in starter — `sourcePlain` for URL imports embeds the raw final URL (signed query included), `description`/`whenToUse`/`bodyPreview` are secret-redacted only (home/windows paths + secret file names survive), refused-collision `plain` embeds raw problem text, confirm-result `warnings` embed raw existing/refused paths, refusal `message` lightly cleans CLI text (raw source URL/path + `--force` jargon can survive); skills-card `description` renders raw in starter (no `plainDescription` in `/api/skills`). Server-precompute plain fields (`plainDescription`/`plainWhenToUse`/`plainBodyPreview`/`plainWarnings`/`privateFile`, source via `plainImportedSource`, path-safe collision plain + raw problem advanced-only, confirm `plainWarnings`, refusal message via plain message text); starter renders plain only (slice test-pinned), advanced keeps raw URL/description/body/warnings/problem/detail. Audit 2026-12-14 03:16: transcript (plain heads/meta; body is the user's own words, redactions counted), PromptUp/run errors (fixed plain strings), workflow cards/inputs (plainDescription/plainInputs) checked clean. *Proof:* hostile pins (signed-query final URL, home/windows paths + .env/id_rsa in description/body/problem/warnings, huge/control-char values, prose slashes untouched, private-file warning, confirm/error detail advanced-only), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture URL-import preview via loopback, preview only, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter run-result summary/error + workflow input-help plain-words: **DONE 2026-12-14 (loop iteration):** server-precomputed `plainSummary`/`plainError`/`privateFile` on run snapshot (plainMessageText: signed URLs→site words, home/windows paths→labels, .env/id_rsa→"a private file") + workflow input `plainDescription`/`descriptionPrivateFile`; starter renders plain only + private-file warning (slice test-pinned), raw summary/error/description stay in payload for advanced/API; `clean()` in board-run/board-workflow now strips control chars (hostile pin caught \u0007 surviving). +4 tests (scoped board-run+board-workflow+board-transcript 115/0), full ra/tests 2158/0 (143 files) + ownwork 21/0 (3 files) = 2179/0 (146 files; baseline 2175), anubis 394/5skip/0; screenshots `docs/assets/ra-board-run-result-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture workflow input help via RA_WORKFLOWS_DIR + fixture run-result render with server-shaped plain fields, no model run, leak-asserted in rig, temp HOME; crew eyeball provisional). Residuals: shared payload still carries raw fields for advanced (starter render never reads them, test-pinned); SSE disconnect has no starter notice (next candidate); director's first real starter run is the live proof. Original queue text: starter `renderRunResult` still renders raw `run.summary` (model-authored; home/windows paths, signed-query URLs, `.env`/`id_rsa` names survive `redact()`+cap) and raw `run.error` (exception text, same leaks); workflow launcher input help renders raw `input.description` in starter (no `plainDescription` on `WorkflowInputSummary`). Server-precompute `plainSummary`/`plainError`/`privateFile` on the run snapshot and `plainDescription`/`descriptionPrivateFile` on workflow inputs (via `plainMessageText`); starter renders plain only + private-file warning, raw fields stay in payload for advanced/API. Audit 2026-12-14 03:46: recent-work (starterTitle/starterWhen), skills usage counts (plain counts), templates (static), PromptUp/run/undo/workflow refusal messages (fixed plain strings), transcript, approvals, undo, workflow plan/run, skill import/remove checked clean; SSE disconnect has no starter notice (next candidate). *Proof:* hostile pins (signed-query URL, home/windows paths + .env/id_rsa in summary/error/input-help, huge/control-char values, prose slashes untouched, private-file warning, starter slice never reads raw summary/error/description), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (fixture workflow input help + run-result plain fields via loopback, leak-asserted, temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board connection-loss notice: **DONE 2026-12-14 (loop iteration):** `#connection-notice` banner under the header (`role=status`, hidden by default, ink/stone/brass, no animation so reduced-motion holds by construction, narrow padding at 640px) with all four wordings server-rendered (starter/advanced x retrying/closed; CSS picks by mode+state, so toggling mode while disconnected rewords in place). Starter: "Connection lost. This page lost its connection to RA on this computer, so what you see may be out of date. Your saved work is safe, and anything you have typed stays on this page. Trying to reconnect…" (closed variant: RA not answering, page will not update, check RA + reload; no daemon/SSE/pid jargon, test-pinned). Advanced keeps SSE/daemon/`/api/events` truth, `readyState CLOSED` distinct. Pure `connectionNoticeStep` state machine in client JS (connected/grace/retrying/closed), extracted from the served page and hostile-tested: 1500ms grace PROVISIONAL (transient blip never flashes, repeated errors never re-arm/downgrade, CLOSED immediate, error-then-open/message clears, stray timers inert); `open`/`error`/`state`/`telemetry` all feed it with real `source.readyState` (P7: real EventSource state only). Adjacent audit closed in-slice: `#health` plain-words in starter ("Connected to RA on this computer" / "Not connected right now", server initial + client refresh + mode toggle; advanced keeps `daemon pid … · live`, disconnected reads `daemon unreachable · SSE retrying/closed`); starter fetch failures already plain (PromptUp/run/undo/workflow/transcript "Could not reach RA on this computer"), diff/compare buttons advanced-only. Tests: `ra/tests/board-connection.test.ts` 17 new (markup/variants/jargon/CSS/narrow/health/wiring/hostile sequences), registered in `scripts/offline-tests.txt`; full ra/tests 2175/0 (144 files; baseline 2158/143) + ownwork 21/0 = 2196/0 (147), anubis 394/5skip/0. Screenshots `docs/assets/ra-board-connection-{starter,starter-narrow,advanced}-2026-12-14.png` (real disconnect: pages loaded against live daemon on loopback temp HOME, daemon then killed, notice asserted visible + starter jargon-asserted in rig; crew eyeball provisional). Residuals: footer API/SSE reference still renders in starter (next candidate); reconnect itself is EventSource-native (no manual retry button — closed variant tells starter to reload); director eyeball is the craft gate. Original queue text: client `EventSource('/api/events')` has only `state`/`telemetry` listeners — no `onerror`/`onopen` — so if the daemon dies/restarts the Board silently shows stale state forever and a starter vibe coder gets no signal (residual from the 2026-12-14 03:46 slice). Visible notice when the SSE link drops: starter plain words (no daemon/SSE/pid jargon), advanced technical wording, honest stale-data framing, clears automatically on reconnect (onopen / next state/telemetry), `role=status`, ink/stone/brass identity, reduced-motion respected, narrow first-class, no emoji icons. EventSource auto-reconnects and `onerror` fires on transient drops: small grace delay before showing (PROVISIONAL, recorded in tick), `readyState` CLOSED (no retry coming) shown immediately and worded honestly vs CONNECTING (retrying). Adjacent audit: `#health` header renders `daemon pid … · live` in starter too — plain-words it in this slice; starter fetch failures (PromptUp/run/undo/workflow/transcript) already plain ("Could not reach RA on this computer"). P7: notice reflects real EventSource state only, no simulated metrics. *Proof:* hostile pins (notice markup hidden by default, starter wording jargon-free, onerror/onopen wiring, grace/readyState state machine incl. repeated errors + error-then-open + mode toggle while disconnected, a11y role), scoped + full ra/tests + ownwork + anubis exact numbers, desktop+narrow screenshots of the disconnected notice (daemon killed after load, method labelled, temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter jargon-leak audit (footer + palette + undo panel): **DONE 2026-12-14 (loop iteration):** footer split into server-rendered starter/advanced variants (CSS mode-gated, no-JS correct): starter plain words ("This page talks only to RA running on your own computer"), advanced keeps full API/SSE reference; Ctrl+K palette commands carry `data-palette-mode` — 10 Advanced section jumps (MoA/harness/worktree/intelligence…) hidden in Starter even on exact jargon query (pure `paletteItemVisible` extracted + hostile-tested, unknown mode fails safe to starter), "Switch to Advanced mode" stays as the door, starter actions still list in Advanced (PROVISIONAL); starter undo panel terminal line dropped; mode-toggle aria-label plain. Audit pins: header + starter sections + undo panel + starter footer + starter palette labels jargon-free (daemon/SSE/API/pid/lane/harness/worktree/MoA/pass@/terminal/token/control-plane). +17 tests (board-starter-jargon, registered in offline-tests.txt; 1 stale board-p9 pin updated), full ra/tests 2213/0 (148 files; baseline 2196/147), anubis 394/5skip/0; screenshots `docs/assets/ra-board-starter-jargon-{starter,starter-narrow,palette-starter,advanced}-2026-12-14.png` (live daemon loopback temp HOME, footer/palette leak-asserted in rig; crew eyeball provisional). Residuals: starter workflow cards show raw workflow-file descriptions (queued below); shared payloads still carry advanced fields (starter render never reads them); director eyeball is the craft gate. Original queue text: footer API/SSE reference renders in Starter (residual from connection-notice slice); audit whole starter surface (header, starter sections, footer, Ctrl+K palette, shared panels) for daemon/SSE/API/pid/lane/harness/worktree/MoA/pass@ leaks, fix what is real in one slice — starter plain words, advanced keeps technical truth. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow-card description plain-words: **DONE 2026-12-14 (loop iteration):** `plainWorkflowDescription` in `ra/src/server/plain-words.ts` server-precomputes the starter card + plan-lede description (wired in `summarizeWorkflow` + `shapeWorkflowPreview`; client already branched starter-plain/advanced-raw, raw file description untouched). Bundled workflows (review-change, pilot-fix, matrix-refresh, meta-watch, pack-inventory, profile-iterate) get hand-written plain copy, guarded by a signature fragment so a user workflow reusing a bundled name for a different job never inherits misleading copy (PROVISIONAL wording, director eyeball is the craft gate). Unknown workflows: paths/URLs/secret names via plainMessageText, phrase-first jargon swaps (MoA/Legion/harness/worktree/lane/token/daemon/SSE/API/pid/pass@/terminal/endpoint), phase tags dropped, emoji stripped, 240-char cap. Missing/empty/two-word/mostly-jargon text falls back to an honest stand-in ("A saved multi-step plan. Open it to see each step in plain words before anything runs.") instead of leaking or inventing a purpose; private-file flag preserved for the plan warning. +23 tests (`ra/tests/board-workflow-plain-description.test.ts`, registered in offline-tests.txt: bundled six starter-plain/advanced-raw, name-reuse, swaps, path/secret/emoji hostile, fallback matrix, huge cap, client wiring pin), full ra/tests 2236/0 (149 files; baseline 2213/148), anubis 394/5skip/0. Screenshots `docs/assets/ra-board-workflow-card-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME, all 6 starter cards jargon-asserted in rig, advanced raw asserted; crew eyeball provisional). Residuals: workflow input-help descriptions still only path-plain (jargon there is a later candidate); shared payload still carries raw description (starter render never reads it); a full /tmp tmpfs (leaked RA test temps) red-failed the first full run with ENOSPC — cleaned RA temps, re-ran green with TMPDIR on disk. Original queue text: workflow cards in Starter show raw workflow-file descriptions ("MoA review of a git diff, gated by scoped tests…", "Fleet pilot Legion leg: scout → pin-test evidence…") — server-precompute a plain description like skills-card plainDescription, advanced keeps raw. Found 2026-12-14 starter jargon audit screenshots.
- [x] Starter workflow input-help plain-words completion: **DONE 2026-12-14 (loop iteration):** `plainWorkflowInputHelp` in `ra/src/server/plain-words.ts` server-precomputes starter input help (wired in `summarizeInputs`; client already branched starter-plain/advanced-raw, raw file help untouched, `descriptionPrivateFile` warning preserved). Shared swap engine extracted (`applyPlainSwaps`, also used by the card description) and extended for input-help vocabulary: JSON/HTML/URLs/cwd/argv added to the jargon bar (file extensions exempt — `run name-summary.json` stays a file name), schema shapes `[{id, model}]` read "list", backticks dropped, typed options (`--pack`) and phase tags dropped, recorded→practice, snapshot→saved copy, fence→agreed file list, YYYY-MM-DD→year-month-day, angle-bracket path tokens plain-labelled, prose slashes (and/or, 1/2) untouched. Short plain help passes through capitalised with no invented full stop; missing/empty help stays empty; mostly-jargon (>35%, same bar as card) or still-jargon help falls back to "The workflow file explains this in technical words — Advanced mode shows the exact words." (PROVISIONAL wording, director eyeball is the craft gate) instead of leaking or inventing a purpose; 300-char cap. Adjacent audit found real leaks and fixed them: input labels were raw camelCase in Starter — new server-precomputed `plainName` (`plainInputName`: "Fetch timeout (milliseconds)", "Test files", "Run name", "Saved copy file"; path-like/secret-looking names read "Setting", capped) for starter label + aria-label, advanced keeps raw name; boolean inputs read Yes/No in Starter (values unchanged). Input defaults verified path-plain and left so (value-bearing; jargon-swapping a default would misstate what an untouched field submits). +25 tests (`ra/tests/board-workflow-plain-input-help.test.ts`, registered in offline-tests.txt: all 18 bundled inputs starter-plain/advanced-raw against the real workflow defs, swaps, schema/flag/backtick hostile, home/windows/.env/id_rsa, huge/control/emoji, prose slashes, fallback matrix incl. private-flag preservation, plain-name matrix, client wiring pin), scoped 85/0 across the three workflow-plain files, full ra/tests 2261/0 (150 files incl. ownwork 21/3; baseline 2236/149), anubis 394/5skip/0. Screenshots `docs/assets/ra-board-workflow-input-help-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME, meta-watch inputs jargon-asserted in rig, advanced raw asserted; crew eyeball provisional). Residuals: JSON input defaults still display raw `[]` in starter fields (value-bearing; a plain display for structured defaults is a later candidate); shared payload still carries raw help (starter render never reads it); first full run mass-failed on a nonexistent TMPDIR dir (crew error, named) — created it, re-ran green with TMPDIR on disk. Original queue text: workflow input-help descriptions are only path-plain (`plainMessageText`) — jargon in input help (lane/harness/worktree/MoA/token/daemon/SSE/API/pid/terminal/pass@/endpoint) still reaches Starter; reuse the `plainWorkflowDescription` jargon swaps server-side, starter renders plain only, advanced keeps raw, private-file flag/warning preserved. Audit adjacent starter input surfaces (labels/defaults) in the same pass. Residual from the 2026-12-14 workflow-card slice.
- [x] Starter structured workflow-input defaults plain display: **DONE 2026-12-14 (loop iteration):** `plainStructuredDefault` in `ra/src/server/plain-words.ts` server-precomputes the starter display of JSON input defaults (wired in `summarizeInputs`; client branches starter-plain/advanced-raw, raw JSON untouched for Advanced): empty list reads "Empty list — nothing in it yet", non-empty lists/sets are counted honestly with at most three items / four entry names spelled out ("List with 1 item: hooks.test.ts in tests", matrix-refresh candidates "List with 3 items: a set of details…"), nested structures summarised never dumped, yes/no/numbers inside in plain words, 220-char cap. Secret/path/URL strings inside a structure never show (plain label / "a private value" + `defaultPrivateFile` warning in Starter); control/emoji stripped. Untouched field submits the raw default exactly as before (dataset rawValue, test-pinned through `resolveInputs`); edited structured values are JSON-checked client-side before preview with a plain note ("nothing was previewed… switch to Advanced") so plain-words text can never be silently submitted as the value, and a hint under every starter structured field says leave-as-is vs Advanced (PROVISIONAL wording, director eyeball is the craft gate). Adjacent audit found and fixed a real defect: the raw default was capped at 500 chars, truncating matrix-refresh's 833-char candidates default into invalid JSON on untouched submit in both modes — cap is now the form's own `INPUT_VALUE_MAX`, and a default longer than that omits the raw value whole (`defaultTooLarge`, Advanced hint shown) so an untouched field submits nothing and the saved default applies exactly, never truncated. Preview `plainInputs` now reads plain input name + structured value (was raw camelCase + raw `[]`); number/string/boolean defaults verified already plain (15000, path-plain, Yes/No). +14 tests (`ra/tests/board-workflow-plain-structured-default.test.ts`, registered in offline-tests.txt: bundled meta-watch/review-change/matrix-refresh starter-plain/advanced-raw, huge 10k/deep-50 nesting, secret/path/URL/key hostile, control/emoji, no-JSON-syntax pin, untouched-payload + oversized-omission pins, preview plain inputs, client wiring pins), scoped 99/0 across four workflow files, full ra/tests 2275/0 (151 files; baseline 2261/150), anubis 394/5skip/0. Screenshots `docs/assets/ra-board-workflow-structured-default-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME, meta-watch starter plain + hint asserted and advanced raw `[]` asserted in rig; crew eyeball provisional). Residuals: shared payload still carries raw default (starter render never reads it; dataset holds it for untouched submit — same accepted pattern as path-plain defaults); starter structured editing still requires exact JSON syntax if edited (hint + plain refusal, Advanced is the precise path); director eyeball is the craft gate. Original queue text: JSON input defaults still display raw `[]` / raw JSON in starter fields (residual from 2026-12-14 input-help slice). Starter shows structured defaults (lists/sets/yes-no/numbers inside) in plain words without changing what an untouched field submits; editing must stay honest (never silently corrupt a structured value — plain note + Advanced path); Advanced keeps raw JSON. Audit adjacent starter default surfaces (string/number/boolean defaults, secret/path-looking values inside structures, oversized defaults) in the same pass. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter skill/workflow name plain-words: **DONE 2026-12-14 (loop iteration):** `plainDisplayName` in `ra/src/server/plain-words.ts` (slug/camel/snake → words, `perf`→speed, PromptUp/De-slop proper names, word-names kept verbatim, secret/path/URL-looking → honest fallback, capped 48, controls/emoji stripped) server-precomputes `plainName` (workflow summary + plan preview + skills API + skill import/remove previews), `plainTitle` (plan steps, raw-id fallback plain) and `plainWorkflow` (run snapshot); client starter headings/aria read plain, Advanced keeps exact name, raw name still drives selection/submission/removal (wiring-pinned). +11 tests (`ra/tests/board-plain-display-name.test.ts`, registered in offline-tests.txt: bundled skill/workflow names, hostile huge/empty/control/emoji/secret/path/URL, summary/preview/snapshot/API raw-kept, client wiring), scoped 148/0 across five files, full ra/tests 2286/0 (152 files; baseline 2275/151), anubis 394/5skip/0. Screenshots `docs/assets/ra-board-plain-name-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME; starter heads asserted plain — Speed hunt/PromptUp/De-slop — crew eyeball provisional). Residuals: skill/workflow names inside server summary/message sentences (import/remove/run messages) still quote the raw slug; project-skill descriptions on starter cards still carry their own jargon (separate surface); director eyeball is the craft gate. Original queue text: starter card headings, plan heading, run heading and their aria labels still show raw slug names (bundled skills `de-slop`/`perf-hunt`/`promptup`, workflows `meta-watch`/`review-change`, plan step titles falling back to raw step ids) while descriptions/help/defaults are already plain. Starter shows the name in plain words (server-precomputed); Advanced keeps the exact name; the raw name is still what selection/submission uses, never the plain label. Hostile names (huge/empty/control/emoji/secret/path/URL-looking imported names) must not leak in starter. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter message-sentence plain-words: **DONE 2026-12-14 (loop iteration):** `plainQuotedSlugs` in `ra/src/server/plain-words.ts` (quoted slugs → plain display name, single plain words/unquoted exact, secret/huge quoted slugs capped/hidden) + server-precomputed `plainMessage` beside raw `message` on workflow snapshot + preview/launch failures (unknown/broken/input/pack/shape errors, plain available-list), skill import/remove results; starter-intended sentences fixed at source (remove refusals/changed, import refusal quoted slugs, collision plain/replacesPlain, remove shadowPlain) and import preview gained `plainSummary`; client starter reads plain, Advanced keeps exact sentence, raw name still drives selection/submission/removal. +15 tests (`ra/tests/board-plain-message.test.ts`, registered in offline-tests.txt: quoted-slug transform, hostile huge/secret/path/URL names, running/unknown/broken/input workflow errors, import/remove result+refusal+collision+shadow sentences, client wiring), scoped 71/0 across three files (two contention timeouts in one run, solo re-runs green), full ra/tests 2299 pass / 2 fail across 153 files — both fails 5s contention timeouts (daemon list-sessions, stress-w2 narrow pins) with solo re-runs green 7/0 + 19/0, total 2301 = baseline 2286 + 15; anubis 394/5skip/0. Screenshots `docs/assets/ra-board-plain-message-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME; starter/narrow result sentences asserted plain — Speed check helper / Till helper pro — advanced exact raw-check-helper; crew eyeball provisional). Residuals: collision sentence still names the existing source in parentheses (bundled/user/project); project-skill descriptions on starter cards still carry their own jargon (separate surface); director eyeball is the craft gate. Original queue text: server result/run/refusal sentences still quote raw slug names in starter ("Running meta-watch…", Added "perf-hunt", Removed "de-slop", refusal/error quotes, workflow unknown/broken/input errors) while headings are already plain. Server-precompute `plainMessage` beside every raw `message` on those surfaces; starter reads plain, Advanced keeps the exact sentence; hostile names (huge/empty/control/emoji/secret/path/URL-looking) must not leak in starter. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter skill-collision source plain-words: **DONE 2026-12-14 (loop iteration):** `plainSkillSource` in `ra/src/server/plain-words.ts` (bundled→"the copy built into RA", user→"a copy in your personal skills", project→"a copy that lives in this project", unknown/hostile→"a copy RA already has", never raw) wired into import collision `plain`/`replacesPlain`/`plainWarnings` and shared by remove copy labels (local duplicate deleted); Advanced keeps raw `source`/path/target. +5 tests (`ra/tests/board-plain-skill-source.test.ts`, registered in offline-tests.txt: known sources, hostile huge/secret/path/URL/control/emoji/non-string sources, bundled/user/project collisions with raw source+path kept), scoped 79/0 across five files, full ra/tests 2304 pass / 2 fail across 154 files — both fails 5s contention timeouts (daemon list-sessions, stress-w2 narrow pins) with solo re-runs green 7/0 + 19/0, total 2306 = baseline 2301 + 5; anubis 394/5skip/0. Screenshots `docs/assets/ra-board-collision-source-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback temp HOME, pasted perf-hunt colliding with the built-in copy; starter/narrow warning + checkbox asserted plain in-page, advanced exact perf-hunt + raw path; crew eyeball provisional). Residuals: project-skill descriptions on starter cards still carry their own author jargon (separate surface); director eyeball is the craft gate. Original queue text: collision `plain`/`replacesPlain` still name the existing copy's raw source in starter ("already exists (bundled)", "a user skill with that name exists") while skill cards/remove already say built-into-RA / your personal skills / this project. Shared `plainSkillSource` in plain-words.ts (unknown/hostile source never leaks), wired into import collision + remove copy labels; Advanced keeps raw `source`/path. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter skill-card description plain-words: **DONE 2026-12-14 (loop iteration):** `plainSkillDescription` in `ra/src/server/plain-words.ts` server-precomputes the starter skill description, wired into `/api/skills` cards (`normalizeSkills`), starter import preview and starter remove preview/copy labels; Advanced keeps the raw description exactly. All 11 bundled skills get hand-written plain copy guarded by a signature fragment (a project/user skill reusing a bundled name for a different job never inherits it; PROVISIONAL wording, director eyeball is the craft gate). Unknown descriptions: paths/signed URLs/secret names via plainMessageText, shared phrase-first jargon swaps plus skill-author vocabulary (refactor/lint/commit/deploy/markdown/frontmatter/regex), emoji/control stripped, 240-char cap; missing/short/mostly-jargon/still-jargon falls back to an honest stand-in ("A saved recipe RA can follow. Advanced mode shows the author's exact words."); private-file flag preserved for the starter warning. +31 tests (`ra/tests/board-plain-skill-description.test.ts`, registered in offline-tests.txt: bundled eleven, name-reuse, swaps, signed-URL/secret-path/emoji/control hostile, fallback matrix, huge cap, /api/skills + client wiring pins), scoped 95/0 across five files, full ra/tests 2335 pass / 2 fail across 155 files — both fails 5s contention timeouts (stress-w2 narrow pins, sessions-v2 fork) with solo re-runs green 19/0 + 9/0, total 2337 = baseline 2306 + 31; anubis 394/5skip/0. Screenshots `docs/assets/ra-board-skill-desc-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (live daemon loopback, temp HOME, one project skill; starter/narrow plain asserted in-page with no raw leak, advanced exact raw descriptions; crew eyeball provisional). Residuals: starter import preview when-to-use/body still author words with only path tokens rewritten (decision surface, separate slice); director eyeball is the craft gate. Original queue text: skill descriptions on starter cards (and the same description in starter import/remove previews) still carry their own author jargon — `plainDescription` is only `plainApprovalText` (path tokens + bare secret names), so operator words (diff/commits/harness/lane/token/daemon/API…), signed URLs, emoji, control characters and huge text reach starter verbatim, while workflow cards already got hand-written bundled copy + jargon swaps + honest fallback (`plainWorkflowDescription`). Shared `plainSkillDescription` in plain-words.ts: bundled skills get hand-written plain copy guarded by a signature fragment (a project/user skill reusing a bundled name for a different job never inherits it), unknown descriptions translated (paths/URLs/secret names plain, phrase-first jargon swaps, emoji/control stripped, capped), missing/short/mostly-jargon/still-jargon falls back to an honest stand-in instead of leaking or inventing a purpose; private-file flag preserved for the starter warning; Advanced keeps the raw description exactly. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter skill-import "use it when" plain-words: **DONE 2026-12-14 (loop iteration):** `plainSkillWhenToUse` in `ra/src/server/plain-words.ts` (shared `plainSkillAuthorText` core with the description; bundled hand copy for all 11 skills signature-guarded, unknown text translated, honest fallback, private-file flag preserved) now precomputes the import preview's `plainWhenToUse`; Advanced keeps raw `whenToUse`, body preview stays verbatim. Proof: `ra/tests/board-plain-skill-when.test.ts` 21 tests (bundled copy, name-reuse guard, signed URL/path/secret/emoji/control/huge/mostly-jargon hostile, import-preview integration); full ra 2,356/2 contention timeouts solo-green (2,358 total, baseline 2,337/0; WEBSEARCH 5s timeouts under fleet load, 4/4 solo), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skill-when-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (crew eyeball provisional, director eyeball is the craft gate). Original queue text: the import preview's `plainWhenToUse` is only `plainApprovalText` (path tokens + bare secret names), so author jargon (diff/commits/harness/lane/token/daemon/API…), signed URLs, emoji, control characters and huge text reach starter verbatim, while the same preview's description already goes through `plainSkillDescription` (bundled copy + jargon swaps + honest fallback). Shared `plainSkillWhenToUse` in plain-words.ts: bundled skills get hand-written plain copy guarded by a signature fragment (a skill reusing a bundled name for a different job never inherits it), unknown text translated (paths/URLs/secret names plain, phrase-first jargon swaps, emoji/control stripped, capped), missing/short/mostly-jargon/still-jargon falls back to an honest stand-in instead of leaking or inventing a trigger; private-file flag preserved for the starter warning; Advanced keeps the raw `whenToUse` exactly. The body preview stays verbatim (paths/secrets plain only) — it is the trust-decision evidence, not descriptive copy. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan step role/tool plain-words: the plan preview's plain step line still interpolates the raw operator vocabulary — agent steps read "Ask an AI helper (scout)" / "(critic)" / "(verify)" and tool steps "Run a tool on this computer: glob" / "git" / a declared slug like "snapshot-fetch" — while the step title, description, inputs, commands and warnings around it already speak plain words. Known roles (scout/builder/critic/verify/docs/planner) and built-in tools (grep/glob/read/git/test/shell) get hand-written plain copy ("look around and report back", "search the project's files for matching words"…); a declared/pack tool slug goes through `plainDisplayName` (emoji/control/huge/secret/path-safe, honest fallback); an unknown role (defence in depth — validation already refuses it) falls back the same way, never raw. Advanced keeps the exact role/tool in the step's raw line. Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). **DONE 2026-12-14 (loop iteration):** `plainStepRole`/`plainStepTool` in `ra/src/server/plain-words.ts` (known roles/tools hand copy, declared/pack slug via `plainDisplayName`, unknown/hostile generic fallback); starter commands line names a declared tool plainly too (caught by the screenshot rig: `snapshot-fetch: bun …` → `Saved copy fetch: bun …`, command stays readable approval evidence); advanced step raw line now carries exact `role`/`tool`. Proof: `ra/tests/board-plain-step-role-tool.test.ts` 10 tests (all roles/tools, declared slug, signed-URL/path/secret/emoji/control/huge hostile, recorded+live preview, parallel children, plainCommands, client wiring), registered in `scripts/offline-tests.txt`; full ra 2,346 pass / 1 fail (2,347 total, 154 files — the fail is the pre-existing keyless-WEBSEARCH real-network test timing out at its 5s cap in this environment; solo file 16/0 with a 60s timeout, network latency not code), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-step-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture workflow, temp HOME, plan preview in-frame, nothing run; crew eyeball provisional, director eyeball is the craft gate). Residual: transcript-open error still echoes the raw session id to starter (`unknown session: <id>`, ids can be project paths) — next candidate.
- [x] Starter transcript-open error plain-words: **DONE 2026-12-14 (loop iteration):** server errors carry stable codes (`transcript_id_required`/`transcript_id_too_long`/`transcript_unknown_session`) + advanced `message` (exact user-supplied id kept) + fixed starter `plainMessage` (never id/path/jargon, honest next step) for missing/overlong/unknown; starter client renders `plainMessage` only (fixed plain fallback, never `body.error`/`message`), advanced renders `message || error`; adjacent diff/compare/skills-registry `body.error` renders verified inside `#advanced-mode` (audit test-pinned, starter skill cards already fixed-string). Proof: `ra/tests/board-plain-transcript-error.test.ts` 6 tests (hostile ids: project/home/windows paths, signed-URL, secret-looking, emoji/control, huge-under-cap, script tag, traversal — plain carries none of it, advanced exact, plain is one fixed sentence; client slice + adjacent-audit pins), registered in `scripts/offline-tests.txt`; scoped with board-transcript 61/0; full ra 2,374 pass / 0 fail (158 files, `bun test ra/tests` — keyless-WEBSEARCH passed this run, no network flake), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-error-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (real daemon 404 for hostile path-shaped id, temp HOME, leak-asserted in rig; crew eyeball provisional, director eyeball is the craft gate). Residual: shared error payload still carries advanced `message` with the raw id (starter render never reads it, test-pinned); no new starter leak named this tick — PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: opening a past conversation that RA cannot find echoes the raw session id to Starter (`unknown session: <id>` — ids can be project paths, e.g. `/tmp/bakery`), and the missing-id / overlong-id errors are jargon (`?id=<session id>`); the client renders `body.error` verbatim in both modes under the starter title "That conversation could not be opened". Server transcript errors gain a stable `error` code + advanced `message` (exact id kept — user-supplied decision/debug evidence) + starter `plainMessage` (never the id/path/jargon, honest next step) for all three cases, following the workflow-preview plainMessage pattern; starter client renders `plainMessage` only (fixed plain fallback, never `body.error`/`message`), advanced renders `message || error`. Adjacent audit: diff/compare `body.error` renders are inside `#advanced-mode` (hidden in Starter) and the skills-registry one likewise, starter skill cards already use a fixed string — verified, not part of this slice. *Proof:* hostile-id pins (project path, home/username path, windows path, signed-URL-looking, secret-looking, emoji/control/huge-but-under-cap, script tag — plainMessage carries none of the id or jargon, advanced message exact), missing/overlong plain, client slice pin (starter branch reads plainMessage, never body.error), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter + advanced screenshots of the error state (leak-asserted, temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter PromptUp change-list plain-words: **DONE 2026-12-14 (loop iteration):** `plainPromptUpChange` in `ra/src/server/plain-words.ts` (hand plain label for all 17 kinds promptup.ts emits, unknown/hostile kind → fixed "Wording improved", why swaps agent→RA / AGENTS.md·RA.md→"your project's saved rules" / brief→request, then plainMessageText paths/signed-links/secret-names stripped, capped 400, privateFile flagged) server-precomputed as `plainChanges` on `POST /api/promptup`; starter client renders `plainChanges` only (+ private-file warning line, never raw `changes`/`c.kind`); raw `changes` unchanged in payload for advanced/API. Proof: `ra/tests/board-plain-promptup-changes.test.ts` 13 tests (every-kind labels, hostile kind/why: home/.env, id_rsa quoted rule, signed URL, windows path, huge/control/empty why, API shape, client slice pin), registered in `scripts/offline-tests.txt`; scoped with board-p9+promptup 102/0; full ra 2,387 pass / 0 fail (159 files, `bun test ra/tests`), anubis 394/5skip/0; screenshots `docs/assets/ra-board-promptup-changes-plain-{starter,starter-narrow}-2026-12-14.png` (real daemon + temp project AGENTS.md, what-changed leak-asserted in rig; crew eyeball provisional, director eyeball is the craft gate). Residual: improved prompt text itself still carries the `## Project conventions (from AGENTS.md)` provenance heading (that is the prompt the user sends, not starter chrome — renaming would break dedupe); TUI overlay still shows raw kind (operator surface). Original queue text: the "Improve my words" what-changed list renders the raw change kind slug as its heading (`done-when:`, `preserve-code:`, `open-questions:`, `project-skipped:` …) and the raw `why` sentence, which can name `AGENTS.md`/`RA.md`, say "the agent", and quote project rules / skipped reasons verbatim (paths or secret-looking text possible). Server `/api/promptup` gains precomputed `plainChanges` (`{label, why}`: hand plain label per known kind, unknown kinds fall back to a fixed plain label — never the slug; why through plain-words swaps: agent→RA, project file names→"your project's saved rules", paths/secrets stripped, capped); starter client renders `plainChanges` only (fixed plain fallback, never raw `changes`); raw `changes` stay in the payload for advanced/API consumers unchanged. *Proof:* hostile change pins (unknown/hostile kind, path/secret/signed-URL in why, quoted rule with path, huge why, empty changes), known-kind label pins for every kind promptup.ts emits, client slice pin (renders plainChanges, never c.kind/c.why), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots of the improved-words panel (leak-asserted, temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter shared-chrome plain-words: **DONE 2026-12-14 (loop iteration):** workflow empty state split by host (starter plain: none saved yet is normal, everything above works without them; advanced keeps `ra workflow new <name>` terminal command), shared palette chrome plain for both modes (Quick actions button/dialog/list, "Type what you want to do…", "Write a request", plain-words hints; actions/mode-gating/keyboard contract unchanged), skip link "Skip to writing your request"; screenshot pass caught a real narrow defect — 390px palette overflowed because base #palette CSS followed the 640px media block and won the cascade — fixed with a narrow rule after the base rule + cascade pin. Proof: `ra/tests/board-plain-shared-chrome.test.ts` 5 tests (starter/advanced empty-branch pins, chrome wording both modes, palette actions/modes/keyboard unchanged, narrow cascade pin, static-chrome hostile pin), registered in `scripts/offline-tests.txt`; scoped shared-chrome+board-p9 49/0 (+board-workflow 85/0 pre-fix), full ra 2,392 pass / 0 fail (160 files, `bun test ra/tests`; baseline 2,387/159), anubis 394/5skip/0; screenshots `docs/assets/ra-board-chrome-plain-{starter,starter-narrow}-2026-12-14.png` (palette open, leak-asserted, temp HOME; crew eyeball provisional, narrow overflow visible pre-fix and gone post-fix). Residual: starter skill-import still names SKILL.md (the file the user pastes/links — identifier, not jargon); PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the chrome a vibe coder meets before any section still speaks operator — the saved-workflows empty state (rendered in both hosts) tells Starter to "Create one from the terminal with ra workflow new <name>", the shared palette button/dialog/placeholder say "Commands"/"command palette"/"Type a command or a section name…", one palette entry is "Write a request (composer)", palette hints say bare "starter", and the skip link says "Skip to the composer". Starter gets plain words (empty state: none saved yet is normal, everything above works without them, a set-up workflow will appear here; palette becomes quick actions in plain words for both modes — Advanced loses no function; skip link names writing your request); Advanced workflow empty state keeps the exact terminal command. *Proof:* client-slice pins (starter empty branch never carries the terminal command, advanced branch keeps it), rendered-chrome pins (no command-palette/composer wording in palette/skip link, quick-action wording present, palette actions/modes unchanged), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with palette open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan cost/step-count plain-words: **DONE 2026-12-14 (loop iteration):** `plainCostClass` in `ra/src/server/board-workflow.ts` (live: may cost money depending on the AI service you use, size limit is not a price, exact cost unknowable; practice: no AI cost, tool/check steps still really happen), preview carries both lines, client picks by detail and starter totals read plain counts (helper thinks / use tools / check the work / chooses what happens next); Advanced exact token cap + providers + routing counts unchanged. New `ra/tests/board-workflow-plain-cost.test.ts` (7 tests incl hostile modes, registered in `scripts/offline-tests.txt`); scoped workflow+p9 88/0, full ra 2,399 pass / 0 fail (161 files, baseline 2,392/160), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-cost-starter{,-narrow}-2026-12-14.png` (plan preview open, leak-asserted, temp HOME; crew eyeball provisional). Residual: starter plan commands line still shows raw `{cwd}` placeholders + command strings, and step titles keep operator words (grep/harness/matrix.ts) — next plain-words candidates; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the plan preview cost line is shared by both modes — a real run tells Starter it "caps itself at N tokens; that cap is a limit, not a price quote" and cost depends on "your providers", and the step-count line says "routing" steps. Starter gets a plain cost line (may cost money depending on the AI service you use; RA sets a spending-size limit first and cannot know the exact price before it runs — no tokens/providers words) and plain step counts (helper steps, tool steps, checks, steps that choose what happens next); Advanced keeps the exact token cap, providers wording and counts. *Proof:* preview pins (plainCostClass both modes jargon-free + honest, costClass unchanged), client-slice pins (starter branch reads plainCostClass + plain totals, advanced branch exact), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan commands + step-title plain-words: **DONE 2026-12-14 (loop iteration):** `plainPlanCommand` in `ra/src/server/plain-words.ts` describes each argv in human words (automatic checks / saved script by plain file label / saved history / delete / download site-words / administrator permission named / author-written shell points at Advanced; no shell text, `{cwd}` placeholders, flags, paths or secret values, private-file flag kept) wired into `plainCommands` + gate step plain line, starter heading "What this plan can run on your computer:"; `plainStepTitle` translates operator words in author titles ("grep harness matrix.ts" → "Search files for AI model setup table", pack parentheticals dropped, secret → "a private file" + flag); forEach note names "the suggestions you gave it", never `input.candidates`; Advanced exact commands/titles unchanged. New `ra/tests/board-workflow-plain-commands.test.ts` (9 tests incl hostile argv/titles, registered in `scripts/offline-tests.txt`); scoped 73/0 across 5 files, full ra/tests 2,407 pass + 1 SSE timeout flake (settled rerun board.test.ts 15/0; 2,408 tests/162 files, baseline 2,399/161), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-commands-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, leak-asserted, temp HOME; crew eyeball provisional). Residual: starter plan warnings write-scope labels still keep operator folder/file words (`matrix.ts in harness`, `group-{index}.ts in drafts` via plainPathLabel) — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the plan preview commands line still shows Starter raw command strings the plan preview commands line still shows Starter raw command strings (incl. literal `{cwd}` placeholders from workflow-declared tools), the gate step's plain line embeds the raw check command, and step titles keep operator words (grep/harness/matrix.ts) because word-form titles pass through `plainDisplayName` verbatim. Starter gets a plain description of what each command does (checks / saved script / saved history / delete / download / author-written command — no shell text, placeholders, flags, paths or secret values; private-file warning still flags), plain step titles with operator words translated, and a plain "What this plan can run on your computer:" heading; Advanced keeps exact commands/titles. *Proof:* describer + title pins (known/unknown/destructive/download/shell/secret/hostile), preview pins (plainCommands/plainTitle/gate plain jargon-free, commands/title raw unchanged), client-slice pins, scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan warnings write-scope plain-words: **DONE 2026-12-14 (loop iteration):** `plainWriteScope` in `ra/src/server/plain-words.ts` describes declared write scopes by kind + count only (code/automatic-check/web/picture/text/data/settings file, folder by role, private file first + `privateFile`, placeholder scope = "place decided when it runs", duplicates once, four kinds max + honest "N more places"); `plainWarnings` in `board-workflow.ts` reads "Some steps can change files: 1 place decided when it runs, 1 code file, and 1 automatic-check file." for matrix-refresh — no filenames, extensions, folder operator words, placeholders, paths or secret values; Advanced `warnings`/`writes` exact. *Proof:* `ra/tests/board-workflow-plain-warnings.test.ts` (9 tests incl hostile/secret/placeholder/duplicate/many, registered in `scripts/offline-tests.txt`); scoped 62/0 across 4 files, full ra/tests 2,417/0 across 163 files (baseline 2,408/162), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-warnings-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, warnings leak-asserted, temp HOME; crew eyeball provisional). Residual: starter plan commands still name saved scripts by operator file/folder labels (`cli.ts in src`, `apply-profiles-cli.ts in legion` via `plainPlanCommand`) — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the plan preview warning still lists Starter write scopes as operator file/folder labels (`matrix.ts in harness`, `group-{index}.ts in drafts` via `plainPathLabel` in `plainWarnings`), incl. literal `{index}`/`{input.…}` placeholders. Starter warning describes the write scope in plain words only — what kind of thing (code/text/web/picture/data/settings file, folder, private file, place decided when it runs) and how many places, capped honestly; no raw filenames, extensions, folder operator words, placeholders, paths, usernames or secret values; a private-file scope still flags clearly and sets `privateFile`; Advanced keeps exact write scopes. *Proof:* describer pins (known kinds/folders/placeholder/secret/hostile/duplicate/many), preview pins (plainWarnings jargon-free, warnings/writes raw unchanged), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter plan commands saved-script plain-words: **DONE 2026-12-14 (loop iteration):** `scriptLabel` in `ra/src/server/plain-words.ts` names a saved script by purpose words only (stem split + operator-word translation, extension/folder/version/entrypoint-marker dropped: `deploy.ts in scripts` -> "Run the saved \u201cPublish\u201d script", `apply-profiles-cli.ts in legion` -> "Run the saved \u201cApply AI model setups\u201d script", generic/secret/placeholder/tiny stems -> "Run a saved script on this computer"); read-a-file branch names kind only ("Read a code file", private/decided handled, check-file read no longer misread as checks); Advanced exact argv. *Proof:* `ra/tests/board-workflow-plain-commands.test.ts` +2 tests (known/generic/secret/placeholder/versioned/camelCase, read kinds), preview pins updated in board-workflow + step-role-tool; scoped 64/0 across 4 files; full ra/tests 2,417 pass / 2 fail across 163 files — both fails are the keyless-WEBSEARCH 5s network timeouts in tools-ra76, proven identical (14/2 solo) at baseline 2cc039f, unrelated to this slice; anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-scripts-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, leak-asserted, temp HOME; crew eyeball provisional). Residual: gate step plain line still says "Check by running tests" (operator word vs "automatic checks") — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: plan commands still name saved scripts by operator file/folder labels (`cli.ts in src`, `apply-profiles-cli.ts in legion`, `deploy.ts in scripts` via `scriptLabel`/`plainPathLabel` in `plainPlanCommand`), and the read-a-file branch leaks the same label. Starter names a script by its purpose words only (stem split + operator-word translation, extension/folder/version/entrypoint-marker dropped; generic/secret/placeholder stems read as a plain saved script; read branch names the file kind only); no filenames, extensions, folder operator words, placeholders, paths, usernames or secret values; Advanced keeps exact argv. *Proof:* describer pins (known/generic/secret/placeholder/hostile/versioned/camelCase), preview pins (plainCommands jargon-free, commands raw unchanged), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter workflow plan test-gate plain-words: **DONE 2026-12-14 (loop iteration):** `plainStep` gate test branch in `ra/src/server/board-workflow.ts` now reads "Check the work — run the project's automatic checks", matching the command-gate line; check files/cwd never reach the plain line, Advanced keeps raw title/kind. *Proof:* +1 test in `ra/tests/board-workflow.test.ts` (plain/hostile-files-cwd/empty gates, leak pins); scoped 59/0 across 3 files (baseline 58/0); full ra/tests **2,420 pass / 0 fail** across 163 files; anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-test-gate-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, gate line leak-asserted, temp HOME; crew eyeball provisional). Residual: step plain title still says "AI model setup table tests" and plan description "quick tests" (operator word in title/description translation) — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the plan preview gate step for a test check still reads "Check by running tests" (`plainStep` in `ra/src/server/board-workflow.ts`), the operator word every other starter surface translates to "automatic checks" (plain commands, step role/tool, results teaching). Starter gate line reads "Check the work — run the project's automatic checks", matching the command-gate line; no test file names, folders or paths from the check definition reach the plain line; Advanced keeps exact gate detail. *Proof:* preview pins (test gate plain line, hostile files/cwd never leak, command gate unchanged), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter plain-words automatic-checks wording: **DONE 2026-12-14 (loop iteration):** one rule in `ra/src/server/plain-words.ts` — starter plain surfaces say "automatic check(s)", never "test(s)" (PROVISIONAL phrasing): step title "AI model setup table automatic checks" (was "…table tests"), matrix-refresh description "run quick automatic checks on them" (was "check them with quick tests"), workflow/skill hand copy, shared swaps (smoke/scoped/bench/pass@ chain into the generic test swaps, a-test grammar), `testFiles` label "Automatic check files", skill display name "Automatic check first"; Advanced keeps exact raw title/description/labels. *Proof:* +5 tests in `ra/tests/board-workflow-plain-description.test.ts` (known workflow/skill copy test-free, generic swaps, title mapping, hostile secret/path/huge/empty), pins updated in plain-input-help + plain-display-name; scoped 133/0 across 5 files (baseline 117/0 across 4); full ra/tests **2,425 pass / 0 fail** across 163 files (baseline 2,420/0; first full run 2,422/3 — one display-name pin since fixed, two contention timeouts, settled re-run green); anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-plain-auto-checks-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, title/description asserted, whole plan test-word leak-asserted, temp HOME; crew eyeball provisional). Residual: bare secret-name words in prose ("api_key") still pass through `plainMessageText` untranslated — next plain-words candidate; step title "AI model setup smoke check" keeps "smoke"; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: the matrix-refresh plan preview step plain title still reads "AI model setup table tests" (raw title "harness matrix tests" via `plainStepTitle`) and its plain description "check them with quick tests" (hand copy in `KNOWN_WORKFLOW_PLAIN`), the operator word every other starter surface translates to "automatic checks" (plan commands, gate line, step role/tool, results teaching). Same leak in sibling surfaces sharing the helpers: workflow/skill hand copy ("run the tests", "List the tests", "tests pass"), shared swaps (`smoke tests` -> "quick tests", `scoped tests`, `bench` -> "test", `pass@` -> "test success rate"), and the `testFiles` input label "Test files". One rule: starter plain surfaces say "automatic check(s)" (PROVISIONAL phrasing, director eyeball is the craft gate), never "test(s)"; no raw paths/secrets/hostile text leak; Advanced keeps exact raw title/description/labels. *Proof:* describer pins (known hand copy test-free, generic swaps incl. a-test grammar, title/input-name mapping, hostile secret/path/huge/empty title+description), preview pins (plain title/description, raw unchanged), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter bare secret-name + smoke-check plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` runs inside `plainApprovalText` (so run summary/error, workflow/skill messages, descriptions, approval text all inherit): bare secret-name words read plain ("api_key"/env-style "OPENAI_API_KEY" → "private key", "access_token" → "private pass", "credentials" → "private details"; "password" stays), a value written after one ("password: …", quoted/bare assignment, Bearer, known key shapes, redaction placeholders, PEM header) hides as "(hidden)" with the private warning flag, status prose ("password: required") and usage-sense "token limit"/"budget token" untouched, secret-looking paths still label "a private file" + flag; "smoke check/test/gate" → "quick check"/"quick automatic check" in messages and step titles ("AI model setup quick check"), display/input names via shared word map. PROVISIONAL phrasing, director eyeball is the craft gate. +7 board-plain-secret-words tests (registered in offline-tests.txt), scoped board suites green after two regression fixes (path adjacency, token-limit), full ra/tests 2432/0 (164 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-words-starter{,-narrow}-2026-12-14.png` (real matrix-refresh plan preview, quick-check asserted, smoke/api_key leak-asserted absent, temp HOME; crew eyeball provisional). Residual: a secret value in plain prose with no name/separator ("the password is hunter2") is not hidden — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: bare secret-name words in prose ("api_key", "access_token", "OPENAI_API_KEY") still pass through `plainMessageText`/`plainApprovalText` untranslated into starter plain surfaces (run summary/error, workflow/skill messages, descriptions), and a secret value written after such a name ("password: …", "Bearer …", a bare known-prefix key) passes with it — workflow/skill author text is not redacted upstream. Step title "AI model setup smoke check" also keeps the operator word "smoke". One rule: starter plain surfaces say plain words for secret names ("private key" / "password" stays), hide any value written after one as "(hidden)" with the private warning flag, and say "quick check" for smoke check (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret names/values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (name translation incl. env-style names, value hiding incl. quoted/Bearer/known-prefix, smoke title + description + message, hostile huge/empty/path input), preview/run wiring unchanged, scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret-value-in-prose plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides a secret value stated in plain prose after a secret name — copula ("the password is hunter2", quoted passphrase, negated/plural), "is set to …", verb-first ("set the api key to …"), and a secret-looking value directly after the name ("password hunter2") — as "(hidden)" with the private warning flag; status prose ("the password is required/wrong/expiring", "the token is expired", "password manager", "token limit is 5000") stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. +4 board-plain-secret-words tests, scoped 97/0 (5 files) + 153/0 (6 files), full ra/tests 2436/0 (164 files, baseline 2432/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-prose-secret-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating both values in prose, "(hidden)" asserted, values leak-asserted absent; crew eyeball provisional). Residual: value separated from its name by other words ("the password for the bakery is hunter2"), reversed ("hunter2 is my password"), appositive ("the password, hunter2, was rejected") and plural name translation ("api keys") — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: a secret value written in plain prose after a secret name ("the password is hunter2", "your api key is …", quoted passphrase, negated/plural copula, secret-looking value directly after the name) still passes through `plainMessageText`/`plainApprovalText` unhidden into starter plain surfaces — only `name: value` / `name=value` / Bearer / known key shapes hide today. One rule: starter plain surfaces hide a prose-stated secret value as "(hidden)" with the private warning flag, while status prose ("the password is required/wrong", "the token is expired", "password manager") stays readable (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (copula/quoted/negated/plural/adjacency hiding, status-prose + ordinary-phrase preservation, hostile huge/empty/path input), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with a workflow plan preview open (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret-value separated/reversed/appositive/plural plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides a secret value separated from its name by a short prepositional/relative phrase ("the password for the bakery is hunter2", "the token that we use is …"), reversed ("hunter2 is my password", quoted passphrase first; secret-looking/quoted only, compound followers like "token limit"/"password manager" untouched), appositive/parenthetical ("the password, hunter2, was rejected", "your api key (abc123xyz) expired"), "is called/named …", and every item of a plural list ("the api keys are hunter2, correcthorse9 and thirdpass7", "api keys: hunter2, correcthorse9") — all as "(hidden)" with the private warning flag; plural compound names read plain ("api keys" → "private keys", "access tokens" → "private passes"; bare "tokens"/"passwords" stay counts/plain English, "tokens: 5000" untouched); status prose ("the password is required/wrong", "the password for the bakery is required", "the token is expired", "the access tokens were rotated", "password manager", "the token limit is 5000", ordinary appositives) stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. +6 board-plain-secret-words tests (17/0 in file, baseline 11/0), board suites scoped 536/0 (27 files), full ra/tests 2442/0 (164 files, baseline 2436/0; run twice, second after the called/named fix), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-separated-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating five values across the four forms, "(hidden)" ×5 asserted, values leak-asserted absent; crew eyeball provisional). Residual: dash appositive ("the password — hunter2 — was rejected"), reversed with an adjective ("hunter2 is my backup password"), longer relative separation ("the password we agreed on yesterday is hunter2") and question form ("my password? hunter2") still pass — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: a secret value separated from its name by other words ("the password for the bakery is hunter2"), reversed ("hunter2 is my password"), appositive ("the password, hunter2, was rejected"), a plural assignment/list ("api keys: hunter2", "the api keys are hunter2 and correcthorse9") and plural name translation ("api keys") still pass through `plainMessageText`/`plainApprovalText` unhidden/untranslated into starter plain surfaces (audited 2026-12-14: all four leak; plural copula hides only the first list value). One rule: starter plain surfaces hide these values as "(hidden)" with the private warning flag, plural secret names read plain ("private keys"), while status prose ("the password is required/wrong", "the password for the bakery is required", "the token is expired", "password manager", "the token limit is 5000", ordinary appositives) stays readable with no warning (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (separated/reversed/appositive/plural hiding, status-prose + ordinary-phrase preservation, hostile huge/empty/path input), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret dash/reversed-adjective/relative/question plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides dash-appositive values ("the password — hunter2 — was rejected"; en/hyphen dash, unclosed and unspaced too), reversed with up to two adjectives ("hunter2 is my old backup api key", quoted passphrase first), longer/bare relative separation ("the password we agreed on yesterday is hunter2", "the token you gave me last week is …", comma-relative, plural lists), and question form ("my password? hunter2", "my password? It's hunter2", quoted) — all as "(hidden)" with the private warning flag; status/ordinary prose ("the password is required/wrong", "the password — the one for the bakery — is required", "the token is expired", "password manager", "the token limit is 5000", "the token limit we set is 5000", "the tokens we used this month are 5000", "my password? I forgot it") stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. +7 board-plain-secret-words tests (24/0 in file, baseline 17/0), board suites scoped 528/0 (26 files), full ra/tests 2449/0 (164 files, baseline 2442/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-dash-relative-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating four values across the four forms, "(hidden)" ×4 asserted, values leak-asserted absent; crew eyeball provisional). Residual: numeric PIN in dash/question form ("the password — 1234 — was rejected", "my password? 1234"), exclamation form ("my password! hunter2"), reversed with three adjectives ("hunter2 is my very old backup password") and relative separation beyond seven words still pass — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: dash appositive ("the password — hunter2 — was rejected", en/hyphen dash and unclosed dash too), reversed with adjective(s) ("hunter2 is my backup password", "hunter2 is my old backup api key", quoted passphrase first), longer/bare relative separation ("the password we agreed on yesterday is hunter2", "the token you gave me last week is …", comma-relative, plural list), and question form ("my password? hunter2", "my password? It's hunter2", quoted) still pass through `plainMessageText`/`plainApprovalText` unhidden into starter plain surfaces (audited 2026-12-14: all leak). One rule: starter plain surfaces hide these values as "(hidden)" with the private warning flag, while status prose ("the password is required/wrong", "the password — the one for the bakery — is required", "the token is expired", "password manager", "the token limit is 5000", "my password? I forgot it", ordinary appositives/questions) stays readable with no warning (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (four forms hiding, status/ordinary preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret PIN/exclamation/three-adjective/long-relative plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides a numeric PIN in dash/question/exclamation form ("the password — 1234 — was rejected", "my password? 1234", "my password! 1234"; reversed/appositive/parenthetical/list PINs too, audited leaking), exclamation form ("my password! hunter2", "my password?! hunter2"), reversed with three adjectives ("hunter2 is my very old backup password"), and relative separation up to fourteen between-words ("the password we agreed on together at the bakery last Tuesday morning is hunter2", comma-relative, plural lists) — all as "(hidden)" with the private warning flag; status/ordinary/counting prose ("the password is required/wrong", "the token limit is 5000", "the password limit is 1234 attempts", "the password — 1234 attempts — was the limit", "my password? 1234 tokens were used", "my password? I forgot it", "my password! I forgot it again", "5000 is my very old backup token limit", long-relative status/compound forms) stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. *Proof:* +7 board-plain-secret-words tests (31/0 in file, baseline 24/0), board suites scoped 535/0 (26 files, baseline 528/0), full ra/tests 2456/0 (164 files, baseline 2449/0; first full run 2455/1 — stress-w2 narrow-render 5s contention timeout, 19/0 solo, settled re-run green), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-pin-exclamation-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating four values across the four forms, "(hidden)" ×4 asserted, values leak-asserted absent; crew eyeball provisional). Residual: semicolon form ("my password; hunter2"), reversed with four adjectives ("hunter2 is my very very old backup password"), relative separation beyond fourteen words, and parenthetical-relative ("the password (the one we agreed on yesterday) is hunter2") still pass — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: numeric PIN in dash/question form ("the password — 1234 — was rejected", "my password? 1234", also reversed/appositive PIN audited leaking), exclamation form ("my password! hunter2"), reversed with three adjectives ("hunter2 is my very old backup password") and relative separation beyond seven words ("the password we agreed on together at the bakery last Tuesday morning is hunter2") still pass through `plainMessageText`/`plainApprovalText` unhidden into starter plain surfaces (audited 2026-12-14: all leak). One rule: starter plain surfaces hide these values as "(hidden)" with the private warning flag, while status/ordinary prose ("the password is required/wrong", "the token limit is 5000", "the password limit is 1234 attempts", "the password — 1234 attempts — was the limit", "my password? I forgot it", "my password! I forgot it again", ordinary appositives/questions/exclamations, long-relative status/compound forms) stays readable with no warning (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (four forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret semicolon/four-adjective/beyond-fourteen/parenthetical-relative plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides the semicolon form ("my password; hunter2", "my password; it's 1234", reversed "hunter2; my password", plural lists and assignment-list semicolon continuations), reversed with four adjectives ("hunter2 is my very very old backup password", up to six between-words), relative separation up to twenty-four between-words ("the password we agreed on together at the bakery last Tuesday morning before the shop opened early is hunter2", plural lists), and parenthetical/dash relative ("the password (the one we agreed on yesterday) is hunter2", "the password — the one we agreed on yesterday — is hunter2", appositive/semicolon tails after a parenthetical) — all as "(hidden)" with the private warning flag; status/ordinary/count prose ("the password is required/wrong", "the token limit is 5000", "my password; I forgot it", "my password; 1234 tokens were used", ordinary semicolons/parentheticals, long-relative and parenthetical-relative status/compound forms, bare-plural counts) stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. *Proof:* +7 board-plain-secret-words tests (38/0 in file, baseline 31/0), board suites scoped 557/0 (27 files), full ra/tests 2463/0 (164 files, baseline 2456/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-semicolon-parenthetical-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating four values across the four forms, "(hidden)" ×4 asserted, values leak-asserted absent; crew eyeball provisional). Residual: reversed with seven adjectives, relative separation beyond twenty-four words, long parenthetical-relative ("the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is hunter2"), slash/pipe/ellipsis forms ("my password / hunter2") and unclosed appositive ("the password, hunter2 was rejected") still pass — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: semicolon form ("my password; hunter2", PIN and plural-list and reversed "hunter2; my password" audited leaking too), reversed with four adjectives ("hunter2 is my very very old backup password"), relative separation beyond fourteen words ("the password we agreed on together at the bakery last Tuesday morning before the shop opened early is hunter2") and parenthetical-relative ("the password (the one we agreed on yesterday) is hunter2", dash-relative and appositive/semicolon-after-parenthetical audited leaking too) still pass through `plainMessageText`/`plainApprovalText` unhidden into starter plain surfaces (audited 2026-12-14: all leak). One rule: starter plain surfaces hide these values as "(hidden)" with the private warning flag, while status/ordinary/count prose ("the password is required/wrong", "the token limit is 5000", "my password; I forgot it", "my password; 1234 tokens were used", ordinary semicolons/parentheticals/questions, long-relative and parenthetical-relative status/compound forms) stays readable with no warning (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (four forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret seven-adjective/beyond-twenty-four/long-parenthetical/slash-pipe-ellipsis/unclosed-appositive plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides reversed with seven adjectives ("hunter2 is my very very very very very very old backup password", up to twelve between-words), relative separation up to sixty-four between-words incl. an inner copula ("…while the rain was falling hard outside is hunter2" — greedy span, stated-value pass first so an early inner-copula end cannot hide the prose word and leak the value; inner stated values hide, a later clause's status/count stays readable), long parenthetical/dash relative ("the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is hunter2", semicolon/appositive tails too), slash/pipe/ellipsis forms ("my password / hunter2", no-space and double slash, pipe, "..."/"…", PIN, "it's" tail, reversed "hunter2 / my password", plural lists with slash/pipe joints) and unclosed appositive ("the password, hunter2 was rejected", PIN, end-of-text) — all as "(hidden)" with the private warning flag; status/ordinary/count prose ("the password is required/wrong", "the token limit is 5000", ordinary slashes/pipes/ellipsis/parentheticals, long-relative and parenthetical-relative status/compound forms, counting numbers after separators) stays readable with no warning. PROVISIONAL phrasing, director eyeball is the craft gate. *Proof:* +8 board-plain-secret-words tests (46/0 in file, baseline 38/0), board suites scoped 550/0 (26 files), full ra/tests 2450/0 (161 files, `bun test` in ra/; prior iteration's 2463/0 across 164 files evidently used a wider invocation — delta here is the +8 file tests), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-separator-unclosed-starter{,-narrow}-2026-12-14.png` (temp-HOME user workflow card stating five values across the new forms, "(hidden)" ×5 asserted, values leak-asserted absent; crew eyeball provisional). Residual: arrow forms ("my password -> hunter2", "my password → hunter2"), backslash form ("my password \\ hunter2"), reversed beyond twelve between-words, and parenthetical-relative beyond twenty-five words inside still pass — next plain-words candidate; PromptUp A/B above stays blocked on a director-approved live lane. Original queue text:  reversed with seven adjectives ("hunter2 is my very very very very very very old backup password"), relative separation beyond twenty-four words (incl. an inner copula — "…while the rain was falling hard outside is hunter2", audited false-hiding "falling" and still leaking), long parenthetical/dash relative ("the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is hunter2", semicolon/appositive tails too), slash/pipe/ellipsis forms ("my password / hunter2", "my password | hunter2", "my password... hunter2", no-space slash, PIN, "it's" tail, reversed "hunter2 / my password", plural lists) and unclosed appositive ("the password, hunter2 was rejected", PIN, end-of-text) still pass through `plainMessageText`/`plainApprovalText` unhidden into starter plain surfaces (audited 2026-12-14: all leak). One rule: starter plain surfaces hide these values as "(hidden)" with the private warning flag, while status/ordinary/count prose ("the password is required/wrong", "the token limit is 5000", ordinary slashes/pipes/ellipsis/parentheticals/questions, long-relative and parenthetical-relative status/compound forms, counting numbers after separators) stays readable with no warning (PROVISIONAL phrasing, director eyeball is the craft gate); no raw secret values/paths/hostile text leak; Advanced keeps exact raw text. *Proof:* plain-words pins (five forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret markdown/which-is/assignment-pronoun/arrow/reversed-colon plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now unwraps a markdown-wrapped secret name first ("**password**: hunter2", "**password** is hunter2", "`password`: hunter2", "_password_: hunter2", colon-inside-wrap and env names too; ordinary emphasis untouched), hides a value stated inside the aside ("the password (which is hunter2) was rejected", dash/bracket/"it is" forms, plural and quoted too), assignment pronoun tails ("password: it is hunter2", "it's", "the value is" — the pronoun no longer hides in the value's place) and arrow forms ("password -> hunter2", "=>", "→"), reversed colon/equals/bracketed ("hunter2: my password", "hunter2 = my password", "(hunter2) is my password", PIN and quoted too), bracket values without the dangling bracket ("password [hunter2]"), unclosed appositive with semicolon tail ("my password, hunter2; was rejected"), and "the password equals hunter2". Status/ordinary/counting prose stays readable with no warning ("password: it is required", "(which is required)", "note: my password is required", "1234: password attempts", compound followers, ordinary markdown); markdown unwrap of a status name is the only rendering change there. +6 tests (board-plain-secret-words 52/0; board scoped 556/0 across 26 files), full ra/tests 2456/0 (161 files; baseline 2450), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-markdown-whichis-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig, crew eyeball provisional). Residuals: punctuation-joined values ("password.hunter2", "#"/"@"/"+"/"~"/"*" joiners), "password see hunter2" / "(see hunter2)", "the password reads hunter2" (next slice). Original queue text: hostile audit 2026-12-14 17:46 of the prior slice found real leaks through `plainMessageText`/`plainApprovalText` — markdown-wrapped names ("**password**: hunter2", "**password** is hunter2", "`password`: hunter2", "_password_: hunter2"), value stated inside the aside ("the password (which is hunter2) was rejected", dash and bracket forms too), assignment pronoun ("password: it is hunter2" hides "it" and leaks the value; "it's" and "the value is" too), arrow forms ("password -> hunter2", "password → hunter2", "=>" misrenders), reversed colon/equals/bracketed ("hunter2: my password", "hunter2 = my password", "(hunter2) is my password"), bracket value misrender ("password [hunter2]" → "(hidden)]"), unclosed appositive with semicolon tail ("my password, hunter2; was rejected"), and "the password equals hunter2". Hide secret-looking/quoted/PIN values in these forms (copula/assignment tails keep the prose-word status guard, so "password: it is required" and "**password** is required" stay readable with no warning; counting/compound prose untouched; PROVISIONAL phrasing, director eyeball is the craft gate); Advanced keeps exact raw text. Residuals noted for a later slice: punctuation-joined values ("password.hunter2", "#"/"@"/"+"/"~"/"*" joiners), "password see hunter2" / "(see hunter2)", "the password reads hunter2". *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret punctuation-joiner/see/reads-says plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides punctuation-joined values ("password.hunter2", "#"/"@"/"+"/"~"/"*"/"%"/"&"/"!"/"?"/"$"/"^"/"<…>"/"\"/"_"/"-" joiners, spaced joiners, plural/env names, quoted and PIN values, reversed "hunter2.password"; joined PIN needs three digits so "password#1" stays), see-forms ("password see hunter2", "the password (see hunter2) was rejected", bracket/dash/comma asides, "see also", assignment/copula see-tails), and reads/says forms ("the password reads hunter2", "my password says hunter2", "reads as", "says:", past/plural, "is read/shown as", shows/displays/spells/contains/holds) as "(hidden)" with the private warning flag; secret-looking/quoted/PIN values only, so status/ordinary/counting prose ("password is required", "the password reads clearly", "see the password policy", "password see the policy", "password.manager", "password.txt", counting numbers) stays readable with no warning; Advanced keeps exact raw text. Residuals: plain-word values in these forms ("password.correcthorse", "password see correcthorse", "the password reads correcthorse"), reversed see ("see hunter2, my password"), lists-verb ("the password lists hunter2") (next slice). *Proof:* `ra/tests/board-plain-secret-words.test.ts` 58/0 (541 expects; forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), board scoped 562/0 (26 files), full ra/tests 2483/0 (164 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-joiner-see-reads-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig, crew eyeball provisional). Original queue text: hostile audit 2026-12-14 18:16 of the prior slice found real leaks through `plainMessageText`/`plainApprovalText` — punctuation-joined values ("password.hunter2 was rejected", "#"/"@"/"+"/"~"/"*"/"%"/"&"/"!"/"?"/"$"/"^"/"<…>"/"\"/"_"/"-" joiners, spaced joiners, plural/env names, quoted and PIN values, reversed "hunter2.password"), see-forms ("password see hunter2", "the password (see hunter2) was rejected", bracket/dash/comma asides, "see also", "password: see hunter2" hides "see" and leaks the value), and reads/says forms ("the password reads hunter2", "my password says hunter2", "reads as", "says:", past/plural, "is read/shown as" misrenders, shows/displays/spells). Hide secret-looking/quoted/PIN values in these forms (status/ordinary/counting prose stays readable with no warning: "password is required", "the password reads clearly", "see the password policy", "password see the policy", "password.manager", "password#1", "password.txt", counting numbers; counting/compound prose untouched; PROVISIONAL phrasing, director eyeball is the craft gate); Advanced keeps exact raw text. Residuals noted for a later slice: plain-word values in these forms ("password.correcthorse", "password see correcthorse", "the password reads correcthorse"), reversed see ("see hunter2, my password"). *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret plain-word-value/reversed-see plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides plain-word (letters-only) values in punctuation-joiner forms ("password.correcthorse", all joiners, spaced, plural/env, reversed "correcthorse.password", list continuation), see-forms ("password see correcthorse", "(see correcthorse)", "see also", plural/env, list), and reads/says forms ("the password reads correcthorse", says/reads-as/says:/past/plural/is-read-as/shows/displays/spells/contains/holds, list), via a plain-word guard (prose/status words, explicit adverb list \u2014 "-ly" passwords like "dragonfly" hide, greetings/pointing words, compound followers, file extensions, discourse openers, env-style names stay readable); and reversed see ("see hunter2, my password", "see also hunter2 \u2014 that's my password", dash/bracket asides, "see also:", "(see hunter2) my password", "?"/"!" separators, PIN/quoted/plain-word values, adjective run-ups, plural/env names, and/or/comma list values). Status/ordinary/counting prose stays readable with no warning ("password is required", "the password reads clearly", "see the password policy", "password see the policy", "my password says hello", "password.manager", "password#1", "password.txt", "see the docs, my password policy\u2026", "see below, my password is required", "see hunter2, my password manager is open"); Advanced keeps exact raw text. Tests: plain-words file 64/0 (686 expects; baseline 58/0), board scoped 568/0 (26 files), full ra/tests 2489/0 (164 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-plain-word-reversed-see-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig hiddenCount 6 leaks [], crew eyeball provisional). Residuals noted for a later slice: multi-word unquoted passphrases in these forms ("password see correct horse", "password see sunshine day", "see sunshine day, my password"), plain-word values in the other stated slots ("the password \u2014 correcthorse \u2014 was rejected", "the password, correcthorse, was rejected", "password [correcthorse]", "correcthorse is my password", "(correcthorse) is my password", "my password; correcthorse", "my password / correcthorse"), reversed underscore plain compound ("correcthorse_password"), reversed-see beyond twelve adjectives. Original queue text: hostile audit 2026-12-14 18:46 of the prior slice found real leaks through `plainMessageText`/`plainApprovalText` — plain-word (letters-only) values in punctuation-joiner forms ("password.correcthorse was rejected", "#"/"@"/"+"/"~"/"*"/"%"/"&"/"!"/"?"/"$"/"^"/"<…>"/"\\"/"_"/"-" joiners, spaced joiners, plural/env names, reversed "correcthorse.password", list continuation "password.correcthorse and staplebattery"), see-forms ("password see correcthorse", "(see correcthorse)", "see also", plural/env, list continuation), and reads/says forms ("the password reads correcthorse", "says"/"reads as"/"says:"/past/plural/"is read as"/shows/displays/spells/contains/holds, list continuation); and reversed see ("see hunter2, my password", "see also hunter2 \u2014 that's my password", dash/bracket asides, "see also:" colon, "(see hunter2) my password", "?"/"!" separators, PIN/quoted/plain-word values, adjective run-ups, plural/env names). Already hidden before this slice (probed): "password: see correcthorse" / "password: reads correcthorse" (assignment tail) and reversed-see with ";"/":"/"="/"/"/"|"/"..." separators. Hide plain-word values in these forms (status/ordinary/counting prose stays readable with no warning: "password is required", "the password reads clearly", "see the password policy", "password see the policy", "my password says hello", "the password says nothing", "password.manager", "password#1", "password.txt", "password@home", counting numbers, "see the docs, my password policy…", "see below, my password is required", "see hunter2, my password manager is open"; PROVISIONAL phrasing, director eyeball is the craft gate); Advanced keeps exact raw text. *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret multi-word-passphrase/plain-word-other-slots plain-words: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides multi-word unquoted passphrases in joiner/see/reads/reversed-see forms ("password see correct horse", "password see sunshine day", "see sunshine day, my password", "password.correct horse", 3- and 4-word too) under a bounded PROVISIONAL phrase rule (2–4 plain words in a stated slot, none prose/status/adverb/guard/counting, except a descriptive soft word — "correct horse", "old backup" — in non-final position; trailing prose/time/count words stay readable: "sunshine day today" hides two words), plain-word and phrase values in the other stated slots (dash/comma appositive, bracket/parenthetical, reversed copula incl. "(correcthorse) is my password" and article-keeping "the sunshine day is my password", semicolon, slash/pipe/unicode-ellipsis, question/exclamation, unclosed appositive, reversed colon/equals, parenthetical-relative tails), multi-word tails after assignment/copula/verb/separated/relative/aside-stated ("password: sunshine day"), reversed underscore plain compound ("correcthorse_password", "correcthorse_api_key", compound follower "correcthorse_password_manager"; compound prefixes "my_password"/"old_password"/"backup_password" and env names stay, flanked-underscore markdown unwrap fixed), and reversed-see/reversed-copula up to twenty-four adjectives. Status/ordinary/counting prose stays readable with no warning ("password is required", "password see the policy", "the password reads clearly now", "my password says hello there", "see the docs today, my password policy…", "password.manager", "password#1", "password.txt", "my_password is required", "password_manager is open", token-limit counts); Advanced keeps exact raw text. Tests: plain-words file 71/0 (828 expects; baseline 64/0), board scoped 575/0 (26 files), full ra/tests 2496/0 (164 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-multi-word-plain-slots-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig hiddenCount 9 leaks [], crew eyeball provisional). Residuals noted for a later slice: adjacent plain value ("password correcthorse", "password sunshine day" — compound ambiguity), reversed-see without a separator ("see sunshine day my password"), phrase beyond four words (5th word stays), numeric/symbol phrase words ("sunshine 1234 day"), guard-first phrases ("hello sunshine"), inner-relative non-soft plain phrase, lowercase env-prefix overhide ("openai_api_key" hides the prefix), reversed adjectives beyond twenty-four, space compound follower ("correcthorse_password manager" stays). Original queue text: hostile audit 2026-12-14 19:16 through `plainMessageText`/`plainApprovalText` found real leaks — multi-word unquoted passphrases in joiner/see/reads/reversed-see forms ("password see correct horse", "password see sunshine day", "see sunshine day, my password", "password.correct horse", "the password reads correct horse", 3-word too; the count guard on a following "day/week" even stops the first word hiding), plain-word values in the other stated slots ("the password \u2014 correcthorse \u2014 was rejected", comma appositive, "password [correcthorse]", "(correcthorse) is my password" / "correcthorse is my password", "my password; correcthorse", "my password / correcthorse", pipe/unicode-ellipsis, unclosed appositive, reversed colon/equals, parenthetical-relative tails), multi-word tails after assignment/copula ("password: sunshine day" hides only the first word), reversed underscore plain compound ("correcthorse_password", "correcthorse_api_key"), and reversed-see/reversed-copula beyond twelve adjectives. Already hidden (probed): hyphen-dash appositive, ASCII ellipsis, question/exclamation single plain word, assignment/copula/verb single plain word, aside-stated. Hide these with a bounded PROVISIONAL phrase rule (2\u20134 plain words, none prose/status/compound-follower/counting, in a stated slot only); status/ordinary/counting prose stays readable with no warning ("password is required", "password see the policy", "the password reads clearly now", "my password says hello there", "see the docs today, my password policy\u2026", "password.manager", "password#1", "password.txt", "my_password is required", "password_manager is open", token-limit counts); Advanced keeps exact raw text. *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret adjacent/no-separator/long-phrase plain-words residuals: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides adjacent plain values bare or before a status/time tail ("password correcthorse", "password sunshine day was rejected"; compound/status/greeting prose stays: "password manager", "password policy", "password is required", "password security tips", "password expires today"), reversed-see without a separator ("see sunshine day my password"), phrases up to eight words (5th+ word no longer stays), numeric/symbol phrase words ("password: sunshine 1234 day", "sunshine ! day"), guard-first phrases in stated slots ("password see hello sunshine", "hello sunshine is my password"; discourse guard-first only in aggressive assignment/copula slots), inner-relative plain phrases soft or not (comma-which, which-reads/says, separation-adjacent/appositive forms; inner stated value no longer sets the warning while leaking), lowercase known-provider/common env names read plain ("openai_api_key" → "private key", stated plain compounds still hide, compound-suffix copula values hide), reversed adjectives up to sixty-four, and space compound follower for underscore compounds ("correcthorse_password manager"); sentence periods are not secret joiners and value captures no longer bridge sentences. Status/ordinary/counting prose stays readable with no warning; Advanced keeps exact raw text. Tests: plain-words file 82/0 (958 expects; baseline 71/0), board scoped 601/0 (27 files), full ra/tests 2507/0 (164 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-adjacent-long-phrase-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig hiddenCount 9 leaks [] envPlain true, crew eyeball provisional). Residuals noted for a later slice: phrase beyond eight words (9th word stays), adjacent guard-first value ("password hello sunshine" stays, compound ambiguity), guard-middle phrase ("password: sunshine hello day" leaks hello day), symbol-first phrase ("password: $ sunshine day" leaks sunshine day), unknown lowercase env-prefix overhide ("bakery_password", "shop_token" hide the prefix), lowercase env compound follower raw ("openai_api_key_manager"), reversed adjectives beyond sixty-four. Original queue text: hostile audit 2026-12-14 19:46 through `plainMessageText`/`plainApprovalText` found real leaks/overhide — adjacent plain value ("password correcthorse", "password sunshine day", "my password correcthorse was rejected"; compound ambiguity, so bounded PROVISIONAL: bare or status/time tail only, compound/status/greeting prose stays: "password manager", "password policy", "password is required", "password security tips", "password expires today"), reversed-see without a separator ("see sunshine day my password"), phrase beyond four words (5th+ word stays, incl. reversed-see 5-word all leaking), numeric/symbol phrase words ("password: sunshine 1234 day", "sunshine 1234 day is my password", symbol middle words), guard-first phrases ("password see hello sunshine", "hello sunshine is my password"; assignment/copula hide only the guard word and leak the rest), inner-relative non-soft plain phrase ("the password we agreed on, which is sunshine day, was rejected"; comma-which and which-reads/says forms too, soft inner phrase sets the warning but leaks the text), lowercase env-prefix overhide ("openai_api_key" hides the prefix; known-provider/common env names read plain, stated plain compounds still hide), reversed adjectives beyond twenty-four, space compound follower ("correcthorse_password manager" stays; underscore compound only, dot-joiner follower stays). Status/ordinary/counting prose stays readable with no warning; Advanced keeps exact raw text. *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Starter secret long-phrase/guard-position/env-prefix plain-words residuals: **DONE 2026-12-14 (loop iteration):** `plainSecretWords` in `ra/src/server/plain-words.ts` now hides phrases up to sixteen words (assignment/copula/reversed/reversed-see/list/inner-relative captures; 17th word stays), adjacent greeting-first values bare or before a status tail ("password hello sunshine"; other guard-first compounds stay — PROVISIONAL bound), guard-middle phrases ("password: sunshine hello day", "sunshine see day"; greeting/stating words only, before ordinary words the phrase stops), symbol-first phrases ("password: $ sunshine day", "password: ! sunshine day", "password see $sunshine day"; pure-symbol token is a value, not sentence punctuation), unknown scope env names read plain ("bakery_password" -> "password", "shop_token" -> "private pass"; scope-word list extended PROVISIONAL, stated plain compounds still hide), env compound followers read plain ("openai_api_key_manager"/"OPENAI_API_KEY_MANAGER"/"api_key_manager" -> "private key manager"), reversed adjectives up to 128 between-words (copula/semicolon/separator/colon/bracket/see forms), and a setting verb before a stated compound keeps the verb so "set correcthorse_password to hunter2" hides both. Longer captures no longer let relative-adjacent/unclosed-appositive backtrack to a distant status tail over ordinary separation prose. Status/ordinary/counting prose stays readable with no warning; Advanced keeps exact raw text. *Proof:* +9 tests (plain-words 91/0; scoped board plain/workflow/p9 290/0 across 12 files), full ra/tests 2512 pass + 4 contention timeouts (daemon/board-p55/stress-w2, load ~4 on 1.5 CPU; all 4 green solo 7/0+10/0+19/0, effective 2516/0, 164 files; first full run reboot-killed, re-run), anubis 394/5skip/0; screenshots `docs/assets/ra-board-plain-secret-long-phrase-guard-env-{starter,starter-narrow}-2026-12-14.png` (fixture workflow description, temp HOME, leak-asserted in rig hiddenCount 9 leaks [] envPlain true, crew eyeball provisional). Residuals noted for a later slice: phrase beyond sixteen words (17th stays), adjacent guard-first beyond greetings ("password docs sunshine", "password below sunshine" stay), guard-middle beyond greeting/stating words ("password: sunshine manager opens" leaks manager opens), unknown env prefix beyond the scope list, symbol+count stated slot ("password see $ 5000 tokens" hides), relative/parenthetical separation beyond sixty-four, reversed adjectives beyond 128. Original queue text: hostile audit 2026-12-14 20:16 through `plainMessageText`/`plainApprovalText` to confirm residuals banked by the adjacent/long-phrase slice — phrase beyond eight words (9th word stays), adjacent guard-first value ("password hello sunshine" stays, compound ambiguity), guard-middle phrase ("password: sunshine hello day" leaks hello day), symbol-first phrase ("password: $ sunshine day" leaks sunshine day), unknown lowercase env-prefix overhide ("bakery_password", "shop_token" hide the prefix), lowercase env compound follower raw ("openai_api_key_manager"), reversed adjectives beyond sixty-four. Status/ordinary/counting prose stays readable with no warning; Advanced keeps exact raw text. *Proof:* plain-words pins (forms hiding, status/ordinary/count preservation, hostile huge/empty/path input, plural interplay), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots (temp HOME, leak-asserted). Queued 2026-12-14 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board keyboard focus integrity: **DONE 2026-12-14 (loop iteration; captain priority rule — a11y above secret-grammar tail):** palette Tab/Shift+Tab trapped inside the aria-modal dialog (`trapTargetIndex` pure helper, direction-aware pull-back when focus escaped), SSE `state` re-renders capture/restore keyboard focus via stable scoped `data-focus-key`s on tree/session/conversation controls (never steals focus the user moved; server + client render alike), identical starter status/conversation renders signature-skipped (`renderSignature`, length-prefixed) so live regions stop re-announcing the same words. Live puppeteer probe before: Tab escaped to skip-link/mode/composer, focused tree button fell to `<body>` on one tree event; after: Tab trail stays `palette-input inPalette=true` ×6, `node:probe-node` focus survives re-render. +15 tests (`tests/board-focus-integrity.test.ts`, registered in offline-tests.txt); scoped 163/0 (6 files), full ra/tests 2510 across 162 files — 2508 pass + 1 registration (fixed) + 1 contention timeout (board-p55, solo rerun with offline-list-drift 13/0) = effective 2510/0, anubis 394/5skip/0; screenshots `docs/assets/ra-board-focus-{palette,palette-narrow,advanced}-2026-12-14.png` (temp HOME + fixture tree node; crew eyeball provisional). Residual: band/tasks rebuilds carry no focusable controls today — a future focusable there needs a `data-focus-key` to join the restore set (scopes already include board/band). Original queue text: palette declares `aria-modal="true"` but Tab/Shift+Tab escape into the background page (probe 2026-12-14: Ctrl+K then Tab walked skip-link → mode toggle → composer behind the backdrop); SSE `state` re-renders rebuild tree/session/conversation buttons and destroy keyboard focus (probe: focused `.node-btn`, one tree event, focus fell to `<body>`); starter status/conversations live regions rebuild identically on every state event (screen-reader re-announce churn). Fix: modal focus trap in palette, focus capture/restore across SSE re-renders via stable `data-focus-key`s (never steal focus the user moved), signature-skip identical starter status/conversation renders. *Proof:* pure-helper hostile tests (extracted client code) + wiring pins, scoped + full ra/tests + anubis exact numbers, puppeteer keyboard probe before/after, desktop+narrow screenshots (palette open, focus ring visible). PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board state payload caps + telemetry light path (performance): **DONE 2026-12-14 (loop iteration; captain priority rule — performance above secret-grammar tail):** sessions/tasks capped at newest 100 in the state payload (`BOARD_SESSIONS_CAP`/`BOARD_TASKS_CAP`, PROVISIONAL) with honest `sessionsTotal`/`tasksTotal` and Advanced labels ("showing newest 100 of N session(s)", tasks note; Starter unchanged), tasks sorted newest-first (Starter recent is now truly the newest work; NaN starts sort last), only capped sessions get preview/harness mapping, and `buildBoardTelemetry` (band+health, shared `boardBand` inputs) replaces the tick's full state build. Measured on this machine's real stores: payload 1,610,383 → 390,449 bytes (−76%), cold build 4.1 s → 339 ms, telemetry build ~250 ms → 25–98 ms for the same 1.1 KB. +14 tests (`ra/tests/board-state-caps.test.ts`, registered in offline-tests.txt: cap/total/order/hostile, state shape, rendered labels, telemetry shape/live-tree/daemon+client wiring pins); full ra/tests 2,544 pass + 1 contention timeout (stress-w2 narrow-render, solo 19/0) = effective 2,545/0 across 166 files, anubis 394/5skip/0; screenshots `docs/assets/ra-board-state-caps-advanced{,-narrow}-2026-12-14.png` (105 fixture sessions, temp HOME, label + 100 rows asserted in rig; crew eyeball provisional). Residuals: warm state build still ~210 ms (`listSessions` reads/parses every session file per build — next perf candidate), tree slice still 279 KB of the 390 KB payload, narrow Advanced sessions table clips cwd (pre-existing). Original queue text: audit 2026-12-14 21:16 (captain priority rule — performance above secret-grammar tail; TUI parity/onboarding/a11y basics probed covered: headings 1×h1, main touch targets ≥40px, lang/viewport/title present, tree already capped 1024, focus integrity landed c56d85d). Measured on this machine's real stores: `buildBoardState` JSON 1,610,383 bytes (sessions 979,397 B / 3,512 uncapped, tasks 297,950 B / 1,079 uncapped, tree 278,575 B), warm build 219–284 ms, cold 4.1 s. Every tree event broadcasts the full 1.6 MB state and the client rebuilds a 3,512-row sessions table + 1,079-row tasks table; the 5 s telemetry tick full-builds state (~250 ms CPU) to send 1.1 KB of band+health; Starter only ever shows 6 conversations + 6 recent. Fix: cap sessions/tasks in the state payload at newest 100 (PROVISIONAL) with honest totals (`sessionsTotal`/`tasksTotal`, "showing newest 100 of N" in Advanced, Starter unchanged), tasks sorted newest-first so Starter recent + the cap keep the right end, and a lightweight `buildBoardTelemetry` (band+health only, same band inputs) for the tick. *Proof:* cap/total/order hostile tests (pure helpers + state shape), telemetry shape + daemon wiring pin, payload before/after measured on real stores, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (Advanced sessions/tasks counts honest). PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board session summary cache (performance): **DONE 2026-12-14 (loop iteration; captain priority rule — performance above secret-grammar tail):** mtime+size-keyed summary cache in `ra/src/server/session.ts` (stat-checked per call, copies returned, bound 8192 PROVISIONAL, mid-read change returned fresh uncached, save/delete invalidate; full `listSessions()` unchanged for CLI/TUI/IDE), Board `buildWebState` + daemon seed/`/sessions` + remote fallback on summaries, preview logic single-sourced (`previewFromMessages`, transcript delegates). Measured real store (3,530 files/32 MB/90,625 msgs): summaries warm 17–19 ms vs listSessions 91–183 ms, `buildBoardState` warm ~148–152 ms (was ~210 ms residual), payload unchanged 390,854 B, summary/full id+count parity exact. +12 hostile tests (`ra/tests/session-summary-cache.test.ts`, registered in offline-tests.txt); full ra/tests 2,557/0 across 167 files, anubis 394 pass + 5 skip / 0 fail; screenshots `docs/assets/ra-board-session-cache-advanced{,-narrow}-2026-12-14.png` (105 fixture sessions, temp HOME, label + 100 rows asserted in rig; crew eyeball provisional). Residuals: remaining ~130 ms of warm build is profiles/moa/tasks/tree shaping (next perf candidate), tree slice still 279 KB of 391 KB payload, narrow Advanced sessions table clips cwd (pre-existing, visible in narrow shot). Original queue text: audit 2026-12-14 21:46 (captain priority rule — performance above secret-grammar tail; residual from caps slice). Measured on this machine's real store (3,530 session files, 32 MB, 90,625 messages): `listSessions()` warm 153–183 ms re-reading/parsing/normalizing every file per Board state build, while readdir+stat of all files is ~15 ms; structuredClone of all sessions 122 ms (so caching full Session objects and cloning on return would eat the win, and returning shared mutable objects risks cache poisoning). Fix: mtime+size-keyed in-process cache of small session *summaries* (id/cwd/created/updated/model/parent/message+checkpoint counts/redacted preview) in `ra/src/server/session.ts`, stat-checked per file every call (changed/new/deleted/corrupt handled, bounded, copies returned); hot paths (Board `buildWebState`, daemon seed + `/sessions`, remote list) use summaries; full-fidelity `listSessions()` unchanged for CLI/TUI/IDE. *Proof:* hostile cache tests (same-size/new-mtime, same-mtime/new-size, delete, new, corrupt→fixed, mutation isolation, bound eviction, summary==full-list parity), before/after timing on real store, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board tree payload cap (performance): **DONE 2026-12-14 (loop iteration; captain priority rule — performance above secret-grammar tail):** serialized tree roots capped at 100 (`BOARD_TREE_CAP`, PROVISIONAL, mirrors sessions/tasks) via `capTreeRoots` — roots containing a running node always kept (even past cap), then non-saved roots, then newest seeded saved roots, input order preserved; honest `treeTotal` + Advanced label ("showing 100 of N root(s) — live roots always kept, then newest", server + client render); band/tasks still computed from the full tree (`buildWebStateFull`) so totals/active work never shrink. Measured on this machine's real store: payload 388,607 → 136,483 B (−65%), tree slice 278,944 → 26,803 B, tasksTotal/band unchanged (1,079 tasks, 1,024 tree roots total); warm build ~138–143 ms (unchanged — remaining cost is profiles/moa/tasks/tree shaping, next perf candidate). +9 hostile tests (`ra/tests/board-state-caps.test.ts`, already registered in offline-tests.txt: under/at cap, newest-saved fill + order, old/deep live retention, non-saved priority, >cap live roots, NaN/huge starts, 5,000-deep chain, label, state shape band/tasks-from-full-tree, rendered+client label pins); full ra/tests 2,566/0 across 167 files, anubis 394 pass + 5 skip / 0 fail; screenshots `docs/assets/ra-board-tree-cap-advanced{,-narrow}-2026-12-14.png` (150 fixture sessions, temp HOME, label + 100 roots asserted in rig; crew eyeball provisional, label wraps clean at 420px). Residuals: warm build still ~140 ms (profiles 119 harnessRows 39.6 KB is now the largest slice; moa/tasks shaping), narrow Advanced sessions table cwd scroll-clip (pre-existing, section scrolls by design), Starter unaffected. Original queue text: audit 2026-12-14 22:16 (captain priority rule — performance above secret-grammar tail; residual from caps + summary-cache slices). Measured on this machine's real store: `buildBoardState` warm 135–141 ms, payload 388,607 B, of which tree 278,944 B (72%) = 1,024 seeded "saved" session roots (store cap), while sessions/tasks already cap at newest 100 with honest totals; every SSE state event re-sends and the client rebuilds a 1,024-node tree DOM. Fix: cap serialized tree roots at 100 (PROVISIONAL, mirrors sessions/tasks) keeping every root that contains a running node, then non-saved roots, then newest saved roots; honest `treeTotal` + Advanced label (never silent); band/tasks still computed from the full tree so totals/active work do not shrink. *Proof:* hostile cap tests (running-root retention incl. deep child, >cap live roots, saved newest-first fill, order stability, empty/hostile starts, state shape + rendered/client label pins, band/tasks totals unchanged), payload before/after on real store, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board intelligence-input caches (performance): **DONE 2026-12-14 (loop iteration; captain priority rule — performance above secret-grammar tail):** parsed routing-journal records cached by path+mtime+size in `ra/src/routing-journal.ts` (append invalidates explicitly, returned records deep-frozen, bounded 8 paths; also fixed pre-existing `limit: 0` returning all records), capability registry cached by stat signature of its input files in `ra/src/capability-registry.ts` (fresh cloned records per build, bounded 8 bench dirs). Measured on this machine's real store: `loadIntelligenceSnapshot` median 76.4 → 4.1 ms, warm `buildBoardState` median ~145 → ~105 ms (min 130 → 99 ms; fleet load varies), payload unchanged 136,114 B. +13 hostile tests (`ra/tests/board-intelligence-cache.test.ts`, registered in offline-tests.txt: append/external-append/same-size-rewrite seen, corrupt lines, missing/created/deleted, frozen-record + registry mutation isolation, filters, bounds, 5,000-record journal, registry change/new/delete/corrupt-fix); scoped 59/0 (baseline 46/0), full ra/tests 2,579/0 across 168 files, anubis 394 pass + 5 skip / 0 fail; screenshots `docs/assets/ra-board-intel-cache-advanced{,-narrow}-2026-12-14.png` (fixture journal, temp HOME, 119 harness rows asserted in rig; crew eyeball provisional, narrow tables scroll-clip by existing section design). Residuals: warm build still ~105 ms (session summaries ~24 ms, moa/checkpoints/band shaping next), harnessRows 39.6 KB still largest payload slice (bytes-only, SSE client never re-renders it), narrow Advanced table scroll-clip (pre-existing). Original queue text: audit 2026-12-14 22:46 (captain priority rule — performance above secret-grammar tail; residual from tree-cap slice). Measured on this machine's real store: payload 136,114 B (harnessRows 39,569 B / 119 rows is the largest slice, but the SSE client never re-renders the harness matrix, so shaping it saves bytes only, not build time); warm `buildBoardState` median ~145 ms, of which `loadIntelligenceSnapshot` ~76 ms — routing-journal tail parse ~25 ms (2,383 records from the 4 MB tail of a 7.4 MB journal) + capability-registry rebuild ~7–18 ms (104 bench files re-read) + provider-health ~2 ms; session summaries ~24 ms. The 5 s telemetry tick pays the snapshot too. Fix: exact-invalidation caches mirroring the session-summary precedent — parsed journal records keyed by path+mtime+size (append invalidates; returned records frozen so caller mutation cannot poison the cache; bounded path map), capability registry keyed by the stat signature of its input files (eval-status + runs summaries/rows; fresh cloned records per build so `add()`/mutation cannot poison it; bounded dir map). No staleness beyond the precedent's bound (a rewrite preserving mtime+size; same-process appends invalidate explicitly). *Proof:* hostile cache tests (append seen next read, external rewrite seen, corrupt lines, missing/deleted file, mutation cannot poison, filter/limit on cached records, registry input change/new file/deleted file seen, registry mutation isolation, cache bounds), before/after warm build + snapshot timing on real store, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots (Advanced intelligence/harness sections unchanged visually). PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board swarm read without git subprocesses (performance): **DONE 2026-12-14 (loop iteration; captain priority rule — performance above secret-grammar tail):** filesystem repository discovery in `ra/src/swarm.ts` (walk up to `.git` dir/file, `gitdir:`+`commondir` for linked worktrees/submodules, realpath canonicalisation matching git, bare/malformed/env-override fall back to the exact git subprocess path), `listSwarms` loads manifests directly under the one discovered root (was 2+N git spawns), `save`/`manifestPath` reuse it; mutating swarm ops keep git. Measured on this machine's real store: `listSwarms` median 66 ms → 0.04 ms (empty store), warm `buildBoardState` median 107 → 34 ms paired same-session (payload byte-identical 136,348 B; later run under fleet load min 32.1 ms). +8 hostile tests (`ra/tests/swarm-discovery.test.ts`, registered in offline-tests.txt: subdir, corrupt/mismatched/stray skipped, linked worktree common-dir + repo-mismatch guard, submodule-shaped `.git` file, symlinked path, non-repo/bare/malformed exact git error, GIT_DIR fallback, 40 manifests); scoped 36/0 (4 files), full ra/tests 2,587/0 across 169 files (baseline 2,579/168), anubis 394 pass + 5 skip / 0 fail; screenshots `docs/assets/ra-board-swarm-discovery-advanced{,-narrow}-2026-12-14.png` (fixture repo + swarm manifest, temp HOME, swarm row asserted in rig; crew eyeball provisional). Residuals: warm build now dominated by session summaries ~16 ms + shaping; narrow Advanced tables scroll-clip (pre-existing). Original queue text: Board swarm read without git subprocesses (performance): audit 2026-12-14 23:16 (captain priority rule — performance above secret-grammar tail; residual from intelligence-cache slice). Measured on this machine's real store: warm `buildBoardState` median 107 ms, of which `listSwarms(cwd)` is 66 ms returning empty — `repository()` + `storeRoot()` spawn two `git rev-parse` subprocesses (~30 ms each here) on every Board state build, and `loadSwarm` spawns another per recorded swarm. Session summaries are next at ~16 ms; everything else ≤5 ms. Fix: filesystem repository discovery in `ra/src/swarm.ts` (walk up to `.git` dir/file, `gitdir:` + `commondir` parsing for linked worktrees/submodules, realpath to match git's canonical toplevel, bare/malformed/env-override (`GIT_DIR`/`GIT_WORK_TREE`/`GIT_COMMON_DIR`) fall back to the exact git subprocess path), `listSwarms` loads manifests directly under the one discovered root (no per-swarm spawn), `save`/`manifestPath` reuse it. Mutating swarm ops keep git. *Proof:* hostile discovery tests (subdir, linked worktree, submodule-shaped `.git` file, symlinked repo path, bare repo, malformed `.git`, non-repo, env override, corrupt/mismatched manifests skipped, many manifests), before/after warm build + listSwarms timing on real store, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board narrow table scroll regions (a11y/craft): **DONE 2026-12-14 (loop iteration; captain priority rule — a11y/narrow craft above secret-grammar tail):** client enhancer wraps every Board table in a labelled keyboard-focusable scroll region (`role=region`, `tabindex=0`, aria-label from heading title words with kicker/count stripped + kicker fallback, numbered within section), idempotent across SSE re-renders via MutationObserver, focus preserved when wrapping, chevron tab from real scroll-edge state (pure hostile-tested helpers), heading/controls no longer scroll, first column sticky ≤900px with brass edge + 10rem ellipsis cap, skills prose/path cells wrap with caps. Measured 390px Advanced fixture store: heading shift 294px→0, first-column shift 294px→0, skills table 4,517px→753px, 12/12 regions focusable+labelled, page scrollW = 390 (no horiz overflow), focused region announces "Sessions table". +14 tests (`ra/tests/board-table-scroll.test.ts`, registered in offline-tests.txt: extracted-helper hostile label/edge cases, served CSS/JS pins both modes); scoped 96/0 (5 files), full ra/tests 2,601/0 across 170 files (baseline 2,587/169), anubis 394 pass + 5 skip / 0 fail; screenshots `docs/assets/ra-board-table-scroll-advanced{,-narrow}-2026-12-14.png` (fixture sessions, temp HOME, heading framed + sticky column + focus ring asserted in rig; crew eyeball provisional). Residuals: harness matrix still 1,426px wide inside its region (scrollable + sticky identity now; column diet is a later slice); intelligence sub-tables share one heading label numbered 1-8. Original queue text: audit 2026-12-14 23:46 (captain priority rule — a11y/narrow craft above secret-grammar tail; residual from swarm-discovery slice). Measured at 390px Advanced (fixture store, puppeteer): 5 table sections scroll inside the whole `section` (scrollW 656–4,533 vs clientW 362), so the section heading/controls scroll away and clip (heading shifted 294px on a 300px scroll), the row-identity first column scrolls off, and no scroll region is keyboard-focusable (tabindex absent — keyboard users cannot reach clipped columns at all). Worst: skills registry "What it does" prose cell is `nowrap` at narrow = 3,389px column, Path mono 605px. Fix: client enhancer wraps every Board table in a labelled focusable scroll region (`role=region`, `aria-label` from section heading, idempotent across SSE re-renders, focus preserved when wrapping), heading stays put, first column sticky at ≤900px with brass edge, prose/path cells wrap with caps at narrow, brass focus ring + thin scrollbar, scroll-edge affordance state from a pure hostile-tested helper. *Proof:* extracted-helper hostile tests (label derivation, edge state NaN/huge/negative), CSS/JS pins in served HTML, scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots with measured heading/first-column shift = 0 and keyboard-focusable regions. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board forced-colors (Windows High Contrast) support (a11y): **DONE 2026-12-15 (loop iteration; captain priority rule — a11y above secret-grammar tail):** one `@media (forced-colors: active)` block in BOARD_CSS (ra/src/server/web.ts) restating every background/colour-only state in system colours + non-colour cues — pressed mode + palette-selected get Highlight outline + bold + underline (not a Highlight fill: Chromium's forced-colors backplate paints HighlightText glyphs as solid bars, measured with a minimal repro), primary action double border, 3px Highlight focus, bordered status dots (running Highlight fill, done CanvasText, error square 2px), Highlight lane fill, underlined diff add/remove, outlined changed rows, transparent palette backdrop (was washing the page grey); no `forced-color-adjust: none`, normal-mode rules pinned byte-identical outside the block. +10 tests (ra/tests/board-forced-colors.test.ts, registered in scripts/offline-tests.txt; scoped board neighbours 83/0), full ra/tests 2611 across 171 files — 2610 pass + 1 offline-registration fail, fixed by registering the new file and scoped-rerun 13/0 (baseline 2601/0 across 170 at dispatch; own baseline rerun was invalidated by /tmp filling with leaked ra-* test dirs, cleaned), anubis 394 pass + 5 skip/0; screenshots `docs/assets/ra-board-forced-colors-{desktop,narrow,normal-desktop}-2026-12-15.png` (forced-colors emulation, temp HOME, overflowX 0, computed-style re-probe: pressed outline rgba(5,0,73,.8)/3px vs unpressed none, primary border 2px vs secondary 1px; crew eyeball provisional). Residual: real Windows HC not eyeballed (emulation only); test suite leaks /tmp/ra-* dirs (1,203 entries filled the 512M tmpfs this iteration — cleanup slice owed). Original queue text: measured 2026-12-15 (loop iteration; captain priority rule — a11y above secret-grammar tail) with Chromium `forced-colors: active` emulation against the live daemon (temp HOME): Board CSS has zero forced-colors handling, so every state conveyed by background/colour alone vanishes — pressed vs unpressed mode-toggle buttons compute identical (bg rgb(255,255,255), text rgb(0,0,0), border 0px), palette aria-selected row vs unselected rows identical over the canvas, primary Run vs secondary buttons identical; status dots/lane-bar fill/diff colours/row-changed tint likewise carry no non-colour cue. Fix: one `@media (forced-colors: active)` block in BOARD_CSS using system colours only (Highlight/HighlightText for pressed + palette-selected, ButtonText/CanvasText borders, Highlight lane fill, bordered status dots, underlined diff add/remove, visible focus) — no `forced-color-adjust: none` escape hatch, normal-mode rendering byte-unchanged. *Proof:* CSS pins in served HTML (block present, system-colour states, no adjust:none, no normal-mode leakage), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots under forced-colors emulation with computed-style re-probe showing pressed/selected/primary now distinct. PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Test-suite /tmp temp-dir leak (reliability): **DONE 2026-12-15 (loop iteration):** shared `ra/tests/helpers/tmp-dirs.ts` tracker (`tmpTracker.dir(prefix)` + `afterAll` force-recursive idempotent cleanup, path-separator prefixes refused) adopted by all 23 measured-leaking files (13 no-cleanup, 5 partial, helper-multiplied stress-w2/store-corruption-w2, branch-leakers i18n/workflows/swarm-discovery/run-events); board.test afterAll rmSync gained force:true (tracker cleanup runs first). New `ra/tests/tmp-leak.test.ts` (+5 tests, registered in scripts/offline-tests.txt): tracker create/cleanup/idempotent/hostile-prefix pins + suite scan asserting no test file uses raw mkdtempSync without cleanup. Proof: baseline full ra/tests 2610 pass / 1 contention timeout fail (171 files) leaking 165 dirs / 49M from clean /tmp; after: full ra/tests 2615 pass / 1 fail (172 files; the fail was the new file missing from offline-tests.txt, fixed and scoped-proven 8/0) leaking **0 dirs**, anubis 394 pass / 5 skip / 0 fail leaking 0; scoped 24 touched files 374 pass / 2 fail (board auth-posture 5s timeout under load 5.77 + the board afterAll ENOENT since fixed; board+pin settled rerun 20/0). No UI surface changed, no screenshots. Residual: files that already rmSync at test end still leak if an assertion fails mid-test or the run is killed — tracker adoption there is opportunistic, the scan pin stops new no-cleanup files. Original queue text: measured 2026-12-15 (loop iteration; residual from forced-colors slice, where 1,203 leaked ra-* entries filled the 512M tmpfs and invalidated a baseline rerun): one full `bun test ra/tests` run from a clean /tmp leaks 165 dirs / 49M (baseline 2610 pass / 1 contention timeout fail across 171 files). Audit: 13 test files create mkdtemp dirs with no rmSync anywhere (48 sites), 5 more clean fewer than they create, and helper-function files (stress-w2, store-corruption-w2) leak per call while looking balanced to a site count; i18n/workflows/swarm-discovery/run-events each leak a few via uncleaned branches. Fix: shared `ra/tests/helpers/tmp-dirs.ts` tracker (`tmp.dir(prefix)` + `afterAll(() => tmp.cleanup())`, force-recursive, idempotent, prefix separator rejected) adopted by every measured-leaking file; regression pin test scans ra/tests + anubis/tests asserting no file uses raw mkdtempSync without cleanup (rmSync or tracker). *Proof:* scoped runs of touched files green, full ra/tests + anubis exact numbers, leaked-dir count after a full run from clean /tmp drops to ~0 (any remainder named). PromptUp A/B above stays blocked on a director-approved live lane.
- [x] Board/daemon drive-by hardening (security; from P6.4 audit item line ~527, captain priority — security above secret-grammar tail): **DONE 2026-12-15 (loop iteration):** pure `driveByRefusal` in `ra/src/server/auth.ts` wired before every daemon route incl. `/health` — loopback bind requires loopback Host (127/8 numeric, ::1, localhost, *.localhost; `127.0.0.1.evil.example` caught by test, `isLoopbackHost` tightened from prefix match), specific non-loopback bind requires bind-host/loopback Host, wildcard relies on enforced token (PROVISIONAL), present Origin must be same-host (malformed/null refused), `Sec-Fetch-Site: cross-site` refused on non-GET/HEAD, no CORS headers ever; same-origin Board + no-Origin CLI + token pairing (cookie SameSite=Strict) verified working, cross-origin simple-POSTs to run/session/tree/workflows/undo refused 403 by name with no side effect, rebinding Host refused on read/write/board/health. +10 tests (`ra/tests/daemon-driveby.test.ts`, registered in offline-tests.txt; live tests 30s ceiling for fleet contention), full ra/tests 2623 pass + 3 contention timeouts (513s, load 3.8-6, Fuse Godot capture; settled rerun of the 3 files 32/0) across 173 files, anubis 394/5skip/0; no UI surface change, no screenshots. Residual: pairing-expiry half of line ~527 stays open (cookie Max-Age 30d); reverse-proxy Host names on specific binds refused by design (use loopback/wildcard+token). Original queue text: audit 2026-12-15 found token auth enforced on non-loopback / configured-token binds, but the default loopback bind has NO Host/Origin validation — a drive-by website can simple-POST (text/plain, no preflight) to `/api/run`, `/session`, `/api/tree/event` etc. (daemon parses JSON regardless of Content-Type), and DNS rebinding (attacker Host → 127.0.0.1) reads/writes every route incl. transcripts. Fix: pure guard in `ra/src/server/auth.ts` applied before every route incl. `/health` — loopback bind requires loopback Host (127.*/::1/localhost/*.localhost), specific non-loopback bind requires bind-host or loopback Host (wildcard bind relies on enforced token, PROVISIONAL), present Origin must be same-host, `Sec-Fetch-Site: cross-site` refused on non-GET/HEAD, no CORS headers ever. CLI clients (no Origin) and same-origin Board unaffected. *Proof:* hostile tests (rebinding Host on read+write routes refused by name, cross-origin simple-POST to run/session/tree refused + no side effect, cross-site Sec-Fetch POST refused, malformed/null Origin refused, same-origin + no-Origin CLI + loopback aliases + token pairing still work, no `Access-Control-Allow-Origin` on any response), scoped + full ra/tests + anubis exact numbers. Pairing-expiry half of line ~527 stays open (cookie Max-Age 30d today). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board skills search/filter (starter + advanced): **DONE 2026-12-15 (loop iteration):** one shared query drives starter cards ("Find a skill") and advanced registry ("Filter skills"), synced across mode toggle, revealed only at ≥7 loaded skills (PROVISIONAL threshold; live daemon showed 31), server-precomputed `searchText`/`plainSearchText` on `/api/skills` (starter haystack plain words ONLY — raw path/description/provenance never enter, no secret-oracle; normalised lowercase/diacritic-folded, 600-char cap), multi-term AND, query capped 200/12 terms, labelled `type=search` + Clear + Escape-to-clear + focus return, polite live count per mode ("Showing 2 of 31 skills." starter / "Showing 11 of 31 skills." advanced for "bundled" — per-mode counts because haystacks differ), honest no-match state (capped textContent echo), hidden-attribute filtering (no-JS list whole). Two rig-caught fixes: client regex escapes eaten by the TS template literal (filter matched everything; served-regex pin added) and cross-mode count dishonesty. +9 tests (`ra/tests/board-skills-search.test.ts`, registered in offline-tests.txt; scoped 9/0, baseline board-p9 44/0), full ra/tests 2610 pass + 4 contention timeouts (load 4.7, other crews; settled rerun of the 4 files 50/0) across 171 files, anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-search-{starter,starter-narrow,advanced}-2026-12-15.png` (real daemon, temp HOME, typed filter asserted in rig; crew eyeball provisional, director eyeball is the craft gate). Original queue text: audit 2026-12-15 — 11 bundled skills plus user/project imports all render as starter cards AND advanced registry rows with no way to find one except scrolling/eyeballing; registry only grows (import surface shipped). Client-side filter over the already-fetched `/api/skills` list (no new endpoint, no simulated metrics): server-precomputed `searchText` (advanced: name/description/source/path) and `plainSearchText` (starter: plainName/plainDescription/source words ONLY — raw description/path/provenance never enter the starter haystack, so search cannot become a secret-oracle), normalised lowercase + diacritic-folded, multi-term AND match, query capped. Both modes share one query (inputs synced across mode toggle), labelled `type=search` inputs with clear button + Escape-to-clear, polite live count ("Showing X of Y skills"), honest no-match state (query echoed via textContent, capped), controls revealed only when >6 skills loaded (PROVISIONAL threshold; bundled alone is 11), hidden-attribute filtering (no-JS list stays whole), narrow-first layout, ink/stone/brass, no emoji. *Proof:* hostile tests (starter haystack excludes raw path/description/provenance/secret-looking names, diacritics, multi-term, huge/control-char fields capped, empty query matches all, served-HTML pins for labels/live-region/threshold/sync), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter + advanced screenshots with a real typed filter (temp HOME). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board unsaved-work guard (starter craft/reliability; captain priority rule — above secret-grammar tail): **DONE 2026-12-15 (loop iteration):** native beforeunload leave-confirmation only while composer / both skill-import text+link pairs / workflow inputs differ from last submitted-or-initial value (pure `unsavedWorkCount` in web.ts client, WeakMap baselines never written to DOM/storage; accepted Run/import-confirm/workflow-launch mark saved, rejected submits stay dirty, whitespace/cleared-after-submit/edit-back-to-submitted clean; NO draft persistence — typed secrets never stored, PROVISIONAL warn-only); starter hint teaches it in plain words. Proof: new `ra/tests/board-unsaved-work.test.ts` 15/0 hostile (extracted helper + served-HTML pins, registered in scripts/offline-tests.txt), scoped 74/0 with board-p9+focus-integrity, full ra/tests 2648 pass + 2 fail (1 real: offline registration, fixed; 1 daemon list-sessions 5s timeout under other-crew load — settled rerun of daemon+offline+unsaved 25/0) across 175 files, anubis 394/5skip/0; real-daemon rig asserted clean 0 → typed count 1 + beforeunload defaultPrevented → cleared 0/not prevented, screenshots `docs/assets/ra-board-unsaved-guard-starter{,-narrow}-2026-12-15.png` (crew eyeball provisional, director eyeball is the craft gate). Original queue text: audit 2026-12-15 — the starter composer (50,000 chars), both skill-import text/link fields (300,000 chars) and workflow input fields hold the only copy of unsent words; an accidental reload/close/navigation loses them silently (no `beforeunload` anywhere, connection-loss notice even promises typed words stay — but only while the page lives). Guard with the browser's native leave-confirmation ONLY while a guarded field differs from its last submitted/initial value: whitespace-only is clean, editing back to the submitted words is clean, clearing after submit is clean, a successful Run / skill-import confirm / workflow launch marks its fields saved, a rejected/failed submit stays dirty. NO draft persistence to local/session storage (typed secrets must not be stored — P7 secrets-stripped; PROVISIONAL: warn-only, director may order drafts later). Search/palette/transcript-filter fields are transient and excluded. Pure `unsavedWorkCount` helper hostile-tested by extraction; served-HTML pins for guard registration + saved-marking + starter hint words; desktop + narrow screenshots (typed composer, guard state asserted in rig — native dialog itself is browser chrome, not photographed). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board copy buttons (starter craft/a11y; captain priority rule — above secret-grammar tail): **DONE 2026-12-15 (loop iteration):** per-message Copy in transcript viewer (full message, honest "Copy shown part" when Board-truncated), "Copy shown messages" respecting search/role filter (disabled at zero), "Copy result" on starter Latest result card; copies only already-shown/redacted text, clipboard API + textarea fallback, plain-words aria-live feedback, no emoji. +11 board-copy tests (extracted client helper hostile-tested: rejection/fallback/no-clipboard/total-failure/huge), scoped 110/0 (baseline 99/0), full ra/tests 2660/1 across 176 files — sole fail sessions-v2 fork 25s timeout under load, settled rerun 9/0; anubis 394/5skip/0; screenshots `docs/assets/ra-board-copy-starter{,-narrow}-2026-12-15.png` (temp HOME fixture, clipboard read-back verified exact formatted text; crew eyeball provisional). Residual: advanced result surfaces have no copy button (transcript copy covers both modes); PromptUp A/B above stays blocked on a director-approved live lane. Original queue text: no way to copy anything from the Board today — a starter user who wants to paste RA's answer, a conversation, or the latest result elsewhere must hand-select text (hard on narrow/touch, error-prone with collapsed long messages). Add: per-message Copy in the transcript viewer (full message, not the collapsed preview; honest "Copy shown part" when Board-truncated), "Copy shown messages" respecting the current search/role filter, and "Copy result" on the starter Latest result card. Copies only what is already shown/redacted server-side (secrets never re-enter via clipboard); clipboard API with textarea fallback for non-secure contexts, plain-words success/failure feedback announced politely, no emoji icons. *Proof:* render/client pins (button presence/absence, filter-respecting format, fallback + feedback, hostile text stays text), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter screenshots with transcript open (temp HOME). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
- [x] Board conversations search/filter (starter + advanced; captain priority rule — starter/advanced craft above secret-grammar tail): **DONE 2026-12-15 (loop iteration):** one shared query drives starter "Your past conversations" ("Find a past conversation") + advanced sessions ("Filter sessions"), synced across mode toggle, revealed at ≥7 loaded conversations (PROVISIONAL, mirrors skills). Server-precomputed `searchText` (advanced: preview/id/cwd/ISO date/model) + `plainSearchText` (starter: plain title/meta words only — raw path/id/username/model never enter, leak-pinned incl. secret-looking folder) on the state payload; starter renders all loaded (capped newest 100), newest 6 shown until a query searches the whole loaded set; honest "Showing X of Y" counts both modes + cap note when older-than-loaded exist (not searched, labelled plain + raw); no-match teaching empty state both modes; Clear/Escape, aria-live count, focus rescue when filtering hides the focused Read button, filter re-applied on SSE render with fresh totals; narrow first-class, reduced-motion inherited, ink/stone/brass, no emoji. +11 tests (`ra/tests/board-conversations-search.test.ts`, registered in offline-tests.txt; skills CSS pins updated for shared selectors), scoped 151/0 across 6 board files, full ra/tests 2649 pass + 2 contention timeouts (daemon list-sessions, sessions-v2 fork; settled rerun 16/0) across 174 files, anubis 394/5skip/0; screenshots `docs/assets/ra-board-conversations-search-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon loopback, temp HOME, 9 fixture sessions, typed "bakery" reaches beyond newest 6, starter leak-asserted, advanced query-sync asserted; crew eyeball provisional). Residual: filter covers loaded capped set only (labelled); no server-side search over older sessions.
- [x] Board/daemon gzip compression (performance; captain priority rule — performance above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found the daemon never compresses: Board HTML measured 313,165 B identity even with `Accept-Encoding: gzip` (gzips to 61,114 B, 5.1x) and `/api/board` 45,121 B (gzips to 5,761 B, 7.8x) — every Board load and state fetch pays full bytes, worst on the remote (non-loopback) Board. Compress GET 200 `text/html`/`application/json` bodies >= 1 KiB when the client accepts gzip (q-values honoured, `gzip;q=0` refuses); SSE stream, small bodies, errors, and non-GET responses stay identity; `Vary: Accept-Encoding` set; cookie/auth headers preserved. Zero-dep (`Bun.gzipSync`). *Proof:* unit + live-daemon tests (gzip round-trip byte-equal, identity without header, q=0 refusal, SSE uncompressed, small-body identity, Set-Cookie preserved), measured byte counts, desktop+narrow screenshots proving no visual regression. **DONE 2026-12-15 (loop iteration):** `maybeGzip` wrapper in `ra/src/server/daemon.ts` (zero-dep `Bun.gzipSync`); GET 200 `text/html`/`application/json` >= 1 KiB compresses when accepted (q-values honoured, explicit `gzip;q=0` refuses even over `*`), SSE/small/error/non-GET/pre-encoded pass through untouched, `Vary: Accept-Encoding`, Set-Cookie preserved. Measured live: Board HTML 313,177 B identity -> 61,211 B on the wire (5.1x), `/api/board` 45,121 B -> ~5.8 KB; browser-negotiated gzip confirmed in puppeteer (`content-encoding: gzip`). +14 tests (`ra/tests/board-gzip.test.ts`, registered in scripts/offline-tests.txt; unit round-trip byte-equal incl. unicode + 1.4 MB hostile, live-daemon raw-HTTP pins incl. SSE uncompressed), scoped gzip+daemon 21/0 and p9/web-ui/remote/connection 76/0, full ra/tests 2684 pass + 2 contention timeouts (daemon list-sessions, sessions-v2 fork; settled rerun 16/0) across 178 files, anubis 385/2skip/0 across 40 files; screenshots `docs/assets/ra-board-gzip-starter{,-narrow}-2026-12-15.png` (live daemon loopback, temp HOME; no visual change, crew eyeball provisional). Residual: GET only (POST responses stay identity, PROVISIONAL); no brotli; SSE state pushes uncompressed by design.
- [x] Board/daemon conditional requests — ETag/304 (performance; captain priority rule — performance above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found no ETag/If-None-Match/304 anywhere in `ra/src` and no Cache-Control on Board HTML/JSON: even after gzip, every reload/revalidation re-sends the full body (Board ~61 KB gzipped, `/api/board` ~5.8 KB) when nothing changed — worst on the remote Board, and stable payloads (`/api/harness`, `/api/skills`) never change between loads. Add a weak ETag (length + sha256 prefix of the identity body, so gzip/identity share it under weak comparison) + `Cache-Control: private, no-cache` (store, always revalidate; never shared-cache an authed Board) to GET 200 `text/html`/`application/json`; matching `If-None-Match` (exact, list, `W/` prefix, `*`) answers 304 with no body. SSE, errors, non-GET, pre-encoded, Set-Cookie-bearing, and `no-store` responses pass through untouched (a 304 must never swallow the token cookie or an auth error). Zero-dep (`Bun.CryptoHasher`). Honest scope: saves transfer, not render CPU — the handler still builds the body to hash it. *Proof:* unit + live-daemon tests (304 empty body, mismatch 200, list/star/weak forms, hostile huge/junk header, cookie/error/SSE/non-GET passthrough, gzip+ETag together), measured wire bytes, desktop+narrow screenshots proving no visual regression. **DONE 2026-12-15 (loop iteration):** `maybeNotModified` + `weakEtag`/`ifNoneMatchMatches` in `ra/src/server/daemon.ts` (zero-dep `Bun.CryptoHasher`), chained before `maybeGzip` (304 bodyless passes through; weak tag shared across encodings; Vary deduped across the chain after live measure caught `Accept-Encoding, Accept-Encoding`). GET 200 HTML/JSON gains weak ETag (length+sha256 prefix) + `Cache-Control: private, no-cache`; matching If-None-Match (exact/list/`W/`/`*`, oversized header ignored whole) answers bodyless 304; SSE/errors/non-GET/pre-encoded/Set-Cookie/no-store pass through untouched, handler ETag/Cache-Control respected. Measured live (temp HOME): stable payloads revalidate to 304/0 B (`/api/harness` 22,627 B, `/api/skills` 37,351 B — real-browser reload also 304'd `/api/skills` in puppeteer); Board HTML/`/api/board`/`/api/state` embed elapsed/timestamps so they correctly revalidate 200 fresh (never stale; hash-of-body validator, no volatile-field stripping — PROVISIONAL). Saves transfer, not render CPU. +13 tests (`ra/tests/board-etag.test.ts`, registered in scripts/offline-tests.txt; unit + live-daemon raw-HTTP pins incl. hostile header, cookie/error/SSE passthrough, gzip chain), scoped etag+gzip 27/0, full ra/tests 2697 pass + 2 contention timeouts (daemon list-sessions, sessions-v2 fork; settled rerun 16/0) across 179 files, anubis 394/5skip/0 across 42 files; screenshots `docs/assets/ra-board-etag-starter{,-narrow}-2026-12-15.png` (live daemon loopback, temp HOME; no visual change, crew eyeball provisional). Residual: volatile Board bodies never 304 by design; no If-Modified-Since (no meaningful mtime); HEAD still 404s (pre-existing, out of scope).
- [x] Board/daemon HEAD support (P9 performance/HTTP correctness): HEAD currently 404s on every route (residual named in the ETag slice above), so health-checkers, monitors, link checkers, and caches probing the Board/daemon get a false "not found" and must fall back to full GETs. HEAD must mirror GET exactly — same status and headers (Content-Type, weak ETag, Cache-Control, Vary, gzip Content-Encoding when negotiated, Content-Length of the body GET would send) with an empty body; matching If-None-Match answers 304; errors keep their status (401/403/404 bodyless, never masked); HEAD /api/events returns the SSE headers without subscribing or hanging; HEAD never triggers POST-only side effects. *Proof:* unit + live-daemon raw-HTTP tests (HEAD vs GET header parity incl. gzip + ETag + Content-Length, 304, error statuses bodyless, SSE no-subscribe/no-hang, unknown path 404), measured wire bytes, desktop+narrow screenshots proving no visual regression. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). **DONE 2026-12-15 (loop iteration):** HEAD routes exactly like GET in `ra/src/server/daemon.ts` (method alias in `handleRequest`, Board API presented a GET request, POST/DELETE routes unreachable), `maybeNotModified`/`maybeGzip` accept HEAD, and `stripBodyForHead` runs last — same status/headers (ETag, Cache-Control, Vary, negotiated gzip), Content-Length naming the would-be body, empty body; matching If-None-Match answers 304; errors keep status bodyless; HEAD /api/events returns SSE headers without subscribing (stream cancelled, never read). Measured live (temp HOME): HEAD / 200 CL 313,177 + weak ETag, HEAD /api/harness CL 22,627 identity / 2,332 gzip, real-browser HEAD probe 200 empty body + /api/events 200 text/event-stream. +11 tests (`ra/tests/board-head.test.ts`, registered in scripts/offline-tests.txt; unit chain + live-daemon raw-HTTP parity incl. gzip/304/errors/SSE-no-hang/POST-only 404), scoped head+etag+gzip 37 pass + 1 contention timeout (gzip Board, settled rerun 14/0), full ra/tests 2708 pass / 2 contention timeouts (narrow-render, sessions fork; settled rerun 28/0) across 180 files, anubis 394/5skip/0 across 42 files; screenshots `docs/assets/ra-board-head-starter{,-narrow}-2026-12-15.png` (live daemon loopback, temp HOME; no visual change, crew eyeball provisional). Residual: HEAD still renders the full body server-side (parity by construction, no CPU saving — same honesty as ETag); no OPTIONS/Allow header yet.
- [x] Board/daemon OPTIONS + 405 Method Not Allowed (P9 HTTP correctness; captain priority rule — performance/correctness above secret-grammar tail): wrong-method requests on known routes currently answer a false 404 "not found" (e.g. GET /api/promptup, POST /, PUT /api/run) and OPTIONS 404s everywhere — the residual named in the HEAD slice above — so API clients, health-checkers, and starter-mode debugging cannot tell "no such route" from "wrong verb", and no Allow header ever names the fix. OPTIONS on a known route must answer 204 + Allow (GET routes list GET, HEAD, OPTIONS; POST-only routes list POST, OPTIONS; /session lists GET, HEAD, POST, DELETE, OPTIONS); a wrong method on a known route must answer 405 + Allow with a plain JSON error, never invoking the handler (no side effects); unknown paths stay 404 for every method incl. OPTIONS; auth and the drive-by guard still run first (401/403 never masked, no route map leaked unauthenticated, no CORS headers — Board stays same-origin only); HEAD on a POST-only route becomes bodyless 405 (was 404). *Proof:* unit route-table tests (every daemon + Board API route, table pinned against handleBoardApi's null contract so it cannot drift silently) + live-daemon raw-HTTP tests (OPTIONS/405/404/401/403 matrix, Allow contents, no side effect on refused POST-route verbs), desktop+narrow screenshots proving no visual regression. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). **DONE 2026-12-15 (loop iteration):** `BOARD_API_ROUTES` table in `ra/src/server/web.ts` beside `handleBoardApi` + `DAEMON_ROUTES`/`allowedMethods` in `ra/src/server/daemon.ts`; method gate after drive-by guard + auth (health OPTIONS/405 public like health itself): OPTIONS on known routes 204 + Allow, no CORS headers (same-origin only, cross-origin preflight still 403); wrong verb 405 + Allow with plain JSON error, handler never invoked; unknown paths 404 for every method; HEAD on POST-only route now bodyless 405 (board-head test updated). Measured live (temp HOME, curl + real browser): OPTIONS / 204 Allow `GET, HEAD, OPTIONS`, GET /api/promptup 405 Allow `POST, OPTIONS`, OPTIONS /nope 404. +12 tests (`ra/tests/board-options.test.ts`, registered in scripts/offline-tests.txt; route table pinned against handleBoardApi null contract, live OPTIONS/405/404/401/403 matrix, no-side-effect), scoped options+head+etag+gzip+daemon+driveby 67/0, full ra/tests 2711 pass / 11 contention timeouts across 181 files (load 5-15, MMORPG Godot shots + 3 crews; settled reruns 106/107 + solo 1/1 — all 11 green settled), anubis 394/5skip/0 across 42 files; screenshots `docs/assets/ra-board-options-starter{,-narrow}-2026-12-15.png` (live daemon loopback, temp HOME; no visual change, crew eyeball provisional). Residual: Allow is only as complete as the two route tables — drift-pinned for Board API, daemon table pinned by live tests; no `Accept-Patch`-style negotiation headers (nothing to negotiate).
- [x] Board/daemon security response headers (P9 security; extends the 2026-12-15 drive-by hardening — auth + origin guard are server-side, these are the browser-enforced layer): no Content-Security-Policy / X-Content-Type-Options / X-Frame-Options / Referrer-Policy / Permissions-Policy anywhere in ra/src/server/ (grep-verified 2026-12-15), so the Board can be framed (clickjacking over Run/approval buttons), MIME-sniffed, and — because token auth accepts `?token=` in the URL (auth.ts) — the token-bearing URL can leak via Referer on any outbound navigation. Every daemon response must carry the static header set (CSP frame-ancestors 'none' + X-Frame-Options DENY, nosniff, Referrer-Policy no-referrer, restrictive Permissions-Policy), incl. errors (401/403/404/405), HEAD/OPTIONS/304, gzip variants, and the SSE stream — stamped in one central place so no route can bypass. CSP tightest that keeps the Board working: it is one inline <script> + inline <style> + style attributes (verified in web.ts), so script-src/style-src need 'unsafe-inline' honestly; everything else locked down (default-src 'none', connect-src 'self' for fetch+EventSource, img-src 'self', object-src 'none', base-uri 'self', form-action 'self', frame-ancestors 'none'). No HSTS: daemon is loopback http by design — HSTS on a loopback/plain-http origin is ignored at best and harmful if the same host:port is ever reused; revisit only if RA ever terminates TLS itself. No CORS headers (same-origin only, per OPTIONS slice). *Proof:* unit (exact static header set, injection-proof) + live-daemon raw-HTTP matrix (/, /api route, 401, 403 drive-by, 404, 405, OPTIONS 204, HEAD, 304, gzip, /api/events SSE) + real-browser check Board loads/works under CSP with zero console CSP violations, desktop+narrow screenshots. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). **DONE 2026-12-15 (loop iteration):** `SECURITY_HEADERS` + `withSecurityHeaders` in `ra/src/server/daemon.ts`, stamped outermost in the fetch chain (after HEAD-strip/gzip/ETag) so every response carries it — Board, API, 400/401/403/404/405, OPTIONS 204, HEAD, 304, gzip, SSE stream; handler-set values overwritten, static values only (injection impossible). Set: CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` ('unsafe-inline' honest: one inline script/style + style attributes in web.ts), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (token-in-URL leak closed), restrictive `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-origin`; no HSTS (loopback http — ignored at best, harmful on host:port reuse; revisit only if RA terminates TLS), no CORS. Measured live (temp HOME, curl + puppeteer): full set on `GET /` incl. gzip variant (61,215 B), Board loads/works under CSP with zero console messages (composer + Starter/Advanced toggle present, SSE Connected, in-page fetch 200). +12 tests (`ra/tests/board-security-headers.test.ts`, registered in scripts/offline-tests.txt; exact-set unit + live raw-HTTP matrix incl. 401/403-drive-by/404/405/OPTIONS/HEAD/304/gzip/SSE/token-cookie/hostile-injection), scoped security+options+head+etag+gzip+daemon+driveby 79/0 (baseline 67/0), full ra/tests coverage in two parts under heavy contention (load to ~16, other crews' Godot): first pass 1,629 pass / 8 timeout-fails across 125 files before the 900 s cap killed it with 54 files unreached, remaining 55 files 1,090/0, the 8 fails' 5 files settled-rerun 50/1 and the last (pipeline-stability 502, no daemon code) 3/0 with an adequate timeout (sibling test took 85 s — contention proven, not a regression), anubis 394/5skip/0 across 42 files; screenshots `docs/assets/ra-board-security-headers-starter{,-narrow}-2026-12-15.png` (live daemon loopback, temp HOME; no visual change, crew eyeball provisional). Residual: CSP still allows inline script/style — a nonce/hash migration (threading a per-response nonce through renderBoard + style attributes) is the follow-on if the director wants 'unsafe-inline' gone; Permissions-Policy list is the common restrictive set, not exhaustive.
- [x] Board/daemon CSP hash migration — drop 'unsafe-inline' (P9 security; residual named in the security-headers slice above; captain priority — security above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). The Board is one inline `<script>` + one inline `<style>` whose contents are compile-time constants (no interpolation), so sha256 hash sources can replace `'unsafe-inline'` for both — static header, ETag/304 and gzip behaviour unchanged (a per-response nonce would break conditional requests). The one server-rendered style attribute (lane-bar fill width) must go too, or style attributes stay blocked: carry the percentage as data and set the width via CSSOM on hydration (client band re-render already does exactly that). *Proof:* CSP header carries the exact sha256 of the rendered inline script/style (recomputed from rendered HTML in test, so drift fails), no `'unsafe-inline'`/`'unsafe-eval'` anywhere, rendered Board has no style attributes or inline event handlers, live browser check with zero CSP console violations (composer, mode toggle, SSE, lane bars painted), hostile lane fractions (negative/over-100/NaN) clamp, desktop+narrow screenshots, full ra/tests + anubis exact numbers. **DONE 2026-12-15 (loop iteration):** `script-src`/`style-src` now carry sha256 hash sources computed in `daemon.ts` from the exported `CLIENT_JS`/`BOARD_CSS` constants `renderBoard` embeds — `'unsafe-inline'` gone from the policy entirely (also no `'unsafe-eval'`, nonce, or wildcard); hashes chosen over a per-response nonce (PROVISIONAL, director may revert) because the header stays static and the Board body byte-stable, so ETag/304 + gzip are untouched. The one server-rendered style attribute (lane-bar fill) became `data-pct` + CSSOM hydration in the client (CSP blocks parsed style attributes, never CSSOM), clamped 0–100 and NaN-safe; rendered markup pinned free of style attributes and inline event handlers. +7 tests (`ra/tests/board-csp-hash.test.ts`, registered in scripts/offline-tests.txt; hashes recomputed from rendered/wire HTML so render drift fails loudly, hostile lane fractions, wire CSP on every route shape, 304 + gzip carry it), security-headers expectations updated to hash sources. Scoped csp+security+head+options+etag+gzip+board 84/0 (baseline 61/1, the 1 a contention timeout); full ra/tests 2,765 pass / 5 fail across 185 files under heavy contention (load to ~16, other crews' Godot) — all 5 timeouts in non-daemon suites (pipeline-stability, tools-ra76, plan-edit-review ×2, sessions-v2), settled rerun of those 4 files 39/0 with an adequate timeout, so 2,770/0 proven across the two passes; anubis 394/5skip/0 across 42 files. Measured live (temp HOME, curl + puppeteer): hash CSP on `GET /`, Board fully styled with zero console messages, composer present, Starter↔Advanced toggle works (inline script executes under hash), JSON state block parses (non-executable, outside script-src), SSE Connected; screenshots `docs/assets/ra-board-csp-hash-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residual: none for inline — future inline blocks must join the hash set or the browser refuses them (test-pinned); Permissions-Policy list still the common restrictive set, not exhaustive.
- [x] Board/daemon request-body size cap — 413 (P9 security/performance; captain priority — security above secret-grammar tail): every POST handler reads the body unbounded (`req.json()` in daemon.ts readBody + web.ts readPromptBody/readJsonBody/approval; grep-verified 2026-12-15, no cap, no 413, no Bun maxRequestBodySize), so the 50,000-char prompt limit is only checked after the whole body is buffered+parsed, and a multi-hundred-MB POST (token bind, or any local process on loopback) is a memory DoS against the daemon that owns sessions. Cap bodies centrally in the daemon before routing to handlers: streaming read with a hard byte cap (Content-Length fast-refuse + chunked/lying-length caught by the stream), over-cap answers 413 JSON with advanced `message` + starter `plainMessage` + numeric `limit`, handler never invoked (no side effects); drive-by 403 / auth 401 / OPTIONS 204 / wrong-verb 405 / unknown-path 404 precedence unchanged (cap runs after those gates, known routes only); under-cap bodies reach handlers byte-identical. Cap 1 MiB PROVISIONAL (prompt max 50k chars ≈ 200 KB worst-case UTF-8; skill-import paste has headroom; director may retune). GET/HEAD bodies are never read by any handler — out of scope. *Proof:* unit capped-reader tests (exact-cap ok, cap+1 refused, chunked drip refused mid-stream with reader cancelled, empty/no body, binary junk under cap passes through to handler's own 400) + live-daemon raw-HTTP matrix (oversized POST /api/run + /session + /api/tree/event 413 with no side effect, under-cap prompt still 400/202-shaped as before, 401/403/405/404 precedence over 413, security headers on 413), desktop+narrow screenshots proving no visual regression, full ra/tests + anubis exact numbers. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). **DONE 2026-12-15 (loop iteration):** `MAX_REQUEST_BODY_BYTES` (1 MiB, PROVISIONAL) + streaming `readBodyCapped` in `ra/src/server/daemon.ts`; gate runs after drive-by/auth/method checks on known routes only, buffers under-cap bodies byte-identical for handlers, over-cap answers 413 `body_too_large` (advanced message + starter plainMessage + numeric limit) with handler never invoked; Content-Length fast-refuse without reading, chunked/lying-length cut off mid-stream with reader cancelled (memory bounded by cap + one chunk), stream errors answer honest 400 `body_unreadable`; 403/401/405/OPTIONS/404 precedence unchanged, security headers on 413. +13 tests (`ra/tests/board-body-cap.test.ts`, registered in scripts/offline-tests.txt; unit exact-cap/cap+1/CL-fast-refuse/chunked-drip-cancel/binary-junk/read-error + live raw-HTTP 413 matrix across run/promptup/tree/session/skills-import, chunked 413, no-side-effect session append, exact-cap reaches handler as prompt_too_large, under-cap unchanged, precedence matrix, authed token-server 413). Scoped body-cap+security+csp+head+options+etag+gzip+run 105/0 and daemon+driveby+workflow+undo+skills-import 120/0; full ra/tests 2,751 pass / 3 fail across 184 files under heavy contention (load to ~13, other crews; first attempt reboot-killed mid-run, rerun to completion) — 2 fails loop-integration timing (escalation settled rerun 25/0, §17 C 484 ms vs 28 s timeout under load) and 1 real own-test defect (tmp-leak pin caught uncleaned mkdtemp in the new test; fixed, rerun body-cap+tmp-leak 18/0), so 2,754/0 proven across passes; anubis 394/5skip/0 across 42 files. Measured live (temp HOME, curl + puppeteer): 1.1 MB POST /api/run 413 JSON, in-browser oversized fetch 413 body_too_large/limit/plainMessage, small empty prompt still 400 prompt_empty, SSE Connected, console only the two expected fetch-status errors; screenshots `docs/assets/ra-board-body-cap-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residual: GET/HEAD bodies never read by handlers, uncapped by design; cap value PROVISIONAL for director retune; no per-route smaller caps (approval/token routes accept up to 1 MiB of junk before their own 400).
- [x] Board/daemon per-route request-body caps (P9 security/performance; residual named in the 1 MiB body-cap slice above; captain priority — security above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Approval/token/stop/deny routes accept up to 1 MiB of junk before their own 400; size each route's cap to its real contract (control 16 KiB, prompt routes from the 50k-char limit, workflow inputs 32x4k, skill-import paste 256 KiB, tree event, /session keeps 1 MiB), 413 names the route's own limit, precedence unchanged. Caps PROVISIONAL for director retune. **DONE 2026-12-15 (loop iteration):** `ROUTE_BODY_CAPS` + `requestBodyCap(path, method)` in daemon.ts — control routes (stop/deny/approval/undo/skills confirm+remove/workflows deny+stop+approval, DELETE /session) 16 KiB, tree event 64 KiB, prompt routes (/api/run, /api/promptup) 384 KiB, skills-import preview 640 KiB, workflow preview/launch 800 KiB, /session POST + unknown/future routes keep global 1 MiB fallback (never uncapped); 413 names the route's own limit, plainMessage unchanged, precedence unchanged. Caps sized over worst legitimate JSON (50k-char prompt control-char escapes 300 KB; 32x4k workflow inputs 768 KB; 256 KiB quote-doubled skill paste ~512 KB), PROVISIONAL for director retune. +7 tests in board-body-cap (20/0; cap table, worst-legit fits, control 413 matrix + exact-cap reaches handler, chunked small-cap cut-off, prompt between-caps 413 + max legit prompt passes, tree/session/DELETE caps, no side effect); scoped board/daemon set 129/0 settled (1 contention timeout first pass). Full ra/tests under heavy contention (load ~7, other crews): first pass timed out at 900 s with 1,596 pass / 4 timing fails across 122 files; completion pass over the 59 unrun files + the 4 failed files 1,205/0 across 63 files — all 181 test files covered, every failure green on rerun, no green claimed from the timed-out pass alone. Anubis 394/5skip/0 across 42 files. Measured live (temp HOME, curl + puppeteer): 20 KB POST /api/undo and in-browser /api/run/approval both 413 body_too_large limit 16384, no-body stop still 409 nothing_running, SSE Connected, console only the two expected fetch-status errors; screenshots `docs/assets/ra-board-route-caps-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residual: body-drip/slowloris read timeout still open (a slow under-cap body can hold the handler); skill paste of pure control chars escapes past 640 KiB and 413s (not a valid SKILL.md).
- [x] Board/daemon request-body read deadline — 408 (P9 security/performance; residual named in the per-route caps slice above; captain priority — security above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Bodies are size-capped but not time-capped: a client that drips bytes slowly (or stalls mid-body) holds the handler/connection indefinitely — classic slowloris against the daemon that owns sessions, and a stuck starter-mode upload hangs with no plain-words answer. The capped reader must enforce a total read deadline (PROVISIONAL 10 s: worst legit body is 1 MiB, so the floor is ~100 KB/s, generous on loopback and slow links alike), cancel the stream on expiry, and answer 408 JSON (`body_timeout`, advanced message + starter plainMessage + numeric deadline) with the handler never invoked; precedence unchanged (403/401/405/OPTIONS/404 and 413-for-oversized-declared-length still win), under-deadline bodies byte-identical, a body that completes just inside the deadline succeeds, drip-fed chunks do not reset the clock (total, not idle). *Proof:* unit deadline tests (stall before first byte, drip that never finishes, completes-inside-deadline, reader cancelled, deadline not reset by chunks, error vs timeout distinct) + live-daemon raw-HTTP drip test (partial body held past a short injected deadline answers 408, no side effect, daemon still serves after), desktop+narrow screenshots proving no visual regression, full ra/tests + anubis exact numbers. **DONE 2026-12-15 (loop iteration):** `REQUEST_BODY_READ_TIMEOUT_MS` (10 s total, PROVISIONAL) enforced in `readBodyCapped` (`ra/src/server/daemon.ts`) — drip chunks do not reset the clock, stream cancelled on expiry (cancel cleanup grace-bounded at 250 ms so a never-settling cancel cannot extend the deadline), invalid timeout values fall back to the default (guard cannot be disabled by accident), `DaemonOptions.bodyReadTimeoutMs` injection for tests/operators; daemon answers 408 `body_timeout` (advanced message + starter plainMessage + numeric `timeoutMs`), handler never invoked, 403/401/405/OPTIONS/404 precedence and declared-oversized 413 unchanged. +10 tests (`ra/tests/board-body-timeout.test.ts`, registered in scripts/offline-tests.txt; unit stall-before-first-byte, drip-no-reset, completes-inside-deadline byte-identical, invalid-timeout fallback, declared-oversized beats stall, error-vs-timeout distinct, never-settling cancel bounded + live raw-socket partial-body 408/no-side-effect/daemon-still-serves, unknown-path 404 without waiting, wrong-verb 405), scoped new+cap 30/0 and board/daemon set 172/0 across 12 files. Full ra/tests under heavy contention (load to ~9, other crews): first pass timed out at 850 s with 1,371 pass / 4 timing fails across 109 files started; completion pass over the 73 unrun files + 4 failed files + last-started file 1,440 pass / 3 fails (all 5 s test timeouts) across 78 files; settled rerun of the 2 failing files 18/0 in 0.85 s — all 182 test files covered, every failure green on rerun, no green claimed from the timed-out pass alone. Anubis 394/5skip/0 across 42 files. Measured live (temp HOME, raw socket + puppeteer): partial body held on /api/tree/event answered 408 `body_timeout` at 10.01 s with security headers, tree stayed empty (no side effect), health 200 after, in-browser normal POST 200, SSE Connected, zero console messages; screenshots `docs/assets/ra-board-body-timeout-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residual: deadline is total-only (no separate idle/headers deadline — Bun owns header parsing; a client stalling before headers complete is Bun's idle timeout, not pinned here); GET/HEAD bodies still unread by design; 10 s value PROVISIONAL for director retune.
- [x] Board/daemon SSE subscriber cap + slow-consumer backpressure (P9 security/performance; residual of the request-body slices above — response-stream side; captain priority — security above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). `subscribers` in daemon.ts is an unbounded Set: GET /api/events adds a controller per connection with no cap, and sseSend/broadcast/heartbeat enqueue full state/telemetry frames ignoring `controller.desiredSize`, so a client that connects and never reads buffers frames unboundedly in the stream queue and N idle connections each receive every broadcast (memory + CPU amplification against the daemon that owns sessions). Cap concurrent subscribers (PROVISIONAL 64 — legit use is a few Board tabs; `DaemonOptions.maxSseSubscribers` injection, invalid values fall back to the default so the guard cannot be disabled by accident, mirroring `bodyReadTimeoutMs`); over cap answers 503 `too_many_streams` (advanced message + starter plainMessage + numeric limit) + Retry-After, security headers stamped, 401/403/405/OPTIONS/404 precedence unchanged, HEAD /api/events never consumes a slot. Slow-consumer protection: respect backpressure on enqueue (stream highWaterMark bound; a controller whose desiredSize shows the queue is not draining is dropped/errored instead of buffering forever, freeing its slot; healthy subscribers unaffected; a dropped EventSource auto-reconnects for fresh state). Slot freed on cancel/disconnect/drop (no leak). *Proof:* unit tests (cap resolution table/fallback/clamp, fake-controller backpressure drop, slot freed) + live-daemon tests (fill to injected small cap, next GET 503 + Retry-After + plainMessage, HEAD no slot, disconnect frees slot, precedence 401/403/405, security headers on 503, healthy stream still receives state/telemetry, connect/disconnect churn + over-cap hammering); scoped + full ra/tests + anubis exact numbers; desktop+narrow screenshots + live 503 measurement. **DONE 2026-12-15 (loop iteration):** `SseHub` in daemon.ts owns the registry — cap 64 concurrent subscribers PROVISIONAL (`DaemonOptions.maxSseSubscribers` injection; invalid values fall back to 64, oversized clamp to 1024 ceiling, guard cannot be disabled by accident), over cap answers 503 `too_many_streams` (advanced message + starter plainMessage + numeric limit) + `Retry-After: 5`, security headers stamped, 401/403/405/OPTIONS/404 precedence unchanged, HEAD /api/events never consumes a slot. Slow-consumer backpressure: stream highWaterMark 16 frames PROVISIONAL; a controller with `desiredSize <= 0` (or null) is dropped + errored (`sse_slow_consumer`, queued frames discarded immediately rather than held by `close()`), slot freed, healthy subscribers unaffected, dropped EventSource auto-reconnects for fresh state; heartbeat/telemetry/state all go through the hub. +17 tests (`ra/tests/board-sse-cap.test.ts`, registered in scripts/offline-tests.txt; cap table/fallback/clamp, fake-controller drop/slot-freed/neighbour-unaffected, real-ReadableStream HWM queue-then-drop + draining-reader-never-dropped, live fill-to-cap 503/Retry-After/plainMessage/security-headers, HEAD-no-slot, disconnect-frees + churn, precedence 401/403/405/OPTIONS at cap, over-cap hammering with healthy broadcast intact), scoped new 17/0 and board/daemon set 82/0 across 6 files. Full ra/tests under heavy crew contention (load to ~12.9): first pass timed out at 850 s with 1,487 pass / 5 timing fails across 116 files started; completion pass over the 67 unrun + failed files 1,231 pass / 3 timing fails across 69 files; settled reruns green for every failing file (store-corruption-w2 alone 20/0 — its 2 subset fails were cross-file env contamination, `fakelan/tiny`) except pipeline-stability F4 advisory-502, which fails identically alone at base 47ccf44 (2 pass / 1 fail, 5 s timeout) — pre-existing, not this slice; all 183 files covered, no green claimed from the timed-out pass alone. Anubis 394/5skip/0 across 42 files. Measured live (temp HOME, raw sockets + puppeteer): 64 streams open 200, 65th answered 503 `too_many_streams` limit 64 + Retry-After 5 + nosniff, HEAD at cap 200, reopen after disconnect 200, Board SSE Connected, zero console messages; screenshots `docs/assets/ra-board-sse-cap-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residuals: cap/HWM/Retry-After values PROVISIONAL for director retune; backpressure bound is frame-count, not bytes (16 queued state frames can still be large — a byte-length strategy is the follow-on if state frames grow); a dropped slow consumer's socket itself is Bun's to reap.
- [x] Board/daemon SSE slow-consumer bound by queued BYTES (P9 security/performance; residual named in the SSE cap slice above; captain priority — security/performance above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). The backpressure bound is frame-count (16), not bytes: measured 2026-12-15, a state frame is 45,140 B with an empty tree and ~576 KB with 128 maxed tree nodes (telemetry ~1–2.5 KB, heartbeat 13 B), so one non-draining subscriber can queue ~9.2 MB and 64 capped subscribers ~590 MB against the daemon that owns sessions. Bound queued bytes per subscriber instead: custom queuing strategy whose `size()` is the frame's byte length with a floor of budget/16 (so the 16-frame count bound survives for tiny heartbeat frames), highWaterMark = byte budget PROVISIONAL 1 MiB (holds one maxed state frame plus telemetry headroom; worst case 64 subscribers ≈ 64 MiB), `DaemonOptions.maxSseQueuedBytes` injection with invalid values falling back to the default and oversized clamping to a ceiling so the guard cannot be disabled by accident. A frame that does not fit the remaining budget drops + errors the slow consumer (slot freed, queue discarded) — except a single frame larger than the whole budget on an empty queue, which is delivered (a healthy tab must always be able to receive one state frame; the bound is then max(budget, largest single frame), and the next frame drops it if still undrained). Healthy/draining subscribers never dropped; cap/503/Retry-After/precedence/security headers unchanged; heartbeat/telemetry/state all bounded. *Proof:* unit tests (budget resolution table/fallback/clamp, frame-cost floor, fake-controller fit/drop, real-ReadableStream byte queueing incl. huge single frame, many small frames, multibyte UTF-8 byte counting, draining reader never dropped, churn) + live-daemon tests (small injected budget, healthy stream receives state, over-cap 503 unchanged) + live measurement; scoped + full ra/tests + anubis exact numbers; desktop+narrow screenshots proving no visual regression. **DONE 2026-12-15 (loop iteration):** `sseQueuingStrategy`/`sseFrameQueueCost`/`resolveSseQueuedBytes` in `ra/src/server/daemon.ts` — stream highWaterMark is now the byte budget (1 MiB PROVISIONAL, 16 MiB ceiling, `DaemonOptions.maxSseQueuedBytes` injection, invalid falls back), `size()` charges real frame byte length floored at budget/16 so the 16-frame count bound survives for tiny frames; a frame that does not fit the remaining budget drops + errors the slow consumer (slot freed, queue discarded), except one oversized frame on an empty queue (bound = max(budget, largest single frame)); cap/503/Retry-After/precedence/security headers unchanged, heartbeat/telemetry/state all bounded. Measured frames: state 45,140 B empty-tree, ~576 KB at 128 maxed nodes, telemetry ~1–2.5 KB, heartbeat 13 B (old worst ~9.2 MB/subscriber → ~1 MiB, ~64 MiB at cap). +22 tests (`ra/tests/board-sse-byte-bound.test.ts`, registered in scripts/offline-tests.txt; budget table/fallback/clamp, cost floor, exact-fit/one-byte-over, huge single frame empty-queue vs behind-queue, many-small-frames count bound, heartbeat bound, multibyte UTF-8 byte counting, churn, real-ReadableStream byte queueing + draining-reader-never-dropped + oversized-drains, live tiny-budget healthy stream + 503 unchanged + invalid-budget fallback; board-sse-cap fake/real-stream semantics updated to byte budget), scoped byte-bound+cap 39/0. Full ra/tests 2,808 pass / 2 fail across 187 files — both fails pack-inventory-workflow counts vs live zaryville/mmorpg trees, identical 5 pass / 2 fail alone at base 841de7b (pre-existing pack-count drift, not this slice; recount owed a future iteration), no green claimed for those two; anubis 394/5skip/0 across 42 files. Measured live (temp HOME, raw socket + puppeteer): 300 state broadcasts to a non-reading socket delivered 3.32 MB total (socket buffers + ≤1 MiB queue) then the server closed the stream — dropped slow consumer, health 200 after; Board SSE Connected, composer present, zero console messages; screenshots `docs/assets/ra-board-sse-bytes-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residuals: budget/ceiling PROVISIONAL for director retune; a burst of >1 MiB of broadcasts before a healthy tab drains drops it to an auto-reconnect with fresh state (self-healing, by design); dropped socket reaping is Bun's; pack-inventory count drift (above) still open.
- [x] Board/daemon auth-failure rate limit — 429: **DONE 2026-12-15 (loop iteration; captain priority — security above secret-grammar tail):** `AuthFailureLimiter` in `ra/src/server/auth.ts` (20 presented-but-wrong tokens / 60 s sliding window per socket address, PROVISIONAL; missing token never counted, correct token clears the bucket, bucket map capped at 1024 clients with least-recently-active eviction, unknown address shares one conservative bucket, invalid options fall back and oversized clamp so the guard cannot be disabled by accident) wired in `daemon.ts` before token comparison — over the limit answers 429 `too_many_auth_failures` + `Retry-After` + plainMessage and the token is not compared at all (comparing anyway would keep the guessing oracle open; same-NAT legitimate client waits out the window, bounded/self-healing); client key is `server.requestIP` socket address only, forwarded-for never trusted; drive-by 403 / health 200 / no-token 401 precedence unchanged; no-token loopback daemon unaffected. +15 tests (`ra/tests/board-auth-rate-limit.test.ts`, registered in scripts/offline-tests.txt; resolver fallback/clamp, trip-at-limit + retry-after math, window slide/prune, per-client independence + success clear, unknown-bucket sharing + key cap, map-cap eviction order, hostile constructor values, live: repeated no-token 401s never trip, limit-th wrong still 401 then 429 + headers, correct token waits while limited, forwarded-for spoof does not reset, drive-by precedes, window expiry restores + success clears, open daemon unaffected), scoped 15/0, neighbours (driveby+options+security-headers+sse-cap) 66/0. Full ra/tests 2,819 pass / 6 fail / 1 error across 188 files — all six 5 s contention timeouts under box load (load ~4-5, hybrid-live-lane single test 123 s; §17 D, §17 A ×2 incl. cascade, narrow-render, edit-review, tmp-leak), settled re-runs of all five files 58/0 in ~12 s total, no green claimed for the overlapped run itself; pack-inventory drift from the previous iteration did not recur; anubis 394/5skip/0 across 42 files. Measured live (temp HOME, token daemon, puppeteer): Board Connected with composer, then 20 wrong bearers → 20×401, 21st wrong → 429, correct bearer → 429 `too_many_auth_failures` Retry-After 60, /health 200; console messages only the probe's own 401/429s; screenshots `docs/assets/ra-board-auth-rate-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residuals: limit/window PROVISIONAL for director retune; a legitimate correct-token request from the same address clears the bucket, so an attacker sharing the operator's NAT address gets a fresh allowance each time the operator's Board polls — distributed guessing across many addresses is bounded per-address only (global cap would let one attacker lock out everyone); no auth-failure audit log yet. Original queue text: Token auth is enforced on non-loopback binds (and loopback when a token is configured), but a wrong token can be guessed online without limit — minted tokens are high-entropy, an operator-set `RA_WEB_TOKEN` may not be, and every guess costs a hash compare. Bound it: per-client-IP sliding window over presented-but-wrong tokens only (a missing token is a first visit, never counted; a correct token clears the bucket), over the limit answer 429 + `Retry-After` + plainMessage without checking the token, bucket map itself capped so many-source guessing cannot grow memory unboundedly, client address from the socket only (never a spoofable forwarded-for header), drive-by 403 / health / no-token 401 precedence unchanged, limits PROVISIONAL for director retune and not disableable by accident via invalid options.
- [x] Board/daemon auth-refusal audit log (P9 security/observability; residual of the auth-failure rate-limit slice above; captain priority — security above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found refusals leave no record: wrong-token 401s, rate-limit 429s, and drive-by 403s are answered and forgotten, so an operator cannot tell guessing/rebinding attempts from a typo, nor when they happened. Bound it: in-memory ring (newest 200, PROVISIONAL) + monotonic per-kind totals since daemon start, secret-free by construction — kind, time, method, pathname only (never query string, where ?token= lives), socket client address capped; never presented tokens, headers, cookies, bodies, or user agents. Drive-by entries carry the refusal category (untrusted-host / cross-origin / cross-site), not raw header values. Missing-token first visits are not audited (noise, and the limiter already excludes them); correct tokens are not audited. Visibility: auth-gated `GET /api/auth-audit` + Advanced Board "Sign-in guard" section (starter untouched — no alarming jargon for vibe coders, PROVISIONAL); no disk persistence this slice (restart clears it — named residual, totals say "since this daemon started" honestly). *Proof:* unit pins (ring bound/eviction, totals survive eviction, hostile huge/control-char method/path/client sanitised+capped, secret values absent), daemon integration (wrong token → audited, ?token= secret absent from audit + state + HTML, 429 audited, drive-by 403 audited by category, missing token not audited, audit route itself auth-gated + 405/OPTIONS), scoped + full ra/tests + anubis exact numbers, desktop advanced + narrow advanced screenshots (temp HOME, fixture refusals, leak-asserted).

  **DONE 2026-12-15 (loop iteration):** `AuthAuditLog` in `ra/src/server/auth.ts` (ring newest 200 PROVISIONAL, cap ceiling 5000, monotonic per-kind totals since daemon start; kind/time/whitelisted-method/pathname-only/socket-client/drive-by-category — query strings stripped defensively, non-whitelisted method/category dropped, fields sanitised+capped, snapshot copy-out) wired in `daemon.ts` at all three refusal sites (wrong-token 401, rate-limited 429 incl. gated audit reads, drive-by 403 via new `driveByRefusalDetail` categories; missing-token/correct-token not audited) + auth-gated `GET /api/auth-audit` (405/OPTIONS/HEAD via route table) + Advanced Board "Sign-in guard" section (server render + SSE client re-render, textContent only, nav entry; starter untouched PROVISIONAL). Docs: `docs/WEB_UI.md` Auth. *Proof:* `ra/tests/board-auth-audit.test.ts` 16/0 (ring bound/eviction, totals survive eviction, hostile huge/control/secret input absent, live daemon wrong-token header+`?token=` secret-free, 429 audited, drive-by categories with raw Host/Origin absent, audit route auth-gated + method gate, Board state/HTML); neighbours auth-rate 15/0, driveby+daemon+security-headers 29/0; full ra/tests 2837 pass / 4 fail across 189 files — all 4 contention timeouts under load 5–12 (pipeline-stability ×3, stress-w2 ×1), settled re-runs stress-w2 19/0, pipeline-stability 2/3 with rotating 5 s timeouts still failing under load (untouched by this slice, no green claimed for that file); anubis 394 pass / 5 skip / 0 fail. Screenshots `docs/assets/ra-board-auth-audit-advanced-2026-12-15.png` + `-narrow-` (temp HOME, fixture 3 wrong-token + 2 drive-by refusals, wrong-guess leak-asserted absent; crew eyeball provisional). Residual: in-memory only — restart clears the audit (disk persistence/rotation is a future slice if the director wants it); narrow table scrolls in its labelled region like other Board tables.
- [x] Board/daemon slow-handler deadline — 504 + pinned Bun idleTimeout (P9 native-skills/starter reliability; captain priority — above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found `Bun.serve` in daemon.ts sets no `idleTimeout`, so Bun's 10 s default silently drops any request whose handler sends nothing for 10 s (measured 2026-12-15: slow handler → curl exit 52 empty reply, Bun warns "timed out a request after 10 seconds") — but skill URL import (`POST /api/skills/import/preview`) legitimately fetches with a 15 s timeout (`URL_IMPORT_CAPS.timeoutMs` in skills-import.ts), so a starter user importing a skill from a slow-but-working link gets a dropped connection/generic fetch failure instead of RA's plain-words answer, and the fetch's own honest 15 s failure answer is unreachable. Pin `idleTimeout` explicitly above the longest legitimate handler, and give non-SSE handlers an honest deadline: over-deadline answers 504 JSON (`handler_timeout`, advanced message + starter plainMessage + numeric timeoutMs), security headers stamped, never a silent socket drop; SSE (`GET /api/events`) is long-lived by design and excluded (already bounded by subscriber cap + queued-byte budget + heartbeat/telemetry cadence); `DaemonOptions.handlerTimeoutMs` injection with invalid values falling back and oversized clamping so the guard cannot be disabled by accident. Deadline/idle values PROVISIONAL for director retune. *Proof:* unit deadline tests (fast handler untouched, slow handler 504 shape, late rejection swallowed, SSE-shaped path excluded, option resolution table) + live-daemon tests (skill-import preview against a loopback link slower than Bun's old 10 s default now answers; injected short deadline answers 504 with plainMessage + security headers; daemon still serves after), desktop+narrow screenshots proving no visual regression, full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** `HANDLER_TIMEOUT_MS` (45 s PROVISIONAL, 240 s ceiling) + `resolveHandlerTimeoutMs`/`daemonIdleTimeoutSeconds`/`isSseRoute`/`withHandlerDeadline` in `ra/src/server/daemon.ts`; `Bun.serve` `idleTimeout` pinned at deadline+15 s (60 s default, clamped to Bun's 255 s max) so Bun never pre-empts with a silent socket drop; non-SSE handlers past the deadline answer 504 `handler_timeout` (advanced message + starter plainMessage + numeric timeoutMs, security headers stamped), late rejections swallowed, fast rejections still propagate unmasked; SSE excluded (cap + byte budget + telemetry/heartbeat bound it); `DaemonOptions.handlerTimeoutMs` injection, invalid falls back, oversized clamps. Measured live (temp HOME): skill-import preview from an 11.1 s loopback link answered a real 200 preview (past Bun's old 10 s drop point; fetch timeout is 15 s), Board starter loads, SSE Connected, zero console messages. +15 tests (`ra/tests/board-handler-timeout.test.ts`, registered in scripts/offline-tests.txt; resolution/idle-pinning tables, fast/slow/504/late-rejection/fast-rejection/SSE-excluded unit, live 10.5 s slow-link preview + injected-400 ms 504 with plainMessage/security headers + daemon-still-serves + SSE-past-deadline), scoped board/daemon set 158/0 across 10 files (baseline 38/1 contention timeout, settled green). Full ra/tests in 4 chunks under heavy crew contention (load to ~12): 2,839 pass / 17 fail across all 187 files — every failing file green on settled rerun (adaptive-run 9/0, blank-reply-guard 5/0, checkpoint 5/0, intelligence-routing 17/0, legion-run 7/0, non-tty 19/0, observability 6/0, headless-flags 10/0, init-trust-mcp 9/0, harness-audit 13/0, remote 7/0) except pipeline-stability F4 advisory-502 (2/1 alone, pre-existing — identical at base per SSE-cap slice record, not this slice); anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-handler-timeout-starter{,-narrow}-2026-12-15.png` (no visual change, crew eyeball provisional). Residuals: deadline/idle values PROVISIONAL for director retune; a handler past the deadline is answered 504 but not cancelled (JS promises cannot be) and may still complete in the background — plainMessage says so honestly; remote.ts daemon-client fetches still have no client-side timeout (separate residual).
- [x] RemoteClient client-side timeouts (P9 TUI-parity/reliability; residual named in the slow-handler slice above; captain priority — reliability above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found every fetch in `ra/src/server/remote.ts` (health/loadSession/appendMessage/listSessions/deleteSession) has no `AbortSignal` timeout, and `health()` + `loadSession()` are awaited on the TUI startup path (`ra/src/tui/app.ts`, `legacy.ts`) — a wedged daemon that accepts TCP but never answers hangs the TUI before it opens, with no fallback to local sessions ever reached; fire-and-forget `appendMessage` sockets pile up unbounded the same way. Bound every RemoteClient request (health shorter than data calls, since it gates startup), invalid injected values fall back and oversized clamp so the guard cannot be disabled by accident, existing catch-fallbacks (local session/list, false, no-op) become reachable on timeout. Values PROVISIONAL for director retune. *Proof:* resolution-table unit tests + wedged-server tests (accepts, never answers: health false, loadSession local fallback, listSessions local fallback, deleteSession false, appendMessage resolves — each inside a bounded wall clock), slow-body test (headers fast, body stalls — signal covers body read), slow-but-answering server still succeeds, desktop+narrow screenshots proving no Board visual regression, full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** `REMOTE_HEALTH_TIMEOUT_MS` (3 s) + `REMOTE_TIMEOUT_MS` (10 s) + `REMOTE_TIMEOUT_CEILING_MS` (120 s) + `resolveRemoteTimeoutMs` in `ra/src/server/remote.ts`; every RemoteClient fetch (health/loadSession/appendMessage/listSessions/deleteSession) now carries `AbortSignal.timeout`, covering headers and body read; invalid injected values fall back, oversized clamp, so the guard cannot be disabled by accident; timeouts land in the existing catch-fallbacks (local session/list, false, no-op) — a wedged daemon no longer hangs TUI startup. Values PROVISIONAL for director retune. +9 tests (`ra/tests/remote-timeout.test.ts`, registered in scripts/offline-tests.txt; resolution table, wedged-server health/load/list/delete/append bounded, slow-body stall, slow-but-answering succeeds, invalid-injection still bounded), scoped new 9/0 + remote 7/0 settled. Full ra/tests in 4 chunks (VM reboot killed chunk 2 mid-run; chunks 2/3/1 re-run settled): 715/0 + 742/0 + 691/0 + 717/0 = **2,865 pass / 0 fail** across 188 files (chunk 1 first pass 741/1, one 5 s timeout under crew contention, settled rerun 742/0); anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-remote-timeout-starter{,-narrow}-2026-12-15.png` (no visual change, SSE Connected, zero console errors, crew eyeball provisional). Residuals: timeout values PROVISIONAL; appendMessage timeout does not prove the daemon missed the write (comment says so); Board web-client fetches in web.ts still unbounded (browser-side, separate residual if wanted).
- [x] Board web-client request timeouts + poll in-flight guards (P9 starter/advanced reliability; residual named in the RemoteClient slice above; captain priority — reliability above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found all 27 browser fetches in `ra/src/server/web.ts` CLIENT_JS unbounded: a wedged daemon (accepts TCP, never answers; event loop dead or connection blackholed) leaves starter buttons disabled forever with no plain-words error ever reached (every handler already has catch/finally plain-error paths — they are simply unreachable), and the 2 s run/workflow polls overlap unboundedly against a hung daemon, piling up sockets. Bound every Board fetch through one `apiFetch` helper: default bound above the daemon's 45 s slow-handler deadline so the server's honest plain-words 504 is never pre-empted, shorter bound for the instant-status polls, invalid injected values fall back and oversized clamp so the guard cannot be disabled by accident, signal covers body read (headers-fast/body-stalled still bounded), poll in-flight guards so intervals never overlap. Values PROVISIONAL for director retune (client default must stay above HANDLER_TIMEOUT_MS in daemon.ts). *Proof:* extracted-client-JS hostile tests (resolution table, wedged fetch rejects bounded, slow body bounded, slow-but-answering succeeds, no raw `fetch(` left in CLIENT_JS outside the helper, poll guards present), desktop+narrow screenshots proving no Board visual regression, full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** `apiFetch` + `resolveApiTimeoutMs` in CLIENT_JS (`ra/src/server/web.ts`); all 27 Board fetches routed through it (no raw `fetch(` left outside the helper, test-pinned), default 60 s PROVISIONAL — above the daemon's 45 s `HANDLER_TIMEOUT_MS`, coupling pinned by test importing the constant, so the server's plain-words 504 is never pre-empted — status polls 10 s with in-flight guards (`runPollInFlight`/`wfPollInFlight`, finally-reset) so 2 s intervals never overlap against a wedged daemon; invalid injected values fall back, oversized clamp at 240 s ceiling, signal covers body read, AbortController fallback for browsers without `AbortSignal.timeout`; timeouts land in the existing catch/finally plain-words paths (buttons re-enable, words unchanged). +10 tests (`ra/tests/board-api-timeout.test.ts`, registered in scripts/offline-tests.txt; resolution table, wedged peer, slow body, slow-but-answering, no-AbortSignal.timeout fallback, exact bounds reaching the signal, wiring pins); 8 stale `fetch('/api/…')` string pins in board-p9/board-run/board-undo updated to `apiFetch(`. Scoped board-api-timeout+connection+csp-hash 34/0, board-p9+run+undo+api-timeout 110/0. Full ra/tests chunked 877/0 + 788/0 + 549/0 + 661/0 = **2,875 pass / 0 fail** (189 offline-list files; baseline 2,865 + 10 new); anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-api-timeout-starter{,-narrow}-2026-12-15.png` (no visual change, SSE Connected, zero console errors, crew eyeball provisional). Residuals: timeout values PROVISIONAL (client default must move if HANDLER_TIMEOUT_MS is retuned above 60 s — test fails first); a timed-out mutation does not prove the daemon missed it (existing poll/approval truth paths cover this); EventSource reconnect remains browser-managed (connection notice already covers it).
- [x] Board/daemon global in-flight request cap (P9 starter/advanced reliability; captain priority — reliability above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit: handler deadline is 45 s (`HANDLER_TIMEOUT_MS`) but non-SSE request concurrency is unbounded — no in-flight cap, no busy path (only 503 is the SSE subscriber cap). A burst of slow requests (skill-import fetches, wedged handlers, slow bodies) piles up unbounded sockets/memory and the starter user gets hangs instead of a plain-words "busy, try again in a moment". Build: bounded in-flight count for non-SSE requests; over cap → immediate 503 + `Retry-After` + plain-words body matching the 429/504 shapes (`ok`/`error`/`message`/`plainMessage` + numeric fields); SSE `/api/events` exempt (already subscriber-capped, long-lived); decide + record PROVISIONAL whether cheap `/health` is exempt so liveness polling still distinguishes busy from dead; cap value PROVISIONAL, invalid operator values fall back and oversized clamp like `resolveHandlerTimeoutMs`; counter decrements on every exit path incl. handler throw, deadline 504, and client disconnect (a leak = permanent 503). *Proof:* hostile pins (cap boundary exact, over-cap 503+Retry-After+plain body with handler never invoked, SSE + health exempt, counter leak after throw/deadline/disconnect, invalid cap config fallback/clamp, under-cap unchanged), scoped + full ra/tests + anubis exact numbers, desktop+narrow screenshots proving no Board visual regression.

  **DONE 2026-12-15 (loop iteration):** `MAX_IN_FLIGHT_REQUESTS` (64 PROVISIONAL, 1024 ceiling) + `IN_FLIGHT_RETRY_AFTER_SECONDS` (5, matching the SSE-cap 503) + `resolveMaxInFlightRequests`/`isInFlightExemptRoute`/`InFlightRequestLimiter`/`withInFlightCap` in `ra/src/server/daemon.ts`, wired outermost in the `Bun.serve` fetch (inside security headers, so the busy 503 is stamped; slot covers body read + handler + deadline race + gzip). Over cap: immediate 503 `too_many_requests` + `Retry-After` in the 429/504 shape (`message` + starter `plainMessage` "RA is busy answering a lot of requests at once…" + numeric `limit`/`retryAfterSeconds`), handler never invoked — no side effects, no token comparison, no cookie; busy answer precedes drive-by/auth only while saturated (reveals nothing `/health` does not, no CORS). Exempt: SSE `/api/events` (subscriber-capped, long-lived) and `/health` PROVISIONAL (trivial synchronous liveness; busy must not read as dead — drive-by guard still runs for it inside). Slot freed on every exit: return, handler throw, deadline 504 (while handler still runs in background), client disconnect (`req.signal` abort; already-aborted holds no slot); release idempotent/floored. Invalid operator cap falls back, oversized clamps. +15 tests (`ra/tests/board-inflight-cap.test.ts`, registered in scripts/offline-tests.txt; resolution table, exact boundary, over-cap shape + handler-not-invoked, throw/deadline/disconnect leak pins, exempt + lookalikes, live cap-1 daemon saturated via parked slow-body POST: 503 + security headers, /health + SSE still answer, disconnect frees slot); neighbours (handler-timeout + sse-cap + sse-byte + auth-rate + daemon + driveby + offline-drift) 89/0. Full ra/tests chunked 873/4 + 788/0 + 538/2 + 685/0 = **2,884 pass / 6 fail** (190 offline-list files; baseline 2,875 + 15 new = 2,890) under load 5–10 from other crews — all 6 fails are 5 s contention timeouts (escalation x3, board-undo x1, pipeline-stability x2); settled reruns: escalation 25/0, board-undo 33/0, pipeline-stability 2/1 (the provider-502 advisory-stage test still times out at load ~6.5, unrelated to the daemon — no green claimed for it, re-run owed on a quiet box); anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-inflight-cap-{starter,starter-narrow,advanced}-2026-12-15.png` (no visual change, SSE Connected, zero console errors, temp HOME, crew eyeball provisional). Residuals: cap/Retry-After/health-exemption PROVISIONAL; a saturated Board page load gets the JSON busy body (same as the 504 today — no HTML busy page); slot frees at response-ready, not socket drain (Bun owns the socket after); director eyeball is the craft gate.
- [x] Graceful daemon shutdown — SIGINT/SIGTERM wind-down + Board "RA stopped" notice (P9 daemon robustness/starter craft; captain priority — reliability above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found `ra daemon`/`ra web` install no signal handlers and park on `await new Promise(() => {})`, so the `server.stop(true)` after it is unreachable: measured 2026-12-15, SIGTERM kills the daemon abruptly (exit 143, no log line) — a Board run/workflow is never asked to stop (pending approvals never denied, agent never cancelled), in-flight requests are cut mid-answer, and SSE tabs are dropped wordlessly so the Board shows generic "connection lost / trying to reconnect" against a port that will never answer instead of the truth "RA stopped on this computer". Fix: idempotent `raShutdown(reason)` on the daemon handle (stop timers, stop Board run + workflow via their existing stop(), broadcast a final SSE `shutdown` event then close subscribers, refuse new work with plain-words 503 `shutting_down`, drain in-flight requests up to a bounded deadline, then force-close); CLI SIGINT/SIGTERM handlers log the wind-down and exit 130 (SIGINT, per EXIT_CODES) / 0 (SIGTERM), second signal forces exit; Board client treats `shutdown` as a terminal `stopped` connection state (closes EventSource, no reconnect hammering, starter plain words + advanced exact words, saved-work reassurance). Drain deadline PROVISIONAL for director retune. *Proof:* unit tests (drain resolution table, SseHub closeAll, shutdown idempotence/report, 503 shape, connection state machine hostile sequences incl. shutdown from every state) + live tests (in-process daemon: SSE client receives shutdown frame then stream ends, new request 503s, port freed; subprocess `ra daemon` SIGTERM exits 0 with wind-down log, SIGINT exits 130), desktop+narrow screenshots of the stopped notice (fixture-labelled), full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** `SHUTDOWN_DRAIN_MS` (5 s PROVISIONAL, 30 s ceiling, 0 = explicit no-drain) + `resolveShutdownDrainMs`/`sanitizeShutdownReason`/`SseHub.closeAll` + idempotent `raShutdown(reason)` on the daemon handle (timers cleared, Board run/workflow stopped via existing stop(), final SSE `shutdown` frame then subscribers closed, new work refused 503 `shutting_down` with starter plainMessage incl. /health, in-flight drained to deadline, flush grace, force-close; report names what actually happened) in `ra/src/server/daemon.ts`; Board terminal `stopped` connection state (shutdown from any state, no event revives it, EventSource closed, "RA stopped." starter/advanced wording) in `ra/src/server/web.ts`; CLI SIGINT (exit 130) / SIGTERM (exit 0) handlers with wind-down log + second-signal force exit for `ra daemon`/`ra web` in `ra/src/cli.ts` (unreachable `server.stop(true)` removed). Tests caught two real defects pre-commit: Bun `stop(false)` closes idle keep-alive immediately (503 unreachable) and `stop(true)` reset SSE before the shutdown frame flushed — drain-first order + flush grace fixed both, live-pinned. +18 tests (`ra/tests/board-daemon-shutdown.test.ts`, registered in offline-tests.txt; scoped with connection/csp/sse-cap/inflight neighbours 74/0); full ra/tests 2905 pass + 3 contention fails across 194 files (902 s, load 4–9 post-reboot fleet restart; settled reruns: daemon + headless-flags green, pipeline-stability 1 timeout persists under load ~4–5 with its passing sibling taking 37 s vs the 5 s timeout — that one test unproven under contention, untouched surface, no green claimed for it), anubis 394/5skip/0; screenshots `docs/assets/ra-board-daemon-shutdown-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon temp HOME, real SIGTERM with page open, stopped notice + daemon exit 0 asserted in rig; crew eyeball provisional). Residual: busy Board run/workflow stop-on-shutdown is wired through the existing managers' stop() but only idle report fields are test-pinned (starting a real run needs a model lane); drain/flush values PROVISIONAL for director retune.

- [x] Subcommand-aware help registry + shell completions (P9 onboarding/CLI parity; captain priority — onboarding above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit found two drifts: `ra help skills` still documents only list|show|run|new — import/remove (P9.4 lifecycle, with --project/--force/--yes) never landed in the cli-help registry, so per-command help and completions hide them; and shell completions generated from that registry complete only flags after a command, so `ra skills <TAB>` / `ra workflow <TAB>` / `ra harness <TAB>` never offer the subcommands a starter needs to discover. Fix: explicit `subcommands` on the help registry for every command with a subcommand surface (verified against usage/dispatch, swarm usage corrected from bare `ra swarm help`), skills entry completed (usage/flags/examples/notes), all four completion generators (bash/zsh/fish/powershell) offer subcommands + flags at the second word, drift tests pin registry↔usage subcommand sets and per-shell coverage so the next subcommand cannot land undocumented. *Proof:* new tests in cli-help suite (subcommand registry validity + usage-pipe-set equality where parseable, skills import/remove pinned in help + all shells, every registered subcommand present in every shell script, hostile summary/flag escaping unchanged), scoped + full ra/tests + anubis exact numbers, terminal capture of `ra help skills` + completion excerpts (non-UI slice; nearest honest visual proof, labelled).

  **DONE 2026-12-15 (loop iteration):** `COMMAND_SUBCOMMANDS` registry in `ra/src/cli-help.ts` (22 commands with a subcommand surface) + `subcommandsFor()`; skills help entry completed (import/remove usage, --project/--force/--yes flags, examples, lifecycle notes — it previously documented only list|show|run|new); swarm usage corrected from bare `ra swarm help` to run|list|status|apply|help; all four completion generators in `ra/src/completions.ts` offer subcommands + flags at the second word (bash COMP_CWORD=2 gate, zsh `1:subcommand:(…)`, fish parent-gated entries, PowerShell $subcommands map). +4 tests in `ra/tests/cli-help.test.ts` (registry validity + shell-safe words, usage pipe-list ↔ registry exact-set drift guard with bracket/angle/flag-value stripping, skills lifecycle pinned, every subcommand in every shell script); scoped cli-help+help-drift 28/0; bash completion simulated live (`ra skills <TAB>` → list show run new import remove + flags; `ra workflow r<TAB>` → run runs), bash -n + zsh -n clean (fish/PowerShell not installed on this box — structural test pins only, residual). Full ra/tests 2888 pass + 3 contention timeout fails across 191 files (1050 s, load peaked ~15 from parallel crews; the 3 files — identity, p7-section17a, plan-edit-review — rerun settled 24/0 in 2.6 s) + ownwork 21/0 (3 files) = 2912 total reconciled vs baseline 2908 + 4 new; anubis 394/5skip/0. Terminal capture `docs/assets/ra-cli-subcommand-completions-2026-12-15.png` (live CLI output, temp HOME; non-UI slice, crew eyeball provisional). Residual: repeat-form usages (auth/plugin/team/agents) are usage-contains-pinned, not pipe-set-parsed; fish/PowerShell scripts unexecuted here.
- [x] Board live-state slimming — SSE frames + embedded JSON carry only what the client renders (P9 performance; residual named in the intelligence-cache slice above; captain priority — performance above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit measured: client `render(s)` (plus starter status/conversations, showNode) reads only ok/generatedAt/health/sessionsTotal/sessions/tree/treeTotal/band/tasks/tasksTotal/authAudit, yet every SSE `state` broadcast, the initial SSE frame, and the embedded `ra-state` JSON ship the full BoardState — empty store 45,111 B of which harnessRows 39,569 B (88%), real store 155,812 B per broadcast and 155,827 B embedded in a 657,646 B Board page; `buildBoardState` also re-reads/re-shapes the static slices (harnessRows, smoke, moa, swarm, checkpoints, providers, bench/trends/gate, workflowRuns, hybridBench) on every tree event even though those sections are server-rendered once and never re-rendered by the client. Fix: `buildBoardLiveState` + `liveBoardState` picker in web.ts (band still derives from the intelligence snapshot, tasks/band from the full tree — totals never shrink), daemon SSE initial frame + broadcasts use it, renderBoard embeds the live subset (server-rendered sections unchanged), `/api/board` stays the documented full state. Drift pin: client render-path `s.<field>` reads extracted from CLIENT_JS must stay within the live key set. *Proof:* unit pins (exact live keys, picker/builder agreement, band/tasks/sessions/tree parity vs full state, embedded JSON slim + harness section still server-rendered, client-read drift guard) + live-daemon pins (SSE frames live-shaped, /api/board full), measured bytes/build time before/after on temp + real store, desktop+narrow screenshots proving no visual regression, full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** `BoardLiveState` + `BOARD_LIVE_STATE_KEYS` + `liveBoardState` picker + `buildBoardLiveState` in `ra/src/server/web.ts` (band/tasks derivation extracted to shared `liveBandAndTasks`, so full and live builders cannot drift; intelligence snapshot still loads for the Band but is never serialized); daemon SSE initial frame + `broadcastState` use the live builder, `renderBoard` embeds the live slice, `/api/board` stays full. Measured: empty-store frame 45,111 -> 1,212 B and build median 4.7 -> 1.3 ms; real store frame 155,812 -> 101,276 B, build 37.2 -> 33.1 ms, Board HTML 657,646 -> 603,095 B (temp HOME 318,709 -> 274,810 B). +10 tests (`ra/tests/board-live-state.test.ts`, registered in scripts/offline-tests.txt; exact keys, picker/builder agreement + parity, embedded slim + harness section server-rendered, client render-path `s.<field>` drift guard extracted from CLIENT_JS, live-daemon SSE live-shaped + /api/board full); scoped neighbours 195/0 (12 files). Full ra/tests chunked under crew contention: 662 + 723 + 764 + 773 = 2,922 tests across 192 files — chunk fails were 1 own-test empty-store assumption (fixed 331c0d1, file rerun 10/0) and 4 timing timeouts (chunk-1 settled rerun 723/0; pipeline-stability + headless-flags green settled, model-effort solo 10/0), every file green across passes, no green claimed from overlapped passes alone; anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-live-state-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon temp HOME; rig asserted embedded keys live-only at 1,304 B, Connected, composer present, harness section + 119 rows server-rendered, narrow overflowX 0, zero console messages; crew eyeball provisional). Residual: sessions/tree slices now dominate the live frame on a real store (capped already); static Advanced sections still only refresh on page load (unchanged behaviour, now explicit); favicon 404 + pairing-cookie expiry noted as next candidates.
- [x] Board favicon + theme-color (P9 starter craft/performance; residual named in the live-state slice above; captain priority — craft/performance above secret-grammar tail): every Board load 404s /favicon.ico (console noise, blank tab icon, extra request), and the head carries no theme-color so mobile browser chrome clashes with the ink Board. Ship a crafted ink/stone/brass Eye SVG at /favicon.svg (same-origin, CSP img-src 'self'), link it from the head with theme-color matching --bg, redirect /favicon.ico to it, cache + ETag-revalidate like other GET surfaces, auth posture unchanged (paired cookie carries it on non-loopback). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
  **DONE 2026-12-15 (loop iteration):** `BOARD_FAVICON_SVG` + `BOARD_THEME_COLOR` in `ra/src/server/web.ts` (crafted Eye paths, ink/stone/brass, <1 KB, no script/external refs; theme-color test-pinned equal to `--bg`); head links `/favicon.svg` + theme-color + plain description in both modes; daemon routes `/favicon.svg` (200, `image/svg+xml`, `private, max-age=86400`, ETag revalidation — conditional handling extended to SVG) and `/favicon.ico` (301 to the SVG, never 404); HEAD/OPTIONS/405 parity via route table; auth unchanged (unpaired non-loopback 401, bearer/cookie 200). +10 tests (`ra/tests/board-favicon.test.ts`, registered in scripts/offline-tests.txt), scoped neighbours 60/0 (5 files). Full ra suite under other crews' Godot load: 2,927 pass / 5 timing fails / 2,932 across 196 files (baseline 2,922); every failing file green across settled passes (escalation 25/0, observability 6/0, p7-section17a 3/0, plan-edit-review 11/0 in pair, pipeline-stability 2/3 in pair + provider-502 test 1/0 solo) — no green claimed from overlapped pass alone; anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-favicon-{starter,starter-narrow,advanced,icon}-2026-12-15.png` (live daemon temp HOME; rig asserted icon link + theme #0f1116 + icon fetch 200 in all modes, narrow overflowX 0, zero console/failed requests; crew eyeball provisional — director eyeball is the craft gate). Residual: pairing-cookie expiry/renewal noted in the live-state slice remains a next candidate; apple-touch-icon intentionally not added (SVG icon + ico redirect cover browsers; unknown icon paths stay honest 404, test-pinned).
- [x] Board pairing-cookie sliding renewal + plain-words 401 (P9 starter reliability/security; residual named in the favicon slice above; captain priority — reliability above secret-grammar tail): the `ra_token` cookie is issued once on `?token=` pairing with a fixed 30-day Max-Age and never renewed, so an actively-used Board silently unpairs 30 days after first pairing and the browser lands on a bare JSON 401 with no plain-words recovery path. Fix: stamp the issue time into the cookie value (`ra1.<issuedMs>.<token>`, legacy raw-token cookies still accepted), renew (re-issue, fresh 30 days) when a cookie-authenticated request presents a cookie older than 1 day (PROVISIONAL) or a legacy/future-dated one — at most one Set-Cookie per browser per day, so ETag/gzip behaviour is untouched on ordinary responses; header/query auth unchanged (query still pairs, headers never set cookies). 401 gains a starter plainMessage naming the recovery (re-open the Board link RA printed at start). Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). *Proof:* unit pins (cookie format/parse/renewal boundaries, legacy + hostile values) + live-daemon pins (pairing sets stamped cookie, fresh cookie not re-issued, stale/legacy cookie renewed and still authenticates, wrong cookie 401 plainMessage, header auth sets no cookie), desktop+narrow screenshots (no visual change expected), full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** stamped cookie value `ra1.<issuedMs>.<token>` + `parseTokenCookie`/`presentedTokenDetail`/`shouldRenewTokenCookie` in `ra/src/server/auth.ts` (30-day Max-Age, 1-day renewal age PROVISIONAL, 5-min clock-skew tolerance; legacy raw-token cookies — including a token that itself looks stamped — still authenticate and renew into stamped form; forged/future stamps gain nothing, token still constant-time compared); daemon renews on cookie-authenticated requests only (header auth never sets a cookie, `?token=` pairing unchanged), 401 gains starter plainMessage naming the re-pair recovery. +20 tests (`ra/tests/board-cookie-renewal.test.ts`, registered in scripts/offline-tests.txt; stamp round-trip, hostile shapes, renewal boundaries, live pairing/fresh-not-reissued/stale/legacy/future/forged/header/Board-page pins), scoped neighbours 71/0 (5 files). Full ra/tests 2,944 pass / 8 fail across 197 files under parallel-crew load (baseline 2,932/196 + 20 new; 7 fails 5 s timeouts) — settled reruns: daemon/ide/p7-section17a/plan-edit-review/sessions-v2 green in a 51/2 batch, pipeline provider-502 green 3/3 by name after; WEBSEARCH keyless no-key test still times out solo (network search, no auth involvement — no green claimed for it); anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-cookie-renewal-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon temp HOME + token, stale cookie presented, rig asserted fresh renewal stamp in all modes, narrow overflowX 0, zero console messages; no visual change, crew eyeball provisional). Residual: renewal age + 30-day life PROVISIONAL for director retune; an idle browser still expires at 30 days by design.
- [x] Board approval focus integrity + announcement (P9 a11y; captain priority — a11y above secret-grammar tail): audit found the highest-stakes buttons on the Board are the one rebuilt surface the 2026-12-14 focus-integrity slice did not cover — `renderApprovals` and `wfRenderRun` unconditionally rebuild their DOM on every 2 s poll while a run/workflow waits, so keyboard focus on "Allow this once"/"Say no"/"Stop this workflow" drops to `<body>` within one poll, a decided (disabled) approval's buttons come back enabled on the next rebuild, and a newly parked approval is never announced (panel is `role="region"`, no live region; the workflow panel's whole-panel `aria-live` re-announces everything on each rebuild instead). Fix with the existing machinery: signature-skip identical approval/workflow-run/result renders, stable `data-focus-key`s + capture/restore around rebuilds, decided approvals stay disabled across rebuilds, and one polite sr-only announcer that speaks only when a genuinely new approval parks (plain words, capped). *Proof:* pure-helper hostile tests extracted from served client JS (signature collisions/hostile shapes, new-id detection/dedupe/caps) + wiring pins (scopes, focus keys, skip guards, announcer markup, decided-disabled), desktop+narrow screenshots (no visual change expected; announcer is sr-only), full ra/tests + anubis exact numbers. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).

  **DONE 2026-12-15 (loop iteration):** `approvalSignature`/`newApprovalIds` pure helpers in the focus-integrity block + `announceApproval` and `#approval-announcer` (sr-only, polite, plain words capped 320) in `ra/src/server/web.ts`; `renderApprovals`/`wfRenderRun`/`renderRunResult` signature-skip identical poll renders, approval/workflow/stop buttons carry stable `data-focus-key`s with capture/restore around changed rebuilds (scopes extended), decided approvals stay disabled across rebuilds while a failed POST re-enables for retry (server refuses a second decision on a resolved id), workflow panel demoted from whole-panel `aria-live` to `role="region"` (new approvals speak via the announcer). +15 tests (`ra/tests/board-approval-focus.test.ts`, registered in scripts/offline-tests.txt; extracted-helper hostile pins incl. plain/detail separation and boundary collisions, wiring pins, served-CLIENT_JS parse pin — caught a real template-escape bug pre-commit where `'\n'` inside the CLIENT_JS template literal broke the served script), scoped neighbours 164/0 (7 files). Full ra/tests 2,958 pass / 9 fail / 2,967 across 198 files (baseline 2,952/197 + 15 new; 1,267 s under parallel-crew load, all 9 fails timeouts/network on untouched surfaces — every one green in settled individual reruns, daemon sessions flaky once then pass), anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-approval-focus-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon temp HOME; fixture approvals injected through the real `renderApprovals` — rig asserted identical-poll DOM node + focus kept, announcer spoke once and did not repeat, decided buttons stayed disabled across a rebuild while the second approval stayed enabled and was announced, focus restored across a changed rebuild, narrow overflowX 0; crew eyeball provisional). Residual: announcer is shared run+workflow (simultaneous parks: last speaks); workflow done/failed status is no longer live-announced (starter status + panel heading carry it); director eyeball is the craft gate.
- [x] Board run-status announcement integrity + workflow completion announcement (P9 a11y; residual named in the approval-focus slice above; captain priority — a11y above secret-grammar tail): audit found `applyRunSnapshot` calls `starterSay` unconditionally on every 2 s run poll, and `#starter-status` is `role="status"`/`aria-live="polite"` — a screen reader re-announces "RA is on it" every poll for the whole run, and the DOM rebuilds each time; meanwhile a workflow finishing is never announced at all (panel demoted to `role="region"` in the approval-focus slice, its named residual). Fix: `starterSay` signature-skips identical title+words (changed words still speak; interplay with `renderStarterStatus`'s renderSig pinned), and a pure `workflowCompletionWords(previousStatus, run)` helper + separate sr-only `#completion-announcer` (not shared with approvals, so simultaneous parks/completions cannot clobber each other) speaks plain words once on an observed busy→done/failed/stopped transition only — page load onto an already-finished workflow stays silent, repeated polls stay silent. *Proof:* pure-helper hostile tests extracted from served client JS (transitions, hostile shapes, plain-name preference, caps) + wiring pins (say-skip, announcer markup, prev-status tracking), desktop+narrow screenshots (no visual change expected; announcer is sr-only), full ra/tests + anubis exact numbers. Queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).

  **DONE 2026-12-15 (loop iteration):** `saySignature`/`workflowCompletionWords` pure helpers in the focus-integrity block + `announceCompletion` and `#completion-announcer` (sr-only, polite, separate from approvals) in `ra/src/server/web.ts`; `starterSay` signature-skips identical title+words over the full text (no 512-char prefix cap) with say/renderSig cross-invalidation, `wfApplySnapshot` tracks `prevWfStatus` and announces plain words once on an observed busy→done/failed/stopped transition only (page-load/repeat polls silent, raw workflow name never speaks). +15 tests (`ra/tests/board-status-announcement.test.ts`, registered in scripts/offline-tests.txt; extracted-helper hostile pins incl. boundary collisions, >512-char change, transition table, plain-name preference/caps, wiring pins, served-CLIENT_JS parse pin), scoped neighbours 112/0 (5 files). Full ra/tests 2,978 pass / 4 fail / 2,982 across 199 files (baseline 2,967 + 15 new; 1,091 s under parallel-crew load, all 4 fails 5 s timeouts on untouched surfaces — every one green in settled individual reruns), anubis 394/5skip/0 across 42 files. Screenshots `docs/assets/ra-board-status-announce-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon temp HOME; rig asserted identical re-say keeps DOM node, changed words replace, completion silent on load-done/running/repeat and speaks done+failed plain words, narrow overflowX 0, zero console errors; crew eyeball provisional). Residual: run completion still speaks via `#starter-status` (starter surface); a workflow finishing while an approval parks speaks on its own region now; director eyeball is the craft gate.
- [x] Board "Use this skill" — skill-run surface (P9 native skills/starter craft; captain priority — native skills above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit: the Board lists/searches/imports/removes skills but cannot use one — its own copy admits "the Board has no skill-run surface to count" (`web.ts` registry note, `skills-usage.ts` header, `docs/SKILLS.md`), while CLI (`ra skills run`) and TUI slash both invoke with `$ARGUMENTS` substitution and record a real use. A starter vibe coder must leave the Board (or hope the agent picks the skill) to use the flagship native-skills system. Slice (PROVISIONAL shape): "Use this skill" on starter cards + advanced registry + Ctrl+K "Use a skill"; picking one arms a removable chip in the composer (plain words, aria-live, focus to composer, advanced switches to Starter), Run posts `{prompt, skill}`; server resolves the skill by name from the daemon-cwd registry only (client never sends a body/path), renders body capped like `loadSkillBody` (8,000) with the task as `$ARGUMENTS`, runs through the existing ask-mode BoardRunManager (approvals unchanged), title/session record name the skill + task (never the raw body), usage recorded as new honest surface `board` only when the run actually starts (never on busy/validation refusal). Unknown/refused/invalid skill = named plain-words error, nothing started. Imported skills stay untrusted: scripts never run, approvals still gate every change.

  **DONE 2026-12-15 (loop iteration):** starter card **Use this skill** + advanced registry **Use…** + Ctrl+K **Use a skill** arm a removable plain-words chip in the composer (aria-live, focus to composer, advanced switches to Starter; arming runs nothing and counts nothing); Run posts `{prompt, skill}`, server resolves the name only against the daemon-cwd registry (`resolveBoardSkillRun` in `ra/src/server/web.ts`: invalid 400 / unknown 404 / refused 422 / unavailable 503, all plain words, nothing started), body capped 8,000 labelled in-prompt, task rendered into `$ARGUMENTS` (same `substituteSkillArguments` as CLI/slash), ask-mode `BoardRunManager` unchanged (approvals gate every change), snapshot/title/session record name skill + task never the body, usage surface `board` recorded only on a started run (busy/refused record nothing; stale "no skill-run surface" copy retired in client, `skills-usage.ts`, `docs/SKILLS.md`, `docs/WEB_UI.md`). New `ra/tests/board-skill-run.test.ts` 14/0 (pure hostile resolution + route + surface pins), registered in `scripts/offline-tests.txt`; scoped related 206/0. Full offline suite at load ~12: ra **2,984 pass / 12 fail / 2,996** — 10 contention timeouts all solo-green settled (daemon/stress-w2/model-effort/approvals 48/0, escalation 25/0, headless-flags 10/0, runtime 46/0, pipeline-stability 3/0) + 2 stale pins from this slice (board surface now valid; guard block shape) fixed and rerun 56/0 with the new suite — every full-run failure accounted, no green claimed on the contended run itself; anubis offline list **385 pass / 2 skip / 0 fail**. Captures `docs/assets/ra-board-skill-run-{starter,starter-narrow,advanced}-2026-12-15.png` (chip armed, focus in composer, 62 Use buttons across both surfaces, no overflow, no console errors; captain eyeball provisional). Residual: chip-only state (skill armed, no words typed) is not unsaved-guard protected — reload loses the chip, typed words still guarded; director eyeball = craft gate.
- [x] Board "Make your own skill" — skill creation surface (P9 native skills/starter craft; captain priority — native skills above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit: the Board can use/import/remove skills but cannot create one — `ra skills new` (scaffold) is CLI-only, so a starter vibe coder who wants RA to remember their own recipe must leave the Board and hand-edit a SKILL.md. Slice (PROVISIONAL shape): plain-words form in starter + advanced (name in plain words, what it does, when to use it optional, instructions) → preview (derived kebab name, exact SKILL.md words, shadow/hidden statement vs project/bundled copies, secret-looking text refused by name) → one-time confirm writes exactly the previewed file to personal skills (`~/.ra/skills/<name>/SKILL.md`, never overwriting, client never names a path); result states honestly whether RA will use it now or a project copy still covers it, and offers Use-this-skill arming. Project-target creation stays import/CLI for now (PROVISIONAL). *Proof:* manager hostile tests (empty/huge/secret/path-field/collision/busy/expire/replay/changed), route + wiring pins, desktop+narrow screenshots, full ra/tests + anubis exact numbers.

  **DONE 2026-12-15 (loop iteration):** starter + advanced **Make your own skill** panels + Ctrl+K "Make a skill" (`renderSkillNewPanel`/`initSkillNew` in `ra/src/server/web.ts`, reusing the ink/stone/brass skill-import panel craft; fields leave-guarded, editing cancels a preview); `BoardSkillNewManager` (`ra/src/server/board-skills-new.ts`) derives the kebab name from plain words (diacritic-folded, 64-cap), builds the exact SKILL.md, refuses secret-looking text in every field (body is shown to the model when used), existing personal folders (never overwrites, symlink/file shapes included), path fields, and oversized input by name; preview states shadow/hidden plainly (project copy still wins / bundled-compat covered, not deleted), one-time token bound to name+sha256+shadow state, busy 409 both steps (confirm keeps approval), confirm writes exactly the previewed bytes (`wx`) to `~/.ra/skills/<name>/SKILL.md` and re-discovers to state visible-or-covered honestly; result offers **Use this skill now** arming when visible; creating counts as no use. Routes `POST /api/skills/new/preview|confirm|deny` in `BOARD_API_ROUTES`, body caps 64 KiB preview / 16 KiB confirm+deny. +16 tests (`ra/tests/board-skills-new.test.ts`, registered in scripts/offline-tests.txt; slug, happy/shadow/hidden, hostile empty/huge/secret/path/collision/symlink/deny/expire/replay/changed/busy/frontmatter-injection, routes+panel pins), scoped new 16/0, new+options+body-cap 48/0, remove+import+skill-run+new 86/0; full ra offline list **3003 pass / 9 fail / 1 error across 201 files** — all 9 fails 5s contention timeouts under fleet load (peaked 12; none in touched surfaces, new suite 16/16 inside), settled individual reruns daemon+session+observability 19/0, plan-edit-review 11/0, intelligence-gateway 20/0, escalation 25/0; pipeline-stability (0/3) and p7-section17a (2/1) still timing out under load ~7 on rerun — unrelated files (no web/skills imports), no green claimed for those two; anubis offline list **385 pass / 2 skip / 0 fail** across 40 files. Captures `docs/assets/ra-board-skill-new-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon loopback, temp HOME; preview→confirm→Use-now verified live, narrow overflow 0, no console errors; crew eyeball provisional). Residual: personal-target only (project creation stays import/CLI, PROVISIONAL); no edit-existing-skill surface yet; director eyeball = craft gate.
- [x] Board "Read this skill" — skill detail viewer (P9 native skills/starter trust; captain priority — native skills above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Audit: the Board can use/import/remove/make skills but cannot READ one — `ra skills show` is CLI-only, cards show only a one-line description, so a starter user (especially with an imported, untrusted skill) must trust the card or leave the Board to see the exact instructions RA would follow. Build: starter card **Read this skill** + advanced registry **Read…** + Ctrl+K "Read a skill" open one shared viewer (`POST /api/skills/show {name}` — name only, never a path; unknown/hostile names refused plainly) showing plain-words description/when/source/provenance + instructions (starter: secret/path/URL-plain-words body with private-file warning; advanced: exact body + path + source), honest truncation at the 8,000-char injection cap with total size, word count, Close returning focus to the opener, Use-this-skill from the viewer (arming only, counts nothing). Reading is not a use — usage counts stay real. *Proof:* show-surface tests (bundled/user/project, imported provenance+tamper plain, secret/path/URL starter hiding vs advanced exact, truncation, unknown/path-field/hostile-name refusal, empty/huge body, XSS textContent pins, palette/focus pins), scoped + full ra/tests + anubis exact numbers, desktop starter + narrow starter + advanced screenshots (temp HOME, leak-asserted).

  **DONE 2026-12-15 (loop iteration):** starter card **Read this skill** + advanced registry **Read…** + Ctrl+K "Read a skill" open one shared viewer (`openSkillShow`/`closeSkillShow` in `ra/src/server/web.ts`, ink/stone/brass panel reusing skill-import facts craft; heading focus on open, Close returns focus to the opener — live-verified) over `POST /api/skills/show {name}` (`showBoardSkill` in `ra/src/server/board-skills-show.ts`, 16 KiB route cap): name only, path fields refused by name, hostile/unknown names refused with plain-words errors, winning copy resolved project > user > bundled, description/when/source/provenance (plain tamper + inert scripts named) + body capped at the 8,000-char injection cap with honest truncation/totals/word count; starter body plain-words (secret values, path tokens, signed URLs hidden + private-file warning), advanced exact body/path/source; Use-this-skill from the viewer arms only; reading counts nothing (usage stays real); all server text via textContent. Docs SKILLS.md/WEB_UI.md updated. *Proof:* `ra/tests/board-skills-show.test.ts` 10/0 (precedence, secret/path/URL starter hiding vs advanced exact, imported provenance/tamper, huge-body cap, frontmatter-only fallback, refusals, route/cap/API, palette/focus/textContent pins) registered in `scripts/offline-tests.txt`; scoped skills batch **105/0** across 6 files; full ra offline list **3009 pass / 13 fail / 2 errors** across 202 files (load peaked ~12 on 1.5 CPU, VM reboot killed the first battery run; 11 contention timeouts + webfetch + §17H all green on settled reruns — runtime/stress-w2/adaptive/sessions-v2, daemon/approvals 19/0, escalation 25/0, p7-section17a 3/0, hybrid-bench 8/0 — except pipeline-stability 2/1 still timing out under load ~9, unrelated file, no green claimed for it; effective 3021/1), anubis offline list **385 pass / 2 skip / 0 fail** across 40 files. Captures `docs/assets/ra-board-skill-show-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon loopback, temp HOME with a secret/path/signed-URL skill; starter leaks [] asserted in rig, narrow overflow 0, focus-return verified, advanced exact, no console errors; crew eyeball provisional). Residual: no edit-existing-skill surface yet; director eyeball = craft gate.
- [x] Board "Edit this skill" — edit-existing-skill surface (P9 native skills/starter craft; captain priority — native skills above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Residual named twice: Read-this-skill and Make-your-own-skill both note no edit-existing-skill surface — Board can use/read/import/remove/make skills but not fix a typo or instruction without leaving Board / hand-editing files. Build: starter card/viewer **Edit this skill** + advanced registry **Edit…** + Ctrl+K "Edit a skill" over name-only `POST /api/skills/edit/load` + `POST /api/skills/edit` (path fields refused by name; load 16 KiB / save 64 KiB caps — 8,000-char body worst-case JSON escapes, mirroring skills-new preview). Editable: winning user/project RA-owned copy only; bundled refused plainly ("built-in, make your own copy"), compat/symlink refused by name, name immutable in v1 PROVISIONAL (rename = remove + make). Fields description/when/body validated like creation (one-line 240, body 8,000 injection cap; existing body over cap refuses honestly, never truncates into loss); unknown frontmatter preserved verbatim; atomic write bound to load-time content hash (changed-on-disk refuses, nothing overwritten); busy run/workflow refuses 409. Secrets critical: starter editor never round-trips hidden values — a skill whose text looks secret-bearing is locked in starter with plain guidance to Advanced/CLI, and a crafted starter save refuses with the file untouched (never writes a redacted placeholder over a real secret); advanced may preserve/remove existing secret-looking text but never introduce a new one. Imported skills: edit annotates provenance (`editedAt`/`editedBy` in `.ra-import.json`) and the changed-since-import tamper flag stays honest — never re-stamped pristine. Editing counts nothing as use. *Proof:* hostile edit tests (bundled/compat/symlink/unknown/path-field, empty/huge, secret preservation, imported provenance, project>user winning-copy-only, frontmatter preservation, changed-on-disk, route cap/auth, XSS textContent, focus/palette/unsaved-guard pins), scoped + full ra offline + anubis exact numbers, desktop starter + narrow starter + advanced screenshots (temp HOME seeded user skill, leak-asserted).

  **DONE 2026-12-15 (loop iteration):** starter card/viewer **Edit this skill** + advanced registry **Edit…** + Ctrl+K "Edit a skill" (`openSkillEdit`/`closeSkillEdit` in `ra/src/server/web.ts`, ink/stone/brass editor reusing viewer/import craft; heading focus on open, Close returns to opener or the refreshed card's Edit button, unsaved edits arm the leave-guard + explicit discard press) over name-only `POST /api/skills/edit/load` (16 KiB) + `POST /api/skills/edit` (64 KiB) (`loadBoardSkillEdit`/`saveBoardSkillEdit` in `ra/src/server/board-skills-edit.ts`): winning RA-owned user/project copy only, bundled locked with make-your-own-copy guidance (form prefilled), compat/symlink refused by name, name immutable v1 PROVISIONAL, description/when/instructions validated like creation (240/240/8,000; existing over-cap body locks honestly), unknown frontmatter preserved verbatim, atomic temp-then-rename save bound to load-time sha256 (changed-on-disk 409, busy 409), broken RA-owned copy repairable. Secrets: starter locks secret-bearing skills (exact fields withheld, plain Advanced/CLI guidance) and a crafted starter save refuses byte-identical — redacted placeholder can never overwrite a real secret; advanced preserves/removes existing secret-looking text, introducing a new one refuses both modes. Imported edits annotate `.ra-import.json` editedAt/editedBy/editCount without refreshing recorded hashes, so changed-since-import stays honest (user-modified, never pristine; viewer shows edited date). Editing counts nothing. Docs SKILLS.md/WEB_UI.md updated. *Proof:* `ra/tests/board-skills-edit.test.ts` 15/0 (precedence winning-copy-only, bundled/compat/symlink refusal, starter secret lock + crafted-save byte-identical, advanced preserve/remove/introduce, imported provenance, changed-on-disk/busy, empty/huge/hostile frontmatter, frontmatter preservation, route/cap/token-auth/413, XSS textContent/focus/palette/guard pins) registered in `scripts/offline-tests.txt`; scoped skills batch **200/0** across 8 files; full ra offline list **3015 pass / 8 fail** across 203 files (load peaked ~7.7 on 1.5 CPU; 7 contention timeouts green on settled reruns — tools-ra76/p7-section17a/approvals/sessions-v2/board/headless-flags 10/0 — except pipeline-stability 2/1 still timing out under load, same known unrelated residual, no green claimed for it; effective 3022/1), anubis offline list **385 pass / 2 skip / 0 fail** across 40 files. Captures `docs/assets/ra-board-skill-edit-{starter,starter-narrow,advanced}-2026-12-15.png` (live daemon loopback, temp HOME seeded bakery-helper + secret-bearing leaky-helper; starter secret-lock leaks [] asserted in rig, narrow overflow 0, save round-trip typo fix live with license frontmatter preserved, focus-after-close verified on refreshed Edit button after fixing a save-refresh focus race, advanced exact path+sha, no console errors; crew eyeball provisional). Residual: rename stays remove+make (PROVISIONAL); director eyeball = craft gate.
- [x] TUI "read this skill" viewer (P9 TUI parity; captain priority — TUI parity above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Board (Read this skill) and CLI (`ra skills show`) can read a skill's exact instructions, but the TUI skills overlay only shows description/when and Enter injects blind — especially bad for imported, untrusted skills. Build: `v` in the skills overlay + `/skills show <name>` open a scrollable viewer (header /name [source], description, when, body wrapped; up/down/pgup/pgdn/wheel; esc returns to the list with selection kept; enter injects from the viewer). Body exact like Board advanced/CLI (TUI is a local advanced surface) capped at the 8,000-char injection cap with honest truncation + real total; terminal control/escape sequences in skill text are stripped before rendering (a hostile imported skill must not inject ANSI/OSC into the terminal); reading counts nothing, runs nothing. `/skills show` subcommand is PROVISIONAL (a skill literally named "show" stays injectable via overlay/palette). *Proof:* hostile viewer tests (ANSI/OSC/BEL/CR-overwrite sanitising, empty/huge body, narrow viewport, scroll clamping, unknown skill, loader refusals), scoped + full ra offline + anubis exact numbers, desktop + narrow captures.

  **DONE 2026-12-15 (loop iteration):** `v`/→ in the TUI skills overlay + `/skills show <name>` open a scrollable read-only viewer (`renderSkillViewOverlay` in `ra/src/tui/overlays.ts`, `loadSkillForTui`/`sanitizeTerminalText`/`skillViewDecision` in `ra/src/tui/native.ts`, modal wiring in `ra/src/tui/app.ts`): exact body like Board advanced/CLI capped at the 8,000-char injection cap with honest truncation + real total, header /name [source] + description + when pinned, ↑↓/pgup/pgdn/wheel scroll with line counter, enter injects, esc/q returns to the list with selection kept, clicks never fall through. Hostile text: CSI/OSC (incl. unterminated)/ESC sequences, C0/C1 controls, CR-overwrite and bidi overrides stripped before rendering; path fields never surface (loader returns no path); reading counts/runs nothing. `/skills show` PROVISIONAL as queued. Docs SKILLS.md TUI section. *Proof:* `ra/tests/tui-skill-view.test.ts` +21 (sanitiser hostile cases, loader cap/unknown/bad-name/missing-export, decision keys, render scroll-clamp/narrow/empty/truncation/indent/tiny-height, overlay advertises v, app wiring pins) registered in `scripts/offline-tests.txt`; scoped tui-skill-view+tui-p9 **55/0**; full ra offline **3046 pass / 12 fail** across 204 files under load ~8 (settled rerun of the 9 failed files **111/6**: WEBSEARCH keyless-network ×2 + pipeline-stability named residual + approvals/headless 60s-timeout contention — none in this slice, no green claimed for them); anubis **434 pass / 2 skip / 0 fail** across 42 files. Captures `docs/assets/ra-tui-skill-view{,-narrow}-2026-12-15.png` + `ra-tui-skills-list-2026-12-15.png` (scripted frames, real renderer + bundled promptup skill, labelled; crew eyeball provisional). Residual: TUI still cannot make/edit/remove/import skills (Board/CLI only); director eyeball = craft gate.
- [x] TUI "edit this skill" (P9 TUI parity; captain priority — TUI parity above secret-grammar tail): queued 2026-12-15 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane). Residual named by the TUI read-this-skill slice: TUI can read but not edit (Board Edit this skill + CLI only). Shape: `e` in the skills browser + `e` in the read viewer + `/skills edit <name>` open the winning RA-owned copy in `$EDITOR` (existing suspend/resume editor path) as a labelled doc (description / when-to-use / `---` / instructions, name fixed), saved through the SAME core as Board (`loadBoardSkillEdit`/`saveBoardSkillEdit`, advanced mode — TUI is a local advanced surface): bundled/compat refuse by name, hash-bound save (changed-on-disk refuses, nothing overwritten), unknown frontmatter preserved, new secret values refuse and are never echoed, imported edits annotated user-modified, busy turn refuses. Cancel/unchanged/malformed doc changes nothing and says so. Editing runs nothing, counts as no use. *Proof:* hostile tests (bundled lock, cancel, unchanged, missing separator, huge doc, secret-shaped new value not echoed + file untouched, hash race, busy, unknown/bad name, editor failure), scoped + full ra offline + anubis exact numbers, terminal captures desktop+narrow (scripted frames, real renderer). **DONE 2026-12-15 (loop iteration):** `e` in skills browser + viewer + `/skills edit <name>` (`editSkillForTui`/`serializeSkillEditDoc`/`parseSkillEditDoc` in `ra/src/tui/native.ts`, wiring in `app.ts`, width-aware footers in `overlays.ts`) open the winning RA-owned copy in `$EDITOR` as a labelled doc (Description/When to use/`---`/instructions, name fixed), saved through the Board core advanced mode (`loadBoardSkillEdit`/`saveBoardSkillEdit`, new `editedBy` opt so imported edits annotate `"tui"` not `"board"`): bundled/compat/symlink refuse before editor opens, hash-bound save, unknown frontmatter preserved, new secret refuses un-echoed, busy turn refuses, cancel/unchanged/malformed/huge doc changes nothing. +20 tests (`ra/tests/tui-skill-edit.test.ts`, registered; hostile: bundled lock, cancel/throw, unchanged, missing separator, unlabelled line, huge doc, secret not echoed + byte-identical, hash race, busy, unknown/bad name, imported editedBy, missing core); scoped edit+view+p9+board-edit **90/0**, +tui+skills-native **121/0**; full ra offline in 4 chunks **3,071 pass / 7 fail** across 205 files under load 3–16 + a VM reboot that killed the first full run at ~1,372/3 (chunk logs in goal hidden_files; fails: cli-help json, bench surface, p7 tribunal ×2 shapes, non-tty/exit-codes spawned CLI, headless budget 60s timeout — settled rerun of 4 failed files 51/3 under load ~5, none in this slice, no green claimed for them; baseline recorded 3,046/12); anubis **394 pass / 5 skip / 0 fail** across 42 files. Captures `docs/assets/ra-tui-skills-list-edit-2026-12-15.png`, `ra-tui-skill-view-edit-narrow-2026-12-15.png`, `ra-tui-skill-edit-doc-2026-12-15.png` (scripted frames, real renderer + real serializer; crew eyeball provisional). Residual: TUI still cannot make/remove/import skills (Board/CLI only); director eyeball = craft gate.
- [x] Board per-rule shadow history (P9 640; residual named in P9 639 — live-tree counts only, audit JSONL history not aggregated): advanced Board aggregates `~/.ra/hooks-audit.jsonl` per rule (would-block / would-modify / blocked counts + last seen) so the trust-ramp promote decision uses history across sessions, not just this page's tree. Bounded tail read (PROVISIONAL 1 MiB, partial first line dropped, mtime+size cache), malformed/hostile lines skipped and counted, reasons/session ids never rendered, rule names escaped + capped, top rules shown with honest totals; section absent when no shadow history. Starter unchanged (counts-only practice card; names stay advanced). *Proof:* hostile pins (empty/missing/huge tail/malformed/hostile names+reasons/caps/cache), render pins (absent-when-none, exact counts, no reason leak), scoped + full ra/tests + anubis exact numbers, desktop advanced + narrow screenshots with seeded audit (temp HOME). Queued 2026-12-16 (loop iteration; PromptUp A/B above stays blocked on a director-approved live lane).
  **DONE 2026-12-16 (loop iteration):** `ra/src/hooks/audit-history.ts` (bounded 1 MiB tail read PROVISIONAL, partial first line dropped, mtime+size cache, malformed lines skipped+counted, reasons/session ids never in summary, rule names capped 80, top 25 rules honest total) + advanced-only "Shadow rules — history" section in `web.ts` (absent when no shadow history; starter unchanged counts-only; narrow stacked cards, data-labels). *Proof:* +12 tests `ra/tests/board-hook-history.test.ts` (registered; empty/missing/huge-tail/malformed/hostile/caps/cache/render/no-leak/narrow CSS); scoped hook files **49/0**; full ra offline **3,402 pass / 4 fail** across 225 files — 3 contention timeouts (daemon/stress-w2/sessions-v2) reran settled **35/0**, 1 real (own mkdtemp cleanup, fixed, tmp-leak 17/0 with new file) — no other fails; anubis **394 pass / 5 skip / 0 fail** across 42 files; captures `docs/assets/ra-hooks-shadow-history-{advanced,narrow}-2026-12-16.png` (seeded audit temp HOME: 8 shadow verdicts, exact per-rule counts, narrow overflow 0px, stacked cards; crew eyeball provisional). Residual: history is page-load snapshot (not SSE-live; reload refreshes); imported plugin hooks still have no shadow policy; director eyeball = craft gate.

## P10 — Competitive readiness / harness-regression P0 (director order 2026-12-16 12:04 -03)

Source: other-AI notes from GitHub PR #8 (branch
`muse/ra-competitive-readiness-2026-12-15`, NOT merged — no merge
without director word), copied verbatim into `docs/muse/` on
2026-12-16 (6 files, blob SHAs verified against the API):
`HARNESS-REGRESSION-P0.md`, `RA-COMPETITIVE-READINESS.md`,
`RA-BENCHMARK-PROTOCOL.md`, `RA-SECURITY-AND-UX.md`,
`RA-DAILY-DRIVER-UX-V2.md`, `RA-PONYTAIL-ENGINEERING.md`.
This queue is the TOP queue and supersedes P9 slice choice.
Narrow-table/cosmetic slices rank BELOW P10 items 1–2 until both
close. No paid model runs without director budget; recorded/mocked
lanes only, labelled honestly; benchmark numbers never called live
without provenance (real provider, nonzero calls/tokens, run id).
PROVISIONAL: the source docs say "separate branch / no direct push
to main" — superseded by the director's 2026-12-16 order (copy docs
into main authorized) and standing mirror-push law; PR #8 itself
stays unmerged.

- [x] **P10.1 — P0 generic-default selector.** Default to the
  generic harness for any profile/task-family combination without
  current valid live evidence of benefit (evidence: profile beats
  generic control in a valid live paired run — valid baseline,
  nonzero calls/tokens, independent verifier; stale, recorded-only,
  provider-dead, or zero-token evidence does not count). Preserve an
  explicit experimental override (user/operator can force a profile,
  visibly labelled experimental). Log the selection reason and the
  profile fingerprint on every selection. Proven profiles are NOT
  blanket-replaced (Qwen4 TB is the named candidate — note its
  historical gate passed against a zero-token invalid baseline, so
  its evidence must be re-validated, not assumed; MiniMax TB / Qwen
  Pro positive candidates likewise preserved pending valid re-gate).
  Freeze existing profiles; audit actual selection code + git
  history before changing. Tests: unknown profile, stale evidence,
  invalid/zero-token evidence, override paths, fingerprint/reason
  logging, proven-profile preservation.
  *Landed 2026-12-16:* `ra/src/harness/selector.ts` wired into
  `resolveRunHarness` (the one selection point); evidence = paired
  profile-vs-generic bench summaries, valid only when live, both legs
  medianTokens > 0, cleanPassAt1 judgeable, delta pass@1 > 0, dated
  within 90d (PROVISIONAL freshness), fingerprint match when
  recorded (legacy summaries unfingerprinted, named in reason;
  P10.3 closes). Explicit override: opts + `RA_HARNESS_EXPERIMENTAL=1`,
  labelled EXPERIMENTAL; forced-by-id (bench) is the explicit
  override. Reason + candidate fingerprint (sha256 of behaviour
  fields) in `ResolvedHarness.selection`, `profileSummary`, doctor,
  `ra harness resolve`, `/api/harness`, Board stamp (candidateId).
  Role-fit ordering scores the candidate (capability), not the
  selected harness; probe/capability/bench-default key on candidate.
  Live survey at land: 114/119 profiles generic-default, 5 kept on
  evidence (kimi-k3.1-pro, nemotron-3-ultra, minimax-m3.1-flash,
  glm-5.3, qwen4-35b-a3b — 47.2% vs generic 38.9% pass@1,
  bench-2026-12-11T16-58-00, legacy unfingerprinted; docs/muse
  clean-count/provider-error confounds not yet checked — P10.2).
  *Proof:* +30 tests `ra/tests/harness-selector.test.ts` (hostile
  evidence matrix incl. zero-token baseline); full ra offline
  **3,820 pass / 2 skip / 0 fail** across 266 files (first run
  3,801/19: 17 legitimate pin updates + 2 contention timeouts,
  rerun settled); anubis **394 pass / 5 skip / 0 fail** across 42
  files; Board captures
  `docs/assets/ra-p10-selector-board-{desktop,narrow}-2026-12-16.png`
  (overflow 0, zero console, crew eyeball provisional).
  Residuals: local/inferred candidates also generic-default
  (mid-cloud settings; runtime context clamp mitigates budget, tool
  format risk named for director); provider-error asymmetry and
  clean-rate denominators unchecked until P10.2; evidence cache is
  per-process.
- [x] **P10.2 — Gate fix: invalid baseline can never promote.**
  An invalid, zero-token, zero-call, provider-dead, or non-live
  baseline/comparator can never earn `tuned`/promotion, even if the
  new score increases; provider-degraded cells cannot promote.
  Reject incomplete rows, mismatched suite/fingerprint, impossible
  usage (mark unknown, retain outcome); only an independent verifier
  can pass; raw rows are the source of truth. Regression tests for:
  the old zero-token gate PASS, unmatched fixtures, fake pass,
  omitted timeout, impossible token usage, missing verifier, hidden
  routing changes (profile silently selecting a different model or
  hidden retry budget).
  *Landed 2026-12-16 (a5964f4 + 9048ff8):* audit found promotion
  computed in four places; all now consume one judge
  (`ra/src/bench/validity.ts` judgeLeg/judgeRow): regression gate
  (iterate.ts — the old zero-token PASS path, no leg validity at
  all), tuned transition (status.ts — 5/6 provider-error leg tuned),
  selector evidence (P10.1 residual closed: provider-degraded share
  >25% PROVISIONAL cap + full clean-rate denominator required both
  arms; legacy cleanTasks derived from raw JSONL rows, summary-vs-
  rows pass@1 mismatch voids evidence), delta report (INVALID
  flagged, never rework-counted), capability registry (invalid legs
  never feed bestPassAt1). Gate also refuses hidden model swap +
  unmatched task set; summaries record profile fingerprints + retry
  budgets (fingerprint binds selector evidence to exact config);
  rows stamp verifierStatus/timeoutMs/usageUnknown; scoreRows fake
  passes never count, impossible usage (>10M tokens/row PROVISIONAL)
  marked unknown + excluded from medians, outcome retained;
  runVerify: headline pass with zero/failing checks is not a pass,
  missing verifier + omitted timeout named, never pass.
  *Negative control:* pre-fix replay — zero-token baseline gate
  PASSed 0%→50%, provider-degraded transition tuned, hidden model
  swap PASSed; all refused post-fix.
  *Proof:* +30 tests `ra/tests/bench-validity.test.ts` (all named
  regressions); scoped 121/0; full ra offline 3,460 pass / 5 fail
  across 227 files under multi-crew load — all 5 contention/TLS
  flakes outside touched areas, each passes solo (webfetch TLS,
  session/repomap/board/sessions-v2 timeouts; earlier run 3,462/3
  with 2 gate-fixture pins since fixed + same webfetch flake);
  anubis 385 pass / 2 skip / 0 fail across 40 files. Live survey:
  4 profiles kept on evidence (kimi-k3.1-pro, nemotron-3-ultra,
  glm-5.3, qwen4-35b-a3b); minimax-m3.1-flash evidence now invalid
  (66.7% infra, clean 5/8 tasks) → generic default, was 5 kept.
  No visible UI surface changed (CLI/Board reason text only), no
  captures. Residuals: pre-P10.2 tuned records in eval-status.json
  not re-audited/revoked (selector already generic-defaults them
  without valid evidence; revocation is a director call); legacy
  rows without verifierStatus still score as before (new rows
  always stamped); degraded-share + plausible-token caps
  PROVISIONAL. Next: P10.3.
- [x] **P10.3 — Resolved-config instrumentation + stage timings.**
  Instrument the fully resolved generic/profile configs at the same
  served model (system-prompt tokens, context allocation, tools +
  edit dialect, reasoning effort, sampling, review/retry policy,
  token/output limits, time budget, routing, completion criteria),
  secrets and endpoints redacted. Record stage timings (queue, TTFT,
  generation, tool, verification, retry), raw usage provenance, and
  the final independent test result. Identify differences from
  traces, not assumptions.
  *Landed 2026-12-16 (1b8c969 + eb3b084 + 468a4af + acf275a):*
  core `ra/src/harness/resolved-config.ts` — redacted ResolvedConfig
  snapshot built from the same wiring functions the runner enforces
  (effortFor/providerEffortParams/effectiveWindowTokens/retry bounds;
  unknown limits stay null, endpoint class only, planted
  secret/endpoint strings scrubbed from every free-text field),
  field-level diff + behaviour-only view (one-variable ablation
  shows exactly one behaviour change), measured-only StageTimer
  (absent stage ≠ 0; broken clocks/hostile spans refused), usage
  provenance + final-test records. Consumers: CLI `ra harness
  config <model> [--profile id]` + `config-diff` (generic vs
  candidate at the same served model; live check qwen4-35b-a3b:
  28 fields / 21 behaviour differ); bench meta+summary stamp
  `resolvedConfigs` per leg + `stageTimingMedians`, rows stamp
  `stageTimings`/`usageProvenance`/`finalTest`; agent seam
  (caller-owned StageTimer like repairTotals) measures generation,
  TTFT (first streamed token), tool, retry backoff waits
  (withRetry onWait), independent verification — snapshot on
  TaskResult. Recorded lane measures replay work only (simulated
  latency never stamped, no generation stage — no model ran);
  live-lane provenance labelled mixed-ledger, never upgraded.
  Resume refuses profile fingerprint drift. Trace fact recorded:
  live bench system prompt is agent-built (role+memory+hint), so
  snapshots measure the profile-derived tool-hint section and label
  it — full-prompt size is not claimed.
  *Proof:* +25 tests `ra/tests/harness-resolved-config.test.ts`
  (redaction matrix, hostile/huge/empty, fingerprint stability,
  diff antisymmetry + one-variable, bench stamping, CLI);
  scoped bench/selector/help 116/0 + 53/0; full ra offline
  **3,467 pass / 2 fail** across 225 files under multi-crew load —
  1 was the new suite's offline-tests.txt registration (fixed
  acf275a, solo green), 1 sessions-v2 timeout outside touched
  areas (solo green 12/0 with registration suite); anubis
  **394 pass / 5 skip / 0 fail** across 42 files. CLI-only surface
  change, no captures owed.
  Residuals: Board/daemon profileSummary not stamped with resolved
  config; tribunal + compaction model time not staged; chat/run
  timeouts + max-output-tokens null in bench/CLI snapshots (bench
  does not set them — live-lane floors not stamped as budgets);
  hybrid bench rows unstamped; TTFT only when the stream delivers
  tokens. Next: P10.4.
- [x] **P10.4 — Minimal harness arm + one-variable ablation
  scaffolding.** Minimal arm: one system instruction, one model,
  read/search/edit/execute/test tools, bounded loop, deterministic
  verifier; no automatic MoA/critique/multi-agent recursion;
  permissions + offline/cloud budget policy respected, checkpoints
  and cancel propagation kept. Bare scaffold arm beside the generic
  control (same tools/budget) to isolate generic overhead. Ablation
  scaffolding varies exactly one variable at a time (prompt
  length/role, native tool calls vs text dialect, edit protocol,
  reasoning effort, context/output truncation, review loop,
  retry/backoff, delegation), everything else pinned. Recorded/
  mocked lanes only — no paid runs without director budget.
  *Landed 2026-12-16 (9f2d09d + 686d319):* arms ride the existing
  bench machinery as synthetic profiles (`ra/src/harness/arms.ts`,
  like generic): minimal = one instruction, tools exactly
  read/grep/edit/bash/test+done, 24-step bound, strict native tool
  calls, single attempt, selfReview none (no MoA/critique/
  delegation is structural — no task/mcp verb); bare = generic
  tools+budget numbers exactly, one instruction, no tool-hint
  block, so the generic-vs-bare resolved diff is identity + prompt
  fields only (generic overhead measured, not assumed). Arms forced
  by id only (`--profile bare|minimal`), never selected for a model,
  never tune (status guard). Bench: arm scaffolds + arm scaffold
  versions on rows, arm-aware resolved-config stamps, live-lane
  capability allowlist = scaffold tools (enforced, not just
  advertised), AbortSignal cancel propagation (between cells +
  inside lanes; checkpointed rows stand, summary partial+cancelled),
  budget gate + per-cell fsync checkpoints unchanged and tested on
  arm legs. Ablation planner (`ra/src/harness/ablation.ts`): all 8
  variable kinds, pinning proven from P10.3 behaviour diffs (every
  moved field inside the variable's declared set; single-field
  variables move exactly one), multi-variable/no-op/unknown/
  wrong-typed/arm-breaking changes refused by name, secret-looking
  prompt values never stamp. CLI `ra harness arms` + `ra harness
  ablate --arm <id> --variable <kind> --value <v>` (planning only).
  *Proof:* +24 tests `ra/tests/harness-arms.test.ts` (invariants +
  negative controls, scaffold constancy, deterministic verifier,
  every variable kind, hostile inputs, recorded generic/bare/
  minimal run, budget/cancel/checkpoint-resume on arm legs);
  scoped wiring/selector/validity/help 94/0; full ra offline
  **3,513 pass / 1 fail** across 229 files — the 1 is the known
  sessions-v2 contention timeout (6,118ms under multi-crew load,
  solo green 9/0; same flake as P10.2/P10.3); anubis **385 pass /
  2 skip / 0 fail** across 40 files (offline-list invocation).
  CLI/bench surface only, no captures owed.
  Residuals: live-lane system prompt is still agent-built
  (role+hint), so the single instruction is enforced in scaffold/
  recorded lane + stamps, not yet replacing the live role prompt
  (same honesty limit as P10.3); backoff timing is not a resolved
  field yet (retry count is); truncation ablates tool-output
  head/tail only (context budget/compaction knobs not yet variable
  kinds); no live arm/ablation run — recorded/mocked only until
  director budgets one. Next: P10.5 (craft checkpoint to director
  before large front-end dispatch).
- [ ] **P10.5 — Ponytail UX V2.** Workspace vs Board split (separate
  live Workspace from historical Board), native Band,
  conversation-first TUI, remove default hieroglyphs/splash/
  god-name wall. Source: `docs/muse/RA-DAILY-DRIVER-UX-V2.md` +
  `RA-PONYTAIL-ENGINEERING.md`. Craft checkpoint to the director
  before any large front-end dispatch; small slices proceed.
  De-slop standard stands (ink/stone/brass, no emoji icons,
  reduced-motion, narrow first-class); director eyeball is the
  craft gate.
  - [x] Small slice 2026-12-16: plain defaults (splash/hieroglyphs/
    god-names opt-in only). Splash OFF by default on every default
    surface (fullscreen TUI — kills the 1,600 ms startup wait —
    legacy TUI, pipeline runner); opt-in `RA_SPLASH=1`,
    `RA_NO_SPLASH` force-off preserved (wins over opt-in). One gate:
    `splashEnabled`/`egyptianStylingEnabled`/`roleDisplayName` in
    `anubis/src/ui.ts`. Hieroglyphs off default surfaces: TUI brand
    `◆` (was 𓂀), Board header plain "RA Board", favicon plain brass
    diamond (was Eye), anubis banner plain; all return under
    `RA_EGYPTIAN=1`. Default palette gold-on-black `pharaonic` →
    new ink/stone/brass `stone` (light terminals get new `papyrus`,
    previously a missing palette falling back to pharaonic);
    pharaonic stays selectable, saved/config themes honoured.
    God-names display-only: planner/builder/reviewer/adversarial
    reviewer/documenter/fixer/orchestrator/researcher/quick tasks
    in stage progress, task-complete, roles table; persisted keys
    (agent files, config, stage records) unchanged, god-name display
    under `RA_EGYPTIAN=1`. PROVISIONAL: env-var opt-in (no config
    surface yet); `ra splash`/`ra selfcheck` explicit commands keep
    their banner (plain by default). *Proof:*
    `ra/tests/plain-defaults.test.ts` +12 (gate matrix incl.
    force-off/hostile values, hieroglyph default/opt-in, palette
    default, functional names + keys unchanged, wiring pins)
    registered in `scripts/offline-tests.txt`; scoped plain+tui+
    board-p9+favicon **110/0**, anubis ui/tui/router/selfcheck
    **29/0**, tui-p9/explorer/drift **47/0**; full ra offline
    **3,524 pass / 2 fail** across 230 files (both 5 s+ contention
    timeouts — daemon sessions, sessions-v2 fork — settled rerun
    **16/0**, effective 3,526/0); anubis offline **385 pass /
    2 skip / 0 fail** across 40 files. Captures
    `docs/assets/ra-board-plain-header{,-narrow}-2026-12-16.png`
    (live daemon, temp HOME; h1 "RA Board", no hieroglyph in body,
    narrow overflow 0, no console errors; crew eyeball provisional).
    Residuals (slice 1, closed by slice 2 below): intelligence
    level names + catalog/tree/MoA role labels; no config-file
    opt-in (env only); director eyeball = craft gate.
  - [x] Small slice 2 2026-12-16: plain role/level labels on the
    remaining surfaces. Agent catalog (`ra agents`, /agents),
    subagent tree, MoA team + layered formats/progress/board
    cards, Board agent tree (SSR + client `displayRole`, role key
    unchanged in payload), palette/explorer agent entries, lane/
    timings lines, plugin stderr, command role headings: functional
    names by default, god-names under `RA_EGYPTIAN=1`. Intelligence
    levels display plain (PROVISIONAL wording: L0 tools only, L1
    small model, L2 standard, L3 strong, L4 frontier) in Board
    band + escalation line, `ra intelligence show`/hardware,
    observe ladder/active/escalations, routing reason strings,
    CLI help; config keys (scarab/anubis/horus/thoth/ra) and all
    persisted records unchanged. Input: plain aliases accepted
    (`agent:planner`, MoA `--roles builder`, `parseLevelName`
    plain/L0-L4) and old god-names keep working; an exact custom
    role always wins over the alias map. *Proof:* plain-defaults
    +11 tests (level map = config keys, parse matrix incl.
    hostile, band, catalog, tree, MoA team/layered, Board
    displayRole, palette/explorer, alias pins); scoped catalog/
    MoA/intelligence/explorer/board/help **201 pass** (2 pins
    updated to plain labels, rerun green); full offline battery
    (ra+anubis, 270 files) **3,916 pass / 7 fail / 2 skip** —
    5 fails were stale god-name pins (fixed, settled rerun
    **56/0**), 2 were 6.5-7.3 s contention timeouts (daemon/
    session, settled rerun **13/0**) — effective **3,923/0/2**.
    Captures `docs/assets/ra-board-plain-labels{,-narrow}-
    2026-12-16.png` (live daemon, temp HOME, seeded ptah/sekhmet
    nodes render builder/adversarial reviewer, no god-name in
    body, narrow overflow 0, no console errors; crew eyeball
    provisional). Residuals: model-facing text keeps keys by
    design (TASK catalog hint, MoA synthesis prompt headings,
    legion subagent prompt); machine lines keep keys
    (`RA RESULT stages=`, --json payloads, config-validation
    role list); historical journal reasons keep old wording;
    no config-file opt-in (env only); director eyeball = craft
    gate. Large front-end (Workspace/Board split,
    native Band, conversation-first TUI) NOT started — craft
    checkpoint owed: (1) Workspace vs Board: one page two modes
    (current) or separate routes/apps? (2) Band: always-on strip
    vs collapsible, and which 3-5 signals earn permanent space?
    (3) Conversation-first TUI: transcript-first with panels on
    demand, or keep header/status chrome? (4) Plain brand mark
    `◆`/diamond favicon acceptable, or commission a real mark?
    (5) Egyptian opt-in env-only fine, or a settings toggle?
  - [x] Small slice 3 2026-12-19: config-file opt-in (closes the
    env-only residual; answers (5) with a config toggle, settings UI
    still craft-gated). `ui.egyptian` / `ui.splash` strict booleans
    in ra.json honoured through the one central gate
    (`egyptianStylingEnabled`/`splashEnabled`/`roleDisplayName`/
    `levelDisplayName` in `anubis/src/ui.ts`; Board/TUI/CLI/runner
    all route there, chrome.ts duplicate env check unified onto the
    gate). Precedence PROVISIONAL: explicit env > config > plain
    default; `RA_NO_SPLASH` force-off wins over everything; empty
    env value = unset; unset config = plain/no-splash byte-identical.
    Hostile config fails plain, never crashes/enables: wrong types
    dropped (`uiOptInsFromConfigData`), loader never throws,
    missing/corrupt/>1 MB config ignored, cwd-tier (project-supplied)
    opt-ins ignored per trust law, mtime-cached; synthetic-env
    callers stay hermetic unless they pass config. `ra config
    validate` + published schema know `ui.*`. *Proof:*
    `ra/tests/ui-config-optin.test.ts` +20 registered offline
    (precedence matrix, force-off, hostile values, loader tiers,
    wiring pins; negative control fails pre-fix); scoped with
    plain-defaults **44/0**; full ra offline list temp-HOME chunked
    **4,674 pass / 6 fail** — 2 known pack-inventory temp-HOME env
    fails, 2 contention timeouts + tmp-leak pin (new test cleanup,
    fixed) + brand-inventory drift (regen) all settled-rerun green
    (chunk2 1,062/1→fixed, chunk3 930/1→fixed, solo 37/0) —
    effective **4,678 pass / 2 known-env fail**; anubis **405 pass /
    2 skip / 0 fail** across 41 files. Captures
    `docs/assets/ra-board-egyptian-config-optin{,-narrow}-
    2026-12-19.png` (live daemon, temp HOME, `RA_CONFIG` with
    `ui.egyptian:true` only — hieroglyph eye in Board h1, narrow
    overflow 0, no console errors; crew eyeball provisional).
    Residuals: no settings-UI toggle yet (config file + env only);
    director eyeball = craft gate; large front-end still NOT
    started, craft checkpoint (1)-(4) above still owed.
  - [x] Small slice 4 2026-12-19: settings-UI toggle (closes
    slice 3's residual). Board "How FeverBug looks" Display section
    (both modes, plain words, aria-pressed toggles, live status,
    forced-colors + narrow first-class) over `GET|POST
    /api/ui-settings` (`ra/src/server/board-ui-settings.ts`): only
    `ui.egyptian`/`ui.splash` strict booleans writable, client never
    names a path/key, other config keys preserved, candidate
    schema-validated before atomic write, 16 KiB body cap. Trust
    law: cwd-tier project config refused by name (gates ignore it —
    writing there would silently do nothing), missing config
    refused (setup owns creation), corrupt/oversized/non-object
    refused, file byte-identical on every refusal. Honesty: read
    model reports config vs effective vs deciding layer, so an env
    override (RA_EGYPTIAN/RA_SPLASH/RA_NO_SPLASH) is named in the UI
    instead of the toggle claiming an effect it cannot have; no
    auto-reload (composer text safe), reload hint stated.
    *Proof:* `ra/tests/board-ui-settings.test.ts` +17 registered
    offline (read/write/hostile matrix, cwd/missing/corrupt,
    validate-before-write, env layer, route+cap pins, rendered
    section both modes; negative control guards neutered 3 fail,
    restored); neighbours ui-config-optin/plain-defaults/
    board-options 73/0, board-feverbug+brand-inventory (regen)+
    config-edit settled green; full battery completed next
    iteration 2026-12-19 (fresh full ra offline list, temp-HOME,
    4 chunks 80/80/80/78 files: **1,366/0 + 1,237/2 + 1,111/1 +
    984/2 = 4,698 pass / 5 fail**; anubis **405 pass / 2 skip /
    0 fail**, 41 files). Fails settled honestly: 2 pack-inventory
    temp-HOME env fails (solo real-HOME 7/0), 1 WEBSEARCH keyless
    timeout under contention (solo temp-HOME 4/0), 1 brand-
    inventory drift (regen), and 1 REAL slice-4 regression —
    display-settings client local `state` shadowed the live-state
    drift guard (`state.writable`); renamed local to `settings`,
    guard untouched, board-live-state solo green after. Effective
    **4,701 pass / 2 known-env fail**. Captures `docs/assets/feverbug-display-settings-
    2026-12-19-{desktop,after,narrow}.png` (live daemon, temp HOME
    + RA_CONFIG fixture: splash On from config, Egyptian click
    flips aria-pressed + writes config, narrow overflow 0, no
    console errors; crew eyeball provisional). Residuals: director
    eyeball = craft gate; large front-end craft checkpoint (1)-(4)
    still owed.
- [ ] **P10.6 — Benchmark protocol adapter, security scan,
  installer/endpoint acceptance.** (a) Benchmark protocol adapter
  per `docs/muse/RA-BENCHMARK-PROTOCOL.md`, dry-run/mock first
  (pin fixture hash, tool version, model/provider revision,
  permissions, budget, deadline, task set; randomized paired arm
  order; all-started + paired-clean reporting, failure taxonomy).
  **(a) CORE DONE 2026-12-16 (loop iteration, `e3002e6`):**
  `ra/src/bench/protocol.ts` — frozen manifest (fixture-tree +
  prompt sha256 pins via `pinTask`, agent version, model
  requested/served + provider revision, permission policy, budget
  hard stop, deadline, task set, platform, seed; canonical-JSON
  manifest hash; pin-drift verifier; hostile/huge refusals by name;
  live lane NOT constructible), seeded randomized paired order
  (mulberry32, seed in manifest, (task,trial) blocks contiguous,
  arm+block order shuffled, exactly reproducible), adapter contract
  `preflight/run/cancel/normalizeResult` with scripted mock adapter
  only (no provider calls), executor with budget hard stop
  (remaining cells `budget-exceeded`, never skipped) + deadline
  reclassification (late verdict = timeout, pass revoked), JSONL
  row schema per protocol doc (redacted, unknown cost null never
  zero), report with all-started primary + paired-clean secondary +
  transparent exclusions + per-task paired deltas + failure
  taxonomy (bench classes + setup/auth/budget-exceeded/cancelled/
  permission-denied/not-run) + promotion REFUSED (validity.ts leg
  verdict; mock/dry-run numbers never live) + scaffold inference
  refused across unmatched models. CLI `ra bench protocol
  plan|dry-run [--suite tb|pro] [--arms generic,bare,minimal]
  [--model] [--seed] [--runs] [--budget] [--json]`; `--live`
  refused by name. PROVISIONAL caps: 500 tasks / 16 arms / 10
  repeats / 20k cells; CLI seed default 1, repeats default 3.
  *Proof:* `ra/tests/bench-protocol.test.ts` **24/0** (registered
  in `scripts/offline-tests.txt`; manifest hostile matrix, pin
  drift, paired-order reproducibility/contiguity, budget/deadline/
  fake-pass/missing-verifier/cancel/throw-scrub, taxonomy,
  unmatched-model refusal); scoped neighbours 107/2 (both
  cli-help sessions timeouts, pre-existing on clean tree, proven);
  full offline list in 2 chunks **3,946 pass / 6 fail / 2 skip**
  across 272 file-runs — all 6 fails session-listing timeouts
  (10–23 s) proven solo green (daemon/sessions-v2/web-ui/session/
  board-transcript), contention on 1.5 CPU, none in this slice;
  anubis **385 pass / 2 skip / 0 fail** across 40 files. No UI
  surface changed, no captures. *Residuals (queued, in order):*
  live adapters (external-cli A / ra-cloud B / ra-local C /
  ra-hybrid D) behind director budget + disposable-workspace
  runner + parent-timeout process-tree kill; ≥30 held-out task set
  + hidden-test verifier wiring; then (b) and (c) below.
  **(a) REPORT/PERSISTENCE RESIDUAL DONE 2026-12-16 (`7e4a9c0`):**
  Wilson 95% CIs on all-started/judgeable/paired-clean arm pass
  rates (`wilsonInterval` in `ra/src/bench/stats.ts`, single source
  beside the paired bootstrap; n=0 or NaN/negative successes =
  null rate, never fake 0%); per-task time-to-green (first passing
  trial wall time + cumulative incl. retries, null when never green
  or elapsed unmeasured, never 0) with medians + never-green list;
  `intervention_count` row field (null = not recorded, mock default;
  NaN/negative/fractional/huge/non-number nulled by name in
  `intervention_invalid_reason`, cap 10,000/cell PROVISIONAL) +
  report totals (arm total only when every row recorded);
  JSONL persistence — pure `serializeProtocolRowsJsonl` (re-scrubs
  free text, re-validates interventions, refuses live/non-mock
  rows, hash pins intact) + `writeProtocolRowsJsonl` (refuses
  overwrite unless force, fsync, sha256 of bytes) wired as
  `ra bench protocol dry-run --out FILE [--force]` (plan/--live
  refused; help registry updated, completions generated from it).
  *Proof:* bench-protocol+bench-stats **62/0** (12 new: Wilson known
  values/hostile, CI denominators, time-to-green/never-green/
  unmeasured, intervention complete/partial/hostile matrix, JSONL
  redaction/live-refusal/overwrite/force/hash, CLI wiring);
  neighbours 88/1 (sessions --json 5 s timeout, 11.4 s wall solo at
  0.7 s CPU — accumulated session scan, untouched); full ra offline
  **4,068 pass / 5 fail / 2 skip** across 278 files — all 5 fails
  5 s contention timeouts (session×2, sessions-v2 fork, REPOMAP,
  board narrow-render) solo-rerun green (4 files **50/0**),
  effective 4,073/0/2; anubis **394 pass / 5 skip / 0 fail** across
  42 files. CLI dry-run --out verified live on tb suite (12 rows,
  overwrite refused exit 1, --force ok, plan/--live exit 2).
  No UI changed, no captures. Mock/recorded only; promotion and
  --live stay refused.
  (b) **DONE 2026-12-16 (loop iteration, `e7183b7`+`3f695b3`):**
  `ra/src/security/secret-scan.ts` + CLI `ra security scan-history
  [--cwd DIR] [--json] [--max-blob-bytes N]` (exit 1 suspected /
  0 clean / 2 usage; help + completions registered). Scans every
  reachable git blob deduped by OID (paths + introducing commits
  from one `log --raw --no-abbrev` pass, contents via
  `cat-file --batch`) for provider keys (sk-/sk-proj-/sk-ant-),
  GitHub (ghp_/github_pat_), AWS AKIA/ASIA, Slack xox[baprs]-,
  Google AIza, NVIDIA nvapi-, bearer tokens, private keys
  (header+base64 body; bare header classified), generic quoted/env
  assignments (entropy-gated), URL credentials, JWTs. REDACTION
  LAW: findings carry only class, paths, commits, lines, length
  bucket, truncated sha256 fingerprint — values never printed,
  substring-proof in tests. Fixture/placeholder matches classified
  with reasons, never hidden (strong markers downgrade any class;
  weak test/mock markers never downgrade provider-shaped keys, so
  test-mode keys stay suspected; allowlist by fingerprint/path with
  reason). Binary/oversized blobs skipped + counted; malformed git
  output counted, never guessed; empty/non-repo named.
  *Repo verdict (this repo's git history only — keys exposed in
  chat historically are a separate director rotation matter, not
  evidence about the repo):* at `3f695b3`, 704 commits, 3,304 blobs
  scanned, 341 binary skipped, 0 oversized, 0 malformed —
  **66 findings, 0 suspected-real, 66 fixture/placeholder**
  (generic-assignment 35, provider-key 17, github-token 5,
  url-credentials 4, bearer-token 3, aws-access-key 1,
  private-key 1), exit 0. No rotation/history-rewrite action
  arises from the repo scan.
  *Proof:* `ra/tests/security-secret-scan.test.ts` **14/0**
  (registered in `scripts/offline-tests.txt`; all classes,
  redaction substring proof, classification, allowlist, temp-repo
  history incl. removed secret, binary/oversized, empty/non-repo,
  malformed git, CLI exit codes; planted values synthesised, never
  literal); neighbours cli-help/help-drift/offline-drift/exit-codes
  39/1 (sessions timeout, solo green); full ra offline single run
  **3,573 pass / 3 fail** across 232 files — all 3 fails proven
  solo green (daemon sessions + cli-help sessions timeouts under
  box contention; runtime webfetch TLS under systemd service env
  lacking egress proxy, green in shell), none in this slice;
  anubis **385 pass / 0 fail / 2 skip** across 40 files. No UI
  surface changed, no captures.
  *Residuals:* scanner cannot prove clean — split/obfuscated/
  encoded secrets, secrets inside binary/oversized blobs (counted
  above: 341 binary), non-git copies, host-side (GitHub) state,
  commit messages/tags (blobs only), and placeholder-classified
  values are classified, not verified fake (director can audit by
  path+line; test-mode provider keys deliberately stay suspected).
  (c) **CORE DONE 2026-12-16 (loop iteration, `b23599c`):**
  installer/endpoint acceptance, mock matrix first.
  `anubis/src/endpoint-errors.ts` — pure classifier, 17 named
  classes (not-configured, dns, tls, unreachable, auth-401,
  forbidden-403, not-found-404, rate-limited-429 with retry-after
  parsing, server-5xx with 503 named, timeout, malformed-json,
  malformed-sse, mid-stream-disconnect, context-overflow,
  quota-exhausted, cancelled, unknown), each with advisory
  retryable + plain static message + suggested action (no
  keys/hosts/URLs ever interpolated); provider detail scrubbed
  (key shapes, bearer, credential assignments, URLs, IPv4/host:port/
  localhost/bare domains, control chars) and capped at 240 chars.
  Wired into the real funnel: `providerErrorFromStatus` (all
  ollama/anthropic/probe HTTP errors now carry `endpointClass` and
  a scrubbed body; legacy `context status: detail` shape kept),
  `wrapTransportError` (dns/tls/stream-disconnect; TLS now typed
  non-retryable instead of raw passthrough), stream malformed/
  truncated throws, auth/timeout/empty constructors, and
  `ra provider probe` (ProbeError.endpointClass, host-free failure
  message, health record errorKind). Coarse ProviderError kind +
  retry/fallback behaviour UNCHANGED — class is surfacing only, no
  silent provider/model fallback (quota class advisory-retryable
  false even though rate-limit kind may fail over; 402 keeps its
  existing bad-request kind). Installer: `install-ra.sh` update
  path now REFUSES to `reset --hard` a dirty tree or a clone with
  local commits ahead of the fetched ref unless
  `RA_INSTALL_FORCE=1` (was silent destruction of local work), and
  shell-rc PATH line writes the real `RA_INSTALL_DIR` (was
  hardcoded ~/.local/bin). *Proof:*
  `ra/tests/endpoint-errors.test.ts` **13/0** (registered in
  `scripts/offline-tests.txt`; every class in the matrix, hostile
  huge/key/host bodies leak-checked, kind+retry pins, probe fake-
  fetch classes, installer static pins — scripts read, never
  executed); full ra offline **3,587 pass / 2 fail** across 233
  files (both known 5 s contention timeouts — daemon sessions,
  sessions-v2 fork — settled rerun **16/0**, effective 3,589/0);
  anubis offline **385 pass / 2 skip / 0 fail** across 40 files.
  No UI surface changed, no captures. *Residuals (queued):*
  bun bootstrap
  `curl|bash` pinning/verification (exactly one pipe-to-shell,
  pinned by test so no new ones appear silently), release/commit
  pinning + artifact checksum for the one-liner, doctor endpoint-
  health surfacing of endpointClass, live endpoint smoke only
  when authorized.
  **(c) DYNAMIC INSTALLER MATRIX DONE 2026-12-16 (loop iteration,
  `bc944fd`):** `ra/tests/installer-dynamic.test.ts` **16/0**
  (registered in `scripts/offline-tests.txt`) EXECUTES the real
  `install-ra.sh` — delegating to the real `./install` copied into
  the fixture tree — only in a disposable temp HOME against a local
  `file://` fake remote (curl stubbed to fail loudly, bun/git
  already on PATH so no bootstrap, real HOME/rc/~/.local never
  touched): clean install custom + default bin (clone, links, .env,
  rc line = real `RA_INSTALL_DIR`, no hardcoded ~/.local/bin),
  idempotency (HEAD unchanged, rc line once, incl. bin already on
  PATH), clean update fast-forward, dirty-tree refusal, local-
  commits-ahead refusal, `RA_INSTALL_FORCE=1` override for both
  (exact value only; untracked files survive force — pinned, not
  widened), spaces in root/bin, non-git non-empty + regular-file
  install dir, missing remote, relative install paths, unknown
  `RA_REPO_REF`, `RA_REPO_URL` vs clone-origin mismatch, existing
  empty dir, seeded .bashrc+.zshrc. Matrix-first proof: **5 pass /
  11 fail** pre-fix. Defects fixed in `install-ra.sh`: empty HOME
  (no rc files) got NO rc PATH line yet claimed done — now creates
  the current shell's rc; rc line now always persisted (was skipped
  when bin already on PATH); bogus `~/.bun` rc line when bun lives
  elsewhere (now only when that bin dir exists, custom
  `BUN_INSTALL` honoured); rc grep fixed-string; unnamed raw git
  fatals now named `install-ra:` refusals (non-git/file install
  dir, clone failure, bad ref, relative paths, origin mismatch,
  `./install` / `--version` failure, HOME unset). *Proof:* scoped
  installer-dynamic+endpoint-errors+offline-list-drift **32/0**;
  full ra offline list in 2 chunks **3,699 pass / 5 fail** across
  239 file-runs — all 5 fails 5 s session/board contention timeouts
  (daemon, cli-help sessions, board-transcript, session,
  sessions-v2) solo-rerun green (**101/0** across those 5 files),
  effective **3,704/0**; anubis **385 pass / 2 skip / 0 fail**
  across 40 files. No UI changed, no screenshots. Mock/recorded
  only, no paid/live runs. *Residuals still queued:* bun bootstrap
  `curl|bash` pinning/verification, release/commit pinning +
  artifact checksum, doctor endpoint-health surfacing (above).
  **(c) DOCTOR ENDPOINT-HEALTH DONE 2026-12-17 (loop iteration,
  `ccc8959`):** doctor now surfaces endpointClass. Inventory: doctor
  never read the provider-health store, cloud-big failure fix was
  raw `String(e)`, ping/small failures classless. Now:
  `DoctorCheck.endpointClass` (machine-readable in `--json`,
  `[class]` tag in summary text); recorded health as info-only
  `network.provider-health.<slug>` checks (recorded ≠ live — never
  fails doctor/exit code; age + STALE >24h named, future timestamp
  flagged unverified, absent store = named absence, cap 20 rows +
  named truncation; unknown/missing/hostile `errorKind` → `unknown`
  class, raw stored string never echoed; provider/model/detail
  scrubbed); live `network.ollama-small` / `models.small` /
  `models.cloud-big` failures carry class + plain static message +
  suggested action (typed endpointClass wins, else classifier;
  cloud raw-error fix removed). Classifier: Bun refusal text
  (`ECONNREFUSED: Unable to connect…`, as stringified by ping)
  now `unreachable`; `pickOllamaEndpoint` throw tagged
  endpointClass. Health store: >1MB tail-read (latest wins),
  wrong-typed `ok` records dropped. Capture:
  `docs/assets/ra-doctor-endpoint-health-2026-12-17.txt` (synthetic
  temp store, refused localhost, exit 4). *Proof:*
  `ra/tests/doctor-endpoint-health.test.ts` **12/0** (registered;
  all 17 classes round-trip, hostile kind/detail/provider, stale/
  future/absent/cap, corrupt+oversized store, spawned
  `doctor --json` temp store); scoped neighbours 59/0; full ra
  offline 2 chunks **3,908 pass / 5 fail** across 259 file-runs —
  2 fails mine, fixed + solo-proven (mkdtemp cleanup pin, brand
  inventory regen; pins+new file 29/0), 2 sessions `--json`
  spawn ENOBUFS (real-HOME session list >1MB maxBuffer — env
  state, manual run exit 0; residual queued below), 1 chunk-1
  5s timeout unidentified in tail-cut log (daemon files solo
  17/0); arithmetic 3,908+2+2+1 = 3,913 = slice-23 baseline
  3,901 + 12 new. Anubis **385 pass / 2 skip / 0 fail** 40 files.
  No web surface changed. *Residuals still queued:* bun bootstrap
  pinning, release pinning + checksum, live endpoint smoke when
  authorized; NEW: sessions `--json` output growth vs spawn
  maxBuffer (paginate/cap or raise test buffer — director call
  if output shape changes).
  **(c) SESSIONS PAGINATION DONE 2026-12-17 (loop iteration,
  `8c2498b`):** `ra sessions` + `ra session list` gain
  `--limit N` / `--offset N` (text + JSON). Inventory: both dumped
  every session; their per-session JSON fields differ (sessions:
  id/cwd/created/messages/model/status; session list:
  +updated/parentId/checkpoints, no status) and stay distinct,
  neither unified nor dropped; `listSessions` parses every file
  incl. transcript bodies, newest first by `updated ?? created`
  (ordering pinned, never re-sorted). Default UNCHANGED — no
  `--limit` lists all (`limit: null`), so no consumer breaks;
  JSON gains only additive `total`/`offset`/`limit`/`truncated`
  (truncated = rows remain after the window). Caps PROVISIONAL:
  limit 1..1000 (one page's JSON stays well under a 1 MB spawn
  buffer), offset 0..1,000,000; digits-only, duplicates/missing/
  fraction/sign/exponent/huge = named usage error exit 2 with
  truncated echo, never clamped. `--limit`/`--offset` with
  `--kill`/`--switch` or on non-list session verbs = exit 2
  BEFORE any side effect (pinned; kill path itself untouched);
  `session list <id>` positional now refused by name. Text list
  footer names window + total + exact next command when windowed;
  offset past end reads "(no sessions in this window)", never
  "(no sessions)". Help registry + global help updated.
  Capture: `docs/assets/ra-sessions-pagination-2026-12-17.txt`
  (synthetic temp store). *Proof:*
  `ra/tests/sessions-pagination.test.ts` **24/0** (registered;
  pure window/hostile, footer shapes, temp-HOME spawned CLI both
  commands, field preservation per surface, 250-session output-
  byte bound, hostile matrix, no-side-effect refusals; negative
  control pre-fix: `--limit` unknown-flag exit 2, no page fields);
  neighbours 66/1 → module-prose exact-keys pin updated
  deliberately for the additive fields, rerun 33/0 with new file;
  full ra offline 2 chunks temp-HOME **3,934 pass / 3 fail**
  across 260 file-runs — 2 pack-inventory temp-HOME env fails
  solo-proven real-HOME 7/0, 1 brand-inventory drift regen +
  12/0; effective **3,937/0** (= 3,913 prior + 24 new); anubis
  **385 pass / 2 skip / 0 fail** 40 files. No web surface
  changed, no screenshots. *Residuals:* pagination bounds OUTPUT
  only — listing still parses every session file (bodies incl.)
  before windowing, since ordering is in-file and no metadata
  sidecar/index exists (summary cache does not help a cold CLI:
  it parses all files + previews on first touch); a metadata
  index/sidecar is the honest next step if scan cost bites.
  Default stays unbounded by design — scripts that spawn
  `sessions --json` on a huge store should pass `--limit`.
  **(c) SESSION METADATA INDEX DONE 2026-12-17 (loop iteration,
  `8dd096f`):** `listSessionSummaries` backs onto a persistent
  index `.ra-session-index` inside the sessions dir (deliberately
  not `*.json`: additive file, older versions ignore it, no
  migration). Index is a cache, never source of truth — every
  listing readdir+stats the store and validates entries by
  mtime+size+ino (ino catches RA rename-saves/replacement; hash
  rejected PROVISIONAL, reading bodies defeats the purpose; bound
  = same class as the summary cache, same trust dir);
  missing/corrupt/truncated/huge (>32MiB PROVISIONAL)/wrong-version
  index falls back to full scan and self-heals; per-entry
  validation (basename-only `.json` keys, traversal refused,
  finite numbers, count/string caps — over-cap fields re-parse,
  never truncate output); deleted/renamed never ghost (unseen
  entries pruned); atomic tmp+rename write, last-writer-wins,
  unwritable store still lists; `RA_NO_SESSION_INDEX=1` kill
  switch; same-process save/delete mark entries dirty. CLI
  `sessions` + `session list` now read summaries (Board/daemon
  cold start benefits too); output byte-identical text+JSON,
  windowed+unbounded (pinned vs full-scan path; one freeze: a
  session with invalid `created` keeps its first-seen value
  instead of drifting per listing). Capture:
  `docs/assets/ra-sessions-index-2026-12-17.txt` (600×~100KB
  store: cold CLI `--limit 5 --json` 108 ms index-hit vs 183 ms
  full-scan median-of-5; in-process listing 5.3 vs 57.2 ms;
  out-of-window bodies not read, pinned by same-stat corrupt-body
  session listing from metadata). *Proof:*
  `ra/tests/session-index.test.ts` **16/0** (registered;
  equivalence rich store, hostile index matrix, traversal,
  duplicate ids, future mtime, empty/one, written-between,
  unwritable index, huge cwd/preview, concurrent cold listings,
  CLI byte-equivalence first/hit/no-index; negative control
  pre-fix: no index written, cold list parsed every body);
  scoped neighbours 52/0; full ra offline 2 chunks temp-HOME
  **3,948 pass / 5 fail** across 258 files — 2 pack-inventory
  temp-HOME env fails solo-proven real-HOME 7/0, 1 brand-inventory
  drift regen + drift/brand solo 15/0, 1 offline-list-drift 5 s
  contention timeout (in the 15/0), 1 webfetch solo 1/0;
  effective **3,953/0** (= 3,937 prior + 16 new); anubis
  **385 pass / 2 skip / 0 fail** 40 files. No UI surface changed,
  no screenshots. *Residuals:* first listing on a store pays one
  full scan; bun bootstrap pinning + release pinning/checksum still
  queued above, so P10.6 stays open.
  **TUI/ide/commands residual DONE 2026-12-17 (fallback slice,
  `375824e`):** every `listSessions` caller inventoried; list-only
  surfaces switched to index-backed `listSessionSummaries` —
  `/sessions` command (table byte-identical), TUI explorer tab +
  click-to-switch + palette session entries (pure builders
  `sessionExplorerRows`/`sessionPaletteEntries`, rows identical,
  newest-20 cap kept), IDE `ra/sessions`. One named shape change:
  IDE `ra/sessions` now returns metadata summaries
  (id/cwd/created/updated/modelOverride/parentId/messageCount/
  checkpointCount/preview) instead of full Session records with
  message bodies; full transcript stays on `ra/session`. Remaining
  full-scan caller: `latestSession()` only — `--continue` returns
  the transcript itself and duplicate ids make summary->file
  mapping inexact; `formatSessions` remains the full-record
  formatter/equivalence anchor, `RemoteClient.listSessions` was
  already summaries-backed. Capture:
  `docs/assets/ra-session-list-surfaces-2026-12-17.txt` (data-path
  only, rendering identical, no screenshots). *Proof:*
  `ra/tests/session-list-surfaces.test.ts` **7/0** (registered;
  rich-store equivalence vs full scan, same-stat corrupt-body
  session lists from metadata on all surfaces, hostile-index
  fallback, empty, 60-session cap/order, builder pins, source pin
  latestSession-only; negative control pre-fix: IDE dropped the
  corrupt-body session and returned bodies); scoped neighbours
  37/0 + 113/0; full ra offline 2 chunks temp-HOME **3,957 pass /
  3 fail** across 259 files — 2 pack-inventory temp-HOME env fails
  solo-proven real-HOME 7/0, 1 brand-inventory drift regen + solo
  12/0; effective **3,960/0** (= 3,953 prior + 7 new); anubis full
  dir **394 pass / 5 skip / 0 fail** 42 files. *Residuals:* bun
  bootstrap + release pinning/checksum still queued/blocked above,
  live installer smoke gated; P10.6 stays open.
  **(c) BUN BOOTSTRAP PINNING DONE 2026-12-18 (loop iteration,
  `b607631`+`b16ab60`):** gap was `curl -fsSL https://bun.sh/install
  | bash` — unpinned version, unverified remote script piped to a
  shell. Now install-ra.sh downloads the pinned Bun release zip
  (PROVISIONAL pin 1.4.5, director may bump; `RA_BUN_VERSION=x.y.z`
  override, hostile values refused by name) for the detected target
  (darwin/linux × arm64/x64, musl, AVX2-baseline fallback), verifies
  SHA256 before executing anything (operator `RA_BUN_SHA256` exact
  pin wins; otherwise the release `SHASUMS256.txt` line — same-origin
  integrity + version pinning, labelled as such, not a signature),
  extracts (unzip/python3/busybox), installs to `$BUN_INSTALL/bin`,
  and version-verifies the binary (wrong version = removed +
  refused). Mismatch/missing checksum line/missing archive entry/
  http-or-credentialed `RA_BUN_DOWNLOAD_BASE` (https/file only, for
  CI/mirrors) all refuse by name and install nothing; existing bun
  on PATH untouched. Doctor/`./install` hints no longer recommend
  pipe-to-shell; endpoint-errors static pin tightened to zero
  executable pipe-to-shell (the documented FeverBug one-liner header
  comment is the sole remaining pipe — release/commit pinning for it
  stays queued). Capture
  `docs/assets/feverbug-bun-bootstrap-2026-12-18.txt` (fixture
  file:// release, temp HOME, no bun on PATH: verified install +
  mismatch refusal). *Proof:* `ra/tests/installer-bun-bootstrap.test.ts`
  +11 registered offline (dynamic fixture matrix incl. hostile
  version/base/hash, wrong-version removal, existing-bun untouched,
  static pins); scoped bootstrap+dynamic 27/0, neighbours 45/0;
  negative control pre-fix 1 pass / 10 fail; full ra offline list
  2 chunks temp-HOME 5,060 pass / 2 skip / 4 fail — pack-inventory
  temp-HOME x2 (solo real-HOME 7/0) + brand drift + doctor-prose
  (both fixed in slice, solo 31/0) -> effective 5,064/0
  (= 5,053 prior + 11 new); anubis full 414 pass / 5 skip / 0 fail
  across 43 files. No UI changed, no screenshots. *Residuals:*
  FeverBug one-liner release/commit pinning + artifact checksum
  still queued; SHASUMS same-origin (signed .asc verification not
  built — operator exact pin is the strong route); live bootstrap
  against the real GitHub release unproven (fixture only, no
  network in loop); P10.6 stays open on those.
  **(c) ONE-LINER COMMIT PINNING DONE 2026-12-19 (loop iteration,
  `cb2dd60`):** `RA_REPO_COMMIT=<full 40-char hash>` pins the
  one-liner install to one exact commit — validated before any
  clone/fetch (abbreviated/hostile refused by name, empty = unset),
  pin wins over `RA_REPO_REF`, fetched and HEAD-verified BEFORE
  `./install` runs (mismatch/unknown commit refuse named, nothing
  installed), installed commit + tree `install-ra.sh` sha256
  printed for audit; explicit pin authorizes update move-back
  (dirty tree still refused without `RA_INSTALL_FORCE=1`); unset =
  moving main, unchanged. README documents the pinned form (fetch
  script at `<commit>`, read it, `RA_REPO_COMMIT` same commit).
  *Proof:* `ra/tests/installer-commit-pin.test.ts` +6 registered
  offline (fresh pin to older commit, update move-back, unknown
  commit, hostile matrix, pin-vs-ref, README/header pins;
  negative control pre-fix 0/6); scoped installer trio 33/0 after
  ahead-check fix; full ra offline temp-HOME 4 chunks **4,680
  pass / 6 fail** — pack-inventory temp-HOME x2 + brand drift +
  README allowlist (all fixed/regen, solo green) + WEBSEARCH x2
  5 s network timeouts persisting solo, pre-existing/untouched;
  anubis **405 pass / 2 skip / 0 fail** 41 files. No UI changed,
  no captures. *Residuals:* signed `.asc` verification, live
  bootstrap vs real GitHub release, release-tag pinning (no tags
  published — director publish call); P10.6 stays open on those.
  **(c) SIGNED SHASUMS VERIFICATION DONE 2026-12-19 (loop
  iteration, `bf2eac8`):** `RA_BUN_GPG_KEYRING=/path/to/keyring.gpg`
  makes the bun bootstrap fetch `SHASUMS256.txt.asc` and verify it
  against that operator-supplied keyring (gpgv preferred, else gpg
  with isolated homedir + trust-model always — the keyring itself is
  the trust anchor) before the checksum line is trusted; tampered
  SHASUMS, missing .asc, foreign-key signature, missing/empty
  keyring, and keyring-without-gnupg all refuse by name and install
  nothing — verification is never silently skipped. No signing key
  is embedded (an unverified embedded key would be theatre, and no
  verified Bun fingerprint is on record), so
  `RA_BUN_REQUIRE_SIGNATURE=1` without a keyring refuses naming the
  missing piece; hostile values refused, `0`/empty = unset. Exact
  `RA_BUN_SHA256` pin + keyring = two anchors that must agree
  (disagreement refuses by name); unset = previous checksum flow
  byte-identical. `docs/INSTALL.md` documents both knobs. Capture
  `docs/assets/feverbug-bun-signature-2026-12-19.txt` (file://
  fixture release + fixture gpg key, temp HOME: verified install,
  then tampered-SHASUMS refusal exit 1, nothing installed).
  *Proof:* `ra/tests/installer-bun-bootstrap.test.ts` +7 (18/0;
  real keygen/detach-sign fixture, skipIf no gnupg; negative
  control pre-fix installer 11 pass / 7 fail); neighbours
  installer-dynamic+commit-pin 22/0; full ra offline temp-HOME
  4 chunks **5,160 pass / 2 skip / 4 fail** across 359 files —
  pack-inventory temp-HOME x2 (solo real-HOME 7/0),
  sessions-pagination 5 s contention timeout (solo 36/0 with
  brand), brand-inventory drift (regen) -> effective
  **5,164/0/2skip**; anubis **414 pass / 5 skip / 0 fail** 43
  files. No UI changed, no screenshots. *Residuals:* live
  bootstrap + signed verification vs the real GitHub release
  unproven (fixture only, no network in loop; whether upstream
  publishes SHASUMS256.txt.asc for the pinned release is unverified
  — operator keyring route works wherever a signed file exists);
  embedding a verified upstream fingerprint is a director/operator
  call once one is sourced; release-tag pinning still director
  publish call; P10.6 stays open on those.

## P11 — HF Harness Leaderboard adoption (director order 2026-12-16 15:48 -03)

Source: harness-hub Harness Leaderboard (HF space; brief
`hidden_files/HARNESS_LEADERBOARD_BRIEF_2026-12-16.md` in the goal
workspace). Their method: same model+weights, same effort enforced
by a metering proxy, 3 attempts/task, 95% CIs, every trajectory
public; Terminal-Bench 2.1 + DeepSWE v1.1 via Harbor; infra
failures retried then excluded+reported; cheating (answer access)
= fail. **External evidence below is THEIR results, not RA
results** (macro resolve rate): all-models top pack mini-swe
0.525 / opencode 0.524 / copilot 0.523 with heavily overlapping
CIs (top harness differences small vs noise); Qwen4-35B-A3B high —
claude-code harness 0.619 ($0.053, pass-all-3 0.447), openhands
0.615, pi 0.536 at $0.019 (cheapest), 13.8pt spread same model;
GLM-5.3-Flash harness×model interaction is real (codex weak on
GLM, strong elsewhere — validates RA matrix + generic-default
caution); weak models amplify harness spread, strong models
compress it; minimal mini-swe-agent top/tied-top (validates P10.4
minimal arm); token hunger ≠ score. Queue, in order:

- [x] **P11.1 — Adopt their statistics in the bench protocol**
  (extends P10.6a `ra/src/bench/protocol.ts`): paired bootstrap
  tie brackets (CI covering 0 = shared rank, never a fake winner),
  pass-all-3 / pass-any-3 reliability, rerun-flip rate, infra
  failures excluded AND reported separately (never silently
  dropped, never counted as model failures), cheating = fail rule
  + trajectory scan hook (answer-access detection over recorded
  trajectories), cost/time measured OUTSIDE the harness
  (proxy-side token accounting, external wall clock — harness
  self-reports are labelled as such), per-call effort enforcement
  (metering seam refuses/records effort drift). Mock/recorded
  lanes first; no live runs without director budget.
  *Done 2026-12-16 (`969b22a` + registration): new pure
  `ra/src/bench/stats.ts` (seeded paired bootstrap — same seed+rows
  = identical CI, <2 paired tasks = insufficient, never a fake tie;
  shared-rank brackets vs bracket leader, non-transitivity caveat
  recorded; pass-all/any-k with partial tasks unable to prove
  pass-all-k; rerun-flip task+pairwise; infra excluded from
  denominators AND reported by class/share; cheating = fail via
  configurable marker scanner behind a `CheatingScanner` hook,
  infra untouched; accounting split external-proxy/wall-clock/
  provider vs harness-self-report, mixed cost totals refused;
  per-call effort check vs arm pin, drift/unrecorded =
  `effort-drift` infra cell) wired into protocol rows/report/CLI
  format (new failure classes `cheating` + `effort-drift`, taxonomy
  15). 26 new tests (known tie vs separation, seed reproducibility,
  infra exclusion, flip math, scan hits/misses, drift refusal,
  hostile empty/single/all-infra/NaN). Proof: scoped
  bench-stats+protocol+validity **80/0**; full ra/tests **3,615/0**
  across 234 files effective (run under MMORPG-battery contention:
  3,612/3 with timeouts, settled re-run 3,614/1 — the 1 was the new
  file missing from `scripts/offline-tests.txt`, registered and
  scoped-verified 29/0); anubis **394 pass / 5 skip / 0 fail**
  across 42 files. CLI dry-run report captured: all-infra arms read
  judgeable n/a, infra 100% reported, bootstrap insufficient — no
  fake tie. No web UI changed, no captures. *Residuals (queued):*
  live metering-proxy enforcement + external accounting producers
  (seams only until a live adapter exists, director budget);
  trajectory recording in real adapters (scan consumes recorded
  events; nothing records them yet); atif-scan-grade scanner +
  human-read workflow behind the hook; bootstrap over recorded
  historical legs once rows carry trajectories/effort.
- [x] **P11.2 — Community-manifest readiness (submission gated).**
  RA headless run contract matching their manifest shape: task
  file in, ATIF trajectory export out (from RA sessions), env
  placeholders (base_url/model/effort/context/output), `key_env`,
  version command, sha256-pinned release artifact. Readiness only
  — actual board submission is public and needs the director's
  word; do not submit.
  *Done 2026-12-16 (`04f281c`): new pure `ra/src/bench/manifest.ts`
  + `ra bench manifest [show|validate|dry-run|atif]` CLI +
  `docs/HEADLESS_CONTRACT.md`. Manifest gen/validate: env
  placeholders exact, `key_env` is a NAME never a value, effort_map
  low|medium|high → low|standard|high, run/version commands,
  sha256 computed over a named `--artifact`'s real bytes or
  null+UNPINNED PROVISIONAL (no published release artifact exists;
  hash never fabricated), version from `RA_VERSION`. Headless task
  file: JSON {task_id?, instruction, timeout_ms?} or plain text,
  256 KiB/64 KiB caps, empty/huge/malformed refuse by name, secrets
  scrubbed before echo. ATIF export (`ATIF-v1.0-ra-subset`) from
  recorded sessions: hashed session_id (raw id = cwd path, withheld),
  redacted messages, tool_calls/observation/metrics + token/cost
  totals null (sessions persist messages only; cost measured
  outside the harness — never invented, never zero). Dry-run
  refuses live by name (exit 2). 14 new tests (hostile manifest /
  task / trajectory, redaction, pin honesty). Proof: scoped
  manifest+cli-help **38/0**; full ra/tests **3,627/2** under
  fleet contention (both 5 s timeouts, solo re-run **20/0** →
  effective **3,629/0** across 235 files); anubis **394 pass /
  5 skip / 0 fail** across 42 files. CLI captured: manifest show +
  dry-run + `--live` refusal. No web UI changed, no captures.
  *Residuals (queued):* actual board submission gated on director
  word (public); live headless runner gated on director budget;
  published release artifact + real sha256 pin at submission;
  `wire_api` vocabulary + ATIF subset unvalidated against board
  schema/atif-scan offline; session tool-call/observation recording
  so trajectories carry more than messages.*
  *Tool-call/observation recording DONE 2026-12-18 (loop
  iteration):* assistant turns persist executed tool calls
  (`SessionToolCall` tool/status/files/observation on the message;
  `sanitizeToolCalls` validates hostile shapes, redacts secrets and
  caps PROVISIONAL 64 calls / 2000-char observation / 32 files at
  record time, normalize + redo stack included; fork/rewind/redo
  deep-copy). Agent loop emits the tool note as an INTERNAL
  `AgentRunEvent.observation`; the runner collects every run's
  calls (step.edit files merged) into `RunResult.toolCalls` and
  strips observation from the public NDJSON stream (v1 schema
  unchanged); Board runs stamp them on the recorded assistant
  turn. ATIF export carries scrubbed `tool_calls` + joined
  `observation` where recorded, null where none (old/chat-only
  sessions, never invented); validator names secret-bearing
  observation/files and malformed tool_calls; markdown export
  lists calls redacted. Proof: `ra/tests/session-tool-calls.test.ts`
  +7 registered offline (sanitize/hostile/caps, normalize, export,
  ATIF carry + validator, Board record); negative control ATIF
  carry neutered 1 fail, restored; scoped manifest+new 21/0,
  neighbours board-run/run-events/session/sessions-v2/foreign
  51/0 settled (1 contention timeout first run); full ra offline
  2 chunks temp-HOME 4940 pass / 2 skip / 3 fail — pack-inventory
  temp-HOME x2 + brand-inventory drift, both solo-proven/regen
  outside slice -> effective 4943/0; anubis 410 pass / 5 skip /
  0 fail across 43 files. No Board/TUI surface changed, no
  screenshots. Residuals: CLI/TUI chat turns record no tool calls
  yet (Board pipeline runs do); board submission, live runner,
  *CLI/TUI chat recording DONE 2026-12-18 (loop iteration):*
  shared `collectToolCallEvent` in `ra/src/run-events.ts` (runner
  refactored onto it, NDJSON v1 unchanged); `ra run` stamps
  `result.toolCalls` on its session turn; TUI app (agent:/plan/
  orchestrator) + legacy turns collect via `onEvent` and stamp
  via `reply(text, toolCalls)`; assistant lane emits `step.tool`
  (DONE excluded) and direct read/ls shortcuts record as executed
  tools; remote client + daemon `POST /session` + IDE `ra/message`
  pass `toolCalls` through `appendMessage` sanitizing (hostile
  dropped, secrets redacted). Proof: +7
  `ra/tests/chat-tool-calls.test.ts` (collector merge/orphan,
  fake-provider assistant READ, plain-answer records nothing,
  read/ls shortcuts, IDE hostile/redaction, wiring pins);
  negative control agent.ts reverted 2 fail; scoped neighbours
  26/0; full ra offline 2 chunks temp-HOME 4944 pass / 2 skip /
  6 fail — pack-inventory temp-HOME x2 + REPOMAP/WEBSEARCH x3
  contention timeouts + brand drift, all solo-proven/regen ->
  effective 4950/0; anubis 410 pass / 5 skip / 0 fail, 43 files.
  No visible surface changed, no screenshots. Residuals: slash-
  command-internal tools and Board workflow runs record none yet;
  board submission / live runner / atif-scan stay gated; P10.6
  bun-bootstrap still needs director/parent call (installer not
  processed).
  atif-scan validation stay gated as above. NOTE: this iteration
  first picked P10.6 bun-bootstrap pinning; the installer file
  read was flagged by a security check and not processed —
  that residual needs a director/parent call before a crew
  touches it.
  *Board workflow recording DONE 2026-12-18 (loop iteration):*
  executed tool calls now flow Legion -> step output -> Board
  session turn. Tool workers record their own call (cache hit =
  none, hook denial = error call); live workflow lane collects the
  agent loop's calls via `onEvent`/`collectToolCallEvent` (error-
  carried calls salvage in the lead, like usage); `StepOutput`
  stamps them sanitized (redacted/capped — `sanitizeToolCalls`
  moved to `ra/src/run-events.ts` as single source, session.ts
  re-exports), parallel parents aggregate children;
  `BoardWorkflowResult.toolCalls` aggregates steps (re-sanitized,
  executor output never trusted raw) and stamps the recorded
  assistant turn, so ATIF export carries workflow trajectories.
  Honest absences pinned: recorded-lane agent steps, gates and
  cache hits record none. Proof: +6
  `ra/tests/workflow-tool-calls.test.ts` registered offline
  (tool/cache, lane pass-through + error salvage, step/parallel/
  gate shapes, secret observation redacted pre-persist, Board
  record + empty case); negative control lead stamp neutered
  3 fail, restored 6/0; neighbours 113/0 (1 contention timeout
  first run, settled); full ra offline temp-HOME 4 chunks 5,021
  pass / 2 skip / 4 fail across 353 files — pack-inventory
  temp-HOME x2 + brand-inventory drift (regen) + 1 source pin
  updated to the new record call, solo rerun 43/0 -> effective
  5,025/0/2skip; anubis 411 pass / 5 skip / 0 fail, 43 files.
  No visible surface changed, no screenshots. Residuals: slash-
  command-internal tools and MoA-step calls record none yet;
  board submission / live runner / atif-scan stay gated; P10.6
  bun-bootstrap still needs director/parent call.
  *Slash + MoA recording DONE 2026-12-18 (loop iteration):* both
  sub-paths closed. MoA: layered proposers/critics collect via
  `onEvent`/`collectToolCallEvent` on the live runner (injected
  seam may return `TaskResult.toolCalls`; recorded handlers return
  none), `ProposalResult.toolCalls` sanitized at stamp, failed
  cards salvage error-carried calls; classic role team same;
  workflow MoA step stamps the sanitized aggregate (partial-error
  results too), so Board session turns/ATIF carry MoA trajectories.
  Synthesis is plain chat — executes no tools, records none. Slash:
  `CommandContext.reply(text, toolCalls?)`; role commands
  (/plan incl. plan-run prefix + blocked gate, /code, /review,
  /critique, /docs), skill + custom commands (pre-exec !`cmd` bash
  recorded), /quick /pipeline /again stamp `runFullDevTask`
  toolCalls, /moa /team aggregate card calls, /swarm stamps
  sanitized calls on the persisted manifest + reply, /ls and
  /todos-done record their direct tool; TUI error turns salvage
  error-carried calls (`toolCallsFromError`/`attachToolCalls` in
  run-events.ts). Honest absences pinned: /help and other
  display-only commands, recorded MoA lane, plain cards record
  none; TUI `!cmd` shell output already rides its user message
  (no assistant turn to stamp). Proof: +10
  `ra/tests/slash-moa-tool-calls.test.ts` registered offline
  (MoA card sanitize/secret/hostile, failed-card salvage, recorded
  workflow MoA absence, fake-provider /review READ, /ls+/help,
  custom pre-exec secret redacted pre-persist, swarm manifest,
  error-salvage shapes, wiring pins); negative control card stamp
  + slash collector neutered 2 fail, restored 10/0; neighbours
  123/0; full ra offline temp-HOME 4 chunks 5,032 pass / 2 skip /
  3 fail across 354 files — pack-inventory temp-HOME x2 +
  brand-inventory drift (regen), solo-proven 19/0 -> effective
  5,035/0/2skip; anubis 411 pass / 5 skip / 0 fail, 43 files.
  No visible surface changed, no screenshots. Residuals: board
  submission / live runner / atif-scan stay gated; P10.6
  bun-bootstrap still needs director/parent call. Tool-call
  recording programme complete across Board, CLI/TUI chat,
  workflow, MoA and slash surfaces.
- [ ] **P11.3 — Harness Lens audit.** Read top-pack entries
  (mini-swe, opencode, claude-code, pi, grok-build) prompts /
  tools / compaction vs RA generic; queue each delta as a P10.4
  one-variable ablation candidate. Never copy wholesale; language
  and measurements only.
  *Partial 2026-12-16 (`69cc069`, `docs/HARNESS_LENS_AUDIT.md`):*
  Lens Space is JS-only offline (text fetch returns name only) —
  per-entry detail NOT read, nothing fabricated. Verified
  fragments banked with sources (pi minimal/four tools via Lens
  quote; mini-swe bash-only/no compaction, claude-code/opencode
  typed+long-prompt+auto-compaction + preamble sizes via arXiv
  study, directional only; grok-build prompt/tools/compaction
  unverified). Deltas queued as ablation candidates; two missing
  kinds landed (`compaction` threshold, `tool-set` preset).
  *Residual kinds landed 2026-12-16 (`12fa85f`):* bash-only
  tool-set preset (`bash`+`done`, mini-swe delta; moves exactly
  `tools.verbs`), `compaction-policy` kinds
  (`auto-threshold|none|prune`; none moves kind+trigger+
  disabledFeatures declared group, prune moves kind only),
  `reasoning-in-history` variable (`keep|strip`, moves exactly
  `settings.reasoningInHistory`), `max-steps` variable (integer
  1..256, moves exactly `limits.maxSteps`; uncapped deliberately
  not represented). Hostile/unknown/no-op values refused by name;
  CLI `ra harness ablate` plans all four (exit 2 on refusals).
  Scaffolding/record only — recorded/mocked lane, no live run.
  *Proof:* +18 tests `ra/tests/harness-ablation-kinds.test.ts`
  (registered; harness-arms kind census updated); scoped
  kinds+arms+settings+resolved **78/0**; full ra offline
  **4,059 pass / 2 skip / 2 fail** across 278 files under fleet
  contention (both 5 s daemon/sessions-v2 timeouts, solo re-run
  **16/0** → effective **4,061/0**, 2 skip); anubis **394 pass /
  5 skip / 0 fail** across 42 files. No UI changed, no captures.
  *Compaction-policy live enforcement landed 2026-12-17 (loop
  iteration):* `runTaskAgent` opt-in `compactionPolicy`
  (`auto-threshold|none|prune`, validated by name — hostile values
  refused before any model call, never coerced; unset =
  auto-threshold default, behaviour + run record unchanged).
  `none` skips both compaction sites (adaptive profile-threshold +
  legacy fixed-threshold); the critical-pressure checkpoint and
  low-context wrap-up still fire, so no silent overflow. `prune`
  prunes old (>1000-char, PROVISIONAL bound) middle tool-result
  bodies to honest markers at the same triggers — head anchor,
  verbatim tail, user/assistant turns and small tool results kept
  byte-for-byte, trailing Continue/Watchdog preserved, NO summary
  fallback (prune-only arm; resolved-config/ablation wording
  updated from prune-then-compact/scaffolding-only, changed-fields
  unchanged). Policy rides continuations, escalation, and subagent
  spawns; run record stamps `compactionPolicy`/`prunes` only when
  opted in. +12 tests `ra/tests/compaction-policy.test.ts`
  (registered; pure resolver/prune incl. empty/huge/idempotent +
  scripted fake-provider loop: legacy default/none/prune, adaptive
  prune, adaptive none checkpoint, hostile refusal with zero model
  calls); negative control 5 loop tests fail on pre-fix agent code.
  Scoped neighbours **72/0**; full ra offline list in 2 chunks
  (temp HOME) **3,977 pass / 2 fail** — both pack-inventory
  temp-HOME env fails, solo real-HOME re-run **7/0** → effective
  **3,979/0**; anubis full **394 pass / 5 skip / 0 fail** across
  42 files.
  Bench seam: live lane passes run options — a future ablation
  runner (director-budget-gated) adds `Scaffold.compactionPolicy`
  and spreads it; planner stays record-only. No UI changed, no
  captures.
  *Reasoning-in-history live enforcement landed 2026-12-17 (loop
  iteration, `43babd0`):* measured entry paths first — inline
  `<think>`/`<thinking>`/`<reasoning>` tags (and Harmony analysis)
  in the completion enter history verbatim (repair strips only for
  tool parsing); Anthropic thinking is separate in `content` but
  re-enters via the client's stored raw thinking blocks;
  OpenAI-compat `reasoning_content` / Ollama `message.thinking`
  are never parsed and never enter (nothing fabricated).
  `runTaskAgent` opt-in `reasoningInHistory` (`keep|strip`,
  validated by name — hostile refused before any model call;
  unset = current behaviour + run record unchanged, `keep` =
  explicit current). `strip` removes inline reasoning from the
  history copy (seeded + each turn; live completion/tool execution
  untouched, reasoning-only turn becomes an honest marker) and
  Anthropic blocks are neither re-emitted nor stored
  (`stripReasoningHistory` chat option). Policy rides
  continuations, escalation, subagent spawns; run record stamps
  `reasoningInHistory`/`reasoningStripped` only when opted in.
  Ablation/resolved-config wording updated from scaffolding-only,
  changed-fields still exactly `settings.reasoningInHistory`.
  +16 tests `ra/tests/reasoning-in-history.test.ts` (registered;
  pure resolver/strip incl. empty/huge/unclosed/harmony + scripted
  fake-provider loop unset/keep/strip/seeded/hostile-zero-calls +
  Anthropic fake-server seam keep vs strip); negative control 5
  loop tests fail on pre-fix agent+client code. Scoped neighbours
  **75 pass / 1 brand-drift** + arms/resolved **49/0**; full ra
  offline list in 2 chunks (temp HOME) **3,992 pass / 3 fail** —
  2 pack-inventory temp-HOME env fails (solo real-HOME **7/0**) +
  1 brand-inventory drift (regen in proof commit) → effective
  **3,995/0**; anubis full **394 pass / 5 skip / 0 fail** across
  42 files. Bench seam: planner stays record-only — a future
  ablation runner (director-budget-gated) passes
  `reasoningInHistory` through run options like compactionPolicy;
  no live ablation runner. No UI changed, no captures.
  *Tool-set preset live enforcement landed 2026-12-17 (loop
  iteration, `84cef8e`):* measured the restriction seam first — no
  native tool definitions are sent to the provider (messages only,
  text-dialect hint); the capabilities set from
  `resolveCapabilities` (frontmatter whitelist ∩ `--allowedTools`,
  role/config denies, parent capabilities, read-only exclusions)
  drives hint, MCP gating, and `execToolBlock` assertTool refusal.
  `runTaskAgent` opt-in `toolSet` (`generic|minimal|bash-only`,
  validated by name — hostile refused before any model call; unset
  = current behaviour + run record unchanged) intersects the
  preset (verb lists single-sourced from `harness/arms.ts` via
  `ra/src/tool-set.ts`) into the whitelist before capabilities
  resolve, so it only ever narrows: a bash-only run is offered only
  BASH/DONE (edit-format hint line suppressed for preset runs) and
  typed READ/EDIT calls are refused, not executed; `generic` is
  the bench set and narrows a normal run (no task/mcp/web).
  Preset rides continuations, escalation, subagent spawns; run
  record stamps `toolSet` only when opted in. Ablation variant
  carries `ArmRunConfig.toolSet`, changed-fields still exactly
  `tools.verbs`; planner stays record-only. +13 tests
  `ra/tests/tool-set-preset.test.ts` (registered; pure
  resolver/intersection incl. hostile/huge/never-widens + scripted
  fake-provider loop unset/bash-only/minimal/generic/
  allowedTools-intersection/hostile-zero-calls); negative control
  6 tests fail on pre-fix src. Scoped neighbours **142/0**; full
  ra offline list in 2 chunks (temp HOME) **4,394 pass / 2 skip /
  4 fail** — 2 pack-inventory temp-HOME env fails + 1 sessions
  pagination 5 s timeout under contention (solo real-HOME re-run
  of both files **31/0**) + 1 brand-inventory drift (regen in
  proof commit) → effective **4,398/0**, 2 skip; anubis full
  **394 pass / 5 skip / 0 fail** across 42 files. Bench seam:
  planner stays record-only — a future ablation runner
  (director-budget-gated) passes `toolSet` through run options
  like compactionPolicy; no live ablation runner. No UI changed,
  no captures.
  *Residual closed 2026-12-17 (bench Scaffold policy wiring,
  `87138d0`):* `Scaffold` carries opt-in
  `compactionPolicy`/`reasoningInHistory`/`toolSet`, validated by
  the existing resolvers (`resolveScaffoldPolicies`: hostile
  values, non-objects and unknown keys refused by name before any
  model call, never coerced); unset = version/prompt/tools/options
  and records byte-identical, opted-in version gains a
  deterministic `+compaction=…+reasoning=…+toolset=…` suffix so
  policy rows never pass as plain rows. `buildScaffold(task,
  profile, policies?)`, `BenchRunOptions.scaffoldPolicies`
  (validated before resume checks/controls/lane), live lane
  spreads exactly the set policies into `runTaskAgent` options
  (re-validated at lane entry, so a hand-built hostile scaffold
  dies with zero model calls), recorded lane validates + stamps
  only (no model ran). Meta/row/summary stamp `scaffoldPolicies`
  only when opted in; resume under different policies refuses by
  name; resolved-config stamp carries compaction kind +
  reasoning-in-history + toolSet-narrowed verbs (preset ∩
  scaffold tools). Ablation bridge
  `scaffoldPoliciesFromArmRunConfig` — a one-variable variant
  yields a Scaffold carrying exactly its one policy; planner
  stays record-only, no live ablation runner, no new CLI.
  +12 tests `ra/tests/bench-scaffold-policies.test.ts`
  (registered; unset-unchanged, each policy → run options,
  hostile/huge/empty refused with zero lane/model calls,
  ablation one-variable, meta/row/summary opt-in-only, resume
  mismatch); negative control: new file fails on pre-fix src
  (exports absent). Scoped neighbours 204 pass / 2 contention
  fails (bench Board 5 s timeout + tool-set fake-provider),
  both solo green (32/0, 13/0) → effective **206/0**; full ra
  offline 2 chunks temp-HOME **2,456/2 + 1,561/1** — 2
  pack-inventory temp-HOME env fails (solo real-HOME **7/0**) +
  1 brand-inventory drift (regen in proof commit, solo **12/0**)
  → effective **4,020/0**; anubis full **394 pass / 5 skip /
  0 fail** across 42 files. No UI changed, no captures.
  *Residuals:* full per-entry Lens read (live browser or export)
  — P11.3 stays partial until then; grok-build unverified; live
  enforcement of uncapped bound not implemented; no live
  ablation runner without director budget (bench seam now wired
  for it).
  *Max-steps bench seam closed 2026-12-18 (loop iteration,
  `e1c17a6`):* gap verified — the max-steps ablation variant moved
  `limits.maxSteps` in resolved-config, but the bench seam dropped
  it: `scaffoldPoliciesFromArmRunConfig` carried only the three
  policies and `buildScaffold` always stamped `BENCH_MAX_STEPS`
  (24), so a variant run through the seam would silently execute
  24 steps under its variant label. Now `ScaffoldPolicies.maxSteps`
  (integer 1..256, same bound as the planner; hostile refused by
  name, never clamped): unset = pinned bound, version/records
  byte-identical; set = `scaffold.maxSteps` carries it into the
  live lane, version gains `+maxsteps=N`, meta/row/summary stamp
  it, resolved-config stamps the opted bound, resume mismatch
  refuses via the existing suffix check. Bridge includes the bound
  only when non-default (base arm = no policy); both lanes validate
  a hand-built scaffold's bound before any model call. Explicit
  pinned bound = plain behaviour, suffix still marks the opt-in.
  Uncapped stays unrepresented by design. Proof:
  `ra/tests/bench-scaffold-policies.test.ts` 14/0 (+2 tests:
  resolver hostile matrix, scaffold bound/arm/explicit-default,
  lane hostile bounds, bridge variant + hostile, runBench stamps
  + resolved limit); negative control pre-fix src 6 pass / 8 fail;
  scoped neighbours 90/0 + 110/0; full ra offline temp-HOME
  4 chunks 4,948 pass / 2 skip / 4 fail — pack-inventory
  temp-HOME x2 + sessions-pagination 5 s contention timeout +
  brand-inventory drift, all solo-proven outside slice (real-HOME
  31/0, brand regen + 12/0) -> effective 4,952/0, 2 skip; anubis
  full 410 pass / 5 skip / 0 fail across 43 files. No UI changed,
  no captures. Residuals unchanged: per-entry Lens read,
  grok-build unverified, no live ablation runner without director
  budget.
  *Prompt bench seam closed 2026-12-18 (loop iteration,
  `7cf3a96`):* same mislabel class — the prompt ablation variant
  set `ArmRunConfig.systemInstruction`, but the bench seam
  dropped it (`scaffoldPoliciesFromArmRunConfig` carried no
  instruction, `buildScaffold` always used the arm default head,
  live lane never passed `scaffold.system` to `runTaskAgent`),
  so a variant would silently run the default instruction under
  its variant label. Now `ScaffoldPolicies.systemInstruction`
  end-to-end: new leaf resolver `ra/src/system-instruction.ts`
  (non-empty, <=8000 chars — planner `MAX_PROMPT_CHARS`
  re-exports its cap, one source; hostile refused by name with
  type/length only, raw text never echoed, valid text verbatim);
  `runTaskAgent` opt-in replaces ONLY the role-prompt head
  (access-mode/language/project-memory/files/tool-hint pinned),
  rides continuations/escalation/subagent spawns, run record
  stamps hash+chars only (`ContextStats.systemInstruction`);
  scaffold system = instruction+hint (generic/profile) or whole
  instruction (bare/minimal), version gains `+prompt=<sha256-16>`
  after `+maxsteps=` (hash only, deterministic); bridge carries
  the instruction only when it differs from the arm default
  (profile custom head carries; base arms = no policy; hostile
  hand-built refuses at bridge); both lanes re-validate before
  any model call/replay, live lane spreads it into run options;
  resolved-config stamps instruction+hint / whole instruction
  as `provided` (hash/chars there, raw text only in local
  `scaffoldPolicies` meta/row/summary stamps — operator-supplied
  measurement config, kept so runs stay reproducible/resumable);
  resume under a different prompt refuses via the suffix check,
  same prompt resumes. Explicit arm-default instruction via
  direct policy: suffix marks opt-in and run options always
  carry it (scaffold cannot know its arm default; behaviour
  identical). Unset = version/prompt/options/records
  byte-identical. Proof: `ra/tests/system-instruction.test.ts`
  8/0 (new, registered in `scripts/offline-tests.txt`; resolver
  hostile matrix + no-echo, fake-provider head swap with
  files/hint/read-only pinned, subagent inheritance, hostile
  zero model calls) + `ra/tests/bench-scaffold-policies.test.ts`
  17/0 (+3: scaffold systems/explicit-default, bridge
  base/variant/profile-custom/hostile, runBench stamps +
  resolved hash/chars + resume same/different prompt, lane
  hostile); negative control pre-fix src 12 pass / 13 fail;
  scoped neighbours 140 pass / 1 contention timeout
  (bench Board 5 s), solo 32/0 -> effective 141/0; full ra
  offline temp-HOME 4 chunks 4,508 pass / 5 fail — pack-inventory
  temp-HOME x2 + webfetch + daemon-SSE-cap + brand-inventory
  drift, all solo-proven outside slice (real-HOME 7/0, 46/0,
  17/0; brand regen + 12/0) -> effective 4,513/0; anubis
  offline list 401 pass / 2 skip / 0 fail across 41 files
  (temp- and real-HOME identical). No UI changed, no captures.
  Residuals unchanged: per-entry Lens read, grok-build
  unverified, no live ablation runner without director budget.
  *Delegation bench seam closed 2026-12-18 (loop iteration,
  `11d9eae`):* same mislabel class — the delegation ablation
  variable added/removed the `task` verb in `variant.tools`,
  but the bench seam ignored `cfg.tools` entirely:
  `buildScaffold` always stamped `BENCH_TOOLS`/`MINIMAL_ARM_TOOLS`
  (no task), the live lane enforces capabilities from
  `scaffold.tools`, and the resolved-config stamp derived
  `disabledFeatures: delegation` from task-less `toolVerbs` — a
  delegation=true variant would silently run without the task
  verb under its variant label, stamp included. Now
  `ScaffoldPolicies.delegation` end-to-end, mirroring
  prompt/maxSteps: boolean only (hostile refused by name, never
  coerced); unset = version/prompt/tools/records byte-identical;
  true = `task` joins `scaffold.tools` on generic/profile legs
  with the profile hint built from the same verb list
  (`buildToolHint` advertises its TASK section when allowed, so
  hint matches offered verbs), version gains `+delegation=on`;
  false = explicit-off marker (`+delegation=off`, behaviour =
  plain, allowed on bare/minimal too — PROVISIONAL choice,
  recorded here). Refusals by name: delegation=true + any
  toolSet preset (every preset excludes task and the agent
  intersection would strip it; false+toolSet strips nothing and
  combines), delegation=true on bare/minimal at build, bridge
  and runBench (before controls/meta stamp — stamp precedes
  scaffold build), hand-built scaffold label/tools mismatch in
  both lanes before replay/model call (true without task, task
  unmarked/off, hostile tools shape; no existing path builds
  either). Bridge reads `cfg.tools` (task present =
  `{delegation:true}`; absent = no policy — a delegation=false
  variant on a task-carrying base is planner no-op territory,
  bridge sees only final tools and invents no off marker;
  hostile tools refused without echoing raw content).
  Resolved-config stamp: `toolVerbs` includes task and the
  measured hint is task-inclusive when delegation=true, so
  `disabledFeatures` drops `delegation` truthfully;
  meta/row/summary stamps + resume suffix mismatch via existing
  machinery. Ablation describe states live enforcement via the
  bench seam. Proof: `ra/tests/bench-scaffold-policies.test.ts`
  24/0 (+7: resolver hostile/combo matrix, scaffold
  tools/hint/version/arm refusals, lane mismatch both
  directions, bridge variant/base/hostile, runBench stamps +
  resolved verbs/disabledFeatures + bare/minimal refusal +
  resume same/different delegation); negative control pre-fix
  src 13 pass / 11 fail; scoped neighbours 243 pass / 2
  contention fails (bench Board 5 s timeout + tool-set
  fake-provider), both solo green (32/0, 13/0) -> effective
  245/0; full ra offline temp-HOME 4 chunks 4,966 pass / 2 skip
  / 4 fail — pack-inventory temp-HOME x2 + webfetch +
  brand-inventory drift, all solo-proven outside slice
  (real-HOME pack+brand 19/0 after regen, webfetch 3/0) ->
  effective 4,970/0, 2 skip; anubis full 410 pass / 5 skip /
  0 fail across 43 files. No UI changed, no captures.
  Residuals: per-entry Lens read, grok-build unverified, no
  live ablation runner without director budget.
  *Profile-field bench seam closed 2026-12-18 (loop iteration,
  `2beeefe`):* last named mislabel class — tool-dialect /
  edit-protocol / reasoning-effort / truncation / review-loop /
  retry-backoff / compaction-threshold mutated `variant.profile`
  only, while the live lane forced the registry profile by id.
  Now one seam for all seven (they share the resolved profile):
  leaf `ra/src/profile-overrides.ts` (value sets/bounds
  single-sourced with the planner; hostile/unknown-key/empty
  refused by name, never coerced); `runTaskAgent` opt-in
  `profileOverrides` applied to the resolved profile (forced or
  per-model, re-applied on provider fallback, inherited by
  continuations/escalation/subagent spawns, selection
  fingerprint/reason re-stamped to the effective profile, run
  record stamps the overrides only when opted in) so hint
  dialect/edit sections, edit-format refusal, effort decision,
  tool-output shaping, self-review gate, retry bounds, and
  compaction threshold all read the effective profile.
  `ScaffoldPolicies.profileOverrides` end-to-end mirroring
  prompt/delegation: version gains
  `+profile=tool-dialect:…,retry-backoff:…` (ablation-variable
  order), scaffold hint + resolved-config stamp + retryBudgets
  built from the effective profile, meta/row/summary stamps,
  resume suffix mismatch, both lanes re-validate hand-built
  scaffolds before replay/model call. Bridge
  `scaffoldPoliciesFromArmRunConfig` diffs `variant.profile`
  against its registry/arm base: base = no policy, one-field
  variant = exactly that override, any difference outside the
  seven fields (temperature/context/repair/…) or an unknown
  profile id / arm-profile mismatch refuses by name (field names
  only, values never echoed) rather than dropping it; minimal-arm
  review-loop/retry invariants refuse at bridge, buildScaffold,
  and runBench pre-stamp (zero lane calls). Explicit-default
  override values carry as opt-in markers (scaffold cannot know
  its leg's registry values; behaviour identical). Unset =
  version/prompt/options/records byte-identical. Proof:
  `ra/tests/profile-overrides.test.ts` 9/0 (new, registered in
  `scripts/offline-tests.txt`; resolver hostile matrix, apply
  purity, diff/refusal matrix, fake-provider hint dialect/edit +
  stamp + hostile zero model calls) +
  `ra/tests/bench-scaffold-policies.test.ts` 29/0 (+5: resolver/
  suffix, bridge all seven variables + confounded/unknown/
  minimal refusals, runBench stamps + resolved effective fields,
  minimal-leg + hostile-lane refusals, resume same/different);
  negative control pre-fix src 21 pass / 9 fail / 1 error;
  scoped neighbours 135/0; full ra offline temp-HOME 4 chunks
  4,531 pass / 3 fail — pack-inventory temp-HOME x2 +
  brand-inventory drift, solo real-HOME 19/0 after regen ->
  effective 4,534/0; anubis offline list 401 pass / 2 skip /
  0 fail across 41 files. No UI changed, no captures.
  Residuals: per-entry Lens read, grok-build unverified, no
  live ablation runner without director budget.
  *Lens re-attempt + stationarity guard 2026-12-18 (loop
  iteration, `63545c7`):* per-entry Lens read retried via public
  text (Lens Space README only, leaderboard raw README crawled
  2026-12-18, entry-file search — no entry bodies); still
  unread, banked honestly in `docs/HARNESS_LENS_AUDIT.md` with
  new secondary fragments (grok-build compaction 85% +
  stationarity guard + no turn cap + permission modes; pi four
  tools/no permissions/auto-compact/reasoning-kept; opencode 17
  tools + model-aware edit, compaction reports in conflict,
  recorded unresolved; mini-swe ~100-line bash-only). Delta
  landed: `stationarity` stall trigger — 8 consecutive
  identical tool signatures stall even when each succeeds and
  mutates (PROVISIONAL bound = reported grok nudge point;
  hostile bounds fall back to default; intervention resets).
  +5 tests `ra/tests/stall-stationarity.test.ts` (registered;
  negative control 4/5 fail pre-fix); scoped stationarity+
  escalation+drift+kinds **51/0**; full ra offline list 2
  chunks temp-HOME **2,759/2 + 2,225/3, 2 skip** — pack-
  inventory temp-HOME x2, brand drift (regen), daemon-SSE +
  pagination contention, solo re-runs **48/0 + 12/0** →
  effective **4,989/0**, 2 skip; anubis **410 pass / 5 skip /
  0 fail** across 43 files. No UI changed, no captures.
  Residuals: per-entry Lens read (live browser/export);
  grok-build prompt/tools unverified; stationarity not yet an
  ablation variable/resolved-config field; no live ablation
  runner without director budget.
  *Stationarity ablation variable closed 2026-12-18 (loop
  iteration, `3321eb5`):* leaf `ra/src/stationarity.ts` (bound
  integer 2..256 or `off`, default 8; hostile refused by name,
  never clamped). Planner kind `stationarity`: integer moves
  exactly `settings.stationarity`, `off` also derives
  `settings.disabledFeatures` (declared group); no-op/hostile/
  confounded refused; CLI `ra harness ablate --variable
  stationarity --value 4|off` plans (exit 2 on banana).
  Resolved-config `settings.stationarity` = bound|`off`|
  `not-recorded` (unset stamps not-recorded — tracker default
  applies but interventions are intelligence-gated, stamping 8
  would overclaim; hostile input stamps not-recorded). Live
  enforcement: `runTaskAgent stationarity` opt-in (unset =
  byte-identical behaviour/record; rides continuations,
  escalation, subagent spawns; run record stamps bound).
  PROVISIONAL choice recorded: opt-in arms a LOCAL watchdog
  nudge when intelligence is unconfigured (no memory/mentor
  escalation, no extra model call) — otherwise a bench variant
  would silently run unguarded under its label, the mislabel
  class the earlier seams closed; configured runs use the
  existing intervention path at the opted bound; `off` disables
  only this trigger (tracker +Infinity, other triggers intact).
  Bench seam: `ScaffoldPolicies.stationarity` end-to-end
  (suffix `+stationarity=N|off`, bridge from variant, both lanes
  re-validate hand-built scaffolds, meta/row/summary +
  resolved-config stamp, resume mismatch via suffix). Proof:
  +14 tests `ra/tests/stationarity-ablation.test.ts`
  (registered; resolver/hostile, planner fields/no-op/
  confounded, resolved hostile/off, bench bridge/suffix/
  runBench recorded stamps, fake-provider watchdog bound-3 vs
  unset vs off vs hostile-zero-calls; negative control 11/14
  fail on pre-fix wiring, 3 leaf-resolver units pass);
  harness-arms census updated; scoped stationarity+arms+
  stall **43/0**, neighbours kinds/settings/resolved/bench-
  scaffold/escalation/drift **119/0**; CLI ablate 4/off plan,
  banana exit 2; full ra offline temp-HOME 4 chunks
  **1,344/0 + 1,291/2 + 1,014/2 + 899/1** — pack-inventory
  temp-HOME x2 + tools-ra76 WEBSEARCH timeouts x2 + brand
  drift, all solo-proven outside slice (real-HOME pack+brand
  **19/0** after regen, tools-ra76 solo **16/0**) -> effective
  **4,553/0**; anubis full **410 pass / 5 skip / 0 fail**
  across 43 files. No UI changed, no captures. Residuals:
  per-entry Lens read (live browser/export); grok-build
  prompt/tools unverified; no live ablation runner without
  director budget.
- [x] **P11.4 — Settings-record parity.** Resolved-config (P10.3)
  gains their settings-record fields where missing:
  context/output given-vs-assumed, compaction policy, sampling,
  disabled features, permissions, loop bounds — so an RA run
  record is comparable to a board settings record.
  *Done 2026-12-16 (`69cc069`):* additive `settings` section on
  every resolved-config snapshot (bench stamps + `ra harness
  config` inherit it): window/output source given vs
  profile-assumed/not-sent-provider-default with given values,
  compaction policy kind/trigger/summary-model, sampling
  top_p/top_k/seed, disabled features derived only from known
  facts (self-review none, known verb list without task) +
  caller list, permissions approval/sandbox/network
  (unknown never invented), loop max-steps source + token/cost
  caps. No value duplicates an existing section, so temperature
  ablation still moves exactly one behaviour field;
  review-loop/delegation declared sets gain the derived
  `settings.disabledFeatures`. Hostile numerics → null, secret-
  shaped strings scrubbed, lists capped. +11 tests
  `ra/tests/harness-settings-record.test.ts` (registered).
  *Proof:* scoped settings+resolved+arms **60/0**; full offline
  **4,023 pass / 2 skip / 2 fail** across 276 files under fleet
  contention (both 5 s timeouts daemon/session, solo re-run
  **13/0** → effective **4,025/0**, 2 skip); anubis **394 pass /
  5 skip / 0 fail** across 42 files. CLI captured: config
  settings lines + compaction/tool-set ablate plans. No web UI
  changed, no captures.
  *Residual closed 2026-12-17 (caller wiring):* every
  resolved-config caller inventoried (bench meta stamp, CLI
  config/config-diff, ablation planner) and now passes what it
  genuinely knows — pure `settingsInputsFromRaConfig` (validated
  enums, runtime defaults-in-force, present-but-invalid
  sandbox/network stays unknown, RA_SANDBOX override honoured,
  hostile caps/timeout omitted); bench stamps run-level
  budgetUsd as given cost cap + scaffold disabled features
  (mcp/web) on every lane, and on the default live lane only
  config permissions, timeout floors (run max(config,900s),
  chat env-or-600s, garbage env stamps none), compaction
  summary model = pinned served model (config/env loaded once,
  shared stamp↔lane); CLI honours `--context-window` as given
  window + local-config permissions/caps/run-timeout. Recorded/
  custom lanes and the ablation planner keep permissions/
  timeouts not-recorded by design (no run under them);
  temperature ablation still moves exactly one behaviour field
  with settings inputs present (pinned). +7 tests
  `ra/tests/harness-settings-record.test.ts` (18/0; scoped
  resolved+arms+kinds 67/0); full ra offline 2 chunks temp-HOME
  **2,455/2 + 1,943/1, 2 skip** — the 2 pack-inventory
  temp-HOME env fails + 1 brand-inventory drift (regen) solo
  re-run **19/0** real-HOME → effective **4,401/0**, 2 skip;
  anubis **394 pass / 5 skip / 0 fail** across 42 files. CLI
  captured `docs/assets/ra-harness-config-settings-2026-12-17.txt`.
  *Residual closed 2026-12-18 (output-cap stamp, loop iteration):*
  the record claimed `not-sent-provider-default` for every run, but
  the native Anthropic wire requires max_tokens — the client always
  sends it. Now an explicitly recorded wire (`outputWireKind`, only
  stamped by callers who know: bench default-live lane + `ra harness
  config`, both via the single-source `isClaudeModel` leaf
  `anubis/src/model-id.ts`) derives `outputSource: wire-default` +
  `sentOutputTokens` (thinking-budget companion budget+8192 when an
  effort budget rides that wire, else the client default; constant
  single-sourced in `anubis/src/context-limits.ts`, agent companion
  uses it too). Given caps outrank; profile family alone derives
  nothing (gateway Claude sends no cap); recorded/custom lanes stay
  unstamped; hostile wire strings derive nothing and never stamp.
  +10 tests `ra/tests/output-cap-stamp.test.ts` (registered;
  negative control 9/10 fail pre-fix); scoped settings+new **28/0**,
  neighbours resolved/ablation-kinds/bench-scaffold/anthropic
  **128/0**; full offline list 4 chunks temp-HOME **4,994 pass /
  2 skip / 3 fail** — pack-inventory temp-HOME x2 + brand drift,
  solo real-HOME **19/0** after regen -> effective **4,997/0**,
  2 skip (installer-dynamic excluded this run: execution-risk flag
  on the installer file, untouched by this slice); anubis full
  **410 pass / 5 skip / 0 fail** across 43 files. No UI changed,
  no captures. *Residuals:* bench does not probe a given window;
  token cap has no knowing caller yet.
  *Residual closed 2026-12-18 (provider-config thinking, loop
  iteration, `b2f9383`):* config thinking rode the bare 8192
  max_tokens default — a budget >= 8192 crashed every native
  Anthropic call at request build, a smaller one ate reply
  headroom, and the stamp named only the effort companion. New
  leaf `anubis/src/thinking-budget.ts` single-sources the config
  shapes, validity band (1024..262144, ceiling PROVISIONAL) and
  companion rule (explicit cap verbatim; else valid budget + 8192;
  else default) across wire builder, agent effort seam, provider
  budget gate and the settings stamp. Bench live lane + `ra
  harness config` stamp the config budget for the named claude/*
  model (`settingsInputsFromRaConfig` model arg); effort budget
  still wins (wire precedence pinned); hostile config (non-object,
  string budget, over-ceiling) never stamps and never leaks.
  Explicit-cap collision and over-ceiling still fail fast by name
  (two old collision pins updated deliberately). +5 tests
  `ra/tests/output-cap-stamp.test.ts`, +1 net anubis; negative
  control 6 fail pre-fix; scoped 89/0; full ra offline list 4
  chunks temp-HOME **5,000 pass / 2 skip / 3 fail** — pack-
  inventory temp-HOME x2 + brand drift, solo real-HOME **19/0**
  after regen -> effective **5,003/0**, 2 skip (installer-dynamic
  excluded: execution-risk flag on the installer file, untouched);
  anubis full **411 pass / 5 skip / 0 fail** across 43 files;
  bun build + --version clean. No UI changed, no captures.
  *Residuals:* bench does not probe a given window; token cap has
  no knowing caller yet; companion headroom applies to
  `thinking: true` too (4096 -> sent 12288, was 8192) PROVISIONAL.
  *Residual closed 2026-12-18 (token-cap knowing caller, loop
  iteration):* `settingsInputsFromRaConfig` now reads
  `intelligence.budgets.session_tokens` — the cap
  `installIntelligencePolicy` arms on the provider gateway at
  every production entry point — into `tokenCapTokens` (session
  scope mirrors `budget.session_usd`; task/daily/monthly token
  caps stay unstamped, PROVISIONAL one-field choice). Hostile /
  non-object / non-positive shapes stamp nothing (invalid budgets
  are refused at run entry, never the cap in force). Bench
  forwards it on the default live lane only (recorded/custom lanes
  run nothing under it); `ra harness config` inherits via the
  existing spread. +1 test `harness-settings-record` (19/0;
  negative control 18 pass / 1 fail pre-fix); full ra offline
  temp-HOME 4 chunks 5,035 pass / 2 skip / 3 fail — pack-inventory
  temp-HOME x2 (solo real-HOME 7/0) + sessions 5 s contention
  timeout (solo 33/0) -> effective 5,038/0, 2 skip
  (installer-dynamic + installer-bun-bootstrap excluded:
  execution-risk flag on the installer file, untouched); anubis
  full 414 pass / 5 skip / 0 fail across 43 files. No UI changed,
  no captures. *Residuals:* bench does not probe a given window;
  companion headroom PROVISIONAL as above.
  *Residual closed 2026-12-18 (bench given-window probe, loop
  iteration):* the default live lane now probes the pinned
  model's window once before the meta stamp — same client pick +
  live probe the agent loop runs at bind (`pickClientForModel` +
  `modelMaxContextLive` + `usableContext`) — and stamps
  `givenContextTokens` (real max) + `usableWindowTokens`
  (server-capped) ONLY when the window was config-pinned (no
  client pick needed) or host-probed; table/default windows are
  assumptions and stamp nothing, so `windowSource` stays
  profile-assumed rather than overclaiming given. Pick/probe
  failure (endpoint down, OFFLINE denial, no key) stamps nothing
  and never blocks the bench; recorded/custom lanes never probe;
  resume keeps the original stamp. +7 tests
  `ra/tests/bench-given-window.test.ts` (registered; negative
  control pre-fix src 0 pass / 1 error); scoped neighbours 70/0;
  full ra offline temp-HOME 4 chunks 5,042 pass / 2 skip / 3 fail
  — pack-inventory temp-HOME x2 + brand-inventory drift, solo
  real-HOME 19/0 after regen -> effective 5,045/0, 2 skip
  (installer-dynamic + installer-bun-bootstrap excluded:
  execution-risk flag on the installer file, untouched); anubis
  full 414 pass / 5 skip / 0 fail across 43 files. No UI changed,
  no captures. *Residuals:* companion headroom PROVISIONAL as
  above; live probe against a real endpoint unproven in loop
  (fixture deps only, no paid runs).
  Reasoning-in-history field landed
  2026-12-16 (`12fa85f`, P11.3 kinds slice):
  `settings.reasoningInHistory` keep|strip|not-recorded
  (default not-recorded, hostile input never stamps).
- [x] **P11.5 — Qwen4 external bar recorded.** Target for the
  Qwen4 profile: match/beat claude-code-harness 0.619 macro
  (TB2.1+DeepSWE-style tasks) with pi's $0.019 as the efficiency
  bar — external numbers, labelled theirs, never cited as RA
  results. No live runs without director budget.
  *Done 2026-12-16 (`21478d0`):* new pure
  `ra/src/bench/external-bar.ts` — structured record of the
  Qwen4-35B-A3B high bar (board data generated 2026-12-16,
  Terminal-Bench 2.1 + DeepSWE v1.1 via Harbor, 3 attempts/task,
  macro resolve; claude-code 0.619/$0.053/11.9M tok/pass-all-3
  0.447 score bar, pi 0.536/$0.019/4.3M efficiency bar, openhands
  0.615, deepseek-harness 0.601, mistral-vibe 0.481 context),
  `external: true` + provenance on every record, formatter prints
  the external/theirs label with every number. Comparability-
  guarded evaluator: beat/match/below (match = equal at board
  3-decimal precision) ONLY for live lane + Qwen4-35B-A3B family +
  high effort + declared TB2.1+DeepSWE-equivalent task set + 3
  attempts/task + sane numbers; mock/recorded/dry-run can never
  earn beat/match, every refusal reason named; unknown/invalid
  cost stays null (never zero, never an efficiency win vs pi);
  hostile NaN/>1/negative/huge inputs refused or nulled by name,
  secrets scrubbed from echoes. CLI `ra bench external-bar
  [--candidate FILE] [--json]` (+ help/completions; `--live`
  refuses by name). 18 new tests
  `ra/tests/bench-external-bar.test.ts` (registered). Proof:
  scoped bench files **112/0**; full ra offline **3,657/1**
  across 237 files (the 1 a 5 s sessions-v2 timeout under fleet
  contention, solo re-run **9/0** → effective **3,658/0**);
  anubis **394 pass / 5 skip / 0 fail** across 42 files. CLI
  captured: bar table + recorded-lane candidate refused
  not-comparable. No web UI changed, no captures.
  *Residuals:* live attempt gated on director budget;
  suite-equivalence is declared, not verified; board numbers are
  a 2026-12-16 snapshot and may drift; cost basis is as reported
  by the board, not re-derived.

## P12 — FEVERBUG total rebrand (director order 2026-12-16 19:56 -03, signed off 19:59 -03)

Source of visual truth: `docs/muse/FEVERBUG-BRAND-AND-MIGRATION.md`
(copied verbatim from PR #8 branch
`muse/ra-competitive-readiness-2026-12-15`; PR #8 itself NOT merged,
merge still needs director word). FeverDream.dev Y2K weirdcore,
EZpenguin sibling grammar, violet `#AC91FF` / acid lime `#CAFF16` /
CRT cyan `#70F4DA`, CRT-beetle mascot, Ponytail usability kept,
Egyptian retired in normal UI (functional role names Planner /
Builder / Verifier / Reviewer / Researcher / Memory / Router;
internal ids stable until migration registry proven). De-slop
standard update: FEVERBUG violet/lime/CRT identity SUPERSEDES the
ink/stone/brass direction for future slices (P10.5 small plain
slices already landed stay as-is until P12.5 restyles them; P10.5
large front-end, when dispatched, builds to FEVERBUG identity).
Brand never substitutes for P0 reliability (P10.1/P10.2 remain the
reliability floor). Still gated on final explicit director tap:
repo rename, package publish, legacy removal, destructive
migration, PR #8 merge. Director eyeball = craft gate; crew
eyeball provisional. Queue, in director order (doc's own rollout
checklist folded in where finer — no conflict found; doc adds
production-asset list, marketing site, and a before/after test
checklist, queued under P12.5):

- [x] **P12.1 — Copy FEVERBUG doc + concept asset verbatim into
  main.** Via GitHub contents API, ref
  `muse/ra-competitive-readiness-2026-12-15` (branch head
  `b702f45`), byte-identical, no edits/normalisation.
  `docs/muse/FEVERBUG-BRAND-AND-MIGRATION.md`: 9,630 bytes, git
  blob `49506fe6d3220244d9e679096ad58a8780773be7`, sha256
  `d28570a5693334389bd4980f642314e7a76035c16ab03085e7ac97b7b3641a95`.
  Concept asset: director brief named `assets/feverbug-brand-
  concept.webp` (404 on the branch); the branch's actual path is
  `docs/muse/assets/feverbug-brand-concept.webp` (the doc's own
  relative image link), copied to that same path to stay verbatim
  and keep the link working: 194,392 bytes, git blob
  `2f127b3b6062704cc63ebf6493dce7674593e637`, sha256
  `d6f75ff4e5f8785d7982b9f90b4046549807b448fe038141054986992a0786ab`,
  RIFF/WEBP magic verified, renders (CRT-beetle, violet/lime,
  palette swatches match doc — provisional eyeball, director is
  craft gate). Doc/asset only, no code touched, no UI changed.
  Proof: scoped offline-list-drift 3/0; full ra offline 4,087
  pass / 2 skip / 2 fail across 279 files under fleet contention
  (daemon 5 s timeout + cli-help sessions exit -1, solo re-run of
  both files 31/0 -> effective 4,089/0, 2 skip); anubis 394 pass
  / 5 skip / 0 fail across 42 files.
- [x] **P12.2 — Name collision checks (search only, NOT
  clearance).** Checked 2026-12-16 ~20:20 -03, searches only, no
  registrations/purchases/accounts: GitHub repo search
  `feverbug` 0 results, user search 0, `/users/feverbug` 404;
  npm registry `feverbug` 404; PyPI `feverbug` 404; Homebrew
  formula + cask `feverbug` 404; crates.io `feverbug` 404 (extra);
  no `feverbug` binary on this VM's PATH (local check only, weak
  evidence); RDAP `feverbug.com` (Verisign), `feverbug.dev` and
  `feverbug.app` (Google registry) all 404 not-found — appear
  unregistered at check time; `feverbug.io` RDAP inconclusive (no
  RDAP service for the TLD via rdap.org), `feverbug.ai` timed out
  — both unverified. Trademark not searched. `fb` short command
  NOT checked (doc: only after collision checking) — check before
  any use. Nothing here reserves or clears the name; re-check at
  promotion time.
- [x] **P12.3 — Inventory human-visible RA / Relic / Anubis /
  Egyptian references.** Done 2026-12-16 (`8388b8a`):
  `scripts/brand-inventory.ts` (zero-dep, read-only; `--write`
  regenerates only the inventory doc) +
  `docs/FEVERBUG-BRAND-INVENTORY.md`. 3,865 tracked text files +
  filename matches, 45,906 occurrences: brand-label 6,262 (P12.5
  restyle worklist, top-files table), internal-id 3,373 (`RA_*`/
  `ANUBIS_*` env, `~/.ra`, `RA.md`, `ra.json`/`anubis.json`,
  schema/persisted role/level keys, machine lines, legacy
  `ra`/`anubis` launchers — must stay compatible, P12.4 inputs),
  historical 36,246 (benchmark rows/fixtures, CHANGELOG, session
  logs, dated screenshots, vendored `.agents/`, `docs/muse/`
  proposals — flagged, untouched), gated 25 (package names, bin
  entries, repo URLs — repo rename/package publish/legacy removal
  still need director's final tap). Surface × category matrix
  covers README/docs, CLI help/version/startup, prompts, Board/
  browser, session export, theme, install/update, package
  metadata, social/release assets, logs, tests, i18n; curated
  key-surface table spot-checked; docs say "formerly RA" during
  migration. NO mass search-replace, NO visible-label change
  (pinned by test). Residuals: line-level heuristic (prose naming
  an internal id counts internal; bare lowercase `ra` command in
  prose uncounted, covered curated) — spot-check counts in P12.5;
  inventory doc is pinned to a fresh scan, so brand-touching
  slices must regen (`bun scripts/brand-inventory.ts --write`).
  Proof: scoped brand-inventory + offline-list-drift 15/0; full
  ra offline 3,713 pass / 3 fail across 240 files under fleet
  contention (daemon + sessions 5 s timeouts, solo re-run of the
  3 files 35/0 -> effective 3,716/0); anubis full 394 pass /
  5 skip / 0 fail across 42 files. No UI changed, no screenshots.
  Next: P12.4.
- [x] **P12.4 — Central brand registry + `feverbug` launcher.**
  Done 2026-12-16 (`1f79fc7`): `ra/src/brand.ts` frozen registry
  (FEVERBUG/FeverBug/`feverbug`, formerly RA, FeverDream.dev +
  author link, taglines, doc palette tokens dark/light, functional
  roles, asset paths verified on disk, legacy compat inputs
  recorded: `ra`/`anubis`, `RA_*`/`ANUBIS_*`, `~/.ra`, `RA.md`,
  `ra.json`/`anubis.json`); version = existing `RA_VERSION`
  stardate, scheme/history/licensing maintained; `fb` NOT
  registered (collision-unchecked, P12.2). Launchers
  `anubis/bin/feverbug` (byte-identical dispatch to `anubis/bin/ra`),
  `ra/bin/feverbug` + `feverbug.cmd` — same CLI, `--version` output
  identical to `ra` (pinned). `./install` links `feverbug` beside
  legacy commands with PATH-collision guard: foreign `feverbug` in
  DEST warned + left untouched, only our link/fallback refreshed,
  tree without launcher still installs legacy (brand never breaks
  the floor); `install-ra.sh` delegates to `./install` unchanged.
  `ra/src/brand-migration.ts`: opt-in, marker-only migration
  (`brand.json` beside legacy state; nothing moved/rewritten, no
  secrets copied), idempotent, rollback removes only the marker,
  foreign/corrupt marker refused never overwritten; checkpoints,
  sessions, skills, permissions, budgets, endpoints, aliases,
  local-only flags pinned byte-for-byte across apply/rollback.
  No visible-label change (surfaces still legacy until P12.5), no
  destructive rename/symlink overwrite/repo rename/package
  publish/history rewrite/legacy removal. Inventory doc
  regenerated. Proof: scoped brand-registry 16/0; brand +
  inventory + installer-dynamic + offline-drift 47/0; full ra
  offline 4,103 pass / 2 skip / 14 fail across 281 files under
  fleet contention (11 installer-dynamic: fixture tree lacked
  `anubis/bin/feverbug`, fixed in install guard + fixture, solo
  green; 3 daemon/session 5 s timeouts, solo green -> effective
  4,117/0, 2 skip); anubis full 394 pass / 5 skip / 0 fail across
  42 files. No UI changed, no screenshots. Next: P12.5 (director
  eyeball per slice).
- [ ] **P12.5 — Staged visible-label/theme slices with
  before/after captures.** Per doc checklist: (a) production
  brand assets first — transparent mascot master, one-color small
  icon/terminal ASCII, vector wordmark, 16–256 favicons, dark/
  light lockups, 1200x630 social card, README header, release
  badge, website hero, with source/license/provenance, locally
  served, low weight (concept webp is a mood board, not the final
  logo); (b) visible-label + theme slices (FEVERBUG CLI /
  Workspace / Board / Band; calm dark/light/system default,
  optional EXE/CRT theme; no texture/scanlines over code/diff/
  text/a11y surfaces; AA contrast measured both themes; no
  full-screen splash/audio by default); (c) marketing site /
  install docs / wiki / GitHub README in EZpenguin grammar,
  distinct palette/structure, original art, accurate limits, no
  superiority claims before valid live comparisons; (d) doc test
  checklist — same fixture/hardware before/after, CLI
  --help/version, JSON/NDJSON, legacy+new commands, PTY snapshots
  40/80/120 cols, browser 375/768/1440, dark/light a11y, offline
  launch, security/approval/cancel/resume, upgrade from current
  RA state, `bash scripts/verify-release.sh`, published
  before/after screenshots + actual results. No harness/inference/
  metrics changes from rebranding. Owner visual approval required
  per slice.
  - Slice 1 DONE 2026-12-16 (`8c30506`, director eyeball owed,
    crew eyeball provisional): Board chrome only — title/meta/h1/
    sub/footer/health/connection wording FEVERBUG (formerly RA)
    sourced from `ra/src/brand.ts` BRAND registry, plain-words
    promise kept; geometric beetle mark + favicon in registry
    tokens (violet `#AC91FF` / lime `#CAFF16` / cyan `#70F4DA` /
    void `#111019`, interim, not P12.5(a) production asset);
    accent confined to header border, brand mark, mode-toggle
    (lime pressed), no texture/scanlines, reduced-motion kept,
    Egyptian hieroglyph still `RA_EGYPTIAN=1` opt-in only.
    Internal ids/routes/env/state/JSON/CLI untouched. AA contrast
    computed in `ra/tests/board-feverbug.test.ts` (9 tests, every
    new pairing >= 4.5:1). Captures before/after desktop+narrow:
    `docs/assets/feverbug-board-{before,after}-2026-12-16-
    {desktop,narrow}.png`. Proof: scoped feverbug+favicon+p9+
    connection+shutdown 98/0; full ra offline 3,736 pass / 5 fail
    across 242 files under fleet contention (1 forced-colors pin
    fixed same slice, 2 daemon/session 5 s timeouts solo-green,
    2 `sessions --json` spawn-buffer fails proven pre-existing on
    clean `c572e5b` — real-HOME 9,512 sessions exceed spawnSync
    buffer, CLI untouched -> effective 3,739 pass / 2 pre-existing
    env fails); anubis 385 pass / 2 skip / 0 fail across 40 files.
    Residuals: Board body copy still says RA (starter/advanced
    prose, next slice), CLI labels/help/version, full theme
    (dark/light/system, EXE/CRT), (a) production assets,
    (c) marketing/README, (d) checklist. Next: slice 2 Board
    body-copy labels or CLI labels, director eyeball on slice 1
    first.
  - Slice 2 DONE 2026-12-16 (`16d3bf1`, director eyeball owed,
    crew eyeball provisional): Board body copy — server-rendered
    starter/advanced prose (composer lede/hint/stop-note,
    how-it-works, skills + workflows ledes, skill import/new
    forms incl. labels/placeholders/aria, undo empty/point,
    conversations lede + teaching-empty, approval-panel
    aria-label, advanced registry note FeverBug-owned) says
    FeverBug via `BRAND.proseName`; client twins of the same
    phrases follow. Compat untouched (`~/.ra`, `RA.md`, ids,
    routes, env, JSON, CLI). Rendered-text count on live daemon
    (temp HOME): FeverBug 3 -> 29, standalone RA 54 -> 28.
    Captures before/after desktop+narrow:
    `docs/assets/feverbug-board-body-{before,after}-2026-12-16-
    {desktop,narrow}.png` (narrow overflow 0, no console
    errors). Proof: board-feverbug +4 tests (13/0); scoped
    neighbours 184/0 across 9 files; full ra offline list in
    2 chunks 4,130 pass / 5 fail / 2 skip — 2 `sessions --json`
    spawn-buffer fails pre-existing on clean tree (real-HOME
    session count), sessions-v2 fork + daemon SSE-cap
    contention fails solo-green, brand-inventory doc regen
    fixed same slice (3 files solo 38/0) -> effective 4,133
    pass / 2 pre-existing env fails; anubis 394 pass / 5 skip /
    0 fail across 42 files. Residuals: client dynamic strings
    + API plainMessages still say RA (slice 3), CLI
    labels/help/version, full theme, (a) production assets,
    (c) marketing/README, (d) checklist. Next: slice 3 client
    dynamic + API plain-message labels, director eyeball on
    slices 1-2 first.
  - Slice 3 DONE 2026-12-16 (`9bfd8b1`, director eyeball owed,
    crew eyeball provisional): client dynamic strings + API
    plainMessage labels — Board client toasts/status lines/
    empty states/aria (approval, run, skills, workflows, undo,
    transcript), daemon + board API `message`/`plainMessage`/
    plain fields (run/workflow/skills import/new/remove/show/
    edit/undo, auth/rate/body-cap refusals), plain-words
    translations (daemon/cli/agent -> FeverBug, skill/workflow
    source + description swaps) and transcript `plainRole` say
    FeverBug via `BRAND.proseName`; `plainMessageText` brands
    upstream raw text so plain fields never leak the legacy
    name. Compat untouched (ids, routes, `RA_*` env, `~/.ra`,
    `RA.md`, JSON keys/machine fields, CLI/TUI labels,
    persisted/historical rows; approval command text verbatim).
    Rendered-text count on live daemon (temp HOME, empty-Run
    dynamic status triggered): FeverBug 29 -> 45, standalone
    RA 29 -> 2 (formerly notes). Captures before/after
    desktop+narrow: `docs/assets/feverbug-board-dynamic-
    {before,after}-2026-12-16-{desktop,narrow}.png` (narrow
    overflow 0, no console errors). Proof: board-feverbug +4
    tests (17/0); scoped neighbours 215/0 + 236/1 pin fixed +
    daemon/promptup 31/0; full ra offline list in 2 chunks
    4,130 pass / 9 fail / 2 skip — 3 contention 5 s timeouts
    solo-green (24/0), 4 brand-pin/inventory fails fixed same
    slice (3 files solo 41/0), 2 `sessions --json` spawn-buffer
    fails pre-existing env (real-HOME session count, CLI
    untouched) -> effective 4,137 pass / 2 pre-existing env
    fails / 2 skip; anubis 394 pass / 5 skip / 0 fail across
    42 files. Residuals: CLI labels/help/version + TUI labels,
    full theme (dark/light/system, EXE/CRT), (a) production
    assets, (c) marketing/README, (d) checklist. Next: slice 4
    CLI labels/help/version or full theme, director eyeball on
    slices 1-3 first.
  - Slice 4 DONE 2026-12-16 (director eyeball owed, crew eyeball
    provisional): CLI labels/help/version — global help header
    FEVERBUG (formerly RA), per-command help summaries/notes,
    `--version`/`-v`/`version` print `FeverBug <version>
    (formerly RA)` (version token unchanged), and cli.ts
    status/error prose (fatal prefix, daemon/web/Board logs,
    session/MCP/trust/auth/catalog/skills/undo/diff/export/
    history/cost/usage/again/run lines, spinner) say FeverBug
    via `BRAND.proseName`/`displayName` in `ra/src/brand.ts`;
    no hardcoded duplicates. Compat untouched: `ra`/`feverbug`/
    `anubis` launchers (pre-existing broken `anubis` launcher —
    dispatched nonexistent `anubis/src/cli.ts` — repaired to
    dispatch the same CLI, pinned identical `--version`),
    `RA_*` env, `~/.ra`, `RA.md`, JSON keys/machine fields,
    exit codes, command names/flags, usage/examples keep legacy
    `ra`, machine-greppable `RA RESULT/lane/intent/prefer`
    one-liners + `RA prefer` version second line unchanged,
    generated GitHub workflow contents + approval text verbatim,
    hieroglyphs still `RA_EGYPTIAN=1` opt-in only. Captures
    before/after at 40/80/120 cols (help does not rewrap):
    `docs/assets/feverbug-cli-{before,after}-2026-12-16-
    {40,80,120}.txt`. Proof: new `ra/tests/cli-feverbug.test.ts`
    9 tests (help/version/unknown/lang/palette labels, hostile
    stray-arg/flag/huge-input exit 2, launcher identity,
    `status --json` shape, splash no-hieroglyph default);
    full ra offline list 2 chunks 3,753 pass / 5 fail — 2
    `sessions --json` spawn-buffer fails pre-existing env
    (real-HOME session count), board-transcript + web-ui
    contention timeouts solo-green, brand-inventory regen
    fixed same slice (3 files solo 75/0) -> effective 3,756
    pass / 2 pre-existing env fails; anubis 394 pass / 5 skip /
    0 fail across 42 files. Residuals: TUI labels/splash
    (`anubis/src/tui.ts` APP_NAME still RA), other command
    modules' prose (doctor/status/etc. formatters), generated
    workflow file contents, full theme (dark/light/system,
    EXE/CRT), (a) production assets, (c) marketing/README,
    (d) checklist. Next: TUI labels or full theme, director
    eyeball on slices 1-4 first.
  - Slice 5 DONE 2026-12-16 (director eyeball owed, crew eyeball
    provisional): TUI labels/splash — `anubis/src/tui.ts`
    APP_NAME/APP_TAGLINE sourced from `ra/src/brand.ts` BRAND
    registry (direct import; brand imports only
    `anubis/src/version.ts`, no cycle), splash title FEVERBUG +
    registry tagline, roles/pipeline/done boxes FeverBug, flows
    into full-screen header/input/welcome/prompt, OSC window
    title, main-menu title, /theme tip, checkpoint lines;
    shortcuts + onboarding welcome/details FeverBug via i18n
    templates (20 locale lines re-keyed, brand interpolated);
    ASCII brand glyph FB (prose initials, not a command).
    Plain by default, hieroglyphs only `RA_EGYPTIAN=1` opt-in,
    no splash/audio by default (P10.5 preserved). Compat
    untouched: launchers, `RA_*` env, `~/.ra`, `RA.md`, JSON/
    machine fields, exit codes, command names/flags, persisted
    rows, machine-greppable `RA RESULT/lane/intent/prefer`
    lines, approval text verbatim, role keys. Captures
    before/after 40/80/120 cols (box renderers do not rewrap):
    `docs/assets/feverbug-tui-{before,after}-2026-12-16-
    {40,80,120}.txt`. Proof: new `ra/tests/tui-feverbug.test.ts`
    7 tests (registry sourcing, default/opt-in/hostile env,
    40/80/120 header/shortcuts/onboarding, machine lines);
    scoped neighbours 111/0; full ra offline list 2 chunks
    3,739 pass / 26 fail under fleet contention (load ~22, VM
    reboot mid-run) — 23 timeout fails solo/extended-timeout
    green, brand-inventory regen fixed same slice, 2
    `sessions --json` spawn-buffer fails pre-existing env
    (9,694 real-HOME sessions, JSON truncated) -> effective
    3,763 pass / 2 pre-existing env fails; anubis 394 pass /
    5 skip / 0 fail across 42 files. Residuals: TUI skill prose
    (`ra/src/tui/native.ts`), other command modules' prose
    (doctor/status/selfcheck formatters), generated workflow
    contents, full theme (dark/light/system, EXE/CRT),
    (a) production assets, (c) marketing/README, (d) checklist.
    Next: native.ts TUI prose or full theme, director eyeball
    on slices 1-5 first.
  - Slice 6 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): native TUI skill prose — `ra/src/tui/native.ts`
    user-visible strings say FeverBug via `BRAND.proseName`
    (skills empty state, trust/import lines, edit/new editor
    templates incl. placeholder + refusal messages, busy/remove/
    import/paste messages; 25 strings, no hardcoded duplicates).
    Compat untouched: launchers, `RA_*` env, `~/.ra` +
    `.ra/skills` paths, `RA.md`, JSON/machine fields, exit codes,
    command names/flags, persisted rows, machine-greppable
    `RA RESULT/lane/intent/prefer` lines, approval text verbatim,
    role keys, skill doc format; pre-rebrand editor placeholder
    still recognised on parse (never shown, never becomes
    instructions). No splash/audio by default, hieroglyphs
    `RA_EGYPTIAN=1` opt-in only (P10.5 preserved). Captures
    before/after 40/80/120 cols (prose wrapped to width):
    `docs/assets/feverbug-tui-native-{before,after}-2026-12-17-
    {40,80,120}.txt` (standalone RA 23 -> 0, FeverBug 0 -> 24 at
    120 cols). Proof: new `ra/tests/tui-native-feverbug.test.ts`
    7 tests (registry sourcing, empty state, trust lines,
    templates round-trip + legacy placeholder, hostile huge/
    malformed refusals, busy/invalid, import/paste forms);
    scoped neighbours 128/0 + 188/1 board timeout solo-green
    17/0; full ra offline list 2 chunks 3,765 pass / 7 fail —
    5 contention 5 s timeouts solo-green, 2 `sessions --json`
    spawn-buffer fails pre-existing env (9,792 real-HOME
    sessions; same file 24/0 under temp HOME) -> effective
    3,770 pass / 2 pre-existing env fails; anubis 385 pass /
    2 skip / 0 fail across 40 files; brand-inventory doc regen.
    Residuals: other command modules' prose (doctor/status/
    selfcheck formatters), generated workflow contents, full
    theme (dark/light/system, EXE/CRT), (a) production assets,
    (c) marketing/README, (d) checklist. Next: doctor/status/
    selfcheck formatters prose or full theme, director eyeball
    on slices 1-6 first.
  - Slice 7 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): doctor/status/selfcheck formatters prose —
    `ra/src/doctor.ts` report/summary headers, `--fix` lines,
    `install.ra-home` check name, no-lane line; `anubis/src/
    ra-status.ts` header; `anubis/src/selfcheck.ts` OK/FAIL
    verdict; composing section headers rendered inside those
    surfaces (`ping`/`which`/`lanes`/`models-list` + `last-run`
    formatLastRun empty line); TUI `/doctor` seed line in
    `ra/src/commands/index.ts` — all say FeverBug via
    `BRAND.proseName`, no hardcoded duplicates. Compat untouched:
    launchers, `RA_*` env, `~/.ra`, `RA.md`, `ra.json`, check ids,
    JSON keys/shape, exit codes, command names/flags, persisted
    rows, machine-greppable `RA RESULT/lane/intent/prefer` lines,
    approval text verbatim, role keys, usage/fix examples keep
    legacy `ra`. No splash/audio by default, hieroglyphs
    `RA_EGYPTIAN=1` opt-in only. Captures before/after 40/80/120
    cols (real CLI, temp HOME, dead Ollama endpoints; formatters
    do not rewrap): `docs/assets/feverbug-doctor-status-
    selfcheck-{before,after}-2026-12-17-{40,80,120}.txt`
    (standalone-RA lines 19 -> 6, all 6 machine `RA prefer`;
    FeverBug 1 -> 14). Proof: new `ra/tests/doctor-status-
    selfcheck-feverbug.test.ts` 8 tests (registry sourcing,
    summary fixture, doctor CLI + `--json` shape, status/
    selfcheck/section formatters, hostile huge/stray args,
    machine lines byte-stable); scoped neighbours 34/0 ra +
    20/0 anubis; full ra offline list 2 chunks 4,167 pass /
    3 fail / 2 skip — daemon list-sessions 5 s timeout solo-green
    7/0, 2 `sessions --json` spawn-buffer fails pre-existing env
    (real-HOME session count; cli-help 24/0 + non-tty 19/0 under
    temp HOME) -> effective 4,170 pass / 2 skip; anubis 385
    pass / 2 skip / 0 fail across 40 files; brand-inventory doc
    regen; `anubis/test.sh` header greps updated. Residuals:
    `ra-home` formatter, last-run timings/summary/show/files +
    warn line, other slash-command prose in `commands/index.ts`
    (help/palette/cost/clear/diff/history), generated workflow
    contents, full theme (dark/light/system, EXE/CRT),
    (a) production assets, (c) marketing/README, (d) checklist.
    Next: remaining command-formatter prose or full theme,
    director eyeball on slices 1-7 first.
  - Slice 8 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): remaining command-formatter prose — `anubis/src/
    ra-home.ts` header; `anubis/src/last-run.ts` malformed-record
    warn line + timings/summary/show/files headers and empty/
    missing lines; `anubis/src/history.ts` empty line; slash-command
    prose in `ra/src/commands/index.ts` (help simple/pro, palette,
    version, lang, ls, cost, clear, result/lane empty line, diff,
    history, replay, connect, tree, todos, again, full-dev banner,
    adaptive-context, team presets/boards) — all say FeverBug via
    `BRAND.proseName`, no hardcoded duplicates. CLI `show`/`files`
    exit-code prefix checks in `ra/src/cli.ts` moved to the branded
    prefix (exit codes unchanged: seeded 0, empty 1, stray/huge
    args 2). Compat untouched: launchers, `RA_*` env (incl.
    `RA_ROUTING`/`RA_NO_ADAPTIVE` mentions), `~/.ra`, `RA.md`,
    `ra.json`, JSON keys/shape (`cost --json`, `history --json`
    pinned), command names/flags, persisted rows, machine-greppable
    `RA RESULT/lane/intent/prefer` lines byte-stable (incl. intent
    empty line — greppable prefix + CLI exit check), approval text
    verbatim, usage/examples keep legacy `ra`. No splash/audio by
    default, hieroglyphs `RA_EGYPTIAN=1` opt-in only. Captures
    before/after 40/80/120 cols (real CLI + slash dispatch, temp
    HOME seeded last-run/history fixture; formatters do not
    rewrap): `docs/assets/feverbug-command-formatters-{before,
    after}-2026-12-17-{40,80,120}.txt` (80 cols: FeverBug lines
    4 -> 36, standalone-RA lines 82 -> 50, all 50 remaining machine
    `RA RESULT/lane/intent/prefer`). Proof: new `ra/tests/command-
    formatters-feverbug.test.ts` 8 tests (registry sourcing,
    formatter fixtures, slash prose, hostile huge/stray input,
    CLI seeded/empty exit codes, malformed warn line, JSON shape,
    machine lines byte-stable); scoped neighbours 76 pass / 2 fail
    ra (sessions spawn-buffer env + brand-inventory regen, fixed
    same slice solo 12/0) + 12/0 anubis; full ra offline list
    2 chunks 3,786 pass / 2 fail — both `sessions --json`
    spawn-buffer fails pre-existing env (9,857 real-HOME sessions;
    same 2 files 43/0 under temp HOME) -> effective 3,788 pass;
    anubis 385 pass / 2 skip / 0 fail across 40 files;
    brand-inventory doc regen; `anubis/test.sh` header greps
    updated. Residuals: other command modules' prose (plugins/
    sandbox/teams/swarm help, agents catalog, sessions formatter,
    setup, benchmark/eval/harness headers, corrupt-state warn
    lines), generated workflow contents, full theme (dark/light/
    system, EXE/CRT), (a) production assets, (c) marketing/README,
    (d) checklist. Next: remaining module prose or full theme,
    director eyeball on slices 1-8 first.
  - Slice 9 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): remaining module prose — plugins help/list/
    imported/import headers + empty-store line + import report
    notes + validate warn; sandbox help/status/protected + sandbox
    error prose; swarm help + formatSwarm header + dirty-tree
    error; agents catalog header; sessions formatter + transcript
    header; setup check/looking lines; benchmark header + OK/FAIL;
    eval header; harness smoke header/verdict + matrix list header
    (brand as parameter — matrix.ts stays import-free for the
    proposal standalone-copy round-trip, cli passes
    `BRAND.proseName`); corrupt-state warn lines (session,
    checkpoints, team board, lanes, experience, provider health,
    routing journal, usage, budgets) — all say FeverBug via
    `BRAND.proseName`, no hardcoded duplicates. Compat untouched:
    launchers, `RA_*` env, `~/.ra`, `RA.md`, `ra.json`, JSON
    keys/shape (`sessions --json`, `sandbox status --json`
    pinned), exit codes, command names/flags, persisted rows,
    `RA-Tests` dir name, git author identity, agent prompt text,
    machine-greppable `RA RESULT/lane/intent/prefer` lines
    byte-stable, approval text verbatim, usage/examples keep
    legacy `ra`. No splash/audio by default, hieroglyphs
    `RA_EGYPTIAN=1` opt-in only. Captures before/after 40/80/120
    cols (real CLI + formatter fixtures, temp HOME corrupt
    team-board fixture; formatters do not rewrap):
    `docs/assets/feverbug-module-prose-{before,after}-2026-12-17-
    {40,80,120}.txt` (FeverBug lines 0 -> 21, standalone-RA lines
    25 -> 4: machine `RA prefer`, `RA-Tests` dir x2, builtin agent
    description). Proof: new `ra/tests/module-prose-
    feverbug.test.ts` 9 tests (registry sourcing incl. warn
    prefixes + matrix import-free pin, help/formatter fixtures,
    setup mocked scan exit 4, corrupt board warn, CLI seeded
    headers/exit codes, hostile huge/stray exit 2, JSON shape,
    machine lines byte-stable); scoped neighbours 180 pass / 3
    fail (brand-inventory regen + session timeout + agents pin,
    all fixed/proven same slice); full ra offline list 2 chunks
    3,778 pass / 5 fail — 2 `sessions --json` spawn-buffer + 1
    session-list 5 s timeout pre-existing env (9,871 real-HOME
    sessions; same 3 files 49/0 under temp HOME), matrix relative
    import break + agents pin quote fixed same slice (solo 38/0 +
    15/0) -> effective 3,794 pass / 3 pre-existing env fails;
    anubis 385 pass / 2 skip / 0 fail across 40 files;
    brand-inventory doc regen; `anubis/test.sh` header greps
    updated. Residuals: other modules' prose (config/intelligence/
    mcp/permissions/update/init/completions headers, TUI overlay/
    app labels + i18n keys, agent descriptions + harness profile
    notes data, model-prompt identity lines), generated workflow
    contents, full theme (dark/light/system, EXE/CRT),
    (a) production assets, (c) marketing/README, (d) checklist.
    Next: remaining prose residuals or full theme, director
    eyeball on slices 1-9 first.
  - Slice 10 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): remaining visible prose residuals — config
    show/path headers, override refusals, schema title (+
    `docs/ra.schema.json` regen), config invalid/not-found/
    unreadable + trust warn (`anubis/src/config.ts`), bench-status
    + hooks config errors; intelligence show + snapshot headers;
    MCP list/debug headers + elicitation decline message;
    permissions header; update check prose (repo slug +
    User-Agent untouched); init banner, generated AGENTS.md line,
    project marker name (new files only); shell completion
    headers (bash/zsh/fish/PowerShell); resume handoff header
    (generated file users read; old headers pass through verbatim,
    never parsed); TUI overlay/app/palette labels re-keyed as i18n
    brand templates (quit/Quit/task-done/approval/skill-form
    prose, 9 keys x pt-BR/ja/de/pl, 6 newly translated), assistant
    speaker label, onboarding demo prompt; legacy TUI welcome +
    interrupted lines via APP_NAME — all say FeverBug via
    `BRAND.proseName`, no hardcoded duplicates. Compat untouched:
    launchers, `RA_*` env, `~/.ra`, `RA.md`, `ra.json`, JSON
    keys/shape (schema title value only), exit codes (classifier
    keys on "configuration invalid" substring), command
    names/flags, persisted/historical rows, approval text
    verbatim, usage/examples keep legacy `ra`, git author
    identity, User-Agent, sandbox regex, model-prompt identity
    lines, agent descriptions + harness profile notes data,
    machine-greppable `RA RESULT/lane/intent/prefer` lines
    byte-stable. No splash/audio by default, hieroglyphs
    `RA_EGYPTIAN=1` opt-in only. Captures before/after 40/80/120
    cols (real CLI + formatter/i18n fixtures, temp HOME;
    formatters do not rewrap): `docs/assets/feverbug-prose-
    residuals-{before,after}-2026-12-17-{40,80,120}.txt`
    (80 cols: FeverBug lines 0 -> 49, standalone-RA lines
    52 -> 1, the machine `RA prefer`). Proof: new
    `ra/tests/prose-residuals-feverbug.test.ts` 7 tests (registry
    sourcing, formatter fixtures, elicitation/update shape,
    init/completions/handoff + old-header passthrough, i18n all
    locales + overlays 40/80/120, CLI headers/JSON/hostile
    huge+stray, machine lines byte-stable); scoped neighbours
    194/0 across 14 files; full ra offline list 2 chunks
    3,800 pass / 4 fail — 2 `sessions --json` spawn-buffer +
    daemon list-sessions + session-persistence timeouts, all
    pre-existing env (9,925 real-HOME sessions; same 4 files
    56/0 under temp HOME) -> effective 3,804 pass / 4
    pre-existing env fails; anubis 385 pass / 2 skip / 0 fail
    across 40 files; brand-inventory doc regen; `anubis/test.sh`
    welcome/init greps updated (older stale greps there —
    APP_NAME/version/help/splash/env — pre-date this slice,
    left as residual). Residuals: agent descriptions + harness
    profile notes data, model-prompt identity lines, generated
    workflow contents, cli.ts skills-show "never run by RA"
    line, packs project-brief header, full theme (dark/light/
    system, EXE/CRT), (a) production assets, (c) marketing/
    README, (d) checklist. Next: full theme or (a) production
    assets, director eyeball on slices 1-10 first.
  - Slice 11 DONE 2026-12-17 (director eyeball owed, crew eyeball
    provisional): Board full theme (P12.5(b)) — calm dark + calm
    light, system default. Registry `BRAND.theme.light` completed
    to the full token set (cream canvas, deep-violet accent,
    deepened functional tones; lime stays pressed/active fill
    only) and both themes gained Board surface roles
    (panel2/3, line, accentText/onAccent, ok/err/run/saved, diff);
    every Board colour now generated from registry tokens
    (`boardThemeVars`, legacy `--brass*` var names kept as
    internal ids, no hard-coded hex left in BOARD_CSS — pinned).
    `html[data-theme]` system/dark/light: system follows
    `prefers-color-scheme` in pure CSS (works with JS off),
    header toggle (System/Dark/Light, aria-pressed) persists
    client-side `ra-board-theme`, hostile/malformed/huge stored
    values fall back to system, pre-paint init script in <head>
    (CSP hash-pinned beside CLIENT_JS, still no unsafe-inline)
    prevents wrong-theme flash, OS scheme changes and
    theme-color meta follow live. No texture overlays anywhere
    (code/diff/text/a11y flat calm), reduced-motion +
    forced-colors restated for the toggle, narrow first-class,
    no splash/audio, hieroglyphs `RA_EGYPTIAN=1` opt-in only.
    Compat untouched: launchers, `RA_*` env, `~/.ra`, `RA.md`,
    JSON keys/shape, routes/ids, exit codes, command
    names/flags, persisted rows, approval text, machine lines.
    Slice-10 residual folded in: cli.ts skills-show scripts line
    "never run by FeverBug" via BRAND (+pin); packs
    project-brief header not located as a visible string, left.
    Captures before/after desktop+narrow, dark+light (before:
    light OS scheme still rendered dark):
    `docs/assets/feverbug-board-theme-{before,after}-{dark,light}-2026-12-17-{desktop,narrow}.png`
    (after = system default under each OS scheme; explicit
    stored dark-under-light-OS, light-under-dark-OS, and hostile
    5k-char stored value probed live — correct theme, pressed
    state, overflow 0, no console errors). Proof:
    board-feverbug +7 tests (24/0: default system, persistence,
    hostile validator+init, registry sourcing, AA >= 4.5:1
    computed for every text pairing in BOTH themes, calm
    surfaces, cli residual); scoped neighbours 113/0 across 6
    files (CSP/security-headers pins updated to 3 hash sources);
    full ra offline list 2 chunks 3,805 pass / 6 fail — 2
    `sessions --json` spawn-buffer + 4 daemon/session 5 s
    timeouts, all pre-existing env (same 6 files 73/0 under
    temp HOME) -> effective 3,811 pass / 6 pre-existing env
    fails; anubis 385 pass / 2 skip / 0 fail across 40 files;
    brand-inventory doc regen. Residuals: optional EXE/CRT
    theme (deferred — would need its own AA/forced-colors pass;
    calm themes first), agent descriptions + harness profile
    notes data, model-prompt identity lines, generated workflow
    contents, (a) production assets, (c) marketing/README,
    (d) checklist. Next: (a) production assets or EXE/CRT
    optional theme, director eyeball on slices 1-11 first.
  - Slice 12 DONE 2026-12-17 (director eyeball owed slices 1-12,
    crew eyeball provisional): P12.5(a) production brand assets,
    core pack. Original hand-authored vector geometry in
    `scripts/brand-assets.ts` (no traced/generated/third-party art,
    concept webp untouched as mood board), registry tokens only:
    transparent CRT-beetle mascot master (SVG + 512 PNG, six legs,
    bent antennae, mismatched phosphor eyes), one-color small icon
    (single fill) + terminal ASCII mark, vector wordmark FEVERBUG
    (filled segment letterforms, no webfont), favicon SVG + PNG
    16/32/64/128/256, transparent dark/light lockups (SVG+PNG),
    1200x630 social card + 1600x400 README header (assets only,
    README/marketing copy untouched = (c)), `PROVENANCE.md`
    (source, MIT/project-owned, regeneration commands, inventory
    weights pinned to disk). Placement `assets/brand/` PROVISIONAL
    (docs/assets stays dated captures/proofs); pack 441,492 bytes
    excl. provenance doc, favicon 884 bytes. Board wired: served
    /favicon.svg + header mark now the production CRT mark, single
    source `brandFaviconSvg()` in `ra/src/brand.ts` == asset file
    (pinned), same-origin CSP img-src 'self', no unsafe-inline;
    registry asset paths added. Compat untouched (launchers,
    `RA_*`, `~/.ra`, `RA.md`, JSON, routes/ids, exit codes,
    persisted rows). Captures: contact sheet
    `docs/assets/feverbug-brand-assets-2026-12-17.png`, Board
    `docs/assets/feverbug-brand-board-2026-12-17-{desktop,narrow}.png`
    (overflow 0, no console errors). Proof: brand-assets 9/0 new;
    scoped neighbours 58 pass / 1 contention timeout, favicon file
    solo 10/0; full ra offline list 2 chunks 4,201 pass / 4 fail /
    2 skip — 2 `sessions --json` spawn-buffer + 2 daemon/session
    5 s timeouts, all pre-existing env (same 4 files 56/0 under
    temp HOME) -> effective 4,205 pass / 4 pre-existing env fails;
    anubis 394 pass / 5 skip / 0 fail across 42 files;
    brand-inventory doc regen. Residuals: website hero + release
    badge (P12.5(a) remainder), (c) marketing/README, (d)
    checklist, EXE/CRT optional theme, agent/profile prose data,
    model-prompt identity lines. Next: hero/badge or (c),
    director eyeball on slices 1-12 first.
  - Slice 13 DONE 2026-12-17 (director eyeball owed slices 1-13,
    crew eyeball provisional): P12.5(a) remainder — website hero +
    release badge production assets, completing the (a) asset list.
    Generator extended (`scripts/brand-assets.ts`, same hand-authored
    mascot/wordmark geometry, registry tokens only, concept webp
    untouched, no traced/generated/third-party art): hero dark/light
    SVG 1600x800 + PNG 1200x600 (calm flat ground, no texture over
    text, registry tagline/secondary/author lines only), release
    badge dark/light SVG+PNG 420x120 (version-agnostic by design —
    wordmark + "release" only, no version/metrics/superiority claim,
    pinned). Registry paths `heroDark`/`heroLight`/
    `releaseBadgeDark`/`releaseBadgeLight`; generator now refuses to
    emit any SVG with script/external refs; `PROVENANCE.md` inventory
    updated (pack 745,674 bytes excl. doc, hero PNG <=127 KB, badge
    PNG <=26 KB); regeneration deterministic (re-run = sha256
    no-diff across all assets, SVG hashes pinned in tests). Assets
    only — no marketing site/README copy ((c) later), nothing
    published, Board surface unchanged (no Board captures). Compat
    untouched (launchers, `RA_*`, `~/.ra`, `RA.md`, JSON, routes/ids,
    exit codes, persisted rows). Capture: contact sheet
    `docs/assets/feverbug-brand-hero-badge-2026-12-17.png` (actual
    assets, badge at 420 + 210 px). Proof: brand-assets +3 tests
    (12 total; scoped with registry 28/0 at raised timeout — Board
    import 7.7 s under fleet contention vs 5 s default, same timeout
    at baseline); full ra offline list 2 chunks 4,209 pass / 4 fail /
    2 skip — 2 `sessions --json` spawn-buffer + 2 5 s timeouts, all
    pre-existing env (same 4 files 60/0 under temp HOME) ->
    effective 4,213 pass / 4 pre-existing env fails; anubis 394 pass
    / 5 skip / 0 fail across 42 files; brand-inventory doc regen.
    Residuals: (c) marketing/README, (d) checklist, EXE/CRT optional
    theme, agent/profile prose data, model-prompt identity lines.
    Next: (c) or EXE/CRT, director eyeball on slices 1-13 first.
  - Slice 14 DONE 2026-12-17 (director eyeball owed slices 1-14,
    crew eyeball provisional): P12.5(c) README top. Production
    `assets/brand/readme-header.svg` (alt FEVERBUG) replaces
    `docs/assets/ra-hero.svg` in the header; registry tagline +
    secondary line + FeverDream.dev author link + "formerly RA —
    Relic Agent" line; `feverbug` + legacy `ra`/`anubis` commands
    named as same CLI; honest-status block (active development,
    not yet proven better than established tools, no superiority
    claim, body still uses RA name in places); unverified
    agents-count badge dropped, license badge violet, nav labels
    FeverBug with anchors unchanged. README body prose residuals
    untouched (later (c) slices); nothing published; compat
    untouched. Captures (local preview of header+intro, labelled
    preview not GitHub render):
    `docs/assets/feverbug-readme-header-2026-12-17-{desktop,narrow}.png`
    (overflow 0 both). Proof: readme-feverbug 5/0 new (registered
    in offline-tests.txt); scoped neighbours 29/0; full ra offline
    list 2 chunks 3,825 pass / 3 fail — 2 `sessions --json` env
    (solo temp-HOME green 24/0 + 19/0) + 1 inventory-doc stale
    after new files (regen, scoped 20/0) -> effective 3,828/0;
    anubis full 394 pass / 5 skip / 0 fail across 42 files;
    brand-inventory doc regen + curated README row updated.
    Residuals: (c) README body/marketing/install docs, (d)
    checklist, EXE/CRT optional theme, agent/profile prose data,
    model-prompt identity lines. Next: (c) body or EXE/CRT,
    director eyeball on slices 1-14 first.
  - Slice 15 DONE 2026-12-17 (director eyeball owed slices 1-15,
    crew eyeball provisional): P12.5(c) README body prose. Visible
    body RA -> FeverBug reviewed per occurrence (headings Why/How
    FeverBug thinks/agent legion/first setup/Where FeverBug is
    going, table headers, alt text, ASCII diagrams, TUI example
    now plain ◆ FeverBug — hieroglyph/pharaonic default gone,
    Egyptian documented RA_EGYPTIAN=1 opt-in only, agent names
    labelled legacy internal ids, footer gods line retired,
    honest-status updated). Compat preserved verbatim: repo slug/
    URLs, install-ra.sh + curl URL, `ra`/`anubis` commands, RA_*
    env, ~/.ra, RA.md/ra.json, ~/Desktop/RA-Tests, cd RA, repo-map
    root, historical session-log link; no superiority claims.
    Renamed-heading legacy anchors kept via <a name="why-ra"> etc
    so external deep-links still resolve (PROVISIONAL: GitHub
    name-anchor rendering assumed, director eyeball). Captures
    (local preview of Why + terminal-workspace sections, labelled
    preview not GitHub render):
    `docs/assets/feverbug-readme-body-2026-12-17-{desktop,narrow}.png`
    (overflow 0 both). Proof: readme-feverbug 10/0 (5 new: exact
    compat allowlist — no standalone RA outside it, anchors
    resolve + legacy anchors, compat strings, no superiority
    phrases); scoped neighbours 25/0; full ra offline list
    2 chunks 3,829 pass / 4 fail — 2 pack-inventory temp-HOME env
    (solo real-HOME 7/0) + 2 sessions timeouts (solo temp-HOME
    15/0) -> effective 3,833/0; anubis full 394 pass / 5 skip /
    0 fail across 42 files; brand-inventory regen + curated
    README row updated (readme-docs-wiki brand-label 879->828).
    Residuals: (c) marketing/install docs + flow-SVG internal
    "RA" text, (d) checklist, EXE/CRT optional theme,
    agent/profile prose data, model-prompt identity lines.
    Next: (c) install/marketing docs or EXE/CRT, director
    eyeball on slices 1-15 first.
  - Slice 16 DONE 2026-12-17 (director eyeball owed slices 1-16,
    crew eyeball provisional): P12.5(c) install/marketing docs +
    flow-SVG internal text. `docs/INSTALL.md` FeverBug prose
    (formerly-RA line, feverbug + legacy ra/anubis same CLI,
    honest sandbox/secret limits kept); installer visible prose
    (`install-ra.sh` banner/clone/done lines, `install` header/
    endpoint/installed lines) FeverBug; flow SVG
    (`docs/assets/ra-vibecoding-flow.svg`, filename kept for
    README link compat) title/subtitle FeverBug, 02 ORCHESTRATION
    (ANUBIS label retired), legion subline functional roles
    (Planner/Builder/Verifier, god names gone), palette swapped
    brass/cream -> registry dark tokens (void/violet/lime/cyan).
    Compat preserved verbatim: repo slug/URLs, install-ra.sh +
    curl URL, ra/anubis commands, RA_* env, ~/.ra, ra.json,
    ~/RA + $HOME\RA clone dirs, anubis/.env path, die prefix;
    no superiority claims. Captures (local preview of INSTALL
    top + flow SVG, labelled preview not GitHub render):
    `docs/assets/feverbug-install-docs-2026-12-17-{desktop,narrow}.png`
    (overflow 0 both). Proof: install-docs-feverbug 5/0 new
    (registered in offline-tests.txt; exact compat allowlists
    per touched file, links/anchors resolve, SVG palette/no-
    Egyptian pins); scoped neighbours 30/0; full ra offline
    list 2 chunks 3,834 pass / 4 fail — daemon+sessions env
    (solo temp-HOME 50/0) + WEBSEARCH keyless network timeout
    (solo repro, unrelated to diff) -> effective 3,837/1 env;
    anubis full 394 pass / 5 skip / 0 fail across 42 files;
    brand-inventory regen (install-update-release brand-label
    120->113). Residuals: (d) checklist, EXE/CRT optional theme,
    agent/profile prose data, model-prompt identity lines,
    flow-SVG legacy filename. Next: EXE/CRT or (d), director
    eyeball on slices 1-16 first.
  - Slice 17 DONE 2026-12-17 (director eyeball owed slices 1-17,
    crew eyeball provisional): P12.5(b) optional EXE/CRT Board
    theme, completing the (b) theme list. Calm dark/light/system
    remains the default exactly as slice 11 shipped (server render
    `data-theme="system"`, System pressed, JS-off follows OS);
    CRT is explicit opt-in via a fourth toggle button
    (System/Dark/Light/CRT, aria-pressed, same `ra-board-theme`
    persistence, pre-paint init + theme-color meta extended,
    hostile/malformed/huge stored values still fall back to
    system, light-OS media query now excludes every explicit
    choice so it can never override CRT). Registry
    `BRAND.theme.crt` token set (deeper void family, phosphor-
    lifted violet/coral/amber, lime/cyan registry values kept);
    every Board colour still generated from registry tokens, no
    hard-coded hex in BOARD_CSS (pin extended to CRT). Flavour on
    chrome/decoration only: square EXE corners, mono display
    type, segmented phosphor strip on the header's bottom edge
    (the sheet's only gradient — pinned to that one rule in
    board-feverbug + board-p9), lime pressed toggles/focus ring,
    brand-mark glow; NO texture over code/diff/text/a11y
    surfaces, no CRT animation (reduced-motion moot + block
    kept), forced-colors hides the strip/glow and keeps pressed
    outline+underline, narrow first-class. Compat untouched:
    launchers, `RA_*` env, `~/.ra`, `RA.md`, JSON keys/shape,
    routes/ids, exit codes, command names/flags, persisted rows,
    approval text, machine lines; hieroglyphs `RA_EGYPTIAN=1`
    opt-in only, no splash/audio; CSP still hash-pinned, no
    unsafe-inline (hashes computed from the changed bytes).
    Captures: `docs/assets/feverbug-board-crt-2026-12-17-
    {desktop,narrow}.png` (CRT stored under a light OS scheme —
    explicit choice wins, pressed=CRT, meta #0a0914, overflow 0,
    no console errors) + calm-default proof
    `feverbug-board-crt-calm-default-2026-12-17-desktop.png`
    (nothing stored, dark OS, system pressed); hostile 5k-char
    stored value probed live -> system/light. Proof:
    board-feverbug +5 tests (29 in file: opt-in/default-unchanged,
    persistence/hostile, registry sourcing, AA >= 4.5:1 computed
    for every CRT text pairing incl. lime chrome, chrome-only
    flavour/forced-colors/narrow pins; slice-11 pins extended to
    all three themes); scoped neighbours 86/0 across 6 files
    (raised timeout; 1 first-run 5 s contention timeout, green in
    the scoped run); full ra offline list 2 chunks 4,273 pass /
    4 fail / 2 skip — 1 board-p9 gradient pin (updated to the
    CRT-strip exception, solo 44/0) + 3 pre-existing env
    (2 `sessions --json` spawn-buffer + 1 session timeout; same
    3 files 49/0 under temp HOME) -> effective 4,277 pass /
    2 skip / 0 fail; anubis 394 pass / 5 skip / 0 fail across
    42 files; brand-inventory doc regen. Residuals: (d)
    checklist, agent/profile prose data, model-prompt identity
    lines, flow-SVG legacy filename. Next: (d) checklist,
    director eyeball on slices 1-17 first.
  - Slice 18 DONE 2026-12-17 (director eyeball owed slices 1-18,
    crew eyeball provisional): P12.5(d) doc test checklist
    executed against `c29e8fd`, actual results in
    `docs/FEVERBUG-CHECKLIST.md`. Checklist EXPOSED one defect,
    fixed same slice: `./anubis/bin/{anubis,feverbug,ra}`
    relative-path invocation spewed a `cd:` error to stderr
    (launcher resolved non-symlink relative `$0` against its
    own dir, not cwd; absolute invocation — the only mode
    earlier tests used — was clean). All three identical
    launchers fixed (symlink target vs link dir, relative vs
    cwd, bare name via `command -v`), pinned by new
    `ra/tests/feverbug-checklist.test.ts` 6 tests (registered
    in offline-tests.txt: invocation modes stderr-empty +
    byte-identical stdout, JSON shapes sessions/agents/
    history/cost/usage + `last --json` null/exit 1, legacy
    one-liner prefixes/exit codes, seeded `~/.ra` upgrade
    byte-unchanged). Checklist results: --help/--version all
    5 launchers identical exit 0; JSON shapes unchanged, no
    brand fields; NDJSON provider-dead run 4/4 JSON lines
    exit 4 (no simulated success); legacy+new commands work
    (`prefer`/`home`/`splash` etc exit 0, `result`/`lane`/
    `intent` no-run exit 1 clean); PTY 40/80/120 help+splash
    exit 0 no garble (help does not rewrap, terminal wraps —
    known, cosmetic); browser dark/light/CRT x 375/768/1440
    (6 combos) overflow 0, zero console errors, AA computed
    in board-feverbug; offline clean-env launch exit 0;
    security/approval/cancel/resume scoped suites green
    (mocked/recorded only, no paid runs; headless-flags
    session-continuity temp-HOME solo fail reproduces on
    clean `c29e8fd`, real-HOME 10/0, passed in full-list run);
    upgrade from seeded RA state loads under feverbug, files
    byte-unchanged/none removed/added. Captures:
    `docs/assets/feverbug-checklist-2026-12-17-board-
    {dark,light,crt}-{375,768,1440}.png` (6) +
    `-pty-{help,splash}-{40,80,120}.txt` (6). Proof: full ra
    offline list 2 chunks temp-HOME 3,847 pass / 2 fail —
    both pack-inventory temp-HOME env (solo real-HOME 7/0)
    -> effective 3,849/0; anubis full 394 pass / 5 skip /
    0 fail across 42 files; brand-inventory regen.
    `verify-release.sh` on committed `cc00386`: exit 1 at
    test step (hygiene+locked install PASS; 3,839 pass /
    10 fail = 2 sessions spawn-buffer real-HOME pre-existing
    + 7 contention timeouts + 1 brand-inventory tracked-
    count drift, regen-fixed in follow-up commit); manual
    install smoke PASS (isolated HOME, all 3 launchers);
    `bun build --compile` FAILS pre-existing on clean HEAD
    (parse error `ra/src/tui/legacy.ts:93`, bun 1.4.4,
    untouched by this slice) — QUEUED as its own fix, not
    scope-crept here. (d) is now complete;
    P12.5 checkbox stays OPEN: residuals agent/profile prose
    data, model-prompt identity lines, flow-SVG legacy
    filename, help no-rewrap cosmetic, director eyeball
    slices 1-18. Next: agent/profile prose or model-prompt
    identity, director eyeball first.
  - Slice 19 DONE 2026-12-17 (director eyeball owed slices 1-19,
    crew eyeball provisional): queued `bun build --compile`
    failure FIXED. Reproduced on clean `a0b59dc` (bun 1.4.4,
    exit 1, parse error `ra/src/tui/legacy.ts:93:22`). Root
    cause was NOT a compiler quirk: slice 10 (`a937f63`) turned
    the interrupted-turn string at legacy.ts:56 into a template
    literal but kept the old closing `"`, leaving the whole
    module unparseable (73 backticks, odd) — the non-TTY /
    `RA_LEGACY_TUI=1` path was broken too; source-text-only
    prose pins never imported the module, so help/version
    stayed green. Fix is one character (closing `"` -> backtick),
    no behaviour change beyond restoring parse. Proof:
    `bun build --compile ra/src/cli.ts` exit 0 (217 modules,
    2.5 s); compiled `--version` byte-identical to source
    (exit 0), `--help` identical except 2 config-discovery
    lines (compiled binary cannot see repo config, prints
    unconfigured — pre-existing, not this slice); argv0
    feverbug/ra/anubis all print identical FeverBug version;
    hostile parity bin vs source: unknown command exit 2
    identical out/err, `--version extra` exit 2 identical,
    splash identical, 5k-char arg exit 2. Regression pin
    `ra/tests/legacy-tui-parse.test.ts` 3 tests (registered in
    offline-tests.txt): real import of legacy.ts + app.ts and
    whole-CLI `bun build --target bun` bundle parse smoke
    (same frontend as --compile; full compile in tests too
    heavy/cache-dependent at ~112 MB, so bundle+import pins
    the construct class); negative control pre-fix 0 pass /
    3 fail. Full ra offline list 2 chunks temp-HOME 3,849
    pass / 3 fail — 2 pack-inventory temp-HOME env (solo
    real-HOME 7/0) + 1 brand-inventory drift (regen, solo
    12/0) -> effective 3,852/0; anubis full 394 pass / 5 skip
    / 0 fail across 42 files; brand-inventory regen.
    Residuals: agent/profile prose data, model-prompt identity
    lines, flow-SVG legacy filename, help no-rewrap cosmetic,
    compiled-binary config discovery, director eyeball
    slices 1-19. Next: agent/profile prose or model-prompt
    identity, director eyeball first.
  - Slice 20 DONE 2026-12-17 (director eyeball owed slices 1-20,
    crew eyeball provisional): agent/profile prose data FeverBug
    pass. Inventory first: builtin agent frontmatter
    description/category is display-only (`agents` CLI, TUI
    palette/explorer, teams JSON; TASK hint uses role ids only,
    descriptions never enter prompts) and 78/79 were already
    clean — sole hit `anubis.md` "RA orchestrator." ->
    "FeverBug orchestrator." (body = model-prompt identity,
    untouched, separate residual). Harness profile notes
    (formatProfile display; profileFingerprint excludes notes,
    evidence cannot void): 7 of 130 notes in
    `ra/src/harness/matrix.ts` said RA/RA's -> FeverBug,
    dated facts intact, compat `ra.json` kept. Stale generated
    `docs/AGENTS-CATALOG.md` regenerated from live output
    (FeverBug title, plain role names, ids noted unchanged).
    Ids/keys/JSON shape/routes/env untouched (`agents --json`
    role `anubis`, same keys); RA_EGYPTIAN=1 god-name display
    intact. Pins `ra/tests/agent-profile-prose-feverbug.test.ts`
    5 tests (registered in offline-tests.txt): no legacy brand
    wording in builtin descriptions/categories or profile
    notes, ids + opt-in, hostile empty/100k-char custom
    descriptions, fingerprint ignores notes; negative control
    on pre-fix data 1 pass / 4 fail. Captures (CLI surface, no
    Board agent catalog exists):
    `docs/assets/feverbug-agent-profile-prose-2026-12-17-
    {agents,profile}.txt`. Proof: scoped new+agents-catalog
    20/0; full ra offline list 2 chunks temp-HOME 3,855 pass /
    2 fail — both pack-inventory temp-HOME env (solo real-HOME
    7/0) -> effective 3,857/0 (slice 19 3,852 + 5 new);
    anubis full 394 pass / 5 skip / 0 fail across 42 files;
    brand-inventory regen. P12.5 checkbox stays OPEN:
    residuals model-prompt identity lines, flow-SVG legacy
    filename, help no-rewrap cosmetic, compiled-binary config
    discovery, director eyeball slices 1-20. Next:
    model-prompt identity (eval-affecting, director call) or
    flow-SVG filename, director eyeball first.
  - Slice 21 DONE 2026-12-17 (director eyeball owed slices 1-21,
    crew eyeball provisional): flow-SVG legacy filename closed.
    Inventory first: `docs/assets/ra-vibecoding-flow.svg` content
    was already FeverBug (slice 16; violet/lime/cyan, no legacy
    names) — only the filename was legacy. Successor
    `docs/assets/feverbug-vibecoding-flow.svg` is an honest
    byte-copy (sha256 identical); README img + install-docs test
    repointed. Legacy flow SVG and Egyptian
    `docs/assets/ra-hero.svg` stay byte-untouched for external
    link compat (mirror cannot carry deletions); hero has no
    live in-repo references (README header already
    `assets/brand/readme-header.svg`, FeverBug heroes in
    `assets/brand/hero-{dark,light}.svg`), remaining mentions
    are historical benchmark fixtures + classifier test
    examples, untouched. Checklist residual updated. Pins
    `ra/tests/flow-svg-feverbug.test.ts` 4 tests (registered in
    offline-tests.txt): successor valid self-contained SVG +
    FeverBug palette, byte-copy + legacy files present, README
    reference resolves, no live doc references legacy names
    except documented compat; negative control on pre-slice
    temp tree 0 pass / 4 fail. Captures old-vs-new
    `docs/assets/feverbug-flow-svg-2026-12-17-{desktop,narrow}.png`
    (identical render, overflow 0/0). Proof: scoped
    flow+install+readme 19/0; full ra offline list 2 chunks
    temp-HOME 3,858 pass / 3 fail — 2 pack-inventory temp-HOME
    env (solo real-HOME 7/0) + 1 brand-inventory drift (regen,
    solo green) -> effective 3,861/0 (slice 20 3,857 + 4 new);
    anubis full 394 pass / 5 skip / 0 fail across 42 files;
    brand-inventory regen. P12.5 checkbox stays OPEN:
    residuals model-prompt identity lines (director call,
    eval-affecting), help no-rewrap cosmetic, compiled-binary
    config discovery, director eyeball slices 1-21. Next:
    help no-rewrap or compiled-binary config discovery,
    director eyeball first.
  - Slice 22 DONE 2026-12-17 (director eyeball owed slices 1-22,
    crew eyeball provisional): compiled-binary config discovery
    closed — it was a REAL defect, not cosmetic help text.
    Inventory: `ra/src/paths.ts` derives the install root from
    `import.meta.url`; in a `bun build --compile` binary that root
    is inside the embedded FS (`/anubis`), and `configCandidates`
    searched ONLY `$RA_CONFIG` + `<root>/ra.json` +
    `<root>/anubis.json`. Reproduced compiled: cwd `ra.json`
    ignored, `~/.ra/ra.json` ignored, user `RA_HOME` clobbered by
    cli.ts, only `$RA_CONFIG` worked — an installed binary could
    not be configured except by env var. Fix (PROVISIONAL order,
    director may reorder): `$RA_CONFIG` > install root (unchanged
    precedence, source installs identical) > `~/.ra/ra.json`
    (+legacy anubis.json) > `$XDG_CONFIG_HOME/ra/ra.json` when
    set > cwd `ra.json` (+legacy); duplicates collapse; nothing
    found selects the setup write target (root/ra.json when the
    root dir is real, else `~/.ra/ra.json`). Cwd-discovered
    config is project-supplied: hooks/mcp/plugin keys are
    trust-gated exactly like `.ra/project.json` (root/home/xdg/
    env files are the user's own, untouched); `saveRaConfig`
    writes back to the selected user-tier file, never silently
    edits a cwd config, fresh compiled installs write
    `~/.ra/ra.json`, unwritable target is a named ConfigError.
    Broken selected config never silently falls through to a
    lower tier. cli.ts: explicit RA_HOME/ANUBIS_HOME no longer
    clobbered; --help unconfigured wording `run ./install` ->
    ``run `ra setup` ``. Inspector/editor forward cwd/home so
    `ra config path/show/edit` cannot drift from the loader.
    Pins `ra/tests/config-discovery-compiled.test.ts` 22 tests
    (registered in offline-tests.txt): tier order/precedence,
    legacy tiers, xdg gating, dedupe, write-target selection,
    cwd trust strip/keep, save targets incl. cwd-never-edited,
    hostile empty/huge-5MB/malformed/non-object/directory/
    missing-dirs/unwritable, inspector provenance, spawned
    `config path --json`; negative control on pre-fix code
    3 pass / 19 fail. Existing pins updated for the wider search
    (config-cli searched-kinds, config-malformed missing-config
    isolation). Compiled-binary proof captured
    `docs/assets/feverbug-config-discovery-2026-12-17.txt`:
    home config found (beats cwd), cwd-only found, neither =
    honest unconfigured + setup wording, all tiers listed.
    Proof: scoped config/setup/store 73/0 ra + 52/0 anubis;
    full ra offline list 2 chunks temp-HOME 3,878 pass / 5 fail
    — 2 pack-inventory temp-HOME env (solo real-HOME 7/0) + 1
    brand-inventory drift (regen, solo 12/0) + 2 timing flakes
    (WEBSEARCH + daemon SSE cap, solo re-runs green 16/0, 17/0)
    -> effective 3,883/0 (slice 21 3,861 + 22 new); anubis full
    394 pass / 5 skip / 0 fail across 42 files; brand-inventory
    regen. P12.5 checkbox stays OPEN: residuals model-prompt
    identity lines (director call, eval-affecting), help
    no-rewrap cosmetic, director eyeball slices 1-22. Next:
    help no-rewrap, director eyeball first.
  - Slice 23 DONE 2026-12-17 (director eyeball owed slices 1-23,
    crew eyeball provisional): help no-rewrap closed — last
    non-director-gated P12.5 residual. Inventory: global help was a
    fixed template (longest line 356 chars), per-command help
    unwrapped (bench notes 1,669 chars), no TTY-width handling
    anywhere. Fix: `terminalWidth` + `wrapHelpText` in
    `ra/src/cli-output.ts` (PROVISIONAL band, director may retune:
    cap 120, floor 20); rewrap ONLY on a TTY's own columns or
    explicit `COLUMNS` — piped help byte-identical to pre-slice
    (diff-verified vs `932326b`, greppable/test-pinned). Lines that
    fit stay verbatim (alignment survives wide); over-long lines
    reflow with hanging indent (label-aware, deep description
    columns reflow shallow at narrow widths), pipe lists break
    after `|`, words never broken (lone over-wide token, e.g.
    `intelligence.memory.training_export_enabled`, overflows
    honestly). Applied to global `--help` and
    `formatCommandHelp(c, width?)` (no-width callers unchanged).
    Pins `ra/tests/help-rewrap.test.ts` 18 tests (registered in
    offline-tests.txt): width resolution/clamps/hostile values,
    verbatim-fit, hanging/label/deep-indent, pipe breaks, honest
    overflow, empty/huge input, all 75 commands token-preserved at
    40 and fitting at 80 (lone-token exceptions only), bench fits
    40/80/120, spawned CLI piped-vs-COLUMNS contract; negative
    control pre-fix (functions absent, COLUMNS ignored, 356-char
    lines). PTY captures
    `docs/assets/feverbug-help-rewrap-2026-12-17-{help,bench}-{40,80,120}.txt`
    (exit 0, max visible line = width at every size; checklist
    residual updated). Proof: scoped help suites 65/0 temp-HOME;
    full ra offline list 2 chunks temp-HOME 3,898 pass / 3 fail —
    2 pack-inventory temp-HOME env (solo real-HOME 7/0) + 1
    brand-inventory drift (regen follow-up) -> effective 3,901/0
    (slice 22 3,883 + 18 new); anubis full 394 pass / 5 skip / 0
    fail across 42 files. P12.5 checkbox stays OPEN: residuals
    model-prompt identity lines (director call, eval-affecting),
    director eyeball slices 1-23. Next: director eyeball /
    model-prompt identity call — no ungated P12.5 residual left;
    loop then falls to next ROADMAP queue item.
