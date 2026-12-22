import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function run(...argv: string[]) {
  const home = mkdtempSync(join(tmpdir(), "ra-cli-bounds-"));
  homes.push(home);
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8", timeout: 60_000, cwd: home,
    env: { ...process.env, HOME: home },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("cli undo/diff/history/cost/web/daemon + adjacent render bounds (W1-m)", () => {
  test("spawned hostile bench/plugin argv echoes truncated", () => {
    const cases: [string[], string, number][] = [
      [["bench", "summary", "--run", H], "run truncated in bench summary render: 100000 chars exceeds the 512-char cap", 1_200],
      [["bench", "run", "--resume", H], "resume truncated in bench run render: 100000 chars exceeds the 512-char cap", 1_200],
      [["plugin", "validate", H], "target truncated in plugin validate render: 100000 chars exceeds the 2048-char cap", 6_000],
    ];
    for (const [argv, frag, max] of cases) {
      const r = run(...argv);
      expect(r.code).not.toBe(0);
      expect(r.out.length + r.err.length).toBeLessThan(max);
      expect(r.out + r.err).toContain(frag);
    }
  });

  test("spawned normal echoes unchanged; history/cost/checkpoints/undo empty surfaces sane", () => {
    expect(run("bench", "summary", "--run", "nope").err).toContain("no checkpointed run 'nope'");
    expect(run("plugin", "validate", "/nonexistent-xyz").out).toContain("plugin validate: /nonexistent-xyz");
    expect(run("checkpoints").out).toContain("(no checkpoints)");
    expect(run("undo").out).toContain("undo: no checkpoint to restore.");
    expect(run("diff").err).toContain("diff: usage: ra diff <file>");
    const hist = run("history");
    expect(hist.out).toContain("history");
    expect(hist.out.length).toBeLessThan(20_000);
    const cost = run("cost");
    expect(cost.out).toContain("cost");
    expect(cost.out.length).toBeLessThan(20_000);
  });

  test("cli.ts wiring: undo/diff/checkpoints/export/web/daemon bounded (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    for (const frag of [
      'boundCliText(url, "url", "web", CLI_PROSE_MAX)',
      'boundCliText(host, "host", "web")',
      'boundCliText(tokenFilePath(), "token path", "web", CLI_PROSE_MAX)',
      'boundCliText(lanHost, "host", "daemon")',
      'boundCliText(tokenFilePath(), "token path", "daemon", CLI_PROSE_MAX)',
      'boundCliText(f, "file", "undo", CLI_PROSE_MAX)',
      'boundCliText(r.reason, "reason", "undo", CLI_PROSE_MAX)',
      "report.restored.slice(0, 100)",
      'boundCliText(file, "file", "diff", CLI_PROSE_MAX)',
      'boundCliText(target.reason, "reason", "diff", CLI_PROSE_MAX)',
      'boundCliText(cp.id, "id", "checkpoints")',
      "list.slice(0, 100)",
      'boundCliText(out, "out", "export", CLI_PROSE_MAX)',
      'boundCliText(target, "target", "github install", CLI_PROSE_MAX)',
      'boundCliText(issue.message, "issue", "plugin validate", CLI_PROSE_MAX)',
    ]) expect(cli).toContain(frag);
    for (const frag of [
      "Board already running at ${url}",
      "daemon listening on http://${lanHost}",
      "for (const f of report.restored) console.log",
      "diff ${file} (checkpoint",
      "export → ${out}",
      "plugin validate: ${target}",
    ]) expect(cli).not.toContain(frag);
  });

  test("delegated history/cost/renderPlan renders already bounded (audit evidence)", () => {
    const history = readFileSync(new URL("../../anubis/src/history.ts", import.meta.url), "utf8");
    const cost = readFileSync(new URL("../../anubis/src/cost.ts", import.meta.url), "utf8");
    const plan = readFileSync(new URL("../src/plan-mode.ts", import.meta.url), "utf8");
    const wf = readFileSync(new URL("../src/workflows/validate.ts", import.meta.url), "utf8");
    expect(history).toContain("HISTORY_RENDER_RUNS_MAX");
    expect(cost).toContain("RENDER_ITEMS_MAX");
    expect(plan).toContain("boundPlanRender");
    expect(wf).toContain("PLAN_RENDER_ROWS_MAX");
  });
});
