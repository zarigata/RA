import { existsSync, realpathSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { readTextFileHead } from "./server/bounded-json.ts";
import { basename, dirname, join, resolve, relative, sep, delimiter } from "node:path";
import { tmpdir, homedir } from "node:os";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { RA_ROOT } from "./paths.ts";
import { BRAND } from "./brand.ts";
import { resolveProcTimeoutMs } from "./proc-output.ts";
import { assertTool, assertBash, type AgentCapabilities } from "./permission.ts";

export interface SandboxConfig {
  mode?: "workspace-write" | "read-only" | "off";
  network?: "deny" | "allow";
  allow_unsandboxed?: boolean;
  /** P8 W1-M5: per-host network allowlist (exact host or *.suffix). */
  hosts?: string[];
  /**
   * Named opt-in per credential-store path (absolute or ~/...): sandboxed
   * commands and file tools may read exactly these stores. Everything else
   * credential-shaped stays denied by default (ROADMAP sandbox credential
   * denial). Opting into a store also lifts the credential-file block
   * inside it — that is the point of naming it.
   */
  allow_credential_paths?: string[];
}

/**
 * Per-host network decision (P8 W1-M5): network=allow passes all;
 * network=deny passes only allowlisted hosts (exact or *.suffix);
 * anything else needs an approval prompt or a named block.
 */
export function hostNetworkDecision(sandbox: SandboxConfig | undefined, host: string): "allow" | "approve" | "deny" {
  const network = sandbox?.network ?? "deny";
  if (network === "allow" || sandbox?.mode === "off") return "allow";
  const h = host.toLowerCase();
  for (const entry of sandbox?.hosts ?? []) {
    const e = entry.toLowerCase();
    if (e === h) return "allow";
    if (e.startsWith("*.") && h.endsWith(e.slice(1))) return "allow";
  }
  return "approve";
}

/** Platform disclosure for the sandbox (P8 W1-M5 Windows honesty). */
export function sandboxPlatformNote(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    return "Windows: no OS sandbox backend — commands run unsandboxed only with sandbox.allow_unsandboxed consent; file-access rules still apply. MCP servers and hooks always run outside the sandbox.";
  }
  return "MCP servers and hooks run outside the sandbox (your own configured code); bash/tool execution is sandboxed.";
}
export interface CommandContext {
  cwd: string;
  sandbox?: SandboxConfig;
  capabilities?: AgentCapabilities;
  signal?: AbortSignal;
  /** Run-record sink for RA_CHECK_FAILURE=proceed labels (P6.4). */
  onCheckFailureLabel?: (label: string) => void;
}
/** runCommand keeps only the tail of each stream (W1-m residual,
 *  2026-12-20; PROVISIONAL): the slice used to be silent, so a
 *  caller presenting stdout as complete (rg grep hits) dropped
 *  the head — possibly mid-line — without naming it. The result
 *  now flags truncation so callers can name partial output. */
export const COMMAND_OUTPUT_TAIL_MAX = 100_000;
export interface CommandResult { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; stdoutTruncated: boolean; stderrTruncated: boolean; timedOut: boolean; sandbox: string }

/** W1-m residual (2026-12-20): every surface presenting a
 *  CommandResult must name a tail-slice, or the reader (model or
 *  human) treats the tail as the whole output and misses the
 *  dropped head (early errors, first hits). One shared wording. */
export function commandTruncationNotes(result: Pick<CommandResult, "stdoutTruncated" | "stderrTruncated">): string[] {
  const notes: string[] = [];
  if (result.stdoutTruncated) notes.push(`[stdout truncated: output exceeded the ${COMMAND_OUTPUT_TAIL_MAX}-char capture cap, earliest output dropped — shown stdout is the tail; re-run filtered or redirected to see the head]`);
  if (result.stderrTruncated) notes.push(`[stderr truncated: output exceeded the ${COMMAND_OUTPUT_TAIL_MAX}-char capture cap, earliest output dropped — shown stderr is the tail; re-run filtered or redirected to see the head]`);
  return notes;
}

export interface ResolvedBackend {
  backend: "macOS Seatbelt" | "Linux bubblewrap" | "disabled" | "unavailable";
  /** true when no OS boundary is applied despite a non-off mode (explicit consent) */
  unsandboxed: boolean;
  bwrapPath?: string;
}

/**
 * Pure backend resolution so platform behavior stays testable.
 * Consent (config sandbox.allow_unsandboxed or RA_ALLOW_UNSANDBOXED=1) permits
 * running without an OS boundary on platforms without a backend; without it,
 * RA fails closed.
 */
export function resolveBackend(opts: {
  platform: NodeJS.Platform;
  mode: "workspace-write" | "read-only" | "off";
  consent: boolean;
  hasSeatbelt: boolean;
  bwrapPath?: string | null;
}): ResolvedBackend {
  if (opts.mode === "off") return { backend: "disabled", unsandboxed: true };
  if (opts.platform === "darwin") {
    if (opts.hasSeatbelt) return { backend: "macOS Seatbelt", unsandboxed: false };
    if (opts.consent) return { backend: "disabled", unsandboxed: true };
    return { backend: "unavailable", unsandboxed: false };
  }
  if (opts.platform === "linux") {
    if (opts.bwrapPath) return { backend: "Linux bubblewrap", unsandboxed: false, bwrapPath: opts.bwrapPath };
    if (opts.consent) return { backend: "disabled", unsandboxed: true };
    return { backend: "unavailable", unsandboxed: false };
  }
  if (opts.consent) return { backend: "disabled", unsandboxed: true };
  return { backend: "unavailable", unsandboxed: false };
}

let bwrapProbe: { usable: boolean; netns: boolean } | undefined;
/** Probe bubblewrap end-to-end: can it launch at all (user namespaces), and
 *  can it isolate the network (loopback setup)? Cached; CI runners often
 *  forbid userns entirely, desktop Linux usually allows both. */
export function bwrapProbeResult(bwrapPath: string): { usable: boolean; netns: boolean } {
  if (bwrapProbe) return bwrapProbe;
  try {
    const base = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "/bin/true"];
    const r1 = spawnSync(bwrapPath, base, { timeout: 8000, stdio: "ignore" });
    const usable = r1.status === 0;
    let netns = false;
    if (usable) {
      const r2 = spawnSync(bwrapPath, ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "/bin/true"], { timeout: 8000, stdio: "ignore" });
      netns = r2.status === 0;
    }
    bwrapProbe = { usable, netns };
  } catch { bwrapProbe = { usable: false, netns: false }; }
  return bwrapProbe;
}

let bwrapPathCache: string | null | undefined;
function findBwrap(): string | null {
  if (bwrapPathCache !== undefined) return bwrapPathCache;
  for (const p of ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap", "/snap/bin/bwrap"]) {
    if (existsSync(p)) { bwrapPathCache = p; return p; }
  }
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, "bwrap"))) { bwrapPathCache = join(dir, "bwrap"); return bwrapPathCache; }
  }
  bwrapPathCache = null;
  return null;
}

export function sandboxSettings(context: CommandContext) {
  let mode = process.env.RA_SANDBOX ?? context.sandbox?.mode ?? "workspace-write";
  const network = process.env.RA_SANDBOX_NETWORK ?? context.sandbox?.network ?? "deny";
  if (!["workspace-write", "read-only", "off"].includes(mode)) throw new Error("sandbox.mode must be workspace-write, read-only, or off");
  if (!["deny", "allow"].includes(network)) throw new Error("sandbox.network must be deny or allow");
  if (context.capabilities?.readOnly) mode = "read-only";
  const consent = context.sandbox?.allow_unsandboxed === true || process.env.RA_ALLOW_UNSANDBOXED === "1";
  const resolved = resolveBackend({
    platform: process.platform,
    mode,
    consent,
    hasSeatbelt: process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"),
    bwrapPath: null,
  });
  if (resolved.backend === "unavailable" && process.platform === "linux") {
    // bwrap exists but is only usable when user namespaces work end to end.
    const bwrapPath = findBwrap();
    if (bwrapPath && bwrapProbeResult(bwrapPath).usable) {
      Object.assign(resolved, { backend: "Linux bubblewrap", unsandboxed: false, bwrapPath });
    }
  }
  return {
    mode,
    network: mode === "off" ? "unrestricted" : network,
    backend: resolved.backend,
    unsandboxed: resolved.unsandboxed,
    bwrapPath: resolved.bwrapPath,
  };
}

const secretPath = /(?:^|\/)(?:\.env(?:\..*)?|\.netrc|\.npmrc|id_(?:rsa|ed25519)(?:\.pub)?|credentials(?:\.json)?|auth\.json)$|\.(?:pem|key)$/i;
/**
 * Credential stores denied by default (ROADMAP 2026-12-11 meta-watch:
 * sandboxed commands must not read saved SSH/cloud logins). Two scopes,
 * PROVISIONAL: stores that are almost never legitimate project content
 * (.ssh/.gnupg/.password-store) are denied wherever they appear; broader
 * stores (.kube/.docker/.azure/.config/gcloud|gh|op, OS keyrings) are
 * denied under the user's home, so a project-local .kube/ manifests folder
 * stays readable. The named opt-in is sandbox.allow_credential_paths.
 */
export const CREDENTIAL_STORE_SEGMENTS = [".ssh", ".gnupg", ".password-store"] as const;
export const CREDENTIAL_HOME_RELPATHS = [
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".password-store",
  ".config/gcloud", ".config/gh", ".config/op",
  ".local/share/keyrings", "Library/Keychains",
] as const;
/** Credential files directly in home, masked individually in the sandbox. */
export const CREDENTIAL_HOME_FILES = [".netrc", ".npmrc"] as const;

export function credentialHome(home?: string): string {
  return resolve(home ?? process.env.HOME ?? homedir());
}
/** Expand a named opt-in (~/... or absolute) to an absolute path. */
export function resolveCredentialOptIn(entry: string, home?: string): string {
  if (entry === "~") return credentialHome(home);
  if (entry.startsWith("~/")) return join(credentialHome(home), entry.slice(2));
  return resolve(entry);
}
/** Canonical form for comparisons only (macOS /var → /private/var): a
 *  realpath'd path must still match a logical home, cwd, or opt-in path.
 *  A missing tail is kept, resolved from its nearest existing ancestor. */
function canonical(p: string): string {
  let ancestor = resolve(p), tail = "";
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) { tail = join(basename(ancestor), tail); ancestor = dirname(ancestor); }
  try { return join(realpathSync(ancestor), tail); } catch { return resolve(p); }
}
function optedIn(path: string, allow: string[] | undefined, home?: string, cwd?: string): boolean {
  return (allow ?? []).some(entry => {
    if (typeof entry !== "string" || entry.length === 0) return false;
    const target = resolveCredentialOptIn(entry, home);
    // Below cwd an entry stays lexical: an agent can replace it with a symlink
    // to a store in the workspace, and realpath would follow it.
    const base = (cwd ? [resolve(cwd), canonical(cwd)] : []).find(c => within(c, target));
    return within(base ? join(canonical(base), relative(base, target)) : canonical(target), canonical(path));
  });
}
/**
 * The credential store containing `path`, or undefined. Returns the store
 * root so denials can name exactly what to opt into.
 */
export function credentialStoreFor(path: string, home?: string): string | undefined {
  const abs = resolve(path);
  const parts = abs.split(sep);
  for (const seg of CREDENTIAL_STORE_SEGMENTS) {
    const i = parts.indexOf(seg);
    if (i >= 0) return parts.slice(0, i + 1).join(sep) || sep;
  }
  const root = credentialHome(home);
  const realAbs = canonical(abs);
  // Lexical OR canonical: a store symlinked outside home (~/.kube -> /mnt/kube)
  // resolves away from the canonical root and must still be named, or a
  // write into it fails open.
  if (within(root, abs) || within(canonical(root), realAbs)) {
    for (const rel of CREDENTIAL_HOME_RELPATHS) {
      const store = join(root, rel);
      if (within(store, abs) || within(canonical(store), realAbs)) return store;
    }
  }
  return undefined;
}
/** Existing credential stores to mask inside the OS sandbox. */
export function credentialMaskPaths(opts: { home?: string; cwd?: string; allow?: string[] } = {}): Array<{ path: string; kind: "dir" | "file" }> {
  const root = credentialHome(opts.home);
  const cwd = opts.cwd ? canonical(resolve(opts.cwd)) : undefined;
  const out: Array<{ path: string; kind: "dir" | "file" }> = [];
  const consider = (path: string, kind: "dir" | "file") => {
    if (!existsSync(path)) return;
    const real = (() => { try { return realpathSync(path); } catch { return path; } })();
    if (optedIn(real, opts.allow, opts.home, opts.cwd) || optedIn(path, opts.allow, opts.home, opts.cwd)) return;
    // Never mask the workspace itself: if cwd lives inside a store, the
    // workspace bind wins and file tools still guard credential reads.
    if (cwd && within(real, cwd)) return;
    if (!out.some(o => o.path === real)) out.push({ path: real, kind });
  };
  for (const rel of CREDENTIAL_HOME_RELPATHS) consider(join(root, rel), "dir");
  for (const rel of CREDENTIAL_HOME_FILES) consider(join(root, rel), "file");
  // A credential store inside the workspace (repo-local .ssh) is masked too.
  if (cwd) for (const seg of CREDENTIAL_STORE_SEGMENTS) consider(join(cwd, seg), "dir");
  return out;
}
const controlPath = /(?:^|\/)(?:\.git|\.ra|\.agents|\.codex)(?:\/|$)|(?:^|\/)(?:AGENTS|RA)\.md$/i;
const within = (root: string, path: string) => path === root || path.startsWith(root + sep);
/** Agent-state / control path test on a project-relative path (.ra, .git, AGENTS.md…). */
export function isControlRelPath(rel: string): boolean {
  return controlPath.test(rel);
}
export function assertFileAccess(path: string, write: boolean, cwd?: string, opts: { allowCredentialPaths?: string[]; home?: string } = {}): void {
  if (existsSync(path)) path = realpathSync(path);
  const store = credentialStoreFor(path, opts.home);
  if (store && !optedIn(path, opts.allowCredentialPaths, opts.home, cwd)) {
    throw new Error(`Access to credential store ${store} is blocked by default; opt in per path with sandbox.allow_credential_paths: ["${store}"] in ra.json, or provide a redacted example instead`);
  }
  if (!optedIn(path, opts.allowCredentialPaths, opts.home, cwd) && secretPath.test(path)) throw new Error("Access to credential files is blocked; provide a redacted example instead");
  if (write && (controlPath.test(cwd ? relative(realpathSync(cwd), path) : path) || within(realpathSync(RA_ROOT), path))) throw new Error(`Agent writes to Git metadata, policy files, or the installed ${BRAND.proseName} runtime are blocked`);
}

/** Use an allowlist, not a blacklist: no provider keys, startup hooks, or injected loaders. */
function commandEnvironment(scratch: string, explicit: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "COLORTERM", "TZ", "SYSTEMROOT", "WINDIR"]) {
    if (process.env[name]) env[name] = process.env[name]!;
  }
  const developerBin = "/Library/Developer/CommandLineTools/usr/bin";
  if (process.platform === "darwin" && existsSync(developerBin)) env.PATH = (env.PATH ?? "/usr/bin:/bin").split(":").flatMap(p => p === "/usr/bin" ? [developerBin, p] : [p]).join(":");
  // Explicit MCP server settings are user configuration, never inherited implicitly.
  for (const [name, value] of Object.entries(explicit)) {
    if (!/^(?:OLLAMA_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|RA_|ANUBIS_|BASH_ENV|ENV|NODE_OPTIONS|PYTHONPATH|LD_|DYLD_)/.test(name)) env[name] = value;
  }
  Object.assign(env, { HOME: join(scratch, "home"), TMPDIR: join(scratch, "tmp"), TMP: join(scratch, "tmp"), TEMP: join(scratch, "tmp"),
    XDG_CACHE_HOME: join(scratch, "cache"), XDG_CONFIG_HOME: join(scratch, "config"), XDG_DATA_HOME: join(scratch, "data"),
    PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
  for (const path of [env.HOME, env.TMPDIR, env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME]) mkdirSync(path, { recursive: true });
  return env;
}

/** W1-m residual (2026-12-20): .git pointer + commondir caps,
 * PROVISIONAL. Both were read whole unbounded on the sandbox-profile
 * path — a huge/hostile pointer file in an untrusted cwd OOM'd
 * profile construction, a fifo pointer blocked it. Now head-read
 * stat-first (non-files refused unopened); truncated/unreadable
 * fails closed to "no metadata grant" (less read access, never
 * more). Normal pointers are one short line: byte-identical. */
export const SANDBOX_GIT_POINTER_MAX_BYTES = 64 * 1024;

export function gitMetadata(cwd: string): string | undefined {
  try {
    const marker = join(cwd, ".git");
    if (!existsSync(marker)) return;
    let path: string;
    if (statSync(marker).isDirectory()) path = marker;
    else {
      const head = readTextFileHead(marker, SANDBOX_GIT_POINTER_MAX_BYTES);
      if (!head.ok || head.truncated) return;
      path = resolve(cwd, head.text.match(/^gitdir: (.+)$/m)?.[1] ?? ".git-invalid");
    }
    if (existsSync(join(path, "commondir"))) {
      const head = readTextFileHead(join(path, "commondir"), SANDBOX_GIT_POINTER_MAX_BYTES);
      if (!head.ok || head.truncated) return;
      path = resolve(path, head.text.trim());
    }
    if (existsSync(join(path, "HEAD")) && existsSync(join(path, "objects")) && existsSync(join(path, "config"))) return realpathSync(path);
  } catch { /* not a Git checkout */ }
}

export function seatbeltProfile(cwd: string, scratch: string, mode: string, network: string, env: Record<string, string>, gitWrite = false, extraRead: string[] = [], allowCredentialPaths: string[] = [], home?: string): string {
  const q = (s: string) => JSON.stringify(s);
  const scopePrefix = cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/";
  const ci = (s: string) => s.replace(/[a-z]/gi, c => `[${c.toLowerCase()}${c.toUpperCase()}]`);
  const systemRoots = ["/System", "/usr", "/bin", "/sbin", "/Library/Apple", "/Library/Developer/CommandLineTools", "/Library/Frameworks", "/opt/homebrew", "/private/var/db/dyld", "/private/var/db/timezone", "/Library/Preferences/Logging"];
  const runtimeRoots = new Set<string>();
  for (const path of (env.PATH ?? "").split(delimiter)) {
    if (!path || !path.startsWith("/") || !existsSync(path)) continue;
    // PATH grants read access only to executable directories, not the user's home.
    const real = realpathSync(path);
    if (real !== "/" && real !== process.env.HOME) runtimeRoots.add(real);
    for (const executable of ["node", "bun", "python3", "git", "rg"]) {
      const file = join(real, executable);
      if (existsSync(file)) runtimeRoots.add(dirname(realpathSync(file)));
    }
  }
  const metadata = gitMetadata(cwd);
  // Credential stores: denied by default even where a broader read grant
  // (cwd == home, extraRead) would otherwise reach them; a named opt-in
  // store becomes an explicit read grant instead.
  const masks = credentialMaskPaths({ home, cwd, allow: allowCredentialPaths });
  const optedStores = allowCredentialPaths.map(e => resolveCredentialOptIn(e, home));
  const read = [...new Set([...systemRoots, ...runtimeRoots, cwd, scratch, ...(metadata ? [metadata] : []), ...extraRead, ...optedStores])].map(p => `(subpath ${q(p)})`).join(" ");
  const secretOptOut = optedStores.length
    ? ` (require-not (require-any ${optedStores.map(p => `(subpath ${q(p)})`).join(" ")}))`
    : "";
  const credentialDeny = masks.length
    ? `(deny file-read-data file-write* ${masks.map(m => m.kind === "dir" ? `(subpath ${q(m.path)})` : `(literal ${q(m.path)})`).join(" ")})`
    : "";
  const protect = [RA_ROOT].map(p => `(subpath ${q(resolve(p))})`).join(" ");
  return `(version 1)
(deny default)
(allow process-fork process-exec file-map-executable)
(allow sysctl-read
  (sysctl-name-prefix "hw.") (sysctl-name-prefix "machdep.") (sysctl-name-prefix "vm.")
  (sysctl-name "kern.argmax") (sysctl-name "kern.ostype") (sysctl-name "kern.osrelease")
  (sysctl-name "kern.osversion") (sysctl-name "kern.version") (sysctl-name "kern.hostname")
  (sysctl-name "kern.maxfiles") (sysctl-name "kern.maxfilesperproc")
  (sysctl-name "kern.maxproc") (sysctl-name "kern.maxprocperuid") (sysctl-name "kern.ngroups")
  (sysctl-name "kern.tcsm_available") (sysctl-name "security.mac.lockdown_mode_state")
  (sysctl-name "kern.osproductversion") (sysctl-name "kern.osvariant_status")
  (sysctl-name "kern.system_version_compat") (sysctl-name "kern.boottime") (sysctl-name "kern.clockrate")
  (sysctl-name "kern.hv_vmm_present") (sysctl-name "kern.memorystatus_level")
  (sysctl-name "sysctl.name2oid") (sysctl-name-prefix "sysctl.oidfmt."))
(allow signal (target self) (target same-sandbox))
; Default-deny plus a self grant exposed parent KERN_PROCARGS2 on the tested OS.
; Explicitly deny other targets; an environment allowlist alone cannot protect the parent.
(deny process-info*)
(allow process-info-pidinfo (target self))
(deny process-info-pidinfo (require-not (target self)))
(allow process-info-setcontrol process-info-dirtycontrol process-info-rusage process-info-ledger (target self))
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(allow file-read-metadata)
(allow file-read* (literal "/") (path-ancestors ${q(cwd)}) (path-ancestors ${q(scratch)}) ${read})
(allow file-read* file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper"))
(allow file-read* (literal "/dev/random") (literal "/dev/urandom") (literal "/private/etc/localtime") (literal "/private/etc/passwd"))
(allow file-write* (subpath ${q(scratch)}) ${mode === "workspace-write" ? `(subpath ${q(cwd)})` : ""} ${gitWrite && metadata ? `(subpath ${q(metadata)})` : ""})
(deny file-write* ${protect} ${!gitWrite ? `(regex #${q(scopePrefix + ci("(.*/)?[.](git|ra|agents|codex)(/.*)?$"))}) (regex #${q(scopePrefix + ci("(.*/)?(AGENTS|RA)[.]md$"))})` : ""})
(deny file-read-data file-write*
  (require-all (require-any (subpath ${q(cwd)}) ${metadata ? `(subpath ${q(metadata)})` : ""})
    (require-not (subpath ${q(scratch)}))${secretOptOut}
    (require-any (regex #${q(ci(".*/[.]env([.].*)?$"))}) (regex #${q(ci(".*/([.]netrc|[.]npmrc|id_rsa|id_ed25519|credentials([.].*)?|auth[.]json)$"))}) (regex #${q(ci(".*[.](pem|key)$"))}))))
${credentialDeny}
${network === "allow" ? "(allow network-outbound (remote ip))\n(allow network-bind network-inbound (local ip \"localhost:*\"))\n(allow mach-lookup (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.SystemConfiguration.configd\"))\n(allow file-read* (literal \"/private/etc/hosts\") (literal \"/private/etc/resolv.conf\"))" : ""}
`;
}

export interface ManagedCommand {
  process: ChildProcessWithoutNullStreams;
  finished: Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }>;
  stop: () => void;
  sandbox: string;
}

/** Every executable uses the same boundary, cancellation and descendant cleanup. */
interface LaunchOptions { tool?: string; timeoutMs?: number; env?: Record<string, string> }
function prepareCommand(context: CommandContext, args: string[], options: LaunchOptions, gitWrite = false) {
  if (!args.length || args.some(arg => typeof arg !== "string" || arg.includes("\0"))) throw new Error("Invalid command arguments");
  context.signal?.throwIfAborted();
  const tool = options.tool ?? "bash";
  assertTool(context.capabilities, tool);
  if (tool === "bash" || tool === "diagnose") {
    // `bash -c CMD` shape (both /bin/bash and PATH bash) — assert on CMD.
    const isBashShape = tool === "bash" && args[1] === "-c" && (args[0] === "/bin/bash" || args[0] === "bash");
    assertBash(context.capabilities, isBashShape ? args[2] : args.join(" "), {
      record: context.onCheckFailureLabel,
    });
  }
  const settings = sandboxSettings(context);
  if (settings.backend === "unavailable") throw new Error(
    "No OS command sandbox on this platform. Install bubblewrap (Debian/Ubuntu: apt install bubblewrap; Fedora: dnf install bubblewrap) "
    + "for isolated commands, or consent to unsandboxed execution in a trusted environment with RA_ALLOW_UNSANDBOXED=1 or config "
    + `sandbox.allow_unsandboxed=true. ${BRAND.proseName} fails closed instead of guessing.`
  );
  const cwd = realpathSync(context.cwd);
  const scratch = mkdtempSync(join(tmpdir(), "ra-command-"));
  try {
  const env = commandEnvironment(scratch, options.env);
  let command = args;
  if (settings.backend === "Linux bubblewrap" && settings.bwrapPath) {
    const netIsolated = settings.network === "deny" && bwrapProbeResult(settings.bwrapPath).netns;
    // Order matters: bind / FIRST, then create /dev and /proc on top.
    // bwrap applies args in order — "--dev /dev" before the root bind gets
    // shadowed by the read-only /, leaving a non-writable /dev/null (git's
    // GIT_CONFIG_GLOBAL=/dev/null then fails with EPERM).
    const bwrap: string[] = [settings.bwrapPath,
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      "--clearenv", "--die-with-parent"];
    if (settings.mode === "workspace-write") bwrap.push("--bind", cwd, cwd);
    bwrap.push("--bind", scratch, scratch);
    // Trusted Git orchestration may write repo metadata (.git / worktree
    // gitdirs live outside the worktree cwd) — same grant the Seatbelt
    // profile makes via gitMetadata().
    if (gitWrite) {
      const metadata = gitMetadata(cwd);
      if (metadata) bwrap.push("--bind", metadata, metadata);
    }
    // Credential denial: bwrap ro-binds / for system tools, which would
    // otherwise leave ~/.ssh, ~/.aws, ... readable by absolute path.
    // Mask each existing store with an empty tmpfs (files: /dev/null)
    // unless the user named it in sandbox.allow_credential_paths.
    for (const mask of credentialMaskPaths({ cwd, allow: context.sandbox?.allow_credential_paths })) {
      if (mask.kind === "dir") bwrap.push("--tmpfs", mask.path);
      else bwrap.push("--ro-bind", "/dev/null", mask.path);
    }
    if (netIsolated) bwrap.push("--unshare-net");
    for (const [k, v] of Object.entries(env)) bwrap.push("--setenv", k, v);
    command = [...bwrap, ...args];
    settings.network = settings.network === "deny" && !netIsolated ? "shared (netns unavailable)" : settings.network;
  } else if (!settings.unsandboxed) {
    const path = join(scratch, "policy.sb");
    writeFileSync(path, seatbeltProfile(cwd, scratch, settings.mode, settings.network, env, gitWrite, commandReadRoots(tool, args), context.sandbox?.allow_credential_paths ?? []), { mode: 0o600 });
    command = ["/usr/bin/sandbox-exec", "-f", path, ...args];
  }
  const tag = settings.unsandboxed && settings.mode !== "off" ? `${settings.backend} (no isolation; user consent)` : settings.backend;
  return { cwd, scratch, env, command, settings: { ...settings, backend: tag } };
  } catch (error) { rmSync(scratch, { recursive: true, force: true }); throw error; }
}

/**
 * MCP server configs are trusted user configuration and frequently point at
 * scripts or serve directories outside the project (a global server script, a
 * sibling checkout). Grant read access to exactly those configured paths —
 * files grant their containing directory, directories grant themselves.
 */
function commandReadRoots(tool: string, args: string[]): string[] {
  if (tool !== "mcp") return [];
  const roots: string[] = [];
  for (const candidate of args) {
    if (!candidate || !candidate.startsWith("/")) continue;
    try {
      const real = realpathSync(candidate);
      const stat = statSync(real);
      roots.push(stat.isDirectory() ? real : dirname(real));
    } catch { /* not an existing path */ }
  }
  return roots;
}

/** Trusted Git orchestration may write Git metadata, but its filters still cannot access the host. */
export function runGitCommand(args: string[], cwd: string) {
  const prepared = prepareCommand({ cwd, sandbox: { network: "deny" } }, ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], { tool: "git" }, true);
  try {
    const result = spawnSync(prepared.command[0], prepared.command.slice(1), { cwd: prepared.cwd, env: prepared.env, encoding: "utf-8", detached: process.platform !== "win32", timeout: 30000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 });
    try { if (process.platform !== "win32" && result.pid) process.kill(-result.pid, "SIGKILL"); } catch { /* exited */ }
    return { ok: result.status === 0, out: (result.stdout ?? "") + (result.stderr ?? "") + (result.error ? String(result.error) : "") };
  } finally { rmSync(prepared.scratch, { recursive: true, force: true }); }
}

export function spawnCommand(context: CommandContext, args: string[], options: LaunchOptions = {}): ManagedCommand {
  const { cwd, scratch, env, command, settings } = prepareCommand(context, args, options);
  let proc: ChildProcessWithoutNullStreams;
  try { proc = spawn(command[0], command.slice(1), { cwd, env, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] }); }
  catch (error) { rmSync(scratch, { recursive: true, force: true }); throw error; }
  let timedOut = false, hardKill: ReturnType<typeof setTimeout> | undefined;
  const kill = (signal: NodeJS.Signals) => {
    try { if (process.platform !== "win32" && proc.pid) process.kill(-proc.pid, signal); else proc.kill(signal); } catch { /* exited */ }
  };
  const stop = () => { kill("SIGTERM"); hardKill ??= setTimeout(() => kill("SIGKILL"), 1000); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, resolveProcTimeoutMs(options.timeoutMs, 60_000));
  context.signal?.addEventListener("abort", stop, { once: true });
  if (context.signal?.aborted) stop();
  const finished = new Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }>((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", (code, signal) => resolve({ code, signal, timedOut }));
  }).finally(() => {
    // Never leave a background worker alive after its owning tool has returned.
    kill("SIGKILL");
    clearTimeout(timer);
    if (hardKill) clearTimeout(hardKill);
    context.signal?.removeEventListener("abort", stop);
    rmSync(scratch, { recursive: true, force: true });
  });
  return { process: proc, finished, stop, sandbox: `${settings.backend}/${settings.mode}; network=${settings.network}` };
}

export async function runCommand(context: CommandContext, args: string[], options: { tool?: string; timeoutMs?: number } = {}): Promise<CommandResult> {
  const managed = spawnCommand(context, args, options);
  let stdout = "", stderr = "";
  let stdoutTruncated = false, stderrTruncated = false;
  managed.process.stdin.end();
  managed.process.stdout.on("data", chunk => {
    stdout += chunk.toString();
    if (stdout.length > COMMAND_OUTPUT_TAIL_MAX) { stdout = stdout.slice(-COMMAND_OUTPUT_TAIL_MAX); stdoutTruncated = true; }
  });
  managed.process.stderr.on("data", chunk => {
    stderr += chunk.toString();
    if (stderr.length > COMMAND_OUTPUT_TAIL_MAX) { stderr = stderr.slice(-COMMAND_OUTPUT_TAIL_MAX); stderrTruncated = true; }
  });
  const result = await managed.finished;
  context.signal?.throwIfAborted();
  if (stderr.includes("sandbox_apply: Operation not permitted")) throw new Error(`macOS refused sandbox initialization (nested sandboxes are unsupported). The command was not run; ${BRAND.proseName} will not retry it without sandboxing.`);
  return { ...result, stdout, stderr, stdoutTruncated, stderrTruncated, sandbox: managed.sandbox };
}
