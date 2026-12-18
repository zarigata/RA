// model-attribution.ts — who actually produced a turn/run (ROADMAP
// 798/801/802). Leaf module: session, Board and workflow runner all
// stamp from the same helpers, so attribution format never drifts
// between surfaces. Absent/hostile = unattributed, never guessed.

/** Attribution strings are display data: trim, cap, no control chars.
 *  Anything else is dropped, never stored (hostile session files). */
export function sanitizeModelAttribution(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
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
  if (!Array.isArray(models)) return undefined;
  const unique: string[] = [];
  for (const m of models.slice(0, 64)) {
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
  if (!error || typeof error !== "object") return undefined;
  const results = (error as { results?: unknown }).results;
  if (!Array.isArray(results)) return undefined;
  return attributionFromModels(
    results.slice(0, 64)
      .filter((r) => r && typeof r === "object" && (r as { status?: unknown }).status === "completed")
      .map((r) => (r as { model?: unknown }).model),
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
    if (!Array.isArray(list) || depth > 8) return;
    for (const step of list.slice(0, 256)) {
      if (!step || typeof step !== "object") continue;
      const rec = step as { model?: unknown; children?: unknown };
      if (typeof rec.model === "string") {
        for (const part of rec.model.replace(/ \+\d+ more$/, "").split(" + ")) {
          if (!/^\+\d+ more$/.test(part.trim())) models.push(part);
        }
      }
      walk(rec.children, depth + 1);
    }
  };
  walk(steps, 0);
  return attributionFromModels(models);
}
