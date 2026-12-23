// W1-m (2026-12-23): board-ui-settings delegate core null/hostile
// bounds. Pre-fix proven live: null deps, throwing deps/env/body
// getters, wrong-type root/cwd/home crashed raw; non-string env
// values misreported as deciding layer; unknown-setting echo
// unbounded. Fix: snapshot once, unreadable fields drop,
// present-but-unusable dirs fail closed (never the real config),
// body snapshot refuses by name, echoes capped.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readUiSettings, writeUiSettings } from "../src/server/board-ui-settings.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "ra-ui-settings-bounds-"));
  dirs.push(dir);
  const home = join(dir, "home"), cwd = join(dir, "proj"), root = join(dir, "root");
  mkdirSync(join(home, ".ra"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(root, { recursive: true });
  const file = join(root, "ra.json");
  writeFileSync(file, JSON.stringify({ model: "m", ui: { egyptian: true } }));
  return { dir, home, cwd, root, file, deps: { env: {}, cwd, home, root } };
}
const throwing = (k: string) => Object.defineProperty({}, k, { enumerable: true, get() { throw new Error("boom"); } });

describe("board-ui-settings core bounds", () => {
  test("null/non-object/throwing-getter deps read defaults, never throw", () => {
    for (const deps of [null, "x", 42, throwing("env"), throwing("root")]) {
      const s = readUiSettings(deps as never);
      expect(typeof s.writable).toBe("boolean");
      expect(s.egyptian.source).toBeDefined();
    }
    const f = fixture();
    const w = writeUiSettings({ egyptian: false }, null as never);
    expect(w.ok).toBe(false); // default location refused/never fixture file
    expect(JSON.parse(readFileSync(f.file, "utf8")).ui.egyptian).toBe(true);
  });

  test("present-but-unusable dirs fail closed, fixture untouched", () => {
    const f = fixture();
    for (const bad of [{ root: 42 }, { cwd: 42 }, { home: {} }, { root: "/".repeat(5000) }, { root: "/tmp\0x" }, { root: "" }]) {
      const s = readUiSettings({ ...f.deps, ...bad } as never);
      expect(s.writable).toBe(false);
      expect(s.reason).toBe("config_unreadable");
      expect(s.file).toBeNull();
      const w = writeUiSettings({ egyptian: false }, { ...f.deps, ...bad } as never);
      expect(w.ok).toBe(false);
      if (!w.ok) expect(w.status).toBe(409);
    }
    expect(JSON.parse(readFileSync(f.file, "utf8")).ui.egyptian).toBe(true);
  });

  test("hostile env: throwing getters/non-string values drop, config decides", () => {
    const f = fixture();
    for (const env of [
      throwing("RA_EGYPTIAN"),
      { RA_EGYPTIAN: 1 },
      { RA_EGYPTIAN: { toString() { throw new Error("boom"); } } },
      { RA_EGYPTIAN: "1".repeat(10_000) },
      "x",
    ]) {
      const s = readUiSettings({ ...f.deps, env } as never);
      expect(s.egyptian).toEqual({ config: true, effective: true, source: "config" });
    }
    // Real env still wins and is named.
    const s = readUiSettings({ ...f.deps, env: { RA_EGYPTIAN: "0" } });
    expect(s.egyptian).toEqual({ config: true, effective: false, source: "env" });
  });

  test("hostile body refuses by name, file byte-identical, no pollution", () => {
    const f = fixture();
    const before = readFileSync(f.file, "utf8");
    for (const body of [
      throwing("egyptian"),
      new Proxy({}, { ownKeys() { throw new Error("boom"); } }),
      JSON.parse('{"__proto__":{"polluted":1},"egyptian":false}'),
    ]) {
      const w = writeUiSettings(body, f.deps);
      expect(w.ok).toBe(false);
      if (!w.ok) expect(w.status).toBe(400);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(readFileSync(f.file, "utf8")).toBe(before);
  });

  test("unknown-setting echo capped; normal write identical", () => {
    const f = fixture();
    const huge: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) huge["k" + i] = true;
    const w = writeUiSettings(huge, f.deps);
    expect(w.ok).toBe(false);
    if (!w.ok) { expect(w.error).toBe("unknown_setting"); expect(w.message.length).toBeLessThan(300); }
    const w2 = writeUiSettings({ ["x".repeat(10_000)]: true }, f.deps);
    expect(w2.ok).toBe(false);
    if (!w2.ok) expect(w2.message.length).toBeLessThan(300);
    const ok = writeUiSettings({ splash: true }, f.deps);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.state.splash).toEqual({ config: true, effective: true, source: "config" });
    expect(JSON.parse(readFileSync(f.file, "utf8"))).toEqual({ model: "m", ui: { egyptian: true, splash: true } });
  });
});
