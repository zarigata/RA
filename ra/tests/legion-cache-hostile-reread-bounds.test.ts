// W1-m delegate beyond legion claims/budgets (2026-12-26):
// legion/cache.ts hostile re-read bounds. Pre-fix proven live: a
// Proxy artifacts array whose iterator flipped between validation
// and the storing spread stored a 300k-char string + a non-string
// validation never saw; deps/artifacts iterators yielded unbounded
// past TOOL_CACHE_MAX_DEPS/ARTIFACTS despite length 1 (an endless
// iterator would hang key()/set()); testStatus was read up to 3x
// so a flipping getter stored a later value than first validated;
// args-array and deps length getters were re-read, flipping the
// verdict mid-flight. Fix (PROVISIONAL): one-read index snapshots
// for deps/artifacts (iterator protocol never consumed), args
// array length read once, testStatus read once. Sane shapes and
// keys unchanged.

import { describe, expect, test } from "bun:test";
import { ToolCache } from "../src/legion/cache.ts";

function evilIterator<T>(target: T[], cap = 100_000) {
  let yielded = 0;
  const proxy = new Proxy(target, {
    get(t, p, r) {
      if (p === Symbol.iterator) {
        return function* () {
          while (yielded < cap) { yielded++; yield target[0]; }
        };
      }
      return Reflect.get(t, p, r);
    },
  });
  return { proxy, yielded: () => yielded };
}

describe("legion cache hostile re-read bounds", () => {
  test("deps iterator is never consumed; index snapshot keys like sane", () => {
    const c = new ToolCache();
    const { proxy, yielded } = evilIterator(["a.txt"]);
    const k = c.key("/tmp", "grep", { q: 1 }, proxy as string[]);
    expect(yielded()).toBe(0);
    expect(k).toBe(c.key("/tmp", "grep", { q: 1 }, ["a.txt"]));
  });

  test("artifacts iterator is never consumed; only snapshot stored", () => {
    const c = new ToolCache();
    const { proxy, yielded } = evilIterator(["ok.ts"]);
    c.set("/tmp", "grep", {}, [], { summary: "s", artifacts: proxy as string[] });
    expect(yielded()).toBe(0);
    expect(c.get("/tmp", "grep", {}, [])?.artifacts).toEqual(["ok.ts"]);
  });

  test("flipping artifacts iterator cannot smuggle unvalidated values", () => {
    let iter = 0;
    const arts = new Proxy(["ok"], {
      get(t, p, r) {
        if (p === Symbol.iterator) {
          iter++;
          const vals = iter === 1 ? ["ok"] : ["x".repeat(300_000), 42];
          return vals[Symbol.iterator].bind(vals);
        }
        return Reflect.get(t, p, r);
      },
    });
    const c = new ToolCache();
    c.set("/tmp", "t", { a: 1 }, [], { summary: "s", artifacts: arts as unknown as string[] });
    expect(c.get("/tmp", "t", { a: 1 }, [])?.artifacts).toEqual(["ok"]);
  });

  test("testStatus read exactly once; first value is the stored one", () => {
    let reads = 0;
    const v: Record<string, unknown> = { summary: "s", artifacts: [] };
    Object.defineProperty(v, "testStatus", {
      get() { reads++; return reads === 1 ? "pass" : "fail"; },
    });
    const c = new ToolCache();
    c.set("/tmp", "t", {}, [], v as never);
    expect(reads).toBe(1);
    expect(c.get("/tmp", "t", {}, [])?.testStatus).toBe("pass");
  });

  test("deps length read once; throwing second read never happens", () => {
    let reads = 0;
    const deps = new Proxy(["a.txt"], {
      get(t, p, r) {
        if (p === "length") { reads++; if (reads > 1) throw new Error("secret"); }
        return Reflect.get(t, p, r);
      },
    });
    const c = new ToolCache();
    expect(c.key("/tmp", "t", {}, deps as string[])).toBe(
      c.key("/tmp", "t", {}, ["a.txt"]),
    );
    expect(reads).toBe(1);
  });

  test("args array length read once; flipping getter cannot rewire key", () => {
    let reads = 0;
    const arr = new Proxy([1, 2], {
      get(t, p, r) {
        if (p === "length") { reads++; return reads === 1 ? 2 : 100_000; }
        return Reflect.get(t, p, r);
      },
    });
    const c = new ToolCache();
    expect(c.key("/tmp", "t", { a: arr }, [])).toBe(
      c.key("/tmp", "t", { a: [1, 2] }, []),
    );
    expect(reads).toBe(1);
  });

  test("junk lengths and non-string elements are plain miss/no-store", () => {
    const c = new ToolCache();
    for (const bad of [
      new Proxy(["a"], { get: (t, p, r) => p === "length" ? 1.5 : Reflect.get(t, p, r) }),
      new Proxy(["a"], { get: (t, p, r) => p === "length" ? -1 : Reflect.get(t, p, r) }),
      ["a", 42],
      "not-an-array",
    ]) {
      expect(c.key("/tmp", "t", {}, bad as string[])).toBeNull();
      c.set("/tmp", "t", {}, [], { summary: "s", artifacts: bad as string[] });
    }
    expect(c.size).toBe(0);
  });

  test("sane round-trip unchanged incl. deps, status, copy isolation", () => {
    const c = new ToolCache();
    c.set("/tmp", "grep", { q: "x" }, ["nope.txt"], {
      summary: "hit", artifacts: ["a.ts", "b.ts"], testStatus: "pass",
    });
    const hit = c.get("/tmp", "grep", { q: "x" }, ["nope.txt"]);
    expect(hit).toEqual({ summary: "hit", artifacts: ["a.ts", "b.ts"], testStatus: "pass" });
    hit!.artifacts.push("evil");
    expect(c.get("/tmp", "grep", { q: "x" }, ["nope.txt"])?.artifacts)
      .toEqual(["a.ts", "b.ts"]);
    expect(c.hits).toBe(2);
  });
});
