import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExperienceCommand } from "../src/experience-cli.ts";
import { runIntelligenceCommand } from "../src/intelligence-cli.ts";
import { formatLanes } from "../../anubis/src/lanes.ts";
import { formatRaEnv } from "../../anubis/src/ra-env.ts";
import { formatPings } from "../../anubis/src/ping.ts";
import { formatRaStatus } from "../../anubis/src/ra-status.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function run(...argv: string[]) {
  const home = mkdtempSync(join(tmpdir(), "ra-cli-delegated-"));
  homes.push(home);
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8", timeout: 60_000, cwd: home,
    env: { ...process.env, HOME: home },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const rec = (i: number) => ({
  id: `exp-${i}-${H}`, memoryClass: "verified", problemCategory: H, status: "active",
  description: H, rootCause: H, successfulStrategy: H, verifiedSolution: "s",
  testProcedure: H, confidence: 0.9, reinforcements: 1,
  evidenceRefs: Array.from({ length: 150 }, () => H),
  provenance: { source: H }, modelUsed: H, timestamp: H,
  projectScope: H, reusability: H, fingerprint: H, fingerprintClass: H,
  contradictions: Array.from({ length: 150 }, () => H), expiresAt: H,
});

describe("cli delegated format*/result-text render bounds (W1-m)", () => {
  test("experience hostile store rows/fields bounded, normal record byte-identical shape", () => {
    const store: any = {
      list: () => Array.from({ length: 150 }, (_, i) => rec(i)),
      search: () => Array.from({ length: 150 }, (_, i) => ({ score: 1, reasons: Array.from({ length: 150 }, () => H), record: rec(i) })),
      get: () => null,
    };
    const list = runExperienceCommand(["list"], { store });
    expect(list.code).toBe(0);
    expect(list.text).toContain("Showing 100 of 150 records (50 more omitted in experience render");
    expect(list.text).toContain("description truncated in experience render: 100000 chars exceeds the 2048-char cap");
    expect(list.text.length).toBeLessThan(100 * 30_000);
    expect(list.text).not.toContain(H);
    const search = runExperienceCommand(["search", "q"], { store });
    expect(search.text).toContain("Showing 100 of 150 records");
    expect(search.text).not.toContain(H);
    const normal: any = { list: () => [{ ...rec(1), id: "exp-1", problemCategory: "build", description: "d", rootCause: "r", successfulStrategy: "", testProcedure: "", evidenceRefs: ["t1"], provenance: { source: "run" }, modelUsed: "m", timestamp: "2026-01-01", projectScope: "ra", reusability: "global", fingerprint: "", fingerprintClass: "", contradictions: [], expiresAt: "" }] };
    expect(runExperienceCommand(["list"], { store: normal }).text).toBe(
      "exp-1 [verified] build — active\n  d\n  root cause: r\n  verified solution: s\n  confidence 0.90 · reinforced 1× · evidence: t1\n  provenance: run · model m · 2026-01-01 · scope ra/global",
    );
    expect(runExperienceCommand(["list"], { store: { list: () => [] } as any }).text).toContain("experience store is empty");
    expect(runExperienceCommand(["show", H], { store }).text).toContain("id truncated in experience render: 100000 chars exceeds the 512-char cap");
    expect(runExperienceCommand([H], { store }).text.length).toBeLessThan(1_200);
  });

  test("intelligence hostile argv echoes bounded; normal mode/show unchanged", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-intel-")); homes.push(home); writeFileSync(join(home, "ra.json"), "{}");
    for (const argv of [[H], ["mode", H], ["hardware", "--params", H], ["show", H], [`--${H}`]]) {
      const r = runIntelligenceCommand(argv, { root: home });
      expect(r.code).not.toBe(0);
      expect(r.text.length).toBeLessThan(1_500);
      expect(r.text).toContain("truncated in intelligence render");
      expect(r.text).not.toContain(H);
    }
    const mode = runIntelligenceCommand(["mode"], { root: home });
    expect(mode.code).toBe(0);
    expect(mode.text).toContain("mode:");
    const show = runIntelligenceCommand(["show"], { root: home });
    expect(show.code).toBe(0);
    expect(show.text).toContain("intelligence — mode:");
    expect(show.text.length).toBeLessThan(20_000);
  });

  test("already-bounded delegated renders pinned (status/env/lanes/ping hostile + normal)", () => {
    const status = formatRaStatus({ cwd: H, profile: H, model: H, small: H, last: null, usage: "u" });
    expect(status).not.toContain(H);
    expect(status).toContain("[truncated in render: 100000 chars total]");
    expect(formatRaStatus({ cwd: "/tmp", last: null, usage: "No usage recorded." })).toContain("cwd: /tmp");
    expect(formatRaEnv({ OLLAMA_LAN_URL: H })).not.toContain(H);
    expect(formatLanes({ model: H, small_model: H }, { OLLAMA_LAN_URL: H })).not.toContain(H);
    expect(formatLanes({ model: "big", small_model: "small" }, {})).toContain("BIG    big");
    const pings = formatPings(Array.from({ length: 150 }, () => ({ name: H, url: H, ok: false, ms: 1, error: H })) as any);
    expect(pings).not.toContain(H);
    expect(pings).toContain("omitted in render");
  });

  test("spawned normal status/env/lanes/providers + hostile intelligence/experience echoes", () => {
    for (const cmd of ["status", "env", "lanes", "providers"]) {
      const r = run(cmd);
      expect(r.code).toBe(0);
      expect(r.out.length).toBeLessThan(30_000);
      expect(r.out.length).toBeGreaterThan(0);
    }
    const intel = run("intelligence", "mode", H);
    expect(intel.code).not.toBe(0);
    expect((intel.out + intel.err).length).toBeLessThan(1_500);
    const exp = run("experience", "show", H);
    expect(exp.code).not.toBe(0);
    expect((exp.out + exp.err).length).toBeLessThan(1_500);
    expect(exp.out + exp.err).toContain("truncated in experience render");
  });

  test("wiring: which/models/status/intelligence/experience bounded (negative control)", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const which = read("../../anubis/src/which.ts");
    const models = read("../../anubis/src/models-list.ts");
    const cli = read("../src/cli.ts");
    const intel = read("../src/intelligence-cli.ts");
    const exp = read("../src/experience-cli.ts");
    for (const frag of ["capRenderList(picks", "capRenderField(small.baseURL", "capRenderField(String(e), 2048)"]) expect(which).toContain(frag);
    for (const frag of ["capRenderList(notables", "capRenderList(small.availableModels", "capRenderList(ids", "capRenderField(cfg.model)"]) expect(models).toContain(frag);
    for (const frag of ['boundCliText(h.profileId, "profile", "status")', 'boundCliText(laneError, "error", "status", CLI_PROSE_MAX)', 'boundCliText(s.lane, "lane", "status")']) expect(cli).toContain(frag);
    for (const frag of ["allRecs.slice(0, 100)", 'id(slot.model, "model")', 'prose(resolved.verification.command']) expect(intel).toContain(frag);
    for (const frag of ["boundedRecords(records, formatRecord)", 'prose(rec.description, "description")', "boundCliJoin(rec.evidenceRefs"]) expect(exp).toContain(frag);
    for (const [src, frag] of [
      [which, "picks.slice(0, 4).join"], [models, "notables.join"], [models, "cfg.model ??"],
      [cli, "Lanes: unavailable (${laneError})"], [intel, "for (const rec of registry.all())"],
      [exp, "records.map(formatRecord)"], [exp, "${rec.description}"],
    ] as const) expect(src).not.toContain(frag);
    // already-bounded evidence
    expect(read("../../anubis/src/capability.ts")).toContain("RENDER_ITEMS_MAX");
    expect(read("../../anubis/src/cost.ts")).toContain("RENDER_ITEMS_MAX");
    expect(read("../../anubis/src/last-run.ts")).toContain("LAST_RUN_RENDER_ITEMS_MAX");
    expect(read("../src/observability.ts")).toContain("INTELLIGENCE_RENDER_ROWS_MAX");
    expect(read("../src/routing-journal.ts")).toContain("JOURNAL_RENDER_CANDIDATES_MAX");
    expect(read("../src/provider-health.ts")).toContain("PROVIDER_HEALTH_RENDER_ROWS_MAX");
    expect(read("../src/hardware.ts")).toContain("HARDWARE_RENDER_ROWS_MAX");
  });
});
