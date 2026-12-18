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

/** Refuse an unknown surface by name — never coerce to a known one. */
export function resolveSharedSurface(value: unknown): SharedSurface {
  if (value === "board-remote" || value === "chat-bridge") return value;
  throw new Error(
    `shared-surface: unknown surface ${JSON.stringify(String(value)).slice(0, 80)} — expected one of ${SHARED_SURFACES.join(", ")}`,
  );
}

export interface ServiceIdentity {
  kind: "service";
  /** Stable service id stamped on the run record, e.g. "svc:board-remote". */
  id: string;
  surface: SharedSurface;
}

export function serviceIdentityFor(surface: SharedSurface): ServiceIdentity {
  return Object.freeze({ kind: "service" as const, id: `svc:${surface}`, surface });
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
export function normalizeSteerer(raw: unknown, opts: { requireHuman?: boolean } = {}): string {
  if (typeof raw !== "string") {
    throw new Error(`shared-surface: steerer name must be a string, got ${raw === null ? "null" : typeof raw}`);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, STEERER_MAX_CHARS)
    .trim();
  if (!cleaned) throw new Error("shared-surface: steerer name is empty after cleaning — attribution requires a named human");
  if (RESERVED_STEERER_RE.test(cleaned)) {
    throw new Error(`shared-surface: steerer name "${cleaned}" is reserved for the service identity and cannot be claimed by a human`);
  }
  if (opts.requireHuman && cleaned.toLowerCase() === "user") {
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
export function scrubPersonalSecretEnv(
  env: Record<string, string | undefined>,
  serviceEnvNames: readonly string[] = [],
): ScrubbedEnv {
  const service = new Set<string>();
  for (const name of serviceEnvNames) {
    if (!ENV_NAME_RE.test(name)) {
      throw new Error(`shared-surface: service env name ${JSON.stringify(String(name)).slice(0, 80)} is not a valid env var name`);
    }
    service.add(name);
  }
  const out: Record<string, string> = {};
  const removedNames: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (PERSONAL_SECRET_ENV_RE.test(name) && !service.has(name)) {
      removedNames.push(name);
      continue;
    }
    out[name] = value;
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
  const surface = resolveSharedSurface(opts.surface);
  const scrubbed = scrubPersonalSecretEnv(env, opts.serviceEnvNames ?? []);
  const stamp: SharedRunStamp = Object.freeze({
    identity: serviceIdentityFor(surface),
    ...(opts.launchedBy !== undefined
      ? { launchedBy: normalizeSteerer(opts.launchedBy, { requireHuman: true }) }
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
export function attributeSteering(stamp: SharedRunStamp, steerer: unknown, ts: number = Date.now()): SharedRunStamp {
  const name = normalizeSteerer(steerer, { requireHuman: true });
  if (!Number.isFinite(ts) || ts < 0) {
    throw new Error(`shared-surface: steering timestamp must be a finite non-negative number, got ${String(ts)}`);
  }
  if (stamp.steering.length >= STEERING_ATTRIBUTION_CAP) {
    return Object.freeze({ ...stamp, steeringOverflow: stamp.steeringOverflow + 1 });
  }
  const entry: SteeringAttribution = Object.freeze({ steerer: name, ts });
  return Object.freeze({
    ...stamp,
    steering: Object.freeze([...stamp.steering, entry]),
  });
}
