// tests/board-daemon-shutdown.test.ts — P9 graceful daemon
// shutdown (2026-12-15): `ra daemon`/`ra web` installed no signal
// handlers and parked on a never-resolving promise, so SIGTERM
// killed the daemon abruptly (measured exit 143) — Board runs
// never stopped, in-flight answers cut, SSE tabs dropped
// wordlessly into a generic "connection lost / reconnecting"
// notice against a dead port. Now: idempotent raShutdown (timers
// + Board run/workflow stopped, final SSE `shutdown` frame, new
// work refused with plain-words 503, in-flight drained to a
// bounded deadline, then force-close), CLI SIGINT/SIGTERM
// handlers (exit 130/0, second signal forces), and a terminal
// Board `stopped` connection state with starter plain words.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Socket } from "node:net";
import {
  SHUTDOWN_DRAIN_CEILING_MS,
  SHUTDOWN_DRAIN_MS,
  SseHub,
  resolveShutdownDrainMs,
  sanitizeShutdownReason,
  startDaemon,
} from "../src/server/daemon.ts";
import { AgentTreeStore, BOARD_CSS, CLIENT_JS, buildBoardState, renderBoard } from "../src/server/web.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const workDir = mkdtempSync(join(tmpdir(), "ra-daemon-shutdown-"));

describe("shutdown drain resolution (unit)", () => {
  test("defaults: 5 s drain, 30 s ceiling", () => {
    expect(SHUTDOWN_DRAIN_MS).toBe(5_000);
    expect(SHUTDOWN_DRAIN_CEILING_MS).toBe(30_000);
    expect(resolveShutdownDrainMs(undefined)).toBe(SHUTDOWN_DRAIN_MS);
  });

  test("0 is an explicit no-drain choice; invalid falls back, never hangs", () => {
    expect(resolveShutdownDrainMs(0)).toBe(0);
    for (const bad of [-1, -5_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveShutdownDrainMs(bad)).toBe(SHUTDOWN_DRAIN_MS);
    }
  });

  test("valid values floor and clamp to the ceiling", () => {
    expect(resolveShutdownDrainMs(250)).toBe(250);
    expect(resolveShutdownDrainMs(250.9)).toBe(250);
    expect(resolveShutdownDrainMs(3_600_000)).toBe(SHUTDOWN_DRAIN_CEILING_MS);
  });
});

describe("shutdown reason sanitising (unit, hostile)", () => {
  test("signal names pass through; empty/missing become 'shutdown'", () => {
    expect(sanitizeShutdownReason("SIGTERM")).toBe("SIGTERM");
    expect(sanitizeShutdownReason("SIGINT")).toBe("SIGINT");
    expect(sanitizeShutdownReason(undefined)).toBe("shutdown");
    expect(sanitizeShutdownReason("")).toBe("shutdown");
    expect(sanitizeShutdownReason("   ")).toBe("shutdown");
  });

  test("control chars, newlines and markup never reach tabs or logs", () => {
    const dirty = sanitizeShutdownReason("SIGTERM\r\nSet-Cookie: x=1<script>alert(1)</script>");
    expect(dirty).not.toContain("\n");
    expect(dirty).not.toContain("\r");
    expect(dirty).not.toContain("<");
    expect(dirty).not.toContain("=");
    expect(sanitizeShutdownReason("\x00\x1b[31mred")).not.toContain("\x1b");
  });

  test("huge reasons are capped", () => {
    expect(sanitizeShutdownReason("x".repeat(100_000)).length).toBeLessThanOrEqual(64);
  });
});

describe("SseHub closeAll (unit)", () => {
  function fakeController() {
    const frames: Uint8Array[] = [];
    let closes = 0;
    return {
      frames,
      get closes() { return closes; },
      controller: {
        desiredSize: 1024 * 1024,
        enqueue: (f: Uint8Array) => { frames.push(f); },
        close: () => { closes += 1; },
        error: () => { throw new Error("closeAll must close, not error"); },
      } as unknown as ReadableStreamDefaultController<Uint8Array>,
    };
  }

  test("final frame then close reaches every subscriber; registry cleared", () => {
    const hub = new SseHub();
    const a = fakeController();
    const b = fakeController();
    hub.add(a.controller);
    hub.add(b.controller);
    hub.broadcast("shutdown", { reason: "SIGTERM" });
    expect(hub.closeAll()).toBe(2);
    expect(hub.size).toBe(0);
    for (const fake of [a, b]) {
      expect(fake.closes).toBe(1);
      expect(new TextDecoder().decode(fake.frames[0])).toContain("event: shutdown");
    }
    // Idempotent, and later broadcasts are harmless no-ops.
    expect(hub.closeAll()).toBe(0);
    hub.broadcast("state", {});
    hub.heartbeat();
  });

  test("a controller that throws on close does not stop the rest", () => {
    const hub = new SseHub();
    const good = fakeController();
    const bad = {
      desiredSize: 1024,
      enqueue: () => {},
      close: () => { throw new Error("already closed"); },
      error: () => {},
    } as unknown as ReadableStreamDefaultController<Uint8Array>;
    hub.add(bad);
    hub.add(good.controller);
    expect(hub.closeAll()).toBe(2);
    expect(good.closes).toBe(1);
    expect(hub.size).toBe(0);
  });
});

describe("Board stopped connection state (unit + markup)", () => {
  type Step = (current: string, event: string, readyState?: number) => string;
  const start = CLIENT_JS.indexOf("function connectionNoticeStep");
  const end = CLIENT_JS.indexOf("// connection-notice:end", start);
  const step = new Function(`${CLIENT_JS.slice(start, end)}\nreturn connectionNoticeStep;`)() as Step;

  test("shutdown lands in stopped from every state", () => {
    for (const current of ["connected", "grace", "retrying", "closed", "stopped"]) {
      expect(step(current, "shutdown", 1)).toBe("stopped");
    }
  });

  test("stopped is terminal: no event revives it (reload only)", () => {
    for (const event of ["open", "message", "error", "grace-elapsed", "shutdown", "bogus", ""]) {
      expect(step("stopped", event, 1)).toBe("stopped");
      expect(step("stopped", event, 2)).toBe("stopped");
    }
  });

  test("existing transitions unchanged", () => {
    expect(step("connected", "error", 1)).toBe("grace");
    expect(step("grace", "grace-elapsed")).toBe("retrying");
    expect(step("retrying", "open", 1)).toBe("connected");
    expect(step("connected", "error", 2)).toBe("closed");
  });

  test("client closes the EventSource on shutdown (no dead-port hammering)", () => {
    expect(CLIENT_JS).toContain("addEventListener('shutdown'");
    expect(CLIENT_JS).toContain("source.close()");
    expect(CLIENT_JS).toContain("'FeverBug stopped.'");
  });

  test("stopped wording variants server-rendered; starter plain, advanced exact", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), workDir));
    expect(html).toContain("conn-starter-stopped");
    expect(html).toContain("conn-advanced-stopped");
    const starterStart = html.indexOf("conn-text conn-starter-stopped");
    const starter = html.slice(starterStart, html.indexOf("</span>", starterStart)).toLowerCase();
    expect(starter).toContain("feverbug stopped on this computer");
    expect(starter).toContain("saved work is safe");
    expect(starter).not.toContain("sse");
    expect(starter).not.toContain("daemon");
    const advStart = html.indexOf("conn-text conn-advanced-stopped");
    const advanced = html.slice(advStart, html.indexOf("</span>", advStart));
    expect(advanced).toContain("shutdown event");
    expect(BOARD_CSS).toContain('[data-connection="stopped"] .conn-starter-stopped');
    expect(BOARD_CSS).toContain('[data-connection="stopped"] .conn-advanced-stopped');
  });
});

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string, timeoutMs: number): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle) && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (chunk === null || chunk.done) break;
    if (chunk.value) text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

describe("graceful shutdown (live daemon)", () => {
  test("clean drain: SSE tab gets shutdown frame then stream ends, report honest, port freed, idempotent", async () => {
    const port = 4396;
    const server = startDaemon({ port, cwd: workDir });
    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      await health.text();

      const stream = await fetch(`http://127.0.0.1:${port}/api/events`);
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      const initial = await readUntil(reader, "event: state", 5_000);
      expect(initial).toContain("event: state");

      const report = await server.raShutdown("SIGTERM");
      expect(report.reason).toBe("SIGTERM");
      expect(report.stoppedRun).toBe(false);
      expect(report.stoppedWorkflow).toBe(false);
      expect(report.sseSubscribersClosed).toBe(1);
      expect(report.drained).toBe(true);
      expect(report.inFlightRemaining).toBe(0);
      expect(report.drainMs).toBe(SHUTDOWN_DRAIN_MS);

      const tail = await readUntil(reader, "event: shutdown", 5_000);
      expect(tail).toContain("event: shutdown");
      expect(tail).toContain("FeverBug stopped on this computer");
      const end = await Promise.race([reader.read(), sleep(5_000).then(() => null)]);
      expect(end?.done).toBe(true);

      // Idempotent: second call returns the same report, no re-close.
      const again = await server.raShutdown("SIGINT");
      expect(again).toBe(report);

      // Listener gone: new connections are refused, not hung.
      await expect(fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3_000) })).rejects.toThrow();
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("busy drain: keep-alive request during wind-down gets plain-words 503; deadline force-closes", async () => {
    const port = 4397;
    const server = startDaemon({ port, cwd: workDir, shutdownDrainMs: 600 });
    const sockets: Socket[] = [];
    try {
      // Park one request in flight: partial body under a larger
      // Content-Length, so the capped body read waits.
      const parked = connect(port, "127.0.0.1");
      sockets.push(parked);
      await new Promise<void>((resolve, reject) => {
        parked.once("connect", resolve);
        parked.once("error", reject);
      });
      parked.write(
        "POST /api/tree/event HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${port}\r\n` +
        "Content-Type: application/json\r\n" +
        "Content-Length: 100\r\n" +
        "Connection: close\r\n\r\n" +
        '{"role":',
      );

      // A second, keep-alive connection established before shutdown.
      const keepAlive = connect(port, "127.0.0.1");
      sockets.push(keepAlive);
      await new Promise<void>((resolve, reject) => {
        keepAlive.once("connect", resolve);
        keepAlive.once("error", reject);
      });
      let received = "";
      keepAlive.on("data", (d) => { received += d.toString(); });
      keepAlive.write(`GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      const healthDeadline = Date.now() + 5_000;
      while (!received.includes('"ok":true') && Date.now() < healthDeadline) await sleep(20);
      expect(received).toContain("200");
      received = "";

      await sleep(150); // parked body read is in flight
      const started = Date.now();
      const shutdown = server.raShutdown("SIGTERM");
      await sleep(100); // wind-down under way, drain deadline not hit
      // New connections during the drain get the honest 503, and
      // /health reports going-away instead of up.
      const refused = await fetch(`http://127.0.0.1:${port}/api/state`);
      expect(refused.status).toBe(503);
      const refusedBody = (await refused.json()) as Record<string, unknown>;
      expect(refusedBody.error).toBe("shutting_down");
      expect(String(refusedBody.plainMessage)).toContain("FeverBug is stopping on this computer");
      expect(refused.headers.get("x-content-type-options")).toBe("nosniff");
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(503);
      await health.text();
      keepAlive.write(`GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      const deadline = Date.now() + 5_000;
      while (!received.includes("shutting_down") && Date.now() < deadline) await sleep(20);
      expect(received).toContain("503");
      expect(received).toContain("shutting_down");
      expect(received).toContain("FeverBug is stopping on this computer");

      const report = await shutdown;
      const elapsed = Date.now() - started;
      expect(report.drained).toBe(false);
      expect(report.inFlightRemaining).toBeGreaterThanOrEqual(1);
      expect(report.drainMs).toBe(600);
      // Bounded: deadline + force-close, never an indefinite hang.
      expect(elapsed).toBeLessThan(10_000);
    } finally {
      for (const s of sockets) s.destroy();
      server.stop(true);
    }
  }, 30_000);
});

describe("CLI signal handling (live subprocess)", () => {
  async function runDaemonUntilSignal(port: number, signal: "SIGTERM" | "SIGINT") {
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const proc = Bun.spawn(["bun", "run", cli, "daemon", "--port", String(port)], {
      cwd: workDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const deadline = Date.now() + 15_000;
      let up = false;
      while (!up && Date.now() < deadline) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
          up = r.ok;
          await r.text();
        } catch {
          await sleep(150);
        }
      }
      expect(up).toBe(true);
      proc.kill(signal);
      const exit = await Promise.race([
        proc.exited,
        sleep(15_000).then(() => -1),
      ]);
      const stdout = await new Response(proc.stdout).text();
      return { exit, stdout };
    } finally {
      try { proc.kill("SIGKILL"); } catch { /* already exited */ }
    }
  }

  test("SIGTERM exits 0 with a wind-down log (was abrupt 143)", async () => {
    const { exit, stdout } = await runDaemonUntilSignal(4398, "SIGTERM");
    expect(stdout).toContain("FeverBug daemon stopping (SIGTERM)");
    expect(stdout).toContain("FeverBug daemon stopped");
    expect(stdout).toContain("in-flight requests finished");
    expect(exit).toBe(0);
  }, 40_000);

  test("SIGINT exits 130 with a wind-down log", async () => {
    const { exit, stdout } = await runDaemonUntilSignal(4399, "SIGINT");
    expect(stdout).toContain("FeverBug daemon stopping (SIGINT)");
    expect(stdout).toContain("FeverBug daemon stopped");
    expect(exit).toBe(130);
  }, 40_000);
});

test("cleanup", () => {
  rmSync(workDir, { recursive: true, force: true });
});
