// src/redact.ts — vibeguard secret redaction (pure, testable)
//
// W1-m entry bounds (2026-12-24): junk/hostile inputs fail closed by
// name instead of raw-throwing out of callers (transcript/board/tools
// paths call redact() on stored content), pre-existing placeholders
// can no longer collide with fresh ones (restore used to write the
// secret over innocent "__VIBEGUARD_0__" text), the PEM pattern is
// linear (repeated BEGIN with no END was quadratic: 480 KB = 3.5 s),
// and restore is single-pass with an output budget (was O(stash x
// text) plus unbounded placeholder amplification: 16 KB text + 1 MB
// stash value restored to 1 GB). Caps PROVISIONAL, generous vs real
// payloads; oversize is a named marker, never a partial secret.
export const REDACT_MAX_CHARS = 4_194_304;
export const RESTORE_MAX_OUTPUT_CHARS = 4_194_304;
export const RESTORE_MAX_ENTRIES = 100_000;

const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic
  /sk-[A-Za-z0-9]{20,}/g, // OpenAI-style (after ant check)
  /AIza[A-Za-z0-9_-]{20,}/g, // Google
  /ghp_[A-Za-z0-9]{30,}/g, // GitHub PAT
  /gho_[A-Za-z0-9]{30,}/g, // GitHub OAuth
  /AKIA[A-Z0-9]{16}/g, // AWS access key id
  // PEM block: body may carry single hyphens (Proc-Type:/DEK-Info:
  // headers) but never "--", so a BEGIN with no END fails at the next
  // BEGIN instead of rescanning to end-of-input per start.
  /-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----(?:(?!--)[A-Za-z0-9+/=:,.\s-]){0,262144}?-----END [A-Z ]{0,32}PRIVATE KEY-----/g,
  /[0-9a-f]{32}\.[0-9a-zA-Z_-]{16,}/g, // Ollama-style token.id
];

const PLACEHOLDER = (i: number) => `__VIBEGUARD_${i}__`;
const PLACEHOLDER_RE = /__VIBEGUARD_(\d+)__/g;
const PLACEHOLDER_KEY_RE = /^__VIBEGUARD_\d{1,15}__$/;

export interface RedactResult {
  text: string;
  stash: Map<string, string>;
  count: number;
}

export function redact(input: string): RedactResult {
  const stash = new Map<string, string>();
  if (typeof input !== "string") {
    // Fail closed: unreadable input is treated as secret-bearing so
    // count>0 gates (manifest/hasSecret) refuse it by name.
    return { text: "[unreadable: non-string input]", stash, count: 1 };
  }
  if (input.length > REDACT_MAX_CHARS) {
    return { text: `[truncated: ${input.length} chars]`, stash, count: 1 };
  }
  // Placeholder collision guard: fresh indices start above any
  // pre-existing placeholder index so restore can never overwrite
  // innocent placeholder-shaped text with a secret. An index too
  // long to offset safely (>12 digits) is escaped into the stash
  // first instead (round-trips exactly, count stays secrets-only).
  let next = 0;
  let text = input;
  let maxExisting = -1;
  let escapeExisting = false;
  for (const m of input.matchAll(PLACEHOLDER_RE)) {
    if (m[1].length > 12) { escapeExisting = true; break; }
    const n = Number(m[1]);
    if (n > maxExisting) maxExisting = n;
  }
  if (escapeExisting) {
    text = text.replace(PLACEHOLDER_RE, (m) => {
      const k = PLACEHOLDER(next++);
      stash.set(k, m);
      return k;
    });
  } else if (maxExisting >= 0) {
    next = maxExisting + 1;
  }
  let count = 0;
  for (const re of SECRET_PATTERNS) {
    text = text.replace(re, (m) => {
      const k = PLACEHOLDER(next++);
      stash.set(k, m);
      count++;
      return k;
    });
  }
  return { text, stash, count };
}

export function restore(text: string, stash: Map<string, string>): string {
  if (typeof text !== "string") return "[unreadable: non-string input]";
  if (text.length > REDACT_MAX_CHARS) return `[truncated: ${text.length} chars]`;
  // Only a real Map is honoured; anything else (null, plain object,
  // hostile iterable) restores nothing — placeholders stay visible
  // rather than secrets being written from an untrusted holder.
  if (!(stash instanceof Map)) return text;
  const clean = new Map<string, string>();
  try {
    let scanned = 0;
    for (const [k, v] of stash) {
      if (++scanned > RESTORE_MAX_ENTRIES) return text;
      if (typeof k === "string" && typeof v === "string" && PLACEHOLDER_KEY_RE.test(k)) {
        clean.set(k, v);
      }
    }
  } catch {
    return text; // hostile Map subclass iterator: restore nothing
  }
  if (clean.size === 0) return text;
  // Single pass (was split/join per entry: quadratic), with an
  // output budget so repeated placeholders cannot amplify a small
  // text + large stash value into an unbounded string.
  let outLen = text.length;
  const OVER = Symbol("restore-over-budget");
  try {
    return text.replace(PLACEHOLDER_RE, (m) => {
      const v = clean.get(m);
      if (v === undefined) return m;
      outLen += v.length - m.length;
      // Throwing aborts the replace before the amplified string is
      // fully built; caught below, never escapes.
      if (outLen > RESTORE_MAX_OUTPUT_CHARS) throw OVER;
      return v;
    });
  } catch (e) {
    if (e === OVER) return "[truncated: restore output budget]";
    throw e;
  }
}

export function hasSecret(input: string): boolean {
  return redact(input).count > 0;
}
