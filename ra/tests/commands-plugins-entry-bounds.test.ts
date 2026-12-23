// W1-m: commands/plugins.ts dispatch entry null/hostile bounds.
// Negative control (2026-12-23 probe at 41a5326): null args raw-
// threw TypeError on destructure, string args iterated char-wise
// ('v' unknown action), non-string name crashed on startsWith,
// null/hostile opts crashed on read, junk home type crashed in
// path join, 100k argv accepted, huge action/name echoed whole
// (102,105 / 100,014 chars). No paid models.
import { afterAll, describe, expect, test } from "bun:test";
import { pluginsCommand, PLUGINS_ARGS_MAX } from "../src/commands/plugins.ts";
import { UsageError } from "../src/exit-codes.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const huge = "x".repeat(100_000);

describe("commands/plugins dispatch entry bounds", () => {
  test("junk args refuse by name, never raw TypeError", () => {
    const home = tmp.dir("ra-plugins-entry-");
    for (const args of [null, undefined, "verify", 42, {}]) {
      expect(() => pluginsCommand(args as never, { home })).toThrow(UsageError);
      expect(() => pluginsCommand(args as never, { home })).toThrow(/arguments must be a list/);
    }
    for (const args of [[null], [42], ["verify", 123], ["import", {}], [undefined]]) {
      expect(() => pluginsCommand(args as never, { home })).toThrow(/must be a string/);
    }
  });

  test("argv over the 64 cap refuses whole; at-cap still parses", () => {
    const home = tmp.dir("ra-plugins-entry-");
    expect(() => pluginsCommand(Array(PLUGINS_ARGS_MAX + 1).fill("--json"), { home }))
      .toThrow(/over the 64-argument cap/);
    const help = pluginsCommand(["help", ...Array(PLUGINS_ARGS_MAX - 1).fill("--json")], { home });
    expect(help.code).toBe(0);
    expect(help.text).toContain("plugins import <name>");
  });

  test("junk opts/home refuse by name, never raw throw or silent HOME fallback", () => {
    const home = tmp.dir("ra-plugins-entry-");
    const hostile = Object.defineProperty({}, "home", { get() { throw new Error("boom"); } });
    expect(() => pluginsCommand(["list-imported"], hostile as never)).toThrow(/options could not be read/);
    for (const bad of [123, {}, huge, home + "\x00", home + "\n"]) {
      expect(() => pluginsCommand(["list-imported"], { home: bad } as never))
        .toThrow(/home must be a path/);
    }
    // null opts = omitted opts (documented default); help touches no fs
    expect(pluginsCommand([], null as never).code).toBe(0);
  });

  test("huge action/name echoes are bounded, truncation named", () => {
    const home = tmp.dir("ra-plugins-entry-");
    const err = (() => { try { pluginsCommand([huge], { home }); } catch (e) { return e as Error; } })();
    expect(err).toBeInstanceOf(UsageError);
    expect(err!.message).toContain("truncated in plugins render: 100000 chars");
    expect(err!.message.length).toBeLessThan(3_000);
    const removed = pluginsCommand(["remove", huge], { home });
    expect(removed.code).toBe(1);
    expect(removed.text).toContain("truncated in plugins render: 100000 chars");
    expect(removed.text.length).toBeLessThan(1_000);
    const imported = pluginsCommand(["import", huge], { home });
    expect(imported.code).toBe(1);
    expect(imported.text.length).toBeLessThan(1_000);
  });

  test("normal dispatch unchanged (help, list-imported, verify, unknown)", () => {
    const home = tmp.dir("ra-plugins-entry-");
    expect(pluginsCommand([], { home }).code).toBe(0);
    expect(pluginsCommand(["help"], { home }).text).toContain("ra plugins import <name>");
    expect(pluginsCommand(["list-imported"], { home }).text).toBe("No imports yet. Run: ra plugins");
    const verify = pluginsCommand(["verify", "nope"], { home });
    expect(verify.code).toBe(1);
    expect(verify.text).toBe("Not imported: nope. Try: ra plugins list-imported");
    expect(() => pluginsCommand(["frobnicate"], { home }))
      .toThrow("unknown plugins action 'frobnicate'");
    expect(() => pluginsCommand(["import"], { home })).toThrow(/Usage: ra plugins import <name>/);
  });

  test("exactly-cap echoes stay byte-identical (no truncation marker)", () => {
    const home = tmp.dir("ra-plugins-entry-");
    const name = "y".repeat(512);
    const removed = pluginsCommand(["remove", name], { home });
    expect(removed.text).toBe(`Not imported: ${name}`);
    const over = pluginsCommand(["remove", "y".repeat(513)], { home });
    expect(over.text).toContain("truncated in plugins render: 513 chars");
  });
});
