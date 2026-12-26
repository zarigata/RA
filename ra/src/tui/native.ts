// tui/native.ts — TUI surface for native skills + PromptUp (P9 Crew D).
//
// Parallel crews own the engines: ra/src/skills.ts (listSkills/getSkill,
// bundled+user+project) and ra/src/promptup.ts (promptUpLocal). The TUI
// codes against those contracts via dynamic import with an honest named
// fallback — a missing/renamed module degrades to "unavailable: <why>",
// never a crash and never a fake result. Normalizers tolerate the shape
// drift between the pre-P9 skills runtime ({name,description,source:
// project|user}) and the P9 registry (adds bundled + when-to-use).

import { homedir } from "node:os";
import { plainFileList, plainImportedSource, plainTampered, plainWhen } from "../server/plain-words.ts";
import { BRAND } from "../brand.ts";

export interface SkillSummary {
  name: string;
  description: string;
  /** Plain-language trigger ("when to use"), when the registry provides it. */
  whenToUse?: string;
  source: "bundled" | "user" | "project" | string;
  /** Plain-words provenance + real usage lines (skillTrustLines):
   *  where it came from, tamper/script flags, used-count. Same
   *  wording family as Board cards / remove preview. */
  trustLines: string[];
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

/** Normalize any registry shape (array, {skills:[…]}, field aliases) to summaries.
 *  `usageCounts` (skills-usage core) attaches real counts; omit it and
 *  usage reads "unavailable", never a fabricated never-used. */
export function normalizeSkills(
  raw: unknown,
  usageCounts?: Map<string, { total: number; lastAt: string }> | null,
  opts: { home?: string; now?: number } = {},
): SkillSummary[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(asRecord(raw)?.skills) ? (asRecord(raw)!.skills as unknown[]) : [];
  const out: SkillSummary[] = [];
  const seen = new Set<string>();
  // W1-m bounds (PROVISIONAL): hostile registry retained 5,000 skills
  // with 100K fields whole. Scan 20,000 / rows 1,000 (render cap) /
  // prose 2,048 / source 512; normal registries byte-identical.
  for (const item of list.slice(0, 20_000)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const name = str(rec.name) ?? str(rec.id);
    if (!name || !SKILL_NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    const source = (str(rec.source) ?? str(rec.origin) ?? "user").slice(0, 512);
    out.push({
      name,
      description: (str(rec.description) ?? str(rec.summary) ?? "(no description)").slice(0, 2_048),
      whenToUse: (() => { const w = str(rec.whenToUse) ?? str(rec.when_to_use) ?? str(rec.when) ?? str(rec.trigger); return w ? sanitizeTerminalText(w.slice(0, 2_048)) : undefined; })(),
      source,
      trustLines: skillTrustLines(
        { source, compat: rec.compat, imported: rec.imported, usage: usageCounts ? (usageCounts.get(name) ?? null) : undefined },
        opts,
      ),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 1_000);
}

/** One-line detail for palette/overlay rows: source · when-to-use or description. */
export function skillDetail(skill: SkillSummary): string {
  // W1-m: hostile fields rendered 200,003 chars into palette rows.
  const prose = skill.whenToUse ?? skill.description;
  return `${boundSkillsRenderCell(skill.source, SKILLS_RENDER_SOURCE_MAX_CHARS, "source")} · ${boundSkillsRenderCell(prose, SKILLS_RENDER_DESCRIPTION_MAX_CHARS, skill.whenToUse ? "whenToUse" : "description")}`;
}

/**
 * W1-m render bounds (PROVISIONAL, 2026-12-21): description/whenToUse
 * are single frontmatter lines inside a 1 MiB-capped SKILL.md and were
 * rendered whole — 100 skills with 100K-char description+whenToUse
 * rendered 20,002,561 chars, 12,000 normal rows 372,960, and a shared
 * unknown source re-rendered its whole group once per skill
 * (quadratic). Identifier cap 512 / prose cap 2,048 mirror the
 * session/journal render caps; row cap 1,000 mirrors the session
 * render cap. Truncation/omission named, normal lists byte-identical,
 * already-marked cells un-re-truncated.
 */
export const SKILLS_RENDER_SOURCE_MAX_CHARS = 512;
export const SKILLS_RENDER_DESCRIPTION_MAX_CHARS = 2_048;
export const SKILLS_RENDER_ROWS_MAX = 1_000;
const SKILLS_RENDER_TRUNCATED_RE = /… \[(?:source|description|whenToUse) truncated in skills render: \d+ chars exceeds the \d+-char cap\]$/;
function boundSkillsRenderCell(text: string, cap: number, label: "source" | "description" | "whenToUse"): string {
  if (typeof text !== "string") return String(text ?? "");
  if (text.length <= cap || SKILLS_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${label} truncated in skills render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/** Transcript rendering of /skills (grouped bundled → user → project). */
export function formatSkillsList(skills: SkillSummary[]): string {
  if (!skills.length) {
    return `No skills found. Bundled skills ship with ${BRAND.proseName}; add your own in ~/.ra/skills/<name>/SKILL.md or <project>/.ra/skills/<name>/SKILL.md.`;
  }
  const order = ["bundled", "user", "project"];
  const lines = [`Skills (${skills.length}) — pick one to inject it as /<name> <your task>:`];
  const sources = [...order, ...new Set(skills.map((s) => s.source).filter((s) => !order.includes(s)))];
  let shown = 0;
  for (const source of sources) {
    if (shown >= SKILLS_RENDER_ROWS_MAX) break;
    const group = skills.filter((s) => s.source === source);
    if (!group.length) continue;
    const window = group.slice(0, SKILLS_RENDER_ROWS_MAX - shown);
    shown += window.length;
    lines.push(`  ${boundSkillsRenderCell(source, SKILLS_RENDER_SOURCE_MAX_CHARS, "source")}:`);
    for (const s of window) {
      const when = s.whenToUse ? `\n      when: ${boundSkillsRenderCell(s.whenToUse, SKILLS_RENDER_DESCRIPTION_MAX_CHARS, "whenToUse")}` : "";
      lines.push(`    /${s.name} — ${boundSkillsRenderCell(s.description, SKILLS_RENDER_DESCRIPTION_MAX_CHARS, "description")}${when}`);
    }
  }
  const omitted = skills.length - shown;
  if (omitted > 0) {
    lines.push(`  Showing ${shown} of ${skills.length} skills (${omitted} more omitted in skills render: exceeds the ${SKILLS_RENDER_ROWS_MAX}-row cap; trim ~/.ra/skills or <project>/.ra/skills).`);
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
    return { ok: true, skills: normalizeSkills(await mod.listSkills(cwd), await loadUsageCounts()) };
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
  /** Plain-words provenance + real usage lines (skillTrustLines). */
  trustLines: string[];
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

// ---------- TUI skill provenance + usage (P9 TUI parity, 2026-12-16) ----------
//
// Board cards/registry and the TUI remove preview state where a skill
// came from (imported from where/when, tamper flags, inert scripts)
// and its real usage count; the TUI browser detail pane and read
// viewer showed only name/source/description/when, so trust/usage
// needed a removal preview to see. These lines reuse the exact
// plain-words cores (plainImportedSource/plainTampered/plainFileList/
// plainWhen) and skills-usage counts — hostile provenance text is
// terminal-sanitised, capped, and never echoed raw (signed-URL query,
// full paths, secret-looking names stay hidden like Board starter).
// Real counts only: `usage: null` = store read, never used (teaches);
// `usage: undefined` = counts unavailable, said plainly, never faked.

/** Cap one hostile provenance string before plain-words shaping. */
const TRUST_TEXT_CAP = 2_048;
/** Tamper lines named individually before the honest remainder count. */
const TRUST_TAMPER_SHOWN = 3;

export function skillTrustLines(
  input: { source?: unknown; compat?: unknown; imported?: unknown; usage?: { total: number; lastAt?: string } | null | undefined },
  opts: { home?: string; now?: number } = {},
): string[] {
  const home = opts.home ?? process.env.RA_PLUGIN_HOME ?? homedir();
  const now = opts.now ?? Date.now();
  const clean = (v: unknown): string =>
    typeof v === "string" ? sanitizeTerminalText(v.slice(0, TRUST_TEXT_CAP)) : "";
  const lines: string[] = [];
  let privateFile = false;
  const imp = asRecord(input.imported);
  if (imp && (typeof imp.source === "string" || typeof imp.importedAt === "string")) {
    const src = plainImportedSource(clean(imp.source), home);
    if (src.privateFile) privateFile = true;
    const when = plainWhen(Date.parse(clean(imp.importedAt)), now);
    lines.push(
      `You added this skill — ${src.text}${when === "no date saved" ? "" : `, ${when}`}. ` +
      `Added skills are untrusted; ${BRAND.proseName} never ran its scripts.`,
    );
    const editedWhen = plainWhen(Date.parse(clean(imp.editedAt)), now);
    if (editedWhen !== "no date saved") {
      lines.push(`You edited it ${editedWhen} — the changed-since-import flag stays on purpose.`);
    }
    const tampered = Array.isArray(imp.tampered) ? imp.tampered.slice(0, 64) : [];
    for (const entry of tampered.slice(0, TRUST_TAMPER_SHOWN)) {
      const plain = plainTampered(clean(entry), home);
      if (plain.privateFile) privateFile = true;
      lines.push(`Heads up: ${plain.text}.`);
    }
    if (tampered.length > TRUST_TAMPER_SHOWN) {
      lines.push(`Heads up: ${tampered.length - TRUST_TAMPER_SHOWN} more file${tampered.length - TRUST_TAMPER_SHOWN === 1 ? "" : "s"} changed since you imported it.`);
    }
    const scripts = Array.isArray(imp.scripts) ? imp.scripts.filter((f) => typeof f === "string").slice(0, 64) : [];
    if (scripts.length) {
      const list = plainFileList(scripts.map(clean));
      if (list.includes("a private file")) privateFile = true;
      lines.push(`It carries script files (${list}). ${BRAND.proseName} never ran them — they stay inert.`);
    }
  } else if (typeof input.compat === "string" && input.compat.length > 0 && input.source === "user") {
    const known = [".agents", ".claude", ".codex", ".cursor"].includes(input.compat);
    lines.push(known
      ? `Heads up: this copy lives in another tool's skills folder (~/${input.compat}/skills), which ${BRAND.proseName} reads but does not own — that tool or its marketplace may have installed it, not you.`
      : `Heads up: this copy lives in another tool's skills folder, which ${BRAND.proseName} reads but does not own — that tool or its marketplace may have installed it, not you.`);
  } else if (input.source === "bundled") {
    lines.push(`Built into ${BRAND.proseName} — it shipped with ${BRAND.proseName}, not added from outside.`);
  } else {
    lines.push(`No import record for this copy — it was not added through ${BRAND.proseName}'s import, so there is no provenance note to show.`);
  }
  if (privateFile) {
    lines.push("Careful: this skill names a private-looking file. Read it closely before using it.");
  }
  const usage = input.usage;
  if (usage === undefined) {
    lines.push("Usage counts are unavailable right now.");
  } else if (!usage || !Number.isFinite(usage.total) || usage.total <= 0) {
    lines.push("Never used yet — browsing or reading it here does not count as a use.");
  } else {
    const total = Math.floor(usage.total);
    const when = plainWhen(Date.parse(clean(usage.lastAt)), now);
    lines.push(`Used ${total} time${total === 1 ? "" : "s"} so far${when === "no date saved" ? "" : ` (last used ${when})`}.`);
  }
  return lines;
}

/** Real usage counts via the skills-usage core; null = unavailable. */
async function loadUsageCounts(): Promise<Map<string, { total: number; lastAt: string }> | null> {
  try {
    const mod = await import("../skills-usage.ts");
    return mod.skillUsageCounts().counts;
  } catch {
    return null;
  }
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
        trustLines: skillTrustLines({
          source: str(rec.source) ?? str(rec.origin) ?? "user",
          compat: rec.compat,
          imported: rec.imported,
          usage: await loadUsageCounts().then((m) => (m ? (m.get(str(rec.name) ?? name) ?? null) : undefined)),
        }),
      },
    };
  } catch (e) {
    return { ok: false, unavailable: `skills registry unavailable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export type SkillViewDecision = "inject" | "back" | "edit" | "remove" | null;

/** Viewer keys: enter uses the skill, e edits it, d removes it (preview first), esc/q goes back. */
export function skillViewDecision(key: { type: string; text?: string; name?: string }): SkillViewDecision {
  if (key.type === "enter") return "inject";
  if (key.type === "escape") return "back";
  if (key.type === "ctrl" && key.name === "c") return "back";
  if (key.type === "text" && (key.text ?? "").trim().toLowerCase() === "q") return "back";
  if (key.type === "text" && (key.text ?? "").trim().toLowerCase() === "e") return "edit";
  if (key.type === "text" && (key.text ?? "").trim().toLowerCase() === "d") return "remove";
  return null;
}

// ---------- TUI "edit this skill" (P9 TUI parity, 2026-12-15) ----------
//
// Board (Edit this skill) could fix a skill's words in place; the TUI
// could only read/inject. `e` in the skills browser/viewer and
// `/skills edit <name>` open the winning RA-owned copy in $EDITOR as a
// labelled doc, saved through the SAME core as Board
// (loadBoardSkillEdit/saveBoardSkillEdit, advanced mode — the TUI is a
// local advanced surface, exact text like the read viewer): bundled /
// compat / symlink copies refuse by name, the save is bound to the
// load-time hash (changed on disk refuses, nothing overwritten),
// unknown frontmatter is preserved, a NEW secret value refuses and is
// never echoed back, imported edits stay annotated user-modified, and
// a busy turn refuses. Cancel / unchanged / malformed doc changes
// nothing and says so. Editing runs nothing and counts as no use.

/** Hard cap on the edited doc we will even parse (instructions cap is 8,000). */
export const SKILL_EDIT_DOC_CAP = 65_536;

export interface SkillEditFields {
  description: string;
  whenToUse: string;
  instructions: string;
}

/** Labelled editor doc for one skill. Name is fixed (rename = remove + make). */
export function serializeSkillEditDoc(name: string, fields: SkillEditFields): string {
  return [
    `# Editing skill: ${name}`,
    "# The name stays the same. Edit the two lines below and the",
    "# instructions under the --- line, then save and quit your editor.",
    `# Quit without saving (or change nothing) to cancel — ${BRAND.proseName} changes`,
    "# nothing either way until a changed doc comes back.",
    `Description: ${fields.description}`,
    `When to use: ${fields.whenToUse}`,
    "---",
    fields.instructions,
    "",
  ].join("\n");
}

export type SkillEditParse =
  | { ok: true; fields: SkillEditFields }
  | { ok: false; message: string };

/**
 * Parse the edited doc back. The FIRST `---` line separates the two
 * labelled lines from the instructions (later `---` lines are body).
 * Comment lines above the separator are ignored; anything else
 * unlabelled there is a named refusal, never a guess.
 */
export function parseSkillEditDoc(text: string): SkillEditParse {
  if (text.length > SKILL_EDIT_DOC_CAP) {
    return { ok: false, message: `that edited doc is ${text.length} characters; ${SKILL_EDIT_DOC_CAP} is the most ${BRAND.proseName} will read back. Nothing was changed.` };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sep = lines.findIndex((l) => l.trim() === "---");
  if (sep < 0) {
    return { ok: false, message: `the edited doc has no --- line between the description lines and the instructions, so ${BRAND.proseName} cannot tell them apart. Nothing was changed — open the editor again and keep the --- line.` };
  }
  let description: string | undefined;
  let whenToUse = "";
  for (const raw of lines.slice(0, sep)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const desc = line.match(/^Description:\s*(.*)$/i);
    const when = line.match(/^When to use:\s*(.*)$/i);
    if (desc) { description = desc[1]!.trim(); continue; }
    if (when) { whenToUse = when[1]!.trim(); continue; }
    return { ok: false, message: `a line above the --- separator is not a Description:/When to use: line or a # comment, so ${BRAND.proseName} will not guess where it belongs. Nothing was changed.` };
  }
  if (description === undefined) {
    return { ok: false, message: "the edited doc has no Description: line above the --- separator. Nothing was changed." };
  }
  return { ok: true, fields: { description, whenToUse, instructions: lines.slice(sep + 1).join("\n").trim() } };
}

type SkillEditOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string; plainMessage: string };

interface SkillEditLoadShape {
  name: string;
  editable: boolean;
  lockReason?: string;
  description?: string;
  whenToUse?: string;
  instructions?: string;
  baseSha256?: string;
  hasSecret?: boolean;
}

type SkillEditModule = {
  loadBoardSkillEdit?: (input: unknown, opts: Record<string, unknown>) => SkillEditOutcome<SkillEditLoadShape>;
  saveBoardSkillEdit?: (input: unknown, opts: Record<string, unknown>) => SkillEditOutcome<{ message: string }>;
};

export interface SkillEditDeps {
  /** Opens $EDITOR on the doc; null = cancelled/failed. */
  editor: (initial: string) => Promise<string | null>;
  /** Refuse the save while a turn is running (same rule as Board busy). */
  busy?: () => boolean;
  /** Injectable core for tests; production loads board-skills-edit. */
  importer?: () => Promise<SkillEditModule>;
  home?: string;
  bundledDir?: string;
}

export type SkillEditRun =
  | { ok: true; changed: boolean; message: string }
  | { ok: false; message: string };

/**
 * One TUI edit round-trip: load (name only) → $EDITOR → parse → save.
 * Every refusal message is terminal-sanitised and never echoes the
 * edited text (a refused secret stays unprinted).
 */
export async function editSkillForTui(name: string, cwd: string, deps: SkillEditDeps): Promise<SkillEditRun> {
  const fail = (message: string): SkillEditRun => ({ ok: false, message: sanitizeTerminalText(message) });
  if (!SKILL_NAME_RE.test(name) || name.length > 64) {
    return fail(`skill '${name}' not found — /skills lists them. Nothing was changed.`);
  }
  let mod: SkillEditModule;
  try {
    mod = await (deps.importer ?? (() => import("../server/board-skills-edit.ts") as Promise<SkillEditModule>))();
  } catch (e) {
    return fail(`skills editor unavailable: ${e instanceof Error ? e.message : String(e)}. Nothing was changed.`);
  }
  if (typeof mod.loadBoardSkillEdit !== "function" || typeof mod.saveBoardSkillEdit !== "function") {
    return fail("skills editor unavailable: ra/src/server/board-skills-edit.ts has no load/save export. Nothing was changed.");
  }
  const opts: Record<string, unknown> = {
    cwd,
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}),
    ...(deps.busy ? { busy: deps.busy } : {}),
    editedBy: "tui",
  };
  const loaded = mod.loadBoardSkillEdit({ name, mode: "advanced" }, opts);
  if (!loaded.ok) return fail(loaded.message);
  const skill = loaded.value;
  if (!skill.editable) return fail(skill.lockReason ?? `'${name}' cannot be edited here. Nothing was changed.`);
  const initial = serializeSkillEditDoc(skill.name, {
    description: skill.description ?? "",
    whenToUse: skill.whenToUse ?? "",
    instructions: skill.instructions ?? "",
  });
  let edited: string | null;
  try {
    edited = await deps.editor(initial);
  } catch {
    edited = null;
  }
  if (edited === null) return { ok: true, changed: false, message: `$EDITOR failed or was cancelled — '${name}' is unchanged.` };
  if (edited === initial) return { ok: true, changed: false, message: `no changes — '${name}' is unchanged.` };
  const parsed = parseSkillEditDoc(edited);
  if (!parsed.ok) return fail(parsed.message);
  if (
    parsed.fields.description === (skill.description ?? "") &&
    parsed.fields.whenToUse === (skill.whenToUse ?? "") &&
    parsed.fields.instructions === (skill.instructions ?? "").trim()
  ) {
    return { ok: true, changed: false, message: `no changes — '${name}' is unchanged.` };
  }
  const saved = mod.saveBoardSkillEdit(
    { name, mode: "advanced", baseSha256: skill.baseSha256, ...parsed.fields },
    opts,
  );
  if (!saved.ok) return fail(saved.message);
  return { ok: true, changed: true, message: sanitizeTerminalText(saved.value.message) };
}

// ---------- TUI "make your own skill" (P9 TUI parity, 2026-12-15) ----------
//
// Board ("Make your own skill") and CLI (`ra skills new`) could create
// a skill; the TUI could only list/read/edit, so a starter vibe coder
// living in the TUI had to leave to create. `n` in the skills browser
// and `/skills new` close that gap through the EXACT Board create core
// (BoardSkillNewManager preview → one-time token → confirm): plain-
// words steps in the TUI (name → what it does → when to use it), the
// instructions in $EDITOR as a labelled doc (same round-trip as edit
// this skill), then the core's plain-words preview — shadow/bundled
// collision, duplicate personal copy, secret refusal, caps, busy —
// and only an explicit confirm creates anything. Cancel at any step
// (form, editor, preview) creates nothing and leaves no partial file;
// deny() burns the preview token. PROVISIONAL landing: the new skill
// opens in the read viewer (back returns to the refreshed list), so
// what you just made is what you see. Creating runs nothing and
// counts as no use.

/** Hard cap on the new-skill doc we will even parse (instructions cap is 8,000). */
export const SKILL_NEW_DOC_CAP = 65_536;
/** Field caps mirror the Board create core (title 120, lines 240). */
export const SKILL_NEW_FORM_CAPS = { title: 120, description: 240, whenToUse: 240 } as const;

export interface SkillNewFields {
  title: string;
  description: string;
  whenToUse: string;
}

export interface SkillNewForm extends SkillNewFields {
  /** 0 = name, 1 = what it does, 2 = when to use it (optional). */
  step: 0 | 1 | 2;
  error?: string;
}

export function emptySkillNewForm(prefillTitle = ""): SkillNewForm {
  const title = prefillTitle.replace(/\s+/g, " ").trim().slice(0, SKILL_NEW_FORM_CAPS.title);
  return { step: title ? 1 : 0, title, description: "", whenToUse: "" };
}

const FORM_KEYS = ["title", "description", "whenToUse"] as const;

/**
 * One key in the plain-words form. Pure reducer: text/paste append
 * (single line, capped at the core's field caps with a plain error),
 * backspace deletes, enter advances (name + what-it-does required,
 * when-to-use skippable), esc/ctrl+c cancels. Nothing is created by
 * the form — "done" only hands the words to the editor step.
 */
export function skillNewFormKey(
  form: SkillNewForm,
  key: { type: string; text?: string; name?: string },
): { form: SkillNewForm; action: "none" | "cancel" | "done" } {
  if (key.type === "escape" || (key.type === "ctrl" && key.name === "c")) {
    return { form, action: "cancel" };
  }
  const field = FORM_KEYS[form.step]!;
  if (key.type === "backspace") {
    return { form: { ...form, [field]: form[field].slice(0, -1), error: undefined }, action: "none" };
  }
  if (key.type === "text" || key.type === "paste") {
    const add = (key.text ?? "").replace(/[\x00-\x1f\x7f]+/g, " ");
    if (!add) return { form, action: "none" };
    const cap = SKILL_NEW_FORM_CAPS[field];
    const next = (form[field] + add).slice(0, cap);
    const overflow = form[field].length + add.length > cap;
    return {
      form: {
        ...form,
        [field]: next,
        error: overflow ? `That is as long as this line can be (${cap} characters) — shorter is easier to pick from the list.` : undefined,
      },
      action: "none",
    };
  }
  if (key.type === "enter") {
    if (form.step === 0 && !form.title.trim()) {
      return { form: { ...form, error: "Give the skill a name first — a few plain words, like “Check my spelling”." }, action: "none" };
    }
    if (form.step === 1 && !form.description.trim()) {
      return { form: { ...form, error: "Say what the skill does in one line — that line is what you will see in the list." }, action: "none" };
    }
    if (form.step < 2) return { form: { ...form, step: (form.step + 1) as 1 | 2, error: undefined }, action: "none" };
    return { form: { ...form, error: undefined }, action: "done" };
  }
  return { form, action: "none" };
}

const SKILL_NEW_PLACEHOLDER = `# Write the steps ${BRAND.proseName} should follow, in your own words. Delete this line.`;
/** Pre-rebrand placeholder, still recognised so an old saved template
 *  doc never becomes instructions (compat, never shown). */
const SKILL_NEW_PLACEHOLDER_LEGACY = "# Write the steps RA should follow, in your own words. Delete this line.";

/** Labelled editor doc for a new skill (instructions step). */
export function serializeSkillNewDoc(fields: SkillNewFields): string {
  return [
    "# Make your own skill",
    "# Check the three lines below, then write the instructions under",
    `# the --- line and save. Quit without saving to cancel — ${BRAND.proseName}`,
    "# creates nothing until you confirm the preview after this.",
    "# Secrets do not belong here: skills are shown to the AI when used.",
    `Name: ${fields.title}`,
    `Description: ${fields.description}`,
    `When to use: ${fields.whenToUse}`,
    "---",
    SKILL_NEW_PLACEHOLDER,
    "",
  ].join("\n");
}

export type SkillNewParse =
  | { ok: true; fields: SkillNewFields & { instructions: string } }
  | { ok: false; message: string };

/**
 * Parse the new-skill doc back. First `---` separates the labelled
 * lines from the instructions; comments above it are ignored, anything
 * else unlabelled refuses by name. The untouched placeholder line is
 * not instructions — saving the template as-is creates nothing (the
 * core refuses empty instructions by name).
 */
export function parseSkillNewDoc(text: string): SkillNewParse {
  if (text.length > SKILL_NEW_DOC_CAP) {
    return { ok: false, message: `that doc is ${text.length} characters; ${SKILL_NEW_DOC_CAP} is the most ${BRAND.proseName} will read back. Nothing was created.` };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sep = lines.findIndex((l) => l.trim() === "---");
  if (sep < 0) {
    return { ok: false, message: `the doc has no --- line between the name lines and the instructions, so ${BRAND.proseName} cannot tell them apart. Nothing was created — keep the --- line.` };
  }
  let title: string | undefined;
  let description: string | undefined;
  let whenToUse = "";
  for (const raw of lines.slice(0, sep)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const name = line.match(/^Name:\s*(.*)$/i);
    const desc = line.match(/^Description:\s*(.*)$/i);
    const when = line.match(/^When to use:\s*(.*)$/i);
    if (name) { title = name[1]!.trim(); continue; }
    if (desc) { description = desc[1]!.trim(); continue; }
    if (when) { whenToUse = when[1]!.trim(); continue; }
    return { ok: false, message: `a line above the --- separator is not a Name:/Description:/When to use: line or a # comment, so ${BRAND.proseName} will not guess where it belongs. Nothing was created.` };
  }
  if (title === undefined) return { ok: false, message: "the doc has no Name: line above the --- separator. Nothing was created." };
  if (description === undefined) return { ok: false, message: "the doc has no Description: line above the --- separator. Nothing was created." };
  const body = lines.slice(sep + 1).filter((l) => l.trim() !== SKILL_NEW_PLACEHOLDER && l.trim() !== SKILL_NEW_PLACEHOLDER_LEGACY);
  return { ok: true, fields: { title, description, whenToUse, instructions: body.join("\n").trim() } };
}

export type SkillNewPreviewDecision = "create" | "cancel" | null;

/** Preview keys: enter/y creates, esc/n cancels (creates nothing). */
export function skillNewPreviewDecision(key: { type: string; text?: string; name?: string }): SkillNewPreviewDecision {
  if (key.type === "enter") return "create";
  if (key.type === "escape") return "cancel";
  if (key.type === "ctrl" && key.name === "c") return "cancel";
  if (key.type === "text") {
    const t = (key.text ?? "").trim().toLowerCase();
    if (t === "y") return "create";
    if (t === "n") return "cancel";
  }
  return null;
}

/** The core preview, terminal-sanitised for the TUI confirm step. */
export interface SkillNewPreviewView {
  name: string;
  plainName: string;
  plainSummary: string;
  shadowPlain: string;
  plainWarnings: string[];
  visibleAfter: boolean;
  targetPath: string;
}

type SkillNewOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string };

interface SkillNewManagerShape {
  preview(input: unknown): SkillNewOutcome<{ preview: Record<string, unknown>; token: string }>;
  confirm(token: unknown): SkillNewOutcome<{ name: string; visible: boolean }>;
  deny(token: unknown): boolean;
}

type SkillNewModule = {
  BoardSkillNewManager?: new (opts: Record<string, unknown>) => SkillNewManagerShape;
};

export interface SkillNewDeps {
  /** Opens $EDITOR on the doc; null = cancelled/failed/missing. */
  editor: (initial: string) => Promise<string | null>;
  /** Shows the plain-words preview; true = create, false = cancel. */
  decide: (preview: SkillNewPreviewView) => Promise<boolean>;
  /** Refuse while a turn is running (same rule as Board busy). */
  busy?: () => boolean;
  /** Injectable core for tests; production loads board-skills-new. */
  importer?: () => Promise<SkillNewModule>;
  home?: string;
  bundledDir?: string;
}

export type SkillNewRun =
  | { ok: true; created: boolean; name?: string; message: string }
  | { ok: false; message: string };

/**
 * One TUI create round-trip: form words → $EDITOR instructions →
 * Board core preview → explicit confirm → core confirm. Every
 * refusal/cancel message is terminal-sanitised, never echoes the
 * typed words back (a refused secret stays unprinted), and creates
 * nothing — the core's preview mutates nothing and deny() burns the
 * one-time token on cancel.
 */
export async function createSkillForTui(fields: SkillNewFields, cwd: string, deps: SkillNewDeps): Promise<SkillNewRun> {
  const fail = (message: string): SkillNewRun => ({ ok: false, message: sanitizeTerminalText(message) });
  if (deps.busy?.()) {
    return fail(`${BRAND.proseName} is working on something right now. Let it finish, or stop it first, then make the skill. Nothing was created.`);
  }
  let edited: string | null;
  try {
    edited = await deps.editor(serializeSkillNewDoc(fields));
  } catch {
    edited = null;
  }
  if (edited === null) {
    return { ok: true, created: false, message: "$EDITOR failed or was cancelled — no skill was created." };
  }
  const parsed = parseSkillNewDoc(edited);
  if (!parsed.ok) return fail(parsed.message);
  let mod: SkillNewModule;
  try {
    mod = await (deps.importer ?? (() => import("../server/board-skills-new.ts") as Promise<SkillNewModule>))();
  } catch (e) {
    return fail(`skills creator unavailable: ${e instanceof Error ? e.message : String(e)}. Nothing was created.`);
  }
  if (typeof mod.BoardSkillNewManager !== "function") {
    return fail("skills creator unavailable: ra/src/server/board-skills-new.ts has no BoardSkillNewManager export. Nothing was created.");
  }
  const manager = new mod.BoardSkillNewManager({
    cwd,
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}),
    ...(deps.busy ? { busy: deps.busy } : {}),
  });
  const previewed = manager.preview(parsed.fields);
  if (!previewed.ok) return fail(previewed.message);
  const p = previewed.value.preview;
  const view: SkillNewPreviewView = {
    name: sanitizeTerminalText(String(p.name ?? "")),
    plainName: sanitizeTerminalText(String(p.plainName ?? "")),
    plainSummary: sanitizeTerminalText(String(p.plainSummary ?? "")).replace("press the button below", "press enter"),
    shadowPlain: sanitizeTerminalText(String(p.shadowPlain ?? "")),
    plainWarnings: Array.isArray(p.plainWarnings) ? p.plainWarnings.map((w) => sanitizeTerminalText(String(w))) : [],
    visibleAfter: p.visibleAfter === true,
    targetPath: sanitizeTerminalText(String(p.targetPath ?? "")),
  };
  let yes = false;
  try {
    yes = await deps.decide(view);
  } catch {
    yes = false;
  }
  if (!yes) {
    manager.deny(previewed.value.token);
    return { ok: true, created: false, message: "cancelled — no skill was created." };
  }
  const confirmed = manager.confirm(previewed.value.token);
  if (!confirmed.ok) return fail(confirmed.message);
  const { name, visible } = confirmed.value;
  return {
    ok: true,
    created: true,
    name,
    message: visible
      ? `Made the “${view.plainName}” skill (/${name}). It lives in your personal skills, for every project — /skills lists it, enter uses it.`
      : `Made the “${view.plainName}” skill (/${name}) in your personal skills. This project has its own copy with that name, so ${BRAND.proseName} keeps using the project one here; yours takes over in other projects, or if the project copy is removed.`,
  };
}

// ---------- TUI "remove this skill" (P9 TUI parity, 2026-12-16) ----------
//
// Board (Remove…) and CLI (`ra skills remove`) could remove a skill
// with a preview of exactly what goes and what is underneath; the TUI
// could list/read/edit/make but not remove. `d` in the skills browser
// + read viewer and `/skills remove <name> [project|user]` close that
// gap through the EXACT Board remove core (BoardSkillRemoveManager
// preview → one-time token → confirm/deny): plain-words preview
// (what it does, where it lives, shadow/reveal underneath, usage
// history kept, warnings, exact folder), bundled/compat/symlink
// refuse by name, identity-bound confirm (changed since preview
// removes nothing), busy turn refuses, cancel burns the token.
// PROVISIONAL destructive-confirm rule: `y` only — enter never
// removes, so muscle-memory enter after `d` cannot delete. Removing
// runs nothing; usage history is kept by the core.

export type SkillRemovePreviewDecision = "remove" | "cancel" | null;

/** Preview keys: y removes; esc/n/ctrl+c keeps. Enter deliberately
 *  does nothing (destructive muscle-memory guard). */
export function skillRemovePreviewDecision(key: { type: string; text?: string; name?: string }): SkillRemovePreviewDecision {
  if (key.type === "escape") return "cancel";
  if (key.type === "ctrl" && key.name === "c") return "cancel";
  if (key.type === "text") {
    const t = (key.text ?? "").trim().toLowerCase();
    if (t === "y") return "remove";
    if (t === "n") return "cancel";
  }
  return null;
}

/** The core preview, terminal-sanitised for the TUI confirm step. */
export interface SkillRemovePreviewView {
  name: string;
  plainName: string;
  origin: string;
  summary: string;
  plainDescription?: string;
  livesPlain: string;
  shadowPlain: string;
  usagePlain: string;
  provenancePlain?: string;
  plainWarnings: string[];
  privateFile: boolean;
  visible: boolean;
  dir: string;
  fileCount: number;
  totalBytes: number;
}

type SkillRemoveOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string };

interface SkillRemoveManagerShape {
  preview(input: unknown): SkillRemoveOutcome<{ preview: Record<string, unknown>; token: string }>;
  confirm(token: unknown): SkillRemoveOutcome<{ name: string; message: string; revealed: unknown }>;
  deny(token: unknown): boolean;
}

type SkillRemoveModule = {
  BoardSkillRemoveManager?: new (opts: Record<string, unknown>) => SkillRemoveManagerShape;
};

export interface SkillRemoveDeps {
  /** Shows the plain-words preview; true = remove, false = keep. */
  decide: (preview: SkillRemovePreviewView) => Promise<boolean>;
  /** Refuse while a turn is running (same rule as Board busy). */
  busy?: () => boolean;
  /** Injectable core for tests; production loads board-skills-remove. */
  importer?: () => Promise<SkillRemoveModule>;
  home?: string;
  bundledDir?: string;
  /** Which copy: the selected row's source, or the CLI arg. */
  origin?: string;
}

export type SkillRemoveRun =
  | { ok: true; removed: boolean; name?: string; message: string }
  | { ok: false; message: string };

/**
 * One TUI remove round-trip: name (+origin) → Board core preview →
 * explicit `y` → core confirm. Every refusal/cancel message is
 * terminal-sanitised, never echoes a hostile name back, and removes
 * nothing — preview mutates nothing and deny() burns the token.
 */
export async function removeSkillForTui(name: string, cwd: string, deps: SkillRemoveDeps): Promise<SkillRemoveRun> {
  const fail = (message: string): SkillRemoveRun => ({ ok: false, message: sanitizeTerminalText(message) });
  if (!SKILL_NAME_RE.test(name) || name.length > 64) {
    return fail(`That is not a skill name ${BRAND.proseName} can match — /skills lists them. Nothing was removed.`);
  }
  if (deps.origin !== undefined && deps.origin !== "user" && deps.origin !== "project") {
    return fail("A skill copy lives either in this project or in your personal skills — pick project or user. Nothing was removed.");
  }
  if (deps.busy?.()) {
    return fail(`${BRAND.proseName} is working on something right now. Let it finish, or stop it first, then remove the skill. Nothing was removed.`);
  }
  let mod: SkillRemoveModule;
  try {
    mod = await (deps.importer ?? (() => import("../server/board-skills-remove.ts") as Promise<SkillRemoveModule>))();
  } catch (e) {
    return fail(`skills remover unavailable: ${e instanceof Error ? e.message : String(e)}. Nothing was removed.`);
  }
  if (typeof mod.BoardSkillRemoveManager !== "function") {
    return fail("skills remover unavailable: ra/src/server/board-skills-remove.ts has no BoardSkillRemoveManager export. Nothing was removed.");
  }
  const manager = new mod.BoardSkillRemoveManager({
    cwd,
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}),
    ...(deps.busy ? { busy: deps.busy } : {}),
  });
  const previewed = manager.preview({ name, ...(deps.origin ? { origin: deps.origin } : {}) });
  if (!previewed.ok) return fail(previewed.message);
  const p = previewed.value.preview;
  const clean = (v: unknown) => sanitizeTerminalText(String(v ?? ""));
  const view: SkillRemovePreviewView = {
    name: clean(p.name),
    plainName: clean(p.plainName),
    origin: clean(p.origin),
    summary: clean(p.summary).replace("press the remove button below", "press y"),
    ...(p.plainDescription ? { plainDescription: clean(p.plainDescription) } : {}),
    livesPlain: clean(p.livesPlain),
    shadowPlain: clean(p.shadowPlain),
    usagePlain: clean(p.usagePlain),
    ...(p.provenancePlain ? { provenancePlain: clean(p.provenancePlain) } : {}),
    plainWarnings: Array.isArray(p.plainWarnings) ? p.plainWarnings.map(clean) : [],
    privateFile: p.privateFile === true,
    visible: p.visible === true,
    dir: clean(p.dir),
    fileCount: typeof p.fileCount === "number" ? p.fileCount : 0,
    totalBytes: typeof p.totalBytes === "number" ? p.totalBytes : 0,
  };
  let yes = false;
  try {
    yes = await deps.decide(view);
  } catch {
    yes = false;
  }
  if (!yes) {
    manager.deny(previewed.value.token);
    return { ok: true, removed: false, message: `kept — “${view.plainName}” stays exactly as it is. Nothing was removed.` };
  }
  const confirmed = manager.confirm(previewed.value.token);
  if (!confirmed.ok) return fail(confirmed.message);
  return { ok: true, removed: true, name: confirmed.value.name, message: sanitizeTerminalText(confirmed.value.message) };
}

// ---------- TUI "add a skill from a link" (P9 TUI parity, 2026-12-16) ----------
//
// Board ("Add a skill") and CLI (`ra skills import <https-url>`) could
// add a skill from a link with a plain-words preview; the TUI could
// list/read/edit/make/remove but not add. `i` in the skills browser
// (link form; tab picks personal-vs-project) and
// `/skills import <https-url> [project|user]` close that gap through
// the EXACT Board import core (BoardSkillImportManager preview →
// one-time token → confirm/deny): the fetched bytes are validated,
// hashed and cached by the core before install, confirm never
// re-fetches, collision issues no token until an explicit second
// replace preview (force re-preview), credential links refuse
// un-echoed, busy turn refuses, cancel installs nothing and burns
// the token. PROVISIONAL confirm rule: `y` only — enter never adds
// an untrusted skill (same muscle-memory guard as remove).
// Single-file link only; folder/multi-file import stays CLI.

/** Link cap mirrors the Board import core. */
export const SKILL_IMPORT_URL_CAP = 2048;

export interface SkillImportForm {
  url: string;
  target: "user" | "project";
  error?: string;
}

export function emptySkillImportForm(prefillUrl = ""): SkillImportForm {
  return { url: prefillUrl.replace(/\s+/g, "").slice(0, SKILL_IMPORT_URL_CAP), target: "user" };
}

/**
 * One key in the link form. Pure reducer: text/paste append (single
 * line, whitespace dropped — links carry none — capped at the core's
 * link cap with a plain error), backspace deletes, tab flips where
 * the skill would live, enter hands the link to the preview step
 * (empty link refuses by name), esc/ctrl+c cancels. The form itself
 * fetches and installs nothing.
 */
export function skillImportFormKey(
  form: SkillImportForm,
  key: { type: string; text?: string; name?: string },
): { form: SkillImportForm; action: "none" | "cancel" | "done" } {
  if (key.type === "escape" || (key.type === "ctrl" && key.name === "c")) {
    return { form, action: "cancel" };
  }
  if (key.type === "tab") {
    return { form: { ...form, target: form.target === "user" ? "project" : "user", error: undefined }, action: "none" };
  }
  if (key.type === "backspace") {
    return { form: { ...form, url: form.url.slice(0, -1), error: undefined }, action: "none" };
  }
  if (key.type === "text" || key.type === "paste") {
    const add = (key.text ?? "").replace(/[\x00-\x20\x7f]+/g, "");
    if (!add) return { form, action: "none" };
    const next = (form.url + add).slice(0, SKILL_IMPORT_URL_CAP);
    const overflow = form.url.length + add.length > SKILL_IMPORT_URL_CAP;
    return {
      form: {
        ...form,
        url: next,
        error: overflow ? `That link is longer than ${BRAND.proseName} will follow (${SKILL_IMPORT_URL_CAP} characters) — check you pasted only the link.` : undefined,
      },
      action: "none",
    };
  }
  if (key.type === "enter") {
    if (!form.url.trim()) {
      return { form: { ...form, error: `Paste a link to a SKILL.md file first — ${BRAND.proseName} checks it and shows you a preview before adding anything.` }, action: "none" };
    }
    return { form: { ...form, error: undefined }, action: "done" };
  }
  return { form, action: "none" };
}

export type SkillImportPreviewDecision = "add" | "cancel" | null;

/** Preview keys: y adds (or, on a collision preview, agrees to the
 *  replace re-preview); esc/n/ctrl+c cancels. Enter deliberately
 *  does nothing (untrusted-skill muscle-memory guard). */
export function skillImportPreviewDecision(key: { type: string; text?: string; name?: string }): SkillImportPreviewDecision {
  if (key.type === "escape") return "cancel";
  if (key.type === "ctrl" && key.name === "c") return "cancel";
  if (key.type === "text") {
    const t = (key.text ?? "").trim().toLowerCase();
    if (t === "y") return "add";
    if (t === "n") return "cancel";
  }
  return null;
}

/** The core preview, terminal-sanitised for the TUI confirm step. */
export interface SkillImportPreviewView {
  name: string;
  plainName: string;
  plainSummary: string;
  plainDescription: string;
  plainWhenToUse?: string;
  sourcePlain: string;
  targetPlain: string;
  target: string;
  plainWarnings: string[];
  privateFile: boolean;
  secretCount: number;
  requiresForce: boolean;
  collisionPlain?: string;
  replacesPlain?: string;
  sha256Short: string;
  bytes: number;
  plainBodyPreview: string;
  bodyTruncated: boolean;
  targetDir: string;
}

type SkillImportOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string };

interface SkillImportManagerShape {
  preview(input: unknown): Promise<SkillImportOutcome<{ preview: Record<string, unknown>; token?: string }>>;
  confirm(token: unknown): SkillImportOutcome<{ name: string; message: string; plainMessage: string }>;
  deny(token: unknown): boolean;
}

type SkillImportModule = {
  BoardSkillImportManager?: new (opts: Record<string, unknown>) => SkillImportManagerShape;
};

export interface SkillImportDeps {
  /** Shows the plain-words preview; true = add (or agree to replace
   *  re-preview on a collision), false = cancel. Called twice on the
   *  collision path: collision preview, then force preview. */
  decide: (preview: SkillImportPreviewView) => Promise<boolean>;
  /** Refuse while a turn is running (same rule as Board busy). */
  busy?: () => boolean;
  /** Injectable core for tests; production loads board-skills-import. */
  importer?: () => Promise<SkillImportModule>;
  home?: string;
  bundledDir?: string;
  target?: "user" | "project";
  /** Injectable fetcher (tests: recorded only; production: core default). */
  fetcher?: unknown;
}

export type SkillImportRun =
  | { ok: true; added: boolean; name?: string; message: string }
  | { ok: false; message: string };

function importPreviewView(p: Record<string, unknown>): SkillImportPreviewView {
  const clean = (v: unknown) => sanitizeTerminalText(String(v ?? ""));
  const collision = asRecord(p.collision);
  return {
    name: clean(p.name),
    plainName: clean(p.plainName),
    plainSummary: clean(p.plainSummary)
      .replace("press the add button below", "press y")
      .replace("tick the box only if replacing is what you mean", "press y only if replacing is what you mean"),
    plainDescription: clean(p.plainDescription),
    ...(p.plainWhenToUse ? { plainWhenToUse: clean(p.plainWhenToUse) } : {}),
    sourcePlain: clean(p.sourcePlain).replace(" (advanced mode shows the exact address)", ""),
    targetPlain: clean(p.targetPlain),
    target: clean(p.target),
    plainWarnings: Array.isArray(p.plainWarnings)
      ? p.plainWarnings.map((w) => clean(w).replace("tick the replace box", "press y on the replace preview"))
      : [],
    privateFile: p.privateFile === true,
    secretCount: typeof p.secretCount === "number" ? p.secretCount : 0,
    requiresForce: p.requiresForce === true,
    ...(collision ? { collisionPlain: clean(collision.plain), replacesPlain: clean(collision.replacesPlain) } : {}),
    sha256Short: clean(p.sha256Short),
    bytes: typeof p.bytes === "number" ? p.bytes : 0,
    plainBodyPreview: clean(p.plainBodyPreview),
    bodyTruncated: p.bodyTruncated === true,
    targetDir: clean(p.targetDir),
  };
}

/**
 * One TUI import round-trip: link → Board core preview → explicit
 * `y` → core confirm (collision: `y` → force re-preview → `y` again
 * → confirm). Every refusal/cancel message is terminal-sanitised,
 * never echoes the link back (a credential link stays unprinted),
 * and installs nothing — preview mutates nothing and deny() burns
 * the one-time token on cancel.
 */
export async function importSkillForTui(url: string, cwd: string, deps: SkillImportDeps): Promise<SkillImportRun> {
  const link = url.trim();
  if (!link) {
    return { ok: false, message: `Paste a link to a SKILL.md file first — ${BRAND.proseName} checks it and shows you a preview before adding anything. Nothing was added.` };
  }
  if (link.length > SKILL_IMPORT_URL_CAP) {
    return { ok: false, message: `That link is longer than ${BRAND.proseName} will follow (${SKILL_IMPORT_URL_CAP} characters) — check you pasted only the link. Nothing was added.` };
  }
  const target = deps.target ?? "user";
  return runSkillImport(
    (force) => ({ kind: "url", url: link, target, ...(force ? { force: true } : {}) }),
    "Check the link and try again.",
    cwd,
    deps,
  );
}

async function runSkillImport(
  makeInput: (force: boolean) => Record<string, unknown>,
  retryHint: string,
  cwd: string,
  deps: SkillImportDeps,
): Promise<SkillImportRun> {
  const fail = (message: string): SkillImportRun => ({ ok: false, message: sanitizeTerminalText(message) });
  if (deps.target !== undefined && deps.target !== "user" && deps.target !== "project") {
    return fail("A skill can be added for you in every project, or only for this project — pick user or project. Nothing was added.");
  }
  if (deps.busy?.()) {
    return fail(`${BRAND.proseName} is working on something right now. Let it finish, or stop it first, then add the skill. Nothing was added.`);
  }
  let mod: SkillImportModule;
  try {
    mod = await (deps.importer ?? (() => import("../server/board-skills-import.ts") as Promise<SkillImportModule>))();
  } catch (e) {
    return fail(`skills importer unavailable: ${e instanceof Error ? e.message : String(e)}. Nothing was added.`);
  }
  if (typeof mod.BoardSkillImportManager !== "function") {
    return fail("skills importer unavailable: ra/src/server/board-skills-import.ts has no BoardSkillImportManager export. Nothing was added.");
  }
  const manager = new mod.BoardSkillImportManager({

    cwd,
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}),
    ...(deps.busy ? { busy: deps.busy } : {}),
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    pasteSource: "pasted in the TUI",
  });
  let previewed = await manager.preview(makeInput(false));
  if (!previewed.ok) return fail(previewed.message);
  let view = importPreviewView(previewed.value.preview);
  const ask = async (v: SkillImportPreviewView): Promise<boolean> => {
    try { return await deps.decide(v); } catch { return false; }
  };
  if (view.requiresForce) {
    // Collision: no token exists yet. `y` here only agrees to see the
    // replace preview; the second `y` is the one that installs.
    if (!(await ask(view))) {
      return { ok: true, added: false, message: `kept — nothing was added, and the existing “${view.plainName}” is untouched.` };
    }
    previewed = await manager.preview(makeInput(true));
    if (!previewed.ok) return fail(previewed.message);
    view = importPreviewView(previewed.value.preview);
  }
  if (!previewed.value.token) {
    return fail(`${BRAND.proseName} could not prepare that add for confirmation, so nothing was added. ${retryHint}`);
  }
  if (!(await ask(view))) {
    manager.deny(previewed.value.token);
    return { ok: true, added: false, message: "cancelled — nothing was added." };
  }
  const confirmed = manager.confirm(previewed.value.token);
  if (!confirmed.ok) return fail(confirmed.message);
  return {
    ok: true,
    added: true,
    name: confirmed.value.name,
    message: sanitizeTerminalText(confirmed.value.message),
  };
}

// ---------- TUI "add a skill by pasting" (P9 TUI parity, 2026-12-16) ----------
//
// Board ("Add a skill" paste tab) could add a skill from pasted
// SKILL.md text; the TUI could add from a link but not from text
// someone sent in chat/a forum. `p` in the skills browser and
// `/skills paste [project|user]` open a paste-capture step
// (bracketed-paste event; tab picks personal-vs-project; esc
// cancels) through the EXACT Board import core (preview
// kind:"paste" → one-time token → confirm/deny; provenance
// "pasted in the TUI"): same plain-words preview as link import
// ("pasted by you just now", untrusted + secret warnings redacted,
// collision/replace named, exact folder, short fingerprint),
// collision needs the second explicit replace preview, busy
// refuses, cancel installs nothing and burns the token.
// PROVISIONAL confirm rule: `y` only — enter never adds an
// untrusted skill (same guard as link import/remove); enter in the
// capture step only hands the text to the preview. PROVISIONAL
// landing: read viewer of the added skill. Single-file text only;
// folder/multi-file stays CLI.

/** Paste cap mirrors the core SKILL.md byte cap (IMPORT_CAPS). */
export const SKILL_PASTE_CAP_BYTES = 256 * 1024;

export interface SkillPasteForm {
  text: string;
  target: "user" | "project";
  error?: string;
}

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

export function emptySkillPasteForm(target: "user" | "project" = "user"): SkillPasteForm {
  return { text: "", target };
}

/**
 * One key in the paste-capture step. Pure reducer: a bracketed
 * paste (or typed text) appends with terminal control/escape
 * sequences stripped — they are never stored or echoed raw — and
 * an append that would pass the core SKILL.md byte cap is refused
 * whole with a plain error (never an unbounded buffer, never a
 * silently truncated skill). Backspace deletes, tab flips where
 * the skill would live, enter hands the text to the preview step
 * (empty/whitespace refuses by name), esc/ctrl+c cancels. The
 * capture step itself installs nothing.
 */
export function skillPasteFormKey(
  form: SkillPasteForm,
  key: { type: string; text?: string; name?: string },
): { form: SkillPasteForm; action: "none" | "cancel" | "done" } {
  if (key.type === "escape" || (key.type === "ctrl" && key.name === "c")) {
    return { form, action: "cancel" };
  }
  if (key.type === "tab") {
    return { form: { ...form, target: form.target === "user" ? "project" : "user", error: undefined }, action: "none" };
  }
  if (key.type === "backspace") {
    return { form: { ...form, text: [...form.text].slice(0, -1).join(""), error: undefined }, action: "none" };
  }
  if (key.type === "text" || key.type === "paste") {
    const add = sanitizeTerminalText(key.text ?? "");
    if (!add) return { form, action: "none" };
    if (utf8Bytes(form.text) + utf8Bytes(add) > SKILL_PASTE_CAP_BYTES) {
      return {
        form: {
          ...form,
          error: `That pasted text is bigger than a skill file can be (${SKILL_PASTE_CAP_BYTES.toLocaleString("en-US")} bytes at most) — paste only the one SKILL.md, or add the skill folder from your terminal instead. Nothing was added.`,
        },
        action: "none",
      };
    }
    return { form: { ...form, text: form.text + add, error: undefined }, action: "none" };
  }
  if (key.type === "enter") {
    if (!form.text.trim()) {
      return { form: { ...form, error: `Paste the whole SKILL.md text first — it starts with a small header naming the skill, then the instructions. ${BRAND.proseName} checks it and shows you a preview before adding anything.` }, action: "none" };
    }
    return { form: { ...form, error: undefined }, action: "done" };
  }
  return { form, action: "none" };
}

/**
 * One TUI paste round-trip: pasted text → Board core preview
 * (kind:"paste") → explicit `y` → core confirm (collision: `y` →
 * force re-preview → `y` again → confirm). Control/escape
 * sequences are stripped before the core ever sees the text, the
 * byte cap and empty paste refuse by name before any preview, and
 * every refusal/cancel installs nothing — deny() burns the
 * one-time token on cancel. Non-skill text refuses via the core's
 * own validation, unweakened.
 */
export async function pasteSkillForTui(text: string, cwd: string, deps: SkillImportDeps): Promise<SkillImportRun> {
  const clean = sanitizeTerminalText(text ?? "");
  if (!clean.trim()) {
    return { ok: false, message: "Paste the whole SKILL.md text first — it starts with a small header naming the skill, then the instructions. Nothing was added." };
  }
  if (utf8Bytes(clean) > SKILL_PASTE_CAP_BYTES) {
    return { ok: false, message: `That pasted text is ${utf8Bytes(clean).toLocaleString("en-US")} bytes; a skill file can be at most ${SKILL_PASTE_CAP_BYTES.toLocaleString("en-US")} bytes. Trim it down, or add the skill folder from your terminal instead. Nothing was added.` };
  }
  const target = deps.target ?? "user";
  return runSkillImport(
    (force) => ({ kind: "paste", text: clean, target, ...(force ? { force: true } : {}) }),
    "Check the pasted text and try again.",
    cwd,
    deps,
  );
}

// ---------- TUI skills browser search/filter (P9 TUI parity, 2026-12-16) ----------
//
// Board skills search and the palette could find a skill by words,
// but the TUI `/skills` browser was a plain ↑↓ list — with
// bundled+personal+project skills growing, finding one meant
// scrolling. `/` (or typing a plain letter) opens a filter line:
// plain words, case-insensitive substring match on
// name+description+when-to-use, selection clamps to the matches,
// esc clears the filter before it closes the browser, and
// enter/v/e/d/n/i/p keep working on the filtered selection. Pure
// reducer over the already-loaded list — no new core, no model
// call, the filter never mutates a skill. PROVISIONAL match rule:
// every typed word must appear (multi-word AND, mirroring Board
// search), hyphens/underscores read as spaces, no fuzzy ranking
// (the palette already does fuzzy). PROVISIONAL key layering:
// while the filter line is open, letters are filter text (so
// "review" can be typed); enter applies the filter and returns to
// browsing, where the action keys act on the filtered row; esc
// while typing clears the filter, esc while browsing with a
// filter clears it, esc with no filter closes. Typing a plain
// letter while browsing starts a fresh filter; `/` reopens the
// applied filter for editing.

/** Filter text cap, mirroring the Board skills-search query cap. */
export const SKILL_FILTER_CAP = 200;

export interface SkillBrowserState {
  /** Applied/being-typed filter words (sanitised, capped). */
  filter: string;
  /** True while the filter line owns the keyboard. */
  filtering: boolean;
  /** Index into the filtered matches (never the full list). */
  selected: number;
}

export type SkillBrowserAction =
  | "none" | "close" | "inject" | "view" | "edit" | "remove" | "new" | "import" | "paste";

/**
 * Make raw typed/pasted filter text safe to store and echo:
 * terminal control/escape sequences stripped (never echoed raw),
 * newlines/tabs read as spaces, runs of spaces collapse, capped
 * at SKILL_FILTER_CAP code points.
 */
export function sanitizeSkillFilterText(raw: string): string {
  const clean = sanitizeTerminalText(raw ?? "")
    .replace(/\n/g, " ")
    .replace(/ {2,}/g, " ");
  return [...clean].slice(0, SKILL_FILTER_CAP).join("");
}

const normalizeForFilter = (s: string): string =>
  s.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");

/**
 * Skills matching every word of the filter (case-insensitive
 * substring over name + description + when-to-use). An empty
 * filter matches all. Returns a fresh array; the input list and
 * its skills are never mutated.
 */
export function filterSkills(skills: SkillSummary[], filter: string): SkillSummary[] {
  const terms = normalizeForFilter(sanitizeSkillFilterText(filter)).trim().split(" ").filter(Boolean);
  if (!terms.length) return skills.slice();
  return skills.filter((sk) => {
    const hay = normalizeForFilter(`${sk.name} ${sk.description} ${sk.whenToUse ?? ""}`);
    return terms.every((term) => hay.includes(term));
  });
}

/** Selected skill under a browser state, or undefined at no match. */
export function selectedFilteredSkill(
  state: SkillBrowserState,
  skills: SkillSummary[],
): SkillSummary | undefined {
  const matches = filterSkills(skills, state.filter);
  return matches[Math.max(0, Math.min(state.selected, matches.length - 1))];
}

function clampToMatches(
  skills: SkillSummary[],
  filter: string,
  prevSelected: number,
  prevName?: string,
): number {
  const matches = filterSkills(skills, filter);
  if (!matches.length) return 0;
  if (prevName) {
    const at = matches.findIndex((sk) => sk.name === prevName);
    if (at >= 0) return at;
  }
  return Math.max(0, Math.min(prevSelected, matches.length - 1));
}

/**
 * One key in the skills browser. Pure reducer: returns the next
 * state plus the action the app should run (inject/view/edit/
 * remove carry the filtered skill they act on; new/import/paste
 * work even at no match, so the empty state can teach them).
 * Selection always clamps to the matches; clearing a filter
 * lands selection on the same skill in the full list.
 */
export function skillBrowserKey(
  state: SkillBrowserState,
  skills: SkillSummary[],
  key: { type: string; text?: string; name?: string },
): { state: SkillBrowserState; action: SkillBrowserAction; skill?: SkillSummary } {
  const matches = filterSkills(skills, state.filter);
  const selected = Math.max(0, Math.min(state.selected, Math.max(0, matches.length - 1)));
  const current = matches[selected];
  const cur: SkillBrowserState = { filter: state.filter, filtering: state.filtering, selected };
  const none = (next: SkillBrowserState = cur) => ({ state: next, action: "none" as const });

  if (key.type === "ctrl" && key.name === "c") return { state: cur, action: "close" };

  const cleared = (): SkillBrowserState => ({
    filter: "",
    filtering: false,
    selected: current ? Math.max(0, skills.findIndex((sk) => sk.name === current.name)) : clampToMatches(skills, "", selected),
  });

  if (cur.filtering) {
    if (key.type === "escape") return none(cleared());
    if (key.type === "enter") return none({ ...cur, filtering: false });
    if (key.type === "up") return none({ ...cur, selected: Math.max(0, selected - 1) });
    if (key.type === "down") return none({ ...cur, selected: Math.min(Math.max(0, matches.length - 1), selected + 1) });
    if (key.type === "ctrl" && key.name === "u") {
      return none({ filter: "", filtering: true, selected: clampToMatches(skills, "", selected, current?.name) });
    }
    if (key.type === "backspace") {
      const filter = [...cur.filter].slice(0, -1).join("");
      return none({ filter, filtering: true, selected: clampToMatches(skills, filter, selected, current?.name) });
    }
    if (key.type === "text" || key.type === "paste") {
      const add = sanitizeSkillFilterText(key.text ?? "");
      if (!add) return none();
      const filter = sanitizeSkillFilterText(cur.filter + add);
      return none({ filter, filtering: true, selected: clampToMatches(skills, filter, selected, current?.name) });
    }
    return none();
  }

  // Browsing (a filter may be applied): action keys act on the
  // filtered selection; esc clears an applied filter first.
  if (key.type === "escape") {
    return cur.filter ? none(cleared()) : { state: cur, action: "close" };
  }
  if (key.type === "up") return none({ ...cur, selected: Math.max(0, selected - 1) });
  if (key.type === "down") return none({ ...cur, selected: Math.min(Math.max(0, matches.length - 1), selected + 1) });
  if (key.type === "enter") {
    return current ? { state: cur, action: "inject", skill: current } : none();
  }
  if (key.type === "right") {
    return current ? { state: cur, action: "view", skill: current } : none();
  }
  if (key.type === "backspace" && cur.filter) {
    const filter = [...cur.filter].slice(0, -1).join("");
    return none({ filter, filtering: true, selected: clampToMatches(skills, filter, selected, current?.name) });
  }
  if (key.type === "text" || key.type === "paste") {
    const raw = key.text ?? "";
    const single = raw.trim().toLowerCase();
    if (key.type === "text" && raw.trim() === "/") return none({ ...cur, filtering: true });
    if (key.type === "text" && single.length === 1) {
      if (single === "v") return current ? { state: cur, action: "view", skill: current } : none();
      if (single === "e") return current ? { state: cur, action: "edit", skill: current } : none();
      if (single === "d") return current ? { state: cur, action: "remove", skill: current } : none();
      if (single === "n") return { state: cur, action: "new" };
      if (single === "i") return { state: cur, action: "import" };
      if (single === "p") return { state: cur, action: "paste" };
    }
    // Any other plain typing (or a paste) starts a fresh filter.
    const filter = sanitizeSkillFilterText(raw).trimStart();
    if (!filter.trim()) return none();
    return none({ filter, filtering: true, selected: clampToMatches(skills, filter, selected, current?.name) });
  }
  return none();
}
