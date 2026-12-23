// W1-m: commands/teams.ts dispatch entry null/hostile bounds.
// Negative control (2026-12-23 probe): null/non-array args and
// non-string elements raw-threw TypeError, 100k argv accepted,
// concurrency 999999/Infinity accepted until after the tasks file
// read, commandWords crashed on non-strings and returned 500k
// words, formatSwarmList died on a hostile getter. No paid models.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  agentCatalog, commandWords, formatSwarmList, swarmCommand,
  COMMAND_WORDS_MAX_CHARS, SWARM_ARGS_MAX,
} from "../src/commands/teams.ts";
import { UsageError } from "../src/exit-codes.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const cfg = {} as Parameters<typeof swarmCommand>[2];
const huge = "x".repeat(100_000);

describe("commands/teams dispatch entry bounds", () => {
  test("swarmCommand junk args refuse by name, never raw TypeError", async () => {
    const dir = tmp.dir("ra-teams-entry-");
    for (const args of [null, undefined, "list", 42, {}]) {
      await expect(swarmCommand(args as never, dir, cfg)).rejects.toThrow(UsageError);
      await expect(swarmCommand(args as never, dir, cfg)).rejects.toThrow(/arguments must be a list/);
    }
    for (const args of [[null], [42], ["list", null], ["run", {}], [undefined]]) {
      await expect(swarmCommand(args as never, dir, cfg)).rejects.toThrow(/must be a string/);
    }
    await expect(swarmCommand(Array(SWARM_ARGS_MAX + 1).fill("--json"), dir, cfg))
      .rejects.toThrow(/over the 64-argument cap/);
    // at-cap argv still parses (help), normal help unchanged
    const help = await swarmCommand(Array(SWARM_ARGS_MAX).fill("--json"), dir, cfg);
    expect(help.code).toBe(0);
    expect(help.text).toContain("swarm run TASKS.json");
  });

  test("concurrency past 1-16 refuses at dispatch, before the tasks file", async () => {
    const dir = tmp.dir("ra-teams-entry-");
    for (const n of ["17", "999999", "9".repeat(400)]) {
      const err = await swarmCommand(["run", "missing.json", "--concurrency", n], dir, cfg)
        .catch((e: Error) => e);
      expect(err).toBeInstanceOf(UsageError);
      expect((err as Error).message).toContain("from 1 to 16");
      expect((err as Error).message.length).toBeLessThan(2_000);
    }
    // boundary 16 passes dispatch and reaches the file check
    await expect(swarmCommand(["run", "missing.json", "--concurrency", "16"], dir, cfg))
      .rejects.toThrow(/tasks file not found/);
    await expect(swarmCommand(["run", "missing.json", "--concurrency", "0"], dir, cfg))
      .rejects.toThrow(UsageError);
  });

  test("junk cwd refuses by name for real actions; help stays tolerant", async () => {
    const dir = tmp.dir("ra-teams-entry-");
    for (const cwd of [null, 42, "", "   ", huge, dir + "\x00", dir + "\n"]) {
      await expect(swarmCommand(["list"], cwd as never, cfg)).rejects.toThrow(/swarm cwd must be a path/);
      await expect(swarmCommand(["run", "t.json"], cwd as never, cfg)).rejects.toThrow(UsageError);
    }
    expect((await swarmCommand(["help"], null as never, null as never)).code).toBe(0);
    spawnSync("git", ["init", "-q"], { cwd: dir });
    expect((await swarmCommand(["list"], dir, cfg)).text).toBe("No recorded swarms.");
  });

  test("junk config refuses swarm run before reading the tasks file", async () => {
    const dir = tmp.dir("ra-teams-entry-");
    for (const bad of [null, undefined, 42, "cfg", []]) {
      await expect(swarmCommand(["run", "missing.json"], dir, bad as never))
        .rejects.toThrow(/needs a config object/);
    }
    // plain-object config unchanged: reaches the file check
    await expect(swarmCommand(["run", "missing.json"], dir, cfg))
      .rejects.toThrow(/tasks file not found/);
  });

  test("commandWords junk/oversized text refuses by name; quoting unchanged", () => {
    for (const text of [null, undefined, 42, {}, ["a"]]) {
      expect(() => commandWords(text as never)).toThrow(/command text must be a string/);
    }
    expect(() => commandWords("a ".repeat(COMMAND_WORDS_MAX_CHARS)))
      .toThrow(/over the 65536-char cap/);
    expect(commandWords(`run "two words" 'three words' plain`))
      .toEqual(["run", "two words", "three words", "plain"]);
    expect(commandWords("")).toEqual([]);
    expect(() => commandWords(`"unclosed`)).toThrow("Unclosed quote in command");
  });

  test("formatSwarmList hostile row degrades; agentCatalog junk degrades/refuses named", () => {
    const hostile = { get id(): string { throw new Error("boom"); }, status: "ready", results: [] };
    const rendered = formatSwarmList([hostile as never, { id: "s1", status: "ready", results: [1] }]);
    expect(rendered).toContain("unreadable swarm row");
    expect(rendered).toContain("s1 · ready · 1 tasks");
    const dir = tmp.dir("ra-teams-entry-");
    const catalog = agentCatalog(null as never, dir);
    expect(catalog.length).toBeGreaterThan(0);
    for (const entry of catalog) {
      expect(Number.isFinite(entry.maxSteps)).toBe(true);
      expect(entry.maxSteps).toBeGreaterThan(0);
    }
    for (const cwd of [null, "", huge]) {
      expect(() => agentCatalog(cfg as never, cwd as never)).toThrow(/agent catalog: cwd/);
    }
  });
});
