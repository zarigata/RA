/** Canonical runnable hello.py — used by extract + ensure + tests */

export const HELLO_PY_STUB =
  `def hello():\n    print("Hello, World!")\n\nif __name__ == "__main__":\n    hello()\n`;

/**
 * W1-m entry bound (loop 0316Z, PROVISIONAL): bodies past this size are
 * returned untouched — never scanned, copied, or stubbed over. A hello.py
 * this large is not a stub artifact; destroying or rewriting it to force
 * a print would lose real content.
 */
export const HELLO_PY_BODY_MAX_CHARS = 1024 * 1024;

/** True when a hello() definition can be called with no arguments. */
function helloCallableWithNoArgs(body: string): boolean {
  // async hello() returns a coroutine; appending a bare call never runs it.
  if (/^\s*async\s+def\s+hello\s*\(/m.test(body)) return false;
  const m = body.match(/^\s*def\s+hello\s*\(([^)]*)\)\s*(?:->[^:]*)?:/m);
  if (!m) return false;
  const params = m[1].trim();
  if (!params) return true;
  // Split on top-level commas only (defaults may hold tuples/dicts).
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of params) {
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  for (const raw of parts) {
    const p = raw.trim();
    if (!p || p === "/" || p === "*" || p.startsWith("*")) continue;
    if (!p.includes("=")) return false; // required parameter
  }
  return true;
}

/** Ensure a hello.py body prints and is runnable as a script */
export function ensureHelloPyBody(body: string): string {
  // W1-m (loop 0316Z): junk must degrade, never coerce. RegExp.test on a
  // non-string coerced it (evil toString threw, Symbol threw, an object
  // whose toString prints was returned as-is despite the string type).
  if (typeof body !== "string") return HELLO_PY_STUB;
  if (body.length > HELLO_PY_BODY_MAX_CHARS) return body;
  // Python source cannot contain NUL bytes anywhere.
  if (body.includes("\0")) return HELLO_PY_STUB;
  // A print inside a full-line comment or a quoted string never runs;
  // a top-level return is a SyntaxError, not a runnable body.
  const runnable = body.split("\n").some((line) => {
    const t = line.trimStart();
    if (t.startsWith("#")) return false;
    if (/(?<![\w.'"])print\s*\(/.test(line)) return true;
    return /^\s+return\b/.test(line);
  });
  if (!runnable) return HELLO_PY_STUB;
  const hasMainGuard =
    /^\s*if\s+(?:__name__\s*==\s*['"]__main__['"]|['"]__main__['"]\s*==\s*__name__)\s*:/m.test(body);
  if (!hasMainGuard && helloCallableWithNoArgs(body)) {
    return body.trimEnd() + `\n\nif __name__ == "__main__":\n    hello()\n`;
  }
  return body;
}
