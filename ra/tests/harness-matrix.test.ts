// tests/harness-matrix.test.ts — P4.2 harness matrix: registry schema,
// resolution (longest-alias wins), pressure thresholds, repair + edit
// corpora via the smoke gate, and the `ra harness` CLI surface.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  HARNESS_PROFILES,
  bestRole,
  listHarnessProfiles,
  pressureState,
  resolveHarness,
  validateProfile,
} from "../src/harness/matrix.ts";
import { applyEdit, repairToolCall } from "../src/harness/repair.ts";
import { runHarnessSmoke, smokeProfile } from "../src/harness/smoke.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("harness matrix registry", () => {
  test("top-25 v1: exactly 25 profiles, unique ids, all schema-valid", () => {
    expect(HARNESS_PROFILES.length).toBe(25);
    expect(new Set(HARNESS_PROFILES.map((p) => p.id)).size).toBe(25);
    for (const p of HARNESS_PROFILES) expect(validateProfile(p)).toEqual([]);
  });

  test("every tier is represented", () => {
    const tiers = new Set(HARNESS_PROFILES.map((p) => p.tier));
    expect(tiers).toEqual(
      new Set(["frontier-cloud", "mid-cloud", "code-specialized", "local-large", "local-small"]),
    );
  });

  test("budgets never exceed windows; pressure ordered; roles in range", () => {
    for (const p of HARNESS_PROFILES) {
      expect(p.contextBudget).toBeLessThanOrEqual(p.contextWindow);
      expect(p.pressure.low).toBeLessThan(p.pressure.critical);
      expect(p.roles[bestRole(p)]).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("harness resolution", () => {
  test("exact id and provider-prefixed ids resolve", () => {
    expect(resolveHarness("claude-opus-5.5").id).toBe("claude-opus-5.5");
    expect(resolveHarness("codder/claude-sonnet-5-5").id).toBe("claude-sonnet-5.5");
    expect(resolveHarness("ollama-cloud/glm-5.2").id).toBe("glm-5.3-flash");
  });

  test("longest alias wins: local 30B beats hosted 480B; v4-pro beats v4", () => {
    expect(resolveHarness("qwen3-coder:30b").id).toBe("qwen3-coder-30b");
    expect(resolveHarness("qwen3-coder-480b").id).toBe("qwen3-coder-480b");
    expect(resolveHarness("deepseek-v4-pro").id).toBe("deepseek-v4-pro");
    expect(resolveHarness("deepseek-v4.1-flash-1017").id).toBe("deepseek-v4.1-flash");
  });

  test("RA's configured lanes resolve to their families", () => {
    expect(resolveHarness("ollama-lan/qwen3.8:latest").id).toBe("qwen3.8-27b");
    expect(resolveHarness("gpt-5.6-sol").id).toBe("gpt-5.6-sol");
    expect(resolveHarness("gemini-3.5-flash").id).toBe("gemini-4-neon");
  });

  test("all 25 carry smoke-passed; inferred profiles stay provisional", () => {
    for (const p of HARNESS_PROFILES) expect(p.evalStatus).toBe("smoke-passed");
    expect(resolveHarness("ollama/some-new-model:7b").evalStatus).toBe("provisional");
  });

  test("unknown models get a labelled inferred profile, never a crash", () => {
    const p = resolveHarness("ollama/some-new-model:7b");
    expect(p.tier).toBe("local-small");
    expect(p.notes).toContain("Inferred");
    expect(validateProfile(p)).toEqual([]);
    const cloud = resolveHarness("acme/unknown-frontier-pro");
    expect(validateProfile(cloud)).toEqual([]);
  });
});

describe("pressure thresholds", () => {
  test("fire at each profile's own watermarks", () => {
    for (const p of HARNESS_PROFILES) {
      expect(pressureState(p, 0)).toBe("ok");
      expect(pressureState(p, Math.floor(p.contextBudget * p.pressure.low) - 1)).toBe("ok");
      expect(pressureState(p, Math.ceil(p.contextBudget * p.pressure.low))).toBe("low");
      expect(pressureState(p, Math.ceil(p.contextBudget * p.pressure.critical))).toBe("critical");
    }
  });
});

describe("repair machinery", () => {
  const strict = resolveHarness("gpt-5.5"); // openai family: strict
  const aggressive = resolveHarness("qwen3-coder:30b");

  test("strict repairs clean encodings and rejects garbage", () => {
    expect(strict.toolCall.repair).toBe("strict");
    expect(repairToolCall('{"name":"read","arguments":{"path":"a.ts"}}', strict).text).toStartWith("READ");
    expect(repairToolCall("not a tool call at all", strict).ok).toBe(false);
    expect(repairToolCall("{'name':'read','arguments':{'path':'a.ts'}}", strict).ok).toBe(false);
  });

  test("aggressive repairs single-quotes and truncation, still rejects unknown tools", () => {
    expect(aggressive.toolCall.repair).toBe("aggressive");
    expect(repairToolCall("{'name':'read','arguments':{'path':'a.ts'}}", aggressive).text).toStartWith("READ");
    expect(repairToolCall('{"name":"read","arguments":{"path":"a.ts"', aggressive).text).toStartWith("READ");
    expect(repairToolCall('{"name":"teleport","arguments":{}}', aggressive).ok).toBe(false);
  });
});

describe("edit machinery", () => {
  const file = "const x = 1;\n";

  test("search-replace applies unique blocks, rejects ambiguous/missing", () => {
    expect(applyEdit(file, "<<<<<<< OLD\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> NEW", "search-replace").content).toBe("const x = 2;\n");
    expect(applyEdit("x\nx\n", "<<<<<<< OLD\nx\n=======\ny\n>>>>>>> NEW", "search-replace").ok).toBe(false);
  });

  test("diff verifies context; whole-file rejects diff payloads", () => {
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const x = 1;\n+const x = 2;", "diff").content).toBe("const x = 2;\n");
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const y = 9;\n+const x = 2;", "diff").ok).toBe(false);
    expect(applyEdit(file, "@@ -1,1 +1,1 @@\n-const x = 1;\n+const x = 2;", "whole-file").ok).toBe(false);
  });
});

describe("smoke gate", () => {
  test("all 25 profiles pass the offline gate", () => {
    const report = runHarnessSmoke();
    expect(report.totals.profiles).toBe(25);
    expect(report.totals.failed).toBe(0);
    expect(report.ok).toBe(true);
    for (const p of report.profiles) expect(p.failures).toEqual([]);
  });

  test("a corrupted profile fails the gate (negative control)", () => {
    const broken = { ...resolveHarness("claude-opus-5.5"), contextBudget: 10 };
    const result = smokeProfile(broken);
    expect(result.failed).toBeGreaterThan(0);
  });
});

describe("ra harness CLI", () => {
  const run = (...argv: string[]) =>
    spawnSync(process.execPath, [CLI, "harness", ...argv], { encoding: "utf-8" });

  test("list prints 25 profiles; --json is parseable", () => {
    const text = run("list");
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("25 profiles");
    const json = run("list", "--json");
    expect(JSON.parse(json.stdout).profiles.length).toBe(25);
  });

  test("resolve maps a model id to its profile; missing arg exits 1", () => {
    const ok = run("resolve", "ollama-lan/qwen3.8:latest");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("qwen3.8-27b");
    expect(run("resolve").status).toBe(1);
    expect(run("bogus").status).toBe(1);
  });

  test("smoke exits 0 and reports PASS", () => {
    const r = run("smoke");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("RA harness smoke: PASS");
    const json = run("smoke", "--json");
    expect(JSON.parse(json.stdout).ok).toBe(true);
  });
});
