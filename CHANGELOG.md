# Changelog

## Unreleased — P9 Web UI + Native Skills wave 1 — 2026-12-13

Director order: make the web UI very nice for a starter vibe coder AND advanced for AI pros, skills like PromptUp native to RA, many tests. ROADMAP P9.1–P9.8 landed wave 1; director eyeball is the craft gate (crew eyeball provisional).

- **Board starter mode (default)**: "What do you want to build?" composer, template chips, PromptUp "Improve my words" with before/after + plain what-changed list (never silently replaces), plain-language live status, readable result, obvious Stop/Undo, teaching empty states, skills as friendly cards. Run/Stop landed same day (below).
- **Board advanced mode**: all prior Board power reorganised (Band, tree, MoA/swarm, harness+gate+trends, intelligence, lanes, providers, workflows, checkpoints/diffs, sessions) + skills registry + section nav + Ctrl+K command palette. Mode toggle persisted (`ra-board-mode`, `?mode=` override).
- **De-slop craft**: ink/stone/brass elevated, spacing/type scales, contrast computed in test (13 pairs ≥4.5:1 — dim-brown dead), no gradients/glass/emoji (scan-pinned), zero external URLs, reduced-motion, narrow (390px) first-class. Screenshots `docs/assets/ra-board-p9-{starter,advanced}{,-narrow}-2026-12-13.png`.
- **Native skills**: bundled `ra/skills/` (promptup, de-slop, plan-first, test-first, debug-loop, ship-it) + user `~/.ra/skills` + project `.ra/skills`/`.agents/skills`, precedence project > user > bundled, malformed refused by name. `ra skills list|show|run|new`, TUI `/skills` + palette, Board `GET /api/skills`. Design: `docs/SKILLS.md`.
- **PromptUp**: deterministic local-first prompt improvement (goal/context/requirements/constraints/done-when, concrete details preserved verbatim, idempotent, pt/es/fr/de aware) in Board composer, TUI `/promptup` overlay, and `ra promptup` CLI; small-model polish is an injected, sanity-checked option with local fallback.
- **TUI fixes**: onboarding theme step no longer re-asks every launch (stale-snapshot prefs save was wiping `onboarded`; merge-on-save atomic prefs, pinned); Pharaonic muted text 1.47:1 → 4.70:1, all 11 themes ≥4.5:1.
- **Proof**: +175 tests; full suites ra 1846/0 (133 files), anubis 394/5skip/0, harness smoke PASS.
- **TUI parity (P9 queue #2, same day)**: `/promptup` overlay is now a real unified diff (− your words · + improved, hunks, +/− stats) with a scrollable body and accept/keep pinned in-viewport (huge drafts previously pushed the decision off-screen); `/skills` shows a selected-skill detail pane. +3 tests; ra/tests 1866/0 (134 files), anubis 394/5skip/0; screenshots `docs/assets/ra-tui-promptup-diff{,-narrow}-2026-12-13.png`, `ra-tui-skills-detail-2026-12-13.png` (scripted frames, labelled).
- **More bundled skills (P9 queue, same day)**: refactor-safe, review-diff, docs-writer, release-notes, perf-hunt join the bundled catalogue (11 total in `ra/skills/`), each written to the same evidence-gated contract — concrete method, anti-patterns, done criteria, load-bearing rule test-pinned by name. Scoped skills tests 89/0, full ra/tests 1892/0 (137 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-wave2{,-narrow}-2026-12-13.png`.
- **Board transcript viewer (P9 queue, same day)**: starter "Your past conversations" + advanced session Read buttons + Ctrl+K entry open one shared panel — plain You/RA/Setup-note in starter, raw roles/chars in advanced, search + role filter, long-message collapse, Esc/focus-return. `GET /api/session-transcript?id=` redacts secrets (counted, shown) and labels every cap (newest 200 / 20k per message / 400k total); hostile ids 404 by name; textContent-only rendering. +23 tests, full ra/tests 1894/0 (135 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-{starter,starter-narrow,advanced}-2026-12-13.png` (scripted fixture).
- **Board workflow launcher (P9 queue, same day)**: starter "Saved workflows" + advanced Workflows section + Ctrl+K entry. Plan preview in plain words (steps, writes, commands, honest cost class) issues a one-time approval token bound to the plan hash; launch re-checks it — deny/expiry/changed plan run nothing, hostile names 404 by name. Practice (recorded) default, Real (live) explicit (PROVISIONAL); per-tool asks inside live agents park on the page (broker forced `ask` threaded through the workflow runner), Stop, 409 busy across composer+workflows, redacted/capped snapshots. +29 tests (scripted executor, recorded lane), full ra/tests 1923/0 (136 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-workflow-launcher{,-narrow}-2026-12-13.png` (real list + preview, nothing launched).
- **PromptUp per-project memory (P9 queue, same day)**: project-root `AGENTS.md` (else `RA.md`) conventions fold into the improved brief under a labelled heading with a teaching note quoting each added line — CLI (`ra promptup [--cwd DIR] [--no-project]`), Board composer, TUI `/promptup`. Deterministic extraction + relevance ranking (≤6 rules), secrets vibeguard-redacted before inclusion, huge/binary/malformed files capped or skipped by name, user-words-win conflicts noted, `..` root traversal refused, idempotent. +21 tests, full ra/tests 1965/0, anubis 394/5skip/0; screenshots `docs/assets/ra-board-promptup-project{,-narrow}-2026-12-13.png` (fixture project, fake secret redacted in-frame). A/B evidence vs raw prompts split to its own queue item — needs a director-approved live lane, no simulated numbers.
- **Skills URL import (P9 queue, same day)**: `ra skills import <https-url> [--project] [--force] [--yes]` fetches one `SKILL.md` with hash-before-install — plan (name, description, redacted source + final URL, bytes, sha256) printed before TTY confirmation or `--yes`; non-TTY without `--yes` installs nothing. Https only (http loopback), credential URLs refused, ≤5 manual redirects with no downgrade/loop, 256 KiB cap while streaming, 15 s timeout, archives refused by extension and magic bytes, query strings redacted in plan/errors/provenance, no silent update channel (shared collision rule). +31 tests (mock fetcher + loopback CLI), full ra/tests 2023/0 (142 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-url-import-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (loopback fixture, fake signed query redacted in-frame).
- **Skills import + usage telemetry (P9 queue, same day)**: `ra skills import <dir|SKILL.md> [--project] [--force]` — validate-then-install (hostile sources refused by name, nothing half-installed; collisions need `--force` and name what shadows what; scripts inert + untrusted-labelled; provenance manifest with per-file sha256 and tamper flags shown in CLI + Board). Real usage counts only (`~/.ra/skill-usage.jsonl`, cli/agent/slash surfaces, opt-out `RA_NO_TELEMETRY=1`) on Board cards/registry and CLI list/show; never-used is a teaching empty. URL import refused by name, queued with reason. +27 tests, full ra/tests 1992/0 (141 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-import-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture import, real CLI-run counts).
- **Starter result/status/undo plain-words (P9 queue, 2026-12-14)**: starter Latest result title, Working-now task (server + SSE client via precomputed `starterActiveTask`), and undo-point file lists (result card + undo panel) now show plain task titles and plain file names only — "index.html, a private file, style.css, menu.html, and 1 more" — never raw paths; secret-looking names (`.env`, `*token*`, key files) read "a private file", huge names capped, honest "and N more"; advanced keeps raw paths. +6 tests, full ra/tests 2145 tests (2144 pass + 1 contention timeout flake, settled rerun 19/0), anubis 394/5skip/0; screenshots `docs/assets/ra-board-result-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture checkpoint + scripted running node, labelled).
- **Starter transcript message heads plain-words (P9 queue, same day)**: starter message heads read "yesterday at 2:49 am · 9 words" (plain time + real word count, server-precomputed; invalid time reads "no time saved", empty message labelled); advanced keeps ISO timestamp + char count. +5 tests, full ra/tests 2139/0 (146 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-head-{starter,starter-narrow,advanced}-2026-12-13.png` (fixture session).
- **Starter transcript meta plain-words (P9 queue, same day)**: starter "Your past conversations" meta reads "in bakery · yesterday · 4 messages" (plain project name + date words via `ra/src/server/plain-words.ts`, server-precomputed; title fallback and transcript-panel meta plain too; starter Recent work path-like titles/date words fixed in the same pass). Home folder never leaks the username, secret-looking folder names read "a private folder", root/missing reads "no project folder"; advanced keeps raw path + ISO timestamps. +19 tests, full ra/tests 2134/0 (146 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-transcript-meta-{starter,starter-panel,starter-narrow,advanced}-2026-12-13.png` (fixture sessions).
- **Skill removal (P9 queue, same day)**: `ra skills remove <name> [--project] [--yes]` + Board **Remove…** on starter cards/advanced registry + Ctrl+K "Remove a skill" — plan/preview names every other copy (removing the visible copy reveals the one underneath, stated before confirm; hidden-copy removal leaves the visible copy unchanged), provenance + tamper flags + real usage shown, usage history kept and labelled. One-time token (10-min, bound name+origin+folder+content identity); deny/expire/changed/replay/busy remove nothing. Bundled refused by name; compat folders refused by name with path (PROVISIONAL — RA only deletes from its own `.ra/skills` folders); symlinked skill folders refused, never followed; hostile names exact-matched, never treated as paths; client never names a path; exactly one folder deleted. Starter plain words, advanced raw path/origin/sha256. +39 tests, full ra/tests 2115/0 (146 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-remove-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture preview, nothing removed).
- **Board "Add a skill" (P9 queue, same day)**: starter + advanced + Ctrl+K skill import — paste a SKILL.md or give an https link, plain-words preview (name, what it does, origin, short sha256, collision/untrusted/secret warnings), one-time token installs exactly the previewed bytes (URL bytes cached at preview, never re-fetched; deny/expire/changed/replay install nothing). Client never names a path; collision needs a checkbox naming what it replaces plus force re-preview; CLI validators reused unweakened; secrets redacted before display; busy 409. +25 tests, full ra/tests 2076/0 (144 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-skills-import-ui-{starter,starter-narrow,advanced,advanced-narrow}-2026-12-13.png` (fixture preview, nothing installed).
- **Board undo wired (P9 queue, same day)**: starter Undo + advanced latest-checkpoint undo + Ctrl+K "Undo the last change" — live preview in plain words (per-file will-go-back/already-matches/created-will-be-removed/saved-copy-missing/refused, real +/− line counts, edits-since-save warning) issuing a one-time confirm token bound to the checkpoint + file hashes (10-min expiry); changed/stale/expired/replayed/denied restores nothing, busy Board job refuses 409. Checkpoint manifest hardened for Board and CLI alike (traversal/absolute/symlink/hostile-id entries refused by name, absent files deleted, raw-byte binary round-trip; `ra undo` reports restored/removed/refused/remaining). +28 tests, full ra/tests 2051/0 (143 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-undo-{starter,starter-narrow,advanced}-2026-12-13.png` (fixture preview, labelled).
- **Board run execution (P9 queue #1, same day)**: starter Run now starts the real pipeline through `BoardRunManager` — one run at a time (409 busy), session recorded, broker forced `ask` (web never auto-approves, PROVISIONAL), plain-words approval panel (once/run/always/no + diff preview, 15-min deny timeout), Stop denies pending + cancels, snapshots secret-redacted. +17 board-run tests (scripted executor, recorded lane), full ra 1884/0, anubis 394/5skip/0; screenshots `docs/assets/ra-board-run-approval{,-narrow}-2026-12-13.png` (scripted approval state).

- **Starter undo preview + result plain-words (P9 queue, 2026-12-14)**: undo preview/result no longer show raw paths or secret-looking file names in starter — server-precomputed plain labels ("index.html in src", "a private file" + brass warning both modes), plain saved time ("today at 4:18 am"), plain refusal reasons (symlink path/jargon never reach starter), "not a text file" instead of binary; advanced keeps raw paths/reasons/ISO. +5 tests, full ra/tests 2156/0 (146 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-undo-plain-{starter,starter-narrow,advanced}-2026-12-14.png` (fixture checkpoint incl. .env, preview only, labelled).
- **Starter approval + run-result plain-words (P9 queue, 2026-12-14)**: approval panels (composer + workflow) no longer show raw paths or secret-looking file names in starter — server-precomputed plain text ("index.html in bakery"), secret-looking files read "a private file" with a brass warning, commands/diff verbatim; advanced keeps raw. Starter run-result lists plain changed-file names. +6 tests, full ra/tests 2151/0 (146 files), anubis 394/5skip/0; screenshots `docs/assets/ra-board-approval-plain-{starter,starter-narrow,result}-2026-12-14.png` (fixture snapshots, labelled).
## 1.0.0 — pending live gate (P8 W5, 2026-12-09)

Release criteria status:
- [x] All suites green: ra 1635/0, anubis 394/5skip/0, cli-smoke 33/33, harness smoke 5672/5672 (118 profiles)
- [x] Audit blockers B1–B5 closed; 9/12 majors + minors landed (M2 IDE scoped out and named; M3 packaged binary/CI proof open; M4 image attach open)
- [x] Fresh-clone install proof: clone → `bun test` 1635/0 (two defects found + fixed: bench .log fixtures lost to *.log ignore `b118e67`; memory chain leaking foreign ~/AGENTS.md `68f12db`)
- [ ] Live tuned cells for ≥4 families (captain fires benchmarks/V1_FIRE_LIST.md; tuned today: glm-5.3, glm-5.3-flash, bonsai-code-27b — re-gate owed)
- [ ] Hybrid 900s re-fire evidence (fire list Wave 3)
- [x] Docs complete: V1_AUDIT.md, INSTALL.md, HARNESS_MATRIX.md, EXIT_CODES.md

Version bumps to 1.0.0 when the live cells land.

## Unreleased — V1.0 programme W4 "Front Door" — 2026-12-09

The front door catches up with the runtime. All five W1 audit blockers closed (ROADMAP P8): interactive approvals (once/session/always-prefix, headless fails closed by name — root cause was capability-level `ask` exclusion), session fork/rewind/redo with atomic store + crash-mid-turn markers, plan mode with approve/edit/reject gate, pre-apply edit review with line-numbered diffs, the full headless flag contract (`--model/--max-turns/--max-budget-usd/--prompt-file/--session/--output-schema/--bare/--config`) with exit codes per `docs/EXIT_CODES.md`, and model/effort switching persisted per session with effort mapped per harness profile.

- **Majors closed**: MCP management CLI + elicitation prompt; per-host sandbox approval + Windows consent disclosure; workspace-trust gate + published JSON Schema + `/permissions`; `/compact` + crash resume; subagent steering mailbox; question tool + background bash; keyless websearch + LSP navigation fallback; plugin validate + skill slash-invocation + `PermissionRequest` hook event; guided `ra auth` key flow + `ra init` AGENTS.md generation.
- **Polish**: aligned tables, diff line numbers + context (stacked/side-by-side), spinner with elapsed, every error ends with a next-step hint, PowerShell completions, statusline template, `ra github install`, unexecutable-rate in bench summary + Board trend (labelled proxy).
- **Honest scope**: IDE extension, packaged binary distribution, subscription/OAuth logins, share links, voice, and image-attach-to-provider are explicitly out of V1.0 (README "V1.0 scope notes"). M3 (packaging/CI proof) and M4 (image attach) remain open on their proof lines.
- **Proof**: screenshot frames in `docs/assets/ra-w4-*-2026-12-09.png`; spawn-level headless tests against a dual-protocol fake gateway.

## 1.0.0-ra.79 "Hardening Program" — 2026-11-10

Six waves of stability, parity, and release hardening in one day: language selector, dual-lane provider truth, +673 tests, 3-OS CI, plugin conformance at scale, external benchmarks, and a full session log of everything that went wrong along the way.

- **i18n — five-locale language selector (Wave 1, `2911a85`)**: `en` / `pt-BR` / `ja` / `de` / `pl` for the TUI chrome **and** the agent's output language. Detection order: `~/.ra/locale.json` lock → `LC_ALL`/`LANG` → `Intl` resolved locale; first TUI run auto-locks the detected locale; unknown tokens (`C`, garbage) fall back to `en`. `/lang [code]` in the TUI, `ra lang [code]` on the CLI; a non-`en` lock injects an output-language directive into both the coding loop and the assistant lane (input handling untouched, routing stays English-verb based). One new file (`ra/src/i18n.ts`), zero dependencies. Guide: [docs/I18N.md](docs/I18N.md).
- **Dual-lane provider truth (Wave 2, `ecb69d4`)**: custom provider gateways route as **cloud** — the provider block's baseURL decides lane kind, so a paid cloud lane no longer inherits the local routing bonus or the 32k local context cap; balanced-mode escalation and budget downshift now target custom cloud BIG lanes; quota marks land under the id the router actually checks; provider blocks are OpenAI-compatible by contract (local blocks no longer 404 on the native-only `/api/chat` route). Also: `RA_LOCAL_ONLY=1` drops the hardcoded localhost fallback (isolation/airgap honesty — an ambient localhost Ollama can no longer leak into isolated runs), and a dangling symlink no longer kills an agent turn before the first model call.
- **Eval/bench truthfulness + stability fixes (Waves 3a–3c, `f5ce35c`→`e57bc1f`)**: seeded fix-tasks and verify-file agreement in the eval harness (a "stably failing" task was a harness bug — post-fix sweeps 21/21); CRLF-tolerant frontmatter across all six parsers (Windows-authored skills/agents/commands previously loaded with NO metadata, silently); quote-parity TOML comment stripping; moa fails fast on unknown provider-prefixed ids (an endpoint silently aliased a typo'd id and spent real money under a `completed, $0` label); pipeline planner step-limit now degrades advisory stages instead of aborting the run (dual-lane pipeline went 2/5 → 3/3 on the same trivial task); assistant lane honors an explicit `agent.general.model` pin; atomic `usage.json` writes with corrupt-file quarantine. Full narrative: [docs/SESSION-LOG-2026-11-10.md](docs/SESSION-LOG-2026-11-10.md).
- **3-OS CI + install-proof (Wave 4, `c30064e`)**: every push runs the offline suites on ubuntu/macos/windows plus an install-proof job that clones the pushed tree through `install-ra.sh` (SHA-pinned) and re-runs the installer twice for idempotency. `scripts/offline-tests.txt` is the single source of truth shared by the local gate and all CI lanes — POSIX gate and Windows lane can never drift. Windows portability fixes (sh-not-/bin/sh, `os.tmpdir()`, `process.execPath`, platform guards).
- **Plugin conformance at scale (Waves A–F + 4)**: imports from all five ecosystems (claude-code, cursor, opencode, cline, codex) verified artifact-by-artifact under isolation — **264/264 real store entries pass** (agents resolve, commands dispatch, skills byte-identical, MCP applies, hooks execute opt-in). The parity program closed all 27 graded gaps: hook runtime with redaction/timeouts, MCP auto-apply + per-server allowlists + elicitation decline-policy + legacy SSE transport, Roo modes, Cline rules/workflows, Codex TOML/skills, settings import (env keys recorded, never applied), memory-bank, input history, image placeholders, custom-provider pricing, interleaved Anthropic thinking blocks, and metadata-only `/sessions` (was leaking full transcripts).
- **External benchmarks (Wave 5, `4760a7f`→`729687b`)**: `ra bench external` adapter (HumanEval+, MBPP+, Aider polyglot-py) with pass@1 harness and four-bucket failure taxonomy. Live results on the private cloud gateway lane: **HumanEval+ 20/20 (100%)** and **polyglot python 9/9 (100%)**, $1.67 total spend, one attempt per task (stricter than the official two-attempt protocol). An upstream gateway 503 outage discarded one full run (canary + re-run discipline) — see `benchmarks/RESULTS.md` for the honest caveats.
- **Verification**: suites grew from 504 to **1,177 passing tests** (ra 800 + anubis 377, 0 fail; +2 documented live-skips), `verify-release.sh` green under `env -i`, 3-OS matrix green. Secrets/endpoint scrub: no key material in tree or history; private endpoints replaced with role names and RFC-2606 test domains.

## 1.0.0-ra.78 "Low-Context Runtime" — 2026-09-16

RA now assumes every model is context-starved until proven otherwise. Nominal context windows are never trusted: the new context registry resolves each model's real usable window (config override > live probe > static table > conservative default), clamps it by the serving host's `num_ctx` ceiling, and the agent loop plans against that number. When tokens run low, runs get shorter and resume more often with the objective restated — the local-first contract from the RA-v2 design pack, plus the pack's missing piece: checkpoint/resume.

- **Context registry** (`anubis/src/context-limits.ts`): resolution for every model id — ra.json `provider.models.<id>.context` overrides, a live probe (`OllamaClient.showContext`: Ollama `/api/show` `*.context_length`, or `/v1/models` annotations on LM Studio-style servers, 60s cache), a curated static table (qwen3.8 → 262k nominal, gemma2 → 8k, llama3.1+ → 128k…), and conservative defaults (unknown local 8k / cloud 32k). The **usable** window further clamps the max by `context.server_cap` per provider (default local cap 32k — a "262k" qwen3.8 on a capped LAN box is a 32k model, full stop). Live proof from `ra doctor`: localhost `glm-5.2:cloud` probes at 1M nominal → clamped to 32k usable; `gemma:latest` probes at **8k**, overriding the table's 128k guess.
- **`num_ctx` correctness** (`anubis/src/ollama.ts`): native Ollama chats now send `options.num_ctx` (and `num_predict` for output caps) so the server actually reserves the window the registry promised — previously RA never set it and Ollama silently used its small server default, truncating prompts on "big-context" models. OpenAI-compat paths send `max_tokens`. The compaction summarizer also gets its own window-aware transcript cap + `num_ctx` (a 40k-char transcript no longer gets shoved into an 8k model).
- **Adaptive low-context runs** (`ra/src/agent.ts`, `ra/src/resume.ts`): a per-run token ledger tracks prompt pressure against the usable window, calibrated by real usage counts when the provider reports them (used = max(chars/4 estimate, real-based)). At the **low watermark** (70% default) the model is told to restate its objective + TODO state and wrap up — remaining steps cap at 2, subagent spawns disable. At the **critical watermark** (90%) or on a provider **context-overflow error** (new `isContextOverflowError` classifier — no longer a generic provider failure that burns the fallback chain and kills the run), the run checkpoints cleanly: a handoff packet (objective verbatim, files touched, TODO state, recent exchanges, next steps) persisted under `~/.ra/handoffs/` and returned as `status:"resumable"`. `runTaskAgent` then resumes a fresh, **shorter** run (step budget ×0.75, ×0.5…) seeded with the original objective + handoff — up to `context.resume_limit` (3) continuations. Still resumable after that: one escalation to a model with a larger usable window, reason recorded (`context exhausted after N continuations`) — or an honest `status:"partial"` result when nothing bigger is reachable (airgap). Kill switch: `RA_NO_ADAPTIVE=1`. Compaction is now repeatable and per-model instead of once-per-run at a fixed 60k chars.
- **Context-aware routing** (`anubis/src/capability.ts`): the mosaic skips models whose usable window is below the job floor (code/reasoning 16k, others 8k, raised by `context.min_context_tokens`) with the reason shown in `/providers` — this generically demotes any model whose real context can't hold the work (the "get rid of the 200k-context marketing" ask) without deleting profiles.
- **Surfaces**: `/context` TUI command (live pressure, per-model usable windows), `ra doctor` context-registry section, `/providers` + `ra providers` per-model `ctx` column, `ra eval --model <id>` sweeps with new columns (`ctx window·continuations·compactions·escalations`), and `ra benchmark run` now writes a JSON report per invocation (`RA-Tests/runs/report-*.json`) with per-scenario latency + the pipeline's last-run record — a crashed pipeline is a failed scenario, not a crashed benchmark.
- **Eval honesty fix**: `ra eval --model X` really tests X now — the role pin was being silently overridden by BOTH the profile tier table and the capability router, misattributing results to the wrong model (a 4/4 "gemma" sweep was actually cloud glm-5.2 doing the work). Eval now pins every tier + disables the mosaic for the run; the honest local baseline on this Mac's `gemma:latest` (8k usable) is 1/4 on the smoke subset.
- **Verification**: 30 new tests — anubis `tests/context-limits.test.ts` (resolution precedence incl. the o**llama**/llama substring trap, caps, ledger calibration, `nativeOptions`, overflow classifier, live probe via fake server, `num_ctx` in request bodies) + ra `tests/adaptive-run.test.ts` (handoff packet, shrinking step budget, and the full agent loop against a scripted fake Ollama: context-critical checkpoint → continuation seeded with the objective; overflow error → resume; exhausted continuations → honest partial). Full suites: 232 anubis (2 live skips, .251 down) + 272 ra, 0 fail. Live: `ra doctor`/`ra providers` against localhost Ollama; before/after eval sweep on `gemma:latest`; 4-tool competitive matrix re-run (see STATUS).

## 1.0.0-ra.77 "Provider Mosaic" — 2026-09-06

The multi-provider intelligence layer: log many AI endpoints and RA automatically routes each job to what each is best at, with quota-aware failover — local hardware does the cheap reasoning, cloud tokens get spent only on their specialty.

- **Capability profiles** (`anubis/src/profiles.ts`): every routable model carries benchmark-driven strengths (0–10 per job: code / research / reasoning / review / chat / docs), curated 2026-09 from SWE-bench Verified + Pro, Aider polyglot, and Humanity's Last Exam (GPQA is saturated). Gemini = the researcher (HLE ~46%, 1M context), Claude = the reviewer, GPT-5.6 = the frontier coder, DeepSeek V4 = the open all-rounder (80.6% Verified), GLM-5.2 = the cheap open coder, gpt-oss:120b = the local workhorse (~62% Verified on your own hardware). Unknown models get a mid-tier default.
- **Capability router** (`anubis/src/capability.ts`): maps each agent to its job (ptah→code, isis→research, maat/sekhmet→review, thoth→reasoning…) and picks the best-profiled available model across the whole pool — Ollama LAN/local/cloud, LM Studio (live discovery, cached 60s), and any configured OpenAI-compatible provider (Z.ai, Anthropic, OpenAI, Google…). Local models get a score bonus (`local_bonus`, default 2) implementing the "local assistant, cloud specialist" contract: cheap jobs stay on local hardware; a specialist cloud model wins only when clearly better. Pool allowlist (`capability_router.models`): missing/`["*"]` = every logged provider (full auto), explicit ids or `provider/*` prefixes constrain, lanes always in — the shipped config pins the stable lane pool plus `lmstudio/*`. `/providers` and `ra providers` show the live mosaic: every candidate with its profile, key status, and quota health.
- **Quota failover** (`anubis/src/quota.ts`): quota-style failures (429, rate limit, insufficient credits, billing) are now classified distinctly from auth errors. On a quota hit RA marks the provider exhausted for a 15-minute cooldown (`~/.ra/quota.json`), and the agent loop fails over to the next-best model for the job — cross-provider, re-picking the client per candidate, with visible attribution (`[RA fallback: … quota exhausted — using …]`). Auth failures and user cancellations still never fail over. The fallback order: user's explicit same-kind chain → cross-kind escalation (balanced/budget) → capability chain (next-best for the job).
- **First-class LM Studio**: provider block in ra.json + live model discovery feeding the routing pool — `lmstudio/qwen3-30b` competes on profile like any cloud model. Ollama local + LAN + Cloud were already core; they now carry profiles too.
- **Verification**: 21 new mosaic tests (profile matching, ranking with the local bonus and local-tie rule, quota classification/mark/expiry/reap, candidate enumeration with key presence, allowlist semantics incl. `provider/*` prefixes, failover chain shape, full-auto vs constrained pools) + a real-bug catch: the first implementation inferred "local" from the model string, wrongly bonusing every non-ollama-cloud provider — fixed by threading the authoritative candidate kind through the ranker. Full suites: 212 anubis + 263 ra green; `ra providers` verified against the live topology.

## 1.0.0-ra.76 "Agent Legion" — 2026-09-06

The biggest single release since the TUI: a 76-agent library, layered Mixture-of-Agents across local + cloud models, hybrid speed/quality routing with a budget guard, TUI upgrades (diff viewer, tables, telemetry, notifications), and four new tools including the skills runtime.

- **Agent library — 76 visible agents + 3 hidden system agents.** The 8 Egyptian core roles stay (pipeline compatibility); 65 pragmatic specialists join in 8 categories — research (repo-cartographer, api-archaeologist, dependency-scout…), implement (feature-builder, bug-fixer, test-writer…), review (code-reviewer, security-reviewer…), ops (release-manager, ci-fixer, docker-whisperer…), planning (architect, spec-writer, estimator…), domain (frontend-dev, database-eng, sre…), docs, data — every one a Markdown file with frontmatter permissions, model pinning, and ≤25-word descriptions (description-token budget lesson from Claude Code). Hidden system agents: `compaction` (folds long conversations into fidelity-preserving summaries once the prompt passes 60k chars), `title`, `summary`. New scoped registry `ra/src/agents/catalog.ts`: project `.ra/agents/` > user `~/.ra/agents/` > builtin, one name = one agent. `ra agents` lists grouped categories, `ra agents new <name>` scaffolds, `/agents` renders the catalog, and the palette's `agent:` entries now come from the library (previously config.agent only). The TASK tool hint embeds a token-budget-capped grouped catalog (≤1200 tokens, test-pinned) so small models can route to the right specialist.
- **Mixture-of-Agents 2.0 — layered, cross-model** (`ra/src/moa/layers.ts`, per arXiv 2406.04692). Layer 1 fans one prompt out across *models* (small-LAN + BIG-cloud by default), layer 2 critics (maat + sekhmet) see every proposal, then synthesis. Agreement matrix computes per-file consensus and surfaces disagreements; per-run cost cards show model, lane, ms, and estimated USD; pre-flight cost estimation aborts above `--budget` before any tokens burn (subscription lanes like Ollama Cloud glm estimate ~$0 honestly). Team presets in ra.json — `research-pack`, `security-sweep`, `refactor-squad`, `ship-it` — via `/team <name> <task>` or `ra moa --team`. Architect-class prompts now get an auto-suggest menu in the TUI: "Run as mixture across N models? est $X" (y/n; never silent spend). Classic role fan-out remains: `/moa <task> --roles thoth,maat`.
- **Persistent team boards (Cline-inspired).** `~/.ra/teams/<name>/{board.json, mailbox.jsonl, mission.log}` — task cards with status/model/ms, an append-only coordinator⇄specialist mailbox, and a mission log. `/board [name]` and `ra team list|status|mail NAME` inspect them; mixtures record every layer as cards for post-hoc audit and resume.
- **Hybrid local↔cloud routing (speed/quality).** Four modes via `routing.mode` or `RA_ROUTING`: `local-first` (default, unchanged), `quality-first` (everything but meta-tier to the cloud lane), `economy` (hard local-only), `balanced` (tier decides + cross-kind escalation: a failing local model may escalate to cloud, and cloud downshifts to local on budget breach). The same-kind fallback-chain contract is untouched — escalation is appended at the agent layer, never inside `fallbackChain`. New rolling latency cache (`~/.ra/latency.json`) feeds `/lane`'s new `routing:` + `latency:` lines and the degraded-local heuristic. Budget guard: `budget.session_usd` in ra.json; once crossed, cloud work downshifts to the local lane for the session with a visible notice.
- **TUI upgrades.** `/diff [file]` renders the checkpoint→current delta as a colored, hunk-headed unified diff (`@@` headers, +/- coloring, truncation guard) with `/undo` one keystroke away; `ra diff` parity kept. Markdown tables now render as aligned box-drawn tables that scale to terminal width. Every turn appends telemetry (time-to-first-token and tok/s). Desktop notifications (OSC 9 + BEL) on task completion, pref-gated (`~/.ra/tui.json` `notify`, `RA_NO_NOTIFY` to silence). Help/palette surface the new commands (`/team`, `/board`, `/diff`).
- **Four new tools** (same grammar, gated by the same permission engine): `SKILL name|list` — the skills runtime at last: RA reads the 22 vendored `.agents/skills/*/SKILL.md` (agentskills.io frontmatter, ancestors + `~/.ra/skills`, honoring `permission.skill`) and injects a skill's body into the conversation (PLAN.md Phase 1 item closed); `REPOMAP` — a token-budgeted repo overview ranked by git recency + symbol density (built on the existing symbols engine); `TEST [target]` — detects the runner (bun/pytest/vitest/jest direct, npm test otherwise) and executes it inside the sandbox with a parsed summary; `WEBSEARCH <query>` — Brave or Tavily keyed, airgap-aware, degrades to clear guidance without a key.
- **Verification.** Unit suites fully green after each epic: 247 unit tests (62 new across agents-catalog, moa-layers, tui-upgrade, tools-ra76) + 191 anubis tests (12 new routing cases). New pins: catalog integrity (≥70 visible agents, unique names, category floors, hint ≤1200 tokens), layered orchestration with injected fakes (cross-model fan-out, critics-see-everything, partial-failure semantics, budget abort before running), board persistence/resume, routing modes/escalation/budget math, diff hunk headers + truncation, table alignment, skills discovery/permissions, TEST/WEBSEARCH dispatch.

## 1.0.0-ra.75 — 2026-08-31

- Linux command execution: bubblewrap backend (`--ro-bind /`, workspace+scratch binds, clearenv + allowlisted setenv, optional `--unshare-net`), with an end-to-end capability probe — where user namespaces are forbidden (e.g. GitHub Actions runners), RA degrades honestly to filesystem-only isolation or, with explicit consent (`RA_ALLOW_UNSANDBOXED=1` / `sandbox.allow_unsandboxed`), runs unsandboxed; otherwise it fails closed with install instructions. macOS Seatbelt behavior unchanged.
- `.github/workflows/linux-acceptance.yml`: on every push to main, an Ubuntu container runner installs RA, runs one real Ollama Cloud coding task end-to-end (plan → implement → verify), asserts the fail-closed contract and consent execution, and drives the full-screen TUI through a real PTY (splash, welcome, `/` palette, `?` shortcuts). First runs caught and fixed three real Linux/TUI bugs: a boolean `bwrapPath` reaching `spawn`, userns-forbidden loopback setup, and double stdin key wiring that double-processed every keystroke (also fixed a lone-ESC/`?` merge via the classic 50 ms escape disambiguation timer).

## 1.0.0-ra.74 — 2026-08-31

- Startup splash: gradient ASCII "RA" logo composited over a dim tiled background; any key skips; window title set; OSC 11 background detection auto-picks a light or dark theme on first run.
- Real mouse menu system: right-click opens a context menu at the pointer (Search, Themes, Models, Agents submenus, Shortcuts, Clear screen, Cancel task, Quit); clicking the header opens the main menu; the footer theme chip opens the theme list; menu rows are clickable and wheel-navigable.
- `?` (and F1, and /shortcuts) opens a clickable shortcuts panel listing every keybind and quick action.
- First-run onboarding wizard: pick a look (live), pick a first move (build / get opinions / chat) — clickable and keyboard-driven; `/` skips straight to the palette; persisted via `~/.ra/tui.json` `onboarded`.
- Live theme preview while browsing theme rows in the palette; `enter` persists, `esc` reverts.
- Beginner tips: contextual TIP lines after turns until onboarding completes (and in simple mode). Cross-platform: the TUI path is pure ANSI with no macOS-only calls; only the command sandbox is platform-specific.
- Fixed during acceptance: splash logo truncation from surrogate-pair width math, menu box off-by-one, onboarding blocking the palette on first run. Unit suite 385/0 (23 TUI cases); installed-user UI acceptance 11/11 in one batch.

## 1.0.0-ra.73 — 2026-08-31

- Full-screen terminal UI (opencode-inspired) when `ra` runs in a real terminal: alternate-screen layout with a live header (logo, profile, small/big models, busy state), markdown-rendered conversation (headings, lists, bordered code blocks), streaming tokens with a spinner status, cost sidebar, subagent tree, bordered input box, and a clickable key-chip footer with cwd, git branch, and theme.
- Unified "/" palette — pressing `/` (or ctrl+p) searches EVERYTHING at once with fuzzy matching and match highlighting: built-in and custom commands, agents (direct `agent:<name>` delegation), project files (inserted as @references), sessions, models (per-session big/small switching, catalog from the live cloud), and themes. Keyboard (↑↓, enter, tab, esc, pgup/pgdn) and mouse (click a row to run, wheel to scroll).
- Mouse support: SGR click/drag/wheel decoding; palette rows and footer are clickable; wheel scrolls history.
- Themes: 8 palettes, `/theme` or palette-filtered picker, persisted to `~/.ra/tui.json` (`theme`, `mouse`, `scrollSpeed` customization keys).
- New zero-dependency TUI cores, unit-covered (`ra/tests/tui.test.ts`, 18 cases): fuzzy matcher, SGR mouse/key decoders with bracketed paste, markdown renderer, palette engine. Pipes keep the legacy readline UI; bare `ra` without a terminal still refuses clearly (scenario 17 contract).
- Installed-user UI acceptance: installed-user UI acceptance scenarios 66–73 (header/layout, fuzzy theme select, mouse theme click, mouse command click, file insert, streaming markdown, theme persistence across restart, non-TTY refusal).

## 1.0.0-ra.72 — 2026-08-30

- Add explicit user-configured model fallback chains with visible attribution. Provider failures (timeouts, 5xx, stream errors, unknown model) retry down the configured chain — per-model or default entries in `RA_CONFIG` `fallbacks`, or `RA_FALLBACK` / `RA_SMALL_FALLBACK` environment variables.
- Same-host-kind enforcement: a cloud selection never silently degrades to LAN/local; auth failures and user cancellations fail loudly without fallback. Every switch is attributed on stderr (JSON-safe), in the TUI stream, in role-command output, and in `ra last --json` per-stage records.
- Align the built-in chain with the live catalog (`gpt-oss:120b`, `glm-5.2`, `deepseek-v4-flash:0731`) and remove the old silent cloud→LAN→local degradation from `fallbackChain`.
- Reject empty-content WRITE tool calls with a retryable error instead of creating 0-byte files; return graceful directory-target errors from EDIT/MULTIEDIT/OUTLINE instead of crashing the stage with EISDIR. Both bugs were exposed by the new competitive benchmark and are unit-covered.
- Grant the sandboxed MCP stdio boundary read access to the server command's configured script/args paths, so servers living outside the project workspace load correctly.
- Repair the internal gate: the TUI palette E2E steps had been silently dead since .69 (non-TTY refusal swallowed by `>/dev/null`); they now run under an explicit `RA_FORCE_TUI=1` gate opt-in, unit suites run from the repo root for correct sandbox workspace resolution, the LAN backtests skip unless qwen3.8 is actually serving and responsive, and the `ra demo` E2E records a labeled skip when the .251 small-model box is unreachable instead of failing opaquely. Model-timeout aborts no longer masquerade as "Turn cancelled".
- Fix four unit tests broken by .71 guards (verify artifact `cwd`, project-memory fixtures, swarm worktree location, agent-commit contract); add `fallback.test.ts` (9 cases) and `fallback_acceptance.py` (4 installed-user scenarios). Unit suite fully green: 360/360.
- Add the competitive acceptance driver and record the first fixed-budget real-repo comparison against all three named competitors in `COMPETITIVE_RESULTS.md`: RA 3/3 and fastest per task (7–12 s summed 28 s); codex 3/3 (gpt-5.6-sol, 128 s summed, rerun after quota reset); claude 3/3 (claude harness via the user's Z.AI Anthropic-compatible endpoint on GLM, 225 s summed); opencode 0/6 across two runs with the same Ollama Cloud model as RA.

## 1.0.0-ra.71 — 2026-08-30 (regression proof)

- Rerun both installed-user suites against the sandboxed .71 build with live Ollama Cloud: coding **21/21** and teams **16/16**, each in one uninterrupted run. Native command sandboxing introduced no coding or team regression.
- Record results and evidence in the local acceptance archive: `regression-71/`, `agents-70/regression-71/`, and updated `RESULTS.md` / `AGENT_RESULTS.md` / `SAFETY_RESULTS.md`.

## 1.0.0-ra.71 — 2026-08-30

- Enforce agent tool whitelists and inherited TASK permissions at execution; read-only roles also constrain their shell commands and cannot start stdio MCP servers.
- Add `ra sandbox` and `/sandbox` controls. macOS commands default to workspace writes, private HOME/cache/temp directories, filtered environments, and denied network access. Unsupported and nested sandboxes fail closed.
- Route shell tools, compiler diagnostics, Python verification, stdio MCP, and trusted swarm Git through the shared command boundary. Bound deadlines and clean up descendant process groups.
- Protect credential names, Git/policy files, and the installed runtime; canonicalize file-tool paths. Deny inspection of other process metadata, including the reproduced synthetic parent-environment leak.
- Prevent launcher startup hooks from executing before environment filtering. Preserve command termination signals in JSON results.
- Add installed-user safety scenarios 38–60 and retain failures and reruns. See the safety acceptance archive for measured results and scope; no full security certification is implied.

## 1.0.0-ra.70 — 2026-08-30

- Add CLI/TUI agent discovery, bounded read-only MoA teams, and coding swarms on retained Git worktrees.
- Preserve every participant outcome, synthesize successful proposals after partial failure, and expose actual models, shared call budgets, and cancellation state.
- Replace shared nesting/stack ownership with asynchronous execution scopes and explicit tree parents. Pipelines and nested/team agents share operation limits.
- Stage swarm integration in a separate worktree; preserve conflicts, reject dirty or moved targets, and require explicit apply unless `--merge` was requested.
- Add installed macOS cloud acceptance for team success, partial failures, budget exhaustion, read-only proposals, cancellation, isolated coding, and merge conflict recovery. See `AGENT_RESULTS.md` for measured outcomes and remaining limits.

## 1.0.0-ra.69 — 2026-08-30

- Route exported cloud credentials/models consistently; support an external `RA_CONFIG`.
- Run CLI tasks through the actual file-aware agent loop. Persist failures and stop manufacturing success artifacts in live CLI/benchmark paths.
- Normalize DeepSeek XML and streamed native tool requests through the permission-checked tools; handle trailing stream events and upstream errors.
- Preserve nested Markdown fences and original checkpoint content; reject ambiguous edits and project-escaping symlinks.
- Keep planning/review tools read-only, carry recent conversation context, cancel active model requests with Escape, and recover after TUI command errors.
- Keep CLI JSON parseable alongside verification and expose actual role/model results.
- Add 21 installed-terminal acceptance scenarios and retained evidence in the local acceptance archive. See the report for live-provider failures and the final result; internal test-suite success is not claimed.


All notable user-facing changes to RA, grouped by version.

## [Unreleased]

### Cycle 44 — RA 2.0 Phase 0: trustworthy engine

### Added
- **Streaming** — tokens render live as models generate them (`nativeChatStream`: native Ollama NDJSON + cloud/OpenAI SSE, pure parsers unit-tested). Subagent/parallel turns stream only at the root to avoid interleaving. The TUI suppresses the duplicated final body when it already streamed. Verified live: 61 progressive reads per turn.
- **Latency hygiene** — `keep_alive` (default 30m, `OLLAMA_KEEP_ALIVE` override) on every native call; `ra warm [--model]` pre-loads the small model on `.251`; TUI fires a background warm-up on start. Kills the ~55s cold-load surprise.
- **MoA aggregation, real** — `/moa` now synthesizes role outputs through the small model and surfaces disagreements (conflicting file targets, mixed success/failure) instead of printing the raw aggregation prompt.
- **Custom commands, fixed** — loaded from project `.ra/commands/*.md` + `~/.ra/commands/*.md` (legacy repo dir still honored); `$ARGUMENTS` and `$1..$N` substitution; `agent:` frontmatter picks the executing role.
- **`/todos`** — user-visible checklist (☑/☐) with `/todos done <id>`; TODO tool gains `rm`.
- `withRetry`/`isTransientError` (one retry with backoff on timeouts/resets/5xx, wired into the agent loop), `abortActiveTurn` plumbing (Esc interrupt arrives in Phase 1), `warmOllama`, `parseOllamaStreamLine`/`parseSSEFrame`/`keepAliveMs` exports.
- 22 new unit tests (ra/tests/phase0.test.ts + anubis/tests/stream.test.ts); gate updated.

## [Cycle 43]

### Cycle 43 — audit & wiring (2026-08-25)

### Fixed
- **Security**: live `OLLAMA_API_KEY` removed from the repo and purged from all git history (was tracked in `OLLAMA.rtf` and as a fixture in `redact.test.ts`). Rotate the key at ollama.com to complete remediation.
- Frontmatter `model:` override is now applied before client resolution — per-agent model overrides actually take effect (was silently inert).
- Ctrl+C no longer kills the TUI: a SIGINT listener keeps readline open, matching the "Use /exit or Ctrl+D" message (reproduced and verified live).
- Subagent tree wired end-to-end: the TUI registers a tracker, `runTaskAgent` records root/spawn/complete events, `/tree` renders the live tree (verified live).
- Nested `bash:` permission maps in agent frontmatter (maat, sekhmet) now parse — glob pattern rules (`"git diff*": allow`) are enforced per command, with `"*"` as the default level.
- Cost display: subscription-covered Ollama Cloud models show `subscription` instead of a misleading `$0.000000`; LAN/local models remain free.

### Added
- MCP tools are now wired into the agent loop: configured servers are connected once (module-cached), their tools are advertised in the tool hint, and a new `MCP <server.tool> <json>` grammar verb executes them (permission-gated).
- `buildToolHint(allowed?, mcpTools?)` — the tool grammar now honors the frontmatter `tools:` whitelist and appends available MCP tools.
- `getMcpRuntime`/`setActiveSubagentTracker`/`getActiveSubagentTracker`/`loadAgentPermissionDetail`/`resolveBashLevel` exports; 9 new unit tests covering all of the above.

### Changed
- Legacy `anubis/anubis.json` fallback config aligned with reality: small = `qwen3.8:latest` @ .251 (was `qwen3:8b`, which isn't served), review roles moved off localhost gemma.
- 122 MB of dead `node_modules` removed (`.opencode/`, `anubis/.anubis/node_modules`); stale 2026-08-15 docs archived to `docs/archive/`; `INDEX.md` regenerated; `EVALUATION.md` added (full system audit + roadmap).
- CI `/ra` workflow documents the intentional localhost probe fallback (cloud-only job).

## [Cycle 42]

### Added
- MCP OAuth 2.1 support: `McpOAuthManager` handles PKCE flow (code verifier/challenge generation, authorization URL building, token exchange). `McpHttpServerConfig` now accepts an `oauth` field. Bearer tokens resolved from env vars or manual flow.
- Full LSP server protocol: `LspClient` class connects to language servers via JSON-RPC over stdio with Content-Length framing. `findLspServer` + `BUILTIN_LSP_SERVERS` for TypeScript, Python, Go, Rust. Supports `initialize`, `textDocument/didOpen`, `textDocument/diagnostic` (pull mode).
- Expanded plugin hook surface: 12 hooks now available (`agent.turn.start/end`, `tool.write.before/after`, `tool.edit.before/after`, `session.save`, `model.fallback`, plus existing hooks). `PluginHost.KNOWN_HOOKS` for discoverability. `registeredHooks()` method.
- Global hook registry in agent module (`onGlobalHook`/`emitGlobalHook`) for agent lifecycle events without requiring a PluginHost reference.
- TUI remote client mode: `ra --remote <URL>` connects the TUI to a running `ra daemon` over HTTP. Sessions sync bidirectionally. `RA_REMOTE` env var also supported.
- `RemoteClient` class for daemon communication (health check, load/append/list/delete sessions).
- Subagent tree: `SubagentTree` class tracks spawned subagents with parent→child relationships, status (running/done/error), and depth. `/tree` TUI command renders the tree.
- Session replay TUI command: `/replay list` shows the message timeline, `/replay N` jumps to step N, `/replay <keyword>` finds a step by content.
- `/connect [URL]` TUI command to connect to a daemon from inside the TUI.
- `createSubagentTracker()` exported from agent module for external use.
- Active session pointer: TUI checks `getActiveSession()` on startup and switches to the active session's cwd if set (via `ra sessions --switch`).
- LspClient error handling: throws descriptive error when LSP server binary is not found.
- Gate script updated to include `tree.test.ts`, `remote.test.ts`, `plugins.test.ts`.

### Added
- Eval harness expanded from 3 to 21 tasks covering Python, JavaScript, TypeScript, HTML/CSS, bug-fix, JSON, and algorithm tasks.
- Multi-session switch: `ra sessions --switch ID` switches the active session pointer (findSession, switchSession, getActiveSession added).
- Custom agent frontmatter `model` and `tools` fields now parsed and honored (model overrides config assignment, tools restricts available tools).
- Permission `ask` mode now supports `autoApprove` flag and `onAsk` callback for interactive approval (no longer hardcoded deny).
- MCP HTTP/SSE client (`McpHttpClient`) for Streamable HTTP transport — connects to MCP servers via HTTP POST with SSE streaming support.
- Keybinds support: `ra.json` `keybinds` field maps key combos (e.g. `ctrl+q`) to slash commands or actions.
- Theme support: `ra.json` `theme` field overrides the color palette shown in the TUI splash.
- `renderSplash` now accepts an optional theme override parameter.

### Fixed
- `runTaskAgent`'s fenced-block fallback now infers the output filename from the task + content (via `extractCodeFile`) instead of always writing `index.html`.

### Added
- Eval harness: `ra eval` runs real coding tasks against every configured model and reports pass rate, latency, and cost.
- IDE extension host protocol: `ra ide` serves a VS Code-compatible JSON-RPC 2.0 bridge over stdio (`ra/health`, `ra/sessions`, `ra/session`, `ra/message`, `ra/run`).
- Swarm mode: `swarm.ts` orchestrates N parallel agents on git worktrees with a merge pass.
- Session replay: `replay.ts` provides a message timeline, replay-up-to, transcript, and find-step for time-travel debugging.
- Semantic code search: a local TF-IDF vector index with cosine-similarity ranking and incremental re-index on file change.
- Diff viewer: `ra diff <file>` shows a unified diff between the latest checkpoint and the current file.
- Web dashboard: the daemon now serves a minimal HTML dashboard at `GET /` listing sessions.
- Per-session cost dashboard: `ra cost --session` shows token + USD usage broken down by session (project cwd) and model.
- Self-healing loop: `selfHeal` runs a test, diagnoses changed files on failure, attempts a fix, and retries (max 3), logging to `BUGS.md` if still failing.
- Air-gapped mode: `airgap: true` in `ra.json` (or `RA_AIRGAP=1`) forces 100% local operation — cloud models are localized to the small model and non-local webfetch is blocked.
- Diagnostics: a `DIAGNOSE <file>` tool runs the language's compiler/linter (tsc, py_compile, go vet, cargo check, node --check) and feeds errors back into the agent loop.
- models.dev catalog ingestion: `ra catalog` fetches the provider catalog (193 providers, 167 OpenAI-compatible) and converts it to `provider` config entries.
- Background daemon: `ra daemon` starts an HTTP server that owns session state (`/health`, `/sessions`, `/session` GET/POST/DELETE), so sessions survive terminal disconnects and multiple clients can share state.
- MCP tool search: `searchMcpTools` lazily connects to MCP servers and filters tool definitions by name/description.
- MCP stdio client: `mcp` config block in `ra.json` spawns MCP servers, lists their tools, and calls them (JSON-RPC handshake + `tools/list` + `tools/call`).
- Symbol outline: an `OUTLINE <file>` tool extracts functions/classes/imports for code navigation (regex-based, no native tree-sitter dependency).
- Session reattach: the TUI now shows a summary of the prior conversation when reattaching to a persisted session.
- LM Studio / llama.cpp auto-discovery: `discoverLocalOpenAI` probes local OpenAI-compatible servers (LM Studio @1234, llama.cpp @8080) as a last-resort small-model fallback.
- `@-mention` file picker: typing `@path/to/file` in the TUI inlines that file's content into the prompt.
- `multi-edit` tool (`MULTIEDIT <file>` with multiple OLD/NEW blocks) applies several edits to a file atomically.
- Pluggable provider abstraction: `provider/*` config entries (with `options.baseURL`/`options.apiKey` and `{env:VAR}` templating) now resolve to OpenAI-compatible clients, so non-Ollama providers can be wired via `ra.json`.
- Agent frontmatter `steps` and `temperature` are now honored: `steps` bounds the tool loop and `temperature` is passed to the model.
- GitHub Action: a `/ra` comment on a PR triggers the agent headless and posts the result back as a comment (`.github/workflows/ra-agent.yml`).
- Undo/checkpoint: `toolWrite`/`toolEdit` snapshot files before modifying; `ra undo` restores the latest checkpoint and `ra checkpoints` lists them.
- Subagents: `general`, `explore` (read-only search), and `scout` (read-only recon) agent definitions, plus a `TASK <role> <task>` tool for spawning them from the agent loop.
- Model router fallback chain: `fallbackChain` + `runWithFallback` in `ollama.ts` provide an ordered cloud→LAN→local fallback with per-attempt host/latency logging; `runner.ts` now uses it (replacing the inline fallback loop).
- Custom slash commands: Markdown files in `.anubis/commands/` (with `name`/`description`/`prompt` frontmatter) are now dispatched as slash commands.
- `todo` tool (`TODO add/done/list`) for the agent, persisted to `.ra/todos.json`.
- Agent-level permissions: `permission` blocks in agent Markdown frontmatter (e.g. thoth's `edit: deny`, `bash: deny`) are now enforced in the tool loop.
- Session export: `ra export [--cwd DIR] [--out FILE]` writes a sanitized (vibeguard-redacted) Markdown transcript of the current session.
- Permission engine: `permission.tool` allow/ask/deny rules in `ra.json` are now enforced in the agent tool loop (deny/ask block the tool).
- Project memory auto-load: `AGENTS.md` (or `RA.md`) in the project cwd is now injected into the agent's system prompt.
- Multi-session management: `ra sessions` (list) and `ra sessions --kill <id>` (delete), plus a `/sessions` TUI command.
- `webfetch` tool (`WEBFETCH <url>`) for the agent — http/https only, strips script/style/tags, 4KB cap, 15s timeout.

### Fixed
- `ra doctor` now reports success when the localhost gemma fallback is up even if the `.251` LAN box is down (previously returned exit 1).
- Env-var model overrides: `RA_MODEL`/`RA_SMALL_MODEL` (and `ANUBIS_MODEL`/`ANUBIS_SMALL_MODEL` fallbacks) override the BIG/small model from `ra.json`; `RA_*` wins over `ANUBIS_*`.
- `ra run "task"` headless command for CI/scripting — runs the full-dev pipeline without the TUI splash, with `--quick`, `--verify`, `--json`, and `--cwd` flags.
- Six persistent state files (ROADMAP, STATUS, CHANGELOG, DECISIONS, BUGS, BLOCKED) to drive autonomous development.
- Git repository initialized (project was previously unversioned).

## [1.0.0-ra.1] — 2026-08-22

### Added
- `ra` CLI + interactive TUI (Relic Agent branding).
- Full-dev pipeline (`ra --task`, `ra demo`, `/quick`) with thoth→ptah stages.
- Model routing: small (qwen3.8 @ .251 LAN) → BIG (glm-5.2 @ Ollama Cloud), gemma @ localhost fallback.
- Slash commands: `/quick /again /plan /code /pipeline /status /files /show /result /lane /intent /prefer /summary /timings /verify /history /clear /cost /models /lanes /roles /which /ping /env /doctor /selfcheck /home /ls`.
- Benchmark runner (`ra benchmark init|smoke|run`).
- 9 tier-1 plugins (papyrus, ponytail, moa, router, lan, cost-tracker, vibeguard, dcp, notify).
- 8 role agents (anubis, thoth, ptah, maat, sekhmet, isis, seshat, horus).
- 155 tests passing (143 anubis + 12 ra runtime).

## [1.0.0-anubis.1] — 2026-08-15

### Added
- Anubis Mixture-of-Agents engine (router, MOA aggregator, pipeline, cost tracker, LAN discovery, intent detection).
- 75+ provider documentation.
- 8 comprehensive docs (README, SETUP, PROVIDERS, ROLES, TROUBLESHOOTING, OPERATIONAL_PLAN, DEPLOYMENT_CHECKLIST, INDEX).
