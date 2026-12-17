// tests/doctor-status-selfcheck-feverbug.test.ts — P12.5 slice 7:
// doctor/status/selfcheck formatter prose says FeverBug sourced from
// the BRAND registry, while compat stays byte-stable: check ids,
// JSON keys/shape, exit codes, command names/flags, `ra.json` /
// `RA_*` identifiers, usage examples keep legacy `ra`, and the
// machine-greppable RA RESULT/lane/intent/prefer one-liners.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import { categoryForCheck, formatDoctorSummary, type DoctorReport } from "../src/doctor.ts";
import { formatRaStatus } from "../../anubis/src/ra-status.ts";
import { formatSelfcheck } from "../../anubis/src/selfcheck.ts";
import { formatPings } from "../../anubis/src/ping.ts";
import { formatRaWhich } from "../../anubis/src/which.ts";
import { formatLanes } from "../../anubis/src/lanes.ts";
import { formatRaModels } from "../../anubis/src/models-list.ts";
import {
  formatIntentLine,
  formatLaneLine,
  formatLastRun,
  formatPreferLine,
  formatResultLine,
  type LastRun,
} from "../../anubis/src/last-run.ts";

const P = BRAND.proseName;
const STANDALONE_RA = /\bRA\b/;
const root = join(import.meta.dir, "..", "..");
const CLI = join(root, "ra", "src", "cli.ts");
const DEAD = { OLLAMA_LAN_URL: "http://127.0.0.1:1", OLLAMA_LOCAL_URL: "http://127.0.0.1:1" };

function run(argv: string[], env: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "feverbug-doctor-"));
  try {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8",
      timeout: 60_000,
      env: { ...process.env, HOME: home, OLLAMA_API_KEY: "", ZAI_API_KEY: "", ...DEAD, ...env },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const lastRun: LastRun = {
  task: "hello",
  stages: ["thoth", "ptah"],
  models: ["qwen3.8:latest", "glm-5.2"],
  filesWritten: ["/tmp/hello.py"],
  hosts: ["251", "cloud"],
  timings: [
    { stage: "thoth", model: "qwen3.8:latest", host: "251", ms: 1000 },
    { stage: "ptah", model: "glm-5.2", host: "cloud", ms: 500 },
  ],
  intent: "build",
  ms: 1500,
  at: 1,
};

describe("P12.5 slice 7 doctor/status/selfcheck prose", () => {
  test("prose is sourced from the BRAND registry, not hardcoded", () => {
    const files: Array<[string, string]> = [
      ["ra/src/doctor.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/commands/index.ts", 'import { BRAND } from "../brand.ts"'],
      ["anubis/src/ra-status.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/selfcheck.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/ping.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/which.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/lanes.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/models-list.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/last-run.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
    ];
    for (const [rel, imp] of files) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain(imp);
      expect(src).toContain("${BRAND.proseName}");
    }
    // Small formatter modules: no hardcoded brand literal in code, and
    // the only standalone-RA code lines left are machine one-liners
    // (last-run residuals: timings/summary/show/files/warn, next slice).
    const machineOrResidual = /RA (prefer|lane|intent|RESULT|timings|summary|show|files|last-run)/;
    for (const rel of files.slice(2).map(([r]) => r)) {
      const lines = readFileSync(join(root, rel), "utf8").split("\n");
      for (const line of lines) {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) continue;
        expect(line).not.toContain('"FeverBug');
        expect(line).not.toContain("`FeverBug");
        if (STANDALONE_RA.test(line)) expect(line).toMatch(machineOrResidual);
      }
    }
    // Doctor module: no standalone RA left in code at all.
    const doctor = readFileSync(join(root, "ra/src/doctor.ts"), "utf8");
    for (const line of doctor.split("\n")) {
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) continue;
      expect(line).not.toMatch(STANDALONE_RA);
      expect(line).not.toContain("FeverBug");
    }
  });

  test("doctor summary header + grouping say FeverBug, ids/categories stable", () => {
    const checks = [
      { id: "runtime.bun", category: categoryForCheck("runtime.bun"), name: "bun installed", status: "pass" as const },
      { id: "install.ra-home", category: categoryForCheck("install.ra-home"), name: `${P} home`, status: "pass" as const },
      { id: "config.valid", category: categoryForCheck("config.valid"), name: "config valid", status: "fail" as const, fix: "run `ra config validate`" },
    ];
    const report: DoctorReport = { ok: false, version: "26961.0", exitCode: 3, checks, lines: [] };
    const out = formatDoctorSummary(report, checks);
    expect(out.startsWith(`${P} doctor v26961.0 — summary`)).toBe(true);
    expect(out).toContain("pass 2 · fail 1 · info 0 · exit 3");
    expect(out).toContain(`install.ra-home — ${P} home`);
    // Fix hint keeps the legacy command example verbatim.
    expect(out).toContain("run `ra config validate`");
    expect(out).not.toMatch(STANDALONE_RA);
    const filtered = formatDoctorSummary(report, checks.filter((c) => c.category === "config"), "config");
    expect(filtered.startsWith(`${P} doctor v26961.0 — summary (category: config)`)).toBe(true);
  });

  test("doctor CLI: FeverBug header/home/no-lane, machine line + exit code unchanged", () => {
    const r = run(["doctor"]);
    expect(r.code).toBe(4); // provider failure: dead Ollama endpoints
    expect(r.out.startsWith(`${P} doctor v`)).toBe(true);
    expect(r.out).toContain(`✓ ${P} home`);
    expect(r.out).toContain(`○ no ${P} lane yet (run ra demo or /quick)`);
    expect(r.out).toContain(`${P} ping`);
    expect(r.out).toContain("RA prefer small@down → big@down");
    expect(r.out).not.toContain("RA doctor");
    expect(r.out).not.toContain("RA home");
  });

  test("doctor --json: shape/keys/check ids unchanged, names branded, no secrets", () => {
    const r = run(["doctor", "--json"]);
    expect(r.code).toBe(4);
    const parsed = JSON.parse(r.out);
    expect(Object.keys(parsed)).toEqual(["ok", "version", "exitCode", "summary", "checks"]);
    expect(parsed.ok).toBe(false);
    expect(parsed.exitCode).toBe(4);
    const home = parsed.checks.find((c: { id: string }) => c.id === "install.ra-home");
    expect(home).toBeDefined();
    expect(home.name).toBe(`${P} home`);
    expect(home.category).toBe("runtime");
    for (const c of parsed.checks) {
      expect(Object.keys(c)).toContain("id");
      expect(Object.keys(c)).toContain("status");
    }
    expect(r.out).not.toContain("API_KEY=");
  });

  test("status formatter: FeverBug header, machine lines + legacy again verbatim", () => {
    const s = formatRaStatus({
      cwd: "/tmp/w",
      profile: "mac-weak",
      model: "ollama-cloud/glm-5.2",
      small: "ollama-lan/qwen3.8:latest",
      last: lastRun,
      usage: "No usage recorded.",
    });
    expect(s.startsWith(`${P} status`)).toBe(true);
    expect(s).toContain("RA lane planner@251 → builder@cloud");
    expect(s).toContain("RA intent build");
    expect(s).toContain("again: ra again --quick --verify");
    const empty = formatRaStatus({ cwd: "/tmp/w", last: null, usage: "No usage recorded." });
    expect(empty.startsWith(`${P} status`)).toBe(true);
    expect(empty).toContain(`No previous ${P} full-dev run.`);
    expect(formatLastRun(null)).toBe(`No previous ${P} full-dev run.`);
  });

  test("selfcheck (dead endpoints): FeverBug sections + verdict, prefer lines machine-stable", async () => {
    const { ok, text } = await formatSelfcheck(
      { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" },
      { ...DEAD },
    );
    expect(ok).toBe(false);
    for (const header of [`${P} ping`, `${P} which`, `${P} lanes`, `${P} models`, `${P} selfcheck FAIL — no small Ollama`]) {
      expect(text).toContain(header);
    }
    expect(text).toContain("RA prefer ");
    expect(text).not.toContain("RA selfcheck");
    expect(text).not.toContain("RA ping");
  });

  test("section formatters: FeverBug headers, hostile huge input does not break them", async () => {
    const pings = formatPings(
      [{ name: "local", url: "http://127.0.0.1:1", ok: false, ms: 1, error: "down" }],
      "ollama-lan/qwen3.8:latest",
    );
    expect(pings.startsWith(`${P} ping`)).toBe(true);
    expect(pings).toContain("RA prefer small@down → big@down");

    const huge = "x".repeat(10_000);
    const lanes = formatLanes({ model: huge, small_model: huge }, { ...DEAD });
    expect(lanes.startsWith(`${P} lanes`)).toBe(true);
    expect(lanes).toContain("RA prefer small@");

    const which = await formatRaWhich({ ...DEAD });
    expect(which.startsWith(`${P} which`)).toBe(true);
    expect(which).toContain("small → unreachable");

    const models = await formatRaModels({}, { ...DEAD });
    expect(models.startsWith(`${P} models`)).toBe(true);
    expect(models).toContain("RA prefer small@? → big@down");
  });

  test("machine one-liners byte-stable; hostile CLI args keep exit 2 + legacy usage", () => {
    expect(formatLaneLine(lastRun)).toBe("RA lane planner@251 → builder@cloud");
    expect(formatIntentLine(lastRun)).toBe("RA intent build");
    expect(formatPreferLine(lastRun)).toStartWith("RA prefer ");
    expect(formatResultLine(lastRun)).toStartWith("RA RESULT status=");

    const badCategory = run(["doctor", "--category", "bogus"]);
    expect(badCategory.code).toBe(2);
    expect(badCategory.err).toContain("ra doctor: unknown --category 'bogus'");

    const stray = run(["selfcheck", "extra"]);
    expect(stray.code).toBe(2);

    const hugeCwd = run(["status", "--cwd", "/" + "y".repeat(5000)]);
    expect(hugeCwd.code).toBe(0);
    expect(hugeCwd.out.startsWith(`${P} status`)).toBe(true);
  });
});
