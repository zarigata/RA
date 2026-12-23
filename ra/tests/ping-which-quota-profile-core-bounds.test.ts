import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatPings, notableRegex, pingAll, pingAnthropic, pingUrl, profileNotableRegex,
} from "../../anubis/src/ping.ts";
import { formatRaWhich } from "../../anubis/src/which.ts";
import {
  clearExhausted, formatQuota, isExhausted, markExhausted, quotaHealth,
} from "../../anubis/src/quota.ts";
import {
  DEFAULT_PROFILE, JOBS, MODEL_PROFILES, formatProfile, profileFor, rankForJob, scoreModel,
} from "../../anubis/src/profiles.ts";
import { safeErrText, safeKeys } from "../../anubis/src/truncate.ts";

// W1-m residual (2026-12-23): ping/which/quota/profile delegate CORE
// null/hostile shapes. Throwing getters crashed profileNotableRegex,
// pingAll and formatPings raw, rankForJob entry getters threw, the
// profile table was poisonable to Infinity scores, and a "__proto__"
// quota key was silently swallowed (all proven live pre-fix).
// Unreadable = absent, tables frozen, normal output identical.
const boom = <T extends object>(o: T, key: string): T =>
  Object.defineProperty(o, key, { enumerable: true, get() { throw new Error("getter boom"); } });

function withQuotaStore(fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "ra-quota-core-"));
  const prev = process.env.RA_QUOTA_PATH;
  process.env.RA_QUOTA_PATH = join(dir, "quota.json");
  try { fn(process.env.RA_QUOTA_PATH); } finally {
    if (prev === undefined) delete process.env.RA_QUOTA_PATH; else process.env.RA_QUOTA_PATH = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("ping/which/quota/profile core bounds (W1-m residual)", () => {
  test("safeKeys/safeErrText: hostile shapes degrade, normal identical", () => {
    expect(safeKeys({ a: 1, b: 2 })).toEqual(["a", "b"]);
    expect(safeKeys(null)).toEqual([]);
    expect(safeKeys([1])).toEqual([]);
    expect(safeKeys(new Proxy({}, { ownKeys() { throw new Error("x"); } }))).toEqual([]);
    // Value getters never fire for keys.
    expect(safeKeys(boom({}, "a"))).toEqual(["a"]);
    expect(safeErrText(new Error("real cause"))).toBe("real cause");
    expect(safeErrText("plain")).toBe("plain");
    expect(safeErrText(boom({}, "message"))).toBe("unknown error");
    expect(safeErrText({ toString() { throw new Error("x"); } })).toBe("unknown error");
    expect(safeErrText(null)).toBe("null");
  });

  test("profileNotableRegex/notableRegex: getters degrade, normal identical", () => {
    expect(profileNotableRegex(boom({}, "provider") as never).test("gemma3")).toBe(true);
    expect(profileNotableRegex({ provider: { "ollama-lan": boom({}, "models") } } as never).test("gemma3")).toBe(true);
    const proxy = new Proxy({}, { ownKeys() { throw new Error("x"); } });
    expect(profileNotableRegex({ provider: { "ollama-lan": { models: proxy } } } as never).test("gemma3")).toBe(true);
    const normal = profileNotableRegex({
      small_model: "ollama-lan/qwen3.8:latest", model: "ollama-cloud/glm-5.2",
      provider: { "ollama-lan": { models: { "coder390:latest": {} } } },
    });
    expect(normal.test("qwen3.8:latest")).toBe(true);
    expect(normal.test("glm-5.2")).toBe(true);
    expect(normal.test("coder390:latest")).toBe(true);
    expect(normal.test("llama3")).toBe(false);
    // 100k empty ids inspected-capped, still returns the gemma fallback.
    expect(notableRegex(...Array(100_000).fill("")).test("gemma")).toBe(true);
  });

  test("pingUrl: hostile notable/throw degrades, healthy ping identical", async () => {
    const okFetch = async () => new Response(JSON.stringify({ models: [{ name: "gemma3" }, { name: "llama3" }] }));
    const healthy = await pingUrl("lan", "http://host:11434", 1000, notableRegex(), okFetch as never);
    expect(healthy.ok).toBe(true);
    expect(healthy.models).toBe(2);
    expect(healthy.notable).toEqual(["gemma3"]);
    const hostile = await pingUrl("lan", "http://host:11434", 1000,
      { test() { throw new Error("regex boom"); } } as never, okFetch as never);
    expect(hostile.ok).toBe(true);
    expect(hostile.notable).toEqual([]);
    const thrown = await pingUrl("lan", "http://host:11434", 1000, undefined,
      (async () => { throw { toString() { throw new Error("x"); } }; }) as never);
    expect(thrown.ok).toBe(false);
    expect(thrown.error).toBe("unknown error");
  });

  test("pingAll/pingAnthropic/formatRaWhich: env/config getters degrade", async () => {
    const pings = await pingAll(boom({}, "OLLAMA_LAN_URL") as never, boom({}, "provider") as never);
    expect(pings.length).toBe(1);
    expect(pings[0]!.name).toBe("local");
    const anthropic = await pingAnthropic(boom({}, "ANTHROPIC_API_KEY") as never, boom({}, "claude") as never);
    expect(anthropic).toEqual({ name: "claude", url: "api.anthropic.com", ok: false, ms: 0, error: "no usable key" });
    const which = await formatRaWhich(boom({}, "OLLAMA_LAN_URL") as never, boom({}, "provider") as never);
    expect(which).toContain("which");
    expect(which).toContain("unreachable");
  });

  test("formatPings: field getters read absent, normal identical", () => {
    const hostile = formatPings([boom({ name: "lan", url: "u", ok: true, ms: 1, models: 2 }, "notable")] as never);
    expect(hostile).toContain("✓ lan u  1ms  (2 models)");
    expect(formatPings([boom({}, "ok")] as never)).toContain("down");
    const normal = formatPings([
      { name: "254", url: "http://192.168.1.254:11434", ok: true, ms: 12, models: 3, notable: ["gemma3"] },
      { name: "cloud", url: "https://ollama.com/v1", ok: true, ms: 90, models: 9 },
    ], "ollama/gemma3");
    expect(normal).toContain("✓ 254 http://192.168.1.254:11434  12ms  (3 models)  [gemma3]");
    expect(normal).toContain("RA prefer small@down → big@cloud");
  });

  test("quota: __proto__/constructor keys are real entries, normal identical", () => {
    withQuotaStore(() => {
      markExhausted("__proto__", "rate limited");
      expect(isExhausted("__proto__")).toBe(true);
      expect(quotaHealth().map((h) => h.provider)).toContain("__proto__");
      clearExhausted("__proto__");
      expect(isExhausted("__proto__")).toBe(false);
      markExhausted("ollama/qwen3", "rate limited", Date.now() + 30 * 60_000);
      expect(isExhausted("ollama")).toBe(true);
      expect(formatQuota()).toContain("ollama exhausted — 30m left (1× rate limited)");
    });
    // Oversize entry count saturates on load.
    withQuotaStore((path) => {
      const store: Record<string, object> = {};
      for (let i = 0; i < 10_000; i++) store[`p${i}`] = { until: Date.now() + 60_000, reason: "r", hits: 1 };
      writeFileSync(path, JSON.stringify(store));
      expect(quotaHealth().length).toBeLessThanOrEqual(4096);
    });
  });

  test("profiles: table frozen against poisoning, scores finite", () => {
    expect(Object.isFrozen(MODEL_PROFILES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_PROFILE)).toBe(true);
    expect(Object.isFrozen(JOBS)).toBe(true);
    for (const p of MODEL_PROFILES) {
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.isFrozen(p.scores)).toBe(true);
      expect(Object.isFrozen(p.match)).toBe(true);
    }
    expect(() => (MODEL_PROFILES as never[]).push({} as never)).toThrow();
    expect(scoreModel("qwen3.8", "code")).toBe(7);
    expect(Number.isFinite(scoreModel("anything", "code"))).toBe(true);
  });

  test("rankForJob/profileFor/formatProfile: getters degrade, normal identical", () => {
    expect(rankForJob([boom({}, "model")] as never, "code")).toEqual([]);
    const localBoom = rankForJob([boom({ model: "qwen3" }, "local")] as never, "code");
    expect(localBoom).toEqual([{ model: "qwen3", score: 7, note: "solid open generalist", local: false }]);
    const ranked = rankForJob(["ollama-cloud/glm-5.2", { model: "qwen3", local: true }], "code");
    expect(ranked[0]!.model).toBe("qwen3"); // 7 + local bonus 2 beats 8.5
    expect(ranked[0]!.score).toBe(9);
    // Huge id scan-capped: family past the cap does not match.
    expect(profileFor(`${"x".repeat(100_000)}qwen3`)).toBe(DEFAULT_PROFILE);
    expect(profileFor("ollama/qwen3.8:latest").note).toBe("solid open generalist");
    expect(formatProfile("qwen3")).toContain("qwen3 — ");
    expect(formatProfile(null as never)).toContain("unprofiled");
  });
});
