import type { RaConfig } from "../../../anubis/src/config.ts";
import { UsageError } from "../exit-codes.ts";
import { BRAND } from "../brand.ts";
import { commandTruncationNotes, credentialMaskPaths, runCommand, sandboxSettings, type SandboxConfig } from "../sandbox.ts";
import { resolveCapabilities } from "../permission.ts";
import { runSignal } from "../execution.ts";

export const SANDBOX_HELP = `${BRAND.proseName} sandbox
  ra sandbox status [--json]
  ra sandbox exec [--mode workspace-write|read-only|off] [--network deny|allow] -- COMMAND [ARG...]

Default: workspace writes, private temporary HOME, no subprocess networking.
Network allow grants IP traffic and loopback listeners, not Unix-domain sockets.
On macOS, Seatbelt enforces filesystem and network boundaries. Unsupported or
nested environments fail closed. No automatic unsandboxed retry occurs.
Use off only for trusted work; provider credentials are still removed from the environment.
Agent writes to Git metadata, policy files, credential files and ${BRAND.proseName}'s installed runtime are blocked.
Credential stores (~/.ssh, ~/.aws, ~/.gnupg, ~/.kube, cloud CLI config, OS keyrings)
are denied to sandboxed commands and file tools by default; opt in per path with
sandbox.allow_credential_paths: ["~/.ssh"] in ra.json.
Cloud model requests and explicitly configured HTTP tools run in ${BRAND.proseName}'s trusted control process.`;

/* W1-m render bounds (PROVISIONAL): argv echoes (action/--mode/
 * --network/unknown option) and status cwd rendered whole.
 * Identifier 512 / path 2,048 mirror prior W1-m caps; truncation
 * named, normal output byte-identical, --json data untouched.
 * Exec stdout/stderr is requested command output, already capped
 * at COMMAND_OUTPUT_TAIL_MAX with named truncation notes. */
export const SANDBOX_RENDER_ID_MAX_CHARS = 512;
export const SANDBOX_RENDER_PATH_MAX_CHARS = 2_048;
function boundSandboxEcho(v: unknown, label: string, cap = SANDBOX_RENDER_ID_MAX_CHARS): string {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length <= cap ? s : `${s.slice(0, cap)}… [${label} truncated in sandbox render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

/* W1-m entry bounds (PROVISIONAL, 2026-12-23): dispatch entry
 * raw-threw on junk shapes (null args TypeError, string args
 * iterated char-wise, null cwd silently accepted, numeric cwd
 * raw TypeError in path join, null config TypeError, hostile
 * config getter raw throw, junk sandbox string spread char-wise,
 * junk allow_credential_paths TypeError), accepted unbounded
 * argv (100k --json), and NUL/newline cwd rendered whole. Caps
 * mirror prior W1-m: argv 256 (exec command lines, cf. MOA/TOOL
 * argv caps), echoes already bounded above. Huge string cwd
 * keeps the pinned render-cap behaviour (data whole); junk
 * cwd/config refuses by name, never silently falls back. */
export const SANDBOX_ARGS_MAX = 256;
const SANDBOX_LIST_MAX = 256;

export async function sandboxCommand(args: string[], cwd: string, config: RaConfig) {
  if (!Array.isArray(args)) throw new UsageError("sandbox arguments must be a list of strings (fix: pass the action and flags as separate arguments, e.g. ra sandbox status)");
  if (args.length > SANDBOX_ARGS_MAX) throw new UsageError(`sandbox arguments: ${args.length} given, over the ${SANDBOX_ARGS_MAX}-argument cap; refused whole (fix: pass only the action, flags and command, e.g. ra sandbox exec -- <command>)`);
  for (const arg of args) {
    if (typeof arg !== "string") throw new UsageError("every sandbox argument must be a string (fix: pass the action, flags and command as plain text arguments)");
  }
  if (typeof cwd !== "string" || !cwd || cwd.includes("\x00") || cwd.includes("\n")) {
    throw new UsageError("sandbox workspace must be a directory path (fix: run from inside the workspace directory)");
  }
  let sandboxOpt: unknown;
  try {
    sandboxOpt = config == null ? undefined : config.sandbox;
  } catch {
    throw new UsageError("sandbox config could not be read (fix: pass a plain config object, e.g. { sandbox: { mode: \"read-only\" } })");
  }
  if (config != null && (typeof config !== "object" || Array.isArray(config))) {
    throw new UsageError("sandbox config must be an object (fix: pass the loaded ra.json config)");
  }
  if (sandboxOpt !== undefined && (sandboxOpt === null || typeof sandboxOpt !== "object" || Array.isArray(sandboxOpt))) {
    throw new UsageError("sandbox config section must be an object (fix: set sandbox to an object in ra.json, e.g. { \"sandbox\": { \"mode\": \"read-only\" } })");
  }
  let settings: SandboxConfig;
  try {
    const raw = (sandboxOpt ?? {}) as SandboxConfig;
    settings = { mode: raw.mode, network: raw.network, allow_unsandboxed: raw.allow_unsandboxed, hosts: raw.hosts, allow_credential_paths: raw.allow_credential_paths };
  } catch {
    throw new UsageError("sandbox config could not be read (fix: pass a plain config object, e.g. { sandbox: { mode: \"read-only\" } })");
  }
  if (settings.mode !== undefined && settings.mode !== "workspace-write" && settings.mode !== "read-only" && settings.mode !== "off") {
    throw new UsageError("sandbox.mode must be workspace-write, read-only or off (fix: set sandbox.mode in ra.json to one of those)");
  }
  if (settings.network !== undefined && settings.network !== "deny" && settings.network !== "allow") {
    throw new UsageError("sandbox.network must be deny or allow (fix: set sandbox.network in ra.json to deny or allow)");
  }
  if (settings.allow_unsandboxed !== undefined && typeof settings.allow_unsandboxed !== "boolean") {
    throw new UsageError("sandbox.allow_unsandboxed must be true or false (fix: set it to a boolean in ra.json)");
  }
  for (const key of ["hosts", "allow_credential_paths"] as const) {
    const list = settings[key];
    if (list !== undefined && (!Array.isArray(list) || list.length > SANDBOX_LIST_MAX || list.some(v => typeof v !== "string"))) {
      throw new UsageError(`sandbox.${key} must be a list of at most ${SANDBOX_LIST_MAX} strings (fix: set sandbox.${key} in ra.json to a list of plain strings)`);
    }
  }
  const [action = "status"] = args;
  if (action === "help") return { code: 0, data: { help: SANDBOX_HELP }, text: SANDBOX_HELP };
  if (action === "status") {
    if (args.slice(1).some(a => a !== "--json")) throw new UsageError("unexpected sandbox status argument (fix: ra sandbox status [--json])");
    const data = { ...sandboxSettings({ cwd, sandbox: settings }), cwd, environment: "allowlist; private HOME and temporary directory", protected: ["credentials", "Git metadata", "agent policy", `installed ${BRAND.proseName} runtime`], credentialStores: { policy: "denied by default", masked: credentialMaskPaths({ cwd, allow: settings.allow_credential_paths }).map(m => m.path), allowCredentialPaths: settings.allow_credential_paths ?? [] } };
    return { code: 0, data, text: `${BRAND.proseName} sandbox: ${data.backend} · ${data.mode} · subprocess network ${data.network}\nWorkspace: ${boundSandboxEcho(cwd, "workspace", SANDBOX_RENDER_PATH_MAX_CHARS)}\nEnvironment: ${data.environment}\n${SANDBOX_HELP}` };
  }
  if (action !== "exec") throw new UsageError(`unknown sandbox action '${boundSandboxEcho(action, "action")}' (fix: use status or exec)\n${SANDBOX_HELP}`);
  const separator = args.indexOf("--");
  if (separator < 0 || !args[separator + 1]) throw new UsageError(`sandbox exec needs a command after -- (fix: ra sandbox exec -- <command> [args...])\n${SANDBOX_HELP}`);
  for (let i = 1; i < separator; i++) {
    if (args[i] === "--json") continue;
    if (args[i] === "--mode" && i + 1 < separator) {
      const mode = args[++i];
      if (mode !== "workspace-write" && mode !== "read-only" && mode !== "off") {
        throw new UsageError(`--mode must be workspace-write, read-only or off (got '${boundSandboxEcho(mode, "--mode value")}'; fix: ra sandbox exec --mode read-only -- <command>)`);
      }
      settings.mode = mode;
    }
    else if (args[i] === "--network" && i + 1 < separator) {
      const network = args[++i];
      if (network !== "deny" && network !== "allow") {
        throw new UsageError(`--network must be deny or allow (got '${boundSandboxEcho(network, "--network value")}'; fix: ra sandbox exec --network deny -- <command>)`);
      }
      settings.network = network;
    }
    else throw new UsageError(`unknown sandbox option: ${boundSandboxEcho(args[i], "option")} (fix: ra sandbox exec [--mode workspace-write|read-only|off] [--network deny|allow] -- <command>)`);
  }
  let capabilities;
  try {
    capabilities = resolveCapabilities({ ...(config ?? {}), sandbox: settings });
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError("sandbox config could not be read (fix: pass a plain config object, e.g. { sandbox: { mode: \"read-only\" } })");
  }
  const context = { cwd, sandbox: settings, signal: runSignal(), capabilities };
  const data = await runCommand(context, args.slice(separator + 1));
  const notes = commandTruncationNotes(data);
  return { code: data.code ?? 1, data, text: `[${boundSandboxEcho(data.sandbox, "sandbox")}]\n${data.stdout}${data.stderr ? `\nstderr:\n${data.stderr}` : ""}${notes.length ? `\n${notes.join("\n")}` : ""}` };
}
