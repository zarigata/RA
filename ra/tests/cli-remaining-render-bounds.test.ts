import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boundCliText, CLI_PROSE_MAX } from "../src/cli-output.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("cli harness/legion/pack/hooks/skills + warm/update/trust render bounds (W1-m)", () => {
  test("normal values byte-identical, hostile capped named", () => {
    expect(boundCliText("bogus", "subcommand", "harness")).toBe("bogus");
    expect(boundCliText(H, "subcommand", "pack")).toContain("subcommand truncated in pack render: 100000 chars exceeds the 512-char cap");
    expect(boundCliText(H, "error", "skills", CLI_PROSE_MAX).length).toBeLessThan(2_200);
  });

  test("spawned hostile unknown-subcommand argv truncated (all five)", () => {
    for (const cmd of ["harness", "legion", "pack", "hooks", "skills"]) {
      const r = run(cmd, H);
      expect(r.code).not.toBe(0);
      expect(r.err.length).toBeLessThan(1_800);
      expect(r.err).toContain(`subcommand truncated in ${cmd} render: 100000 chars exceeds the 512-char cap`);
    }
  });

  test("spawned hostile flag/positional echoes truncated", () => {
    const a = run("harness", "ablate", "--variable", H, "--value", "1");
    expect(a.err.length).toBeLessThan(1_800);
    expect(a.err).toContain("variable truncated in harness ablate render");
    const l = run("legion", "run", "task", "--format", H);
    expect(l.err.length).toBeLessThan(1_800);
    expect(l.err).toContain("--format truncated in legion run render");
    const s = run("skills", "list", H);
    expect(s.err.length).toBeLessThan(1_800);
    expect(s.err).toContain("argument truncated in skills list render");
  });

  test("spawned normal echoes unchanged", () => {
    for (const cmd of ["harness", "legion", "pack", "hooks", "skills"])
      expect(run(cmd, "bogus").err).toContain(`ra ${cmd}: unknown subcommand 'bogus'`);
  });

  test("cli.ts wiring: catches + warm/update/trust bounded (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    for (const frag of [
      'boundCliText(r.model, "model", "warm")',
      'boundCliText(e instanceof Error ? e.message : e, "error", "warm", CLI_PROSE_MAX)',
      'boundCliText(dir, "dir", "trust", CLI_PROSE_MAX)',
      'boundCliText(status.error.message, "error", "update", CLI_PROSE_MAX)',
      'boundCliText((pull.stdout ?? "").trim(), "output", "update", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "harness", CLI_PROSE_MAX)',
      'boundCliText(e.message, "error", "harness audit", CLI_PROSE_MAX)',
      'boundCliText(target, "profile", "harness iterate")',
      'boundCliText(task, "task", "legion run", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "legion run", CLI_PROSE_MAX)',
      'boundCliText(pack.name, "pack", "pack proof")',
      'boundCliText(e instanceof Error ? e.message : e, "error", "pack", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "hooks", CLI_PROSE_MAX)',
      'boundCliText(refused.problem, "problem", "skills show", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "skills", CLI_PROSE_MAX)',
    ]) expect(cli).toContain(frag);
    for (const frag of [
      "unknown subcommand '${sub}'. Usage: ra harness",
      "unknown subcommand '${sub}'. Usage: ra legion",
      "unknown subcommand '${sub}'. Usage: ra pack",
      "unknown subcommand '${sub}'. Usage: ra hooks",
      "unknown subcommand '${sub}'. ${usage}",
      "warm failed: ${e instanceof Error",
      "workspace trusted: ${dir}",
      "git status could not run (${status.error.message})",
      "ra legion run: ${e instanceof Error",
      "unknown variable '${variable}'",
      "skill '${name}' refused: ${refused.problem}",
    ]) expect(cli).not.toContain(frag);
    // bare catches: workflow/again/run/task residual closed in cli-workflow-run-render-bounds
    expect(cli.split("console.error(e instanceof Error ? e.message : String(e));").length - 1).toBe(0);
  });
});
