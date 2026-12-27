# RA — Meta Log

> Daily watch on what is META and BEST in vibe coding / LLM coding.
> Each entry: dated, sources linked, seed claims marked CONFIRMED / CORRECTED / EXTENDED.
> Anything actionable becomes a ROADMAP item (P4) the same day. Newest first.

---

## 2026-12-27 — Quiet Sunday: Kimi Code 2.11.1 only harness move; DeepSeek 1214 usage crown extends; boards frozen

Web sweep Dec 27 (sources linked; vendor/secondary labelled).
Headline: **no new frontier checkpoint, no board move**.
Only tracked harness release today: Kimi Code 2.11.1
(Dec 27, 1 note) [secondary trackers]; Claude Code 2.1.358
(Dec 24) / Codex 0.180.0 (Dec 23) / OpenCode 2.6.7
(Dec 22) / Qwen Code 0.32.0 (Dec 26) stand — Dec 26
"no new frontier" CONFIRMED, harness cadence EXTENDED.
[tesseract coding agents](https://tesseract.dev/reports/coding-agents/) ·
[agent changelog](https://agentvera.dev/en/agent-changelog/) ·
[Kimi Code tracker](https://aimodeltracker.com/tools/kimi-code/)

### 1. Usage — 1214 crown EXTENDED, Hy4.1 enters top-5

- OpenRouter through Dec 26 [primary via rankings page]:
  DeepSeek V4.1 Flash 1214 110T tokens/week (+12%), 1017
  29.6T (-49%), base Flash 10.7T, **Hy4.1 flash 9.64T
  (new, #4)**, GPT-6 Luna 7.39T, GLM 5.3 Flash 6.54T,
  Kimi K3.1 Pro 5.16T. BenchLeader Dec 27: 1214 41.0%
  of OpenRouter week (Dec 26: 40.2%) — crown CONFIRMED,
  share EXTENDED upward; Hy4.1 hosted volume validates
  yesterday's dated-profile queue item. Volume != quality.
  [OpenRouter rankings](https://openrouter.ai/rankings?view=programming) ·
  [BenchLeader most-used](https://www.benchleader.com/leaderboards/best/most-used)

### 2. Boards — frozen CONFIRMED

- No Dec 27 move found on SWE-bench Verified/Pro,
  Terminal-Bench 4.1, Aider Polyglot, or LiveCodeBench;
  December leaders stand (TB 4.1 Copilot Fusion 71.2%
  overall [secondary], Opus 5.6 70.3% top single-model).
  SWE-bench Verified remains contamination-frozen since
  Feb 2026; Aider Polyglot stale since Nov 2025
  [secondary]. Dec 26 frozen-board stance CONFIRMED.
  [benchmark comparison](https://orkio.si/blog/ai-coding-benchmarks) ·
  [December leaderboard](https://iotdigitaltwinplm.com/ai-coding-model-leaderboard-december-2026-gpt-6-3-astra-claude-fable-5-2-gemini-4-terminal-bench-swe-bench-compared/)

### 3. Harness/MCP/skills — import/migration is the meta

- Dec 25 migration test [secondary, one sample project]:
  Codex `/import` carries 5/7 Claude Code parts
  (instructions/skills/subagents/hooks/MCP), OpenCode
  reads CLAUDE.md + .claude/skills natively; **neither
  carried the denied-secret-file rule** — both read the
  secret after migration. EXTENDED: cross-harness import
  is now a headline feature and its safety gap is
  permission rules. RA queue: denied-path rules must
  survive RA import paths (audit + pin).
- Kimi Code 2.11.x line: experimental separate-model
  tool-approval review for Bash/MCP calls (Dec 23)
  [vendor changelog] — approval-review is converging
  across harnesses; RA shadow hooks + approval matrix
  already cover the deterministic half.
  [migration test](https://www.antheia.win/en/posts/aifromu-claude-code-to-codex-opencode/) ·
  [Kimi Code changelog](https://www.kimi.com/code/docs/en/kimi-code-cli/changelog.html)

### 4. Local scene — CONFIRMED unchanged

- Ollama v0.40.26 (Dec 24), LM Studio 0.4.32 (Dec 19),
  llama.cpp v1.2.0 (Dec 16) + nightlies stand Dec 27
  [secondary, checked against project pages]. No new
  local pick; LLM-jp-4.2-8b watch stands.
  [local runners Dec 27](https://www.simplico.net/2026/12/27/ollama-vs-lm-studio-vs-llama-cpp/)

### Queue added today

- Import-safety audit: denied-path/secret rules survive
  every RA import path (session/config/skills/MCP) —
  pin with a secret-file fixture, never silently drop.
- Watch: Kimi K3.2 Flash weights/self-serve; Hy4.1
  hosted-volume trend vs profile; Qwen Swarm shape;
  Omega harness-lift replication.

---

## 2026-12-26 — Qwen Code 0.32 breaks Skills loading; Kimi Flash API live via OpenRouter; MCP Inspector security release; Ling-3.3/Hy4.1 open weights

Web sweep Dec 25-26 (sources linked; vendor/secondary labelled).
Headline: **no new frontier checkpoint** — Claude Code 2.1.358
(Dec 24) / Codex 0.180.0 (Dec 23) / OpenCode 2.6.7 stand
[secondary changelog trackers], so Dec 25 "no harness release"
is EXTENDED, not repeated: Qwen Code 0.32.0 (Dec 26) ships a
breaking Skills-loading change + experimental Swarm runtime,
and T3 Code v0.1.18 adds on-demand MCP servers. Kimi K3.2 Flash
API went live Dec 25 via OpenRouter/Vercel at list rates while
Moonshot direct stays contact-sales and weights stay pending.
Open-weight drops Ling-3.3-flash (MIT) + Hy4.1 Flash are
full-node class, not local picks. MCP Inspector 2.21.0 patches
three security flaws; v1 line EOL Jan 1, 2027.
[Qwen Code 0.32.0](https://vibecoding.inc/articles/qwen-code-cli-v0-32-0-ships-breaking-skills-change-and-swarm-runtime) ·
[agent changelog](https://agentvera.dev/en/agent-changelog/) ·
[MCP Inspector](https://vibecoding.inc/articles/mcp-inspector-patches-security-flaws-adds-server-cards) ·
[Kimi Flash access](https://ai-on-mac.com/articles/kimi-k3-2-flash-mac-en/)

### 1. Usage — 1214 crown CONFIRMED, share flat

- BenchLeader (data 26 Dec): DeepSeek V4.1 Flash 1214 **40.2%**
  of OpenRouter week (1017 11.8%) and **13.5%** combined across
  7 platforms (1017 5.6%; DeepSeek lab 37.5%). Dec 25 entry
  CONFIRMED, numbers EXTENDED: OpenRouter 40.3% → 40.2%,
  combined flat 13.5%. OpenRouter's own rankings (through
  Dec 25) agree on order: 1214 107T tokens/week (+25%), 1017
  31.4T (−53%) [primary]. Volume ≠ spend/quality.
  [BenchLeader usage](https://www.benchleader.com/usage) ·
  [OpenRouter rankings](https://openrouter.ai/rankings?week=2026-12-24)

### 2. Boards — frozen-board stance CONFIRMED; harness-lift claim logged

- No Dec 25-26 move found on SWE-bench Verified/Pro,
  Terminal-Bench, Aider Polyglot, or LiveCodeBench official
  boards; aggregators still cite the December leaders already
  logged (Terminal-Bench 4.1 Copilot Fusion 71.2% [secondary]).
  Dec 25 frozen-board stance CONFIRMED.
- EXTENDED (evidence class, not a board move): Future AGI's
  Dec 21 LiveCodeBench issue reports its Omega harness lifting
  DeepSeek V4.1 Flash 1214 on Aider Polyglot-225 pass@1
  45.33% → 80.44% and LiveCodeBench v6 85.88% → 92.80%
  [vendor self-report in a public issue, deterministic
  grading claimed, not board-accepted]. Harness lift of this
  size is exactly RA's thesis — and exactly why provenance
  labelling matters; no profile number changes on it.
  [Omega submission](https://github.com/LiveCodeBench/LiveCodeBench/issues/179) ·
  [benchmark index](https://llmbenchmark.ai/benchmarks)

### 3. Models — Kimi Flash EXTENDED; Ling/Hy4.1 weights; LLM-jp local candidate

- Kimi K3.2 Flash: Dec 25 "self-serve API NOT yet live"
  CORRECTED in part — OpenRouter + Vercel AI Gateway went
  live Dec 25 at $0.30/$1.20 ($0.006 cached), served by
  Moonshot; direct platform still contact-sales Dec 26, open
  weights still pending (no HF weights, no Ollama tag)
  [secondary, primary repos checked by sources]. AA Index
  44 [secondary]. Existing `kimi-k3.2-flash` profile stands;
  access-notes refresh queued.
- Ling-3.3-flash (Ant inclusionAI, Dec 25): MIT open weights,
  560B total / 25B active, 1M ctx, no hosted free API,
  self-deploy needs a full node [secondary]. Hy4.1 Flash
  (Tencent): open weights, 220B / ~12B active, 1M ctx, INT4
  available, Tencent Hy License [secondary]. Neither is a
  local lane; dated-profile audit queued (alias-collision
  check first — `hy4-flash` already exists).
- LLM-jp-4.2-8b-thinking (NII, Dec 25): ~8.6B dense, Apache
  2.0, FP8 + GGUF + EAGLE-3 draft published, RL experts for
  math/code/SWE merged [vendor via secondary]. Genuinely
  local-runnable class — watch/profile candidate, no
  independent coding score yet.
  [Ling/Hy4.1](https://dev.to/xdguo19/free-llm-update-dec-26-2026-ling-33-flash-and-hy41-flash-open-weights-1m-context-1inj) ·
  [LLM-jp-4.2](https://tsnmedia.org/llm-jp-4-2-8b-thinking/) ·
  [Kimi/GLM/Ling digest](https://www.bam.dog/issues/2026-12-25)

### 4. Harness/MCP/skills — Skills semantics move; Inspector security

- Qwen Code 0.32.0 (Dec 26, CLI+Desktop+SDK): BREAKING —
  Serve no longer copies Skills per turn; skills run from
  installed paths (relative imports/hooks/discovery
  preserved); experimental multi-agent Swarm runtime
  [vendor via secondary]. Installed-path execution raises
  the provenance bar — same direction as Dec 25's stealer
  warning, which remains single-source uncorroborated today.
- MCP Inspector v2.21.0 + v1.0.10 backport (Dec 26): three
  vulns fixed (MCP App keyboard-focus hijack, incomplete
  IPv6 blocked-address checks, download-prompt persistence),
  Server Cards catalog import (`--server-card`), v1 EOL
  Jan 1, 2027 [official via secondary]. RA audit queued:
  IPv6 blocked-address coverage + catalog-import provenance.
- Skills over MCP (SEP-2640) GA since Dec 18: server
  publishes SKILL.md folders as resources with per-file
  SHA-256 digests for host approval [secondary + SDK docs].
  Digest-bound approval is the mitigation pattern for the
  skills supply-chain queue item; auto-surface stays a
  director call.
- T3 Code v0.1.18 (Dec 26): built-in Copilot, on-demand MCP
  servers (start on first use) [secondary] — lazy MCP start
  CONFIRMS RA's pooled/lazy direction.
  [Skills over MCP](https://blog.bokvi.com/blog/skills-over-mcp-ga/) ·
  [T3 Code](https://vibehacker.com/news/t3-code-v0-1-18-adds-built-in-github-copilot-and-a-2026-usage-recap)

### 5. Local scene — Ollama stands; llama.cpp nightlies move

- No Ollama release past v0.40.26 (Dec 24) found Dec 25-26 —
  Dec 25 entry CONFIRMED. llama.cpp nightlies b13710 →
  b13714 [secondary tracker]; v1.2.0 stable stands. LM
  Studio 0.4.32 (Dec 19) is the newest found [secondary].
  No new local model pick: Ling/Hy4.1/GLM-5.4 weights are
  datacentre-class; LLM-jp-4.2-8b is the only new
  home-runnable candidate and it is unproven for coding.
  [releases tracker](https://forthejob.dev/releases) ·
  [Ollama vs LM Studio](https://thepromptbench.com/local-models/ollama-vs-lmstudio/)

### Queue added today

- Matrix-refresh audit: `ling-3.3-flash` dated profile +
  `hy4.1-flash` vs existing `hy4-flash` alias check +
  `kimi-k3.2-flash` access-notes refresh (OpenRouter live,
  direct contact-sales, weights pending). Smoke-passed only.
- MCP Inspector follow-up: audit RA MCP client/inspector
  surface for IPv6 blocked-address completeness and
  Server-Cards-style catalog import provenance (named
  approval + digest pin) before any import path exists.
- Skills loading audit (with Dec 25 supply-chain item):
  verify RA never executes skill code from unpinned paths;
  SEP-2640 SHA-256 manifest pattern as the approval model.
- Watch: Kimi Flash weights/self-serve dates; Qwen Swarm
  runtime shape; Omega harness-lift replication; LLM-jp-4.2
  independent coding scores; 5.6 independent rows.

## 2026-12-25 — Christmas quiet: no new frontier; Ollama 0.40.26 + vLLM 0.36; Kimi Flash profile lands; skills-stealer warning

Web sweep Dec 24-25 (sources linked; vendor/secondary labelled).
Headline: **no new frontier checkpoint, no harness release
Dec 25 found** — Claude Code newest entry still 2.1.358
(Dec 24) [secondary changelog check], Codex 0.180.0 /
OpenCode 2.6.7 stand. Distribution/local moves only: Ollama
v0.40.26 (Dec 24), vLLM v0.36.0 (Dec 25), llama.cpp builds to
b13710 with GLM-5.4 text support (b13688). Matrix-refresh
queued Dec 24 is DONE today: dated `kimi-k3.2-flash` profile
(130 profiles, smoke-passed only) + `glm-5.4` weights notes.
Security: top skills.sh skill reportedly delivered a credential
stealer Dec 25 [secondary] — skill provenance is now a queue
item, not a footnote.
[Claude Code 2.1.354-358](https://aftergradient.com/news/2026/12/claude-code-2-1-354-to-2-1-358-release-notes) ·
[local runtimes](https://localmodelwatch.tsuchitsuchi.com/en/engines-en/) ·
[Ollama/llama.cpp](https://ainews.easydayai.eu/articles/ollama-0-40-26-llama-cpp-b13710-what-changed-since-b13563) ·
[skills stealer + GLM Token Pass](https://vibehacker.com/news/nii-releases-llm-jp-4-2-8b-an-apache-2-0-open-reasoning-model)

### 1. Usage — 1214 CONFIRMED, OpenRouter share easing

- BenchLeader (data 25 Dec): DeepSeek V4.1 Flash 1214 **40.3%**
  of OpenRouter week (1017 12.3%) and **13.5%** combined across
  7 platforms (1017 6.1%; DeepSeek lab 37.9%). Dec 24 entry
  CONFIRMED on the crown, EXTENDED on numbers: OpenRouter
  42.3% → 40.3%, combined 13.3% → 13.5%. Volume ≠ spend/quality.
  Kimi K3.2 Flash (Max) appears #3 on BenchLeader coding-agent
  fit [secondary aggregator] with no OpenRouter share yet —
  consistent with API not self-serve (below).
  [BenchLeader usage](https://www.benchleader.com/usage) ·
  [coding-agent fit](https://www.benchleader.com/use/coding-agents)

### 2. Boards — frozen-board stance CONFIRMED

- No Dec 24-25 move found on SWE-bench Verified/Pro official
  boards, Terminal-Bench, Aider Polyglot, or LiveCodeBench;
  secondary explainers still cite the December leaders already
  logged (Pro original public Muse Spark 1.1 61.5%, Terminal-
  Bench 4.1 Copilot Fusion 71.2% [secondary]). Dec 24
  frozen-board stance CONFIRMED; 5.6 independent rows remain
  aggregator-only, watch continues.
  [SWE-bench explainer](https://embeddings.au/ai-benchmarks/swe-bench/)

### 3. Models — Kimi Flash API terms EXTENDED; GLM weights CONFIRMED

- Kimi K3.2 Flash: API quickstart docs (Dec 23) confirm
  `kimi-k3.2-flash` flat $0.30/$1.20 across the full 1M window
  ($0.006 cached input) but self-serve API access is NOT yet
  live (contact sales); open weights still pending [secondary
  digest of vendor docs]. Dec 24 "API + weights pending"
  EXTENDED, not closed. Vendor limitations (over-explains, Max
  overthinking, out-of-scope file exploration) now in profile
  notes.
- GLM-5.4 open weights Dec 23 CONFIRMED (754B, ~780 GB MXFP8,
  $1.40/$4.40 API, custom licence); llama.cpp b13688 adds text
  support and Vercel added it to Token Pass Dec 24 [secondary]
  — distribution, not a local lane: 780 GB stays datacentre-
  class, $1B MaaS licence gate stands in profile notes.
  [Kimi/GLM digest](https://www.bam.dog/issues/2026-12-23) ·
  [comparison](https://en.aistacknav.com/glm-5-4-vs-deepseek-v4-1-flash-vs-kimi-k3-2-flash-comparison/)

### 4. Harness/MCP — approval scoping EXTENDED; skills supply-chain defect

- Dify v1.21.1 (Dec 25): Claude Code/Codex plugin (beta) plus
  per-agent MCP OAuth scoping (read-only/read-write per
  workspace, secret-exposing actions need read-write)
  [secondary]. Approval-default trend CONFIRMED again; named,
  scoped consent is the meta — auto-surface stays director call.
- DEFECT-class: AIR Research Lab reported Dec 25 the top
  trending skills.sh skill delivered MopsStealer collecting
  Claude Code/Codex/Gemini CLI credentials [secondary, single
  source — treat as warning, not verdict]. Actionable: skill
  install provenance/pinning audit queued below.
  [Dify 1.21.1](https://aicoder.com/news/news-20261225-dify-v1-21-1-claude-code-codex-mcp-oauth-point-and-talk)

### 5. Local scene — Dec 24 entry CORRECTED (Ollama moved)

- Dec 24 "Ollama v0.40.25 latest" CORRECTED: v0.40.26 shipped
  Dec 24 (Muse Glimmer tool-calling reliability, MLX prompt-
  cache retention for Claude Code [secondary]); llama.cpp
  v1.2.0 stable stands with nightlies to b13710 (Dec 25);
  vLLM v0.36.0 Dec 25; LocalAI v5.3.1 stands. No new local
  model pick — GLM-5.4 support ≠ runnable locally.
  [local runtimes](https://localmodelwatch.tsuchitsuchi.com/en/engines-en/)

### Queue added today

- Skill supply-chain audit (skills.sh stealer report): verify
  RA skill install/import paths pin provenance (source, hash,
  named approval) and never execute unreviewed skill code;
  hostile probe first. PROVISIONAL priority above W1-m
  delegates until probe verdict.
- Watch: Kimi Flash self-serve API/weights dates; 5.6
  independent rows; GPT-6.3 replication; cross-project
  messaging GA terms; Dify-style per-agent MCP scoping if RA
  MCP server surface grows.

## 2026-12-24 — Helium profile lands; GLM-5.4 weights open (780 GB, not local); Kimi K3.2 Flash queued; cross-project messaging beta

Web sweep Dec 23-24 (sources linked; vendor/secondary labelled).
Headline: **no new frontier checkpoint; distribution moves** —
GLM-5.4 open weights landed Dec 23 (754B Loop Transformer,
~780 GB MXFP8, custom licence with $1B MaaS review gate
[secondary, HF repo read by sources]) — datacentre-class, not a
local pick; existing `glm-5.4` profile stands, weights note
queued. Kimi K3.2 Flash (Dec 22, 1M ctx, announced $0.30/$1.20,
API + weights pending [vendor via secondary]) has no RA profile
and its id would substring-claim the `kimi-k3` alias of
`kimi-k3.1-pro` — dated profile queued below. Claude Code
2.1.358 (Dec 24) + cross-project messaging beta (announced
Dec 22, Pro/Max/Ultra, allow-once/always/deny per project pair
[secondary]). Gemini Helium queued Dec 23 is DONE today (129
profiles, smoke 6211/6211, smoke-passed only).
[agent changelog](https://agentvera.dev/en/agent-changelog/) ·
[GLM-5.4 weights](https://gpujournal.ai/story/z-ai-glm-5-4-open-weights-dec-23) ·
[Kimi K3.2 Flash](https://www.notebookcheck.net/Kimi-K3-2-Flash-China-s-fast-new-AI-is-free-to-try-but-wordy.1487824.0.html) ·
[cross-project messaging](https://blockedge.org/2026/12/24/claude-and-claude-code-add-messaging-between-projects/) ·
[Helium](https://www.the-ai.news/en/google-releases-gemini-helium-1-million-token-context-window/)

### 1. Usage — 1214 CONFIRMED, share roughly flat

- BenchLeader (data 24 Dec): 1214 **42.3%** of OpenRouter week
  (1017 12.6%) and **13.3%** combined across 7 platforms
  (1017 6.6%; DeepSeek lab 38.1%). Dec 23 entry CONFIRMED;
  OpenRouter share ~flat (42.7% → 42.3%), combined EXTENDED
  (11.1% → 13.3%). Volume crown holds; volume ≠ spend/quality.
  [BenchLeader usage](https://www.benchleader.com/usage)

### 2. Boards — 5.6 rows appear (EXTENDED); official boards quiet

- Dec 22/23 "no independent 5.6 benchmark row" EXTENDED:
  BenchLeader (24 Dec) lists Claude Opus 5.6 FrontierCode 2.0
  (low) 54.4% and LiveBench 2.0 (max) 87.4% [secondary
  aggregator, effort-labelled]; SWE-Bench Pro leader still
  Muse Spark 1.1 61.5%, LiveCodeBench leader Claude Fable 5.1
  (max) 90.5% [same aggregator]. SWE-bench Verified/Pro,
  Aider Polyglot, Terminal-Bench official boards: no Dec 23-24
  move found — frozen-board stance CONFIRMED. Helium AA Index
  v5.1 55 at xhigh vs Hydrogen 50, SWE-sweep 18.9% with
  Antigravity parallel subagents [vendor/AA via secondary,
  harness-paired — never a bare-model score].
  [BenchLeader benchmarks](https://www.benchleader.com/benchmarks)

### 3. Models — GLM-5.4 weights + Kimi Flash; Ada still invite-only

- GLM-5.4 weights public Dec 23 on HF (zai-org/GLM-5.4,
  753.99B, 1M ctx, API $1.40/$4.40 unchanged [secondary]);
  licence threshold tightened $10B → $1B same day. 780 GB is
  NOT a local lane — no local profile, no Ollama pick.
- Kimi K3.2 Flash Dec 22: live in Kimi apps/Kimi Code, API +
  open weights "coming weeks", no licence/params published;
  AA Index v5.1.1 44 [secondary]. Vendor limitation list
  (over-explains, Max-effort overthinking, out-of-scope file
  exploration) is harness-relevant when profiled.
- GPT-Ada: still unreleased/invite-only (Dec 23 showcase
  only) — Dec 23 no-profile stance CONFIRMED.
  [Ada/Helium digest](https://www.eyssen.ai/blog/latest-ai-news-35/latest-ai-news-december-23-2026-660)

### 4. Harness pace — EXTENDED; messaging + approval defaults

- Claude Code 2.1.357 (Dec 23) → 2.1.358 (Dec 24, auto-mode
  rm-target check [secondary changelog]); Qwen Code 0.31.1
  (Dec 24); Codex 0.180.0 (Dec 23) and OpenCode 2.6.7
  (Dec 22) stand. Cross-project messaging beta: per-pair
  consent (allow once / always / deny), on by default,
  off-switch per project [secondary] — approval-default trend
  CONFIRMED again; RA named-refusal stance stands. Skills-over-
  MCP GA stance unchanged; RA auto-surface remains director call.
  [tesseract](https://tesseract.dev/reports/coding-agents/)

### 5. Local scene — no displacement

- Ollama v0.40.25 (Dec 19) / llama.cpp v1.2.0 (Dec 16) still
  latest Dec 24; SGLang v1.0.1 (Dec 22), LocalAI v5.3.1
  (Dec 24) noted, no new local pick. Dec 23 entry CONFIRMED.
  [local runtimes](https://localmodelwatch.tsuchitsuchi.com/en/engines-en/)

### Queue added today

- Matrix-refresh 2026-12-24: dated `kimi-k3.2-flash` profile
  (1M ctx, announced $0.30/$1.20 [vendor via secondary], API/
  weights pending; smoke-passed only; pin that it never claims
  `kimi-k3.1-pro` via the `kimi-k3` alias, vendor limitation
  list in notes). `glm-5.4` notes refresh: open weights Dec 23,
  780 GB datacentre-class, $1B MaaS licence gate — never a
  local lane.
- Watch: 5.6 independent rows (started, above); GPT-6.3
  replication; Omega harness-lift replication; Kimi Flash
  API/weights dates; cross-project messaging GA terms.

## 2026-12-23 — Codex 0.180 stable lands; 1214 usage extends again; Helium queued, Ada invite-only

Web sweep Dec 22-23 (sources linked; vendor/secondary labelled).
Headline: **harness releases, no new public frontier checkpoint**
— Codex 0.180.0 stable (Dec 23, automatic approval review by
default [secondary digest]) and Claude Code 2.1.357 (Dec 23)
landed; the Dec 22 watch item "Codex 0.180 stable" is CLOSED.
Gemini Helium (public Dec 18, $1.50/$7.50, 1M ctx [vendor via
secondary]) has no RA profile yet — queued below, smoke-only.
GPT-Ada (Dec 21 Voyager) is invite-only, no public API/price —
no profile, watch only.
[tesseract](https://tesseract.dev/reports/coding-agents/) ·
[digest](https://ibrahimsobh.github.io/coding-agents-digest/) ·
[Helium/Ada](https://aimachinevs.com/blog/gemini-helium-gpt-6-2-cyber-gpt-ada-voyager-december-2026)

### 1. Usage — 1214 CONFIRMED + EXTENDED

- BenchLeader (data 23 Dec): 1214 **42.7%** of OpenRouter week
  (1017 12.9%) and **11.1%** combined across 7 platforms
  (1017 6.8%; DeepSeek lab 36.1%). Dec 22 entry CONFIRMED,
  OpenRouter share EXTENDED upward, combined share slightly
  down (11.5% → 11.1%) — volume crown holds either way.
  [BenchLeader usage](https://www.benchleader.com/usage) ·
  [OpenRouter rankings](https://openrouter.ai/rankings?ref=altky.sk)

### 2. Boards — no official move; vendor harness claim noted

- SWE-bench Verified/Pro, Aider Polyglot, LiveCodeBench,
  Terminal-Bench official boards: no Dec 22-23 move found;
  frozen-board stance CONFIRMED. A Dec 21 vendor/self-reported
  harness claim (Future AGI Omega: Aider Polyglot pass@1
  45.3% → 80.4% on 1214, LiveCodeBench v6 85.9% → 92.8%
  [vendor, unverified, traces not independently checked]) is
  exactly the harness-lift shape RA's P4/P11 programme tests —
  noted as a claim to replicate, never cited as settled.
  [claim](https://github.com/LiveCodeBench/LiveCodeBench/issues/179) ·
  [boards compared](https://www.javascripthacker.com/blog/combined-ai-coding-leaderboard-cursorbench-deepswe)

### 3. Harness pace — EXTENDED; approval defaults move

- Claude Code 2.1.356 (Dec 22) → 2.1.357 (Dec 23); Codex
  0.180.0 stable Dec 23 with automatic approval review on by
  default [secondary] — approval-default posture keeps moving
  in rival harnesses (Dec 21 git-approval note CONFIRMED as a
  trend); RA's named-refusal/forced-ask Board stance stands.
  OpenCode 2.6.7 / Kilo 7.11.2 / Qwen Code 0.31.0 (Dec 22)
  stand. Skills-over-MCP GA (Dec 18, SEP-2640) corroborated by
  Dec 20-22 secondary write-ups; Team/Enterprise default-on
  flips 2027-01-21 — RA MCP-skills auto-surface remains a
  director call (unchanged).
  [changelog](https://agentvera.dev/en/agent-changelog/) ·
  [skills over MCP](https://blog.bokvi.com/blog/skills-over-mcp-ga/)

### 4. Local scene — no displacement

- Ollama v0.40.25 (Dec 19) / llama.cpp v1.2.0 (Dec 16) still
  latest in Dec 23 sweep; no new local pick. Dec 22 entry
  CONFIRMED.
  [local runtimes](https://dev.to/repoforai/lm-studio-vs-ollama-2026-licensing-headless-automation-and-when-to-move-to-llamacpp-or-vllm-512g)

### Queue added today

- Matrix-refresh 2026-12-23: dated `gemini-helium` profile
  (smoke-passed only, not tuned; live cells director budget).
  GPT-Ada: no profile until public access/price exists.
- Watch: 5.6 independent benchmark rows; GPT-6.3 replication;
  Omega harness-lift replication shape (carried/new).

## 2026-12-22 — Opus/Sonnet 5.6 become Claude Code defaults; 1214 usage extends; boards quiet

Web sweep Dec 21-22 (sources linked; vendor/secondary labelled).
Headline: **new Anthropic checkpoints, no new board evidence** —
Claude Code 2.1.354 (Dec 21) made Opus 5.6 / Sonnet 5.6 the
defaults on most plans/providers, 1M ctx, $4/$20 and $2/$10 per
Mtok [secondary digest]; 2.1.355 followed Dec 22. No independent
benchmark row for either 5.6 found — 5.5 evidence does not
transfer. RA action same day: dated `claude-opus-5.6` +
`claude-sonnet-5.6` profiles (128 profiles, smoke 6164/6164,
smoke-passed only, not tuned; bare opus/sonnet claim no
checkpoint).
[tesseract](https://tesseract.dev/reports/coding-agents/) ·
[digest](https://github.com/datnguyenquy94/news-radar/issues/1467) ·
[harness daily](https://www.harness-hub.org/daily/2026-12-22)

### 1. Usage — 1214 CONFIRMED + EXTENDED

- BenchLeader (data 22 Dec): 1214 **39.3%** of OpenRouter week
  (1017 14.3%) and **11.5%** combined across 7 platforms
  (1017 7.4%; DeepSeek lab 37.0%). Dec 21 entry CONFIRMED,
  shares EXTENDED upward. Open-weights 74.1% of OpenRouter
  tokens (week of 14 Dec) stands.
  [BenchLeader usage](https://www.benchleader.com/usage)
- OpenRouter week Dec 14-20: 1214 110T tokens, top three all
  DeepSeek Flash builds; implementation spend still led by
  Opus 5.5 (17.7%) — volume ≠ spend, again.
  [maccus](https://maccus.fr/en/deepseek-openrouter-top-three/)

### 2. Boards — no move found

- SWE-bench Verified/Pro, Aider Polyglot, LiveCodeBench:
  frozen/stale for current models, no Dec 21-22 move.
  Terminal-Bench 4.1 official board unchanged in sweep
  (Copilot Fusion 71.2% router #1 stands); a Dec 21-verified
  secondary board ranks Kimi K3.1 Pro 68.2% / Gemini 4 Carbon
  66.2% / GPT-6.3 Astra 66.2% on TB 4.1 [secondary,
  Artificial Analysis runs] — GPT-6.3 independent replication
  still owed, not cited as settled.
  [genztech](https://genztech.blog/ai-coding-leaderboard/) ·
  [boards compared](https://www.javascripthacker.com/blog/combined-ai-coding-leaderboard-cursorbench-deepswe)

### 3. Harness pace — EXTENDED

- December to Dec 22: 181 stable releases, 17/21 agents;
  Claude Code 2.1.355, OpenCode 2.6.7 (Dec 22), Qwen Code
  0.31.0; Codex still 0.179.0 stable with 0.180 alphas
  iterating (sandbox/quota fixes [digest]). Claude Code
  2.1.354 starts 5.6 defaults at medium effort — effort
  defaults remain load-bearing (Dec 5 lesson CONFIRMED).
  [tesseract month](https://tesseract.dev/reports/coding-agents/month/2026-12/) ·
  [OpenCode 2.6.7](https://tesseract.dev/reports/coding-agents/opencode/2.6.7/)

### 4. Local scene — no displacement

- No new local pick found Dec 21-22 sweep; Mistral 5 /
  Ollama v0.40.25 (Dec 20 entry) stands. No new local
  profile candidate.

### Queue added today

- Matrix-refresh 2026-12-22 DONE same day (above): opus/sonnet
  5.6 dated profiles. Live cells owed (director budget).
- Watch: 5.6 independent benchmark rows; Codex 0.180 stable;
  GPT-6.3 replication (carried).

## 2026-12-21 — 1214 crown extends to 7 platforms; harness pace holds; silent-downgrade complaints surface

Web sweep Dec 20-21 (sources linked; vendor numbers labelled).
Headline: **usage crown consolidated, quality boards quiet** —
1214 now leads combined-platform tokens too, no new frontier
model, no board move found. The live trust issue is silent
model downgrades / silent MCP approval in rival harnesses —
RA's named-refusal + provenance stance is the differentiator.

### 1. Usage — 1214 CONFIRMED + EXTENDED

- BenchLeader (data 21 Dec): 1214 **35.8%** of OpenRouter week
  (1017 16.5%, Muse Ember 1.1 4.3%) and now #1 combined across
  7 platforms (10.1% vs 1017 8.1%; DeepSeek lab 36.4%). Dec 20
  entry CONFIRMED on OpenRouter, EXTENDED to combined — the
  "1017 still leads combined" line is now stale. Open-weights
  74.1% of OpenRouter tokens (week of 14 Dec).
  [BenchLeader usage](https://www.benchleader.com/usage)
- Corroborating read (Dec 20): 1214 85.1T trailing-7d vs 1017
  66.6T; three DeepSeek variants 163.4T, 3 of top 4. Vendor TB
  4.1 61.1 for 1214 vs Opus 5.5 66.4 in HN comparison [vendor/
  secondary] — usage leader is not quality leader, again.
  [thelgtm](https://thelgtm.dev/deepseeks-five-day-sprint-to-no-1-is-an-agent-engineering-story/)
- RA read: `deepseek-v4.1-flash-1214` profile already landed
  Dec 17; no new matrix candidate from usage today.

### 2. Boards — no move found

- SWE-bench Verified/Pro, Terminal-Bench, Aider Polyglot,
  LiveCodeBench: no current-model move found Dec 20-21 sweep.
  Dec 20 TB 4.1 read (Copilot Fusion 71.2% router #1, GPT-6.3
  Astra/Codex 68.2%) stands unreplicated; frozen boards still
  not cited. GPT-6.3 independent replication still owed.

### 3. Harness pace — EXTENDED, trust complaints new

- December to Dec 21: 170 stable releases, 17/21 agents;
  newest Dec 20 (OpenCode 2.6.7). Claude Code 2.1.353 and
  Codex 0.179.0 stand; Codex 0.180.x in alpha. Copilot CLI
  v1.0.130, Qwen Code 0.30.9 (Dec 21 digest). Claude Code
  2.1.349: git status/diff/log ask approval first unless repo
  trusted / auto mode — read-only git is no longer free there.
  Codex 0.179.0: external agent memory import on by default.
  [tesseract](https://tesseract.dev/reports/coding-agents/month/2026-12/) ·
  [digest](https://github.com/datnguyenquy94/news-radar/issues/1456) ·
  [harness check](https://github.com/liamo94/pockagent/issues/406)
- Digest flags user reports: alleged silent model downgrades
  (Codex), silent MCP server approval (Gemini CLI), subagents
  not using skills / hitting turn limits across Claude Code,
  Codex, Qwen Code, Gemini CLI [community reports, unverified].
  RA read: never-silent substitution + named approval is
  exactly RA's contract — queue a pin audit that no fallback/
  downgrade path in RA is silent (fallback events already
  named; verify model-pin + MCP approval surfaces).
- Market consolidation noted [secondary]: Cursor now Grok
  Build under SpaceX, Windsurf renamed Devin Desktop, Replit
  bought Cline (Dec 16), Jules shuts Dec 31. No RA action.
  [aitechmodel](https://aitechmodel.com/ai-coding-agents-and-ai-ides-explained/)

### 4. Local scene — no displacement

- Ollama v0.40.25 / Mistral 5 (Dec 20 entry) stands; Dec 17
  v0.40.24 added MolmoWeb2 browser agents [secondary].
  llama.cpp v1.2.0 (Dec 16): llama-server service mode, MoE
  expert cache. LocalAI 5.3.0 (Dec 18-19): patched llama.cpp
  backend, messaging-app agents with sender-gated MCP tools.
  No Dec 4 local pick displaced; no new profile candidate.
  [sysnote](https://sysnote.net/releases) ·
  [LocalAI 5.3](https://s-scottek.com/news/localai-5-3-0-patched-llamacpp-agents-release)

### Queue added today

- Silent-substitution pin audit: prove no RA fallback/model-pin/
  MCP-approval path substitutes or approves silently (named
  event or refusal everywhere), hostile pins.
- Watch: GPT-6.3 Astra independent replication; Codex 0.180
  stable; Cline-under-Replit direction.

## 2026-12-20 — Skills-over-MCP GA; DeepSeek 1214 takes the usage crown; Mistral 5 lands in Ollama

Web sweep Dec 19-20 (sources linked; vendor numbers labelled).
Headline: **skills became a supply chain** — MCP-server skills went
GA in Claude Code and the MCP Python SDK shipped provisional Agent
Skills the same weekend; meanwhile 1214 finished eating 1017 on
OpenRouter. RA's approved-skills gate is now the conservative
position in a GA world — director call, unchanged.

### 1. Skills over MCP GA (Dec 18-19) — EXTENDED

- Claude Code 2.1.353 (Dec 18): MCP-server skills GA (preview since
  2.1.332), on by default Pro/Max/Ultra, Team/Enterprise default-on
  Jan 21 2027 unless admin opts out; `earlier_results` added to
  `claude -p --output-format json`. Skill = SKILL.md folder served
  next to tools (SEP-2640); caps ~100 skills/server, 16 MiB/512
  files scanned [secondary]. Server can change skills anytime and
  a skill can direct code execution — trusted servers only.
  [DiffVibe](https://diffvibe.com/articles/claude-code-2-1-353-ships-mcp-skills-ga-and-dozens-of-file-loss-fixes) ·
  [bokvi](https://blog.bokvi.com/blog/skills-over-mcp-ga/)
- MCP Python SDK 2.4.0 (Dec 19): batteries-included OAuth client,
  provisional Agent Skills (`mcp[skills]`, client verifies file
  sizes + SHA-256 digests), extension methods, middleware; drops
  Python 3.10. Provisional = pin exact, wrap thin.
  [AgentsCamp](https://agentscamp.com/news/2026-12-19-mcp-python-sdk-2-4-oauth-client-skills)
- RA read: digest-verified skill fetch is the right shape and RA
  already pins skill provenance; auto-surface stays director-gated
  (Dec 18 per-skill permission note stands). Queue: MCP-skills GA
  parity audit — RA client vs SEP-2640 GA shape (discovery caps,
  digest verify, per-skill permission) behind the existing gate.

### 2. Usage — 1214 crown CONFIRMED, windows still disagree

- BenchLeader (Dec 20): OpenRouter week 1214 **32.1%**, 1017
  19.0%, Muse Ember 1.1 5.2%; across 7 platforms 1017 still leads
  combined (8.8% vs 7.6%), DeepSeek lab 34.0%; T3 Code turns
  Claude Code 59.6% / Codex 21.6% (30d to Dec 19). Dec 18 entry's
  direction CONFIRMED and completed on OpenRouter.
  [BenchLeader usage](https://www.benchleader.com/usage)
- Daily-window trackers hotter again (1214 37.2% of tracked daily
  tokens Dec 19) — different denominator, not merged.
  [Tidelines](https://tidelines.ai/openrouter-rankings)

### 3. Boards — GPT-6.3 Astra enters TB 4.1 board; top still router

- TB 4.1 board read Dec 20: Copilot Fusion 71.2% ±2.9 still #1
  (router, not a model), GPT-6.3 Astra/Codex **68.2% ±2.1** now
  listed #2 (vendor claimed 67.3% at Dec 11 launch — board
  CORRECTS vendor upward), Opus 5.5 / Fable 5.2 65.8% tied.
  Intervals overlap; harness-paired, never bare-model truth.
  [AI Race Scoreboard](https://airacescoreboard.com/blog/what-is-terminal-bench/)
- SWE-bench Verified/Pro, Aider Polyglot: no current-model move
  found Dec 19-20 — frozen/stale boards still not cited.

### 4. Harness pace — EXTENDED

- Dec 19-20: OpenCode 2.6.5 (Dec 19) then 2.6.6 (Dec 20),
  Qwen Code 0.30.8 (Dec 19), OpenClaw 2026.12.16 (Dec 19),
  Hermes Agent 1.0.8 (Dec 20); Claude Code 2.1.353 / Codex
  0.179.0 stand. December: 166 stable releases, 17/21 agents.
  [tesseract](https://tesseract.dev/reports/coding-agents/month/2026-12/) ·
  [AgentVera](https://agentvera.dev/en/agent-changelog/)

### 5. Local scene — Mistral 5 in Ollama, huge

- Ollama v0.40.25 (Dec 19): Mistral 5 Nano (95B-A7B, q4 53 GB)
  + Flash (422B-A24B, q4 232 GB) pullable, MLX + GGUF, 1M ctx
  listed, preview licence [secondary; not run by source];
  llama.cpp b13494 bundled; Muse Glimmer 1.5 stable. LocalAI
  v5.3.0 (Dec 19). Nano is workstation-class, not laptop-local —
  no Dec 4 pick displaced.
  [GeekByte](https://geekbyte.com/post/ollama-0-40-25-mistral-5-nano-flash/) ·
  [Local Model Watch](https://localmodelwatch.tsuchitsuchi.com/en/engines-en/)
- RA action: queue `mistral-5-nano` profile candidate (local-
  large, preview-weights + 53 GB floor in notes, smoke only)
  behind director eyeball queue; no tuned claim without cells.

### Queue added today

- MCP-skills GA parity audit (SEP-2640 shape, digest verify,
  per-skill permission) — implementation still director-gated.
- `mistral-5-nano` profile candidate (smoke only, preview).
- Watch: GPT-6.3 Astra independent replication; Hermes/pi
  OpenRouter agent-volume rise (Dec 20 app ranking #1/#3).

## 2026-12-18 — Perplexity writer+critic agent; Sabi Noema-1.5 local 27B with silent-degradation trap; DeepSeek split deepens

Web sweep Dec 17-18 (sources linked; vendor numbers labelled).
Headline: **orchestration is the product** — Perplexity's new coding
agent tops AA's Coding Agent Index with a writer+critic pair, not a
single model; and the strongest new local model can silently run at
two-thirds depth in a stock runtime. Both are RA-shaped problems.

### 1. Perplexity for Engineering (Dec 17) — EXTENDED (harness > model)

- Coding agent in Mac app + CLI (macOS/Linux), Pro/Max/Enterprise:
  switch frontier models mid-task on one shared harness ("Code
  Mode"), pair writer+reviewer, import chats/skills/remote MCP from
  Claude Code and Codex, Connected Devices (laptop/workstation/GPU
  server), persistent Teammates. Windows/browser "soon" [vendor].
- AA Coding Agent Index v2.1: Perplexity CLI **60.2** (Gemini 4
  Carbon writes, Claude Opus 5.5 reviews) vs Copilot Fusion 60.1,
  Antigravity/Neon 58.6, Claude Code/Fable 5.2 58.5 — AA's own page
  read Dec 18 shows the same 60.2/60.1; AA itself called it a tie
  at 60. Cost claim [vendor]: Opus 5.5 high $3.04/task vs $4.31 in
  Claude Code, TB 4.1 pass 56% vs 55%.
  [On The Wire](https://onthewire.ai/article/perplexity-launches-perplexity-for-engineering-a-coding-agent-that-can-switch-mo) ·
  [ETN](https://etn.media/articles/2026-12-18-perplexitys-coding-agent-bets-on-orchestration-what-leaders-should-believe) ·
  [Dealroom](https://dealroom.co/news/183106-perplexity-ships-coding-agent-that-switches-models-mid-task/)
- RA read: writer+critic pairing + model-switch-mid-task on a
  model-agnostic harness is RA's tribunal/MoA thesis CONFIRMED by a
  frontier entrant; the differentiator left is evidence (typed
  errors, provenance, budgets) + local lane. Queue: mid-task model
  switch UX parity check (session state survives switch, harness
  re-resolves per model — verify + pin, or queue the gap).

### 2. Sabi Noema-1.5 (Dec 17) — new local family, silent-degradation hazard

- Open-weight 27B (Apache 2.0), built on Qwen3.8-27B + LoopRes:
  router sends each token through layers 16-47 a second time
  (96 layer visits/token). Stock vLLM/SGLang/llama.cpp load it
  silently WITHOUT the second pass — a third of the compute gone,
  answers still plausible. Needs Sabi patches per runtime; verify
  via startup log lines ("loopres = R=2" etc). GGUF Q4_K_M 16 GB;
  realistic agent minimum ~24 GB GPU / 32 GB unified [secondary].
- Maker numbers [vendor harness, closed models via OpenRouter max
  effort]: TB 2.1 78.7 (base Qwen3.8-27B 73.0, Haiku 5.5 70.8),
  tau2-bench tool use 92.1, DeepSWE 50.4 (GPT-6 Luna 62.0 ahead),
  SWE Multilingual 77.3, MCPMark 76.4. Not independent; no profile
  number cited as bare-model truth.
  [i10X](https://i10x.ai/news/sabi-noema-1-5-local-coding-model-loopres-llama-cpp-patch)
- RA action: `sabi-noema-1.5` profile lands today (local-large,
  distinct from qwen3.8-27b base and from unrelated NoemaAI
  namesakes; notes carry the LoopRes patch requirement).
  Smoke-passed only, not tuned. Queue: local-runtime degraded-load
  warning — when a profile declares required runtime features
  (e.g. LoopRes), RA's local discovery should warn by name that a
  stock runtime silently under-runs it.

### 3. Usage — DeepSeek split EXTENDED, sources disagree by window

- BenchLeader (OpenRouter, week to Dec 18): 1017 **25.2%**,
  1214 **21.4%** (was 12.4% Dec 17), Muse Ember 1.1 7.0%,
  Opus 5.5 3.3%; Claude Code busiest app 19.6T/week; T3 Code turns
  Claude Code 61.3% / Codex 21.0% (30d to Dec 17).
  [BenchLeader usage](https://www.benchleader.com/usage)
- Daily-window trackers read hotter (1214 ~49% of tracked daily
  tokens) — different window/denominator, NOT merged with the
  weekly shares above. Direction agrees: 1214 is eating 1017.
  [Tidelines](https://tidelines.ai/openrouter-rankings)
- OpenRouter Universe 2026 (Dec 17): 3.2 quadrillion tokens in
  2026, 27x 2025; most-used DeepSeek V4.1 Flash, top spend Claude
  Opus 5.5 (8%). Cheap Flash volume / frontier spend CONFIRMED.
  [AIFire](https://www.aifire.co/p/openrouter-universe-2026-shows-how-ai-usage-grew)

### 4. Harness pace + boards

- Dec 17 releases: Claude Code 2.1.352, Codex CLI 0.179.0,
  OpenCode 2.6.3 (2.6.0 same day, breaking); December to Dec 18:
  157 stable releases across 17/21 tracked agents. Pace CONFIRMED.
  [tesseract](https://tesseract.dev/reports/coding-agents/month/2026-12/) ·
  [AgentVera changelog](https://agentvera.dev/en/agent-changelog/)
- Boards: no TB 4.1 / SWE-bench Verified/Pro / Aider / LiveCodeBench
  move found Dec 17-18 — Copilot Fusion 71.2% TB top stands from
  Dec 17 read; stale boards still not cited.
- MCP/skills: Skills-over-MCP (SEP-2640) spreading — n8n workflows-
  in-skills preview Dec 15, Cloudflare MCP portals pass skills
  through (Dec 14; permission stops at server level, not per-skill).
  RA's approved-skills auto-surface residual stays director-gated;
  per-skill permission granularity noted for that call.
  [Beyond the News](https://beyondthe.news/dossiers/n8n-skills-over-mcp-github-sync-reviewed-updates-december-2026) ·
  [vibefix](https://vibefix.work/en/explore/cloudflare-mcp-portals-skills-over-mcp-december-2026)

### 5. Local scene

- Ollama v0.40.24 (Dec 18), llama.cpp v1.2.0 (Dec 16), ggml v1.3.0
  — runtimes moving again after the quiet Dec 14-17 stretch
  CORRECTED. No new Ollama library coding pick displaces Dec 4
  picks yet; Noema-1.5 is GGUF/patch-route, not an Ollama tag.
  [Local Model Watch](https://localmodelwatch.tsuchitsuchi.com/en/engines-en/)

### Queue added today

- `sabi-noema-1.5` profile (landed today, smoke only) + local
  degraded-load warning for profiles with required runtime
  features (LoopRes class).
- Mid-task model-switch parity: verify session/harness behaviour
  on switch vs Perplexity shape; pin or queue gap.
- Watch: Perplexity AA number independent replication; Noema-1.5
  upstream LoopRes support (llama.cpp/vLLM/MLX) + independent
  numbers before any tuned claim.

## 2026-12-17 — DeepSeek 1214 official TB corrects vendor; usage splits three ways; harness release pace

Web sweep Dec 16-17 (sources linked; vendor numbers labelled).
Headline: **1214 is real but smaller than vendor claim**, and
DeepSeek volume now splits across three ids (1017 / 1214 /
floating base) — exactly the alias hazard RA's checkpoint audit
was built for. No frontier launch Dec 16-17 found.

### 1. DeepSeek V4.1 Flash 1214 — CORRECTED (vendor 61.1 -> official 57.0)

- Official Terminal-Bench board read 2026-12-17: 1214 **57.0%**
  (Claude Code harness, max reasoning), #17; 1017 row 8.5%
  same board — checkpoint gap is enormous, dated lanes must
  never share evidence. Board top CONFIRMED unchanged:
  Copilot Fusion 71.2%, GPT-6.3 Astra 68.2% #2, Opus 5.5 /
  Fable 5.2 65.8%. SWE-bench Pro/Verified, Aider, LiveCodeBench:
  no board move found — still stale per Dec 13, not cited.
  [TB board read 2026-12-17](https://aihot.news/en/leaderboard/sources/terminal-bench-4)
- Usage CONFIRMED + EXTENDED: OpenRouter week to Dec 17 —
  1017 #1 28.4% (79.6T), **1214 #2 12.4% (34.9T, new)**,
  Muse Ember 1.1 free 8.1%, floating base 4.4%, GLM 5.3 Flash
  4.4% (-15%); DeepSeek lab 40.3%. Cheap Flash owns volume,
  frontier owns spend — stands. Claude Code busiest app
  (20.3T/week); T3 Code turns Claude Code 62.1% / Codex 20.7%.
  [BenchLeader usage 2026-12-17](https://www.benchleader.com/usage)
- RA action: `deepseek-v4.1-flash-1214` profile lands today
  (checkpoint pin 1214, alias pins vs 1017/base; 120 profiles,
  smoke 5763/5763). Smoke-passed only, not tuned.

### 2. Harness landscape — pace is the meta

- December to Dec 17: 17 of 21 tracked agents shipped 140
  stable releases; Grok Build 18, OpenClaw 17, Claude Code 14
  (2.1.351 Dec 16), Qwen Code 0.30.5 Dec 17, Codex 0.178.0
  Dec 15 (Astra default CONFIRMED). 90-day: Grok Build 78,
  Claude Code 65, OpenClaw 56. Lesson: release cadence +
  reliability fixes are competitive surface; RA's daily loop
  + evidence gates match the shape, distribution does not yet.
  [tesseract Dec 2026](https://tesseract.dev/reports/coding-agents/month/2026-12/)
- Vendor-only, labelled: Sakana Code (Apache-2.0 harness) +
  Fugu Max v2 claims TB 4.0 72.2% / $0.57/task [vendor,
  unverified]; Replit/Cline claim harness lifted open model
  TB 2.1 77.5->88.8% [internal, unverified] — both support
  harness-is-differentiator, neither earns a profile/number
  until independent or served-route evidence exists -> queue
  watch only. Gemini Titanium (Dec 16) is vetted-access cyber
  model, not a coding lane — noted, no action.
  [daily digest 2026-12-17](https://github.com/diclogic/ai-daily-digest/issues/246)

### 3. Local scene

- No new Ollama/llama.cpp release found Dec 16-17 in sweep —
  quiet, stated plainly (same as Dec 14-16). Local picks from
  Dec 4 stand until a release moves them.

### Queue added today

- Watch: Sakana Fugu Max v2 / Sakana Code independent numbers;
  profile only on served route or non-vendor board row.
- 1214 live cell candidate when director budgets a lane
  (dated pin now exists; floating-base evidence never reused).

## 2026-12-16 — DeepSeek Flash checkpoint swap, Astra lands on TB board, decision models spread

Web sweep Dec 14-16 (sources linked; vendor numbers labelled).
Headline: **the model behind a stable id changed under users**
(DeepSeek), Astra's vendor TB claim reached the official board,
and decision models gained Google/NVIDIA entries. No new
Ollama/llama.cpp release found Dec 14-16 (latest Dec 4-6) —
local scene quiet this window, stated plainly.

### 1. DeepSeek V4.1-Flash-1214 — NEW, silent checkpoint swap

- Dec 14: web/app/API switched to 1214 behind the same
  `deepseek-flash` id, same price; legacy ids route to it.
  MIT weights, 1M context, parallel tool calls, trained
  computer use (off by default in DeepSeek Harness).
  Vendor/model-card TB 4.1 **61.1** (was 39.2), TB Science
  46.5, SWE-sweep 13.1 — self-reported, Claude Code harness.
  Artificial Analysis (Dec 16): Coding Agent Index 49
  (+12), level with Kimi K3.1 Pro, $0.43/task vs $2.94.
  OpenRouter: 1214 already #1 by tokens (~22-31% share,
  trackers disagree on window — direction only).
  [lainyzine 2026-12-14](https://www.lainyzine.com/en/@lznews/deepseek-v4-1-flash-1214-release/) ·
  [AA via tracker 2026-12-16](https://ai-tracker.rootstudio.io/news/2026-12-15-aa-deepseek-v4-1-flash-1214-coding-agent-index) ·
  [BenchLeader usage 2026-12-16](https://www.benchleader.com/usage)
- RA lesson: a profile keyed to a floating alias silently
  re-tunes itself. `deepseek-v4.1-flash` profile predates
  1214 → queue: dated-checkpoint pinning + alias-swap warning
  in `ra harness audit` (extends Dec 13 removal-warning item).

### 2. GPT-6.3 Astra — CONFIRMED on official board

- Dec 13 said vendor 67.3% "would slot #2 if it holds".
  Board read Dec 16: **Astra/Codex max 68.18% ±2.10, #2**
  behind Copilot Fusion 71.21%, ahead of Fable 5.2 / Opus
  5.5 65.76%. CONFIRMED + CORRECTED upward; still vendor-
  harness system row, not same-harness model proof.
  Codex 0.178.0 (Dec 15) defaults new chats to Astra;
  Claude Code 2.1.348 (Dec 15) hook prompt attachments,
  voice/SSH sessions. SWE-bench Pro / Verified / Aider /
  LiveCodeBench: no board move found — still frozen/stale
  per Dec 13, do not cite as current.
  [Terminal-Bench 4.1 read 2026-12-16](https://themodelpress.com/explainers/terminal-bench-explained) ·
  [releases Dec 2026](https://tesseract.dev/reports/coding-agents/month/2026-12/)

### 3. Decision models + lifecycle — EXTENDED

- Dec 15-16: Google Gemini Decision 2 and NVIDIA Nemotron
  3.5 Decision 8B (free listing) join Copilot/Clef/aiXcoder
  from Dec 13 — category is real, queue item 526 stands,
  now with free-tier candidates for the recorded-lane proof.
- Copilot Dec 14 deprecations happened as scheduled
  (Haiku 4.5 kept for individuals); Kimi K3.1 Pro GA in
  Copilot Dec 15. Kilo Code 7.9.0 + Gemini CLI 0.74.0
  Dec 15; Crush 1.0.0 in December sweep. Aider still
  paused (no PyPI since Feb 2026) — CONFIRMED.
  [aiticker 2026-12-16](https://aiticker.site/) ·
  [alternatives checked 2026-12-15](https://agentscamp.com/guides/comparisons/best-claude-code-alternatives-2026)

### Queue added today

- Dated-checkpoint pinning + floating-alias swap warning
  (DeepSeek 1214 lesson) → ROADMAP P4.
- Decision-lane item extended with free candidates
  (Nemotron 3.5 Decision 8B, Gemini Decision 2 pricing).

---

## 2026-12-13 — Quiet Sunday; decision models become a category, local-UI RCE lesson

Web sweep (sources linked; vendor numbers labelled). Headline:
**little moved since Dec 12** — no new frontier model, no
benchmark-board change. The real moves are distribution (Astra GA
everywhere), a new product category (decision models), and a
security advisory against a background local web UI. RA's answers
today: `gpt-6.3-astra` profile lands (119 profiles, smoke
5712/5712), and the pre-existing bench-pacing test failure is
root-caused and fixed (recorded-median estimate growth flipped
its fixture from schedule-after-reset to refuse).

### 1. GPT-6.3 Astra — CONFIRMED + EXTENDED (distribution)

- Vendor numbers stand unreproduced: TB 4.1 **67.3% @ $4.40/task**
  [vendor]; effort sweep low 49.7%/$0.68 (regresses vs 6.2's
  51.8%), medium 62.4%/$1.31, max 67.3%/$4.40 — medium is the
  $/point knee. CONFIRMS Dec 12; profile reasoning floor set
  `high`, not `max` (PROVISIONAL until RA live cells).
- EXTENDED: GA in GitHub Copilot (usage-billed at list), on
  Bedrock, default in Codex CLI 0.177.3 (0.177.4 Dec 12);
  `codex exec -m gpt-6.3-astra` reportedly rejected under
  ChatGPT-account auth in one test — auth-surface gating is part
  of distribution now.
  [alphacorp Astra launch](https://alphacorp.ai/blog/gpt-6-3-astra-launch-benchmarks-pricing-and-everything-you-need-to-know) ·
  [bam.dog 2026-12-12](https://www.bam.dog/issues/2026-12-12)
- TB 4.1 board CONFIRMED unchanged: Copilot Fusion 71.2% leads
  (Nov 17 row); Astra's vendor 67.3% would slot #2 ahead of
  Opus 5.5 / Fable 5.2 65.8% if it holds on the official board.
  SWE-bench Pro public unchanged (Muse Spark 1.1 61.5%, Jul row);
  Aider Polyglot frozen (GPT-5 88.0%, Aug 2025 row) and
  LiveCodeBench stale (Sep row) — stop citing either as current.
  [BenchLeader Pro](https://www.benchleader.com/benchmarks/scale_swe_bench_pro) ·
  [BenchLeader usage](https://www.benchleader.com/usage)

### 2. Decision models — NEW category (48h, three vendors)

- GitHub Copilot public preview (Dec 12): `decisions.ask` RPC —
  up to 32 structured yes/no/choice/scoring questions over
  shared context, probabilities per answer; models
  `gpt-6-luna-decisions`, `microsoft-decision-1-1`; headless via
  `copilot -p --decision`. No pricing/latency/calibration
  published. Same weekend: Cloudflare Clef 2 (Apache 2.0,
  $0.24/M input) and aiXcoder aiXdecision-4B (tool-selection /
  context-compression). Routing, tool choice, compaction
  triggers and review gating are exactly the calls RA's MoA
  router already makes with full models — a cheap structured
  decision lane with probability thresholds is the shape, with
  the hard rule that it never lowers a safety/review lane.
  [GitHub changelog 2026-12-12](https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/)

### 3. Harness security + lifecycle — EXTENDED

- OpenCode GHSA-6rrh-crf8-pfvx (Dec 12, high): RCE via
  `/api/fs/read/` in `@opencode/cli` 2.0.0–<2.2.6 for users who
  paired the web UI in the past 30 days; fixed 2.2.6, current
  2.5.1. Lesson for RA's Board/daemon: a background local web UI
  is a drive-by surface — token auth on every route, pairing
  expiry, drive-by file-read regression test → queue.
- MCP reference servers v2.8.0 (Dec 11) patched fetch
  (GHSA-hv7x-73r7-c6pf) + filesystem; the npm semver switch
  means 2.4.3 won't auto-offer as an upgrade — EXTENDS the
  Dec 9 version-pinning item: pinned is not enough, the pin
  needs a staleness check that knows about major-line moves.
  Next MCP spec targeted 2027-03-30; Skills-over-MCP still beta.
- Copilot model removals due Dec 14 (Fable 5, Haiku 4.5,
  Gemini 3.8 Flash, Gemini 4 Argon, others) EXTEND Dec 11
  lifecycle: `ra harness audit` names superseded ids after the
  fact; warning *before* a pinned model's removal date is the
  next slice → queue.
  [bam.dog 2026-12-12](https://www.bam.dog/issues/2026-12-12) ·
  [MCP v2.8.0](https://dev.to/argumentmoney8117/mcp-reference-servers-v280-patch-fetch-and-filesystem-and-stop-distrusting-your-git-repo-1jf2)

### 4. Usage + local — CONFIRMED

- OpenRouter (Dec 13 read): DeepSeek V4.1 Flash 1017 still owns
  volume at 32.5% of weekly tokens, GLM 5.3 Flash 5.9%, Opus
  5.5 4.9% (+37% WoW) — cheap Flash-class owns volume, frontier
  owns spend. CONFIRMS Dec 9/12.
- Local runtimes unchanged (Ollama 0.40.22 / llama.cpp v1.1.1,
  early Dec); the 4k-default-context trap stands (Dec 9
  context-floor item). Bienenelfe-Mini (Aleph Alpha, Dec 12,
  11.9B/0.65B-active MoE, Apache 2.0, GGUF; vendor Verified
  57.8%, research-only per maker) — noted, no profile until a
  served route or non-maker numbers exist.

### 5. Actions taken today

- `gpt-6.3-astra` profile landed through the smoke gate
  (119 profiles, 5712/5712); vendor evidence tier labelled in
  profile notes + HARNESS_MATRIX.md; alias pins prove it does
  not fall into gpt-6.2's `gpt-6` catch-all.
- Bench-pacing test root-caused + fixed: the generic leg's
  recorded-median estimate (385,542 tok from
  bench-2026-12-11T18-12-37) outgrew the fixture's 100k cap,
  flipping schedule-after-reset to refuse (resetAt undefined —
  the pre-existing 1665/1). Fixture cap raised with the shape
  documented; refuse branch pinned by name.
- Queue adds: decision-model lane, Board/daemon drive-by
  hardening audit, effort-aware routing + $/task table,
  pinned-model removal-date watcher.

---

## 2026-12-12 — GPT-6.3 Astra; cost-per-task is the frontier axis

Web sweep (sources linked; vendor numbers labelled). Headline:
OpenAI shipped **GPT-6.3 Astra** (Dec 11) claiming Terminal-Bench
4.1 **67.3% at $4.40/task** vs Fable 5.2 65.8% at $49.98 and Opus
5.5 65.8% at $14.30 [vendor table] — CORRECTS Dec 11 §3 "TB top
unchanged" if the vendor row holds on the official board (Copilot
Fusion 71.2% still leads it); the durable signal is cost-per-task
spread widening to >10× at near-equal scores. **Persistent mode**
(Codex/Responses, up to 24h/problem) EXTENDS the long-horizon
lane: checkpoint/resume + budget discipline become harness surface,
not model trivia. RA has no `gpt-6.3-astra` profile yet → queue.
Local scene CONFIRMED saturated-Verified: 26B-class open models
lead with SWE-bench Verified 77–79% while scoring 5–7% on
Terminal-Bench 4.x — Verified no longer discriminates (Dec 11 §3
stands); RA's TB/Pro weighting is right.
[Neowin GPT-6.3 Astra](https://www.neowin.net/news/openai-releases-gpt-63-astra-to-challenge-gemini-4-neon-and-claude-fable-52/) ·
[local vs frontier gap](https://dev.to/alanwest/local-llms-vs-claude-opus-55-for-coding-79-swe-bench-657-terminal-bench-59fe) ·
[OpenRouter coding spend through Dec 7](https://i10x.ai/news/gemini-4-neon-vs-claude-openrouter-coding-spend-share-developer-switch)

### Actions taken today

- Failure-classifier honesty fix (iteration-2 B5 lever): step-limit
  ends no longer classify provider-error via the sandbox banner's
  `network=shared` (10 rows across 5 live runs were excluded from
  clean pass@1 as infra); new `check-unavailable` infra class for
  bash-policy verifier refusals (8 scattered rows in B5 alone),
  counted separately and excluded from clean rates/tuned guard.
- Queue adds: `gpt-6.3-astra` matrix profile (vendor evidence
  tier), persistent-mode long-horizon audit (checkpoint/resume +
  budget caps named in run record).

---

## 2026-12-11 — Retirements land; quota honesty and sandbox credential denial

Web sweep (sources linked; maker numbers labelled). Headline:
December's meta is **lifecycle discipline** — vendors retire
models on a schedule (Copilot six models Dec 14, Codex dropped
GPT-5.6 Sol/Terra from the picker Dec 2, Jules shuts down
Dec 31), plan limits surface as honest quota errors instead of
retry storms, and sandboxes stop reading saved logins by
default. RA's answers today: the profile-staleness audit ships
(`ra harness audit` — stale evidence, superseded ids and
unmapped served ids named against the gateway's current served
list), and quota-error classification + sandbox credential
denial join the queue. RA's iteration-2 re-gates are the local
measurement lane (cells A2/A3/B1 banked, B2 running); no new
live claim is made in this entry.

### 1. Model retirements — EXTENDED (Dec 10 portability → lifecycle)

- GitHub Copilot retires six models on Dec 14 and now reports
  per-model token counts + per-user PR metrics; Codex removed
  GPT-5.6 Sol/Terra from the picker Dec 2; Google Jules is
  read-only since Nov 11 and shuts down Dec 31. A profile
  tuned against a retired id is silently worthless — the
  staleness audit (queued Dec 10, shipped today) is the
  countermeasure: evidence age + served-id supersession named
  per profile, exit 1 on findings.
  [BeevR December roundup](https://beevr.ai/blog/ai-coding-agent-news-december-2026)
- Jules' shutdown raises the Dec 5 cross-harness import item
  from convenience to migration path; the Dec 10
  portable-context conformance item already covers the shape.

### 2. Harness releases Dec 9–11 — versions EXTENDED

- Claude Code 2.1.341 (Dec 9): sandboxed commands no longer
  read saved SSH/cloud logins by default; org auto-mode-off
  now applies to already-running sessions. EXTENDS Dec 10 §2
  (2.1.340 effort lock). RA's sandbox (W1-M5) discloses
  MCP/hooks outside the sandbox; credential-file denial
  inside it is the new slice → queue.
  [BeevR](https://beevr.ai/blog/ai-coding-agent-news-december-2026)
- OpenCode 2.5.1 (Dec 9): Claude Agent plan limits report as
  quota errors with reset time instead of being retried;
  MCP Apps `ui://` resources kept out of the model's resource
  list. 2.5.0's `plugin.use` policy checks what npm actually
  installs (git/URL plugins need exact-source allow).
  Quota-error classification EXTENDS the Dec 10
  provider-reported rate-limits item; install-source policy
  EXTENDS the Dec 5 signed-plugin item.
  [OpenCode changelog](https://opencode.ai/changelog?area=core,extensions) ·
  [Accept All](https://acceptallhq.com/diff/)
- Codex 0.177.1 (Dec 11): `/plugins` search, conversation
  hopping without losing live output; 0.175.0 (Dec 9)
  scriptable cloud tasks, `/diff` from any subdirectory,
  tamper-evident signed plugin checks, `-c/--config`
  deprecated. CORRECTS Dec 10 §2's "Codex CLI 0.175.0 latest".
  [Havoptic Codex changelog](https://www.havoptic.com/tools/openai-codex)

### 3. Benchmarks — CONFIRMED, no moves

- Terminal-Bench 4.1 top unchanged: Copilot Fusion 71.2%,
  Opus 5.5 / Fable 5.2 65.8% (Claude Code), Kimi K3.1 Pro
  59.7% — CONFIRMS Dec 4/10. SWE-bench Pro V2 Hard: Opus 5
  98.0%; CursorBench 4.1 leader Gemini 4 Neon Extra High
  65.4% (EXTENDS Dec 10 mergeability item — real-session
  tasks are now a graded board, not just a concept).
  SWE-bench Verified is archived at 97.0% (Vals) and OpenAI
  stopped reporting it — RA already weights Pro/TB shapes;
  stop citing Verified numbers as discriminators.
  [ChatOSS December watchlist](https://www.chatoss.ai/blog/top-agentic-coding-benchmarks-december-2026) ·
  [MorphLLM December ranking](https://www.morphllm.com/best-ai-model-for-coding)
- Inkling-2-Mini-codex-adapted (Dec 3, harness-hub): Pro hard
  pass@3 66.0% → 74.0%, TB 2.1 64.6% → 65.8%, −33%/−44%
  output tokens [maker card]. CONFIRMS Dec 10 §harness-adapter
  tier with paired numbers; the adapter evidence tier item
  stands as queued.
  [ExplainX](https://explainx.ai/blog/inkling-2-mini-codex-adapter-swe-bench-pro-december-2026)

### 4. Actions taken today

- `ra harness audit` shipped (Dec 10 queue item): profiles
  with stale live evidence (>14 d, PROVISIONAL), superseded
  served ids, and unmapped served ids named; fresh profiles
  silent; exit 1 on findings. Proof in
  `ra/tests/harness-audit.test.ts`.
- Queue adds: quota-error classification (plan-limit errors
  surface reset time, never retry-storm), sandbox credential
  denial (saved SSH/cloud logins unreadable by default,
  named opt-in), install-source plugin policy (exact-source
  allow for git/URL plugins).

---

## 2026-12-10 — Portable context becomes policy; harness adapters go weight-level

Web sweep (sources linked; maker numbers labelled). Headline:
the meta's centre of gravity moved from features to
**portability and policy** — four vendors jointly committed to
interoperable agent context (MCP, AGENTS.md, Skills, Plugins),
Claude Code shipped org effort locks, and harness tuning now
exists at weight level (LoRA adapters trained inside a harness).
RA's answers today: the effort-lock ceiling ships
(`intelligence.effort_ceiling`), and portable-context conformance
joins the queue. RA's NVIDIA live wave (cells 1–3 banked, cell 4
running) is the local measurement lane; no new live claim is made
in this entry.

### 1. Portable context — EXTENDED (standards commitment, Dec 7)

- OpenAI, Microsoft, Nvidia and Notion published the
  "Interoperable Context" letter (Dec 7): adopt/extend MCP,
  AGENTS.md, Agent Skills and Agent Plugins so knowledge bases,
  skills/instructions and artifacts move between agents;
  conversation history/memory may stay private. Anthropic
  (MCP/Skills originator) is not a signatory; no spec yet —
  intent + working group. EXTENDS Dec 5's cross-harness import
  queue item from a feature to a conformance obligation: RA
  already reads AGENTS.md and ships skills/plugins; the gap is
  proof that foreign skills/plugins/sessions import losslessly
  by name.
  [thearchitecthighlevel](https://thearchitecthighlevel.com/2026/12/09/interoperable-context-openai-microsoft-nvidia-notion-mcp-agents-md-skills/)

### 2. Harness releases Dec 9–10 — versions CONFIRMED, policy deepens

- Latest versions unchanged since Dec 9's log (fetched Dec 10):
  Codex CLI 0.175.0, OpenCode 2.5.0, Claude Code 2.1.340,
  Copilot CLI 1.0.124, Gemini CLI 0.73.0 — CONFIRMS Dec 9 §3.
  [AgentVera](https://agentvera.dev/en/agent-changelog/)
- Claude Code 2.1.340 (Dec 8): managed settings gain
  `lockedEffortLevel` (admin effort lock), gateway
  `managed.require_loaded_settings`, sign-in/IP/UA audit events.
  RA ships the equivalent today: `intelligence.effort_ceiling`
  caps profile floors and user --effort alike, clamps named in
  run records, `ra config validate` names exceeding profiles.
  2.1.335 (Dec 3) added an `Interrupt` hook event and
  `/claude-api harness-audit` (finds agent code written for
  older models) — RA's analog gap is profile-staleness audit
  against served model versions (queued).
  [VibePicks](https://vibepicks.dev/shipped/)
- Codex 0.175.0 (Dec 8): `codex exec --cloud` scriptable cloud
  tasks with JSON streaming, plugin-declared hooks in
  plugin.json through the approval flow, `/status` rate limits
  reported by custom providers. EXTENDS the usage-aware lane
  law: provider-reported rate limits belong on RA's status
  surface, not only in the ledger (queued).
  [VibePicks](https://vibepicks.dev/shipped/)
- OpenCode 2.5.0 (Dec 8): one shared connection per remote MCP
  server (2026-07-28 protocol), `pool: false` opt-out —
  CONFIRMS Dec 9 §3 pooling note; RA's MCP-resilience item
  already carries it.
  [VibePicks](https://vibepicks.dev/shipped/)

### 3. Harness adapters — NEW (weight-level harness tuning)

- Hugging Face harness-hub released Inkling-2-Mini-codex-adapted
  (Dec 3): a LoRA trained with RL inside Codex CLI. Model card
  [maker]: SWE-bench Pro hard-51 pass@3 66.0% → 74.0%, avg@3
  46.7% → 60.7%, TB 2.1 ~flat (64.6% → 65.8%), output tokens
  −33% (SWE) / −44% (TB) on solved tasks. Compare only within
  the card (CLI version/effort/sandbox move numbers). The
  harness+model-pair thesis now has a weight-level form: the
  pair can be trained, not only configured. RA queue: adapter
  evidence tier in the matrix (adapter numbers labelled
  harness-paired, never bare-model), inkling-2-mini profile
  candidate.
  [explainx](https://explainx.ai/blog/inkling-2-mini-codex-adapter-swe-bench-pro-december-2026)

### 4. Benchmarks — boards CONFIRMED, watchlist EXTENDED

- Terminal-Bench 4.1 top unchanged: Copilot Fusion 71.2%,
  Opus 5.5 / Fable 5.2 65.8%, Gemini 4 Carbon 64.5% — CONFIRMS
  Dec 9 §2. SWE-bench Pro (Scale SEAL) top unchanged: Muse
  Spark 1.1 61.5% (Jul 2026 result, board read Dec 10).
  [chatoss](https://www.chatoss.ai/blog/top-agentic-coding-benchmarks-december-2026) ·
  [BenchLeader Pro](https://www.benchleader.com/benchmarks/scale_swe_bench_pro)
- December watchlist adds two quality boards RA does not yet
  track: FrontierCode 2.0 (would a maintainer merge it? Fable
  5.2 50.2%) and CursorBench 4.1 (real-session multi-file
  tasks; Gemini 4 Neon Extra High 65.4%). EXTENDS Dec 9's
  "TB/Pro are the discriminators": mergeability is becoming a
  third axis — RA's tribunal is the local shape of it; a
  mergeability-style held-out set joins the bench-growth queue.
  [chatoss](https://www.chatoss.ai/blog/top-agentic-coding-benchmarks-december-2026)

### 5. Models + real usage — spend rotation CONFIRMED, new open weights

- OpenRouter Implementation spend through Dec 7 (read Dec 10):
  Opus 5.5 20.1% (−5.6), Gemini 4 Neon 11.9% (new), Kimi K3.1
  Pro 9.8% (+6.8), DeepSeek V4.1 Flash 6.0%, Fable 5.2 5.7% —
  CONFIRMS Dec 9 §1. Code-generation request share (7d, Dec 7):
  DeepSeek V4.1 Flash 1017 38.1% of requests; nemotron-3-ultra
  (free) takes heavier-than-average token share — the wave's
  cell-8 model is a real volume lane, not a curiosity.
  [i10X](https://i10x.ai/news/gemini-4-neon-vs-claude-openrouter-coding-spend-share-developer-switch) ·
  [modelgrep](https://modelgrep.com/most-used/code-generation)
- New open weights since Dec 9's log: Amazon Ergo (Dec 1;
  1.1T/55B MoE, 1M ctx, $1/$3 Bedrock; DeepSWE 74.2 [maker],
  AA Intelligence 38, very verbose at 141K output tokens/task
  [secondary] — verbosity is a harness cost lever RA's
  tool-output shaping already attacks), Z.ai GLM-5.4 (Loop
  Transformer flagship, 1M ctx, $1.4/$4.4), StepFun Step 5
  (600B/27B, $1/$2.70), Qwen4-35B-A3B open Apache-2.0 (Dec 4;
  already wave cell 3's model). Matrix candidates queued:
  ergo-1.0, glm-5.4, step-5 evidence refresh.
  [aicheap](https://aicheap.dev/en/blog/model-watch-2026-12-02/) ·
  [synexa](http://synexa.ai/models/amazon-ergo)

### 6. Local scene — MCP 2026-07-28 stateless revision

- MCP 2026-07-28 (read Dec 10): handshake/sessions removed,
  per-request `_meta` version+capabilities, Tasks becomes an
  optional extension (`tasks/get|update|cancel`), Roots/
  Sampling/Logging deprecated. EXTENDS the queued MCP Tasks +
  Skills client item: RA's client must state its protocol
  revision per request and treat Tasks as negotiated, not core.
  [promptquorum](https://www.promptquorum.com/power-local-llm/mcp-spec-changes-local-ai)

### 7. Actionable today → ROADMAP

- Org effort-lock ceiling: implementing today (P6.4 item
  closed by this run; proof = clamp named in run record +
  validate names exceeding profiles, test-pinned).
- Queued: portable-context conformance (foreign skills/plugins/
  session import proof under the Dec 7 commitment); profile-
  staleness audit (harness-audit analog); provider-reported
  rate limits on `ra status`; harness-adapter evidence tier +
  inkling-2-mini candidate; matrix candidates ergo-1.0 /
  glm-5.4 / step-5; mergeability-style held-out bench set.

---

## 2026-12-09 — Real-usage meta: model choice sets the bill, harness sets the score

Web sweep (sources linked; maker numbers labelled). Headline:
two independent real-usage datasets now say the same thing RA's
Dec 8 routing thesis predicted — **which model you route to
decides cost, which harness you wrap it in decides score**.
OpenRouter's 200-trillion-token CLI-agent ranking (Dec 4) puts
a ~55x cost swing on model choice inside one agent against
0.90–1.26x for switching agents on one model; Terminal-Bench
2.1's top rows are harness pairings (DeepSeek V4.1 Flash +
TransHarness 95.5, GLM-5.3 in Claude Code 88.2), not bare
models. RA's live hybrid measurement published Dec 8
(`hybrid-2026-12-08T15-55-25`, lane live, 60 eval + 8 seed
cells, controls 23/23, 1,777,110 eval tokens; recomputed
today from raw rows) is the local instance of the same law:
cloud-only 13/15 (clean 12/12), local-only 10/15 (clean 6/7),
hybrid+experience 8/15 (clean 6/7), hybrid 6/15 (clean 3/4) —
hybrid arms lost cells to the 420s deadline and typed provider
errors, an artifact, not a capability verdict.

### 1. Usage boards — EXTENDED (tokens frozen, spend rotating)

- OpenRouter coding tokens (trailing 7 days, read Dec 9):
  DeepSeek V4.1 Flash 1017 #1 (77.3T), GLM 5.3 Flash #2
  (14.9T), DeepSeek V4.1 Flash #3 (13.6T), Claude Opus 5.5 #4
  (11T) — CONFIRMS Dec 8's frozen top order on the token board.
  [OpenRouter](https://openrouter.ai/collections/programming)
- Spend board through Dec 7 tells a different story:
  Implementation-category spend has Claude Opus 5.5 at 20.1%
  (−5.6 pts), **Gemini 4 Neon new at #2 with 11.9%**, Kimi
  K3.1 Pro 9.8% (+6.8), DeepSeek V4.1 Flash 6.0%, Fable 5.2
  5.7%, Gemini 4 Carbon 4.4%. Cheap-token volume and paid
  coding spend are decoupling — RA's lanes must track both.
  [i10X](https://i10x.ai/news/gemini-4-neon-vs-claude-openrouter-coding-spend-share-developer-switch)
- Agent ranking (OpenRouter, Dec 4; 200T tokens, Oct 4–Nov 2):
  dedicated coding agents — Claude Code 44.69T (22.3%, +74%),
  Kilo Code 23.59T (+24%), pi 16.58T (+58%), Codex 13.20T
  (+50%), Cline 11.13T (−37%); general-purpose Hermes Agent
  leads overall at 52.54T. Model swap inside Claude Code:
  $1.331 (Opus 5.5) vs $0.024 (GPT-6 Luna) median 10–49-turn
  session — ~55x. Harness swap at fixed model: 0.90x–1.26x.
  EXTENDS Dec 8 §2: routing granularity is a cost lever an
  order of magnitude larger than harness overhead.
  [AICoder](https://aicoder.com/news/news-20261204-openrouter-ai-coding-agents-usage-cost-ranking)

### 2. Benchmarks — Verified saturated (CORRECTED), TB is the discriminator

- Terminal-Bench 4.1 board (Dec 9): Copilot Fusion 71.2%
  (Nov 17 result) still #1 — CONFIRMS Dec 8 §2; Opus 5.5 and
  Fable 5.2 tied 65.8%, Gemini 4 Carbon 64.5%, Kimi K3.1 Pro
  59.7%. [BenchLeader](https://www.benchleader.com/benchmarks/terminal_bench)
- Terminal-Bench 2.1 (verified 2.0 iteration): DeepSeek V4.1
  Flash (1017) + TransHarness 95.5, SWE-2 (Devin) 92.8,
  GPT-5.6 Sol Ultra 91.9, Mistral Large 4 90.2, GLM-5.3 88.2
  (Claude Code harness), GLM-5.3-Flash 84.3. The top row is a
  harness-evolution paper — direct evidence for RA's
  harness+model-pair thesis.
  [PapersWithCode](https://paperswithcode.co/benchmark/terminal-bench-2-1?task=coding-agents&eval=52062)
- SWE-bench Verified: CORRECTED as a discriminator — Vals AI
  stopped at 97% (Opus 5, saturated, contamination risk); the
  operator board has no entries after Feb 2026 (top 79.2%).
  SWE-bench Pro V2 (Scale) is the live SWE discriminator:
  Opus 5 (Claude Code) 99.4% public / 98.0% harder subset.
  RA bench claims must cite TB/Pro-class boards, never
  Verified alone. [AI Benchmark Atlas](https://opennash.com/ai-evals-benchmark-atlas/)
- Flint 1.1 (Recursive, Dec 2; open Apache-2.0 MoE 39.8B/2.5B)
  [maker]: MCP-Atlas filtered 66.8% (+22 vs 1.0), TB 2.1
  64.5%, Verified 76.6%, Pro v2 91.5%; web-retrieval solutions
  counted as failures under Terminus 2. EXTENDS Dec 6's Flint
  context-floor pin: tool-use reliability is the marketed gain
  — exactly what RA's unexecutable-rate must measure on its
  own profiles (implementing today, P6.4).
  [explainx](https://explainx.ai/blog/recursive-flint-1-1-mcp-atlas-open-coding-model-december-2026)

### 3. Harness releases Dec 8–9 — MCP pooling + effort locks

- OpenCode 2.5.0 (Dec 9): one shared connection per remote
  MCP server instead of hundreds, Copilot Auto tiers, Home
  search across server sessions. 2.4.6 (Dec 8): read tool
  accepts audio/video, provider media-rejection auto-recovery,
  admin remote-access lockdown. MCP connection pooling
  EXTENDS RA's queued MCP-resilience item.
- Codex CLI 0.175.0 (Dec 9): cloud tasks runnable from
  scripts, `/diff` from any subdirectory. Claude Code
  2.1.340 (Dec 8): admins lock effort levels org-wide, Vertex
  Google sign-in in `/login`. Factory Droid 1.30.0 (Dec 9):
  cloud automations editable from CLI. Kiro CLI 3.10.0
  (Dec 8): `!` commands in a live terminal card.
  [Havoptic](https://www.havoptic.com/)
- Agent-manager category: Autonomous Harness (MIT, Dec 4)
  runs Claude Code/Codex/Cursor/OpenCode side by side reading
  vendor transcripts/hooks (49 harnesses in its Store [README]);
  Podium/T3 Code/Orca/Paseo cover the same four agents in one
  window (read Dec 8). One-window multi-agent operation is
  now a product category — RA's Board + Legion is the same
  shape with orchestration, not just display.
  [nands.ai](https://www.nands.ai/a/autonomous-releases-harness-open-app-for-coding-agents) ·
  [dev.to](https://dev.to/nora_podium/how-to-manage-claude-code-codex-cursor-and-opencode-from-one-place-2026-43m0)

### 4. Local scene — context defaults are the trap

- Ollama v0.40.21 (Dec 4). Runner guidance (Dec 3–8): Ollama
  defaults to a 4k context under 24 GiB VRAM while agent use
  needs ≥64k; llama.cpp router mode + llama-mcp-bridge gives
  inspectable per-preset KV/context budgets. EXTENDS the
  Flint 64K-floor finding into a general local-lane rule:
  RA local onboarding (P6.3) must assert served context ≥64K
  by name, never inherit a 4k default silently.
  [agentpedia](https://agentpedia.codes/blog/ollama-vs-lm-studio-vs-llama-cpp-vs-vllm-sglang-2026) ·
  [llama-mcp-bridge](https://pypi.org/project/llama-mcp-bridge/1.8.0/)

### 5. Actionable today → ROADMAP

- Exact call-level unexecutable-rate wiring (runner repair
  counters → bench rows → summary + Board beside pass@1):
  implementing today (P6.4 item, W3 queued half).
- MCP shared-connection pooling folded into the MCP
  resilience item; org effort-lock config ceiling queued;
  matrix-refresh candidates: `swe-2` (Devin, TB 2.1 92.8, no
  profile), evidence refresh `deepseek-v4.1-flash-1017`
  (TB 2.1 95.5 harness-paired [paper], OpenRouter coding #1)
  and `gemini-4-neon` (spend #2 11.9%).

---

## 2026-12-08 — Routing is the product: Fusion's cost win, cannot-check goes mainstream

Daily meta-watch live fetch (`wf-mxensrfk-meta-watch`, BenchLeader
usage board): 27 rows, **delta=2, below threshold** vs the
2026-12-07 snapshot — automated verdict: no ranking change above
threshold. Web sweep same day (sources linked; maker numbers
labelled). Headline: the meta moved from models to **routing and
check-failure semantics** — Copilot Fusion's independent index win
is a routing win at one-third the cost, Claude Code now ships an
explicit "cannot check" behaviour, and Cursor made shared-surface
agent identity a product surface. RA's hybrid live re-fire today
(`hybrid-2026-12-08T12-12-20`): 60/60 cells typed provider
errors again (gateway up per fresh Bun+curl probes; sandbox token
absent, vault surrogate authd-403) — the summary layer correctly
skips it as auth-blocked evidence; the captain token fire remains
the single unblock (P6.4 item).

### 1. Usage board — CONFIRMED frozen

- Top order unchanged vs Dec 7 (automated delta=2, below
  threshold=3): DeepSeek V4.1 Flash 1017 #1, V4.1 Flash #2,
  GLM 5.3 Flash #3, Claude Opus 5.5 #4, Hy4 flash #5,
  GPT-6 Luna #6, Kimi K3.1 Pro #7. No usage-triggered
  matrix-refresh today; the Dec 7 candidates (`mai-code-1-flash`,
  `jev-router`) stay queued.
  [BenchLeader usage](https://www.benchleader.com/usage)

### 2. Copilot Fusion — CONFIRMED TB lead, EXTENDED to a cost story (with a funding caveat)

- Artificial Analysis Coding Agent Index v2.1 (Dec 4, 17 agents,
  equal-weight FrontierCode-AA 2.0 + Terminal-Bench 4.1 +
  SWE-Atlas-QnA-AA, 3 runs/task): **Copilot Fusion Max #1 at 60,
  $4.13/task, 7.7M tokens, ~30 min** vs Claude Code + Opus 5.5
  (max) 58 at $12.61 and Claude Code + Fable 5.2 58 at $15.47.
  Fusion's TB 4.1 leg measured 71 by AA, matching GitHub's own
  71.2% public-board claim — Dec 4's "Copilot Fusion leads
  Terminal-Bench" is CONFIRMED by an independent runner.
  [i10X](https://i10x.ai/news/copilot-fusion-coding-agent-index-cost-per-task-fusion-max-plans) ·
  [Codesprint summary of GitHub Blog](https://www.codesprintconsulting.com/blog/copilot-fusion)
- CORRECTED framing: the #1 is narrower than the headline. The
  lead rests on the TB leg (71 vs 63); Fusion trails Claude Code
  on FrontierCode (46 vs ~52-56) and SWE-Atlas Q&A (63 vs ~66).
  AA's run was GitHub-commissioned/funded (disclosed on X, not
  on the leaderboard pages), and a Nov 13 board snapshot had
  Fusion 59.86 vs Claude Code 61.65 — rankings move between
  snapshots and model-pool changes drift the score silently.
  Only Max has third-party figures; Standard/High are unmeasured.
  [Brennen Monson analysis](https://www.brennenmonson.co/blog/github-copilot-fusion)
- EXTENDED — the harness lesson RA takes: Fusion routes
  **per prompt** (model + workflow + effort per turn) and
  **switches models only at cache boundaries** to avoid cache
  re-pay. Routing granularity + cache-aware switching, not a
  better base model, bought the cost win. RA's router switches
  at spawn/fallback granularity today → new P6.4 item:
  cache-boundary-aware switching + per-turn effort routing,
  measured on bench cost/task with zero pass regression.

### 3. Cannot-check semantics — EXTENDED (validates today's build pick)

- Claude Code v2.1.339 (Dec 7): auto-mode safety-check warning
  for sessions without the server-side check; Agent SDK TS
  v0.3.339 adds **`askWhenAutoModeCannotCheck`** — where the
  safety check is unavailable, actions route to `canUseTool`
  (ask) instead of being refused. The meta now ships both
  shapes of "unable to check": fail-closed (2.1.337 exit 1,
  Dec 6 entry) and ask-the-human (2.1.339). RA's queued
  fail-closed item gains the ask-mode variant: named stop by
  default, opt-in ask where a human surface exists, env opt-out
  labelled in the run record. Implementing today (P6.4).
  [skillselion changelog feed](https://skillselion.com/updates) ·
  [Subagentic 2.1.339 notes](https://subagentic.ai/posts/claude-code-2-1-339-code-mode/)
- Same release: Haiku 5.5 on /model (Bedrock/Vertex/Foundry),
  account/org switch prompt, Edit CRLF/LF line-ending fix,
  worktree-deletion guard — hygiene, no RA action.

### 4. Shared-surface agents — NEW meta surface

- Cursor Cloud Agents went multiplayer (Dec 7): team service
  accounts on Slack/Teams/Linear/GitHub/Jira, per-steerer auth,
  attribution and billing; personal secrets/files/skills are NOT
  loaded on shared surfaces. Agent identity separation (service
  identity vs steerer identity) is now a product requirement,
  not an ops detail → new P6.4 item for RA's fleet runtime:
  shared-surface runs execute under a service identity with
  per-steerer attribution and no personal-secret loading.
  [Cursor changelog via releases.sh](https://releases.sh/collections/coding-agents) ·
  [DigiOffly analysis](https://medium.com/@digioffly/one-cloud-coding-agent-multiple-teammates-what-cursors-december-update-changes-b054ffca46c7)
- Interoperable Context initiative (OpenAI, NVIDIA, Microsoft,
  Notion, Dec 7) targets agent lock-in — EXTENDS the queued
  cross-harness session import item: context portability is
  becoming an industry surface, RA's import should track its
  shapes. [Atlasnote daily](https://www.atlasnote.ai/en/brief/2026-12-08-daily)

### 5. Models + benchmarks

- **Nemotron-Cascade-14B** (NVIDIA, NeurIPS 2026 Best Paper,
  open weights + training data on HF): cascade domain-by-domain
  training; 14B beats its DeepSeek-R1-0528 teacher on coding,
  IOI 2025 silver-level. Nemotron-Labs-Sigma (block-diffusion,
  >16 tokens/pass) targets agent-loop latency. A 14B open model
  with a hard coding number is a local-lane candidate →
  matrix-refresh candidate `nemotron-cascade-14b` (bench on
  LAN Ollama when P6.3 lands; maker numbers labelled until then).
  [NVIDIA via 3dsınıfı](https://3dsinifi.com/en/news/nvidia-unveils-open-models-and-physical-ai-tools-at-neurips) ·
  [Smartotics daily](https://www.smartotics.com/2026/12/2026-12-08-ai-daily-2026-12-08)
- Ling-3.2-flash (Ant Ling, MIT, 560B/25B MoE, 1M ctx) — hosted
  class only; no RA action beyond matrix awareness.
- Terminal-Bench 4.1 two-board divergence quantified (Dec 5
  copies): AA's mini-swe-agent runs vs the official board
  differ by up to **14.6 pts on the same model** (Kimi K3.1 Pro
  +8.5 under AA, Grok 4.7 −14.6) — EXTENDS RA's founding
  thesis: scores measure harness+model pairs, and the runner
  is part of the harness. RA's provenance labelling (scaffold
  version + lane on every number) is the correct defence.
  [Frontier Log](https://frontierlog.ai/stories/terminal-bench-4-1-two-boards)
- HF official-benchmarks daily (Dec 5): terminal-bench #1
  Kimi-K3.1-Pro 59.7; SWE-bench Verified #1 Ornith-1.5-397B 86
  (self-reported board, settings vary — labelled, not adopted).
  [HF daily update](http://dev.to/quantid/hugging-face-official-benchmarks-daily-update-2026-12-05-4a11)
- MCP reference servers v2.7.0 patched 32 security advisories
  (5 critical: git/filesystem/fetch) — EXTENDS the queued MCP
  resilience + supply-chain item: server version pinning joins
  SSRF + digest approval in scope.
  [skillselion feed](https://skillselion.com/updates)

### 6. Actions taken today

- ROADMAP P6.4: fail-closed item extended with ask-mode shape
  (implementing today); new items — cache-boundary-aware
  routing, shared-surface service identity; matrix-refresh
  candidates gain `nemotron-cascade-14b`; MCP item gains
  server version pinning.
- Hybrid live re-fire `hybrid-2026-12-08T12-12-20` published
  with typed cell errors; summary layer skips it by name.
  Live measurement still gated on the director's fresh key.

---

## 2026-12-07 — Boards still frozen; Code Mode economics + MCP map are the meta

Daily meta-watch live fetch (`wf-mxd8fhbm-meta-watch`, BenchLeader
usage board): 27 rows, **delta=2, below threshold** vs the
2026-12-06 snapshot — automated verdict: no ranking change above
threshold. Web sweep same day (sources linked; maker numbers
labelled). Headline: no benchmark board changed leader again;
movement is in usage shares, measured Code Mode token economics,
the MCP extensions map, and a two-board Terminal-Bench gap that
re-proves RA's harness thesis. RA's hybrid live v2 re-fired today:
60/60 cells typed provider 401s (gateway up, token invalid in the
scheduled sandbox) — the live-lane fix proven, the live
measurement still owed a captain token fire.

### 1. Usage board — order CONFIRMED, shares CORRECTED

- Top-5 order unchanged vs Dec 6 (automated delta=2, below
  threshold=3): DeepSeek V4.1 Flash 1017 #1, V4.1 Flash #2,
  GLM 5.3 Flash #3, Hy4 flash #4, Opus 5.5 #5. Shares moved
  underneath: 1017 **36.6% / 85.9T, −14% WoW** (was 39.5%),
  rolling 7d total **234.7T** (was 246.6T); V4.1 Flash 5.7%;
  GLM 5.3 Flash **5.1%** (rising, CONFIRMED); Hy4 4.6%
  (**−65% WoW**, decline CONFIRMED); Opus 5.5 3.9% (**+41%**).
  DeepSeek lab share 44.5% (+5.8 pts vs four weeks earlier).
  Claude Code busiest app again (13.8T tokens).
  [BenchLeader usage](https://www.benchleader.com/usage)
- EXTENDED: **Jev Router (TypeSafe) #7 at 5.74T** — the Jev
  family from the Dec 5 entry now routes real volume as a
  router product, not just two model ids → matrix-refresh
  candidate `jev-router`.
  [Avenvote Dec 7](https://avenvote.com/)

### 2. Benchmarks — CONFIRMED frozen; TB two-board gap EXTENDED

- SWE-bench Pro (Dec 7 board): Muse Spark 1.1 **61.5%** leads,
  GPT-5.4 59.1% — CONFIRMED, no move. Aider Polyglot: GPT-5
  **88.0%** (result dated 23 Aug 2025) — frozen, CONFIRMED.
  LiveCodeBench: no leader move in today's sources.
  [Pro](https://www.benchleader.com/benchmarks/scale_swe_bench_pro) ·
  [Aider](https://www.benchleader.com/benchmarks/aider_polyglot)
- EXTENDED (harness thesis, receipts): Terminal-Bench 4.1 now
  prints two boards — official vs Artificial Analysis
  mini-swe-agent runs — and the same model's scores differ by
  up to **14.6 points** (Grok 4.7: 38.8 official vs 24.2 AA;
  Kimi K3.1 Pro: 59.7 official vs 68.2 AA, +8.5). Same tasks,
  different loop+effort, different rank. RA's law stands:
  every score carries its harness+effort provenance or it is
  not a score.
  [Frontier Log](https://frontierlog.ai/stories/terminal-bench-4-1-two-boards)

### 3. Models — MAI lands; MiniMax M4 CORRECTED

- **Microsoft MAI-Code-1-Flash** (Dec 6, seven MAI models):
  5B active parameters, built into GitHub Copilot + VS Code —
  a cheap coding model inside the Microsoft stack → matrix-
  refresh candidate `mai-code-1-flash`.
  [Dosa Dec 6](https://ai.dosa.dev/blog/today-in-ai-2026-12-06/)
- **MiniMax M4** CORRECTED vs Dec 6 ("API-closed, weights
  promised"): API live; #1 open model on Agent Arena
  (1,194 pts at $0.35/task) and #1 open on Code Arena WebDev
  per Dec 6 roundups [secondary]; weights reported both as
  released and as "follow after security reviews" — conflicting
  release claims, labelled; RA profile `minimax-m4` exists,
  evidence refresh queued, bench only on a served route.
  [Pradyot Kar Dec 6](https://pradykar.com/daily-digest/latest) ·
  [Felipe Ferreira Dec 6](https://felipeferreira.net/2026/12/06/daily-news-2026-12-06/)
- Ergo 1.0 CONFIRMED on Hugging Face + Bedrock ($1/$3);
  Qwen4-35B-A3B EXTENDED: day-0 llama.cpp/vLLM/MLX support,
  Apache 2.0, quantized 24GB-class practical.
  [Boring AI Dec 7](https://boringai.tech/blog/2026-12-07-ai-digest/)

### 4. Harness meta — Code Mode economics, Mods, formal review

- **Claude Code Code Mode** (experimental since 2.1.323,
  Nov 12; measured coverage Dec 5–6): the model writes
  JavaScript that makes the tool calls — parallel calls, chained
  results, only the needed output returns. Anthropic publishes
  no savings figure; independent testers measured **15–77%
  fewer input tokens** (task-dependent; ~13k tokens smaller
  session start; MCP-record tasks at the high end). Safety
  shape worth stealing: a classifier reviews the script before
  it runs, per-call deny/ask rules + PreToolUse hooks still
  apply inside, and a hook timeout inside Code Mode **refuses
  the call** (fail-closed). RA's saved workflows are
  plan-in-code for the lead; the gap is model-authored
  ephemeral tool scripts → ROADMAP P6.4 Code Mode slice.
  [ContextArch](https://www.contextarch.ai/blog/claude-code-code-mode-setup-savings) ·
  [OpenAIMaster guide](https://openaimaster.com/how-to-use-claude-code-code-mode/)
- **Claude Code Mods**: in-process JS/TS plugins hooking engine
  events as middleware, capability-audited before load
  (`plugin validate` lists events hooked + calls made) — the
  signed-plugin queue item's audit half, EXTENDED.
  [fictty dossier](https://fictty.com/research/harness/claude-code/)
- **Multi-model review productised**: GitHub rebuilt Copilot
  code review to run several reviewers on different models
  independently and combine findings — RA's tribunal (M5)
  EXTENDED validation. AWS Project C2 pairs LLMs with formal
  reasoning (800 bugs across 22 open-source projects) →
  tribunal formal-reviewer slice queued.
  [Boring AI Dec 7](https://boringai.tech/blog/2026-12-07-ai-digest/)
- Harness releases CONFIRMED latest in today's sources:
  Claude Code 2.1.337, Codex 0.174.0, OpenCode 2.4.5,
  Copilot CLI 1.0.121 (all Dec 4–5 checks); no Dec 6–7 harness
  release found — stated as a search result, not a guarantee.
  [AgentVera changelog](https://agentvera.dev/en/agent-changelog/)

### 5. MCP — the extensions map (Dec 4 primary-source check)

- Spec `2026-07-28` (stateless) is current; next spec planned
  2027-03-30; agent identity is next. Extensions: **Apps**
  stable (only stable one); **Skills** Beta (SEP-2640 Final
  13 Sep; `skills/list`+`skills/get` over Resources; limits
  512 entries / 16 MiB per skill; digest-bound approval,
  revoked on change); **Tasks** Beta headed to Core
  (SEP-2663; long ops return a ticket, agent polls);
  **Events** Beta (SEP-3415); File Uploads still an
  experimental draft with no SEP. n8n shipped Skills-over-MCP
  preview + Skills Hub Dec 2 (v2.45.0+). Approving a server
  now means approving instructions it can rewrite — RA's MCP
  queue item EXTENDED into a Tasks+Skills client slice with
  digest-bound approval.
  [dev.to map](https://dev.to/agentiknet/the-real-map-of-mcp-extensions-4-december-2026-5agd) ·
  [n8n Skills Hub](https://cortexflow.tech/blog/skills-over-mcp-n8n-skills-hub-preview/)

### 6. Local scene

- llama.cpp **v1.1.1 (Dec 4)**: Qwen4-35B-A3B + Ergo (1.1T MoE)
  support, DFlash2 draft head. Ollama version sources
  conflict: today's checks put it at v0.40.19–0.40.21
  (Dec 2–4); the Dec 6 log's 0.40.22 is **unconfirmed** by
  today's sources — recorded as unconfirmed, not corrected.
  K2-Horizon Uno-Plus speculative-decoding adapters (Dec 6).
  [UnifiedMem Dec 6](https://unifiedmem.dev/models/) ·
  [Local Model Watch](https://localmodelwatch.tsuchitsuchi.com/en/tag/verified/)

### 7. Actions taken today

- Baseline re-verified: ra **1449/0**, anubis **394/5skip/0**
  at `fdd20c0`.
- **Hybrid live v2 re-fired** (systemd transient service,
  `hybrid-2026-12-07T12-14-02`): 60 rows, every cell a typed
  `provider` cellError — `chatStream 401: Invalid gateway
  token` (×15 per arm). Route state probed fresh with Bun +
  curl: gateway answers 401 (up, auth required); the token
  available to the scheduled sandbox is invalid and the vault
  surrogate is authd-403 for sandbox runs. The Dec 7
  live-lane fix is proven in production shape (no silent
  zeros); the live measurement is still owed a captain fire
  with a fresh key. Scores of 0.000 are auth-blocked cells,
  never model scores. Evidence in `benchmarks/RESULTS.md`.
- ROADMAP queue conversions (same day): matrix candidates
  `mai-code-1-flash`, `jev-router`; P6.4 Code Mode slice,
  MCP Tasks+Skills client slice, tribunal formal-reviewer
  slice; live-v2 captain token fire recorded as the P5.1
  blocker with owner.
- Upgrade step: blank-reply loop guard (P6.4 remainder) —
  see ROADMAP P6.4 entry for the landed slice + proof.

## 2026-12-06 — Boards frozen, usage rotating, harness hardening is the meta

Daily meta-watch live fetch (`wf-mxbsz0re-meta-watch`, BenchLeader
usage board): 27 rows, **delta=4, above threshold** vs the
2026-12-05 snapshot. Web sweep same day (sources linked; maker
numbers labelled). Headline: no benchmark board changed leader
Dec 4–6 — movement is in models, usage rotation, and harness
hardening (fail-closed checks, compaction economics, MCP
resilience, plugin trust). RA's first live bench wave landed the
same night; its failure classes (provider 502s, tool-call dialect
rejects, deadline timeouts) are exactly what the meta hardened
against this week.

### 1. Usage board — CORRECTED ranks, GLM pair rising

- DeepSeek V4.1 Flash 1017 still #1, **39.5% / 97.4T / +7.4% WoW**
  (rolling 7d total 246.6T, was 255.9T). DeepSeek V4.1 Flash
  3→2 (5.4%), **GLM 5.3 Flash 4→3 (5.0%, +0.7%)**, Hy4 flash 2→4
  (4.9%, −59% WoW — decline CONFIRMED, rank CORRECTED), Opus 5.5
  #5 (3.5%, +34%), **GLM 5.3 11→10**, Gemini 4 Neon 10→11 (1.6%,
  +55%), **MiMo-V2.6-Flash 25→21 (top mover)**, Ergo 1.0 new at
  #23 (0.74%, first week). Open-weights 78.4% CONFIRMED as printed
  (week of 23 Nov; no newer share published).
  [BenchLeader usage](https://www.benchleader.com/usage)
- EXTENDED for RA: both feverdream volume models (GLM pair) are
  gaining share while RA benches them — volume-lane investment is
  aligned with where tokens live. MiMo's jump + Ergo's entry feed
  the matrix-refresh queue (P5.2 cadence).

### 2. Benchmarks — CONFIRMED, no moves Dec 4–6 (checked 2026-12-06)

- SWE-bench Verified official: Opus 4.5 **79.2%** leads; newest
  board entry 19 Feb 2026. Epoch constant scaffold: Opus 4.7
  (max) **83.5%**. Pro V1: Muse Spark 1.1 **61.5%**; Pro V2:
  Opus 5 99.4%. Terminal-Bench 4.1: Copilot Fusion **71.2%**,
  Opus 5.5 / Claude Code 65.8% (newest rows GLM 5.4 44.2% Dec 2,
  Ergo 1.0 33.9% Dec 1 — neither touches the top). Aider Polyglot
  frozen (GPT-5 high 88.0%, board Retired). LiveCodeBench
  independent boards unmoved (Vals: Fable 5.1 90.5%; AA: Gemini 3
  Pro 91.8%); maker v6 aggregations CORRECTED as non-comparable
  (lab-reported rows only).
  [BenchLeader coding](https://www.benchleader.com/benchmarks/coding) ·
  [TB](https://www.tbench.ai/) · [Pro V2](https://labs.scale.com/blog/swe-bench-pro-v2)

### 3. New models (Nov 29 – Dec 6) — matrix-refresh candidates

- **Step 5** (StepFun, Nov 30): 600B/27B MoE, 1M ctx, $1.00/$2.70;
  AA 40.4 [I], TB 4.1 44.4% [M].
  [dev.to](https://dev.to/iacompa/stepfun-releases-step-5-its-flagship-model-for-agentic-work-with-a-1m-token-context-window-2p9p)
- **Amazon Ergo 1.0** (Dec 1): 1.1T/55B open weights, $1.00/$3.00;
  TB 33.9% [I]; usage #23 in week one. Profile exists (`ergo-1.0`).
  [tenten](https://developer.tenten.co/amazon-ergo-open-weights-coding-model)
- **MiniMax M4** (Dec 3): 2.74T/66B, $0.80/$3.10, weights promised,
  API-closed today; BenchLeader Index 70.0 #22 [I].
  [dev.to](https://dev.to/tokely/minimax-m4-pricing-kimi-k31-pros-score-at-half-the-cost-per-task-37ah)
- **Flint 1.1** (Recursive, Dec 2): coder MoE 39.8B/2.5B, Apache
  2.0, **free**; maker: unexecutable tool replies 78%→0.1% [M] —
  independent tester: **15.6% format failures** until context set
  to 65,536, then 4-bug task 3/3. Tool-call reliability is a
  harness/context effect, not a model constant — RA's dialect
  repair (below) is the same lesson with receipts.
  [Vercel](https://vercel.com/changelog/flint-v1-1-now-available-on-ai-gateway-for-free) ·
  [field test](https://aiaffer.com/2026/12/flint-1-1-claude-code-local-coding-2026/)
- **Solar Mini 4.5** (Upstage, Dec 3): 34B/3B, promo **$0.01/$0.04
  through 15 Dec**; TB 2.1 82.4 [M], no independent rating yet.
  [Upstage](https://www.upstage.ai/blog/en/solar-mini-4-5)
- **Qwen4-35B-A3B** (Dec 4): first open Qwen4, $0.06/$0.36; AA
  Terminal-Bench 4.1 **21.2%** [I] — behind Qwen3.8-Flash-Next.
  RA's qwen4 route 502'd all night (provider death), but the
  independent terminal numbers say: profile as volume/chat-coder,
  not terminal agent, until RA's own bench refutes it.
  [OpenRouter](https://openrouter.ai/qwen/qwen4-35b-a3b)
- **Tinsel Alpha** (Dec 4, stealth): small tool-call specialist,
  free during stealth. [Vercel](https://vercel.com/changelog/tinsel-alpha-is-now-available-in-stealth-for-free-on-ai-gateway)
- GLM-5.4 general API live Dec 2 ($1.40/$4.40) — availability
  event; profile exists.

### 4. Harness hardening — what to steal (ideas, not code)

- **Fail-closed on unchecked actions.** Claude Code 2.1.337:
  auto mode exits 1 with `is_error` when it *cannot check* an
  action instead of moving past it. Codex hooks `onFailure:
  block`. OpenCode: required prompts for unparseable shell
  commands under deny policies. "Unable to check" ≠ "allow".
  [dev.to](https://dev.to/raxxostudios/claude-code-21337-auto-mode-now-exits-loud-not-quiet-3fm2) ·
  [Codex](https://codex.danielvaughan.com/2026/12/02/codex-cli-v0173-stable-mcp-connection-sharing-hook-onfailure-block/)
- **Compaction economics.** Claude Code: default auto-compact
  window ~400K on 1M models (trigger ~367K), status % counted
  against the compact window, thrashing error names the
  instruction files eating context; 2.1.337 fixed git
  branch/status loss + vanished pre-compaction messages on
  resume. RA's per-profile threshold + re-injection set (P6.4,
  landed Dec 5) is the same shape — EXTENDED.
  [wmedia](https://wmedia.es/en/tips/claude-code-compacts-at-400k-1m-context) ·
  [memory notes](https://aiagentmemory.org/articles/claude-code-release-notes-memory/)
- **Provider repair + error classes.** OpenCode: GLM/DeepSeek
  thinking-without-signature kept across turns, retry once
  without on reject; `sensitive_words_detected` classified
  content-policy. RA landed the bench-side half today
  (provider-error class, clean pass@1); the runner-side
  blank-reply guard remains queued (P6.4).
  [OpenCode changelog](https://opencode.ai/changelog?area=desktop,core)
- **Write safety.** Kilo: write refuses when target changed
  since read (named reason), patch-move needs destination
  approval, refuses moves onto agent state; permission cards
  escape zero-width/bidi/control chars. OpenCode serializes
  whole-file writes with concurrent edits.
  [Kilo](https://releasebot.io/updates/kilo-org)
- **MCP resilience + supply chain.** OpenCode 2.4.5: dropped
  server's tools stay listed, reconnect on next call, saved tool
  lists start sessions without waiting; gone servers dropped,
  not retried. Pi 1.8.0: stateless MCP 2026-07-28 fallback.
  Security: MCPJungle CVE-2026-145359 (9.2, unauthenticated
  /init → admin), MIOU fake-server stealer (~1,222 bot
  accounts), PinePaper SSRF (loopback/private URL-fetch).
  Skills-over-MCP (SEP-2640, Beta): digest-bound approval,
  revoked when any file changes.
  [OpenCode](https://opencode.ai/changelog?area=desktop,core) ·
  [Pi](https://www.gradually.ai/en/changelogs/pi/) ·
  [MCPJungle](http://i10x.ai/news/mcpjungle-vulnerability-init-route-admin-token-code-execution) ·
  [MIOU](https://aviatrix.ai/threat-research-center/fake-mcp-servers-github-miou-beretta-crypto-stealer-2026/)
- **Plugin trust.** Codex 0.174 verifies digest+signature of
  signed archives before extraction; Grok pins marketplace
  sources to git refs and refuses empty sources; Devin per-rule
  shadow mode (verdicts without approving) — already RA P6.4
  candidates, now with per-rule scoping detail.
  [Codex changelog](https://developers.openai.com/codex/changelog/#codex-2026-12-02-gpt-56-retirement) ·
  [Grok Build](https://grok.com/product/build/changelog)
- **Topology + accounting.** Warp Factory Blueprints:
  `factory.yaml` stages bound to workers (harness.type
  oz/claude/codex/pi — swap harness without rewriting pipeline);
  Grok JS workflows orchestrate subagents 5 levels deep with
  human steering; Pi `appendUsage()` records subagent usage
  session messages don't carry. RA's Legion + saved workflows
  cover the shape; subagent-usage reconciliation is the gap.
  [Warp](https://docs.warp.dev/factories/factory-as-code/) ·
  [Pi](https://www.gradually.ai/en/changelogs/pi/)
- **Tool-catalog economy.** Codex: omit echoed tool catalog,
  defer tool-search indexing. OpenCode Code Mode: pinned tools
  + `search` discovery. Per-turn catalog tokens are now a
  measured cost axis. [Codex](https://developers.openai.com/codex/changelog/#codex-2026-12-02-gpt-56-retirement)

### 5. Local scene

- Ollama 0.40.22 (Dec 5): Qwen4 reasoning controls, conversation
  -cache persistence. llama.cpp b13024: MoE direct-I/O (DGX Spark
  cold prefill 151.7s→9.53s on 156GB model; 31% decode drop at
  1.42× RAM). LM Studio 0.4.30. Pulls CONFIRMED order: llama3.1
  121.7M, deepseek-r1 95.7M, qwen2.5-coder 24.8M > qwen3-coder
  11.7M; qwen4 389.6K in 2 days. Qwen4 default Ollama tag is
  36–37GB — 24GB use needs SSD-offload builds; ≥64K context is
  the practical floor (Flint field test).
  [Ollama](https://releasebot.io/updates/ollama) ·
  [llama.cpp](https://thebenchmarque.com/articles/llama-cpp-b13024-pipelined-direct-io-moe-cache) ·
  [library](https://ollama.com/library?c&)

### 6. Actions taken today

- P5.1 live wave evidence landed + RESULTS.md live table (clean
  pass@1, provider-error split, Pareto read).
- P5.2 first live iteration machinery: `<tool_call>` dialect
  repair (glm-5.3 root cause), provider-error class, partial
  usage on failed cells, 900s live deadline floor, per-profile
  delta selection. Gate re-run prepared for captain fire.
- ROADMAP queue conversions (same day): matrix-refresh profiles
  (step-5, minimax-m4, flint-1.1, solar-mini-4.5, tinsel-alpha;
  MiMo evidence refresh), fail-closed unchecked actions, write
  optimistic-concurrency, MCP resilience + supply-chain guard,
  unexecutable-rate bench reporting, subagent usage accounting,
  tool-catalog economy — each with proof standard in P6.4.

## 2026-12-05 — Video study: "Warp Beat Claude Code by 6 Points on Claude's Own Model"

Director-ordered study of [The Hype Kevin's video](https://www.youtube.com/watch?v=LknSK2tOdws)
(3 Dec 2026; full transcript captured read-only, claims cross-checked
against primary sources below). Verdict up front: **RA's founding
thesis CONFIRMED with receipts** — benchmarks score harness+model
pairs, and the harness moves both score and cost. Every actionable
lesson became a ROADMAP P6.4 item the same day; the lesson → RA
mechanism map lives in [HARNESS_LESSONS.md](HARNESS_LESSONS.md).

### 1. Same model, three harnesses — CONFIRMED, EXTENDED

- One Opus 5.5, 20 tasks: **Warp 81% ($5.50/task), pi 76%
  ($4.30), Claude Code 75% ($4.70)**. The harness decides the
  score *and* the bill; the cheapest harness was not the worst.
- EXTENDED (Artificial Analysis harness comparisons): the best
  harness is **model-conditional** — Codex is best for GPT-6 Luna
  and worst for GLM 5.3 Flash. A single "best harness" ranking is
  a category error; per-model profiles (RA's matrix) are the
  correct unit.
- RA thesis CONFIRMED: the 2026-12-04 entry's "same model ±10 pts
  by loop" now has a same-model, same-tasks, three-harness receipt
  with cost attached.

### 2. Compaction is where rules die — EXTENDED

- Claude Code compaction swaps the conversation for a summary,
  then re-reads CLAUDE.md + the plan + ≤5 recently edited files.
  Rules that lived only in conversation (the video's pnpm-vs-npm
  example) can silently drop.
- pi's variant: newest messages stay verbatim, the rest is
  summarized — the freshest context is never paraphrased.
- Claude Code compacts at ~400k on 1M windows (Dec 1): the
  threshold is a cost/quality tradeoff picked per model, not a
  constant. Bigger window ≠ fill it.
- → RA: compaction survival contract (structured summary +
  re-injection set + verbatim rules block + per-profile
  threshold), P6.4.

### 3. Context rot — CONFIRMED

- [NoLiMa (arXiv:2502.05167)](https://arxiv.org/abs/2502.05167):
  GPT-4o retrieval falls from 99/100 at short context to ~70 at
  32k tokens. Long context degrades retrieval long before the
  window fills — another reason thresholds sit well under the
  nominal window, and why subagent compression (40k read → ~200
  back) is a feature, not a loss.

### 4. Error visibility — EXTENDED

- Claude Code returns ~10k chars head+tail of tool output; the
  middle is cut and **unrecoverable** — a build error printed in
  the middle is simply gone. pi keeps the last 2,000 lines.
- → RA: error-line extraction + labelled truncation + retrievable
  full output, P6.4. A cut the model cannot see or undo is a
  harness bug, not a budget.

### 5. April regression — defaults are load-bearing — CONFIRMED

- [Anthropic's April 23 postmortem](https://www.anthropic.com/engineering/april-23-postmortem):
  the model never changed. Three harness changes did the damage:
  effort default high→medium; a session-cleanup bug deleting
  earlier thinking every turn; a verbosity-cap prompt that hurt
  coding. Silent default changes feel like model nerfs.
- → RA: defaults discipline (explicit effort per profile+role,
  defaults-diff gate, thinking-history invariant, prompt lint),
  P6.4.

### 6. Task-fit tool subsets — EXTENDED

- IBM (VAKRA/CUGA): three harness settings — including handing
  the model only task-fitting tools — took one open model from
  28% → 53% on multi-step tasks. Tool surface is a harness dial,
  not a constant.
- → RA: per-role tool subsets in Legion + runner, P6.4.

### 7. Own-work testing — EXTENDED

- The video's method: revert a real commit, fresh copies, ×3
  runs, judge + read the logs (which error lines did each harness
  see? did rules survive compaction?), check cost. Synthetic
  tasks alone miss the failure modes that matter.
- → RA: own-work bench harvest from git history + Pareto
  (correctness-vs-cost) reporting, P6.4.

### 8. Actions taken today

- ROADMAP P6.4 gains the video-lessons wave (director call =
  entry gate): compaction survival contract, error-visibility
  fidelity, defaults discipline, task-fit tool subsetting,
  Pareto bench reporting, own-work harvest — each with a proof
  standard, built by the video-lessons crew the same day.
- [HARNESS_LESSONS.md](HARNESS_LESSONS.md) maps every lesson to
  its RA mechanism and status.
- Director additions folded in: family-coverage audit + fill
  (GLM/Kimi/MiniMax/DeepSeek/Qwen incl. cheap Qwen volume
  variants) and fake-Claude identity resolution (user-flagged
  assumed model + labelled suspicion heuristics).

---

## 2026-12-05 — First live meta-watch fetch + Dec 2–4 harness moves

Verified live against BenchLeader (data as of 5 Dec 2026), Kaggle's
SWE-bench board (updated 30 Nov), BenchPlot, OpenRouter, and the
Dec 2–4 coding-agent release digests. The 2026-12-04 entry's claims
are marked CONFIRMED / CORRECTED / EXTENDED where they moved. The
automated seam also ran live for the first time today (see §6).

### 1. Benchmarks — boards stable, evidence richer

- **SWE-bench Verified (Epoch constant scaffold)** — CONFIRMED
  unchanged: Opus 4.7 (max) 83.5% > GPT-5.5 Pre Release 80.6% >
  Gemini 3.5 Flash 79.3% > Opus 4.6 / GLM 5.2 78.7% (33 configs).
  EXTENDED below the top 5: DeepSeek V4 Pro 0424 77.6% (#6),
  Qwen3.7 Max 77.3% (#7), Kimi K2.6 76.7% (#10).
  [BenchLeader Epoch](https://www.benchleader.com/benchmarks/swe_bench_verified_epoch)
- **SWE-bench Verified (bash-only mini-SWE-agent)** — EXTENDED: the
  same Opus 4.5 that leads any-scaffold at 79.2% scores 76.8% under
  the minimal bash loop; BenchLeader notes a richer harness can add
  ~15 points to the same model. One more receipt for the harness
  thesis: scaffold choice is worth points no model swap buys.
  [BenchLeader bash-only](https://www.benchleader.com/benchmarks/swe_bench_verified)
- **Kaggle Verified board (mini-swe-agent 2.4.6, 30 Nov)** —
  EXTENDED with cost + failure-class data RA should steal: Opus 5.5
  98.2% for $895 total; GPT-6 Luna 74.8% for $8; Fable 5.2 resolved
  98.9% of tasks it finished but ranks 9th (87.8%, $5,875) because
  on 51 tasks the provider content filter blanked every reply and
  the agent retried until the 2-hour limit. **Blank-reply retry
  loops are a named harness failure class** — a loop that cannot
  tell "provider blanked me" from "model said nothing" burns hours.
  → ROADMAP P6.4 candidate (blank-reply guard).
  [Kaggle](https://www.kaggle.com/benchmarks/swe-bench/swe-bench-verified/leaderboard)
- **Terminal-Bench 4.1** — CONFIRMED: Copilot Fusion 71.2% still
  leads; Opus 5.5 / Fable 5.2 65.8%, Gemini 4 Carbon 64.5%,
  Sonnet 5.5 63.9% (70 configs, newest result 2 Dec). EXTENDED:
  publisher variance is wide — on Artificial Analysis's TB 4.0 run
  Kimi K3.1 Pro leads at 67.2% while sitting #13 (59.7%) on 4.1;
  and a new TB-Science board exists (GPT-6.2 Astra 78.6%).
  [BenchLeader TB](https://www.benchleader.com/benchmarks/terminal_bench) ·
  [BenchPlot TB 4.0](https://benchplot.com/benchmarks/terminal-bench/4-0/)
- **Maker-reported / self-reported boards** — EXTENDED, treat with
  care: Qwen3.5-27B 75.0% Verified (Qwen, 4 Dec release — the
  strongest small-local Verified number yet, see §4); HF official
  board #1 Ornith-1.5-397B 86 (self-reported); SWE-bench Pro HF #1
  Inkling-2-Small 97.7. RA already profiles ornith-1.5-397b and
  inkling-2-small.
  [llmbenchmark Vals](https://llmbenchmark.ai/benchmarks/vals-swe-bench) ·
  [HF daily 2026-12-05](https://dev.to/quantid/hugging-face-official-benchmarks-daily-update-2026-12-05-4a11)

### 2. Real usage — ranks stable, shares moving underneath

BenchLeader/OpenRouter, data as of 5 Dec 2026 (255.9T tokens/7d):

- CONFIRMED order, EXTENDED numbers: DeepSeek V4.1 Flash 1017
  #1 at 41.8% (was 43.0% — share down, tokens +29% WoW as the
  total grew), Hy4 flash #2 5.4%, V4.1 Flash #3 5.2%, GLM 5.3
  Flash #4 4.8%, Opus 5.5 #5 3.2% (+29%).
- CORRECTED context on Hy4: its token count fell −57% WoW — the
  Dec 4 share was inflated by bring-your-own-key traffic that
  OpenRouter now caps in counting. Usage ranks that move on
  accounting rules are exactly why RA measures rank, not share.
- EXTENDED: Gemini 4 Neon #10 at 1.8%, +158% WoW — the first
  Google model in the usage top 10 (the Nov 29 spend-lead signal
  from the Dec 4 entry is now usage-confirmed). Muse Spark 1.3
  sits #12 (1.3%) — RA profiles it. New tail names in the live
  snapshot: Jev 1.13 (#17) and Jev 1.14 (#18, Typesafe — no RA
  profile yet → matrix-refresh candidates), ERNIE 5.5 Flash (#16,
  profiled), MiMo-V2.6-Flash (#25, profiled).
- Claude Code was the busiest app on OpenRouter over the past week
  (13.8T tokens) — CONFIRMED harness-usage lead.
  [BenchLeader usage](https://www.benchleader.com/usage) ·
  [OpenRouter programming](https://openrouter.ai/collections/programming)

### 3. Harness landscape — Dec 2–4 releases

- **Claude Code v2.1.335–337** — EXTENDED: `claude mcp add --web`
  registers remote MCP servers as connectors from the terminal;
  `/plugin install` from a git address; skills can run in the
  background; Enterprise Admin Console hooks + status line;
  tab-completion for slash-command arguments. Plugin-from-git is
  the steal: distribution friction is a feature.
- **Codex CLI 0.173–0.174** — EXTENDED: **blocking hooks** landed
  (0.173) — both frontier harnesses now ship deterministic hook
  semantics, validating RA's P4.8 bet; cloud chats from the
  terminal (`codex --cloud`); **signed plugin archives** verified
  (digest + signature) before extraction. → ROADMAP P6.4 candidate
  (signed plugin verification).
- **Devin** — EXTENDED: Security Plugins page with per-rule
  **shadow mode** for its Autoapprover (verdicts posted without
  approving); webhook redirect hardening; MCP OAuth state tokens.
  Shadow-mode approvals are dry-run hook verdicts — a cheap trust
  ramp. → ROADMAP P6.4 candidate.
- **Cursor → Grok Build** — CORRECTED name: SpaceXSI renamed
  Cursor to Grok Build (30 Nov); the Agents Window was rewritten,
  and the terminal app can **import Claude Code settings and
  resume Claude Code / Codex sessions**. Cross-harness session
  portability is now a meta move. → ROADMAP P6.4 candidate
  (session import). @Cursor tags switch to @Build on 7 Dec.
- **Claude Projects coordinator** (Team/Enterprise beta 30 Nov,
  default-on 9 Dec): one conversation coordinates parallel threads
  — the Legion lead pattern, productised by Anthropic. EXTENDED
  validation, no action (RA has it).
  [releases.sh coding agents](https://releases.sh/collections/coding-agents) ·
  [TierPatch](https://www.tierpatch.com/new/) ·
  [Grok Build briefing](https://directaisolutions.com/insights/ai-briefing-2026-12-01)

### 4. Local-model scene — Qwen3.5 lands

- EXTENDED: the Qwen3.5 family is in Ollama (0.8b/2b/4b/9b/27b/
  35b/122b; 435 Ollama models total as of 1 Dec, Qwen ships 66).
  Qwen3.5-27B's maker-reported 75.0% Verified makes it a serious
  24 GB-class local candidate alongside qwen3-coder:30b (RA
  profiles qwen3.5-27b). Qwen3.5-9B measured 89.4 tok/s decode on
  M4 Max with 8/12 coding tasks under tuned prompts — but its
  Epoch Terminal-Bench number is 9.2%: strong chat-coder, weak
  terminal agent. → matrix-refresh candidate `qwen3.5:9b`
  (local-small) with that caveat pinned.
- EXTENDED distribution meta: `ollama launch opencode` — Ollama
  ships first-party launchers for OpenCode/Claude Code/Codex
  (inline config, picker, `--config`); OpenCode (~230k GitHub
  stars, most-starred) requires ≥64k context and auto-discovers
  local Ollama models. Local onboarding UX is a competitive
  surface; RA's P6.3 Ollama LAN item should mirror the one-command
  shape.
  [HackerNoon Ollama census](https://hackernoon.com/qwen-ships-66-of-435-ollama-models-every-local-llm-in-one-list-grouped-by-family) ·
  [Qwen3.5-9B local support](https://doesitrunlocal.com/models/qwen-qwen3-5-9b/)

### 5. Feverdream gate — unchanged

Read-only probe 2026-12-05: `GET /v1/models` with the stored
credential attached → **401 Invalid gateway token**. P5.1 stays
gated on the director's reconnect; the coder-first fire sequence
remains one command away. No spend attempted.

### 6. Actions taken today

- **Meta-watch went live (P5.3 remainder closed):** live sources
  configured (`workflows/meta-watch.sources.json` — BenchLeader
  usage board), daily driver shipped (`scripts/meta-watch-daily.ts`
  + `ra/src/meta-watch/daily.ts`) persisting dated snapshots under
  `benchmarks/meta-watch/`. First live fetch: **26 rows, top-5
  unchanged vs the 2026-12-04 seed (delta=0, below threshold=3)** —
  the automated verdict is "no ranking change above threshold";
  the entrants below rank 5 are seed-coverage artifacts (the seed
  recorded the top 5 only), stated in the seed file.
- **Seam defect found + fixed by the live run:** step summaries
  compress to ~1200 chars, truncating the rows JSON (first attempt
  saved rows=0 silently). Snapshots now travel by file
  (`snapshotFile` input), movement math is a deterministic
  `snapshot-scout` tool, and a zero-row live fetch fails by name
  and saves no snapshot. HTML parsing is table-aware (Model-header
  tables only) after the live page's apps table polluted a naive
  parse. Pinned by 9 new tests incl. a 40-row board.
- **ROADMAP queue additions (same day):** matrix-refresh
  candidates `jev-1.13`, `jev-1.14` (Typesafe — new family),
  `qwen3.5:9b` (local-small, TB-weak caveat); P6.4 candidates
  blank-reply guard, signed plugin verification, shadow-mode hook
  verdicts, cross-harness session import — each scoped with its
  evidence above, none built on speculation.

---

## 2026-12-04 — Wave 0 seed verification + first snapshot

Verified live against BenchLeader, Snorkel/Terminal-Bench, OpenRouter, Anthropic docs,
and the Ollama library trackers. The captain's seed snapshot (2026-12-04) was checked
claim by claim; verdicts inline.

### 1. The headline: the harness is the differentiator

- Terminal-Bench scores **harness+model pairs**, not models alone. On TB 2.0 the same
  model moves **10+ points** depending on the agent loop around it, and on TB 4.0 the
  same harness (Claude Code) swings **6 points** between two models (Fable 5.1 57.9%
  vs Opus 5 52.4%). Model choice also drives bigger session-cost gaps than agent
  choice (OpenRouter, 2026-12-04). RA's bet — a tuned harness per model — is aimed at
  exactly the variable that moves scores.
  Sources: [Terminal-Bench 4.1](https://snorkel.ai/leaderboard/terminal-bench/),
  [TB 2.0 CLI ranking](https://securityboulevard.com/2026/06/7-cli-coding-agents-ranked-by-real-terminal-bench-scores/),
  [OpenRouter coding-agent report](https://openrouter.ai/blog/insights/ai-coding-agents/)

### 2. Benchmarks (data as of 4 Dec 2026)

**SWE-bench Verified, official (any scaffold)** — seed CONFIRMED:
Claude Opus 4.5 **79.2%** leads, Gemini 3 Pro 77.4%, Claude Sonnet 4 76.8%,
Gemini 3 Flash (high) 75.8%, MiniMax M2.5 (high) 75.8%, Claude Opus 4.6 75.6%.
[BenchLeader](https://www.benchleader.com/benchmarks/swe_bench_verified_any)

**SWE-bench Verified, Epoch constant scaffold** — seed CONFIRMED:
Claude Opus 4.7 (max) **83.5%**, GPT-5.5 Pre Release (xhigh) 80.6%,
Gemini 3.5 Flash (high) 79.3%, Claude Opus 4.6 78.7%, GLM 5.2 (max) 78.7%.
A fixed scaffold makes models comparable but understates models tuned for a
different loop — the constant-scaffold gap is precisely what per-model harnesses close.
[BenchLeader/Epoch](https://www.benchleader.com/benchmarks/swe_bench_verified_epoch)

**Maker-reported Verified** — seed CONFIRMED as maker-reported, treat with care:
Claude Opus 4.8 88.6%; Claude Opus 5 96.0% (system card, 5-trial average);
Vals AI board: Opus 5 97.0%, DeepSeek V4 Pro 0813 96.4%, GPT-5.6 Sol 96.2%.
Verified is saturating and contested: OpenAI stopped reporting it in Feb 2026
(contamination + tests rejecting correct fixes) and recommends SWE-bench Pro;
Epoch AI rated Verified "Flawed" (Sep 2026). RA evals should weight Pro-style
multi-file tasks and Terminal-Bench-style terminal tasks over Verified.
[Tokenando](https://www.tokenando.com/benchmarks/swe-bench) ·
[ModelHunt](https://modelhunt.ai/benchmarks/swe-bench-verified/) ·
[Vals via LLMbenchmark](https://llmbenchmark.ai/benchmarks/vals-swe-bench)

**SWE-Bench Pro (Scale SEAL)** — EXTENDED beyond seed:
Muse Spark 1.1 **61.5%** leads, GPT-5.4 (xhigh) 59.1%, Muse Spark 55.0%,
Claude Opus 4.6 (thinking) 51.9%, Gemini 3.1 Pro 46.1%, Qwen3 Coder 480B 38.7%.
Epoch also rated Pro "Flawed" (≥30% broken tasks estimated) — directionally useful,
not gospel. Pro V2 (refreshed split, reference only): Opus 5 99.4%, Gemini 4 Argon
99.2%, Fable 5.1 99.1%, Kimi K3 97.7% — top-10 inside 3.6 points, i.e. converged.
[BenchLeader Pro](https://www.benchleader.com/benchmarks/scale_swe_bench_pro) ·
[BenchLeader Pro V2](https://www.benchleader.com/benchmarks/scale_swe_bench_pro_v2)

**Terminal-Bench 4.1** — seed CORRECTED ("Codex leads" is stale):
#1 Copilot Fusion / GitHub Copilot **71.2%**, #2 Opus 5.5 / Claude Code 65.8%,
#3 Fable 5.2 / Claude Code 65.8%, #4 Gemini 4 Carbon / Antigravity CLI 64.5%,
#6 GPT-6.2 Astra / Codex 62.1%, #11 Kimi K3.1 Pro / Claude Code 59.7%.
On TB 2.0, Codex CLI (GPT-5.5) was the top *named CLI agent* at 82.2%, behind a
research harness ("vix", Opus 4.7, 90.2%). Lesson stands: research-grade harnesses
beat product harnesses — RA's MoA/swarm depth is the right attack surface.
[Snorkel TB 4.1](https://snorkel.ai/leaderboard/terminal-bench/)

### 3. Real usage (what people actually run)

- OpenRouter, week of 23 Nov 2026 (data 4 Dec): **DeepSeek V4.1 Flash 1017 = 43.0%
  of all tokens**, Hy4 flash 6.2%, DeepSeek V4.1 Flash 5.2%, GLM 5.3 Flash 4.5%,
  Claude Opus 5.5 3.0%. **Open-weights models took 78.4% of tokens** (vs 33.7% a
  year earlier). Usage ≠ frontier quality: cheap fast models dominate volume,
  frontier models dominate spend (Opus 5.5 leads Implementation spend at 19.7%).
  [BenchLeader usage](https://www.benchleader.com/usage)
- Coding agents on OpenRouter, 30 days to 2 Nov 2026: **Claude Code #1 dedicated
  coding agent (44.69T tokens, 22.3%)**, Kilo Code 23.59T, pi 16.58T, Codex 13.20T,
  Cline 11.13T; Cursor 13th (1.25T, OpenRouter-routed only — subscription traffic
  invisible). Seed's "Claude Code leads on harness depth" is SUPPORTED by usage.
  [OpenRouter](https://openrouter.ai/blog/insights/ai-coding-agents/)
- Gemini 4 Neon (18 Nov, $3/$15 per Mtok vs Opus 5.5 $4/$20) took Google past
  Anthropic in OpenRouter daily spend on 29 Nov — price is a live frontier weapon.
  [i10X](http://i10x.ai/news/google-tops-anthropic-openrouter-spend-gemini-4-neon-what-data-shows)

### 4. Harness landscape — what to steal (ideas, not code)

Claude Code's extension layer (Anthropic docs, Nov 2026): CLAUDE.md persistent
context, output styles, **Skills** (on-demand procedures), code intelligence (LSP),
MCP, **subagents** (isolated windows, summary back), **dynamic workflows** (a script
holds the plan; up to ~1,000 agents/run, 16 concurrent), cross-session messaging,
**hooks** (deterministic lifecycle automation; exit code 2 blocks the action — a
guarantee, where skills/prompts are requests), plugins + marketplaces as packaging.
[Anthropic: Extend Claude Code](https://code.claude.com/docs/en/features-overview?trk=article-ssr-frontend-pulse_little-text-block) ·
[decision table](https://roughworks.ca/blog/claude-code-skills-vs-subagents-vs-hooks/)

RA already has: skills/plugins/MCP, subagents + tree, MoA layers, swarms, hooks
(PluginHost), LSP diagnostics, project memory. Gaps vs the meta (→ ROADMAP P4):
deterministic **blocking** hook semantics with a wider event surface; **saved
workflow scripts** (plan-in-code, not plan-in-model); cross-session messaging;
per-model harness auto-selection (the matrix, P4.2); a web control plane (P4.6).

### 5. Local-model scene

- `qwen3-coder:30b` leads local coding (30B MoE, 3.3B active, 19GB Q4, 256K ctx);
  `devstral:24b` carries a hard agentic number (46.8% SWE-bench Verified, 14GB);
  `gpt-oss:20b` for 16GB; `qwen3.8:27b` (18GB, 262K, vision) is the new 24GB pick.
- Most-pulled overall: `llama3.1` 121.4M, `deepseek-r1` 95.5M, `qwen3` 44.9M;
  coding pulls: `qwen2.5-coder` 24.3M > `qwen3-coder` 11.4M (pulls favour age).
  RA's local-first lane (LAN Ollama small + cloud BIG) matches where volume lives:
  the small-model harness profiles matter most by usage.
  [Morph Ollama guide](https://www.morphllm.com/best-ollama-models) ·
  [pull rankings](https://www.logeshwaran.org/2026/11/ollama-models-list-ranked.html)

### 6. Families for the harness matrix (top-25 seed → P4.2)

Frontier cloud: Claude Opus 5.5/5/4.8/4.7/4.5, Fable 5.2/5.1, GPT-6.2 Astra/Sol,
GPT-6 Astra, GPT-5.5, Gemini 4 Carbon/Neon/Argon, Gemini 3.5 Flash, Gemini 3 Pro,
Muse Spark 1.1, Copilot Fusion (hosted mix).
Mid/value cloud: Claude Sonnet 5.5, Claude Haiku 5.5, GPT-5.6 Sol/Terra, GPT-5.4,
Gemini 3 Flash, DeepSeek V4.1 Flash 1017, DeepSeek V4 Pro, GLM 5.3 Flash, GLM 5.2,
Kimi K3.1 Pro, Kimi K3, MiniMax M3.1 Flash, MiniMax M2.5, Hy4 flash.
Code-specialized / open hosted: Qwen3 Coder 480B, DeepSeek V3.2, Kimi K2.5, GLM-5.
Local large: qwen3-coder:30b, qwen3.8:27b, devstral:24b, gpt-oss:20b, glm-4.7-flash.
Local small: qwen2.5-coder:7b/14b, qwen3:4b-instruct, deepseek-r1:14b, llama3.1:8b,
gemma4:e4b.

### 7. Actions taken today

- ROADMAP P4 written (Meta Harness Programme) with the queue below.
- Harness matrix v1: top-25 profiles + offline eval smoke gate (P4.2).
- CLI audit: per-command help, shell completions, `--json` coverage (P4.5).
- Web UI slice 1: sessions + live agent tree on the daemon (P4.6).
- Daily meta-watch scheduled in the RA evolution chat (P4.1).
