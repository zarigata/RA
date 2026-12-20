// source-policy.ts — install-source plugin policy (ROADMAP 2026-12-11
// meta-watch, OpenCode 2.5.0 `plugin.use` shape): what actually gets
// installed is checked against allow rules keyed on the RESOLVED source
// (registry name+version, git URL+ref, tarball URL+digest, plain URL,
// local path). A wildcard allow (`*`, `name@*`, `@scope/*`) matches
// registry sources ONLY — it can never wave through a git/URL/tarball/
// local source, which needs an allow rule for its exact source.
//
// RA has no registry/git plugin installer of its own; the real install
// seam is `ra plugins import` (import.ts), where entries resolve to:
//   - an OpenCode plugin spec string (`name@version`, `git+https://…#ref`,
//     `https://…/x.tgz#sha256:…`, `./local/path`),
//   - a plugin manifest's declared `source`/`repository` (+ version), or
//     its registry name+version when it declares neither,
//   - a local store path for everything else (skills/agents/…).
// Policy is opt-in via ra.json `plugin_runtime.install_allow: string[]`;
// absent policy = pre-policy behaviour, byte for byte (compat). A policy
// that is present but malformed fails CLOSED by name — a typo'd allowlist
// silently ignored would be the exact hole this closes.
//
// Secrets: URL userinfo and query strings are stripped from identities,
// displays and refusal messages — an exact-source rule never needs (and
// never stores) an embedded credential; tarball content is pinned by its
// digest fragment instead. PROVISIONAL: query stripping means two signed
// URLs for the same tarball are one source (digest still distinguishes).

import { existsSync } from "node:fs";
import { readJsonFileBounded } from "../server/bounded-json.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import type { StoreEntry } from "./stores.ts";

// W1-m residual (2026-12-20): policy config was read whole unbounded
// (fifo blocked import; huge ra.json OOM'd). Cap PROVISIONAL; an
// oversize/non-file candidate fails CLOSED by name — it cannot prove
// it declares no install_allow. Small invalid JSON keeps legacy skip.
export const INSTALL_POLICY_CONFIG_MAX_BYTES = 1024 * 1024;

export type SourceKind = "registry" | "git" | "tarball" | "url" | "local";

export interface ResolvedSource {
  kind: SourceKind;
  /** Canonical exact-match identity (redacted; safe to log/store). */
  identity: string;
  /** Human label for refusals/listings (redacted). */
  display: string;
  name?: string;
  version?: string;
  ref?: string;
  digest?: string;
}

export type SourceParse = { ok: true; source: ResolvedSource } | { ok: false; error: string };

const MAX_SPEC = 2048;
const REGISTRY_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/i;

/** Strip userinfo + query from a URL-ish string for display (never throws). */
export function redactSourceText(spec: string): string {
  return spec
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1***@")
    .replace(/\?[^#\s]*/g, "?…");
}

function bad(spec: string, why: string): SourceParse {
  return { ok: false, error: `unrecognized plugin source ${JSON.stringify(redactSourceText(spec.slice(0, 80)))}: ${why}` };
}

/** Normalize a git remote: scheme/host lower, no userinfo/query, no .git/trailing slash. */
function gitIdentity(rawUrl: string, ref: string | undefined): ResolvedSource | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  if (!url.hostname) return null;
  const path = url.pathname.replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!path || path === "/") return null;
  const port = url.port ? `:${url.port}` : "";
  const base = `git+${url.protocol}//${url.hostname.toLowerCase()}${port}${path}`;
  const identity = ref ? `${base}#${ref}` : base;
  return { kind: "git", identity, display: identity, ...(ref ? { ref } : {}) };
}

/**
 * Parse a plugin source spec into its resolved kind + canonical identity.
 * Malformed/empty/huge specs are named errors, never guessed into a kind.
 */
export function parsePluginSource(rawSpec: unknown): SourceParse {
  if (typeof rawSpec !== "string") return { ok: false, error: `plugin source must be a string, got ${rawSpec === null ? "null" : typeof rawSpec}` };
  const spec = rawSpec.trim();
  if (!spec) return { ok: false, error: "plugin source is empty" };
  if (spec.length > MAX_SPEC) return { ok: false, error: `plugin source exceeds ${MAX_SPEC} chars (${spec.length})` };
  if (/[\s\x00-\x1f\x7f]/.test(spec)) return bad(spec, "whitespace/control characters are not allowed in a source spec");

  // Local paths: file:, ./ ../ ~/ /abs (Windows drive kept literal).
  if (/^(local:|file:|\.{1,2}\/|~\/|\/|[A-Za-z]:[\\/])/.test(spec)) {
    const p = spec.replace(/^local:/, "").replace(/^file:\/\//, "").replace(/^file:/, "").replace(/\/+$/, "") || "/";
    return { ok: true, source: { kind: "local", identity: `local:${p}`, display: `local:${p}` } };
  }

  // Git: git+<url>[#ref], git://, ssh://, scp-like git@host:path, github:owner/repo[#ref].
  const hashAt = spec.indexOf("#");
  const main = hashAt >= 0 ? spec.slice(0, hashAt) : spec;
  const fragment = hashAt >= 0 ? spec.slice(hashAt + 1) : undefined;
  if (fragment !== undefined && !fragment) return bad(spec, "empty #fragment (ref/digest)");
  if (/^git\+/i.test(main) || /^(git|ssh):\/\//i.test(main)) {
    const urlPart = main.replace(/^git\+/i, "");
    if (!/^(https?|ssh|git):\/\//i.test(urlPart)) return bad(spec, "git source must be git+https://, git+ssh://, git:// or ssh://");
    const src = gitIdentity(urlPart, fragment);
    return src ? { ok: true, source: src } : bad(spec, "git URL has no host/path");
  }
  const scp = main.match(/^git@([A-Za-z0-9.-]+):(.+)$/);
  if (scp) {
    const src = gitIdentity(`ssh://${scp[1]}/${scp[2].replace(/^\/+/, "")}`, fragment);
    return src ? { ok: true, source: src } : bad(spec, "scp-like git source has no path");
  }
  const gh = main.match(/^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
  if (gh) {
    const src = gitIdentity(`https://github.com/${gh[1]}`, fragment);
    return src ? { ok: true, source: src } : bad(spec, "github: shorthand is owner/repo");
  }

  // http(s) URL: tarball when the path ends .tgz/.tar.gz, else plain url.
  if (/^https?:\/\//i.test(main)) {
    let url: URL;
    try { url = new URL(main); } catch { return bad(spec, "malformed URL"); }
    if (!url.hostname) return bad(spec, "URL has no host");
    const isTarball = /\.(tgz|tar\.gz)$/i.test(url.pathname);
    if (fragment !== undefined && !DIGEST.test(fragment)) {
      return bad(spec, isTarball ? "tarball fragment must be a digest pin sha256:<64 hex>" : "URL fragment must be a digest pin sha256:<64 hex>");
    }
    const digest = fragment?.toLowerCase();
    const port = url.port ? `:${url.port}` : "";
    const base = `${url.protocol}//${url.hostname.toLowerCase()}${port}${url.pathname}`;
    const identity = digest ? `${base}#${digest}` : base;
    return {
      ok: true,
      source: { kind: isTarball ? "tarball" : "url", identity, display: identity, ...(digest ? { digest } : {}) },
    };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) return bad(spec, "unsupported scheme (registry name, git+…, https://…, file:/path expected)");

  // Registry: name[@version] / @scope/name[@version]. A `*` version is a
  // rule, not a resolved source — refused here so it can never be installed.
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const version = at > 0 ? spec.slice(at + 1) : undefined;
  if (!REGISTRY_NAME.test(name)) return bad(spec, "not a registry name (lowercase slug, optionally @scope/name)");
  if (version !== undefined && !VERSION.test(version)) return bad(spec, `version ${JSON.stringify(version.slice(0, 40))} is not a resolved version (wildcards belong in allow rules, not sources)`);
  const lname = name.toLowerCase();
  const identity = version ? `${lname}@${version}` : lname;
  return { ok: true, source: { kind: "registry", identity, display: identity, name: lname, ...(version ? { version } : {}) } };
}

export interface AllowRule {
  raw: string;
  wildcard: boolean;
  /** Parsed exact source (non-wildcard rules only). */
  source?: ResolvedSource;
  error?: string;
}

/** Parse one allow rule. Any `*` makes it a wildcard (registry-only). */
export function parseAllowRule(raw: unknown): AllowRule {
  if (typeof raw !== "string" || !raw.trim()) return { raw: String(raw), wildcard: false, error: "allow rule must be a non-empty string" };
  const rule = raw.trim();
  if (rule.length > MAX_SPEC) return { raw: redactSourceText(rule.slice(0, 80)), wildcard: false, error: `allow rule exceeds ${MAX_SPEC} chars` };
  if (rule.includes("*")) return { raw: rule, wildcard: true };
  const parsed = parsePluginSource(rule);
  if (!parsed.ok) return { raw: redactSourceText(rule), wildcard: false, error: parsed.error };
  return { raw: rule, wildcard: false, source: parsed.source };
}

function wildcardMatchesRegistry(pattern: string, source: ResolvedSource): boolean {
  // Registry identities only — caller enforces kind. Pattern forms:
  // `*`, `name@*`, `@scope/*`, `@scope/name@*`, `name@1.*`.
  const target = source.identity.toLowerCase();
  const pat = pattern.toLowerCase();
  const re = new RegExp(`^${pat.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  if (re.test(target)) return true;
  // `name@*` also covers an unversioned resolution of the same name.
  if (!source.version && pat.endsWith("@*") && re.test(`${target}@`)) return true;
  return false;
}

export interface PolicyVerdict {
  allowed: boolean;
  matchedRule?: string;
  /** Named reason, redacted; includes the exact rule that would allow it. */
  reason: string;
  invalidRules: string[];
}

/**
 * Evaluate allow rules against a resolved source. Wildcards match
 * registry sources only; every other kind needs an exact-source rule
 * (identity equality: git URL+ref, tarball URL+digest, local path).
 */
export function evaluateInstallPolicy(source: ResolvedSource, rules: string[]): PolicyVerdict {
  const invalidRules: string[] = [];
  for (const raw of rules) {
    const rule = parseAllowRule(raw);
    if (rule.error) { invalidRules.push(`${JSON.stringify(rule.raw)} (${rule.error})`); continue; }
    if (rule.wildcard) {
      if (source.kind === "registry" && wildcardMatchesRegistry(rule.raw, source)) {
        return { allowed: true, matchedRule: rule.raw, reason: `registry source ${source.display} allowed by wildcard rule ${JSON.stringify(rule.raw)}`, invalidRules };
      }
      continue; // wildcards NEVER match non-registry sources
    }
    if (rule.source!.identity === source.identity) {
      return { allowed: true, matchedRule: redactSourceText(rule.raw), reason: `${source.kind} source ${source.display} allowed by exact-source rule`, invalidRules };
    }
  }
  const hint = source.kind === "registry"
    ? `add an exact rule ${JSON.stringify(source.identity)} or a registry wildcard (e.g. ${JSON.stringify(`${source.name}@*`)}) to plugin_runtime.install_allow`
    : `wildcard allows never match ${source.kind} sources — add the exact-source rule ${JSON.stringify(source.identity)} to plugin_runtime.install_allow`;
  return {
    allowed: false,
    reason: `install-source policy refused ${source.kind} source ${source.display}: no allow rule matches; ${hint}`,
    invalidRules,
  };
}

/**
 * Resolved source for a detected store entry (the import seam):
 * OpenCode plugin spec string → parsed spec; plugin manifest
 * `source`/`repository` → that source; plugin manifest name+version →
 * registry; everything else → its local store path. An unparseable
 * declared source is a named error, never silently local.
 */
export function resolvedSourceForEntry(entry: StoreEntry): SourceParse {
  if (entry.kind === "plugin" && entry.source === "opencode") {
    return parsePluginSource(entry.name);
  }
  if (entry.kind === "plugin" && entry.data) {
    const declared = typeof entry.data.source === "string" ? entry.data.source
      : typeof entry.data.repository === "string" ? entry.data.repository
      : entry.data.repository && typeof entry.data.repository === "object" && typeof (entry.data.repository as { url?: unknown }).url === "string"
        ? (entry.data.repository as { url: string }).url
        : undefined;
    if (declared !== undefined) {
      // Bare https repository URLs are git remotes, not tarball/url installs.
      const spec = /^https?:\/\//i.test(declared) && !/\.(tgz|tar\.gz)(#|$)/i.test(declared) ? `git+${declared}` : declared;
      return parsePluginSource(spec);
    }
    const name = typeof entry.data.name === "string" ? entry.data.name : entry.name;
    const version = typeof entry.data.version === "string" ? entry.data.version : undefined;
    return parsePluginSource(version ? `${name}@${version}` : name);
  }
  return parsePluginSource(entry.path.startsWith("/") ? entry.path : `file:${entry.path}`);
}

export interface InstallPolicy {
  /** Present only when a config file declares plugin_runtime.install_allow. */
  rules?: string[];
  /** Named config errors; when set, policy is present and fails closed. */
  error?: string;
  /** Config file the policy came from. */
  from?: string;
}

/**
 * Read `plugin_runtime.install_allow` — RA_CONFIG, then project ra.json
 * chain (cwd, .., ../..), then ~/.ra/ra.json; first file DECLARING the
 * key wins (a project file without it never shadows a user policy).
 */
export function readInstallPolicy(home = homedir(), cwd = process.cwd()): InstallPolicy {
  const candidates = [
    process.env.RA_CONFIG,
    join(cwd, "ra.json"), join(cwd, "..", "ra.json"), join(cwd, "..", "..", "ra.json"),
    join(home, ".ra", "ra.json"),
  ];
  const seen = new Set<string>();
  for (const p of candidates) {
    if (!p || seen.has(p) || !existsSync(p)) continue;
    seen.add(p);
    const bounded = readJsonFileBounded(p, INSTALL_POLICY_CONFIG_MAX_BYTES);
    if (!bounded.ok) {
      // Invalid JSON fails closed too (W1-m residual): silently skipping a
      // corrupt config could drop an intended install_allow policy and
      // proceed unrestricted — the legacy skip is retired.
      if (bounded.reason !== "missing") {
        return { error: `install policy config ${p} is ${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${INSTALL_POLICY_CONFIG_MAX_BYTES})` : ""} — refusing installs until it is fixed (fail-closed)`, from: p };
      }
      continue;
    }
    if (!bounded.value || typeof bounded.value !== "object" || Array.isArray(bounded.value)) continue;
    const cfg = bounded.value as Record<string, unknown>;
    const runtime = cfg.plugin_runtime as Record<string, unknown> | undefined;
    if (!runtime || typeof runtime !== "object" || !("install_allow" in runtime)) continue;
    const raw = runtime.install_allow;
    if (!Array.isArray(raw) || raw.some((r) => typeof r !== "string")) {
      return { error: `plugin_runtime.install_allow in ${p} must be an array of strings — refusing installs until it is fixed (fail-closed)`, from: p };
    }
    return { rules: raw as string[], from: p };
  }
  return {};
}
