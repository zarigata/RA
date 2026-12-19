// tests/bench-given-window.test.ts — P11.4 residual: bench probes
// the given window. Pins: config-pinned window stamps given with
// NO client pick; host-probed window stamps given + server-capped
// usable; table/default windows stamp nothing (profile-assumed
// stays honest); probe/pick failures stamp nothing and never
// throw; benchSettingsInputs forwards only on the live lane;
// resolved-config record reads given only from a measured window.

import { describe, expect, test } from "bun:test";
import { benchSettingsInputs, probeBenchGivenWindow } from "../src/bench/run.ts";
import { buildResolvedConfig } from "../src/harness/resolved-config.ts";
import { genericProfile } from "../src/harness/matrix.ts";

const MODEL = "gateway/qwen4-35b-a3b";
const noPick = async () => { throw new Error("pick must not run"); };

describe("bench given-window probe (P11.4 residual)", () => {
  test("config-pinned window: given without picking a client", async () => {
    const config = { context: { model_overrides: { [MODEL]: 131072 } } } as never;
    const got = await probeBenchGivenWindow(MODEL, config, {}, { pickClient: noPick as never });
    expect(got?.source).toBe("config");
    expect(got?.givenContextTokens).toBe(131072);
    // gateway/* with no provider block routes local in modelKind,
    // so the local server cap clamps usable — same as the ledger.
    expect(got?.usableWindowTokens).toBe(32768);
  });

  test("provider-model context override also counts as config-given", async () => {
    const config = { provider: { gateway: { models: { "qwen4-35b-a3b": { context: 65536 } } } } } as never;
    const got = await probeBenchGivenWindow(MODEL, config, {}, { pickClient: noPick as never });
    expect(got).toEqual({ givenContextTokens: 65536, usableWindowTokens: 32768, source: "config" });
  });

  test("host-probed window stamps given + usable (cloud uncapped)", async () => {
    const got = await probeBenchGivenWindow(MODEL, {} as never, {}, {
      pickClient: (async () => ({ client: { kind: "cloud" }, model: "qwen4-35b-a3b" })) as never,
      probeMax: (async () => ({ windowTokens: 262144, source: "probe" })) as never,
    });
    expect(got).toEqual({ givenContextTokens: 262144, usableWindowTokens: 262144, source: "probe" });
  });

  test("host-probed local window: usable is server-capped, given is real", async () => {
    const got = await probeBenchGivenWindow("ollama/qwen3:8b", {} as never, {}, {
      pickClient: (async () => ({ client: { kind: "local" }, model: "qwen3:8b" })) as never,
      probeMax: (async () => ({ windowTokens: 131072, source: "probe" })) as never,
    });
    expect(got).toEqual({ givenContextTokens: 131072, usableWindowTokens: 32768, source: "probe" });
  });

  test("table/default windows stamp nothing — assumed stays assumed", async () => {
    for (const source of ["table", "default"]) {
      const got = await probeBenchGivenWindow(MODEL, {} as never, {}, {
        pickClient: (async () => ({ client: { kind: "cloud" }, model: "m" })) as never,
        probeMax: (async () => ({ windowTokens: 262144, source })) as never,
      });
      expect(got).toBeUndefined();
    }
  });

  test("pick/probe failure and hostile probe values stamp nothing, never throw", async () => {
    expect(await probeBenchGivenWindow(MODEL, {} as never, {}, {
      pickClient: (async () => { throw new Error("endpoint down"); }) as never,
    })).toBeUndefined();
    expect(await probeBenchGivenWindow(MODEL, {} as never, {}, {
      pickClient: (async () => ({ client: { kind: "cloud" }, model: "m" })) as never,
      probeMax: (async () => { throw new Error("probe down"); }) as never,
    })).toBeUndefined();
    for (const windowTokens of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await probeBenchGivenWindow(MODEL, {} as never, {}, {
        pickClient: (async () => ({ client: { kind: "cloud" }, model: "m" })) as never,
        probeMax: (async () => ({ windowTokens, source: "probe" })) as never,
      })).toBeUndefined();
    }
  });

  test("benchSettingsInputs forwards given window live-only; record reads given", () => {
    const givenWindow = { givenContextTokens: 262144, usableWindowTokens: 262144, source: "probe" as const };
    const live = benchSettingsInputs({ model: MODEL }, { config: {} as never, env: {}, givenWindow });
    expect(live.givenContextTokens).toBe(262144);
    expect(live.usableWindowTokens).toBe(262144);
    const recorded = benchSettingsInputs({ model: MODEL, budgetUsd: 1 });
    expect(recorded.givenContextTokens).toBeUndefined();
    expect(recorded.usableWindowTokens).toBeUndefined();
    const c = buildResolvedConfig({
      servedModel: MODEL, profile: genericProfile(), ...live,
    });
    expect(c.settings.contextLimits.windowSource).toBe("given");
    expect(c.settings.contextLimits.givenWindowTokens).toBe(262144);
    expect(c.context.effectiveWindowTokens).not.toBeNull();
  });
});
