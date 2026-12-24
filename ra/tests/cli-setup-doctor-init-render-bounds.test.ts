import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSetup } from "../src/setup.ts";
import { setupSummary } from "../../anubis/src/setup.ts";
import { formatDoctorSummary } from "../src/doctor.ts";
import { formatInitReport } from "../src/init.ts";
import { formatInitDoctorCli } from "../src/cli-output.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function home() {
  const h = mkdtempSync(join(tmpdir(), "ra-sdi-")); homes.push(h);
  return h;
}
const found = (over: Record<string, unknown> = {}) =>
  ({ host: "127.0.0.1", port: 11434, provider: "ollama", name: "Ollama", models: ["a", "b"], ms: 3, ...over }) as never;

describe("cli setup/doctor/init render bounds (W1-m residual)", () => {
  test("setupSummary bounded, hostile-safe, normal byte-identical", () => {
    expect(setupSummary([found()], { small: "ollama/a", big: "ollama/b" }))
      .toBe("+ 127.0.0.1:11434  Ollama     3ms  a, b\nsmall: ollama/a · big: ollama/b");
    expect(setupSummary([], {})).toBe("No model servers found.");
    const hostile = setupSummary(
      Array.from({ length: 150 }, () => found({ host: H, name: H, models: [H, H, H, H, H] })),
      { small: H, big: H });
    expect(hostile.length).toBeLessThan(400_000); // 100 rows x 6 capped fields
    expect(hostile).toContain("truncated in render");
    expect(hostile).toContain("+50 more hosts omitted in render");
    expect(hostile).not.toContain(H);
    // hostile shapes render instead of throwing
    expect(setupSummary(null as never, null as never)).toBe("No model servers found.");
    expect(setupSummary([null] as never, {})).toBe("No model servers found.");
    expect(setupSummary([{ name: null, models: null }] as never, {})).toContain(":0");
    expect(setupSummary([found({ models: null, ms: "x", port: "y" })], {})).toContain("127.0.0.1:0");
  });

  test("runSetup log echoes bounded, hostile model dropped at entry", async () => {
    // W1-m setup entry bounds (2026-12-24): a 100k "model name" is
    // dropped at the scan entry (same 256 cap as the lan probe path),
    // so neither log nor result data carries it; normal model picked.
    const lines: string[] = [];
    let first = true;
    const { result, code } = await runSetup({ noLan: true }, {
      env: {}, root: home(), log: (l) => lines.push(l),
      scanFn: async () => { if (first) { first = false; return [H, "qwen3:4b"]; } return null; },
    });
    const text = lines.join("\n");
    expect(code).toBe(0);
    expect(text.length).toBeLessThan(12_000);
    expect(text).not.toContain(H);
    expect(result.small).toBe("ollama-lan/qwen3:4b");
    expect(JSON.stringify(result)).not.toContain(H);
    // check mode: hostile-only models read as nothing found, never echoed
    const checkLines: string[] = [];
    const check = await runSetup({ check: true }, {
      env: {}, root: home(), log: (l) => checkLines.push(l),
      scanFn: async () => [H],
    });
    expect(checkLines.join("\n")).not.toContain(H);
    expect(check.result.found).toEqual([]);
  });

  test("spawned setup/doctor/init argv echoes bounded, normal unchanged", () => {
    for (const argv of [["setup", `--${H}`], ["doctor", `--${H}`], ["init", `--${H}`],
      ["setup", H], ["doctor", `-${H}`], ["init", "--json=x"]]) {
      const r = spawnSync("bun", [CLI, ...argv], { encoding: "utf8", timeout: 30_000,
        env: { ...process.env, HOME: home() } });
      const out = `${r.stdout}${r.stderr}`;
      expect(r.status).toBe(2);
      expect(out.length).toBeLessThan(3_000);
      expect(out).not.toContain(H);
    }
    const normal = spawnSync("bun", [CLI, "setup", "--bogus"], { encoding: "utf8", timeout: 30_000,
      env: { ...process.env, HOME: home() } });
    expect(`${normal.stdout}${normal.stderr}`)
      .toContain("ra setup: unknown flag '--bogus'. Usage: ra setup [--rescan] [--no-lan] [--json] [--check]");
  });

  test("doctor --fix echoes wired bounded (negative control)", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "doctor.ts"), "utf8");
    expect(src).not.toContain("lane already working (${cfg.small_model})");
    expect(src).not.toContain("wrote ${pick.small");
    expect(src).not.toContain("doctor --fix failed: ${String(e)}`");
    expect(src).toContain('boundDoctorRender(cfg.small_model, "small model"');
    expect(src).toContain('boundDoctorRender(String(e), "error"');
  });

  test("already-bounded evidence: doctor/init formatters", () => {
    const summary = formatDoctorSummary({ ok: false } as never,
      [{ id: H, category: "runtime", name: H, status: "fail", detail: H, fix: H }] as never);
    expect(summary.length).toBeLessThan(12_000);
    expect(summary).not.toContain(H);
    const init = formatInitReport({ cwd: H, configPath: H, providers: [H], commands: [H] } as never);
    expect(init.length).toBeLessThan(12_000);
    expect(init).not.toContain(H);
    const doctorLine = formatInitDoctorCli([{ id: H, status: "fail" }]);
    expect(doctorLine.length).toBeLessThan(2_000);
    expect(doctorLine).not.toContain(H);
  });
});
