<div align="center">

<img src="assets/brand/readme-header.svg" alt="FEVERBUG" width="100%">

<br>

[![License: MIT](https://img.shields.io/badge/license-MIT-AC91FF?style=for-the-badge)](LICENSE)
[![verify](https://github.com/zarigata/RA/actions/workflows/test.yml/badge.svg)](https://github.com/zarigata/RA/actions/workflows/test.yml)
[![Bun](https://img.shields.io/badge/runtime-Bun-141414?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh/)
[![TypeScript](https://img.shields.io/badge/core-TypeScript-1f6feb?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
![Local First](https://img.shields.io/badge/AI-local--first-3f7f68?style=for-the-badge)
![MoA](https://img.shields.io/badge/orchestration-Mixture%20of%20Agents-734b9e?style=for-the-badge)

### Code like it's 1999. Think like it's tomorrow.

**FeverBug** (formerly RA — Relic Agent) is a local-first, provider-agnostic AI coding runtime by [FeverDream.dev](https://feverdream.dev), built for serious vibe coding.
It can use small local models for high-volume work, larger cloud models for hard problems, specialist agents for different engineering roles, and checkpoints/tests to keep autonomous work recoverable.

Your machine. Your rules. The `feverbug` command runs the same CLI as the legacy `ra` and `anubis` commands, which keep working during the migration.

> **Honest status:** FeverBug is under active development. It is not yet proven better than established coding tools in head-to-head comparisons, and this README makes no such claim. This README now uses the FeverBug name; compatibility names remain where they are real — the repository slug, the legacy `ra`/`anubis` commands, `RA_*` environment variables, and `~/.ra` paths — and other docs still use the old name in places while the rebrand rolls out in stages.

[Quick start](#quick-start) · [TUI](#the-terminal-workspace) · [Why FeverBug](#why-feverbug) · [Architecture](#how-feverbug-thinks) · [Agents](#the-agent-legion) · [Models](#use-the-right-model-for-the-right-job) · [Roadmap](#where-feverbug-is-going)

</div>

---

## Vibe coding should be more than one giant chat

Most AI coding workflows eventually hit the same walls:

- the expensive model gets used for everything, including boring work;
- long sessions accumulate junk context until quality collapses;
- one model plans, codes, reviews, and judges its own work;
- provider limits or context overflow can kill a long run;
- autonomous edits are difficult to inspect or recover;
- local GPUs sit idle while cloud tokens get burned;
- adding more agents often means adding more prompt bloat.

FeverBug is being built around a different assumption:

> **The best coding system is not necessarily the single best model. It is the system that can assemble the right context, route work to the right intelligence, verify the result, and recover when something fails.**

That is the core of FeverBug.

<a name="why-ra"></a>

## Why FeverBug

FeverBug is not trying to be another thin wrapper around an LLM API. It is an orchestration layer for turning a human goal into verified work.

| Problem | FeverBug's approach |
|---|---|
| Premium tokens disappear fast | Local/LAN models handle routine work; premium models are escalation targets |
| Small models choke on giant contexts | Adaptive context limits, pressure tracking, handoff packets, and fresh-run continuation |
| One model can confidently miss things | Mixture-of-Agents, critics, specialist roles, and independent worktree teams |
| Providers fail or rate-limit | Provider Mosaic, explicit fallback chains, health/capability-aware routing |
| Autonomous changes feel risky | Checkpoints, undo, diffs, permissions, Git isolation, verification |
| Huge agent catalogs bloat prompts | Scoped agents today; semantic capability discovery is the next step |
| You own multiple GPUs/servers | FeverBug is designed around local/LAN endpoints, with a multi-node AI mesh as the north star |

### The goal

FeverBug should let you say things like:

~~~text
Build a production-ready dashboard for this API.
Use the existing design language.
Do not break the current authentication flow.
Run the tests, fix what fails, and explain the architecture when you finish.
~~~

…and let the runtime decide which agent should plan, which model should implement, which reviewer should attack the result, when to use your local GPU, and when a harder cloud model is actually worth the tokens.

<img src="docs/assets/feverbug-vibecoding-flow.svg" alt="FeverBug vibe coding flow" width="100%">

## What already ships

FeverBug is under active development, but the core runtime is real. The current repository includes:

| Capability | Status | What it means |
|---|:---:|---|
| Full-screen interactive TUI + headless CLI | ✅ | Responsive terminal chrome, search palette, themes, mouse/keyboard controls, ASCII fallback, and <code>ra run</code> automation |
| 76 visible specialist agents | ✅ | Core roles plus engineering specialists |
| Layered Mixture-of-Agents | ✅ | Multiple proposals, critics, synthesis, agreement/disagreement |
| Provider Mosaic | ✅ | Capability-aware routing across local, LAN, cloud, and compatible endpoints |
| Hybrid routing modes | ✅ | <code>local-first</code>, <code>quality-first</code>, <code>balanced</code>, <code>economy</code> |
| Low-context runtime | ✅ | Model context registry, pressure thresholds, handoffs, continuation, escalation |
| Native Ollama context control | ✅ | Sends <code>num_ctx</code> instead of assuming the server reserved the requested window |
| Sessions + replay | ✅ | Persistent work across terminal sessions |
| Checkpoints + undo + diff | ✅ | Recover edits instead of treating every autonomous write as irreversible |
| Git worktree swarms | ✅ | Parallel isolated implementation tasks before explicit integration |
| MCP + skills + plugins | ✅ | Extensible tools and capability surfaces |
| Local/LAN + OpenAI-compatible endpoints | ✅ | Ollama, LM Studio/llama.cpp-compatible servers, cloud providers |
| Air-gapped mode | ✅ | Local-only operation path |
| 5-language i18n | ✅ | TUI chrome + agent output language (en · pt-BR · ja · de · pl), locale auto-lock, see [docs/I18N.md](docs/I18N.md) |
| Plugin import from 5 ecosystems | ✅ | claude-code, cursor, opencode, cline, codex — agents, commands, skills, rules, MCP, hooks; 264/264 conformance |
| Command sandboxing | ⚠️ | Useful boundary with platform limitations; not a hostile-code VM |
| Semantic capability search | 📋 | Planned: retrieve only the agents/tools/plugins needed for the task |
| Multi-node GPU scheduler | 📋 | Planned: treat multiple AI servers as one local compute fabric |
| Time-aware CRT ambient TUI | 📋 | Planned: CRT terminal scenes without blocking work |

**Legend:** ✅ shipped · ⚠️ shipped with limitations · 📋 planned

For architecture and the agent catalog, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/AGENTS-CATALOG.md](docs/AGENTS-CATALOG.md).

## The idea in one sentence

### Use cheap intelligence for volume. Use expensive intelligence for leverage.

A normal AI coding client tends to behave like this:

~~~text
every task ─────────────────────────────► biggest model
                                           $$$$$$$$$
~~~

FeverBug is designed to behave more like this:

~~~text
repo scan ───────► local model
summaries ───────► local model
tests ───────────► local model
routine fixes ───► local / cheap model
critics ─────────► local / mixed models

hard architecture ─┐
deep debugging ────┼────────► stronger model only when needed
final synthesis ───┘
~~~

The point is not “local at all costs.” The point is **capability per token, per second, per task**.

<a name="how-ra-thinks"></a>

## How FeverBug thinks

FeverBug splits a coding request into responsibilities instead of asking one model to do everything.

~~~mermaid
flowchart TB
    U[Developer intent] --> A[Orchestration]
    A --> C[Context + project memory]
    C --> R[Provider Mosaic / capability router]

    R --> L[Local / LAN models]
    R --> P[OpenAI-compatible endpoints]
    R --> X[Cloud / premium models]

    A --> G[Agent registry]
    G --> T[Thoth · plan]
    G --> B[Ptah · build]
    G --> M[Ma'at · verify]
    G --> S[Sekhmet · attack]
    G --> I[Isis · research]
    G --> D[Seshat · document]

    T --> TOOL[Files · shell · search · MCP · skills · Git]
    B --> TOOL
    M --> TOOL
    S --> TOOL

    TOOL --> V[Tests / diagnostics / review]
    V --> H[Checkpoint + handoff + session state]
    H --> A
~~~

The orchestration is deliberately asymmetric. A 9B or 20B local model does not need to beat a frontier model at everything to be useful. It only needs to be good enough at the specific work FeverBug gives it.

## The low-context runtime

Long autonomous coding sessions fail in an ugly way when the runtime pretends every model has unlimited usable context.

FeverBug now treats context as a constrained resource.

The runtime can resolve a model's usable window from configuration, live information, static knowledge, and server caps. It also tracks prompt pressure during a run.

~~~text
0% ───────────────── 70% ───────────── 90% ───────────── 100%
      normal work      wrap-up mode      checkpoint +        overflow
                                        handoff/resume
~~~

At high pressure FeverBug can:

1. restate the original objective;
2. stop spawning unnecessary subagents;
3. finish only the most important remaining steps;
4. checkpoint a compact handoff packet;
5. resume in a fresh, shorter run;
6. escalate to a larger-context model only when policy allows it.

This is especially important for local models, where “advertised context” and “context your server actually allocated” are often two different numbers.

Use:

~~~bash
ra doctor
ra providers
ra eval --model <model>
~~~

to inspect model and context behavior.

<a name="the-egyptian-agent-legion"></a>

## The agent legion

The roles are engineering boundaries. Agent names below are the legacy internal ids (still used by `--roles` and config); Egyptian styling is retired from normal surfaces and remains only as the `RA_EGYPTIAN=1` opt-in.

| Agent | Engineering role |
|---|---|
| **Anubis** | orchestration, routing, task decomposition |
| **Thoth** | architecture, planning, reasoning |
| **Ptah** | implementation and construction |
| **Ma'at** | correctness, diagnostics, verification |
| **Sekhmet** | adversarial review, security, break-it thinking |
| **Isis** | research and evidence gathering |
| **Seshat** | documentation and structured knowledge |
| **Horus** | fast, cheap, lightweight tasks |

FeverBug also carries specialists for testing, databases, CI, security, refactoring, releases, documentation, and other engineering jobs.

Useful commands:

~~~bash
ra agents
ra agents new my-agent
ra moa "Review this architecture and surface disagreements"
ra moa "Design a safer migration" --roles thoth,maat,sekhmet --concurrency 3
ra moa "Audit the parser" --timeout 600        # per-run agent timeout (default 180s)
~~~

See [docs/AGENTS-CATALOG.md](docs/AGENTS-CATALOG.md) for the catalog.

## Mixture-of-Agents: don't let one model grade itself

For difficult tasks, FeverBug can ask several models or agents for independent proposals, then use critics and a synthesis stage.

~~~text
                    ┌─► proposal A ─┐
task ─► orchestrate ┼─► proposal B ─┼─► critics ─► synthesis ─► action
                    └─► proposal C ─┘
~~~

This matters because model diversity can expose disagreement that a single-agent loop would hide.

Use MoA for architecture decisions, risky migrations, security reviews, difficult debugging, or anything where “first answer wins” is a bad policy.

## Swarms: parallel coding without trampling the same tree

FeverBug can use Git worktrees to isolate parallel implementation attempts or task branches.

A swarm can explore several solutions without letting every agent write into the same working directory. Integration stays explicit.

That makes FeverBug suitable for workflows like:

~~~text
Agent A ─► frontend implementation ─┐
Agent B ─► API implementation ──────┼─► review/apply
Agent C ─► tests + edge cases ──────┘
~~~

Git remains the recovery boundary. FeverBug's sandbox and permissions are additional defenses, not replacements for source control.

## Use the right model for the right job

FeverBug is provider-agnostic. The repository already has paths for:

- local Ollama;
- remote/LAN Ollama;
- LM Studio and llama.cpp-compatible servers;
- Ollama Cloud;
- OpenAI-compatible endpoints;
- provider configurations for commercial APIs.

A practical FeverBug deployment can look like this:

~~~text
                     ┌──────────────────────────────┐
Mac / workstation ──►│ FeverBug                     │
                     │                              │
                     │  fast/meta ─► local 9B/20B  │
                     │  planning ───► LAN 20B/30B  │
                     │  coding ─────► LAN or cloud │
                     │  critic ─────► second model │
                     └──────────────────────────────┘
                               │
                  ┌────────────┴────────────┐
                  ▼                         ▼
          GPU server / Ollama       premium/SOTA API
~~~

The built-in routing modes are:

~~~bash
RA_ROUTING=local-first
RA_ROUTING=quality-first
RA_ROUTING=balanced
RA_ROUTING=economy
~~~

The current example environment supports endpoints such as:

~~~bash
OLLAMA_LAN_URL=http://192.168.1.100:11434
OLLAMA_LOCAL_URL=http://localhost:11434
LM_STUDIO_URL=http://localhost:1234
LLAMACPP_URL=http://localhost:8080
~~~

Do not copy the repository's example LAN address blindly; point FeverBug at your own host.

See [anubis/docs/PROVIDERS.md](anubis/docs/PROVIDERS.md) for provider configuration.

## Quick start

### One-liner (macOS + Linux)

Detects your OS and package-manager flavor, installs prerequisites (git, Bun), clones the repository, and puts `feverbug` (plus the legacy `ra`) on your PATH:

~~~bash
curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash
~~~

That tracks the moving `main` branch. For a pinned, verifiable
install, fetch the installer at an exact commit and pin the tree to
the same commit — the installer refuses to run `./install` unless
HEAD matches the pin, and prints the installed commit plus the
tree installer's sha256:

~~~bash
COMMIT=<full 40-character commit hash>
curl -fsSL "https://raw.githubusercontent.com/zarigata/RA/<commit>/install-ra.sh" -o install-ra.sh
# replace <commit> with $COMMIT, read the script, then:
RA_REPO_COMMIT="$COMMIT" bash install-ra.sh
~~~

Then open a new shell (or `source ~/.zshrc`) and type:

~~~bash
ra
~~~

### Manual install

Requirements: Git, [Bun](https://bun.sh/), and at least one model endpoint for live AI work.

~~~bash
git clone https://github.com/zarigata/RA.git
cd RA

./install
export PATH="$HOME/.local/bin:$PATH"

ra --version
ra setup
ra doctor
~~~

`ra setup` finds your local AI servers (Ollama, LM Studio, llama.cpp — localhost first, LAN opt-in), lets you pick a small (detector) and big (fixer) model, ping-tests them, and saves the lanes to your config. Re-run it any time with `ra setup --rescan`.

Launch the interactive workspace:

~~~bash
ra
~~~

## The terminal workspace

The TUI is meant to stay useful while FeverBug is planning, streaming, delegating, and verifying—not just look decorative.

~~~text
 ◆ FeverBug 26856.9  ·  default  ·  small planner  ·  big coder

   › you
     inspect this repo and fix the failing tests

   ◆ FeverBug
     I found the failing path. Applying the smallest safe patch…

 ╭ ◆ FeverBug ╼ / search · ? shortcuts ───────────────────────────────╮
 │ type your next instruction                                    │
 ╰───────────────────────────────────────────────────────────────╯
  / search   ctrl+p palette   ? keys   esc close   ctrl+d quit
  ~/project · ⑂ main
~~~

The interface includes:

- a responsive header that collapses cleanly on narrow terminals;
- distinct user, assistant, warning, streaming, and busy-state markers;
- a unified fuzzy palette for commands, agents, files, models, sessions, and themes;
- keyboard and mouse navigation, including right-click menus;
- markdown/table rendering, live streaming, activity state, and session context;
- persisted themes plus automatic light/dark terminal detection where supported;
- an ASCII-safe fallback for basic consoles and terminals with weak Unicode support.

Force portable ASCII chrome and splash art when needed:

~~~bash
RA_ASCII=1 ra
~~~

<code>TERM=dumb</code> also enables the ASCII glyph set automatically. The startup splash is off by default (P10.5); set <code>RA_SPLASH=1</code> to opt in (<code>RA_NO_SPLASH=1</code> always force-off). Egyptian styling (hieroglyph brand, god-name role display) is likewise opt-in via <code>RA_EGYPTIAN=1</code>; default surfaces are plain, with functional role names (planner, builder, reviewer…). Set <code>RA_LEGACY_TUI=1</code> to use the readline fallback.

Useful TUI controls:

| Key | Action |
|---|---|
| <code>/</code> | Search commands, agents, files, models, sessions, and themes |
| <code>Ctrl+P</code> | Open/close the palette |
| <code>?</code> / <code>F1</code> | Show shortcuts |
| <code>Esc</code> | Close overlays or cancel an active turn |
| <code>Ctrl+C</code> | Cancel active work; clear input when idle |
| <code>Ctrl+L</code> | Clear the visible conversation |
| <code>Ctrl+D</code> | Quit FeverBug |
| Mouse wheel | Scroll history |
| Right click | Open the FeverBug context menu |

Or run a task headlessly:

~~~bash
ra run "Inspect this repository, find the bug, fix it, and verify the result" --quick --verify
~~~

Run the release gate:

~~~bash
bash scripts/verify-release.sh
~~~

That gate is the repository's main confidence check: it runs the Bun test suites, compile/smoke checks, and repository hygiene verification used by GitHub Actions. Live-provider acceptance stays separate because private LAN endpoints and paid APIs are not appropriate mandatory CI dependencies.

### Hardening program (2026-11-10)

A six-wave stability/parity/release hardening pass landed:

- **1,177 offline tests, 0 fail** (ra 800 + anubis 377), all runnable with `bash scripts/verify-release.sh` under a clean `env -i`.
- **3-OS CI matrix** (Linux · macOS · Windows) + an install-proof job that clones the pushed tree through the installer and proves idempotency — see the matrix section above.
- **Plugin conformance at scale**: 264/264 real store entries from all five ecosystems import and produce live artifacts under isolation.
- **Dual-lane provider truth**: provider-block gateways route as cloud (no local bonus or local context cap on paid lanes), quota failover keyed correctly, `RA_LOCAL_ONLY=1` isolation.
- **i18n**: five-locale TUI + agent output language with locale auto-lock ([docs/I18N.md](docs/I18N.md)).
- **External benchmarks**: HumanEval+ 20/20 and Aider polyglot python 9/9 pass@1 on a private cloud gateway lane, single-attempt protocol, $1.67 total spend ([benchmarks/RESULTS.md](benchmarks/RESULTS.md)).
- **A full session log of the failure modes encountered and fixed** — endpoint outages, harness lies, product bugs, test-env traps — with root causes, fixes, and prevention notes: [docs/SESSION-LOG-2026-11-10.md](docs/SESSION-LOG-2026-11-10.md). If you want to know what can go wrong running FeverBug (or hardening it), read that first.

### CI matrix (Linux · macOS · Windows)

Every push runs the offline suites on all three desktop operating systems, plus a separate install-proof job that clones the pushed tree through `install-ra.sh` (Linux/macOS) or the manual `git clone` + `./install` path (Windows, via Git-Bash) and re-runs the installer a second time to prove idempotency. Windows lanes set `RA_ASCII=1` and skip POSIX-only tests (symlink surfaces, `env -i` isolation) via in-test platform guards — the same guards keep the suites runnable on any dev box, not just CI. The shared test list lives in [`scripts/offline-tests.txt`](scripts/offline-tests.txt), so the local gate and all CI lanes always run the same suite.

<a name="a-good-first-ra-setup"></a>

## A good first FeverBug setup

If you have one local GPU and access to a stronger cloud model, a sensible philosophy is:

| Work type | Suggested lane |
|---|---|
| Repo exploration | local |
| Summaries / context compression | local |
| Basic plans | local/LAN |
| Tests and diagnostics | local/LAN |
| Routine implementation | local/LAN |
| Hard implementation | stronger LAN/cloud |
| Adversarial review | different model from implementer |
| Final synthesis | strongest model when justified |

This is not a hardcoded rule. It is the mental model FeverBug's router is built to support.

## Everyday commands

| Goal | Command |
|---|---|
| Open TUI | <code>ra</code> |
| Fast coding run | <code>ra run "task" --quick</code> |
| Full run | <code>ra run "task"</code> |
| Verify artifacts | <code>ra run "task" --verify</code> |
| Machine-readable output | <code>ra run "task" --json</code> |
| Inspect last run | <code>ra last --json</code> |
| View files/timings | <code>ra files</code>, <code>ra timings</code> |
| Undo latest checkpoint | <code>ra undo</code> |
| List sessions | <code>ra sessions</code> |
| Export transcript | <code>ra export --out session.md</code> |
| Inspect agents | <code>ra agents</code> |
| Run Mixture-of-Agents | <code>ra moa "task"</code> |
| Inspect providers | <code>ra providers</code> |
| Inspect model lanes | <code>ra lanes</code> |
| Health/context diagnostics | <code>ra doctor</code> |
| Sandbox status | <code>ra sandbox status</code> |

Run <code>ra help</code> for the command surface in your checkout.

## Built for vibe coders, not only AI researchers

FeverBug should feel useful even if you do not want to spend your day hand-tuning prompts.

The intended UX is:

**say what you want → inspect the plan when needed → let the runtime do the routing → review the diff → keep or undo the result.**

The complexity belongs inside FeverBug:

- provider discovery;
- model health;
- context limits;
- fallback chains;
- agent selection;
- task boundaries;
- token budgets;
- checkpoints;
- verification.

The user should not need to become a distributed-systems engineer just to ask an AI to build an app.

## Trust, recovery, and safety

FeverBug can execute commands and modify files. Treat it like a powerful development tool, not a magic sandbox.

Recommended practice:

1. start important autonomous work from a clean Git state;
2. keep API keys outside Git;
3. review diffs before merging;
4. use FeverBug's permissions and sandbox where supported;
5. use worktrees for parallel autonomous work;
6. run project tests yourself for high-stakes changes;
7. do not treat an AI-generated “tests passed” sentence as evidence by itself.

The command sandbox has platform limitations and is **not** a hostile-code VM or a formal security certification.

## Benchmarks: evidence, not mythology

The repository ships reproducible benchmark scenarios under `benchmarks/` and a verification gate (`test.sh`, `scripts/verify-release.sh`). By default scenarios run under `~/Desktop/RA-Tests`; pass `--cwd DIR` to `ra benchmark init|smoke|run` to relocate them (useful for CI or scratch disks).

Those results are useful for regression testing and design decisions, but they are **point-in-time measurements on specific tasks, models, hardware, and provider conditions**. They should not be read as a universal claim that FeverBug beats every coding tool on every repository.

That distinction matters. FeverBug should earn its reputation through reproducible results, not README bravado.

## Repository map

~~~text
RA/
├── ra/                         # primary runtime, CLI, TUI
│   ├── src/cli.ts              # public FeverBug entrypoint (legacy ra/ path)
│   └── tests/                  # runtime tests
├── anubis/                     # orchestration + provider engine
│   ├── src/                    # routing, providers, context, MoA, sessions...
│   ├── docs/                   # provider/config docs
│   └── ra.json                 # example/default routing profile
├── docs/
│   ├── ARCHITECTURE.md         # architecture and north star
│   ├── AGENTS-CATALOG.md       # agent catalog
│   ├── I18N.md                 # the 5-language selector
│   ├── SESSION-LOG-2026-11-10.md # hardening-program failure catalog
│   └── assets/                 # README/brand visuals
├── benchmarks/                 # evaluation assets
├── scripts/                    # verification/release tooling
├── ROADMAP.md                  # public backlog
└── README.md
~~~

<a name="where-ra-is-going"></a>

## Where FeverBug is going

The end state is bigger than a single-machine coding CLI.

~~~text
                      FeverBug
                          │
                 intent + repository
                          │
                capability discovery
                          │
          ┌───────────────┴────────────────┐
          │                                │
   LOCAL AI MESH                    CLOUD SPECIALISTS
          │                                │
  ┌───────┼────────┐                       │
  │       │        │                       │
GPU A   GPU B   workstation          frontier models
  │       │        │                       │
  └───────┴────────┴──────────┬────────────┘
                              │
                   agents / MoA / swarms
                              │
                    tools + verification
                              │
                    checkpointed result
~~~

The major direction is:

1. **smarter context retrieval** — retrieve symbols/chunks instead of dumping repositories;
2. **semantic capability discovery** — search the agent/tool/plugin registry instead of loading everything;
3. **persistent project intelligence** — compact, attributable memory across long work;
4. **local AI mesh** — multiple GPUs and servers scored by capability, latency, context, and cost;
5. **stronger plugin contracts** — explicit filesystem/network/process/secrets capabilities;
6. **distinctive FeverBug TUI** — CRT scenes around a serious coding workspace.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the deeper design.

## V1.0 scope notes (honest boundaries)

The V1.0 programme (ROADMAP P8) closed the front-door gaps against
OpenCode/Codex/Claude Code: interactive approvals, session
fork/rewind/redo, plan mode + pre-apply edit review, the headless
flag contract, and model/effort switching. These items are
**explicitly scoped out of V1.0** so the claim stays honest:

- **IDE extension** — no VS Code extension or ACP server yet. The
  `ra ide` JSON-RPC bridge is an internal surface, not an IDE
  product. V1.0 does not claim IDE parity.
- **Packaged binary distribution** — FeverBug installs from a git clone
  (`install-ra.sh`, `ra update --apply`); there is no brew/npm/
  single-binary release yet. Windows is supported via WSL2
  (recommended) or native Bun with the sandbox limits documented in
  [docs/INSTALL.md](docs/INSTALL.md).
- **Subscription/OAuth provider logins** — FeverBug uses guided API-key
  setup (`ra auth login`, keys stored as `{env:VAR}` templates).
  ChatGPT/Claude subscription OAuth flows are not supported.
- **Share links, voice input, desktop app** — non-goals for V1.0.
  The Board web UI is the visual surface; transcripts export via
  `ra session export` / `ra export`.
- **Image attach** — `@img.png` mentions attach the image to the
  provider payload (png/jpeg/gif/webp, sniffed by content;
  vision-capable model required) in the TUI, CLI `ra run` / `ra task`,
  slash roles (`/code`, `/quick`, …), and the Board composer (user
  words only — skill bodies are never expanded). The Board composer
  also has an **Attach a picture** button (file picker, drag/drop, or
  paste) with removable chips before you press Run. Caps: 4 images /
  5 MiB per turn, shared across mentions and uploads; oversize,
  unsupported, missing, or project-escaping mentions and bad uploads
  are refused by name, never inlined as binary. `@file` mentions and `@file#L37-42` ranges expand on the
  same surfaces. Bench/IDE task prompts stay literal.

## Contributing

FeverBug benefits most from contributions that improve one of four things:

- **reliability** — better tests, recovery, provider behavior;
- **intelligence** — routing, context, agent/tool selection;
- **local AI** — Ollama/vLLM/LM Studio/llama.cpp and multi-GPU workflows;
- **UX** — make advanced orchestration feel simple.

Before changing behavior, run the repository verification gate and keep shipped/planned claims honest.

## License

MIT. See [LICENSE](LICENSE).

FeverBug is inspired by the wider coding-agent ecosystem, including [OpenCode](https://github.com/anomalyco/opencode). Existing attribution is preserved in [NOTICE](NOTICE).

---

<div align="center">

### ◆ Build with the small models. Escalate only when the problem deserves it.

**Local first. Many minds. Recoverable work.**

</div>
