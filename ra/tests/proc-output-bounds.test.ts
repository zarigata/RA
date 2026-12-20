// W1-m residual: subprocess stdout/stderr collection was unbounded
// (`new Response(proc.stdout).text()` in commands/legion/packs/
// workflows/bench + hook drains sliced only after buffering). Real
// local child processes only — no paid lanes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROC_OUTPUT_CAP_BYTES, PROC_TIMEOUT_CEILING_MS, PROC_TIMEOUT_DEFAULT_MS, armProcKill, readProcOutputCapped, readTextCappedStrict, resolveProcTimeoutMs } from "../src/proc-output.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { revertPilotFiles } from "../src/legion/pilot.ts";
import { expandPreExec } from "../src/commands/index.ts";
import { runHookCommand } from "../src/plugins/hook-shim.ts";
import { validatePack } from "../src/packs/pack.ts";
import { defaultTimeoutMs, runPython } from "../src/benchmark/external/verify.ts";
import { writeFileSync } from "node:fs";

const enc = new TextEncoder();
function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(typeof ch === "string" ? enc.encode(ch) : ch);
      c.close();
    },
  });
}

describe("proc-output bounds", () => {
  test("happy path: small output verbatim, not truncated", async () => {
    const o = await readProcOutputCapped(streamOf(["hello ", "world\n"]), 1024);
    expect(o).toEqual({ text: "hello world\n", truncated: false, totalBytes: 12 });
  });

  test("at-cap exact and cap+1 boundary", async () => {
    const at = await readProcOutputCapped(streamOf(["x".repeat(1024)]), 1024);
    expect(at.truncated).toBe(false);
    expect(at.text.length).toBe(1024);
    const over = await readProcOutputCapped(streamOf(["x".repeat(1025)]), 1024);
    expect(over.truncated).toBe(true);
    expect(over.totalBytes).toBe(1025);
    expect(over.text).toContain("[output truncated: retained 1024 of 1025 bytes]");
  });

  test("huge output: head+tail retained, middle counted not stored", async () => {
    const body = `HEAD${"a".repeat(5000)}MID${"b".repeat(5000)}TAIL`;
    const o = await readProcOutputCapped(streamOf([body]), 1024);
    expect(o.truncated).toBe(true);
    expect(o.totalBytes).toBe(body.length);
    expect(o.text.startsWith("HEAD")).toBe(true);
    expect(o.text.endsWith("TAIL")).toBe(true);
    expect(o.text).not.toContain("MID");
    expect(o.text.length).toBeLessThan(1024 + 80);
  });

  test("binary garbage never throws, becomes replacement chars", async () => {
    const o = await readProcOutputCapped(streamOf([new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x61])]), 1024);
    expect(o.totalBytes).toBe(5);
    expect(o.text).toContain("a");
  });

  test("multi-byte char split across chunks survives", async () => {
    const bytes = enc.encode("héllo→ok");
    const o = await readProcOutputCapped(streamOf([bytes.slice(0, 2), bytes.slice(2, 5), bytes.slice(5)]), 1024);
    expect(o.text).toBe("héllo→ok");
  });

  test("undefined / pipe placeholder yields empty, never hangs", async () => {
    expect((await readProcOutputCapped(undefined)).text).toBe("");
    expect((await readProcOutputCapped("pipe")).text).toBe("");
  });

  test("real spewing child: drained to EOF, child not pipe-blocked, bounded retain", async () => {
    const proc = Bun.spawn(["bun", "-e", "await Bun.write(Bun.stdout, 'y'.repeat(8*1024*1024)); console.log('DONE')"], {
      stdout: "pipe", stderr: "pipe",
    });
    const [o, code] = await Promise.all([readProcOutputCapped(proc.stdout, 64 * 1024), proc.exited]);
    expect(code).toBe(0);
    expect(o.truncated).toBe(true);
    expect(o.totalBytes).toBe(8 * 1024 * 1024 + 5);
    expect(o.text.endsWith("DONE\n")).toBe(true);
    expect(o.text.length).toBeLessThan(64 * 1024 + 80);
  });

  test("real hanging child: kill closes pipe, reader returns retained prefix", async () => {
    const proc = Bun.spawn(["bun", "-e", "console.log('start'); setInterval(()=>{},1000)"], {
      stdout: "pipe", stderr: "pipe",
    });
    const reading = readProcOutputCapped(proc.stdout, 1024);
    setTimeout(() => proc.kill(), 150);
    const o = await reading;
    expect(o.text).toContain("start");
    expect(o.truncated).toBe(false);
  });

  test("default cap is the provisional 4MiB", () => {
    expect(PROC_OUTPUT_CAP_BYTES).toBe(4 * 1024 * 1024);
  });

  test("source pins: no unbounded Response(proc/readable).text() left in wired files", () => {
    const root = join(import.meta.dir, "..", "src");
    for (const f of [
      "commands/index.ts", "legion/tool-workers.ts", "packs/pack.ts", "packs/proof.ts",
      "workflows/runner.ts", "bench/tasks.ts", "hooks/runner.ts", "plugins/hook-shim.ts",
    ]) {
      const src = readFileSync(join(root, f), "utf-8");
      expect(src).not.toContain("new Response(proc.");
      expect(src).not.toContain("new Response(readable");
      expect(src).toContain("readProcOutputCapped");
    }
    // Bench: truncated verifier output is unjudged, never parsed.
    const bench = readFileSync(join(root, "bench/tasks.ts"), "utf-8");
    expect(bench).toContain("verifier output truncated");
  });
  test("strict stdin cap: at-cap ok, cap+1 refused whole by name, stream cancelled", async () => {
    expect(await readTextCappedStrict(streamOf(["x".repeat(1024)]), 1024, "prompt")).toBe("x".repeat(1024));
    await expect(readTextCappedStrict(streamOf(["x".repeat(1025)]), 1024, "prompt")).rejects.toThrow("prompt: input exceeds 1024 bytes — refused whole, never truncated");
    // Multi-chunk accumulation counts bytes, not chunks; empty ok.
    expect(await readTextCappedStrict(streamOf([]), 1024, "prompt")).toBe("");
    await expect(readTextCappedStrict(streamOf(["a".repeat(600), "b".repeat(600)]), 1024, "prompt")).rejects.toThrow("exceeds 1024");
    // Hostile endless writer: refusal fires without draining forever.
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulls++; c.enqueue(enc.encode("y".repeat(4096))); } });
    await expect(readTextCappedStrict(endless, 8192, "prompt")).rejects.toThrow("exceeds 8192");
    expect(pulls).toBeLessThan(10);
  });

  test("pilot revert failure is named, never silent (non-git dir)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-pilot-revert-"));
    try {
      await expect(revertPilotFiles(dir)).rejects.toThrow(/pilot revert failed \(git checkout exit \d+\)[\s\S]*comparison would be invalid/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("source pins: stdin prompt capped, git pipes drained+named, harvest maxBuffer", () => {
    const root = join(import.meta.dir, "..", "src");
    const cli = readFileSync(join(root, "cli.ts"), "utf-8");
    expect(cli).not.toContain("new Response(Bun.stdin.stream()).text()");
    expect(cli).toContain("readTextCappedStrict(Bun.stdin.stream(), CLI_PROMPT_MAX_BYTES");
    expect(cli).toContain("maxBuffer: 16 * 1024 * 1024");
    const lead = readFileSync(join(root, "legion/lead.ts"), "utf-8");
    expect(lead).toContain("worktree isolation unavailable");
    expect(lead).toContain("readProcOutputCapped(proc.stderr)");
    const harvest = readFileSync(join(root, "bench/harvest.ts"), "utf-8");
    expect(harvest).toContain("maxBuffer: 16 * 1024 * 1024");
    expect(harvest).toContain("spawn error:");
  });

  test("armProcKill: hanging real child killed at bound, timedOut named", async () => {
    const proc = Bun.spawn(["bun", "-e", "setInterval(()=>{},1000)"], { stdout: "pipe", stderr: "pipe" });
    const kill = armProcKill(proc, 150);
    const t0 = Date.now();
    const code = await proc.exited;
    kill.clear();
    expect(kill.timedOut()).toBe(true);
    expect(code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  test("armProcKill: clear() before bound never kills a finishing child", async () => {
    const proc = Bun.spawn(["bun", "-e", "console.log('ok')"], { stdout: "pipe", stderr: "pipe" });
    const kill = armProcKill(proc, 60_000);
    const [out, code] = await Promise.all([readProcOutputCapped(proc.stdout), proc.exited]);
    kill.clear();
    expect(code).toBe(0);
    expect(out.text).toBe("ok\n");
    expect(kill.timedOut()).toBe(false);
  });

  test("resolveProcTimeoutMs: hostile values fall back, oversized clamp, never unbounded", () => {
    for (const bad of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(resolveProcTimeoutMs(bad)).toBe(PROC_TIMEOUT_DEFAULT_MS);
    }
    expect(resolveProcTimeoutMs(10 ** 12)).toBe(PROC_TIMEOUT_CEILING_MS);
    expect(resolveProcTimeoutMs(250.9)).toBe(250);
    expect(resolveProcTimeoutMs(undefined, 30_000)).toBe(30_000);
    expect(resolveProcTimeoutMs(undefined, Number.NaN)).toBe(PROC_TIMEOUT_DEFAULT_MS);
  });

  test("source pins: every async/sync subprocess site carries a time bound", () => {
    const root = join(import.meta.dir, "..", "src");
    const read = (f: string) => readFileSync(join(root, f), "utf-8");
    // Async sites that had capped output but no kill timer.
    expect(read("workflows/runner.ts")).toContain("armProcKill(proc, WORKFLOW_CHECK_TIMEOUT_MS)");
    expect(read("workflows/runner.ts")).toContain("timed out after ${WORKFLOW_CHECK_TIMEOUT_MS}ms (killed)");
    expect(read("packs/proof.ts")).toContain("armProcKill(proc, PROOF_GIT_TIMEOUT_MS)");
    expect(read("legion/lead.ts")).toContain("armProcKill(proc, 120_000)");
    expect(read("legion/pilot.ts")).toContain("armProcKill(proc, 60_000)");
    // Sync sites that had no timeout and/or default 1 MiB pipe.
    const tasks = read("benchmark/external/tasks.ts");
    expect(tasks).toContain("timeout: POLYGLOT_CLONE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024");
    expect(tasks).toContain("polyglot benchmark clone failed");
    const harvest = read("bench/harvest.ts");
    expect(harvest).toContain("timeout: 60_000, maxBuffer: 64 * 1024 * 1024");
    expect(harvest).toContain("timeout: 300_000, maxBuffer: 256 * 1024 * 1024");
    expect(read("tribunal.ts")).toContain('ls-files", "--others", "--exclude-standard"], { cwd, encoding: "utf-8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 }');
    expect(read("hardware.ts")).toContain("timeout: 5000, maxBuffer: 1024 * 1024");
    expect(read("tui/app.ts")).toContain("timeout: 1500, maxBuffer: 64 * 1024");
  });

  test("hostile timeouts: expandPreExec NaN/huge does not 1ms-kill the child", async () => {
    for (const bad of [Number.NaN, 10 ** 15, -5]) {
      const out = await expandPreExec("x !`sleep 0.2; echo survived` y", process.cwd(), bad);
      expect(out).toContain("survived");
    }
    // Legit short timeout still kills.
    const killed = await expandPreExec("x !`sleep 2; echo late` y", process.cwd(), 100);
    expect(killed).not.toContain("late");
  }, 15_000);

  test("hostile timeouts: plugin hook handler.timeout NaN/huge falls back, hook completes", async () => {
    for (const bad of [Number.NaN, 10 ** 12]) {
      const hook = { id: "t:hook", event: "PreToolUse", handler: { type: "command", command: "sleep 0.2; exit 2", timeout: bad } } as never;
      const r = await runHookCommand(hook, {}, process.cwd());
      expect(r.decision.action).toBe("block");
      expect(r.timedOut).toBeFalsy();
    }
  }, 15_000);

  test("hostile timeouts: pack validation rejects NaN timeoutMs/outputCapLines", () => {
    const raw = { name: "p", root: ".", tools: [{ name: "t", command: ["true"], class: "read", timeoutMs: Number.NaN, outputCapLines: Number.NaN }], suites: { scoped: [], battery: { name: "battery", command: ["true"] } } };
    const { errors } = validatePack(raw);
    expect(errors.some((e) => e.includes("timeoutMs"))).toBe(true);
    expect(errors.some((e) => e.includes("outputCapLines"))).toBe(true);
  });

  test("hostile timeouts: runPython env/opts NaN/huge falls back, script completes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-hostile-to-"));
    const prev = process.env.RA_BENCH_TIMEOUT_MS;
    try {
      const f = join(dir, "ok.py");
      writeFileSync(f, "import time; time.sleep(0.2); print('done')\n");
      process.env.RA_BENCH_TIMEOUT_MS = "not-a-number";
      expect(defaultTimeoutMs()).toBe(60_000);
      process.env.RA_BENCH_TIMEOUT_MS = "999999999999999";
      expect(defaultTimeoutMs()).toBe(PROC_TIMEOUT_CEILING_MS);
      const r = await runPython(f, { timeoutMs: Number.NaN });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("done");
      expect(r.timedOut).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.RA_BENCH_TIMEOUT_MS; else process.env.RA_BENCH_TIMEOUT_MS = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("source pins: remaining kill timers resolve hostile timeouts", () => {
    const root = join(import.meta.dir, "..", "src");
    const read = (f: string) => readFileSync(join(root, f), "utf-8");
    expect(read("commands/index.ts")).toContain("resolveProcTimeoutMs(timeoutMs, 10_000)");
    expect(read("legion/tool-workers.ts")).toContain("resolveProcTimeoutMs(timeoutMs, 120_000)");
    expect(read("packs/pack.ts")).toContain("resolveProcTimeoutMs(tool.timeoutMs, 120_000)");
    expect(read("plugins/hook-shim.ts")).toContain("resolveProcTimeoutMs(hook.handler.timeout ? hook.handler.timeout * 1000 : timeoutMs, DEFAULT_TIMEOUT_MS)");
    expect(read("bench/tasks.ts")).toContain("resolveProcTimeoutMs(Math.max(30_000, task.meta.timeoutMs))");
    expect(read("sandbox.ts")).toContain("resolveProcTimeoutMs(options.timeoutMs, 60_000)");
  });
});
