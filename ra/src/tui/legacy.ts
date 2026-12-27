import * as readline from "node:readline";
import { renderSplash, APP_NAME } from "../../../anubis/src/tui.ts";
import { getPalette, DEFAULT_UI_CONFIG, splashEnabled, type UiConfig } from "../../../anubis/src/ui.ts";
import { loadRaConfig, ensureRaDirs, applyProjectOverride, applyEnvOverrides } from "../../../anubis/src/config.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { loadSession, saveSession, appendMessage, formatReattach, getActiveSession } from "../server/session.ts";
import { RemoteClient } from "../server/remote.ts";
import { SubagentTree } from "./tree.ts";
import { PluginHost } from "../plugins/host.ts";
import { collectToolCallEvent, toolCallsFromError, type CollectedToolCall } from "../run-events.ts";
import { dispatchCommand, PALETTE_COMMANDS } from "../commands/index.ts";
import { runOrchestratorTurn, onGlobalHook, setActiveSubagentTracker, getActiveSubagentTracker, setActiveStreamRenderer, abortActiveTurn } from "../agent.ts";
import { expandMentionsWithImages } from "../tools/index.ts";
import { loadUsage, buildReport, formatReport, formatCost } from "../../../anubis/src/cost.ts";
import { readEditorTempFile } from "./read-bounds.ts";
import { knownSlashCommandName, postTreeEvent, tuiTurnTreeEvent } from "../tree-event.ts";

export interface TuiOptions {
  cwd: string;
  headless?: boolean;
  remoteUrl?: string | null;
  /** P8 W1-B2: open this session id (--session / --continue / --fork). */
  sessionId?: string;
  /** P8 W1-B5: launch model override (--model), persisted to the session. */
  model?: string;
  /** P8 W1-B5: launch effort override (--effort), persisted to the session. */
  effort?: "low" | "standard" | "high";
  /** P8 W1-B1: launch permission mode, persisted to the session. */
  permissionMode?: "ask" | "auto" | "read-only" | "plan";
  /** P8 W1-B3: launch edit-review choice, persisted to the session. */
  editReview?: "review" | "auto";
}

// W1-m entry bounds (loop 0446Z, PROVISIONAL): probe pre-fix
// raw-threw TypeError/ENAMETOOLONG on null/junk/missing/huge cwd,
// echoed a 100k-char sessionId unbounded to stderr, and persisted
// junk effort/permissionMode/editReview/model (100k-char and
// control-char modelOverride) into the session store. Snapshot
// every field once through safe getters; junk optional fields are
// dropped by name (fall back to session/config as if absent),
// hostile values are never stringified/echoed, and a missing or
// unusable cwd refuses by name instead of minting a session in
// the wrong place. Sane inputs pass through unchanged.
const LEGACY_CWD_MAX_CHARS = 4096;
const LEGACY_MODEL_MAX_CHARS = 256;
const LEGACY_SESSION_ID_MAX_CHARS = 128;
const LEGACY_REMOTE_URL_MAX_CHARS = 2048;
const LEGACY_CONTROL_RE = /[\u0000-\u001f\u007f]/;

function legacySafeGet(raw: unknown, key: string): unknown {
  try {
    return (raw as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function legacyCleanString(v: unknown, max: number): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= max && !LEGACY_CONTROL_RE.test(v)
    ? v
    : undefined;
}

function legacyEnum<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
}

export function snapshotLegacyTuiOptions(raw: unknown, label = "legacy TUI"): { options: TuiOptions; dropped: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`ra: ${label} options must be an object with a cwd string — refusing to start.`);
  }
  const cwd = legacyCleanString(legacySafeGet(raw, "cwd"), LEGACY_CWD_MAX_CHARS);
  if (!cwd) {
    throw new Error(`ra: ${label} cwd must be a non-empty path string (bounded, no control characters) — refusing to start.`);
  }
  const dropped: string[] = [];
  const pick = <T>(name: string, value: T | undefined): T | undefined => {
    if (value === undefined && legacySafeGet(raw, name) !== undefined) dropped.push(name);
    return value;
  };
  const options: TuiOptions = {
    cwd,
    headless: legacySafeGet(raw, "headless") ? true : undefined,
    remoteUrl: pick("remoteUrl", legacyCleanString(legacySafeGet(raw, "remoteUrl"), LEGACY_REMOTE_URL_MAX_CHARS)) ?? null,
    sessionId: pick("sessionId", (() => {
      const v = legacyCleanString(legacySafeGet(raw, "sessionId"), LEGACY_SESSION_ID_MAX_CHARS);
      return v && /^[A-Za-z0-9._-]+$/.test(v) ? v : undefined;
    })()),
    model: pick("model", (() => {
      const v = legacyCleanString(legacySafeGet(raw, "model"), LEGACY_MODEL_MAX_CHARS);
      return v && !/\s/.test(v) ? v : undefined;
    })()),
    effort: pick("effort", legacyEnum(legacySafeGet(raw, "effort"), ["low", "standard", "high"] as const)),
    permissionMode: pick("permissionMode", legacyEnum(legacySafeGet(raw, "permissionMode"), ["ask", "auto", "read-only", "plan"] as const)),
    editReview: pick("editReview", legacyEnum(legacySafeGet(raw, "editReview"), ["review", "auto"] as const)),
  };
  return { options, dropped };
}

export interface ResolvedTuiPrefs {
  effort: "low" | "standard" | "high";
  permissionMode: "ask" | "auto" | "read-only" | "plan";
  editReview: "review" | "auto";
  /** Bounded model to apply, or undefined when no source is usable. */
  model: string | undefined;
}

/**
 * W1-m fullscreen session/config enum hostile re-read bounds
 * (loop 0916Z, PROVISIONAL): the legacy path bounded these fields
 * inline (loop 0446Z) but startFullscreen consumed session/config
 * effort/permissionMode/editReview/model raw — junk config values
 * (100k chars, object with throwing toString) reached the status
 * line, /mode echo, broker and run opts, persistSessionPrefs
 * wrote them back into the session store forever, and a hostile
 * getter raw-threw. One guarded snapshot for both paths: every
 * field read exactly once through safe getters, enums validated,
 * model capped/control-free; precedence opts > session > config
 * > default and sane shapes unchanged. Hostile values are never
 * stringified/echoed.
 */
export function resolveTuiPrefs(opts: unknown, session: unknown, config: unknown): ResolvedTuiPrefs {
  const cleanModel = (v: unknown): string | undefined => {
    const s = legacyCleanString(v, LEGACY_MODEL_MAX_CHARS);
    return s && !/\s/.test(s) ? s : undefined;
  };
  const permission = legacySafeGet(config, "permission");
  const permissionModeRaw = permission && typeof permission === "object" && !Array.isArray(permission)
    ? legacySafeGet(permission, "mode")
    : undefined;
  return {
    effort: legacyEnum(legacySafeGet(opts, "effort"), ["low", "standard", "high"] as const)
      ?? legacyEnum(legacySafeGet(session, "effort"), ["low", "standard", "high"] as const)
      ?? legacyEnum(legacySafeGet(config, "effort"), ["low", "standard", "high"] as const)
      ?? "standard",
    permissionMode: legacyEnum(legacySafeGet(opts, "permissionMode"), ["ask", "auto", "read-only", "plan"] as const)
      ?? legacyEnum(legacySafeGet(session, "permissionMode"), ["ask", "auto", "read-only", "plan"] as const)
      ?? legacyEnum(permissionModeRaw, ["ask", "auto", "read-only", "plan"] as const)
      ?? "ask",
    editReview: legacyEnum(legacySafeGet(opts, "editReview"), ["review", "auto"] as const)
      ?? legacyEnum(legacySafeGet(session, "editReview"), ["review", "auto"] as const)
      ?? legacyEnum(legacySafeGet(config, "edit_review"), ["review", "auto"] as const)
      ?? "auto",
    model: cleanModel(legacySafeGet(opts, "model"))
      ?? cleanModel(legacySafeGet(session, "modelOverride"))
      ?? cleanModel(legacySafeGet(config, "model")),
  };
}

export interface ResolvedTuiDisplay {
  /** Bounded prefs theme, or undefined (OSC/config/default then decide). */
  savedTheme: string | undefined;
  /** Bounded config theme, or undefined. */
  configTheme: string | undefined;
  /** Bounded statusline template, or undefined for the default line. */
  statusline: string | undefined;
  /** Plain bounded keybind map (fresh object; caller mutation is inert). */
  keybinds: Record<string, string>;
  /** Finite scroll speed in [1, 20]; junk falls back to 3. */
  scrollSpeed: number;
  /** Only an explicit prefs false disables mouse/notify (as before). */
  mouse: boolean;
  notify: boolean;
}

/**
 * W1-m config theme/statusline/keybinds hostile re-read bounds
 * (loop 0946Z, PROVISIONAL): probe pre-fix showed startFullscreen
 * re-read config.theme/statusline/keybinds and prefs.theme/
 * scrollSpeed/mouse/notify raw on every render/key — a 100k theme
 * reached the status/workspace labels, a statusline template
 * carried raw ESC/control bytes, a non-string keybind action
 * raw-threw on bound.startsWith (both TUI paths), a 100k keybind
 * action was submitted whole, and scrollSpeed Infinity/NaN
 * poisoned wheel scrolling. One guarded snapshot for both paths:
 * every field read exactly once through safe getters, theme
 * capped 64/control-free, statusline capped 4096/control-free
 * (oversize drops to the default line, never a truncated
 * template), keybinds scanned (first 256 keys, max 64 kept,
 * combo-shaped keys, actions capped 512/control-free, reserved
 * keys refused), scrollSpeed clamped finite, sane shapes and
 * precedence unchanged. Hostile values are never stringified.
 */
export function resolveTuiDisplay(config: unknown, prefs: unknown): ResolvedTuiDisplay {
  const cleanTheme = (v: unknown): string | undefined => {
    const s = legacyCleanString(v, 64);
    return s && s.trim() === s ? s : undefined;
  };
  const rawStatusline = legacySafeGet(config, "statusline");
  const statusline = typeof rawStatusline === "string" && rawStatusline.length > 0
    && rawStatusline.length <= 4096 && !LEGACY_CONTROL_RE.test(rawStatusline)
    ? rawStatusline
    : undefined;
  const keybinds: Record<string, string> = {};
  const rawBinds = legacySafeGet(config, "keybinds");
  if (rawBinds && typeof rawBinds === "object" && !Array.isArray(rawBinds)) {
    let keys: string[] = [];
    try { keys = Object.keys(rawBinds as Record<string, unknown>); } catch { keys = []; }
    for (const key of keys.slice(0, 256)) {
      if (Object.keys(keybinds).length >= 64) break;
      if (!/^(ctrl\+)?[a-z0-9][a-z0-9_-]{0,15}$/.test(key)) continue;
      if (key === "constructor" || key === "prototype" || key === "__proto__") continue;
      const action = legacySafeGet(rawBinds, key);
      if (typeof action === "string" && action.trim().length > 0
        && action.length <= 512 && !LEGACY_CONTROL_RE.test(action)) {
        keybinds[key] = action;
      }
    }
  }
  const rawScroll = legacySafeGet(prefs, "scrollSpeed");
  return {
    savedTheme: cleanTheme(legacySafeGet(prefs, "theme")),
    configTheme: cleanTheme(legacySafeGet(config, "theme")),
    statusline,
    keybinds,
    scrollSpeed: typeof rawScroll === "number" && Number.isFinite(rawScroll)
      ? Math.min(20, Math.max(1, rawScroll))
      : 3,
    mouse: legacySafeGet(prefs, "mouse") !== false,
    notify: legacySafeGet(prefs, "notify") !== false,
  };
}

export async function startLegacyTui(rawOpts: TuiOptions): Promise<void> {
  const { options: opts, dropped } = snapshotLegacyTuiOptions(rawOpts);
  if (dropped.length) {
    console.error(`ra: ignoring invalid legacy TUI option(s): ${dropped.join(", ")} — using session/config defaults instead.`);
  }
  ensureRaDirs();
  loadEnv(ANUBIS_HOME);
  // Check for active session pointer (set by `ra sessions --switch`)
  const activeSession = getActiveSession();
  if (activeSession && !opts.remoteUrl) {
    const activeCwd = legacyCleanString(activeSession.cwd, LEGACY_CWD_MAX_CHARS);
    if (activeCwd) opts.cwd = activeCwd;
  }
  const config = applyEnvOverrides(applyProjectOverride(loadRaConfig(ANUBIS_HOME), opts.cwd));
  const remote = opts.remoteUrl ? new RemoteClient({ url: opts.remoteUrl }) : null;
  const remoteOk = remote ? await remote.health() : false;
  let session = remoteOk ? await remote.loadSession(opts.cwd) : loadSession(opts.cwd);
  if (opts.sessionId && !remoteOk) {
    const { findSession } = await import("../server/session.ts");
    const found = findSession(opts.sessionId);
    if (found) session = found;
    else console.error(`ra: session '${opts.sessionId}' not found — starting the workspace session instead. Next: ra session list.`);
  }
  // P8 W1-B1/B3/B5: persisted front-door state + approval surfaces.
  // W1-m: a session/config written by an older junk entry must not
  // re-persist its bogus enums or oversized modelOverride forever.
  const prefs = resolveTuiPrefs(opts, session, config);
  let effort = prefs.effort;
  let permissionMode = prefs.permissionMode;
  let editReview = prefs.editReview;
  if (prefs.model) { session.modelOverride = prefs.model; config.model = prefs.model; }
  else if (session.modelOverride !== undefined) session.modelOverride = undefined;
  if (session.inProgress) { session.inProgress = undefined; console.log(`${APP_NAME}: previous turn was interrupted — session restored (/rewind returns to the last checkpoint).`); }
  const persistPrefs = () => {
    session.effort = effort;
    session.permissionMode = permissionMode;
    session.editReview = editReview;
    session.modelOverride = resolveTuiPrefs({ model: config.model }, {}, {}).model;
    if (!remoteOk) saveSession(session);
  };
  persistPrefs();
  const subagentTree = new SubagentTree();
  // Make the tree visible to agent.ts (spawn tracking) and /tree (rendering).
  setActiveSubagentTracker(subagentTree);
  const plugins = new PluginHost();
  await plugins.load(config.plugin ?? []);

  // Bridge agent global hooks to the plugin host
  onGlobalHook("agent.turn.start", (input) => { void plugins.emit("agent.turn.start", input, {}); });
  onGlobalHook("agent.turn.end", (input) => { void plugins.emit("agent.turn.end", input, {}); });

  // Phase 0.1 — stream tokens live. The final reply body is suppressed when
  // it matches what already streamed (only the footer/sidebar reprints).
  let streamedThisTurn = "";
  if (!opts.headless) {
    setActiveStreamRenderer((tok) => {
      streamedThisTurn += tok;
      process.stdout.write(tok);
    });
  }

  const ctx = { cwd: opts.cwd, get history() { return session.messages.slice(0, -1).slice(-8).map(m => ({ role: m.role, content: m.content.slice(-3000) })); } };
  const costSidebar = (): string => {
    const report = buildReport(loadUsage());
    if (!report.length) return "";
    const total = report.reduce((s, r) => s + r.cost, 0);
    const tokens = report.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0);
    const top = report
      .slice(0, 3)
      .map((r) => `  ${r.model}: ${r.inputTokens + r.outputTokens} tok · ${formatCost(r.model, r.cost)}`)
      .join("\n");
    return `\x1b[2m╭ context ─────────────\n${top}\n  TOTAL: ${tokens} tok · $${total.toFixed(4)}\n╰─\x1b[0m`;
  };
  const reply = (text: string, toolCalls?: CollectedToolCall[]) => {
    const opts = { model: config.model, ...(toolCalls?.length ? { toolCalls } : {}) };
    if (remoteOk) {
      void remote!.appendMessage(session, "assistant", text, opts);
    } else {
      appendMessage(session, "assistant", text, opts);
    }
    if (!opts.headless) {
      const norm = (s: string) => s.replace(/\s+/g, " ");
      const streamed = streamedThisTurn;
      streamedThisTurn = "";
      const bodyAlreadyStreamed = streamed.length > 40 && norm(text).includes(norm(streamed).slice(0, 200));
      if (bodyAlreadyStreamed) {
        console.log(`\n\x1b[33mRA\x1b[0m \x1b[2m(streamed above)\x1b[0m\n`);
      } else {
        console.log(`\n\x1b[33mRA\x1b[0m\n${text}\n`);
      }
      const sidebar = costSidebar();
      if (sidebar) console.log(sidebar);
      if (subagentTree.hasTree) {
        console.log(`\x1b[2m${subagentTree.render()}\x1b[0m`);
      }
    }
  };

  if (!opts.headless) {
    // P10.5: no splash/clear by default; RA_SPLASH=1 opts in.
    if (splashEnabled()) {
      console.clear();
      console.log(renderSplash(resolveTuiDisplay(config, {}).configTheme));
    }
    const remoteTag = remoteOk ? ` · connected to ${opts.remoteUrl}` : "";
    console.log(
      `\x1b[2mProject: ${opts.cwd} | Profile: ${config.profile ?? "default"} | Ctrl+P palette | /help${remoteTag}\x1b[0m\n`,
    );
    if (session.messages.length === 0) {
      const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../../anubis/src/last-run.ts");
      const last = loadLastRun();
      const lastLines =
        last?.timings?.length
          ? `\n  ${formatLaneLine(last)}\n  ${formatIntentLine(last)}${
              last.ms != null ? `\n  elapsed: ${(last.ms / 1000).toFixed(1)}s` : ""
            }`
          : "";
      console.log(
        `\x1b[36mWelcome to ${APP_NAME}.\x1b[0m New here? Try:\n  /simple on\n  /quick write a hello world function\n  /again  (re-run last full-dev)\n  /verify  (re-check last artifacts)\n  /palette\n  small: ${config.small_model} · code: ${config.model}${lastLines}\n`,
      );
    } else {
      // Reattach: surface the prior conversation so the user has context.
      console.log(`\x1b[36m${formatReattach(session)}.\x1b[0m\n  /history to review · /clear to reset\n`);
    }
    // Phase 0.2 — background warm-up: load the small model on .251 so the
    // first turn doesn't pay the ~55s cold-load. Fire-and-forget.
    const warmEnv = loadEnv(ANUBIS_HOME);
    if (!config.small_model?.startsWith("ollama-cloud/")) void import("../../../anubis/src/ollama.ts").then(({ warmOllama }) =>
      warmOllama(warmEnv, config.small_model, warmEnv.OLLAMA_KEEP_ALIVE ?? "30m").catch(() => {})
    );
  }

  if (opts.headless) return;

  let paletteOpen = false;
  let busy = false;
  const queue: string[] = [];

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    prompt: `\x1b[32m${APP_NAME}\x1b[0m › `,
  });

  // P8 W1-B1/B3: readline approval + plan + question surfaces.
  const { brokerFromConfig, renderApprovalPrompt, parseApprovalKey } = await import("../approvals.ts");
  const { renderPlan, parsePlanSteps } = await import("../plan-mode.ts");
  const { drainSteer } = await import("../steer.ts");
  const askLine = (prompt: string) => new Promise<string>((resolve) => rl.question(prompt, resolve));
  const broker = brokerFromConfig(config, {
    mode: permissionMode,
    surface: async (req) => {
      console.log(renderApprovalPrompt(req).join("\n"));
      const answer = await askLine("approve? [y] once · [s] session · [a] always · [n] deny › ");
      return parseApprovalKey(answer.trim().toLowerCase()) ?? "deny";
    },
  });
  const planSurface = async (plan: import("../plan-mode.ts").PlanArtifact) => {
    console.log(renderPlan(plan).join("\n"));
    const answer = (await askLine("plan? [y] approve · [e] edit in $EDITOR · [n] reject › ")).trim().toLowerCase();
    if (answer === "y") return { action: "approve" as const };
    if (answer === "e") {
      const { spawnSync } = await import("node:child_process");
      const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const dir = mkdtempSync(join(tmpdir(), "ra-plan-"));
      const file = join(dir, "plan.md");
      writeFileSync(file, plan.body, "utf-8");
      const r = spawnSync(process.env.VISUAL || process.env.EDITOR || "vi", [file], { stdio: "inherit" });
      const body = r.status === 0 ? (readEditorTempFile(file) ?? "") : "";
      rmSync(dir, { recursive: true, force: true });
      if (body.trim()) return { action: "approve-edited" as const, body, steps: parsePlanSteps(body) };
    }
    return { action: "reject" as const };
  };
  const frontDoor = {
    runOpts: () => ({
      modelOverride: config.model,
      effort,
      approvals: broker,
      permissionMode,
      editReview,
      questionSurface: async (question: string, options: string[] = []) => {
        console.log(`? ${question}${options.length ? `\n  ${options.map((c, i) => `[${i + 1}] ${c}`).join("  ")}` : ""}`);
        const answer = await askLine("answer › ");
        const n = Number(answer.trim());
        return options.length && Number.isInteger(n) && n >= 1 && n <= options.length ? options[n - 1]! : answer;
      },
      steerPoll: () => drainSteer(session.id),
    }),
    planSurface,
    setMode: (m: typeof permissionMode) => { permissionMode = m; broker.setMode(m); persistPrefs(); },
    setEffort: (e: typeof effort) => { effort = e; persistPrefs(); },
    setReview: (r: typeof editReview) => { editReview = r; persistPrefs(); },
    setModel: (m: string) => { config.model = m; persistPrefs(); },
    state: () => ({ permissionMode, effort, editReview, model: config.model }),
  };

  if (process.stdin.isTTY) {
    readline.emitKeypressEvents(process.stdin, rl);
    process.stdin.setRawMode(true);
    // Keybinds from config (default: ctrl+p → palette)
    const keybinds: Record<string, string> = { "ctrl+p": "palette", ...resolveTuiDisplay(config, {}).keybinds }; // W1-m loop 0946Z bounded snapshot
    process.stdin.on("keypress", (_str, key) => {
      if (!key) return;
      if (key.name === "escape" && busy) {
        if (abortActiveTurn()) console.log("\nCancelling…");
        queue.length = 0;
        return;
      }
      const combo = (key.ctrl ? "ctrl+" : "") + key.name;
      const action = keybinds[combo];
      if (action === "palette" || (key.ctrl && key.name === "p")) {
        paletteOpen = !paletteOpen;
        if (paletteOpen) {
          console.log("\n\x1b[36m── Command Palette (type number) ──\x1b[0m");
          PALETTE_COMMANDS.forEach((c, i) => console.log(`  ${i + 1}. ${c}`));
          rl.setPrompt("palette › ");
        } else {
          rl.setPrompt(`\x1b[32m${APP_NAME}\x1b[0m › `);
        }
        rl.prompt();
        return;
      }
      // Custom keybind actions: map to slash commands
      if (action && action.startsWith("/")) {
        queue.push(action);
        void drain();
        return;
      }
      if (key.ctrl && key.name === "c") {
        console.log("\nUse /exit or Ctrl+D to quit");
      }
    });
  }

  async function drain(): Promise<void> {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const input = queue.shift()!;
      if (input === "/exit" || input === "exit") {
        saveSession(session);
        rl.close();
        process.exit(0);
      }
      if (paletteOpen && /^\d+$/.test(input)) {
        paletteOpen = false;
        rl.setPrompt(`\x1b[32m${APP_NAME}\x1b[0m › `);
        const cmd = PALETTE_COMMANDS[parseInt(input, 10) - 1];
        if (cmd) {
          try { await handleInput(cmd, config, session, plugins, ctx, reply, remote, remoteOk, subagentTree, frontDoor); }
          catch (e) { reply(`Error: ${String(e)}`, toolCallsFromError(e)); }
        }
        continue;
      }
      paletteOpen = false;
      rl.setPrompt(`\x1b[32m${APP_NAME}\x1b[0m › `);
      try {
        await handleInput(input, config, session, plugins, ctx, reply, remote, remoteOk, subagentTree, frontDoor);
      } catch (e) { reply(`Error: ${String(e)}`, toolCallsFromError(e)); }
    }
    busy = false;
    rl.prompt();
  }

  rl.prompt();
  rl.on("line", (line) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }
    queue.push(input);
    void drain();
  });

  rl.on("close", () => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    setActiveSubagentTracker(null);
    setActiveStreamRenderer(null);
    saveSession(session);
  });

  // Without a SIGINT listener, readline closes the interface on Ctrl+C and
  // the process exits — the refusal message below would be a lie. Registering
  // this handler keeps the app alive; Ctrl+D / /exit still quit cleanly.
  rl.on("SIGINT", () => {
    rl.prompt();
  });
}

interface FrontDoor {
  runOpts: () => import("../agent.ts").RunTaskAgentOptions;
  planSurface: import("../plan-mode.ts").PlanSurface;
  setMode: (m: "ask" | "auto" | "read-only" | "plan") => void;
  setEffort: (e: "low" | "standard" | "high") => void;
  setReview: (r: "review" | "auto") => void;
  setModel: (m: string) => void;
  state: () => { permissionMode: string; effort: string; editReview: string; model: string };
}

// P4.6 parity (loop 0246Z): legacy readline turns post to the Board
// tree like fullscreen — running then done/error, prompt/args never
// sent, slash name known-palette only. Instant front-door shortcuts
// (/mode, /effort…) stay unposted PROVISIONAL, same as fullscreen.
let legacyTurnSeq = 0;
function emitLegacyTurn(
  session: ReturnType<typeof loadSession>,
  config: ReturnType<typeof loadRaConfig>,
  status: "running" | "done" | "error",
  seq: number,
  opts?: { commandKind?: "slash"; commandName?: string },
): void {
  const port = Number(process.env.RA_DAEMON_PORT ?? 8080);
  void postTreeEvent(port, tuiTurnTreeEvent({ sessionId: session.id, model: config.model, seq, status, ...opts }));
}

async function handleInput(
  input: string,
  config: ReturnType<typeof loadRaConfig>,
  session: ReturnType<typeof loadSession>,
  plugins: PluginHost,
  ctx: { cwd: string },
  reply: (t: string, toolCalls?: CollectedToolCall[]) => void,
  remote: RemoteClient | null,
  remoteOk: boolean,
  _subagentTree: SubagentTree,
  frontDoor?: FrontDoor,
): Promise<void> {
  if (remoteOk) {
    void remote!.appendMessage(session, "user", input);
  } else {
    appendMessage(session, "user", input);
  }

  // P8 W1 front-door commands (legacy TUI).
  if (frontDoor && input.trim().startsWith("/")) {
    const [cmd, ...rest] = input.trim().split(/\s+/);
    const arg = rest.join(" ").trim();
    const st = frontDoor.state();
    if (cmd === "/mode") {
      if (["ask", "auto", "read-only", "plan"].includes(arg)) { frontDoor.setMode(arg as "ask"); reply(`permission mode → ${arg} (saved to session)`); }
      else reply(`permission mode: ${st.permissionMode} — /mode ask|auto|read-only|plan`);
      return;
    }
    if (cmd === "/effort") {
      if (["low", "standard", "high"].includes(arg)) { frontDoor.setEffort(arg as "low"); reply(`reasoning effort → ${arg} (saved to session)`); }
      else reply(`reasoning effort: ${st.effort} — /effort low|standard|high`);
      return;
    }
    if (cmd === "/review") {
      if (arg === "on" || arg === "off") { frontDoor.setReview(arg === "on" ? "review" : "auto"); reply(`edit review → ${arg === "on" ? "review" : "auto"}`); }
      else reply(`edit review: ${st.editReview} — /review on|off`);
      return;
    }
    if (cmd === "/model") {
      if (!arg) { reply(`model: ${st.model} — /model <id> switches (ra models lists known ids)`); return; }
      frontDoor.setModel(arg);
      reply(`model → ${arg} (saved to session)`);
      // ROADMAP 800: parity with the main TUI (798) — warn by name on
      // typo'd/unknown ids, never refuse (custom endpoints legitimate).
      const { unknownModelWarning } = await import("../harness/matrix.ts");
      const warning = unknownModelWarning(arg);
      if (warning) reply(warning);
      return;
    }
    if (cmd === "/fork") {
      const { forkSession } = await import("../server/session.ts");
      const fork = forkSession(session);
      reply(`forked session → ${fork.id} (parent untouched). Switch with: ra --session ${fork.id}`);
      return;
    }
    if (cmd === "/rewind") {
      const { rewindSession } = await import("../server/session.ts");
      const marks = session.checkpoints ?? [];
      if (!marks.length) { reply(`no checkpoints yet — ${APP_NAME} marks one before each turn`); return; }
      const target = arg ? Number(arg) : marks[marks.length - 1]!.messageIndex;
      try {
        const result = await rewindSession(session, target);
        reply(`rewound to message ${target}: restored ${result.restored.length} file(s), removed ${result.deleted.length} created. /redo undoes.`);
      } catch (e) {
        reply(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (cmd === "/redo") {
      const { redoSession } = await import("../server/session.ts");
      const result = await redoSession(session);
      reply(result ? `redo applied — back to ${session.messages.length} messages` : "nothing to redo");
      return;
    }
    if (cmd === "/steer") {
      if (!arg) { reply("usage: /steer <text>"); return; }
      const { sendSteer } = await import("../steer.ts");
      sendSteer(session.id, arg);
      reply(`steering queued: ${arg.slice(0, 80)}`);
      return;
    }
    if (cmd === "/permissions") {
      const { formatPermissions } = await import("../permissions-view.ts");
      const { resolveConfigPath } = await import("../../../anubis/src/config.ts");
      reply(formatPermissions(config, resolveConfigPath(ANUBIS_HOME)));
      return;
    }
  }

  if (input.trim().startsWith("/")) {
    const turnSeq = ++legacyTurnSeq;
    const commandName = knownSlashCommandName(input.trim(), PALETTE_COMMANDS);
    emitLegacyTurn(session, config, "running", turnSeq, { commandKind: "slash", commandName });
    let handled: boolean;
    try {
      handled = await dispatchCommand(input.trim(), { config, session, plugins, ctx, reply, runOpts: frontDoor?.runOpts(), planSurface: frontDoor?.planSurface });
    } catch (e) {
      emitLegacyTurn(session, config, "error", turnSeq, { commandKind: "slash", commandName });
      throw e;
    }
    // Unhandled slash falls through to an orchestrator turn below;
    // its node posts separately, this one honestly reads error.
    emitLegacyTurn(session, config, handled ? "done" : "error", turnSeq, { commandKind: "slash", commandName });
    if (handled) {
      saveSession(session);
      return;
    }
  }

  // Local file commands take paths, not prompts; plugin instructions must not
  // become part of a filename (or shell-like listing argument).
  const direct = /^(?:read\s|ls(?:\s|$)|list$)/.test(input);
  const enhanced = direct ? input : await plugins.appendPrompt(input);

  if (session.simpleMode && !input.startsWith("/")) {
    reply("Try /plan first, then /code — or type /help");
    return;
  }

  try {
    // @-mention file picker: inline referenced files into the prompt;
    // @image mentions attach to the provider payload (W1-M4).
    const expanded = expandMentionsWithImages(enhanced, ctx.cwd);
    const withFiles = expanded.text;
    if (!remoteOk) {
      const { markCheckpoint } = await import("../server/session.ts");
      const { listCheckpoints } = await import("../server/checkpoint.ts");
      const knownFiles = [...new Set(listCheckpoints(ctx.cwd).flatMap((c) => c.files))];
      await markCheckpoint(session, knownFiles, "before turn");
      session.inProgress = { task: input.slice(0, 120), ts: Date.now() };
      saveSession(session);
    }
    const turnToolCalls: CollectedToolCall[] = [];
    const turnSeq = ++legacyTurnSeq;
    emitLegacyTurn(session, config, "running", turnSeq);
    let out: string;
    try {
      out = await runOrchestratorTurn(withFiles, config, ctx, {
      ...frontDoor?.runOpts(),
      ...(expanded.images.length ? { images: expanded.images } : {}),
        onEvent: (e) => collectToolCallEvent(turnToolCalls, e),
      });
    } catch (e) {
      emitLegacyTurn(session, config, "error", turnSeq);
      throw e;
    }
    emitLegacyTurn(session, config, "done", turnSeq);
    session.inProgress = undefined;
    reply(out, turnToolCalls);
  } catch (e) {
    reply(`Error: ${String(e)}`, toolCallsFromError(e));
  }
  saveSession(session);
}
