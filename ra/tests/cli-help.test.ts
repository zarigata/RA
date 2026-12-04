// tests/cli-help.test.ts — P4.5 CLI fixes: per-command help registry
// (drift-guarded against cli.ts dispatch), did-you-mean, shell completions,
// and --json coverage for status/sessions/cost/doctor.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_HELP, COMMAND_NAMES, didYouMean, formatCommandHelp } from "../src/cli-help.ts";
import { generateCompletions } from "../src/completions.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Subcommand names cli.ts dispatches on (same extraction as help-drift). */
function dispatchedSubcommands(source: string): Set<string> {
  const out = new Set<string>();
  for (const m of source.matchAll(/args\[0\] === "([a-z][a-z0-9-]*)"/g)) out.add(m[1]!);
  for (const m of source.matchAll(/\[("([a-z-]+)"(?:, ?"[a-z-]+")*)\]\.includes\(args\[0\]\)/g)) {
    for (const q of m[1]!.matchAll(/"([a-z-]+)"/g)) out.add(q[1]!);
  }
  return out;
}

describe("help registry drift guard", () => {
  test("registry and cli.ts dispatch name exactly the same commands", () => {
    const dispatched = dispatchedSubcommands(readFileSync(CLI, "utf-8"));
    expect(new Set(COMMAND_NAMES)).toEqual(dispatched);
  });

  test("every entry has a summary, usage, and renders", () => {
    for (const c of COMMAND_HELP) {
      expect(c.summary.length).toBeGreaterThan(3);
      expect(c.usage.startsWith("ra ")).toBe(true);
      expect(formatCommandHelp(c)).toContain(`ra ${c.name} —`);
      expect(formatCommandHelp(c)).toContain("Usage:");
    }
  });

  test("major commands document their flags", () => {
    for (const name of ["run", "moa", "harness", "doctor", "daemon", "bench"]) {
      const c = COMMAND_HELP.find((x) => x.name === name)!;
      expect(c.flags?.length ?? 0).toBeGreaterThan(0);
    }
  });
});

describe("per-command help", () => {
  test("ra help <cmd> prints the topic, not global help", () => {
    const r = run("help", "run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("ra run —");
    expect(r.out).toContain("--verify");
    expect(r.out).not.toContain("ra swarm help");
  });

  test("ra <cmd> --help prints the topic", () => {
    const r = run("harness", "--help");
    expect(r.code).toBe(0);
    expect(r.out).toContain("ra harness —");
    expect(r.out).toContain("smoke");
  });

  test("bare --help stays global; unknown topic exits 2 (usage) with a suggestion", () => {
    expect(run("--help").out).toContain("Usage:");
    const bad = run("help", "rn");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("Did you mean 'ra run'");
  });

  test("unknown command suggests the nearest match", () => {
    const r = run("sessons");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Did you mean 'ra sessions'");
    expect(didYouMean("zzzzzz")).toBeUndefined();
    expect(didYouMean("doctr")).toBe("doctor");
  });
});

describe("shell completions", () => {
  test("bash/zsh/fish scripts cover every command and key flags", () => {
    const bash = generateCompletions("bash")!;
    expect(bash).toContain("complete -F _ra ra");
    for (const name of COMMAND_NAMES) expect(bash).toContain(name);
    expect(bash).toContain("--verify");

    const zsh = generateCompletions("zsh")!;
    expect(zsh.startsWith("#compdef ra")).toBe(true);
    for (const name of COMMAND_NAMES) expect(zsh).toContain(name);

    const fish = generateCompletions("fish")!;
    expect(fish).toContain("complete -c ra");
    for (const name of COMMAND_NAMES) expect(fish).toContain(`-a ${name}`);
  });

  test("CLI prints scripts and rejects unknown shells", () => {
    expect(run("completions", "bash").code).toBe(0);
    expect(run("completions", "zsh").out).toContain("#compdef ra");
    const bad = run("completions", "tcsh");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("bash|zsh|fish");
    expect(generateCompletions("tcsh")).toBeNull();
  });
});

describe("--json coverage", () => {
  test("status --json is a structured snapshot", () => {
    const r = run("status", "--json");
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out);
    expect(body.command).toBe("status");
    expect(body.ok).toBe(true);
    expect("model" in body && "small" in body && "profile" in body).toBe(true);
    expect(Array.isArray(body.usage)).toBe(true);
  });

  test("sessions --json is metadata only (no transcript bodies)", () => {
    const r = run("sessions", "--json");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('"content"');
    const body = JSON.parse(r.out);
    expect(Array.isArray(body.sessions)).toBe(true);
    for (const s of body.sessions) {
      expect(Object.keys(s).sort()).toEqual(["created", "cwd", "id", "messages", "model", "status"]);
    }
  });

  test("cost --json reports per-model rows", () => {
    const r = run("cost", "--json");
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out);
    expect(body.command).toBe("cost");
    expect(Array.isArray(body.models)).toBe(true);
  });

  test("doctor --json carries stable check IDs and no secrets", () => {
    const r = run("doctor", "--json");
    const body = JSON.parse(r.out);
    expect(typeof body.ok).toBe("boolean");
    expect(body.exitCode).toBe(r.code);
    const ids = body.checks.map((c: { id: string }) => c.id);
    expect(ids).toContain("runtime.bun");
    expect(ids).toContain("config.ra-json");
    for (const c of body.checks) expect(["pass", "fail", "info"]).toContain(c.status);
    expect(r.out).not.toMatch(/sk-[a-z0-9]/i);
  });
});
