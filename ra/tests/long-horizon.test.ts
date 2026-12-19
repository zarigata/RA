// tests/long-horizon.test.ts — ROADMAP 632 persistent-mode
// long-horizon audit: caps (wall/tokens/cost) named in the run record
// and enforced by name, checkpoint/resume across process death with
// totals reconciled. Pure units + full agent loop against a scripted
// fake provider (recorded/mocked lane only, no live model) +
// pipeline runner kill-and-resume fixture.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  agentCheckpoint, checkCaps, parseCheckpoint, pipelineCheckpoint,
  readCheckpoint, remainingCaps, resolveCaps, writeCheckpoint,
} from "../src/long-horizon.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// ---- pure: caps ----

describe("resolveCaps / checkCaps", () => {
  test("unset = no caps; valid caps pass through", () => {
    expect(resolveCaps(undefined)).toEqual({});
    expect(resolveCaps({ maxWallMs: 1000, maxTokens: 500, maxCostUsd: 1.5 }))
      .toEqual({ maxWallMs: 1000, maxTokens: 500, maxCostUsd: 1.5 });
  });

  test("hostile caps refused by name, never coerced", () => {
    for (const bad of [
      { maxTokens: -1 }, { maxTokens: 1.5 }, { maxWallMs: Number.NaN },
      { maxCostUsd: Number.POSITIVE_INFINITY }, { maxTokens: "500" },
      { maxTurns: 3 }, { maxTokens: 1e13 }, "banana", 42, [1],
    ]) {
      expect(() => resolveCaps(bad)).toThrow(/Invalid longHorizon caps/);
    }
    expect(() => resolveCaps({ maxTurns: 3 })).toThrow(/maxTurns/);
  });

  test("breach names kind, cap, actual, totals; exactly-at-cap allowed", () => {
    const totals = { tokensIn: 600, tokensOut: 400, costUsd: 2, elapsedMs: 5000 };
    expect(checkCaps({ maxTokens: 1000, maxWallMs: 5000, maxCostUsd: 2 }, totals)).toBeNull();
    expect(checkCaps({}, totals)).toBeNull();
    const t = checkCaps({ maxTokens: 999 }, totals)!;
    expect(t.kind).toBe("tokens");
    expect(t.message).toContain("1000 tokens exceeds maxTokens 999");
    expect(t.message).toContain("tokens in 600 out 400");
    const w = checkCaps({ maxWallMs: 4999 }, totals)!;
    expect(w.kind).toBe("wall");
    expect(w.message).toContain("elapsed 5000ms exceeds maxWallMs 4999ms");
    const c = checkCaps({ maxCostUsd: 1.99 }, totals)!;
    expect(c.kind).toBe("cost");
    expect(c.message).toContain("$2.0000 exceeds maxCostUsd $1.99");
  });
});

// ---- pure: checkpoint parse/write ----

describe("checkpoint file", () => {
  test("agent + pipeline round-trip; atomic write leaves no tmp", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-lh-"));
    try {
      const p = join(dir, "sub", "cp.json");
      writeCheckpoint(p, agentCheckpoint({
        role: "thoth", objective: "obj", handoff: "hand",
        caps: { maxTokens: 100 }, totals: { tokensIn: 1, tokensOut: 2, costUsd: 0.5, elapsedMs: 10 },
        continuations: 1, status: "resumable",
      }));
      const cp = readCheckpoint(p);
      expect(cp.kind).toBe("agent");
      if (cp.kind === "agent") { expect(cp.objective).toBe("obj"); expect(cp.totals.tokensIn).toBe(1); }
      expect(existsSync(`${p}.tmp-${process.pid}`)).toBe(false);
      const pp = join(dir, "pipe.json");
      writeCheckpoint(pp, pipelineCheckpoint({
        task: "t", stages: ["thoth", "maat"],
        completed: [{ stage: "thoth", model: "m", content: "plan", tokensIn: 3, tokensOut: 4, costUsd: 0 }],
        caps: {}, totals: { tokensIn: 3, tokensOut: 4, costUsd: 0, elapsedMs: 5 }, status: "running",
      }));
      const pc = readCheckpoint(pp);
      expect(pc.kind).toBe("pipeline");
      if (pc.kind === "pipeline") expect(pc.completed[0]!.stage).toBe("thoth");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("hostile checkpoints refused by name", () => {
    for (const bad of [
      "not json", "[]", "{}", JSON.stringify({ version: 2, kind: "agent" }),
      JSON.stringify({ version: 1, kind: "banana", caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 } }),
      JSON.stringify({ version: 1, kind: "agent", role: "thoth", objective: "o", caps: {}, totals: { tokensIn: -1, tokensOut: 0, costUsd: 0, elapsedMs: 0 }, continuations: 0, status: "resumable" }),
      JSON.stringify({ version: 1, kind: "agent", role: "thoth", objective: "o", caps: { maxTokens: -5 }, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 }, continuations: 0, status: "resumable" }),
      JSON.stringify({ version: 1, kind: "agent", role: "thoth", objective: "o", caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 }, continuations: 0, status: "banana" }),
      "x".repeat(4 * 1024 * 1024 + 1),
    ]) {
      expect(() => parseCheckpoint(bad)).toThrow(/checkpoint/i);
    }
    expect(() => readCheckpoint("/nonexistent/ra-lh-cp.json")).toThrow(/not readable/);
  });
});

// ---- agent loop against scripted fake provider ----

function startFake(script: string[], usage = { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 }) {
  const bodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as never);
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({ model: "tiny", choices: [{ delta: { content: step } }], usage });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies, calls: () => n };
}

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny", small_model: "fakelan/tiny",
    agent: { thoth: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 2 },
  } as RaConfig;
}

const OBJECTIVE = "Summarize the migration notes precisely";

describe("agent long-horizon (fake provider)", () => {
  test("default run: no longHorizon stamp, record unchanged", async () => {
    const fake = startFake(["DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-"));
    try {
      const r = await runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {}, { maxSteps: 4 });
      expect(r.output).toContain("finished");
      expect(r.longHorizon).toBeUndefined();
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("caps named in record; checkpoint written done with reconciled totals", async () => {
    const fake = startFake(["DONE finished"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-"));
    const cp = join(cwd, "cp.json");
    try {
      const r = await runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 100_000, maxWallMs: 60_000 }, checkpointPath: cp } });
      expect(r.longHorizon?.caps).toEqual({ maxTokens: 100_000, maxWallMs: 60_000 });
      expect(r.longHorizon?.totals.tokensIn).toBe(800);
      expect(r.longHorizon?.totals.tokensOut).toBe(100);
      expect(r.longHorizon?.breach).toBeUndefined();
      const saved = readCheckpoint(cp);
      expect(saved.kind).toBe("agent");
      if (saved.kind === "agent") {
        expect(saved.status).toBe("done");
        expect(saved.objective).toBe(OBJECTIVE);
        expect(saved.totals.tokensIn).toBe(800);
      }
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("token cap breach stops by name after the breaching turn, checkpoint cap-breach", async () => {
    const fake = startFake(["READ missing.txt", "DONE never reached"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-"));
    const cp = join(cwd, "cp.json");
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 500 }, checkpointPath: cp } }))
        .rejects.toThrow(/long-horizon token cap exceeded: 900 tokens exceeds maxTokens 500/);
      expect(fake.calls()).toBe(1); // no further model calls after breach
      const saved = readCheckpoint(cp);
      if (saved.kind === "agent") {
        expect(saved.status).toBe("cap-breach");
        expect(saved.totals.tokensIn + saved.totals.tokensOut).toBe(900);
      } else throw new Error("expected agent checkpoint");
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("kill-and-resume: breached checkpoint refuses same caps, raised cap resumes with totals reconciled", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-"));
    const cp = join(cwd, "cp.json");
    // Segment 1 "dies" on the token cap (process-death stand-in: the
    // checkpoint on disk is all that survives).
    const fake1 = startFake(["READ missing.txt", "DONE never"]);
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake1.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 500 }, checkpointPath: cp } })).rejects.toThrow(/token cap/);
    } finally { fake1.server.stop(true); }
    // Resume under the same caps: refused by name, zero model calls.
    const fake2 = startFake(["DONE resumed and finished"]);
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake2.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { resumeCheckpoint: cp } }))
        .rejects.toThrow(/resume refused: checkpoint totals already breach/);
      expect(fake2.calls()).toBe(0);
      // Raised cap: resumes, prior 900 tokens reconciled into totals.
      const r = await runTaskAgent("thoth", OBJECTIVE, config(fake2.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 100_000 }, resumeCheckpoint: cp } });
      expect(r.output).toContain("resumed and finished");
      expect(r.longHorizon?.resumedFrom).toBe(cp);
      expect(r.longHorizon?.totals.tokensIn).toBe(1600); // 800 prior + 800 resumed
      expect(r.longHorizon?.totals.tokensOut).toBe(200);
      const saved = readCheckpoint(cp);
      if (saved.kind === "agent") expect(saved.status).toBe("done");
      // Done checkpoint refuses resume; mismatched task/role refused.
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake2.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { resumeCheckpoint: cp } })).rejects.toThrow(/already done/);
    } finally { fake2.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("hostile caps / mismatched checkpoint refused before any model call", async () => {
    const fake = startFake(["DONE never"]);
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-"));
    const cp = join(cwd, "cp.json");
    writeCheckpoint(cp, agentCheckpoint({
      role: "ptah", objective: "other objective", handoff: "",
      caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 },
      continuations: 0, status: "resumable",
    }));
    try {
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: -1 } } })).rejects.toThrow(/Invalid longHorizon caps/);
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { resumeCheckpoint: cp } })).rejects.toThrow(/role 'ptah' does not match/);
      expect(fake.calls()).toBe(0);
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});

// ---- subagent cap inheritance (632 residual) ----

describe("remainingCaps", () => {
  test("child inherits what is left, unset stays unset, exhausted floors at 0", () => {
    const totals = { tokensIn: 600, tokensOut: 300, costUsd: 0.25, elapsedMs: 1500.7 };
    expect(remainingCaps({ maxTokens: 2000, maxWallMs: 5000, maxCostUsd: 1 }, totals))
      .toEqual({ maxTokens: 1100, maxWallMs: 3499, maxCostUsd: 0.75 });
    expect(remainingCaps({}, totals)).toEqual({});
    expect(remainingCaps({ maxTokens: 900 }, totals)).toEqual({ maxTokens: 0 });
    expect(remainingCaps({ maxTokens: 100 }, totals)).toEqual({ maxTokens: 0 });
  });

  test("hostile totals fail closed to 0 remaining, never mint budget", () => {
    const bad = { tokensIn: Number.NaN, tokensOut: 0, costUsd: -1, elapsedMs: Number.POSITIVE_INFINITY };
    expect(remainingCaps({ maxTokens: 2000, maxWallMs: 5000, maxCostUsd: 1 }, bad))
      .toEqual({ maxTokens: 0, maxWallMs: 0, maxCostUsd: 0 });
  });
});

function startSpawnFake(nested = false) {
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = JSON.stringify(await req.json());
        n++;
        let content: string;
        if (body.includes("Subagent explore result") || body.includes("Subagent scout result")) {
          content = "DONE final answer.";
        } else if (body.includes("GRANDCHILDJOB")) content = "DONE grandchild done.";
        else if (body.includes("CHILDJOB")) content = nested ? "TASK scout GRANDCHILDJOB nested job" : "DONE child done.";
        else content = "TASK explore CHILDJOB delegated job";
        const payload = JSON.stringify({
          model: "tiny", choices: [{ delta: { content } }],
          usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, calls: () => n };
}

describe("subagent long-horizon inheritance (fake provider)", () => {
  test("within remaining caps: spawn completes, totals reconcile once", async () => {
    const fake = startSpawnFake();
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-spawn-"));
    try {
      const r = await runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 100_000 } } });
      expect(r.output).toContain("final answer");
      expect(fake.calls()).toBe(3); // parent, child, parent
      expect(r.longHorizon?.totals.tokensIn).toBe(2400);
      expect(r.longHorizon?.totals.tokensOut).toBe(300);
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("child stops inside its own turn at the REMAINING cap, breach named as inherited", async () => {
    const fake = startSpawnFake();
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-spawn-"));
    const cp = join(cwd, "cp.json");
    try {
      // Parent turn spends 900 of 1500; child inherits 600, its 900
      // turn breaches there — not discovered later at parent append.
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 1500 }, checkpointPath: cp } }))
        .rejects.toThrow(/subagent spawn \(inherited remaining caps\): long-horizon token cap exceeded: 900 tokens exceeds maxTokens 600/);
      expect(fake.calls()).toBe(2); // no parent wrap-up turn after breach
      // Child spend appended before rethrow: checkpoint reconciles
      // parent 900 + child 900, never under-reports the breach.
      const saved = readCheckpoint(cp);
      if (saved.kind === "agent") {
        expect(saved.status).toBe("cap-breach");
        expect(saved.totals.tokensIn + saved.totals.tokensOut).toBe(1800);
      } else throw new Error("expected agent checkpoint");
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });

  test("nested spawn re-derives remaining from the child, grandchild bounded too", async () => {
    const fake = startSpawnFake(true);
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-spawn-"));
    try {
      // 2000 cap: parent 900 -> child inherits 1100, spends 900 ->
      // grandchild inherits 200, its 900 turn breaches by name.
      await expect(runTaskAgent("thoth", OBJECTIVE, config(fake.url), { cwd }, {},
        { maxSteps: 4, longHorizon: { caps: { maxTokens: 2000 } } }))
        .rejects.toThrow(/inherited remaining caps.*900 tokens exceeds maxTokens 200/);
      expect(fake.calls()).toBe(3);
    } finally { fake.server.stop(true); rmSync(cwd, { recursive: true, force: true }); }
  });
});

// ---- pipeline runner kill-and-resume ----

describe("pipeline long-horizon (fake provider)", () => {
  test("checkpoint after stage, resume skips completed stage, totals reconciled", async () => {
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-pipe-"));
    const home = mkdtempSync(join(tmpdir(), "ra-lh-home-"));
    const cp = join(cwd, "pipe.json");
    // Config in a temp root pointing at the fake provider.
    const fake = startFake(["DONE stage output"]);
    writeFileSync(join(home, "ra.json"), JSON.stringify({
      model: "fakelan/tiny", small_model: "fakelan/tiny",
      agent: { thoth: { model: "fakelan/tiny" }, maat: { model: "fakelan/tiny" } },
      provider: { fakelan: { options: { baseURL: fake.url }, models: { tiny: { context: 8192 } } } },
      capability_router: { enabled: false },
      context: { adaptive: true, resume_limit: 1 },
    }));
    const task = "Summarize the migration notes precisely";
    try {
      // First run dies on the token cap inside stage 1 (900 > 500):
      // breach named, stage NOT completed (resume re-runs it), but
      // its spend reconciles into the checkpoint totals.
      await expect(runFullDevTask(task, {
        root: home, cwd, quiet: true, stages: ["thoth", "maat"],
        longHorizon: { caps: { maxTokens: 500 }, checkpointPath: cp },
      })).rejects.toThrow(/token cap exceeded/);
      const saved = readCheckpoint(cp);
      expect(saved.kind).toBe("pipeline");
      if (saved.kind === "pipeline") {
        expect(saved.completed).toEqual([]);
        expect(saved.status).toBe("cap-breach");
        expect(saved.totals.tokensIn).toBe(800);
      }
      const callsAfterDeath = fake.calls();
      // Resume with raised cap: both stages run, prior spend reconciled.
      const r = await runFullDevTask(task, {
        root: home, cwd, quiet: true, stages: ["thoth", "maat"],
        longHorizon: { caps: { maxTokens: 100_000 }, resumeCheckpoint: cp },
      });
      expect(r.outputs.map((o) => o.stage)).toEqual(["thoth", "maat"]);
      expect(fake.calls()).toBe(callsAfterDeath + 2); // thoth re-run + maat
      expect(r.longHorizon?.totals.tokensIn).toBe(2400); // 800 dead stage + 800 + 800
      expect(r.longHorizon?.resumedFrom).toBe(cp);
      const done = readCheckpoint(cp);
      if (done.kind === "pipeline") expect(done.status).toBe("done");
      // Mismatched task refused by name.
      await expect(runFullDevTask("a different task entirely", {
        root: home, cwd, quiet: true, stages: ["thoth", "maat"],
        longHorizon: { resumeCheckpoint: cp },
      })).rejects.toThrow(/does not match checkpoint task|already done/);
    } finally {
      fake.server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  test("between-stage death: completed stage skipped on resume", async () => {
    const { runFullDevTask } = await import("../../anubis/src/runner.ts");
    const cwd = mkdtempSync(join(tmpdir(), "ra-lh-pipe2-"));
    const home = mkdtempSync(join(tmpdir(), "ra-lh-home2-"));
    const cp = join(cwd, "pipe.json");
    const fake = startFake(["DONE stage output"]);
    writeFileSync(join(home, "ra.json"), JSON.stringify({
      model: "fakelan/tiny", small_model: "fakelan/tiny",
      agent: { thoth: { model: "fakelan/tiny" }, maat: { model: "fakelan/tiny" } },
      provider: { fakelan: { options: { baseURL: fake.url }, models: { tiny: { context: 8192 } } } },
      capability_router: { enabled: false },
      context: { adaptive: true, resume_limit: 1 },
    }));
    const task = "Summarize the migration notes precisely";
    try {
      // Cap 1000: thoth (900) completes + checkpoints; maat's remaining
      // cap is 100, its first turn breaches inside the stage.
      await expect(runFullDevTask(task, {
        root: home, cwd, quiet: true, stages: ["thoth", "maat"],
        longHorizon: { caps: { maxTokens: 1000 }, checkpointPath: cp },
      })).rejects.toThrow(/token cap exceeded/);
      const saved = readCheckpoint(cp);
      if (saved.kind === "pipeline") {
        expect(saved.completed.map((c) => c.stage)).toEqual(["thoth"]);
        expect(saved.totals.tokensIn).toBe(1600); // thoth 800 + dead maat 800
      } else throw new Error("expected pipeline checkpoint");
      const calls = fake.calls();
      const r = await runFullDevTask(task, {
        root: home, cwd, quiet: true, stages: ["thoth", "maat"],
        longHorizon: { caps: { maxTokens: 100_000 }, resumeCheckpoint: cp },
      });
      expect(fake.calls()).toBe(calls + 1); // only maat re-ran; thoth skipped
      expect(r.outputs.map((o) => o.stage)).toEqual(["thoth", "maat"]);
      expect(r.longHorizon?.totals.tokensIn).toBe(2400);
    } finally {
      fake.server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});
