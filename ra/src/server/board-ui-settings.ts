// Board display settings (P10.5 small slice 4): the settings-UI
// toggle for the two display opt-ins slice 3 put in ra.json
// (`ui.egyptian` / `ui.splash`). Read/write ONLY those two strict
// booleans in the user's own config file — the client never names a
// path or a key outside the pair, other config keys are preserved,
// and the candidate document is schema-validated before the atomic
// write (same law as `ra config edit`).
//
// Trust law (same as loadUiOptIns): a cwd-tier config is
// project-supplied, so its opt-ins are ignored by the display gates
// — writing there would silently do nothing, so it is refused by
// name instead. A missing config is also refused by name: creating
// ra.json is `ra setup`'s job, a display toggle must not invent a
// config the loader would then reject for missing model keys.
//
// Honesty law: env still wins over config (RA_EGYPTIAN / RA_SPLASH /
// RA_NO_SPLASH), so the read model reports config value, effective
// value, and which layer decided — the toggle never claims an
// effect an env override would cancel.

import { readJsonFileBounded } from "./bounded-json.ts";
import {
  configCandidates,
  RA_HOME,
  uiOptInsFromConfigData,
  type UiOptInConfig,
} from "../../../anubis/src/config.ts";
import { egyptianStylingEnabled, splashEnabled } from "../../../anubis/src/ui.ts";
import { writeJsonAtomic } from "../../../anubis/src/cost.ts";
import { validateConfigData } from "../config-cli.ts";
import { BRAND } from "../brand.ts";

export interface UiSettingsDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  home?: string;
  root?: string;
}

export interface UiSettingState {
  /** Value in ra.json `ui.*`; null = not set (plain default). */
  config: boolean | null;
  /** What the display gate actually does right now. */
  effective: boolean;
  /** Which layer decided `effective`. */
  source: "env" | "config" | "default";
}

export interface UiSettingsState {
  egyptian: UiSettingState;
  splash: UiSettingState;
  /** True when POST can write (user-owned config file present). */
  writable: boolean;
  /** Named reason when not writable; null when writable. */
  reason: string | null;
  /** Advanced detail: the config file the gates read. */
  file: string | null;
  plainMessage: string;
}

export type UiSettingsOutcome =
  | { ok: true; state: UiSettingsState }
  | { ok: false; status: number; error: string; message: string; plainMessage: string };

const MAX_CONFIG_BYTES = 1_000_000;

// W1-m (2026-12-23): delegate core read deps/env/body shapes
// directly — null deps, throwing deps/env/body getters and
// wrong-type root/cwd/home crashed raw, non-string env values were
// misreported as the deciding layer, and unknown-setting echoes
// were unbounded (all proven live). PROVISIONAL deny/default:
// snapshot once, unreadable fields drop, present-but-unusable dirs
// fail closed as config_unreadable (never fall through to the real
// config), body snapshot refuses by name, echoes capped. Normal
// behaviour identical.
const UNREADABLE = Symbol("unreadable");
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return UNREADABLE; }
};
const validDir = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : undefined;
const ENV_PATH_KEYS = ["RA_CONFIG", "XDG_CONFIG_HOME"] as const;
const ENV_FLAG_KEYS = ["RA_EGYPTIAN", "RA_SPLASH", "RA_NO_SPLASH"] as const;

interface SnapDeps {
  env: Record<string, string | undefined>;
  cwd?: string;
  home?: string;
  root?: string;
  /** A dir field was present but unusable: fail closed. */
  badDir: boolean;
}

function snapshotDeps(deps: unknown): SnapDeps {
  const rawEnv = snapField(deps, "env");
  const envSrc: unknown = rawEnv === undefined || rawEnv === null || rawEnv === UNREADABLE
    ? process.env
    : rawEnv;
  const env: Record<string, string | undefined> = {};
  for (const k of ENV_PATH_KEYS) {
    const v = validDir(snapField(envSrc, k));
    if (v !== undefined) env[k] = v;
  }
  for (const k of ENV_FLAG_KEYS) {
    const v = snapField(envSrc, k);
    if (typeof v === "string" && v.length <= 64) env[k] = v;
  }
  const dir = (k: string): { v?: string; bad: boolean } => {
    const raw = snapField(deps, k);
    if (raw === undefined) return { bad: false };
    const v = validDir(raw);
    return v === undefined ? { bad: true } : { v, bad: false };
  };
  const root = dir("root"), cwd = dir("cwd"), home = dir("home");
  return {
    env,
    ...(root.v ? { root: root.v } : {}),
    ...(cwd.v ? { cwd: cwd.v } : {}),
    ...(home.v ? { home: home.v } : {}),
    badDir: root.bad || cwd.bad || home.bad,
  };
}

function selectedCandidate(deps: SnapDeps) {
  return {
    env: deps.env,
    selected: configCandidates(deps.root ?? RA_HOME, deps.env, {
      cwd: deps.cwd ?? process.cwd(),
      ...(deps.home ? { home: deps.home } : {}),
    }).find((c) => c.selected)!,
  };
}

/** Parse the selected config when it is the user's own; never throws. */
function readOwnConfig(deps: SnapDeps): {
  env: Record<string, string | undefined>;
  path: string;
  source: string;
  exists: boolean;
  data: Record<string, unknown> | null;
  problem: string | null;
} {
  if (deps.badDir) {
    return { env: deps.env, path: "", source: "root", exists: false, data: null, problem: "config_unreadable" };
  }
  const { env, selected } = selectedCandidate(deps);
  const base = { env, path: selected.path, source: selected.source, exists: selected.exists };
  if (!selected.exists) return { ...base, data: null, problem: "config_missing" };
  if (selected.source === "cwd") return { ...base, data: null, problem: "config_project_tier" };
  // W1-m residual: stat cap existed but a fifo (size 0) blocked the
  // read; bounded reader refuses non-files and re-checks growth.
  const bounded = readJsonFileBounded(selected.path, MAX_CONFIG_BYTES);
  if (!bounded.ok) {
    return { ...base, data: null, problem: bounded.reason === "too_large" ? "config_too_large" : "config_unreadable" };
  }
  const parsed: unknown = bounded.value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...base, data: null, problem: "config_not_object" };
  }
  return { ...base, data: parsed as Record<string, unknown>, problem: null };
}

const REASON_PLAIN: Record<string, string> = {
  config_missing: `There is no settings file yet, so there is nowhere to save this. Run ${BRAND.proseName} setup once, then come back — nothing was changed.`,
  config_project_tier: `The only settings file here belongs to this project folder, and project files do not get to change how ${BRAND.proseName} looks for you. Nothing was changed.`,
  config_too_large: `Your settings file is too large for ${BRAND.proseName} to edit safely from here. Nothing was changed.`,
  config_not_object: `Your settings file is not in the shape ${BRAND.proseName} expects, so it was left exactly as it is. Nothing was changed.`,
  config_unreadable: `Your settings file could not be read, so it was left exactly as it is. Nothing was changed.`,
};

export function readUiSettings(deps: UiSettingsDeps = {}): UiSettingsState {
  const { env, path, exists, data, problem } = readOwnConfig(snapshotDeps(deps));
  const optIns: UiOptInConfig = data ? uiOptInsFromConfigData(data) : {};
  const envSet = (v: string | undefined) => v !== undefined && v !== "";
  const egyptian: UiSettingState = {
    config: optIns.egyptian ?? null,
    effective: egyptianStylingEnabled(env, optIns),
    source: envSet(env.RA_EGYPTIAN) ? "env" : optIns.egyptian !== undefined ? "config" : "default",
  };
  const splash: UiSettingState = {
    config: optIns.splash ?? null,
    effective: splashEnabled(env, optIns),
    source:
      envSet(env.RA_NO_SPLASH) || envSet(env.RA_SPLASH)
        ? "env"
        : optIns.splash !== undefined
          ? "config"
          : "default",
  };
  return {
    egyptian,
    splash,
    writable: problem === null,
    reason: problem,
    file: exists ? path : null,
    plainMessage: problem
      ? REASON_PLAIN[problem]!
      : "These two switches are saved in your own settings file. Plain is the default; the old Egyptian look and the startup splash only appear if you turn them on.",
  };
}

/**
 * Write `ui.egyptian` and/or `ui.splash`. Body must be an object
 * carrying only those keys, at least one present, strict booleans —
 * anything else is refused by name with the file byte-identical.
 */
export function writeUiSettings(body: unknown, deps: UiSettingsDeps = {}): UiSettingsOutcome {
  const refuse = (status: number, error: string, message: string, plainMessage: string): UiSettingsOutcome =>
    ({ ok: false, status, error, message, plainMessage });
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return refuse(400, "invalid_body", "ui-settings body must be an object { egyptian?, splash? }",
      `${BRAND.proseName} could not read that switch change, so nothing was saved.`);
  }
  let rec: Record<string, unknown>;
  let keys: string[];
  try {
    keys = Object.keys(body as Record<string, unknown>);
    rec = {};
    for (const k of keys) rec[k] = (body as Record<string, unknown>)[k];
  } catch {
    return refuse(400, "invalid_body", "ui-settings body was not readable",
      `${BRAND.proseName} could not read that switch change, so nothing was saved.`);
  }
  const unknown = keys.filter((k) => k !== "egyptian" && k !== "splash");
  if (unknown.length) {
    const shown = unknown.slice(0, 8).map((k) => k.slice(0, 40)).join(", ");
    const more = unknown.length > 8 ? `, +${unknown.length - 8} more` : "";
    return refuse(400, "unknown_setting", `unknown ui setting(s): ${shown}${more} (only egyptian, splash)`,
      `That switch does not exist here, so nothing was saved.`);
  }
  if (!keys.length) {
    return refuse(400, "empty_setting", "ui-settings body carried no setting (egyptian and/or splash)",
      `No switch was named, so nothing was saved.`);
  }
  for (const k of keys) {
    if (typeof rec[k] !== "boolean") {
      return refuse(400, "invalid_setting_value", `ui.${k} must be a boolean, got ${typeof rec[k]}`,
        `That switch only takes on or off, so nothing was saved.`);
    }
  }
  const snap = snapshotDeps(deps);
  const { path, data, problem } = readOwnConfig(snap);
  if (problem || !data) {
    const p = problem ?? "config_unreadable";
    return refuse(409, p, `cannot write ui settings: ${p} (${path})`, REASON_PLAIN[p]!);
  }
  const existingUi = data.ui;
  if (existingUi !== undefined && (typeof existingUi !== "object" || existingUi === null || Array.isArray(existingUi))) {
    return refuse(422, "ui_not_object", `ui in ${path} is not an object — fix it before editing; file untouched`,
      `The display part of your settings file is not in the shape ${BRAND.proseName} expects, so it was left exactly as it is. Nothing was changed.`);
  }
  const candidate = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  const ui = { ...((candidate.ui as Record<string, unknown> | undefined) ?? {}) };
  for (const k of keys) ui[k] = rec[k];
  candidate.ui = ui;
  const errors = validateConfigData(candidate, path).filter((i) => i.severity === "error");
  if (errors.length) {
    return refuse(422, "config_invalid", `${errors[0]!.message} (expected: ${errors[0]!.expected}) — file untouched`,
      `Saving that would leave your settings file invalid, so nothing was saved.`);
  }
  try {
    writeJsonAtomic(path, candidate);
  } catch (e) {
    return refuse(500, "config_write_failed", `could not write ${path}: ${e instanceof Error ? e.message : String(e)}`,
      `${BRAND.proseName} could not save that switch. Nothing else was changed — try again.`);
  }
  return { ok: true, state: readUiSettings(snap) };
}
