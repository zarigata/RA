// tui/app.ts — FeverBug full-screen terminal UI (opencode-inspired).
// Startup splash with a gradient ASCII logo over a tiled background, unified
// fuzzy "/" palette (commands, agents, files, sessions, models, themes),
// right-click context menus, "?" shortcuts overlay, first-run onboarding,
// SGR mouse support, markdown rendering, and customization (~/.ra/tui.json).
// Non-TTY stdin falls back to the legacy readline interface.

import * as readline from "node:readline";
import { writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { APP_NAME } from "../../../anubis/src/tui.ts";
import { BRAND } from "../brand.ts";
import { RA_VERSION } from "../../../anubis/src/version.ts";
import { getPalette, listPalettes, loadUserThemes, roleDisplayName, roleKeyFromDisplayName, splashEnabled, type ColorPalette } from "../../../anubis/src/ui.ts";
import { loadRaConfig, ensureRaDirs, applyProjectOverride, applyEnvOverrides } from "../../../anubis/src/config.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { loadEnv } from "../../../anubis/src/env.ts";
import { loadSession, saveSession, appendMessage, formatReattach, getActiveSession, switchSession, listSessionSummaries } from "../server/session.ts";
import { RemoteClient } from "../server/remote.ts";
import { SubagentTree } from "./tree.ts";
import { PluginHost } from "../plugins/host.ts";
import { dispatchCommand, PALETTE_COMMANDS, loadCustomCommands, customCommandDirs } from "../commands/index.ts";
import { runOrchestratorTurn, runTaskAgent, onGlobalHook, setActiveSubagentTracker, getActiveSubagentTracker, setActiveStreamRenderer, abortActiveTurn, getLiveContextState } from "../agent.ts";
import { activeRunCount } from "../execution.ts";
import { expandMentionsWithImages } from "../tools/index.ts";
import { collectToolCallEvent, toolCallsFromError, type CollectedToolCall } from "../run-events.ts";
import { loadUsage, buildReport, formatCost, setPriceOverrides, priceOverridesFromConfig } from "../../../anubis/src/cost.ts";
import { startLegacyTui, snapshotLegacyTuiOptions, resolveTuiPrefs, resolveTuiDisplay, type TuiOptions } from "./legacy.ts";
import { highlightMatches } from "./fuzzy.ts";
import { searchPalette, groupRows, collectProjectFiles, nativeCommandEntries, skillPaletteEntries, sessionPaletteEntries, themeProblemEntries, type PaletteEntry, type PaletteRow } from "./palette.ts";
import { loadPrefs, savePrefs, shouldOnboard, type TuiPrefs } from "./prefs.ts";
import { readablePalette, mutedAdaptation } from "./theme.ts";
import { loadSkillsForTui, loadSkillForTui, editSkillForTui, createSkillForTui, removeSkillForTui, importSkillForTui, pasteSkillForTui, emptySkillNewForm, emptySkillImportForm, emptySkillPasteForm, skillNewFormKey, skillImportFormKey, skillPasteFormKey, skillNewPreviewDecision, skillRemovePreviewDecision, skillImportPreviewDecision, runPromptUpForTui, skillDetail, promptUpDecision, applyPromptUpDecision, skillViewDecision, skillBrowserKey, filterSkills, type SkillSummary, type SkillView, type SkillNewForm, type SkillNewPreviewView, type SkillRemovePreviewView, type SkillImportForm, type SkillPasteForm, type SkillImportPreviewView, type PromptUpResult } from "./native.ts";
import { renderMarkdown, visibleWidth, truncateVisible } from "./markdown.ts";
import { decodeKeys, type Key } from "./keys.ts";
import { MOUSE_ENTER, MOUSE_EXIT, ALT_ENTER, ALT_EXIT, PASTE_ENTER, PASTE_EXIT, SYNC_BEGIN, SYNC_END, CURSOR_HIDE, CURSOR_SHOW, fg as hexFg, bg as hexBg } from "./mouse.ts";
import { renderSplashFrame, parseOscColorReply, luminance, OSC_TITLE, OSC_QUERY_BG } from "./splash.ts";
import { renderMenuOverlay, renderShortcutsOverlay, renderOnboardingOverlay, renderSetupOverlay, renderSkillsOverlay, renderSkillViewOverlay, renderSkillNewOverlay, renderSkillNewPreviewOverlay, renderSkillRemovePreviewOverlay, renderSkillImportOverlay, renderSkillPasteOverlay, renderSkillImportPreviewOverlay, renderPromptUpOverlay, type MenuEntry, type SetupPhase } from "./overlays.ts";
import { buildHeader, buildStatusLine, buildInputLabel, buildHookStrip, footerHints, getTuiGlyphs, useAsciiGlyphs, spinnerFrame, workspaceLabel, contextPctFromLive } from "./chrome.ts";
import { setHookFiringListener } from "../hooks/runtime.ts";
import type { HookFiring } from "../hooks/types.ts";
import { visibleCatalog } from "../agents/catalog.ts";
import { ApprovalBroker, brokerFromConfig, parseApprovalKey, renderApprovalPrompt as approvalPromptRender } from "../approvals.ts";
import { gatePlan, makePlan, parsePlanSteps, renderPlan as planArtifactRender } from "../plan-mode.ts";
import { setElicitationSurface } from "../mcp.ts";
import { drainSteer, sendSteer } from "../steer.ts";
import { earlyReturnWorkCommandName, frontDoorWorkCommandName, knownSlashCommandName, postTreeEvent, tuiTurnTreeEvent } from "../tree-event.ts";

const approvalRender = { renderApprovalPrompt: approvalPromptRender };
const planRender = { renderPlan: planArtifactRender };
import { buildTree, toggleDir, renderExplorer, parseWebResults, flattenTree, sessionExplorerRows, type TreeNode, type RightPane } from "./explorer.ts";
import { readExplorerPreview, readEditorTempFile } from "./read-bounds.ts";
import { resolveLane } from "../lane.ts";
import { promptHistory } from "./history.ts";
import { detectImageSupport, renderImageBlock } from "./images.ts";
import { initLocale, t, getLocale, lockLocale, SUPPORTED } from "../i18n.ts";

export type { TuiOptions };

// Prefs live in ./prefs.ts (P9): merge-on-save + atomic write. The old
// stale-snapshot spread here wiped `onboarded` on any same-session theme
// save, so onboarding re-asked every launch.

type Segment = { kind: "user" | "assistant" | "info" | "activity"; text: string };
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const TIPS = [
  "press / to search EVERYTHING — commands, files, agents, models, themes",
  "right-click anywhere for the context menu",
  "? shows every shortcut",
  "agent:builder <task> delegates straight to the coder agent",
  "@src/app.ts attaches a file to your prompt",
  "/theme re-skins {0} instantly — it stays after restart",
  "/moa asks several agents and synthesizes one answer",
].map((s) => t(s, APP_NAME));

export async function startTui(rawOpts: TuiOptions): Promise<void> {
  // W1-m entry bounds (loop 0646Z, PROVISIONAL): snapshot through
  // the legacy gate BEFORE any side effect (dirs/env/locale) or
  // caller-object mutation. Pre-fix, null opts raw-threw TypeError
  // when an active session existed, the caller's opts.cwd was
  // rewritten in place, and the TTY fullscreen path consumed junk
  // effort/model/sessionId/remoteUrl unbounded. Junk optional
  // fields drop by name; hostile values are never stringified.
  const { options: opts, dropped } = snapshotLegacyTuiOptions(rawOpts, "TUI");
  if (dropped.length) {
    console.error(`ra: ignoring invalid TUI option(s): ${dropped.join(", ")} — using session/config defaults instead.`);
  }
  ensureRaDirs();
  loadEnv(ANUBIS_HOME);
  initLocale(); // first run: detect + lock ~/.ra/locale.json; later runs: reuse the lock
  const activeSession = getActiveSession();
  if (activeSession && !opts.remoteUrl) {
    // Adopt only a bounded active-session cwd; a junk store entry
    // must not relocate the launch (snapshot re-validates).
    try { opts.cwd = snapshotLegacyTuiOptions({ cwd: activeSession.cwd }, "TUI").options.cwd; } catch { /* keep launch cwd */ }
  }
  if (!process.stdin.isTTY || process.env.RA_LEGACY_TUI === "1") return startLegacyTui(opts);
  await startFullscreen(opts);
}

async function startFullscreen(opts: TuiOptions): Promise<void> {
  /** Debug key/abort tracing: RA_KEY_TRACE=1 appends every decoded key event. */
  const keyTrace = process.env.RA_KEY_TRACE === "1";
  // Append-store residual 3 (2026-12-26): the START line appended
  // unconditionally on every fullscreen launch, growing
  // /tmp/ra-key-trace.log forever even with tracing off. Gate it
  // with the rest of the trace.
  if (keyTrace) { try { writeFileSync("/tmp/ra-key-trace.log", `START pid=${process.pid} build=${RA_VERSION}\n`, { flag: "a" }); } catch {} }
  const keyLog = (m: string) => { try { writeFileSync("/tmp/ra-key-trace.log", `${Date.now()} ${m}\n`, { flag: "a" }); } catch {} };
  const config = applyEnvOverrides(applyProjectOverride(loadRaConfig(ANUBIS_HOME), opts.cwd));
  setPriceOverrides(priceOverridesFromConfig(config));
  const remote = opts.remoteUrl ? new RemoteClient({ url: opts.remoteUrl }) : null;
  const remoteOk = remote ? await remote.health() : false;
  let session = remoteOk ? await remote.loadSession(opts.cwd) : loadSession(opts.cwd);
  if (opts.sessionId && !remoteOk) {
    const { findSession } = await import("../server/session.ts");
    const found = findSession(opts.sessionId);
    if (found) session = found;
    else console.error(`ra: session '${opts.sessionId}' not found — starting the workspace session instead. Next: ra session list.`);
  }
  // P8 W1-B2/B5: launch flags + persisted session state (model switch,
  // effort, permission mode, edit review) survive restarts.
  // W1-m (loop 0916Z): resolve through the bounded one-read snapshot
  // shared with legacy — junk session/config enums/model must not
  // reach the status line, broker, run opts, or be re-persisted.
  const sessionPrefs = resolveTuiPrefs(opts, session, config);
  let effort: import("../harness/wiring.ts").UserEffort = sessionPrefs.effort;
  let permissionMode: import("../approvals.ts").PermissionMode = sessionPrefs.permissionMode;
  let editReview: "review" | "auto" = sessionPrefs.editReview;
  if (sessionPrefs.model) {
    session.modelOverride = sessionPrefs.model;
    config.model = sessionPrefs.model;
  } else if (session.modelOverride !== undefined) {
    session.modelOverride = undefined;
  }
  const crashedTurn = session.inProgress !== undefined;
  if (crashedTurn) session.inProgress = undefined;
  const persistSessionPrefs = () => {
    session.effort = effort;
    session.permissionMode = permissionMode;
    session.editReview = editReview;
    session.modelOverride = resolveTuiPrefs({ model: config.model }, {}, {}).model;
    if (!remoteOk) saveSession(session);
  };
  persistSessionPrefs();

  // P8 W1-B1/B3: approval + plan + question surfaces (modal-backed).
  let pendingQuestion: { resolve: (answer: string) => void; choices?: string[] } | null = null;
  const approvalSurface = (req: import("../approvals.ts").ApprovalRequest) =>
    new Promise<import("../approvals.ts").ApprovalDecision>((resolve) => {
      modal = { kind: "approval", req, selected: 0, resolve };
      scheduleRender();
    });
  const broker: ApprovalBroker = brokerFromConfig(config, { mode: permissionMode, surface: approvalSurface });
  const planSurface = (plan: import("../plan-mode.ts").PlanArtifact) =>
    new Promise<import("../plan-mode.ts").PlanDecision>((resolve) => {
      modal = { kind: "plan", plan, selected: 0, resolve };
      scheduleRender();
    });
  const questionSurface = (question: string, options: string[] = []) =>
    new Promise<string | null>((resolve) => {
      pendingQuestion = { resolve: (a) => resolve(a), choices: options.length ? options : undefined };
      push("info", `? ${question}${options.length ? `\n  ${options.map((c, i) => `[${i + 1}] ${c}`).join("  ")}\n  type a number or your own answer, then enter` : "\n  type your answer, then enter"}`);
      statusText = t("waiting for your answer…");
      scheduleRender();
    });
  setElicitationSurface(async (message) => questionSurface(`MCP server asks: ${message}`));
  const steerPoll = () => drainSteer(session.id);
  let showThinking = true;
  let verboseTools = true;
  const messageQueue: string[] = [];
  const subagentTree = new SubagentTree();
  setActiveSubagentTracker(subagentTree);
  const plugins = new PluginHost();
  await plugins.load(config.plugin ?? []);
  onGlobalHook("agent.turn.start", (input) => {
    void plugins.emit("agent.turn.start", input, {});
    currentLane = typeof input.lane === "string" ? input.lane : undefined;
  });
  onGlobalHook("agent.turn.end", (input) => { void plugins.emit("agent.turn.end", input, {}); });

  const stdin = process.stdin;
  const stdout = process.stdout;
  let prefs: TuiPrefs = loadPrefs();
  const glyphs = getTuiGlyphs(useAsciiGlyphs(process.env));
  let onboarded = !shouldOnboard(prefs);
  const display = resolveTuiDisplay(config, prefs); // W1-m loop 0946Z one-read snapshot
  let savedTheme = display.savedTheme;
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(ALT_ENTER + CURSOR_HIDE + PASTE_ENTER + (display.mouse ? MOUSE_ENTER : "") + OSC_TITLE(`${APP_NAME} — ${opts.cwd}`));

  // Detect the terminal background (OSC 11) so a light terminal gets a light
  // theme by default. Best effort with a short timeout.
  if (!savedTheme) {
    stdout.write(OSC_QUERY_BG);
    savedTheme = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => { stdin.removeListener("data", onBg); resolve(null); }, 500);
      const onBg = (chunk: string) => {
        const hexColor = parseOscColorReply(chunk);
        if (hexColor) {
          clearTimeout(timer);
          stdin.removeListener("data", onBg);
          resolve(luminance(hexColor) > 0.55 ? "papyrus" : "stone"); // P10.5 plain default
        }
      };
      stdin.on("data", onBg);
    });
  }

  const themeId = { current: savedTheme ?? display.configTheme ?? "stone" }; // P10.5 plain default; saved/config theme preserved
  let palette: ColorPalette = readablePalette(getPalette(themeId.current));
  let previewing = false;
  const scrollSpeed = display.scrollSpeed;
  const mdStyle = { accent: (s: string) => sty.accent(s), muted: (s: string) => sty.muted(s), strong: (s: string) => sty.strong(s), error: (s: string) => sty.err(s) };

  const sty = {
    accent: (s: string) => `${hexFg(palette.accent)}${s}\x1b[0m`,
    strong: (s: string) => `\x1b[1m${hexFg(palette.foreground)}${s}\x1b[0m`,
    muted: (s: string) => `${hexFg(palette.muted)}${s}\x1b[0m`,
    ok: (s: string) => `${hexFg(palette.success)}${s}\x1b[0m`,
    warn: (s: string) => `${hexFg(palette.warning)}${s}\x1b[0m`,
    bar: (s: string) => `${hexBg(palette.accent)}${hexFg(palette.background)}${s}\x1b[0m`,
    chip: (s: string) => `${hexFg(palette.muted)}${s}\x1b[0m`,
    user: (s: string) => `\x1b[1m${hexFg(palette.accent)}${s}\x1b[0m`,
    err: (s: string) => `${hexFg(palette.error)}${s}\x1b[0m`,
  };

  // ---------- hook panel (P5.4): live firings in the status area ----------
  const hookFirings: HookFiring[] = [];
  setHookFiringListener((f) => {
    hookFirings.push(f);
    if (hookFirings.length > 50) hookFirings.splice(0, hookFirings.length - 50);
    scheduleRender();
  });

  // ---------- lane / setup state (S3, §4.2) ----------
  /** Lane summary like "small@local → big@cloud"; null when no small lane. */
  const laneOf = (): { lane?: string; setupNeeded: boolean } => {
    const small = config.small_model;
    if (!small) return { setupNeeded: true };
    const smallTag = small.startsWith("ollama-cloud") ? "cloud" : /^(ollama|lmstudio|llamacpp)\//.test(small) ? "local" : "lan";
    const big = config.model;
    const bigTag = big?.startsWith("ollama-cloud") ? "cloud" : big ? "lan" : "—";
    return { lane: `small@${smallTag} → big@${bigTag}`, setupNeeded: false };
  };
  /** Session cost from the usage ledger (read-only). */
  const sessionCostUsd = (): number | undefined => {
    try {
      const report = buildReport(loadUsage());
      if (!report.length) return undefined;
      return report.reduce((s, r) => s + r.cost, 0);
    } catch { return undefined; }
  };
  /** Context pressure % from the last agent run's ledger (read-only). */
  let lastContextPct: number | undefined;
  const noteContextStats = (ctxStats: { windowTokens: number; usedTokens: number } | undefined) => {
    lastContextPct = ctxStats && ctxStats.windowTokens > 0 ? Math.min(100, Math.round((ctxStats.usedTokens / ctxStats.windowTokens) * 100)) : undefined;
  };
  /** Live context pressure while a run is active (context ledger, read-only — no new tracking). */
  const liveContextPct = (): number | undefined => contextPctFromLive(getLiveContextState());

  // ---------- state ----------
  const segments: Segment[] = [];
  const editor = { text: "", cursor: 0 };
  const history = promptHistory();
  let scrollOffset = 0;
  let busy = false;
  let statusText = "";
  let pendingMixture: string | null = null;
  let spinnerFrame = 0;
  let streaming: Segment | null = null;
  let streamedThisTurn = "";
  let paletteOpen = false;
  let paletteViaSlash = false;
  let paletteRows: PaletteRow[] = [];
  let paletteSelected = 0;
  let paletteScroll = 0;
  let projectFiles: string[] = [];
  let modelCatalog: string[] = [];
  let rowHitbox = new Map<number, number>();
  // Skills-browser back-state: `selected` indexes the filtered
  // matches, `filter` is the applied find ("" = all skills).
  type SkillsBack = { skills: SkillSummary[]; selected: number; unavailable?: string; filter?: string };
  let modal:
    | null
    | { kind: "menu"; x: number; y: number; title: string; entries: MenuEntry[]; selected: number }
    | { kind: "shortcuts" }
    | { kind: "setup"; phase: SetupPhase; selected: number; scanLines: string[]; found: import("../../../anubis/src/setup.ts").SetupFound[]; small?: string; big?: string; rescan?: boolean }
    | { kind: "onboard"; step: 0 | 1 | 2; selected: number }
    | { kind: "approval"; req: import("../approvals.ts").ApprovalRequest; selected: number; resolve: (d: import("../approvals.ts").ApprovalDecision) => void }
    | { kind: "plan"; plan: import("../plan-mode.ts").PlanArtifact; selected: number; resolve: (d: import("../plan-mode.ts").PlanDecision) => void }
    | { kind: "skills"; skills: SkillSummary[]; selected: number; unavailable?: string; filter?: string; filtering?: boolean }
    | { kind: "skillview"; skill: SkillView; scroll: number; maxScroll: number; back?: SkillsBack }
    | { kind: "skillnew"; form: SkillNewForm; back?: SkillsBack }
    | { kind: "skillnewpreview"; preview: SkillNewPreviewView; resolve: (yes: boolean) => void }
    | { kind: "skillremovepreview"; preview: SkillRemovePreviewView; resolve: (yes: boolean) => void }
    | { kind: "skillimport"; form: SkillImportForm; back?: SkillsBack }
    | { kind: "skillpaste"; form: SkillPasteForm; back?: SkillsBack }
    | { kind: "skillimportpreview"; preview: SkillImportPreviewView; resolve: (yes: boolean) => void }
    | { kind: "promptup"; result: PromptUpResult; draft: string; scroll: number; maxScroll: number } = null;
  let menuHitbox = new Map<number, number>();
  let onboardHit = { theme: new Map<number, string>(), action: new Map<number, string>() };
  let setupHit = new Map<number, string>();
  let skillsHit = new Map<number, number>();
  let promptUpHit = new Map<number, string>();
  let cachedSkills: SkillSummary[] = [];
  let prePaletteDraft = "";
  let tipIndex = 0;
  // ---------- explorer (Ctrl+E / /files) ----------
  let explorerOpen = false;
  let explorerRoot: TreeNode | null = null;
  let explorerExpanded = new Set<string>();
  let explorerSelected = "";
  let explorerRight: RightPane = { kind: "file", path: "", content: "" };
  let explorerTabHit: Array<{ from: number; to: number; tab: RightPane["kind"] }> = [];
  let explorerLeftHit = new Map<number, string>();
  let explorerRightHit = new Map<number, number>();
  let explorerLeftW = 38;
  let currentLane: string | undefined; // from agent.turn.start payloads (assistant lane agent)
  const currentAscii = () => useAsciiGlyphs(process.env);
  const explorerAgents = () => visibleCatalog(opts.cwd);
  const openExplorer = () => {
    modal = null;
    paletteOpen = false;
    explorerOpen = true;
    if (!explorerRoot) explorerRoot = buildTree(opts.cwd);
    explorerRight = { kind: "file", path: explorerSelected, content: explorerSelected ? readFilePreview(explorerSelected) : "" };
    scheduleRender();
  };
  const closeExplorer = () => { explorerOpen = false; scheduleRender(); };
  /** Move the tree selection by row delta (keyboard + wheel share this). */
  const moveExplorerSelection = (dir: -1 | 1) => {
    if (!explorerRoot) return;
    const rows = flattenTree(explorerRoot, explorerExpanded);
    if (!rows.length) return;
    const idx = rows.findIndex((r) => r.path === explorerSelected);
    const next = rows[Math.max(0, Math.min(rows.length - 1, idx + dir))] ?? rows[0]!;
    explorerSelected = next.path;
    explorerRight = next.dir
      ? { kind: "file", path: next.path, content: "" }
      : { kind: "file", path: next.path, content: readFilePreview(next.path) };
  };
  const readFilePreview = (path: string): string => readExplorerPreview(opts.cwd, path);
  /** Left-pane click: expand a dir or preview a file in the right pane. */
  const clickTreeNode = (path: string) => {
    if (!explorerRoot) return;
    const node = flattenNode(explorerRoot, path);
    if (!node) return;
    if (node.dir) { explorerExpanded = toggleDir(explorerExpanded, path); }
    else {
      explorerSelected = path;
      explorerRight = { kind: "file", path, content: readFilePreview(path) };
    }
    scheduleRender();
  };
  const flattenNode = (root: TreeNode, path: string): TreeNode | null => {
    const walk = (nodes: TreeNode[]): TreeNode | null => {
      for (const n of nodes) {
        if (n.path === path) return n;
        if (n.children) { const hit = walk(n.children); if (hit) return hit; }
      }
      return null;
    };
    return walk(root.children ?? []);
  };
  /** Tab bar + right-pane switching. */
  const switchExplorerTab = (tab: RightPane["kind"]) => {
    if (tab === "file") explorerRight = { kind: "file", path: explorerSelected, content: explorerSelected ? readFilePreview(explorerSelected) : "" };
    else if (tab === "agent") explorerRight = { kind: "agent" };
    else if (tab === "sessions") explorerRight = { kind: "sessions", list: sessionExplorerRows(listSessionSummaries(), opts.cwd) };
    else if (tab === "web" && explorerRight.kind !== "web") explorerRight = { kind: "web", results: [], query: "" };
    scheduleRender();
  };
  const cycleExplorerTab = () => {
    const kinds = ["file", "agent", "sessions", "web"] as const;
    const idx = kinds.indexOf(explorerRight.kind as (typeof kinds)[number]);
    switchExplorerTab(kinds[(idx + 1) % kinds.length]!);
  };
  /** Right-pane row click by entry index (agent cards, sessions, web results). */
  const clickExplorerEntry = (entry: number) => {
    if (explorerRight.kind === "agent") {
      const a = explorerAgents()[entry];
      if (a) explorerRight = { kind: "agent", card: { role: a.role, category: a.category, description: a.description, scope: a.scope } };
    } else if (explorerRight.kind === "sessions") {
      const s = listSessionSummaries().slice(0, 20)[entry];
      if (s) {
        try {
          switchSession(s.id);
          push("info", t("session pointer → {0}. Restart ra to open it.", s.id));
        } catch (e) { push("activity", t("session switch failed: {0}", String(e))); }
      }
    } else if (explorerRight.kind === "web") {
      const r = explorerRight.results[entry];
      if (r?.url) {
        explorerRight = { ...explorerRight, fetching: true, fetched: undefined };
        scheduleRender();
        void (async () => {
          const { toolWebFetch } = await import("../tools/index.ts");
          const text = await toolWebFetch(r.url, 15000);
          explorerRight = { ...explorerRight, fetching: false, fetched: text.slice(0, 40_000) };
          scheduleRender();
        })();
      }
    }
    scheduleRender();
  };
  /** /web <query> while the explorer is open → run the existing WEBSEARCH tool. */
  const runExplorerWebSearch = async (query: string) => {
    explorerOpen = true;
    explorerRight = { kind: "web", results: [], query, fetching: true };
    scheduleRender();
    try {
      const { toolWebSearch } = await import("../tools/index.ts");
      const { isAirgapped } = await import("../airgap.ts");
      const raw = await toolWebSearch(query, process.env, isAirgapped(config));
      explorerRight = { kind: "web", results: parseWebResults(raw), query, fetched: raw.startsWith("Error:") || raw.startsWith("(") ? raw : undefined };
    } catch (e) {
      explorerRight = { kind: "web", results: [], query, fetched: t("search failed: {0}", String(e)) };
    }
    explorerRight.fetching = false;
    scheduleRender();
  };

  const ctx = {
    cwd: opts.cwd,
    get history() { return session.messages.slice(0, -1).slice(-8).map((m) => ({ role: m.role, content: m.content.slice(-3000) })); },
  };

  // ---------- output ----------
  const push = (kind: Segment["kind"], text: string) => { segments.push({ kind, text }); scrollOffset = 0; };
  // Single prefs write path: merge-on-save (never wipes onboarded), keeps
  // the in-memory copy current, names a save failure once per session.
  let prefsSaveWarned = false;
  const persistPrefs = (patch: Partial<TuiPrefs>) => {
    const r = savePrefs(patch);
    prefs = r.prefs;
    if (!r.ok && !prefsSaveWarned) {
      prefsSaveWarned = true;
      push("activity", t("could not save TUI prefs to {0}: {1} — theme/onboarding will not persist until that path is writable (not re-asking this session)", r.path, r.error));
    }
    return r;
  };
  // Turn telemetry (ra.76): time-to-first-token and throughput per streamed turn.
  let turnStartTs = 0;
  let firstTokenTs = 0;
  let lastTokenTs = 0;
  let turnStreamChars = 0;
  const beginTurnTelemetry = () => { turnStartTs = Date.now(); firstTokenTs = 0; lastTokenTs = 0; turnStreamChars = 0; };
  // P4.6: post the interactive turn to the Board tree (best-effort,
  // deadline-bounded poster; no daemon = silent, prompt never sent).
  let tuiTurnSeq = 0;
  const emitTuiTurn = (
    status: "running" | "done" | "error",
    seq: number,
    opts?: { agentRole?: string; commandKind?: "slash" | "shell"; commandName?: string },
  ) => {
    const port = Number(process.env.RA_DAEMON_PORT ?? 8080);
    void postTreeEvent(port, tuiTurnTreeEvent({ sessionId: session.id, model: config.model, seq, status, ...opts }));
  };
  // Slash name for the tree label: known-palette names only
  // (PROVISIONAL privacy — unknown/custom command names and all
  // arguments stay off the Board; builder re-validates the shape).
  const knownSlashName = (input: string): string | undefined => knownSlashCommandName(input, PALETTE_COMMANDS);
  /** OSC 9 + BEL desktop notification (iTerm2/WezTerm/kitty), pref-gated. */
  const notify = (title: string) => {
    if (!display.notify || process.env.RA_NO_NOTIFY) return;
    try { stdout.write(`\x1b]9;${title}\x07`); } catch { /* non-tty */ }
  };
  const turnTelemetryLine = (): string | null => {
    if (!firstTokenTs || !lastTokenTs || lastTokenTs === firstTokenTs) return null;
    const ttft = ((firstTokenTs - turnStartTs) / 1000).toFixed(1);
    const span = (lastTokenTs - firstTokenTs) / 1000;
    const tps = Math.round((turnStreamChars / 4) / span);
    return `⚡ ttft ${ttft}s · ~${tps} tok/s`;
  };
  const tip = () => {
    if (!onboarded || session.simpleMode) push("info", t("TIP: {0}", TIPS[tipIndex++ % TIPS.length]));
  };
  const reply = (text: string, toolCalls?: CollectedToolCall[]) => {
    const opts = { model: config.model, ...(toolCalls?.length ? { toolCalls } : {}) };
    if (remoteOk) void remote!.appendMessage(session, "assistant", text, opts);
    else appendMessage(session, "assistant", text, opts);
    const norm = (s: string) => s.replace(/\s+/g, " ");
    const streamed = streamedThisTurn;
    streamedThisTurn = "";
    streaming = null;
    if (streamed.length > 40 && norm(text).includes(norm(streamed).slice(0, 200))) {
      push("info", t("↳ streamed above"));
    } else {
      push("assistant", text);
    }
    // Inline-image artifacts: any image path the reply references renders as
    // a placeholder box (dimensions + `open` hint) instead of raw bytes noise.
    for (const m of text.matchAll(/(?:^|\s)([\w./~-]+\.(?:png|jpe?g|gif|webp|bmp|svg))\b/gi)) {
      const p = m[1]!;
      const abs = p.startsWith("/") ? p : join(opts.cwd, p);
      let sizeBytes: number | undefined;
      try { sizeBytes = statSync(abs).size; } catch { /* not on disk — placeholder without size */ }
      push("info", renderImageBlock(p, { sizeBytes, support: detectImageSupport() }));
    }
    const report = buildReport(loadUsage());
    if (report.length) {
      const total = report.reduce((s, r) => s + r.cost, 0);
      const tokens = report.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0);
      const top = report.slice(0, 3).map((r) => `  ${r.model}: ${r.inputTokens + r.outputTokens} tok · ${formatCost(r.model, r.cost)}`).join("\n");
      const tele = turnTelemetryLine();
      push("info", t("context ──{0}\n{1}\n  TOTAL: {2} tok · ${3}", tele ? ` ${tele} ·` : "", top, tokens, total.toFixed(4)));
    } else {
      const tele = turnTelemetryLine();
      if (tele) push("info", tele);
    }
    if (subagentTree.hasTree) push("info", subagentTree.render());
    tip();
    statusText = "";
    notify(t("{0}: task done", BRAND.proseName));
    scheduleRender();
  };

  // ---------- palette sources ----------
  const commandEntries = (): PaletteEntry[] => {
    const builtIn: PaletteEntry[] = PALETTE_COMMANDS.map((c) => ({
      label: c,
      category: "command",
      detail: c === "/palette" ? t("open this palette") : c === "/quick" ? t("plan + implement a task") : c === "/moa" ? t("multiple agents, one synthesis") : undefined,
      action: { type: "command", command: c },
    }));
    let custom: PaletteEntry[] = [];
    try {
      custom = loadCustomCommands(customCommandDirs(opts.cwd)).map((cc) => ({
        label: `/${cc.name}`,
        category: "custom" as const,
        detail: (cc as { description?: string }).description ?? t("custom command · agent: {0}", roleDisplayName((cc as { agent?: string }).agent ?? "anubis")),
        action: { type: "command" as const, command: `/${cc.name}` },
      }));
    } catch { /* no custom dirs */ }
    return [...builtIn, ...custom];
  };
  const agentEntries = (): PaletteEntry[] => visibleCatalog(opts.cwd).map((e) => ({
    label: `agent:${roleDisplayName(e.role).replace(/ /g, "-")}`,
    category: "agent" as const,
    detail: `${e.category} · ${e.description || t("delegate a task")}`,
    action: { type: "insert" as const, text: `agent:${roleDisplayName(e.role).replace(/ /g, "-")} ` },
  }));
  const themeEntries = (): PaletteEntry[] => [
    ...listPalettes().map((p) => ({
      label: `theme:${p.name.toLowerCase()}`,
      category: "theme" as const,
      // W1-m residual: mark themes whose authored muted is recolored
      // at paint time for readability (builtins included, e.g.
      // Pharaonic) — adaptation named where the theme is picked.
      detail: t("{0} · accent {1}", p.name, p.accent) + (mutedAdaptation(p)?.adapted ? t(" · muted adapted for readability") : ""),
      action: { type: "theme" as const, theme: p.name.toLowerCase() },
    })),
    // W1-m residual: refused ~/.ra/themes files name themselves here,
    // where the user looks for their theme — not only in ra doctor.
    ...themeProblemEntries(loadUserThemes().problems),
  ];
  /** §4.4: the setup: group leads the palette when no model lane exists. */
  const setupEntries = (): PaletteEntry[] => [
    { label: "setup: run model setup", category: "command", detail: t("find local AI servers and pick small/big"), action: { type: "setup" as const, mode: "run" } },
    { label: "setup: rescan local servers", category: "command", detail: t("forget the saved choice and scan again"), action: { type: "setup" as const, mode: "rescan" } },
    { label: "setup: change small model", category: "command", detail: t("pick a different detector model"), action: { type: "setup" as const, mode: "rescan" } },
    { label: "setup: change big model", category: "command", detail: t("pick a different fixer model"), action: { type: "setup" as const, mode: "rescan" } },
  ];
  const modelEntries = (): PaletteEntry[] => {
    const models = [...new Set([config.model, config.small_model, ...modelCatalog].filter(Boolean))] as string[];
    return models.flatMap((m) => [
      { label: `model:${m}`, category: "model" as const, detail: t("use as implementation model"), action: { type: "model" as const, slot: "big" as const, model: m } },
      { label: `model-small:${m}`, category: "model" as const, detail: t("use as planning model"), action: { type: "model" as const, slot: "small" as const, model: m } },
    ]);
  };
  const sessionEntries = (): PaletteEntry[] => {
    try { return sessionPaletteEntries(listSessionSummaries()); }
    catch { return []; }
  };
  const allEntries = (): PaletteEntry[] => [
    ...(laneOf().setupNeeded ? setupEntries() : []),
    ...commandEntries(),
    ...agentEntries(),
    ...themeEntries(),
    ...modelEntries(),
    ...sessionEntries(),
    { label: "/files", category: "command", detail: t("explorer — walk the workspace with the mouse"), action: { type: "command", command: "/files" } },
    { label: "/web <query>", category: "command", detail: t("web search in the explorer (Brave/Tavily key)"), action: { type: "insert", text: "/web " } },
    ...projectFiles.map((f) => ({ label: f, category: "file" as const, detail: t("insert @file reference"), action: { type: "insert" as const, text: `@${f} ` } })),
    { label: "/lang [code]", category: "command", detail: t("show or switch the UI/agent language"), action: { type: "command", command: "/lang" } },
    ...nativeCommandEntries(),
    ...skillPaletteEntries(cachedSkills.map((sk) => ({ name: sk.name, detail: skillDetail(sk) }))),
    { label: "/exit", category: "command", detail: t("quit {0}", BRAND.proseName), action: { type: "exit" as const } },
  ];
  const refreshPalette = () => {
    paletteRows = searchPalette(editor.text, allEntries(), 40);
    paletteSelected = Math.min(paletteSelected, Math.max(0, paletteRows.length - 1));
    paletteScroll = Math.min(paletteScroll, paletteSelected);
  };
  const setTheme = (id: string, persist: boolean) => {
    palette = readablePalette(getPalette(id));
    themeId.current = id;
    if (persist) persistPrefs({ theme: id });
  };
  // Warm the palette skill rows (dynamic-import contract, named fallback).
  void loadSkillsForTui(opts.cwd).then((r) => { if (r.ok) cachedSkills = r.skills; }).catch(() => {});

  void collectProjectFiles(opts.cwd).then((f) => { projectFiles = f; if (paletteOpen) { refreshPalette(); scheduleRender(); } }).catch(() => {});
  void (async () => {
    // P8 W1-B5: the picker is catalog-backed — harness profile ids
    // (119 tuned models) plus any live Ollama catalog.
    try {
      const { listHarnessProfiles } = await import("../harness/matrix.ts");
      modelCatalog = listHarnessProfiles().map((p) => p.id);
    } catch { /* matrix unavailable */ }
    try {
      const { fetchOllamaTagNames } = await import("../ollama-tags.ts");
      const names = await fetchOllamaTagNames(process.env.OLLAMA_API_KEY);
      if (names.length === 0) return;
      modelCatalog = [...new Set([...modelCatalog, ...names])];
      if (paletteOpen) { refreshPalette(); scheduleRender(); }
    } catch { /* offline */ }
  })();

  // ---------- screen ----------
  let screenWidth = process.stdout.columns ?? 100;
  let screenHeight = process.stdout.rows ?? 30;
  const fit = (width: number, s: string) => { const v = visibleWidth(s); return v > width ? truncateVisible(s, width) : s + " ".repeat(width - v); };

  const gitBranch = (): string => {
    try {
      return execSync("git symbolic-ref --short HEAD 2>/dev/null || git rev-parse --short HEAD", { cwd: opts.cwd, timeout: 1500, maxBuffer: 64 * 1024, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch { return ""; }
  };
  let branchCache = "";
  let branchAt = 0;
  const branch = (): string => {
    if (Date.now() - branchAt > 10_000) { branchCache = gitBranch(); branchAt = Date.now(); }
    return branchCache;
  };
  const renderViewportLines = (width: number): string[] => {
    const lines: string[] = [];
    for (const seg of segments) {
      if (seg.kind === "user") {
        lines.push("");
        lines.push(sty.user(`  ${glyphs.user} you`));
        for (const l of renderMarkdown(seg.text, mdStyle, width - 4)) lines.push(`    ${l}`);
      } else if (seg.kind === "assistant") {
        lines.push("");
        lines.push(sty.ok(`  ${glyphs.assistant} ${BRAND.proseName}`));
        const visible = showThinking ? seg.text : seg.text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        for (const l of renderMarkdown(visible, mdStyle, width - 4)) lines.push(`  ${l}`);
      } else if (seg.kind === "info") {
        lines.push("");
        for (const l of seg.text.split("\n")) lines.push(sty.muted(`  ${l}`));
      } else {
        // P8 W1-M10: collapsed tool output keeps the first line + count.
        const segLines = seg.text.split("\n");
        if (!verboseTools && segLines.length > 3) {
          lines.push(sty.warn(`  ${glyphs.warning} ${segLines[0]}`));
          lines.push(sty.muted(`    … +${segLines.length - 1} lines (/verbose to expand)`));
        } else {
          lines.push(sty.warn(`  ${glyphs.warning} ${seg.text}`));
        }
      }
    }
    if (streaming) {
      lines.push("");
      lines.push(sty.ok(`  ${glyphs.assistant} ${BRAND.proseName}`));
      for (const l of renderMarkdown(streaming.text + glyphs.streaming, mdStyle, width - 4)) lines.push(`  ${l}`);
    }
    return lines;
  };

  const render = () => {
    const W = screenWidth, H = screenHeight;
    const out: string[] = [];

    const cwdShort = opts.cwd.replace(/^\/Users\/[^/]+/, "~");
    const { lane, setupNeeded } = laneOf();
    const header = buildHeader({
      width: W,
      app: APP_NAME,
      version: RA_VERSION,
      profile: config.profile ?? "default",
      smallModel: config.small_model,
      bigModel: config.model,
      busy,
      status: statusText || t("busy"),
      lane,
      costUsd: sessionCostUsd(),
      contextPct: busy ? (lastContextPct ?? liveContextPct()) : undefined,
      setupNeeded,
      glyphs,
    });
    out.push(sty.bar(fit(W, header)));
    out.push(sty.muted(fit(W, buildStatusLine({ width: W, cwd: cwdShort, branch: branch(), theme: themeId.current, lane: setupNeeded ? undefined : lane, mode: currentLane ?? (editor.text.trim() ? resolveLane(editor.text).lane : undefined), costUsd: sessionCostUsd(), glyphs, effort, permissionMode, model: config.model, template: display.statusline }))));

    if (paletteOpen) {
      const title = t(" search everything — commands · agents · files · models · sessions · themes ");
      out.push(sty.accent(`╭${"─".repeat(Math.max(0, W - 2))}╮`));
      out.push(sty.accent("│") + fit(W - 2, sty.strong(title)) + sty.accent("│"));
      out.push(sty.accent(`├${"─".repeat(Math.max(0, W - 2))}┤`));
      const rows = groupRows(paletteRows);
      const maxRows = Math.max(3, H - 12);
      const start = Math.max(0, Math.min(paletteScroll, rows.length - maxRows));
      const visible = rows.slice(start, start + maxRows);
      rowHitbox = new Map();
      let idx = -1;
      for (const r of visible) {
        if (r.kind === "header") { out.push(sty.muted(fit(W, ` ${r.label.toUpperCase()}`))); continue; }
        idx++;
        const selected = idx === paletteSelected;
        const marker = selected ? sty.accent("▌") : " ";
        const label = highlightMatches(r.row.entry.label, r.row.indices, `\x1b[1m${hexFg(palette.foreground)}`, "\x1b[0m");
        const detail = r.row.entry.detail ? sty.muted(` — ${truncateVisible(r.row.entry.detail, Math.max(10, W - visibleWidth(r.row.entry.label) - 14))}`) : "";
        out.push(fit(W - 1, ` ${marker}${label}${detail}`));
        rowHitbox.set(out.length, idx);
      }
      if (!paletteRows.length) out.push(sty.muted(fit(W, t("  no matches — keep typing"))));
      out.push(sty.muted(fit(W, t("  ↑↓ select · enter run · tab insert · esc close · mouse clickable ({0})", paletteRows.length))));
      out.push(sty.accent(`╰${"─".repeat(Math.max(0, W - 2))}╯`));
    } else {
      const vLines = renderViewportLines(W);
      const maxVisible = Math.max(4, H - 6 - buildHookStrip(hookFirings, { width: W, ascii: currentAscii() }).length);
      const from = Math.max(0, vLines.length - maxVisible - scrollOffset);
      const visible = vLines.slice(from, from + maxVisible);
      for (let i = 0; i < maxVisible; i++) out.push(fit(W, visible[i] ?? ""));
      scrollOffset = Math.min(scrollOffset, Math.max(0, vLines.length - maxVisible));
    }

    for (const line of buildHookStrip(hookFirings, { width: W, ascii: currentAscii() })) {
      const paint = line.kind === "error" ? sty.err : line.kind === "warn" ? sty.warn : line.kind === "ok" ? sty.ok : sty.accent;
      out.push(paint(fit(W, ` ${line.text}`)));
    }

    const label = buildInputLabel({ app: APP_NAME, busy, status: statusText, spinner: SPINNER[spinnerFrame % SPINNER.length], glyphs });
    const labelShown = !busy && laneOf().setupNeeded ? `${label.trimEnd().slice(0, -1)} · ${glyphs.warning} ${t("no model ")} ` : label;
    const cursorAt = Math.min(editor.cursor, editor.text.length);
    const before = editor.text.slice(0, cursorAt);
    const at = editor.text.slice(cursorAt, cursorAt + 1) || " ";
    const after = editor.text.slice(cursorAt + 1);
    const inputLine = `${sty.accent(before)}${hexBg(palette.accent)}${hexFg(palette.background)}${at}\x1b[0m${sty.accent(after)}`;
    out.push(sty.accent(`╭${labelShown}${"─".repeat(Math.max(0, W - visibleWidth(labelShown) - 2))}╮`));
    out.push(sty.accent("│") + fit(W - 2, inputLine) + sty.accent("│"));
    out.push(sty.accent(`╰${"─".repeat(Math.max(0, W - 2))}╯`));

    const chips = footerHints(busy);
    let chipLine = " ";
    for (const [k, v] of chips) chipLine += sty.bar(` ${k} `) + sty.chip(` ${v} `);
    const right = workspaceLabel({ cwd: cwdShort, branch: branch(), theme: themeId.current, glyphs });
    out.push(fit(Math.max(0, W - visibleWidth(right) - 1), chipLine) + sty.muted(right));

    // modals paint over the base frame
    if (explorerOpen && !modal) {
      const frame = renderExplorer({
        screenW: W,
        screenH: H,
        root: explorerRoot ?? { name: ".", path: "", dir: true, children: [] },
        expanded: explorerExpanded,
        selectedPath: explorerSelected,
        right: explorerRight,
        agents: explorerAgents(),
        ascii: currentAscii(),
        style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar },
      });
      explorerLeftHit = frame.leftHit;
      explorerRightHit = frame.rightHit;
      explorerTabHit = frame.tabHits;
      explorerLeftW = frame.leftW;
      out.length = 0;
      out.push(...frame.lines);
    }
    if (modal?.kind === "menu") {
      const frame = renderMenuOverlay({
        base: out.slice(0, H - 1),
        screenW: W, screenH: H,
        x: modal.x, y: modal.y,
        title: modal.title,
        entries: modal.entries,
        selected: modal.selected,
        style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar },
      });
      menuHitbox = frame.hitbox;
      out.length = 0;
      for (const l of frame.lines) out[l.y] = l.text;
      for (let i = 0; i < H; i++) out[i] ??= "";
    } else if (modal?.kind === "shortcuts") {
      const lines = renderShortcutsOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, themeName: themeId.current });
      out.length = 0;
      out.push(...lines);
    } else if (modal?.kind === "onboard") {
      const frame = renderOnboardingOverlay({
        screenW: W, screenH: H,
        style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar },
        step: modal.step,
        themes: listPalettes().map((p) => ({ id: p.name.toLowerCase(), name: p.name })),
        selectedTheme: modal.selected,
        version: RA_VERSION,
      });
      onboardHit = { theme: frame.themeHit, action: frame.actionHit };
      out.length = 0;
      out.push(...frame.lines);
    } else if (modal?.kind === "approval") {
      const { renderApprovalPrompt } = approvalRender;
      const lines = renderApprovalPrompt(modal.req, Math.min(W - 4, 100));
      out.length = 0;
      out.push(sty.accent(fit(W, ` ${t("APPROVAL REQUIRED — {0} paused before running this", BRAND.proseName)}`)));
      out.push("");
      for (const l of lines) out.push(l.startsWith("+") ? sty.ok(fit(W, l)) : l.startsWith("-") ? sty.err(fit(W, l)) : fit(W, l));
      out.push("");
      const choices = ["[y] allow once", "[s] allow for this session", "[a] always allow", "[n] deny"];
      out.push(choices.map((c, i) => (i === modal.selected ? sty.bar(` ${c} `) : sty.muted(` ${c} `))).join("  "));
      out.push(sty.muted(fit(W, t("  y/s/a/n choose directly · ←→ + enter · esc denies"))));
    } else if (modal?.kind === "plan") {
      const { renderPlan } = planRender;
      const lines = renderPlan(modal.plan, Math.min(W - 4, 100));
      out.length = 0;
      out.push(sty.accent(fit(W, ` ${t("PLAN REVIEW — nothing executes until you approve")}`)));
      out.push("");
      for (const l of lines) out.push(fit(W, l));
      out.push("");
      const choices = ["[enter] approve & execute", "[e] edit plan, then approve", "[n] reject"];
      out.push(choices.map((c, i) => (i === modal.selected ? sty.bar(` ${c} `) : sty.muted(` ${c} `))).join("  "));
      out.push(sty.muted(fit(W, t("  ←→ + enter · esc rejects"))));
    } else if (modal?.kind === "skills") {
      const frame = renderSkillsOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, skills: filterSkills(modal.skills, modal.filter ?? ""), selected: modal.selected, unavailable: modal.unavailable, filter: modal.filter ?? "", filtering: modal.filtering ?? false, total: modal.skills.length });
      skillsHit = frame.hit;
      out.length = 0;
      out.push(...frame.lines);
    } else if (modal?.kind === "skillview") {
      const frame = renderSkillViewOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, skill: modal.skill, scroll: modal.scroll });
      modal.scroll = frame.scroll; modal.maxScroll = frame.maxScroll;
      out.length = 0;
      out.push(...frame.lines);
    } else if (modal?.kind === "skillnew") {
      out.length = 0;
      out.push(...renderSkillNewOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, form: modal.form }));
    } else if (modal?.kind === "skillnewpreview") {
      out.length = 0;
      out.push(...renderSkillNewPreviewOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, preview: modal.preview }));
    } else if (modal?.kind === "skillremovepreview") {
      out.length = 0;
      out.push(...renderSkillRemovePreviewOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, preview: modal.preview }));
    } else if (modal?.kind === "skillimport") {
      out.length = 0;
      out.push(...renderSkillImportOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, form: modal.form }));
    } else if (modal?.kind === "skillpaste") {
      out.length = 0;
      out.push(...renderSkillPasteOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, form: modal.form }));
    } else if (modal?.kind === "skillimportpreview") {
      out.length = 0;
      out.push(...renderSkillImportPreviewOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar }, preview: modal.preview }));
    } else if (modal?.kind === "promptup") {
      const frame = renderPromptUpOverlay({ screenW: W, screenH: H, style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar, add: sty.ok, remove: sty.err }, original: modal.result.original, improved: modal.result.improved, changes: modal.result.changes, source: modal.result.source, scroll: modal.scroll });
      promptUpHit = frame.hit;
      modal.scroll = frame.scroll; modal.maxScroll = frame.maxScroll;
      out.length = 0;
      out.push(...frame.lines);
    } else if (modal?.kind === "setup") {
      const frame = renderSetupOverlay({
        screenW: W, screenH: H,
        style: { accent: sty.accent, strong: sty.strong, muted: sty.muted, bar: sty.bar },
        phase: modal.phase,
        scanLines: modal.scanLines,
        found: modal.found,
        small: modal.small,
        big: modal.big,
        selected: modal.selected,
        version: RA_VERSION,
      });
      setupHit = frame.hit;
      out.length = 0;
      out.push(...frame.lines);
    }

    while (out.length < H) out.push("");
    const frame = SYNC_BEGIN + "\x1b[H" + out.slice(0, H).map((l) => fit(W, l ?? "") + "\x1b[K").join("\n") + SYNC_END;
    process.stdout.write(frame);
  };

  let renderScheduled = false;
  const scheduleRender = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    setTimeout(() => { renderScheduled = false; try { render(); } catch { /* mid-resize */ } }, 24);
  };

  // ---------- history seeding ----------
  if (crashedTurn) push("info", t("previous turn was interrupted (crash or kill) — session restored; /rewind returns to the last checkpoint"));
  if (session.messages.length === 0) {
    push("info", [
      t("Welcome to {0}.", APP_NAME),
      t("  /                search EVERYTHING — commands · agents · files · models · themes"),
      t("  ctrl+e / /files  explorer — walk files · agents · sessions · web with the mouse"),
      t("  /quick <task>    plan + implement"),
      t("  /moa <task>      multiple agents, one synthesis"),
      t("  agent:<name> …   delegate to one agent directly"),
      t("  ?                all shortcuts"),
      t("small: {0} · code: {1}", config.small_model, config.model),
    ].join("\n"));
  } else {
    push("info", formatReattach(session) + t("\n/history to review · /clear to reset"));
  }

  // ---------- palette / modal actions ----------
  const openPalette = (query: string) => {
    if (!editor.text.startsWith("/")) prePaletteDraft = editor.text;
    modal = null;
    paletteOpen = true;
    paletteViaSlash = query.startsWith("/");
    editor.text = query;
    editor.cursor = editor.text.length;
    paletteSelected = 0;
    paletteScroll = 0;
    refreshPalette();
    scheduleRender();
  };
  const closePalette = () => {
    paletteOpen = false;
    if (previewing) { previewing = false; setTheme(themeId.current, false); }
    if (paletteViaSlash && editor.text.startsWith("/")) { editor.text = ""; editor.cursor = 0; }
    paletteViaSlash = false;
    scheduleRender();
  };
  const insertAtCursor = (t: string) => editor.text.slice(0, editor.cursor) + t + editor.text.slice(editor.cursor);

  const quit = () => {
    saveSession(session);
    stdout.write(MOUSE_EXIT + PASTE_EXIT + CURSOR_SHOW + ALT_EXIT);
    stdin.setRawMode(false);
    setActiveSubagentTracker(null);
    setActiveStreamRenderer(null);
    process.exit(0);
  };

  /** Inject a skill via the existing slash-skill mechanism (dispatchCommand
   *  resolves /<name> against the registry and runs it with $ARGUMENTS). */
  const injectSkill = (name: string) => {
    modal = null;
    paletteOpen = false;
    editor.text = `/${name} `;
    editor.cursor = editor.text.length;
    push("info", name === "promptup"
      ? t("/promptup improves your draft in the TUI (before/after) — type the draft and press enter")
      : t("skill /{0} ready — add your task and press enter", name));
    scheduleRender();
  };
  const openSkills = async () => {
    const r = await loadSkillsForTui(opts.cwd);
    if (r.ok) cachedSkills = r.skills;
    modal = { kind: "skills", skills: r.skills, selected: 0, unavailable: r.ok ? undefined : r.unavailable };
    if (!r.ok) push("activity", r.unavailable);
    scheduleRender();
  };
  /** Read this skill: exact instructions, scrollable; runs/counts nothing. */
  const openSkillView = async (name: string, back?: SkillsBack) => {
    const r = await loadSkillForTui(name, opts.cwd);
    if (!r.ok) { push("activity", r.unavailable); scheduleRender(); return; }
    modal = { kind: "skillview", skill: r.skill, scroll: 0, maxScroll: 0, back };
    scheduleRender();
  };
  /** PromptUp: show before/after; the draft only changes on explicit accept. */
  const openPromptUp = async (text: string) => {
    const draft = text.trim() ? text : prePaletteDraft || (!editor.text.startsWith("/") ? editor.text : "");
    const r = await runPromptUpForTui(draft, undefined, opts.cwd);
    if (!r.ok) { push("activity", r.unavailable); scheduleRender(); return; }
    editor.text = draft;
    editor.cursor = editor.text.length;
    modal = { kind: "promptup", result: r.result, draft, scroll: 0, maxScroll: 0 };
    scheduleRender();
  };
  const decidePromptUp = (decision: "accept" | "keep") => {
    if (modal?.kind !== "promptup") return;
    editor.text = applyPromptUpDecision(modal.draft, modal.result, decision);
    editor.cursor = editor.text.length;
    modal = null;
    push("info", decision === "accept" ? t("PromptUp applied — review it, then press enter to send") : t("PromptUp discarded — your original draft is untouched"));
    scheduleRender();
  };

  const runAction = (a: Record<string, unknown>) => {
    const type = a.type as string;
    if (type === "exit") { quit(); return; }
    if (type === "command") { void submit(String(a.command)); return; }
    if (type === "insert") { editor.text = insertAtCursor(String(a.text)); editor.cursor += String(a.text).length; scheduleRender(); return; }
    if (type === "theme") { setTheme(String(a.theme), true); push("info", t("theme → {0} (saved)", String(a.theme))); scheduleRender(); return; }
    if (type === "theme-problem") { push("info", t("theme file {0} was refused: {1} — fix or remove it in ~/.ra/themes, then reopen /theme (ra doctor lists all)", String(a.file), String(a.reason))); scheduleRender(); return; }
    if (type === "setup") { void openSetupWizard(a.mode === "rescan"); return; }
    if (type === "model") {
      if (a.slot === "small") config.small_model = String(a.model); else config.model = String(a.model);
      persistSessionPrefs();
      push("info", t("{0} model → {1} (saved to session; harness re-resolves)", String(a.slot), String(a.model)));
      scheduleRender();
      return;
    }
    if (type === "session") {
      try {
        switchSession(String(a.id));
        push("info", t("session pointer → {0}. Restart ra to open it.", String(a.id)));
      } catch (e) { push("activity", t("session switch failed: {0}", String(e))); }
      scheduleRender();
    }
    if (type === "explorer") { openExplorer(); return; }
    if (type === "skill") { injectSkill(String(a.name)); return; }
    if (type === "skills") { void openSkills(); return; }
    if (type === "skills-new") { openSkillNew(); return; }
    if (type === "skills-import") { openSkillImport(); return; }
    if (type === "skills-paste") { openSkillPaste(); return; }
    if (type === "promptup") { void openPromptUp(""); return; }
  };

  const mainMenuEntries = (): MenuEntry[] => [
    { label: t("Search everything"), detail: t("commands · files · agents · models · themes"), run: { type: "palette" } },
    { label: t("Explorer"), detail: t("files · agents · sessions · web"), run: { type: "explorer" } },
    { label: t("Themes"), detail: (() => { const refused = loadUserThemes().problems.length; return refused ? t("{0} looks, live preview · {1} theme file(s) refused", listPalettes().length, refused) : t("{0} looks, live preview", listPalettes().length); })(), submenu: themeEntries().map((e) => ({ label: e.label, detail: e.detail, run: e.action as unknown as Record<string, unknown> })) },
    { label: t("Models"), submenu: modelEntries().slice(0, 20).map((e) => ({ label: e.label, detail: e.detail, run: e.action as unknown as Record<string, unknown> })) },
    { label: t("Agents"), submenu: agentEntries().map((e) => ({ label: e.label, detail: e.detail, run: e.action as unknown as Record<string, unknown> })) },
    { separator: true, label: "" },
    { label: t("Shortcuts"), detail: "?", run: { type: "shortcuts" } },
    { label: t("Clear screen"), run: { type: "clearscreen" } },
    ...(busy ? [{ label: t("Cancel task"), detail: statusText, run: { type: "cancel" } }] : []),
    { label: t("Quit {0}", BRAND.proseName), run: { type: "exit" } },
  ];

  const activateMenuEntry = (e: MenuEntry) => {
    if (e.submenu) {
      modal = { kind: "menu", x: (screenWidth / 2) | 0, y: 4, title: e.label, entries: e.submenu, selected: 0 };
      scheduleRender();
      return;
    }
    modal = null;
    const run = e.run ?? {};
    if (run.type === "moa-run") {
      const task = pendingMixture;
      pendingMixture = null;
      if (task) void submit(`/moa ${task.replace(/\n+/g, " ")}`);
      scheduleRender();
      return;
    }
    if (run.type === "moa-skip") {
      const task = pendingMixture;
      pendingMixture = null;
      if (task) void runOrchestratedTurn(task);
      scheduleRender();
      return;
    }
    if (run.type === "palette") { openPalette(""); return; }
    if (run.type === "explorer") { openExplorer(); return; }
    if (run.type === "shortcuts") { modal = { kind: "shortcuts" }; scheduleRender(); return; }
    if (run.type === "clearscreen") { segments.length = 0; scheduleRender(); return; }
    if (run.type === "cancel") { if (abortActiveTurn()) statusText = t("cancelling…"); scheduleRender(); return; }
    runAction(run);
  };

  const drainQueue = () => {
    const next = messageQueue.shift();
    if (next) void submit(next);
  };

  /** P8 W1 front-door commands: /mode /effort /model /fork /rewind
   *  /redo /compact /permissions /steer /thinking /verbose /review. */
  const handleFrontDoorCommand = async (input: string): Promise<boolean> => {
    const [cmd, ...rest] = input.split(/\s+/);
    const arg = rest.join(" ").trim();
    switch (cmd) {
      case "/mode": {
        if (!arg) { push("info", t("permission mode: {0} — /mode ask|auto|read-only|plan", permissionMode)); scheduleRender(); return true; }
        if (!["ask", "auto", "read-only", "plan"].includes(arg)) { push("activity", t("unknown mode '{0}' — ask|auto|read-only|plan", arg.slice(0, 64))); scheduleRender(); return true; }
        permissionMode = arg as typeof permissionMode;
        broker.setMode(permissionMode);
        persistSessionPrefs();
        push("info", t("permission mode → {0} (saved to session)", permissionMode));
        scheduleRender();
        return true;
      }
      case "/effort": {
        if (!arg) { push("info", t("reasoning effort: {0} — /effort low|standard|high", effort)); scheduleRender(); return true; }
        if (!["low", "standard", "high"].includes(arg)) { push("activity", t("unknown effort '{0}' — low|standard|high", arg.slice(0, 64))); scheduleRender(); return true; }
        effort = arg as typeof effort;
        persistSessionPrefs();
        push("info", t("reasoning effort → {0} (saved to session; mapped per harness profile)", effort));
        scheduleRender();
        return true;
      }
      case "/review": {
        if (arg !== "on" && arg !== "off") { push("info", t("edit review: {0} — /review on|off", editReview)); scheduleRender(); return true; }
        editReview = arg === "on" ? "review" : "auto";
        persistSessionPrefs();
        push("info", t("edit review → {0}", editReview));
        scheduleRender();
        return true;
      }
      case "/model": {
        if (!arg) { openPalette("model:"); return true; }
        // W1-m (loop 0916Z): a pasted mega-arg must not become the
        // persisted model or echo unbounded; refuse by name.
        if (!resolveTuiPrefs({ model: arg }, {}, {}).model) {
          push("activity", t("model id too long or invalid (max 256 chars, no spaces) — unchanged"));
          scheduleRender(); return true;
        }
        config.model = arg;
        persistSessionPrefs();
        push("info", t("model → {0} (saved to session; harness re-resolves per model)", arg));
        // ROADMAP 798: a typo'd model used to persist silently and fail
        // obscurely next turn. Warn by name when no profile matches
        // (inferred/generic harness) — never refuse: custom-endpoint
        // model ids are legitimate.
        const { unknownModelWarning } = await import("../harness/matrix.ts");
        const warning = unknownModelWarning(arg);
        if (warning) push("activity", warning);
        scheduleRender();
        return true;
      }
      case "/fork": {
        const { forkSession } = await import("../server/session.ts");
        const fork = forkSession(session);
        push("info", t("forked session → {0} (parent {1} untouched). Switch with: ra --session {0}", fork.id, session.id));
        scheduleRender();
        return true;
      }
      case "/rewind": {
        const { rewindSession } = await import("../server/session.ts");
        const marks = session.checkpoints ?? [];
        if (!marks.length) { push("activity", t("no checkpoints yet — {0} marks one before each turn", APP_NAME)); scheduleRender(); return true; }
        const target = arg ? Number(arg) : marks[marks.length - 1]!.messageIndex;
        if (!Number.isInteger(target)) { push("activity", t("usage: /rewind [message-index] — marks: {0}", marks.map((m) => m.messageIndex).join(", "))); scheduleRender(); return true; }
        try {
          const result = await rewindSession(session, target);
          segments.length = 0;
          push("info", t("rewound to message {0}: restored {1} file(s), removed {2} created file(s). /redo undoes the rewind.", target, result.restored.length, result.deleted.length));
        } catch (e) {
          push("activity", e instanceof Error ? e.message : String(e));
        }
        scheduleRender();
        return true;
      }
      case "/redo": {
        const { redoSession } = await import("../server/session.ts");
        const result = await redoSession(session);
        push("info", result ? t("redo applied — back to {0} messages", session.messages.length) : t("nothing to redo"));
        scheduleRender();
        return true;
      }
      case "/compact": {
        if (session.messages.length < 4) { push("info", t("nothing to compact yet ({0} messages)", session.messages.length)); scheduleRender(); return true; }
        busy = true;
        statusText = t("compacting context…");
        scheduleRender();
        try {
          const compaction = await import("../compaction.ts");
          const msgs = session.messages.map((m) => ({ role: m.role as "user" | "assistant" | "system", content: m.text }));
          const plan = compaction.planCompactionV2(msgs, { thresholdChars: 1, verbatimTail: 6 });
          if (!plan) {
            push("info", t("nothing to compact — history already fits the verbatim tail"));
          } else {
            const summary = compaction.renderStructuredSummary({
              intent: msgs.find((m) => m.role === "user")?.content.slice(0, 300) ?? "",
              decisions: [],
              filesTouched: compaction.extractFilesTouched(plan.summarize),
              errorsAndFixes: compaction.extractErrorsAndFixes(plan.summarize).map((e) => `${e.error}${e.fixed ? " (fixed)" : ""}`),
              pending: [],
              verbatimRules: compaction.extractVerbatimRules(plan.summarize),
            });
            const kept = [...plan.head, { role: "assistant" as const, content: `[compacted summary]\n${summary}` }, ...plan.verbatimTail];
            session.messages = kept.map((m) => ({ role: m.role, text: m.content, ts: Date.now() }));
            saveSession(session);
            push("info", t("compacted → {0} messages (structured summary + recent tail; verbatim rules preserved)", session.messages.length));
          }
        } catch (e) {
          push("activity", `compact failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          busy = false;
          statusText = "";
          scheduleRender();
          drainQueue();
        }
        return true;
      }
      case "/permissions": {
        const { formatPermissions } = await import("../permissions-view.ts");
        const { resolveConfigPath } = await import("../../../anubis/src/config.ts");
        push("info", formatPermissions(config, resolveConfigPath(ANUBIS_HOME)));
        scheduleRender();
        return true;
      }
      case "/steer": {
        if (!arg) { push("activity", t("usage: /steer <text> — redirects the running agent at its next turn")); scheduleRender(); return true; }
        sendSteer(session.id, arg);
        push("info", t("steering queued: {0}", arg.slice(0, 80)));
        scheduleRender();
        return true;
      }
      case "/thinking": {
        showThinking = !showThinking;
        push("info", t("thinking blocks: {0}", showThinking ? "shown" : "hidden"));
        scheduleRender();
        return true;
      }
      case "/verbose": {
        verboseTools = !verboseTools;
        push("info", t("tool output: {0}", verboseTools ? "full" : "collapsed"));
        scheduleRender();
        return true;
      }
      default:
        return false;
    }
  };

  // ---------- submit ----------
  const submit = async (raw: string) => {
    const input = raw.trim();
    editor.text = ""; editor.cursor = 0; scrollOffset = 0;
    if (!input) return;
    // P8 W1-M9: an open question owns the next submit.
    if (pendingQuestion) {
      const q = pendingQuestion;
      pendingQuestion = null;
      const n = Number(input);
      const answer = q.choices && Number.isInteger(n) && n >= 1 && n <= q.choices.length ? q.choices[n - 1]! : input;
      push("user", answer);
      statusText = "";
      q.resolve(answer);
      scheduleRender();
      return;
    }
    // P9 native surfaces work even while a turn runs (local, no model call).
    if (input === "/skills") { void openSkills(); return; }
    if (input.startsWith("/skills ")) {
      const parts = input.slice(8).trim().split(/\s+/).filter(Boolean);
      if (parts[0] === "new") { openSkillNew(undefined, parts.slice(1).join(" ")); return; }
      if (parts[0] === "show") {
        if (parts[1]) void openSkillView(parts[1]);
        else { push("activity", t("usage: /skills show <name> — /skills lists them")); scheduleRender(); }
        return;
      }
      if (parts[0] === "remove") {
        if (parts[1] && (!parts[2] || parts[2] === "project" || parts[2] === "user")) void removeSkill(parts[1], parts[2]);
        else { push("activity", t("usage: /skills remove <name> [project|user] — /skills lists them; a preview asks first, nothing is removed yet")); scheduleRender(); }
        return;
      }
      if (parts[0] === "import") {
        if (parts[1] && (!parts[2] || parts[2] === "project" || parts[2] === "user")) {
          // Board tree: importSkill posts running→done/error
          // itself (name only, URL never sent), shared with the
          // modal link form; other /skills forms stay unposted.
          void importSkill(parts[1], parts[2] === "project" ? "project" : "user").catch(() => {});
        }
        else { push("activity", t("usage: /skills import <https-url> [project|user] — a preview asks first, nothing is added yet; i in /skills opens the link form")); scheduleRender(); }
        return;
      }
      if (parts[0] === "paste") {
        if (!parts[1] || parts[1] === "project" || parts[1] === "user") openSkillPaste(undefined, parts[1] === "project" ? "project" : "user");
        else { push("activity", t("usage: /skills paste [project|user] — opens the paste step; a preview asks first, nothing is added yet; p in /skills does the same")); scheduleRender(); }
        return;
      }
      if (parts[0] === "edit") {
        if (parts[1]) void editSkill(parts[1]);
        else { push("activity", t("usage: /skills edit <name> — /skills lists them")); scheduleRender(); }
        return;
      }
      const name = parts[0] ?? "";
      const r = await loadSkillsForTui(opts.cwd);
      if (!r.ok) { push("activity", r.unavailable); scheduleRender(); return; }
      cachedSkills = r.skills;
      if (r.skills.some((sk) => sk.name === name)) injectSkill(name);
      else { push("activity", t("skill '{0}' not found — /skills lists: {1}", name, r.skills.map((sk) => sk.name).join(", ") || "(none)")); scheduleRender(); }
      return;
    }
    if (input === "/promptup") { void openPromptUp(""); return; }
    if (input.startsWith("/promptup ")) { void openPromptUp(input.slice(10).trim()); return; }
    // P8 W1-M9: queue messages while a turn runs (drained after).
    if (busy && !input.startsWith("/steer")) {
      messageQueue.push(input);
      push("info", t("queued ({0} waiting) — runs when the current turn finishes; /steer <text> redirects the running agent now", messageQueue.length));
      scheduleRender();
      return;
    }
    history.add(input);
    if (input === "/exit" || input === "exit" || input === "/quit") { quit(); return; }
    if (input === "/palette") { openPalette(""); return; }
    if (input === "/files" || input === "/explorer") { openExplorer(); return; }
    if (input.startsWith("/web ")) {
      openExplorer();
      // Board tree: network search is work (name only, query never
      // sent); bare /web tab switch below stays unposted.
      const workName = earlyReturnWorkCommandName(input);
      const turnSeq = workName ? ++tuiTurnSeq : 0;
      if (workName) emitTuiTurn("running", turnSeq, { commandKind: "slash", commandName: workName });
      void runExplorerWebSearch(input.slice(5).trim()).then(
        () => { if (workName) emitTuiTurn("done", turnSeq, { commandKind: "slash", commandName: workName }); },
        () => { if (workName) emitTuiTurn("error", turnSeq, { commandKind: "slash", commandName: workName }); },
      );
      return;
    }
    if (input === "/web") { openExplorer(); switchExplorerTab("web"); return; }
    if (input === "/themes" || input === "/theme") { openPalette("theme:"); return; }
    if (input === "/lang" || input.startsWith("/lang ")) {
      const code = input.slice(5).trim().toLowerCase();
      if (!code) {
        push("info", [t("language: {0}", getLocale()), t("supported: {0}", SUPPORTED.map((s) => s.code).join(" · ")), t("usage: /lang <code> — e.g. /lang pt-BR")].join("\n"));
      } else if (SUPPORTED.some((s) => s.code.toLowerCase() === code)) {
        const loc = SUPPORTED.find((s) => s.code.toLowerCase() === code)!.code;
        lockLocale(loc);
        push("info", t("language → {0} (locked — agent replies follow on the next turn)", loc));
      } else {
        push("activity", t("unsupported language: {0} — supported: {1}", code, SUPPORTED.map((s) => s.code).join(" · ")));
      }
      scheduleRender();
      return;
    }
    if (input === "/setup") { void openSetupWizard(input.includes("rescan")); return; }
    if (input === "/shortcuts" || input === "?") { modal = { kind: "shortcuts" }; scheduleRender(); return; }
    if (input === "/editor") { void composeInEditor(); return; }
    // Front-door WORK commands post to the Board tree (name only);
    // instant UI/pref shortcuts stay unposted PROVISIONAL (noise).
    const frontDoorWork = frontDoorWorkCommandName(input);
    if (frontDoorWork) {
      const turnSeq = ++tuiTurnSeq;
      emitTuiTurn("running", turnSeq, { commandKind: "slash", commandName: frontDoorWork });
      try {
        const handled = await handleFrontDoorCommand(input);
        emitTuiTurn(handled ? "done" : "error", turnSeq, { commandKind: "slash", commandName: frontDoorWork });
        if (handled) return;
      } catch (e) {
        emitTuiTurn("error", turnSeq, { commandKind: "slash", commandName: frontDoorWork });
        throw e;
      }
    } else if (await handleFrontDoorCommand(input)) return;
    // P8 W1-M9: !cmd runs a shell command and feeds its output in.
    if (input.startsWith("!") && input.length > 1) {
      const cmd = input.slice(1).trim();
      push("user", input);
      busy = true;
      statusText = t("running !{0}…", cmd.slice(0, 40));
      scheduleRender();
      // Board tree: shell node, command text never sent (PROVISIONAL
      // privacy in tree-event.ts). Non-zero exit / timeout = error.
      const turnSeq = ++tuiTurnSeq;
      emitTuiTurn("running", turnSeq, { commandKind: "shell" });
      let shellOk = false;
      try {
        const { toolBash } = await import("../tools/index.ts");
        const out = await toolBash(ctx, cmd, 30_000);
        const exitM = /\n\[[^\]\n]*\]\nexit (\d+|signal)( \(timeout\))?/.exec(out);
        shellOk = exitM !== null && exitM[1] === "0" && !exitM[2];
        push("activity", out.slice(0, 4000));
        appendMessage(session, "user", `[shell output of: ${cmd}]\n${out.slice(0, 4000)}`);
      } catch (e) {
        push("activity", `Error: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        emitTuiTurn(shellOk ? "done" : "error", turnSeq, { commandKind: "shell" });
        busy = false;
        statusText = "";
        scheduleRender();
        drainQueue();
      }
      return;
    }
    push("user", input);
    render();
    if (remoteOk) void remote!.appendMessage(session, "user", input);
    else appendMessage(session, "user", input);
    busy = true;
    beginTurnTelemetry();
    // P8 W1-B2: rewind checkpoint + crash marker before the turn runs.
    if (!remoteOk) {
      const { markCheckpoint } = await import("../server/session.ts");
      const { listCheckpoints } = await import("../server/checkpoint.ts");
      const knownFiles = [...new Set(listCheckpoints(opts.cwd).flatMap((c) => c.files))];
      await markCheckpoint(session, knownFiles, "before turn");
      session.inProgress = { task: input.slice(0, 120), ts: Date.now() };
      saveSession(session);
    }
    const runOpts = {
      modelOverride: config.model,
      effort,
      approvals: broker,
      permissionMode,
      editReview,
      questionSurface,
      steerPoll,
    };
    try {
      const agentM = /^agent:([a-z0-9_-]+)\s*([\s\S]*)$/i.exec(input);
      if (agentM) {
        // Plain functional aliases (agent:planner) resolve to the
        // persisted role key; old god-names keep working; an exact
        // catalog role always wins over the alias map.
        const role = roleKeyFromDisplayName(agentM[1], visibleCatalog(opts.cwd).map((e) => e.role));
        statusText = t("{0} working…", roleDisplayName(role));
        scheduleRender();
        const turnToolCalls: CollectedToolCall[] = [];
        const turnSeq = ++tuiTurnSeq;
        emitTuiTurn("running", turnSeq, { agentRole: role });
        let result;
        try {
          result = await runTaskAgent(role, agentM[2].trim() || t("Introduce yourself as the {0} agent in one short paragraph.", role), config, { cwd: opts.cwd, filesWritten: [] }, loadEnv(ANUBIS_HOME), { ...runOpts, onEvent: (e) => collectToolCallEvent(turnToolCalls, e) });
        } catch (e) {
          emitTuiTurn("error", turnSeq, { agentRole: role });
          throw e;
        }
        emitTuiTurn("done", turnSeq, { agentRole: role });
        streamedThisTurn = "";
        noteContextStats(result.context);
        reply(result.output, turnToolCalls);
      } else if (input.startsWith("/")) {
        // Board tree: slash node, known name only, args never sent.
        // Unknown command = error node; a throw re-raises to the
        // outer reply path after posting error. Instant UI/pref
        // shortcuts above (/palette, /mode, /exit…) stay unposted
        // PROVISIONAL — noise nodes, no work to observe.
        const turnSeq = ++tuiTurnSeq;
        const commandName = knownSlashName(input);
        emitTuiTurn("running", turnSeq, { commandKind: "slash", commandName });
        let handled: boolean;
        try {
          handled = await dispatchCommand(input, { config, session, plugins, ctx, reply, runOpts, planSurface });
        } catch (e) {
          emitTuiTurn("error", turnSeq, { commandKind: "slash", commandName });
          throw e;
        }
        emitTuiTurn(handled ? "done" : "error", turnSeq, { commandKind: "slash", commandName });
        if (handled) saveSession(session);
        else push("activity", t("unknown command {0} — press / to search", input));
      } else {
        // Mixture auto-suggest (ra.76): architect-class prompts offer a
        // cross-model fan-out before running the single-lane orchestrator.
        // Deliberately tests the RAW input — plugin boilerplate (horus appends
        // "security" to every coding prompt) must not pop this menu.
        if (!session.simpleMode) {
          const { shouldSuggestMoa } = await import("../moa/layers.ts");
          const sug = shouldSuggestMoa(input, config);
          if (sug) {
            pendingMixture = input;
            modal = {
              kind: "menu", x: 4, y: 6, title: t("Run as mixture?"),
              entries: [
                { label: t("Fan out across {0} models", sug.plan.models.length), detail: t("{0} — critics {1} · est {2}", sug.plan.models.join(" · "), sug.plan.critics.join(", "), sug.estCostUsd > 0 ? `$${sug.estCostUsd.toFixed(4)}` : t("subscription/free")), run: { type: "moa-run" } },
                { label: t("Just answer normally"), detail: t("single-lane orchestrator"), run: { type: "moa-skip" } },
              ],
              selected: 0,
            };
            scheduleRender();
            return;
          }
        }
        await runOrchestratedTurn(input);
      }
    } catch (e) {
      streamedThisTurn = "";
      streaming = null;
      reply(`Error: ${String(e)}`, toolCallsFromError(e));
    } finally {
      busy = false;
      statusText = "";
      session.inProgress = undefined;
      tip();
      scheduleRender();
      saveSession(session);
      drainQueue();
    }
  };

  /** Run the single-lane orchestrator for a user prompt (also the "skip"
   *  path of the mixture suggestion). Plugin enhancement + @mentions happen
   *  here so every entry point gets the same treatment. */
  const runOrchestratedTurn = async (rawInput: string): Promise<void> => {
    busy = true;
    statusText = t("orchestrating…");
    beginTurnTelemetry();
    scheduleRender();
    const turnSeq = ++tuiTurnSeq;
    emitTuiTurn("running", turnSeq);
    let turnOk = false;
    const turnToolCalls: CollectedToolCall[] = [];
    const runOpts = {
      modelOverride: config.model,
      effort,
      approvals: broker,
      permissionMode,
      editReview,
      questionSurface,
      steerPoll,
      onEvent: (e: Parameters<typeof collectToolCallEvent>[1]) => collectToolCallEvent(turnToolCalls, e),
    };
    try {
      const enhanced = await plugins.appendPrompt(rawInput);
      // W1-M4: @image mentions attach to the provider payload; the text
      // keeps only the placeholder (history never stores base64).
      const expanded = expandMentionsWithImages(enhanced, opts.cwd);
      const withFiles = expanded.text;
      if (expanded.images.length) Object.assign(runOpts, { images: expanded.images });
      // P8 W1-B3: plan mode — thoth proposes, the user approves/edits,
      // only then does execution run (with the approved plan as context).
      if (permissionMode === "plan") {
        statusText = t("planning…");
        scheduleRender();
        const planRun = await runTaskAgent("thoth", `Write a concrete numbered plan for this task. Plan only — do not execute.\n\nTask: ${withFiles}`, config, { cwd: opts.cwd, filesWritten: [] }, loadEnv(ANUBIS_HOME), { ...runOpts, permissionMode: "read-only" });
        const plan = makePlan(withFiles, planRun.output);
        const gate = await gatePlan(plan, { surface: planSurface });
        if (gate.blocked) {
          streamedThisTurn = "";
          reply(gate.blocked);
          return;
        }
        push("info", t("plan approved{0} — executing", gate.plan.edited ? " (edited)" : ""));
        const out = await runOrchestratorTurn(`${withFiles}\n\n[approved plan — execute it]\n${gate.plan.body}`, config, ctx, { ...runOpts, permissionMode: "ask" });
        streamedThisTurn = "";
        reply(out, turnToolCalls);
        turnOk = true;
        return;
      }
      const out = await runOrchestratorTurn(withFiles, config, ctx, runOpts);
      streamedThisTurn = "";
      reply(out, turnToolCalls);
      turnOk = true;
    } catch (e) {
      streamedThisTurn = "";
      streaming = null;
      reply(`Error: ${String(e)}`, turnToolCalls.length ? turnToolCalls : toolCallsFromError(e));
    } finally {
      emitTuiTurn(turnOk ? "done" : "error", turnSeq);
      busy = false;
      statusText = "";
      session.inProgress = undefined;
      tip();
      scheduleRender();
      saveSession(session);
      drainQueue();
    }
  };

  // ---------- streaming ----------
  let streamTimer: ReturnType<typeof setTimeout> | null = null;
  setActiveStreamRenderer((tok) => {
    streamedThisTurn += tok;
    const now = Date.now();
    if (!firstTokenTs) firstTokenTs = now;
    lastTokenTs = now;
    turnStreamChars += tok.length;
    if (!streaming) streaming = { kind: "assistant", text: tok };
    else streaming.text += tok;
    if (!statusText) statusText = t("responding…");
    if (!streamTimer) streamTimer = setTimeout(() => { streamTimer = null; render(); }, 40);
  });
  const spinnerTimer = setInterval(() => {
    if (!busy) return;
    spinnerFrame++;
    spinnerFrame_++;
    render();
  }, 140);

  // ---------- terminal ----------
  stdout.on("resize", () => { screenWidth = stdout.columns ?? screenWidth; screenHeight = stdout.rows ?? screenHeight; render(); });
  const cleanup = () => {
    clearInterval(spinnerTimer);
    stdout.write(MOUSE_EXIT + PASTE_EXIT + CURSOR_SHOW + ALT_EXIT);
    stdin.setRawMode(false);
    setActiveSubagentTracker(null);
    setActiveStreamRenderer(null);
    saveSession(session);
  };
  process.on("exit", cleanup);

  const closeMenu = () => { if (modal?.kind === "menu") modal = null; scheduleRender(); };

  /** Suspend the TUI, run $EDITOR on text, return the edited text. */
  const editInExternalEditor = async (initial: string, suffix = ".md"): Promise<string | null> => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync: wf, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const editorCmd = process.env.VISUAL || process.env.EDITOR || "vi";
    const dir = mkdtempSync(join(tmpdir(), "ra-edit-"));
    const file = join(dir, `compose${suffix}`);
    wf(file, initial, "utf-8");
    stdout.write(MOUSE_EXIT + PASTE_EXIT + CURSOR_SHOW + ALT_EXIT);
    stdin.setRawMode(false);
    stdin.pause();
    try {
      const r = spawnSync(editorCmd, [file], { stdio: "inherit" });
      if (r.status !== 0) return null;
      return readEditorTempFile(file);
    } catch {
      return null;
    } finally {
      rmSync(dir, { recursive: true, force: true });
      stdin.setRawMode(true);
      stdin.resume();
      stdout.write(ALT_ENTER + CURSOR_HIDE + PASTE_ENTER + (display.mouse ? MOUSE_ENTER : ""));
      scheduleRender();
    }
  };
  const composeInEditor = async (): Promise<void> => {
    const edited = await editInExternalEditor(editor.text);
    if (edited !== null) {
      editor.text = edited.replace(/\n$/, "");
      editor.cursor = editor.text.length;
      push("info", t("composed in $EDITOR — press enter to send"));
    } else {
      push("info", t("$EDITOR failed or was cancelled — draft kept"));
    }
    scheduleRender();
  };
  const editPlanInEditor = async (plan: import("../plan-mode.ts").PlanArtifact): Promise<import("../plan-mode.ts").PlanDecision> => {
    const edited = await editInExternalEditor(plan.body);
    if (edited === null || !edited.trim()) return { action: "reject" };
    return { action: "approve-edited", body: edited, steps: parsePlanSteps(edited) };
  };
  /** Edit this skill: $EDITOR round-trip through the Board edit core
   *  (hash-bound save, bundled/compat refusal, new secrets refuse).
   *  Returns to the list/viewer it came from, refreshed. */
  const editSkill = async (
    name: string,
    ret?: { kind: "list"; selected: number; filter?: string } | { kind: "view"; back?: SkillsBack },
  ): Promise<void> => {
    modal = null;
    scheduleRender();
    const r = await editSkillForTui(name, opts.cwd, {
      editor: (doc) => editInExternalEditor(doc),
      busy: () => busy,
    });
    push(r.ok ? "info" : "activity", r.message);
    if (ret?.kind === "list") {
      const list = await loadSkillsForTui(opts.cwd);
      if (list.ok) cachedSkills = list.skills;
      const matches = filterSkills(list.skills, ret.filter ?? "");
      const at = matches.findIndex((sk) => sk.name === name);
      modal = {
        kind: "skills",
        skills: list.skills,
        selected: at >= 0 ? at : Math.min(ret.selected, Math.max(0, matches.length - 1)),
        unavailable: list.ok ? undefined : list.unavailable,
        filter: ret.filter ?? "",
      };
      scheduleRender();
    } else if (ret?.kind === "view") {
      await openSkillView(name, ret.back);
    } else {
      scheduleRender();
    }
  };
  /** Make your own skill: plain-words form → $EDITOR instructions →
   *  Board-core preview → confirm. Lands in the read viewer of the new
   *  skill (back = refreshed list); cancel at any step creates nothing. */
  const openSkillNew = (
    back?: SkillsBack,
    prefillTitle = "",
  ): void => {
    modal = { kind: "skillnew", form: emptySkillNewForm(prefillTitle), back };
    scheduleRender();
  };
  const finishSkillNew = async (
    form: SkillNewForm,
    back?: SkillsBack,
  ): Promise<void> => {
    modal = null;
    scheduleRender();
    const r = await createSkillForTui(
      { title: form.title.trim(), description: form.description.trim(), whenToUse: form.whenToUse.trim() },
      opts.cwd,
      {
        editor: (doc) => editInExternalEditor(doc),
        busy: () => busy,
        decide: (preview) => new Promise<boolean>((resolve) => {
          modal = { kind: "skillnewpreview", preview, resolve };
          scheduleRender();
        }),
      },
    );
    modal = null;
    push(r.ok ? "info" : "activity", r.message);
    if (r.ok && r.created && r.name) {
      const list = await loadSkillsForTui(opts.cwd);
      if (list.ok) cachedSkills = list.skills;
      const at = list.skills.findIndex((sk) => sk.name === r.name);
      await openSkillView(r.name, {
        skills: list.skills,
        selected: at >= 0 ? at : 0,
        unavailable: list.ok ? undefined : list.unavailable,
      });
      return;
    }
    if (back) modal = { kind: "skills", ...back };
    scheduleRender();
  };

  /** Remove this skill: Board-core preview → y-only confirm → core
   *  confirm. Lands on the refreshed list (selection clamped) when
   *  it came from one; cancel/enter removes nothing. */
  const removeSkill = async (
    name: string,
    origin?: string,
    back?: SkillsBack,
  ): Promise<void> => {
    modal = null;
    scheduleRender();
    const r = await removeSkillForTui(name, opts.cwd, {
      busy: () => busy,
      ...(origin === "project" || origin === "user" ? { origin } : {}),
      decide: (preview) => new Promise<boolean>((resolve) => {
        modal = { kind: "skillremovepreview", preview, resolve };
        scheduleRender();
      }),
    });
    modal = null;
    push(r.ok ? "info" : "activity", r.message);
    if (back) {
      const list = await loadSkillsForTui(opts.cwd);
      if (list.ok) cachedSkills = list.skills;
      const matches = filterSkills(list.skills, back.filter ?? "");
      const at = matches.findIndex((sk) => sk.name === name);
      modal = {
        kind: "skills",
        skills: list.skills,
        selected: at >= 0 ? at : Math.min(back.selected, Math.max(0, matches.length - 1)),
        unavailable: list.ok ? undefined : list.unavailable,
        filter: back.filter ?? "",
      };
    }
    scheduleRender();
  };

  /** Add a skill from a link: link form (or /skills import) →
   *  Board-core preview → y-only confirm (collision: y → replace
   *  re-preview → y) → core confirm. Lands in the read viewer of
   *  the added skill; cancel at any step adds nothing. */
  const openSkillImport = (
    back?: SkillsBack,
  ): void => {
    modal = { kind: "skillimport", form: emptySkillImportForm(), back };
    scheduleRender();
  };
  const openSkillPaste = (
    back?: SkillsBack,
    target: "user" | "project" = "user",
  ): void => {
    modal = { kind: "skillpaste", form: emptySkillPasteForm(target), back };
    scheduleRender();
  };
  const importSkillInner = async (
    url: string,
    target: "user" | "project",
    back?: SkillsBack,
  ): Promise<void> => {
    modal = null;
    push("info", t("checking that link — nothing is added until you confirm the preview"));
    scheduleRender();
    const r = await importSkillForTui(url, opts.cwd, {
      busy: () => busy,
      target,
      decide: (preview) => new Promise<boolean>((resolve) => {
        modal = { kind: "skillimportpreview", preview, resolve };
        scheduleRender();
      }),
    });
    modal = null;
    push(r.ok ? "info" : "activity", r.message);
    if (r.ok && r.added && r.name) {
      const list = await loadSkillsForTui(opts.cwd);
      if (list.ok) cachedSkills = list.skills;
      const at = list.skills.findIndex((sk) => sk.name === r.name);
      await openSkillView(r.name, {
        skills: list.skills,
        selected: at >= 0 ? at : 0,
        unavailable: list.ok ? undefined : list.unavailable,
      });
      return;
    }
    if (back) modal = { kind: "skills", ...back };
    scheduleRender();
  };

  /** Board-tree posting for skill import (loop 0416Z): slash
   *  /skills import <url> and the modal link form are the same
   *  network fetch + install work, so both post through this one
   *  wrapper — name only, URL never sent. Terminal status is
   *  completion, not success PROVISIONAL (failure is reported
   *  in-UI and resolves). Paste import stays unposted: local
   *  text, no network, same rule as the /skills paste UI form. */
  const importSkill = async (
    url: string,
    target: "user" | "project",
    back?: SkillsBack,
  ): Promise<void> => {
    const turnSeq = ++tuiTurnSeq;
    emitTuiTurn("running", turnSeq, { commandKind: "slash", commandName: "skills" });
    try {
      await importSkillInner(url, target, back);
      emitTuiTurn("done", turnSeq, { commandKind: "slash", commandName: "skills" });
    } catch (e) {
      emitTuiTurn("error", turnSeq, { commandKind: "slash", commandName: "skills" });
      throw e;
    }
  };

  /** Add a skill by pasting: paste capture (or /skills paste) →
   *  Board-core preview → y-only confirm (collision: y → replace
   *  re-preview → y) → core confirm. Lands in the read viewer of
   *  the added skill; cancel at any step adds nothing. */
  const pasteSkill = async (
    text: string,
    target: "user" | "project",
    back?: SkillsBack,
  ): Promise<void> => {
    modal = null;
    push("info", t("checking that pasted skill — nothing is added until you confirm the preview"));
    scheduleRender();
    const r = await pasteSkillForTui(text, opts.cwd, {
      busy: () => busy,
      target,
      decide: (preview) => new Promise<boolean>((resolve) => {
        modal = { kind: "skillimportpreview", preview, resolve };
        scheduleRender();
      }),
    });
    modal = null;
    push(r.ok ? "info" : "activity", r.message);
    if (r.ok && r.added && r.name) {
      const list = await loadSkillsForTui(opts.cwd);
      if (list.ok) cachedSkills = list.skills;
      const at = list.skills.findIndex((sk) => sk.name === r.name);
      await openSkillView(r.name, {
        skills: list.skills,
        selected: at >= 0 ? at : 0,
        unavailable: list.ok ? undefined : list.unavailable,
      });
      return;
    }
    if (back) modal = { kind: "skills", ...back };
    scheduleRender();
  };

  function handleKey(k: Key): void {
    // P8 W1-B1/B3: approval + plan modals own the keyboard first.
    if (modal?.kind === "approval") {
      const m = modal;
      const decide = (d: import("../approvals.ts").ApprovalDecision) => { modal = null; m.resolve(d); scheduleRender(); };
      if (k.type === "text") {
        const d = parseApprovalKey(k.text.trim().toLowerCase());
        if (d) decide(d);
        return;
      }
      if (k.type === "left" || k.type === "right") {
        m.selected = (m.selected + (k.type === "right" ? 1 : 3)) % 4;
        scheduleRender();
        return;
      }
      if (k.type === "enter") { decide((["allow-once", "allow-session", "allow-always", "deny"] as const)[m.selected]!); return; }
      if (k.type === "escape" || (k.type === "ctrl" && k.name === "c")) { decide("deny"); return; }
      return;
    }
    if (modal?.kind === "plan") {
      const m = modal;
      const decide = (d: import("../plan-mode.ts").PlanDecision) => { modal = null; m.resolve(d); scheduleRender(); };
      if (k.type === "text") {
        const key = k.text.trim().toLowerCase();
        if (key === "e") { void editPlanInEditor(m.plan).then(decide); return; }
        if (key === "n") { decide({ action: "reject" }); return; }
        if (key === "y") { decide({ action: "approve" }); return; }
        return;
      }
      if (k.type === "left" || k.type === "right") { m.selected = (m.selected + (k.type === "right" ? 1 : 2)) % 3; scheduleRender(); return; }
      if (k.type === "enter") {
        if (m.selected === 1) { void editPlanInEditor(m.plan).then(decide); return; }
        decide(m.selected === 2 ? { action: "reject" } : { action: "approve" });
        return;
      }
      if (k.type === "escape" || (k.type === "ctrl" && k.name === "c")) { decide({ action: "reject" }); return; }
      return;
    }
    if (modal?.kind === "promptup") {
      const page = Math.max(1, screenHeight - 8);
      if (k.type === "up") { modal.scroll = Math.max(0, modal.scroll - 1); render(); return; }
      if (k.type === "down") { modal.scroll = Math.min(modal.maxScroll, modal.scroll + 1); render(); return; }
      if (k.type === "pgup") { modal.scroll = Math.max(0, modal.scroll - page); render(); return; }
      if (k.type === "pgdn") { modal.scroll = Math.min(modal.maxScroll, modal.scroll + page); render(); return; }
      const d = promptUpDecision(k as { type: string; text?: string; name?: string });
      if (d) decidePromptUp(d);
      return;
    }
    if (modal?.kind === "skillnew") {
      const r = skillNewFormKey(modal.form, k as { type: string; text?: string; name?: string });
      if (r.action === "cancel") {
        modal = modal.back ? { kind: "skills", ...modal.back } : null;
        push("info", t("cancelled — no skill was created"));
        scheduleRender();
        return;
      }
      if (r.action === "done") { void finishSkillNew(r.form, modal.back); return; }
      modal.form = r.form;
      render();
      return;
    }
    if (modal?.kind === "skillnewpreview") {
      const d = skillNewPreviewDecision(k as { type: string; text?: string; name?: string });
      if (d) { const resolve = modal.resolve; modal = null; resolve(d === "create"); }
      return;
    }
    if (modal?.kind === "skillremovepreview") {
      const d = skillRemovePreviewDecision(k as { type: string; text?: string; name?: string });
      if (d) { const resolve = modal.resolve; modal = null; resolve(d === "remove"); }
      return;
    }
    if (modal?.kind === "skillimport") {
      const r = skillImportFormKey(modal.form, k as { type: string; text?: string; name?: string });
      if (r.action === "cancel") {
        modal = modal.back ? { kind: "skills", ...modal.back } : null;
        push("info", t("cancelled — no skill was added"));
        scheduleRender();
        return;
      }
      if (r.action === "done") { void importSkill(r.form.url, r.form.target, modal.back).catch(() => {}); return; }
      modal.form = r.form;
      render();
      return;
    }
    if (modal?.kind === "skillpaste") {
      const r = skillPasteFormKey(modal.form, k as { type: string; text?: string; name?: string });
      if (r.action === "cancel") {
        modal = modal.back ? { kind: "skills", ...modal.back } : null;
        push("info", t("cancelled — no skill was added"));
        scheduleRender();
        return;
      }
      if (r.action === "done") { void pasteSkill(r.form.text, r.form.target, modal.back); return; }
      modal.form = r.form;
      render();
      return;
    }
    if (modal?.kind === "skillimportpreview") {
      const d = skillImportPreviewDecision(k as { type: string; text?: string; name?: string });
      if (d) { const resolve = modal.resolve; modal = null; resolve(d === "add"); }
      return;
    }
    if (modal?.kind === "skills") {
      // Pure reducer (tui/native.ts): `/`/typing opens the filter
      // line, enter applies it, esc clears before closing, and
      // enter/v/e/d/n/i/p act on the filtered selection.
      const r = skillBrowserKey(
        { filter: modal.filter ?? "", filtering: modal.filtering ?? false, selected: modal.selected },
        modal.skills,
        k as { type: string; text?: string; name?: string },
      );
      modal.filter = r.state.filter;
      modal.filtering = r.state.filtering;
      modal.selected = r.state.selected;
      const back: SkillsBack = { skills: modal.skills, selected: modal.selected, unavailable: modal.unavailable, filter: modal.filter };
      if (r.action === "close") { modal = null; scheduleRender(); }
      else if (r.action === "inject" && r.skill) injectSkill(r.skill.name);
      else if (r.action === "view" && r.skill) void openSkillView(r.skill.name, back);
      else if (r.action === "edit" && r.skill) { const sk = r.skill; void editSkill(sk.name, { kind: "list", selected: modal.selected, filter: modal.filter }); }
      else if (r.action === "remove" && r.skill) void removeSkill(r.skill.name, r.skill.source, back);
      else if (r.action === "new") openSkillNew({ skills: modal.skills, selected: modal.selected, unavailable: modal.unavailable, filter: modal.filter });
      else if (r.action === "import") openSkillImport(back);
      else if (r.action === "paste") openSkillPaste(back);
      else render();
      return;
    }
    if (modal?.kind === "skillview") {
      const page = Math.max(1, screenHeight - 8);
      if (k.type === "up") { modal.scroll = Math.max(0, modal.scroll - 1); render(); return; }
      if (k.type === "down") { modal.scroll = Math.min(modal.maxScroll, modal.scroll + 1); render(); return; }
      if (k.type === "pgup") { modal.scroll = Math.max(0, modal.scroll - page); render(); return; }
      if (k.type === "pgdn") { modal.scroll = Math.min(modal.maxScroll, modal.scroll + page); render(); return; }
      const d = skillViewDecision(k as { type: string; text?: string; name?: string });
      if (d === "edit") void editSkill(modal.skill.name, { kind: "view", back: modal.back });
      else if (d === "remove") void removeSkill(modal.skill.name, modal.skill.source, modal.back);
      else if (d === "inject") injectSkill(modal.skill.name);
      else if (d === "back") {
        modal = modal.back ? { kind: "skills", ...modal.back } : null;
        scheduleRender();
      }
      return;
    }
    // P8 W1-M4: user keybinds (config.keybinds) run before defaults.
    if (k.type === "ctrl") {
      const bound = display.keybinds[`ctrl+${k.name}`];
      if (bound) { void submit(bound.startsWith("/") ? bound : `/${bound}`); return; }
    }
    if (k.type === "ctrl" && k.name === "g") { void composeInEditor(); return; }
    switch (k.type) {
      case "osc":
        return;
      case "f":
        if (k.n === 1) { modal = modal?.kind === "shortcuts" ? null : { kind: "shortcuts" }; scheduleRender(); }
        return;
      case "mouse": {
        const ev = k.event;
        if (ev.kind === "wheel-up" || ev.kind === "wheel-down") {
          const dir = ev.kind === "wheel-up" ? -1 : 1;
          if (modal?.kind === "promptup" || modal?.kind === "skillview") {
            modal.scroll = Math.max(0, Math.min(modal.maxScroll, modal.scroll + dir * 3));
          } else if (modal?.kind === "menu") {
            const n = modal.entries.filter((e) => !e.separator).length;
            modal.selected = Math.max(0, Math.min(n - 1, modal.selected + dir));
          } else if (explorerOpen && !paletteOpen) {
            moveExplorerSelection(dir as -1 | 1);
          } else if (!paletteOpen) {
            scrollOffset = Math.max(0, scrollOffset + dir * scrollSpeed * 3);
          }
          render();
          return;
        }
        if (ev.kind === "press" && ev.button === "right") {
          modal = { kind: "menu", x: ev.x, y: ev.y, title: APP_NAME, entries: mainMenuEntries(), selected: 0 };
          render();
          return;
        }
        if (ev.kind !== "press" || ev.button !== "left") return;
        if (modal?.kind === "menu") {
          const hit = menuHitbox.get(ev.y);
          if (hit === undefined) { closeMenu(); return; }
          const actionable = modal.entries.filter((e) => !e.separator);
          const entry = actionable[hit];
          if (entry) activateMenuEntry(entry);
          return;
        }
        if (modal?.kind === "shortcuts") { modal = null; scheduleRender(); return; }
        if (modal?.kind === "setup") {
          const hit = setupHit.get(ev.y);
          if (hit !== undefined) { resolveSetupHit(hit); return; }
          return;
        }
        if (modal?.kind === "onboard") {
          const themeHit = onboardHit.theme.get(ev.y);
          if (themeHit !== undefined && modal.step === 1) {
            setTheme(themeHit, false);
            onboarded = true;
            persistPrefs({ onboarded: true, theme: themeHit });
            modal = { kind: "onboard", step: 2, selected: 0 };
            scheduleRender();
            return;
          }
          const actionPrefix = onboardHit.action.get(ev.y);
          if (actionPrefix !== undefined && modal.step === 2) {
            finishOnboarding();
            if (actionPrefix) void submit(actionPrefix + `make a tiny colorful index.html that prints hello from ${BRAND.proseName}`);
            return;
          }
          finishOnboarding();
          return;
        }
        if (modal?.kind === "skills") {
          const hit = skillsHit.get(ev.y);
          const sk = hit !== undefined ? filterSkills(modal.skills, modal.filter ?? "")[hit] : undefined;
          if (sk) injectSkill(sk.name); else { modal = null; scheduleRender(); }
          return;
        }
        if (modal?.kind === "skillview") return;
        if (modal?.kind === "promptup") {
          const hit = promptUpHit.get(ev.y);
          if (hit === "accept" || hit === "keep") decidePromptUp(hit);
          return;
        }
        if (explorerOpen) {
          // title row: tabs resolve by click column
          if (ev.y === 0) {
            const hit = explorerTabHit.find((t) => ev.x >= t.from && ev.x < t.to);
            if (hit) { switchExplorerTab(hit.tab); render(); }
            return;
          }
          // x-aware routing: left of the divider = tree, right = pane rows
          if (ev.x <= explorerLeftW) {
            const path = explorerLeftHit.get(ev.y);
            if (path !== undefined) { clickTreeNode(path); render(); }
            return;
          }
          const entry = explorerRightHit.get(ev.y);
          if (entry !== undefined) { clickExplorerEntry(entry); render(); }
          return; // clicks inside the explorer never fall through to the base UI
        }
        if (paletteOpen) {
          const hit = rowHitbox.get(ev.y);
          if (hit !== undefined) { activateRow(hit); return; }
          if (ev.y === 1) { modal = { kind: "menu", x: ev.x, y: ev.y, title: APP_NAME, entries: mainMenuEntries(), selected: 0 }; render(); return; }
          if (ev.y < screenHeight - 3) closePalette();
          return;
        }
        if (ev.y === 1) { modal = { kind: "menu", x: ev.x, y: ev.y, title: APP_NAME, entries: mainMenuEntries(), selected: 0 }; render(); return; }
        if (ev.y >= screenHeight - 1) { openPalette("theme:"); return; }
        return;
      }
      case "ctrl":
        if (k.name === "d") { if (modal?.kind === "onboard") finishOnboarding(); quit(); return; }
        if (k.name === "c") {
          if (modal) {
          if (modal.kind === "onboard") { finishOnboarding(); return; }
          if (pendingMixture && modal.kind === "menu") {
            pendingMixture = null;
            push("info", t("cancelled — prompt discarded"));
          }
            modal = null; scheduleRender(); return;
          }
          if (busy) {
            const aborted = abortActiveTurn();
            if (keyTrace) keyLog(`ctrl+c abort -> ${aborted} (activeRuns=${activeRunCount()})`);
            statusText = aborted ? t("cancelling…") : t("finishing…");
          }
          else { editor.text = ""; editor.cursor = 0; }
          scheduleRender();
          return;
        }
        if (k.name === "p") {
          if (modal?.kind === "onboard") { finishOnboarding(); openPalette(""); return; }
          if (modal) { modal = null; scheduleRender(); return; }
          if (paletteOpen) closePalette(); else openPalette("");
          return;
        }
        if (k.name === "e") {
          if (modal) return;
          if (explorerOpen) closeExplorer(); else openExplorer();
          return;
        }
        if (k.name === "l") { segments.length = 0; scheduleRender(); return; }
        if (k.name === "u") { editor.text = ""; editor.cursor = 0; scheduleRender(); return; }
        return;
      case "escape":
        if (keyTrace) keyLog(`escape key: modal=${modal?.kind ?? "-"} mixture=${pendingMixture !== null} palette=${paletteOpen} busy=${busy}`);
        if (explorerOpen && !modal && !paletteOpen) { closeExplorer(); return; }
        if (modal) {
          // ESC on the mixture suggestion = keep the prompt, answer normally.
          if (pendingMixture && modal.kind === "menu") {
            const task = pendingMixture;
            pendingMixture = null;
            modal = null;
            push("info", t("mixture skipped — answering normally"));
            void runOrchestratedTurn(task);
            scheduleRender();
            return;
          }
          if (modal.kind === "setup") { skipSetup("skipped"); return; }
          if (modal.kind === "onboard") finishOnboarding(); else modal = null;
          scheduleRender(); return;
        }
        if (modal?.kind === "setup") { skipSetup("skipped"); return; }
        if (paletteOpen) { closePalette(); return; }
        if (busy) {
          const aborted = abortActiveTurn();
          if (keyTrace) keyLog(`escape abort -> ${aborted} (activeRuns=${activeRunCount()})`);
          statusText = aborted ? t("cancelling…") : t("finishing…");
          scheduleRender(); return;
        }
        editor.text = ""; editor.cursor = 0; scheduleRender();
        return;
      case "f":
        if (k.n === 1) { modal = modal?.kind === "shortcuts" ? null : { kind: "shortcuts" }; scheduleRender(); }
        return;
      case "enter":
        if (explorerOpen && !modal && !paletteOpen) { clickTreeNode(explorerSelected); render(); return; }
        if (modal?.kind === "menu") {
          const actionable = modal.entries.filter((e) => !e.separator);
          const entry = actionable[modal.selected];
          if (entry) activateMenuEntry(entry);
          return;
        }
        if (modal?.kind === "setup") {
          const keys = [...setupHit.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
          const hit = keys[modal.selected];
          if (hit !== undefined) resolveSetupHit(hit);
          return;
        }
        if (modal?.kind === "onboard") {
          if (modal.step === 1) {
            const themes = listPalettes().map((p) => p.name.toLowerCase());
            setTheme(themes[modal.selected] ?? themeId.current, false);
            onboarded = true;
            persistPrefs({ onboarded: true, theme: themeId.current });
            modal = { kind: "onboard", step: 2, selected: 0 };
          } else {
            const prefixes = ["/quick ", "/moa ", ""];
            const prefix = prefixes[modal.selected] ?? "";
            finishOnboarding();
            if (prefix) { editor.text = prefix; editor.cursor = editor.text.length; }
            scheduleRender();
            return;
          }
          scheduleRender();
          return;
        }
        if (paletteOpen) { activateRow(paletteSelected); return; }
        { const t = editor.text; editor.text = ""; editor.cursor = 0; void submit(t); }
        return;
      case "tab": {
        if (explorerOpen && !modal && !paletteOpen) { cycleExplorerTab(); return; }
        if (!paletteOpen || !paletteRows[paletteSelected]) return;
        const label = paletteRows[paletteSelected].entry.label;
        if (/^(agent:|\/)/.test(label)) {
          editor.text = label + " ";
          editor.cursor = editor.text.length;
          refreshPalette();
        } else {
          editor.text = insertAtCursor(label);
          editor.cursor += label.length;
          closePalette();
          return;
        }
        render();
        return;
      }
      case "shifttab":
        if (paletteOpen) { paletteSelected = Math.max(0, paletteSelected - 1); paletteScroll = Math.min(paletteScroll, paletteSelected); render(); }
        return;
      case "up":
        if (explorerOpen && !modal && !paletteOpen) { moveExplorerSelection(-1); render(); return; }
        if (modal?.kind === "menu") {
          const n = modal.entries.filter((e) => !e.separator).length;
          modal.selected = (modal.selected - 1 + n) % n;
          render();
          return;
        }
        if (modal?.kind === "setup") { const n = setupHit.size || 3; modal.selected = (modal.selected - 1 + n) % n; render(); return; }
        if (modal?.kind === "onboard") { modal.selected = Math.max(0, modal.selected - 1); render(); return; }
        if (paletteOpen) { paletteSelected = Math.max(0, paletteSelected - 1); if (paletteSelected < paletteScroll) paletteScroll = paletteSelected; livePreview(); render(); return; }
        // Input line owns ↑ when there is history to recall (parity row 42);
        // transcript scrolling stays on wheel + PgUp/PgDn.
        if (!modal) {
          const recalled = history.up(editor.text);
          if (recalled !== null) { editor.text = recalled; editor.cursor = editor.text.length; render(); return; }
        }
        scrollOffset += 3; render(); return;
      case "down":
        if (explorerOpen && !modal && !paletteOpen) { moveExplorerSelection(1); render(); return; }
        if (modal?.kind === "menu") {
          const n = modal.entries.filter((e) => !e.separator).length;
          modal.selected = (modal.selected + 1) % n;
          render();
          return;
        }
        if (modal?.kind === "setup") { const n = setupHit.size || 3; modal.selected = (modal.selected + 1) % n; render(); return; }
        if (modal?.kind === "onboard") {
          const max = modal.step === 1 ? Math.min(8, listPalettes().length) : 3;
          modal.selected = Math.min(max - 1, modal.selected + 1);
          render();
          return;
        }
        if (paletteOpen) {
          paletteSelected = Math.min(paletteRows.length - 1, paletteSelected + 1);
          if (paletteSelected >= paletteScroll + 12) paletteScroll = paletteSelected - 11;
          livePreview();
          render();
          return;
        }
        if (!modal && history.browsing()) {
          const recalled = history.down();
          if (recalled !== null) { editor.text = recalled; editor.cursor = editor.text.length; render(); return; }
        }
        scrollOffset = Math.max(0, scrollOffset - 3); render(); return;
      case "pgup": scrollOffset += screenHeight - 6; render(); return;
      case "pgdn": scrollOffset = Math.max(0, scrollOffset - (screenHeight - 6)); render(); return;
      case "home": editor.cursor = 0; render(); return;
      case "end": editor.cursor = editor.text.length; render(); return;
      case "left": editor.cursor = Math.max(0, editor.cursor - 1); render(); return;
      case "right": editor.cursor = Math.min(editor.text.length, editor.cursor + 1); render(); return;
      case "backspace":
        if (editor.cursor > 0) { editor.text = editor.text.slice(0, editor.cursor - 1) + editor.text.slice(editor.cursor); editor.cursor--; }
        if (paletteOpen) refreshPalette();
        render();
        return;
      case "delete":
        editor.text = editor.text.slice(0, editor.cursor) + editor.text.slice(editor.cursor + 1);
        if (paletteOpen) refreshPalette();
        render();
        return;
      case "paste": {
        const t = k.text.replace(/\n+/g, " ");
        editor.text = insertAtCursor(t);
        editor.cursor += t.length;
        if (paletteOpen) refreshPalette();
        render();
        return;
      }
      case "text":
        if (k.text === "?" && !editor.text && !paletteOpen && !modal) { modal = { kind: "shortcuts" }; scheduleRender(); return; }
        if (explorerOpen && !modal && !paletteOpen) {
          if (k.text === "q") { closeExplorer(); return; }
          return; // full-screen explorer owns key input; ctrl+e / esc still exit
        }
        if (modal) {
          if (modal.kind === "setup") {
            if (k.text === "s") { skipSetup("skipped"); return; }
            return; // typing does nothing in the setup panel
          }
          if (modal.kind === "onboard" && k.text === "/") {
            // The user is asking for the palette — skip the wizard entirely.
            finishOnboarding();
            openPalette("/");
            return;
          }
          if (modal.kind === "onboard") {
            // Any other key finishes the wizard without touching the editor.
            finishOnboarding();
            return;
          }
          modal = null;
          scheduleRender();
          return;
        }
        editor.text = insertAtCursor(k.text);
        editor.cursor += k.text.length;
        if (!paletteOpen && editor.text.startsWith("/") && !editor.text.includes(" ")) { paletteViaSlash = true; paletteOpen = true; }
        if (paletteOpen) refreshPalette();
        render();
        return;
    }
  }

  /** Live theme preview: moving over theme rows re-paints without persisting. */
  const livePreview = () => {
    const row = paletteRows[paletteSelected];
    if (row?.entry.category === "theme" && row.entry.action.type === "theme") {
      previewing = true;
      setTheme(String((row.entry.action as { theme: string }).theme), false);
    } else if (previewing) {
      previewing = false;
      setTheme(themeId.current, false);
    }
  };

  const finishOnboarding = () => {
    onboarded = true;
    persistPrefs({ onboarded: true, theme: themeId.current });
    modal = null;
    push("info", t("You're set. Press / any time to search everything."));
    scheduleRender();
  };

  // ---------- setup wizard (U8, §5.4) ----------
  /** Start the setup modal: Phase 0 (localhost) runs automatically on entry. */
  const openSetupWizard = async (rescan: boolean) => {
    modal = { kind: "setup", phase: "scanning-local", selected: 0, scanLines: [], found: [], rescan };
    scheduleRender();
    const mark = (ok: boolean) => useAsciiGlyphs(process.env) ? (ok ? "+" : "x") : ok ? "✓" : "✗";
    const throttle = <T,>(fn: () => void): ((v: T) => void) => {
      let last = 0;
      return (v: T) => {
        const now = Date.now();
        if (now - last < 200 && v !== undefined) return;
        last = now;
        fn();
      };
    };
    const pushScan = (line: string) => {
      if (modal?.kind !== "setup") return;
      modal.scanLines = [...modal.scanLines.slice(-5), line];
    };
    try {
      const setupMod = await import("../../../anubis/src/setup.ts");
      const { scanLocalTargets, scanLanTargets, deriveSubnet, pickDefaults, saveSetupChoice } = setupMod;
      type SetupFound = import("../../../anubis/src/setup.ts").SetupFound;
      const env = loadEnv(ANUBIS_HOME);
      // Phase 0 — localhost, always
      const { targets, found } = await scanLocalTargets(env);
      for (const target of targets) {
        const hit = found.find((f) => f.host === target.host && f.port === target.port);
        pushScan(t("  {0} {1}:{2} {3}", mark(!!hit), target.host, target.port, hit ? t("{0} · {1} models · {2}ms", hit.name, hit.models.length, hit.ms) : t("{0} · not running", target.label)));
      }
      scheduleRender();
      let all: SetupFound[] = found;
      if (modal?.kind !== "setup") return; // user escaped during the scan
      // Phase 1 — LAN is an explicit choice, defaulting Yes when localhost found nothing
      if (found.length === 0) {
        modal.phase = "ask-lan";
        modal.selected = 0;
        scheduleRender();
        const answer = await waitSetupChoice(); // "lan:yes" | "lan:no" | null (esc)
        if (answer === "lan:yes") {
          modal.phase = "scanning-lan";
          scheduleRender();
          const subnet = deriveSubnet();
          if (subnet) {
            const onProgress = throttle(() => {
              if (modal?.kind === "setup") { pushScan(t("  {0} scanning {1} … ({2} found so far)", spinnerFrame(spinnerFrame_, useAsciiGlyphs(process.env)), subnet, all.length)); scheduleRender(); }
            });
            const lan = await scanLanTargets(subnet, (line) => onProgress(line));
            all = [...all, ...lan.found];
          } else pushScan(t("  No local network interface found — LAN scan skipped."));
        }
      }
      if (modal?.kind !== "setup") return;
      if (all.length === 0) {
        // Phase 2 — cloud/manual offered, never assumed; wizard-only (headless users run ra setup).
        modal.phase = "ask-cloud";
        scheduleRender();
        await waitSetupChoice();
        skipSetup(t("no local server found — cloud config available via `ra setup` in a terminal"));
        return;
      }
      // Pick list — defaults from §5.5, ping before save
      const pick = pickDefaults(all, {});
      // Local degraded-load: name an unverified runtime-feature
      // requirement on the pick before the user confirms it.
      try {
        const { setupRuntimeFeatureWarnings } = await import("../setup.ts");
        for (const warning of setupRuntimeFeatureWarnings(pick, env)) {
          pushScan(t("  {0} degraded-load: {1} requires runtime feature \"{2}\" RA cannot verify — see ra doctor", mark(false), warning.model, warning.feature));
        }
      } catch { /* warning surface is best-effort; pick still proceeds */ }
      modal.found = all;
      modal.small = pick.small;
      modal.big = pick.big;
      modal.phase = "pick";
      modal.selected = 0;
      scheduleRender();
      const done = await waitSetupChoice(); // "finish" | null (esc/s skip)
      if (modal?.kind !== "setup" || done !== "finish") { skipSetup(t("skipped — nothing saved")); return; }
      modal.phase = "testing";
      scheduleRender();
      const { pingUrl } = await import("../../../anubis/src/ping.ts");
      if (modal.small) {
        // ping the host the chosen small model actually lives on
        const bare = modal.small.split("/").pop() ?? "";
        const host = all.find((f) => f.models.includes(bare) || f.models.some((m) => bare.startsWith(m.split(":")[0]!)));
        const ping = await pingUrl("small", `http://${host?.host ?? "127.0.0.1"}:${host?.port ?? 11434}`, 3000);
        if (!ping.ok) {
          pushScan(t("  {0} small host unreachable — pick another model or skip", mark(false)));
          modal.phase = "pick";
          scheduleRender();
          return;
        }
      }
      modal.phase = "saving";
      scheduleRender();
      const saved = saveSetupChoice({ root: ANUBIS_HOME, found: all, small: modal.small, big: modal.big });
      const fresh = loadRaConfig(ANUBIS_HOME);
      config.small_model = fresh.small_model;
      config.model = fresh.model;
      modal.phase = "done";
      pushScan(t("  {0} saved → {1}", mark(true), saved.configPath));
      scheduleRender();
      setTimeout(() => { if (modal?.kind === "setup") advancePastSetup(); }, 600);
    } catch (e) {
      pushScan(t("  {0} setup error: {1}", mark(false), String(e).slice(0, 120)));
      scheduleRender();
    }
  };
  /** spinnerFrame counter alias (the TUI's own spinner timer ticks this). */
  let spinnerFrame_ = 0;
  /** Resolve once the user clicks/enters a hitbox row (setup modal). */
  const waitSetupChoice = (): Promise<string | null> => new Promise((resolve) => { setupResolve = resolve; });
  let setupResolve: ((v: string | null) => void) | null = null;
  /** esc / s in the setup modal: skip everything, continue onboarding. */
  const skipSetup = (note: string) => {
    if (modal?.kind === "setup" && modal.phase !== "done") {
      push("info", t("setup {0}", note));
    }
    advancePastSetup();
  };
  /** Setup ended (saved or skipped) → advance to the theme step, or close when re-opened mid-session. */
  const advancePastSetup = () => {
    const wasFirstRun = !onboarded;
    if (setupResolve) { setupResolve(null); setupResolve = null; }
    if (wasFirstRun) {
      modal = { kind: "onboard", step: 1, selected: Math.max(0, listPalettes().findIndex((p) => p.name.toLowerCase() === themeId.current)) };
    } else {
      modal = null;
    }
    scheduleRender();
  };
  /** A hitbox row was chosen: resolve the pending waitSetupChoice, or act on it. */
  const resolveSetupHit = (hit: string) => {
    if (modal?.kind !== "setup") return;
    if (hit.startsWith("lan:") || hit === "cloud:skip" || hit === "finish") {
      const r = setupResolve;
      setupResolve = null;
      r?.(hit);
      return;
    }
    // small:/big: rows just highlight the current default (one-shot wizard;
    // cycling through every model would need the full pick UI — ra setup has it).
    scheduleRender();
  };

  const activateRow = (idx: number) => {
    const row = paletteRows[idx];
    if (!row) return;
    const a = row.entry.action;
    closePalette();
    runAction(a as unknown as Record<string, unknown>);
  };

  render();
  process.on("SIGINT", () => { if (busy) abortActiveTurn(); else quit(); });

  // splash: gradient logo over a tiled background, any key skips
  const drawSplash = () => {
    const { lane, setupNeeded } = laneOf();
    let nextCommand: string | undefined;
    try {
      const { loadLastRun } = require("../../../anubis/src/last-run.ts") as typeof import("../../../anubis/src/last-run.ts");
      if (loadLastRun()?.task) nextCommand = "ra again --quick --verify";
    } catch { /* no last-run */ }
    if (!nextCommand) nextCommand = "ra setup";
    const lines = renderSplashFrame({
      width: screenWidth,
      height: screenHeight,
      accent: palette.accent,
      accent2: palette.success,
      muted: palette.muted,
      version: RA_VERSION,
      ascii: useAsciiGlyphs(process.env),
      lane: setupNeeded ? undefined : lane,
      setupNeeded,
      nextCommand,
    });
    process.stdout.write(SYNC_BEGIN + "\x1b[H" + lines.map((l) => fit(screenWidth, l ?? "") + "\x1b[K").join("\n") + SYNC_END);
  };
  if (splashEnabled(process.env)) { // P10.5: splash OFF by default, RA_SPLASH=1 opts in, RA_NO_SPLASH force-off
    try { drawSplash(); } catch (e) { stdout.write(t("\r\nsplash error: {0}\r\n", String(e))); }
    void (async () => {
      const skipped = await Promise.race([
        new Promise<null>((r) => setTimeout(() => r(null), 1600)),
        new Promise<string | null>((r) => {
          const onData = (chunk: string) => { stdin.removeListener("data", onData); r(chunk); };
          stdin.on("data", onData);
        }),
      ]);
      stdin.removeAllListeners("data");
      wireKeys();
      if (skipped === null) drawSplash(); // one final paint before the app takes over
      render();
      if (!onboarded) {
        // §5.4: setup is step 1/3 of the wizard; it advances to the theme step.
        if (laneOf().setupNeeded) void openSetupWizard(false);
        else modal = { kind: "onboard", step: 1, selected: Math.max(0, listPalettes().findIndex((p) => p.name.toLowerCase() === themeId.current)) };
        render();
      }
    })();
  } else {
    wireKeys();
    render();
    if (!onboarded) {
      if (laneOf().setupNeeded) void openSetupWizard(false);
      else modal = { kind: "onboard", step: 1, selected: Math.max(0, listPalettes().findIndex((p) => p.name.toLowerCase() === themeId.current)) };
      render();
    }
  }

  function wireKeys(): void {
    let pending = "";
    let escTimer: ReturnType<typeof setTimeout> | null = null;
    if (keyTrace) keyLog(`wireKeys pid=${process.pid}`);
    stdin.on("data", (chunk: string) => {
      const { keys, pending: rest } = decodeKeys(chunk.toString("utf-8"), pending);
      pending = rest;
      if (keyTrace) keyLog(`chunk=${JSON.stringify(chunk.toString("utf-8")).slice(0, 80)} -> keys=${JSON.stringify(keys.map(k => k.type === "text" ? `text:${(k as { text: string }).text.slice(0, 20)}` : k.type === "ctrl" ? `ctrl:${(k as { name: string }).name}` : k.type)).slice(0, 140)} pending=${JSON.stringify(pending)} busy=${busy}`);
      // A lone ESC is ambiguous: it either starts a sequence or is the Escape
      // key. If no continuation arrives quickly, deliver it as Escape.
      if (pending === "\x1b") {
        if (!escTimer) {
          escTimer = setTimeout(() => {
            escTimer = null;
            if (pending === "\x1b") {
              pending = "";
              if (keyTrace) keyLog("lone-ESC timer fired -> escape key");
              handleKey({ type: "escape" });
            }
          }, 50);
        }
      } else if (escTimer) {
        clearTimeout(escTimer);
        escTimer = null;
      }
      for (const key of keys) handleKey(key);
    });
  }
}
