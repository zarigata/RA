# RA — Meta Log

> Daily watch on what is META and BEST in vibe coding / LLM coding.
> Each entry: dated, sources linked, seed claims marked CONFIRMED / CORRECTED / EXTENDED.
> Anything actionable becomes a ROADMAP item (P4) the same day. Newest first.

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
