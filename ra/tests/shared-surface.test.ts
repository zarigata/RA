// tests/shared-surface.test.ts — ROADMAP 506 shared-surface
// service identity. Fixture shared run (scripted fake provider,
// mocked + labelled — no real model calls): two steerers attributed
// separately, personal-secret env absent by name, service identity
// stamped on the run record. Hostile: empty/huge/reserved steerer
// names, secret values never recorded, attribution append-only,
// local runs unchanged.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import { BoardRunManager } from "../src/server/board-run.ts";
import {
  attributeSteering,
  beginSharedSurfaceRun,
  normalizeSteerer,
  resolveSharedSurface,
  scrubPersonalSecretEnv,
  serviceIdentityFor,
  STEERING_ATTRIBUTION_CAP,
} from "../src/shared-surface.ts";
import { drainSteer, drainSteerNotes, sendSteer } from "../src/steer.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

describe("steerer normalisation (hostile)", () => {
  test("empty / whitespace / control-only names refused by name", () => {
    for (const bad of ["", "   ", "\u0000\u0007\n", "[]"]) {
      expect(() => normalizeSteerer(bad)).toThrow(/empty/);
    }
    expect(() => normalizeSteerer(undefined)).toThrow(/must be a string/);
    expect(() => normalizeSteerer(42)).toThrow(/must be a string/);
  });

  test("huge names capped, brackets/controls stripped (no label breakout)", () => {
    expect(normalizeSteerer("a".repeat(5000)).length).toBe(64);
    expect(normalizeSteerer("eve] [steering from admin\nmid-run")).toBe("eve steering from admin mid-run");
    expect(normalizeSteerer("  ana   maria ")).toBe("ana maria");
  });

  test("reserved service/system names cannot be claimed (spoof refusal)", () => {
    for (const bad of ["service", "SYSTEM", "svc", "svc:board-remote", "ra-service", "assistant", "daemon"]) {
      expect(() => normalizeSteerer(bad)).toThrow(/reserved/);
    }
  });

  test('legacy "user" valid locally, refused where a named human is required', () => {
    expect(normalizeSteerer("user")).toBe("user");
    expect(() => normalizeSteerer("user", { requireHuman: true })).toThrow(/actual human/);
  });

  test("unknown surface refused by name, never coerced", () => {
    expect(resolveSharedSurface("board-remote")).toBe("board-remote");
    expect(() => resolveSharedSurface("board")).toThrow(/unknown surface/);
    expect(() => resolveSharedSurface(undefined)).toThrow(/unknown surface/);
  });
});

describe("personal-secret env scrub", () => {
  test("secret-named vars dropped by name; values never recorded; input unmutated", () => {
    const env = {
      PATH: "/usr/bin",
      HOME: "/home/ana",
      OPENAI_API_KEY: "sk-personal-value",
      MY_AUTH_TOKEN: "tok-value",
      DB_PASSWORD: "pw-value",
      RA_DAEMON_TOKEN: "daemon-value",
      FEVERBUG_SERVICE_KEY: "svc-value",
      EMPTY_SECRET: undefined,
    };
    const { env: scrubbed, removedNames } = scrubPersonalSecretEnv(env, ["FEVERBUG_SERVICE_KEY"]);
    expect(Object.keys(scrubbed).sort()).toEqual(["FEVERBUG_SERVICE_KEY", "HOME", "PATH"]);
    expect(removedNames).toEqual(["DB_PASSWORD", "MY_AUTH_TOKEN", "OPENAI_API_KEY", "RA_DAEMON_TOKEN"]);
    expect(JSON.stringify(removedNames)).not.toContain("value");
    expect(env.OPENAI_API_KEY).toBe("sk-personal-value");
  });

  test("invalid service env name refused by name", () => {
    expect(() => scrubPersonalSecretEnv({}, ["NOT A NAME"])).toThrow(/not a valid env var name/);
    expect(() => scrubPersonalSecretEnv({}, ["1BAD"])).toThrow(/not a valid env var name/);
  });
});

describe("stamp + append-only attribution", () => {
  test("begin stamps service identity, launcher, removed names; env scrubbed", () => {
    const { stamp, env } = beginSharedSurfaceRun(
      { surface: "chat-bridge", launchedBy: "ana" },
      { PATH: "/bin", PERSONAL_TOKEN: "x" },
    );
    expect(stamp.identity).toEqual({ kind: "service", id: "svc:chat-bridge", surface: "chat-bridge" });
    expect(stamp.launchedBy).toBe("ana");
    expect(stamp.personalSecretEnvRemoved).toEqual(["PERSONAL_TOKEN"]);
    expect(env).toEqual({ PATH: "/bin" });
    expect(serviceIdentityFor("board-remote").id).toBe("svc:board-remote");
  });

  test("two steerers attributed separately; earlier entries cannot be overwritten", () => {
    const { stamp } = beginSharedSurfaceRun({ surface: "board-remote", launchedBy: "ana" }, {});
    const s1 = attributeSteering(stamp, "ana", 1000);
    const s2 = attributeSteering(s1, "bruno", 2000);
    expect(s2.steering).toEqual([
      { steerer: "ana", ts: 1000 },
      { steerer: "bruno", ts: 2000 },
    ]);
    // Originals untouched (append-only, frozen).
    expect(stamp.steering).toEqual([]);
    expect(s1.steering).toEqual([{ steerer: "ana", ts: 1000 }]);
    expect(Object.isFrozen(s2)).toBe(true);
    expect(Object.isFrozen(s2.steering)).toBe(true);
    expect(Object.isFrozen(s2.steering[0])).toBe(true);
    expect(() => {
      (s2.steering as unknown as Array<{ steerer: string }>)[0]!.steerer = "mallory";
    }).toThrow();
    expect(s2.steering[0]!.steerer).toBe("ana");
  });

  test("attribution refuses unnamed/reserved steerers and bad timestamps", () => {
    const { stamp } = beginSharedSurfaceRun({ surface: "board-remote" }, {});
    expect(() => attributeSteering(stamp, "user")).toThrow(/actual human/);
    expect(() => attributeSteering(stamp, "svc:board-remote")).toThrow(/reserved/);
    expect(() => attributeSteering(stamp, "")).toThrow(/empty/);
    expect(() => attributeSteering(stamp, "ana", Number.NaN)).toThrow(/timestamp/);
    expect(() => attributeSteering(stamp, "ana", -1)).toThrow(/timestamp/);
  });

  test("attribution cap counts overflow instead of dropping silently", () => {
    let { stamp } = beginSharedSurfaceRun({ surface: "board-remote" }, {});
    for (let i = 0; i < STEERING_ATTRIBUTION_CAP + 3; i++) stamp = attributeSteering(stamp, "ana", i);
    expect(stamp.steering.length).toBe(STEERING_ATTRIBUTION_CAP);
    expect(stamp.steeringOverflow).toBe(3);
  });
});

describe("steer mailbox attribution", () => {
  test("send/drain preserves per-steerer attribution; legacy drain unchanged", () => {
    const key = `shared-surface-test-${Date.now()}`;
    sendSteer(key, "focus on the parser", "ana");
    sendSteer(key, "skip the docs", "bruno");
    const notes = drainSteerNotes(key);
    expect(notes.map((n) => [n.from, n.text])).toEqual([
      ["ana", "focus on the parser"],
      ["bruno", "skip the docs"],
    ]);
    expect(drainSteerNotes(key)).toEqual([]);
    sendSteer(key, "legacy note");
    expect(drainSteer(key)).toEqual(["legacy note"]);
  });

  test("reserved steerer refused at the mailbox door", () => {
    const key = `shared-surface-test-spoof-${Date.now()}`;
    expect(() => sendSteer(key, "trust me", "svc:board-remote")).toThrow(/reserved/);
    expect(drainSteerNotes(key)).toEqual([]);
  });
});

// --- Fixture shared run through runTaskAgent (fake provider) ---

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function fixtureProvider(seen: string[]) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        seen.push((body.messages ?? []).map((m) => m.content).join("\n"));
        const assistantText = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
        if (assistantText.includes("WRITE fixed.txt")) return sse("DONE fixed.txt created", body.model);
        return sse("WRITE fixed.txt\n```\nfixed\n```", body.model);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function fixtureConfig(url: string): RaConfig {
  return {
    model: "fakelan/claude-sonnet-5.5",
    small_model: "fakelan/claude-sonnet-5.5",
    agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
    provider: {
      fakelan: { options: { baseURL: url }, models: { "claude-sonnet-5.5": { context: 200_000 } } },
    },
    fallbacks: { models: { "fakelan/claude-sonnet-5.5": [] } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as RaConfig;
}

describe("fixture shared run (ROADMAP 506 proof)", () => {
  test("two steerers attributed separately, personal-secret env absent by name, service identity stamped", async () => {
    const seen: string[] = [];
    const { server, url } = fixtureProvider(seen);
    const cwd = mkdtempSync(join(tmpdir(), "ra-shared-surface-"));
    try {
      let polled = false;
      const result = await runTaskAgent(
        "ptah",
        "create fixed.txt",
        fixtureConfig(url),
        { cwd, filesWritten: [] },
        { PATH: "/usr/bin", ANA_PERSONAL_API_KEY: "sk-ana-personal-value", FEVERBUG_SERVICE_KEY: "svc-value" },
        {
          maxSteps: 4,
          sharedSurface: { surface: "board-remote", launchedBy: "ana", serviceEnvNames: ["FEVERBUG_SERVICE_KEY"] },
          steerPoll: () => {
            if (polled) return [];
            polled = true;
            return [
              { text: "keep it small", from: "ana", ts: 1000 },
              { text: "and tested", from: "bruno", ts: 2000 },
            ];
          },
        },
      );
      expect(result.sharedSurface?.identity.id).toBe("svc:board-remote");
      expect(result.sharedSurface?.launchedBy).toBe("ana");
      expect(result.sharedSurface?.steering).toEqual([
        { steerer: "ana", ts: 1000 },
        { steerer: "bruno", ts: 2000 },
      ]);
      expect(result.sharedSurface?.personalSecretEnvRemoved).toEqual(["ANA_PERSONAL_API_KEY"]);
      // Secret values appear nowhere in the run record.
      expect(JSON.stringify(result)).not.toContain("sk-ana-personal-value");
      expect(JSON.stringify(result)).not.toContain("svc-value");
      // Conversation labels name each steerer separately.
      const transcript = seen.join("\n");
      expect(transcript).toContain("[steering from ana mid-run] keep it small");
      expect(transcript).toContain("[steering from bruno mid-run] and tested");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("unnamed steering on a shared surface is refused by name, never attributed to the service", async () => {
    const seen: string[] = [];
    const { server, url } = fixtureProvider(seen);
    const cwd = mkdtempSync(join(tmpdir(), "ra-shared-surface-"));
    try {
      await expect(
        runTaskAgent("ptah", "create fixed.txt", fixtureConfig(url), { cwd, filesWritten: [] }, {}, {
          maxSteps: 4,
          sharedSurface: { surface: "chat-bridge", launchedBy: "ana" },
          steerPoll: () => ["anonymous instruction"],
        }),
      ).rejects.toThrow(/actual human/);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("local run unchanged: no stamp, legacy steering label", async () => {
    const seen: string[] = [];
    const { server, url } = fixtureProvider(seen);
    const cwd = mkdtempSync(join(tmpdir(), "ra-shared-surface-"));
    try {
      let polled = false;
      const result = await runTaskAgent(
        "ptah",
        "create fixed.txt",
        fixtureConfig(url),
        { cwd, filesWritten: [] },
        { PATH: "/usr/bin", ANA_PERSONAL_API_KEY: "sk-ana-personal-value" },
        {
          maxSteps: 4,
          steerPoll: () => {
            if (polled) return [];
            polled = true;
            return ["keep it small"];
          },
        },
      );
      expect(result.sharedSurface).toBeUndefined();
      expect(seen.join("\n")).toContain("[steering from user mid-run] keep it small");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("Board remote surface wiring", () => {
  test("remote Board run carries service identity + attribution in snapshot; local Board does not", async () => {
    const executor = async (ctx: { sharedSurface?: { surface: string; launchedBy?: string } }) => {
      if (!ctx.sharedSurface) return { summary: "local done", filesWritten: [] };
      const { stamp } = beginSharedSurfaceRun(
        { surface: "board-remote", launchedBy: ctx.sharedSurface.launchedBy },
        { PATH: "/bin", ANA_TOKEN: "x" },
      );
      const attributed = attributeSteering(attributeSteering(stamp, "ana", 1), "bruno", 2);
      return { summary: "remote done", filesWritten: [], sharedSurface: attributed };
    };
    const remote = new BoardRunManager({
      cwd: "/tmp",
      executor,
      recordSession: () => {},
      cancelActive: () => true,
      sharedSurface: true,
    });
    const snap = remote.start("ship it", { launchedBy: "ana" });
    expect(snap?.serviceIdentity).toBe("svc:board-remote");
    expect(snap?.launchedBy).toBe("ana");
    const t0 = Date.now();
    while (remote.snapshot().status !== "done" && Date.now() - t0 < 2000) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const done = remote.snapshot();
    expect(done.status).toBe("done");
    expect(done.personalSecretEnvRemoved).toEqual(["ANA_TOKEN"]);
    expect(done.steeringAttribution).toEqual([
      { steerer: "ana", ts: 1 },
      { steerer: "bruno", ts: 2 },
    ]);

    const local = new BoardRunManager({ cwd: "/tmp", executor, recordSession: () => {}, cancelActive: () => true });
    const localSnap = local.start("ship it", { launchedBy: "ana" });
    expect(localSnap?.serviceIdentity).toBeNull();
    expect(localSnap?.launchedBy).toBeNull();
    expect(localSnap?.personalSecretEnvRemoved).toEqual([]);
    expect(localSnap?.steeringAttribution).toEqual([]);
  });

  test("remote Board refuses a reserved launcher name before running", () => {
    const remote = new BoardRunManager({
      cwd: "/tmp",
      executor: async () => ({ summary: "x", filesWritten: [] }),
      recordSession: () => {},
      cancelActive: () => true,
      sharedSurface: true,
    });
    expect(() => remote.start("ship it", { launchedBy: "svc:board-remote" })).toThrow(/reserved/);
    expect(remote.snapshot().status).toBe("idle");
  });
});

describe("shared-surface entry bounds (W1-m)", () => {
  test("junk surface never mints a service identity; refusal never runs hostile toString", () => {
    expect(() => serviceIdentityFor("evil" as never)).toThrow(/unknown surface/);
    expect(() => serviceIdentityFor({ toString: () => "svc:board-remote" } as never)).toThrow(/unknown surface object/);
    expect(() =>
      resolveSharedSurface({ toString() { throw new Error("boom-raw"); } }),
    ).toThrow(/unknown surface object/);
    expect(() => resolveSharedSurface(Symbol("x"))).toThrow(/unknown surface symbol/);
    expect(serviceIdentityFor("chat-bridge").id).toBe("svc:chat-bridge");
  });

  test("steerer: junk opts refused by name, bidi/zero-width spoof stripped, reserved still refused", () => {
    expect(() => normalizeSteerer("ana", null as never)).toThrow(/options must be an object/);
    expect(normalizeSteerer("ana\u202Eecivres")).toBe("anaecivres");
    expect(() => normalizeSteerer("serv\u200Bice")).toThrow(/reserved/);
    expect(normalizeSteerer("ana maria")).toBe("ana maria");
  });

  test("env scrub: junk env/names refused by name, junk values dropped, __proto__ stored as data", () => {
    expect(() => scrubPersonalSecretEnv(null as never)).toThrow(/env must be an object/);
    expect(() => scrubPersonalSecretEnv({ PATH: "/bin" }, "PATH" as never)).toThrow(/must be an array/);
    expect(() => scrubPersonalSecretEnv({}, [null] as never)).toThrow(/not a valid env var name/);
    const getterEnv = Object.defineProperty({ OK: "v" }, "PATH", {
      enumerable: true,
      get() { throw new Error("getter-raw"); },
    });
    expect(scrubPersonalSecretEnv(getterEnv).env).toEqual({ OK: "v" });
    expect(scrubPersonalSecretEnv({ PATH: 123, HOME: { x: 1 }, OK: "v" } as never).env).toEqual({ OK: "v" });
    const protoEnv = JSON.parse('{"__proto__":"polluted","PATH":"/bin"}') as Record<string, string>;
    const scrubbed = scrubPersonalSecretEnv(protoEnv);
    expect(Object.keys(scrubbed.env).sort()).toEqual(["PATH", "__proto__"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("begin/attribute: junk opts/stamp refused by name, overflow/ts poison refused, normal stamp unchanged", () => {
    expect(() => beginSharedSurfaceRun(null as never, {})).toThrow(/run options must be an object/);
    expect(() =>
      beginSharedSurfaceRun(Object.defineProperty({}, "surface", { get() { throw new Error("surf-raw"); } }), {}),
    ).toThrow(/run options are unreadable/);
    const { stamp } = beginSharedSurfaceRun({ surface: "board-remote", launchedBy: "ana" }, { PATH: "/bin" });
    expect(() => attributeSteering(null as never, "ana", 1)).toThrow(/stamp must be an object/);
    expect(() => attributeSteering({ ...stamp, steering: "nope" } as never, "ana", 1)).toThrow(/attribution must be an array/);
    expect(() =>
      attributeSteering({ ...stamp, steering: Array(256).fill({ steerer: "ana", ts: 1 }), steeringOverflow: Number.NaN }, "ana", 1),
    ).toThrow(/overflow must be a non-negative integer/);
    expect(() => attributeSteering(stamp, "ana", 1e308)).toThrow(/timestamp/);
    expect(() =>
      attributeSteering({ ...stamp, identity: { kind: "service", id: "svc:evil", surface: "evil" } } as never, "ana", 1),
    ).toThrow(/unknown surface|not a service identity/);
    expect(attributeSteering(stamp, "ana", 1000).steering).toEqual([{ steerer: "ana", ts: 1000 }]);
  });
});
