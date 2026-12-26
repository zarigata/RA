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
import { BRAND } from "../brand.ts";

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

/** Split a path on either separator, dropping empty segments.
 *  A junk home/cwd from a record on disk reads as no segments,
 *  never a crash (W1-m entry bounds, 2026-12-23). */
function segmentsOf(path: unknown): string[] {
  if (typeof path !== "string") return [];
  return path.split(/[\\/]+/).filter((s) => s.length > 0);
}

/** Epoch ms a Date can actually hold (mirrors saneEpochMs in
 *  bounded-json.ts); beyond it every field reads NaN. */
function saneTs(ts: unknown): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0 && ts <= 8.64e15;
}

/** Field read that survives null/junk records and throwing getters. */
function safeField(rec: unknown, key: string): unknown {
  if (!rec || typeof rec !== "object") return undefined;
  try { return (rec as Record<string, unknown>)[key]; } catch { return undefined; }
}

/** Longest starter title/preview shown before an ellipsis. */
export const PLAIN_TITLE_CAP = 240;

function capTitle(t: string): string {
  return t.length > PLAIN_TITLE_CAP
    ? `${t.slice(0, PLAIN_TITLE_CAP - 1).trimEnd()}…`
    : t;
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
  if (!saneTs(ts)) return "no date saved";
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
  if (!saneTs(ts)) return "no date saved";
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
  if (!saneTs(ts)) return "no time saved";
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
  if (!saneTs(ts)) return "no time saved";
  const day = plainWhen(ts, now);
  return `${day} at ${plainClockTime(ts)}`;
}

/** Real word count of a message body (whitespace-separated tokens). */
export function countWords(content: unknown): number {
  if (typeof content !== "string") return 0;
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
  const when = plainWhen(safeField(s, "updated") ?? safeField(s, "created"), now);
  const rawCount = safeField(s, "messages");
  const count =
    typeof rawCount === "number" && Number.isFinite(rawCount) &&
    rawCount >= 0 && rawCount <= 10_000_000
      ? Math.floor(rawCount)
      : null;
  const messageCount = count === null
    ? "messages not counted"
    : `${count.toLocaleString("en-US")} message${count === 1 ? "" : "s"}`;
  return `${plainProjectLabel(safeField(s, "cwd"), home)} · ${when} · ${messageCount}`;
}

/**
 * Starter title: the first words the user asked, or a plain
 * stand-in naming the project — never the raw path.
 */
export function starterConversationTitle(
  s: Pick<StarterConversationShape, "cwd" | "preview">,
  home: string = homedir(),
): string {
  const preview = safeField(s, "preview");
  if (typeof preview === "string" && preview.trim()) return capTitle(preview.trim());
  const label = plainProjectLabel(safeField(s, "cwd"), home);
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
  if (!pathLike) return capTitle(t);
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

export interface PlainWriteScope {
  text: string;
  /** True when a secret-looking place is in scope — UI must warn. */
  privateFile: boolean;
}

// Starter write-scope kinds: [singular, plural]. A scope is only
// ever described by what kind of thing it is — never its file or
// folder name, extension, placeholder or path.
const WRITE_KINDS: Record<string, [string, string]> = {
  private: ["private file", "private files"],
  decided: ["place decided when it runs", "places decided when they run"],
  code: ["code file", "code files"],
  check: ["automatic-check file", "automatic-check files"],
  web: ["web page file", "web page files"],
  picture: ["picture file", "picture files"],
  media: ["sound or video file", "sound or video files"],
  text: ["text file", "text files"],
  data: ["data file", "data files"],
  settings: ["settings file", "settings files"],
  file: ["file", "files"],
  "code-folder": ["code folder", "code folders"],
  "check-folder": ["automatic-check folder", "automatic-check folders"],
  "text-folder": ["writing folder", "writing folders"],
  "assets-folder": ["pictures-and-sounds folder", "pictures-and-sounds folders"],
  "helpers-folder": ["saved-helpers folder", "saved-helpers folders"],
  "workflows-folder": ["saved-workflows folder", "saved-workflows folders"],
  "settings-folder": ["settings folder", "settings folders"],
  "data-folder": ["data folder", "data folders"],
  folder: ["folder in your project", "folders in your project"],
  "outside-folder": ["folder outside your project", "folders outside your project"],
  "home-folder": ["your home folder", "your home folder"],
  "project-folder": ["your whole project folder", "your whole project folder"],
  "whole-computer": ["a folder covering the whole computer", "a folder covering the whole computer"],
};

const WRITE_EXT_KIND: Record<string, string> = {};
for (const [kind, exts] of Object.entries({
  code: "ts tsx js jsx mjs cjs py rb go rs java c h cpp hpp cc cs php swift kt kts sh bash zsh ps1 lua gd pl r scala hs ex erl clj vue svelte",
  web: "html htm css scss sass less",
  picture: "png jpg jpeg gif svg webp ico bmp avif",
  media: "mp3 wav ogg flac m4a mp4 webm mov mkv",
  text: "md mdx txt rst doc docx pdf rtf tex",
  data: "json jsonl csv tsv xml sql db sqlite parquet",
  settings: "toml yaml yml ini cfg conf properties lock",
})) {
  for (const ext of exts.split(" ")) WRITE_EXT_KIND[ext] = kind;
}

const WRITE_FOLDER_KIND: Record<string, string> = {
  src: "code-folder", source: "code-folder", lib: "code-folder",
  tests: "check-folder", test: "check-folder", __tests__: "check-folder", spec: "check-folder",
  docs: "text-folder", doc: "text-folder", documentation: "text-folder",
  assets: "assets-folder", public: "assets-folder", static: "assets-folder",
  images: "assets-folder", media: "assets-folder",
  scripts: "helpers-folder", tools: "helpers-folder", bin: "helpers-folder",
  workflows: "workflows-folder",
  config: "settings-folder", configs: "settings-folder", ".config": "settings-folder",
  data: "data-folder",
};

const EXTENSIONLESS_FILES = new Set([
  "makefile", "dockerfile", "license", "licence", "readme", "changelog",
  "gemfile", "rakefile", "justfile", "procfile", "vagrantfile", "brewfile",
  ".gitignore", ".gitattributes", ".editorconfig",
]);

/** Classify one declared write scope into a starter kind key. */
function writeScopeKind(scope: string, home: string): string {
  const raw = scope.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!raw) return "folder";
  if (raw === "." || raw === "./") return "project-folder";
  if (raw === "~" || raw === "~/") return "home-folder";
  if (raw === "/" || /^[A-Za-z]:[\\/]?$/.test(raw)) return "whole-computer";
  const segs = segmentsOf(raw);
  if (!segs.length) return "folder";
  // Secret-looking anywhere in the scope (a private folder counts):
  // the warning must flag it, never name it.
  const secret = segs.some((s) =>
    looksSecret(s) || PRIVATE_FILE.test(s) ||
    [".ssh", ".aws", ".gnupg"].includes(s.toLowerCase()));
  if (secret) return "private";
  // A placeholder ({index}, {input.fixFile}, ${…}) means the exact
  // place is only named when the plan runs — say exactly that.
  if (/\{[^}]*\}/.test(raw)) return "decided";
  const last = segs[segs.length - 1]!;
  const outside =
    segs.includes("..") || raw.startsWith("/") || raw.startsWith("~/") ||
    raw.startsWith("~\\") || /^[A-Za-z]:[\\/]/.test(raw);
  const homeSegs = segmentsOf(home);
  if (homeSegs.length && segs.length === homeSegs.length &&
      segs.every((s, i) => s === homeSegs[i])) return "home-folder";
  const lower = last.toLowerCase();
  const isFolder =
    /[\\/]$/.test(raw) || last.includes("*") || last === ".." ||
    (!last.includes(".") && !EXTENSIONLESS_FILES.has(lower));
  if (isFolder) {
    const roleSeg = last.includes("*")
      ? [...segs.slice(0, -1)].reverse().find((s) => !s.includes("*"))
      : last;
    const role = roleSeg ? WRITE_FOLDER_KIND[roleSeg.toLowerCase()] : undefined;
    if (role) return role;
    return outside ? "outside-folder" : "folder";
  }
  if (/\.(test|spec)\.[^.]+$/i.test(last) || /_test\.[^.]+$/i.test(last)) return "check";
  if (EXTENSIONLESS_FILES.has(lower)) return lower.startsWith(".") ? "settings" : "file";
  const ext = lower.split(".").pop()!.replace(/[^a-z0-9]/g, "");
  return WRITE_EXT_KIND[ext] ?? "file";
}

/**
 * Starter write scope: what kind of places a plan may change and
 * how many ("1 code file, 1 automatic-check file, and 1 place
 * decided when it runs") — never a raw file/folder name, extension,
 * placeholder, path, username or secret value. Private places are
 * named first and flag `privateFile`. Duplicates count once; at
 * most four kinds are listed, the rest is an honest "and N more
 * places". Non-array/empty input reads as no places.
 */
export function plainWriteScope(writes: unknown, home: string = homedir()): PlainWriteScope {
  if (!Array.isArray(writes)) return { text: "", privateFile: false };
  const unique = [...new Set(writes.filter((w): w is string => typeof w === "string"))];
  if (!unique.length) return { text: "", privateFile: false };
  const counts = new Map<string, number>();
  for (const scope of unique.slice(0, 500)) {
    const kind = writeScopeKind(scope, home);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const overflow = unique.length - Math.min(unique.length, 500);
  // Private first (the decision-relevant fact), then first-seen.
  const kinds = [...counts.keys()].sort((a, b) =>
    a === "private" ? -1 : b === "private" ? 1 : 0);
  const shown = kinds.slice(0, 4);
  const restPlaces =
    kinds.slice(4).reduce((n, k) => n + counts.get(k)!, 0) + overflow;
  const parts = shown.map((kind) => {
    const n = counts.get(kind)!;
    const [one, many] = WRITE_KINDS[kind]!;
    return n === 1 && (one.startsWith("your ") || one.startsWith("a folder covering"))
      ? one
      : `${n} ${n === 1 ? one : many}`;
  });
  if (restPlaces > 0) parts.push(`${restPlaces} more place${restPlaces === 1 ? "" : "s"}`);
  const text = parts.length === 1
    ? parts[0]!
    : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
  return { text, privateFile: counts.has("private") };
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

// Bare secret-name words in prose ("api_key", "access_token",
// "OPENAI_API_KEY") and any value written after one. Starter reads
// plain words ("private key", "private pass"; "password" is already
// plain) and a written value is hidden — author/model text reaching
// plain surfaces is not always redacted upstream, so this is the
// last line. PROVISIONAL phrasing — director eyeball is the craft
// gate. Advanced keeps the exact raw text.
// Known-provider / common-scope lowercase env names
// ("openai_api_key", "session_token") are names, not stated
// values: they read plain like their uppercase forms. A
// stated plain compound ("correcthorse_api_key") still
// hides. PROVISIONAL list — director eyeball is the gate.
const SECRET_ENV_PREFIX =
  "openai|open_ai|anthropic|google|github|gitlab|bitbucket|aws|azure|gcp|" +
  "slack|discord|stripe|paypal|twilio|sendgrid|mailgun|firebase|supabase|" +
  "vercel|netlify|docker|npm|pypi|huggingface|cohere|mistral|groq|" +
  "replicate|stability|elevenlabs|deepseek|qwen|kimi|minimax|glm|" +
  "session|csrf|xsrf|jwt|oauth|service|app|server|database|db|smtp|" +
  "mail|email|ftp|ssh|wifi|network|gateway|proxy|" +
  "shop|store|bakery|cafe|office|school|clinic|hotel|restaurant|bank|" +
  "farm|garden|kitchen|studio|workshop|company|business|team|family|" +
  "home|house|main|work|admin|user|login|account|system|default|master";
const SECRET_ENV_PREFIX_WORD = new RegExp(`^(?:${SECRET_ENV_PREFIX})$`, "i");
const SECRET_COMPOUND_FOLLOWER =
  "manager|limit|budget|count|usage|policy|reset|field|input|box|screen|" +
  "page|strength|length|expiry|expiration|requirements?|rules?|settings?|" +
  "options?|vault|generator|checker|support|authentication|entry|updates?|" +
  "verification|confirmation|rotation|management|history|recovery|security|tips?";
type SecretNameSwap = [RegExp, string | ((...args: string[]) => string)];
const SECRET_ENV_NAME_WORDS: SecretNameSwap[] = [];
for (const [names, words] of [
  ["api_keys|private_keys|secret_keys|client_secrets", "private keys"],
  ["api_key|private_key|secret_key|client_secret|secret", "private key"],
  ["access_tokens|auth_tokens|refresh_tokens|tokens", "private passes"],
  ["access_token|auth_token|refresh_token|token", "private pass"],
  ["passwords", "passwords"],
  ["password|passwd", "password"],
] as const) {
  // A compound follower stays a plain word after the name
  // ("openai_api_key_manager" -> "private key manager").
  const tail = `(?:_[a-z0-9]+)*_(?:${names})(?:_(${SECRET_COMPOUND_FOLLOWER}))?` +
    `(?![\\w/\\\\-])(?!\\.[A-Za-z0-9])`;
  SECRET_ENV_NAME_WORDS.push(
    [new RegExp(`(?<![\\w/\\\\-])(my|your|our|the)_(?:${SECRET_ENV_PREFIX})${tail}`, "gi"),
     (_m: string, poss: string, follower?: string) =>
       `${poss} ${words}${follower ? ` ${follower.toLowerCase()}` : ""}`],
    [new RegExp(`(?<![\\w/\\\\-]|\\(hidden\\)_)(?:${SECRET_ENV_PREFIX})${tail}`, "gi"),
     (_m: string, follower?: string) =>
       `${words}${follower ? ` ${follower.toLowerCase()}` : ""}`],
  );
  // Bare compound name with a follower ("api_key_manager");
  // bare "password_manager"/"token_manager" stay as pinned.
  if (/^(?:api|private|secret|client|access|auth|refresh)/.test(names)) {
    SECRET_ENV_NAME_WORDS.push(
      [new RegExp(`(?<![\\w/\\\\-])(?:${names})_(${SECRET_COMPOUND_FOLLOWER})` +
        `(?![\\w/\\\\-])(?!\\.[A-Za-z0-9])`, "gi"),
       (_m: string, follower: string) => `${words} ${follower.toLowerCase()}`]);
  }
}
const SECRET_NAME_WORDS: SecretNameSwap[] = [
  [/(?<![\w/\\-])\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|PRIVATE_KEY|SECRET_KEY)(?:_(MANAGER|LIMIT|BUDGET|COUNT|USAGE|POLICY|RESET|FIELD|INPUT|BOX|SCREEN|PAGE|STRENGTH|LENGTH|EXPIRY|EXPIRATION|REQUIREMENTS?|RULES?|SETTINGS?|OPTIONS?|VAULT|GENERATOR|CHECKER|SUPPORT|AUTHENTICATION|ENTRY|UPDATES?|VERIFICATION|CONFIRMATION|ROTATION|MANAGEMENT|HISTORY|RECOVERY|SECURITY|TIPS?))?\b(?![\w/\\-])(?!\.[A-Za-z0-9])/g,
    (_m: string, follower?: string) => `private key${follower ? ` ${follower.toLowerCase()}` : ""}`],
  [/(?<![\w/\\-])\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|TOKEN)(?:_(MANAGER|LIMIT|BUDGET|COUNT|USAGE|POLICY|RESET|FIELD|INPUT|BOX|SCREEN|PAGE|STRENGTH|LENGTH|EXPIRY|EXPIRATION|REQUIREMENTS?|RULES?|SETTINGS?|OPTIONS?|VAULT|GENERATOR|CHECKER|SUPPORT|AUTHENTICATION|ENTRY|UPDATES?|VERIFICATION|CONFIRMATION|ROTATION|MANAGEMENT|HISTORY|RECOVERY|SECURITY|TIPS?))?\b(?![\w/\\-])(?!\.[A-Za-z0-9])/g,
    (_m: string, follower?: string) => `private pass${follower ? ` ${follower.toLowerCase()}` : ""}`],
  [/(?<![\w/\\-])\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:CLIENT_SECRET|SECRET)(?:_(MANAGER|LIMIT|BUDGET|COUNT|USAGE|POLICY|RESET|FIELD|INPUT|BOX|SCREEN|PAGE|STRENGTH|LENGTH|EXPIRY|EXPIRATION|REQUIREMENTS?|RULES?|SETTINGS?|OPTIONS?|VAULT|GENERATOR|CHECKER|SUPPORT|AUTHENTICATION|ENTRY|UPDATES?|VERIFICATION|CONFIRMATION|ROTATION|MANAGEMENT|HISTORY|RECOVERY|SECURITY|TIPS?))?\b(?![\w/\\-])(?!\.[A-Za-z0-9])/g,
    (_m: string, follower?: string) => `private key${follower ? ` ${follower.toLowerCase()}` : ""}`],
  [/(?<![\w/\\-])\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:PASSWORD|PASSWD)(?:_(MANAGER|LIMIT|BUDGET|COUNT|USAGE|POLICY|RESET|FIELD|INPUT|BOX|SCREEN|PAGE|STRENGTH|LENGTH|EXPIRY|EXPIRATION|REQUIREMENTS?|RULES?|SETTINGS?|OPTIONS?|VAULT|GENERATOR|CHECKER|SUPPORT|AUTHENTICATION|ENTRY|UPDATES?|VERIFICATION|CONFIRMATION|ROTATION|MANAGEMENT|HISTORY|RECOVERY|SECURITY|TIPS?))?\b(?![\w/\\-])(?!\.[A-Za-z0-9])/g,
    (_m: string, follower?: string) => `password${follower ? ` ${follower.toLowerCase()}` : ""}`],
  // Plurals first, so "api keys" reads "private keys" whole.
  // Bare "tokens"/"passwords" stay: counts and plain English.
  [/(?<![\w/\\-])\bapi[-_ ]?keys\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private keys"],
  [/(?<![\w/\\-])\bprivate[-_ ]?keys\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private keys"],
  [/(?<![\w/\\-])\bsecret[-_ ]?keys\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private keys"],
  [/(?<![\w/\\-])\bclient[-_ ]?secrets\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private keys"],
  [/(?<![\w/\\-])\baccess[-_ ]?tokens\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private passes"],
  [/(?<![\w/\\-])\bauth[-_ ]?tokens\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private passes"],
  [/(?<![\w/\\-])\brefresh[-_ ]?tokens\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private passes"],
  [/(?<![\w/\\-])\bbearer tokens\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private passes"],
  [/(?<![\w/\\-])(?:\bapi[-_ ]?key\b|\bapiKey\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private key"],
  [/(?<![\w/\\-])(?:\bprivate[-_ ]?key\b|\bprivateKey\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private key"],
  [/(?<![\w/\\-])(?:\bsecret[-_ ]?key\b|\bsecretKey\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private key"],
  [/(?<![\w/\\-])(?:\bclient[-_ ]?secret\b|\bclientSecret\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private key"],
  [/(?<![\w/\\-])(?:\baccess[-_ ]?token\b|\baccessToken\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
  [/(?<![\w/\\-])(?:\bauth[-_ ]?token\b|\bauthToken\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
  [/(?<![\w/\\-])(?:\brefresh[-_ ]?token\b|\brefreshToken\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
  [/(?<![\w/\\-])\bbearer token\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
  [/(?<![\w/\\-])\bcredentials?\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private details"],
  [/(?<![\w/\\-])\bauthorization\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
  [/(?<![\w/\\-])\bpasswd\b(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "password"],
  [/(?<![\w/\\-])(?<!\bbudget )\btoken\b(?!\s+(?:budget|limit|count|usage)\b)(?![\w/\\-])(?!\.[A-Za-z0-9])/gi, "private pass"],
];
// A value written after a secret name: "password: …", "api_key=…",
// quoted or bare. Status words after the colon are prose, not a
// value ("password: required" stays readable).
// Plural compound names assign too ("api keys: …"); bare
// "tokens:" is a usage count, so it is left out on purpose.
// Assignment, arrow forms too ("password -> hunter2",
// "password => hunter2", "password → hunter2"), and a
// pronoun tail ("password: it is hunter2", "it's …",
// "the value is …") so the pronoun is not hidden in the
// value's place while the value leaks.
// A stated value may be an unquoted multi-word passphrase:
// up to sixteen plain words in the stated slot ("password see
// sunshine day", "see correct horse, my password"). The tail
// is captured with the value; the callback decides how many
// leading words form the phrase and re-emits the rest, so
// following prose ("... sunshine day today") stays readable.
// PROVISIONAL bound — director eyeball is the craft gate.
const SECRET_PHRASE_TAIL =
  "(?:\\s+(?!(?:and|or|is|are|was|were|equals)\\b)" +
  "(?:[A-Za-z]+(?:[-'][A-Za-z]+)*|\\d+|[!$#%&*+~^]+[A-Za-z0-9]*)){0,15}";
const SECRET_VALUE_PHRASE =
  "(\"[^\"]*\"|'[^']*'|`[^`]*`|(?:[^\\s,;)\\]}]*[^\\s,;)\\]}.]|[^\\s,;)\\]}])" +
  SECRET_PHRASE_TAIL + ")";
const SECRET_ASSIGNMENT =
  /(?<![A-Za-z0-9])(private passes|private pass|api[-_ ]?keys?|apiKey|private[-_ ]?keys?|privateKey|secret[-_ ]?keys?|secretKey|client[-_ ]?secrets?|clientSecret|access[-_ ]?tokens?|accessToken|auth[-_ ]?tokens?|authToken|refresh[-_ ]?tokens?|refreshToken|authorization|credentials?|passwords?|passwd|token|(?<=_)(?:api_key|private_key|secret_key|client_secret|access_token|auth_token|refresh_token|password|passwd|token)|(?-i:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|PRIVATE_KEY|SECRET_KEY|CLIENT_SECRET|SECRET|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|TOKEN|PASSWORD|PASSWD)))(\s*(?:=>|->|\u2192|[:=])\s*(?:(?:it['\u2019]s|it is|the value is|value|see(?: also)?|reads?|says?)\s*:?\s+)?)("[^"]*"|'[^']*'|`[^`]*`|[^\s,;)\]}]+(?:\s+(?!(?:and|or|is|are|was|were|equals)\b)(?:[A-Za-z]+(?:[-'][A-Za-z]+)*|\d+|[!$#%&*+~^]+[A-Za-z0-9]*)){0,15})/gi;
const SECRET_STATUS_WORDS =
  /^(?:required|missing|expired|invalid|wrong|empty|none|null|true|false|yes|no|set|unset|present|absent|needed|unknown|redacted|hidden)$/i;
// A secret value stated in plain prose: "the password is hunter2",
// "your api key was …", quoted passphrase, negated/plural copula,
// "password is set to …", "set the api key to …", or a
// secret-looking value directly after the name ("password
// hunter2"). Status prose ("the password is required/wrong", "the
// token is expired", "password manager") is not a value and stays
// readable — the prose-word list below is that guard.
const SECRET_NAME_PROSE =
  "(?:private passes|private pass|api[-_ ]?keys?|apiKey|private[-_ ]?keys?|privateKey|secret[-_ ]?keys?|secretKey|client[-_ ]?secrets?|clientSecret|access[-_ ]?tokens?|accessToken|auth[-_ ]?tokens?|authToken|refresh[-_ ]?tokens?|refreshToken|authorization|credentials?|passwords?|passwd|tokens?|(?<=_)(?:api_key|private_key|secret_key|client_secret|access_token|auth_token|refresh_token|password|passwd|token)|(?-i:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|PRIVATE_KEY|SECRET_KEY|CLIENT_SECRET|SECRET|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|TOKEN|PASSWORD|PASSWD)))";
const SECRET_VALUE_PROSE = SECRET_VALUE_PHRASE;
const SECRET_PROSE_COPULA = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s+(?:is|are|was|were|equals)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+|see(?: also)?\\s+)?)${SECRET_VALUE_PROSE}`,
  "gi",
);
// Markdown-wrapped name: "**password**: hunter2",
// "**password** is hunter2", "`password`: hunter2",
// "_password_: hunter2", colon inside the wrap too
// ("**password:** hunter2"). The wrap is unwrapped first
// so every form below sees the bare name; only an exact
// secret name unwraps, ordinary emphasis is untouched.
// A flanked underscore is a compound joiner, not emphasis
// ("correcthorse_password_manager" must not unwrap).
const SECRET_NAME_MARKDOWN = new RegExp(
  `(\\*\\*|(?<![\\w])__|\`|(?<![\\w])_)(${SECRET_NAME_PROSE})(:?)\\1`,
  "gi",
);
const SECRET_PROSE_VERB = new RegExp(
  `\\b((?:set|change|reset|update)\\s+(?:the\\s+|your\\s+|my\\s+)?(?:\\(hidden\\)_|[A-Za-z][\\w]*_)?${SECRET_NAME_PROSE}\\s+to\\s+)${SECRET_VALUE_PROSE}`,
  "gi",
);
const SECRET_PROSE_ADJACENT = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s+)${SECRET_VALUE_PROSE}`,
  "gi",
);
// Value separated from its name by other words: "the password
// for the bakery is hunter2", "the token that we use is …".
// The between-words are a short prepositional/relative phrase
// (never swallowing the copula); status values stay readable
// via the same prose-word guard as the plain copula.
const SECRET_PROSE_SEPARATED = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s+(?:(?:for|of|on|to)\\s+(?:(?:the|your|my|our|this|that)\\s+)?|(?:that|which)\\s+)` +
  `(?:(?!(?:is|are|was|were)\\b)[\\w'\\u2019-]+\\s+){0,3}` +
  `(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?)` +
  SECRET_VALUE_PROSE,
  "gi",
);
// Reversed statement: "hunter2 is my password", with
// adjective(s) too ("hunter2 is my very very very very very
// very old backup password", up to 128 between-words),
// quoted passphrase first. Only a secret-looking or quoted value
// hides, and a compound follower ("token limit", "password
// manager") means the name is not stating a value at all.
const SECRET_PROSE_REVERSED = new RegExp(
  `(?<![\\w/\\\\-])${SECRET_VALUE_PROSE}` +
  `(\\s+(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s+(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)`,
  "gi",
);
// Appositive value: "the password, hunter2, was rejected",
// "your api key (abc123xyz) expired". Secret-looking, quoted or
// plain-word/phrase, so ordinary appositives stay readable.
const SECRET_PROSE_APPOSITIVE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*,\\s*)${SECRET_VALUE_PROSE}(\\s*,)`,
  "gi",
);
const SECRET_PROSE_PARENTHETICAL = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*\\()${SECRET_VALUE_PROSE}(\\))`,
  "gi",
);
// Longer/bare relative separation: "the password we agreed
// on together at the bakery last Tuesday morning is
// hunter2", "the token you gave me for the shop when we
// met last week is …", comma-relative too (up to sixty-four
// between-words, still inside one sentence). Greedy, so an
// inner copula ("…while the rain was falling hard outside
// is hunter2") does not end the clause early; the callback
// hides any inner stated value and leaves a later clause's
// status/count readable. A compound follower ("token limit
// we set is 5000", "password policy … is strict") is not
// stating a value; status values stay readable via the
// prose-word guard.
const SECRET_PROSE_RELATIVE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `((?:\\s*,\\s*|\\s+)` +
  `(?!(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)` +
  `(?:[\\w'\\u2019-]+(?:\\s+|,\\s*)){1,64}` +
  `(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?)` +
  SECRET_VALUE_PROSE,
  "gi",
);
// Stated-value relative first: same shape, but the value
// must read as a stated secret (quoted, letter+digit,
// long token, or PIN). When the separation cap stops a
// greedy span at an inner copula ("…was falling hard
// outside is hunter2" after a long run-up), this pass
// fails that early end instead of hiding the prose word
// and leaking the real value; the general pass above
// then handles plain-word values ("…is correcthorse").
const SECRET_STATED_VALUE =
  "((?:\"[^\"]*\"|'[^']*'|`[^`]*`" +
  "|[^\\s,;)\\]}]*[A-Za-z][^\\s,;)\\]}]*[0-9][^\\s,;)\\]}]*" +
  "|[^\\s,;)\\]}]*[0-9][^\\s,;)\\]}]*[A-Za-z][^\\s,;)\\]}]*" +
  "|[A-Za-z0-9._~+/=-]{16,}|\\d+)" + SECRET_PHRASE_TAIL + ")";
const SECRET_PROSE_RELATIVE_STATED = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `((?:\\s*,\\s*|\\s+)` +
  `(?!(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)` +
  `(?:[\\w'\\u2019-]+(?:\\s+|,\\s*)){1,64}` +
  `(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?)` +
  SECRET_STATED_VALUE,
  "gi",
);
// Dash appositive: "the password — hunter2 — was rejected"
// (en/hyphen dash and an unclosed dash too), numeric PIN
// too ("the password — 1234 — was rejected"). Secret-looking,
// quoted or PIN only, and a number counting something
// ("the password — 1234 attempts — was the limit") is a
// count, so ordinary dash asides stay readable.
const SECRET_PROSE_DASH = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*[\\u2014\\u2013]\\s*|\\s+-\\s+)` +
  `("[^"]*"|'[^']*'|` + "`[^`]*`" + `|[^\\s,;)\\]}\\u2014\\u2013]+` + SECRET_PHRASE_TAIL + `)` +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)` +
  `(\\s*[\\u2014\\u2013-](?![\\w]))?`,
  "gi",
);
// Question/exclamation form: "my password? hunter2",
// "my password! hunter2", "my password? It's 1234".
// Secret-looking, quoted, PIN or plain-word/phrase, and a counting
// number stays, so ordinary questions/exclamations
// ("my password? I forgot it", "my password! I forgot
// it again") stay readable.
const SECRET_PROSE_QUESTION = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})([?!]+\\s+(?:it['\\u2019]s\\s+|it is\\s+)?)` +
  SECRET_VALUE_PROSE +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)`,
  "gi",
);
// Semicolon form: "my password; hunter2", "my password;
// it's 1234", and reversed "hunter2; my password".
// Secret-looking, quoted, PIN or plain-word/phrase, and a counting
// number stays, so ordinary semicolons ("my password;
// I forgot it", "my password; 1234 tokens were used")
// stay readable.
const SECRET_PROSE_SEMICOLON = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(;\\s+(?:it['\\u2019]s\\s+|it is\\s+)?)` +
  SECRET_VALUE_PROSE +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)`,
  "gi",
);
const SECRET_PROSE_REVERSED_SEMICOLON = new RegExp(
  `(?<![\\w/\\\\-])${SECRET_VALUE_PROSE}` +
  `(;\\s+(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)`,
  "gi",
);
// Slash/pipe/ellipsis form: "my password / hunter2",
// "my password | hunter2", "my password... hunter2",
// no-space slash too, and reversed "hunter2 / my
// password". Secret-looking, quoted, PIN or plain-word/phrase, and a
// counting number stays, so ordinary separators ("the
// password / token screen", "my password... I forgot
// it", "my password / 1234 tokens were used") stay
// readable.
const SECRET_PROSE_SEPARATOR = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})((?:\\s*/{1,2}(?!/)\\s*|\\s*\\|\\s*|\\s*(?:\\.{3,}|\\u2026)\\s*)(?:it['\\u2019]s\\s+|it is\\s+)?)` +
  SECRET_VALUE_PROSE +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)`,
  "gi",
);
const SECRET_PROSE_REVERSED_SEPARATOR = new RegExp(
  `(?<![\\w/\\\\-])${SECRET_VALUE_PROSE}` +
  `((?:\\s*/{1,2}(?!/)\\s*|\\s*\\|\\s*|\\s*(?:\\.{3,}|\\u2026)\\s*)(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)`,
  "gi",
);
// Unclosed appositive: "the password, hunter2 was
// rejected", "the password, hunter2" at end of text.
// Secret-looking, quoted, PIN or plain-word/phrase, and the value must
// be followed by a copula/verb or the end, so ordinary
// asides ("the password, sadly, was rejected", "the
// password, 1234 attempts in, was rejected") stay
// readable.
const SECRET_PROSE_UNCLOSED_APPOSITIVE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*,\\s*)${SECRET_VALUE_PROSE}` +
  `(?=\\s+(?:was|were|is|are|failed|worked|expired)\\b|\\s*;\\s*(?:was|were|is|are|failed|worked|expired)\\b|\\s*[.!?;](?:\\s|$)|$)`,
  "gi",
);
// Value stated inside the aside itself: "the password
// (which is hunter2) was rejected", dash and bracket
// forms too ("— which is hunter2 —", "[which is
// hunter2]", "(it is hunter2)"). Copula tail, so the
// prose-word guard keeps status ("(which is required)")
// readable.
const SECRET_PROSE_ASIDE_STATED = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `(\\s*(?:\\(\\s*|\\[\\s*|\\{\\s*|[\\u2014\\u2013]\\s*|\\s+-\\s+|\\s*,\\s*)` +
  `(?:the one\\s+)?` +
  `(?:(?:which|that|it)\\s+(?:(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?|reads?|says?|said|shows?|spells?)|(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?)` +
  `\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?)` +
  SECRET_VALUE_PROSE,
  "gi",
);
// Bracket value: "password [hunter2] was rejected",
// "password {hunter2}". Secret-looking, quoted or PIN
// only, so ordinary brackets ("password [required]")
// stay readable; the closing bracket is consumed so no
// dangling "]" is left behind.
const SECRET_PROSE_BRACKET = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*[\\[{])${SECRET_VALUE_PROSE}([\\]}])`,
  "gi",
);
// Reversed colon/equals: "hunter2: my password",
// "hunter2 = my password", adjectives too. Secret-looking,
// quoted or PIN only; compound and counting followers
// ("hunter2: password manager", "1234: password
// attempts") mean no value is being stated.
const SECRET_PROSE_REVERSED_ASSIGN = new RegExp(
  `(?<![\\w/\\\\-])${SECRET_VALUE_PROSE}` +
  `(\\s*[:=]\\s*(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?|attempts?|tries|times?)\\b)`,
  "gi",
);
// Bracketed reversed value: "(hunter2) is my password",
// "[hunter2] is my old backup password". Same guards as
// the plain reversed form.
const SECRET_PROSE_REVERSED_BRACKET = new RegExp(
  `([\\(\\[{])${SECRET_VALUE_PROSE}([\\)\\]}])` +
  `(\\s+(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s+(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b)`,
  "gi",
);
// Punctuation-joined value: "password.hunter2 was
// rejected", "#"/"@"/"+"/"~"/"*"/"%"/"&"/"!"/"?"/"$"/
// "^"/"<…>"/"\"/"_"/"-" joiners, spaced joiners too,
// and reversed "hunter2.password". Secret-looking,
// quoted or PIN (three digits or more, so an ordinal
// like "password#1" stays) only, and a counting number
// stays, so compounds and files ("password.manager",
// "password@home", "password.txt", "password-manager")
// stay readable.
const SECRET_JOINER_VALUE =
  "(\"[^\"]*\"|'[^']*'|`[^`]*`|(?:[^\\s,;)\\]<>]*[^\\s,;)\\]<>.]|[^\\s,;)\\]<>])" +
  SECRET_PHRASE_TAIL + ")";
const SECRET_COUNT_GUARD =
  "(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)";
const SECRET_PROSE_JOINER = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})(\\s*[.#@+~*%&!$^<>?\\\\_-]+\\s*)` +
  SECRET_JOINER_VALUE + SECRET_COUNT_GUARD,
  "gi",
);
const SECRET_PROSE_REVERSED_JOINER = new RegExp(
  `(?<![\\w/\\\\-])${SECRET_JOINER_VALUE}` +
  `(\\s*[.#@+~*%&!$^<>?\\\\_-]+\\s*)` +
  `(${SECRET_NAME_PROSE})` +
  `(?:(?![\\w/\\\\-])|(?=_(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?)\\b))` +
  `(\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?|attempts?|tries|times?)\\b)?`,
  "gi",
);
// See form: "password see hunter2", "the password (see
// hunter2) was rejected", bracket/dash/comma asides and
// "see also" too. Secret-looking, quoted, PIN or plain-word/phrase,
// and a counting number stays, so "password see the
// policy" and "see the password policy" stay readable.
const SECRET_PROSE_SEE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `((?:\\s*\\(\\s*|\\s*\\[\\s*|\\s*\\{\\s*|\\s*[\\u2014\\u2013]\\s*|\\s+-\\s+|\\s*,\\s*|\\s+)` +
  `see(?: also)?\\s*:?\\s+(?:it['\\u2019]s\\s+|it is\\s+)?)` +
  SECRET_VALUE_PROSE + SECRET_COUNT_GUARD,
  "gi",
);
// Stating-verb form: "the password reads hunter2", "my
// password says hunter2", "reads as", "says:", past and
// plural, "is read/shown as", shows/displays/spells too.
// Secret-looking, quoted, PIN or plain-word/phrase, and a counting
// number stays, so "the password reads clearly", "my
// password says hello" and "says it is required" stay
// readable.
const SECRET_PROSE_STATING = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `(\\s+(?:(?:is|are|was|were)\\s+(?:read|shown|displayed|spelled|said)\\s+(?:as\\s+|:?\\s*)` +
  `|(?:reads?|says?|said|shows?|showed|shown|displays?|displayed|spells?|spelled|contains?|holds?)(?:\\s+as\\s+|\\s*:\\s*|\\s+))` +
  `(?:it['\\u2019]s\\s+|it is\\s+)?)` +
  SECRET_VALUE_PROSE + SECRET_COUNT_GUARD,
  "gi",
);
// Reversed see: "see hunter2, my password", "see also
// hunter2 \u2014 that's my password", bracket/dash asides
// ("see hunter2 (my password)", "(see hunter2) my
// password"), "?"/"!" separators, PIN/quoted/plain-word
// values, adjective run-ups. A compound/counting follower
// ("see hunter2, my password manager is open") or an
// ordinary first word ("see the docs, my password
// policy", "see below, my password is required") means
// no value is being stated. (";"/":"/"="/"/"/"|"/"..."
// separators already hide via the reversed forms above.)
const SECRET_PROSE_REVERSED_SEE = new RegExp(
  `(\\(?\\bsee(?: also)?\\s*:?\\s+)` +
  `("[^"]*"|'[^']*'|` + "`[^`]*`" + `|[^\\s,;)\\]}?!]+` + SECRET_PHRASE_TAIL + `)` +
  `((?:(?:\\s+(?:and|&)\\s+|\\s*,\\s*)` +
  `(?:(?:"[^"]*"|'[^']*'|` + "`[^`]*`" + `|[^\\s,;)\\]}?!]+` + SECRET_PHRASE_TAIL + `)))*)` +
  `((?:\\)\\s+|\\]\\s+|\\}\\s+|\\s*,\\s*|\\s*[\\u2014\\u2013]\\s*|\\s+-\\s+|\\s*[?!]+\\s+|\\s*\\(\\s*|\\s*\\[\\s*|\\s*\\{\\s*)` +
  `(?:that['\\u2019]s\\s+|that is\\s+)?(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?|attempts?|tries|times?)\\b)(\\s*[\)\\]}])?`,
  "gi",
);
// Parenthetical/dash relative: "the password (the one we
// agreed on yesterday) is hunter2", long form too ("the
// password (the one we agreed on together at the bakery
// last Tuesday morning before the shop opened) is
// hunter2", up to sixty-five words inside), "the
// password — the one we agreed on yesterday — is
// hunter2", plus the
// appositive/semicolon tail after a parenthetical
// ("the password (the old one), hunter2, was rejected").
// Copula values use the prose-word guard, so status
// ("… is required") stays readable; punctuation tails
// hide secret-looking, quoted or PIN values only.
// Reversed see without a separator: "see sunshine day
// my password". Same guards as the separated form; a
// compound follower ("see sunshine day my password
// policy") or ordinary first word ("see below my
// password is required") stays readable.
const SECRET_PROSE_REVERSED_SEE_BARE = new RegExp(
  `(\\bsee(?: also)?\\s*:?\\s+)` +
  `("[^"]*"|'[^']*'|` + "`[^`]*`" + `|[^\\s,;)\\]}?!]+` + SECRET_PHRASE_TAIL + `)` +
  `(\\s+(?:(?:my|your|the|our|his|her|their|a|an)\\s+)?(?:[A-Za-z][\\w'\\u2019-]*\\s+){0,128}?)` +
  `(${SECRET_NAME_PROSE})` +
  `(?![\\w/\\\\-])(?!\\s+(?:manager|limit|budget|count|usage|policy|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?|attempts?|tries|times?)\\b)`,
  "gi",
);
// Adjacent/appositive value after a separation: "the
// password we agreed on sunshine day was rejected",
// "the password for the bakery sunshine day", "the
// password we use, sunshine day, was rejected".
// Bounded separation and a status/end tail, so ordinary
// clauses ("password for the bakery manager is open")
// stay readable.
const SECRET_PROSE_RELATIVE_ADJACENT = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `((?:\\s+[\\w'\\u2019-]+(?:\\s+[\\w'\\u2019-]+){0,7}?,\\s*)` +
  `|(?:\\s+(?:(?:for|of|on|to|with|at|in|from)\\s+(?:(?:the|your|my|our|this|that)\\s+)?[\\w'\\u2019-]+(?:\\s+[\\w'\\u2019-]+){0,2}?` +
  `|(?:we|you|they|he|she|i)\\s+[\\w'\\u2019-]+(?:\\s+(?:on|together|earlier|before|yesterday|today))?)\\s+))` +
  SECRET_VALUE_PROSE +
  `(?=\\s*(?:,|;|[.!?]|$)|\\s+(?:was|were|expired|failed|worked|rejected|accepted|today|yesterday|tonight|now|again)\\b)`,
  "gi",
);
const SECRET_PROSE_PAREN_RELATIVE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `(\\s*\\((?:[\\w'\\u2019-]+(?:\\s+|,\\s*)){0,64}[\\w'\\u2019-]+\\)\\s*` +
  `(?:(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?` +
  `|[;?!]+\\s+(?:it['\\u2019]s\\s+|it is\\s+)?|,\\s*|\\s+))` +
  SECRET_VALUE_PROSE +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)`,
  "gi",
);
const SECRET_PROSE_DASH_RELATIVE = new RegExp(
  `\(?<![A-Za-z0-9])(${SECRET_NAME_PROSE})` +
  `((?:\\s*[\\u2014\\u2013]\\s*|\\s+-\\s+)` +
  `(?:[\\w'\\u2019-]+(?:\\s+|,\\s*)){1,64}[\\w'\\u2019-]+` +
  `(?:\\s*[\\u2014\\u2013]\\s*|\\s+-\\s+)` +
  `(?:is|are|was|were)(?:\\s+not|n['\\u2019]t)?\\s*:?\\s+(?:(?:set|changed|reset)\\s+to\\s+|called\\s+|named\\s+)?)` +
  SECRET_VALUE_PROSE +
  `(?![A-Za-z0-9])(?!\\s+(?:attempts?|tries|times?|days?|weeks?|months?|years?|characters?|letters?|digits?|users?|accounts?|failures?|errors?|requests?|tokens?|passwords?|keys?)\\b)`,
  "gi",
);
// List continuation after a hidden value: "the api keys are
// (hidden) and correcthorse9". Only secret-looking or quoted
// items join the list; ordinary following words stop it.
const SECRET_LIST_NEXT = new RegExp(
  "(\\(hidden\\))(\\s*(?:,|;|\\/|\\||and|&)\\s*)(?!\\(hidden\\))" + SECRET_VALUE_PHRASE, "gi");
// Words after a secret name that describe it, never state its
// value. Anything else after a copula is treated as the value.
const SECRET_PROSE_WORDS =
  /^(?:required|missing|expired|expiring|invalid|wrong|empty|none|null|true|false|yes|no|set|unset|present|absent|needed|unknown|redacted|hidden|safe|protected|encrypted|stored|saved|shared|changed|reset|forgotten|lost|strong|weak|long|short|longer|shorter|same|different|new|old|correct|incorrect|valid|accepted|rejected|locked|unlocked|disabled|enabled|active|inactive|available|unavailable|private|public|personal|mine|yours|his|hers|ours|theirs|the|a|an|this|that|it|not|never|always|now|still|already|very|too|more|less|about|for|from|with|without|in|on|at|to|of|and|or|but|if|when|working|failing|coming|going|open|closed|ready|done|broken|fixed|important|essential|confidential|sensitive|necessary|mandatory|optional|temporary|permanent|unique|random|generated|chosen|typed|entered|provided|given|known|visible|masked|shown|displayed|rotated|revoked|refreshed|renewed|updated|created|deleted|removed|added|issued|granted|denied|checked|verified|tested|used|listed|leaked|exposed|compromised|stolen|published|documented|mentioned|described|explained|included|excluded|supported|allowed|blocked|limited|counted|measured|reported|logged|audited|called|named|read|reads|see|says|said|shows|spells|contains|holds)$/i;

// Adverbs that describe a secret, never state its value
// ("reads clearly"). Explicit list, not "-ly": a plain
// password can end in -ly ("dragonfly", "butterfly").
const SECRET_ADVERB_WORDS =
  /^(?:clearly|correctly|directly|early|only|sadly|securely|properly|safely|slowly|quickly|easily|really|truly|fully|partly|mostly|mainly|exactly|simply|finally|normally|usually|wrongly|strongly|weakly|privately|publicly|recently|currently|previously|happily|probably|possibly|certainly|definitely|actually|basically|generally|typically|specifically|automatically|manually|carefully|quietly|loudly|softly|hardly|nearly|barely|merely|likely|unlikely|friendly|lovely|lonely)$/i;

/** True when a bare token reads as a written secret value. */
function secretLookingValue(core: string): boolean {
  if (/[A-Za-z]/.test(core) && /[0-9]/.test(core)) return true;
  return core.length >= 16 && /^[A-Za-z0-9._~+/=-]+$/.test(core);
}
// Known key shapes and redaction placeholders, wherever they sit.
const SECRET_VALUE_SHAPE =
  /\b(?:sk-ant-|sk-|ghp_|gho_|github_pat_|xox[bap]-)[A-Za-z0-9_-]{8,}\b|\bAKIA[A-Z0-9]{16}\b|__VIBEGUARD_\d+__|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;

function plainSecretWords(text: string): PlainApprovalText {
  let privateFile = false;
  // Unwrap a markdown-wrapped secret name first so every
  // form below sees the bare name.
  let out = text.replace(SECRET_NAME_MARKDOWN,
    (_whole, _wrap: string, name: string, colon: string) => `${name}${colon}`);
  // Known env names read plain first, so a value stated
  // after one ("openai_api_key is ...") hides by the
  // ordinary forms below.
  for (const [re, words] of SECRET_ENV_NAME_WORDS) out = out.replace(re, words);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, () => {
    privateFile = true;
    return "(hidden)";
  });
  // Stated-value slots (joiner/see/stating-verb and the
  // reversed/appositive family below) hide only
  // secret-looking, quoted or PIN values — ordinary words
  // in those slots are prose.
  const valueCore = (value: string): { core: string; trail: string; quoted: boolean } => {
    const quoted = /^["'`]/.test(value);
    const rawTrail = quoted ? "" : value.match(/[.!?;:]+$/)?.[0] ?? "";
    // A pure-symbol token ("!", "$") is the value itself,
    // not sentence punctuation trailing a word.
    const trail = rawTrail === value ? "" : rawTrail;
    const core = (trail ? value.slice(0, -trail.length) : value)
      .replace(/^["'`]|["'`]$/g, "");
    return { core, trail, quoted };
  };
  const statedValue = (value: string): boolean => {
    const { core, quoted } = valueCore(value);
    if (!core || core.startsWith("(hidden")) return false;
    if (!quoted && SECRET_PROSE_WORDS.test(core)) return false;
    // A bare number in a stated-value slot (dash/question/
    // exclamation/reversed/appositive/list) is a PIN, not a
    // count — counting numbers are guarded at the dash and
    // question forms, compound followers at the reversed
    // form ("5000 is my token limit" stays readable).
    return quoted || secretLookingValue(core) || /^\d+$/.test(core);
  };
  // A joined PIN needs three digits or more, so an ordinal
  // or version ("password#1", "password.12") stays.
  const joinedValue = (value: string): boolean => {
    const { core, quoted } = valueCore(value);
    if (!core || core.startsWith("(hidden")) return false;
    if (!quoted && SECRET_PROSE_WORDS.test(core)) return false;
    return quoted || secretLookingValue(core) || /^\d{3,}$/.test(core);
  };
  // Plain-word (letters-only) values in the joiner/see/
  // stating-verb/reversed-see/list slots hide too
  // ("password.correcthorse", "password see
  // correcthorse", "the password reads correcthorse",
  // "see correcthorse, my password") — the same stated
  // slot the copula form already treats aggressively.
  // Ordinary words in those slots stay readable via the
  // prose list, "-ly" adverbs ("reads clearly"), and
  // this guard: greetings/status ("says hello",
  // "says nothing", "reads well"), pointing words
  // ("see below/docs"), compound followers
  // ("password.manager", "password@home"), file
  // extensions ("password.txt") and discourse openers
  // ("password. The next step", "password# heading").
  const SECRET_PLAIN_GUARD =
    /^(?:my|your|our|his|her|their|its|it|that|this|me|you|he|she|we|they|him|them|us|hello|hi|hey|nothing|something|anything|everything|well|fine|good|bad|okay|ok|below|above|here|there|docs|documentation|guide|help|manual|notes?|details?|info|information|examples?|heading|home|manager|policy|limit|budget|count|usage|reset|field|input|box|screen|page|strength|length|expiry|expiration|requirements?|rules?|settings?|options?|next|then|which|please|thanks|thank|sorry|welcome|goodbye|bye|reminder|warning|status|username|user|login|email|account|today|yesterday|tomorrow|tokens?|passwords?|passwd|secrets?|credentials?|authorization|keys|note|check|try|open|click|enter|type|use|first|finally|however|also|like|as|was|were|is|are|be|been|being|has|have|had|will|would|can|could|should|must|may|might|txt|md|json|ya?ml|toml|env|key|pem|html?|jsx?|tsx?|css|log|cfg|ini|xml|csv|pdf|png|jpe?g|gif|svg|zip|gz|sh|py|rb|go|rs|java|cpp|lock|bak|tmp|com|org|net|io|dev|app|site)$/i;
  const plainWordValue = (value: string, joined = false): boolean => {
    if (joined ? joinedValue(value) : statedValue(value)) return true;
    const { core, quoted } = valueCore(value);
    if (quoted || core.length < 2 || !/^[A-Za-z]+(?:[-'_][A-Za-z]+)*$/.test(core)) return false;
    if (SECRET_PROSE_WORDS.test(core) || SECRET_ADVERB_WORDS.test(core)) return false;
    // An env-style name ("OPENAI_API_KEY") is a name, not
    // a plain value, wherever it sits in the slot.
    if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(core)) return false;
    const head = core.split(/[-'_]/)[0]!;
    return !SECRET_PLAIN_GUARD.test(core) && !SECRET_PLAIN_GUARD.test(head);
  };

  // Multi-word passphrase in a stated slot: bounded rule
  // (PROVISIONAL) — 2-4 plain words, none prose/status/
  // adverb/guard/counting, except a descriptive soft word
  // ("correct horse", "old backup") in non-final position.
  // Trailing prose/time/count words are not part of the
  // phrase and stay readable ("sunshine day today" hides
  // two words, "today" stays). A single plain word in the
  // other stated slots (dash/appositive/bracket/reversed/
  // semicolon/separator) hides under the same guard.
  const SECRET_PHRASE_SOFT =
    /^(?:correct|new|old|strong|weak|long|short|same|different|private|public|personal|random|unique|temporary|permanent|safe)$/i;
  const SECRET_PHRASE_STOP =
    /^(?:today|yesterday|tomorrow|tonight|now|then|again|still|already|please|thanks|thank|sorry|attempts|tries|times|days|weeks|months|years|characters|letters|digits|users|accounts|failures|errors|requests|tokens|passwords|keys|failed|worked|expired|rejected|accepted)$/i;
  const SECRET_COMPOUND_PREFIX =
    /^(?:my|the|your|our|his|her|their|its|old|new|backup|current|previous|admin|user|login|account|system|default|master|primary|secondary|initial|temp|temporary|personal|private|public|shared|stored|saved|entered|typed|chosen|generated|random|strong|weak|correct|incorrect|valid|invalid|required|missing|expired|forgotten|lost|known|unknown|visible|hidden|masked|encrypted|protected|safe|secure)$/i;
  interface PhraseHide { text: string; words: number; first: string; rest: string }
  const splitPhraseValue = (value: string): { first: string; tail: string } => {
    if (/^["'`]/.test(value)) return { first: value, tail: "" };
    const m = value.match(/^(\S+)(\s+[\s\S]*)?$/);
    return { first: m?.[1] ?? value, tail: m?.[2] ?? "" };
  };
  const phraseHide = (
    value: string,
    opts: { joined?: boolean; aggressive?: boolean; keepArticle?: boolean } = {},
  ): PhraseHide | null => {
    const { first, tail } = splitPhraseValue(value);
    const { core, trail, quoted } = valueCore(first);
    if (!core || core.startsWith("(hidden")) return null;
    const tailTokens = [...tail.matchAll(/\S+/g)].map((m) => {
      const trail = m[0].match(/[.!?;:]+$/)?.[0] ?? "";
      const pure = trail === m[0];
      return {
        index: m.index,
        trail: pure ? "" : trail,
        core: pure ? m[0] : m[0].slice(0, -trail.length || undefined),
      };
    });
    const words = [core, ...tailTokens.map((t) => t.core)];
    const restFrom = (consumedTail: number): string => {
      if (consumedTail >= tailTokens.length) return "";
      let at = tailTokens[consumedTail]!.index;
      while (at > 0 && /\s/.test(tail[at - 1]!)) at--;
      return tail.slice(at);
    };
    const strict = (w: string) => plainWordValue(w);
    const soft = (w: string) => SECRET_PHRASE_SOFT.test(w);
    const stopWord = (w: string) =>
      SECRET_PHRASE_STOP.test(w) || SECRET_ADVERB_WORDS.test(w) ||
      SECRET_PLAIN_GUARD.test(w) ||
      (SECRET_PROSE_WORDS.test(w) && !soft(w));
    const numeric = (w: string) => /^\d+$/.test(w);
    const pureSymbol = (w: string) => /^[!$#%&*+~^]+$/.test(w);
    const symbolWord = (w: string) =>
      /^[!$#%&*+~^]+[A-Za-z0-9]+$/.test(w);
    const counting = (w: string | undefined) =>
      !!w && /^(?:attempts|tries|times|days|weeks|months|years|characters|letters|digits|users|accounts|failures|errors|requests|tokens|passwords|keys)$/i
        .test(w);
    // Phrase length from a consumable first word at `from`:
    // plain/soft words, numeric words (not counting a
    // following noun), symbol words, and a pure symbol
    // only between phrase words. Trailing prose/time/count
    // words stop the phrase and stay readable.
    const phraseLength = (from: number): number => {
      let length = 1;
      if (from === 0 && trail) return length;
      for (let i = from + 1; i < words.length; i++) {
        if (i - 1 >= 1 && tailTokens[i - 2]?.trail) break;
        const w = words[i]!;
        if (stopWord(w)) {
          // Guard-middle phrase: a greeting/stating word
          // inside the phrase ("sunshine hello day",
          // "sunshine see day") hides with it when a real
          // phrase word follows; before ordinary words
          // ("sunshine hello there") the phrase stops.
          // Bounded list, PROVISIONAL.
          const next = words[i + 1];
          if (/^(?:hello|hi|hey|welcome|goodbye|bye|see|reads?|says?|said|shows?|spells?)$/i
                .test(w) && next && !stopWord(next) &&
              (strict(next) || soft(next) || symbolWord(next) ||
               (numeric(next) && !counting(words[i + 2])))) {
            length = i - from + 1;
            continue;
          }
          break;
        }
        if (numeric(w) || symbolWord(w)) {
          if (counting(words[i + 1])) break;
        } else if (pureSymbol(w)) {
          const next = words[i + 1];
          if (!next || stopWord(next) ||
              !(strict(next) || soft(next) || numeric(next) || symbolWord(next))) {
            break;
          }
        } else if (soft(w)) {
          const next = words[i + 1];
          if (!next || stopWord(next) ||
              !(strict(next) || soft(next) || numeric(next) || symbolWord(next))) {
            break;
          }
        } else if (!strict(w)) break;
        length = i - from + 1;
      }
      return length;
    };
    const build = (prefix: string, from: number, length: number): PhraseHide => {
      const lastTrail = length === 1 && from === 0
        ? trail
        : tailTokens[from + length - 2]?.trail ?? "";
      const rest = `${lastTrail}${restFrom(from + length - 1)}`;
      return {
        text: `${prefix}(hidden)${rest}`,
        words: length,
        first: words[from]!,
        rest,
      };
    };
    // Guard-first phrase: a greeting/pointing/status word
    // stated as the first word of a passphrase ("hello
    // sunshine", "below sunshine") hides with the phrase;
    // alone or before ordinary words ("hello there",
    // "see below") it stays readable.
    const guardFirstLength = (from: number): number => {
      const w = words[from]!;
      if (strict(w) || soft(w)) return 0;
      // Explicit list: discourse/possessive/verb words
      // ("next steps", "as noted", "your api key",
      // "expiring soon", "please remember") never start
      // a guard-first phrase.
      const discourse = /^(?:please|thanks|thank|sorry|next|then|finally|however|also|as|like)$/i
        .test(w);
      if (discourse && !(opts.aggressive && from === 0)) return 0;
      if (!discourse && !/^(?:hello|hi|hey|welcome|goodbye|bye|below|above|here|there|docs|documentation|guide|manual|home|manager|policy|today|yesterday|tomorrow|nothing|something|anything|everything|well|fine|good|bad|okay|ok|status|reminder|warning|note|notes|details|info|information|example|examples|heading|username|user|login|email|account|settings|options|field|input|box|screen|page|strength|length|expiry|expiration|requirements|rules|limit|budget|count|usage|reset|check|try|open|click|enter|type|use|first|clearly|correctly|directly|early|only|sadly|securely|properly|safely|slowly|quickly|easily|really|truly|fully|partly|mostly|mainly|exactly|simply|finally|normally|usually|wrongly|strongly|weakly|privately|publicly|recently|currently|previously|happily|probably|possibly|certainly|definitely|actually|basically|generally|typically|specifically|automatically|manually|carefully|quietly|loudly|softly|hardly|nearly|barely|merely|likely|unlikely|friendly|lovely|lonely|required|missing|expired|invalid|wrong|empty|none|set|unset|present|absent|needed|unknown|redacted|hidden|safe|protected|encrypted|stored|saved|shared|forgotten|lost|strong|weak|long|short|same|different|new|old|correct|incorrect|valid|accepted|rejected|locked|unlocked|disabled|enabled|active|inactive|available|unavailable|private|public|personal|important|essential|confidential|sensitive|necessary|mandatory|optional|temporary|permanent|unique|random|generated|chosen|typed|entered|provided|given|known|visible|masked|shown|displayed|rotated|revoked|refreshed|renewed|updated|created|deleted|removed|added|issued|granted|denied|checked|verified|tested|used|listed|leaked|exposed|compromised|stolen|published|documented|mentioned|described|explained|included|excluded|supported|allowed|blocked|limited|counted|measured|reported|logged|audited|called|named)$/i
        .test(w)) return 0;
      const next = words[from + 1];
      if (!next || stopWord(next)) return 0;
      if (numeric(next) || symbolWord(next)) {
        return counting(words[from + 2]) ? 0 : 2;
      }
      if (!strict(next) && !soft(next)) return 0;
      const tailLength = phraseLength(from + 1);
      if (soft(next) && tailLength < 2) return 0;
      return 1 + tailLength;
    };
    // Quoted / secret-looking / PIN: single value, tail is
    // following prose — unless the tail continues the
    // phrase ("1234 sunshine day", "hunter2 sunshine"),
    // and unless it counts the value ("1234 attempts"
    // stays readable).
    if (quoted || secretLookingValue(core) || /^\d+$/.test(core)) {
      const ok = opts.joined ? joinedValue(first) : statedValue(first);
      if (!ok) return null;
      if (counting(words[1])) return null;
      if (!quoted && words.length > 1 && !trail) {
        const next = words[1]!;
        if (strict(next) || soft(next) || numeric(next) || symbolWord(next)) {
          const length = 1 + phraseLength(1);
          if (length >= 2 && !(soft(next) && length < 3)) {
            return build("", 0, length);
          }
        } else {
          const guardLength = guardFirstLength(1);
          if (guardLength >= 2) return build("", 0, 1 + guardLength);
        }
      }
      return build("", 0, 1);
    }
    // Reversed slots: "the sunshine day is my password"
    // hides the phrase, keeps the article. Ordinary
    // pointing ("see the docs, my password policy") has
    // no strict word after the article and stays.
    if (opts.keepArticle && /^(?:the|a|an)$/i.test(core) && words.length > 1) {
      const guardLength = guardFirstLength(1);
      if (guardLength >= 2) return build(`${core} `, 1, guardLength);
      const length = phraseLength(1);
      if (strict(words[1]!) || (soft(words[1]!) && length >= 2)) {
        return build(`${core} `, 1, length);
      }
      return null;
    }
    // Symbol-first phrase: a pure symbol or symbol word
    // stated first ("password: $ sunshine day",
    // "password: $sunshine day", "password see ! day")
    // hides with the phrase after it; a lone pure symbol
    // hides only in aggressive slots, a lone symbol word
    // is a stated value. PROVISIONAL bound.
    if (pureSymbol(core) || symbolWord(core)) {
      const next = words[1];
      if (next && !trail && !stopWord(next) &&
          (strict(next) || soft(next) || symbolWord(next) ||
           (numeric(next) && !counting(words[2])))) {
        const symbolLength = 1 + phraseLength(1);
        if (!(soft(next) && symbolLength < 3)) {
          return build("", 0, symbolLength);
        }
      }
      if (symbolWord(core) || opts.aggressive) return build("", 0, 1);
      return null;
    }
    const length = phraseLength(0);
    if (length >= 2 && (strict(core) || soft(core))) {
      return build("", 0, length);
    }
    if (strict(core)) return build("", 0, 1);
    const guardLength = guardFirstLength(0);
    if (guardLength >= 2) return build("", 0, guardLength);
    // Copula/assignment slots are aggressive: any
    // non-status word states the value ("password is
    // hello"), but status/prose/adverb words stay.
    if (opts.aggressive && !quoted &&
        !SECRET_PROSE_WORDS.test(core) && !SECRET_ADVERB_WORDS.test(core)) {
      return build("", 0, 1);
    }
    return null;
  };
  // Joiner/see/stating-verb forms run before assignment
  // and copula, so a tail word ("see", "read") is never
  // hidden in the value's place while the value leaks.
  // A period joiner bridging a sentence ("Morning check
  // for the bakery. password sunshine day.") is not a
  // stated compound: a single hidden word with ordinary
  // words still following it in the capture stays.
  const sentenceJoiner = (sep: string, hide: PhraseHide): boolean =>
    sep.includes(".") && hide.words === 1 &&
    /^[.!?;:]?\s+(?!(?:today|yesterday|tonight|now|again|please|thanks)\b)[A-Za-z]/
      .test(hide.rest);
  out = out.replace(SECRET_PROSE_JOINER,
    (whole, name: string, sep: string, value: string) => {
      const hide = phraseHide(value, { joined: true });
      if (!hide || sentenceJoiner(sep, hide)) return whole;
      privateFile = true;
      return `${name}${sep}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_JOINER,
    (whole, value: string, sep: string, name: string, follower?: string) => {
      const hide = phraseHide(value, { joined: true, keepArticle: true });
      if (!hide || sentenceJoiner(sep, hide)) return whole;
      // A space compound follower blocks every joiner
      // except the underscore compound, whose stated
      // value hides ("correcthorse_password manager");
      // "hunter2.password manager" stays readable.
      if (follower && sep.trim() !== "_") return whole;
      // A compound name is not a reversed plain value:
      // "access_token" / "access-token" and an underscore
      // compound prefix ("my_password", "old_password",
      // "backup_password") keep the name whole for the
      // plain-words swap. A stated plain compound hides
      // ("correcthorse_password", "correcthorse_api_key",
      // even with a compound follower:
      // "correcthorse_password_manager").
      // Secret-looking values ("hunter2_api_key") hide.
      if (hide.words === 1 &&
          !joinedValue(splitPhraseValue(value).first) &&
          (/^(?:access|auth|refresh|client|secret|private|api|bearer)$/i
             .test(hide.first) ||
           (sep.trim() === "_" &&
            (SECRET_COMPOUND_PREFIX.test(hide.first) ||
             SECRET_ENV_PREFIX_WORD.test(hide.first) ||
             /^[A-Z][A-Z0-9]*$/.test(hide.first))))) {
        return whole;
      }
      privateFile = true;
      // A setting verb before the compound ("set
      // correcthorse_password to ...") is not part of the
      // stated value; keep it so the verb form below can
      // hide the value after "to".
      if (hide.words >= 2 &&
          /^(?:set|change|reset|update)$/i.test(hide.first)) {
        return `${hide.first} (hidden)${hide.rest}${sep}${name}${follower ?? ""}`;
      }
      return `${hide.text}${sep}${name}${follower ?? ""}`;
    });
  out = out.replace(SECRET_PROSE_SEE,
    (whole, name: string, sep: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${sep}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_STATING,
    (whole, name: string, sep: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${sep}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_SEE,
    (whole, head: string, value: string, list: string, sep: string, name: string, close?: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      const hiddenList = list.replace(
        /(\s+(?:and|&)\s+|\s*,\s*)("[^"]*"|'[^']*'|`[^`]*`|[^\s,;)\]}?!]+(?:\s+(?!(?:and|or|is|are|was|were|equals)\b)(?:[A-Za-z]+(?:[-'][A-Za-z]+)*|\d+|[!$#%&*+~^]+[A-Za-z0-9]*)){0,15})/g,
        (m, joint: string, item: string) => {
          const itemHide = phraseHide(item);
          if (!itemHide || /^(?:api|private|secret|client|access|auth|refresh|bearer)$/i
            .test(itemHide.first)) return m;
          return `${joint}${itemHide.text}`;
        });
      return `${head}${hide.text}${hiddenList}${sep}${name}${close ?? ""}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_SEE_BARE,
    (whole, head: string, value: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      // A bare plural right after the value is a count or
      // label ("password see 1234 tokens"), not a stated
      // name; a possessive ("my passwords") still states.
      if (/^(?:tokens|passwords)$/i.test(name) &&
          (/^\d+$/.test(hide.first) ||
           !/\b(?:my|your|the|our|his|her|their|a|an)\b/i.test(`${hide.rest} ${sep}`))) {
        return whole;
      }
      privateFile = true;
      return `${head}${hide.text}${sep}${name}`;
    });
  out = out.replace(SECRET_ASSIGNMENT, (whole, name: string, sep: string, value: string) => {
    const bare = splitPhraseValue(value).first.replace(/^["'`]|["'`]$/g, "");
    if (!bare || SECRET_STATUS_WORDS.test(bare) || bare.startsWith("(hidden")) return whole;
    const hide = phraseHide(value, { aggressive: true });
    if (!hide) return whole;
    privateFile = true;
    return `${name}${sep}${hide.text}`;
  });
  // Prose-stated values hide the same way; status prose stays.
  const hideProse = (whole: string, head: string, value: string): string => {
    const hide = phraseHide(value, { aggressive: true });
    if (!hide) return whole;
    privateFile = true;
    return `${head}${hide.text}`;
  };
  out = out.replace(SECRET_PROSE_COPULA,
    (whole, name: string, sep: string, value: string) =>
      hideProse(whole, `${name}${sep}`, value));
  out = out.replace(SECRET_PROSE_VERB,
    (whole, head: string, value: string) => hideProse(whole, head, value));
  out = out.replace(SECRET_PROSE_ASIDE_STATED,
    (whole, name: string, sep: string, value: string) =>
      hideProse(whole, `${name}${sep}`, value));
  out = out.replace(SECRET_PROSE_SEPARATED,
    (whole, name: string, sep: string, value: string) =>
      hideProse(whole, `${name}${sep}`, value));
  const hideRelative = (whole: string, name: string, sep: string, value: string): string => {
    const core = value.replace(/[.!?;:]+$/, "");
    // Greedy separation can span an inner clause: hide a
    // value stated there ("…is hunter2 and the token is
    // abc123"), and when the inner clause already closed
    // with status prose ("…is required and the token
    // limit is 5000") a plain final word/number belongs
    // to that later clause, not to this name.
    let innerStatus = false;
    let innerHidden = false;
    const innerSep = sep.replace(
      /\b(is|are|was|were)((?:\s+not|n['\u2019]t)?\s*:?\s+(?:(?:set|changed|reset)\s+to\s+|called\s+|named\s+)?)("[^"]*"|'[^']*'|`[^`]*`|[^\s,;)\]}]+(?:\s+(?!(?:and|or|is|are|was|were|equals)\b)(?:[A-Za-z]+(?:[-'][A-Za-z]+)*|\d+|[!$#%&*+~^]+[A-Za-z0-9]*)){0,15})/gi,
      (m, cop: string, mid: string, inner: string,
       offset: number, sepText: string) => {
        const quoted = /^["'`]/.test(inner);
        const innerCore = valueCore(splitPhraseValue(inner).first).core;
        const hide = phraseHide(inner);
        // An inner stated value hides ("... which is
        // sunshine day, was ...", "... is sunshine day
        // and the token limit is 5000"); an ordinary
        // inner clause continuing the separation ("while
        // the rain was falling hard outside is ...")
        // stays readable.
        const statedInner = hide && (quoted ||
          secretLookingValue(innerCore) || /^\d+$/.test(innerCore) ||
          (hide.words >= 2 && SECRET_PHRASE_SOFT.test(hide.first)) ||
          /(?:which|that|it)\s+$/i.test(sepText.slice(0, offset)) ||
          /^\s*(?:,|;|and\b|or\b)/i.test(sepText.slice(offset + m.length)));
        if (statedInner) {
          privateFile = true;
          innerHidden = true;
          return `${cop}${mid}${hide.text}`;
        }
        if (!quoted && (SECRET_PROSE_WORDS.test(innerCore) ||
            SECRET_ADVERB_WORDS.test(innerCore))) {
          innerStatus = true;
        }
        return m;
      });
    // A bare plural with a plain number is a count
    // ("the tokens we used this month are 5000").
    if (/^(?:tokens|passwords)$/i.test(name) && /^\d+$/.test(core)) {
      return `${name}${innerSep}${value}`;
    }
    if (core.startsWith("(hidden")) return `${name}${innerSep}${value}`;
    const finalQuoted = /^["'`]/.test(value);
    if (innerStatus && !finalQuoted && !secretLookingValue(core)) {
      return `${name}${innerSep}${value}`;
    }
    // A plain number after a hidden inner value belongs
    // to the later clause ("... is sunshine day and the
    // token limit is 5000"), not to this name.
    if (innerHidden && !finalQuoted && /^\d+$/.test(core)) {
      return `${name}${innerSep}${value}`;
    }
    const finalHide = phraseHide(value, { aggressive: true });
    if (!finalHide) return `${name}${innerSep}${value}`;
    privateFile = true;
    return `${name}${innerSep}${finalHide.text}`;
};
  out = out.replace(SECRET_PROSE_RELATIVE_STATED, hideRelative);
  out = out.replace(SECRET_PROSE_RELATIVE, hideRelative);
  out = out.replace(SECRET_PROSE_RELATIVE_ADJACENT,
    (whole, name: string, sep: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      // The capture may backtrack to a distant status tail
      // ("we agreed on together at the bakery ... was
      // ..."); ordinary separation prose between the hidden
      // words and that tail means no value was stated here.
      if (hide.rest.trim().split(/\s+/).filter(Boolean).length > 2) {
        return whole;
      }
      if (/^(?:security|recovery|change|changes|history|vault|generator|checker|support|authentication|entry|update|updates|verification|confirmation|rotation|management|tips|tip|expires|expire|attempts|tries|times|days|weeks|months|years|characters|letters|digits|users|accounts|failures|errors|requests|tokens|passwords|keys)$/i
        .test(hide.first)) return whole;
      if (hide.words >= 2 &&
          (SECRET_PLAIN_GUARD.test(hide.first) ||
           SECRET_ADVERB_WORDS.test(hide.first) ||
           (SECRET_PROSE_WORDS.test(hide.first) &&
            !SECRET_PHRASE_SOFT.test(hide.first)))) return whole;
      privateFile = true;
      return `${name}${sep}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED,
    (whole, value: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      return `${hide.text}${sep}${name}`;
    });
  out = out.replace(SECRET_PROSE_APPOSITIVE,
    (whole, name: string, open: string, value: string, close: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}${close}`;
    });
  out = out.replace(SECRET_PROSE_PARENTHETICAL,
    (whole, name: string, open: string, value: string, close: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}${close}`;
    });
  out = out.replace(SECRET_PROSE_DASH,
    (whole, name: string, open: string, value: string, close?: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}${close ?? ""}`;
    });
  out = out.replace(SECRET_PROSE_QUESTION,
    (whole, name: string, open: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_SEMICOLON,
    (whole, name: string, open: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_SEMICOLON,
    (whole, value: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      return `${hide.text}${sep}${name}`;
    });
  out = out.replace(SECRET_PROSE_SEPARATOR,
    (whole, name: string, open: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_SEPARATOR,
    (whole, value: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      return `${hide.text}${sep}${name}`;
    });
  out = out.replace(SECRET_PROSE_UNCLOSED_APPOSITIVE,
    (whole, name: string, open: string, value: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      if (hide.rest.trim().split(/\s+/).filter(Boolean).length > 2) {
        return whole;
      }
      privateFile = true;
      return `${name}${open}${hide.text}`;
    });
  out = out.replace(SECRET_PROSE_BRACKET,
    (whole, name: string, open: string, value: string, close: string) => {
      const hide = phraseHide(value);
      if (!hide) return whole;
      privateFile = true;
      return `${name}${open}${hide.text}${close}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_ASSIGN,
    (whole, value: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      return `${hide.text}${sep}${name}`;
    });
  out = out.replace(SECRET_PROSE_REVERSED_BRACKET,
    (whole, open: string, value: string, close: string, sep: string, name: string) => {
      const hide = phraseHide(value, { keepArticle: true });
      if (!hide) return whole;
      privateFile = true;
      return `${open}${hide.text}${close}${sep}${name}`;
    });
  // Parenthetical/dash relative: a copula tail states the
  // value in prose (status words stay), a punctuation tail
  // hides secret-looking/quoted/PIN values only. A bare
  // plural with a plain number is a count, as relative.
  const hideRelativeTail = (
    whole: string, name: string, sep: string, value: string,
  ): string => {
    const core = value.replace(/[.!?;:]+$/, "");
    if (/^(?:tokens|passwords)$/i.test(name) && /^\d+$/.test(core)) {
      return whole;
    }
    if (/(?:is|are|was|were)(?:\s+not|n['\u2019]t)?\s*:?\s+(?:(?:set|changed|reset)\s+to\s+|called\s+|named\s+)?$/
      .test(sep)) {
      return hideProse(whole, `${name}${sep}`, value);
    }
    const hide = phraseHide(value);
    if (!hide) return whole;
    privateFile = true;
    return `${name}${sep}${hide.text}`;
  };
  out = out.replace(SECRET_PROSE_PAREN_RELATIVE, hideRelativeTail);
  out = out.replace(SECRET_PROSE_DASH_RELATIVE, hideRelativeTail);
  // Direct adjacency: a secret-looking/quoted value
  // always hides; a plain word/phrase or PIN hides only
  // bare or before a status/time tail ("password
  // correcthorse", "password sunshine day was
  // rejected"), so ordinary compounds and prose
  // ("password manager", "password security tips",
  // "password expires today", "token 5000") stay
  // readable. PROVISIONAL bound — compound ambiguity
  // is real; director eyeball is the craft gate.
  const SECRET_ADJACENT_GUARD =
    /^(?:file|files|folder|folders|name|value|text|word|words|app|document|link|url|site|system|service|before|after|during|until|since|while|when|once|again|first|next|then|attempts|tries|times|days|weeks|months|years|characters|letters|digits|users|accounts|failures|errors|requests|tokens|passwords|keys|security|recovery|change|changes|history|vault|generator|checker|support|authentication|entry|update|updates|verification|confirmation|rotation|management|tips|tip|expires|expire|works|fails|helps|protects|secures|unlocks|opens|grants|allows|prevents|keeps|stays|remains|needs|requires|matches|differs|belongs|applies|exists|matters|counts|starts|ends|begins|continues|follows|precedes|includes|excludes|supports|blocks|limits|required|missing|expired|invalid|wrong|empty|none|set|unset|present|absent|needed|unknown|redacted|hidden|protected|encrypted|stored|saved|shared|forgotten|lost|accepted|rejected|locked|unlocked|disabled|enabled|active|inactive|available|unavailable|important|essential|confidential|sensitive|necessary|mandatory|optional|generated|chosen|typed|entered|provided|given|known|visible|masked|shown|displayed|rotated|revoked|refreshed|renewed|updated|created|deleted|removed|added|issued|granted|denied|checked|verified|tested|used|listed|leaked|exposed|compromised|stolen|published|documented|mentioned|described|explained|included|excluded|supported|allowed|blocked|limited|counted|measured|reported|logged|audited|called|named|backup|current|previous|admin|user|system|default|master|primary|secondary|initial|temp)$/i;
  out = out.replace(SECRET_PROSE_ADJACENT,
    (whole, name: string, sep: string, value: string,
     offset: number, full: string) => {
      const first = splitPhraseValue(value).first;
      const quoted = /^["'`]/.test(first);
      const core = valueCore(first).core;
      if (quoted || secretLookingValue(core)) {
        return hideProse(whole, `${name}${sep}`, value);
      }
      const hide = phraseHide(value);
      if (!hide) return whole;
      if (SECRET_ADJACENT_GUARD.test(hide.first)) return whole;
      if (hide.words >= 2 &&
          (SECRET_PLAIN_GUARD.test(hide.first) ||
           SECRET_ADVERB_WORDS.test(hide.first) ||
           (SECRET_PROSE_WORDS.test(hide.first) &&
            !SECRET_PHRASE_SOFT.test(hide.first)))) {
        // Adjacent greeting-first value ("password hello
        // sunshine", bare or status tail only, checked
        // below) hides; other guard-first compounds
        // ("password manager opens") stay. PROVISIONAL.
        if (!/^(?:hello|hi|hey|welcome|goodbye|bye)$/i.test(hide.first)) {
          return whole;
        }
      }
      // A bare number after a token name is a usage count.
      if (/^\d+$/.test(hide.first) &&
          /(?:tokens?|private pass(?:es)?)$/i.test(name)) return whole;
      const after = `${hide.rest}${full.slice(offset + whole.length)}`;
      if (!/^(?:\s*[.!?;:,)\]}]|\s*$|\s+(?:was|were|expired|failed|worked|rejected|accepted|today|yesterday|tonight|now|again|please)\b|\s+(?:is|are)\s+(?:wrong|required|expired|invalid|correct|strong|weak|rejected|accepted|missing|empty)\b|\s+and\s+(?=[A-Za-z\"'`]))/i
        .test(after)) return whole;
      privateFile = true;
      return `${name}${sep}${hide.text}`;
    });
  // Further list items after a hidden value hide too; loop
  // because each pass reveals the next "(hidden) and …" joint.
  for (let i = 0; i < 16; i++) {
    const next = out.replace(SECRET_LIST_NEXT,
      (whole, hidden: string, joint: string, value: string) => {
        const hide = phraseHide(value);
        // A following secret name ("(hidden), api key: ...")
        // is the next label, not another list value.
        if (!hide || /^(?:api|private|secret|client|access|auth|refresh|bearer)$/i
          .test(hide.first)) return whole;
        privateFile = true;
        return `${hidden}${joint}${hide.text}`;
      });
    if (next === out) break;
    out = next;
  }
  out = out.replace(SECRET_VALUE_SHAPE, () => {
    privateFile = true;
    return "(hidden)";
  });
  for (const [re, words] of SECRET_ENV_NAME_WORDS) out = out.replace(re, words);
  for (const [re, words] of SECRET_NAME_WORDS) out = out.replace(re, words);
  // Operator check vocabulary, same rule as the workflow swaps.
  out = out
    .replace(/\bsmoke tests?\b/gi, (m) => (/s$/i.test(m) ? "quick automatic checks" : "quick automatic check"))
    .replace(/\bsmoke[- ](?:checks?|gates?)\b/gi, (m) => (/s$/i.test(m) ? "quick checks" : "quick check"));
  return { text: out, privateFile };
}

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
  const secretPlain = plainSecretWords(text);
  if (secretPlain.privateFile) privateFile = true;
  const noPaths = secretPlain.text.replace(PATH_TOKEN, label);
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
  const plain = plainApprovalText(noUrls, home);
  // P12.5 slice 3: upstream raw messages naming the legacy brand
  // read as FeverBug in plain fields. Compat identifiers survive:
  // RA.md (lookahead), RA_* env (word boundary), ~/.ra (lowercase).
  return { ...plain, text: plain.text.replace(/\bRA\b(?!\.md\b)/g, BRAND.proseName) };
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

/** Honest starter stand-in when a workflow description cannot be
 *  said in plain words without inventing what it does. */
export const PLAIN_WORKFLOW_FALLBACK =
  "A saved multi-step plan. Open it to see each step in plain words before anything runs.";

/** Longest starter workflow-card description before an ellipsis. */
export const PLAIN_WORKFLOW_DESCRIPTION_CAP = 240;

// Bundled workflows get hand-written starter copy: their file
// descriptions are written for the operator ("MoA review of a git
// diff, gated by scoped tests…"), and no word swap makes that read
// like plain English. Keyed by workflow name; an unknown name
// falls through to the generic translation below. Each entry also
// carries a signature fragment of the bundled description: a user
// workflow that merely reuses a bundled name for a different job
// must not inherit copy that would misdescribe it. PROVISIONAL
// wording — director eyeball is the craft gate.
const KNOWN_WORKFLOW_PLAIN: Record<string, { signature: RegExp; text: string }> = {
  "review-change": { signature: /moa review/i, text:
    "Ask several AI helpers to review your latest changes, run the automatic checks for the changed part, and give you a clear verdict." },
  "pilot-fix": { signature: /fleet pilot/i, text:
    "Look into a problem, write an automatic check that shows it, fix only the agreed files, run the automatic checks again, and have another AI helper check the result." },
  "matrix-refresh": { signature: /harness profile/i, text:
    `Draft updates to how ${BRAND.proseName} talks to each AI model, run quick automatic checks on them, then apply only the ones that pass.` },
  "meta-watch": { signature: /meta watch/i, text:
    "Once a day, check how AI models are ranking, compare with yesterday, and note anything that moved a lot." },
  "pack-inventory": { signature: /test-suite inventory/i, text:
    "List the automatic checks for one of your projects. It only looks — it changes nothing." },
  "profile-iterate": { signature: /profile iteration/i, text:
    `Look at how one AI model did in automatic checks, suggest one improvement to how ${BRAND.proseName} talks to it, and check the idea safely. It never applies the change for you.` },
};

// Jargon that must never reach a starter workflow card or input
// help, however the workflow file was written. Checked after
// translation; anything still matching falls back instead of
// leaking.
const WORKFLOW_JARGON =
  /\b(?:moa|legion|harness|worktrees?|lanes?|tokens?|daemon|sse|apis?|pid|terminal|endpoint|urls?|cwd|argv)\b|(?<!\.)\b(?:json|html)\b|pass@/i;

// Phrase-first plain-words swaps for unknown workflows and input
// help. Order matters: longer phrases before the single words
// inside them.
const WORKFLOW_PLAIN_SWAPS: Array<[RegExp, string]> = [
  [/\bRA\b(?!\.md\b)/g, BRAND.proseName],
  [/pass@\d+(?:\.\d+)?/gi, "test success rate"],
  // A typed-option instruction starter cannot act on; the rest of
  // the sentence carries the meaning.
  [/\bbind with --[a-z][\w-]*;?\s*/gi, ""],
  [/\bgit diff\b/gi, "latest changes"],
  [/\bscoped test files for the gate\b/gi, "automatic check files for the changed part"],
  [/\bscoped tests\b/gi, "tests for the changed part"],
  [/\bscoped test files\b/gi, "test files for the changed part"],
  [/\bscoped\b/gi, "narrowed"],
  [/\bsmoke tests?\b/gi, "quick tests"],
  [/\bharness profiles\b/gi, "AI model setups"],
  [/\bharness profile\b/gi, "AI model setup"],
  [/\bprofile candidates?\b/gi, "suggested AI model setups"],
  [/\bcandidate profiles\b/gi, "suggested AI model setups"],
  [/\bsnapshot-fetch\b/gi, "ranking fetch"],
  [/\bsnapshot-scout\b/gi, "ranking check"],
  [/\bjson array\b/gi, "list"],
  [/\bhtml table\b/gi, "web table"],
  [/\burls\b/gi, "web addresses"],
  [/\burl\b/gi, "web address"],
  [/\byyyy-mm-dd\b/gi, "year-month-day"],
  [/\brecorded mode\b/gi, "practice run"],
  [/\brecorded runs\b/gi, "practice runs"],
  [/\brecorded run\b/gi, "practice run"],
  [/\brecorded\b/gi, "practice"],
  [/\bcaller-fetched\b/gi, "already-fetched"],
  [/\bcaller-supplied\b/gi, "supplied by you"],
  [/\bfetch live\b/gi, "fetch now"],
  [/\bscope fence\b/gi, "agreed file list"],
  [/\bfence file\b/gi, "agreed file"],
  [/\bfence\b/gi, "agreed file list"],
  [/\brepo-relative\b/gi, "inside-the-project"],
  [/\brelative to\b/gi, "inside"],
  [/\bdefault binding\b/gi, "usual choice"],
  [/\bbinding\b/gi, "choice"],
  [/\bbind\b/gi, "choose"],
  [/\bbench summary\b/gi, "test summary"],
  [/\bbench\b/gi, "test"],
  [/\bmeta_log\b/gi, "log"],
  [/\btool worker\b/gi, "helper"],
  [/\bcompressed\b/gi, "shortened"],
  [/\bchars\b/gi, "characters"],
  [/\brunid\b/gi, "run name"],
  [/\bmoa\b/gi, "several AI helpers together"],
  [/\blegion\b/gi, "a team of AI helpers"],
  [/\bharness\b/gi, "AI model setup"],
  [/\bprofiles\b/gi, "AI model setups"],
  [/\bprofile\b/gi, "AI model setup"],
  [/\bworktrees\b/gi, "separate copies of your project"],
  [/\bworktree\b/gi, "separate copy of your project"],
  [/\blanes\b/gi, "AI choices"],
  [/\blane\b/gi, "AI choice"],
  [/\bbudget ?tokens?\b/gi, "AI usage limit"],
  [/\btokens\b/gi, "AI usage"],
  [/\btoken\b/gi, "AI usage"],
  [/\bdaemon\b/gi, `${BRAND.proseName} on this computer`],
  [/\bsse\b/gi, "live updates"],
  [/\bapis\b/gi, "connections"],
  [/\bapi\b/gi, "connection"],
  [/\bpid\b/gi, "process number"],
  [/\bterminal\b/gi, "typed commands"],
  [/\bendpoint\b/gi, "connection"],
  [/\bgated by\b/gi, "checked by"],
  [/\bgates\b/gi, "checks"],
  [/\bgate\b/gi, "check"],
  [/\bfleet\b/gi, "your projects"],
  [/\bpack\b/gi, "project guide"],
  [/\bsynthesis\b/gi, "summary"],
  [/\bcandidates\b/gi, "suggestions"],
  [/\bcandidate\b/gi, "suggestion"],
  [/\bdeterministic\b/gi, "repeatable"],
  [/\bsnapshots\b/gi, "saved copies"],
  [/\bsnapshot\b/gi, "saved copy"],
  [/\bthreshold\b/gi, "agreed limit"],
  [/\binventory\b/gi, "list"],
  [/\brepositor(?:y|ies)\b/gi, "project"],
  [/\brepo\b/gi, "project"],
  [/\bdiff\b/gi, "changes"],
  [/\bcwd\b/gi, "project folder"],
  [/\bargv\b/gi, "command details"],
  [/\bcli\b/gi, BRAND.proseName],
  [/(?<!\.)\bjson\b/gi, "saved data"],
  [/(?<!\.)\bhtml\b/gi, "web page"],
  [/\bid\b/gi, "name"],
  // Starter says "automatic checks" everywhere (plan commands,
  // gate line, results teaching) — never the operator word.
  // Phrase swaps above chain into these ("smoke tests" -> "quick
  // automatic checks", "bench" -> "automatic check").
  [/\ba test\b/gi, "an automatic check"],
  [/\btests\b/gi, "automatic checks"],
  [/\btesting\b/gi, "automatic checking"],
  [/\btest\b/gi, "automatic check"],
  // Any other typed option is an instruction starter cannot use.
  [/--[a-z][\w-]*/gi, "a typed option"],
];

/**
 * Shared starter translation for workflow text that already went
 * through plainMessageText (paths/URLs/secret names plain): phase
 * tags dropped, emoji and control characters stripped, schema
 * shapes ("[{id, model}]") read as "list", backticks dropped,
 * slash tokens with a file extension that the path pass missed
 * (angle-bracket placeholders) become plain labels — prose
 * slashes (and/or, 1/2) have no extension and stay — then the
 * phrase-first jargon swaps.
 */
function applyPlainSwaps(scanned: string): PlainApprovalText {
  let privateFile = false;
  let text = scanned
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    // Phase tags are programme bookkeeping, not meaning.
    .replace(/\(\s*P\d+(?:\.\d+)*[^)]*\)/gi, "")
    // No emoji on starter surfaces, whatever the file says.
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
    .replace(/\[\{[^{}]*\}\]/g, "list")
    .replace(/`/g, "");
  text = text.replace(/[^\s"'`()[\]{};]+/g, (token) => {
    const trail = token.match(/[.,;:!?]+$/)?.[0] ?? "";
    const core = trail ? token.slice(0, -trail.length) : token;
    if (!core.includes("/") || !/\.[A-Za-z0-9]{1,8}$/.test(core)) return token;
    const label = plainPathLabel(core.replace(/[<>]/g, ""));
    if (label === "a private file") privateFile = true;
    return label + trail;
  });
  text = text.replace(/<([^>\s]{1,64})>/g, "$1");
  for (const [re, words] of WORKFLOW_PLAIN_SWAPS) text = text.replace(re, words);
  text = text
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, " ")
    .trim();
  return { text, privateFile };
}

/** Cap plain text at a sentence end or an ellipsis, never mid-word. */
function capPlainText(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const cut = text.slice(0, cap - 1);
  const sentence = cut.lastIndexOf(". ");
  return sentence > cap / 2 ? cut.slice(0, sentence + 1) : `${cut.trimEnd()}…`;
}

/**
 * Starter workflow-card description. Bundled workflows use the
 * hand-written copy above; an unknown workflow's own description is
 * translated (paths/URLs/secret names via plainMessageText, then
 * jargon swaps, phase tags like "(P5.3)" dropped). Missing, empty,
 * jargon-only, or still-jargon text falls back to an honest
 * stand-in rather than leaking operator words or inventing a
 * purpose. Advanced keeps the raw file description untouched.
 */
export function plainWorkflowDescription(
  name: unknown,
  description: unknown,
  home: string = homedir(),
): PlainApprovalText {
  const raw = typeof description === "string" ? description : "";
  // Path/secret scan runs even for known copy so the private-file
  // warning still fires when the file description names one.
  const scanned = plainMessageText(raw, home);
  const known = typeof name === "string" ? KNOWN_WORKFLOW_PLAIN[name] : undefined;
  if (known && known.signature.test(raw)) {
    return { text: known.text, privateFile: scanned.privateFile };
  }

  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return { text: PLAIN_WORKFLOW_FALLBACK, privateFile: scanned.privateFile };
  // Mostly-jargon text cannot be rescued by swaps — it would read
  // as nonsense. Say less, honestly.
  const jargonHits = words.filter((w) => WORKFLOW_JARGON.test(w)).length;
  if (jargonHits / words.length > 0.35) {
    return { text: PLAIN_WORKFLOW_FALLBACK, privateFile: scanned.privateFile };
  }

  const swapped = applyPlainSwaps(scanned.text);
  const privateFile = scanned.privateFile || swapped.privateFile;
  let text = swapped.text;
  if (!text || WORKFLOW_JARGON.test(text)) {
    return { text: PLAIN_WORKFLOW_FALLBACK, privateFile };
  }
  text = capPlainText(text, PLAIN_WORKFLOW_DESCRIPTION_CAP);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?…]$/.test(text)) text += ".";
  return { text, privateFile };
}

/** Honest starter stand-in when a skill description cannot be
 *  said in plain words without inventing what the skill does. */
export const PLAIN_SKILL_FALLBACK =
  `A saved recipe ${BRAND.proseName} can follow. Advanced mode shows the author's exact words.`;

/** Longest starter skill-card description before an ellipsis. */
export const PLAIN_SKILL_DESCRIPTION_CAP = 240;

// Bundled skills get hand-written starter copy, same rule as
// bundled workflows: their file descriptions are written for the
// operator ("Review a diff like an adversary…", "Turn a range of
// commits…"). Keyed by skill name, each guarded by a signature
// fragment of the bundled description so a user/project skill that
// merely reuses a bundled name for a different job never inherits
// copy that would misdescribe it. PROVISIONAL wording — director
// eyeball is the craft gate.
const KNOWN_SKILL_PLAIN: Record<string, { signature: RegExp; text: string }> = {
  "de-slop": { signature: /ai-slop|glassmorphism/i, text:
    "Check a screen or piece of code for generic, AI-made-looking design and replace it with real design choices." },
  "debug-loop": { signature: /debug by evidence/i, text:
    "Find a bug by evidence: make it happen again, narrow it down, and check one change at a time instead of guessing." },
  "docs-writer": { signature: /docs that match/i, text:
    "Write help pages that match how the thing really works, with examples that actually run, and update them when the code changes." },
  "perf-hunt": { signature: /performance problems by measurement/i, text:
    "Find why something is slow by measuring first, fix the proven cause, then measure again the same way." },
  "plan-first": { signature: /plan before the code/i, text:
    "Write the plan before the code — what will change, in what order, and how it will be checked." },
  promptup: { signature: /rough request into a clear/i, text:
    "Turn a rough request into a clear one, and show what changed and why." },
  "refactor-safe": { signature: /refactor without changing/i, text:
    "Tidy up code without changing what it does, in small safe steps, running the automatic checks after each one." },
  "release-notes": { signature: /range of commits/i, text:
    "Turn a set of saved changes into honest notes about what is new, with anything that might break things listed first." },
  "review-diff": { signature: /review a diff/i, text:
    "Read the latest changes like a critic — mistakes, missing automatic checks, secrets, error cases — with each finding tied to an exact place." },
  "ship-it": { signature: /verify-commit-push/i, text:
    "The finishing checklist: automatic checks pass with real numbers, changes reviewed, help pages current, and everything saved and backed up." },
  "test-first": { signature: /failing test before/i, text:
    "Write an automatic check that fails first, then make the change, so the check proves the new behaviour really works." },
};

// Skill-author vocabulary on top of the shared workflow swaps.
const SKILL_PLAIN_SWAPS: Array<[RegExp, string]> = [
  [/\bRA\b(?!\.md\b)/g, BRAND.proseName],
  [/\bcommits\b/gi, "saved changes"],
  [/\bcommit\b/gi, "saved change"],
  [/\brefactoring\b/gi, "tidying up"],
  [/\brefactor\b/gi, "tidy up"],
  [/\bfrontmatter\b/gi, "header"],
  [/\bregex\b/gi, "pattern"],
  [/\blinting\b/gi, "style checking"],
  [/\blint\b/gi, "style check"],
  [/\bdeploying\b/gi, "publishing"],
  [/\bdeploy\b/gi, "publish"],
  [/\bmarkdown\b/gi, "formatted text"],
  [/\bcodebase\b/gi, "code"],
  [/\bregressions\b/gi, "breakages"],
  [/\bregression\b/gi, "breakage"],
  [/\bchangelog\b/gi, "list of changes"],
  [/\bflake\b/gi, "on-off failure"],
  [/\bcommitted\b/gi, "saved"],
  [/\bui\b/gi, "screen"],
];

const SKILL_JARGON =
  /\b(?:refactor(?:ing)?|frontmatter|regex|lint(?:ing)?|commits?|markdown|codebase|regressions?|changelog|flake)\b/i;

/**
 * Shared starter translation for skill-author text (description,
 * when-to-use): bundled hand copy when the signature matches,
 * otherwise the author's words translated (paths, URLs and secret
 * names via plainMessageText — a signed URL never reaches starter
 * whole — then the shared jargon swaps plus skill-author
 * vocabulary, emoji/control stripped, capped). Missing, empty,
 * short, mostly-jargon, or still-jargon text falls back to an
 * honest stand-in rather than leaking author jargon or inventing
 * a purpose. Advanced keeps the raw text exactly.
 */
function plainSkillAuthorText(
  name: unknown,
  rawText: unknown,
  home: string,
  knownCopy: Record<string, { signature: RegExp; text: string }>,
  fallback: string,
  cap: number,
): PlainApprovalText {
  const raw = typeof rawText === "string" ? rawText : "";
  // Path/secret scan runs even for known copy so the private-file
  // warning still fires when the file text names one.
  const scanned = plainMessageText(raw, home);
  const known = typeof name === "string" ? knownCopy[name] : undefined;
  if (known && known.signature.test(raw)) {
    return { text: known.text, privateFile: scanned.privateFile };
  }

  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return { text: fallback, privateFile: scanned.privateFile };
  const jargonHits = words.filter((w) => WORKFLOW_JARGON.test(w) || SKILL_JARGON.test(w)).length;
  if (jargonHits / words.length > 0.35) {
    return { text: fallback, privateFile: scanned.privateFile };
  }

  const swapped = applyPlainSwaps(scanned.text);
  let text = swapped.text;
  for (const [re, plain] of SKILL_PLAIN_SWAPS) text = text.replace(re, plain);
  text = text.replace(/\s+/g, " ").trim();
  const privateFile = scanned.privateFile || swapped.privateFile;
  if (!text || WORKFLOW_JARGON.test(text) || SKILL_JARGON.test(text)) {
    return { text: fallback, privateFile };
  }
  text = capPlainText(text, cap);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?…]$/.test(text)) text += ".";
  return { text, privateFile };
}

/**
 * Starter skill-card description (also the starter import/remove
 * preview description). See plainSkillAuthorText.
 */
export function plainSkillDescription(
  name: unknown,
  description: unknown,
  home: string = homedir(),
): PlainApprovalText {
  return plainSkillAuthorText(
    name, description, home, KNOWN_SKILL_PLAIN,
    PLAIN_SKILL_FALLBACK, PLAIN_SKILL_DESCRIPTION_CAP,
  );
}

/** Honest starter stand-in when a skill's when-to-use cannot be
 *  said in plain words without inventing a trigger. */
export const PLAIN_SKILL_WHEN_FALLBACK =
  "The skill file explains this in technical words — Advanced mode shows the exact words.";

/** Longest starter skill when-to-use before an ellipsis. */
export const PLAIN_SKILL_WHEN_CAP = 240;

// Bundled skills' when-to-use lines get hand-written starter copy,
// same rule as their descriptions: the file lines are written for
// the operator ("touching code whose regressions would be
// silent", "not already proven by a profile"). Keyed by skill
// name, each guarded by a signature fragment so a user/project
// skill reusing a bundled name for a different job never inherits
// copy that would misdescribe it. PROVISIONAL wording — director
// eyeball is the craft gate.
const KNOWN_SKILL_WHEN_PLAIN: Record<string, { signature: RegExp; text: string }> = {
  "de-slop": { signature: /machine-generated|before showing any ui/i, text:
    "A screen or page looks machine-made, or before you show screen work to anyone." },
  "debug-loop": { signature: /cause is not already proven: a crash/i, text:
    "Something fails — a crash, a wrong result, an on-off failure — and the cause is not proven yet." },
  "docs-writer": { signature: /docs now lie/i, text:
    "You are writing or fixing help pages, or the help pages no longer match how things work." },
  "perf-hunt": { signature: /not already proven by a profile/i, text:
    "Something is slow or heavy and the cause is not proven by measuring yet." },
  "plan-first": { signature: /more than one plausible approach|expensive to undo/i, text:
    "A job touches several files, could be done more than one way, or would be hard to undo." },
  promptup: { signature: /vague|missing the details an agent/i, text:
    `Your request is rough or missing details ${BRAND.proseName} would otherwise have to guess.` },
  "refactor-safe": { signature: /must keep doing exactly/i, text:
    "You are tidying or renaming code that must keep doing exactly what it does today." },
  "release-notes": { signature: /what changed between two versions/i, text:
    "You are telling people what changed between two versions." },
  "review-diff": { signature: /did not write line by line/i, text:
    "Before you trust changes you did not write line by line yourself — including your own earlier work." },
  "ship-it": { signature: /believed finished/i, text:
    "Work looks finished and is about to be saved, backed up, or handed over." },
  "test-first": { signature: /regressions would be silent/i, text:
    "You are fixing a bug or adding something with a result you can check." },
};

/**
 * Starter skill-import "use it when" line. See
 * plainSkillAuthorText. The import body preview deliberately does
 * NOT go through this: it is the trust-decision evidence, shown
 * verbatim with only paths/secret names plain.
 */
export function plainSkillWhenToUse(
  name: unknown,
  whenToUse: unknown,
  home: string = homedir(),
): PlainApprovalText {
  return plainSkillAuthorText(
    name, whenToUse, home, KNOWN_SKILL_WHEN_PLAIN,
    PLAIN_SKILL_WHEN_FALLBACK, PLAIN_SKILL_WHEN_CAP,
  );
}

/** Honest starter stand-in when input help cannot be said in
 *  plain words without inventing what the input is for. */
export const PLAIN_WORKFLOW_INPUT_HELP_FALLBACK =
  "The workflow file explains this in technical words — Advanced mode shows the exact words.";

/** Longest starter workflow input help before an ellipsis. */
export const PLAIN_WORKFLOW_INPUT_HELP_CAP = 300;

/**
 * Starter workflow input help: the workflow file's own words with
 * paths/URLs/secret names plain (plainMessageText) and operator
 * jargon swapped for plain words (same machinery as the card
 * description). Unlike the card, short plain help passes through
 * as written ("Replacement text") and no full stop is invented;
 * missing/empty help stays empty so the form shows no help line.
 * Mostly-jargon or still-jargon help falls back to an honest
 * stand-in rather than leaking or inventing a purpose. Advanced
 * keeps the raw file words untouched.
 */
export function plainWorkflowInputHelp(
  description: unknown,
  home: string = homedir(),
): PlainApprovalText {
  if (typeof description !== "string" || !description.trim()) {
    return { text: "", privateFile: false };
  }
  const scanned = plainMessageText(description, home);
  const words = description.trim().split(/\s+/).filter(Boolean);
  // Mostly-jargon help cannot be rescued by swaps — it would read
  // as nonsense. Say less, honestly (same bar as the card).
  const jargonHits = words.filter((w) => WORKFLOW_JARGON.test(w)).length;
  if (jargonHits / words.length > 0.35) {
    return { text: PLAIN_WORKFLOW_INPUT_HELP_FALLBACK, privateFile: scanned.privateFile };
  }
  const swapped = applyPlainSwaps(scanned.text);
  const privateFile = scanned.privateFile || swapped.privateFile;
  let text = swapped.text;
  if (!text || WORKFLOW_JARGON.test(text)) {
    return { text: PLAIN_WORKFLOW_INPUT_HELP_FALLBACK, privateFile };
  }
  text = capPlainText(text, PLAIN_WORKFLOW_INPUT_HELP_CAP);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return { text, privateFile };
}

// Input-name words that are operator jargon on their own.
const PLAIN_INPUT_NAME_WORDS: Record<string, string> = {
  snapshot: "saved copy",
  profile: "AI model setup",
  profiles: "AI model setups",
  harness: "AI model setup",
  lane: "AI choice",
  token: "AI usage",
  daemon: BRAND.proseName,
  worktree: "separate copy",
  moa: "several AI helpers",
  legion: "AI team",
  endpoint: "connection",
  pid: "process number",
  sse: "live updates",
  api: "connection",
  terminal: "typed commands",
  json: "saved data",
  cwd: "project folder",
  argv: "command details",
  cli: BRAND.proseName,
  fence: "agreed file list",
  pack: "project guide",
  perf: "speed",
  candidate: "suggestion",
  candidates: "suggestions",
  test: "automatic check",
  tests: "automatic checks",
  testing: "automatic checking",
  smoke: "quick",
  id: "name",
};

/**
 * Starter workflow input label: the input's own name in plain
 * words ("fetchTimeoutMs" → "Fetch timeout (milliseconds)",
 * "testFiles" → "Automatic check files", "runId" → "Run name"). A path-like
 * or secret-looking name reads "Setting" instead of leaking; the
 * raw name is still what the form submits, and advanced shows it.
 */
export function plainInputName(name: unknown): string {
  if (typeof name !== "string") return "Setting";
  const raw = name.trim();
  if (!raw || /[\\/]/.test(raw) || looksSecret(raw)) return "Setting";
  let unit = "";
  let base = raw;
  if (/Ms$/.test(base) && base.length > 2) {
    unit = " (milliseconds)";
    base = base.slice(0, -2);
  }
  const words = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => PLAIN_INPUT_NAME_WORDS[w.toLowerCase()] ?? w.toLowerCase());
  if (!words.length) return "Setting";
  const label = words.join(" ");
  const capped = label.length > PLAIN_PROJECT_NAME_CAP
    ? `${label.slice(0, PLAIN_PROJECT_NAME_CAP - 1).trimEnd()}…`
    : label;
  return capped.charAt(0).toUpperCase() + capped.slice(1) + unit;
}

// Names that are proper names, not slugs to split apart.
const PLAIN_DISPLAY_PROPER: Record<string, string> = {
  promptup: "PromptUp",
  "de-slop": "De-slop",
};

/**
 * Starter display name for a skill/workflow/step ("meta-watch" →
 * "Meta watch", "perf-hunt" → "Speed hunt", "fetchTimeout" →
 * "Fetch timeout"). A name already written as words keeps its own
 * words. Path-like, URL-like or secret-looking names read as the
 * fallback instead of leaking; huge names are capped, controls and
 * emoji stripped. Display only — the raw name is still what
 * selection/submission uses, and advanced shows it exactly.
 */
export function plainDisplayName(name: unknown, fallback = "A saved item"): string {
  if (typeof name !== "string") return fallback;
  const raw = name.trim();
  if (!raw || /[\\/]/.test(raw) || /^https?:/i.test(raw) || looksSecret(raw)) return fallback;
  const proper = PLAIN_DISPLAY_PROPER[raw.toLowerCase()];
  if (proper) return proper;
  if (/\s/.test(raw)) {
    // Already words: keep them, minus controls/emoji, capped. A
    // secret-looking word anywhere hides the whole name.
    const flat = raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
      .replace(/\s+/g, " ").trim();
    if (!flat || flat.split(" ").some((w) => looksSecret(w))) return fallback;
    return flat.length > PLAIN_PROJECT_NAME_CAP
      ? `${flat.slice(0, PLAIN_PROJECT_NAME_CAP - 1).trimEnd()}…`
      : flat;
  }
  const label = plainInputName(raw);
  return label === "Setting" ? fallback : label;
}

/**
 * Starter version of a sentence that quotes slug names ('perf-hunt',
 * "meta-watch", `max_tokens`, 'fetchTimeout'): quoted slugs become
 * their plain display name in curly quotes, so a server/CLI sentence
 * can be shown in starter without raw slug jargon. Single plain
 * words ('recorded', 'pack') and unquoted text are left exactly as
 * written; a secret-looking slug reads as the fallback, never raw.
 * Display only — advanced keeps the exact sentence.
 */
export function plainQuotedSlugs(text: unknown, fallback = "a saved item"): string {
  if (typeof text !== "string") return "";
  return text.replace(/["'\u201c\u2018`]([A-Za-z0-9][A-Za-z0-9_-]{0,999})["'\u201d\u2019`]/g, (whole, token: string) => {
    const slugLike = /[-_]/.test(token) || /[a-z][A-Z]/.test(token) || looksSecret(token);
    return slugLike ? `\u201c${plainDisplayName(token, fallback)}\u201d` : whole;
  });
}

/** Longest starter structured-default display before an ellipsis. */
export const PLAIN_STRUCTURED_DEFAULT_CAP = 220;

// One string inside a structured default: verbatim only when it is
// short, plain, and neither path-like nor secret-looking. Paths get
// their plain label; secrets are never shown (the raw value still
// submits untouched — display only, advanced keeps raw JSON).
function plainStructuredString(value: string, home: string): PlainApprovalText {
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
    .replace(/\s+/g, " ").trim();
  if (!flat) return { text: "empty text", privateFile: false };
  if (looksSecret(flat) || flat.split(/[\\/]+/).some((s) => looksSecret(s))) {
    return { text: "a private value", privateFile: true };
  }
  if (/^https?:\/\//i.test(flat)) return plainMessageText(flat, home);
  if (/[\\/]/.test(flat) || /^\.env($|\.)/.test(flat) || /\.(pem|key|p12|pfx)$/i.test(flat)) {
    return plainApprovalText(flat, home);
  }
  return {
    text: flat.length > 60 ? `${flat.slice(0, 59).trimEnd()}…` : flat,
    privateFile: false,
  };
}

/**
 * Starter display of a structured (JSON) workflow-input default:
 * lists and sets of details in plain words, never raw JSON syntax
 * ("Empty list — nothing in it yet", "List with 1 item: hooks.test.ts
 * in tests", "Set of details with 3 entries: Id, Model, Family").
 * Counts are the real counts; at most three items / four entry names
 * are spelled out and the rest are counted honestly ("and 2 more").
 * Nested structures are summarised, never dumped, so a huge or deep
 * default cannot flood the form or leak a secret-looking string
 * inside it. Display only: an untouched field submits the raw
 * default exactly as before, and advanced keeps raw JSON.
 */
export function plainStructuredDefault(
  value: unknown,
  home: string = homedir(),
): PlainApprovalText {
  let privateFile = false;
  const describe = (v: unknown, depth: number): string => {
    if (v === null || v === undefined) return "nothing set";
    if (typeof v === "boolean") return v ? "yes" : "no";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "a number";
    if (typeof v === "string") {
      const plain = plainStructuredString(v, home);
      if (plain.privateFile) privateFile = true;
      return plain.text;
    }
    if (Array.isArray(v)) {
      if (!v.length) return depth === 0 ? "empty list — nothing in it yet" : "empty list";
      const shown = v.slice(0, 3).map((item) => describe(item, depth + 1));
      const more = v.length > 3 ? `, and ${v.length - 3} more` : "";
      return `list with ${v.length} item${v.length === 1 ? "" : "s"}: ${shown.join(", ")}${more}`;
    }
    if (typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      if (!entries.length) {
        return depth === 0 ? "empty set of details — nothing in it yet" : "empty set of details";
      }
      // Inside a list, a set is counted, not spelled out — the exact
      // entries are Advanced's raw JSON, not starter reading matter.
      if (depth > 0) return `a set of details (${entries.length} ${entries.length === 1 ? "entry" : "entries"})`;
      // Entry names in plain words; a secret-looking name hides both
      // itself and its value. Primitive values ride along only at the
      // top level of a small set — deeper values are summarised.
      const parts = entries.slice(0, 4).map(([key, val]) => {
        const name = plainInputName(key);
        if (name === "Setting") { privateFile = true; return "a private setting"; }
        if (depth === 0 && entries.length <= 3 &&
            (typeof val === "string" || typeof val === "number" || typeof val === "boolean")) {
          return `${name}: ${describe(val, depth + 1)}`;
        }
        return name;
      });
      const more = entries.length > 4 ? `, and ${entries.length - 4} more` : "";
      return `set of details with ${entries.length} ${entries.length === 1 ? "entry" : "entries"}: ${parts.join(", ")}${more}`;
    }
    return "a saved value";
  };
  let text = describe(value, 0);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (text.length > PLAIN_STRUCTURED_DEFAULT_CAP) {
    text = `${text.slice(0, PLAIN_STRUCTURED_DEFAULT_CAP - 1).trimEnd()}…`;
  }
  return { text, privateFile };
}

/**
 * Starter words for where a skill copy lives, from its raw source
 * ("bundled" / "user" / "project"). One shared phrasing for skill
 * cards, import-collision sentences, and remove copy labels, so
 * starter never reads the raw source word. Anything unrecognised —
 * including a hostile or future source string — reads as a generic
 * copy RA already has, never the raw value. Display only: the raw
 * source still drives precedence/removal, advanced shows it exactly.
 */
const COMPAT_SKILL_FOLDERS = new Set([".agents", ".claude", ".codex", ".cursor"]);

export function plainSkillSource(source: unknown, compat?: unknown): string {
  switch (source) {
    case "project":
      return "a copy that lives in this project";
    case "user": {
      // Compat-dir copy (another tool's folder): never "your personal
      // skills" — it may have been installed by that tool/marketplace.
      // Only the four known folders are named; a forged/hostile compat
      // value reads as a generic other-tool folder, never raw.
      if (typeof compat === "string" && compat.length > 0) {
        const where = COMPAT_SKILL_FOLDERS.has(compat)
          ? `another tool's skills folder (~/${compat}/skills)`
          : "another tool's skills folder";
        return `a copy in ${where}, which ${BRAND.proseName} reads but does not own`;
      }
      return "a copy in your personal skills";
    }
    case "bundled":
      return `the copy built into ${BRAND.proseName}`;
    default:
      return `a copy ${BRAND.proseName} already has`;
  }
}

/**
 * Starter words for a workflow agent step's role. The raw role is
 * operator vocabulary ("scout", "critic", "verify" — validation
 * already refuses anything outside the known six, so an unknown or
 * hostile value here is defence in depth and reads as generic help,
 * never raw). Returns a verb phrase: "Ask an AI helper to …".
 * Display only — advanced shows the exact role.
 */
export function plainStepRole(role: unknown): string {
  switch (role) {
    case "scout":
      return "look around and report what it finds";
    case "builder":
      return "build or change things";
    case "critic":
      return "check the work and point out problems";
    case "verify":
      return "double-check that things really work";
    case "docs":
      return "write or update the written guides";
    case "planner":
      return "make a plan before anything changes";
    default:
      return "help with this step";
  }
}

/**
 * Starter words for a workflow tool step's tool. Built-in tools get
 * hand-written plain copy (verb phrase after "…on this computer
 * to"); a workflow-declared or pack tool is the author's own helper,
 * named in plain display words (slug split, emoji/control stripped,
 * capped, secret/path/URL-like reads as a generic saved helper —
 * never the raw slug). Display only — advanced shows the exact tool.
 */
export function plainStepTool(tool: unknown): string {
  switch (tool) {
    case "grep":
      return "search the project's files for matching words";
    case "glob":
      return "list the files that match a pattern";
    case "read":
      return "read a file";
    case "git":
      return "look at the project's saved history";
    case "test":
      return "run the project's automatic checks";
    case "shell":
      return "run a command";
    default: {
      const name = plainDisplayName(tool, "");
      return name ? `do the \u201c${name}\u201d job` : "do a saved job";
    }
  }
}

/**
 * Starter description of one command a workflow plan can run, from
 * its argv. Starter never reads shell text: no program flags, no
 * `{cwd}`-style placeholders, no paths, no secret values. What it
 * reads is what the command does in human words — automatic
 * checks, a saved script (named by its purpose words), the
 * project's saved history, deleting files, fetching from the
 * internet (site words only) — because approving the plan is the
 * decision. Anything unrecognised, and any command the author
 * wrote out in full for a shell, says so honestly and points at
 * Advanced for the exact text. Display only — advanced keeps the
 * exact argv, and `privateFile` still flags a secret-looking file
 * anywhere in the argv so the UI warns.
 */
export interface PlainPlanCommand {
  text: string;
  privateFile: boolean;
}

function commandArgv(argv: unknown): string[] {
  if (!Array.isArray(argv)) return [];
  return argv
    .filter((a): a is string => typeof a === "string")
    // eslint-disable-next-line no-control-regex
    .map((a) => a.replace(/[\u0000-\u001f\u007f]/g, " ").trim())
    .filter(Boolean)
    .slice(0, 64);
}

function argvTouchesPrivateFile(tokens: string[]): boolean {
  return tokens.some((token) => {
    const value = token.includes("=") ? token.slice(token.indexOf("=") + 1) : token;
    return value.split(/[\\/]+/).some(
      (seg) => looksSecret(seg) || PRIVATE_FILE.test(seg),
    );
  });
}

/** Program word from argv[0]: folder, extension and version stripped. */
function programWord(token: string): string {
  const base = segmentsOf(token.replace(/^\{cwd\}[\\/]?/, "")).pop() ?? "";
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "").replace(/[\d.]+$/, "");
}

// Script-stem words that say nothing about purpose on their own,
// and entrypoint markers dropped from the end of a longer name
// ("apply-profiles-cli" is about applying setups, not about "cli").
const GENERIC_SCRIPT_STEMS = new Set([
  "index", "main", "app", "run", "start", "script", "mod", "__main__",
  "util", "utils", "helper", "helpers", "common", "shared", "lib",
  "core", "entry", "cli", "cmd", "runner", "tool", "tools",
]);
const SCRIPT_STEM_WORDS: Record<string, string> = {
  deploy: "publish",
  fetch: "bring-in",
  config: "settings",
  auth: "sign-in",
  db: "saved-information",
  sync: "update",
  init: "set-up",
};

/**
 * Purpose words for a script argument ("{cwd}/scripts/deploy.ts"
 * -> "Publish", "apply-profiles-cli.ts" -> "Apply AI model
 * setups"): the file stem split and translated, extension, folder,
 * version and entrypoint markers dropped. A generic, secret-looking
 * or placeholder stem returns "" — the caller reads a plain saved
 * script instead of inventing a purpose or leaking a file label.
 */
function scriptLabel(arg: string): string {
  const resolved = arg.replace(/^\{cwd\}[\\/]?/, "");
  const last = segmentsOf(resolved).pop() ?? "";
  if (!last || /\{[^}]*\}/.test(last)) return "";
  if (looksSecret(last) || PRIVATE_FILE.test(last)) return "";
  let stem = last;
  while (/\.[a-z0-9]{1,8}$/i.test(stem) && !stem.startsWith(".")) {
    stem = stem.replace(/\.[a-z0-9]{1,8}$/i, "");
  }
  const words = stem
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  while (words.length && /^v?\d+(\.\d+)*$/.test(words[words.length - 1]!)) words.pop();
  while (words.length > 1 && GENERIC_SCRIPT_STEMS.has(words[words.length - 1]!)) words.pop();
  if (!words.length || words.every((w) => GENERIC_SCRIPT_STEMS.has(w))) return "";
  if (words.join("").length < 2) return "";
  const slug = words.map((w) => SCRIPT_STEM_WORDS[w] ?? w).join("-");
  const name = plainDisplayName(slug, "");
  return name && !/\./.test(name) ? name : "";
}

/** Starter kind words for a file a command reads ("a code file"). */
function readFileKind(arg: string, home: string): string {
  const resolved = arg.replace(/^\{cwd\}[\\/]?/, "");
  const kind = writeScopeKind(resolved, home);
  if (kind === "private") return "a private file";
  if (kind === "decided") return "a file (which file is decided when it runs)";
  const singular = WRITE_KINDS[kind]?.[0];
  if (!singular || kind.endsWith("-folder") || kind === "folder" ||
      kind === "outside-folder" || kind === "home-folder" ||
      kind === "project-folder" || kind === "whole-computer") {
    return "a file";
  }
  return `${/^[aeiou]/i.test(singular) ? "an" : "a"} ${singular}`;
}

const CHECK_PROGRAMS = new Set(["pytest", "jest", "vitest", "mocha", "phpunit", "rspec"]);
const RUNTIME_PROGRAMS = new Set(["bun", "node", "deno", "python", "ruby", "php", "perl", "tsx", "ts-node"]);
const PACKAGE_PROGRAMS = new Set(["npm", "pnpm", "yarn", "pip", "uv", "cargo", "gem", "composer", "go", "make", "cmake", "ninja", "gradle", "mvn"]);
const SHELL_PROGRAMS = new Set(["sh", "bash", "zsh", "fish", "powershell", "pwsh", "cmd"]);

export function plainPlanCommand(argv: unknown, home: string = homedir()): PlainPlanCommand {
  const tokens = commandArgv(argv);
  const privateFile = argvTouchesPrivateFile(tokens);
  const say = (text: string): PlainPlanCommand => ({ text, privateFile });
  if (!tokens.length) return say("Run a saved command on this computer");
  const program = programWord(tokens[0]!);
  const args = tokens.slice(1);
  const words = args.filter((a) => !a.startsWith("-"));
  const first = (words[0] ?? "").toLowerCase();
  const scriptArg = words.find((a) => /[\\/]/.test(a) || /\.[a-z0-9]{1,8}$/i.test(a));
  const script = scriptArg ? scriptLabel(scriptArg) : "";
  const isCheckScript = scriptArg !== undefined &&
    /(^|[\\/._-])(test|tests|spec|check|verify)([\\/._-]|$)/i.test(scriptArg);

  // Administrator permission is decision-relevant: name it, then
  // describe the command it wraps.
  if (program === "sudo" || program === "doas") {
    const inner = plainPlanCommand(args.filter((a) => !a.startsWith("-")), home);
    return { text: `With administrator permission: ${inner.text.charAt(0).toLowerCase()}${inner.text.slice(1)}`, privateFile: privateFile || inner.privateFile };
  }
  // A shell command written out in full: describe a single simple
  // command; anything chained/redirected is the author's exact
  // text, which only Advanced shows — say so instead of guessing.
  if (SHELL_PROGRAMS.has(program)) {
    const flagAt = args.findIndex((a) => /^-(c|command)$/i.test(a) || a === "/c");
    const inner = flagAt >= 0 ? args.slice(flagAt + 1).join(" ") : "";
    if (inner && !/[;&|<>`$()]/.test(inner)) {
      const described = plainPlanCommand(inner.split(/\s+/), home);
      return { text: `${described.text} (written out by the workflow author)`, privateFile: privateFile || described.privateFile };
    }
    return say("Run a command the workflow author wrote out in full — switch to Advanced to read it exactly before approving");
  }
  // A check-looking file only means checks when a runtime runs it;
  // reading one ("cat tests/till.test.ts") is still just reading.
  if (CHECK_PROGRAMS.has(program) ||
      (isCheckScript && (RUNTIME_PROGRAMS.has(program) || PACKAGE_PROGRAMS.has(program))) ||
      (first === "test" && (RUNTIME_PROGRAMS.has(program) || PACKAGE_PROGRAMS.has(program)))) {
    return say("Run the project's automatic checks");
  }
  if (program === "git") {
    if (["status", "log", "diff", "show", "blame", "branch", "tag"].includes(first)) {
      return say("Look at the project's saved history");
    }
    if (["add", "commit"].includes(first)) return say("Save a snapshot of the project's changes");
    if (first === "push") return say("Send the project's saved history to its online home");
    if (["pull", "fetch", "clone"].includes(first)) return say("Bring in the project's saved history from online");
    if (["checkout", "switch", "restore", "reset", "clean", "stash"].includes(first)) {
      return say("Change which saved version of the project is on disk — this can replace files");
    }
    return say("Work with the project's saved history");
  }
  if (["grep", "rg", "ag", "ack", "findstr"].includes(program)) {
    return say("Search the project's files for matching words");
  }
  if (["find", "fd", "ls", "dir", "tree"].includes(program)) return say("List files on this computer");
  if (["cat", "head", "tail", "less", "more", "type"].includes(program)) {
    return say(scriptArg
      ? `Read ${readFileKind(scriptArg, home)} on this computer`
      : "Read a file on this computer");
  }
  if (["cp", "copy", "xcopy", "robocopy"].includes(program)) return say("Copy files on this computer");
  if (["mv", "move", "ren", "rename"].includes(program)) return say("Move or rename files on this computer");
  if (["rm", "del", "rmdir", "erase", "remove-item"].includes(program)) {
    return say("Delete files on this computer");
  }
  if (["mkdir", "touch", "new-item"].includes(program)) return say("Create files or folders on this computer");
  if (["chmod", "chown", "icacls"].includes(program)) return say("Change who may open files on this computer");
  if (["tar", "zip", "unzip", "7z", "gzip", "gunzip"].includes(program)) {
    return say("Pack or unpack files on this computer");
  }
  if (["curl", "wget", "invoke-webrequest", "invoke-restmethod"].includes(program)) {
    const url = args.find((a) => /^https?:\/\//i.test(a));
    return say(url
      ? `Fetch something from the internet (${plainImportedSource(url, home).text})`
      : "Fetch something from the internet");
  }
  if (["ssh", "scp", "sftp", "rsync"].includes(program)) return say("Connect to another computer");
  if (["kill", "pkill", "killall", "stop-process"].includes(program)) {
    return say("Stop a program running on this computer");
  }
  if (["open", "xdg-open", "start"].includes(program)) return say("Open something on this computer");
  if (["echo", "printf"].includes(program)) return say("Print a message");
  if (program === "sleep") return say("Wait a moment");
  if (["true", "false", "test", "["].includes(program)) return say("Run a small built-in check");
  if (["docker", "podman", "kubectl"].includes(program)) {
    return say("Start or manage a packaged copy of a program");
  }
  if (["ffmpeg", "convert", "magick", "pandoc"].includes(program)) {
    return say("Work on sound, picture or document files");
  }
  if (["sqlite", "psql", "mysql", "redis-cli", "mongosh"].includes(program)) {
    return say("Work with a store of saved information");
  }
  if (["tsc", "eslint", "prettier", "biome", "ruff", "flake8", "mypy"].includes(program)) {
    return say("Check the project's code for mistakes");
  }
  if (["npx", "bunx", "uvx"].includes(program) || (PACKAGE_PROGRAMS.has(program) && ["dlx", "exec"].includes(first))) {
    return say("Download and run a tool from the internet");
  }
  if (PACKAGE_PROGRAMS.has(program) || program === "bun") {
    if (["install", "add", "remove", "update", "upgrade", "ci", "sync"].includes(first)) {
      return say("Download or update the extra parts this project uses");
    }
    if (["build", "compile", "bundle"].includes(first) || ["make", "cmake", "ninja"].includes(program)) {
      return say("Build the project from its code");
    }
    if (["run", "exec", "task"].includes(first) && words[1] && /^(test|check|verify)/i.test(words[1])) {
      return say("Run the project's automatic checks");
    }
    if (program !== "bun" && !RUNTIME_PROGRAMS.has(program)) {
      const job = ["run", "exec", "task"].includes(first) && words[1]
        ? plainDisplayName(words[1], "") : "";
      return say(job ? `Run the project's saved \u201c${job}\u201d job` : "Run one of this project's saved jobs");
    }
  }
  if (RUNTIME_PROGRAMS.has(program)) {
    if (first === "run" || first === "exec") {
      if (script) return say(`Run the saved \u201c${script}\u201d script`);
      if (scriptArg) return say("Run a saved script on this computer");
      const job = words[1] ? plainDisplayName(words[1], "") : "";
      if (words[1] && /^(test|check|verify)/i.test(words[1])) return say("Run the project's automatic checks");
      return say(job ? `Run the project's saved \u201c${job}\u201d job` : "Run one of this project's saved jobs");
    }
    if (args.includes("-m")) return say("Run a saved part of this project");
    return say(script ? `Run the saved \u201c${script}\u201d script` : "Run a saved script on this computer");
  }
  const name = plainDisplayName(program, "");
  return say(name
    ? `Run the \u201c${name}\u201d command on this computer`
    : "Run a saved command on this computer");
}

// Operator words an author may write into a step title. Starter
// reads the same step in human words; advanced keeps the title.
const PLAIN_STEP_TITLE_WORDS: Record<string, string> = {
  ...PLAIN_INPUT_NAME_WORDS,
  grep: "search files for",
  rg: "search files for",
  glob: "list files matching",
  git: "saved history",
  matrix: "table",
  routing: "choosing",
  route: "choice",
  budget: "spending limit",
  tokens: "AI usage",
  scout: "look around",
  critic: "check the work",
  verify: "double-check",
  builder: "build",
  planner: "plan",
  refactor: "tidy up",
  lint: "code check",
  compile: "build",
  deploy: "publish",
  fetch: "bring in",
  parse: "read",
  render: "draw",
  cache: "saved copies",
  config: "settings",
  regex: "pattern",
  worktree: "separate copy",
  commit: "saved snapshot",
  push: "send online",
  pull: "bring in",
  merge: "combine",
  argv: "command details",
  stdin: "input",
  stdout: "output",
  stderr: "messages",
  subprocess: "helper program",
  repo: "project",
  env: "settings",
  sdk: "toolkit",
  ids: "names",
  gate: "check",
  deterministic: "repeatable",
};

const STEP_TITLE_FILE_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|json|md|py|rs|go|gd|sh|toml|ya?ml|css|html?|txt)$/i;

/**
 * Starter step title: the author's own title with operator words
 * translated ("grep harness matrix.ts" → "search files for AI
 * model setup table"), file tokens named by their plain stem,
 * pack-inventory parentheticals ("(glob src/**)", "(read x.ts)")
 * dropped, placeholders and flags never shown, secret-looking
 * names read "a private file" with the warning flag. A slug/camel
 * title goes through plainDisplayName first. Display only —
 * advanced keeps the exact title.
 */
export function plainStepTitle(title: unknown, fallback = "A step"): PlainApprovalText {
  if (typeof title !== "string" || !title.trim()) return { text: fallback, privateFile: false };
  let privateFile = false;
  let raw = title.trim();
  // Pack-inventory parentheticals carry patterns/paths, not meaning.
  raw = raw.replace(/\((?:glob|read|pack tool)\b[^)]*\)/gi, " ");
  // Author asides with equations are operator notes, not the step.
  raw = raw.replace(/\([^)]*=[^)]*\)/g, " ");
  const words: string[] = [];
  for (const token of raw.split(/\s+/)) {
    // eslint-disable-next-line no-control-regex
    const clean = token.replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "");
    if (!clean || clean.startsWith("-")) continue;
    if (/^\{[^}]*\}$/.test(clean)) {
      words.push(clean === "{cwd}" ? "this project" : "each item");
      continue;
    }
    if (/^https?:\/\//i.test(clean)) {
      words.push(plainImportedSource(clean).text);
      continue;
    }
    const bare = clean.replace(/^[{[(]+|[})\].,;:!?]+$/g, "");
    if (!bare) continue;
    if (looksSecret(bare) || PRIVATE_FILE.test(bare) ||
        bare.split(/[\\/]+/).some((s) => looksSecret(s) || PRIVATE_FILE.test(s))) {
      privateFile = true;
      words.push("a private file");
      continue;
    }
    if (/[\\/]/.test(bare) || STEP_TITLE_FILE_EXT.test(bare)) {
      const stem = (segmentsOf(bare).pop() ?? "").replace(STEP_TITLE_FILE_EXT, "");
      const stemWords = stem
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[-_]+/).filter(Boolean)
        .map((w) => PLAIN_STEP_TITLE_WORDS[w.toLowerCase()] ?? w.toLowerCase());
      if (stemWords.length) words.push(stemWords.join(" "));
      continue;
    }
    if (/[*?[\]]/.test(bare)) continue; // a file pattern, not words
    // Slug/camel tokens split into words, then operator words map.
    const split = bare
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[-_]+/)
      .filter(Boolean);
    for (const part of split) {
      words.push(PLAIN_STEP_TITLE_WORDS[part.toLowerCase()] ?? part);
    }
  }
  let text = words.join(" ").replace(/\s+/g, " ").trim();
  if (!text) return { text: fallback, privateFile };
  if (text.length > PLAIN_PROJECT_NAME_CAP) {
    text = `${text.slice(0, PLAIN_PROJECT_NAME_CAP - 1).trimEnd()}…`;
  }
  return { text: text.charAt(0).toUpperCase() + text.slice(1), privateFile };
}

/** Starter label + sentence for one PromptUp what-changed entry. */
export interface PlainPromptUpChange {
  label: string;
  why: string;
  privateFile?: boolean;
}

/** Longest starter PromptUp why sentence before an ellipsis. */
export const PLAIN_PROMPTUP_WHY_CAP = 400;

const PROMPTUP_KIND_LABELS: Record<string, string> = {
  none: "Left as you wrote it",
  tighten: "Tidied up",
  goal: "Clear goal first",
  context: "Background grouped together",
  requirements: "What it must do, listed",
  constraints: "Your limits, listed",
  "open-questions": "Questions to answer first",
  "done-when": `How ${BRAND.proseName} knows it is done`,
  "preserve-code": "Your code kept exactly",
  structure: "Kept whole, nothing lost",
  language: "Your language kept",
  polish: "Wording polished",
  "project-memory": "Your project's saved rules",
  "project-conflict": "Your words win",
  "project-redacted": "Secrets kept out",
  "project-skipped": "Saved rules not used",
  "project-truncated": "Saved rules shortened",
};

/**
 * Starter words for one PromptUp change. The raw kind is an operator
 * slug ("done-when", "preserve-code", "project-skipped") and the raw
 * why can name the project rules file (AGENTS.md/RA.md), say "the
 * agent", or quote a project rule / skipped reason carrying a path —
 * starter reads a hand plain label per known kind (unknown or hostile
 * kinds fall back to a fixed label, never the slug) and the why with
 * plain swaps, then plainMessageText so paths, signed links and bare
 * secret file names never render raw. Display only — the raw
 * kind/why stay in the API payload for advanced consumers.
 */
export function plainPromptUpChange(
  kind: unknown,
  why: unknown,
  home: string = homedir(),
): PlainPromptUpChange {
  const label =
    (typeof kind === "string" && PROMPTUP_KIND_LABELS[kind]) || "Wording improved";
  let text = typeof why === "string" ? why : "";
  text = text
    .replace(/your project's (?:AGENTS|RA)\.md\b/gi, "your project's saved rules")
    .replace(/\b(?:AGENTS|RA)\.md\b/g, "your project's saved rules")
    .replace(/\bthe agent\b/gi, BRAND.proseName)
    .replace(/\ban agent\b/gi, BRAND.proseName)
    .replace(/\bbrief\b/gi, "request")
    .replace(/\bcapped amount\b/gi, "limited amount")
    .replace(/\bfolded in\b/gi, "added")
    .replace(/\bfolded\b/gi, "added");
  const plain = plainMessageText(text, home);
  // eslint-disable-next-line no-control-regex
  let out = plain.text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!out) out = `${BRAND.proseName} tidied the wording without changing what you asked for.`;
  if (out.length > PLAIN_PROMPTUP_WHY_CAP) {
    out = `${out.slice(0, PLAIN_PROMPTUP_WHY_CAP - 1).trimEnd()}…`;
  }
  return { label, why: out, ...(plain.privateFile ? { privateFile: true } : {}) };
}
