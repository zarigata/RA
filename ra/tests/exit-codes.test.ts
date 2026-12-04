// tests/exit-codes.test.ts — P4.5 exit-code contract pins
// (docs/EXIT_CODES.md): 0 ok · 1 runtime · 2 usage · 3 config ·
// 4 provider/auth · 5 budget/denial · 130 SIGINT.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { EXIT, UsageError, BudgetError, classifyError } from "../src/exit-codes.ts";
import { ConfigError } from "../../anubis/src/config.ts";
import { HarnessWiringError } from "../src/harness/wiring.ts";
import { doctorExitCode, type DoctorCheck } from "../src/doctor.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("classifyError", () => {
  test("typed errors map to their contract codes", () => {
    expect(classifyError(new ConfigError("x"))).toBe(EXIT.CONFIG);
    expect(classifyError(new HarnessWiringError("x"))).toBe(EXIT.CONFIG);
    expect(classifyError(new UsageError("x"))).toBe(EXIT.USAGE);
    expect(classifyError(new BudgetError("x"))).toBe(EXIT.BUDGET);
  });

  test("legacy message shapes classify by contract class", () => {
    expect(classifyError(new Error("Usage: ra pack show <name>"))).toBe(EXIT.USAGE);
    expect(classifyError(new Error("Unknown swarm option: --nope"))).toBe(EXIT.USAGE);
    expect(classifyError(new Error("unknown pack 'nope' (known: mmorpg)"))).toBe(EXIT.USAGE);
    expect(classifyError(new Error("RA configuration not found: /x/ra.json"))).toBe(EXIT.CONFIG);
    expect(classifyError(new Error("Mixture estimate $0.50 exceeds budget $0.10"))).toBe(EXIT.BUDGET);
    expect(classifyError(new Error("provider returned 401 unauthorized"))).toBe(EXIT.PROVIDER);
    expect(classifyError(new Error("connect ECONNREFUSED 127.0.0.1:11434"))).toBe(EXIT.PROVIDER);
    expect(classifyError(new Error("something entirely different"))).toBe(EXIT.RUNTIME);
  });
});

describe("doctorExitCode (worst severity wins)", () => {
  const check = (id: string, status: DoctorCheck["status"]): DoctorCheck => ({ id, name: id, status });
  test("config outranks provider outranks runtime", () => {
    expect(doctorExitCode([check("runtime.bun", "pass")])).toBe(0);
    expect(doctorExitCode([check("runtime.bun", "fail")])).toBe(1);
    expect(doctorExitCode([check("runtime.bun", "fail"), check("network.ollama-small", "fail")])).toBe(4);
    expect(doctorExitCode([check("network.ollama-small", "fail"), check("config.valid", "fail")])).toBe(3);
    expect(doctorExitCode([check("auth.ollama-api-key", "info")])).toBe(0);
  });
});

describe("CLI exit codes (spawned)", () => {
  test("unknown command → 2 with suggestion", () => {
    const r = run("sessons");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Did you mean 'ra sessions'");
  });

  test("unknown help topic → 2", () => {
    expect(run("help", "rn").code).toBe(2);
  });

  test("usage errors → 2 across commands", () => {
    expect(run("completions", "tcsh").code).toBe(2);
    expect(run("harness", "show").code).toBe(2);
    expect(run("harness", "bogus").code).toBe(2);
    expect(run("pack", "show").code).toBe(2);
    expect(run("pack", "show", "nope-pack").code).toBe(2);
    expect(run("pack", "bogus").code).toBe(2);
    expect(run("run").code).toBe(2);
    expect(run("lang", "xx").code).toBe(2);
    expect(run("diff").code).toBe(2);
    expect(run("config", "bogus").code).toBe(2);
  });

  test("success paths stay 0", () => {
    expect(run("--help").code).toBe(0);
    expect(run("version").code).toBe(0);
    expect(run("harness", "list").code).toBe(0);
    expect(run("config", "path").code).toBe(0);
    expect(run("config", "validate").code).toBe(0);
  });

  test("doctor process exit matches its JSON exitCode", () => {
    const r = run("doctor", "--json");
    const data = JSON.parse(r.out);
    expect(r.code).toBe(data.exitCode);
    expect([0, 1, 3, 4]).toContain(r.code);
    expect(data.checks.some((c: DoctorCheck) => c.id === "config.valid")).toBe(true);
  });

  test("interactive mode without a TTY → 2", () => {
    const r = run();
    expect(r.code).toBe(2);
    expect(r.err).toContain("needs a terminal");
  });
});
