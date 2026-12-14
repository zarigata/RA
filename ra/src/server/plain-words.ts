// Plain words for starter mode (P9 queue: starter transcript meta).
// Starter surfaces never show a raw filesystem path or an ISO date:
// a conversation is "in bakery · yesterday · 4 messages", not
// "/home/someone/projects/bakery · 2026-12-12". Advanced mode keeps
// the raw path and raw timestamps — these helpers only shape the
// starter copy, they never hide data from advanced.
//
// Honesty rules (P7): the project name is the real folder name
// (verbatim, capped), a home folder is called "your home folder"
// (the username segment is never shown), a secret-looking folder
// name is called "a private folder", and a missing/root path says
// "no project folder" instead of inventing one. Date words are
// calendar-day words against an explicit `now` so tests pin them;
// older than a month falls back to a plain date, never fake
// precision.

import { homedir } from "node:os";

/** Longest folder name shown in starter copy before an ellipsis. */
export const PLAIN_PROJECT_NAME_CAP = 48;

const SECRET_SEGMENT =
  /(api[-_]?key|secret|token|password|passwd|credential|private[-_]?key)/i;
const SECRET_PREFIX = /^(sk-|ghp_|github_pat_|xox[bap]-|AKIA)/;
const LONG_TOKEN = /^[A-Za-z0-9+/=_-]{32,}$/;

function looksSecret(segment: string): boolean {
  if (SECRET_SEGMENT.test(segment) || SECRET_PREFIX.test(segment)) return true;
  if (/^\.env($|\.)/.test(segment)) return true;
  // A long unbroken token with both letters and digits reads as a
  // key/id, not a folder a person named.
  return LONG_TOKEN.test(segment) && /[0-9]/.test(segment) && /[A-Za-z]/.test(segment);
}

/** Split a path on either separator, dropping empty segments. */
function segmentsOf(path: string): string[] {
  return path.split(/[\\/]+/).filter((s) => s.length > 0);
}

function cleanName(segment: string): string {
  // Control characters never reach the page; the rest is verbatim.
  // eslint-disable-next-line no-control-regex
  const flat = segment.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (flat.length <= PLAIN_PROJECT_NAME_CAP) return flat;
  return `${flat.slice(0, PLAIN_PROJECT_NAME_CAP - 1).trimEnd()}…`;
}

/**
 * Plain project name for a session cwd: the folder's own name, or
 * an honest stand-in ("your home folder", "a private folder",
 * "no project folder") when showing the name would leak a username
 * or a secret, or when there is no folder to name.
 */
export function plainProjectName(cwd: unknown, home: string = homedir()): string {
  if (typeof cwd !== "string") return "no project folder";
  const raw = cwd.trim();
  if (!raw || raw === "." || raw === "..") return "no project folder";
  if (raw === "~") return "your home folder";

  const segs = segmentsOf(raw);
  if (!segs.length) return "no project folder"; // "/" or "///"
  // A bare drive ("C:", "C:\") is a root, not a project.
  if (segs.length === 1 && /^[A-Za-z]:$/.test(segs[0]!)) return "no project folder";
  if (segs.length === 1 && segs[0] === "~") return "your home folder";

  // The home folder itself, however it was spelled: exact home path,
  // or /home/<user> / /Users/<user> / C:\Users\<user> — the username
  // segment is never the starter label.
  const homeSegs = segmentsOf(home);
  const isHome =
    homeSegs.length > 0 &&
    segs.length === homeSegs.length &&
    segs.every((s, i) => s === homeSegs[i]);
  if (isHome) return "your home folder";
  if (
    (segs.length === 2 && (segs[0] === "home" || segs[0] === "Users")) ||
    (segs.length === 3 && /^[A-Za-z]:$/.test(segs[0]!) && segs[1] === "Users")
  ) {
    return "your home folder";
  }

  const name = cleanName(segs[segs.length - 1]!);
  if (!name || name === "." || name === "..") return "no project folder";
  if (looksSecret(name)) return "a private folder";
  return name;
}

/** "in bakery" / "in your home folder" / "no project folder". */
export function plainProjectLabel(cwd: unknown, home: string = homedir()): string {
  const name = plainProjectName(cwd, home);
  return name === "no project folder" ? name : `in ${name}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Plain calendar date, e.g. "3 Nov 2026" (local time). */
export function plainDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Date words against an explicit `now`: today / yesterday /
 * N days ago / a week ago / N weeks ago, then a plain date once
 * relative words stop being clearer than the date itself.
 * Missing/invalid timestamps say so; a near-future timestamp
 * (clock skew) reads "today", a far-future one shows its date.
 */
export function plainWhen(ts: unknown, now: number): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "no date saved";
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / 86_400_000);
  if (days < 0) return days >= -1 ? "today" : plainDate(ts);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "a week ago" : `${weeks} weeks ago`;
  }
  return plainDate(ts);
}

/** Plain clock time, e.g. "2:32 pm" (local, 12-hour). */
export function plainClockTime(ts: number): string {
  const d = new Date(ts);
  const h24 = d.getHours();
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(d.getMinutes()).padStart(2, "0")} ${h24 < 12 ? "am" : "pm"}`;
}

/**
 * Message-head time words: "today at 2:32 pm", "yesterday at
 * 9:05 am", "3 days ago at ...", older = plain date + time.
 * Invalid says "no time saved"; near-future skew reads today,
 * far-future shows its date (same honesty rule as plainWhen).
 */
export function plainMessageWhen(ts: unknown, now: number): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "no time saved";
  const day = plainWhen(ts, now);
  return `${day} at ${plainClockTime(ts)}`;
}

/** Real word count of a message body (whitespace-separated tokens). */
export function countWords(content: string): number {
  const t = content.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Message-head length words from the real word count. */
export function plainMessageLength(words: unknown): string {
  if (typeof words !== "number" || !Number.isFinite(words) || words <= 0) return "empty message";
  const n = Math.floor(words);
  if (n === 1) return "1 word";
  return `${n.toLocaleString("en-US")} words`;
}

export interface StarterConversationShape {
  cwd?: unknown;
  created?: unknown;
  updated?: unknown;
  messages: number;
  preview?: string;
}

/** Starter meta line: "in bakery · yesterday · 4 messages". */
export function starterConversationMeta(
  s: StarterConversationShape,
  now: number,
  home: string = homedir(),
): string {
  const when = plainWhen(s.updated ?? s.created, now);
  return `${plainProjectLabel(s.cwd, home)} · ${when} · ${s.messages} message${s.messages === 1 ? "" : "s"}`;
}

/**
 * Starter title: the first words the user asked, or a plain
 * stand-in naming the project — never the raw path.
 */
export function starterConversationTitle(
  s: Pick<StarterConversationShape, "cwd" | "preview">,
  home: string = homedir(),
): string {
  if (s.preview) return s.preview;
  const label = plainProjectLabel(s.cwd, home);
  return label === "no project folder" ? "A past conversation" : `Conversation ${label}`;
}

/**
 * Starter "Recent work" title: a real task title verbatim, but a
 * path-like title (session-seeded rows carry the cwd) becomes
 * plain project words — starter never shows a raw path.
 */
export function plainTaskTitle(title: unknown, home: string = homedir()): string {
  if (typeof title !== "string" || !title.trim()) return "Saved work";
  const t = title.trim();
  const pathLike =
    t.startsWith("/") || t.startsWith("~/") || t.startsWith("~\\") ||
    /^[A-Za-z]:[\\/]/.test(t) || (!/\s/.test(t) && t.includes("/"));
  if (!pathLike) return t;
  const label = plainProjectLabel(t, home);
  return label === "no project folder" ? "Saved work" : `Work ${label}`;
}

const PRIVATE_FILE =
  /^(id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|.*\.(pem|key|p12|pfx))$/i;

/**
 * Starter file name: the file's own name only, never its folder
 * path (which can carry a username or a secret-looking segment).
 * Secret-looking names (.env, *token*, key files, long key-like
 * tokens) read "a private file"; missing/empty/control-only input
 * reads "a file" instead of inventing a name.
 */
export function plainFileName(file: unknown): string {
  if (typeof file !== "string") return "a file";
  const segs = segmentsOf(file.trim());
  if (!segs.length) return "a file";
  const name = cleanName(segs[segs.length - 1]!);
  if (!name || name === "." || name === "..") return "a file";
  if (looksSecret(name) || PRIVATE_FILE.test(name)) return "a private file";
  return name;
}

/**
 * Starter file list: up to `max` plain file names, then an honest
 * "and N more" for the rest. Non-array input is an empty list.
 */
export function plainFileList(files: unknown, max = 4): string {
  if (!Array.isArray(files) || !files.length) return "";
  const shown = files.slice(0, Math.max(0, max)).map(plainFileName);
  const rest = files.length - shown.length;
  return rest > 0 ? `${shown.join(", ")}, and ${rest} more` : shown.join(", ");
}

/**
 * Starter label for one path inside an approval request: the file
 * name plus its plain folder ("index.html in bakery"), so the
 * decision stays informed without the full path or username.
 * Secret-looking files read "a private file" — the caller adds an
 * explicit warning (see plainApprovalText). A file directly in a
 * home folder says so; a root-level file is just its name.
 */
export function plainPathLabel(file: unknown, home: string = homedir()): string {
  if (typeof file !== "string") return "a file";
  const segs = segmentsOf(file.trim());
  if (!segs.length) return "a file";
  const name = plainFileName(file);
  if (name === "a private file" || name === "a file") return name;
  if (segs.length < 2) return name;
  const parent = segs[segs.length - 2]!;
  // Directly inside a home folder: never show the username segment.
  const homeSegs = segmentsOf(home);
  const parentPath = segs.slice(0, -1);
  const inHome =
    (homeSegs.length > 0 && parentPath.length === homeSegs.length &&
      parentPath.every((s, i) => s === homeSegs[i])) ||
    (parentPath.length === 2 && (parentPath[0] === "home" || parentPath[0] === "Users")) ||
    (parentPath.length === 3 && /^[A-Za-z]:$/.test(parentPath[0]!) && parentPath[1] === "Users") ||
    parent === "~";
  if (inHome) return `${name} in your home folder`;
  // Root / drive / system parents add no decision value.
  if (/^[A-Za-z]:$/.test(parent) || parent === "home" || parent === "Users" || parent === ".") return name;
  const folder = cleanName(parent);
  if (!folder || folder === "..") return name;
  if (looksSecret(folder)) return `${name} in a private folder`;
  return `${name} in ${folder}`;
}

export interface PlainApprovalText {
  text: string;
  /** True when a secret-looking file is named — UI must warn. */
  privateFile: boolean;
}

// Path-like tokens inside approval summary/detail/diff text:
// windows (C:\...), home (~/...), absolute unix (/a/b), and
// relative paths with a slash (src/app.ts). URLs are left alone
// (the lookbehind refuses a preceding word char, dot, or slash,
// so "https://host/x" never matches from its second slash).
const PATH_TOKEN =
  /(?<![\w./\\-])(?:[A-Za-z]:[\\/][^\s"'`<>()[\]{}]+|~[\\/][^\s"'`<>()[\]{}]+|\/(?:[\w.@+~-]+\/)+[\w.@+~-]*|(?:[\w.@+~-]+\/)+[\w.@+~-]+)/g;
// Bare secret-looking file names with no folder part.
const BARE_PRIVATE =
  /(?<![\w./\\-])(\.env(?:\.[\w-]+)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[\w.-]+\.(?:pem|key|p12|pfx))(?![\w-])/gi;

/**
 * Starter approval text: every path token becomes its plain label
 * (plainPathLabel), bare secret file names become "a private
 * file", and privateFile flags that a warning must be shown.
 * Commands and diff content otherwise stay verbatim (redacted
 * upstream) — the starter decision must stay informed; advanced
 * keeps the raw text.
 */
export function plainApprovalText(text: unknown, home: string = homedir()): PlainApprovalText {
  if (typeof text !== "string") return { text: "", privateFile: false };
  let privateFile = false;
  const label = (token: string): string => {
    // Keep trailing sentence punctuation outside the label.
    const trail = token.match(/[.,;:!?]+$/)?.[0] ?? "";
    const core = trail ? token.slice(0, -trail.length) : token;
    if (!core) return token;
    // A lone relative "a/b" with no file extension is usually
    // prose or code ("and/or", "1/2"), not a path — leave it.
    const relative = !/^(?:[A-Za-z]:[\\/]|~[\\/]|\/)/.test(core);
    if (relative) {
      const parts = core.split(/[\\/]+/).filter(Boolean);
      if (parts.length < 3 && !parts[parts.length - 1]!.includes(".")) return token;
    }
    const plain = plainPathLabel(core, home);
    if (plain === "a private file") privateFile = true;
    return plain + trail;
  };
  const noPaths = text.replace(PATH_TOKEN, label);
  const out = noPaths.replace(BARE_PRIVATE, () => {
    privateFile = true;
    return "a private file";
  });
  return { text: out, privateFile };
}

/**
 * Starter message text (refusals, result warnings): web addresses
 * become site words only (never the path/query, which can carry a
 * signed token), then path tokens / bare secret file names go
 * through plainApprovalText. Advanced keeps the raw message.
 */
export function plainMessageText(text: unknown, home: string = homedir()): PlainApprovalText {
  if (typeof text !== "string") return { text: "", privateFile: false };
  const noUrls = text.replace(/https?:\/\/[^\s"'`<>()[\]{}]+/gi, (url) => {
    const trail = url.match(/[.,;:!?]+$/)?.[0] ?? "";
    const core = trail ? url.slice(0, -trail.length) : url;
    return plainImportedSource(core, home).text + trail;
  });
  return plainApprovalText(noUrls, home);
}

/**
 * Starter workflow progress line: the runner's only progress
 * vocabulary is "wave: <step-id>, ..." (scheduler jargon) — starter
 * reads "Working on steps: a, b" (step ids are the author's own
 * names, capped with an honest "and N more"). Any other line goes
 * through plainApprovalText so a path in it can never leak raw.
 */
export function plainProgressLine(line: unknown, home: string = homedir()): PlainApprovalText {
  if (typeof line !== "string") return { text: "", privateFile: false };
  const wave = line.match(/^wave:\s*(.+)$/);
  if (wave) {
    const ids = wave[1]!.split(",").map((s) => cleanName(s)).filter(Boolean);
    if (ids.length) {
      const shown = ids.slice(0, 4);
      const rest = ids.length - shown.length;
      return {
        text: `Working on step${ids.length === 1 ? "" : "s"}: ${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`,
        privateFile: false,
      };
    }
  }
  return plainApprovalText(line, home);
}

/**
 * Starter label for where an imported skill came from: a web page
 * is named by its site only (never the URL path/query, which can
 * carry a signed token), a paste says so, and a folder/file on
 * this computer is named in plain words (never the full path or
 * username; secret-looking → "a private file" + warning flag).
 */
export function plainImportedSource(source: unknown, home: string = homedir()): PlainApprovalText {
  if (typeof source !== "string" || !source.trim()) return { text: "somewhere on this computer", privateFile: false };
  const raw = source.trim();
  if (/^pasted\b/i.test(raw)) return { text: "pasted by you in the Board", privateFile: false };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const host = new URL(raw).hostname;
      if (host) return { text: `a web page at ${cleanName(host)}`, privateFile: false };
    } catch { /* fall through to plain words */ }
    return { text: "a web page", privateFile: false };
  }
  const label = plainPathLabel(raw, home);
  if (label === "a private file") return { text: "a private file on this computer", privateFile: true };
  if (label === "a file") return { text: "somewhere on this computer", privateFile: false };
  return { text: `${label} on this computer`, privateFile: false };
}

const TAMPER_REASONS: Array<[RegExp, string]> = [
  [/\(changed since import\)$/, "changed since you imported it"],
  [/\(missing since import\)$/, "is missing since you imported it"],
  [/\(unreadable since import\)$/, "could not be read since you imported it"],
  [/\(added after import\)$/, "was added after you imported it"],
];

/**
 * Starter tamper line: provenance entries are "<relpath> (<reason>
 * since import)" — starter names the plain file and the reason in
 * plain words; an unrecognised entry goes through
 * plainApprovalText so no path leaks raw.
 */
export function plainTampered(entry: unknown, home: string = homedir()): PlainApprovalText {
  if (typeof entry !== "string" || !entry.trim()) return { text: "a file changed since you imported it", privateFile: false };
  const raw = entry.trim();
  for (const [re, words] of TAMPER_REASONS) {
    if (re.test(raw)) {
      const file = raw.replace(re, "").trim();
      const name = plainFileName(file);
      return { text: `${name} ${words}`, privateFile: name === "a private file" };
    }
  }
  return plainApprovalText(raw, home);
}
