// Structured headless output (P8 W1-B4 --output-schema): the run's
// final answer must be JSON conforming to a caller-supplied schema.
// Zero-dep validator for the JSON Schema subset CI actually uses:
// type, properties, required, items, enum, additionalProperties,
// min/max, minLength/maxLength, pattern, nested objects/arrays.
// Every violation is named by path — a schema failure is a runtime
// error (exit 1) with the exact mismatch, never a silent pass.

export interface SchemaViolation {
  path: string;
  message: string;
}

// W1-m bounds (2026-12-21): the value is model output and the schema
// is caller-supplied, but the validator itself was unbounded — proven
// live on 8359206: 50k-deep nesting threw RangeError out of
// checkOutputSchema (crash, no named violation, broken exit path),
// a 200k-item array retained 200k violations (9.3 MB formatted), a
// 1M-char enum mismatch embedded the whole value in the message, and
// a 1M-char object key became a 1M-char violation path. Caps are
// PROVISIONAL; every refusal/truncation is named, never silent, and
// the violation total stays exact even when retention is capped.
export const SCHEMA_MAX_DEPTH = 64;
export const SCHEMA_MAX_VIOLATIONS = 100;
export const SCHEMA_MAX_PATTERN_CHARS = 1024;
// W1-m follow-up (2026-12-21): the summary itself was unbounded —
// proven live on 94b6d1f: a 20M-char summary parsed into a 20M-char
// value retained even on the violation path, then pretty-printed
// whole on success. A runaway model summary would OOM the CLI at
// parse/stringify. Cap is PROVISIONAL (4x the 1 MiB schema-file
// cap); refusal is named with the exact size, never a silent
// "no JSON answer".
export const SCHEMA_MAX_ANSWER_CHARS = 4 * 1024 * 1024;
// W1-m follow-up (2026-12-21): pattern ReDoS multiplication — the
// pattern is caller schema and the value is model output, but one
// hostile pairing ((a+)+$ vs 60 a's + b) burns ~0.7 s in JSC's regex
// watchdog, and an items schema repeats it per element: proven live
// on 02fdd62, 20 such items hung validation past 15 s. Total pattern
// time across one validation is budgeted PROVISIONAL; checks past
// the budget are skipped and named with an exact skipped count,
// never silently passed or misreported as mismatches. A single check
// stays bounded by the engine watchdog (its abort still reads as a
// mismatch — residual, indistinguishable from a true no-match).
export const SCHEMA_PATTERN_BUDGET_MS = 1000;
const SCHEMA_PATTERN_CACHE_MAX = 128;
const SCHEMA_PREVIEW_CHARS = 200;
const SCHEMA_PATH_KEY_CHARS = 128;

type Schema = Record<string, unknown>;

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function checkType(v: unknown, t: string): boolean {
  if (t === "integer") return typeof v === "number" && Number.isInteger(v);
  if (t === "number") return typeof v === "number" && Number.isFinite(v);
  return typeOf(v) === t;
}

/** Bounded JSON preview for messages; short values render verbatim. */
function previewJson(v: unknown): string {
  let s: string | undefined;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  if (s === undefined) s = String(v);
  return s.length <= SCHEMA_PREVIEW_CHARS
    ? s
    : `${s.slice(0, SCHEMA_PREVIEW_CHARS)}…(${s.length} chars total)`;
}

/** Bounded path segment; normal keys render verbatim. */
function pathKey(key: string): string {
  return key.length <= SCHEMA_PATH_KEY_CHARS
    ? key
    : `${key.slice(0, SCHEMA_PATH_KEY_CHARS)}…(${key.length} chars)`;
}

interface ViolationSink {
  kept: SchemaViolation[];
  total: number;
  patternDeadline: number | null;
  patternSkipped: number;
  patternCache: Map<string, RegExp | null>;
}

function pushViolation(sink: ViolationSink, path: string, message: string): void {
  sink.total++;
  if (sink.kept.length < SCHEMA_MAX_VIOLATIONS) sink.kept.push({ path, message });
}

function validateInto(value: unknown, schema: unknown, path: string, depth: number, sink: ViolationSink): void {
  if (depth > SCHEMA_MAX_DEPTH) {
    pushViolation(sink, path, `exceeds max validation depth ${SCHEMA_MAX_DEPTH} (value/schema nesting too deep)`);
    return;
  }
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    pushViolation(sink, path, "schema is not an object");
    return;
  }
  const s = schema as Schema;
  if (Array.isArray(s.enum)) {
    // Serialize the value once, not once per enum entry.
    let valueJson: string | undefined;
    try { valueJson = JSON.stringify(value); } catch { valueJson = undefined; }
    const hit = valueJson !== undefined && s.enum.some((e) => {
      try { return JSON.stringify(e) === valueJson; } catch { return false; }
    });
    if (!hit) {
      pushViolation(sink, path, `expected one of ${previewJson(s.enum)}, got ${previewJson(value)}`);
      return;
    }
  }
  if (typeof s.type === "string" && !checkType(value, s.type)) {
    pushViolation(sink, path, `expected type ${s.type}, got ${typeOf(value)}`);
    return;
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) pushViolation(sink, path, `${value} < minimum ${s.minimum}`);
    if (typeof s.maximum === "number" && value > s.maximum) pushViolation(sink, path, `${value} > maximum ${s.maximum}`);
  }
  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) pushViolation(sink, path, `length ${value.length} < minLength ${s.minLength}`);
    if (typeof s.maxLength === "number" && value.length > s.maxLength) pushViolation(sink, path, `length ${value.length} > maxLength ${s.maxLength}`);
    if (typeof s.pattern === "string") {
      if (s.pattern.length > SCHEMA_MAX_PATTERN_CHARS) {
        pushViolation(sink, path, `schema pattern exceeds ${SCHEMA_MAX_PATTERN_CHARS} chars (${s.pattern.length} given); refusing to compile it`);
      } else if (sink.patternDeadline !== null && Date.now() > sink.patternDeadline) {
        sink.patternSkipped++;
      } else {
        if (sink.patternDeadline === null) sink.patternDeadline = Date.now() + SCHEMA_PATTERN_BUDGET_MS;
        let re = sink.patternCache.get(s.pattern);
        if (re === undefined) {
          try { re = new RegExp(s.pattern); } catch { re = null; }
          if (sink.patternCache.size < SCHEMA_PATTERN_CACHE_MAX) sink.patternCache.set(s.pattern, re);
        }
        if (re === null) pushViolation(sink, path, `schema pattern is invalid: ${previewJson(s.pattern)}`);
        else if (!re.test(value)) pushViolation(sink, path, `does not match pattern ${previewJson(s.pattern)}`);
      }
    }
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) pushViolation(sink, path, `${value.length} items < minItems ${s.minItems}`);
    if (s.items !== undefined) {
      for (let i = 0; i < value.length; i++) {
        validateInto(value[i], s.items, `${path}[${i}]`, depth + 1, sink);
      }
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (typeof s.properties === "object" && s.properties !== null ? s.properties : {}) as Record<string, unknown>;
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === "string" && !(key in obj)) pushViolation(sink, `${path}.${pathKey(key)}`, "required property missing");
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in obj) validateInto(obj[key], propSchema, `${path}.${pathKey(key)}`, depth + 1, sink);
    }
    if (s.additionalProperties === false) {
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && !(key in props)) {
          pushViolation(sink, `${path}.${pathKey(key)}`, "additional property not allowed");
        }
      }
    }
  }
}

export function validateAgainstSchema(value: unknown, schema: unknown, path = "$"): SchemaViolation[] {
  const sink: ViolationSink = { kept: [], total: 0, patternDeadline: null, patternSkipped: 0, patternCache: new Map() };
  validateInto(value, schema, path, 0, sink);
  if (sink.patternSkipped > 0) {
    // Kept unconditionally (like the total summary below): a skipped
    // check must never vanish behind the retention cap.
    sink.total++;
    sink.kept.push({ path, message: `pattern check budget of ${SCHEMA_PATTERN_BUDGET_MS} ms exceeded; ${sink.patternSkipped} pattern check(s) skipped (not passed, not mismatched)` });
  }
  if (sink.total > sink.kept.length) {
    sink.kept.push({
      path,
      message: `…and ${sink.total - SCHEMA_MAX_VIOLATIONS} more violations (total ${sink.total}, showing first ${SCHEMA_MAX_VIOLATIONS})`,
    });
  }
  return sink.kept;
}

/**
 * Extract the JSON answer from a run summary: a fenced ```json block
 * wins; otherwise the outermost {...} / [...] span; otherwise null.
 * Summaries over SCHEMA_MAX_ANSWER_CHARS return null without any
 * scan/parse; checkOutputSchema names that refusal distinctly.
 */
export function extractJsonAnswer(text: string): unknown | null {
  if (text.length > SCHEMA_MAX_ANSWER_CHARS) return null;
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  const candidates = fence ? [fence[1]!, text] : [text];
  for (const cand of candidates) {
    const t = cand.trim();
    try { return JSON.parse(t); } catch { /* fall through to span scan */ }
    const start = Math.min(...["{", "["].map((c) => { const i = t.indexOf(c); return i < 0 ? Infinity : i; }));
    if (!Number.isFinite(start)) continue;
    const open = t[start]!;
    const close = open === "{" ? "}" : "]";
    const end = t.lastIndexOf(close);
    if (end <= start) continue;
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* keep looking */ }
  }
  return null;
}

export interface SchemaCheckResult {
  ok: boolean;
  value?: unknown;
  violations: SchemaViolation[];
  error?: string;
}

export function checkOutputSchema(summary: string, schema: unknown): SchemaCheckResult {
  if (summary.length > SCHEMA_MAX_ANSWER_CHARS) {
    return {
      ok: false,
      violations: [],
      error: `run output is ${summary.length} chars, over the --output-schema answer cap of ${SCHEMA_MAX_ANSWER_CHARS} chars; refusing to parse it as a structured answer`,
    };
  }
  const value = extractJsonAnswer(summary);
  if (value === null) {
    return { ok: false, violations: [], error: "run output contains no JSON answer to validate against --output-schema" };
  }
  const violations = validateAgainstSchema(value, schema);
  return violations.length ? { ok: false, value, violations } : { ok: true, value, violations: [] };
}

/* W1-m render bounds (2026-12-22): row count was capped but
 * path/message echoed whole and null threw — 101 caller-built
 * 10K/10K violations rendered 2,020,546 chars. Path 512 / message
 * 2,048 PROVISIONAL mirror prior W1-m slices; truncation named,
 * normal output byte-identical, already-marked text
 * un-re-truncated, hostile shapes render. */
export const SCHEMA_RENDER_PATH_MAX_CHARS = 512;
export const SCHEMA_RENDER_MESSAGE_MAX_CHARS = 2_048;
const SCHEMA_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundSchemaRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && SCHEMA_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}

export function formatSchemaViolations(violations: SchemaViolation[]): string {
  // Defense in depth: the validator already caps retention, but a
  // caller-built array must not format into megabytes either.
  const rows: any[] = Array.isArray(violations) ? violations : [];
  const cap = SCHEMA_MAX_VIOLATIONS + 1;
  const lines = rows.slice(0, cap).map((v) => `  ${boundSchemaRender(v?.path, "path", SCHEMA_RENDER_PATH_MAX_CHARS)}: ${boundSchemaRender(v?.message, "message", SCHEMA_RENDER_MESSAGE_MAX_CHARS)}`);
  if (rows.length > cap) lines.push(`  …and ${rows.length - cap} more violations (total ${rows.length})`);
  return lines.join("\n");
}
