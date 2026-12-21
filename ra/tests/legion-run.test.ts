// `ra legion run` (live-readiness 2026-12-05): recorded run
// end-to-end on a temp repo, budget denial (exit 5), pack tool use,
// live-mode provider gate (exit 4 naming the missing env), NDJSON
// event shape, and the CLI spawn contract.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
import { hermeticEnv } from "./helpers/hermetic-env.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RaConfig } from "../../anubis/src/config.ts";
import { EXIT } from "../src/exit-codes.ts";
import { assertLiveProvider, LegionProviderError, planLegionRun, runLegionTask } from "../src/legion/run-cli.ts";
import type { ProjectPack } from "../src/packs/pack.ts";
import type { RunEvent } from "../src/run-events.ts";
import { legionRunTasks } from "../src/server/web.ts";
import { LaneLedger } from "../src/usage-lanes.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function tempRepo(): string {
  const dir = tmpTracker.dir("ra-legion-run-");
  writeFileSync(join(dir, "main.ts"), "export const answer = 42;\n");
  writeFileSync(join(dir, "README.md"), "# fixture\n");
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: dir });
  return dir;
}

function tempLedger(dir: string): LaneLedger {
  return new LaneLedger(join(dir, "usage-lanes.json"));
}

function fixturePack(root: string): ProjectPack {
  return {
    name: "fixture",
    version: 1,
    description: "synthetic pack for legion-run tests",
    root,
    languages: ["typescript"],
    lead: { projectBudgetTokens: 500_000 },
    tools: [
      { name: "git-head", class: "read", command: ["git", "rev-parse", "HEAD"], description: "current HEAD" },
    ],
    suites: {
      scoped: [{ name: "unit", class: "write", command: ["bun", "test"], description: "unit tests" }],
      battery: { name: "battery", class: "write", command: ["bun", "test"], description: "full battery" },
    },
  } as ProjectPack;
}

describe("ra legion run (core)", () => {
  test("recorded run end-to-end: tool workers + recorded LLM subagents, record persisted", async () => {
    const repo = tempRepo();
    const runsDir = join(repo, "runs");
    const events: RunEvent[] = [];
    const { record, exit, recordPath } = await runLegionTask({
      task: "describe what this repo does",
      cwd: repo,
      mode: "recorded",
      ledger: tempLedger(repo),
      runsDir,
      onEvent: (e) => events.push(e),
    });
    expect(exit).toBe(EXIT.OK);
    expect(record.status).toBe("completed");
    expect(record.totals.toolWorkers).toBeGreaterThanOrEqual(1);
    expect(record.totals.llmCalls).toBeGreaterThanOrEqual(1);
    const byId = new Map(record.results.map((r) => [r.taskId, r]));
    expect(byId.get("scout-glob")?.status).toBe("done");
    expect(byId.get("scout-glob")?.summary).toContain("main.ts");
    expect(byId.get("planner")?.status).toBe("done");
    expect(byId.get("builder")?.status).toBe("done");
    expect(byId.get("verify")?.status).toBe("done");
    expect(recordPath).toBeDefined();
    expect(existsSync(recordPath!)).toBe(true);
    const saved = JSON.parse(readFileSync(recordPath!, "utf-8"));
    expect(saved.id).toBe(record.id);
    expect(saved.mode).toBe("recorded");
    // NDJSON shape: run.start first, run.end last, exit agrees.
    expect(events[0]?.type).toBe("run.start");
    const end = events[events.length - 1]!;
    expect(end.type).toBe("run.end");
    if (end.type === "run.end") expect(end.exit).toBe(exit);
    expect(events.some((e) => e.type === "step.tool")).toBe(true);
    // Board past-task merge reads the record.
    const rows = legionRunTasks(runsDir);
    expect(rows.length).toBe(1);
    expect(rows[0]?.title).toContain("(recorded)");
  });

  test("budget denial: tiny budget denies spawns, exit 5", async () => {
    const repo = tempRepo();
    const { record, exit } = await runLegionTask({
      task: "anything",
      cwd: repo,
      mode: "recorded",
      budgetTokens: 1,
      ledger: tempLedger(repo),
      runsDir: join(repo, "runs"),
    });
    expect(exit).toBe(EXIT.BUDGET);
    expect(record.status).toBe("denied");
    expect(record.totals.denied).toBeGreaterThan(0);
  });

  test("pack tool use: pack read tool joins the scout wave", async () => {
    const repo = tempRepo();
    const pack = fixturePack(repo);
    const plan = planLegionRun("inspect", pack);
    expect(plan.some((t) => t.id === "pack-scout" && t.tool?.name === "git-head")).toBe(true);
    const { record, exit } = await runLegionTask({
      task: "inspect the repo head",
      cwd: repo,
      pack,
      mode: "recorded",
      ledger: tempLedger(repo),
      runsDir: join(repo, "runs"),
    });
    expect(exit).toBe(EXIT.OK);
    const scout = record.results.find((r) => r.taskId === "pack-scout");
    expect(scout?.status).toBe("done");
    expect(scout?.summary).toMatch(/^[0-9a-f]{40}/);
    expect(record.pack).toBe("fixture");
  });

  test("live gate: missing FEVERDREAM_TOKEN throws exit 4 naming the env", async () => {
    const config = {
      provider: { feverdream: { options: { baseURL: "https://ia.feverdream.cloud/v1", apiKey: "{env:FEVERDREAM_TOKEN}" } } },
    } as unknown as RaConfig;
    await expect(assertLiveProvider(config, {})).rejects.toThrow(LegionProviderError);
    try {
      await assertLiveProvider(config, {});
    } catch (e) {
      expect((e as LegionProviderError).exitCode).toBe(EXIT.PROVIDER);
      expect((e as Error).message).toContain("FEVERDREAM_TOKEN");
    }
    await expect(assertLiveProvider(config, { FEVERDREAM_TOKEN: "x" })).resolves.toBeUndefined();
    // Keyless loopback provider: usable only when it answers.
    const keyless = { provider: { ollama: { options: { baseURL: "http://localhost:11434/v1" } } } } as unknown as RaConfig;
    await expect(assertLiveProvider(keyless, {}, async () => false)).rejects.toThrow(/unreachable/);
    await expect(assertLiveProvider(keyless, {}, async () => true)).resolves.toBeUndefined();
    const repo = tempRepo();
    await expect(
      runLegionTask({ task: "t", cwd: repo, mode: "live", config, env: {}, ledger: tempLedger(repo), writeRecord: false }),
    ).rejects.toThrow(/FEVERDREAM_TOKEN/);
  });
});

describe("ra legion run (CLI spawn)", () => {
  function spawnLegion(argv: string[], repo: string, home: string, extraEnv: Record<string, string> = {}) {
    const env = hermeticEnv(home, extraEnv);
    return spawnSync(process.execPath, [CLI, "legion", "run", ...argv], { cwd: repo, encoding: "utf-8", env, timeout: 120_000 });
  }

  test("recorded NDJSON spawn: parseable lines, run.end.exit == process exit", () => {
    const repo = tempRepo();
    const home = tmpTracker.dir("ra-legion-home-");
    const r = spawnLegion(["describe the repo", "--format", "ndjson"], repo, home);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split("\n").filter(Boolean);
    const events = lines.map((l) => JSON.parse(l) as RunEvent);
    expect(events[0]?.type).toBe("run.start");
    const end = events[events.length - 1]!;
    expect(end.type).toBe("run.end");
    if (end.type === "run.end") expect(end.exit).toBe(r.status);
    // Record persisted under the isolated HOME.
    expect(existsSync(join(home, ".ra", "legion", "runs"))).toBe(true);
  }, 180_000);

  test("live spawn without token: exit 4 naming FEVERDREAM_TOKEN", () => {
    const repo = tempRepo();
    const home = tmpTracker.dir("ra-legion-home-");
    mkdirSync(join(home, ".ra"), { recursive: true });
    // Pin the config to the feverdream block. The bundled anubis/ra.json
    // also carries a keyless localhost ollama provider, which an ambient
    // Ollama answers, so the live gate (assertLiveProvider) would pass.
    const config = join(home, "ra.json");
    writeFileSync(config, JSON.stringify({
      provider: { feverdream: { options: { baseURL: "https://ia.feverdream.cloud/v1", apiKey: "{env:FEVERDREAM_TOKEN}" } } },
    }));
    const r = spawnLegion(["do a thing", "--live"], repo, home, { RA_CONFIG: config });
    expect(r.status).toBe(EXIT.PROVIDER);
    expect(`${r.stdout}${r.stderr}`).toContain("FEVERDREAM_TOKEN");
  }, 60_000);

  test("usage errors: missing task and bad format exit 2", () => {
    const repo = tempRepo();
    const home = tmpTracker.dir("ra-legion-home-");
    expect(spawnLegion([], repo, home).status).toBe(EXIT.USAGE);
    expect(spawnLegion(["t", "--format", "yaml"], repo, home).status).toBe(EXIT.USAGE);
    expect(spawnLegion(["t", "--json", "--format", "ndjson"], repo, home).status).toBe(EXIT.USAGE);
  }, 60_000);
});
