// W1-m residual: subprocess stdout/stderr collection was unbounded
// (`new Response(proc.stdout).text()` in commands/legion/packs/
// workflows/bench + hook drains sliced only after buffering). Real
// local child processes only — no paid lanes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROC_OUTPUT_CAP_BYTES, readProcOutputCapped } from "../src/proc-output.ts";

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
});
