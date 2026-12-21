// tests/cli-fuzz-w2.test.ts — W2 reliability sweep: CLI fuzz pins.
//
// Every `ra` subcommand is probed with --help, bad flags, missing
// required args and garbage values. Contract (docs/EXIT_CODES.md):
// usage problems exit 2, name the fix, and never print a stack
// trace. Each case here failed on the pre-sweep CLI (silently
// ignored flags, NaN budgets, stack traces, servers started on
// garbage ports) — these pins fail on the old behaviour.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT, UsageError, classifyError } from "../src/exit-codes.ts";
import { parseMoaArgs, withMoaTimeout } from "../src/moa/layers.ts";
import { pluginsCommand, PLUGINS_HELP } from "../src/commands/plugins.ts";
import { sandboxCommand } from "../src/commands/sandbox.ts";
import { swarmCommand } from "../src/commands/teams.ts";
import { scaffoldAgent } from "../src/agents/catalog.ts";
import { runConfigCommand } from "../src/config-cli.ts";
import { runIntelligenceCommand } from "../src/intelligence-cli.ts";
import { runExperienceCommand } from "../src/experience-cli.ts";
import { ExperienceStore } from "../src/experience-store.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const HOME = tmpTracker.dir("ra-w2-home-");
const CWD = tmpTracker.dir("ra-w2-cwd-");

function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 30_000,
    cwd: CWD,
    env: { ...process.env, HOME, FEVERDREAM_TOKEN: "" },
  });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

const STACK_RE = /^\s+at\s+\S+.*:\d+:\d+/m;

function expectUsage(argv: string[], fixHint?: RegExp) {
  const r = run(...argv);
  expect(r.code, `ra ${argv.join(" ")} → ${r.out.slice(0, 300)}`).toBe(EXIT.USAGE);
  expect(r.out).not.toMatch(STACK_RE);
  if (fixHint) expect(r.out).toMatch(fixHint);
  return r;
}

describe("CLI fuzz: --help reaches every command (no misparse, no stack)", () => {
  test("lang --help and plugins --help print help, exit 0", () => {
    for (const cmd of ["lang", "plugins", "run", "legion", "daemon", "web", "moa"]) {
      const r = run(cmd, "--help");
      expect(r.code, `ra ${cmd} --help`).toBe(0);
      expect(r.out).not.toMatch(STACK_RE);
    }
    expect(run("lang", "--help").out).toContain("ra lang");
    expect(run("plugins", "--help").out).toContain("ra plugins");
  });

  test("plugins help carries no source-line artifact", () => {
    expect(PLUGINS_HELP).not.toContain("10|");
    expect(PLUGINS_HELP).toContain("ra plugins import <name> --with-hooks");
  });
});

describe("CLI fuzz: unknown flags are usage errors everywhere", () => {
  const commands = [
    "version", "splash", "run", "task", "agents", "moa", "team", "swarm", "sandbox",
    "harness", "eval", "doctor", "selfcheck", "setup", "config", "status", "sessions",
    "cost", "usage", "intelligence", "experience", "provider", "catalog", "daemon",
    "web", "legion", "pack", "hooks", "workflow", "ide", "benchmark", "bench", "undo",
    "checkpoints", "diff", "export", "plugins", "completions", "lang", "home", "palette",
    "roles", "last", "history", "result", "lane", "intent", "prefer", "files", "again",
    "summary", "timings", "show", "verify", "env", "ping", "which", "lanes", "providers",
    "models", "init", "demo", "warm",
  ];
  test("every subcommand rejects --definitely-bad-flag-xyz with exit 2 + usage", () => {
    for (const cmd of commands) {
      const r = run(cmd, "--definitely-bad-flag-xyz");
      expect(r.code, `ra ${cmd} --definitely-bad-flag-xyz → ${r.out.slice(0, 200)}`).toBe(EXIT.USAGE);
      expect(r.out).not.toMatch(STACK_RE);
    }
  }, 120_000);
});

describe("CLI fuzz: missing values and garbage values name the fix", () => {
  test("missing flag values → 2", () => {
    expectUsage(["run", "x", "--cwd"], /--cwd needs a value/);
    expectUsage(["run", "x", "--cwd", "--json"], /--cwd needs a value/);
    expectUsage(["sessions", "--kill"], /--kill needs a value/);
    expectUsage(["sessions", "--switch"], /--switch needs a value/);
    expectUsage(["usage", "--lane"], /--lane needs a value/);
    expectUsage(["doctor", "--category"], /--category needs a value/);
    expectUsage(["legion", "run", "x", "--pack"], /--pack needs a value/);
    expectUsage(["legion", "run", "x", "--cwd"], /--cwd needs a value/);
    expectUsage(["export", "--out"], /--out needs a value/);
    expectUsage(["status", "--cwd"], /--cwd needs a value/);
    expectUsage(["warm", "--model"], /--model needs a value/);
    expectUsage(["eval", "--model"], /--model needs a value/);
    expectUsage(["--task"], /--task needs a value/);
    expectUsage(["--remote"], /--remote needs a value/);
  }, 60_000);

  test("garbage numeric values → 2 (never NaN-ignored)", () => {
    expectUsage(["moa", "x", "--budget", "abc"], /--budget needs a USD amount/);
    expectUsage(["moa", "x", "--concurrency", "abc"], /--concurrency needs a positive integer/);
    expectUsage(["moa", "x", "--layers", "-5"], /--layers needs a positive integer/);
    expectUsage(["moa", "x", "--timeout", "abc"], /--timeout needs seconds > 0/);
    expectUsage(["daemon", "--port", "abc"], /--port needs a port 1-65535/);
    expectUsage(["daemon", "--port", "99999"], /--port needs a port 1-65535/);
    expectUsage(["web", "--port", "abc", "--no-open"], /--port needs a port 1-65535/);
    expectUsage(["legion", "run", "x", "--port", "abc"], /--port needs a port 1-65535/);
    expectUsage(["intelligence", "hardware", "--params", "abc"], /--params needs a positive number/);
    expectUsage(["intelligence", "hardware", "--params"], /--params needs a value/);
    expectUsage(["intelligence", "hardware", "--quant", "7"], /--quant must be 4, 8 or 16/);
  }, 60_000);

  test("stray positionals and bad subcommands → 2", () => {
    expectUsage(["completions", "bash", "extra"], /unexpected argument/);
    expectUsage(["lang", "en", "extra"], /unexpected argument/);
    expectUsage(["bench", "run"], /--suite is required/);
    expectUsage(["pack", "validate", "nope-xyz"], /unknown pack 'nope-xyz'/);
    expectUsage(["workflow", "validate", "nope-xyz"], /unknown workflow 'nope-xyz'/);
    expectUsage(["legion", "run", "--cwd", CWD], /Usage: ra legion run/);
    expectUsage(["task", "--bogus"], /unknown flag/);
    expectUsage(["--remote", "not a url"], /--remote needs an http\(s\) daemon URL/);
    expectUsage(["sandbox", "bogus"], /unknown sandbox action/);
    expectUsage(["sandbox", "exec"], /needs a command after --/);
    expectUsage(["swarm", "bogus"], /unknown swarm action/);
    expectUsage(["agents", "new", "../evil"], /invalid agent name/);
  }, 60_000);

  test("legion --live + --recorded conflict → 2", () => {
    expectUsage(["legion", "run", "x", "--live", "--recorded"], /conflict/);
  });
});

describe("CLI fuzz: unit pins on the parsers behind the commands", () => {
  test("parseMoaArgs rejects garbage numerics with UsageError", () => {
    expect(() => parseMoaArgs(["--budget", "abc"])).toThrow(UsageError);
    expect(() => parseMoaArgs(["--concurrency", "0"])).toThrow(UsageError);
    expect(() => parseMoaArgs(["--layers", "-1"])).toThrow(UsageError);
    expect(() => parseMoaArgs(["--budget"])).toThrow(UsageError);
    expect(parseMoaArgs(["--budget", "0.50", "--layers", "2"])).toMatchObject({ budget: "0.50", layers: "2" });
    expect(() => withMoaTimeout({}, "abc")).toThrow(UsageError);
    expect(classifyError(new UsageError("x"))).toBe(EXIT.USAGE);
  });

  test("pluginsCommand: unknown action is UsageError, missing entry is clean code 1", () => {
    expect(() => pluginsCommand(["bogus"], { home: HOME })).toThrow(UsageError);
    expect(() => pluginsCommand(["import"], { home: HOME })).toThrow(UsageError);
    const missing = pluginsCommand(["import", "no-such-entry-xyz"], { home: HOME });
    expect(missing.code).toBe(1);
    expect(missing.text).toContain("No detected entry named");
  });

  test("sandboxCommand validates --mode/--network values", async () => {
    const cfg = {} as Parameters<typeof sandboxCommand>[2];
    await expect(sandboxCommand(["exec", "--mode", "yolo", "--", "true"], CWD, cfg)).rejects.toThrow(UsageError);
    await expect(sandboxCommand(["exec", "--network", "maybe", "--", "true"], CWD, cfg)).rejects.toThrow(UsageError);
    await expect(sandboxCommand(["bogus"], CWD, cfg)).rejects.toThrow(UsageError);
  });

  test("swarmCommand validates concurrency and tasks file", async () => {
    const cfg = {} as Parameters<typeof swarmCommand>[2];
    await expect(swarmCommand(["run", "tasks.json", "--concurrency", "abc"], CWD, cfg)).rejects.toThrow(UsageError);
    await expect(swarmCommand(["run", "missing-tasks.json"], CWD, cfg)).rejects.toThrow(/tasks file not found/);
    await expect(swarmCommand(["bogus"], CWD, cfg)).rejects.toThrow(UsageError);
  });

  test("scaffoldAgent rejects traversal names with UsageError", () => {
    expect(() => scaffoldAgent("../evil", { cwd: CWD })).toThrow(UsageError);
    expect(() => scaffoldAgent("a/b", { cwd: CWD })).toThrow(UsageError);
  });

  test("config command: unknown flag / missing value / stray positional → 2", () => {
    const root = join(import.meta.dir, "..", "..", "anubis");
    expect(runConfigCommand(["--bogus"], { root, cwd: CWD }).code).toBe(EXIT.USAGE);
    expect(runConfigCommand(["show", "--cwd"], { root, cwd: CWD }).code).toBe(EXIT.USAGE);
    expect(runConfigCommand(["show", "extra"], { root, cwd: CWD }).code).toBe(EXIT.USAGE);
    expect(runConfigCommand(["edit", "model", "x", "extra"], { root, cwd: CWD }).code).toBe(EXIT.USAGE);
  });

  test("intelligence command: hardware flags validate + stay hardware-only", () => {
    expect(runIntelligenceCommand(["hardware", "--params", "abc"]).code).toBe(EXIT.USAGE);
    expect(runIntelligenceCommand(["show", "--params", "7"]).code).toBe(EXIT.USAGE);
    expect(runIntelligenceCommand(["--bogus"]).code).toBe(EXIT.USAGE);
    expect(runIntelligenceCommand(["hardware", "--params", "7", "--quant", "4"]).code).toBe(EXIT.OK);
  });

  test("experience command: misapplied flags → 2, unknown id → 1 (not-found)", () => {
    const store = new ExperienceStore(join(HOME, "exp.jsonl"));
    expect(runExperienceCommand(["show", "--class", "x"], { store }).code).toBe(EXIT.USAGE);
    expect(runExperienceCommand(["list", "--out", "x"], { store }).code).toBe(EXIT.USAGE);
    expect(runExperienceCommand(["--bogus"], { store }).code).toBe(EXIT.USAGE);
    expect(runExperienceCommand(["show", "exp-missing"], { store }).code).toBe(EXIT.RUNTIME);
  });
});
