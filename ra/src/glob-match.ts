// Linear-time glob matching (`*` wildcard, everything else literal).
//
// W1-m residual (2026-12-21): glob patterns were compiled to RegExp by
// replacing `*` with `.*`. A pattern with many stars (`*a*a*a*…b`)
// against a long non-matching target backtracks exponentially —
// proven live: 12 stars vs 48 chars hung the bash permission gate
// >10 s (pattern from agent/config rules, target is the model's
// command). A leading `?` also crashed the gate with a RegExp
// SyntaxError (the escape set missed `?`, so it acted as a quantifier).
// This matcher is the classic greedy two-pointer algorithm with
// last-star backtracking: O(pattern × target) worst case, no
// exponential blow-up, and every non-`*` character is literal
// (PROVISIONAL: undocumented regex-quantifier `?` behaviour retired).
//
// Star semantics mirror the old regexes: `*` matched `.*`, which does
// not cross `\n`; the segment variant mirrors `[^/]*` for single `*`
// and `.*` for `**`.

type Token = { lit: string } | { star: (c: string) => boolean };

function tokenize(pattern: string, segmentStars: boolean): Token[] {
  const tokens: Token[] = [];
  let lit = "";
  const flush = () => { if (lit) { tokens.push({ lit }); lit = ""; } };
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== "*") { lit += pattern[i]; continue; }
    flush();
    if (segmentStars && pattern[i + 1] === "*") {
      tokens.push({ star: (c) => c !== "\n" });
      i++; // consume the second star of `**`
      // Further stars collapse into the same `**` token.
      while (pattern[i + 1] === "*") i++;
    } else if (segmentStars) {
      tokens.push({ star: (c) => c !== "/" });
    } else {
      tokens.push({ star: (c) => c !== "\n" });
      while (pattern[i + 1] === "*") i++; // collapse `**…` into one star
    }
  }
  flush();
  return tokens;
}

function matchTokens(tokens: Token[], target: string): boolean {
  let ti = 0; // token index
  let si = 0; // target index
  let starTi = -1; // last star token seen
  let starSi = 0; // target index that star has consumed up to
  while (si < target.length) {
    const tok = tokens[ti];
    if (tok && "lit" in tok && target.startsWith(tok.lit, si)) {
      si += tok.lit.length;
      ti++;
    } else if (tok && "star" in tok) {
      starTi = ti;
      starSi = si;
      ti++;
    } else if (starTi >= 0) {
      // Let the last star swallow one more character and retry.
      const star = tokens[starTi] as { star: (c: string) => boolean };
      if (!star.star(target[starSi]!)) return false;
      starSi++;
      si = starSi;
      ti = starTi + 1;
    } else {
      return false;
    }
  }
  while (ti < tokens.length && "star" in tokens[ti]!) ti++;
  return ti === tokens.length;
}

/** W1-m entry bounds (PROVISIONAL, 2026-12-24): null pattern/target
 *  raw-threw out of the permission gate, a non-string target was
 *  coerced (`*` matched `{}` — fail open), and pattern/target size
 *  was unbounded work on model/config-supplied strings. Junk or
 *  oversize = no match (fail closed: no allow rule, hook matcher,
 *  or scope match fires); normal matching byte-identical. */
export const GLOB_PATTERN_MAX_CHARS = 4_096;
export const GLOB_TARGET_MAX_CHARS = 65_536;
const globEntryOk = (pattern: unknown, target: unknown): pattern is string =>
  typeof pattern === "string" && typeof target === "string" &&
  pattern.length <= GLOB_PATTERN_MAX_CHARS && target.length <= GLOB_TARGET_MAX_CHARS;

/** Glob match: `*` = any run except `\n` (old `.*` semantics). */
export function globMatch(pattern: string, target: string): boolean {
  if (!globEntryOk(pattern, target)) return false;
  return matchTokens(tokenize(pattern, false), target);
}

/** Path glob match: `*` = any run except `/`, `**` = any run except `\n`. */
export function globMatchSegments(pattern: string, target: string): boolean {
  if (!globEntryOk(pattern, target)) return false;
  return matchTokens(tokenize(pattern, true), target);
}
