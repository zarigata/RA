// W1-m residual: lead.ts hook sites used
// summarize(JSON.stringify(tool.args)) — stringify materialised the
// whole payload before the 200-char cap and threw raw on cyclic /
// BigInt / deep args, escaping with any secret in a throwing getter /
// toJSON message (runTask's catch echoed e.message as the summary;
// PreToolUse throw meant the tool never ran). Contract now:
// summarizeToolArgs never throws, never echoes error text, never
// calls toJSON, stops at the cap, and keeps the exact JSON shape
// for ordinary small args.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { summarize, summarizeToolArgs } from "../src/hooks/runtime.ts";

const SECRET = "SECRET_MARKER_do_not_echo";

describe("lead hook args summary bounds", () => {
  test("ordinary args keep the exact old JSON shape", () => {
    const ordinary: unknown[] = [
      { pattern: "foo", limit: 3 },
      { a: [1, "x", true, null], b: { c: -0.5e10 } },
      {},
      [],
      { nested: { deep: [{ k: "v v" }] }, empty: "", n: null },
      { drop: undefined, fn: () => 1, sym: Symbol("s"), keep: 1 },
      [undefined, () => 1, Symbol("s"), NaN, Infinity, -Infinity],
      { when: new Date(0) },
      { "weird \"key\"\n": "tab\tnewline\nquote\"" },
      "plain",
      42,
      null,
      true,
    ];
    for (const args of ordinary) {
      expect(summarizeToolArgs(args)).toBe(summarize(JSON.stringify(args)));
    }
    const shared = { x: 1 };
    expect(summarizeToolArgs({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
  });

  test("hostile args never throw and never echo error text", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    let deep: Record<string, unknown> = {};
    let cur = deep;
    for (let i = 0; i < 100_000; i++) {
      cur.next = {};
      cur = cur.next as Record<string, unknown>;
    }
    const hostile: unknown[] = [
      cyclic,
      { n: 1n },
      { n: 10n ** 5000n },
      Object.defineProperty({}, "x", {
        enumerable: true,
        get() {
          throw new Error(SECRET);
        },
      }),
      { toJSON: () => { throw new Error(SECRET); } },
      { toJSON: () => SECRET },
      deep,
      undefined,
      new Proxy({}, { ownKeys() { throw new Error(SECRET); } }),
      new Proxy({}, { getPrototypeOf() { throw new Error(SECRET); } }),
      { m: new Map([["k", SECRET]]) },
    ];
    for (const args of hostile) {
      const s = summarizeToolArgs(args);
      expect(typeof s).toBe("string");
      expect(s.length).toBeLessThanOrEqual(201);
      expect(s).not.toContain(SECRET);
    }
    expect(summarizeToolArgs(cyclic)).toBe('{"a":1,"self":[cyclic]}');
    expect(summarizeToolArgs({ n: 1n })).toBe('{"n":1n}');
    expect(summarizeToolArgs(undefined)).toBe("");
  });

  test("huge args stop at the cap instead of materialising", () => {
    const huge = summarizeToolArgs({ data: "x".repeat(5_000_000) });
    expect(huge.length).toBeLessThanOrEqual(201);
    expect(huge.endsWith("…")).toBe(true);

    // Getter-count proof of early stop: a wide object must not be
    // walked past the point where the summary is already full.
    let reads = 0;
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 100_000; i++) {
      Object.defineProperty(wide, `k${i}`, {
        enumerable: true,
        get() {
          reads++;
          return "value-value-value";
        },
      });
    }
    const s = summarizeToolArgs(wide);
    expect(s.length).toBeLessThanOrEqual(201);
    expect(reads).toBeLessThan(100);

    const longArray = summarizeToolArgs({ items: Array.from({ length: 100_000 }, (_, i) => i) });
    expect(longArray.length).toBeLessThanOrEqual(201);
  });

  test("summarize keeps exact output without copying huge input", () => {
    const cases = [
      "",
      "  hello   world  ",
      "a\n\n b\tc",
      "x".repeat(500),
      `${" ".repeat(100_000)}tail`,
      `${"word ".repeat(100_000)}`,
      "  mixed space",
    ];
    for (const text of cases) {
      const old = (() => {
        const oneLine = text.replace(/\s+/g, " ").trim();
        return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine;
      })();
      expect(summarize(text)).toBe(old);
    }
    expect(summarize("hello world", 5)).toBe("hello…");
  });

  test("lead hook sites use the bounded summary", () => {
    const lead = readFileSync(join(import.meta.dir, "..", "src", "legion", "lead.ts"), "utf8");
    expect(lead).not.toContain("JSON.stringify(tool.args)");
    expect(lead.split("summarizeToolArgs(tool.args)").length - 1).toBe(2);
  });
});
