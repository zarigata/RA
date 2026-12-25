// Shared-surface service identity (ROADMAP 506, 2026-12-08 meta-watch).
//
// Runs launched from shared surfaces (Board remote, chat bridges)
// execute under a service identity — never as whichever human
// happened to press Run. Every steering input is attributed to its
// human in the run record, and personal-secret env is not loaded
// into shared-surface runs: secret-named variables are dropped by
// name before the run starts (values never appear in any record),
// unless the operator explicitly lists a name as a service
// credential for that surface.
//
// Local runs are untouched: no stamp, env byte-identical, legacy
// steering labels unchanged. Attribution is append-only — entries
// and stamps are frozen, `attributeSteering` returns a new stamp,
// and reserved names (service/system/…) can never be claimed by a
// steerer, so a human cannot impersonate the service identity and
// a later input cannot overwrite an earlier attribution.

export type SharedSurface = "board-remote" | "chat-bridge";

export const SHARED_SURFACES: readonly SharedSurface[] = ["board-remote", "chat-bridge"];

/** Guarded own/inherited field read: a throwing getter/proxy
 * reads as absent-by-shape, never as a raw throw (W1-m). */
function readField(obj: unknown, key: string): { ok: boolean; value?: unknown } {
  try {
    return { ok: true, value: (obj as Record<string, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Refuse an unknown surface by name — never coerce to a known one.
 * The refusal echoes a bounded slice of a string only; junk shapes
 * are named by type, never stringified (a hostile toString must
 * not run, and a huge string must not be serialised whole). */
export function resolveSharedSurface(value: unknown): SharedSurface {
  if (value === "board-remote" || value === "chat-bridge") return value;
  const shown = typeof value === "string" ? JSON.stringify(value.slice(0, 80)) : value === null ? "null" : typeof value;
  throw new Error(
    `shared-surface: unknown surface ${shown} — expected one of ${SHARED_SURFACES.join(", ")}`,
  );
}

export interface ServiceIdentity {
  kind: "service";
  /** Stable service id stamped on the run record, e.g. "svc:board-remote". */
  id: string;
  surface: SharedSurface;
}

export function serviceIdentityFor(surface: SharedSurface): ServiceIdentity {
  // Resolve first: a junk surface must never mint a service id.
  const resolved = resolveSharedSurface(surface);
  return Object.freeze({ kind: "service" as const, id: `svc:${resolved}`, surface: resolved });
}

export const STEERER_MAX_CHARS = 64;
export const STEERING_ATTRIBUTION_CAP = 256;

/** Names a human steerer may never claim (service/system impersonation). */
const RESERVED_STEERER_RE = /^(?:service|system|svc(?::.*)?|ra-service|feverbug-service|assistant|model|daemon)$/i;

/**
 * Normalise a human steerer/launcher name for attribution.
 * Control characters and label brackets are stripped (a name can
 * never break out of the `[steering from …]` label), whitespace is
 * collapsed, and the result is capped. Empty and reserved names
 * are refused by name. With `requireHuman`, the legacy generic
 * "user" is also refused — shared-surface attribution must name
 * the actual human.
 */
/** Bounded scan for a steerer name: the cleaned result caps at
 * STEERER_MAX_CHARS, so cleaning a hostile megabyte whole is waste. */
export const STEERER_SCAN_CHARS = 8_192;

export function normalizeSteerer(raw: unknown, opts: { requireHuman?: boolean } = {}): string {
  if (typeof raw !== "string") {
    throw new Error(`shared-surface: steerer name must be a string, got ${raw === null ? "null" : typeof raw}`);
  }
  if (!isRecord(opts)) {
    throw new Error("shared-surface: steerer options must be an object");
  }
  const requireHuman = readField(opts, "requireHuman");
  if (!requireHuman.ok) {
    throw new Error("shared-surface: steerer options are unreadable");
  }
  const cleaned = raw
    .slice(0, STEERER_SCAN_CHARS)
    // Controls, label brackets, and bidi/zero-width format chars:
    // a name must not visually spoof a reserved identity either
    // ("serv\u200Bice", bidi-reversed labels).
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
    .replace(/[\u0000-\u001f\u007f[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, STEERER_MAX_CHARS)
    .trim();
  if (!cleaned) throw new Error("shared-surface: steerer name is empty after cleaning — attribution requires a named human");
  if (RESERVED_STEERER_RE.test(cleaned)) {
    throw new Error(`shared-surface: steerer name "${cleaned}" is reserved for the service identity and cannot be claimed by a human`);
  }
  if (requireHuman.value && cleaned.toLowerCase() === "user") {
    throw new Error('shared-surface: steerer name "user" is the legacy local label — shared-surface attribution requires the actual human name');
  }
  return cleaned;
}

/**
 * Personal-secret env name family: same key-name family as the hook
 * env scrub (hooks/runner.ts HOOK_ENV_SECRET_RE) and config secret
 * masking, so a name treated as secret anywhere is secret here.
 */
export const PERSONAL_SECRET_ENV_RE = /(api[-_]?key|token|secret|password|passwd|credential|authorization|auth|key)/i;

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ScrubbedEnv {
  env: Record<string, string>;
  /** Names dropped, sorted. Names only — values never recorded. */
  removedNames: string[];
}

/**
 * Drop personal-secret env for a shared-surface run. Secret-named
 * variables are removed unless explicitly listed in
 * `serviceEnvNames` (operator-declared service credentials for the
 * surface). The input object is never mutated.
 */
/** Hostile-entry caps (W1-m): a real process env is far below
 * these; beyond them the input is refused by name, never walked
 * or copied whole. */
export const ENV_ENTRY_CAP = 4_096;
export const SERVICE_ENV_NAME_CAP = 256;

export function scrubPersonalSecretEnv(
  env: Record<string, string | undefined>,
  serviceEnvNames: readonly string[] = [],
): ScrubbedEnv {
  if (!isRecord(env)) {
    throw new Error(`shared-surface: env must be an object, got ${env === null ? "null" : Array.isArray(env) ? "array" : typeof env}`);
  }
  if (!Array.isArray(serviceEnvNames)) {
    throw new Error("shared-surface: service env names must be an array of env var names");
  }
  if (serviceEnvNames.length > SERVICE_ENV_NAME_CAP) {
    throw new Error(`shared-surface: service env names exceed the ${SERVICE_ENV_NAME_CAP}-name cap`);
  }
  const service = new Set<string>();
  for (const name of serviceEnvNames) {
    if (typeof name !== "string" || !ENV_NAME_RE.test(name)) {
      const shown = typeof name === "string" ? JSON.stringify(name.slice(0, 80)) : name === null ? "null" : typeof name;
      throw new Error(`shared-surface: service env name ${shown} is not a valid env var name`);
    }
    service.add(name);
  }
  let keys: string[];
  try {
    keys = Object.keys(env);
  } catch {
    throw new Error("shared-surface: env is unreadable");
  }
  if (keys.length > ENV_ENTRY_CAP) {
    throw new Error(`shared-surface: env exceeds the ${ENV_ENTRY_CAP}-entry cap`);
  }
  const out: Record<string, string> = {};
  const removedNames: string[] = [];
  for (const name of keys) {
    const read = readField(env, name);
    // Throwing getter / non-string junk: dropped by shape, never
    // copied into the run env and never a raw throw.
    if (!read.ok || typeof read.value !== "string") continue;
    if (PERSONAL_SECRET_ENV_RE.test(name) && !service.has(name)) {
      removedNames.push(name);
      continue;
    }
    // defineProperty so a "__proto__" entry is stored as data,
    // not swallowed by the prototype setter.
    Object.defineProperty(out, name, { value: read.value, enumerable: true, writable: true, configurable: true });
  }
  removedNames.sort();
  return { env: out, removedNames };
}

export interface SteeringAttribution {
  steerer: string;
  ts: number;
}

/** The stamp carried on a shared-surface run record. Frozen. */
export interface SharedRunStamp {
  identity: ServiceIdentity;
  /** Human who launched the run, when the surface names one. */
  launchedBy?: string;
  /** Personal-secret env names dropped before the run (names only). */
  personalSecretEnvRemoved: readonly string[];
  /** Append-only steering attribution, oldest first. */
  steering: readonly SteeringAttribution[];
  /** Steering inputs beyond the attribution cap (counted, never silent). */
  steeringOverflow: number;
}

export interface SharedSurfaceRunOptions {
  surface: SharedSurface;
  launchedBy?: string;
  /** Operator-declared service credential env names kept for the run. */
  serviceEnvNames?: readonly string[];
}

/**
 * Begin a shared-surface run: stamp the service identity and scrub
 * personal-secret env. Returns the stamp plus the env the run may
 * actually load.
 */
export function beginSharedSurfaceRun(
  opts: SharedSurfaceRunOptions,
  env: Record<string, string | undefined>,
): { stamp: SharedRunStamp; env: Record<string, string> } {
  if (!isRecord(opts)) {
    throw new Error("shared-surface: run options must be an object");
  }
  const surfaceField = readField(opts, "surface");
  const launchedByField = readField(opts, "launchedBy");
  const serviceEnvField = readField(opts, "serviceEnvNames");
  if (!surfaceField.ok || !launchedByField.ok || !serviceEnvField.ok) {
    throw new Error("shared-surface: run options are unreadable");
  }
  const surface = resolveSharedSurface(surfaceField.value);
  const scrubbed = scrubPersonalSecretEnv(
    env,
    (serviceEnvField.value ?? []) as readonly string[],
  );
  const stamp: SharedRunStamp = Object.freeze({
    identity: serviceIdentityFor(surface),
    ...(launchedByField.value !== undefined
      ? { launchedBy: normalizeSteerer(launchedByField.value, { requireHuman: true }) }
      : {}),
    personalSecretEnvRemoved: Object.freeze([...scrubbed.removedNames]),
    steering: Object.freeze([]),
    steeringOverflow: 0,
  });
  return { stamp, env: scrubbed.env };
}

/**
 * Attribute one steering input to its human. Returns a NEW frozen
 * stamp; the input stamp and its entries are never mutated, so an
 * earlier attribution cannot be overwritten or re-attributed.
 * Beyond the cap, inputs are counted in `steeringOverflow`.
 */
/** Latest steering timestamp accepted (9999-12-31): finite alone
 * admits 1e308, which no clock produced. */
export const STEERING_TS_MAX = 253_402_300_799_999;

export function attributeSteering(stamp: SharedRunStamp, steerer: unknown, ts: number = Date.now()): SharedRunStamp {
  const name = normalizeSteerer(steerer, { requireHuman: true });
  if (!Number.isFinite(ts) || ts < 0 || ts > STEERING_TS_MAX) {
    throw new Error(`shared-surface: steering timestamp must be a finite non-negative number, got ${String(ts)}`);
  }
  if (!isRecord(stamp)) {
    throw new Error("shared-surface: steering stamp must be an object");
  }
  const steeringField = readField(stamp, "steering");
  const overflowField = readField(stamp, "steeringOverflow");
  const identityField = readField(stamp, "identity");
  if (!steeringField.ok || !overflowField.ok || !identityField.ok) {
    throw new Error("shared-surface: steering stamp is unreadable");
  }
  if (!Array.isArray(steeringField.value)) {
    throw new Error("shared-surface: steering stamp attribution must be an array");
  }
  const overflow = overflowField.value;
  if (typeof overflow !== "number" || !Number.isSafeInteger(overflow) || overflow < 0) {
    throw new Error("shared-surface: steering stamp overflow must be a non-negative integer");
  }
  // The stamp must carry a real service identity: attribution
  // never launders a forged/junk identity into a frozen stamp.
  const identity = identityField.value;
  const identitySurface = isRecord(identity) ? readField(identity, "surface") : { ok: false as const };
  const identityId = isRecord(identity) ? readField(identity, "id") : { ok: false as const };
  const surface = resolveSharedSurface(identitySurface.ok ? identitySurface.value : undefined);
  if (!identityId.ok || identityId.value !== `svc:${surface}`) {
    throw new Error("shared-surface: steering stamp identity is not a service identity");
  }
  const steering = steeringField.value as readonly SteeringAttribution[];
  if (steering.length >= STEERING_ATTRIBUTION_CAP) {
    return Object.freeze({ ...stamp, steeringOverflow: overflow + 1 });
  }
  const entry: SteeringAttribution = Object.freeze({ steerer: name, ts });
  return Object.freeze({
    ...stamp,
    steering: Object.freeze([...steering, entry]),
  });
}
