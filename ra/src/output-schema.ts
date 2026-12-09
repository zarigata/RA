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

export function validateAgainstSchema(value: unknown, schema: unknown, path = "$"): SchemaViolation[] {
  const out: SchemaViolation[] = [];
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return [{ path, message: "schema is not an object" }];
  }
  const s = schema as Schema;
  if (Array.isArray(s.enum)) {
    if (!s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
      out.push({ path, message: `expected one of ${JSON.stringify(s.enum)}, got ${JSON.stringify(value)}` });
      return out;
    }
  }
  if (typeof s.type === "string" && !checkType(value, s.type)) {
    out.push({ path, message: `expected type ${s.type}, got ${typeOf(value)}` });
    return out;
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) out.push({ path, message: `${value} < minimum ${s.minimum}` });
    if (typeof s.maximum === "number" && value > s.maximum) out.push({ path, message: `${value} > maximum ${s.maximum}` });
  }
  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) out.push({ path, message: `length ${value.length} < minLength ${s.minLength}` });
    if (typeof s.maxLength === "number" && value.length > s.maxLength) out.push({ path, message: `length ${value.length} > maxLength ${s.maxLength}` });
    if (typeof s.pattern === "string") {
      let re: RegExp | null = null;
      try { re = new RegExp(s.pattern); } catch { out.push({ path, message: `schema pattern is invalid: ${s.pattern}` }); }
      if (re && !re.test(value)) out.push({ path, message: `does not match pattern ${s.pattern}` });
    }
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) out.push({ path, message: `${value.length} items < minItems ${s.minItems}` });
    if (s.items !== undefined) {
      value.forEach((item, i) => out.push(...validateAgainstSchema(item, s.items, `${path}[${i}]`)));
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (typeof s.properties === "object" && s.properties !== null ? s.properties : {}) as Record<string, unknown>;
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === "string" && !(key in obj)) out.push({ path: `${path}.${key}`, message: "required property missing" });
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in obj) out.push(...validateAgainstSchema(obj[key], propSchema, `${path}.${key}`));
    }
    if (s.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) out.push({ path: `${path}.${key}`, message: "additional property not allowed" });
      }
    }
  }
  return out;
}

/**
 * Extract the JSON answer from a run summary: a fenced ```json block
 * wins; otherwise the outermost {...} / [...] span; otherwise null.
 */
export function extractJsonAnswer(text: string): unknown | null {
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
  const value = extractJsonAnswer(summary);
  if (value === null) {
    return { ok: false, violations: [], error: "run output contains no JSON answer to validate against --output-schema" };
  }
  const violations = validateAgainstSchema(value, schema);
  return violations.length ? { ok: false, value, violations } : { ok: true, value, violations: [] };
}

export function formatSchemaViolations(violations: SchemaViolation[]): string {
  return violations.map((v) => `  ${v.path}: ${v.message}`).join("\n");
}
