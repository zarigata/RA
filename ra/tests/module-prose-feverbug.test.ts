// tests/module-prose-feverbug.test.ts — P12.5 slice 9: remaining
// module prose says FeverBug sourced from the BRAND registry
// (plugins/sandbox/teams/swarm help, agents catalog, sessions
// formatter, setup, benchmark/eval/harness headers, corrupt-state
// warn lines), while compat stays byte-stable: launchers, RA_* env,
// ~/.ra, RA.md, ra.json, JSON keys/shape, exit codes, command
// names/flags, usage examples keep legacy `ra`, persisted RA-Tests
// dir name, and machine-greppable RA RESULT/lane/intent/prefer lines.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import { PLUGINS_HELP, listStoresText, pluginsCommand } from "../src/commands/plugins.ts";
import { SANDBOX_HELP, sandboxCommand } from "../src/commands/sandbox.ts";
import { SWARM_HELP } from "../src/commands/teams.ts";
import { formatCatalog } from "../src/agents/catalog.ts";
import { exportSession, formatSessions } from "../src/server/session.ts";
import { runSetup } from "../src/setup.ts";
import { formatEvalResults } from "../src/eval.ts";
import { formatProfileList, listHarnessProfiles } from "../src/harness/matrix.ts";
import { formatSmokeReport, runHarnessSmoke } from "../src/harness/smoke.ts";
import { formatSwarm } from "../src/swarm.ts";
import { TeamBoard } from "../src/teams/board.ts";
import { formatIntentLine, formatLaneLine, formatPreferLine, formatResultLine } from "../../anubis/src/last-run.ts";

const P = BRAND.proseName;
const root = join(import.meta.dir, "..", "..");
const CLI = join(root, "ra", "src", "cli.ts");
const DEAD = { OLLAMA_LAN_URL: "http://127.0.0.1:1", OLLAMA_LOCAL_URL: "http://127.0.0.1:1" };

function runCli(argv: string[], home: string) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 60_000,
    cwd: join(home, "work"),
    env: { ...process.env, HOME: home, OLLAMA_API_KEY: "", ZAI_API_KEY: "", ...DEAD },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function seedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "feverbug-mod-"));
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(join(home, ".ra", "teams", "demo"), { recursive: true });
  writeFileSync(join(home, ".ra", "teams", "demo", "board.json"), "{corrupt");
  return home;
}

describe("P12.5 slice 9 module prose", () => {
  test("prose is sourced from the BRAND registry, not hardcoded", () => {
    const files: Array<[string, string]> = [
      ["ra/src/commands/plugins.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/commands/sandbox.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/commands/teams.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/swarm.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/agents/catalog.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/server/session.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/setup.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/benchmark/runner.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/eval.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/harness/smoke.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/plugins/import.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/plugins/validate.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/sandbox.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/server/checkpoint.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/teams/board.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/usage-lanes.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/experience-store.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/provider-health.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/routing-journal.ts", 'import { BRAND } from "./brand.ts"'],
      ["anubis/src/cost.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/provider-gateway.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
    ];
    for (const [rel, imp] of files) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain(imp);
      expect(src).toContain("${BRAND.proseName}");
      for (const line of src.split("\n")) {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) continue;
        expect(line).not.toContain('"FeverBug');
        expect(line).not.toContain("`FeverBug");
      }
    }
    // Corrupt-state warn prefixes all branded (source pin; live
    // fixture below covers team board, CLI covers it end to end).
    const warns: Array<[string, string]> = [
      ["ra/src/server/session.ts", "${BRAND.proseName} session:"],
      ["ra/src/server/checkpoint.ts", "${BRAND.proseName} checkpoints:"],
      ["ra/src/teams/board.ts", "${BRAND.proseName} team board:"],
      ["ra/src/usage-lanes.ts", "${BRAND.proseName} lanes:"],
      ["ra/src/experience-store.ts", "${BRAND.proseName} experience:"],
      ["ra/src/provider-health.ts", "${BRAND.proseName} provider health:"],
      ["ra/src/routing-journal.ts", "${BRAND.proseName} routing journal:"],
      ["anubis/src/cost.ts", "${BRAND.proseName} usage:"],
      ["anubis/src/provider-gateway.ts", "${BRAND.proseName} budgets:"],
    ];
    // matrix.ts stays import-free (copied standalone by proposal
    // round-trip); its header brand arrives as a parameter.
    const matrix = readFileSync(join(root, "ra/src/harness/matrix.ts"), "utf8");
    expect(matrix).not.toContain("brand.ts");
    expect(matrix).toContain("${brandName} harness matrix");
    expect(readFileSync(join(root, "ra/src/cli.ts"), "utf8")).toContain(
      "formatProfileList(profiles, BRAND.proseName)",
    );
    for (const [rel, needle] of warns) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain(needle);
      expect(src).not.toMatch(/console\.warn\(`RA /);
    }
  });

  test("help texts say FeverBug, usage examples keep legacy ra", () => {
    expect(PLUGINS_HELP.startsWith(`${P} plugins — convert other stores' declarative content into ${P} formats`)).toBe(true);
    expect(PLUGINS_HELP).toContain("ra plugins import <name>");
    expect(PLUGINS_HELP).toContain("~/.ra/{skills,agents,commands,rules}");
    expect(SANDBOX_HELP.startsWith(`${P} sandbox\n`)).toBe(true);
    expect(SANDBOX_HELP).toContain(`${P}'s installed runtime`);
    expect(SANDBOX_HELP).toContain(`${P}'s trusted control process`);
    expect(SANDBOX_HELP).toContain("ra sandbox status [--json]");
    expect(SWARM_HELP.startsWith(`${P} swarm — isolated coding teams`)).toBe(true);
    expect(SWARM_HELP).toContain("ra swarm run TASKS.json");
    for (const help of [PLUGINS_HELP, SANDBOX_HELP, SWARM_HELP]) expect(help).not.toMatch(/\bRA\b/);
  });

  test("plugins/sandbox formatters + JSON shape", async () => {
    const home = seedHome();
    try {
      expect(listStoresText([])).toStartWith(`No plugin stores detected. ${P} scans ~/.claude/plugins`);
      const listed = listStoresText([
        { source: "claude", name: "x", kind: "skill", description: "d" } as never,
      ]);
      expect(listed.startsWith(`${P} plugins — 1 entries in 1 stores`)).toBe(true);
      const imported = pluginsCommand(["list-imported"], { home });
      expect(imported.code).toBe(0);
      expect(imported.text).toBe("No imports yet. Run: ra plugins");
      expect(pluginsCommand(["help"], { home }).text).toBe(PLUGINS_HELP);

      const status = await sandboxCommand(["status"], join(home, "work"), {} as never);
      expect(status.code).toBe(0);
      expect(status.text.startsWith(`${P} sandbox: `)).toBe(true);
      expect(status.text).toContain(SANDBOX_HELP);
      const data = status.data as { protected: string[]; environment: string };
      expect(data.protected).toContain(`installed ${P} runtime`);
      expect(Object.keys(status.data as object)).toEqual(
        expect.arrayContaining(["backend", "mode", "network", "cwd", "environment", "protected"]),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("catalog/sessions/transcript/eval/harness/swarm formatters say FeverBug", () => {
    const catalog = formatCatalog(root);
    expect(catalog.startsWith(`${P} agents — `)).toBe(true);
    expect(catalog).toContain("visible (+");

    expect(formatSessions([])).toBe(`${P} sessions\n(no sessions)`);
    const sessions = formatSessions([
      { id: "s1", cwd: "/tmp/work", created: 1767225600000, updated: 1767225600000, messages: [{ role: "user", content: "hi" }] } as never,
    ]);
    expect(sessions.startsWith(`${P} sessions\n`)).toBe(true);
    const transcript = exportSession({
      id: "s1", cwd: "/tmp/work", created: 1767225600000,
      messages: [{ role: "user", content: "hi" }],
    } as never);
    expect(transcript.startsWith(`# ${P} Session Transcript\n`)).toBe(true);

    const evalText = formatEvalResults([
      { model: "m1", task: "t1", passed: true, latencyMs: 12, cost: 0.001, contextWindow: 8192, resumes: 0, compactions: 0, escalations: 0 } as never,
    ]);
    expect(evalText.startsWith(`${P} eval\nmodel | task`)).toBe(true);
    expect(formatEvalResults([])).toBe("No eval results.");

    const profiles = listHarnessProfiles();
    expect(formatProfileList(profiles.slice(0, 2), P).startsWith(`${P} harness matrix — 2 profiles`)).toBe(true);
    const smoke = formatSmokeReport(runHarnessSmoke(profiles.slice(0, 1)));
    expect(smoke.startsWith(`${P} harness smoke — 1 profiles`)).toBe(true);
    expect(smoke).toContain(`${P} harness smoke: `);

    const swarm = formatSwarm({ id: "sw1", status: "ready", concurrency: 2, results: [] } as never);
    expect(swarm.startsWith(`${P} swarm sw1 · ready · concurrency 2`)).toBe(true);
    expect(swarm).toContain("ra swarm apply sw1");
  });

  test("setup check prose branded, exit 4 when nothing reachable (mocked scan)", async () => {
    const home = seedHome();
    const prev = process.env.RA_CONFIG;
    delete process.env.RA_CONFIG;
    try {
      const lines: string[] = [];
      const { code } = await runSetup(
        { check: true, noLan: true },
        { env: { RA_ASCII: "1" }, root: home, scanFn: async () => null, log: (l) => lines.push(l) },
      );
      expect(code).toBe(4);
      expect(lines[0]).toBe(`${P} setup check`);
      expect(lines.join("\n")).toContain("run ra setup");
      expect(lines.join("\n")).not.toMatch(/\bRA\b/);
    } finally {
      if (prev === undefined) delete process.env.RA_CONFIG;
      else process.env.RA_CONFIG = prev;
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("corrupt team board warn branded, board recovered fresh", () => {
    const home = seedHome();
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => warns.push(a.join(" "));
    try {
      const board = new TeamBoard("demo", join(home, ".ra", "teams"));
      expect(board.board.cards).toEqual([]);
    } finally {
      console.warn = orig;
      rmSync(home, { recursive: true, force: true });
    }
    expect(warns).toHaveLength(1);
    expect(warns[0]).toStartWith(`${P} team board: `);
    expect(warns[0]).toContain("was corrupt");
    expect(warns[0]).not.toContain("RA team board");
  });

  test("CLI seeded: FeverBug headers + corrupt warn, exit codes; JSON shape pinned", () => {
    const home = seedHome();
    try {
      for (const [argv, header] of [
        [["plugins", "help"], `${P} plugins —`],
        [["plugins"], "No plugin stores detected."],
        [["sandbox", "help"], `${P} sandbox`],
        [["sandbox", "status"], `${P} sandbox: `],
        [["swarm", "help"], `${P} swarm —`],
        [["agents"], `${P} agents —`],
        [["sessions"], `${P} sessions`],
        [["harness", "list"], `${P} harness matrix —`],
        [["harness", "smoke"], `${P} harness smoke —`],
      ] as Array<[string[], string]>) {
        const r = runCli(argv, home);
        expect(r.code).toBe(0);
        expect(r.out.startsWith(header)).toBe(true);
      }
      const setup = runCli(["setup", "--check", "--no-lan"], home);
      expect(setup.code).toBe(4);
      expect(setup.out.startsWith(`${P} setup check`)).toBe(true);

      const bench = runCli(["benchmark", "run", "nope", "--cwd", join(home, "bench")], home);
      expect(bench.code).toBe(1);
      expect(bench.out.startsWith(`${P} benchmark\n`)).toBe(true);
      expect(bench.out).toContain("RA prefer ");
      expect(bench.out).toContain("RA-Tests initialized at");

      const team = runCli(["team", "status", "demo"], home);
      expect(team.code).toBe(0);
      expect(team.err).toContain(`${P} team board: `);
      expect(team.err).toContain("was corrupt");

      const sessionsJson = runCli(["sessions", "--json"], home);
      expect(sessionsJson.code).toBe(0);
      // P10.6(c) pagination: total/offset/limit/truncated are additive
      // beside the unchanged sessions array (default limit: null).
      expect(Object.keys(JSON.parse(sessionsJson.out))).toEqual(["sessions", "total", "offset", "limit", "truncated"]);
      const sandboxJson = runCli(["sandbox", "status", "--json"], home);
      expect(sandboxJson.code).toBe(0);
      const parsed = JSON.parse(sandboxJson.out);
      expect(Object.keys(parsed)).toEqual(
        expect.arrayContaining(["backend", "mode", "network", "cwd", "environment", "protected"]),
      );
      expect(parsed.protected).toContain(`installed ${P} runtime`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  test("CLI hostile stray/huge args keep exit 2 + legacy usage, no brand leak", () => {
    const home = seedHome();
    try {
      const huge = "x".repeat(5000);
      for (const argv of [
        ["plugins", "bogus"],
        ["sandbox", huge],
        ["swarm", "bogus"],
        ["agents", huge],
        ["sessions", huge],
      ]) {
        const r = runCli(argv, home);
        expect(r.code).toBe(2);
        expect(r.out + r.err).not.toContain("RA plugins —");
        expect(r.out + r.err).not.toContain("RA sandbox");
        expect(r.out + r.err).not.toContain("RA swarm —");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  test("machine one-liners byte-stable", () => {
    const run = {
      task: "t", stages: ["thoth", "ptah"], models: ["a", "b"], filesWritten: [],
      hosts: ["251", "cloud"], timings: [{ stage: "thoth", model: "a", host: "251", ms: 1 }, { stage: "ptah", model: "b", host: "cloud", ms: 1 }], intent: "build", ms: 1, at: 1767225600000,
    } as never;
    expect(formatResultLine(run)).toStartWith("RA RESULT status=");
    expect(formatLaneLine(run)).toBe("RA lane planner@251 → builder@cloud");
    expect(formatIntentLine(run)).toBe("RA intent build");
    expect(formatPreferLine(run)).toBe("RA prefer small@251 → big@cloud");
  });
});
