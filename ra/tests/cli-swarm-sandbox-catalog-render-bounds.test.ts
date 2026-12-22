import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxCommand } from "../src/commands/sandbox.ts";
import { formatSwarmList, swarmCommand } from "../src/commands/teams.ts";
import { formatSwarm } from "../src/swarm.ts";
import { searchAgentCatalog } from "../src/agents/catalog.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function home() {
  const h = mkdtempSync(join(tmpdir(), "ra-ssc-")); homes.push(h);
  writeFileSync(join(h, "ra.json"), "{}");
  return h;
}
const cfg = {} as Parameters<typeof sandboxCommand>[2];
async function rejects(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return e instanceof Error ? e.message : String(e); }
  throw new Error("expected rejection");
}

describe("cli swarm/sandbox/catalog render bounds (W1-m residual)", () => {
  test("sandbox argv echoes bounded, normal byte-identical", async () => {
    const h = home();
    for (const argv of [[H], ["exec", "--mode", H, "--", "true"], ["exec", "--network", H, "--", "true"],
      ["exec", `--${H}`, "--", "true"]]) {
      const msg = await rejects(sandboxCommand(argv, h, cfg));
      expect(msg.length).toBeLessThan(4_000);
      expect(msg).toContain("truncated in sandbox render");
      expect(msg).not.toContain(H);
    }
    expect(await rejects(sandboxCommand(["bogus"], h, cfg)))
      .toContain("unknown sandbox action 'bogus' (fix: use status or exec)");
    expect(await rejects(sandboxCommand(["exec", "--mode", "yolo", "--", "true"], h, cfg)))
      .toContain("--mode must be workspace-write, read-only or off (got 'yolo';");
    const status = await sandboxCommand(["status"], h, cfg);
    expect(status.text).toContain(`Workspace: ${h}\n`);
    expect(status.text).not.toContain("truncated");
    // hostile cwd: render capped, data whole
    const hostile = await sandboxCommand(["status"], `/${H}`, cfg);
    expect(hostile.text.length).toBeLessThan(6_000);
    expect(hostile.text).toContain("workspace truncated in sandbox render");
    expect((hostile.data as { cwd: string }).cwd).toBe(`/${H}`);
  });

  test("swarm argv/target echoes bounded, normal byte-identical", async () => {
    const h = home();
    for (const argv of [[H], ["list", H], ["run", "t.json", "--concurrency", H],
      ["run", "t.json", `--${H}`], ["status", "a", H], ["run", `${H}.json`]]) {
      const msg = await rejects(swarmCommand(argv, h, cfg));
      expect(msg.length).toBeLessThan(5_000);
      expect(msg).toContain("truncated in swarm render");
      expect(msg).not.toContain(H);
    }
    writeFileSync(join(h, "bad.json"), "{nope");
    expect(await rejects(swarmCommand(["run", "bad.json"], h, cfg)))
      .toContain("swarm tasks file bad.json is not valid JSON:");
    expect(await rejects(swarmCommand(["bogus", "x"], h, cfg)))
      .toContain("unknown swarm action: bogus (fix: use run, list, status or apply)");
    spawnSync("git", ["init", "-q"], { cwd: h });
    const list = await swarmCommand(["list"], h, cfg);
    expect(list.text).toBe("No recorded swarms.");
  });

  test("already-bounded evidence: formatSwarm/list/search pinned", () => {
    const manifest = { id: H, status: H, concurrency: 2, error: H,
      results: Array.from({ length: 150 }, () => ({ status: H, taskId: H, model: H, branch: H, worktree: H, error: H })) };
    const rendered = formatSwarm(manifest as never);
    expect(rendered.length).toBeLessThan(100 * 6_000);
    expect(rendered).toContain("more result(s) omitted in render");
    expect(rendered).not.toContain(H);
    const list = formatSwarmList(Array.from({ length: 150 }, () => ({ id: H, status: H, results: [] })));
    expect(list).toContain("more omitted in swarm list render");
    expect(list).not.toContain(H);
    const entry = { role: H, category: H, description: H, mode: "subagent", scope: "project" };
    const search = searchAgentCatalog([entry] as never, H);
    expect(search.length).toBeLessThan(5_000);
    expect(search).not.toContain(H);
    const noMatch = searchAgentCatalog([entry] as never, "zzzznope");
    expect(noMatch.length).toBeLessThan(5_000);
    expect(noMatch).not.toContain(H);
  });

  test("spawned cli: hostile swarm/sandbox argv bounded, normal ok", () => {
    const h = home();
    const run = (...argv: string[]) => {
      const r = spawnSync(process.execPath, [CLI, ...argv],
        { encoding: "utf-8", timeout: 60_000, cwd: h, env: { ...process.env, HOME: h } });
      return { code: r.status ?? -1, out: (r.stdout ?? "") + (r.stderr ?? "") };
    };
    for (const argv of [["sandbox", H], ["swarm", H], ["sandbox", "exec", "--mode", H, "--", "true"]]) {
      const r = run(...argv);
      expect(r.code).not.toBe(0);
      expect(r.out.length).toBeLessThan(6_000);
      expect(r.out).not.toContain(H);
    }
    const ok = run("sandbox", "status");
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("sandbox:");
    const agents = run("agents");
    expect(agents.code).toBe(0);
    expect(agents.out.length).toBeLessThan(100_000);
  });

  test("wiring: echoes bounded at source (negative control)", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const sandbox = read("../src/commands/sandbox.ts");
    const teams = read("../src/commands/teams.ts");
    const swarm = read("../src/swarm.ts");
    const catalog = read("../src/agents/catalog.ts");
    for (const frag of ['boundSandboxEcho(action, "action")', 'boundSandboxEcho(mode, "--mode value")',
      'boundSandboxEcho(network, "--network value")', 'boundSandboxEcho(args[i], "option")',
      'boundSandboxEcho(cwd, "workspace", SANDBOX_RENDER_PATH_MAX_CHARS)'])
      expect(sandbox).toContain(frag);
    for (const frag of ['boundSwarmEcho(value, "option")', 'boundSwarmEcho(action, "action")',
      'boundSwarmEcho(args[i], "--concurrency value")',
      'boundSwarmEcho(resolve(cwd, target), "tasks path", SWARM_ECHO_PATH_MAX_CHARS)'])
      expect(teams).toContain(frag);
    for (const frag of ['boundSwarmRender(task.id, "task id"', 'boundSwarmRender(result.error, "error"'])
      expect(swarm).toContain(frag);
    expect(catalog).toContain('boundCatalogRenderCell(roleDisplayName(e.role, env)');
    for (const [src, frag] of [
      [sandbox, "unknown sandbox action '${action}'"], [sandbox, "(got '${mode}';"],
      [teams, "unknown swarm action: ${action}"], [teams, "unknown swarm option: ${value}"],
      [swarm, "onProgress?.(`${task.id}:"], [catalog, "out.push(`  ${roleDisplayName(e.role, env)}"],
    ] as const) expect(src).not.toContain(frag);
  });
});
