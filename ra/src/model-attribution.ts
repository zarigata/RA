// model-attribution.ts — who actually produced a turn/run (ROADMAP
// 798/801/802). Leaf module: session, Board and workflow runner all
// stamp from the same helpers, so attribution format never drifts
// between surfaces. Absent/hostile = unattributed, never guessed.

/** W1-m entry bounds (PROVISIONAL, 2026-12-24): direct entry points
 *  raw-threw on throwing getters/proxy traps (error.results, step
 *  model/children, proxy arrays), a huge joined step model split
 *  into unbounded parts, and sanitize trimmed/scanned megabyte
 *  strings whole. Raw cap 8,192 is far above the 200-char stored
 *  cap (joined attributions included); each field/element read is
 *  isolated so a hostile field loses only itself; junk runtime
 *  values are never coerced. Normal output byte-identical. */
export const MODEL_ATTRIBUTION_RAW_MAX_CHARS = 8_192;

function safeField(obj: unknown, key: string): unknown {
  try {
    return obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
  } catch { return undefined; }
}

/** Snapshot at most `cap` elements, each read isolated; a hostile
 *  length/proxy trap yields no elements rather than a raw throw. */
function snapshotArray(value: unknown, cap: number): unknown[] {
  let isArr = false;
  try { isArr = Array.isArray(value); } catch { return []; }
  if (!isArr) return [];
  let len = 0;
  try {
    const n = (value as unknown[]).length;
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return [];
    len = Math.min(Math.floor(n), cap);
  } catch { return []; }
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) {
    try { out.push((value as unknown[])[i]); } catch { out.push(undefined); }
  }
  return out;
}

/** Attribution strings are display data: trim, cap, no control chars.
 *  Anything else is dropped, never stored (hostile session files). */
export function sanitizeModelAttribution(model: unknown): string | undefined {
  if (typeof model !== "string" || model.length > MODEL_ATTRIBUTION_RAW_MAX_CHARS) return undefined;
  const clean = model.trim();
  if (!clean || clean.length > 200 || /[\u0000-\u001f\u007f]/.test(clean)) return undefined;
  return clean;
}

/** Attribution for a multi-stage run (ROADMAP 801): the pipeline result
 *  carries the actual per-stage models (fallbacks included), so stamp
 *  those — unique, order-preserving, joined " + ". Over the 200-char
 *  cap, trailing models collapse to "+N more" (named, never silently
 *  dropped). No usable model = undefined: unattributed, never guessed
 *  from config. PROVISIONAL join format, director may retune. */
export function attributionFromModels(models: unknown): string | undefined {
  const unique: string[] = [];
  for (const m of snapshotArray(models, 64)) {
    const clean = sanitizeModelAttribution(m);
    if (clean && !unique.includes(clean)) unique.push(clean);
  }
  if (!unique.length) return undefined;
  let out = unique[0];
  for (let i = 1; i < unique.length; i++) {
    const rest = unique.length - i;
    const suffix = ` +${rest} more`;
    if (out.length + 3 + unique[i].length > 200) {
      return out.length + suffix.length <= 200 ? out + suffix : out;
    }
    out += ` + ${unique[i]}`;
  }
  return out;
}

/** Attribution from a MoA hard error (ROADMAP 803): when the layered
 *  mixture throws after some proposals completed, the error carries
 *  the partial results — stamp only completed ones (a model that
 *  produced output), never failed/blocked would-be models and never
 *  the planned model list. Hostile/absent shapes = unattributed. */
export function attributionFromMoaError(error: unknown): string | undefined {
  return attributionFromModels(
    snapshotArray(safeField(error, "results"), 64)
      .filter((r) => safeField(r, "status") === "completed")
      .map((r) => safeField(r, "model")),
  );
}

/** Attribution over workflow step outputs (ROADMAP 802): each step's
 *  `model` may itself be a joined attribution (MoA/parallel), so split
 *  joins back apart before dedupe — "a + b" beside "a" stamps
 *  "a + b", never "a + b + a". "+N more" tails are counts, not model
 *  ids, and never re-enter as names. Children fold recursively
 *  (bounded depth/count); hostile shapes contribute nothing. */
export function attributionFromStepOutputs(steps: unknown): string | undefined {
  const models: string[] = [];
  const walk = (list: unknown, depth: number): void => {
    if (depth > 8 || models.length >= 64) return;
    for (const step of snapshotArray(list, 256)) {
      if (models.length >= 64) return;
      const model = safeField(step, "model");
      if (typeof model === "string") {
        // Only the first 64 collected parts can ever stamp (see
        // attributionFromModels), and only this head is scanned.
        const head = model.slice(0, MODEL_ATTRIBUTION_RAW_MAX_CHARS);
        for (const part of head.replace(/ \+\d+ more$/, "").split(" + ")) {
          if (models.length >= 64) break;
          if (!/^\+\d+ more$/.test(part.trim())) models.push(part);
        }
      }
      walk(safeField(step, "children"), depth + 1);
    }
  };
  walk(steps, 0);
  return attributionFromModels(models);
}
