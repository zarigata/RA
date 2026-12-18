// tests/cli-help.test.ts — P4.5 CLI fixes: per-command help registry
// (drift-guarded against cli.ts dispatch), did-you-mean, shell completions,
// and --json coverage for status/sessions/cost/doctor.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMAND_GROUPS, COMMAND_HELP, COMMAND_NAMES, COMMAND_SUBCOMMANDS, commandsByGroup, didYouMean, formatCommandHelp, subcommandsFor } from "../src/cli-help.ts";
import { forceNoColor, noColorForced, stripAnsi } from "../src/cli-output.ts";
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
    // Isolated temp-HOME store (2026-12-18): the real store reached
    // 6,454 sessions / 1.24 MB of JSON, over spawnSync's 1 MB maxBuffer
    // — the spawn was killed (status null) and this test failed on
    // any well-used machine. Seed transcript bodies so the
    // metadata-only assertion still has something to exclude.
    const home = mkdtempSync(join(tmpdir(), "ra-cli-help-sess-"));
    try {
      const dir = join(home, ".ra", "sessions");
      mkdirSync(dir, { recursive: true });
      for (let i = 1; i <= 3; i++) {
        writeFileSync(join(dir, `sess-${i}.json`), JSON.stringify({
          id: `sess-${i}`,
          cwd: `/tmp/proj-${i}`,
          messages: [{ role: "user", content: `transcript body ${i}`, ts: 1 }],
          simpleMode: false,
          created: 1_000 + i,
          updated: 2_000 + i,
          modelOverride: `model-${i}`,
        }));
      }
      const spawned = spawnSync(process.execPath, [CLI, "sessions", "--json"], {
        encoding: "utf-8",
        timeout: 60_000,
        env: { ...process.env, HOME: home },
      });
      expect(spawned.status).toBe(0);
      const out = spawned.stdout ?? "";
      expect(out).not.toContain('"content"');
      expect(out).not.toContain("transcript body");
      const body = JSON.parse(out);
      expect(Array.isArray(body.sessions)).toBe(true);
      expect(body.sessions.length).toBe(3);
      expect(body.total).toBe(3);
      for (const s of body.sessions) {
        expect(Object.keys(s).sort()).toEqual(["created", "cwd", "id", "messages", "model", "status"]);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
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

describe("command grouping (P5.4)", () => {
  test("every command carries a valid group; groups cover the registry exactly", () => {
    for (const c of COMMAND_HELP) expect(COMMAND_GROUPS).toContain(c.group);
    const grouped = commandsByGroup();
    expect(grouped.map((g) => g.group)).toEqual(["Run", "Inspect", "Configure", "Extend", "Bench"]);
    expect(grouped.flatMap((g) => g.commands.map((c) => c.name)).sort()).toEqual([...COMMAND_NAMES].sort());
    for (const g of grouped) expect(g.commands.length).toBeGreaterThan(0);
  });

  test("anchor assignments: run/moa in Run, doctor in Inspect, config in Configure, pack in Extend, bench in Bench", () => {
    const groupOf = (n: string) => COMMAND_HELP.find((c) => c.name === n)?.group;
    expect(groupOf("run")).toBe("Run");
    expect(groupOf("moa")).toBe("Run");
    expect(groupOf("doctor")).toBe("Inspect");
    expect(groupOf("config")).toBe("Configure");
    expect(groupOf("pack")).toBe("Extend");
    expect(groupOf("bench")).toBe("Bench");
  });

  test("global help renders the groups in order, commands under their group", () => {
    const help = run("help").out;
    const idx = ["\nRun:\n", "\nInspect:\n", "\nConfigure:\n", "\nExtend:\n", "\nBench:\n"].map((h) => help.indexOf(h));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    const runSection = help.slice(idx[0], idx[1]);
    expect(runSection).toContain("ra run ");
    expect(runSection).not.toContain("ra doctor ");
    const benchSection = help.slice(idx[4]);
    expect(benchSection).toContain("ra bench ");
  });

  test("per-command help names its group", () => {
    expect(formatCommandHelp(COMMAND_HELP.find((c) => c.name === "doctor")!)).toContain("Group: Inspect");
    expect(run("help", "bench").out).toContain("Group: Bench");
  });
});

describe("doctor --no-color (P5.4)", () => {
  test("forceNoColor wraps both streams; stripping removes escapes", () => {
    forceNoColor();
    expect(noColorForced()).toBe(true);
    expect(stripAnsi("\x1b[31mred\x1b[0m")).toBe("red");
  });

  test("ra doctor --no-color is accepted, exits per contract, emits no ESC bytes", () => {
    const r = run("doctor", "--no-color", "--summary");
    expect([0, 1, 3, 4]).toContain(r.code); // worst-severity contract, never usage/config-crash
    expect(r.out).not.toContain("\x1b[");
    expect(r.out.length).toBeGreaterThan(0);
  });

  test("doctor help documents --no-color", () => {
    expect(run("help", "doctor").out).toContain("--no-color");
  });
});

describe("subcommand registry + completions (P9 onboarding)", () => {
  test("registry keys are real commands; values are unique shell-safe words named in usage", () => {
    for (const [name, subs] of Object.entries(COMMAND_SUBCOMMANDS)) {
      expect(COMMAND_NAMES).toContain(name);
      expect(subs.length).toBeGreaterThan(0);
      expect(new Set(subs).size).toBe(subs.length);
      const usage = COMMAND_HELP.find((c) => c.name === name)!.usage;
      for (const sub of subs) {
        expect(sub).toMatch(/^[a-z][a-z0-9-]*$/);
        expect(usage).toMatch(new RegExp(`(^|[| ])${sub}($|[| <\\[])`));
      }
    }
    expect(subcommandsFor("no-such-command")).toEqual([]);
    expect(subcommandsFor("daemon")).toEqual([]);
  });

  test("usage pipe-lists and registry name exactly the same subcommands", () => {
    // Parse `ra <cmd> a|b <x>|c [--flag]` usage forms (bracket/angle
    // groups stripped so `<path|https-url>` cannot fake a subcommand).
    // Repeat forms (`ra auth login … | ra auth list`) are covered by
    // the usage-contains pin above plus explicit pins below.
    for (const c of COMMAND_HELP) {
      if (c.usage.includes(" | ra ")) continue;
      const stripped = c.usage.replace(/\[[^\]]*\]/g, " ").replace(/<[^>]*>/g, " ").replace(/\([^)]*\)/g, " ")
        .replace(/--[a-z-]+ [a-z-]+(\|[a-z-]+)+/g, " "); // flag value lists (--suite tb|pro) are not subcommands
      const rest = stripped.replace(new RegExp(`^ra ${c.name} ?`), "");
      if (!rest.includes("|")) continue;
      const parsed = new Set(
        rest.split("|").map((seg) => seg.trim().split(/\s+/)[0] ?? "").filter((w) => /^[a-z][a-z0-9-]*$/.test(w)),
      );
      expect({ name: c.name, subs: [...parsed].sort() }).toEqual({ name: c.name, subs: [...subcommandsFor(c.name)].sort() });
    }
  });

  test("skills help documents the full lifecycle incl. import/remove", () => {
    expect(subcommandsFor("skills")).toEqual(["list", "show", "run", "new", "import", "remove"]);
    const help = formatCommandHelp(COMMAND_HELP.find((c) => c.name === "skills")!);
    for (const needle of ["import <path|https-url>", "remove <name>", "--project", "--force", "--yes", "ra skills import", "ra skills remove"]) {
      expect(help).toContain(needle);
    }
    expect(run("help", "skills").out).toContain("import");
    expect(subcommandsFor("swarm")).toEqual(["run", "list", "status", "apply", "help"]);
    expect(subcommandsFor("auth")).toEqual(["login", "list"]);
    expect(subcommandsFor("workflow")).toContain("runs");
  });

  test("every shell script offers every registered subcommand", () => {
    const bash = generateCompletions("bash")!;
    const zsh = generateCompletions("zsh")!;
    const fish = generateCompletions("fish")!;
    const ps = generateCompletions("powershell")!;
    for (const [name, subs] of Object.entries(COMMAND_SUBCOMMANDS)) {
      for (const sub of subs) {
        expect(fish).toContain(`-a ${sub} -d "${name} ${sub}"`);
        expect(ps).toContain(`'${name}' = @(`);
        expect(ps).toContain(`'${sub}'`);
      }
      expect(bash).toContain(subs.join(" "));
      expect(zsh).toContain(`1:subcommand:(${subs.join(" ")})`);
    }
    // Second word only: bash gates subcommands on COMP_CWORD 2.
    expect(bash).toContain('if [ "$COMP_CWORD" -eq 2 ]');
    expect(ps).toContain("$subcommands");
    expect(generateCompletions("tcsh")).toBeNull();
    expect(generateCompletions("")).toBeNull();
  });
});
