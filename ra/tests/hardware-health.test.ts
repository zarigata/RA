// tests/hardware-health.test.ts — P7 M5: provider/hardware (§10).
// Hardware facts are honest (VRAM unknown unless the OS exposes it),
// fit numbers are labelled estimates with stated assumptions,
// provider health persists with timestamps + staleness, and the
// compatibility matrix is pinned against the adapter code.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectHardware, estimateModelFit, formatFit, formatHardware } from "../src/hardware.ts";
import { COMPAT_FEATURES, PROVIDER_COMPAT } from "../src/provider-compat.ts";
import { latestProviderHealth, recordProviderHealth } from "../src/provider-health.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("hardware detection (§10)", () => {
  test("RAM + CPU from the OS; VRAM unknown (never fabricated) without nvidia-smi", () => {
    const h = detectHardware({
      exec: () => { throw new Error("ENOENT"); },
      totalmemFn: () => 16 * 1024 ** 3,
      cpusFn: () => [{ model: "Test CPU" }, { model: "Test CPU" }],
    });
    expect(h.ramBytes).toBe(16 * 1024 ** 3);
    expect(h.cpuCount).toBe(2);
    expect(h.vram.status).toBe("unknown");
    expect(h.vram.bytes).toBeUndefined();
    expect(formatHardware(h)).toContain("VRAM: unknown");
  });

  test("VRAM detected only from real nvidia-smi output (largest GPU)", () => {
    const h = detectHardware({
      exec: () => "8192\n24576\n",
      totalmemFn: () => 32 * 1024 ** 3,
      cpusFn: () => [{ model: "Test CPU" }],
    });
    expect(h.vram.status).toBe("detected");
    expect(h.vram.bytes).toBe(24576 * 1024 * 1024);
  });
});

describe("model fit estimates (§10)", () => {
  const hw16 = detectHardware({ exec: () => { throw new Error("x"); }, totalmemFn: () => 16 * 1024 ** 3, cpusFn: () => [{ model: "T" }] });

  test("small quant model fits; estimate labelled with KV assumption", () => {
    const fit = estimateModelFit({ paramsB: 7, quantBits: 4, contextTokens: 8192, hardware: hw16 });
    expect(fit.estimate).toBe(true);
    expect(fit.verdict).toBe("fits");
    expect(fit.target).toBe("ram");
    expect(fit.kvAssumption).toContain("heuristic");
    expect(formatFit(fit, "7B Q4")).toContain("estimate");
  });

  test("oversized FP16 model exceeds; exact arch math when provided", () => {
    const fit = estimateModelFit({
      paramsB: 70,
      quantBits: 16,
      contextTokens: 32768,
      arch: { layers: 80, kvHeads: 8, headDim: 128 },
      hardware: hw16,
    });
    expect(fit.verdict).toBe("exceeds");
    expect(fit.kvAssumption).toContain("exact GQA math");
    // KV: 2*80*8*128*2 = 327680 B/token × 32768 tokens.
    expect(fit.kvCacheBytes).toBe(327680 * 32768);
  });

  test("VRAM is the target when detected", () => {
    const hwGpu = detectHardware({ exec: () => "24576\n", totalmemFn: () => 64 * 1024 ** 3, cpusFn: () => [{ model: "T" }] });
    const fit = estimateModelFit({ paramsB: 27, quantBits: 4, contextTokens: 8192, hardware: hwGpu });
    expect(fit.target).toBe("vram");
    expect(fit.verdict).toBe("fits");
  });
});

describe("provider health store (§10)", () => {
  test("records persist; latest wins; stale labelled after 24h", () => {
    const dir = tempDir("ra-health-");
    try {
      const path = join(dir, "health.jsonl");
      recordProviderHealth({ provider: "feverdream", at: "2026-12-01T00:00:00.000Z", ok: false, errorKind: "server", source: "probe" }, path);
      recordProviderHealth({ provider: "feverdream", at: "2026-12-06T00:00:00.000Z", ok: true, latencyMs: 120, source: "probe", detail: "20 served models" }, path);
      recordProviderHealth({ provider: "ollama-lan", at: "2026-12-01T00:00:00.000Z", ok: false, source: "probe" }, path);
      const now = Date.parse("2026-12-07T00:00:00.000Z");
      const rows = latestProviderHealth(path, { now });
      expect(rows.length).toBe(2);
      const fd = rows.find((r) => r.provider === "feverdream")!;
      expect(fd.ok).toBe(true);
      expect(fd.stale).toBe(false);
      const lan = rows.find((r) => r.provider === "ollama-lan")!;
      expect(lan.stale).toBe(true);
      expect(lan.ageMs).toBe(6 * 24 * 3600 * 1000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing store reads empty, never fatal", () => {
    expect(latestProviderHealth("/nonexistent/health.jsonl")).toEqual([]);
  });
});

describe("compatibility matrix honesty (§10)", () => {
  test("every adapter × feature cell exists with evidence", () => {
    for (const a of PROVIDER_COMPAT) {
      for (const f of COMPAT_FEATURES) {
        expect(a.features[f].evidence.length).toBeGreaterThan(10);
      }
    }
  });

  test("load-bearing facts pinned against adapter code", () => {
    const anthropic = PROVIDER_COMPAT.find((a) => a.adapter === "anthropic-native")!;
    expect(anthropic.features["tool-calls"].support).toBe("unsupported");
    const anthropicSrc = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "anthropic.ts"), "utf-8");
    expect(anthropicSrc).toContain("tool_use blocks are not mapped");
    const ollamaSrc = readFileSync(join(import.meta.dir, "..", "..", "anubis", "src", "ollama.ts"), "utf-8");
    expect(ollamaSrc).not.toContain("response_format");
    expect(anthropicSrc).not.toContain("response_format");
    for (const a of PROVIDER_COMPAT) {
      expect(a.features["structured-output"].support).toBe("unsupported");
    }
    expect(ollamaSrc).toContain("collectToolCalls");
    expect(ollamaSrc).toContain("prompt_eval_count");
  });
});
