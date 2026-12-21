// W1-m residual: subprocess output-overflow honesty. The external
// verifier killed spewing candidates at the 100k cap but reported
// them as "timeout" (one shared `killed` flag), and kept appending
// chunks after the kill until close. McpClient likewise never
// cleared its 1M buffer on overflow, so later chunks kept growing
// retention past the cap. Offline, recorded fixtures only.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runPython, verifyPythonHarness, VERIFY_OUTPUT_CAP_CHARS } from "../src/benchmark/external/verify.ts";
import { McpClient } from "../src/mcp.ts";

function pyFile(source: string): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "ra-overflow-"));
  const file = join(dir, "case.py");
  writeFileSync(file, source);
  return { dir, file };
}

describe("runPython output overflow vs timeout", () => {
  test("stdout spew: overflow flagged, NOT timedOut, retention capped", async () => {
    const { dir, file } = pyFile("import sys\nsys.stdout.write('x' * 500000)\nsys.stdout.flush()\n");
    try {
      const t0 = Date.now();
      const r = await runPython(file, { timeoutMs: 60_000 });
      expect(Date.now() - t0).toBeLessThan(30_000);
      expect(r.outputOverflow).toBe(true);
      expect(r.timedOut).toBe(false);
      expect(r.stdout.length).toBeLessThanOrEqual(VERIFY_OUTPUT_CAP_CHARS);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test("stderr spew: overflow flagged, NOT timedOut, retention capped", async () => {
    const { dir, file } = pyFile("import sys\nsys.stderr.write('y' * 500000)\nsys.stderr.flush()\n");
    try {
      const r = await runPython(file, { timeoutMs: 60_000 });
      expect(r.outputOverflow).toBe(true);
      expect(r.timedOut).toBe(false);
      expect(r.stderr.length).toBeLessThanOrEqual(VERIFY_OUTPUT_CAP_CHARS);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test("exactly at cap exits clean: no overflow, no timeout", async () => {
    const { dir, file } = pyFile(`import sys\nsys.stdout.write('z' * ${VERIFY_OUTPUT_CAP_CHARS})\n`);
    try {
      const r = await runPython(file, { timeoutMs: 60_000 });
      expect(r.code).toBe(0);
      expect(r.outputOverflow).toBe(false);
      expect(r.timedOut).toBe(false);
      expect(r.stdout.length).toBe(VERIFY_OUTPUT_CAP_CHARS);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test("small output unchanged", async () => {
    const { dir, file } = pyFile("print('hello')\n");
    try {
      const r = await runPython(file, { timeoutMs: 60_000 });
      expect(r).toMatchObject({ code: 0, stdout: "hello\n", timedOut: false, outputOverflow: false });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test("infinite loop still timeout, not overflow", async () => {
    const { dir, file } = pyFile("while True:\n    pass\n");
    try {
      const r = await runPython(file, { timeoutMs: 500 });
      expect(r.timedOut).toBe(true);
      expect(r.outputOverflow).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test("harness outcome buckets spew as output-limit, never timeout", async () => {
    const out = await verifyPythonHarness("", "import sys\nsys.stdout.write('x' * 500000)\n", "assert True\n");
    expect(out.passed).toBe(false);
    expect(out.failure).toBe("output-limit");
    expect(out.reason).toContain("output limit exceeded");
    expect(out.reason).toContain("not a timeout");
  }, 60_000);
});

describe("McpClient buffer overflow retention", () => {
  test("spewing server: start refuses by name and buffer stays cleared", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-mcp-spew-"));
    const script = join(dir, "spew.ts");
    // No newline (never a complete message), ignores SIGTERM so
    // chunks keep arriving after overflow until SIGKILL escalation.
    writeFileSync(script, `
      process.on("SIGTERM", () => {});
      const chunk = "x".repeat(200_000);
      const iv = setInterval(() => { try { process.stdout.write(chunk); } catch {} }, 20);
      setTimeout(() => { clearInterval(iv); process.exit(0); }, 4000);
    `);
    const client = new McpClient({ command: "bun", args: [script] }, { cwd: dir });
    try {
      await expect(client.start()).rejects.toThrow("MCP response exceeded buffer limit");
      await new Promise((r) => setTimeout(r, 600));
      expect((client as unknown as { buffer: string }).buffer.length).toBe(0);
    } finally {
      await client.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
