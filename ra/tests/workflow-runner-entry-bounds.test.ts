// W1-m (2026-12-23): workflows/runner.ts entry null/hostile bounds.
// Pre-fix proven live: null def/opts raw TypeError, numeric cwd +
// string inputs + junk mode silently ran (mode = recorded), 5 MB
// input string became a 5,000,142-char prompt, cyclic/BigInt inputs
// crashed at checkpoint save, junk onProgress/hooks/pack raw
// TypeError, junk runLlm/recorded handler raw errors in summaries,
// throwing def getter leaked its thrown value. Fix (PROVISIONAL
// deny/default): named WorkflowConfigError entry refusals, sanitized
// JSON input copy with caps, bounded recorded-handler returns.
// Normal defs/opts identical (pinned below).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runWorkflow,
  WORKFLOW_RUN_INPUT_KEYS_MAX,
  WORKFLOW_RUN_INPUT_STRING_MAX,
} from "../src/workflows/runner.ts";

const valid: any = {
  name: "ok-wf", description: "does a thing", budgetTokens: 1000,
  inputs: { topic: { type: "string", default: "code" } },
  steps: [{ kind: "agent", id: "look", role: "scout", prompt: "Look at {input.topic}", budgetTokens: 100 }],
};
const dirs: string[] = [];
const runs = () => { const d = mkdtempSync(join(tmpdir(), "wf-runner-")); dirs.push(d); return d; };
const run = (def: any, opts: any = {}) =>
  runWorkflow(def, { cwd: "/tmp", inputs: { topic: "code" }, runsDir: runs(), ...opts });

describe("workflow runner entry bounds", () => {
  test("junk def/opts refuse by name, never raw TypeError", async () => {
    for (const def of [null, undefined, [], "x", 42]) {
      await expect(run(def)).rejects.toThrow("definition must be an object");
    }
    for (const opts of [null, undefined, [], "x"]) {
      await expect(runWorkflow(valid, opts as any)).rejects.toThrow("options must be an object");
    }
    const getter = Object.defineProperty({ ...valid }, "steps", {
      enumerable: true, get() { throw new Error("boom-secret"); },
    });
    await expect(run(getter)).rejects.toThrow("could not be read");
    await expect(run(getter)).rejects.not.toThrow("boom-secret");
  });

  test("junk cwd/paths/mode refuse instead of silently running", async () => {
    await expect(run(valid, { cwd: 123 })).rejects.toThrow("cwd must be a non-empty string");
    await expect(run(valid, { cwd: "" })).rejects.toThrow("cwd must be");
    await expect(run(valid, { runsDir: 123 })).rejects.toThrow("runsDir must be");
    await expect(run(valid, { boardRoot: {} })).rejects.toThrow("boardRoot must be");
    await expect(run(valid, { packRootOverride: [] })).rejects.toThrow("packRootOverride must be");
    await expect(run(valid, { mode: "banana" })).rejects.toThrow('mode must be "recorded" or "live"');
  });

  test("junk inputs refuse by name before any step runs", async () => {
    await expect(run(valid, { inputs: "abc" })).rejects.toThrow("inputs must be an object");
    await expect(run(valid, { inputs: [] })).rejects.toThrow("inputs must be an object");
    const cyclic: any = {}; cyclic.self = cyclic;
    await expect(run(valid, { inputs: { topic: cyclic } })).rejects.toThrow("cyclic value");
    await expect(run(valid, { inputs: { topic: 10n } })).rejects.toThrow("inputs must be JSON values");
    await expect(run(valid, { inputs: { topic: Number.NaN } })).rejects.toThrow("non-finite");
    await expect(run(valid, { inputs: { topic: () => 1 } })).rejects.toThrow("inputs must be JSON values");
    await expect(run(valid, { inputs: { topic: "x".repeat(WORKFLOW_RUN_INPUT_STRING_MAX + 1) } }))
      .rejects.toThrow("input string exceeds");
    const many: Record<string, number> = {};
    for (let i = 0; i <= WORKFLOW_RUN_INPUT_KEYS_MAX; i++) many[`k${i}`] = i;
    await expect(run(valid, { inputs: many })).rejects.toThrow("input");
    let deep: any = "leaf";
    for (let i = 0; i < 40; i++) deep = { next: deep };
    await expect(run(valid, { inputs: { topic: deep } })).rejects.toThrow("depth cap");
  });

  test("junk seams refuse by name (hooks/pack/callbacks/handlers)", async () => {
    await expect(run(valid, { onProgress: "x" })).rejects.toThrow("onProgress must be a function");
    await expect(run(valid, { emitTree: "x" })).rejects.toThrow("emitTree must be a function");
    await expect(run(valid, { runLlm: "x" })).rejects.toThrow("runLlm must be a function");
    await expect(run(valid, { hooks: {} })).rejects.toThrow("hooks must be a HookRuntime");
    await expect(run(valid, { pack: {} })).rejects.toThrow("pack must be a loaded project pack");
    await expect(run({ ...valid, recordedHandlers: { look: "x" } }))
      .rejects.toThrow("recordedHandlers values must be functions");
    await expect(run({ ...valid, recordedHandlers: "x" }))
      .rejects.toThrow("recordedHandlers must be an object");
  });

  test("recorded handler non-string return fails named, not raw", async () => {
    const record = await run({ ...valid, recordedHandlers: { look: async () => 123 } });
    expect(record.status).toBe("failed");
    expect(record.steps[0]?.summary).toContain("recorded handler must return a string");
  });

  test("normal run identical; inputs copied, undefined dropped", async () => {
    const inputs = { topic: "code", nested: { list: [1, "two", null, true] }, gone: undefined };
    const record = await run(valid, { inputs });
    expect(record.status).toBe("completed");
    expect(record.inputs).toEqual({ topic: "code", nested: { list: [1, "two", null, true] } });
    expect(record.steps[0]?.status).toBe("done");
    const omitted = await runWorkflow(valid, { cwd: "/tmp", runsDir: runs() } as any);
    expect(omitted.status).toBe("completed");
    expect(omitted.inputs).toEqual({});
  });

  test("cleanup", () => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    expect(dirs.length).toBeGreaterThan(0);
  });
});
