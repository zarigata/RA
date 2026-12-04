// P4.7 pack tests: schema validation (loud, named), arg substitution
// safety, read-only enforcement, the Legion bridge, and the CLI
// surface. Negative controls pin that malformed packs and smuggled
// args fail before anything spawns.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findPack,
  loadPacks,
  packRoot,
  packToLegionConfig,
  readOnlyTaskErrors,
  runPackTool,
  substituteArgs,
  validatePack,
  type ProjectPack,
} from "../src/packs/pack.ts";

const REPO = join(import.meta.dir, "..", "..");

function validPackRaw(): Record<string, unknown> {
  return {
    name: "demo",
    version: 1,
    description: "demo pack",
    root: "~/workspace/projects/demo",
    languages: ["gdscript"],
    lead: { roleTiers: { builder: ["code-specialized"] }, maxSubagents: 32 },
    tools: [
      { name: "git-head", command: ["git", "rev-parse", "HEAD"], class: "read" },
      {
        name: "suite",
        command: ["godot", "-s", "res://tests/{suite}"],
        class: "write",
        args: { suite: { pattern: "test_[a-z0-9_]+\\.gd" } },
      },
    ],
    suites: {
      scoped: [{ name: "one", command: ["godot", "-s", "res://tests/test_a.gd"], class: "write" }],
      battery: { name: "battery", command: ["bash", "tests/run_battery.sh"], class: "write" },
    },
    claims: { recordDir: "~/claims", scopeRule: "disjoint parallel" },
    conventions: { scopedWhileIterating: true, fullBatteryBeforeClose: true, notes: [] },
  };
}

describe("shipped packs", () => {
  test("all three fleet packs load and validate", () => {
    const { packs, failures } = loadPacks(join(REPO, "packs"));
    expect(failures).toEqual([]);
    expect(packs.map((p) => p.name).sort()).toEqual(["fuse-racers", "mmorpg", "zaryville"]);
    for (const p of packs) {
      expect(p.tools.some((t) => t.class === "read")).toBe(true);
      expect(p.suites.scoped.length).toBeGreaterThan(0);
      expect(p.suites.battery.class).toBe("write");
      expect(packRoot(p)).toContain("workspace/projects");
    }
  });

  test("findPack resolves by name and rejects unknown names loudly", () => {
    expect(findPack("mmorpg", join(REPO, "packs")).suites.battery.name).toBe("battery");
    expect(() => findPack("nope", join(REPO, "packs"))).toThrow(/unknown pack 'nope'/);
  });
});

describe("validatePack negative controls", () => {
  test("a valid pack passes with no errors", () => {
    const { pack, errors } = validatePack(validPackRaw());
    expect(errors).toEqual([]);
    expect(pack?.name).toBe("demo");
  });

  test("a suite claiming read class is rejected (test execution is never read-only)", () => {
    const raw = validPackRaw();
    (raw.suites as Record<string, unknown>).battery = { name: "battery", command: ["bash", "x.sh"], class: "read" };
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("pack.suites.battery.class") && e.includes("never read-only"))).toBe(true);
  });

  test("undeclared placeholder, unused arg, and bad regex are named", () => {
    const raw = validPackRaw();
    (raw.tools as Record<string, unknown>[])[1] = {
      name: "suite",
      command: ["godot", "-s", "res://tests/{suite}", "{extra}"],
      class: "write",
      args: { suite: { pattern: "test_[a-z]+\\.gd" }, unused: { pattern: "[a-z]+" }, broken: { pattern: "([" } },
    };
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("placeholder {extra} is not declared"))).toBe(true);
    expect(errors.some((e) => e.includes("args.unused") && e.includes("never used"))).toBe(true);
    expect(errors.some((e) => e.includes("args.broken.pattern") && e.includes("not a valid regex"))).toBe(true);
  });

  test("cwd escaping the pack root is rejected", () => {
    const raw = validPackRaw();
    (raw.tools as Record<string, unknown>[])[0] = { name: "git-head", command: ["git", "rev-parse", "HEAD"], class: "read", cwd: "../elsewhere" };
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("escapes the pack root"))).toBe(true);
  });

  test("duplicate tool names, unknown roles/tiers, and cap breaches are named", () => {
    const raw = validPackRaw();
    (raw.tools as unknown[]).push({ name: "git-head", command: ["git", "log"], class: "read" });
    (raw.lead as Record<string, unknown>).roleTiers = { wizard: ["mid-cloud"], builder: ["platinum"] };
    (raw.lead as Record<string, unknown>).maxSubagents = 256;
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("duplicate tool name 'git-head'"))).toBe(true);
    expect(errors.some((e) => e.includes("roleTiers.wizard") && e.includes("unknown role"))).toBe(true);
    expect(errors.some((e) => e.includes("roleTiers.builder"))).toBe(true);
    expect(errors.some((e) => e.includes("hard-capped at 128"))).toBe(true);
  });

  test("missing battery and missing claims are named", () => {
    const raw = validPackRaw();
    delete (raw.suites as Record<string, unknown>).battery;
    raw.claims = {};
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("pack.suites.battery"))).toBe(true);
    expect(errors.some((e) => e.includes("pack.claims.recordDir"))).toBe(true);
  });
});

describe("substituteArgs", () => {
  const tool = {
    name: "suite",
    command: ["godot", "-s", "res://tests/{suite}"],
    class: "write" as const,
    args: { suite: { pattern: "test_[a-z0-9_]+\\.gd" } },
  };

  test("substitutes a conforming value", () => {
    expect(substituteArgs(tool, { suite: "test_ai.gd" })).toEqual(["godot", "-s", "res://tests/test_ai.gd"]);
  });

  test("rejects flag smuggling and path escapes", () => {
    expect(() => substituteArgs(tool, { suite: "--headless" })).toThrow(/rejected by pattern/);
    expect(() => substituteArgs(tool, { suite: "../secret.gd" })).toThrow(/rejected by pattern/);
    expect(() => substituteArgs(tool, { suite: "test_a.gd; rm -rf /" })).toThrow(/rejected by pattern/);
  });

  test("rejects undeclared and missing args", () => {
    expect(() => substituteArgs(tool, { suite: "test_a.gd", extra: "x" })).toThrow(/not declared/);
    expect(() => substituteArgs(tool, {})).toThrow(/missing arg 'suite'/);
  });
});

describe("runPackTool + read-only enforcement", () => {
  function tmpPack(): ProjectPack {
    const dir = mkdtempSync(join(tmpdir(), "ra-pack-"));
    writeFileSync(join(dir, "marker.txt"), "x");
    const raw = validPackRaw();
    raw.root = dir;
    raw.tools = [
      { name: "say", command: ["bun", "-e", "console.log('pack-tool-ok')"], class: "read" },
      { name: "touch", command: ["bun", "-e", "require('fs').writeFileSync('wrote.txt','x')"], class: "write" },
    ];
    const { pack, errors } = validatePack(raw);
    expect(errors).toEqual([]);
    return pack!;
  }

  test("read tool executes; write tool is refused in read-only mode before spawning", async () => {
    const pack = tmpPack();
    const ok = await runPackTool(pack, "say", {}, { readOnly: true });
    expect(ok.summary).toContain("pack-tool-ok");
    expect(ok.testStatus).toBe("pass");
    await expect(runPackTool(pack, "touch", {}, { readOnly: true })).rejects.toThrow(/write-class and refused in read-only mode/);
  });

  test("unknown tool names fail loudly", async () => {
    await expect(runPackTool(tmpPack(), "nope")).rejects.toThrow(/unknown tool 'nope'/);
  });
});

describe("Legion bridge + read-only task gate", () => {
  test("read-only bridge excludes write, arg-taking, and subdir tools", () => {
    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    const ro = packToLegionConfig(mmorpg, { readOnly: true });
    expect(Object.keys(ro.tools ?? {}).sort()).toEqual(["git-head", "suite-list-go", "suite-list-py"]);
    const full = packToLegionConfig(mmorpg);
    // go-vet/go-build: go-vet has a subdir cwd (bridge-excluded), go-build is arg-free at root.
    expect(Object.keys(full.tools ?? {})).toContain("go-build");
    expect(Object.keys(full.tools ?? {})).not.toContain("go-vet");
    expect(full.maxSubagents).toBe(64);
  });

  test("readOnlyTaskErrors flags write tools and unknowns, passes safe ones", () => {
    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    expect(readOnlyTaskErrors(mmorpg, ["glob", "grep", "git", "git-head", "suite-list-py"])).toEqual([]);
    const errs = readOnlyTaskErrors(mmorpg, ["go-build", "shell", "mystery"]);
    expect(errs.some((e) => e.includes("'go-build' is write-class"))).toBe(true);
    expect(errs.some((e) => e.includes("'shell'"))).toBe(true);
    expect(errs.some((e) => e.includes("'mystery'"))).toBe(true);
  });
});

describe("CLI surface", () => {
  const CLI = join(REPO, "ra", "src", "cli.ts");
  const run = (...argv: string[]) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000, cwd: REPO });

  test("ra pack list --json reports the three fleet packs", () => {
    const r = run("pack", "list", "--json");
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { packs: { name: string }[]; failures: unknown[] };
    expect(out.packs.map((p) => p.name).sort()).toEqual(["fuse-racers", "mmorpg", "zaryville"]);
    expect(out.failures).toEqual([]);
  });

  test("ra pack validate exits 0; show exposes resolved root + battery", () => {
    expect(run("pack", "validate").status).toBe(0);
    const r = run("pack", "show", "mmorpg", "--json");
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { resolvedRoot: string; suites: { battery: { name: string } }; readOnlyLegionTools: string[] };
    expect(out.resolvedRoot).toContain("mmorpg");
    expect(out.suites.battery.name).toBe("battery");
    expect(out.readOnlyLegionTools).toContain("suite-list-py");
  });

  test("ra pack show on an unknown pack exits 1 with a named error", () => {
    const r = run("pack", "show", "nope");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown pack 'nope'");
  });
});
