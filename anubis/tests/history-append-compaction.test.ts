// Append-store residual (2026-12-26): history.jsonl trim fired
// only when >20 VALID records were reader-visible, so a store
// bloated with invalid/oversize lines grew forever past the
// 4 MiB reader tail (proven live: 6.4 MB invalid store grew on
// append). Size trigger now rewrites to reader-visible last 20;
// under-cap appends byte-identical.
import { describe, expect, test, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_TAIL_MAX_BYTES } from "../src/history.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const run = (task: string) => ({
  task, stages: ["s"], models: ["m"], filesWritten: [] as string[],
  hosts: [] as string[], ms: 1, timings: [] as unknown[], at: 1_700_000_000_000,
});

function fixture(seed: string): { home: string; path: string } {
  const home = mkdtempSync(join(tmpdir(), "ra-history-compact-"));
  dirs.push(home);
  mkdirSync(join(home, ".ra"), { recursive: true });
  const path = join(home, ".ra", "history.jsonl");
  writeFileSync(path, seed);
  return { home, path };
}

function appendIn(home: string, tasks: string[]): string[] {
  const src = join(import.meta.dir, "..", "src", "history.ts");
  const code = `
    const h = await import(${JSON.stringify(src)});
    for (const t of ${JSON.stringify(tasks)}) h.appendHistory(${JSON.stringify(run("x"))} && { ...${JSON.stringify(run("x"))}, task: t });
    console.log(JSON.stringify(h.loadHistory().map((r) => r.task)));`;
  const r = spawnSync("bun", ["-e", code], { env: { ...process.env, HOME: home }, timeout: 15_000, encoding: "utf8" });
  expect(r.status).toBe(0);
  return JSON.parse(r.stdout.trim().split("\n").at(-1)!);
}

describe("history append compaction", () => {
  test("invalid-line bloat past tail cap compacts, new runs kept", () => {
    const { home, path } = fixture("not json at all\n".repeat(400_000)); // 6.4 MB
    expect(statSync(path).size).toBeGreaterThan(HISTORY_TAIL_MAX_BYTES);
    expect(appendIn(home, ["one", "two"])).toEqual(["two", "one"]);
    expect(statSync(path).size).toBeLessThan(4096);
  }, 20_000);

  test("single oversize line bloat compacts", () => {
    const { home, path } = fixture("x".repeat(HISTORY_TAIL_MAX_BYTES + 1024) + "\n");
    expect(appendIn(home, ["fresh"])).toEqual(["fresh"]);
    expect(statSync(path).size).toBeLessThan(4096);
  }, 20_000);

  test("reader-visible valid records survive bloat compaction", () => {
    const valid = [run("old-visible"), run("newer-visible")].map((r) => JSON.stringify(r)).join("\n") + "\n";
    const { home, path } = fixture("junk\n".repeat(900_000) + valid); // junk beyond tail, valid in tail
    expect(appendIn(home, ["latest"])).toEqual(["latest", "newer-visible", "old-visible"]);
    expect(statSync(path).size).toBeLessThan(4096);
  }, 20_000);

  test("under-cap append is byte-identical (invalid lines kept)", () => {
    const seed = "not json\n" + JSON.stringify(run("kept")) + "\n";
    const { home, path } = fixture(seed);
    expect(appendIn(home, ["added"])).toEqual(["added", "kept"]);
    const text = readFileSync(path, "utf8");
    expect(text.startsWith(seed)).toBe(true);
    expect(text.trim().split("\n")).toHaveLength(3);
  }, 20_000);

  test("more than 20 valid still trims to newest 20", () => {
    const seed = Array.from({ length: 25 }, (_, i) => JSON.stringify(run(`r${i}`))).join("\n") + "\n";
    const { home, path } = fixture(seed);
    const loaded = appendIn(home, ["r25"]);
    expect(loaded).toHaveLength(10); // loadHistory default limit
    expect(loaded[0]).toBe("r25");
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(20);
  }, 20_000);
});
