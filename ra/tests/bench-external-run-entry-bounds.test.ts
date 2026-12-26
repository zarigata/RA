// W1-m benchmark/external/run.ts entry bounds (loop 0546Z): probe
// pre-fix found raw TypeErrors on null opts/config, throwing-getter
// values echoed, Symbol/100k-char models silently accepted by
// pinModel, a 100k-char/ANSI suite echoed through loadSuite's error,
// and limit 0/NaN/fractional plus budgetUsd NaN/Infinity/negative
// treated as "no cap" (a spend cap that never fires). Now both entry
// points snapshot + validate by name before any delegate runs.
// Sane inputs (incl. CLI shapes) unchanged. Synthetic fixtures only.
import { describe, expect, test } from "bun:test";
import {
  EXTERNAL_BUDGET_USD_MAX,
  EXTERNAL_LIMIT_MAX,
  EXTERNAL_MODEL_MAX,
  EXTERNAL_PATH_MAX,
  EXTERNAL_SUITE_MAX,
  pinModel,
  runExternalBench,
} from "../src/benchmark/external/run.ts";

const saneConfig = () => ({
  model: "orig",
  agent: { ptah: { model: "orig" }, other: { model: "keep" } },
  capability_router: { enabled: true, keep: 1 },
  extra: "kept",
}) as never;

describe("external run entry bounds: pinModel", () => {
  test("junk config refuses by name, never raw-throws or passes through", () => {
    for (const junk of [null, undefined, 42, "x", true, [], Symbol("x")]) {
      expect(() => pinModel(junk as never, "m")).toThrow("pinModel: config must be an object");
    }
    class NotPlain { model = "x"; }
    expect(() => pinModel(new NotPlain() as never, "m")).toThrow("pinModel: config must be an object");
  });

  test("junk model refuses by name (Symbol/huge/control/empty)", () => {
    for (const junk of [null, undefined, 42, "", Symbol("x"), "x".repeat(EXTERNAL_MODEL_MAX + 1), "a\x1b[31m", "a\nb"]) {
      expect(() => pinModel(saneConfig(), junk as never)).toThrow("pinModel: model must be");
    }
  });

  test("junk agent/router refuse; throwing getters never echo", () => {
    expect(() => pinModel({ agent: "x" } as never, "m")).toThrow("pinModel: config.agent must be an object");
    expect(() => pinModel({ capability_router: [1] } as never, "m")).toThrow("pinModel: config.capability_router must be an object");
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "agent", { enumerable: true, get() { throw new Error("EVIL-GETTER"); } });
    let message = "";
    try { pinModel(evil as never, "m"); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("could not be read");
    expect(message).not.toContain("EVIL-GETTER");
  });

  test("sane config pins every surface, preserves the rest, original untouched", () => {
    const cfg = saneConfig() as unknown as Record<string, any>;
    const pinned = pinModel(cfg as never, "vendor/model-x") as unknown as Record<string, any>;
    expect(pinned.model).toBe("vendor/model-x");
    expect(pinned.small_model).toBe("vendor/model-x");
    expect(pinned.agent.ptah.model).toBe("vendor/model-x");
    expect(pinned.agent.other.model).toBe("keep");
    expect(pinned.capability_router).toEqual({ enabled: false, keep: 1 });
    expect(pinned.tier_models).toEqual({ meta: "vendor/model-x", light: "vendor/model-x", heavy: "vendor/model-x", code: "vendor/model-x" });
    expect(pinned.extra).toBe("kept");
    expect(cfg.model).toBe("orig");
    expect(cfg.capability_router.enabled).toBe(true);
  });
});

describe("external run entry bounds: runExternalBench", () => {
  test("junk opts refuse by name before any delegate", async () => {
    for (const junk of [null, undefined, 42, "x", []]) {
      await expect(runExternalBench(junk as never)).rejects.toThrow("runExternalBench: opts must be an object");
    }
  });

  test("junk suite/model refuse without echoing the value", async () => {
    await expect(runExternalBench({ suite: "x".repeat(EXTERNAL_SUITE_MAX + 1), model: "m" } as never))
      .rejects.toThrow("runExternalBench: suite must be");
    await expect(runExternalBench({ suite: "a\x1b[31mEVIL", model: "m" } as never))
      .rejects.toThrow("runExternalBench: suite must be");
    await expect(runExternalBench({ suite: "humanevalplus", model: Symbol("x") } as never))
      .rejects.toThrow("runExternalBench: model must be");
    await expect(runExternalBench({ suite: "humanevalplus", model: "" } as never))
      .rejects.toThrow("runExternalBench: model must be");
  });

  test("limit must be a positive integer within cap (0/NaN/fraction/huge refuse)", async () => {
    for (const limit of [0, -1, NaN, Infinity, 1.5, EXTERNAL_LIMIT_MAX + 1, "3"]) {
      await expect(runExternalBench({ suite: "humanevalplus", model: "m", limit } as never))
        .rejects.toThrow("runExternalBench: limit must be a positive integer");
    }
  });

  test("budgetUsd must be finite non-negative (NaN/Infinity/negative refuse)", async () => {
    for (const budgetUsd of [NaN, Infinity, -Infinity, -1, EXTERNAL_BUDGET_USD_MAX + 1, "5"]) {
      await expect(runExternalBench({ suite: "humanevalplus", model: "m", budgetUsd } as never))
        .rejects.toThrow("runExternalBench: budgetUsd must be a finite non-negative");
    }
  });

  test("junk paths/keepScratch refuse; throwing getter never echoes", async () => {
    await expect(runExternalBench({ suite: "humanevalplus", model: "m", cacheDir: 42 } as never))
      .rejects.toThrow("runExternalBench: cacheDir must be");
    await expect(runExternalBench({ suite: "humanevalplus", model: "m", localDir: "x".repeat(EXTERNAL_PATH_MAX + 1) } as never))
      .rejects.toThrow("runExternalBench: localDir must be");
    await expect(runExternalBench({ suite: "humanevalplus", model: "m", outDir: "a\0b" } as never))
      .rejects.toThrow("runExternalBench: outDir must be");
    await expect(runExternalBench({ suite: "humanevalplus", model: "m", keepScratch: "yes" } as never))
      .rejects.toThrow("runExternalBench: keepScratch must be a boolean");
    const evil: Record<string, unknown> = { model: "m" };
    Object.defineProperty(evil, "suite", { enumerable: true, get() { throw new Error("EVIL-GETTER"); } });
    let message = "";
    try { await runExternalBench(evil as never); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("could not be read");
    expect(message).not.toContain("EVIL-GETTER");
  });

  test("sane opts pass entry validation and reach the suite loader", async () => {
    // Unknown suite + localDir: loader refuses offline, proving the
    // bounded opts (limit/budget/paths) were accepted as-is.
    await expect(runExternalBench({
      suite: "nope", model: "vendor/model-x", limit: 3, budgetUsd: 0,
      cacheDir: "/tmp/ra-ext-cache", localDir: "/tmp", outDir: "/tmp/ra-ext-out", keepScratch: false,
    })).rejects.toThrow("unknown suite 'nope'");
  });
});
