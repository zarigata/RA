# RA — V1.0 Parity Audit (P8 W1)

> Audited 2026-12-08 at RA HEAD `d1f429e` against OpenCode, Muse
> Code, and Claude Code from live sources (vendor docs, repos,
> changelogs, and dated Dec-2026 references; full source list at the
> end). ROADMAP P8 names Codex where the W1 tasking names Muse
> Code; this audit covers Muse Code as tasked and adds Codex
> cross-checks where they change a rating — Muse Code is Meta's
> agent, Codex is OpenAI's, they are different products.
>
> Director's bar (P8): RA at V1.0 "as good as" the peer CLI coding
> tools **without considering what model we are using** — the
> harness, reliability, and CLI quality carry the claim. Every gap
> below is therefore rated on harness/CLI surface only; model
> quality is out of scope by order.
>
> Method: RA state verified in repo code/docs (file paths cited per
> row, probes at HEAD). Competitor state from sources dated
> Oct–Dec 2026: OpenCode v2 (Nov 2026 reference; v1.18 Oct 2026),
> Muse Code 1.4.13–1.4.14 (24–27 Oct 2026), Claude Code
> 2.1.336 (3 Dec 2026), Codex CLI 0.169.0 (13 Nov 2026,
> cross-checks only). No competitor binary was run; cells say
> "docs" where the evidence is documentation, not hands-on.

## Verdict

RA's engine room is ahead of every peer (harness matrix, hybrid
ladder, tribunal, Legion, Board, bench provenance — §4). RA's
**front door** is behind: the interactive approval loop, session
fork/rewind/continue, pre-apply diff review, the headless flag
contract, and model/effort switching are the surfaces a user
touches in the first ten minutes, and all five trail the peers.
A V1.0 parity claim today would be true of the runtime and false
of the daily driving experience.

**Counts: 5 blockers · 12 majors · 10 minors.** Blockers and
majors are converted to ROADMAP P8 W1 sub-items with proof
criteria; minors are grouped there as one polish item.

## 1. Feature matrix

Ratings: **B** blocker (parity claim fails without it) · **M**
major (visible daily gap) · **m** minor · **=** parity · **+** RA
ahead (detail in §4).

| # | Dimension | OpenCode (v2, Nov 2026) | Muse Code (1.4.x, Oct 2026) | Claude Code (2.1.336, Dec 2026) | RA at `d1f429e` (evidence) | Gap |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | CLI UX: help, completions, exit codes, `--json` | Per-command `--help`; grouped commands (`session list/export/import/delete`, `mcp add/auth/debug`, `auth login/list/switch`); `--format json` NDJSON on `run`; `stats --json` | Consistent `--help` per command; `exec --json` JSONL; documented exit codes 0/1/2/130/143 | `claude -p` exit-1-on-failure hardened v2.1.314–319; `--output-format json/stream-json`; `plugin validate --json` | Per-command help registry + did-you-mean + help-drift guard test (`ra/src/cli-help.ts`, `docs/CLI_AUDIT.md`); completions bash/zsh/fish (`ra/src/completions.ts`); exit-code contract 0/1/2/3/4/5/130 (`docs/EXIT_CODES.md`, `ra/src/exit-codes.ts`); `--json` on status/sessions/doctor/cost/config + NDJSON run events (`ra/src/run-events.ts`); startup budget test (43ms help) | **= / +** on contract; **m**: no PowerShell completions, no dynamic (model/session) completion, doctor `--no-color` residual |
| 2 | TUI: streaming, diffs, approvals, themes, keybindings | Streaming TUI; `/diff` review panel on web; permission prompts inline; `tui.json` themes + merged custom keybinds + `diff_style`; leader key `ctrl+x` (models/themes/undo/redo/editor); `/editor` external compose; `!cmd` prompt interpolation; `/thinking` toggle | Streaming TUI; approvals inline (allow once / always in workspace / reject); `/theme`; `/effort` reasoning dial; `/plan` approval-gated; event-log rewind UI | Streaming; Manual mode per-edit side-by-side diff accept/reject; Plan as editable Markdown with inline comments; Shift+Tab mode cycle (Manual/Accept-edits/Plan/Auto); `@file#L37-42` line-range refs; checkpoints per prompt | Streaming with 40ms render batching + TTFT telemetry (`ra/src/tui/app.ts:910ff`); themes with live preview + persisted prefs (`app.ts:420ff`); fuzzy `/` palette (commands/agents/files/models/themes); mouse + explorer; **but** `/diff` is post-hoc checkpoint→current text (`ra/src/commands/index.ts` diff case), edits apply before review; `config.keybinds` wired only in legacy TUI (`ra/src/tui/legacy.ts:138`), main TUI hardcodes keys; no `$EDITOR` compose, no `!cmd` interpolation, no image attach (output placeholders only, `ra/src/tui/images.ts`) | **B** (diff/plan approval, §2 B3) · **M** (keybindings/editor/attach, M4) |
| 3 | Tools: edit/search/bash/subagents/todo | read/edit/write/patch, glob/grep/list, bash, webfetch/websearch, task (subagents), todowrite, lsp, skill, question | Managed bash (stage-wise review), subagents in isolated worktrees (8 default, ≤64), workflows ≤1000 children, `request_user_input` tool, background observer agents | Read/Edit/Write, Bash (+ background tasks), Grep/Glob, Task subagents + agent teams, TodoWrite, WebSearch/WebFetch built in, IDE diagnostics via MCP | WRITE/EDIT/MULTIEDIT with per-profile format enforcement (diff/search-replace/whole-file, `ra/src/agent.ts:687ff`), READ/OUTLINE/DIAGNOSE/GLOB/GREP/BASH/TEST/WEBFETCH/WEBSEARCH/TODO/TASK/MCP/SKILL/REPOMAP (`ra/src/tools/index.ts`, `ra/src/permission.ts:8`); TF-IDF semantic search (`ra/src/search.ts`); LSP client + diagnostics (`ra/src/diagnostics.ts`); **but** no question/ask-user tool, bash is synchronous (no background run + poll), WEBSEARCH needs Brave/Tavily key (`tools/index.ts:275`), LSP navigation (defs/refs) not exposed as tools (regex OUTLINE instead) | **M** (M10) |
| 4 | Permissions & sandbox modes | allow/ask/deny per tool incl. `external_directory`, `doom_loop`; `--auto` approves non-denied; bash pattern rules; child sessions inherit deny rules | Profiles Ask me / Auto-review (model judge, default) / Read-only / Unrestricted (`--yolo`); sandbox ON by default (Seatbelt/bubblewrap/Windows), `.git`/`.muse`/`.agents` read-only, per-host network approval via proxy, compound commands reviewed stage-wise, fail-closed if containment unconfirmed | Modes default(Manual)/acceptEdits/plan/auto(classifier)/dontAsk/bypassPermissions; deny>ask>allow first-match; sandbox OFF by default (Seatbelt/bubblewrap+socat, none on native Windows), proxy network allowlist, `sandbox.failIfUnavailable` opt-in | Permission engine allow/ask/deny + bash segment-wise rules + cannot-check fail-closed (`ra/src/permission.ts`, `ra/src/check-failure.ts`); sandbox workspace-write/read-only/off, Seatbelt + bubblewrap, network deny/allow (`ra/src/sandbox.ts`); **but `ask` is broken**: `canRunTool(config, tool)` is called with no `onAsk`/`autoApprove` in the agent path (`ra/src/agent.ts:657`), so every `ask` rule silently denies — there is no interactive approval prompt, no allow-once/always UX, no mode cycle, no per-host network approval, no Windows sandbox backend, no workspace-trust gate before project hooks/MCP load | **B** (B1) · **M** (M5 sandbox depth, M6 trust) |
| 5 | Sessions: resume, fork, share | Shared-server session DB; `--continue/-c`, `--session/-s`, `--fork`; `/sessions` switch; `session export/import/delete` (export `--sanitize`); `/share` + `/unshare` hosted links; `/undo`+`/redo` Git-backed per message | Append-only event log: crash resume, `/rewind`, `/fork`, side conversations, trajectory export; `--session-id` continuity across processes; inter-session messaging; `/resume-claude` + `/resume-codex` imports | `--resume`/`--continue`; checkpoint before every prompt; rewind code and/or conversation, fork from any message; session tabs in VS Code | Sessions persist per cwd (`ra/src/server/session.ts`), `ra sessions [--kill/--switch] [--json]`, reattach summary, sanitized `ra export`, replay/time-travel (`ra/src/server/replay.ts`), checkpoint undo of latest edit batch (`ra undo`); **but** no `--continue`/`--session` launch flags, no fork, no rewind-to-message, no redo, no import, no share link; store is a non-atomic whole-file `writeFileSync` (`session.ts:27`) and `loadSession` throws on corrupt JSON — a crash mid-save can brick the session | **B** (B2) |
| 6 | MCP support | `mcp add/list/auth/logout/debug` CLI; local + remote servers; OAuth; per-agent config; status surface | stdio + streamable HTTP in `mcp_servers`; OAuth 2.1 `muse mcp login`; named toolsets; read-only tools skip approval | `claude mcp add` (http/stdio), scopes local/project (`.mcp.json`)/user; `mcp__server__tool` permission names + wildcards; `claude mcp serve` (runs as MCP server) | Client depth is real: stdio + HTTP + SSE + OAuth 2.1 PKCE + tool search + per-server allow/deny + elicitation decision logic (`ra/src/mcp.ts`, 619 lines); **but** no `ra mcp` management CLI (hand-edit `ra.json` only), no connection-status/debug surface, elicitation has no TUI prompt (noted in code, `mcp.ts:603`), RA cannot serve as an MCP server | **M** (M1) |
| 7 | Skills / plugins / hooks | Skills (SKILL.md), plugins with lifecycle hooks (`session.*`, `permission.asked/replied`, `tui.*`), `plugin list/update`, custom commands `.opencode/commands/` | Built-in skills (`/plan`, `/grill`, `/taste`); imports Claude/Codex skills + `/migrate` memory/MCP; lifecycle hooks; saved JS workflows | Skills `.claude/skills/` invoked as `/name` with `$ARGUMENTS`; 33 hook events × 5 handler types; plugins package skills/agents/hooks/MCP; `plugin validate`; subagents `.claude/agents/*.md` | Skills from `.agents/skills` + compat dirs (`~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`) via SKILL tool (`ra/src/skills.ts`); custom slash commands from Markdown (`ra/src/commands/index.ts:45`); native hooks 10 events, blocking, fail-closed, audit log (`docs/HOOKS.md`, `ra/src/hooks/`); plugin **import** from 5 ecosystems, 264/264 conformance (`ra/src/plugins/import.ts`); **but** no RA-native plugin install/list/update/validate lifecycle, no marketplace, skills not slash-invocable with arguments, hook surface smaller than Claude's 33 events (no PermissionRequest/Notification-class events) | **M** (M11) · **+** import breadth |
| 8 | Config system | `opencode.jsonc` + `$schema` IntelliSense; `tui.json` separate; global→project precedence; compaction/watcher config | `~/.config/muse/settings.json`; managed config planes (`config validate --plane`, `config status`); per-run `--config KEY=VALUE`; instruction-file walk to `.git` boundary | `.claude/settings.json` scopes (managed policy/user/project/local); path-scoped `.claude/rules/`; `CLAUDE.md` hierarchy + auto-memory | `ra.json` + profiles + project override + env overrides; `ra config show/path/validate/edit` with per-key provenance + secret masking (`ra/src/config-cli.ts`, ahead of peers); AGENTS.md/RA.md chain + `paths:` rules (`ra/src/rules.ts`); **but** no published JSON Schema for editor IntelliSense, no managed/policy plane, no per-run `--config KEY=VALUE`, no `/permissions` rule viewer, no workspace-trust prompt | **M** (M6) · **+** provenance UX |
| 9 | Model switching mid-session | `/models` modal + `ctrl+x m`; `--model provider/model` per run; `ctrl+t` cycles thinking variants; per-agent models | `/model` picker (also sets reasoning level); `/effort` dial (none→ultra); `--model` + `--reasoning-effort` flags | `/model` switcher; per-subagent model in frontmatter; fast-mode toggles | Palette `model:`/`model-small:` switch for big/small slots, session-only (`ra/src/tui/app.ts:739ff`); per-agent models + Provider Mosaic fallback + harness re-resolution per fallback (ahead, §4); **but** no `--model` on `ra run`, switch not persisted, picker catalog = config models + Ollama probe only, no reasoning-effort/thinking surface at all | **B** (B5) |
| 10 | Cost / usage display | `stats` + `--json`; per-session cost in TUI | `muse usage` (allowance + reset times); thinking tokens billed as output, surfaced via `/effort` | `/usage`, `/cost`; `total_cost_usd` in `-p` JSON; credential expiry in JSON (v2.1.31x) | Per-model tokens+USD in TUI after each reply + `ctx %` pressure (`ra/src/tui/chrome.ts:107`), `ra cost/usage`, Board Band with lane windows + reset countdowns (`ra/src/usage-lanes.ts`), NDJSON run totals; unpriced models labelled, never $0 | **= / +** · **m**: no provider-plan allowance view (subscription windows), no customisable statusline |
| 11 | Error surfaces & recovery | Provider errors surfaced; auto-fallback is a plugin, not core; `/compact` manual + auto compaction config | Replay-exact event log; session resumes through auto-update (≥1.4.11); transport trace with scrubbed credentials | Startup failures exit 1 with restore guidance (invalid `~/.claude.json`, v2.1.318); sandbox-config validation stops startup (v2.1.323); retry watchdog caps at usage limits (v2.1.336); auto-compact + `/compact` | Typed provider errors + pacing hints, fallback chains with per-attempt profile re-resolution, stall detector, self-heal retry, context-pressure handoff/resume, fail-closed cannot-check law (`ra/src/check-failure.ts`), doctor with stable IDs; **but** no manual `/compact` command (compaction is automatic only, `ra/src/compaction.ts`), session-store corruption crashes `loadSession`, no crash-mid-turn resume flag (ties to B2), unclassified errors still print stacks (`docs/EXIT_CODES.md`) | **M** (M7) · **+** fallback/cannot-check depth |
| 12 | Onboarding / install | curl installer + npm/brew/scoop/choco + desktop download; `/connect` provider picker incl. ChatGPT/Copilot subscription login; `/init` generates AGENTS.md | curl installer → launcher in `~/.local/bin`, self-updating; `muse login` browser flow or `META_API_KEY`; `muse init` | Native installers; browser sign-in to Claude plan; `/init` writes CLAUDE.md from repo scan | `install-ra.sh` (macOS/Linux) installs git+Bun, clones, idempotent (`install-ra.sh`, 3-OS CI install-proof); `ra setup` scans Ollama/LM Studio/llama.cpp and ping-tests lanes (ahead for local); **but** no packaged binary/brew/npm, no self-update, Windows = manual Git-Bash path (installer dies on non-mac/Linux), no subscription/OAuth provider login (manual `{env:VAR}` keys only), `ra init` only marks the project — it does not generate AGENTS.md from a repo scan | **M** (M3, M12) |
| 13 | Headless / CI mode | `run` with `--model/--agent/--session/--continue/--file/--format json/--auto/--worktree/--standalone`; `serve` OpenAPI + SDK; GitHub Action via `github install` | `exec` with `--json` JSONL, `--prompt-file`, `--max-model-steps`, `--session-id`, `--output-schema`, `--config`, `--worktree`; SDKs (TS/Python); documented exit codes | `-p` with `--output-format text/json/stream-json`, `--max-turns`, `--max-budget-usd`, `--allowedTools`, `--permission-mode`, `--bare`, `--resume`; Agent SDK (TS/Python); GitHub Action | `ra run` + `--json`/`--format ndjson` + exit contract + GitHub workflow (`.github/workflows/ra-agent.yml`); daemon HTTP API + Board; **but** `ra run` flags stop at `--quick/--verify/--json/--format/--cwd` (`ra/src/cli-help.ts:31ff`): no `--model/--agent`, no `--max-turns/--max-budget-usd`, no stdin/`--prompt-file`, no `--output-schema`, no session continuity, no `--allowedTools`/permission-mode flags, no `--bare` predictable start, no published SDK | **B** (B4) |
| 14 | IDE integration | VS Code/Cursor/Windsurf/VSCodium extension (auto-installs from integrated terminal, selection context, `@File#L` refs); ACP for Zed; desktop app (mac/win/linux); web UI with review panel | Terminal-only (no IDE extension in sources); SDK + `muse serve` session protocol for embedding | Native VS Code extension (Anthropic, 30M+ installs): inline side-by-side diffs, plan review with comments, @-mentions with line ranges, checkpoints, session tabs; JetBrains plugin; desktop + web + Remote Control | JSON-RPC stdio bridge with 5 methods (`ra/health|sessions|session|message|run`, `ra/src/ide.ts`) + Board web observability (`docs/WEB_UI.md`); **but** no installable VS Code/JetBrains extension, no selection/active-file context, no inline diff surface, no ACP; Board observes runs, it is not a coding surface | **M** (M2; blocker only if V1.0 claims IDE parity) |


## 2. Gap list (rated)

### Blockers — a V1.0 parity claim fails without these

- **B1 · Interactive approvals UX (permissions that actually ask).**
  RA's `ask` permission level silently denies: the agent path calls
  `canRunTool(config, tool)` with no approval callback
  (`ra/src/agent.ts:657`), so a user who configures `ask` gets
  refusals, never a prompt. Peers all ship the prompt: Claude Code
  Manual mode (Yes / Yes-don't-ask-again / No, Esc cancels) plus
  Shift+Tab mode cycling; Muse allow-once / always-in-workspace /
  reject with an Auto-review judge profile; OpenCode ask prompts +
  `--auto`. Needed: TUI approval prompt (once / always-this-prefix /
  reject) wired through `onAsk`, persisted prefix rules, a
  mode surface (plan / ask / auto-approve-edits / read-only),
  headless behaviour defined (deny-by-default + `--auto`-equivalent
  flag), approval events in NDJSON + Board.
- **B2 · Session continuity: continue / fork / rewind / redo.**
  RA persists sessions but offers no `--continue`/`--session`
  launch, no fork, no rewind-to-message (code + conversation), no
  redo, no import. All three peers ship continue+resume+fork;
  Claude checkpoints every prompt; Muse's event log gives
  crash-resume + `/rewind` + `/fork`; OpenCode adds export/import
  and share links. RA's checkpoint undo restores only the latest
  edit batch and only via CLI. Needed: `ra -c/--continue`,
  `--session <id>`, session fork, per-message rewind (conversation
  + files), redo, session import; atomic session writes +
  corrupt-store recovery (today `loadSession` throws on bad JSON,
  `ra/src/server/session.ts:21`).
- **B3 · Pre-apply diff review + plan approval loop.** RA applies
  WRITE/EDIT immediately; `/diff` afterwards shows
  checkpoint→current as text. `/plan` runs the thoth role — there
  is no plan document the user approves before edits begin, and no
  mode where edits wait for review. Claude Manual mode shows each
  edit as a diff with accept/reject; its Plan mode opens an
  editable plan and waits; Muse `/plan` is approval-gated;
  OpenCode's Plan agent is read-only by permission. Needed: an
  approval-gated edit path (diff preview → accept/reject per file
  or hunk) and a plan mode whose plan is a reviewable artifact
  with an approve→execute transition.
- **B4 · Headless/CI flag contract.** `ra run` accepts only
  `--quick/--verify/--json/--format/--cwd`. CI users need the
  peers' surface: per-run `--model`/`--agent`, `--max-turns` and
  `--max-budget-usd` caps, prompt from stdin/file, session
  continuity (`--session/--continue`), tool/permission scoping
  (`--allowedTools`-equivalent + permission mode), structured
  final answer (`--output-schema`), and a `--bare`-style
  predictable start. Exit codes and NDJSON are already at parity;
  the flags around them are not.
- **B5 · Model + effort switching.** Mid-session model switching
  exists only as session-only palette entries over config/Ollama
  models; `ra run` has no `--model`; there is no
  reasoning-effort/thinking control anywhere. Peers: `/model`
  picker + `/effort` (Muse), thinking-variant cycling
  (OpenCode `ctrl+t`), per-run `--model` (all). Needed: `--model`
  on run/TUI launch, persisted switch, catalog-backed picker
  (models.dev data RA already ingests), and an effort surface
  mapped onto harness profiles (reasoning fields exist in the
  matrix; no user control reaches them).

### Majors — visible daily gaps

- **M1 · MCP management surface.** No `ra mcp add/list/auth/debug`,
  no connection-status view, no TUI elicitation prompt (code notes
  the missing seam, `ra/src/mcp.ts:603`), no MCP-server mode.
  Client protocol depth (stdio/HTTP/SSE/OAuth/tool-search) is at
  parity; operability is not.
- **M2 · IDE integration.** `ra/src/ide.ts` is a 5-method JSON-RPC
  stub, not an extension. No VS Code/JetBrains package, no
  selection context, no inline diffs, no ACP. Rated major, not
  blocker: P8's bar is a CLI claim; the moment V1.0 marketing
  says "IDE parity", this becomes a blocker.
- **M3 · Distribution & self-update.** Clone+Bun install only; no
  binary/brew/npm package, no `ra update`, installer refuses
  Windows. Peers ship single-command native installs and
  self-updating launchers. W5's "install path clean" gate needs
  at minimum a packaged release + update check.
- **M4 · TUI input depth.** `config.keybinds` honoured only by the
  legacy TUI; main TUI keys hardcoded. No `$EDITOR` compose, no
  `!cmd` interpolation, no image/file attach input, `@file`
  without line ranges, no vim mode, no message queueing/steering
  while a turn runs (Muse `muse_steer`, Claude background
  tasks). Peers treat these as table stakes.
- **M5 · Sandbox depth.** Binary network deny/allow vs peers'
  per-host approval through a proxy (Muse proxy-only default;
  Claude proxy allowlist). No Windows backend; Linux without
  bubblewrap fails closed with no guided fallback; MCP/hooks run
  outside the sandbox without an in-UX disclosure. RA's
  segment-wise bash policy + cannot-check law are ahead (§4) —
  the network/Windows story is the gap.
- **M6 · Config trust & policy.** No workspace-trust gate: a
  cloned repo's project config/hooks/MCP load without the
  trust prompt peers show (Codex keeps project config+MCP off in
  untrusted folders; Muse `--trust-workspace`). No published
  JSON Schema, no managed/policy plane, no per-run
  `--config KEY=VALUE`, no `/permissions` viewer.
- **M7 · Recovery ergonomics.** No manual `/compact`; session
  store non-atomic and crash-fragile (see B2); no
  usage-limit retry watchdog semantics (Claude v2.1.336); no
  "resume after crash mid-turn" path. RA's provider fallback,
  stall detection, and handoff/resume machinery are ahead — the
  user-facing recovery verbs are missing.
- **M8 · Subagent steering.** Legion is deeper than peers'
  subagents (§4), but a user cannot message/steer a running
  subagent, resume a finished one, or pick its model from the
  TUI. Peers: Claude background tasks + agent-team inbox; Muse
  mid-turn steer + inter-session messaging. RA team mail
  (`ra team mail`) is adjacent, not equivalent.
- **M9 · Question tool + background bash.** The model cannot ask
  the user a structured question mid-run (peers: question /
  `request_user_input` tools), and bash runs synchronously to
  timeout — no background execution with output polling for
  long builds/servers. Both are daily-workflow features.
- **M10 · Tool-surface leftovers.** WEBSEARCH requires a
  Brave/Tavily key where peers bundle search; LSP navigation
  (definitions/references) not exposed as agent tools (OUTLINE is
  regex-based); no per-tool output verbosity toggle in TUI
  (`/details` equivalent is partial).
- **M11 · Plugin/skill lifecycle.** Import from 5 ecosystems is
  ahead; RA-native lifecycle is absent: no plugin
  install/list/update/validate, no marketplace, skills not
  slash-invocable with `$ARGUMENTS`, hook events 10 vs Claude's
  33 (no PermissionRequest/Notification equivalents).
- **M12 · Provider auth & `/init`.** No subscription/OAuth login
  flows (OpenCode `auth login` incl. ChatGPT/Copilot; Claude/Muse
  browser sign-in) — cloud providers mean hand-managed
  `{env:VAR}` keys. `ra init` marks a project but does not scan
  the repo and generate AGENTS.md the way peers' `/init` does.
  Local-server setup (`ra setup`) is ahead; cloud onboarding is
  behind.

### Minors — polish, grouped as one ROADMAP item

- **m1** PowerShell completions + dynamic completion (models, sessions).
- **m2** Doctor `--no-color` (residual from `docs/CLI_AUDIT.md`); man pages.
- **m3** User theme files + `diff_style` (auto/stacked/side-by-side) config.
- **m4** Provider-plan usage view (allowance + reset) beside lane windows; customisable statusline.
- **m5** Hosted session share links (RA export-only today; privacy-defensible, still a parity delta).
- **m6** `ra github install` wizard + PR-review mode (workflow file exists; setup is manual); GitLab path.
- **m7** Desktop/web coding surface beyond the Board observability UI (explicit non-goal candidate for a CLI-scoped V1.0).
- **m8** Voice input (Muse ships it off-Windows; out of CLI-parity core).
- **m9** Desktop notifications on turn completion (TUI `notify` pref exists; delivery unverified).
- **m10** Thinking/reasoning block visibility toggle in TUI (lands with B5's effort surface).

## 3. V1.0 blocker checklist

V1.0 may claim parity only when every box is checked with its
proof in-repo (W5 gate):

- [ ] B1 approvals: `ask` prompts in TUI (once/always/reject), mode cycle, headless deny+flag semantics, NDJSON/Board events — tests pin prompt, persistence, and silent-deny regression.
- [ ] B2 sessions: `--continue/--session` launch, fork, rewind (code+conversation), redo, import; atomic writes; corrupt-store recovery test.
- [ ] B3 diff/plan: pre-apply diff accept/reject; plan artifact + approve→execute; tests pin no-write-before-approve.
- [ ] B4 headless: `--model/--agent/--max-turns/--max-budget-usd/--prompt-file/stdin/--session/--allowedTools/--output-schema/--bare` on `ra run`, contract-tested like NDJSON.
- [ ] B5 model/effort: `--model` per run, persisted TUI switch over catalog picker, effort control mapped to harness profiles.
- [ ] All majors M1–M12 either landed or explicitly scoped out of the V1.0 claim in README/CHANGELOG (silent omission = claim failure).
- [ ] W2 reliability sweep green (zero known crash paths) — session-store and `ask`-deny defects above are its first pins.
- [ ] Live tuned cells ≥4 families (W3) so "model-agnostic" is measured, not asserted.

## 4. Where RA is ahead (evidence)

- **Harness matrix + tuned-labelling gate.** 100 per-model
  profiles (context budget, repair strategy, edit format, retry,
  self-review, role fit) resolved through one wiring layer for
  runner/MoA/Legion/fallbacks (`ra/src/harness/`,
  `docs/HARNESS_MATRIX.md`); a profile earns `tuned` only from a
  live full-suite summary with scaffold provenance
  (`benchmarks/eval-status.json`). No peer tunes its harness per
  model or gates the claim on bench provenance; OpenCode is
  provider-agnostic but ships one harness shape.
- **Hybrid ladder.** L0–L4 intelligence levels as config slots,
  evidence-ranked routing with a decision journal, modes
  (OFFLINE/LOCAL-FIRST/HYBRID/PERFORMANCE/CLOUD-ONLY) and budgets
  enforced at one provider-gateway choke point, sanitized mentor
  escalation with return-to-local, verified-solution experience
  store (`docs/ADAPTIVE_HYBRID.md`, `ra/src/routing-engine.ts`,
  `ra/src/escalation.ts`, `ra/src/experience-store.ts`). Peers
  route to one vendor's models; none enforces local-first law in
  the provider client.
- **Tribunal.** Independent code/testing/security/visual review
  over the run diff, self-judging blocked by name, test-weakening
  guard, planted-secret/dangerous-command scans
  (`ra/src/tribunal.ts`). Peers rely on the same model reviewing
  itself or on hooks the user writes.
- **Legion + packs.** ≤128 subagents, zero-token tool workers
  (global + project-scoped), reserve-before-spawn budgets, scope
  claims, worktree isolation, result cache (`ra/src/legion/`);
  declarative fleet packs with read/write tool classes and
  battery discipline (`packs/`, `docs/PACKS.md`). Muse workflows
  and Claude agent teams are the closest peers; neither has
  zero-token workers or pack-encoded test discipline.
- **Board.** Web control plane: Band telemetry (cost/tokens/lane
  windows), 128-node tree, MoA/swarm/diff/provider/harness/bench
  views over SSE (`docs/WEB_UI.md`, `ra/src/server/web.ts`).
  OpenCode's web UI is a coding surface; the Board's
  observability depth (harness scores, gate state, lane burn)
  has no peer equivalent.
- **Bench programme.** Constant-scaffold comparisons (only the
  profile varies), recorded-vs-live labelling enforced in code,
  four-arm hybrid bench with held-out discipline
  (`benchmarks/RESULTS.md`, `ra/src/bench/`). Peers publish model
  scores; RA publishes harness deltas with provenance.
- **Provider breadth + local-first.** models.dev catalog (193
  providers), Ollama/LM Studio/llama.cpp discovery, air-gapped
  mode, usage-aware lane pacing (`anubis/src/catalog.ts`,
  `ra/src/usage-lanes.ts`). Claude Code and Muse Code are
  single-vendor; OpenCode matches breadth without the routing
  law or budgets.
- **CLI contract rigour.** Documented exit codes with typed
  classification, help-drift guard, non-TTY matrix, startup
  budgets, doctor with stable check IDs (`docs/EXIT_CODES.md`,
  `docs/CLI_AUDIT.md`). Claude Code's `-p` exit behaviour was
  only hardened in v2.1.314+ (Nov 2026).
- **Fail-closed check law.** Cannot-check moments (unparseable
  hook verdicts, unsegmentable bash, malformed rule globs) stop
  by name instead of proceeding unchecked; compound bash is
  policy-checked per segment (`ra/src/check-failure.ts`,
  `ra/src/permission.ts:69ff`, `docs/HOOKS.md`). Peers' hook
  systems do not specify cannot-check semantics.
- **Import breadth.** Plugin/skill/agent import from Claude
  Code, OpenCode, Cursor, Cline, Codex stores (264/264
  conformance) and skill compat dirs (`ra/src/plugins/import.ts`,
  `ra/src/skills.ts`) — RA meets users where their existing
  setup lives; peers import far less.
- **MoA + workflows + swarms.** Cross-model proposals/critics/
  synthesis (`ra/src/moa/`), typed saved workflows with per-step
  budgets/checkpoints (`ra/src/workflows/`, `docs/WORKFLOWS.md`),
  worktree swarms with explicit apply (`ra/src/swarm.ts`).
- **i18n + openness.** 5-locale TUI/agent language
  (`docs/I18N.md`); MIT, zero runtime deps, Bun startup ~43ms.
  Claude Code and Muse Code CLIs are proprietary.

## 5. Sources (accessed 2026-12-08)

OpenCode:
- https://devhints.io/opencode — v2 cheatsheet, Nov 2026 (sessions, run flags, shared server)
- https://www.opencode.asia/cli/ — CLI reference (fork/continue, agent create, mcp CLI)
- https://www.opencode.asia/tui/ — TUI commands, keybinds, diff_style, share/undo/redo
- https://www.mager.co/blog/2026-08-09-opencode-cli-commands/ — CLI commands cross-checked Aug 2026
- https://www.paralect.com/stack/opencode — desktop/IDE/GitHub surfaces, v1.18 Oct 2026
- https://editors.dev/agents/opencode/ — surfaces checked 6 Dec 2026

Muse Code:
- https://dev.meta.ai/docs/muse-code/configuration — settings, flags, effort, headless (vendor docs)
- https://musecodes.io/docs/ — quickstart, permissions, headless/CI
- https://www.anchorterminal.com/tools/muse-code — 1.4.13/1.4.14, sandbox/profiles/MCP, verified 12 Oct 2026
- https://www.aiagentslist.io/agents/muse-code — workflows, event log, session messaging

Claude Code:
- https://makikub.github.io/claude-code-doc-changelog/changes/2026-12-04.html — 2.1.336, 3 Dec 2026
- https://getinto-testmuai.com/blog/claude-code-headless/ — headless flags checked 5 Dec 2026
- https://handbook.reopt.ai/en/books/claude-code-advanced/headless — v2.1.309–325 exit/startup hardening
- https://pulore.com/blog/claude-code-vs-codex — sandbox/permissions, checked 12–15 Nov 2026 (2.1.322–325; Codex 0.167–0.169)
- https://www.myandroidsolutions.com/2026/11/12/claude-code-skills-hooks-subagents-codex/ — hooks 33 events, skills, subagents, 12 Nov 2026
- https://techpilot.ai/how-to-use-claude-code-in-vs-code/ — VS Code extension, 15 Nov 2026
- https://www.zeniteq.com/editorial/listicles/5-best-ai-coding-assistants-for-vs-code-in-2026-0etc2y — Dec 2026 IDE comparison

RA: repo at `d1f429e` — paths cited inline; `docs/CLI_AUDIT.md`
(2026-12-04) for the prior CLI scorecard this audit extends.
