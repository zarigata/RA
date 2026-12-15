// P4.7 pack tests: schema validation (loud, named), arg substitution
// safety, read-only enforcement, the Legion bridge, and the CLI
// surface. Negative controls pin that malformed packs and smuggled
// args fail before anything spawns.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProofTasks, parseEvidenceBlocks, renderProofReport, runFleetProof, snapshotFleetTree } from "../src/packs/proof.ts";
import { DEFAULT_LEGION_CONFIG, runToolWorker, type LegionConfig } from "../src/legion/tool-workers.ts";
import { buildPackFromLayout, detectLayout, initPack } from "../src/packs/init.ts";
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
  test("all shipped packs load and validate", () => {
    const { packs, failures } = loadPacks(join(REPO, "packs"));
    expect(failures).toEqual([]);
    expect(packs.map((p) => p.name).sort()).toEqual(["erathia", "fuse-racers", "mmorpg", "ts-saas-template", "zaryville"]);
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
    const dir = tmpTracker.dir("ra-pack-");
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
  test("bridge carries arg-taking and subdir tools; read-only still excludes write-class", () => {
    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    const ro = packToLegionConfig(mmorpg, { readOnly: true });
    expect(Object.keys(ro.tools ?? {}).sort()).toEqual(["count-gd-scripts", "count-go-tests", "count-py-tests", "git-head", "git-log", "suite-list-go", "suite-list-py"]);
    expect(ro.tools?.["suite-list-py"]?.outputCapLines).toBe(120);
    expect(ro.tools?.["git-log"]?.args?.count?.pattern).toBe("[0-9]{1,3}");
    expect(ro.tools?.["git-log"]?.allowArgv).toBe(false);
    const full = packToLegionConfig(mmorpg);
    // go-vet's subdir cwd now bridges too (cwd carried, escape-checked at run).
    expect(Object.keys(full.tools ?? {})).toContain("go-build");
    expect(full.tools?.["go-vet"]?.cwd).toBe("server");
    expect(full.maxSubagents).toBe(64);
    // Suites bridge as write-class tools (live-readiness); read-only excludes them.
    expect(Object.keys(full.tools ?? {})).toContain("go-test");
    expect(full.tools?.["go-test"]?.cwd).toBe("server");
    expect(Object.keys(full.tools ?? {})).toContain("battery");
    expect(Object.keys(ro.tools ?? {})).not.toContain("go-test");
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

  test("ra pack list --json reports the fleet packs + template", () => {
    const r = run("pack", "list", "--json");
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { packs: { name: string; template: boolean; inventoryItems: number }[]; failures: unknown[] };
    expect(out.packs.map((p) => p.name).sort()).toEqual(["erathia", "fuse-racers", "mmorpg", "ts-saas-template", "zaryville"]);
    expect(out.packs.find((p) => p.name === "ts-saas-template")?.template).toBe(true);
    expect(out.packs.every((p) => p.inventoryItems > 0)).toBe(true);
    expect(out.failures).toEqual([]);
  });

  test("ra pack init scaffolds a detected TS pack + RA.md and refuses overwrite", () => {
    const dir = tmpTracker.dir("ra-init-ts-");
    const packsDir = tmpTracker.dir("ra-init-packs-");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "saas", scripts: { test: "bun test", typecheck: "tsc --noEmit" }, devDependencies: { typescript: "^5", eslint: "^9" } }));
    writeFileSync(join(dir, "bun.lockb"), "");
    writeFileSync(join(dir, "tsconfig.json"), "{}");
    writeFileSync(join(dir, "eslint.config.js"), "export default [];\n");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "app.test.ts"), "import { test } from 'bun:test';\n");
    const r = run("pack", "init", dir, "--packs-dir", packsDir, "--json");
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { name: string; languages: string[]; scopedSuites: string[] };
    expect(out.languages).toContain("typescript");
    expect(out.scopedSuites).toContain("typecheck");
    expect(out.scopedSuites).toContain("ts-test");
    const packRaw = JSON.parse(readFileSync(join(packsDir, `${out.name}.json`), "utf-8")) as ProjectPack;
    expect(validatePack(packRaw).errors).toEqual([]);
    expect(packRaw.tools.some((t) => t.name === "eslint")).toBe(true);
    const raMd = readFileSync(join(dir, "RA.md"), "utf-8");
    expect(raMd).toContain("Test commands");
    expect(raMd).toContain("Claim + coordination rules");
    // Second init refuses to overwrite either file.
    const again = run("pack", "init", dir, "--packs-dir", packsDir);
    expect(again.status).not.toBe(0);
    expect(again.stderr).toContain("already exists");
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

  test("ra pack show on an unknown pack exits 2 (usage) with a named error", () => {
    const r = run("pack", "show", "nope");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("unknown pack 'nope'");
  });
});

describe("pack init detectors", () => {
  test("godot layout: game dir + tests detected, battery loops suites", () => {
    const dir = tmpTracker.dir("ra-init-godot-");
    mkdirSync(join(dir, "godot", "game", "tests"), { recursive: true });
    writeFileSync(join(dir, "godot", "game", "project.godot"), "[application]\n");
    writeFileSync(join(dir, "godot", "game", "tests", "test_a.gd"), "extends SceneTree\n");
    const layout = detectLayout(dir);
    expect(layout.godot?.gameDir).toBe("godot/game");
    expect(layout.godot?.testsDir).toBe("godot/game/tests");
    const pack = buildPackFromLayout("demo-godot", dir, layout);
    expect(pack.suites.scoped.map((s) => s.name)).toContain("godot-suite");
    expect(pack.inventory?.items.some((i) => i.id === "check-sites")).toBe(true);
  });

  test("luau/rojo layout: rojo validation + luau suites detected", () => {
    const dir = tmpTracker.dir("ra-init-luau-");
    mkdirSync(join(dir, "src", "shared"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "default.project.json"), JSON.stringify({ name: "x", tree: { $path: "src" } }));
    writeFileSync(join(dir, "src", "shared", "Logic.luau"), "return {}\n");
    writeFileSync(join(dir, "tests", "run_tests.luau"), "print('ok')\n");
    const layout = detectLayout(dir);
    expect(layout.luau?.rojoProject).toBe("default.project.json");
    const pack = buildPackFromLayout("demo-luau", dir, layout);
    expect(pack.tools.some((t) => t.name === "rojo-validate")).toBe(true);
    expect(pack.suites.scoped.map((s) => s.name)).toContain("luau-tests");
  });

  test("go + python layouts combine into one pack", () => {
    const dir = tmpTracker.dir("ra-init-go-");
    mkdirSync(join(dir, "server"), { recursive: true });
    writeFileSync(join(dir, "server", "go.mod"), "module x\n");
    writeFileSync(join(dir, "server", "test_a.py"), "def test_a():\n    pass\n");
    const layout = detectLayout(dir);
    expect(layout.go?.moduleDir).toBe("server");
    expect(layout.python).toBeDefined();
    const pack = buildPackFromLayout("demo-go", dir, layout);
    expect(pack.languages).toContain("go");
    expect(pack.languages).toContain("python");
    expect(pack.suites.scoped.map((s) => s.name)).toEqual(expect.arrayContaining(["go-test", "py-test"]));
  });

  test("initPack refuses an existing RA.md even when the pack file is new", () => {
    const dir = tmpTracker.dir("ra-init-refuse-");
    const packsDir = tmpTracker.dir("ra-init-refuse-packs-");
    writeFileSync(join(dir, "RA.md"), "# mine\n");
    expect(() => initPack({ dir, packsDir })).toThrow(/refusing to overwrite the project brief/);
  });
});

describe("fleet proof (P4.7, generalised)", () => {
  test("proof task lists are built from the pack inventory spec and pass the read-only gate", () => {
    for (const name of ["mmorpg", "zaryville", "fuse-racers"]) {
      const pack = findPack(name, join(REPO, "packs"));
      expect(pack.inventory?.items.length).toBeGreaterThan(0);
      for (const mode of ["legion", "baseline"] as const) {
        const tasks = buildProofTasks(pack, mode);
        expect(tasks.some((t) => t.write)).toBe(false);
        const names = tasks.filter((t) => t.tool).map((t) => t.tool!.name);
        expect(readOnlyTaskErrors(pack, names)).toEqual([]);
        // Every inventory item becomes exactly one tool task.
        const itemTasks = tasks.filter((t) => t.tool && t.id.includes("-t-") && !t.id.endsWith("-again"));
        expect(itemTasks.length).toBe(pack.inventory!.items.length);
      }
      expect(buildProofTasks(pack, "legion").length).toBeGreaterThan(buildProofTasks(pack, "baseline").length);
      // Arg-taking pack tools ride the bridge now (git-log {count}).
      const bridge = packToLegionConfig(pack, { readOnly: true });
      expect(bridge.tools?.["git-log"]?.args?.count?.pattern).toBe("[0-9]{1,3}");
      expect(bridge.tools?.["git-log"]?.allowArgv).toBe(false);
      expect(bridge.tools?.["godot-import"]).toBeUndefined(); // write-class excluded (zaryville/fuse); mmorpg has none
    }
  });

  test("parseEvidenceBlocks splits lead evidence into per-task blocks", () => {
    const prompt = "intro\n[proof-t-py-suites] server/test_a.py\nserver/test_b.py\n[proof-t-py-checks] 42\n[proof-s-python] python: Python suites: 2 suites";
    const blocks = parseEvidenceBlocks(prompt);
    expect(blocks.get("proof-t-py-checks")).toBe("42");
    expect(blocks.get("proof-t-py-suites")).toContain("server/test_b.py");
    expect(blocks.get("proof-s-python")).toContain("Python suites: 2");
  });

  test("inventory validation: write-class tool items and bad args fail by name", () => {
    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    const raw = JSON.parse(JSON.stringify(mmorpg)) as Record<string, unknown>;
    const badTool = validatePack({ ...raw, inventory: { items: [{ id: "x", label: "X", group: "g", kind: "tool", tool: "go-build" }] } });
    expect(badTool.errors.join(" ")).toContain("write-class");
    const badArg = validatePack({ ...raw, inventory: { items: [{ id: "x", label: "X", group: "g", kind: "tool", tool: "git-log", args: { count: "5; rm -rf" } }] } });
    expect(badArg.errors.join(" ")).toContain("rejected by pattern");
    const badGlob = validatePack({ ...raw, inventory: { items: [{ id: "x", label: "X", group: "g", kind: "glob", pattern: "../*.py" }] } });
    expect(badGlob.errors.join(" ")).toContain("'..' segment");
    const dup = validatePack({ ...raw, inventory: { items: [
      { id: "x", label: "X", group: "g", kind: "glob", pattern: "*.py" },
      { id: "x", label: "Y", group: "g", kind: "glob", pattern: "*.go" },
    ] } });
    expect(dup.errors.join(" ")).toContain("duplicate inventory id");
  });

  test("bridge executes arg-taking and subdir-cwd pack tools with allowlists intact", async () => {
    const dir = tmpTracker.dir("ra-bridge-");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "sub", "a.txt"), "hello\n");
    writeFileSync(join(dir, "sub", "b.txt"), "world\n");
    await Bun.spawn(["git", "init", "-q"], { cwd: dir }).exited;
    await Bun.spawn(["git", "add", "-A"], { cwd: dir }).exited;
    await Bun.spawn(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: dir }).exited;
    const { pack: fixturePack, errors } = validatePack({
      name: "fixture", version: 1, description: "bridge fixture", root: dir, languages: ["text"],
      lead: {}, claims: { recordDir: "/tmp", scopeRule: "x" },
      conventions: { scopedWhileIterating: true, fullBatteryBeforeClose: true, notes: [] },
      tools: [
        { name: "git-log", class: "read", command: ["git", "log", "--oneline", "-{count}"], args: { count: { pattern: "[0-9]{1,3}" } } },
        { name: "sub-count", class: "read", command: ["bash", "-lc", "ls *.txt | wc -l"], cwd: "sub" },
      ],
      suites: { scoped: [{ name: "s", class: "write", command: ["true"] }], battery: { name: "battery", class: "write", command: ["true"] } },
    });
    expect(errors).toEqual([]);
    const config = { ...DEFAULT_LEGION_CONFIG, ...packToLegionConfig(fixturePack!, { readOnly: true }) } as LegionConfig;
    const log = await runToolWorker("git-log", { count: "1" }, dir, config);
    expect(log.summary).toContain("init");
    await expect(runToolWorker("git-log", { count: "1;rm" }, dir, config)).rejects.toThrow(/rejected by pattern/);
    await expect(runToolWorker("git-log", { count: "1", argv: ["--all"] }, dir, config)).rejects.toThrow(/raw argv is not accepted/);
    await expect(runToolWorker("git-log", {}, dir, config)).rejects.toThrow(/missing arg/);
    const sub = await runToolWorker("sub-count", {}, dir, config);
    expect(sub.summary.trim()).toBe("2");
  });

  test("end-to-end generalised proof on a fixture tree: inventory exact, tree untouched, Legion cheaper", async () => {
    const dir = tmpTracker.dir("ra-proof-");
    mkdirSync(join(dir, "server"), { recursive: true });
    mkdirSync(join(dir, "godot"), { recursive: true });
    // Representative scale: glob evidence must be large enough that
    // scoped packets (Legion) vs one-agent-carries-everything
    // (baseline) is the measured effect, not prompt overhead noise.
    for (let i = 0; i < 24; i++) {
      writeFileSync(join(dir, "server", `test_s${String(i).padStart(2, "0")}.py`), "def check(name, ok):\n    pass\n\ncheck('one', True)\ncheck('two', True)\n");
    }
    for (let i = 0; i < 8; i++) {
      writeFileSync(join(dir, "server", `m${i}_test.go`), "package x\n\nfunc TestA(t *testing.T) {}\nfunc TestB(t *testing.T) {}\n");
    }
    writeFileSync(join(dir, "server", "run_battery.py"), "# battery: go build/test + python suites\n# usage: run_battery.py [--skip-soak]\n" + "# detail line\n".repeat(400));
    for (let i = 0; i < 30; i++) writeFileSync(join(dir, "godot", `s${i}.gd`), "extends Node\n");
    await Bun.spawn(["git", "init", "-q"], { cwd: dir }).exited;
    await Bun.spawn(["git", "add", "-A"], { cwd: dir }).exited;
    await Bun.spawn(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: dir }).exited;

    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    const fixture: ProjectPack = { ...mmorpg, root: dir };
    const result = await runFleetProof(fixture);
    const byId = new Map(result.inventory.items.map((i) => [i.id, i]));
    expect(byId.get("py-suites")?.count).toBe(24);
    expect(byId.get("py-suites")?.files).toContain("server/test_s00.py");
    expect(byId.get("py-checks")?.count).toBe(48);
    expect(byId.get("go-files")?.count).toBe(8);
    expect(byId.get("go-tests")?.count).toBe(16);
    expect(byId.get("gd-scripts")?.count).toBe(30);
    expect(byId.get("git-log")?.count).toBeNull(); // arg-taking bridge tool ran; log output is evidence, not a counter
    expect(byId.get("git-log")?.detail).toContain("init");
    expect(byId.get("git-head")?.detail).toMatch(/^[0-9a-f]{40}$/);
    expect(result.treeUntouched).toBe(true);
    expect(result.before.head).toBe(result.after.head);
    expect(result.before.porcelainHash).toBe(result.after.porcelainHash);
    expect(result.legion.totals.cacheHits).toBeGreaterThanOrEqual(1);
    expect(result.legion.totals.denied).toBe(0);
    const bTok = result.baseline.totals.tokensIn + result.baseline.totals.tokensOut;
    const lTok = result.legion.totals.tokensIn + result.legion.totals.tokensOut;
    expect(lTok).toBeLessThan(bTok);
    expect(result.narrative).toContain("Python suites: 24");
    const md = renderProofReport(result, "2026-12-04", "python3 server/run_battery.py --skip-soak");
    expect(md).toContain("Fleet-tree untouched evidence");
    expect(md).toContain("Identical: **yes**");
    expect(md).toContain("Porcelain before: 0 lines · sha256");
    const snap = await snapshotFleetTree(dir);
    expect(snap.porcelainLines).toBe(0);
  });

  test("proof refuses template packs and packs without an inventory spec, by name", async () => {
    const mmorpg = findPack("mmorpg", join(REPO, "packs"));
    await expect(runFleetProof({ ...mmorpg, template: true })).rejects.toThrow(/is a template/);
    const { inventory: _inv, ...noInv } = mmorpg;
    await expect(runFleetProof(noInv as ProjectPack)).rejects.toThrow(/declares no inventory spec/);
  });
});
