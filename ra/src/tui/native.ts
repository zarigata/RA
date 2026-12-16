// tui/native.ts — TUI surface for native skills + PromptUp (P9 Crew D).
//
// Parallel crews own the engines: ra/src/skills.ts (listSkills/getSkill,
// bundled+user+project) and ra/src/promptup.ts (promptUpLocal). The TUI
// codes against those contracts via dynamic import with an honest named
// fallback — a missing/renamed module degrades to "unavailable: <why>",
// never a crash and never a fake result. Normalizers tolerate the shape
// drift between the pre-P9 skills runtime ({name,description,source:
// project|user}) and the P9 registry (adds bundled + when-to-use).

export interface SkillSummary {
  name: string;
  description: string;
  /** Plain-language trigger ("when to use"), when the registry provides it. */
  whenToUse?: string;
  source: "bundled" | "user" | "project" | string;
}

export type SkillsLoad =
  | { ok: true; skills: SkillSummary[] }
  | { ok: false; skills: SkillSummary[]; unavailable: string };

export interface PromptUpChange {
  kind: string;
  why: string;
}

export interface PromptUpResult {
  original: string;
  improved: string;
  changes: PromptUpChange[];
  source: string;
}

export type PromptUpLoad =
  | { ok: true; result: PromptUpResult }
  | { ok: false; unavailable: string };

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** Normalize any registry shape (array, {skills:[…]}, field aliases) to summaries. */
export function normalizeSkills(raw: unknown): SkillSummary[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(asRecord(raw)?.skills) ? (asRecord(raw)!.skills as unknown[]) : [];
  const out: SkillSummary[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const name = str(rec.name) ?? str(rec.id);
    if (!name || !SKILL_NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      description: str(rec.description) ?? str(rec.summary) ?? "(no description)",
      whenToUse: (() => { const w = str(rec.whenToUse) ?? str(rec.when_to_use) ?? str(rec.when) ?? str(rec.trigger); return w ? sanitizeTerminalText(w) : undefined; })(),
      source: str(rec.source) ?? str(rec.origin) ?? "user",
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One-line detail for palette/overlay rows: source · when-to-use or description. */
export function skillDetail(skill: SkillSummary): string {
  return `${skill.source} · ${skill.whenToUse ?? skill.description}`;
}

/** Transcript rendering of /skills (grouped bundled → user → project). */
export function formatSkillsList(skills: SkillSummary[]): string {
  if (!skills.length) {
    return "No skills found. Bundled skills ship with RA; add your own in ~/.ra/skills/<name>/SKILL.md or <project>/.ra/skills/<name>/SKILL.md.";
  }
  const order = ["bundled", "user", "project"];
  const lines = [`Skills (${skills.length}) — pick one to inject it as /<name> <your task>:`];
  for (const source of [...order, ...skills.map((s) => s.source).filter((s) => !order.includes(s))]) {
    const group = skills.filter((s) => s.source === source);
    if (!group.length) continue;
    lines.push(`  ${source}:`);
    for (const s of group) {
      lines.push(`    /${s.name} — ${s.description}${s.whenToUse ? `\n      when: ${s.whenToUse}` : ""}`);
    }
  }
  return lines.join("\n");
}

type SkillsModule = { listSkills?: (cwd: string) => unknown; getSkill?: unknown };
type PromptUpModule = { promptUpLocal?: (prompt: string) => unknown; promptUpForProject?: (prompt: string, root: string) => unknown };

/**
 * Load skills through the registry contract. `importer` is injectable for
 * tests; production dynamically imports ../skills.ts.
 */
export async function loadSkillsForTui(
  cwd: string,
  importer: () => Promise<SkillsModule> = () => import("../skills.ts") as Promise<SkillsModule>,
): Promise<SkillsLoad> {
  try {
    const mod = await importer();
    if (typeof mod.listSkills !== "function") {
      return { ok: false, skills: [], unavailable: "skills registry unavailable: ra/src/skills.ts has no listSkills export" };
    }
    return { ok: true, skills: normalizeSkills(await mod.listSkills(cwd)) };
  } catch (e) {
    return { ok: false, skills: [], unavailable: `skills registry unavailable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Normalize a PromptUp engine result; null when the shape is unusable. */
export function normalizePromptUp(raw: unknown, fallbackOriginal: string): PromptUpResult | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const improved = str(rec.improved) ?? str(rec.prompt) ?? str(rec.output);
  if (!improved) return null;
  const changes: PromptUpChange[] = [];
  if (Array.isArray(rec.changes)) {
    for (const c of rec.changes) {
      const crec = asRecord(c);
      if (crec) {
        const why = str(crec.why) ?? str(crec.reason) ?? str(crec.description);
        if (why) changes.push({ kind: str(crec.kind) ?? "change", why });
      } else if (typeof c === "string" && c.trim()) {
        changes.push({ kind: "change", why: c.trim() });
      }
    }
  }
  return {
    original: str(rec.original) ?? fallbackOriginal,
    improved,
    changes,
    source: str(rec.source) ?? "local",
  };
}

/**
 * Run PromptUp through the engine contract (promptUpLocal). Missing module
 * or empty input is a named unavailable — the draft is never touched here.
 */
export async function runPromptUpForTui(
  prompt: string,
  importer: () => Promise<PromptUpModule> = () => import("../promptup-project.ts") as Promise<PromptUpModule>,
  cwd: string = process.cwd(),
): Promise<PromptUpLoad> {
  if (!prompt.trim()) {
    return { ok: false, unavailable: "promptup needs text — type a draft first, or /promptup <text>" };
  }
  try {
    const mod = await importer();
    if (typeof mod.promptUpForProject !== "function" && typeof mod.promptUpLocal !== "function") {
      return { ok: false, unavailable: "promptup unavailable: ra/src/promptup.ts has no promptUpLocal export yet" };
    }
    // Per-project memory: the TUI's project root AGENTS.md/RA.md folds in labelled.
    const raw = typeof mod.promptUpForProject === "function"
      ? await mod.promptUpForProject(prompt, cwd)
      : await mod.promptUpLocal!(prompt);
    const result = normalizePromptUp(raw, prompt);
    if (!result) return { ok: false, unavailable: "promptup unavailable: engine returned no improved prompt" };
    return { ok: true, result };
  } catch (e) {
    return { ok: false, unavailable: `promptup unavailable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export type PromptUpDecision = "accept" | "keep" | null;

/** Overlay keys: enter/y accepts the rewrite, esc/n keeps the original. */
export function promptUpDecision(key: { type: string; text?: string; name?: string }): PromptUpDecision {
  if (key.type === "enter") return "accept";
  if (key.type === "escape") return "keep";
  if (key.type === "ctrl" && key.name === "c") return "keep";
  if (key.type === "text") {
    const t = (key.text ?? "").trim().toLowerCase();
    if (t === "y") return "accept";
    if (t === "n") return "keep";
  }
  return null;
}

/**
 * Apply a decision to the editor text. Accept replaces with the improved
 * prompt; keep (and any undecided state) returns the original untouched —
 * PromptUp never silently replaces a draft.
 */
export function applyPromptUpDecision(original: string, result: PromptUpResult, decision: PromptUpDecision): string {
  return decision === "accept" ? result.improved : original;
}

// ---------- TUI "read this skill" viewer (P9 TUI parity, 2026-12-15) ----------
//
// Board (Read this skill) and CLI (`ra skills show`) can read a skill's
// exact instructions; the TUI overlay could only inject blind. The viewer
// shows the exact body (TUI is a local advanced surface, like Board
// advanced) capped at the 8,000-char injection cap — what you read is
// what RA would follow — with the real total named when capped.
// Reading counts nothing and runs nothing.

/** Matches the skill-body injection cap (`loadSkillBody` 8,000). */
export const SKILL_VIEW_BODY_CAP = 8_000;

export interface SkillView {
  name: string;
  description: string;
  whenToUse?: string;
  source: string;
  /** Exact instruction body, terminal-sanitised, capped at the injection cap. */
  body: string;
  /** Real body size before the cap, and whether the cap cut it. */
  bodyChars: number;
  bodyTruncated: boolean;
}

export type SkillViewLoad =
  | { ok: true; skill: SkillView }
  | { ok: false; unavailable: string };

/**
 * Strip terminal control/escape sequences from untrusted skill text
 * before it is rendered: CSI/OSC/other ESC sequences, C0/C1 controls
 * (CR-overwrite included), DEL, and bidi overrides (trojan-source).
 * Newlines survive; tabs expand to two spaces. A hostile imported
 * skill must not be able to paint over the TUI or retitle the window.
 */
export function sanitizeTerminalText(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "") // OSC … BEL/ST (unterminated too)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") // CSI
    .replace(/\x1b[ -/]*[0-~]/g, "") // remaining ESC sequences
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

type SkillViewModule = { getSkill?: (name: string, cwd: string) => unknown };

/**
 * Load one skill's full detail through the registry contract (winning
 * copy, same precedence as inject). `importer` is injectable for tests.
 */
export async function loadSkillForTui(
  name: string,
  cwd: string,
  importer: () => Promise<SkillViewModule> = () => import("../skills.ts") as Promise<SkillViewModule>,
): Promise<SkillViewLoad> {
  if (!SKILL_NAME_RE.test(name) || name.length > 64) {
    return { ok: false, unavailable: `skill '${name}' not found — /skills lists them` };
  }
  try {
    const mod = await importer();
    if (typeof mod.getSkill !== "function") {
      return { ok: false, unavailable: "skills registry unavailable: ra/src/skills.ts has no getSkill export" };
    }
    const rec = asRecord(await mod.getSkill(name, cwd));
    if (!rec || typeof rec.body !== "string") {
      return { ok: false, unavailable: `skill '${name}' not found — /skills lists them` };
    }
    const rawBody = rec.body;
    return {
      ok: true,
      skill: {
        name: str(rec.name) ?? name,
        description: sanitizeTerminalText(str(rec.description) ?? str(rec.summary) ?? "(no description)"),
        whenToUse: (() => { const w = str(rec.whenToUse) ?? str(rec.when_to_use) ?? str(rec.when) ?? str(rec.trigger); return w ? sanitizeTerminalText(w) : undefined; })(),
        source: str(rec.source) ?? str(rec.origin) ?? "user",
        body: sanitizeTerminalText(rawBody.slice(0, SKILL_VIEW_BODY_CAP)),
        bodyChars: rawBody.length,
        bodyTruncated: rawBody.length > SKILL_VIEW_BODY_CAP,
      },
    };
  } catch (e) {
    return { ok: false, unavailable: `skills registry unavailable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export type SkillViewDecision = "inject" | "back" | null;

/** Viewer keys: enter uses the skill, esc/q goes back to the list. */
export function skillViewDecision(key: { type: string; text?: string; name?: string }): SkillViewDecision {
  if (key.type === "enter") return "inject";
  if (key.type === "escape") return "back";
  if (key.type === "ctrl" && key.name === "c") return "back";
  if (key.type === "text" && (key.text ?? "").trim().toLowerCase() === "q") return "back";
  return null;
}
