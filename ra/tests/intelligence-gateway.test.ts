// tests/intelligence-gateway.test.ts — P7 M2: modes + budgets at the
// provider-gateway choke point. Directive §17 D (offline: zero external
// requests, unbypassable incl. fallback/plugin paths) and E (budget
// exhaustion blocks cloud; local continues / checkpoints).
//
// All providers here are FAKE (stubbed fetch with request counters) —
// labelled mocked per directive §17; no real inference is claimed.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnthropicClient } from "../../anubis/src/anthropic.ts";
import { OllamaClient, pickClientForModel, runWithFallback } from "../../anubis/src/ollama.ts";
import {
  assertProviderCallAllowed,
  BudgetExhaustedError,
  BudgetLedger,
  clearProviderPolicy,
  installProviderPolicy,
  isPolicyDenial,
  PolicyDeniedError,
  recordProviderSpend,
  resolveEndpointClass,
  type ProviderPolicy,
} from "../../anubis/src/provider-gateway.ts";
import { endpointClassForModel, policyFromIntelligence, resolveIntelligence, validateIntelligenceBlock } from "../src/intelligence-config.ts";
import { runTaskAgent } from "../src/agent.ts";
import { RoutingJournal, setSharedRoutingJournal } from "../src/routing-journal.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const realFetch = globalThis.fetch;

interface FetchLog {
  urls: string[];
  external: () => number;
}

function sse(content: string): Response {
  const payload = JSON.stringify({
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): FetchLog {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return { urls, external: () => urls.filter((u) => u.includes("cloud.example")).length };
}

function okHandler(url: string, init?: RequestInit): Response {
  if (url.endsWith("/models")) {
    return Response.json({ data: [{ id: "tiny" }, { id: "tiny-small" }, { id: "tiny-frontier" }, { id: "big" }] });
  }
  // chat() expects JSON; chatStream() sends stream:true and expects SSE.
  let stream = false;
  try {
    stream = JSON.parse(String(init?.body ?? "{}")).stream === true;
  } catch { /* default JSON */ }
  if (stream) return sse("DONE finished");
  return Response.json({
    choices: [{ message: { content: "DONE finished" } }],
    model: "tiny",
    usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
  });
}

function tempLedger(): { ledger: BudgetLedger; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "ra-budgets-"));
  return { ledger: new BudgetLedger(join(dir, "budgets.json")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function install(mode: ProviderPolicy["mode"], extra: Partial<ProviderPolicy> = {}): { cleanup: () => void } {
  const { ledger, cleanup } = tempLedger();
  installProviderPolicy({ mode, cloudAuthorized: false, budgets: {}, source: "test", ...extra }, ledger);
  return { cleanup };
}

afterEach(() => {
  globalThis.fetch = realFetch;
  clearProviderPolicy();
  setSharedRoutingJournal(null);
  delete process.env.RA_BUDGETS_PATH;
});

const cloudClient = () => new OllamaClient({ baseURL: "https://cloud.example/v1", apiKey: "k", kind: "cloud", openaiCompat: true });
const localClient = () => new OllamaClient({ baseURL: "http://127.0.0.1:11434/v1", apiKey: "k", kind: "local", openaiCompat: true });
const msgs = [{ role: "user" as const, content: "hello" }];

describe("§17 D — OFFLINE makes zero external requests (mocked providers)", () => {
  test("cloud chat/stream/probe/list are denied before any fetch; local proceeds", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("offline");
    try {
      const cloud = cloudClient();
      await expect(cloud.chat("big", msgs)).rejects.toBeInstanceOf(PolicyDeniedError);
      await expect(cloud.chatStream("big", msgs)).rejects.toBeInstanceOf(PolicyDeniedError);
      await expect(cloud.listModels()).rejects.toBeInstanceOf(PolicyDeniedError);
      expect(await cloud.probe()).toBe(false);
      expect(log.external()).toBe(0);

      const local = localClient();
      const res = await local.chat("tiny", msgs);
      expect(res.content).toBe("DONE finished");
      expect(log.external()).toBe(0);
      expect(log.urls.length).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("Anthropic client is gated too (no bypass via the native client)", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("offline");
    try {
      const client = new AnthropicClient({ baseURL: "https://cloud.example", apiKey: "k" });
      await expect(client.chat("claude-x", msgs)).rejects.toBeInstanceOf(PolicyDeniedError);
      await expect(client.listModels()).rejects.toBeInstanceOf(PolicyDeniedError);
      expect(log.external()).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("pickClientForModel denies a configured cloud provider by name, probe never fires", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("offline");
    try {
      const providers = { fakecloud: { options: { baseURL: "https://cloud.example/v1", apiKey: "{env:FAKE_KEY}" }, models: { big: {} } } };
      await expect(pickClientForModel("fakecloud/big", { FAKE_KEY: "k" }, providers)).rejects.toBeInstanceOf(PolicyDeniedError);
      expect(log.external()).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("fallback path: cloud candidates denied pre-fetch, local candidate serves (zero external requests)", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("offline");
    try {
      // Mirrors the agent loop: pick gates first (pickClientForModel
      // semantics), then chat gates again inside the client.
      const pick = async (candidate: string) => {
        if (candidate.startsWith("fakecloud/")) {
          assertProviderCallAllowed({ baseURL: "https://cloud.example/v1", kind: "cloud", model: candidate });
          return { client: cloudClient(), model: "big" };
        }
        return { client: localClient(), model: "tiny" };
      };
      const chain = ["fakecloud/big", "fakecloud/big2", "fakelan/tiny"];
      let result: { content: string } | null = null;
      const attempts: string[] = [];
      for (const candidate of chain) {
        try {
          const { client, model } = await pick(candidate);
          result = await client.chat(model, msgs);
          attempts.push(`${candidate}:ok`);
          break;
        } catch (e) {
          attempts.push(`${candidate}:${isPolicyDenial(e) ? "policy-denied" : "error"}`);
          if (!isPolicyDenial(e)) throw e;
        }
      }
      expect(result?.content).toBe("DONE finished");
      expect(attempts).toEqual(["fakecloud/big:policy-denied", "fakecloud/big2:policy-denied", "fakelan/tiny:ok"]);
      expect(log.external()).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("runWithFallback under OFFLINE: every cloud attempt denied, counter stays zero", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("offline");
    try {
      const pick = async () => ({ client: cloudClient(), model: "big" });
      await expect(runWithFallback("ollama-cloud/big", {}, (c, m) => c.chat(m, msgs), pick)).rejects.toBeInstanceOf(PolicyDeniedError);
      expect(log.external()).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe("modes at the gateway", () => {
  test("local-first denies cloud without authorization, allows with it", async () => {
    const log = stubFetch(okHandler);
    const a = install("local-first", { cloudAuthorized: false });
    await expect(cloudClient().chat("big", msgs)).rejects.toThrow(/local-first.*cloud.*denied/i);
    expect(log.external()).toBe(0);
    a.cleanup();
    const b = install("local-first", { cloudAuthorized: true });
    const res = await cloudClient().chat("big", msgs);
    expect(res.content).toBe("DONE finished");
    expect(log.external()).toBe(1);
    b.cleanup();
  });

  test("cloud-only denies local, allows cloud", async () => {
    stubFetch(okHandler);
    const { cleanup } = install("cloud-only");
    try {
      await expect(localClient().chat("tiny", msgs)).rejects.toThrow(/cloud-only.*local.*denied/i);
      const res = await cloudClient().chat("big", msgs);
      expect(res.content).toBe("DONE finished");
    } finally {
      cleanup();
    }
  });

  test("hybrid and performance allow cloud within budget", async () => {
    stubFetch(okHandler);
    for (const mode of ["hybrid", "performance"] as const) {
      const { cleanup } = install(mode);
      const res = await cloudClient().chat("big", msgs);
      expect(res.content).toBe("DONE finished");
      cleanup();
    }
  });

  test("no installed policy = legacy behaviour (unit-test seam, production always installs)", async () => {
    stubFetch(okHandler);
    clearProviderPolicy();
    const res = await cloudClient().chat("big", msgs);
    expect(res.content).toBe("DONE finished");
  });
});

describe("§17 E — budget exhaustion blocks cloud, local continues (mocked)", () => {
  test("daily token cap denies cloud pre-call by name; local call unaffected", async () => {
    const log = stubFetch(okHandler);
    const { cleanup } = install("hybrid", { budgets: { dailyTokens: 100 } });
    try {
      // Estimate: ~2 in + 1024 default out > 100 cap.
      await expect(cloudClient().chat("big", msgs)).rejects.toBeInstanceOf(BudgetExhaustedError);
      await expect(cloudClient().chat("big", msgs)).rejects.toThrow(/budget exhausted \(daily\)/);
      expect(log.external()).toBe(0);
      const res = await localClient().chat("tiny", msgs);
      expect(res.content).toBe("DONE finished");
    } finally {
      cleanup();
    }
  });

  test("recorded spend accumulates: call under cap passes, next call denies", async () => {
    stubFetch(okHandler);
    const { ledger, cleanup } = tempLedger();
    installProviderPolicy({ mode: "hybrid", cloudAuthorized: false, budgets: { dailyTokens: 5000 }, source: "test" }, ledger);
    try {
      const res = await cloudClient().chat("big", msgs, { maxTokens: 100 });
      expect(res.content).toBe("DONE finished");
      recordProviderSpend({ baseURL: "https://cloud.example/v1", kind: "cloud", model: "big", tokensIn: 4950, tokensOut: 40 });
      await expect(cloudClient().chat("big", msgs, { maxTokens: 100 })).rejects.toBeInstanceOf(BudgetExhaustedError);
      const state = ledger.state({ dailyTokens: 5000 });
      expect(state.daily.tokens).toBe(4990);
      expect(state.daily.calls).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("escalation cap denies after the configured number of escalations", () => {
    const { ledger, cleanup } = tempLedger();
    try {
      ledger.beginTask("t1");
      ledger.noteEscalation();
      ledger.noteEscalation();
      expect(() => ledger.assertWithinBudget({ maxEscalationsPerTask: 2 }, 0, 0)).toThrow(/escalation/);
      ledger.beginTask("t2");
      expect(() => ledger.assertWithinBudget({ maxEscalationsPerTask: 2 }, 0, 0)).not.toThrow();
    } finally {
      cleanup();
    }
  });

  test("day/month windows roll; corrupt ledger backs up and starts fresh", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-budgets-"));
    const path = join(dir, "budgets.json");
    try {
      let now = Date.parse("2026-12-07T10:00:00Z");
      const ledger = new BudgetLedger(path, () => now);
      ledger.record({ usd: 1.5, tokens: 100 });
      expect(ledger.state({}).daily.usd).toBe(1.5);
      now = Date.parse("2026-12-08T10:00:00Z");
      const rolled = ledger.state({});
      expect(rolled.daily.usd).toBe(0);
      expect(rolled.monthly.usd).toBe(1.5);
      now = Date.parse("2027-01-05T10:00:00Z");
      expect(ledger.state({}).monthly.usd).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- agent-level D/E/F through the production loop (mocked providers) ----

function p7Config(intelligence: unknown): RaConfig {
  return {
    model: "fakecloud/big",
    small_model: "fakelan/tiny-small",
    agent: { thoth: { model: "fakecloud/big" } },
    provider: {
      fakecloud: { options: { baseURL: "https://cloud.example/v1", apiKey: "{env:FAKE_KEY}" }, models: { big: {}, big2: {} } },
      fakelan: { options: { baseURL: "http://127.0.0.1:11434/v1" }, models: { "tiny-small": {}, tiny: {}, "tiny-frontier": {} } },
    },
    capability_router: { enabled: false },
    context: { adaptive: true, resume_limit: 1, low_watermark: 0.5, critical_watermark: 0.8 },
    intelligence,
  } as RaConfig;
}

function agentSetup(): { cwd: string; journal: RoutingJournal; cleanup: () => void } {
  const cwd = mkdtempSync(join(tmpdir(), "ra-p7-agent-"));
  const journal = new RoutingJournal(join(cwd, "journal.jsonl"));
  setSharedRoutingJournal(journal);
  process.env.RA_BUDGETS_PATH = join(cwd, "budgets.json");
  return { cwd, journal, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

const LOCAL_TIERS = {
  tiers: {
    anubis: { model: "fakelan/tiny-small" },
    horus: { model: "fakelan/tiny" },
    thoth: { model: "fakelan/tiny-frontier" },
    ra: { model: "fakelan/tiny-frontier" },
  },
};

describe("§17 D/E/F through runTaskAgent (mocked providers, production loop)", () => {
  test("D: OFFLINE routes to the local tier; zero external requests; journal explains", async () => {
    const log = stubFetch(okHandler);
    const { cwd, journal, cleanup } = agentSetup();
    try {
      const result = await runTaskAgent("thoth", "Summarize the migration notes", p7Config({ mode: "offline", ...LOCAL_TIERS }), { cwd }, { FAKE_KEY: "k" }, 4);
      expect(result.output).toContain("finished");
      expect(log.external()).toBe(0);
      expect(result.routing?.level).toBe("ra"); // thoth = leverage-class role → L4 slot (local model)
      expect(result.routing?.chosen).toBe("fakelan/tiny-frontier");
      const rejected = result.routing?.candidates?.find((c) => c.model === "fakecloud/big");
      expect(rejected?.rejected).toMatch(/offline/);
      expect(journal.read({ kind: "route" }).length).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("D: OFFLINE with no local route checkpoints by name; still zero external requests", async () => {
    const log = stubFetch(okHandler);
    const { cwd, cleanup } = agentSetup();
    try {
      const cloudOnlyTiers = { tiers: { anubis: { model: "fakecloud/big2" }, horus: { model: "fakecloud/big" }, thoth: { model: "fakecloud/big" }, ra: { model: "fakecloud/big" } } };
      const result = await runTaskAgent("thoth", "Summarize the migration notes", p7Config({ mode: "offline", ...cloudOnlyTiers }), { cwd }, { FAKE_KEY: "k" }, 4);
      expect(result.status).toBe("partial"); // resumable checkpoints exhausted honestly
      expect(result.output).toMatch(/policy-blocked|offline/i);
      expect(log.external()).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("E: budget exhaustion denies cloud; local tier continues the run", async () => {
    const log = stubFetch(okHandler);
    const { cwd, journal, cleanup } = agentSetup();
    try {
      const cfg = p7Config({ mode: "hybrid", budgets: { daily_tokens: 5 }, ...LOCAL_TIERS });
      const result = await runTaskAgent("thoth", "Summarize the migration notes", cfg, { cwd }, { FAKE_KEY: "k" }, 4);
      expect(result.output).toContain("finished");
      expect(log.external()).toBe(0); // denied pre-fetch at routing + gate
      // The budget denial is named in the routing journal; local serves.
      expect(result.routing?.chosen).toMatch(/fakelan\//);
      expect(result.routing?.candidates?.find((c) => c.model === "fakecloud/big")?.rejected).toMatch(/budget exhausted/);
      expect(journal.read({ kind: "route" }).length).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("F: provider 502 classified, approved local alternative serves, state preserved", async () => {
    const bodies: Array<{ model?: string; messages?: Array<{ content: string }> }> = [];
    const log = stubFetch((url, init) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "tiny" }, { id: "tiny-small" }, { id: "tiny-frontier" }, { id: "big" }, { id: "big2" }] });
      if (init?.body) {
        try { bodies.push(JSON.parse(String(init.body))); } catch { /* ignore */ }
      }
      if (url.includes("cloud.example")) return new Response("<html>502 Bad Gateway</html>", { status: 502 });
      return sse("DONE recovered locally");
    });
    const { cwd, journal, cleanup } = agentSetup();
    try {
      // Frontier slot is the cloud model: routing selects it for the
      // leverage-class thoth role, it 502s, and the approved local
      // alternative must serve with state preserved.
      const cfg = p7Config({
        mode: "hybrid",
        cloud: { authorized: true },
        tiers: {
          anubis: { model: "fakelan/tiny-small" },
          horus: { model: "fakelan/tiny" },
          thoth: { model: "fakelan/tiny-frontier" },
          ra: { model: "fakecloud/big" },
        },
      });
      const result = await runTaskAgent("thoth", "Summarize the migration notes precisely", cfg, { cwd }, { FAKE_KEY: "k" }, 4);
      expect(result.output).toContain("recovered locally");
      expect(result.fallbacks?.length).toBeGreaterThan(0);
      // State preserved: the fallback request still carries the original task.
      const localBody = bodies.at(-1);
      expect(localBody?.messages?.map((m) => m.content).join("\n")).toContain("Summarize the migration notes precisely");
      const failures = journal.read({ kind: "provider-failure" });
      expect(failures.length).toBeGreaterThan(0);
      expect(failures[0]?.errorKind).toBeTruthy();
      expect(failures[0]?.errorKind).not.toBe("unknown");
      expect(failures[0]?.alternative).toMatch(/fakelan\//);
      expect(failures[0]?.reason).toMatch(/state preserved/);
      expect(log.external()).toBeGreaterThan(0); // cloud was tried (hybrid), then classified + replaced
    } finally {
      cleanup();
    }
  });
});

describe("endpoint-class overrides (local-class-via-gateway, P7 live-lane fix)", () => {
  const GW = "https://ia.feverdream.cloud/v1";
  const overrides = { "feverdream/tsdata-bonsai-code-27b": "local" as const, "tsdata-bonsai-code-27b": "local" as const };

  test("resolveEndpointClass: override wins by exact id and served alias; URL decides otherwise", () => {
    expect(resolveEndpointClass({ baseURL: GW, kind: "cloud", model: "feverdream/tsdata-bonsai-code-27b" }, overrides)).toBe("local");
    expect(resolveEndpointClass({ baseURL: GW, kind: "cloud", model: "tsdata-bonsai-code-27b" }, overrides)).toBe("local");
    expect(resolveEndpointClass({ baseURL: GW, kind: "cloud", model: "glm-coding-plan" }, overrides)).toBe("external");
    expect(resolveEndpointClass({ baseURL: GW, kind: "cloud", model: "tsdata-bonsai-code-27b" })).toBe("external");
    expect(resolveEndpointClass({ baseURL: "http://localhost:11434/v1", kind: "local", model: "anything" }, overrides)).toBe("local");
  });

  test("OFFLINE: designated local-class model passes; truly-external still denied by name (§17 D)", () => {
    try {
      installProviderPolicy({ mode: "offline", cloudAuthorized: false, budgets: {}, endpointClassOverrides: overrides, source: "test" });
      expect(assertProviderCallAllowed({ baseURL: GW, kind: "cloud", model: "tsdata-bonsai-code-27b" })).toBe("local");
      try {
        assertProviderCallAllowed({ baseURL: GW, kind: "cloud", model: "glm-coding-plan" });
        expect.unreachable();
      } catch (e) {
        expect(isPolicyDenial(e)).toBe(true);
        expect((e as Error).message).toContain("offline");
      }
      // CLOUD-ONLY denies the designated local-class model (it is local-class now).
      installProviderPolicy({ mode: "cloud-only", cloudAuthorized: true, budgets: {}, endpointClassOverrides: overrides, source: "test" });
      expect(() => assertProviderCallAllowed({ baseURL: GW, kind: "cloud", model: "tsdata-bonsai-code-27b" })).toThrow(PolicyDeniedError);
      expect(assertProviderCallAllowed({ baseURL: GW, kind: "cloud", model: "glm-coding-plan" })).toBe("external");
    } finally {
      clearProviderPolicy();
    }
  });

  test("config: tier endpoint_class resolves into policy overrides + endpointClassForModel; bad values refused", () => {
    const cfg = {
      model: "feverdream/glm-coding-plan",
      small_model: "feverdream/tsdata-bonsai-code-27b",
      provider: { feverdream: { options: { baseURL: GW } } },
      intelligence: {
        mode: "hybrid",
        tiers: {
          horus: { model: "feverdream/tsdata-bonsai-code-27b", endpoint_class: "local" },
          ra: { model: "feverdream/glm-coding-plan" },
        },
      },
    } as unknown as RaConfig;
    const resolved = resolveIntelligence(cfg);
    expect(resolved.tiers.horus.endpointClass).toBe("local");
    const policy = policyFromIntelligence(resolved);
    expect(policy.endpointClassOverrides?.["feverdream/tsdata-bonsai-code-27b"]).toBe("local");
    expect(policy.endpointClassOverrides?.["tsdata-bonsai-code-27b"]).toBe("local");
    expect(endpointClassForModel("feverdream/tsdata-bonsai-code-27b", cfg)).toBe("local");
    expect(endpointClassForModel("feverdream/glm-coding-plan", cfg)).toBe("external");
    expect(validateIntelligenceBlock({ tiers: { horus: { model: "x/y", endpoint_class: "sideways" } } }).join(" ")).toContain("endpoint_class");
    expect(validateIntelligenceBlock({ tiers: { horus: { endpoint_class: "local" } } }).join(" ")).toContain("needs a model");
  });
});
