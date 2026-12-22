import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatPings, pingAnthropic, pingCloud, pingUrl } from "../../anubis/src/ping.ts";
import { formatRaWhich } from "../../anubis/src/which.ts";
import {
  clearExhausted, exhaustedUntil, formatQuota, isExhausted, isQuotaError,
  markExhausted, quotaHealth, quotaKey,
} from "../../anubis/src/quota.ts";
import { formatProfile, jobForRole, profileFor, rankForJob, scoreModel } from "../../anubis/src/profiles.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function withQuotaStore(fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "ra-quota-bounds-"));
  const prev = process.env.RA_QUOTA_PATH;
  process.env.RA_QUOTA_PATH = join(dir, "quota.json");
  try { fn(process.env.RA_QUOTA_PATH); } finally {
    if (prev === undefined) delete process.env.RA_QUOTA_PATH; else process.env.RA_QUOTA_PATH = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("cli ping/which/quota/profile delegate bounds (W1-m residual)", () => {
  test("quota delegates: hostile shapes normalized, normal identical", () => {
    expect(quotaKey("ollama/qwen3")).toBe("ollama");
    expect(quotaKey("claude")).toBe("claude");
    expect(quotaKey(null as never)).toBe("");
    expect(quotaKey(123 as never)).toBe("");
    expect(quotaKey(H).length).toBeLessThanOrEqual(512);
    expect(isQuotaError(new Error("HTTP 429 rate limit"))).toBe(true);
    expect(isQuotaError(new Error("bad request"))).toBe(false);
    expect(isQuotaError(Object.create(null))).toBe(false);
    expect(isQuotaError(null)).toBe(false);
    withQuotaStore((path) => {
      const until = Date.now() + 30 * 60_000;
      markExhausted("ollama/qwen3", "rate limited", until);
      expect(exhaustedUntil("ollama")).toBe(until);
      expect(isExhausted("ollama/other")).toBe(true);
      expect(formatQuota()).toMatch(/^quota:\n {2}ollama exhausted — 30m left \(1× rate limited\)$/);
      clearExhausted("ollama");
      expect(isExhausted("ollama")).toBe(false);
      expect(formatQuota()).toBe("quota: all providers healthy");
      // hostile writes/reads never throw, never store dishonest until
      markExhausted(null as never, null as never, "9999999999999" as never);
      markExhausted("prov", 42 as never, NaN);
      const u = exhaustedUntil("prov");
      expect(typeof u).toBe("number");
      expect(Number.isFinite(u)).toBe(true);
      // null provider normalizes to the "" key consistently, then clears
      expect(typeof exhaustedUntil(null as never)).toBe("number");
      clearExhausted(null as never);
      expect(exhaustedUntil(null as never)).toBeNull();
      // hostile store file: string/huge until, 100k provider+reason, junk hits
      writeFileSync(path, JSON.stringify({
        [H]: { until: Date.now() + 60_000, reason: H, hits: "9" },
        struntil: { until: "9999999999999", reason: "r", hits: 1 },
        huge: { until: 1e308, reason: "r", hits: 1 },
        junk: "nope",
      }));
      const health = quotaHealth();
      expect(health).toHaveLength(2);
      for (const h of health) {
        expect(h.provider.length).toBeLessThanOrEqual(512);
        expect(h.reason.length).toBeLessThanOrEqual(160);
        expect(Number.isFinite(h.minutesLeft)).toBe(true);
        expect(Number.isFinite(h.hits)).toBe(true);
      }
      expect(exhaustedUntil("struntil")).toBeNull();
      expect(formatQuota()).not.toContain(H);
      expect(quotaHealth(NaN as never).length).toBeGreaterThanOrEqual(0);
      expect(formatQuota(Infinity as never)).toContain("quota:");
      writeFileSync(path, JSON.stringify([1, 2, 3]));
      expect(quotaHealth()).toEqual([]);
    });
  });

  test("profile delegates: hostile shapes normalized, normal identical", () => {
    expect(profileFor("ollama/qwen3-coder").note).toBe(profileFor("QWEN3").note);
    expect(profileFor(null as never)).toBe(profileFor(""));
    expect(profileFor(123 as never)).toBe(profileFor(""));
    expect(scoreModel("qwen3", "code")).toBeGreaterThan(0);
    expect(scoreModel("qwen3", "bogus" as never)).toBe(scoreModel("qwen3", "chat"));
    expect(Number.isFinite(scoreModel(null as never, null as never))).toBe(true);
    const ranked = rankForJob(["claude/opus", "qwen3"], "code");
    expect(ranked).toHaveLength(2);
    expect(ranked[0]!.score).toBeGreaterThanOrEqual(ranked[1]!.score);
    expect(rankForJob(null as never, "code")).toEqual([]);
    const hostile = rankForJob(
      [null, 42, { model: 123, local: true }, { model: "qwen3", local: "yes" }, "llama3"] as never,
      "bogus" as never, NaN,
    );
    expect(hostile.map((r) => r.model).sort()).toEqual(["llama3", "qwen3"]);
    for (const r of hostile) expect(Number.isFinite(r.score)).toBe(true);
    const many = rankForJob(Array.from({ length: 100_000 }, (_, i) => `m${i}`), "code");
    expect(many.length).toBeLessThanOrEqual(4096);
    expect(jobForRole(null as never)).toBe("chat");
    expect(formatProfile("qwen3")).toContain("qwen3 — ");
    expect(formatProfile(H)).not.toContain(H);
  });

  test("ping/which delegates: hostile shapes normalized, normal identical", async () => {
    const okFetch = async () => new Response(JSON.stringify({ models: [{ name: "gemma3:4b" }, { name: "qwen3:8b" }] }));
    const r = await pingUrl("lan", "http://127.0.0.1:11434/v1", 1000, undefined, okFetch as never);
    expect(r).toMatchObject({ name: "lan", url: "http://127.0.0.1:11434", ok: true, models: 2 });
    expect(r.notable).toEqual(["gemma3:4b"]);
    const transport = async (url: string) => { if (!url.startsWith("http")) throw new Error("invalid url"); return okFetch(); };
    const bad = await pingUrl(null as never, null as never, NaN as never, undefined, transport as never);
    expect(bad.ok).toBe(false);
    expect(typeof bad.name).toBe("string");
    const badCloud = await pingCloud(null as never, null as never, Infinity as never, okFetch as never);
    expect(badCloud.name).toBe("cloud");
    expect(typeof badCloud.url).toBe("string");
    const noKey = await pingAnthropic(null as never, null as never);
    expect(noKey).toMatchObject({ name: "claude", ok: false, error: "no usable key" });
    expect(formatPings(null as never)).toContain("small@down");
    expect(formatPings([{ name: H, url: H, ok: true, ms: NaN, models: Infinity, notable: [H] } as never])).not.toContain(H);
    const which = await formatRaWhich({ OLLAMA_LAN_URL: "http://127.0.0.1:9", OLLAMA_LOCAL_URL: "http://127.0.0.1:9" }, null as never);
    expect(which).toContain("which");
    expect(which.length).toBeLessThan(5_000);
  });

  test("spawned cli ping/which stay bounded offline", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-ping-which-"));
    try {
      for (const cmd of ["ping", "which"]) {
        const r = spawnSync("bun", ["run", CLI, cmd], {
          encoding: "utf8", timeout: 30_000,
          env: { ...process.env, HOME: home, OLLAMA_LAN_URL: "http://127.0.0.1:9", OLLAMA_LOCAL_URL: "http://127.0.0.1:9", OLLAMA_API_KEY: "", ANTHROPIC_API_KEY: "" },
        });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain(cmd);
        expect(r.stdout.length).toBeLessThan(5_000);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
