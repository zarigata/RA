// Per-command help registry (P4.5): one source of truth for `ra help <cmd>`,
// `ra <cmd> --help`, unknown-command suggestions, and shell completions.
// Drift-tested against cli.ts dispatch (tests/cli-help.test.ts) the same way
// the global help is guarded by tests/help-drift.test.ts.
// P12.5 slice 4: human-visible brand prose comes from the BRAND registry;
// usage/examples keep the legacy `ra` command (compat), and the machine-
// greppable one-liners (RA RESULT/lane/intent/prefer) keep their RA prefix.
import { BRAND } from "./brand.ts";
import { wrapHelpText } from "./cli-output.ts";

export interface CommandFlag {
  flag: string;
  description: string;
}

export type CommandGroup = "Run" | "Inspect" | "Configure" | "Extend" | "Bench";

/** Group display order for `ra help` (P5.4 command grouping). */
export const COMMAND_GROUPS: CommandGroup[] = ["Run", "Inspect", "Configure", "Extend", "Bench"];

export interface CommandHelp {
  name: string;
  group: CommandGroup;
  summary: string;
  usage: string;
  flags?: CommandFlag[];
  examples?: string[];
  notes?: string;
}

export const COMMAND_HELP: CommandHelp[] = [
  { name: "help", group: "Inspect", summary: "Show global help, or help for one command", usage: "ra help [command]", examples: ["ra help run", "ra help harness"] },
  { name: "version", group: "Inspect", summary: `Print ${BRAND.proseName} version (formerly ${BRAND.formerly})`, usage: "ra version" },
  { name: "splash", group: "Inspect", summary: "Print the TUI splash (branding check)", usage: "ra splash" },
  {
    name: "run", group: "Run",
    summary: "Headless full-dev run (no TUI, for CI/scripting)",
    usage: 'ra run "task" [--model ID] [--max-turns N] [--max-budget-usd X] [--max-wall-seconds S] [--max-tokens N] [--checkpoint FILE|--resume-checkpoint FILE] [--prompt-file FILE] [--session ID|--continue] [--output-schema FILE] [--bare] [--permission-mode MODE] [--auto-approve] [--edit-review review|auto] [--effort low|standard|high] [--plan|--approve-plan] [--allowedTools a,b] [--config K=V] [--agent NAME] [--quick] [--verify] [--json] [--format ndjson] [--cwd DIR]',
    flags: [
      { flag: "--model ID", description: "Pin the run model (harness re-resolves per model; unknown model exits 2 by name)" },
      { flag: "--max-turns N", description: "Cap agent turns per stage" },
      { flag: "--max-budget-usd X", description: "Hard spend cap; breach exits 5 with the spent total" },
      { flag: "--max-wall-seconds S", description: "Long-horizon wall-clock cap for the whole run (incl. resumed segments); breach exits 5 naming elapsed vs cap" },
      { flag: "--max-tokens N", description: "Long-horizon total token cap (in+out) for the whole run; breach exits 5 naming totals" },
      { flag: "--checkpoint FILE", description: "Write a long-horizon checkpoint after every stage (atomic; survives process death)" },
      { flag: "--resume-checkpoint FILE", description: "Resume from a checkpoint: completed stages skipped, totals reconciled into the caps; task/stages must match, done/breached checkpoints refused by name" },
      { flag: "--prompt-file FILE", description: "Read the task from FILE ('-' or piped stdin also work)" },
      { flag: "--session ID", description: "Run inside a stored session (history rides along; rewind checkpoint marked)" },
      { flag: "--continue", description: "Continue the newest session" },
      { flag: "--output-schema FILE", description: "Validate the final answer as JSON against a JSON Schema file (subset validator; violations exit 1 naming paths)" },
      { flag: "--bare", description: "Minimal env-only config: no project override, no project memory, no plugins/hooks" },
      { flag: "--permission-mode MODE", description: "ask | auto | read-only | plan" },
      { flag: "--auto-approve", description: "Headless approval opt-in (ask decisions become allow; deny rules still bind)" },
      { flag: "--edit-review review|auto", description: "review: every edit shows a diff prompt before apply (TTY); auto: apply directly" },
      { flag: "--effort low|standard|high", description: "Reasoning-effort override, mapped per harness profile" },
      { flag: "--plan", description: "Plan only: print the plan artifact, execute nothing (exit 0)" },
      { flag: "--approve-plan", description: "Generate the plan, then execute it (explicit CI opt-in)" },
      { flag: "--allowedTools a,b", description: "Restrict the tool set (intersects agent whitelists)" },
      { flag: "--config K=V", description: "Config override, dotted keys (repeatable; secret-shaped keys refused)" },
      { flag: "--agent NAME", description: "Run a single named agent instead of the pipeline" },
      { flag: "--quick", description: "2-stage pipeline (planner → builder)" },
      { flag: "--verify", description: "Re-check written artifacts after the run (exit 1 on failure)" },
      { flag: "--json", description: "Print the last-run record as JSON on stdout (human lines go to stderr)" },
      { flag: "--format ndjson", description: "Stream run events as NDJSON (run.start/step.tool/step.edit/step.done/approval.requested/approval.decided/run.end with tokens/cost/exit); stdout carries events only" },
      { flag: "--cwd DIR", description: "Working directory for the task" },
    ],
    examples: ['ra run "fix the failing test" --verify', 'ra run "what is wrong in @screenshot.png?" --agent thoth', 'ra run --prompt-file task.md --max-budget-usd 2 --auto-approve', 'ra run "summarize" --output-schema schema.json --json', 'ra run "fix the bug" --format ndjson | jq .type'],
    notes: "@mentions in the task expand against --cwd: @file inlines, @img.png attaches as a vision payload image on every stage (png/jpeg/gif/webp sniffed by content, caps 4 images / 5 MiB; refusals named on stderr, never inlined as binary). Exit codes (docs/EXIT_CODES.md): 0 success · 1 task/verify/schema failure · 2 usage · 3 config · 4 provider/auth · 5 budget/denial/plan-rejected · 130 SIGINT. Headless ask-permissions fail closed by name unless --auto-approve or --permission-mode auto is given. NDJSON schema: ra/src/run-events.ts (run.end.exit always equals the process exit code).",
  },
  { name: "session", group: "Run", summary: "Manage sessions: list, show, fork, rewind (file-state restore), redo, import, export, delete", usage: "ra session list [--limit N] [--offset N] [--json]|show <id>|fork <id> [--at N]|rewind <id> --to N|redo <id>|import <file> [--from claude-code|codex]|export <id> [--json]|delete <id> [--json]", flags: [{ flag: "--limit N", description: "list: page size 1..1000, newest first (default: all sessions)" }, { flag: "--offset N", description: "list: skip N newest sessions before the page" }, { flag: "--at N", description: "fork: keep the first N messages" }, { flag: "--to N", description: "rewind: checkpoint message index to restore" }, { flag: "--from claude-code|codex", description: "import: pin foreign transcript shape (default: auto-detect; RA exports and Claude Code / Codex JSONL accepted, original untouched, unknown fields dropped by name)" }, { flag: "--json", description: "Machine-readable output (list adds total/offset/limit/truncated)" }], examples: ["ra session list", "ra session list --limit 20 --offset 20 --json", "ra session fork <id>", "ra session rewind <id> --to 4"], notes: "List order is newest first (updated, else created). Without --limit every session is listed (limit: null in JSON); truncated means rows remain after the window. Rewind restores files to the checkpoint snapshot (created files removed); redo undoes a rewind. Sessions save atomically with a .bak backup. Import accepts RA exports plus Claude Code / Codex transcripts (read-only, named field mapping)." },
  { name: "mcp", group: "Extend", summary: "Manage MCP servers: list, status (probe), add, remove, debug, auth, skills (digest-approved), tasks (ticket + poll)", usage: "ra mcp list|status|add <name> (--command <cmd> [--args a,b] | --url <url>)|remove <name>|debug <name>|auth <name> [--env VAR]|skills <name> (list|show <skill>|approve <skill>|revoke <skill>|files <skill>)|tasks <name> (start <operation> [label] [--args json]|status <ticket>|collect <ticket>|cancel <ticket>|forget <ticket>|list) [--json]", flags: [{ flag: "--command CMD", description: "add: stdio server command" }, { flag: "--args a,b", description: "add: comma-separated server args; tasks start: JSON object of operation arguments" }, { flag: "--url URL", description: "add: HTTP/SSE server URL" }, { flag: "--env VAR", description: "auth: env var holding the bearer token (stored as {env:VAR})" }, { flag: "--json", description: "Machine-readable output" }], examples: ["ra mcp add files --command npx --args -y,@modelcontextprotocol/server-filesystem,.", "ra mcp status"] },
  { name: "permissions", group: "Inspect", summary: "Show the resolved permission rules with their sources", usage: "ra permissions [--json]", flags: [{ flag: "--json", description: "Machine-readable output" }], notes: "Shows mode, edit review, per-tool levels + sources, persisted bash prefixes, and the sandbox/MCP disclosure." },
  { name: "trust", group: "Configure", summary: "Trust a workspace so its project hooks/MCP/plugin config may load", usage: "ra trust [--cwd DIR] [--list] [--remove]", flags: [{ flag: "--cwd DIR", description: "Workspace directory (default: cwd)" }, { flag: "--list", description: "List trusted workspaces" }, { flag: "--remove", description: "Remove trust for the directory" }], notes: "Untrusted project overrides have hooks/mcp/plugin stripped with a named warning. CI opt-in: RA_TRUST_WORKSPACE=1." },
  { name: "update", group: "Configure", summary: `Check for a newer ${BRAND.proseName} release; --apply fast-forwards the clone`, usage: "ra update [--apply] [--json]", flags: [{ flag: "--apply", description: "git pull --ff-only when the clone is clean" }, { flag: "--json", description: "Machine-readable output" }] },
  { name: "github", group: "Extend", summary: `Install the ${BRAND.proseName} GitHub Action workflow (/ra comment trigger)`, usage: "ra github install [--cwd DIR] [--force]", flags: [{ flag: "--cwd DIR", description: "Repo directory (default: cwd)" }, { flag: "--force", description: "Overwrite an existing workflow" }] },
  { name: "auth", group: "Configure", summary: "Configure provider API keys (stored as {env:VAR} templates, never literals)", usage: "ra auth login <provider> [--env VAR] [--base-url URL] | ra auth list [--json]", flags: [{ flag: "--env VAR", description: "Env var holding the key" }, { flag: "--base-url URL", description: "OpenAI-compatible base URL" }, { flag: "--json", description: "Machine-readable output (list)" }] },
  { name: "plugin", group: "Extend", summary: `Validate a ${BRAND.proseName} plugin, or list detected plugin stores`, usage: "ra plugin validate <path> [--json] | ra plugin list", flags: [{ flag: "--json", description: "Machine-readable output" }] },
  {
    name: "task", group: "Run",
    summary: "Long-form alias of --task (full pipeline with TUI)",
    usage: 'ra task "task" [--quick] [--verify] [--json] [--cwd DIR]',
    flags: [
      { flag: "--quick", description: "2-stage pipeline (planner → builder)" },
      { flag: "--verify", description: "Re-check written artifacts after the run" },
      { flag: "--json", description: "Print the last-run record as JSON" },
      { flag: "--cwd DIR", description: "Working directory for the task" },
    ],
  },
  {
    name: "agents", group: "Inspect",
    summary: "List the agent library (76 specialists), or scaffold a custom agent",
    usage: "ra agents [--json] | ra agents new <name> [--user]",
    flags: [
      { flag: "--json", description: "Machine-readable catalog" },
      { flag: "--user", description: "Scaffold into ~/.ra/agents instead of .ra/agents" },
      { flag: "--cwd DIR", description: "Project directory" },
    ],
    examples: ["ra agents", "ra agents new gdscript-reviewer"],
  },
  {
    name: "moa", group: "Run",
    summary: "Layered Mixture-of-Agents: cross-model proposals + critics + synthesis",
    usage: 'ra moa "task" [--roles A,B] [--concurrency N] [--layers N] [--models a,b] [--budget USD] [--team NAME] [--timeout S] [--json]',
    flags: [
      { flag: "--roles A,B", description: "Run a named-role team instead of layered MoA" },
      { flag: "--layers N", description: "MoA layers (proposal → critique → synthesis rounds)" },
      { flag: "--models a,b", description: "Pin the model set for proposals" },
      { flag: "--budget USD", description: "Spend cap for the run" },
      { flag: "--timeout S", description: "Per-agent timeout in seconds (default 180)" },
      { flag: "--json", description: "Machine-readable result" },
    ],
    notes: "@mentions in the task expand against --cwd: @file inlines, @img.png attaches as a vision payload image on every stage (png/jpeg/gif/webp sniffed by content, caps 4 images / 5 MiB; refusals named on stderr, never inlined as binary). Exit codes (docs/EXIT_CODES.md): 0 completed · 1 partial/failed · 3 config · 4 provider/auth · 5 budget exceeded · 130 cancelled.",
  },
  { name: "team", group: "Run", summary: "Persistent team boards (~/.ra/teams)", usage: "ra team list | ra team status NAME | ra team mail NAME [--json]", flags: [{ flag: "--json", description: "Machine-readable board/mail" }] },
  { name: "swarm", group: "Run", summary: "Isolated git-worktree teams with explicit apply", usage: "ra swarm run <tasks.json> [--concurrency N] [--merge]|list|status <id>|apply <id>|help [--json]", notes: "Run `ra swarm help` for the swarm subcommands (start/status/apply/…). Worktrees never merge without an explicit apply." },
  { name: "sandbox", group: "Inspect", summary: "Inspect or use the command sandbox", usage: "ra sandbox status|exec [--json]", flags: [{ flag: "--json", description: "Machine-readable result" }] },
  {
    name: "harness", group: "Inspect",
    summary: "Per-model harness profiles (P4 matrix): list, show, resolve, resolved config + generic-vs-profile diff (P10.3), smoke gate, P5.2 iteration loop (gate/iterate/apply/revert/deltas), P6.4 defaults discipline (defaults-diff/defaults-snapshot)",
    usage: "ra harness list|show <model>|resolve <model>|config <model> [--profile <id>]|config-diff <model> [--profile <id>]|arms|ablate --arm <id> --variable <kind> --value <v>|smoke|gate <profile>|iterate <profile>|apply-proposal <id>|revert-proposal <id>|deltas|defaults-diff|defaults-snapshot|audit [--rationale TEXT] [--json]",
    flags: [
      { flag: "--suite tb|pro", description: "gate/iterate: pin the bench suite" },
      { flag: "--served-file FILE", description: "audit: JSON served-id list (array of ids or {models:[...]}) to check profiles against" },
      { flag: "--provider NAME", description: "audit: probe this provider's /models live for the served-id list (no map write)" },
      { flag: "--max-age-days N", description: "audit: live-evidence age cap in days (default 14, PROVISIONAL)" },
      { flag: "--removal-warn-days N", description: "audit: warn this many days before a profile's scheduled removal date (default 30, PROVISIONAL); removal today/past is a finding" },
      { flag: "--tolerance N", description: "gate: allowed pass@1 drop 0..1 (default: ra.json harness.gate_tolerance, else 0)" },
      { flag: "--from <runId>", description: "iterate: source bench summary (default: latest live summary for the profile)" },
      { flag: "--dry-run", description: "gate: judge without writing benchmarks/gate-state.json" },
      { flag: "--allow-synthetic", description: "apply-proposal: allow a recorded/synthetic-sourced proposal (scratch matrices only)" },
      { flag: "--cwd DIR", description: `Repo root holding benchmarks/ (default: ${BRAND.proseName} repo root)` },
    ],
    notes: "P5.2 iteration loop: `gate` compares the profile's latest LIVE bench summary vs its previous live summary (same suite/scaffold/runs; recorded summaries refused, exit 3; pass@1 drop beyond tolerance fails, exit 1, flipped tasks named; >20% median-token growth at equal pass@1 warns). `iterate` builds a field-level edit proposal from failure classes (tool-call-malformed→repair, edit-format-reject→editFormat, context-overflow→budget/pressure, timeout→retry/reasoning, wrong-answer→temperature/selfReview) under benchmarks/proposals/. `apply-proposal` smoke-gates the candidate in the full matrix, rewrites its profile() call, records provenance in docs/HARNESS_MATRIX.md, and never touches evalStatus (only live bench tunes); synthetic proposals refuse without --allow-synthetic. `revert-proposal` restores the prior call byte-identical. `deltas` renders profile-vs-generic pass@1/token/time deltas; ≤0 on both suites flags REWORK.",
    flags: [{ flag: "--json", description: "Machine-readable profiles/report" }],
    examples: ["ra harness resolve ollama-lan/qwen3.8:latest", "ra harness config qwen4-35b-a3b", "ra harness config-diff qwen4-35b-a3b", "ra harness arms", "ra harness ablate --arm generic --variable review-loop --value always", "ra harness smoke"],
    notes: "arms lists the P10.4 measurement arms (generic control; bare = same tools+budget, one instruction, no tool hint; minimal = one instruction, read/search/edit/execute/test, bounded loop, no MoA/critique/delegation) and checks their invariants; ablate plans a one-variable ablation from an arm and proves pinning from the resolved-config diff (recorded/mocked only, no provider called; multi-variable/no-op/arm-breaking changes refused, exit 2). config prints the fully resolved, redacted harness config at a served model (system-prompt tool-hint size, context allocation, tools/edit dialect, effort as applied, sampling, review/retry, limits, routing, completion criteria; secrets/endpoints never shown, unknown limits stay null); config-diff diffs generic vs the candidate (or --profile) at the same served model from those snapshots. smoke exits 1 when any profile fails the offline gate; usage errors exit 2. `audit` names evidence-bearing profiles whose model moved under them (stale live evidence past --max-age-days, superseded or retired served ids, served ids with no profile), warns before a profile's scheduled removal date (--removal-warn-days, naming model + date + successor lane; removal today/past or a malformed catalog date is a finding), and exits 1 on findings; fresh served profiles stay silent. Design: docs/HARNESS_MATRIX.md.",
  },
  {
    name: "eval", group: "Bench",
    summary: "Run the eval harness against configured models",
    usage: "ra eval [--model id]",
    flags: [{ flag: "--model id", description: "Eval one model instead of all configured" }],
  },
  {
    name: "doctor", group: "Inspect",
    summary: "Health check: runtime, config, model lanes, context registry",
    usage: "ra doctor [--fix] [--json] [--summary] [--category <name>] [--no-color]",
    flags: [
      { flag: "--fix", description: "Repair a stale model config (probes local servers, never breaks a working lane)" },
      { flag: "--json", description: "Structured report with stable check IDs + category per check + summary block (redacted; safe to share)" },
      { flag: "--summary", description: "Counts by severity, failures worst-first, checks grouped by category" },
      { flag: "--category <name>", description: "Show only one category: runtime|config|providers|harness|packs|hooks (exit code still reflects the full report)" },
      { flag: "--no-color", description: "Strip ANSI colour even on a TTY (explicit form of the NO_COLOR rule)" },
    ],
    examples: ["ra doctor --summary", "ra doctor --category config --json"],
    notes: "Exit code = worst check severity (docs/EXIT_CODES.md): 0 healthy · 3 config check failed · 4 provider/auth check failed · 1 other check failed. --category filters display only, never the exit code.",
  },
  { name: "selfcheck", group: "Inspect", summary: "Splash + ping + lanes + models (no LLM)", usage: "ra selfcheck" },
  { name: "security", group: "Inspect", summary: "Security scans (redacted output only)", usage: "ra security scan-history [--cwd DIR] [--json] [--max-blob-bytes N]", flags: [{ flag: "--cwd DIR", description: "Git checkout to scan (default: current directory)" }, { flag: "--json", description: "Machine-readable redacted report" }, { flag: "--max-blob-bytes N", description: "Skip blobs larger than N bytes (counted, default 2097152)" }], examples: ["ra security scan-history", "ra security scan-history --json"], notes: "P10.6b: scans every reachable git blob (deduped) for credential-shaped patterns. Output is redacted by construction — class, path, introducing commits, line, length bucket, truncated one-way fingerprint; values are never printed. Fixture/placeholder matches are classified with a reason, not hidden. Exit 1 when suspected-real findings exist (director rotation), 0 otherwise, 2 usage. Limits: split/obfuscated/encoded secrets, binary/oversized blobs (counted), non-git copies, and host-side state are not proven clean." },
  {
    name: "setup", group: "Configure",
    summary: "First-run model setup: find local AI servers, pick small + big",
    usage: "ra setup [--rescan] [--no-lan] [--json] | ra setup --check",
    flags: [
      { flag: "--rescan", description: "Re-probe local servers" },
      { flag: "--no-lan", description: "Skip LAN discovery" },
      { flag: "--check", description: "Non-interactive localhost check; exit 0 if a small model is reachable, 4 if no provider is" },
      { flag: "--json", description: "Machine-readable result" },
    ],
  },
  {
    name: "config", group: "Configure",
    summary: "Inspect + edit resolved config: per-key sources, search order, validation, scalar edits",
    usage: "ra config show|path|validate|edit <key> <value> [--unset] [--json] [--cwd DIR] [--model ID] [--small-model ID]",
    flags: [
      { flag: "--json", description: "Machine-readable inspection/edit result (secrets masked)" },
      { flag: "--cwd DIR", description: "Project directory for .ra/project.json override" },
      { flag: "--model ID", description: "Preview a flag override for model (show only)" },
      { flag: "--small-model ID", description: "Preview a flag override for small_model (show only)" },
      { flag: "--unset", description: "edit: remove the key instead of setting it" },
    ],
    examples: ["ra config show", "ra config path", "ra config validate --json", "ra config edit budget.session_usd 5", "ra config edit theme --unset"],
    notes: "show prints every resolved key with its source (default/file/profile/project/env/flag); literal secrets are masked, {env:VAR} templates stay visible. validate names file + key + expected shape and exits 3 on errors (docs/EXIT_CODES.md). edit sets one scalar key in the resolved config file: the candidate is schema-validated before an atomic write (invalid → exit 3, file untouched); secret-pattern keys refuse literal values and must use {env:VAR}.",
  },
  { name: "status", group: "Inspect", summary: "Snapshot: profile, models, resolved harness, last run, usage", usage: "ra status [--cwd DIR] [--json]", flags: [{ flag: "--cwd DIR", description: "Project directory" }, { flag: "--json", description: "Machine-readable snapshot (includes resolved harness profile per model)" }] },
  { name: "sessions", group: "Inspect", summary: "List persisted sessions; kill or switch", usage: "ra sessions [--kill ID | --switch ID] [--limit N] [--offset N] [--json]", flags: [{ flag: "--kill ID", description: "Delete a session" }, { flag: "--switch ID", description: "Switch the active session" }, { flag: "--limit N", description: "List page size 1..1000, newest first (default: all sessions; not with --kill/--switch)" }, { flag: "--offset N", description: "Skip N newest sessions before the page" }, { flag: "--json", description: "Metadata only (never transcript bodies); adds total/offset/limit/truncated" }], examples: ["ra sessions --limit 20", "ra sessions --limit 20 --offset 20 --json"], notes: "List order is newest first (updated, else created). Without --limit every session is listed (limit: null in JSON); truncated means rows remain after the window." },
  { name: "cost", group: "Inspect", summary: "Usage / cost report", usage: "ra cost [--session] [--json]", flags: [{ flag: "--session", description: "Per-session breakdown" }, { flag: "--json", description: "Machine-readable report" }] },
  { name: "usage", group: "Inspect", summary: "Per-lane usage windows (leverage/volume/local)", usage: "ra usage [--lane leverage|volume|local] [--json]", flags: [{ flag: "--lane lane", description: "Show one lane only" }, { flag: "--json", description: "Machine-readable lane states" }], examples: ["ra usage", "ra usage --lane leverage --json"], notes: "Reads ~/.ra/usage-lanes.json, the ledger the usage-aware router paces by (P5.1). Caps come from ra.json `lanes` over provisional defaults; gateway rate-limit headers override both reset times and caps when observed. Exit codes: 0 ok · 2 usage · 3 lanes config invalid." },
  { name: "intelligence", group: "Inspect", summary: "Adaptive hybrid intelligence: levels, modes, routing, registry (P7)", usage: "ra intelligence show|mode [<mode>]|route \"<task>\"|registry|journal|observe|tribunal|providers|hardware [--json]", flags: [{ flag: "--json", description: "Machine-readable output" }, { flag: "--params B", description: "hardware: model size in billions of parameters" }, { flag: "--quant bits", description: "hardware: weight precision bits (4/8/16)" }, { flag: "--context tokens", description: "hardware: context tokens for the KV-cache estimate" }], examples: ["ra intelligence show", "ra intelligence route \"fix the flaky parser test\"", "ra intelligence registry --json", "ra intelligence mode offline", "ra intelligence observe", "ra intelligence tribunal", "ra intelligence providers", "ra intelligence hardware --params 27 --quant 4"], notes: "Levels L0 tools only (deterministic) · L1 small model (classify/compress/route duties) · L2 standard (engineering) · L3 strong (stronger local/affordable cloud) · L4 frontier are config slots in ra.json `intelligence.tiers` (keys scarab/anubis/horus/thoth/ra; plain labels shown by default, god-names under RA_EGYPTIAN=1). Modes offline/local-first/hybrid/performance/cloud-only are enforced at the provider gateway (every provider call); budgets (intelligence.budgets) bind pre-call. route dry-runs the evidence-based router and explains the decision; journal replays recorded decisions (~/.ra/routing-journal.jsonl). observe prints the §15 observability snapshot (ladder, why-this-model, escalation reasons, budget burn, memories retrieved, tribunal verdicts, registry success rates, provider health with staleness, hardware); tribunal lists independent-review verdicts (builder never judges own work; test-weakening blocked unless waived); providers prints the adapter compatibility matrix (unsupported marked, from code) + persisted probe health; hardware prints detected RAM/CPU/VRAM (unknown when not exposed) + labelled model-fit estimates. Exit codes: 0 ok · 2 usage · 3 config." },
  { name: "experience", group: "Inspect", summary: "Verified-solution memory: list, show, search, export (P7)", usage: "ra experience list [--class <class>]|show <id>|search \"<text>\" [--fingerprint <hash>]|export --training [--out <path>] [--json]", flags: [{ flag: "--json", description: "Machine-readable output" }, { flag: "--class", description: "Filter list by memory class" }, { flag: "--fingerprint", description: "Search by failure fingerprint hash" }, { flag: "--training", description: "Export sanitized training-data JSONL (config-gated)" }, { flag: "--out", description: "Write export to a file" }], examples: ["ra experience list", "ra experience search \"parser timeout\"", "ra experience show exp-abc-1 --json", "ra experience export --training --out training.jsonl"], notes: `Experience records are written ONLY from independently-verified outcomes (tests/acceptance command passed) — unverified model output never becomes knowledge. Retrieval runs before mentor escalation, so repeat problems are solved locally from memory. export --training produces sanitized JSONL from verified records and is disabled by default (intelligence.memory.training_export_enabled); it is data export, not training — ${BRAND.proseName} never trains weights (automatic_weight_training is refused by config validation). Store: ~/.ra/experience/experience.jsonl. Exit codes: 0 ok · 2 usage · 3 config.` },
  { name: "provider", group: "Configure", summary: "Provider wiring: probe served models → profiles + lanes", usage: "ra provider probe <name> [--json] [--no-write]", flags: [{ flag: "--json", description: "Machine-readable probe result" }, { flag: "--no-write", description: "Skip writing benchmarks/feverdream-model-map.json" }], examples: ["ra provider probe feverdream"], notes: "GETs {baseURL}/models with the key ra.json references via {env:VAR} (value never printed), maps each served id to a matrix profile (exact/alias/inferred) and lane (leverage first), folds gateway rate-limit headers into the lane ledger. Exit codes: 0 ok · 2 usage · 3 provider not configured · 4 token missing/unreachable/auth (docs/PROVIDERS.md)." },
  { name: "catalog", group: "Inspect", summary: "Fetch the models.dev provider catalog", usage: "ra catalog [--json]", flags: [{ flag: "--json", description: "Print the built provider config as JSON" }] },
  { name: "daemon", group: "Run", summary: "Start the background session daemon (HTTP + the Board)", usage: "ra daemon [--port N] [--host H] [--token T]", flags: [{ flag: "--port N", description: "Port (default 8080, or RA_DAEMON_PORT)" }, { flag: "--host H", description: "Bind host (default 127.0.0.1 loopback)" }, { flag: "--token T", description: "Web token (non-loopback binds always require one; default ~/.ra/web-token)" }], notes: "Serves the Board at GET / with SSE at /api/events. Non-loopback binds require the web token. See docs/WEB_UI.md." },
  { name: "web", group: "Run", summary: "Open the Board web UI (starts the daemon if needed)", usage: "ra web [--port N] [--host H] [--no-open] [--token T]", flags: [{ flag: "--port N", description: "Port (default 8080, or RA_DAEMON_PORT)" }, { flag: "--host H", description: "Bind host (default 127.0.0.1 loopback)" }, { flag: "--no-open", description: "Do not open a browser" }, { flag: "--token T", description: "Web token for non-loopback binds" }], examples: ["ra web", "ra web --port 8791 --no-open"], notes: "Band telemetry, past tasks, live legion tree, MoA/swarm/diff/providers/harness views. See docs/WEB_UI.md." },
  { name: "legion", group: "Run", summary: "Legion runtime: lead + subagents + zero-token tool workers (P4.11)", usage: "ra legion run \"<task>\" [--pack <name>] [--cwd DIR] [--live|--recorded] [--budget TOKENS] [--json|--format ndjson] | pilot|tools [--json]", flags: [{ flag: "--pack <name>", description: "Run against a project pack (its tools + lead config)" }, { flag: "--cwd DIR", description: "Project directory (default: cwd; pack root when --pack)" }, { flag: "--live", description: "Live model lanes (default: recorded lanes, labelled)" }, { flag: "--recorded", description: "Recorded LLM lanes — machinery proof, chars/4 tokens" }, { flag: "--budget TOKENS", description: "Project token budget (denial exits 5)" }, { flag: "--format ndjson", description: "Stream run events as NDJSON (run.start/step.*/run.end)" }, { flag: "--port N", description: "Daemon port for Board tree events (default 8080)" }, { flag: "--json", description: "Machine-readable output" }], examples: ["ra legion run \"fix the failing parser test\"", "ra legion run \"inventory the suites\" --pack mmorpg --json", "ra legion run \"add a leash to NPC chase\" --pack mmorpg --live --budget 3000000"], notes: "run plans a free-text task as tool-first scout (glob + pack read tool) → planner (leverage class) → builder (volume, worktree-isolated) → verify, with usage-paced lane routing, scope claims and reserve-before-spawn budgets; the run record lands in ~/.ra/legion/runs/ and the Board past-tasks view. --live fails clean (exit 4, missing env named) when no provider credential is present. pilot runs the P4.3 slice-2 self-hosting proof. tools lists the global + project-local tool-worker registry. Exit codes: 0 done · 1 subagent error · 2 usage · 4 provider missing · 5 budget/lane denial." },
  { name: "pack", group: "Extend", summary: "Project runtime packs: fleet tool/suite declarations for the Legion (P4.7)", usage: "ra pack list|show <name>|validate [<name>]|proof [<name>]|init <dir> [--name NAME] [--json] [--port N]", flags: [{ flag: "--json", description: "Machine-readable output" }, { flag: "--port N", description: "Daemon port for Board tree events during proof (default 8080)" }, { flag: "--name NAME", description: "Pack name for init (default: directory basename)" }, { flag: "--packs-dir DIR", description: "Packs directory for init (default: repo packs/)" }], examples: ["ra pack list", "ra pack show mmorpg", "ra pack validate", "ra pack proof zaryville", "ra pack init ~/workspace/projects/my-game"], notes: "Packs are declarative JSON in packs/ (root, lead lane prefs, local tool workers with read/write classes, scoped + battery suites, inventory spec, claim conventions). Validation is loud and named; test execution is always write-class. Invalid packs exit 3, unknown pack names exit 2 (docs/EXIT_CODES.md). proof runs the pack's read-only inventory spec through the Legion (recorded LLM lanes; write-class refused; fleet tree snapshotted HEAD + porcelain sha256 before/after) and writes benchmarks/fleet-pack-proof-<pack>-<date>.{md,json}. init scaffolds a pack + RA.md project brief from the detected layout (Godot/Go/TS/Luau/Python), refusing to overwrite either file. Template packs (ts-saas-template) validate but proof refuses them until a real root is bound." },
  {
    name: "hooks", group: "Extend",
    summary: "Lifecycle hooks (P4.8): inspect, validate, dry-fire ra.json + pack hooks",
    usage: "ra hooks list|validate|test <event> [--tool NAME] [--pack NAME] [--cwd DIR] [--json]",
    flags: [
      { flag: "--tool NAME", description: "Tool name for the test firing's matcher (default bash)" },
      { flag: "--pack NAME", description: "Include a pack's declared hooks" },
      { flag: "--cwd DIR", description: "Project root for hook cwd confinement (default: current directory)" },
      { flag: "--json", description: "Machine-readable hooks/firings" },
    ],
    examples: ["ra hooks list", "ra hooks validate", "ra hooks test PreToolUse --tool bash", "ra hooks test PreEdit --tool write --pack mmorpg"],
    notes: "Events: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreEdit, Stop, SubagentStart, SubagentStop, PreCompact, TaskComplete. A hook may declare mode: \"shadow\" to record would-block verdicts (shadow-block in the audit + Board) without blocking — the trust ramp before mode: \"enforce\". Exit codes: 0 ok/allowed · 2 usage · 3 invalid hook config · 5 test firing blocked by a hook (docs/EXIT_CODES.md). Design + trust model: docs/HOOKS.md.",
  },
  {
    name: "skills", group: "Extend",
    summary: "Native skills (P9.4): bundled + user + project SKILL.md registry — list, show, run (print body for injection), scaffold new, import, remove",
    usage: "ra skills list|show <name>|run <name> [args...]|new <name>|import <path|https-url> [--project] [--force] [--yes]|remove <name> [--project] [--yes] [--cwd DIR] [--json]",
    flags: [
      { flag: "--cwd DIR", description: "Project directory for .ra/skills + .agents/skills discovery (default: cwd)" },
      { flag: "--project", description: "import/remove: target the project skills dir instead of the user skills dir" },
      { flag: "--force", description: "import: replace an existing skill of the same name (never applies to remove)" },
      { flag: "--yes", description: "import/remove: confirm without the interactive prompt" },
      { flag: "--json", description: "Machine-readable skills/diagnostics/body" },
    ],
    examples: ["ra skills list", "ra skills show de-slop", "ra skills run plan-first migrate the config loader", "ra skills new review-diff", "ra skills import ./my-skill", "ra skills remove review-diff"],
    notes: "Sources in precedence order: project (.ra/skills, .agents/skills walking up) > user (~/.ra/skills, then compat dirs) > bundled (ra/skills: promptup, de-slop, plan-first, test-first, debug-loop, ship-it, refactor-safe, review-diff, docs-writer, release-notes, perf-hunt). Malformed skills are refused by name in the diagnostics, never silently skipped. run prints the body with $ARGUMENTS/$1..$N substituted, labelled with source + path. new scaffolds ~/.ra/skills/<name>/SKILL.md and refuses to overwrite. import validates a local folder/file or https URL, then installs with provenance (scripts and secret-looking files refused or named; --force replaces a same-name skill). remove deletes one user/project copy after confirmation — bundled skills are refused, removal is never forced. Exit codes: 0 ok · 2 usage/unknown skill · 3 named skill file malformed (docs/EXIT_CODES.md). Design: docs/SKILLS.md.",
  },
  {
    name: "promptup", group: "Extend",
    summary: "PromptUp (P9.5): local-first prompt improvement — vague ask in, structured brief out, with plain-language what-changed list",
    usage: 'ra promptup [--json] [--cwd DIR] [--no-project] "<prompt>"',
    flags: [
      { flag: "--json", description: "Machine-readable {original, improved, changes, source, project?}" },
      { flag: "--cwd DIR", description: "Project root whose AGENTS.md/RA.md conventions fold in (default: current directory; '..' traversal refused)" },
      { flag: "--no-project", description: "Skip per-project memory; local rules only" },
    ],
    examples: ['ra promptup "make a todo app with login and dark mode"', 'ra promptup --json "fix the login button on Safari"'],
    notes: "Deterministic local rules only on this surface (no network, no model): goal/context/requirements/constraints/done-when structure, concrete details (names, numbers, paths, quoted strings) preserved verbatim. Per-project memory: relevant conventions from the project root AGENTS.md (else RA.md) fold in under a labelled heading (secrets vibeguard-redacted first, caps labelled, user words win conflicts). Never silently replaces — Board composer and TUI /promptup show before/after for accept/edit/keep. Exit codes: 0 ok · 2 usage (docs/EXIT_CODES.md). Design: docs/SKILLS.md.",
  },
  {
    name: "workflow", group: "Run",
    summary: "Saved workflow scripts: plan-in-code multi-agent runs (P4.9)",
    usage: "ra workflow list|show <name>|validate [<name>]|new <name>|run <name>|runs [--input k=v] [--pack <pack>] [--dry-run] [--live] [--cwd DIR] [--port N] [--json]",
    flags: [
      { flag: "--input k=v", description: "Workflow input value (repeatable; coerced by the declared schema)" },
      { flag: "--pack NAME", description: "Run against a project pack (root, tools, hooks from packs/)" },
      { flag: "--dry-run", description: "Print the resolved plan (waves, lanes, budgets, scopes) without executing" },
      { flag: "--live", description: "Run LLM steps on the live endpoint (default: recorded lanes)" },
      { flag: "--cwd DIR", description: "Project root for the run (default: current directory)" },
      { flag: "--port N", description: "Daemon port for Board tree events (default 8080)" },
      { flag: "--json", description: "Machine-readable plan/run record" },
    ],
    examples: ["ra workflow list", "ra workflow new nightly-audit", "ra workflow run matrix-refresh --dry-run", "ra workflow run pack-inventory --pack mmorpg", "ra workflow runs"],
    notes: "Workflows are TypeScript modules in workflows/ or ~/.ra/workflows/ exporting defineWorkflow({...}): agent/tool/moa/parallel/gate/branch steps with typed refs, per-step budgets and scopes, executed on the Legion scheduler. Run records land in ~/.ra/workflows/runs/ and appear in the Board past-tasks view. Exit codes: 0 ok · 1 gate/runtime failure · 2 usage · 3 invalid definition · 5 budget/policy denial (docs/EXIT_CODES.md). Format + trust model: docs/WORKFLOWS.md.",
  },
  { name: "ide", group: "Run", summary: "Serve the IDE JSON-RPC bridge over stdio", usage: "ra ide" },
  { name: "benchmark", group: "Bench", summary: "Benchmark scenarios: init, smoke, run, external suites", usage: "ra benchmark init|smoke|run <name|all> [--cwd DIR]", flags: [{ flag: "--cwd DIR", description: "Benchmark root directory" }] },
  { name: "bench", group: "Bench", summary: "Benchmarks: external suites + P4.10 constant-scaffold harness bench", usage: "ra bench external <suite> --model <id> | list|controls|plan [--coder|--ownwork]|summary | harvest --repo <path> [--n N] | run --suite tb|pro|ownwork --model <id> [--profile <id>] [--generic] [--runs K] [--live] | run --coder-first [--live] | hybrid plan|run|summary [--suite tb|pro|ownwork|all] [--live --local-model <id> --cloud-model <id>] [--resume <run-id>] [--run <run-id>] | protocol [plan|dry-run] [--out FILE [--force]] | manifest [show|validate|dry-run|atif] [--artifact PATH] [--file PATH] [--task-file PATH] [--session-file PATH] | external-bar [--candidate FILE]", flags: [{ flag: "--model id", description: "Pin one model so results are attributable (required for run/external)" }, { flag: "--local-model id", description: "hybrid live: local (standard level) model" }, { flag: "--cloud-model id", description: "hybrid: cloud mentor model (live: required; recorded: cost-table model)" }, { flag: "--local-endpoint-class local|external", description: "hybrid live: endpoint class designated for the local model — local = local-class-via-gateway (self-hosted behind a remote gateway; labelled, never true-local); default URL-derived" }, { flag: "--resume id", description: "run/hybrid run: resume an interrupted run from its checkpointed rows (meta sidecar config; mismatch refuses by name; bench rows checkpoint per cell with fsync, so a reboot loses at most the in-flight cell)" }, { flag: "--run id", description: "summary: show this run id (bench: rebuilt from checkpointed rows, partial runs labelled PARTIAL x/y; hybrid: default = newest measurable run, provider-dead runs skipped and named, never shown as scores)" }, { flag: "--suite tb|pro|ownwork", description: "P4.10 task suite: tb (terminal), pro (multi-file), ownwork (harvested from repo history)" }, { flag: "--repo PATH", description: "harvest: source git repo (history read-only)" }, { flag: "--n N", description: "harvest: tasks to keep (default 3)" }, { flag: "--ownwork", description: "plan: list harvested own-work tasks" }, { flag: "--profile id", description: "Harness profile to force (repeatable; default: resolved from --model)" }, { flag: "--generic", description: "Add the untuned generic baseline leg" }, { flag: "--adapter profile=adapterId@harness", description: "run: declare a leg ran adapter weights trained in another harness (repeatable); stamped on meta+summary, adapter legs never tune or earn selection" }, { flag: "--runs K", description: "Runs per task (pass@k)" }, { flag: "--live", description: "Live model endpoint (default: recorded lanes, labelled)" }, { flag: "--coder", description: "plan: coder-family subset + generic legs, TB first, cheapest cell first" }, { flag: "--coder-first", description: "run: execute the coder subset in fire order (paced; first cell = first live smoke)" }, { flag: "--tasks ids", description: "Comma-separated task subset (partial suite — never tunes)" }, { flag: "--budget USD", description: "Spend cap (exit 5 when hit)" }, { flag: "--no-pace", description: "Skip lane-window wave pacing on live runs (default: paced, exit 5 with reset time)" }, { flag: "--limit N", description: "External-suite task limit" }, { flag: "--port N", description: "Daemon port for Board tree events (default 8080)" }, { flag: "--json", description: "Machine-readable output" }, { flag: "--cwd DIR", description: "Repo root holding benchmarks/ (default: cwd)" }, { flag: "--artifact PATH", description: "manifest show: release artifact file to sha256-pin (absent = unpinned provisional)" }, { flag: "--file PATH", description: "manifest validate: manifest JSON to validate" }, { flag: "--task-file PATH", description: "manifest dry-run: headless task file (JSON or plain instruction)" }, { flag: "--session-file PATH", description: "manifest atif: recorded session JSON to export as ATIF trajectory" }, { flag: "--candidate FILE", description: "external-bar: candidate summary JSON judged against the Qwen4 external bar (comparability-guarded; only live can beat/match)" }, { flag: "--out FILE", description: "protocol dry-run: persist redacted JSONL rows to FILE (refuses overwrite without --force; sha256 of rows reported)" }, { flag: "--force", description: "protocol dry-run --out: explicitly replace an existing rows file" }], examples: ["ra bench list", "ra bench controls", "ra bench run --suite tb --model qwen3-coder-30b --generic --runs 3", "ra bench plan", "ra bench plan --coder", "ra bench run --coder-first --live", "ra bench summary", "ra bench hybrid plan", "ra bench hybrid run --suite all", "ra bench hybrid summary", "ra bench manifest", "ra bench manifest dry-run --task-file task.json", "ra bench external-bar", "ra bench external-bar --candidate summary.json", "ra bench protocol dry-run --out benchmarks/runs/protocol-rows.jsonl"], notes: `P4.10: one fixed scaffold (role, tools, loop limits, prompt template), only the harness profile varies — score deltas attribute to the harness. Recorded lanes replay reference solutions (machinery proof, tokens are chars/4 estimates); --live runs the real runner with the profile forced. Coder-first (director order 2026-12-05): the live wave starts with coder-family profiles (matrix tier/id-derived) + generic legs, TB suite first, cheapest cell first — the first cell is the first live smoke. A profile becomes tuned (live-eval) only from a live full-suite summary with scaffold provenance; partial/recorded/generic runs never tune. Exit codes: 0 all pass · 1 bench/verify failure · 2 usage · 5 budget denial (docs/EXIT_CODES.md). Hybrid (§18, P7 M5): four arms (local-only offline / cloud-only / hybrid / hybrid+experience) on identical tasks+verifiers, arms enforced at the provider gateway; held-out split seeds experience from seed tasks only. Recorded lane = scripted fake providers (labelled); live lane runs the real agent loop per arm. Metrics: verified completion, local-only/cloud-assisted completion, measured local-execution share, cloud calls/tokens/cost per completed task, time, retries, regressions, memory usefulness, repeat-problem resolution, context utilization. Results: benchmarks/runs/ + benchmarks/RESULTS.md. External bar (P11.5): harness-hub board numbers for Qwen4-35B-A3B high are THEIRS, labelled external in every output, never ${BRAND.proseName} results; candidate judging is comparability-guarded (live lane, same model/effort, declared TB2.1+DeepSWE-equivalent set, 3 attempts/task) and mock/recorded numbers can never earn beat/match.` },
  { name: "undo", group: "Run", summary: "Restore the most recent edit checkpoint", usage: "ra undo [--cwd DIR]", flags: [{ flag: "--cwd DIR", description: "Project directory" }] },
  { name: "checkpoints", group: "Inspect", summary: "List pending edit checkpoints", usage: "ra checkpoints [--cwd DIR]", flags: [{ flag: "--cwd DIR", description: "Project directory" }] },
  { name: "diff", group: "Inspect", summary: "Show checkpoint → current diff for a file", usage: "ra diff <file> [--cwd DIR]", flags: [{ flag: "--cwd DIR", description: "Project directory" }] },
  { name: "export", group: "Inspect", summary: "Export a sanitized session transcript", usage: "ra export [--cwd DIR] [--out FILE]", flags: [{ flag: "--cwd DIR", description: "Project directory" }, { flag: "--out FILE", description: "Write to FILE instead of stdout" }], notes: "Secrets are redacted (vibeguard) before export." },
  { name: "plugins", group: "Extend", summary: "Detect plugin stores (Claude Code/OpenCode/Cursor/Cline/Roo) and import", usage: "ra plugins [--json]", flags: [{ flag: "--json", description: "Machine-readable store list/result" }] },
  { name: "completions", group: "Configure", summary: "Print a shell completion script (bash, zsh, fish, PowerShell)", usage: "ra completions bash|zsh|fish|powershell", examples: ["ra completions zsh > ~/.zsh/completions/_ra", "ra completions powershell >> $PROFILE"] },
  { name: "lang", group: "Configure", summary: "Show or set the UI/agent language (locks ~/.ra/locale.json)", usage: "ra lang [code]" },
  { name: "home", group: "Inspect", summary: `Show ${BRAND.proseName} home + ~/.ra paths`, usage: "ra home" },
  { name: "palette", group: "Inspect", summary: "List TUI slash commands", usage: "ra palette" },
  { name: "roles", group: "Inspect", summary: "Show role assignments", usage: "ra roles" },
  { name: "last", group: "Inspect", summary: "Show the last full-dev run", usage: "ra last [--json]", flags: [{ flag: "--json", description: "Machine-readable run record" }] },
  { name: "history", group: "Inspect", summary: "Recent full-dev runs", usage: "ra history [--json]", flags: [{ flag: "--json", description: "Machine-readable history" }] },
  { name: "result", group: "Inspect", summary: "One-line RA RESULT (bash greppable)", usage: "ra result" },
  { name: "lane", group: "Inspect", summary: "One-line RA lane (planner@LAN → builder@cloud)", usage: "ra lane" },
  { name: "intent", group: "Inspect", summary: "One-line RA intent (code|debug|plan|…)", usage: "ra intent" },
  { name: "prefer", group: "Inspect", summary: "One-line RA prefer (small@LAN → big@cloud)", usage: "ra prefer" },
  { name: "files", group: "Inspect", summary: "List files from the last full-dev run", usage: "ra files" },
  { name: "again", group: "Run", summary: "Re-run the last full-dev task (same cwd)", usage: "ra again [--quick] [--verify] [--cwd DIR]", flags: [{ flag: "--quick", description: "2-stage pipeline" }, { flag: "--verify", description: "Re-check artifacts after the run" }, { flag: "--cwd DIR", description: "Override the recorded cwd" }] },
  { name: "summary", group: "Inspect", summary: "Last full-dev snapshot (status+result+timings)", usage: "ra summary" },
  { name: "timings", group: "Inspect", summary: "Per-stage host/model timings", usage: "ra timings" },
  { name: "show", group: "Inspect", summary: "Print the last written file", usage: "ra show" },
  { name: "verify", group: "Run", summary: "Re-check last full-dev artifacts (no LLM)", usage: "ra verify" },
  { name: "env", group: "Inspect", summary: "Show Ollama endpoints (keys masked)", usage: "ra env" },
  { name: "ping", group: "Inspect", summary: "Latency check LAN / localhost / cloud", usage: "ra ping" },
  { name: "which", group: "Inspect", summary: "Which small host is active (@LAN or @local)", usage: "ra which" },
  { name: "lanes", group: "Inspect", summary: "Small@LAN vs BIG@cloud routing map", usage: "ra lanes" },
  { name: "providers", group: "Inspect", summary: "Capability router: profiles + quota health", usage: "ra providers" },
  { name: "models", group: "Inspect", summary: "Probe the configured models on LAN + cloud BIG", usage: "ra models" },
  { name: "init", group: "Configure", summary: "First-run setup: detect providers, write config + AGENTS.md, run doctor", usage: "ra init [--cwd DIR] [--json] [--no-doctor]", flags: [{ flag: "--cwd DIR", description: "Project directory" }, { flag: "--json", description: "Machine-readable report" }, { flag: "--no-doctor", description: "Skip the doctor pass" }], notes: "Idempotent: existing ra.json/AGENTS.md are never overwritten. AGENTS.md names the repo's real build/test/run commands." },
  { name: "demo", group: "Run", summary: "One-shot TUI full-dev demo (hello.py) + verify", usage: "ra demo" },
  { name: "warm", group: "Configure", summary: "Load the small model on the LAN box (warm start)", usage: "ra warm [--model ID]", flags: [{ flag: "--model ID", description: "Model to warm (default: configured small model)" }] },
];

export const COMMAND_NAMES: string[] = COMMAND_HELP.map((c) => c.name);

/** Commands bucketed by group, in COMMAND_GROUPS order (registry order within a group). */
export function commandsByGroup(): Array<{ group: CommandGroup; commands: CommandHelp[] }> {
  return COMMAND_GROUPS.map((group) => ({ group, commands: COMMAND_HELP.filter((c) => c.group === group) }));
}

export function commandHelp(name: string): CommandHelp | undefined {
  return COMMAND_HELP.find((c) => c.name === name);
}


/**
 * Subcommand surface per command (P9 onboarding): the second word a
 * starter discovers via `ra help <cmd>` usage and shell completion.
 * Drift-tested against each entry's usage string (tests/cli-help.test.ts)
 * so a new subcommand cannot land undocumented or uncompletable.
 */
export const COMMAND_SUBCOMMANDS: Record<string, string[]> = {
  session: ["list", "show", "fork", "rewind", "redo", "import", "export", "delete"],
  mcp: ["list", "status", "add", "remove", "debug", "auth", "skills", "tasks"],
  github: ["install"],
  auth: ["login", "list"],
  plugin: ["validate", "list"],
  agents: ["new"],
  team: ["list", "status", "mail"],
  swarm: ["run", "list", "status", "apply", "help"],
  sandbox: ["status", "exec"],
  harness: ["list", "show", "resolve", "config", "config-diff", "arms", "ablate", "smoke", "gate", "iterate", "apply-proposal", "revert-proposal", "deltas", "defaults-diff", "defaults-snapshot", "audit"],
  config: ["show", "path", "validate", "edit"],
  intelligence: ["show", "mode", "route", "registry", "journal", "observe", "tribunal", "providers", "hardware"],
  experience: ["list", "show", "search", "export"],
  provider: ["probe"],
  legion: ["run", "pilot", "tools"],
  pack: ["list", "show", "validate", "proof", "init"],
  hooks: ["list", "validate", "test"],
  skills: ["list", "show", "run", "new", "import", "remove"],
  workflow: ["list", "show", "validate", "new", "run", "runs"],
  benchmark: ["init", "smoke", "run"],
  bench: ["external", "list", "controls", "plan", "summary", "harvest", "run", "hybrid", "protocol", "manifest", "external-bar"],
  completions: ["bash", "zsh", "fish", "powershell"],
  security: ["scan-history"],
};

export function subcommandsFor(name: string): string[] {
  return COMMAND_SUBCOMMANDS[name] ?? [];
}

/**
 * Render one command's help. With a terminal `width` (slice 23) the
 * text rewraps to fit; without one (piped, tests, library callers)
 * the output is exactly the pre-rewrap fixed layout.
 */
/* W1-m render bounds (2026-12-22): every help field echoed whole,
 * flags/examples uncapped, threw on null — 10K-char fields x 10K
 * flags/examples rendered 300,120,066 chars. Identifier 512 /
 * prose 2,048 / rows 100 PROVISIONAL mirror prior W1-m slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const HELP_RENDER_ID_MAX_CHARS = 512;
export const HELP_RENDER_PROSE_MAX_CHARS = 2_048;
export const HELP_RENDER_ROWS_MAX = 100;
const HELP_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundHelpRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || (s.length <= cap + 128 && HELP_RENDER_MARKED_RE.test(s))) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

export function formatCommandHelp(c: CommandHelp, width?: number): string {
  const cmd: any = c ?? {};
  const id = (t: unknown, l: string) => boundHelpRender(t, l, HELP_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundHelpRender(t, l, HELP_RENDER_PROSE_MAX_CHARS);
  const flags: any[] = Array.isArray(cmd.flags) ? cmd.flags : [];
  const examples: any[] = Array.isArray(cmd.examples) ? cmd.examples : [];
  const lines = [`ra ${id(cmd.name, "command name")} — ${prose(cmd.summary, "summary")}`, "", `Group: ${id(cmd.group, "group")}`, `Usage: ${prose(cmd.usage, "usage")}`];
  if (flags.length) {
    lines.push("", "Flags:");
    for (const f of flags.slice(0, HELP_RENDER_ROWS_MAX)) lines.push(`  ${id(f?.flag, "flag").padEnd(18)} ${prose(f?.description, "flag description")}`);
    if (flags.length > HELP_RENDER_ROWS_MAX) lines.push(`  ${flags.length - HELP_RENDER_ROWS_MAX} more flag(s) omitted in render (${HELP_RENDER_ROWS_MAX}-row cap)`);
  }
  if (examples.length) {
    lines.push("", "Examples:");
    for (const e of examples.slice(0, HELP_RENDER_ROWS_MAX)) lines.push(`  ${prose(e, "example")}`);
    if (examples.length > HELP_RENDER_ROWS_MAX) lines.push(`  ${examples.length - HELP_RENDER_ROWS_MAX} more example(s) omitted in render (${HELP_RENDER_ROWS_MAX}-row cap)`);
  }
  if (cmd.notes) lines.push("", prose(cmd.notes, "notes"));
  lines.push("", "Global help: ra help");
  return wrapHelpText(lines.join("\n"), width);
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length]![b.length]!;
}

/** Nearest command name for a typo (edit distance ≤2, or a shared prefix). */
export function didYouMean(input: string, candidates: string[] = COMMAND_NAMES): string | undefined {
  const needle = input.toLowerCase();
  let best: string | undefined;
  let bestScore = Infinity;
  for (const c of candidates) {
    const d = levenshtein(needle, c);
    const prefix = c.startsWith(needle) || needle.startsWith(c);
    const score = prefix ? Math.min(d, 2) : d;
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return bestScore <= 2 ? best : undefined;
}

export function unknownCommandMessage(input: string): string {
  // W1-m: a 10K-char typo echoed whole (10,042 chars) and fed the
  // edit-distance scan unbounded; bound display + scan input.
  const shown = boundHelpRender(input, "command name", HELP_RENDER_ID_MAX_CHARS);
  const suggestion = didYouMean(typeof input === "string" ? input.slice(0, HELP_RENDER_ID_MAX_CHARS) : "");
  return `${BRAND.proseName}: unknown command '${shown}'.${suggestion ? ` Did you mean 'ra ${suggestion}'?` : ""} Try: ra help`;
}
