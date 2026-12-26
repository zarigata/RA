import { describe, expect, test } from "bun:test";
import {
  ROUTING_MODES, applyRoutingMode, downshiftForBudget, escalationChain,
  isCloudModelId, isOverBudget, resolveRoutingMode,
} from "../src/routing.ts";

// W1-m delegate beyond tui/overlays (loop 0046Z): lanes/lane/
// completions/resume/promptup-project were already entry-bounded;
// anubis routing.ts raw-threw on Symbol models, throwing
// config/env/provider getters and non-string baseURL/RA_ROUTING,
// returned junk small_model values as the model, and coerced a
// string budget cap. Offline only; sane inputs byte-identical
// (snapshot proof in claim file ra-loop-2026-12-26-0046).

const getter = (o: Record<string, unknown>, k: string) =>
  Object.defineProperty(o, k, { get() { throw new Error("boom-secret"); } });
const providers = {
  codder: { options: { baseURL: "https://gw.example/v1" } },
  local: { options: { baseURL: "http://localhost:11434" } },
};

describe("routing entry bounds (W1-m)", () => {
  test("sane routing decisions unchanged", () => {
    expect(isCloudModelId("ollama-cloud/x")).toBe(true);
    expect(isCloudModelId("codder/claude", providers)).toBe(true);
    expect(isCloudModelId("local/x", providers)).toBe(false);
    expect(isCloudModelId("ollama/llama", providers)).toBe(false);
    expect(resolveRoutingMode({ routing: { mode: "balanced" } } as never, {})).toBe("balanced");
    expect(resolveRoutingMode({} as never, { RA_ROUTING: "ECONOMY" })).toBe("economy");
    expect(applyRoutingMode("cfg", "meta", { routing: { mode: "quality-first" }, model: "big", small_model: "small" } as never)).toBe("small");
    expect(isOverBudget(10, { budget: { session_usd: 5 } } as never)).toBe(true);
    expect(downshiftForBudget("codder/x", { budget: { session_usd: 5 }, small_model: "small", provider: providers } as never, 10)).toBe("small");
    expect(escalationChain("ollama/x", { routing: { mode: "balanced" }, model: "codder/big", provider: providers } as never, 0)).toEqual(["codder/big"]);
  });

  test("hostile model/provider shapes degrade, never throw or echo", () => {
    for (const junk of [null, undefined, 42, Symbol("x"), {}, [], ""]) {
      expect(isCloudModelId(junk as never, providers)).toBe(false);
    }
    expect(isCloudModelId("codder/x", getter({}, "codder") as never)).toBe(false);
    expect(isCloudModelId("codder/x", { codder: { options: { baseURL: 42 } } } as never)).toBe(false);
    expect(isCloudModelId("codder/x", { codder: getter({}, "options") } as never)).toBe(false);
    expect(isCloudModelId("__proto__/x", {} as never)).toBe(false);
    expect(isCloudModelId("constructor/x", {} as never)).toBe(false);
    // huge ids/URLs: scan capped, prefix/provider verdicts still sane
    expect(isCloudModelId(`cloud/${"x".repeat(1_000_000)}`)).toBe(true);
    expect(isCloudModelId(`${"p".repeat(100_000)}/x`, providers)).toBe(false);
    expect(isCloudModelId("codder/x", { codder: { options: { baseURL: `https://gw.example/${"x".repeat(1_000_000)}` } } } as never)).toBe(true);
  });

  test("hostile config/env reads as absent, mode list frozen", () => {
    expect(resolveRoutingMode(null as never, null as never)).toBe("local-first");
    expect(resolveRoutingMode(getter({}, "routing") as never, getter({}, "RA_ROUTING") as never)).toBe("local-first");
    expect(resolveRoutingMode({ routing: { mode: "economy" } } as never, { RA_ROUTING: 42 } as never)).toBe("economy");
    expect(resolveRoutingMode({} as never, { RA_ROUTING: "x".repeat(1_000_000) })).toBe("local-first");
    // a string env still wins even when empty (prior behaviour)
    expect(resolveRoutingMode({ routing: { mode: "balanced" } } as never, { RA_ROUTING: "" })).toBe("local-first");
    expect(Object.isFrozen(ROUTING_MODES)).toBe(true);
    expect(() => (ROUTING_MODES as string[]).push("bogus")).toThrow();
  });

  test("junk model pins and budget caps never win or coerce", () => {
    expect(applyRoutingMode("cfg", "meta", { routing: { mode: "quality-first" }, small_model: 42 } as never)).toBe("cfg");
    expect(applyRoutingMode("cfg", "build", { routing: { mode: "economy" }, small_model: "" } as never)).toBe("cfg");
    expect(applyRoutingMode(null as never, null as never, null as never)).toBe("");
    expect(isOverBudget(10, null as never)).toBe(false);
    expect(isOverBudget(10, { budget: { session_usd: "5" } } as never)).toBe(false);
    expect(isOverBudget(10, { budget: { session_usd: Number.NaN } } as never)).toBe(false);
    expect(isOverBudget(Number.NaN, { budget: { session_usd: 5 } } as never)).toBe(false);
    expect(isOverBudget(Number.POSITIVE_INFINITY, { budget: { session_usd: 5 } } as never)).toBe(true);
    expect(downshiftForBudget(null as never, null as never, 10)).toBeNull();
    expect(escalationChain(null as never, getter({}, "routing") as never, 0)).toEqual([]);
    expect(escalationChain("ollama/x", { routing: { mode: "balanced" }, model: 42, provider: providers } as never, 0)).toEqual([]);
  });
});
