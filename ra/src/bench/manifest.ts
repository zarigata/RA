// Community-manifest readiness (P11.2, director order 2026-12-16;
// source: HF harness-hub Harness Leaderboard brief in the goal
// workspace). READINESS ONLY: nothing here submits RA to any board
// (public submission needs the director's word) and nothing here
// calls a model (live headless runs need director budget). The
// dry-run path refuses live by name, like bench/protocol.ts.
//
// What the board's community manifest shape asks for (per brief):
// install release + sha256, wire_api, key_env, effort_map, env
// placeholders (base_url/model/effort/context/output), run command,
// ATIF trajectory out, version command. This module generates and
// validates that manifest for RA, parses the headless task file,
// and exports an ATIF-shaped trajectory from a recorded RA session.
//
// Honesty rules (P7): placeholders are placeholders, never real
// keys/hosts; sha256 is computed over a named artifact's real bytes
// or explicitly null+unpinned (no release artifact is published
// yet) — a hash is never fabricated; version comes from the caller
// (CLI passes RA_VERSION, the single source in anubis/version.ts);
// unknown metrics are null, never zero; session export redacts
// secrets/endpoints and never leaks the session cwd or raw id
// (RA session ids default to the cwd path).

import { createHash } from "node:crypto";
import { redact } from "../../../anubis/src/redact.ts";
import { scrubConfigString } from "../harness/resolved-config.ts";
import { sanitizeToolCalls, type Session } from "../server/session.ts";

export const MANIFEST_SCHEMA = 1;
export const ATIF_SCHEMA_VERSION = "ATIF-v1.0-ra-subset";

export const MAX_TASK_FILE_BYTES = 256 * 1024;
export const MAX_TASK_INSTRUCTION_CHARS = 64 * 1024;
export const MAX_ATIF_STEPS = 10_000;
export const MAX_ATIF_MESSAGE_CHARS = 64 * 1024;

/** Env placeholders the board substitutes before launch. The values
 * are template tokens, never real endpoints/models/limits. */
export const ENV_PLACEHOLDERS = {
  RA_BASE_URL: "{{base_url}}",
  RA_MODEL: "{{model}}",
  RA_EFFORT: "{{effort}}",
  RA_CONTEXT_TOKENS: "{{context}}",
  RA_OUTPUT_TOKENS: "{{output}}",
} as const;

/** Name of the env var the board injects the API key through.
 * A NAME, never a value. */
export const KEY_ENV = "RA_API_KEY";

/** Board effort levels -> RA effort levels (session effort enum). */
export const EFFORT_MAP = { low: "low", medium: "standard", high: "high" } as const;

export interface CommunityManifest {
  schema: typeof MANIFEST_SCHEMA;
  name: string;
  /** RA version string from anubis/version.ts (stardate). */
  version: string;
  /** Wire protocol RA speaks to the board's metering proxy.
   * PROVISIONAL: RA also speaks Anthropic-style APIs; the board
   * field vocabulary is unverified offline — confirm at submission. */
  wire_api: string;
  install: {
    kind: "release-artifact" | "source-checkout";
    /** Named artifact the sha256 covers; null when none exists. */
    artifact: string | null;
    /** sha256 of the artifact's real bytes; null = unpinned. */
    sha256: string | null;
    pinned: boolean;
    note: string;
  };
  key_env: string;
  env: Record<string, string>;
  effort_map: Record<string, string>;
  /** Headless run command template. {{task_file}} in,
   * {{trajectory_file}} (ATIF JSON) out. */
  run_command: string;
  version_command: string;
  trajectory: { format: "atif"; schema_version: string; path: string };
  headless: {
    task_file_format: string;
    max_task_file_bytes: number;
    /** Live execution is not shipped in this readiness slice. */
    live: false;
    live_refusal: string;
  };
  readiness: {
    submission: "gated-director-word";
    live_run: "gated-director-budget";
    provisional: string[];
  };
}

export class ManifestError extends Error {}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface BuildManifestOptions {
  version: string;
  /** Real release artifact bytes to pin. Omit when no artifact
   * exists — the manifest then says unpinned, never invents. */
  artifact?: { name: string; bytes: Uint8Array };
}

export function buildCommunityManifest(opts: BuildManifestOptions): CommunityManifest {
  const version = typeof opts.version === "string" ? opts.version.trim() : "";
  if (!version) throw new ManifestError("manifest: version is required (from RA_VERSION, never invented)");
  if (/[\s]/.test(version) || redact(version).count > 0) {
    throw new ManifestError("manifest: version must be a bare version string");
  }
  let install: CommunityManifest["install"];
  if (opts.artifact) {
    const name = opts.artifact.name.trim();
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) {
      throw new ManifestError("manifest: artifact name must be a bare file name");
    }
    if (!(opts.artifact.bytes instanceof Uint8Array) || opts.artifact.bytes.length === 0) {
      throw new ManifestError("manifest: artifact bytes are empty — refusing to pin an empty artifact");
    }
    install = {
      kind: "release-artifact",
      artifact: name,
      sha256: sha256Hex(opts.artifact.bytes),
      pinned: true,
      note: "sha256 computed over the named artifact's bytes at manifest generation",
    };
  } else {
    install = {
      kind: "source-checkout",
      artifact: null,
      sha256: null,
      pinned: false,
      note: "UNPINNED PROVISIONAL: no published RA release artifact exists yet; pin sha256 over the real artifact before any submission",
    };
  }
  return {
    schema: MANIFEST_SCHEMA,
    name: "ra",
    version,
    wire_api: "openai-compatible",
    install,
    key_env: KEY_ENV,
    env: { ...ENV_PLACEHOLDERS },
    effort_map: { ...EFFORT_MAP },
    run_command: "ra bench manifest dry-run --task-file {{task_file}} --trajectory-file {{trajectory_file}} --json",
    version_command: "ra version",
    trajectory: { format: "atif", schema_version: ATIF_SCHEMA_VERSION, path: "{{trajectory_file}}" },
    headless: {
      task_file_format: "JSON {task_id?, instruction, timeout_ms?} or plain-text instruction (docs/HEADLESS_CONTRACT.md)",
      max_task_file_bytes: MAX_TASK_FILE_BYTES,
      live: false,
      live_refusal: "live headless runs are not authorized here (director budget + live runner queued, ROADMAP P11.2); dry-run only",
    },
    readiness: {
      submission: "gated-director-word",
      live_run: "gated-director-budget",
      provisional: [
        "wire_api vocabulary unverified against the board schema offline",
        "ATIF export is RA's documented subset (docs/HEADLESS_CONTRACT.md), not yet validated against the board's atif-scan",
        ...(install.pinned ? [] : ["install artifact unpinned — no published release artifact"]),
      ],
    },
  };
}

const ENV_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Validate a manifest object. Returns named errors ([] = valid).
 * Hostile manifests (real keys, real hosts, fake hashes) are named,
 * never silently repaired. */
export function validateCommunityManifest(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["manifest: not an object"];
  const m = raw as Record<string, unknown>;
  if (m.schema !== MANIFEST_SCHEMA) errors.push(`manifest.schema: expected ${MANIFEST_SCHEMA}`);
  if (typeof m.name !== "string" || !m.name.trim()) errors.push("manifest.name: missing");
  if (typeof m.version !== "string" || !m.version.trim()) errors.push("manifest.version: missing");
  if (typeof m.wire_api !== "string" || !m.wire_api.trim()) errors.push("manifest.wire_api: missing");
  if (typeof m.key_env !== "string" || !ENV_NAME_RE.test(m.key_env)) {
    errors.push("manifest.key_env: must be an env var NAME (e.g. RA_API_KEY), never a key value");
  } else if (redact(m.key_env).count > 0) {
    errors.push("manifest.key_env: looks like a secret value, not a name");
  }
  const env = m.env && typeof m.env === "object" && !Array.isArray(m.env) ? (m.env as Record<string, unknown>) : null;
  if (!env) errors.push("manifest.env: missing placeholder map");
  else {
    for (const [k, v] of Object.entries(ENV_PLACEHOLDERS)) {
      if (env[k] !== v) errors.push(`manifest.env.${k}: must be the placeholder ${v}, got ${JSON.stringify(env[k] ?? null)}`);
    }
    for (const [k, v] of Object.entries(env)) {
      if (typeof v !== "string") { errors.push(`manifest.env.${k}: not a string`); continue; }
      if (redact(v).count > 0) errors.push(`manifest.env.${k}: contains a secret-shaped value`);
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) errors.push(`manifest.env.${k}: contains a real URL — placeholders only`);
    }
  }
  const effort = m.effort_map && typeof m.effort_map === "object" && !Array.isArray(m.effort_map)
    ? (m.effort_map as Record<string, unknown>) : null;
  if (!effort || Object.keys(effort).length === 0) errors.push("manifest.effort_map: missing or empty");
  else for (const [k, v] of Object.entries(effort)) {
    if (typeof v !== "string" || !["low", "standard", "high"].includes(v)) {
      errors.push(`manifest.effort_map.${k}: must map to an RA effort (low|standard|high)`);
    }
  }
  const install = m.install && typeof m.install === "object" && !Array.isArray(m.install)
    ? (m.install as Record<string, unknown>) : null;
  if (!install) errors.push("manifest.install: missing");
  else {
    const { artifact, sha256, pinned } = install;
    if (pinned === true) {
      if (typeof artifact !== "string" || !artifact) errors.push("manifest.install.artifact: pinned manifest must name its artifact");
      if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) errors.push("manifest.install.sha256: pinned manifest needs a 64-hex sha256");
    } else if (pinned === false) {
      if (sha256 !== null) errors.push("manifest.install.sha256: unpinned manifest must carry null, not a hash");
      if (typeof install.note !== "string" || !/unpinned/i.test(install.note)) {
        errors.push("manifest.install.note: unpinned manifest must say so in its note");
      }
    } else errors.push("manifest.install.pinned: must be true or false");
  }
  if (typeof m.run_command !== "string" || !m.run_command.includes("{{task_file}}") || !m.run_command.includes("{{trajectory_file}}")) {
    errors.push("manifest.run_command: must contain {{task_file}} and {{trajectory_file}} placeholders");
  } else if (redact(m.run_command).count > 0) errors.push("manifest.run_command: contains a secret-shaped value");
  if (typeof m.version_command !== "string" || !m.version_command.trim()) errors.push("manifest.version_command: missing");
  const traj = m.trajectory && typeof m.trajectory === "object" && !Array.isArray(m.trajectory)
    ? (m.trajectory as Record<string, unknown>) : null;
  if (!traj || traj.format !== "atif") errors.push("manifest.trajectory.format: must be \"atif\"");
  return errors;
}

// ------------------------------------------------------------ task file

export interface HeadlessTask {
  taskId: string | null;
  instruction: string;
  timeoutMs: number | null;
  format: "json" | "text";
}

/** Parse a headless task file. Empty/huge/malformed refuse by name;
 * instruction is scrubbed of secret shapes before it can be echoed. */
export function parseHeadlessTaskFile(text: string): HeadlessTask {
  if (typeof text !== "string") throw new ManifestError("task file: not text");
  if (new TextEncoder().encode(text).length > MAX_TASK_FILE_BYTES) {
    throw new ManifestError(`task file: exceeds ${MAX_TASK_FILE_BYTES} bytes — refused, not truncated`);
  }
  const trimmed = text.trim();
  if (!trimmed) throw new ManifestError("task file: empty — an instruction is required");
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch {
      throw new ManifestError("task file: malformed JSON (starts with { but does not parse)");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ManifestError("task file: JSON task must be an object");
    }
    const t = parsed as Record<string, unknown>;
    if (typeof t.instruction !== "string" || !t.instruction.trim()) {
      throw new ManifestError("task file: JSON task missing non-empty \"instruction\"");
    }
    if (t.instruction.length > MAX_TASK_INSTRUCTION_CHARS) {
      throw new ManifestError(`task file: instruction exceeds ${MAX_TASK_INSTRUCTION_CHARS} chars`);
    }
    let timeoutMs: number | null = null;
    if (t.timeout_ms !== undefined) {
      if (typeof t.timeout_ms !== "number" || !Number.isFinite(t.timeout_ms) || t.timeout_ms <= 0) {
        throw new ManifestError("task file: timeout_ms must be a positive finite number");
      }
      timeoutMs = t.timeout_ms;
    }
    const taskId = typeof t.task_id === "string" && t.task_id.trim() ? scrubConfigString(t.task_id.trim()) : null;
    return { taskId, instruction: scrubTrajectoryText(t.instruction.trim()), timeoutMs, format: "json" };
  }
  if (trimmed.length > MAX_TASK_INSTRUCTION_CHARS) {
    throw new ManifestError(`task file: instruction exceeds ${MAX_TASK_INSTRUCTION_CHARS} chars`);
  }
  return { taskId: null, instruction: scrubTrajectoryText(trimmed), timeoutMs: null, format: "text" };
}

// ------------------------------------------------------------ ATIF export

/** Scrub trajectory text: secret shapes, URLs/endpoints, credential
 * assignments, bearer tokens. No length cap here (caller caps). */
export function scrubTrajectoryText(input: string): string {
  let s = String(input ?? "");
  s = s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[endpoint redacted]");
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[endpoint redacted]");
  s = s.replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d{2,5}\b/gi, "[endpoint redacted]");
  s = s.replace(/\b(api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret|credential)s?\b\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
  s = s.replace(/\bbearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "bearer [redacted]");
  s = redact(s).text.replace(/__VIBEGUARD_\d+__/g, "[redacted]");
  return s;
}

export interface AtifToolCall {
  tool: string;
  status: "done" | "error";
  /** Mutated files, scrubbed like message text. */
  files?: string[];
}

export interface AtifStep {
  step_id: number;
  timestamp: string | null;
  source: "system" | "user" | "agent";
  message: string;
  /** Tool calls recorded on this turn (P11.2 residual); null when
   * none were recorded — never invented for old/chat-only sessions. */
  tool_calls: AtifToolCall[] | null;
  /** Joined recorded tool observations, scrubbed; null when none. */
  observation: string | null;
  metrics: null;
}

export interface AtifTrajectory {
  schema_version: string;
  /** sha256 prefix of the RA session id — the raw id defaults to
   * the cwd path and must never leak. */
  session_id: string;
  agent: { name: string; version: string; model_name: string | null };
  steps: AtifStep[];
  final_metrics: {
    total_steps: number;
    /** Unknown from a recorded session — null, never zero. Cost/time
     * are measured outside the harness (P11.1 accounting rule). */
    total_input_tokens: null;
    total_output_tokens: null;
    total_cost_usd: null;
  };
  notes: string[];
}

const SOURCE_MAP = { system: "system", user: "user", assistant: "agent" } as const;

export function sessionToAtif(session: Session, opts: { version: string }): AtifTrajectory {
  if (!session || typeof session !== "object" || !Array.isArray(session.messages)) {
    throw new ManifestError("atif export: session has no messages array");
  }
  if (session.messages.length > MAX_ATIF_STEPS) {
    throw new ManifestError(`atif export: session exceeds ${MAX_ATIF_STEPS} messages — refused, not truncated`);
  }
  const version = typeof opts.version === "string" ? opts.version.trim() : "";
  if (!version) throw new ManifestError("atif export: version is required (from RA_VERSION)");
  const steps: AtifStep[] = session.messages.map((m, i) => {
    const raw = typeof m?.content === "string" ? m.content : "";
    const scrubbed = scrubTrajectoryText(raw);
    const message = scrubbed.length > MAX_ATIF_MESSAGE_CHARS
      ? `${scrubbed.slice(0, MAX_ATIF_MESSAGE_CHARS)}…[truncated at ${MAX_ATIF_MESSAGE_CHARS} chars]`
      : scrubbed;
    const recorded = sanitizeToolCalls(m?.toolCalls);
    const observations = recorded
      .map((t) => t.observation)
      .filter((o): o is string => !!o)
      .map((o) => scrubTrajectoryText(o));
    return {
      step_id: i + 1,
      timestamp: typeof m?.ts === "number" && Number.isFinite(m.ts) && m.ts > 0 ? new Date(m.ts).toISOString() : null,
      source: SOURCE_MAP[m?.role as keyof typeof SOURCE_MAP] ?? "agent",
      message,
      tool_calls: recorded.length
        ? recorded.map((t) => ({
            tool: t.tool,
            status: t.status,
            ...(t.files?.length ? { files: t.files.map((f) => scrubTrajectoryText(f)) } : {}),
          }))
        : null,
      observation: observations.length ? observations.join("\n") : null,
      metrics: null,
    };
  });
  return {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: `ra-${sha256Hex(new TextEncoder().encode(String(session.id ?? ""))).slice(0, 16)}`,
    agent: {
      name: "ra",
      version,
      model_name: typeof session.modelOverride === "string" && session.modelOverride
        ? scrubConfigString(session.modelOverride) : null,
    },
    steps,
    final_metrics: {
      total_steps: steps.length,
      total_input_tokens: null,
      total_output_tokens: null,
      total_cost_usd: null,
    },
    notes: [
      "exported from a recorded RA session; secrets/endpoints redacted, cwd and raw session id withheld",
      "tool_calls/observation carry recorded turn tool calls where present, null where none were recorded — nothing invented; metrics null",
      "token/cost totals null: measured outside the harness, never self-reported as zero",
    ],
  };
}

export function validateAtif(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["atif: not an object"];
  const a = raw as Record<string, unknown>;
  if (typeof a.schema_version !== "string" || !a.schema_version) errors.push("atif.schema_version: missing");
  if (typeof a.session_id !== "string" || !a.session_id) errors.push("atif.session_id: missing");
  else if (a.session_id.includes("/") || a.session_id.includes("\\")) errors.push("atif.session_id: must not be a path");
  const agent = a.agent && typeof a.agent === "object" ? (a.agent as Record<string, unknown>) : null;
  if (!agent || typeof agent.name !== "string" || typeof agent.version !== "string") {
    errors.push("atif.agent: needs name + version");
  }
  if (!Array.isArray(a.steps)) errors.push("atif.steps: must be an array");
  else {
    a.steps.forEach((s, i) => {
      if (!s || typeof s !== "object") { errors.push(`atif.steps[${i}]: not an object`); return; }
      const st = s as Record<string, unknown>;
      if (st.step_id !== i + 1) errors.push(`atif.steps[${i}].step_id: expected ${i + 1}`);
      if (!["system", "user", "agent"].includes(String(st.source))) errors.push(`atif.steps[${i}].source: invalid`);
      if (typeof st.message !== "string") errors.push(`atif.steps[${i}].message: must be a string`);
      else if (redact(st.message).count > 0) errors.push(`atif.steps[${i}].message: contains a secret-shaped value — redact before export`);
      if (st.tool_calls !== null && st.tool_calls !== undefined) {
        if (!Array.isArray(st.tool_calls)) errors.push(`atif.steps[${i}].tool_calls: must be an array or null`);
        else st.tool_calls.forEach((t, j) => {
          const tc = t && typeof t === "object" ? (t as Record<string, unknown>) : null;
          if (!tc || typeof tc.tool !== "string" || !tc.tool) errors.push(`atif.steps[${i}].tool_calls[${j}].tool: missing`);
          if (!tc || (tc.status !== "done" && tc.status !== "error")) errors.push(`atif.steps[${i}].tool_calls[${j}].status: invalid`);
          if (tc && tc.files !== undefined && (!Array.isArray(tc.files) || tc.files.some((f) => typeof f !== "string" || redact(f).count > 0))) {
            errors.push(`atif.steps[${i}].tool_calls[${j}].files: must be redacted strings`);
          }
        });
      }
      if (st.observation !== null && st.observation !== undefined) {
        if (typeof st.observation !== "string") errors.push(`atif.steps[${i}].observation: must be a string or null`);
        else if (redact(st.observation).count > 0) errors.push(`atif.steps[${i}].observation: contains a secret-shaped value — redact before export`);
      }
    });
  }
  const fm = a.final_metrics && typeof a.final_metrics === "object" ? (a.final_metrics as Record<string, unknown>) : null;
  if (!fm || typeof fm.total_steps !== "number") errors.push("atif.final_metrics.total_steps: missing");
  else if (Array.isArray(a.steps) && fm.total_steps !== a.steps.length) {
    errors.push("atif.final_metrics.total_steps: does not match steps length");
  }
  return errors;
}

// ------------------------------------------------------------ dry-run

export interface HeadlessDryRun {
  lane: "dry-run";
  live: false;
  task: HeadlessTask;
  manifest: CommunityManifest;
  manifestErrors: string[];
  /** The command a live runner WOULD execute, placeholders intact. */
  wouldRun: string;
  refusal: string;
}

/** Dry-run the headless contract: parse the task, build+validate the
 * manifest, show the would-run command. Never calls a model. */
export function dryRunHeadless(taskText: string, opts: BuildManifestOptions): HeadlessDryRun {
  const task = parseHeadlessTaskFile(taskText);
  const manifest = buildCommunityManifest(opts);
  return {
    lane: "dry-run",
    live: false,
    task,
    manifest,
    manifestErrors: validateCommunityManifest(manifest),
    wouldRun: manifest.run_command,
    refusal: manifest.headless.live_refusal,
  };
}

/* W1-m render bounds: hostile report objects (huge ids/prose,
 * uncapped rows/lists) rendered multi-MB-to-GB (see
 * docs/assets/w1m-bench-render-bounds.txt). Identifier 512 / prose
 * 2,048 / rows 1,000 / list 100 mirror prior W1-m render slices;
 * truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render
 * instead of throwing. */
export const MANIFEST_RENDER_ID_MAX_CHARS = 512;
export const MANIFEST_RENDER_PROSE_MAX_CHARS = 2_048;
export const MANIFEST_RENDER_ROWS_MAX = 1_000;
export const MANIFEST_RENDER_LIST_MAX = 100;
const MANIFEST_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundManifestRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || MANIFEST_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function manifestRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }
function manifestRenderNum(v: unknown): number { return typeof v === "number" ? v : Number.NaN; }
function boundManifestList(items: unknown, label: string, sep = ", "): string {
  const arr = manifestRenderArr(items);
  const shown = arr.slice(0, MANIFEST_RENDER_LIST_MAX).map((x) => boundManifestRender(x, label, MANIFEST_RENDER_ID_MAX_CHARS)).join(sep);
  return arr.length > MANIFEST_RENDER_LIST_MAX
    ? `${shown}${sep}+${arr.length - MANIFEST_RENDER_LIST_MAX} more ${label}(s) omitted in render (${MANIFEST_RENDER_LIST_MAX}-item cap)`
    : shown;
}

export function formatManifestSummary(m: CommunityManifest): string {
  const x: any = m ?? {};
  const id = (t: unknown, l: string) => boundManifestRender(t, l, MANIFEST_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundManifestRender(t, l, MANIFEST_RENDER_PROSE_MAX_CHARS);
  const envEntries = x.env && typeof x.env === "object" ? Object.entries(x.env) : [];
  const envShown = envEntries.slice(0, MANIFEST_RENDER_LIST_MAX)
    .map(([k, v]) => `${id(k, "env placeholder name")}=${id(v, "env placeholder value")}`).join(" ");
  const envLine = envEntries.length > MANIFEST_RENDER_LIST_MAX
    ? `${envShown} +${envEntries.length - MANIFEST_RENDER_LIST_MAX} more env placeholder(s) omitted in render (${MANIFEST_RENDER_LIST_MAX}-item cap)`
    : envShown;
  return [
    `community manifest: ${id(x.name, "manifest name")} ${id(x.version, "manifest version")} · wire_api ${id(x.wire_api, "wire_api")} · key_env ${id(x.key_env, "key_env")}`,
    `install: ${id(x.install?.kind, "install kind")} · artifact ${x.install?.artifact == null ? "none" : id(x.install.artifact, "install artifact")} · sha256 ${x.install?.sha256 == null ? "null (UNPINNED PROVISIONAL)" : id(x.install.sha256, "install sha256")}`,
    `env placeholders: ${envLine}`,
    `run: ${prose(x.run_command, "run command")}`,
    `version: ${prose(x.version_command, "version command")} · trajectory: ${id(x.trajectory?.format, "trajectory format")} (${id(x.trajectory?.schema_version, "trajectory schema version")}) -> ${prose(x.trajectory?.path, "trajectory path")}`,
    `readiness: submission ${id(x.readiness?.submission, "submission readiness")} · live run ${id(x.readiness?.live_run, "live-run readiness")} — readiness only, nothing submitted, no model called`,
  ].join("\n");
}
