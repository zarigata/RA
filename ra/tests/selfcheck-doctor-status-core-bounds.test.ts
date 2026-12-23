import { describe, expect, test } from "bun:test";
import {
  categoryForCheck, classifyDoctorEndpointError, doctorExitCode,
  formatDoctorSummary, providerHealthDoctorChecks, summarizeDoctor,
  userThemeDoctorChecks,
} from "../src/doctor.ts";
import { formatRaStatus } from "../../anubis/src/ra-status.ts";
import { formatSelfcheck } from "../../anubis/src/selfcheck.ts";

// W1-m residual (2026-12-23): selfcheck/doctor/status delegate CORE
// null/hostile shapes. Null entries, non-string ids and throwing
// getters crashed every core raw; a "__proto__" check category
// polluted Object.prototype via summarizeDoctor (all proven live
// pre-fix). Unreadable = absent/default, normal output identical.
const boom = <T extends object>(o: T, key: string): T =>
  Object.defineProperty(o, key, { enumerable: true, get() { throw new Error("getter boom"); } });
const hostileStr = { toString() { throw new Error("toString boom"); } };

describe("doctor core bounds", () => {
  test("doctorExitCode: null/null-entry/non-string id/getter degrade, precedence kept", () => {
    expect(doctorExitCode(null as never)).toBe(0);
    expect(doctorExitCode([null] as never)).toBe(0);
    expect(doctorExitCode([{ status: "fail", id: 42 }] as never)).toBe(1);
    expect(doctorExitCode([boom({}, "status")] as never)).toBe(0);
    expect(doctorExitCode([
      { status: "fail", id: "network.x" }, { status: "fail", id: "config.y" },
    ] as never)).toBe(3);
  });
  test("classifyDoctorEndpointError: getters/hostile toString degrade to unknown", () => {
    expect(classifyDoctorEndpointError(boom({}, "endpointClass")).class).toBe("unknown");
    expect(classifyDoctorEndpointError(hostileStr).class).toBe("unknown");
    const err = boom(new Error("x"), "message");
    expect(classifyDoctorEndpointError(err).class).toBe("unknown");
    expect(classifyDoctorEndpointError({ endpointClass: "dns" }).class).toBe("dns");
    expect(classifyDoctorEndpointError(new Error("getaddrinfo ENOTFOUND")).class).toBe("dns");
  });
  test("providerHealthDoctorChecks: null rows/entries/getters named, normal row identical", () => {
    expect(providerHealthDoctorChecks(null as never)[0]!.id).toBe("network.provider-health");
    expect(providerHealthDoctorChecks([null] as never)[0]!.name).toContain("(unnamed provider)");
    expect(providerHealthDoctorChecks([boom({}, "provider")] as never)[0]!.status).toBe("info");
    const ok = providerHealthDoctorChecks([{
      provider: "p", model: "m", at: new Date(0).toISOString(), ageMs: 1000,
      stale: false, source: "probe", detail: "", ok: true, errorKind: undefined,
    }] as never, 2000);
    expect(ok[0]!.detail).toContain("last recorded probe OK");
  });
  test("userThemeDoctorChecks: getters/hostile file degrade, refusal still named", () => {
    expect(userThemeDoctorChecks(boom({}, "themes") as never)[0]!.status).toBe("info");
    expect(userThemeDoctorChecks({ themes: [boom({}, "name")], problems: [] } as never)[0]!.status).toBe("pass");
    const refused = userThemeDoctorChecks({ themes: [], problems: [{ file: hostileStr, reason: "bad" }] } as never);
    expect(refused[0]!.status).toBe("fail");
    expect(refused[0]!.detail).toContain("(unnamed file)");
  });
  test("categoryForCheck/summarizeDoctor: null id, getters, __proto__ cannot poison", () => {
    expect(categoryForCheck(null as never)).toBe("runtime");
    expect(categoryForCheck("config.x")).toBe("config");
    expect(summarizeDoctor([boom({}, "category")] as never).pass).toBe(0);
    const s = summarizeDoctor([{ category: "__proto__", status: "pass", id: "x" }] as never);
    expect(s.pass).toBe(1);
    expect(({} as Record<string, unknown>).pass).toBeUndefined();
    expect(summarizeDoctor([{ category: "runtime", status: "fail", id: hostileStr }] as never).fail).toBe(1);
  });
  test("formatDoctorSummary: report/check getters render defaults", () => {
    expect(formatDoctorSummary(boom({}, "version") as never, [])).toContain("summary");
    expect(formatDoctorSummary({ version: "1", exitCode: 0 } as never, [boom({}, "id")] as never)).toContain("info 1");
  });
});

describe("status/selfcheck core bounds", () => {
  test("formatRaStatus: opts/last/messages getters degrade, normal render kept", () => {
    expect(formatRaStatus(boom({}, "cwd") as never)).toContain("profile: default");
    expect(formatRaStatus({ cwd: "/x", usage: "u", last: boom({}, "timings") } as never)).toContain("cwd: /x");
    const normal = formatRaStatus({ cwd: "/x", usage: "u", messages: 3, last: null });
    expect(normal).toContain("messages: 3");
    expect(formatRaStatus({ cwd: "/x", usage: "u", messages: Infinity, last: null })).toContain("messages: unknown");
  });
  test("formatSelfcheck: cfg/env getters degrade instead of throwing", async () => {
    const r = await formatSelfcheck(boom({}, "small_model") as never, boom({}, "OLLAMA_HOST") as never);
    expect(typeof r.text).toBe("string");
    expect(r.text).toContain("selfcheck");
  });
});
