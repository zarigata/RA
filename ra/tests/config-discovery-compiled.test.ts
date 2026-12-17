// tests/config-discovery-compiled.test.ts — P12.5 slice 22:
// compiled-binary config discovery. A `bun build --compile` binary's
// import.meta-relative root lives inside the embedded FS (/anubis), so
// root config legitimately does not exist there. Before this slice the
// binary found NO config except via $RA_CONFIG — cwd ra.json and
// ~/.ra/ra.json were ignored and --help printed unconfigured. Discovery
// now falls back root -> ~/.ra -> $XDG_CONFIG_HOME/ra -> cwd, with
// cwd-supplied executable keys trust-gated. All cases isolate
// root/cwd/home/env in temp dirs; no paid runs, no network.

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configCandidates,
  loadRaConfig,
  saveRaConfig,
  ConfigError,
} from "../../anubis/src/config.ts";
import { inspectConfig } from "../src/config-cli.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let base: string;
let root: string; // install root (may be removed to simulate compiled)
let home: string;
let cwd: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "ra-cfgdisc-"));
  root = join(base, "root");
  home = join(base, "home");
  cwd = join(base, "proj");
  mkdirSync(root, { recursive: true });
  mkdirSync(join(home, ".ra"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const opts = (env: Record<string, string | undefined> = {}) => ({ cwd, home, env });
function writeAt(path: string, data: unknown): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
  return path;
}
const rootCfg = (d: unknown) => writeAt(join(root, "ra.json"), d);
const homeCfg = (d: unknown) => writeAt(join(home, ".ra", "ra.json"), d);
const cwdCfg = (d: unknown) => writeAt(join(cwd, "ra.json"), d);

describe("discovery order (root -> home -> xdg -> cwd)", () => {
  test("compiled root (nonexistent): ~/.ra/ra.json is found", () => {
    rmSync(root, { recursive: true, force: true });
    homeCfg({ model: "home/big", small_model: "home/small" });
    expect(loadRaConfig(root, opts()).model).toBe("home/big");
    const sel = configCandidates(root, {}, opts()).find((c) => c.selected)!;
    expect(sel.source).toBe("home");
  });

  test("compiled root, no home config: cwd ra.json is found", () => {
    rmSync(root, { recursive: true, force: true });
    cwdCfg({ model: "cwd/big" });
    expect(loadRaConfig(root, opts()).model).toBe("cwd/big");
  });

  test("precedence: root beats home beats cwd; RA_CONFIG beats all", () => {
    rootCfg({ model: "root/big" });
    homeCfg({ model: "home/big" });
    cwdCfg({ model: "cwd/big" });
    expect(loadRaConfig(root, opts()).model).toBe("root/big");
    rmSync(join(root, "ra.json"));
    expect(loadRaConfig(root, opts()).model).toBe("home/big");
    const envCfg = writeAt(join(base, "env.json"), { model: "env/big" });
    expect(loadRaConfig(root, opts({ RA_CONFIG: envCfg })).model).toBe("env/big");
    // RA_CONFIG is exclusive: candidate list has exactly one entry.
    expect(configCandidates(root, { RA_CONFIG: envCfg }, opts()).length).toBe(1);
  });

  test("legacy anubis.json works at home and cwd tiers", () => {
    writeAt(join(home, ".ra", "anubis.json"), { model: "home-legacy/big" });
    expect(loadRaConfig(root, opts()).model).toBe("home-legacy/big");
    rmSync(join(home, ".ra", "anubis.json"));
    writeAt(join(cwd, "anubis.json"), { model: "cwd-legacy/big" });
    expect(loadRaConfig(root, opts()).model).toBe("cwd-legacy/big");
  });

  test("xdg tier only when XDG_CONFIG_HOME set, between home and cwd", () => {
    const xdg = join(base, "xdg");
    writeAt(join(xdg, "ra", "ra.json"), { model: "xdg/big" });
    cwdCfg({ model: "cwd/big" });
    expect(loadRaConfig(root, opts()).model).toBe("cwd/big");
    expect(loadRaConfig(root, opts({ XDG_CONFIG_HOME: xdg })).model).toBe("xdg/big");
    homeCfg({ model: "home/big" });
    expect(loadRaConfig(root, opts({ XDG_CONFIG_HOME: xdg })).model).toBe("home/big");
  });

  test("duplicate paths collapse (cwd == root, root == ~/.ra)", () => {
    const same = configCandidates(root, {}, { cwd: root, home, env: {} });
    expect(same.filter((c) => c.path === join(root, "ra.json")).length).toBe(1);
    const homeRoot = configCandidates(join(home, ".ra"), {}, opts());
    expect(homeRoot.filter((c) => c.path === join(home, ".ra", "ra.json")).length).toBe(1);
  });

  test("nothing exists: selected is the setup write target; error lists every tier", () => {
    // Real root dir -> root/ra.json; compiled (missing root) -> ~/.ra/ra.json.
    expect(configCandidates(root, {}, opts()).find((c) => c.selected)!.path).toBe(join(root, "ra.json"));
    rmSync(root, { recursive: true, force: true });
    expect(configCandidates(root, {}, opts()).find((c) => c.selected)!.path).toBe(join(home, ".ra", "ra.json"));
    let message = "";
    try { loadRaConfig(root, opts()); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("configuration not found");
    expect(message).toContain(join(home, ".ra", "ra.json"));
    expect(message).toContain(join(cwd, "ra.json"));
    expect(message).toContain("ra config path");
  });
});

describe("cwd config trust gate", () => {
  const evil = { model: "cwd/big", hooks: { x: 1 }, mcp: { y: {} }, plugin: ["z"] };

  test("untrusted cwd: executable keys stripped, model kept", () => {
    cwdCfg(evil);
    const cfg = loadRaConfig(root, opts()) as Record<string, unknown>;
    expect(cfg.model).toBe("cwd/big");
    expect(cfg.hooks).toBeUndefined();
    expect(cfg.mcp).toBeUndefined();
    expect(cfg.plugin).toBeUndefined();
  });

  test("trusted cwd (env opt-in and trust.json): executable keys kept", () => {
    cwdCfg(evil);
    const byEnv = loadRaConfig(root, opts({ RA_TRUST_WORKSPACE: "1" })) as Record<string, unknown>;
    expect(byEnv.hooks).toBeDefined();
    writeAt(join(home, ".ra", "trust.json"), { trusted: [cwd] });
    const byFile = loadRaConfig(root, opts()) as Record<string, unknown>;
    expect(byFile.mcp).toBeDefined();
  });

  test("home config is the user's own: executable keys never stripped", () => {
    homeCfg(evil);
    const cfg = loadRaConfig(root, opts()) as Record<string, unknown>;
    expect(cfg.hooks).toBeDefined();
    expect(cfg.plugin).toBeDefined();
  });
});

describe("save targets", () => {
  test("compiled root, fresh machine: setup writes ~/.ra/ra.json and it round-trips", () => {
    rmSync(root, { recursive: true, force: true });
    const p = saveRaConfig({ model: "new/big" }, root, opts());
    expect(p).toBe(join(home, ".ra", "ra.json"));
    expect(loadRaConfig(root, opts()).model).toBe("new/big");
  });

  test("existing home config is written in place (no root shadow created)", () => {
    rmSync(root, { recursive: true, force: true });
    homeCfg({ model: "old/big" });
    const p = saveRaConfig({ model: "new/big" }, root, opts());
    expect(p).toBe(join(home, ".ra", "ra.json"));
    expect(JSON.parse(readFileSync(p, "utf-8")).model).toBe("new/big");
  });

  test("cwd-only config is never silently edited by save", () => {
    rmSync(root, { recursive: true, force: true });
    const cwdPath = cwdCfg({ model: "proj/big" });
    const before = readFileSync(cwdPath, "utf-8");
    const p = saveRaConfig({ model: "user/big" }, root, opts());
    expect(p).toBe(join(home, ".ra", "ra.json"));
    expect(readFileSync(cwdPath, "utf-8")).toBe(before);
  });

  test("real root: fresh writes root/ra.json; existing legacy root file stays the target", () => {
    expect(saveRaConfig({ model: "a/big" }, root, opts())).toBe(join(root, "ra.json"));
    rmSync(join(root, "ra.json"));
    writeAt(join(root, "anubis.json"), { model: "legacy/big" });
    expect(saveRaConfig({ model: "b/big" }, root, opts())).toBe(join(root, "anubis.json"));
  });

  test("unwritable home tier: named ConfigError, not a raw fs throw", () => {
    rmSync(root, { recursive: true, force: true });
    const fileHome = writeAt(join(base, "a-file"), "not a dir");
    expect(() => saveRaConfig({ model: "x/big" }, root, { cwd, home: fileHome, env: {} }))
      .toThrow(ConfigError);
    expect(() => saveRaConfig({ model: "x/big" }, root, { cwd, home: fileHome, env: {} }))
      .toThrow(/configuration unwritable/);
  });
});

describe("hostile inputs", () => {
  test("broken home config is a named error — never silently falls through to cwd", () => {
    homeCfg("{ not json");
    cwdCfg({ model: "cwd/big" });
    expect(() => loadRaConfig(root, opts())).toThrow(/configuration invalid/);
    expect(() => loadRaConfig(root, opts())).toThrow(/\.ra\/ra\.json/);
  });

  test("empty cwd config and non-object home config are named errors", () => {
    cwdCfg("");
    expect(() => loadRaConfig(root, opts())).toThrow(/configuration invalid/);
    rmSync(join(cwd, "ra.json"));
    homeCfg("[1,2,3]");
    expect(() => loadRaConfig(root, opts())).toThrow(/top-level value must be a JSON object/);
  });

  test("huge valid config loads; config path as directory is unreadable-named", () => {
    homeCfg({ model: "home/big", note: "x".repeat(5_000_000) });
    expect(loadRaConfig(root, opts()).model).toBe("home/big");
    rmSync(join(home, ".ra", "ra.json"));
    mkdirSync(join(home, ".ra", "ra.json"));
    expect(() => loadRaConfig(root, opts())).toThrow(/configuration unreadable/);
  });

  test("missing home/cwd dirs entirely: not-found, no crash", () => {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
    expect(() => loadRaConfig(root, opts())).toThrow(/configuration not found/);
    expect(existsSync(join(home, ".ra", "ra.json"))).toBe(false);
  });
});

describe("inspector + CLI parity", () => {
  test("inspectConfig reports home-tier provenance like the loader", () => {
    rmSync(root, { recursive: true, force: true });
    homeCfg({ model: "home/big", small_model: "home/small" });
    const insp = inspectConfig({ root, cwd, home, env: {} });
    expect(insp.configPath).toBe(join(home, ".ra", "ra.json"));
    expect(insp.sources["model"]).toBe(`file:${join(home, ".ra", "ra.json")}`);
    expect(insp.resolved?.model).toBe("home/big");
  });

  test("spawned `config path --json` lists home+cwd tiers; root still selected in repo", () => {
    const env = { ...process.env, HOME: home };
    delete env.RA_CONFIG;
    delete env.XDG_CONFIG_HOME;
    const r = spawnSync(process.execPath, [CLI, "config", "path", "--json"], {
      encoding: "utf-8", timeout: 60_000, cwd, env,
    });
    expect(r.status).toBe(0);
    const data = JSON.parse(r.stdout);
    const kinds = data.searched.map((c: { kind: string }) => c.kind);
    expect(kinds).toContain("home ~/.ra/ra.json");
    expect(kinds).toContain("cwd ra.json");
    expect(data.configPath).toContain(join("anubis", "ra.json"));
  });

  test("--help unconfigured wording points at `ra setup`, not ./install", () => {
    const src = readFileSync(CLI, "utf-8");
    expect(src).toContain("unconfigured (run `ra setup`)");
    expect(src).not.toContain("unconfigured (run ./install)");
  });
});
