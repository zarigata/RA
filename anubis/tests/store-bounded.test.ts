// W1-m residual (2026-12-21): anubis ~/.ra stores + .env bounded reads.
// Pre-fix proof: fifo quota.json blocked quotaHealth (timeout 124);
// 60 MB latency.json cost 2.0 s / 396 MB RSS. Oversize-but-valid JSON
// must now take each store's existing corrupt/fresh path, normal
// files byte-identical behaviour.
import { describe, expect, test, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv, ENV_FILE_MAX_BYTES } from "../src/env.ts";
import { latencyFor, recordLatency, LATENCY_STORE_MAX_BYTES } from "../src/latency.ts";
import { exhaustedUntil, markExhausted, QUOTA_STORE_MAX_BYTES } from "../src/quota.ts";
import { loadUsageJson, USAGE_LEDGER_MAX_BYTES } from "../src/cost.ts";
import { LAST_RUN_MAX_BYTES } from "../src/last-run.ts";
import { HISTORY_TAIL_MAX_BYTES } from "../src/history.ts";
import { BudgetLedger, BUDGET_LEDGER_MAX_BYTES } from "../src/provider-gateway.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-store-bounded-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  delete process.env.RA_QUOTA_PATH;
  delete process.env.RA_LATENCY_PATH;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const pad = (n: number) => "x".repeat(n);

describe("anubis store bounded reads", () => {
  test("quota: normal preserved, oversize-valid refused to fresh", () => {
    const p = join(tmp(), "quota.json");
    process.env.RA_QUOTA_PATH = p;
    markExhausted("prov", "429", Date.now() + 60_000);
    expect(exhaustedUntil("prov")).not.toBeNull();
    writeFileSync(p, JSON.stringify({ prov: { until: Date.now() + 60_000, reason: pad(QUOTA_STORE_MAX_BYTES), hits: 1 } }));
    expect(exhaustedUntil("prov")).toBeNull();
  });

  test("latency: normal preserved, oversize-valid refused to fresh", () => {
    const p = join(tmp(), "latency.json");
    process.env.RA_LATENCY_PATH = p;
    recordLatency("local", 100);
    expect(latencyFor("local")).toBe(100);
    writeFileSync(p, JSON.stringify({ local: [100], pad: pad(LATENCY_STORE_MAX_BYTES) }));
    expect(latencyFor("local")).toBeNull();
  });

  test("env: normal parsed, oversize ignored whole (no partial secrets)", () => {
    const d = tmp();
    delete process.env.RA_BOUNDED_TEST_KEY;
    writeFileSync(join(d, ".env"), "RA_BOUNDED_TEST_KEY=hello\n");
    expect(loadEnv(d).RA_BOUNDED_TEST_KEY).toBe("hello");
    delete process.env.RA_BOUNDED_TEST_KEY;
    writeFileSync(join(d, ".env"), `RA_BOUNDED_TEST_KEY=secret\n#${pad(ENV_FILE_MAX_BYTES)}\n`);
    expect(loadEnv(d).RA_BOUNDED_TEST_KEY).toBeUndefined();
    expect(process.env.RA_BOUNDED_TEST_KEY).toBeUndefined();
  });

  test("env entry bounds: junk dir reads no file, never throws (W1-m 1246Z)", () => {
    for (const junk of [Symbol("x"), 123, null, "", "x".repeat(5000), "a\0b", { toString: () => { throw new Error("boom"); } }]) {
      const out = loadEnv(junk as never);
      expect(typeof out).toBe("object");
      expect(out.RA_BOUNDED_TEST_KEY).toBeUndefined();
    }
  });

  test("env entry bounds: malformed keys never pollute env/process.env", () => {
    const d = tmp();
    for (const k of ["RA_ENV_OK_1246", "RA_ENV_EXP_1246", "RA_ENV_BOM_1246"]) delete process.env[k];
    writeFileSync(join(d, ".env"), [
      "=empty", "__proto__=polluted", "constructor=ctor", "BAD KEY=spaced",
      `${"A".repeat(5000)}=huge`, "RA_ENV_NUL_1246=a\0b",
      "export RA_ENV_EXP_1246=exp", "RA_ENV_OK_1246=hello",
    ].join("\n"));
    const out = loadEnv(d);
    expect(out.RA_ENV_OK_1246).toBe("hello");
    expect(out.RA_ENV_EXP_1246).toBe("exp");
    expect(out[""]).toBeUndefined();
    expect(out["BAD KEY"]).toBeUndefined();
    expect(Object.hasOwn(out, "__proto__")).toBe(false);
    expect(out.RA_ENV_NUL_1246).toBeUndefined();
    expect(process.env["BAD KEY"]).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    delete process.env.RA_ENV_OK_1246; delete process.env.RA_ENV_EXP_1246;
  });

  test("env entry bounds: BOM + quoted + exported-wins byte-identical normal", () => {
    const d = tmp();
    delete process.env.RA_ENV_BOM_1246;
    process.env.RA_ENV_WINS_1246 = "exported";
    writeFileSync(join(d, ".env"), "\uFEFFRA_ENV_BOM_1246=\"quoted val\"\nRA_ENV_WINS_1246=file\n# comment\nNOEQUALS\n");
    const out = loadEnv(d);
    expect(out.RA_ENV_BOM_1246).toBe("quoted val");
    expect(out.RA_ENV_WINS_1246).toBe("exported");
    delete process.env.RA_ENV_BOM_1246; delete process.env.RA_ENV_WINS_1246;
  });

  test("usage ledger: normal loads, oversize-valid backed up + fresh", () => {
    const d = tmp();
    const p = join(d, "usage.json");
    writeFileSync(p, JSON.stringify({ m: { model: "m", inputTokens: 5, outputTokens: 2 } }));
    expect(loadUsageJson(p).m?.inputTokens).toBe(5);
    writeFileSync(p, JSON.stringify({ m: { model: pad(USAGE_LEDGER_MAX_BYTES), inputTokens: 5, outputTokens: 2 } }));
    expect(loadUsageJson(p)).toEqual({});
    expect(readdirSync(d).some((f) => f.includes(".corrupt-"))).toBe(true);
  });

  test("budget ledger: oversize-valid backed up + fresh, no throw", () => {
    const d = tmp();
    const p = join(d, "budgets.json");
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const spend = { usd: 1, tokens: 1, calls: 1 };
    writeFileSync(p, JSON.stringify({ version: 1, day: { date: day, ...spend }, month: { month, ...spend }, pad: pad(BUDGET_LEDGER_MAX_BYTES) }));
    expect(() => new BudgetLedger(p)).not.toThrow();
    expect(existsSync(p)).toBe(false); // renamed to .corrupt-* backup
    expect(readdirSync(d).some((f) => f.includes(".corrupt-"))).toBe(true);
  });

  test("history + last-run: bounded tail/head, oversize refused", () => {
    // homedir() is fixed at process start: run in a subprocess with
    // HOME pointed at the fixture store.
    const home = tmp();
    mkdirSync(join(home, ".ra"), { recursive: true });
    const run = { task: "t", stages: ["s"], models: ["m"], filesWritten: [] as string[], at: Date.now() };
    const line = JSON.stringify(run) + "\n";
    writeFileSync(join(home, ".ra", "history.jsonl"), line.repeat(Math.ceil(HISTORY_TAIL_MAX_BYTES / line.length) + 10));
    writeFileSync(join(home, ".ra", "last-run.json"), JSON.stringify({ ...run, task: pad(LAST_RUN_MAX_BYTES) }));
    const art = join(home, "big.txt");
    writeFileSync(art, "a".repeat(5_000_000));
    const histSrc = join(import.meta.dir, "..", "src", "history.ts");
    const lastSrc = join(import.meta.dir, "..", "src", "last-run.ts");
    const code = `
      const h = await import(${JSON.stringify(histSrc)});
      const l = await import(${JSON.stringify(lastSrc)});
      const hist = h.loadHistory(10);
      const run = ${JSON.stringify(run)};
      console.log(JSON.stringify({
        histLen: hist.length, histTask: hist[0]?.task,
        lastRun: l.loadLastRun(),
        shownLen: l.formatShow({ ...run, filesWritten: [${JSON.stringify(art)}] }).length,
        shownTrunc: l.formatShow({ ...run, filesWritten: [${JSON.stringify(art)}] }).includes("(truncated)"),
        missing: l.formatShow({ ...run, filesWritten: [${JSON.stringify(join(home, "nope"))}] }),
      }));`;
    const r = spawnSync("bun", ["-e", code], { env: { ...process.env, HOME: home }, timeout: 15_000, encoding: "utf8" });
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
    expect(out.histLen).toBe(10);
    expect(out.histTask).toBe("t");
    expect(out.lastRun).toBeNull();
    expect(out.shownTrunc).toBe(true);
    expect(out.shownLen).toBeLessThan(6_000);
    expect(out.missing).toContain("missing");
  });

  test("fifo quota store refuses fast in a subprocess (pre-fix: hung)", () => {
    const d = tmp();
    const fifo = join(d, "quota.json");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const src = join(import.meta.dir, "..", "src", "quota.ts");
    const r = spawnSync("bun", ["-e", `import(${JSON.stringify(src)}).then(m=>console.log(JSON.stringify(m.quotaHealth())))`], {
      env: { ...process.env, RA_QUOTA_PATH: fifo },
      timeout: 10_000,
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("[]");
  });
});
