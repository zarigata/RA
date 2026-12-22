import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("cli workflow/again/run/task + security/catalog render bounds (W1-m)", () => {
  test("spawned hostile unknown-subcommand argv truncated", () => {
    for (const cmd of ["workflow", "security"]) {
      const r = run(cmd, H);
      expect(r.code).not.toBe(0);
      expect(r.err.length).toBeLessThan(1_800);
      expect(r.err).toContain(`subcommand truncated in ${cmd} render: 100000 chars exceeds the 512-char cap`);
    }
  });

  test("spawned hostile run flag echoes truncated", () => {
    const cases: [string[], string][] = [
      [["run", "task", "--max-turns", H], "--max-turns truncated in run render"],
      [["run", "task", "--format", H], "--format truncated in run render"],
      [["run", "task", "--effort", H], "--effort truncated in run render"],
      [["run", "task", "--model", H], "model truncated in run render"],
      [["lang", H], "language truncated in lang render"],
      [["doctor", "--category", H], "--category truncated in doctor render"],
      [["usage", "--lane", H], "--lane truncated in usage render"],
    ];
    for (const [argv, frag] of cases) {
      const r = run(...argv);
      expect(r.code).not.toBe(0);
      expect(r.err.length).toBeLessThan(2_600);
      expect(r.err).toContain(frag);
    }
  });

  test("spawned normal echoes unchanged", () => {
    expect(run("workflow", "bogus").err).toContain("ra workflow: unknown subcommand 'bogus'");
    expect(run("security", "bogus").err).toContain("ra security: unknown subcommand 'bogus'");
    expect(run("run", "task", "--max-turns", "nope").err).toContain("(got 'nope')");
  });

  test("cli.ts wiring: bare catches gone, remaining surfaces bounded (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    // all four former bare catches (workflow/again/run/task) now bounded
    expect(cli.split("console.error(e instanceof Error ? e.message : String(e));").length - 1).toBe(0);
    for (const frag of [
      'boundCliText(e instanceof Error ? e.message : e, "error", "workflow", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "again", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "run", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "task", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "catalog", CLI_PROSE_MAX)',
      'boundCliText(e.message, "error", "security scan-history", CLI_PROSE_MAX)',
      'boundCliText(cwd, "cwd", "again", CLI_PROSE_MAX)',
      'boundCliText(m, "progress", "workflow run", CLI_PROSE_MAX)',
      'boundCliText(denial, "denial", "run", CLI_PROSE_MAX)',
      'boundCliText(err instanceof Error ? err.message : err, "error", "fatal", CLI_PROSE_MAX)',
    ]) expect(cli).toContain(frag);
    for (const frag of [
      "unknown subcommand '${sub}'. Usage: ra workflow",
      "unknown subcommand '${positionals[0]",
      "again → ${cwd}",
      "approval denied — ${denial}",
      "unknown --format '${formatArg}'",
    ]) expect(cli).not.toContain(frag);
  });
});
