// W1-m workflows/types.ts entry bounds (loop 0516Z): probe pre-fix
// defineWorkflow was identity (null/junk/huge passed through, caller
// mutation aliased the "definition"), WORKFLOW_ROLES was a mutable
// exported array (push/splice corrupted validation's known-roles),
// and WorkflowConfigError echoed 100k-char/control-char messages and
// raw-threw on Symbol / hostile-toString messages. Now PROVISIONAL:
// defineWorkflow refuses non-plain-objects and over-cap containers by
// name and returns a snapshot; roles are frozen; error messages are
// bounded and control-stripped, hostile values never stringified.
// Sane definitions/messages unchanged. Synthetic fixtures only.
import { describe, expect, test } from "bun:test";
import {
  defineWorkflow,
  WORKFLOW_CONFIG_ERROR_MESSAGE_MAX,
  WORKFLOW_ROLES,
  WorkflowConfigError,
  type WorkflowDef,
} from "../src/workflows/types.ts";

const sane = (): WorkflowDef => ({
  name: "demo",
  description: "demo workflow",
  budgetTokens: 1000,
  inputs: { topic: { type: "string", required: true } },
  steps: [{ kind: "gate", id: "g1", check: { kind: "file-exists", path: "x" } }],
  recordedHandlers: { a: async () => "ok" },
});

describe("workflow types entry bounds: defineWorkflow", () => {
  test("junk definitions refuse by name, never pass through", () => {
    for (const junk of [null, undefined, 42, "x".repeat(100_000), true, [], Symbol("x"), 10n, () => 1]) {
      expect(() => defineWorkflow(junk as never)).toThrow("defineWorkflow: definition must be an object");
    }
    class NotPlain { name = "x"; }
    expect(() => defineWorkflow(new NotPlain() as never)).toThrow("defineWorkflow: definition must be an object");
  });

  test("throwing getters refuse by name, thrown value never echoed", () => {
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "name", { enumerable: true, get() { throw new Error("EVIL-GETTER"); } });
    let message = "";
    try { defineWorkflow(evil as never); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("could not be read");
    expect(message).not.toContain("EVIL-GETTER");
  });

  test("over-cap containers refuse by name", () => {
    const manySteps = { ...sane(), steps: Array.from({ length: 1025 }, (_, i) => ({ kind: "gate", id: `g${i}`, check: { kind: "file-exists", path: "x" } })) };
    expect(() => defineWorkflow(manySteps as never)).toThrow("defineWorkflow: steps exceeds");
    const manyInputs = { ...sane(), inputs: Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [`f${i}`, { type: "string" }])) };
    expect(() => defineWorkflow(manyInputs as never)).toThrow("defineWorkflow: inputs exceeds");
  });

  test("sane definition is a snapshot: caller mutation does not alias", () => {
    const def = sane();
    const out = defineWorkflow(def);
    expect(out).toEqual(def);
    expect(out).not.toBe(def);
    def.name = "mutated";
    (def.steps as unknown[]).push({ kind: "gate", id: "g2", check: { kind: "file-exists", path: "y" } });
    def.inputs!.topic = { type: "number" };
    expect(out.name).toBe("demo");
    expect(out.steps.length).toBe(1);
    expect(out.inputs!.topic!.type).toBe("string");
    // Handler functions survive by reference (recorded lane).
    expect(out.recordedHandlers!.a).toBe(def.recordedHandlers!.a);
  });
});

describe("workflow types entry bounds: WORKFLOW_ROLES", () => {
  test("roles are frozen against push/splice corruption", () => {
    expect(Object.isFrozen(WORKFLOW_ROLES)).toBe(true);
    expect(() => (WORKFLOW_ROLES as string[]).push("evil")).toThrow();
    expect([...WORKFLOW_ROLES]).toEqual(["scout", "builder", "critic", "verify", "docs", "planner"]);
  });
});

describe("workflow types entry bounds: WorkflowConfigError", () => {
  test("sane message unchanged, exit code kept", () => {
    const e = new WorkflowConfigError("workflow 'demo' is invalid: unknown-role");
    expect(e.message).toBe("workflow 'demo' is invalid: unknown-role");
    expect(e.name).toBe("WorkflowConfigError");
    expect(e.exitCode).toBe(3);
    expect(e).toBeInstanceOf(Error);
  });

  test("huge message truncates with a named bound; control chars stripped", () => {
    const huge = new WorkflowConfigError("y".repeat(100_000));
    expect(huge.message.length).toBeLessThanOrEqual(WORKFLOW_CONFIG_ERROR_MESSAGE_MAX + 80);
    expect(huge.message).toContain("truncated");
    expect(huge.message).toContain("100000");
    const ctrl = new WorkflowConfigError("a\x1b[2Jb\x00c\x07d\ne\tf");
    expect(ctrl.message).not.toContain("\x1b");
    expect(ctrl.message).not.toContain("\x00");
    expect(ctrl.message).toContain("\n");
  });

  test("non-string / hostile messages never raw-throw or stringify", () => {
    let evilCalls = 0;
    const evil = { toString() { evilCalls++; return "EVIL"; } };
    for (const junk of [null, undefined, 42, Symbol("s"), 10n, evil, []]) {
      const e = new WorkflowConfigError(junk as never);
      expect(e.message).toContain("not a string");
      expect(e.message).not.toContain("EVIL");
    }
    expect(evilCalls).toBe(0);
  });
});
