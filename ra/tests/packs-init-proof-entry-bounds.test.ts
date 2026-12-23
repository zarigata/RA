// W1-m (2026-12-23): packs/init.ts + packs/proof.ts entry
// null/hostile bounds. Pre-fix proven live: detectLayout/initPack/
// snapshotFleetTree junk roots silently resolved to cwd (initPack
// scaffolded into the repo tree; snapshot hashed the wrong tree);
// buildPackFromLayout raw TypeError on null layout / bare-string
// languages, accepted shell-metachar layout dirs interpolated into
// bash -lc pack commands and a junk ts runner; renderRaMd raw
// TypeError on null and rendered 10MB from hostile fields;
// initPack raw TypeError on null opts / numeric name / numeric
// packsDir and raw ENAMETOOLONG echoing a 100k name; proof parsers
// raw TypeError on null, bareCount returned Infinity, itemLine
// echoed a 100k label, groupsOf/buildProofTasks/extractInventory/
// packHookRuntime/runFleetProof raw TypeError on junk, junk proof
// mode silently ran legion, 100k inventory items hung buildProofTasks
// (O(n^2) group filters). Fix (PROVISIONAL deny/default/clamp, named
// refusal where the path already throws named): junk roots/modes/
// hooks refuse by name, never cwd; layout dirs/runner validated
// before shell interpolation; renders/echoes/loops capped. Normal
// behaviour identical (pinned below + packs neighbour). No paid runs.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPackFromLayout, detectLayout, initPack, renderRaMd } from "../src/packs/init.ts";
import {
  bareCount, buildProofTasks, countPaths, extractInventory, groupsOf,
  itemCountFromBlock, itemLine, packHookRuntime, parseEvidenceBlocks,
  runFleetProof, snapshotFleetTree,
} from "../src/packs/proof.ts";

const emptyLayout = (): any => ({ languages: [], notes: [] });
const proofPack = (): any => ({
  name: "demo", root: "/tmp",
  inventory: { items: [
    { id: "readme", label: "README", group: "docs", kind: "read", file: "README.md", maxLines: 10 },
    { id: "tests", label: "Tests", group: "suites", kind: "glob", pattern: "tests/*.ts", countLabel: "files" },
    { id: "count", label: "Count", group: "suites", kind: "tool", tool: "counter", countLabel: "things" },
  ] },
  suites: { scoped: [], battery: { name: "battery", command: ["echo", "b"], class: "write" } },
});

describe("packs/init entry bounds", () => {
  test("detectLayout junk root is a named refusal, never cwd scan", () => {
    for (const junk of [null, 42, "", {}, []]) {
      expect(() => detectLayout(junk as any)).toThrow(/pack init: layout root/);
    }
    expect(() => detectLayout("x".repeat(100_000))).toThrow(/pack init: layout root/);
    const dir = mkdtempSync(join(tmpdir(), "ra-init-"));
    try {
      expect(detectLayout(dir).languages).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("buildPackFromLayout junk layout denies to git-only pack, no raw TypeError", () => {
    const pack = buildPackFromLayout("demo", "/tmp", null as any);
    expect(pack.name).toBe("demo");
    expect(pack.languages).toEqual(["unknown"]);
    const bare = buildPackFromLayout("demo", "/tmp", { languages: "typescript", notes: "hi" } as any);
    expect(bare.languages).toEqual(["unknown"]);
    expect(bare.conventions.notes).toEqual([]);
  });

  test("shell-metachar layout dirs refuse by name before bash interpolation", () => {
    expect(() => buildPackFromLayout("demo", "/tmp",
      { languages: [], notes: [], godot: { gameDir: "a; rm -rf / #", testsDir: null } } as any))
      .toThrow(/pack init: layout dir/);
    expect(() => buildPackFromLayout("demo", "/tmp",
      { languages: [], notes: [], python: { testDir: "$(evil)" } } as any))
      .toThrow(/pack init: layout dir/);
    expect(() => buildPackFromLayout("demo", "/tmp",
      { languages: [], notes: [], go: { moduleDir: "a b" } } as any))
      .toThrow(/pack init: layout dir/);
  });

  test("junk ts runner/testGlobs deny to defaults; valid layout identical", () => {
    const pack = buildPackFromLayout("demo", "/tmp", {
      languages: ["typescript"], notes: [],
      ts: { runner: "evil;rm", hasTypeScript: true, hasEslint: false, testScript: null, typecheckScript: null, testGlobs: "**/*.test.ts" },
    } as any);
    const scoped = pack.suites.scoped.find((s) => s.name === "ts-test")!;
    expect(scoped.command[0]).toBe("npm");
    expect(scoped.pattern).toBe("**/*.test.ts");
    const ok = buildPackFromLayout("demo", "/tmp", {
      languages: ["typescript"], notes: ["n"],
      ts: { runner: "bun", hasTypeScript: true, hasEslint: false, testScript: "bun test", typecheckScript: null, testGlobs: ["**/*.test.ts"] },
    } as any);
    expect(ok.suites.scoped.find((s) => s.name === "ts-test")!.command).toEqual(["bun", "test", "{file}"]);
    expect(ok.conventions.notes).toEqual(["n"]);
  });

  test("renderRaMd junk renders bounded defaults; hostile fields capped; normal identical", () => {
    expect(renderRaMd(null as any, null as any)).toContain("RA project brief");
    const huge = renderRaMd({
      name: "x".repeat(100_000), description: "y".repeat(100_000), root: "/tmp",
      languages: ["ts"], suites: { scoped: [], battery: { command: ["b"] } }, tools: [],
      claims: { recordDir: "/c", scopeRule: "s" },
      conventions: { notes: Array(10_000).fill("n".repeat(1000)) },
    } as any, { languages: ["ts"], notes: [] } as any);
    expect(huge.length).toBeLessThan(60_000);
    expect(huge).toContain("truncated in render");
    const pack = buildPackFromLayout("demo", "/tmp", emptyLayout());
    const md = renderRaMd(pack, emptyLayout());
    expect(md).toContain("# demo — RA project brief");
    expect(md).toContain("`git-head` (read)");
    expect(md).not.toContain("truncated in render");
  });

  test("initPack junk opts/dir/name/packsDir are named refusals, nothing written to cwd", () => {
    expect(() => initPack(null as any)).toThrow(/pack init:/);
    expect(() => initPack({ dir: 42 } as any)).toThrow(/pack init:/);
    expect(() => initPack({ dir: "" } as any)).toThrow(/pack init:/);
    expect(() => initPack({ dir: "/tmp", name: 42 } as any)).toThrow(/pack init:/);
    expect(() => initPack({ dir: "/tmp", packsDir: 42 } as any)).toThrow(/pack init:/);
    try {
      initPack({ dir: "/tmp", name: "a".repeat(100_000) });
      throw new Error("should have refused");
    } catch (e) {
      expect((e as Error).message).toContain("pack init:");
      expect((e as Error).message.length).toBeLessThan(600);
    }
  });

  test("initPack valid scaffold identical", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-init-"));
    const packsDir = mkdtempSync(join(tmpdir(), "ra-packs-"));
    try {
      const out = initPack({ dir, name: "demo", packsDir });
      expect(out.pack.name).toBe("demo");
      expect(out.packPath).toBe(join(packsDir, "demo.json"));
      expect(out.raMdPath).toBe(join(dir, "RA.md"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(packsDir, { recursive: true, force: true });
    }
  });
});

describe("packs/proof entry bounds", () => {
  test("parsers deny junk to empty/zero/null, no raw TypeError", () => {
    expect(parseEvidenceBlocks(null as any).size).toBe(0);
    expect(parseEvidenceBlocks(42 as any).size).toBe(0);
    expect(countPaths(null as any)).toBe(0);
    expect(bareCount(null as any)).toBeNull();
    expect(itemCountFromBlock(null as any, "5")).toBeNull();
    expect(itemLine(null as any, undefined)).toContain("no evidence");
  });

  test("bareCount never Infinity; normal counts identical", () => {
    expect(bareCount("9".repeat(100_000))).toBeNull();
    expect(bareCount("42")).toBe(42);
    expect(bareCount(" 7\n")).toBe(7);
    expect(bareCount("git log")).toBeNull();
    expect(countPaths("a/b.ts\nc/d.js\nnot a path")).toBe(2);
    const blocks = parseEvidenceBlocks("[proof-a] hello\n[proof-b] world");
    expect(blocks.get("proof-a")).toBe("hello");
    expect(blocks.get("proof-b")).toBe("world");
  });

  test("itemLine label echo capped; normal line identical", () => {
    const line = itemLine({ kind: "tool", label: "x".repeat(100_000) } as any, "5");
    expect(line.length).toBeLessThan(700);
    expect(itemLine(proofPack().inventory.items[2], "5")).toBe("Count: 5 things");
    expect(itemLine(proofPack().inventory.items[0], "a\nb")).toBe("README: evidence captured (2 lines)");
  });

  test("groupsOf junk denies to empty/skips junk entries; normal identical", () => {
    expect(groupsOf(null as any)).toEqual([]);
    expect(groupsOf({ inventory: { items: "abc" } } as any)).toEqual([]);
    expect(groupsOf({ inventory: { items: [null, 42, { group: "g" }, { group: 7 }] } } as any)).toEqual(["g"]);
    expect(groupsOf(proofPack())).toEqual(["docs", "suites"]);
  });

  test("buildProofTasks junk pack/mode refuse by name, junk entries skipped", () => {
    expect(() => buildProofTasks(null as any, "legion")).toThrow(/pack proof:/);
    expect(() => buildProofTasks(proofPack(), "evil" as any)).toThrow(/pack proof: mode/);
    const tasks = buildProofTasks(
      { name: "p", inventory: { items: [null, 42, proofPack().inventory.items[1]] } } as any, "legion");
    expect(tasks.map((t) => t.id)).toContain("proof-t-tests");
    const ok = buildProofTasks(proofPack(), "legion");
    expect(ok.map((t) => t.id)).toEqual([
      "proof-t-readme", "proof-t-tests", "proof-t-count", "proof-t-tests-again",
      "proof-s-docs", "proof-s-suites", "proof-v-cross", "proof-d-report",
    ]);
    const base = buildProofTasks(proofPack(), "baseline");
    expect(base.map((t) => t.id)).toContain("proof-b-draft");
  });

  test("buildProofTasks item count capped (no O(n^2) hang)", () => {
    const items = Array.from({ length: 100_000 }, (_, i) =>
      ({ id: `i${i}`, label: "x", group: `g${i}`, kind: "read", file: "f" }));
    const tasks = buildProofTasks({ name: "p", inventory: { items } } as any, "legion");
    expect(tasks.length).toBeLessThanOrEqual(1024 + 1024 + 2);
  }, 5_000);

  test("extractInventory junk denies to empty/missing; normal identical", () => {
    expect(extractInventory(null as any, null as any)).toEqual([]);
    const junk = extractInventory(proofPack(), { results: "abc" } as any);
    expect(junk.length).toBe(3);
    expect(junk[2]!.count).toBeNull();
    const ok = extractInventory(proofPack(), { results: [
      null,
      { taskId: "proof-t-tests", artifacts: ["a.ts", "b.ts"], summary: "2" },
      { taskId: "proof-t-count", artifacts: [], summary: "9" },
      { taskId: "proof-t-readme", artifacts: [], summary: "l1\nl2" },
    ] } as any);
    expect(ok[1]!.count).toBe(2);
    expect(ok[2]!.count).toBe(9);
    expect(ok[0]!.detail).toContain("2 lines captured");
  });

  test("packHookRuntime junk pack/hooks refuse by name (policy never silently dropped)", () => {
    expect(() => packHookRuntime(null as any)).toThrow(/pack proof:/);
    expect(() => packHookRuntime({ name: "p", root: "/tmp", hooks: "abc" } as any)).toThrow(/pack proof:.*hooks/);
    expect(() => packHookRuntime({ name: "p", root: "/tmp", hooks: [null] } as any)).toThrow(/pack proof:.*hooks/);
    expect(packHookRuntime(proofPack())).toBeDefined();
  });

  test("snapshotFleetTree junk root is a named refusal, never cwd snapshot", async () => {
    await expect(snapshotFleetTree(null as any)).rejects.toThrow(/pack proof: snapshot root/);
    await expect(snapshotFleetTree(42 as any)).rejects.toThrow(/pack proof: snapshot root/);
    await expect(snapshotFleetTree("")).rejects.toThrow(/pack proof: snapshot root/);
  });

  test("runFleetProof junk pack/opts refuse by name before any run", async () => {
    await expect(runFleetProof(null as any)).rejects.toThrow(/pack proof:/);
    await expect(runFleetProof({ name: "p", root: "/tmp", inventory: { items: "abc" } } as any, null as any))
      .rejects.toThrow(/no inventory spec/);
  });
});
