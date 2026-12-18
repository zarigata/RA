// tests/non-tty.test.ts — P4.5 non-TTY matrix: piped stdout/stderr
// carries no ANSI escapes, --json stays parseable, progress stays off
// stdout. spawnSync captures through pipes, i.e. exactly the non-TTY
// case scripts and CI see.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { shouldStripAnsi, stripAnsi } from "../src/cli-output.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const ESC = "\x1b";

function run(argv: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8", timeout: 60_000, env: { ...process.env, ...env },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("stripAnsi / shouldStripAnsi", () => {
  test("strips CSI, OSC, and charset sequences", () => {
    expect(stripAnsi("\x1b[31mred\x1b[0m plain")).toBe("red plain");
    expect(stripAnsi("\x1b]9;title\x07after")).toBe("after");
    expect(stripAnsi("no escapes")).toBe("no escapes");
  });

  test("strip decision: pipe or NO_COLOR or dumb terminal", () => {
    expect(shouldStripAnsi({ isTTY: false }, {})).toBe(true);
    expect(shouldStripAnsi({ isTTY: true }, {})).toBe(false);
    expect(shouldStripAnsi({ isTTY: true }, { NO_COLOR: "1" })).toBe(true);
    expect(shouldStripAnsi({ isTTY: true }, { TERM: "dumb" })).toBe(true);
    expect(shouldStripAnsi({ isTTY: undefined }, {})).toBe(true);
  });
});

describe("piped CLI output (spawned)", () => {
  const cases: Array<{ argv: string[]; json?: boolean }> = [
    { argv: ["--help"] },
    { argv: ["help", "run"] },
    { argv: ["status"] },
    { argv: ["status", "--json"], json: true },
    { argv: ["harness", "list"] },
    { argv: ["harness", "list", "--json"], json: true },
    { argv: ["pack", "list"] },
    { argv: ["pack", "list", "--json"], json: true },
    { argv: ["doctor", "--json"], json: true },
    { argv: ["config", "show"] },
    { argv: ["config", "show", "--json"], json: true },
    { argv: ["config", "validate", "--json"], json: true },
    { argv: ["splash"] },
    // --limit bounds the page: the unbounded list passed spawnSync's
    // 1 MB maxBuffer on a 6,454-session real store (2026-12-18).
    { argv: ["sessions", "--limit", "5", "--json"], json: true },
    { argv: ["completions", "bash"] },
    { argv: ["boguscmd"] },
  ];

  for (const { argv, json } of cases) {
    test(`ra ${argv.join(" ")}: no ESC bytes piped${json ? ", JSON parses" : ""}`, () => {
      const r = run(argv);
      expect(r.out).not.toContain(ESC);
      expect(r.err).not.toContain(ESC);
      if (json) expect(() => JSON.parse(r.out)).not.toThrow();
    });
  }

  test("NO_COLOR keeps a TTY-bound command plain (splash)", () => {
    const r = run(["splash"], { NO_COLOR: "1" });
    expect(r.out).not.toContain(ESC);
  });
});
