// tests/help-rewrap.test.ts — P12.5 slice 23: help rewraps to terminal
// width. Contract pinned here: piped output (no TTY, no COLUMNS) is
// byte-identical to the fixed layout; a TTY width or explicit COLUMNS
// rewraps global + per-command help so lines fit, tokens intact and in
// order, words never broken (a lone over-wide token overflows honestly).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { COMMAND_HELP, formatCommandHelp } from "../src/cli-help.ts";
import { HELP_MAX_WIDTH, HELP_MIN_WIDTH, terminalWidth, wrapHelpText } from "../src/cli-output.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function run(env: Record<string, string | undefined>, ...argv: string[]) {
  const merged: Record<string, string> = { ...(process.env as Record<string, string>) };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete merged[k];
    else merged[k] = v;
  }
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 60_000,
    env: merged,
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Token stream with whitespace collapsed; pipe-piece joins normalized. */
function norm(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/\| /g, "|");
}

function maxVisible(text: string): number {
  return Math.max(...text.split("\n").map((l) => [...l].length));
}

describe("terminalWidth", () => {
  test("TTY columns win, clamped to the readability band", () => {
    expect(terminalWidth({ isTTY: true, columns: 80 }, {})).toBe(80);
    expect(terminalWidth({ isTTY: true, columns: 40 }, {})).toBe(40);
    expect(terminalWidth({ isTTY: true, columns: 500 }, {})).toBe(HELP_MAX_WIDTH);
    expect(terminalWidth({ isTTY: true, columns: 10 }, {})).toBe(HELP_MIN_WIDTH);
  });

  test("pipe means no rewrap unless COLUMNS is explicitly set", () => {
    expect(terminalWidth({ isTTY: false, columns: 80 }, {})).toBeUndefined();
    expect(terminalWidth({}, {})).toBeUndefined();
    expect(terminalWidth({ isTTY: false }, { COLUMNS: "64" })).toBe(64);
    expect(terminalWidth({ isTTY: true, columns: 100 }, { COLUMNS: "64" })).toBe(100);
  });

  test("hostile widths never crash and never rewrap", () => {
    for (const bad of ["", "0", "-5", "abc", "8.5", "  ", "999999999999999999999"]) {
      const w = terminalWidth({ isTTY: false }, { COLUMNS: bad });
      expect(w === undefined || (w >= HELP_MIN_WIDTH && w <= HELP_MAX_WIDTH)).toBe(true);
    }
    expect(terminalWidth({ isTTY: true, columns: Number.NaN }, {})).toBeUndefined();
    expect(terminalWidth({ isTTY: true, columns: 0 }, {})).toBeUndefined();
  });
});

describe("wrapHelpText", () => {
  test("no width returns the text unchanged", () => {
    const text = "  ra run \"...\" [--model ID]  Headless full-dev";
    expect(wrapHelpText(text, undefined)).toBe(text);
    expect(wrapHelpText(text, Number.NaN)).toBe(text);
    expect(wrapHelpText(text, 0)).toBe(text);
  });

  test("lines that fit are kept verbatim, alignment included", () => {
    const text = "Usage:\n  ra help [command]          This help\n  ra version                 Print version";
    expect(wrapHelpText(text, 80)).toBe(text);
  });

  test("over-long lines reflow with hanging indent, tokens in order", () => {
    const text = "  ra run \"...\" [--model ID] [--max-turns N]  Headless full-dev (no TUI)";
    const out = wrapHelpText(text, 40);
    expect(maxVisible(out)).toBeLessThanOrEqual(40);
    expect(norm(out)).toBe(norm(text));
    expect(out.split("\n")[1]).toStartWith("      ");
  });

  test("pipe lists break after | instead of overflowing as one token", () => {
    const text = "  ra session list|show|fork|rewind|redo|import|export|delete  Sessions";
    const out = wrapHelpText(text, 40);
    expect(maxVisible(out)).toBeLessThanOrEqual(40);
    expect(norm(out)).toBe(norm(text));
  });

  test("a lone over-wide token stays whole and overflows honestly", () => {
    const token = "intelligence.memory.training_export_enabled";
    const out = wrapHelpText(`  note (${token}) end`, 40);
    expect(out).toContain(token);
    expect(norm(out)).toBe(norm(`  note (${token}) end`));
  });

  test("deep description-column indent reflows shallow at narrow width", () => {
    const text = `${" ".repeat(29)}External suites: humanevalplus | mbppplus | polyglot-py`;
    const out = wrapHelpText(text, 40);
    expect(maxVisible(out)).toBeLessThanOrEqual(40);
    expect(norm(out)).toBe(norm(text));
  });

  test("label lines hang under the label", () => {
    const text = "Usage: ra bench external <suite> --model <id> [--limit N] [--budget USD]";
    const out = wrapHelpText(text, 40);
    expect(maxVisible(out)).toBeLessThanOrEqual(40);
    expect(out.split("\n")[1]).toStartWith("       ");
    expect(norm(out)).toBe(norm(text));
  });

  test("hostile input: empty, blank lines, huge line, no trailing newline", () => {
    expect(wrapHelpText("", 40)).toBe("");
    expect(wrapHelpText("\n\n\n", 40)).toBe("\n\n\n");
    const huge = `  ${"word ".repeat(20_000).trim()}`;
    const out = wrapHelpText(huge, 80);
    expect(maxVisible(out)).toBeLessThanOrEqual(80);
    expect(norm(out)).toBe(norm(huge));
  });
});

describe("per-command help rewrap (all 75 commands)", () => {
  test("at 80 cols every command fits except lone unbreakable tokens", () => {
    for (const c of COMMAND_HELP) {
      const out = formatCommandHelp(c, 80);
      for (const line of out.split("\n")) {
        if ([...line].length > 80) {
          // Only honest overflow: a single token wider than the width.
          expect(line.trim().split(/\s+/).length).toBe(1);
        }
      }
      expect(norm(out)).toBe(norm(formatCommandHelp(c)));
    }
  });

  test("at 40 cols token stream is preserved for every command", () => {
    for (const c of COMMAND_HELP) {
      expect(norm(formatCommandHelp(c, 40))).toBe(norm(formatCommandHelp(c)));
    }
  });

  test("bench help (longest, 1,669-char line) fits 40/80/120", () => {
    const bench = COMMAND_HELP.find((c) => c.name === "bench")!;
    expect(maxVisible(formatCommandHelp(bench))).toBeGreaterThan(1000);
    for (const w of [40, 80, 120]) {
      expect(maxVisible(formatCommandHelp(bench, w))).toBeLessThanOrEqual(w);
    }
  });
});

describe("CLI surface", () => {
  test("piped --help is the fixed layout (no COLUMNS, no rewrap)", () => {
    const r = run({ COLUMNS: undefined }, "--help");
    expect(r.code).toBe(0);
    expect(maxVisible(r.out)).toBeGreaterThan(300); // the 356-char line survives piping
    expect(r.out).toContain("Usage:");
  });

  test("COLUMNS=40 rewraps global help to fit, exit 0", () => {
    const r = run({ COLUMNS: "40" }, "--help");
    expect(r.code).toBe(0);
    expect(maxVisible(r.out.trimEnd())).toBeLessThanOrEqual(40);
    expect(r.out).toContain("FEVERBUG");
    expect(norm(r.out)).toContain("ra run");
  });

  test("COLUMNS=80 rewraps per-command help (help bench)", () => {
    const r = run({ COLUMNS: "80" }, "help", "bench");
    expect(r.code).toBe(0);
    expect(maxVisible(r.out.trimEnd())).toBeLessThanOrEqual(80);
  });

  test("invalid COLUMNS falls back to fixed layout, never crashes", () => {
    const r = run({ COLUMNS: "banana" }, "--help");
    expect(r.code).toBe(0);
    expect(maxVisible(r.out)).toBeGreaterThan(300);
  });
});
