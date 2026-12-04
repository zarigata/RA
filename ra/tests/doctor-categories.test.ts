// tests/doctor-categories.test.ts — P5.4 doctor round 2: categories,
// --summary (counts by severity, failures worst-first), --category
// filter, JSON category field, exit behaviour unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  categoryForCheck,
  summarizeDoctor,
  formatDoctorSummary,
  DOCTOR_CATEGORIES,
  type DoctorCheck,
  type DoctorReport,
} from "../src/doctor.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function chk(id: string, status: DoctorCheck["status"], fix?: string): DoctorCheck {
  return { id, category: categoryForCheck(id), name: id, status, ...(fix ? { fix } : {}) };
}

describe("doctor categories", () => {
  test("every known check id maps to its category", () => {
    expect(categoryForCheck("runtime.bun")).toBe("runtime");
    expect(categoryForCheck("install.ra-home")).toBe("runtime");
    expect(categoryForCheck("state.last-lane")).toBe("runtime");
    expect(categoryForCheck("config.valid")).toBe("config");
    expect(categoryForCheck("network.ollama-small")).toBe("providers");
    expect(categoryForCheck("models.cloud-big")).toBe("providers");
    expect(categoryForCheck("auth.zai-api-key")).toBe("providers");
    expect(categoryForCheck("context.policy")).toBe("providers");
    expect(categoryForCheck("harness.smoke")).toBe("harness");
    expect(categoryForCheck("packs.valid")).toBe("packs");
    expect(categoryForCheck("hooks.valid")).toBe("hooks");
  });

  test("summary counts by severity and orders failures worst-first", () => {
    const checks = [
      chk("runtime.bun", "pass"),
      chk("network.ollama-small", "fail", "start ollama"),
      chk("config.valid", "fail", "fix ra.json"),
      chk("harness.smoke", "pass"),
      chk("packs.valid", "info"),
      chk("hooks.valid", "fail", "fix hooks"),
    ];
    const s = summarizeDoctor(checks);
    expect(s.pass).toBe(2);
    expect(s.fail).toBe(3);
    expect(s.info).toBe(1);
    // config (3) outranks provider (4) outranks runtime (1) — doctorExitCode order
    expect(s.failures.map((f) => f.id)).toEqual(["config.valid", "network.ollama-small", "hooks.valid"]);
    expect(s.byCategory.config.fail).toBe(1);
    expect(s.byCategory.providers.fail).toBe(1);
    expect(s.byCategory.harness.pass).toBe(1);
    for (const cat of DOCTOR_CATEGORIES) expect(s.byCategory[cat]).toBeDefined();
  });

  test("summary text groups by category and names fixes", () => {
    const checks = [chk("config.valid", "fail", "fix ra.json"), chk("harness.smoke", "pass")];
    const report: DoctorReport = { ok: false, version: "test", exitCode: 3, checks, lines: [] };
    const text = formatDoctorSummary(report, checks);
    expect(text).toContain("pass 1 · fail 1 · info 0 · exit 3");
    expect(text).toContain("Failures (worst first):");
    expect(text).toContain("[config] config.valid");
    expect(text).toContain("fix ra.json");
    expect(text).toContain("harness: pass 1");
    const filtered = formatDoctorSummary(report, checks.filter((c) => c.category === "harness"), "harness");
    expect(filtered).toContain("category: harness");
    expect(filtered).not.toContain("config.valid");
  });
});

describe("ra doctor flags (spawned)", () => {
  test("--json carries category per check + summary block; --category filters display only", () => {
    const r = spawnSync(process.execPath, [CLI, "doctor", "--json"], { encoding: "utf-8", timeout: 120_000 });
    const report = JSON.parse(r.stdout ?? "{}") as { exitCode: number; checks: DoctorCheck[]; summary: { pass: number; fail: number; info: number } };
    expect(report.checks.length).toBeGreaterThan(0);
    for (const c of report.checks) expect(DOCTOR_CATEGORIES).toContain(c.category);
    expect(report.summary.pass + report.summary.fail + report.summary.info).toBe(report.checks.length);
    // new P5.4 checks exist
    const ids = report.checks.map((c) => c.id);
    expect(ids).toContain("harness.smoke");
    expect(ids).toContain("packs.valid");
    expect(ids).toContain("hooks.valid");

    const f = spawnSync(process.execPath, [CLI, "doctor", "--json", "--category", "harness"], { encoding: "utf-8", timeout: 120_000 });
    const filtered = JSON.parse(f.stdout ?? "{}") as { exitCode: number; checks: DoctorCheck[] };
    expect(filtered.checks.length).toBeGreaterThan(0);
    expect(filtered.checks.every((c) => c.category === "harness")).toBe(true);
    // exit behaviour unchanged: filtered view keeps the full report's exit code
    expect(f.status).toBe(r.status);
    expect(filtered.exitCode).toBe(report.exitCode);
  }, 240_000);

  test("--summary text renders; unknown category is a usage error (exit 2)", () => {
    const s = spawnSync(process.execPath, [CLI, "doctor", "--summary"], { encoding: "utf-8", timeout: 120_000 });
    expect(s.stdout ?? "").toContain("summary");
    expect(s.stdout ?? "").toContain("By category:");
    const bad = spawnSync(process.execPath, [CLI, "doctor", "--category", "bogus"], { encoding: "utf-8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr ?? "").toContain("--category");
  }, 240_000);
});
