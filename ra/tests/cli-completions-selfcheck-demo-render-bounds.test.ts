import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateCompletions, COMPLETION_SHELLS } from "../src/completions.ts";
import { verifyLastRun } from "../../anubis/src/verify.ts";
import { formatSelfcheck } from "../../anubis/src/selfcheck.ts";
import { notableRegex, profileNotableRegex } from "../../anubis/src/ping.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function home() {
  const h = mkdtempSync(join(tmpdir(), "ra-csd-")); homes.push(h);
  return h;
}
const deadEnv = { OLLAMA_LAN_URL: "http://127.0.0.1:1", OLLAMA_LOCAL_URL: "http://127.0.0.1:1" };

describe("cli completions/selfcheck/demo render bounds (W1-m residual)", () => {
  test("completions already bounded (evidence): static scripts, hostile shell not echoed", () => {
    for (const shell of COMPLETION_SHELLS) {
      const script = generateCompletions(shell)!;
      expect(script.length).toBeGreaterThan(1_000);
      expect(script.length).toBeLessThan(100_000);
      expect(script).toContain("ra");
    }
    expect(generateCompletions("bash")).toContain("complete -F _ra ra");
    expect(generateCompletions(H)).toBeNull();
    expect(generateCompletions("")).toBeNull();
    expect(generateCompletions(null as never)).toBeNull();
  });

  test("verifyLastRun bounded, hostile-safe, normal byte-identical", async () => {
    const dir = home();
    const page = join(dir, "index.html");
    writeFileSync(page, "<!DOCTYPE html><html></html>\n");
    const normal = await verifyLastRun({
      task: "page", stages: ["thoth"], models: ["m"], filesWritten: [page],
      cwd: dir, ms: 900, at: 1,
    } as never);
    expect(normal.ok).toBe(true);
    expect(normal.lines).toEqual([
      "RA verify",
      `✓ html ${page}`,
      "RA verify OK",
      "RA prefer small@local → big@cloud",
      "elapsed: 0.9s",
      "again: ra again --quick --verify",
    ]);
    // hostile: failed-run error echo, uncapped huge file rows
    const failed = await verifyLastRun({ status: "failed", error: H, filesWritten: [] } as never);
    expect(failed.lines[0]!.length).toBeLessThan(2_200);
    expect(failed.lines[0]).toContain("truncated in render");
    const many = await verifyLastRun({
      status: "ok", cwd: dir,
      filesWritten: Array.from({ length: 5_000 }, () => join(dir, H)),
    } as never);
    expect(many.ok).toBe(false); // omitted files are not verified
    expect(many.lines.length).toBeLessThan(110);
    expect(many.lines.join("\n").length).toBeLessThan(500_000);
    expect(many.lines.join("\n")).toContain("+4900 more files omitted in render");
    expect(many.lines.join("\n")).not.toContain(H);
    // hostile shapes degrade instead of throwing
    for (const bad of [{}, { filesWritten: "abc" }, { filesWritten: [42, null] }, null, "x"]) {
      const r = await verifyLastRun(bad as never);
      expect(r.ok).toBe(false);
      expect(r.lines.join("\n").length).toBeLessThan(5_000);
    }
  });

  test("notableRegex bounded, normal matching unchanged", () => {
    const re = notableRegex("ollama-lan/qwen3.8:latest", "ollama-cloud/glm-5.2");
    expect(re.test("qwen3.8:latest")).toBe(true);
    expect(re.test("glm-5.2")).toBe(true);
    expect(re.test("gemma3:4b")).toBe(true);
    expect(re.test("llama3")).toBe(false);
    expect(notableRegex(H).source.length).toBeLessThan(300);
    const cfg = { provider: { "ollama-lan": { models: Object.fromEntries(
      Array.from({ length: 5_000 }, (_, i) => [`m${i}-${"y".repeat(100)}`, {}])) } } };
    expect(profileNotableRegex(cfg as never).source.length).toBeLessThan(20_000);
    expect(profileNotableRegex({ provider: { "ollama-lan": { models: "abc" } } } as never).test("gemma")).toBe(true);
    expect(notableRegex(42 as never, null as never).test("gemma")).toBe(true);
  });

  test("formatSelfcheck hostile cfg/env shapes render bounded, not throw", async () => {
    for (const [cfg, env] of [[null, deadEnv], [{}, null], [{ model: H, small_model: H }, deadEnv]] as never[]) {
      const r = await formatSelfcheck(cfg, env);
      expect(r.text.length).toBeLessThan(20_000);
      expect(r.text).not.toContain(H);
      expect(r.text).toContain("selfcheck");
    }
  }, 30_000);

  test("spawned completions/selfcheck: normal + hostile argv/env bounded", () => {
    const h = home();
    const env = { ...process.env, HOME: h, ...deadEnv };
    const bash = spawnSync("bun", [CLI, "completions", "bash"], { encoding: "utf8", env, timeout: 30_000 });
    expect(bash.status).toBe(0);
    expect(bash.stdout).toContain("complete -F _ra ra");
    const hostile = spawnSync("bun", [CLI, "completions", H], { encoding: "utf8", env, timeout: 30_000 });
    expect(hostile.status).not.toBe(0);
    expect((hostile.stdout + hostile.stderr).length).toBeLessThan(5_000);
    expect(hostile.stdout + hostile.stderr).not.toContain(H);
    const self = spawnSync("bun", [CLI, "selfcheck"], {
      encoding: "utf8", timeout: 60_000,
      env: { ...env, OLLAMA_LAN_URL: `http://${H}:1` },
    });
    expect((self.stdout + self.stderr).length).toBeLessThan(30_000);
    expect(self.stdout + self.stderr).not.toContain(H);
    expect(self.stdout).toContain("selfcheck");
  }, 120_000);

  test("wiring: demo cwd echo bounded in cli.ts (negative control)", () => {
    const src = readFileSync(CLI, "utf8");
    expect(src).toContain('boundCliText(cwd, "cwd", "demo", CLI_PROSE_MAX)');
    expect(src).not.toContain("demo → ${cwd}");
    const verify = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "verify.ts"), "utf8");
    expect(verify).toContain("VERIFY_RENDER_ROWS_MAX");
  });
});
