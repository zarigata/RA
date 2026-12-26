import { describe, expect, test } from "bun:test";
import {
  HELLO_PY_BODY_MAX_CHARS,
  HELLO_PY_STUB,
  ensureHelloPyBody,
} from "../src/hello-py.ts";

// W1-m delegate beyond anthropic (loop 0316Z): hello-py was the last
// anubis/src file without entry bounds. Probe pre-fix: junk coerced via
// RegExp.test (evil toString threw, Symbol threw, {toString:()=>"print(1)"}
// returned the object itself), comment/string "print" and top-level
// "return" counted as runnable, argful/async hello got a crashing or
// never-awaited hello() appended, "__main__" inside a string suppressed
// the guard, NUL bytes passed through, and multi-MB bodies were scanned
// and copied unbounded. Caps are PROVISIONAL.

const MAIN = `\n\nif __name__ == "__main__":\n    hello()\n`;

describe("ensureHelloPyBody entry bounds (W1-m)", () => {
  test("non-string junk degrades to stub without coercion", () => {
    const evil = {
      toString() {
        throw new Error("boom");
      },
    };
    for (const v of [null, undefined, 42, true, {}, [], evil, Symbol("x")]) {
      expect(ensureHelloPyBody(v as never)).toBe(HELLO_PY_STUB);
    }
    // Coercible print text must not leak through as a non-string return.
    expect(ensureHelloPyBody({ toString: () => "print(1)" } as never)).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody(["print(1)"] as never)).toBe(HELLO_PY_STUB);
  });

  test("oversize body is returned untouched, never scanned or rewritten", () => {
    const big = "def hello():\n    print(1)\n" + "#x\n".repeat(HELLO_PY_BODY_MAX_CHARS);
    expect(big.length).toBeGreaterThan(HELLO_PY_BODY_MAX_CHARS);
    expect(ensureHelloPyBody(big)).toBe(big);
    const bigNoPrint = "x = 1\n".repeat(HELLO_PY_BODY_MAX_CHARS);
    expect(ensureHelloPyBody(bigNoPrint)).toBe(bigNoPrint);
  });

  test("body at the cap is still repaired", () => {
    const pad = "#".repeat(HELLO_PY_BODY_MAX_CHARS - 64);
    const body = `def hello():\n    print(1)\n#${pad}\n`;
    expect(body.length).toBeLessThanOrEqual(HELLO_PY_BODY_MAX_CHARS);
    expect(ensureHelloPyBody(body)).toEndWith(MAIN);
  });

  test("NUL byte body is not runnable python -> stub", () => {
    expect(ensureHelloPyBody("print(1)\0junk")).toBe(HELLO_PY_STUB);
  });

  test("comment-only and string-only print do not count as runnable", () => {
    expect(ensureHelloPyBody("# print(x)\n")).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody('x = "print(1)"\n')).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody("x = 'print(1)'\n")).toBe(HELLO_PY_STUB);
  });

  test("top-level return is a syntax error, not runnable", () => {
    expect(ensureHelloPyBody("return 1\n")).toBe(HELLO_PY_STUB);
  });

  test("argful hello gets no crashing hello() append", () => {
    const body = "def hello(name):\n    print(name)\n";
    expect(ensureHelloPyBody(body)).toBe(body);
    const kwonly = "def hello(*, name):\n    print(name)\n";
    expect(ensureHelloPyBody(kwonly)).toBe(kwonly);
  });

  test("defaulted / variadic hello still gets the guard appended", () => {
    const dflt = 'def hello(name="x"):\n    print(name)\n';
    expect(ensureHelloPyBody(dflt)).toBe(dflt.trimEnd() + MAIN);
    const variadic = "def hello(*args, **kwargs):\n    print(args)\n";
    expect(ensureHelloPyBody(variadic)).toBe(variadic.trimEnd() + MAIN);
  });

  test("async hello gets no never-awaited hello() append", () => {
    const body = "async def hello():\n    print(1)\n";
    expect(ensureHelloPyBody(body)).toBe(body);
  });

  test("__main__ mentioned in a string does not suppress the guard", () => {
    const body = `def hello():\n    print(1)\nx = "__name__ == '__main__'"\n`;
    expect(ensureHelloPyBody(body)).toBe(body.trimEnd() + MAIN);
  });

  test("real guard (either operand order) suppresses the append", () => {
    const a = `def hello():\n    print(1)\n\nif __name__ == "__main__":\n    hello()\n`;
    expect(ensureHelloPyBody(a)).toBe(a);
    const b = `def hello():\n    print(1)\n\nif '__main__' == __name__:\n    hello()\n`;
    expect(ensureHelloPyBody(b)).toBe(b);
  });

  test("sane bodies stay byte-identical to pre-bounds behaviour", () => {
    expect(ensureHelloPyBody(HELLO_PY_STUB)).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody("print(1)")).toBe("print(1)");
    expect(ensureHelloPyBody("print('hi')\n")).toBe("print('hi')\n");
    const defOnly = 'def hello():\n    print("Hello, World!")\n';
    expect(ensureHelloPyBody(defOnly)).toBe(defOnly.trimEnd() + MAIN);
    expect(ensureHelloPyBody("def hello():\n    hello()\n")).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody("")).toBe(HELLO_PY_STUB);
    expect(ensureHelloPyBody("   \n\n")).toBe(HELLO_PY_STUB);
    // Indented return inside a function still counts (pre-existing shape).
    const ret = "def hello():\n    return 1\n";
    expect(ensureHelloPyBody(ret)).toBe(ret.trimEnd() + MAIN);
  });
});
