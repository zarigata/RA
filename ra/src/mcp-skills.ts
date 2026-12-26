// mcp-skills.ts — Skills-over-MCP client (ROADMAP 2026-12-07 meta-watch;
// SEP-2640 GA audit 2026-12-20, docs/MCP_SKILLS_GA_AUDIT.md).
//
// Two wire shapes: GA (SEP-2640 Final) entries {uri, frontmatter,
// resources: manifest|"dynamic"} — skills/get by URI returns metadata
// only, bytes come from resources/read and MUST verify against the
// manifest (raw size + SHA-256) and frontmatter field-by-field before
// use; approval binds the complete URI+digest set. Legacy Beta shape
// (skills/get {name} -> inline content) kept tolerant for older servers.
//
// Trust model: approving a server must NOT approve instructions it can
// rewrite later. A skill's content is pinned by sha256 digest at explicit
// approval time; loading returns content ONLY when the fetched bytes still
// match the pin. No pin = needs-approval (content withheld), changed bytes
// = needs-reapproval (content withheld, old/new digests named). Approval is
// bound to server name + config fingerprint (hash only), so repointing the
// server config at a different endpoint voids prior approvals by name.
//
// GA residuals slice (2026-12-20): skills/list cursor pagination (bounded
// pages, cursor-loop refusal), server/discover capability negotiation
// (declared-no-skills refuses by name; discover failure = legacy tolerant),
// supporting-file on-demand fetch (manifest-bound + approval-gated, bytes
// only — never loadable into context here), URI-keyed approval identity
// for GA skills (legacy name pins do not carry over to a URI identity).
// GA residuals 2 (2026-12-20): resources/directory/read consumption
// (declared-capability gated, prefix-bound listing, bytes never loaded)
// + client protocol revision lives in mcp.ts (2026-07-28 initialize with
// skills client capability, one legacy retry).
//
// Limits (ROADMAP): 512 entries per list, 16 MiB per skill content.
// PROVISIONAL: list/get result shapes are tolerant (Beta spec) —
// {skills:[...]} or bare array; {skill:{...}} or direct object;
// content|body|instructions|text. Unknown fields dropped by name-count.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  mcpConfigFingerprint, mcpPool, scrubMcpText,
  type McpConnectionPool, type McpServerEntry,
} from "./mcp.ts";
import type { CommandContext } from "./sandbox.ts";

export const MCP_SKILLS_MAX_ENTRIES = 512;
export const MCP_SKILLS_MAX_PAGES = 16;
export const MCP_SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
export const MCP_SKILL_MAX_BYTES = 16 * 1024 * 1024;
const APPROVALS_MAX_BYTES = 4 * 1024 * 1024;
const APPROVALS_MAX_ENTRIES = 4096;
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export interface McpSkillManifestEntry { uri: string; digest: string; size: number }

export interface McpSkillSummary {
  name: string;
  description?: string;
  /** Server-declared digest if it sent a well-formed one (advisory only;
   *  the pin that matters is computed locally over fetched content). */
  declaredDigest?: string;
  /** GA shape: SKILL.md resource URI (identity is server + uri). */
  uri?: string;
  /** GA shape: validated complete file manifest (<=512 files, <=16 MiB). */
  manifest?: McpSkillManifestEntry[];
  /** GA shape: server declared resources:"dynamic" (no manifest to verify;
   *  the local content-digest pin still applies). */
  dynamic?: boolean;
  /** GA shape: frontmatter as listed, for field-by-field comparison. */
  frontmatter?: Record<string, unknown>;
}

export interface McpSkillList {
  skills: McpSkillSummary[];
  /** Entries refused by name (bad/duplicate name, non-object), capped. */
  refused: string[];
  truncated: boolean;
  /** Validated next-page cursor from this page, when the server sent one. */
  nextCursor?: string;
  /** Capability negotiation outcome (listMcpSkills only). */
  negotiation?: McpSkillsNegotiation;
}

/** server/discover outcome. `legacy` = discover unsupported/failed, the
 *  pre-GA tolerant path stands; `ga` = server declared the skills
 *  extension; `undeclared` = discover answered without declaring it. */
export interface McpSkillsNegotiation {
  mode: "ga" | "legacy" | "undeclared";
  protocolVersion?: string;
  skillsExtension: boolean;
  resources: boolean;
  directoryRead?: boolean;
}

/** Hostile-safe server/discover parse; null = not a discover result. */
export function parseMcpSkillsNegotiation(result: unknown): McpSkillsNegotiation | null {
  const r = result as { protocolVersion?: unknown; capabilities?: unknown } | null;
  if (!r || typeof r !== "object" || !r.capabilities ||
      typeof r.capabilities !== "object" || Array.isArray(r.capabilities)) return null;
  const caps = r.capabilities as Record<string, unknown>;
  const ext = caps.extensions;
  const skillsExtension =
    (ext !== null && typeof ext === "object" && !Array.isArray(ext) &&
      MCP_SKILLS_EXTENSION in (ext as Record<string, unknown>)) ||
    MCP_SKILLS_EXTENSION in caps;
  const resources = caps.resources !== null && typeof caps.resources === "object";
  const directoryRead =
    (caps.resources as { directoryRead?: unknown } | null)?.directoryRead === true;
  const pv = typeof r.protocolVersion === "string" &&
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(r.protocolVersion.trim())
    ? r.protocolVersion.trim() : undefined;
  return { mode: skillsExtension ? "ga" : "undeclared",
    ...(pv ? { protocolVersion: pv } : {}), skillsExtension, resources,
    ...(directoryRead ? { directoryRead: true } : {}) };
}

export interface McpSkill {
  name: string;
  description: string;
  content: string;
  /** Locally computed `sha256:<hex>` over name/description/content. */
  digest: string;
  bytes: number;
  /** GA shape: SKILL.md URI — the approval identity when present. */
  uri?: string;
}

export type McpSkillLoad =
  | { status: "approved"; skill: McpSkill }
  | { status: "needs-approval"; name: string; digest: string; bytes: number; description: string }
  | { status: "changed"; name: string; digest: string; approvedDigest: string; bytes: number; description: string };

export class McpSkillError extends Error {}

export function mcpSkillDigest(name: string, description: string, content: string): string {
  return `sha256:${createHash("sha256").update(`${name}\0${description}\0${content}`).digest("hex")}`;
}

function cleanText(v: unknown, cap: number): string {
  return typeof v === "string" ? scrubMcpText(v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")).slice(0, cap) : "";
}


const DIGEST_RE = /^sha256:[0-9a-f]{64}$/i;

/** Validate a GA resources manifest. Returns entries or a refusal reason. */
export function parseMcpSkillManifest(raw: unknown, skillUri: string):
  { manifest: McpSkillManifestEntry[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "manifest empty/not array" };
  if (raw.length > 512) return { error: `manifest ${raw.length} files over 512 cap` };
  const out: McpSkillManifestEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const item of raw) {
    const e = item as { uri?: unknown; digest?: unknown; size?: unknown } | null;
    const uri = typeof e?.uri === "string" ? e.uri.trim() : "";
    if (!uri || uri.length > 2048 || /[\u0000-\u001f\u007f]/.test(uri)) return { error: "manifest entry bad uri" };
    if (seen.has(uri)) return { error: `manifest duplicate uri ${uri.slice(0, 64)}` };
    seen.add(uri);
    if (typeof e?.digest !== "string" || !DIGEST_RE.test(e.digest.trim()))
      return { error: `manifest entry ${uri.slice(0, 64)} bad digest` };
    if (typeof e?.size !== "number" || !Number.isInteger(e.size) || e.size < 0 || e.size > MCP_SKILL_MAX_BYTES)
      return { error: `manifest entry ${uri.slice(0, 64)} bad size` };
    total += e.size;
    if (total > MCP_SKILL_MAX_BYTES) return { error: "manifest total over 16 MiB cap" };
    out.push({ uri, digest: e.digest.trim().toLowerCase(), size: e.size });
  }
  if (!seen.has(skillUri)) return { error: "manifest does not include SKILL.md uri" };
  return { manifest: out };
}

/** Approval binding for GA skills: digest over the complete URI+digest+size
 *  set (order-independent; any added/removed/changed file changes it). */
export function mcpSkillManifestDigest(manifest: McpSkillManifestEntry[]): string {
  const rows = [...manifest].sort((a, b) => a.uri.localeCompare(b.uri))
    .map((e) => `${e.uri}\0${e.digest}\0${e.size}`).join("\n");
  return `sha256:${createHash("sha256").update(rows).digest("hex")}`;
}

/** GA host MUST: verify fetched raw bytes against manifest size + SHA-256. */
export function verifyMcpSkillFile(entry: McpSkillManifestEntry, bytes: Uint8Array): string | null {
  if (bytes.byteLength !== entry.size)
    return `size mismatch for ${entry.uri.slice(0, 64)}: manifest ${entry.size}, fetched ${bytes.byteLength}`;
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (digest !== entry.digest)
    return `digest mismatch for ${entry.uri.slice(0, 64)}: manifest ${entry.digest}, fetched ${digest}`;
  return null;
}

/** PROVISIONAL frontmatter caps (W1-m): ordinary SKILL.md frontmatter
 *  is a handful of short scalar fields. Over-cap listed frontmatter
 *  refuses the entry by name (fail-closed: a field the mismatch check
 *  would compare is never silently dropped or truncated). */
export const MCP_FRONTMATTER_MAX_FIELDS = 128;
export const MCP_FRONTMATTER_MAX_KEYS_SCANNED = 4_096;
export const MCP_FRONTMATTER_MAX_VALUE_CHARS = 8_192;

/** Scalar YAML frontmatter subset (key: value) from a SKILL.md head. */
export function parseSkillFrontmatter(md: string): Record<string, string> | null {
  if (!md.startsWith("---\n") && !md.startsWith("---\r\n")) return null;
  const end = md.indexOf("\n---", 3);
  if (end < 0) return null;
  const out: Record<string, string> = {};
  let lines = 0, fields = 0;
  for (const line of md.slice(4, end).split(/\r?\n/)) {
    if (++lines > MCP_FRONTMATTER_MAX_KEYS_SCANNED || fields >= MCP_FRONTMATTER_MAX_FIELDS) break;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m && !(m[1]! in out)) fields++;
    if (m) out[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

/** Bounded retained copy of listed frontmatter: scalar fields only
 *  (the only fields the mismatch check compares), capped counts and
 *  lengths. Null = over cap / unreadable: caller refuses by name. */
function boundFrontmatter(fm: Record<string, unknown>): Record<string, unknown> | null {
  try {
    const out: Record<string, unknown> = {};
    let scanned = 0, kept = 0;
    for (const k in fm) {
      if (++scanned > MCP_FRONTMATTER_MAX_KEYS_SCANNED) return null;
      if (!Object.prototype.hasOwnProperty.call(fm, k)) continue;
      const v = fm[k];
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      if (k.length > 128 || (typeof v === "string" && v.length > MCP_FRONTMATTER_MAX_VALUE_CHARS))
        return null;
      if (++kept > MCP_FRONTMATTER_MAX_FIELDS) return null;
      out[k] = v;
    }
    return out;
  } catch { return null; }
}

/** GA host MUST: listed frontmatter vs SKILL.md frontmatter, field-by-field
 *  for scalar fields. Returns mismatching field names (empty = match). */
export function frontmatterMismatches(listed: Record<string, unknown>, md: string): string[] {
  const parsed = parseSkillFrontmatter(md);
  if (!parsed) return ["(no frontmatter in SKILL.md)"];
  // Bounded enumeration (W1-m): entries() materialised every listed
  // key and the caller joined every mismatch into the refusal
  // (100,000 names / 788,888 chars measured). Kept names capped,
  // remainder counted, over-scan/unreadable named — always
  // non-empty on doubt (fail-closed).
  const bad: string[] = [];
  let extra = 0, scanned = 0;
  try {
    for (const k in listed) {
      if (++scanned > MCP_FRONTMATTER_MAX_KEYS_SCANNED) { extra++; break; }
      if (!Object.prototype.hasOwnProperty.call(listed, k)) continue;
      const v = listed[k];
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      if (parsed[k] !== String(v)) {
        if (bad.length < 32) bad.push(k.slice(0, 128)); else extra++;
      }
    }
  } catch { return ["(frontmatter unreadable)"]; }
  if (extra) bad.push(`(+${extra} more)`);
  return bad;
}

/** Parse one GA entry {uri, frontmatter, resources}. Null = not GA shape;
 *  {error} = GA-shaped but invalid (refuse by name, never downgrade). */
export function parseGaSkillEntry(entry: unknown):
  { summary: McpSkillSummary } | { error: string } | null {
  const e = entry as { uri?: unknown; frontmatter?: unknown; resources?: unknown } | null;
  if (!e || typeof e !== "object" || typeof e.uri !== "string" ||
      !e.frontmatter || typeof e.frontmatter !== "object" || Array.isArray(e.frontmatter))
    return null;
  const uri = e.uri.trim();
  const fmRaw = e.frontmatter as Record<string, unknown>;
  let name = "";
  try { name = typeof fmRaw.name === "string" ? fmRaw.name.trim() : ""; } catch { /* unreadable */ }
  if (!uri || uri.length > 2048 || /[\u0000-\u001f\u007f]/.test(uri))
    return { error: `${name.slice(0, 64) || "(unnamed)"} (bad uri)` };
  if (!NAME_RE.test(name) || name.length > 128)
    return { error: `${name.slice(0, 64) || "(unnamed)"} (bad frontmatter name)` };
  const fm = boundFrontmatter(fmRaw);
  if (!fm) return { error: `${name} (frontmatter too large)` };
  const summary: McpSkillSummary = { name, uri, frontmatter: fm };
  const description = cleanText(fm.description, 2000);
  if (description) summary.description = description;
  if (e.resources === "dynamic") { summary.dynamic = true; return { summary }; }
  const parsed = parseMcpSkillManifest(e.resources, uri);
  if ("error" in parsed) return { error: `${name} (${parsed.error})` };
  summary.manifest = parsed.manifest;
  return { summary };
}

/** Hostile-safe skills/list parse: valid unique names, caps, scrubbed text. */
export function parseMcpSkillList(result: unknown): McpSkillList {
  const raw = Array.isArray(result) ? result
    : (result as { skills?: unknown } | null)?.skills;
  if (!Array.isArray(raw))
    throw new McpSkillError("MCP skills/list error: server returned no skills array (Skills-over-MCP unsupported or malformed)");
  const skills: McpSkillSummary[] = [];
  const refused: string[] = [];
  const seen = new Set<string>();
  let truncated = false;
  for (const entry of raw) {
    if (skills.length >= MCP_SKILLS_MAX_ENTRIES) { truncated = true; break; }
    const ga = parseGaSkillEntry(entry);
    if (ga) {
      if ("error" in ga) { if (refused.length < 32) refused.push(ga.error); continue; }
      if (seen.has(ga.summary.name)) {
        if (refused.length < 32) refused.push(`${ga.summary.name} (duplicate)`);
        continue;
      }
      seen.add(ga.summary.name);
      skills.push(ga.summary);
      continue;
    }
    const e = entry as { name?: unknown; description?: unknown; digest?: unknown } | null;
    const name = typeof e?.name === "string" ? e.name.trim() : "";
    if (!e || typeof e !== "object" || !NAME_RE.test(name) || name.length > 128) {
      if (refused.length < 32) refused.push(name.slice(0, 64) || "(unnamed)");
      continue;
    }
    if (seen.has(name)) { if (refused.length < 32) refused.push(`${name} (duplicate)`); continue; }
    seen.add(name);
    const summary: McpSkillSummary = { name };
    const description = cleanText(e.description, 2000);
    if (description) summary.description = description;
    if (typeof e.digest === "string" && /^sha256:[0-9a-f]{64}$/i.test(e.digest.trim()))
      summary.declaredDigest = e.digest.trim().toLowerCase();
    skills.push(summary);
  }
  const cursorRaw = Array.isArray(result) ? undefined
    : (result as { nextCursor?: unknown } | null)?.nextCursor;
  let nextCursor: string | undefined;
  if (cursorRaw !== undefined && cursorRaw !== null) {
    if (typeof cursorRaw !== "string" || !cursorRaw || cursorRaw.length > 2048 ||
        /[\u0000-\u001f\u007f]/.test(cursorRaw))
      throw new McpSkillError("MCP skills/list error: server sent a malformed pagination cursor — refused by name");
    nextCursor = cursorRaw;
  }
  return { skills, refused, truncated, ...(nextCursor ? { nextCursor } : {}) };
}

/** Hostile-safe skills/get parse. Throws McpSkillError by name on bad shape,
 *  name mismatch (server answering a different skill than asked), or size. */
export function parseMcpSkill(result: unknown, requestedName: string): McpSkill {
  const wrapped = (result as { skill?: unknown } | null)?.skill;
  const e = (wrapped && typeof wrapped === "object" ? wrapped : result) as
    { name?: unknown; description?: unknown; content?: unknown; body?: unknown; instructions?: unknown; text?: unknown } | null;
  if (!e || typeof e !== "object")
    throw new McpSkillError(`MCP skills/get error: server returned no skill object for '${requestedName}'`);
  const name = typeof e.name === "string" && e.name.trim() ? e.name.trim() : requestedName;
  if (name !== requestedName)
    throw new McpSkillError(`MCP skills/get error: server answered skill '${name.slice(0, 64)}' for requested '${requestedName}' — refused by name`);
  const contentRaw = [e.content, e.body, e.instructions, e.text].find((v) => typeof v === "string");
  if (typeof contentRaw !== "string" || !contentRaw.trim())
    throw new McpSkillError(`MCP skills/get error: skill '${requestedName}' has no content/body/instructions text`);
  const bytes = Buffer.byteLength(contentRaw, "utf8");
  if (bytes > MCP_SKILL_MAX_BYTES)
    throw new McpSkillError(`MCP skills/get error: skill '${requestedName}' is ${bytes} bytes, over the 16 MiB limit — refused by name`);
  const description = cleanText(e.description, 2000);
  // Content is instructions the user approves verbatim: NOT scrubbed (the
  // digest must cover exactly what would enter context), only size-capped.
  return { name, description, content: contentRaw, digest: mcpSkillDigest(name, description, contentRaw), bytes };
}

// ---- Digest-bound approval store -------------------------------------------

export interface McpSkillApproval { digest: string; approvedAt: number; name?: string; uri?: string }

export function mcpSkillApprovalsPath(): string | null {
  const env = process.env.RA_MCP_SKILL_APPROVALS_PATH;
  if (env === "off" || env === "none") return null;
  return env || join(homedir(), ".ra", "mcp-skill-approvals.json");
}

function approvalKey(server: string, fingerprint: string, skill: string): string {
  return `${server}\0${fingerprint}\0${skill}`;
}

/** GA identity is (server, uri); legacy identity is (server, name). A legacy
 *  name pin never satisfies a GA URI identity — re-approval is named. */
function identityKey(server: string, fingerprint: string, skill: McpSkill): string {
  return approvalKey(server, fingerprint, skill.uri ? `uri:${skill.uri}` : skill.name);
}

/** Missing = empty. Corrupt/oversize = empty (approvals fail CLOSED: every
 *  skill needs re-approval; never throws, never invents an approval). */
export function readMcpSkillApprovals(path: string): Record<string, McpSkillApproval> {
  try {
    const read = readTextFileBounded(path, APPROVALS_MAX_BYTES);
    if (!read.ok) return {};
    const parsed = JSON.parse(read.text) as { version?: unknown; approvals?: unknown };
    if (parsed?.version !== 1 || !parsed.approvals || typeof parsed.approvals !== "object" || Array.isArray(parsed.approvals))
      return {};
    const out: Record<string, McpSkillApproval> = {};
    // Bounded enumeration (W1-m): entries().slice(4096) materialised
    // every approval in the bounded file first. First-4096 kept.
    let approvalsSeen = 0, approvalsScanned = 0;
    for (const key in parsed.approvals as Record<string, unknown>) {
      if (++approvalsScanned > MCP_FRONTMATTER_MAX_KEYS_SCANNED * 4 ||
          approvalsSeen >= APPROVALS_MAX_ENTRIES) break;
      if (!Object.prototype.hasOwnProperty.call(parsed.approvals, key)) continue;
      approvalsSeen++;
      const value = (parsed.approvals as Record<string, unknown>)[key];
      const a = value as Partial<McpSkillApproval> | null;
      if (a && typeof a.digest === "string" && /^sha256:[0-9a-f]{64}$/.test(a.digest) &&
          typeof a.approvedAt === "number" && Number.isFinite(a.approvedAt))
        out[key] = { digest: a.digest, approvedAt: a.approvedAt,
          ...(typeof a.name === "string" && a.name.length <= 128 ? { name: a.name } : {}),
          ...(typeof a.uri === "string" && a.uri.length <= 2048 ? { uri: a.uri } : {}) };
    }
    return out;
  } catch { return {}; }
}

function writeApprovals(path: string, approvals: Record<string, McpSkillApproval>): boolean {
  try {
  // Object.keys here is bounded by construction (W1-m audit
  // 2026-12-21): callers pass readMcpSkillApprovals output
  // (<=APPROVALS_MAX_ENTRIES) plus at most one new pin.
    const keys = Object.keys(approvals);
    if (keys.length > APPROVALS_MAX_ENTRIES)
      for (const k of keys.sort((a, b) => approvals[a]!.approvedAt - approvals[b]!.approvedAt)
        .slice(0, keys.length - APPROVALS_MAX_ENTRIES)) delete approvals[k];
    // Byte cap, not char cap (2026-12-26): loader bounds UTF-8
    // bytes; body.length counted UTF-16 units, so multibyte
    // names/URIs wrote an unloadable store and every approval was
    // lost on reload. Pretty when it fits, compact when only that
    // fits (pins never shed for formatting), else refuse.
    let body = `${JSON.stringify({ version: 1, approvals }, null, 2)}\n`;
    if (Buffer.byteLength(body) > APPROVALS_MAX_BYTES) body = `${JSON.stringify({ version: 1, approvals })}\n`;
    if (Buffer.byteLength(body) > APPROVALS_MAX_BYTES) return false;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch { return false; }
}

export interface McpSkillsOptions {
  pool?: McpConnectionPool;
  approvalsPath?: string | null;
  context?: CommandContext;
  now?: number;
}

function ctxOf(opts: McpSkillsOptions): CommandContext {
  return opts.context ?? { cwd: process.cwd() };
}

export async function listMcpSkills(
  server: string, cfg: McpServerEntry, opts: McpSkillsOptions = {},
): Promise<McpSkillList> {
  const pool = opts.pool ?? mcpPool;
  // Capability negotiation: a server that answers discover WITHOUT the
  // skills extension is refused by name instead of probed blindly; a
  // discover failure (pre-GA server) keeps the legacy tolerant path.
  let negotiation: McpSkillsNegotiation = { mode: "legacy", skillsExtension: false, resources: false };
  // Initialize-negotiated facts first (no extra probe: a legacy server that
  // silently ignores unknown methods must never stall the list). Only a
  // GA-revision server (protocol >= 2026-07-28) without the extension in
  // initialize, or a transport reporting no negotiation, gets a discover.
  let init: Awaited<ReturnType<McpConnectionPool["negotiated"]>>;
  try { init = await pool.negotiated(server, cfg, ctxOf(opts)); } catch { init = undefined; }
  const gaRevision = !!init?.protocolVersion && init.protocolVersion >= "2026-07-28";
  if (init && (init.extensionKeys.includes(MCP_SKILLS_EXTENSION) ||
      init.capabilityKeys.includes(MCP_SKILLS_EXTENSION))) {
    negotiation = { mode: "ga", skillsExtension: true,
      resources: init.capabilityKeys.includes("resources"),
      ...(init.directoryRead ? { directoryRead: true } : {}),
      ...(init.protocolVersion ? { protocolVersion: init.protocolVersion } : {}) };
  } else if (!init || gaRevision) {
    try {
      const parsed = parseMcpSkillsNegotiation(
        await pool.request(server, cfg, "server/discover", {}, ctxOf(opts)));
      if (parsed) negotiation = parsed;
      else if (gaRevision) negotiation = { mode: "undeclared", skillsExtension: false,
        resources: init!.capabilityKeys.includes("resources"),
        protocolVersion: init!.protocolVersion };
    } catch {
      if (gaRevision) negotiation = { mode: "undeclared", skillsExtension: false,
        resources: init!.capabilityKeys.includes("resources"),
        protocolVersion: init!.protocolVersion };
      /* else legacy server: discover unsupported, tolerant path stands */
    }
  } else if (init.protocolVersion) {
    negotiation = { ...negotiation, protocolVersion: init.protocolVersion,
      resources: init.capabilityKeys.includes("resources") };
  }
  if (negotiation.mode === "undeclared")
    throw new McpSkillError(
      `MCP skills refused by name: server '${server}' answered server/discover` +
      `${negotiation.protocolVersion ? ` (protocol ${negotiation.protocolVersion})` : ""}` +
      ` without declaring ${MCP_SKILLS_EXTENSION} — not a skills server`);
  const skills: McpSkillSummary[] = [];
  const refused: string[] = [];
  const seenNames = new Set<string>();
  const seenCursors = new Set<string>();
  let truncated = false;
  let cursor: string | undefined;
  for (let page = 0; page < MCP_SKILLS_MAX_PAGES; page++) {
    const parsed = parseMcpSkillList(await pool.request(
      server, cfg, "skills/list", cursor ? { cursor } : {}, ctxOf(opts)));
    for (const sk of parsed.skills) {
      if (skills.length >= MCP_SKILLS_MAX_ENTRIES) { truncated = true; break; }
      if (seenNames.has(sk.name)) {
        if (refused.length < 32) refused.push(`${sk.name} (duplicate across pages)`);
        continue;
      }
      seenNames.add(sk.name);
      skills.push(sk);
    }
    for (const r of parsed.refused) if (refused.length < 32) refused.push(r);
    truncated = truncated || parsed.truncated;
    if (!parsed.nextCursor) { cursor = undefined; break; }
    if (seenCursors.has(parsed.nextCursor))
      throw new McpSkillError(
        `MCP skills/list error: server repeated pagination cursor '${parsed.nextCursor.slice(0, 64)}' — cursor loop refused by name`);
    seenCursors.add(parsed.nextCursor);
    cursor = parsed.nextCursor;
    if (skills.length >= MCP_SKILLS_MAX_ENTRIES) { truncated = true; break; }
  }
  if (cursor) truncated = true; // page cap reached with more pages offered
  return { skills, refused, truncated, negotiation };
}

/** resources/read with URI-mismatch refusal + 16 MiB cap. */
async function readResourceBytes(
  server: string, cfg: McpServerEntry, uri: string, opts: McpSkillsOptions,
): Promise<Buffer> {
  const pool = opts.pool ?? mcpPool;
  const read = await pool.request(server, cfg, "resources/read", { uri }, ctxOf(opts));
  const contents = (read as { contents?: unknown } | null)?.contents;
  const first = Array.isArray(contents) ? contents[0] as
    { uri?: unknown; text?: unknown; blob?: unknown } | undefined : undefined;
  if (!first || (typeof first.text !== "string" && typeof first.blob !== "string"))
    throw new McpSkillError(`MCP resources/read error: no text/blob content for '${uri}'`);
  if (typeof first.uri === "string" && first.uri !== uri)
    throw new McpSkillError(`MCP resources/read error: server answered '${first.uri.slice(0, 64)}' for requested '${uri}' — refused by name`);
  const bytes = typeof first.text === "string"
    ? Buffer.from(first.text, "utf8") : Buffer.from(first.blob as string, "base64");
  if (bytes.byteLength > MCP_SKILL_MAX_BYTES)
    throw new McpSkillError(`MCP resources/read error: '${uri.slice(0, 64)}' is ${bytes.byteLength} bytes, over the 16 MiB limit — refused by name`);
  return bytes;
}

async function fetchGaSkill(
  server: string, cfg: McpServerEntry, listed: McpSkillSummary, opts: McpSkillsOptions,
): Promise<McpSkill> {
  const pool = opts.pool ?? mcpPool;
  // Refresh the entry by URI (GA: recover from stale metadata via skills/get).
  let entry = listed;
  try {
    const got = await pool.request(server, cfg, "skills/get", { uri: listed.uri }, ctxOf(opts));
    const wrapped = (got as { skill?: unknown } | null)?.skill ?? got;
    const parsed = parseGaSkillEntry(wrapped);
    if (parsed && "summary" in parsed && parsed.summary.uri === listed.uri) entry = parsed.summary;
    else if (parsed && "error" in parsed)
      throw new McpSkillError(`MCP skills/get error: refreshed entry refused: ${parsed.error}`);
  } catch (err) {
    if (err instanceof McpSkillError) throw err;
    // Older GA-ish server without get-by-uri: listed entry stands.
  }
  const bytes = await readResourceBytes(server, cfg, entry.uri, opts);
  const content = bytes.toString("utf8");
  if (entry.manifest) {
    const skillMd = entry.manifest.find((m) => m.uri === entry.uri)!;
    const bad = verifyMcpSkillFile(skillMd, bytes);
    if (bad) throw new McpSkillError(`MCP skill verification failed by name: ${bad} — content refused, refresh/re-approve`);
  }
  const mismatches = entry.frontmatter ? frontmatterMismatches(entry.frontmatter, content) : [];
  if (mismatches.length)
    throw new McpSkillError(`MCP skill verification failed by name: frontmatter mismatch on ${mismatches.join(", ")} for '${entry.name}' — content refused`);
  const description = entry.description ?? "";
  return {
    name: entry.name, description, content, bytes: bytes.byteLength, uri: entry.uri,
    // Manifest skills pin the complete URI+digest set; dynamic skills pin
    // the fetched content digest (no manifest exists to bind).
    digest: entry.manifest ? mcpSkillManifestDigest(entry.manifest)
      : mcpSkillDigest(entry.name, description, content),
  };
}

async function fetchMcpSkill(
  server: string, cfg: McpServerEntry, name: string, opts: McpSkillsOptions,
): Promise<McpSkill> {
  if (!NAME_RE.test(name) || name.length > 128)
    throw new McpSkillError(`MCP skills/get refused by name: invalid skill name '${name.slice(0, 64)}'`);
  const pool = opts.pool ?? mcpPool;
  // Discovery first (GA shape lives in the listing); a broken list falls
  // back to the legacy get-by-name so older servers keep working.
  let listed: McpSkillSummary | undefined;
  try {
    listed = (await listMcpSkills(server, cfg, opts)).skills.find((sk) => sk.name === name);
  } catch { /* broken list: legacy get-by-name below */ }
  // A GA-listed skill never downgrades to legacy inline content on error.
  if (listed?.uri) return fetchGaSkill(server, cfg, listed, opts);
  return parseMcpSkill(await pool.request(server, cfg, "skills/get", { name }, ctxOf(opts)), name);
}

/** Fetch + gate on the digest pin. Content is returned ONLY on exact match. */
export async function loadMcpSkill(
  server: string, cfg: McpServerEntry, name: string, opts: McpSkillsOptions = {},
): Promise<McpSkillLoad> {
  const skill = await fetchMcpSkill(server, cfg, name, opts);
  const path = opts.approvalsPath === undefined ? mcpSkillApprovalsPath() : opts.approvalsPath;
  const pin = path
    ? readMcpSkillApprovals(path)[identityKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), skill)]
    : undefined;
  if (!pin)
    return { status: "needs-approval", name, digest: skill.digest, bytes: skill.bytes, description: skill.description };
  if (pin.digest !== skill.digest)
    return { status: "changed", name, digest: skill.digest, approvedDigest: pin.digest, bytes: skill.bytes, description: skill.description };
  return { status: "approved", skill };
}

/** Explicit approval act: fetch fresh bytes, pin their digest. Returns the
 *  pinned skill summary (content included for the approver to inspect). */
export async function approveMcpSkill(
  server: string, cfg: McpServerEntry, name: string, opts: McpSkillsOptions = {},
): Promise<McpSkill> {
  const skill = await fetchMcpSkill(server, cfg, name, opts);
  const path = opts.approvalsPath === undefined ? mcpSkillApprovalsPath() : opts.approvalsPath;
  if (!path)
    throw new McpSkillError("MCP skill approval refused by name: approvals store is off (RA_MCP_SKILL_APPROVALS_PATH=off)");
  const approvals = readMcpSkillApprovals(path);
  approvals[identityKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), skill)] =
    { digest: skill.digest, approvedAt: opts.now ?? Date.now(), name: skill.name,
      ...(skill.uri ? { uri: skill.uri } : {}) };
  if (!writeApprovals(path, approvals))
    throw new McpSkillError(`MCP skill approval failed by name: could not write approvals store '${path}'`);
  return skill;
}

/** Drop a pin (next load needs approval again). True when a pin existed. */
export function revokeMcpSkillApproval(
  server: string, cfg: McpServerEntry, name: string, opts: McpSkillsOptions = {},
): boolean {
  const path = opts.approvalsPath === undefined ? mcpSkillApprovalsPath() : opts.approvalsPath;
  if (!path) return false;
  const approvals = readMcpSkillApprovals(path);
  const prefix = `${server}\0${mcpConfigFingerprint(cfg, ctxOf(opts))}\0`;
  let dropped = false;
  for (const key of Object.keys(approvals)) {
    if (!key.startsWith(prefix)) continue;
    if (key === `${prefix}${name}` || approvals[key]!.name === name) {
      delete approvals[key];
      dropped = true;
    }
  }
  return dropped && writeApprovals(path, approvals);
}

export type McpSkillFileFetch =
  | { status: "approved"; uri: string; bytes: Buffer; digest: string }
  | { status: "needs-approval"; name: string; digest: string }
  | { status: "changed"; name: string; digest: string; approvedDigest: string };

/** Supporting-file on-demand fetch: manifest-bound (file must be listed in
 *  the approved manifest set) and approval-gated exactly like load; bytes
 *  verify size + SHA-256 before return. Bytes only — this surface never
 *  loads a supporting file into agent context (director-gated). Dynamic
 *  and legacy skills have no manifest to bind: refused by name. */
export async function fetchMcpSkillFile(
  server: string, cfg: McpServerEntry, name: string, fileUri: string,
  opts: McpSkillsOptions = {},
): Promise<McpSkillFileFetch> {
  if (!NAME_RE.test(name) || name.length > 128)
    throw new McpSkillError(`MCP skill file fetch refused by name: invalid skill name '${name.slice(0, 64)}'`);
  if (!fileUri || fileUri.length > 2048 || /[\u0000-\u001f\u007f]/.test(fileUri))
    throw new McpSkillError("MCP skill file fetch refused by name: bad file uri");
  const listed = (await listMcpSkills(server, cfg, opts)).skills.find((sk) => sk.name === name);
  if (!listed?.uri || !listed.manifest)
    throw new McpSkillError(
      `MCP skill file fetch refused by name: skill '${name}' has no GA manifest to bind '${fileUri.slice(0, 64)}'`);
  const entry = listed.manifest.find((m) => m.uri === fileUri);
  if (!entry)
    throw new McpSkillError(
      `MCP skill file fetch refused by name: '${fileUri.slice(0, 64)}' is not in the manifest of skill '${name}'`);
  const setDigest = mcpSkillManifestDigest(listed.manifest);
  const path = opts.approvalsPath === undefined ? mcpSkillApprovalsPath() : opts.approvalsPath;
  const pin = path
    ? readMcpSkillApprovals(path)[approvalKey(server, mcpConfigFingerprint(cfg, ctxOf(opts)), `uri:${listed.uri}`)]
    : undefined;
  if (!pin) return { status: "needs-approval", name, digest: setDigest };
  if (pin.digest !== setDigest)
    return { status: "changed", name, digest: setDigest, approvedDigest: pin.digest };
  const bytes = await readResourceBytes(server, cfg, fileUri, opts);
  const bad = verifyMcpSkillFile(entry, bytes);
  if (bad) throw new McpSkillError(`MCP skill file verification failed by name: ${bad} — bytes refused`);
  return { status: "approved", uri: fileUri, bytes, digest: entry.digest };
}

export interface McpSkillDirectoryEntry {
  uri: string;
  name?: string;
  mimeType?: string;
  size?: number;
  digest?: string;
}

export interface McpSkillDirectory {
  /** Directory URI read (parent of the SKILL.md URI). */
  uri: string;
  entries: McpSkillDirectoryEntry[];
  /** Entries refused by name (bad/duplicate/out-of-directory uri), capped. */
  refused: string[];
  truncated: boolean;
  /** True when the listing includes the SKILL.md URI itself. */
  containsSkillMd: boolean;
}

/** Hostile-safe resources/directory/read parse (PROVISIONAL tolerant shape:
 *  {resources|entries|contents:[...]} or bare array). Entries are bound to
 *  the requested directory prefix — a server listing outside it is refused
 *  by name. Listing only: no bytes are fetched or loaded here. */
export function parseMcpDirectoryRead(
  result: unknown, directoryUri: string, skillUri: string,
): McpSkillDirectory {
  const r = result as { resources?: unknown; entries?: unknown; contents?: unknown } | null;
  const raw = Array.isArray(result) ? result
    : Array.isArray(r?.resources) ? r.resources
    : Array.isArray(r?.entries) ? r.entries
    : Array.isArray(r?.contents) ? r.contents : null;
  if (!raw)
    throw new McpSkillError(
      `MCP resources/directory/read error: server returned no entry array for '${directoryUri.slice(0, 64)}'`);
  const prefix = directoryUri.endsWith("/") ? directoryUri : `${directoryUri}/`;
  const entries: McpSkillDirectoryEntry[] = [];
  const refused: string[] = [];
  const seen = new Set<string>();
  let truncated = false;
  for (const item of raw) {
    if (entries.length >= MCP_SKILLS_MAX_ENTRIES) { truncated = true; break; }
    const e = item as { uri?: unknown; name?: unknown; mimeType?: unknown;
      size?: unknown; digest?: unknown } | null;
    const uri = typeof e?.uri === "string" ? e.uri.trim() : "";
    if (!e || typeof e !== "object" || !uri || uri.length > 2048 ||
        /[\u0000-\u001f\u007f]/.test(uri)) {
      if (refused.length < 32) refused.push(uri.slice(0, 64) || "(unnamed)");
      continue;
    }
    if (uri !== skillUri && !uri.startsWith(prefix)) {
      if (refused.length < 32) refused.push(`${uri.slice(0, 64)} (outside skill directory)`);
      continue;
    }
    if (seen.has(uri)) {
      if (refused.length < 32) refused.push(`${uri.slice(0, 64)} (duplicate)`);
      continue;
    }
    seen.add(uri);
    const entry: McpSkillDirectoryEntry = { uri };
    const name = cleanText(e.name, 200);
    if (name) entry.name = name;
    const mime = cleanText(e.mimeType, 100);
    if (mime) entry.mimeType = mime;
    if (typeof e.size === "number" && Number.isInteger(e.size) &&
        e.size >= 0 && e.size <= MCP_SKILL_MAX_BYTES) entry.size = e.size;
    if (typeof e.digest === "string" && DIGEST_RE.test(e.digest.trim()))
      entry.digest = e.digest.trim().toLowerCase();
    entries.push(entry);
  }
  return { uri: directoryUri, entries, refused, truncated,
    containsSkillMd: seen.has(skillUri) };
}

/** Consume resources/directory/read for one GA skill. Gated on the server
 *  DECLARING resources.directoryRead at initialize/discover — an undeclared
 *  server is refused by name without probing (a silent unknown-method
 *  server must never stall). Returns the prefix-bound listing only. */
export async function listMcpSkillDirectory(
  server: string, cfg: McpServerEntry, name: string, opts: McpSkillsOptions = {},
): Promise<McpSkillDirectory> {
  if (!NAME_RE.test(name) || name.length > 128)
    throw new McpSkillError(`MCP skill directory refused by name: invalid skill name '${name.slice(0, 64)}'`);
  const pool = opts.pool ?? mcpPool;
  const listed = (await listMcpSkills(server, cfg, opts)).skills.find((sk) => sk.name === name);
  if (!listed?.uri)
    throw new McpSkillError(
      `MCP skill directory refused by name: skill '${name}' has no GA uri to read a directory for`);
  let declared = false;
  try {
    declared = (await pool.negotiated(server, cfg, ctxOf(opts)))?.directoryRead === true;
  } catch { declared = false; }
  if (!declared)
    throw new McpSkillError(
      `MCP skill directory refused by name: server '${server}' did not declare resources.directoryRead — not probing an undeclared optional method`);
  const slash = listed.uri.lastIndexOf("/");
  const directoryUri = slash > 0 ? listed.uri.slice(0, slash) : listed.uri;
  const result = await pool.request(
    server, cfg, "resources/directory/read", { uri: directoryUri }, ctxOf(opts));
  return parseMcpDirectoryRead(result, directoryUri, listed.uri);
}
