import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyConfigOverrides, parseConfigOverrides, runConfigCommand } from "../src/config-cli.ts";
import { formatTeam } from "../src/team.ts";
import { formatLayered } from "../src/moa/layers.ts";
import { formatBoard } from "../src/teams/board.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function home(cfg: unknown = {}) {
  const h = mkdtempSync(join(tmpdir(), "ra-tcu-")); homes.push(h);
  writeFileSync(join(h, "ra.json"), JSON.stringify(cfg));
  return h;
}
function run(homeDir: string, ...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8", timeout: 60_000, cwd: homeDir,
    env: { ...process.env, HOME: homeDir },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("cli team/config/usage render bounds (W1-m residual)", () => {
  test("config result-text: hostile argv/edit/override echoes bounded, normal byte-identical", () => {
    const h = home({ model: "m1" });
    for (const argv of [[H], ["show", H], [`--${H}`], ["edit", "a", "b", H]]) {
      const r = runConfigCommand(argv, { root: h, cwd: h });
      expect(r.code).not.toBe(0);
      expect(r.text.length).toBeLessThan(3_000);
      expect(r.text).toContain("truncated in render");
      expect(r.text).not.toContain(H);
    }
    // hostile edit value: written whole to file, render capped; --json data whole
    const hv = home({ model: "m1" });
    const edit = runConfigCommand(["edit", "model", H], { root: hv, cwd: hv });
    expect(edit.code).toBe(0);
    expect(edit.text.length).toBeLessThan(3_000);
    expect(edit.text).toContain("value truncated in render: 100000 chars exceeds the 2048-char cap");
    expect((edit.data as any).value).toBe(H);
    expect(JSON.parse(readFileSync(join(hv, "ra.json"), "utf8")).model).toBe(H);
    // many warnings: unknown keys -> warning join row-capped
    const many: Record<string, number> = {};
    for (let i = 0; i < 150; i++) many[`unknown_${i}`] = i;
    const h2 = home(many);
    const w = runConfigCommand(["edit", "model", "m2"], { root: h2, cwd: h2 });
    expect(w.code).toBe(0);
    expect(w.text).toContain("more warning(s) omitted in config render (100-row cap)");
    expect(w.text.length).toBeLessThan(30_000);
    // normal output byte-identical shape
    const h3 = home({ model: "m1" });
    expect(runConfigCommand(["edit", "model", "m2"], { root: h3, cwd: h3 }).text)
      .toBe(`ra config edit: model = m2 (${join(h3, "ra.json")})`);
    expect(runConfigCommand(["bogus"], { root: h3, cwd: h3 }).text)
      .toBe("ra config: unknown subcommand 'bogus'. Usage: ra config show|path|validate|edit [--json] [--cwd DIR]");
    expect(runConfigCommand([], { root: h3, cwd: h3 }).text).toContain("model = m2");
    // override error echoes
    expect(() => parseConfigOverrides([H])).toThrow(/truncated in render/);
    expect(() => applyConfigOverrides({} as any, { [`${H}_api_key`]: "v" })).toThrow(/truncated in render/);
    expect(() => parseConfigOverrides(["nope"])).toThrow("got 'nope'");
  });

  test("already-bounded team/layered/board renders pinned hostile + normal", () => {
    const team = formatTeam({ status: H, synthesis: "y".repeat(200_000), error: H, stats: { calls: 1, agents: 1 },
      results: Array.from({ length: 150 }, () => ({ role: H, model: H, status: "failed", error: H, output: H })) } as any, {});
    expect(team).not.toContain(H);
    expect(team).not.toContain("y".repeat(200_000));
    expect(team.length).toBeLessThan(600_000);
    expect(team).toContain("omitted in render");
    const layered = formatLayered({ status: H, models: Array.from({ length: 150 }, () => H), layers: 1,
      results: Array.from({ length: 150 }, () => ({ role: H, model: H, status: "failed", error: H, output: H })),
      agreement: { consensus: 0, notes: Array.from({ length: 150 }, () => H) }, error: H } as any, {});
    expect(layered).not.toContain(H);
    const board = formatBoard({ name: H, status: H, mission: H, updatedAt: H,
      cards: Array.from({ length: 250 }, () => ({ agent: H, status: "pending", model: H, note: H })) } as any, 1);
    expect(board).not.toContain(H);
    expect(board.length).toBeLessThan(400_000);
    expect(formatTeam({ status: "completed", synthesis: "done", stats: { calls: 1, agents: 1 }, results: [] } as any, {}))
      .toContain("MOA completed · 1 model calls · 1 agents\ndone");
    expect(formatBoard({ name: "b", status: "open", cards: [], updatedAt: "t" } as any)).toContain("BOARD b · open · 0 cards");
  });

  test("spawned usage/config/team/agents/help: normal ok, hostile echoes bounded", () => {
    const h = home({ model: H, small_model: H });
    const usage = run(h, "usage");
    expect(usage.code).toBe(0);
    expect(usage.out).toContain("usage — per-lane windows");
    expect(usage.out).not.toContain(H);
    const badLane = run(h, "usage", "--lane", H);
    expect(badLane.code).not.toBe(0);
    expect((badLane.out + badLane.err).length).toBeLessThan(1_500);
    const help = run(h, "--help");
    expect(help.code).toBe(0);
    expect(help.out).toContain("Small models:");
    for (const argv of [["config", H], ["team", "list", H, "extra"], ["agents", H], ["team", `--${H}`]]) {
      const r = run(h, ...argv);
      expect(r.code).not.toBe(0);
      expect((r.out + r.err).length).toBeLessThan(3_000);
      expect(r.out + r.err).not.toContain(H);
    }
    const cfg = run(home({ model: "m1" }), "config", "show");
    expect(cfg.code).toBe(0);
    expect(cfg.out).toContain("config —");
    expect(cfg.out.length).toBeLessThan(30_000);
  });

  test("wiring: config/usage/team inline bounded (negative control)", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const cfg = read("../src/config-cli.ts");
    const cli = read("../src/cli.ts");
    for (const frag of ["boundConfigWarnings(result.warnings)", "boundConfigValue(result.value)",
      'cfgId(name, "flag")', 'cfgId(sub, "subcommand")', 'cfgId(opts.key, "key")', 'cfgProse(result.error, "error")'])
      expect(cfg).toContain(frag);
    for (const frag of ['boundCliText(s.lane, "lane", "usage")', 'boundCliText(s.resetSource, "reset source", "usage")',
      'boundCliText(s.capSource, "cap source", "usage")', 'boundCliText(rest[0], "argument", "agents")',
      'boundCliText(error instanceof Error ? error.message : String(error), "error"',
      'boundCliText(loadRaConfig(ANUBIS_HOME).model ?? "ollama-cloud", "model", "help")'])
      expect(cli).toContain(frag);
    for (const [src, frag] of [
      [cfg, "result.warnings.map((w) => w.message).join"],
      [cfg, "`ra config: unknown subcommand '${sub}'`"],
      [cli, "${s.lane.padEnd(9)}"], [cli, "(${s.resetSource}, caps: ${s.capSource}"],
      [cli, "else console.error(error instanceof Error ? error.message : String(error));"],
    ] as const) expect(src).not.toContain(frag);
    // already-bounded evidence
    expect(read("../src/team.ts")).toContain("MOA_RENDER_ROWS_MAX");
    expect(read("../src/moa/layers.ts")).toContain("boundMoaRender");
    expect(read("../src/teams/board.ts")).toContain("BOARD_RENDER_ROWS_MAX");
    expect(cfg).toContain("CONFIG_RENDER_MAX_ROWS");
  });
});
