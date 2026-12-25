// tests/profile-overrides.test.ts — P11.3 residual: profile-field
// ablation bench seam. The seven profile-mutating variables
// (tool-dialect / edit-protocol / reasoning-effort / truncation /
// review-loop / retry-backoff / compaction-threshold) used to
// mutate variant.profile only, while the live lane forced the
// registry profile by id — a variant would silently run the
// registry profile under its variant label. Now one opt-in seam:
// resolveProfileOverrides (hostile refused by name) →
// runTaskAgent profileOverrides applied to the resolved profile
// (hint dialect/edit sections, edit refusal, effort, shaping,
// self-review, retry bounds, compaction threshold all read the
// effective profile). Pure units + scripted fake-provider loop
// (recorded/mocked lane only, no live model).

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import {
  applyProfileOverrides,
  profileOverridesBetween,
  profileOverridesLabel,
  resolveProfileOverrides,
} from "../src/profile-overrides.ts";
import { genericProfile, type HarnessProfile } from "../src/harness/matrix.ts";

/** genericProfile() is a shared registry object — clone before mutating. */
const cloneGeneric = (): HarnessProfile => JSON.parse(JSON.stringify(genericProfile())) as HarnessProfile;
import type { RaConfig } from "../../anubis/src/config.ts";

describe("resolveProfileOverrides", () => {
  test("unset stays unset; every field passes through at planner bounds", () => {
    expect(resolveProfileOverrides(undefined)).toBeUndefined();
    expect(resolveProfileOverrides({ toolCallFormat: "xml-invoke" })).toEqual({ toolCallFormat: "xml-invoke" });
    expect(resolveProfileOverrides({ editFormat: "diff" })).toEqual({ editFormat: "diff" });
    expect(resolveProfileOverrides({ reasoning: "max" })).toEqual({ reasoning: "max" });
    expect(resolveProfileOverrides({ toolOutputHeadTailChars: 1_000 })).toEqual({ toolOutputHeadTailChars: 1_000 });
    expect(resolveProfileOverrides({ toolOutputHeadTailChars: 100_000 })).toEqual({ toolOutputHeadTailChars: 100_000 });
    expect(resolveProfileOverrides({ selfReview: "always" })).toEqual({ selfReview: "always" });
    expect(resolveProfileOverrides({ retryMaxAttempts: 1 })).toEqual({ retryMaxAttempts: 1 });
    expect(resolveProfileOverrides({ retryMaxAttempts: 10 })).toEqual({ retryMaxAttempts: 10 });
    expect(resolveProfileOverrides({ compactionThresholdFrac: 1 })).toEqual({ compactionThresholdFrac: 1 });
    expect(resolveProfileOverrides({ compactionThresholdFrac: 0.06 })).toEqual({ compactionThresholdFrac: 0.06 });
    // Explicit-undefined fields are absent, not opt-ins.
    expect(resolveProfileOverrides({ reasoning: undefined, editFormat: "diff" })).toEqual({ editFormat: "diff" });
  });

  test("hostile refused by name, never coerced (empty/huge/wrong-type/unknown key)", () => {
    for (const bad of [null, "diff", 42, true, [], ["diff"]]) {
      expect(() => resolveProfileOverrides(bad)).toThrow(/Invalid profileOverrides/);
    }
    // Empty object is a no-op opt-in marker — refused, not stamped.
    expect(() => resolveProfileOverrides({})).toThrow(/empty object/);
    expect(() => resolveProfileOverrides({ reasoning: undefined })).toThrow(/empty object/);
    expect(() => resolveProfileOverrides({ temperature: 0.5 })).toThrow(/Invalid profileOverrides key: "temperature"/);
    expect(() => resolveProfileOverrides({ ["k".repeat(10_000)]: 1 })).toThrow(/Invalid profileOverrides key/);
    for (const bad of ["banana", "", "XML-INVOKE", null, 0, true, {}, ["xml-invoke"], "x".repeat(10_000)]) {
      expect(() => resolveProfileOverrides({ toolCallFormat: bad })).toThrow(/Invalid profileOverrides\.toolCallFormat/);
      expect(() => resolveProfileOverrides({ editFormat: bad })).toThrow(/Invalid profileOverrides\.editFormat/);
      expect(() => resolveProfileOverrides({ reasoning: bad })).toThrow(/Invalid profileOverrides\.reasoning/);
      expect(() => resolveProfileOverrides({ selfReview: bad })).toThrow(/Invalid profileOverrides\.selfReview/);
    }
    for (const bad of [0, 999, 100_001, 1.5, NaN, Infinity, "5000", null, true, {}, [5000]]) {
      expect(() => resolveProfileOverrides({ toolOutputHeadTailChars: bad }))
        .toThrow(/Invalid profileOverrides\.toolOutputHeadTailChars/);
    }
    for (const bad of [0, 11, -1, 2.5, NaN, Infinity, "3", null, true, {}, [3]]) {
      expect(() => resolveProfileOverrides({ retryMaxAttempts: bad }))
        .toThrow(/Invalid profileOverrides\.retryMaxAttempts/);
    }
    for (const bad of [0, 0.05, 1.01, -0.5, NaN, Infinity, "0.5", null, true, {}, [0.5]]) {
      expect(() => resolveProfileOverrides({ compactionThresholdFrac: bad }))
        .toThrow(/Invalid profileOverrides\.compactionThresholdFrac/);
    }
    // Secret-shaped hostile value: named field, raw text truncated.
    try {
      resolveProfileOverrides({ reasoning: `sk-${"a".repeat(10_000)}` });
      throw new Error("must refuse");
    } catch (e) {
      expect(String(e)).toContain("Invalid profileOverrides.reasoning");
      expect(String(e).length).toBeLessThan(300);
    }
  });
});

describe("applyProfileOverrides / profileOverridesBetween", () => {
  test("apply moves exactly the seven fields; base never mutated; unset is identity", () => {
    const base = genericProfile();
    const snapshot = JSON.stringify(base);
    expect(applyProfileOverrides(base, undefined)).toBe(base);
    const eff = applyProfileOverrides(base, {
      toolCallFormat: "ra-text",
      editFormat: "whole-file",
      reasoning: "low",
      toolOutputHeadTailChars: 2_000,
      selfReview: "always",
      retryMaxAttempts: 7,
      compactionThresholdFrac: 0.3,
    });
    expect(eff.toolCall.format).toBe("ra-text");
    expect(eff.toolCall.repair).toBe(base.toolCall.repair);
    expect(eff.editFormat).toBe("whole-file");
    expect(eff.reasoning).toBe("low");
    expect(eff.toolOutput.headTailChars).toBe(2_000);
    expect(eff.toolOutput.errorContextLines).toBe(base.toolOutput.errorContextLines);
    expect(eff.retry).toEqual({ maxAttempts: 7, selfReview: "always" });
    expect(eff.compaction.thresholdFrac).toBe(0.3);
    expect(eff.compaction.verbatimTail).toBe(base.compaction.verbatimTail);
    expect(eff.id).toBe(base.id);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  test("between: identical = undefined; one field = exactly that override", () => {
    const base = genericProfile();
    expect(profileOverridesBetween(base, cloneGeneric())).toBeUndefined();
    const variant = cloneGeneric();
    variant.retry.maxAttempts = 9;
    expect(profileOverridesBetween(base, variant)).toEqual({ retryMaxAttempts: 9 });
    const v2 = cloneGeneric();
    v2.toolCall.format = "json-fence";
    v2.compaction.thresholdFrac = 0.25;
    expect(profileOverridesBetween(base, v2))
      .toEqual({ toolCallFormat: "json-fence", compactionThresholdFrac: 0.25 });
  });

  test("between: difference outside the seven fields refuses by name, values not echoed", () => {
    const base = genericProfile();
    for (const mutate of [
      (v: ReturnType<typeof genericProfile>) => { v.temperature = 1.9; },
      (v: ReturnType<typeof genericProfile>) => { v.contextBudget = 123_456; },
      (v: ReturnType<typeof genericProfile>) => { v.toolCall.repair = "strict"; },
      (v: ReturnType<typeof genericProfile>) => { v.toolOutput.errorContextLines = 9; },
      (v: ReturnType<typeof genericProfile>) => { v.compaction.verbatimTail = 99; },
      (v: ReturnType<typeof genericProfile>) => { v.notes = "sk-secret-note"; },
      // Even beside a legit ablatable difference, the extra field refuses.
      (v: ReturnType<typeof genericProfile>) => { v.editFormat = "diff"; v.temperature = 1.9; },
    ]) {
      const variant = cloneGeneric();
      mutate(variant as never);
      expect(() => profileOverridesBetween(base, variant)).toThrow(/outside the seven ablatable profile fields/);
    }
    const secret = cloneGeneric();
    secret.notes = "sk-secret-note";
    try {
      profileOverridesBetween(base, secret);
      throw new Error("must refuse");
    } catch (e) {
      expect(String(e)).toContain("notes");
      expect(String(e)).not.toContain("sk-secret");
    }
    // Hostile ablatable value (planner would never build it) refuses too.
    const hostile = cloneGeneric();
    (hostile as { reasoning: string }).reasoning = "banana";
    expect(() => profileOverridesBetween(base, hostile)).toThrow(/Invalid profileOverrides\.reasoning/);
    const hostile2 = cloneGeneric();
    hostile2.toolOutput.headTailChars = 10;
    expect(() => profileOverridesBetween(base, hostile2)).toThrow(/toolOutputHeadTailChars/);
  });

  test("label deterministic in ablation-variable order", () => {
    expect(profileOverridesLabel({ retryMaxAttempts: 5, toolCallFormat: "xml-invoke" }))
      .toBe("tool-dialect:xml-invoke,retry-backoff:5");
    expect(profileOverridesLabel({
      compactionThresholdFrac: 0.3, selfReview: "none", toolOutputHeadTailChars: 2000,
      reasoning: "high", editFormat: "diff",
    })).toBe("edit-protocol:diff,reasoning-effort:high,truncation:2000,review-loop:none,compaction-threshold:0.3");
  });
});

// ---- full loop against a scripted fake provider ----

interface ChatBody { messages?: Array<{ role: string; content: string }> }

function startFake(script: string[]) {
  const bodies: ChatBody[] = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as ChatBody);
        const step = script[Math.min(n, script.length - 1)]!;
        n++;
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: step } }],
          usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function config(url: string): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    agent: { ptah: { model: "fakelan/tiny" } },
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 2, low_watermark: 0.5, critical_watermark: 0.8 },
  } as RaConfig;
}

async function runLoop(opts: { profileOverrides?: unknown; harnessProfileId?: string }) {
  const { server, url, bodies } = startFake(["DONE summarized"]);
  const cwd = tmpTracker.dir("ra-profover-");
  writeFileSync(join(cwd, "notes.txt"), "migration notes body");
  try {
    const result = await runTaskAgent("ptah", "Inspect the migration notes and summarize",
      config(url), { cwd } as Parameters<typeof runTaskAgent>[3], {},
      { maxSteps: 6, harnessProfileId: opts.harnessProfileId ?? "generic",
        ...(opts.profileOverrides !== undefined
          ? { profileOverrides: opts.profileOverrides as never } : {}) });
    return { result, bodies };
  } finally { server.stop(true); }
}

const systemOf = (b: ChatBody) => b.messages!.find((m) => m.role === "system")!.content;

describe("agent loop profile overrides (fake provider)", () => {
  test("unset: registry hint sections, record unstamped", async () => {
    const { result, bodies } = await runLoop({});
    const sys = systemOf(bodies[0]!);
    // generic profile: native dialect + search-replace edit.
    expect(sys).toContain("native function calls");
    expect(sys).toContain("search-replace blocks (unified diffs are rejected)");
    expect(result.context?.profileOverrides).toBeUndefined();
  });

  test("set: hint dialect/edit sections follow the overridden profile; stamp lands", async () => {
    const overrides = { toolCallFormat: "xml-invoke", editFormat: "diff", reasoning: "high" } as const;
    const { result, bodies } = await runLoop({ profileOverrides: overrides });
    const sys = systemOf(bodies[0]!);
    expect(sys).toContain('XML <invoke name="READ">');
    expect(sys).toContain("EDIT takes a unified diff");
    expect(sys).not.toContain("native function calls");
    expect(result.context?.profileOverrides).toEqual({ ...overrides });
  });

  test("hostile overrides die before any model call", async () => {
    const { server, url, bodies } = startFake(["DONE"]);
    const cwd = tmpTracker.dir("ra-profover-hostile-");
    try {
      await expect(runTaskAgent("ptah", "task", config(url),
        { cwd } as Parameters<typeof runTaskAgent>[3], {},
        { maxSteps: 6, harnessProfileId: "generic", profileOverrides: { reasoning: "banana" } as never }))
        .rejects.toThrow(/Invalid profileOverrides\.reasoning/);
      expect(bodies).toHaveLength(0);
    } finally { server.stop(true); }
  });
});

describe("W1-m profile-overrides entry bounds", () => {
  test("throwing getters/proxies refuse by name, never raw", () => {
    expect(() => resolveProfileOverrides({ get reasoning() { throw new Error("boom"); } }))
      .toThrow(/Invalid profileOverrides\.reasoning: unreadable/);
    const proxy = new Proxy({}, { ownKeys() { throw new Error("boom"); } });
    expect(() => resolveProfileOverrides(proxy)).toThrow(/Invalid profileOverrides: unreadable/);
    expect(() => profileOverridesLabel(proxy as never)).toThrow(/Invalid profileOverrides: unreadable/);
  });

  test("label/apply re-resolve: junk never injects or passes through", () => {
    expect(() => profileOverridesLabel(null as never)).toThrow(/Invalid profileOverrides: unreadable/);
    expect(() => profileOverridesLabel({ toolCallFormat: "x".repeat(5000) + "\nINJECTED" } as never))
      .toThrow(/Invalid profileOverrides\.toolCallFormat/);
    expect(() => profileOverridesLabel({ retryMaxAttempts: "9\nINJECTED" } as never))
      .toThrow(/Invalid profileOverrides\.retryMaxAttempts/);
    expect(profileOverridesLabel({})).toBe("");
    const base = structuredClone(genericProfile());
    expect(() => applyProfileOverrides(null as never, { reasoning: "low" }))
      .toThrow(/Invalid profile: unreadable base profile/);
    expect(() => applyProfileOverrides(base, { retryMaxAttempts: 99999 }))
      .toThrow(/Invalid profileOverrides\.retryMaxAttempts/);
    expect(applyProfileOverrides(base, { reasoning: "low" }).reasoning).toBe("low");
  });

  test("between: junk profiles, cycles, huge diffs refuse bounded by name", () => {
    const base = structuredClone(genericProfile());
    expect(() => profileOverridesBetween(null as never, base)).toThrow(/Invalid profile: unreadable/);
    const cyclic = structuredClone(genericProfile()) as HarnessProfile & { self?: unknown };
    cyclic.self = cyclic;
    expect(() => profileOverridesBetween(base, cyclic))
      .toThrow(/outside the seven ablatable profile fields \(self\)/);
    const huge = structuredClone(genericProfile()) as HarnessProfile & Record<string, unknown>;
    for (let i = 0; i < 5000; i++) huge["x".repeat(50) + i] = i;
    let msg = "";
    try { profileOverridesBetween(base, huge); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain("+4988 more");
    expect(msg.length).toBeLessThan(1200);
  });
});
