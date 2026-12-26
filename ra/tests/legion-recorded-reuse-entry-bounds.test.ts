// W1-m legion/recorded.ts + legion/reuse-ladder.ts entry bounds
// (loop 0616Z): probe pre-fix found raw TypeErrors on null
// opts/input and Symbol title/model/prompt, throwing getters echoed,
// a non-function handler raw-throwing at call time, a handler
// returning a number (text=42, tokensOut=NaN), baseLatencyMs
// NaN/2^40 collapsing to a 1ms timer (latency model lied), and any
// truthy junk enabling the reuse ladder. Now both entry points
// snapshot + validate by name. Sane shapes unchanged. Synthetic only.
import { describe, expect, test } from "bun:test";
import {
  RECORDED_HANDLERS_MAX,
  RECORDED_LATENCY_MAX_MS,
  RECORDED_TEXT_MAX,
  recordedLlmLane,
} from "../src/legion/recorded.ts";
import { REUSE_LADDER, REUSE_PROMPT_MAX, applyReuseLadder } from "../src/legion/reuse-ladder.ts";

const saneInput = () => ({
  task: { id: "a1", title: "Do thing", role: "builder" },
  model: "vendor/model-x",
  prompt: "hello world",
  cwd: "/tmp/work",
}) as never;

describe("recorded lane entry bounds: construction", () => {
  test("junk opts refuse by name, never raw-throw", () => {
    for (const junk of [null, 42, "x", true, [], Symbol("x")]) {
      expect(() => recordedLlmLane(junk as never)).toThrow("recordedLlmLane: opts must be an object");
    }
    class NotPlain { baseLatencyMs = 0; }
    expect(() => recordedLlmLane(new NotPlain() as never)).toThrow("opts must be an object");
  });

  test("latency must be finite and in range (no silent 1ms collapse)", () => {
    for (const junk of [NaN, Infinity, -1, RECORDED_LATENCY_MAX_MS + 1, 2 ** 40, "10", null, Symbol("x")]) {
      expect(() => recordedLlmLane({ baseLatencyMs: junk as never })).toThrow("baseLatencyMs must be");
    }
    expect(typeof recordedLlmLane({ baseLatencyMs: 0 })).toBe("function");
    expect(typeof recordedLlmLane()).toBe("function");
  });

  test("handlers validated + snapshotted at construction", async () => {
    expect(() => recordedLlmLane({ handlers: [] as never })).toThrow("handlers must be an object");
    expect(() => recordedLlmLane({ handlers: { a: "nope" } as never })).toThrow("must be a function");
    expect(() => recordedLlmLane({ handlers: { ["x".repeat(513)]: () => "y" } })).toThrow("handlers key must be");
    const many: Record<string, () => string> = {};
    for (let i = 0; i <= RECORDED_HANDLERS_MAX; i++) many[`p${i}`] = () => "y";
    expect(() => recordedLlmLane({ handlers: many })).toThrow("at most");
    // Caller mutation after construction cannot rewire the lane.
    const handlers: Record<string, () => string> = { a: () => "first" };
    const lane = recordedLlmLane({ handlers, baseLatencyMs: 0 });
    handlers.a = () => "second";
    const res = await lane(saneInput());
    expect(res.text).toBe("first");
  });

  test("throwing getters never echo", () => {
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "baseLatencyMs", { enumerable: true, get() { throw new Error("EVIL-GETTER"); } });
    let message = "";
    try { recordedLlmLane(evil as never); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("could not be read");
    expect(message).not.toContain("EVIL-GETTER");
  });
});

describe("recorded lane entry bounds: runner", () => {
  test("junk input/task/model/prompt/cwd refuse by name", async () => {
    const lane = recordedLlmLane({ baseLatencyMs: 0 });
    await expect(lane(null as never)).rejects.toThrow("input must be an object");
    await expect(lane({ ...saneInput(), task: null } as never)).rejects.toThrow("task must be an object");
    await expect(lane({ ...saneInput(), task: { id: Symbol("x"), title: "t" } } as never)).rejects.toThrow("task.id must be");
    await expect(lane({ ...saneInput(), task: { id: "a", title: "x".repeat(8193) } } as never)).rejects.toThrow("task.title must be");
    await expect(lane({ ...saneInput(), model: Symbol("m") } as never)).rejects.toThrow("model must be");
    await expect(lane({ ...saneInput(), prompt: 42 } as never)).rejects.toThrow("prompt must be");
    await expect(lane({ ...saneInput(), prompt: "x".repeat(RECORDED_TEXT_MAX + 1) } as never)).rejects.toThrow("prompt must be");
    await expect(lane({ ...saneInput(), cwd: "" } as never)).rejects.toThrow("cwd must be");
  });

  test("handler output must be a bounded string (no NaN accounting)", async () => {
    const numLane = recordedLlmLane({ handlers: { a: () => 42 as never }, baseLatencyMs: 0 });
    await expect(numLane(saneInput())).rejects.toThrow("handler result must be");
    const hugeLane = recordedLlmLane({ handlers: { a: () => "x".repeat(RECORDED_TEXT_MAX + 1) }, baseLatencyMs: 0 });
    await expect(hugeLane(saneInput())).rejects.toThrow("handler result must be");
  });

  test("sane lane unchanged: template, handler, honest token math", async () => {
    const lane = recordedLlmLane({ baseLatencyMs: 0 });
    const res = await lane(saneInput());
    expect(res.text).toBe('Recorded lane completed "Do thing" from a 11-char scoped packet.');
    expect(res.tokensIn).toBe(3);
    expect(res.tokensOut).toBe(Math.ceil(res.text.length / 4));
    expect(Number.isFinite(res.costUsd)).toBe(true);
    const handled = recordedLlmLane({ handlers: { "": () => "catch-all" }, baseLatencyMs: 0 });
    expect((await handled(saneInput())).text).toBe("catch-all");
  });
});

describe("reuse ladder entry bounds", () => {
  test("junk prompt/opts/enabled refuse by name", () => {
    expect(() => applyReuseLadder(Symbol("x") as never, { enabled: true })).toThrow("systemPrompt must be");
    expect(() => applyReuseLadder("x".repeat(REUSE_PROMPT_MAX + 1), { enabled: true })).toThrow("systemPrompt must be");
    for (const junk of [null, undefined, 42, "x", []]) {
      expect(() => applyReuseLadder("base", junk as never)).toThrow("opts must be an object");
    }
    for (const junk of ["yes", 1, null, undefined]) {
      expect(() => applyReuseLadder("base", { enabled: junk } as never)).toThrow("enabled must be a boolean");
    }
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "enabled", { enumerable: true, get() { throw new Error("EVIL-GETTER"); } });
    let message = "";
    try { applyReuseLadder("base", evil as never); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("could not be read");
    expect(message).not.toContain("EVIL-GETTER");
  });

  test("sane shapes unchanged", () => {
    expect(applyReuseLadder("base", { enabled: false })).toBe("base");
    expect(applyReuseLadder("base", { enabled: true })).toBe(`base\n\n${REUSE_LADDER}`);
    expect(applyReuseLadder("", { enabled: false })).toBe("");
  });
});
