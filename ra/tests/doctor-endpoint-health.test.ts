// tests/doctor-endpoint-health.test.ts — P10.6(c) residual: doctor
// endpoint-health surfacing of endpointClass. Recorded health is
// info-only (never live, never fails doctor), age/STALE named,
// unknown errorKind -> "unknown" (raw stored string never echoed),
// secret-shaped detail/provider scrubbed, absent = named absence.
// Live doctor endpoint failures carry the class machine-readably.
// No network: pure helpers + temp health store + one spawned
// `doctor --json` with a temp health path and refused localhost.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyDoctorEndpointError,
  knownEndpointClass,
  providerHealthDoctorChecks,
  doctorExitCode,
  type DoctorCheck,
} from "../src/doctor.ts";
import { latestProviderHealth, readProviderHealthRecords, type ProviderHealthRow } from "../src/provider-health.ts";
import { ENDPOINT_FAILURE_CLASSES } from "../../anubis/src/endpoint-errors.ts";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function row(partial: Partial<ProviderHealthRow>): ProviderHealthRow {
  return {
    provider: "gateway",
    at: new Date(NOW - 3600_000).toISOString(),
    ok: false,
    source: "probe",
    ageMs: 3600_000,
    stale: false,
    ...partial,
  };
}

describe("recorded health checks", () => {
  test("absent health is a named absence, info only", () => {
    const checks = providerHealthDoctorChecks([], NOW);
    expect(checks).toHaveLength(1);
    expect(checks[0]!.id).toBe("network.provider-health");
    expect(checks[0]!.category).toBe("providers");
    expect(checks[0]!.status).toBe("info");
    expect(checks[0]!.endpointClass).toBeUndefined();
    expect(checks[0]!.detail).toContain("no probe records yet");
    expect(doctorExitCode(checks)).toBe(0);
  });

  test("failed probe names class + plain action + age; info never fails doctor", () => {
    const checks = providerHealthDoctorChecks([row({ errorKind: "auth-401", model: "m1" })], NOW);
    expect(checks[0]!.status).toBe("info");
    expect(checks[0]!.endpointClass).toBe("auth-401");
    expect(checks[0]!.detail).toContain("DOWN [auth-401]");
    expect(checks[0]!.detail).toContain("401 unauthorized");
    expect(checks[0]!.detail).toContain("Action:");
    expect(checks[0]!.detail).toContain("1.0h ago");
    expect(checks[0]!.detail).not.toContain("STALE");
    expect(doctorExitCode(checks)).toBe(0);
  });

  test("every known class round-trips with its own message", () => {
    for (const cls of ENDPOINT_FAILURE_CLASSES) {
      const checks = providerHealthDoctorChecks([row({ errorKind: cls })], NOW);
      expect(checks[0]!.endpointClass).toBe(cls);
      expect(checks[0]!.detail).toContain(`[${cls}]`);
      expect(checks[0]!.detail!.length).toBeGreaterThan(40);
    }
  });

  test("unknown / missing / hostile errorKind maps to unknown, raw string never echoed", () => {
    for (const errorKind of [undefined, "sk-secretvalue123456", "weird-kind", "auth-401\nextra", 42 as unknown as string]) {
      const checks = providerHealthDoctorChecks([row({ errorKind })], NOW);
      expect(checks[0]!.endpointClass).toBe("unknown");
      expect(JSON.stringify(checks)).not.toContain("secretvalue");
      expect(JSON.stringify(checks)).not.toContain("weird-kind");
    }
  });

  test("stale and future timestamps are labelled, never presented as live", () => {
    const stale = providerHealthDoctorChecks(
      [row({ errorKind: "unreachable", at: new Date(NOW - 72 * 3600_000).toISOString(), ageMs: 72 * 3600_000, stale: true })],
      NOW,
    );
    expect(stale[0]!.detail).toContain("STALE");
    expect(stale[0]!.detail).toContain("not current");
    const future = providerHealthDoctorChecks(
      [row({ ok: true, at: new Date(NOW + 86_400_000).toISOString(), ageMs: 0, stale: false })],
      NOW,
    );
    expect(future[0]!.detail).toContain("future");
    expect(future[0]!.detail).toContain("unverified");
  });

  test("ok row carries no endpointClass", () => {
    const checks = providerHealthDoctorChecks([row({ ok: true, detail: "12 served models" })], NOW);
    expect(checks[0]!.endpointClass).toBeUndefined();
    expect(checks[0]!.detail).toContain("last recorded probe OK");
  });

  test("secret-shaped provider/model/detail are scrubbed, ids stay slug-safe and unique", () => {
    const checks = providerHealthDoctorChecks(
      [
        row({ provider: "https://evil.example.com/v1?api_key=sk-abcdefgh12345678", model: "Bearer abcdefgh12345678", errorKind: "tls", detail: "failed at 10.0.0.9:8443 token=supersecretvalue https://host.example/x" }),
        row({ provider: "https://evil.example.com/v1?api_key=sk-abcdefgh12345678", model: "Bearer abcdefgh12345678", errorKind: "dns" }),
      ],
      NOW,
    );
    const blob = JSON.stringify(checks);
    expect(blob).not.toContain("sk-abcdefgh");
    expect(blob).not.toContain("supersecretvalue");
    expect(blob).not.toContain("10.0.0.9");
    expect(blob).not.toContain("evil.example.com");
    expect(checks[0]!.id).toMatch(/^network\.provider-health\.[a-z0-9-]+$/);
    expect(checks[0]!.id).not.toBe(checks[1]!.id);
  });

  test("row cap truncates with a named count", () => {
    const rows = Array.from({ length: 25 }, (_, i) => row({ provider: `p${i}`, ok: true }));
    const checks = providerHealthDoctorChecks(rows, NOW);
    expect(checks).toHaveLength(21);
    expect(checks[20]!.detail).toContain("5 more");
  });
});

describe("live failure classification", () => {
  test("typed endpointClass wins; unknown typed value falls through to classifier", () => {
    expect(classifyDoctorEndpointError(Object.assign(new Error("x"), { endpointClass: "quota-exhausted" })).class).toBe("quota-exhausted");
    expect(classifyDoctorEndpointError(Object.assign(new Error("HTTP 503"), { status: 503, endpointClass: "bogus" })).class).toBe("server-5xx");
    expect(knownEndpointClass("dns")).toBe("dns");
    expect(knownEndpointClass("DNS")).toBeUndefined();
    expect(knownEndpointClass(null)).toBeUndefined();
  });

  test("status / transport shapes classify; detail scrubbed", () => {
    expect(classifyDoctorEndpointError(Object.assign(new Error("nope"), { status: 401 })).class).toBe("auth-401");
    expect(classifyDoctorEndpointError(Object.assign(new Error("getaddrinfo ENOTFOUND host.example"), { code: "ENOTFOUND" })).class).toBe("dns");
    const f = classifyDoctorEndpointError(new Error("boom sk-abcdefgh12345678 at https://h.example/v1"));
    expect(f.class).toBe("unknown");
    expect(JSON.stringify(f)).not.toContain("sk-abcdefgh");
    expect(JSON.stringify(f)).not.toContain("h.example");
    // Bun fetch refusal, as stringified by pingUrl (code lost, text kept).
    expect(classifyDoctorEndpointError(new Error("ECONNREFUSED: Unable to connect. Is the computer able to access the url?")).class).toBe("unreachable");
    expect(classifyDoctorEndpointError(null).class).toBe("unknown");
    expect(classifyDoctorEndpointError("string failure").class).toBe("unknown");
  });
});

describe("health store hostile reads", () => {
  test("corrupt lines, wrong-typed ok, oversized store tail-read", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-doctor-health-"));
    const p = join(dir, "health.jsonl");
    const good = JSON.stringify({ provider: "gw", at: new Date(NOW - 60_000).toISOString(), ok: false, errorKind: "timeout", source: "probe" });
    writeFileSync(p, `not json\n{"provider":"x"}\n${JSON.stringify({ provider: "y", at: new Date(NOW).toISOString(), ok: "yes", source: "probe" })}\n${good}\n`);
    expect(readProviderHealthRecords(p)).toHaveLength(1);
    const rows = latestProviderHealth(p, { now: NOW });
    expect(providerHealthDoctorChecks(rows, NOW)[0]!.endpointClass).toBe("timeout");

    // Oversized: >1MB of junk lines before the real latest record.
    const junk = `${"x".repeat(200)}\n`.repeat(8000);
    writeFileSync(p, junk + good + "\n");
    const tailRows = latestProviderHealth(p, { now: NOW });
    expect(tailRows).toHaveLength(1);
    expect(tailRows[0]!.provider).toBe("gw");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("ra doctor --json (spawned, temp health store)", () => {
  test("recorded failure surfaces endpointClass machine-readably; no secret echo", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-doctor-spawn-"));
    const healthPath = join(dir, "health.jsonl");
    writeFileSync(
      healthPath,
      `${JSON.stringify({ provider: "gateway", model: "m1", at: new Date().toISOString(), ok: false, errorKind: "rate-limited-429", source: "probe", detail: "slow down token=supersecretvalue" })}\n`,
    );
    const r = spawnSync(process.execPath, [CLI, "doctor", "--json"], {
      encoding: "utf-8",
      timeout: 120_000,
      env: {
        ...process.env,
        RA_PROVIDER_HEALTH_PATH: healthPath,
        OLLAMA_LAN_URL: "http://127.0.0.1:1",
        OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
        OLLAMA_API_KEY: "",
        ANTHROPIC_API_KEY: "",
      },
    });
    const report = JSON.parse(r.stdout ?? "{}") as { checks: DoctorCheck[] };
    const health = report.checks.find((c) => c.id.startsWith("network.provider-health"));
    expect(health).toBeDefined();
    expect(health!.status).toBe("info");
    expect(health!.endpointClass).toBe("rate-limited-429");
    expect(health!.detail).toContain("Action:");
    expect(r.stdout).not.toContain("supersecretvalue");
    // Live small-lane failure (refused localhost) also carries a class.
    const small = report.checks.find((c) => c.id === "network.ollama-small" || c.id === "models.small");
    expect(small?.endpointClass).toBe("unreachable");
    rmSync(dir, { recursive: true, force: true });
  }, 240_000);
});
