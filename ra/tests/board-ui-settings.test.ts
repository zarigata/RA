// tests/board-ui-settings.test.ts — P10.5 small slice 4 (2026-12-19):
// Board settings-UI toggle for `ui.egyptian` / `ui.splash`, closing
// slice 3's "no settings-UI toggle yet" residual. Contract: only the
// two strict booleans are writable, only in the user's own config
// (cwd-tier project config refused by name, missing config refused —
// setup owns creation), other keys preserved, candidate validated
// before the atomic write, env override reported honestly
// (config vs effective vs deciding layer).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readUiSettings, writeUiSettings } from "../src/server/board-ui-settings.ts";
import { AgentTreeStore, BOARD_API_ROUTES, buildBoardState, CLIENT_JS, handleBoardApi, renderBoard } from "../src/server/web.ts";
import { ROUTE_BODY_CAPS } from "../src/server/daemon.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture(config: unknown | string | null) {
  const dir = mkdtempSync(join(tmpdir(), "ra-ui-settings-"));
  dirs.push(dir);
  const home = join(dir, "home");
  const cwd = join(dir, "proj");
  const root = join(dir, "root");
  mkdirSync(join(home, ".ra"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(root, { recursive: true });
  const file = join(home, ".ra", "ra.json");
  if (config !== null) {
    writeFileSync(file, typeof config === "string" ? config : JSON.stringify(config, null, 2));
  }
  return { dir, home, cwd, root, file, deps: { env: {}, cwd, home, root } };
}

describe("readUiSettings", () => {
  test("unset config = plain defaults, writable, source default", () => {
    const f = fixture({ model: "m" });
    const s = readUiSettings(f.deps);
    expect(s.egyptian).toEqual({ config: null, effective: false, source: "default" });
    expect(s.splash).toEqual({ config: null, effective: false, source: "default" });
    expect(s.writable).toBe(true);
    expect(s.reason).toBeNull();
    expect(s.file).toBe(f.file);
  });

  test("config opt-ins read back effective with source config", () => {
    const f = fixture({ model: "m", ui: { egyptian: true, splash: false } });
    const s = readUiSettings(f.deps);
    expect(s.egyptian).toEqual({ config: true, effective: true, source: "config" });
    expect(s.splash).toEqual({ config: false, effective: false, source: "config" });
  });

  test("env wins over config and is named as the deciding layer", () => {
    const f = fixture({ model: "m", ui: { egyptian: true, splash: true } });
    const s = readUiSettings({ ...f.deps, env: { RA_EGYPTIAN: "0", RA_NO_SPLASH: "1" } });
    expect(s.egyptian).toEqual({ config: true, effective: false, source: "env" });
    expect(s.splash).toEqual({ config: true, effective: false, source: "env" });
    const s2 = readUiSettings({ ...f.deps, env: { RA_EGYPTIAN: "1" } });
    expect(s2.egyptian.effective).toBe(true);
    expect(s2.egyptian.source).toBe("env");
  });

  test("hostile config values fail plain, never enable", () => {
    const f = fixture({ model: "m", ui: { egyptian: "yes", splash: 1 } });
    const s = readUiSettings(f.deps);
    expect(s.egyptian.config).toBeNull();
    expect(s.egyptian.effective).toBe(false);
    expect(s.splash.effective).toBe(false);
  });

  test("missing config: not writable, named reason, plain defaults", () => {
    const f = fixture(null);
    const s = readUiSettings(f.deps);
    expect(s.writable).toBe(false);
    expect(s.reason).toBe("config_missing");
    expect(s.file).toBeNull();
    expect(s.egyptian.effective).toBe(false);
    expect(s.plainMessage).toContain("setup");
  });

  test("cwd-tier project config is ignored and not writable", () => {
    const f = fixture(null);
    writeFileSync(join(f.cwd, "ra.json"), JSON.stringify({ model: "m", ui: { egyptian: true } }));
    const s = readUiSettings(f.deps);
    expect(s.writable).toBe(false);
    expect(s.reason).toBe("config_project_tier");
    expect(s.egyptian.config).toBeNull();
    expect(s.egyptian.effective).toBe(false);
  });

  test("corrupt config: not writable, never throws", () => {
    const f = fixture("{not json");
    const s = readUiSettings(f.deps);
    expect(s.writable).toBe(false);
    expect(s.reason).toBe("config_unreadable");
    expect(s.egyptian.effective).toBe(false);
  });
});

describe("writeUiSettings", () => {
  test("writes one boolean, preserves other keys, returns fresh state", () => {
    const f = fixture({ model: "m", theme: "stone", ui: { splash: true } });
    const out = writeUiSettings({ egyptian: true }, f.deps);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error(out.error);
    expect(out.state.egyptian).toEqual({ config: true, effective: true, source: "config" });
    const saved = JSON.parse(readFileSync(f.file, "utf8"));
    expect(saved).toEqual({ model: "m", theme: "stone", ui: { splash: true, egyptian: true } });
  });

  test("writes both booleans and can turn them back off", () => {
    const f = fixture({ model: "m" });
    expect(writeUiSettings({ egyptian: true, splash: true }, f.deps).ok).toBe(true);
    const out = writeUiSettings({ egyptian: false, splash: false }, f.deps);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error(out.error);
    expect(out.state.egyptian.effective).toBe(false);
    expect(out.state.splash.effective).toBe(false);
  });

  test("hostile bodies refused by name, file byte-identical", () => {
    const f = fixture({ model: "m" });
    const before = readFileSync(f.file, "utf8");
    const cases: Array<[unknown, string]> = [
      [null, "invalid_body"],
      [[], "invalid_body"],
      ["egyptian", "invalid_body"],
      [{}, "empty_setting"],
      [{ theme: "crt" }, "unknown_setting"],
      [{ egyptian: true, model: "x" }, "unknown_setting"],
      [{ egyptian: "true" }, "invalid_setting_value"],
      [{ splash: 1 }, "invalid_setting_value"],
      [{ egyptian: null }, "invalid_setting_value"],
      [{ egyptian: { nested: true } }, "invalid_setting_value"],
    ];
    for (const [body, error] of cases) {
      const out = writeUiSettings(body, f.deps);
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("expected refusal");
      expect(out.error).toBe(error);
      expect(out.status).toBe(400);
      expect(readFileSync(f.file, "utf8")).toBe(before);
    }
  });

  test("missing / cwd-tier / corrupt config refused, nothing created", () => {
    const missing = fixture(null);
    const out1 = writeUiSettings({ egyptian: true }, missing.deps);
    expect(out1.ok).toBe(false);
    if (!out1.ok) expect(out1.error).toBe("config_missing");

    const proj = fixture(null);
    const projFile = join(proj.cwd, "ra.json");
    writeFileSync(projFile, JSON.stringify({ model: "m" }));
    const out2 = writeUiSettings({ egyptian: true }, proj.deps);
    expect(out2.ok).toBe(false);
    if (!out2.ok) expect(out2.error).toBe("config_project_tier");
    expect(JSON.parse(readFileSync(projFile, "utf8"))).toEqual({ model: "m" });

    const corrupt = fixture("{nope");
    const out3 = writeUiSettings({ splash: true }, corrupt.deps);
    expect(out3.ok).toBe(false);
    if (!out3.ok) expect(out3.error).toBe("config_unreadable");
    expect(readFileSync(corrupt.file, "utf8")).toBe("{nope");
  });

  test("non-object ui refused, file untouched", () => {
    const f = fixture({ model: "m", ui: "egyptian" });
    const before = readFileSync(f.file, "utf8");
    const out = writeUiSettings({ egyptian: true }, f.deps);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("ui_not_object");
    expect(readFileSync(f.file, "utf8")).toBe(before);
  });

  test("pre-existing invalid config blocks the write (validate-before-write)", () => {
    const f = fixture({ model: 42 });
    const before = readFileSync(f.file, "utf8");
    const out = writeUiSettings({ egyptian: true }, f.deps);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("config_invalid");
    expect(readFileSync(f.file, "utf8")).toBe(before);
  });

  test("env override: write lands in config, effective stays env-decided", () => {
    const f = fixture({ model: "m" });
    const out = writeUiSettings({ egyptian: true }, { ...f.deps, env: { RA_EGYPTIAN: "0" } });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error(out.error);
    expect(out.state.egyptian).toEqual({ config: true, effective: false, source: "env" });
  });
});

describe("Board wiring", () => {
  test("route table + body cap registered", () => {
    expect(BOARD_API_ROUTES["/api/ui-settings"]).toEqual(["GET", "POST"]);
    expect(ROUTE_BODY_CAPS["/api/ui-settings"]).toBe(16_384);
  });

  test("GET/POST through handleBoardApi with injected config", async () => {
    const f = fixture({ model: "m" });
    const deps = { cwd: f.cwd, home: f.home, uiSettingsEnv: {}, uiSettingsRoot: f.root };
    const get = await handleBoardApi(new Request("http://x/api/ui-settings"), new URL("http://x/api/ui-settings"), deps);
    expect(get?.status).toBe(200);
    const getBody = await get!.json() as any;
    expect(getBody.ok).toBe(true);
    expect(getBody.settings.writable).toBe(true);

    const post = await handleBoardApi(
      new Request("http://x/api/ui-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ splash: true }) }),
      new URL("http://x/api/ui-settings"), deps);
    expect(post?.status).toBe(200);
    const postBody = await post!.json() as any;
    expect(postBody.settings.splash.config).toBe(true);
    expect(JSON.parse(readFileSync(f.file, "utf8")).ui).toEqual({ splash: true });

    const bad = await handleBoardApi(
      new Request("http://x/api/ui-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{nope" }),
      new URL("http://x/api/ui-settings"), deps);
    expect(bad?.status).toBe(400);
    const badBody = await bad!.json() as any;
    expect(badBody.error).toBe("invalid_json");
    expect(badBody.plainMessage).toContain("nothing was saved");
  });

  test("rendered section: both toggles, live status, advanced endpoint note", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null);
    for (const mode of ["starter", "advanced"] as const) {
      const html = renderBoard(state, { mode });
      expect(html).toContain('id="display-section"');
      expect(html).toContain('id="ui-egyptian-toggle"');
      expect(html).toContain('aria-label="Egyptian styling"');
      expect(html).toContain('id="ui-splash-toggle"');
      expect(html).toContain('aria-label="Startup splash"');
      expect(html).toContain('id="display-status" role="status" aria-live="polite"');
      // toggles start disabled until the settings load proves writable
      expect(html).toContain('aria-pressed="false" aria-label="Egyptian styling" disabled');
    }
    expect(CLIENT_JS).toContain("/api/ui-settings");
    expect(CLIENT_JS).toContain("ui-egyptian-toggle");
    expect(CLIENT_JS).toContain("ui-splash-toggle");
  });
});
