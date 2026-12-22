import { describe, expect, test } from "bun:test";
import { formatDoctorSummary } from "../src/doctor.ts";
import { formatInitReport, renderAgentsMd } from "../src/init.ts";
import { formatUpdateCheck } from "../src/update.ts";
import { formatFit, formatHardware } from "../src/hardware.ts";
import { formatProbeResult } from "../src/provider-probe.ts";

const big = "x".repeat(10_000);
const marked = `${"y".repeat(512)}… [provider truncated in render: 10000 chars exceeds the 512-char cap]`;
const hostileChecks = Array.from({ length: 10_000 }, (_, i) => ({
  id: big + i, category: "runtime", name: big, status: "fail", detail: big, fix: big, endpointClass: big,
}));
const hostileScan = {
  name: big, languages: Array(10_000).fill(big), buildCommands: Array(10_000).fill(big),
  testCommands: Array(10_000).fill(big), runCommands: Array(10_000).fill(big), topLevel: Array(10_000).fill(big),
};

describe("ops render bounds (W1-m)", () => {
  test("normal doctor/init/agents/update/hardware/fit/probe shapes kept, no markers", () => {
    const doctor = formatDoctorSummary(
      { ok: false, version: "1.2.3", exitCode: 1, checks: [], lines: [] } as never,
      [{ id: "runtime.bun", category: "runtime", name: "Bun present", status: "fail", fix: "install bun", detail: "missing" }] as never,
    );
    expect(doctor).toContain("doctor v1.2.3 — summary");
    expect(doctor).toContain("✗ [runtime] runtime.bun — Bun present\n    → install bun");
    expect(doctor).toContain("✗ runtime.bun — Bun present (missing)");

    const scan = { name: "demo", languages: ["TypeScript"], buildCommands: ["bun run build"], testCommands: ["bun test"], runCommands: ["bun run start"], topLevel: ["src"] };
    const init = formatInitReport({
      projectMarker: "package.json", configWritten: "/tmp/ra.json", configExisting: null,
      agentsMd: "/tmp/AGENTS.md", agentsExisting: false, providers: ["ollama"], scan,
    } as never);
    expect(init).toContain("providers detected: ollama");
    expect(init).toContain("build: bun run build");
    const agents = renderAgentsMd(scan as never);
    expect(agents).toContain("# demo — agent notes");
    expect(agents).toContain("- `bun test`");
    expect(agents).toContain("- src");

    expect(formatUpdateCheck({ current: "1.0.0", latest: "1.1.0", updateAvailable: true })).toContain("1.0.0 → 1.1.0 available.");
    expect(formatHardware({ platform: "linux", arch: "x64", ramBytes: 1024 ** 3, cpuCount: 4, cpuModel: "CPU", vram: { status: "unknown", source: "", reason: "not exposed" } }))
      .toContain("hardware: linux/x64 · RAM 1.0 GiB · CPU 4 core(s) (CPU)");
    const fit = formatFit({
      estimate: true, weightsBytes: 1, kvCacheBytes: 1, kvAssumption: "rough", overheadBytes: 1,
      totalBytes: 3, target: "ram", targetBytes: 10, verdict: "fits", headroomBytes: 7, notes: ["n1"],
    }, "model-a");
    expect(fit).toContain("model-a: FITS (estimate)");
    expect(fit).toContain("note: n1");
    const probe = formatProbeResult({
      provider: "gw", host: "example.test",
      models: [{ id: "m1", profileId: "p1", profileModel: "m1", harnessId: "generic", source: "exact", lane: "leverage", tier: "big" }],
      laneCounts: { leverage: 1, volume: 0, local: 0 }, rateLimit: {}, mapPath: "/tmp/map.json",
    } as never);
    expect(probe).toContain("provider gw @ example.test — 1 served models");
    expect(probe).toContain("m1");
    expect(probe).toContain("map: /tmp/map.json");
    for (const out of [doctor, init, agents, fit, probe]) expect(out).not.toContain("truncated in render");
  });

  test("hostile doctor summary bounded, omission named", () => {
    const out = formatDoctorSummary(
      { ok: false, version: big, exitCode: 1, checks: hostileChecks, lines: [] } as never,
      hostileChecks as never,
    );
    expect(out.length).toBeLessThan(500_000);
    expect(out).toContain("truncated in render");
    expect(out).toContain("more failure(s) omitted in render (50-row cap)");
    expect(out).toContain("more check(s) omitted in render (50-row cap)");
  });

  test("hostile init + AGENTS.md bounded, omission named", () => {
    const init = formatInitReport({
      projectMarker: big, configWritten: big, configExisting: null, agentsMd: big,
      agentsExisting: false, providers: Array(10_000).fill(big), scan: hostileScan,
    } as never);
    expect(init.length).toBeLessThan(600_000);
    expect(init).toContain("more provider(s) omitted in render (100-item cap)");
    const agents = renderAgentsMd(hostileScan as never);
    expect(agents.length).toBeLessThan(900_000);
    expect(agents).toContain("more build command(s) omitted in render (100-row cap)");
    expect(agents).toContain("more top-level entry(s) omitted in render (100-row cap)");
  });

  test("hostile update/hardware/fit bounded", () => {
    const update = formatUpdateCheck({ current: big, latest: big, updateAvailable: true, error: big } as never);
    expect(update.length).toBeLessThan(2_000);
    expect(update).toContain("truncated in render");
    const hw = formatHardware({ platform: big, arch: big, ramBytes: 1, cpuCount: 1, cpuModel: big, vram: { status: "unknown", source: big, reason: big } } as never);
    expect(hw.length).toBeLessThan(5_000);
    const fit = formatFit({
      estimate: true, weightsBytes: 1, kvCacheBytes: 1, kvAssumption: big, overheadBytes: 1,
      totalBytes: 1, target: big, targetBytes: 1, verdict: big, headroomBytes: 1, notes: Array(10_000).fill(big),
    } as never, big);
    expect(fit.length).toBeLessThan(300_000);
    expect(fit).toContain("more note(s) omitted in render (100-row cap)");
  });

  test("hostile probe bounded, omission named, marked text un-re-truncated", () => {
    const out = formatProbeResult({
      provider: marked, host: big,
      models: Array.from({ length: 10_000 }, () => ({
        id: big, profileId: big, source: big, lane: "leverage", tier: big,
        identity: { assumed: big, suspected: big },
      })),
      laneCounts: { leverage: 1, volume: 1, local: 1 }, rateLimit: { resetAt: big, tokenCap: 1 }, mapPath: big,
    } as never);
    expect(out.length).toBeLessThan(700_000);
    expect(out).toContain("more model(s) omitted in render (100-row cap)");
    expect(out).toContain(marked);
    expect(out).not.toContain("10000 chars exceeds the 512-char cap]… [provider truncated");
  });

  test("hostile null/garbage shapes render instead of throwing", () => {
    expect(formatDoctorSummary(null as never, null as never)).toContain("doctor v");
    expect(formatDoctorSummary(null as never, [{ id: 1, category: "nope", status: "weird" }] as never)).toContain("pass 0");
    expect(formatInitReport(null as never)).toContain("init — first-run setup");
    expect(renderAgentsMd(null as never)).toContain("agent notes");
    expect(formatUpdateCheck(null as never)).toContain("is up to date");
    expect(formatHardware(null as never)).toContain("VRAM: unknown");
    expect(formatFit(null as never, null as never)).toContain("(estimate)");
    expect(formatProbeResult(null as never)).toContain("0 served models");
    expect(formatProbeResult({ models: [null, { lane: "nope" }], rateLimit: { tokenCap: big } } as never)).toContain("tok cap");
  });
});
