// tests/front-door-misc.test.ts — P8 W1 majors/minors pins:
// output-schema validator (B4), QUESTION + background bash + LSP
// nav (M9/M10), config overrides + schema drift (M6), per-host
// network decisions (M5), steer mailbox (M8), completions incl.
// PowerShell (m1), table alignment + error hints (polish),
// unexecutable-rate wiring (bench summary + Board trend).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOutputSchema, extractJsonAnswer, validateAgainstSchema } from "../src/output-schema.ts";
import { applyConfigOverrides, buildConfigSchema, parseConfigOverrides } from "../src/config-cli.ts";
import { hostNetworkDecision, sandboxPlatformNote } from "../src/sandbox.ts";
import { drainSteer, resumeSubagentTask, sendSteer } from "../src/steer.ts";
import { generateCompletions } from "../src/completions.ts";
import { formatTable } from "../src/table.ts";
import { hintForError } from "../src/exit-codes.ts";
import { scoreRows } from "../src/bench/run.ts";
import { readBenchTrends } from "../src/server/web.ts";
import { listBgJobs, parseDuckDuckGoLite, resetBgJobs, toolBashBackground, toolBashPoll, toolLspNav } from "../src/tools/index.ts";

describe("output schema (B4)", () => {
  const schema = {
    type: "object",
    required: ["answer"],
    properties: { answer: { type: "number", minimum: 0 }, tags: { type: "array", items: { type: "string" } } },
    additionalProperties: false,
  };

  test("validator accepts conforming, names violating paths", () => {
    expect(validateAgainstSchema({ answer: 3 }, schema)).toEqual([]);
    const bad = validateAgainstSchema({ answer: "x", extra: 1 }, schema);
    expect(bad.map((v) => v.path)).toContain("$.answer");
    expect(bad.map((v) => v.path)).toContain("$.extra");
    expect(validateAgainstSchema({}, schema).map((v) => v.path)).toContain("$.answer");
    expect(validateAgainstSchema({ answer: -1 }, schema).length).toBeGreaterThan(0);
  });

  test("extractJsonAnswer finds fenced and bare JSON", () => {
    expect(extractJsonAnswer('prose\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonAnswer('{"a":2}')).toEqual({ a: 2 });
    expect(extractJsonAnswer("no json here")).toBeNull();
    const check = checkOutputSchema('```json\n{"answer": 5}\n```', schema);
    expect(check.ok).toBe(true);
    expect(checkOutputSchema("plain text", schema).ok).toBe(false);
  });
});

describe("config overrides + schema (M6)", () => {
  test("dotted overrides coerce and refuse secret-shaped keys", () => {
    const cfg = applyConfigOverrides({ model: "a/b" } as never, parseConfigOverrides(["permission.tool.bash=ask", "effort=high", "budget.session_usd=2.5"]));
    expect((cfg as { permission?: { tool?: { bash?: string } } }).permission?.tool?.bash).toBe("ask");
    expect((cfg as { effort?: string }).effort).toBe("high");
    expect(() => applyConfigOverrides({} as never, parseConfigOverrides(["provider.x.apiKey=secret"]))).toThrow();
    expect(() => parseConfigOverrides(["noequals"])).toThrow();
  });

  test("docs/ra.schema.json matches buildConfigSchema (no drift)", () => {
    const onDisk = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "docs", "ra.schema.json"), "utf-8"));
    expect(onDisk).toEqual(buildConfigSchema());
  });
});

describe("per-host network + platform disclosure (M5)", () => {
  test("allowlist: exact and wildcard hosts pass, others need approval", () => {
    expect(hostNetworkDecision({ network: "allow" }, "anything.example")).toBe("allow");
    expect(hostNetworkDecision({ network: "deny", hosts: ["docs.example.com"] }, "docs.example.com")).toBe("allow");
    expect(hostNetworkDecision({ network: "deny", hosts: ["*.example.com"] }, "api.example.com")).toBe("allow");
    expect(hostNetworkDecision({ network: "deny", hosts: ["docs.example.com"] }, "evil.example")).toBe("approve");
    expect(hostNetworkDecision({ mode: "off" }, "x.example")).toBe("allow");
  });

  test("Windows disclosure names the consent requirement", () => {
    expect(sandboxPlatformNote("win32")).toContain("allow_unsandboxed");
    expect(sandboxPlatformNote("linux")).toContain("outside the sandbox");
  });
});

describe("steer mailbox + resume (M8)", () => {
  test("notes drain exactly once; resume prompt carries prior output", () => {
    const key = `test-${Date.now()}`;
    sendSteer(key, "focus on the parser");
    sendSteer(key, "skip the docs");
    expect(drainSteer(key)).toEqual(["focus on the parser", "skip the docs"]);
    expect(drainSteer(key)).toEqual([]);
    const prompt = resumeSubagentTask("ptah", "fix parser", "did half", "finish it");
    expect(prompt).toContain("did half");
    expect(prompt).toContain("finish it");
  });
});

describe("completions + tables + hints (polish)", () => {
  test("PowerShell completions cover commands and flags", () => {
    const ps = generateCompletions("powershell");
    expect(ps).toContain("Register-ArgumentCompleter");
    expect(ps).toContain("'run'");
    expect(ps).toContain("--max-budget-usd");
    expect(generateCompletions("bash")).toContain("session");
    expect(generateCompletions("tcsh")).toBeNull();
  });

  test("formatTable aligns columns", () => {
    const out = formatTable(["ID", "MSGS"], [["a", "1"], ["longer-id", "22"]]);
    const lines = out.split("\n");
    expect(lines[0]!.indexOf("MSGS")).toBe(lines[1]!.indexOf("1"));
    expect(lines[2]).toContain("longer-id  22");
  });

  test("hintForError: every class ends with a next step, no double hints", () => {
    expect(hintForError(new Error("boom"))).toContain("Next:");
    expect(hintForError(new Error("bad flag. Usage: ra run"))).toBe("");
  });
});

describe("unexecutable-rate wiring", () => {
  test("scoreRows carries the row-level proxy beside pass@1", () => {
    const rows = [
      { profileId: "p1", taskId: "t1", pass: true },
      { profileId: "p1", taskId: "t2", pass: false, failureClass: "tool-call-malformed" },
      { profileId: "p1", taskId: "t3", pass: false, failureClass: "provider-error" },
    ] as never[];
    const [score] = scoreRows(rows);
    expect(score!.unexecutable.total).toBe(2);
    expect(score!.unexecutable.failed).toBe(1);
    expect(score!.unexecutable.rate).toBe(0.5);
  });

  test("scoreRows reports the exact call-level rate from planted counters; unmeasured rows stay null, never 0", () => {
    const rows = [
      { profileId: "p1", taskId: "t1", pass: true, toolCallAttempts: 10, toolCallFailures: 2 },
      { profileId: "p1", taskId: "t2", pass: false, failureClass: "tool-call-malformed", toolCallAttempts: 5, toolCallFailures: 1 },
      // Recorded/legacy row: no counters — excluded from the exact rate.
      { profileId: "p1", taskId: "t3", pass: true },
      { profileId: "p2", taskId: "t1", pass: true },
    ] as never[];
    const scores = scoreRows(rows);
    const p1 = scores.find((s) => s.profileId === "p1")!;
    expect(p1.unexecutableExact).toEqual({ total: 15, failed: 3, rate: 0.2 });
    // Proxy still computed over all clean rows beside it.
    expect(p1.unexecutable.rate).toBeCloseTo(1 / 3);
    const p2 = scores.find((s) => s.profileId === "p2")!;
    expect(p2.unexecutableExact).toEqual({ total: 0, failed: 0, rate: null });
  });

  test("Board trend prefers the exact rate and labels it; legacy summaries stay proxy", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-trend-exact-"));
    try {
      const runs = join(dir, "benchmarks", "runs");
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(
        join(runs, "bench-exact-summary.json"),
        JSON.stringify({
          runId: "bench-exact",
          date: "2026-12-09",
          suite: "tb",
          live: true,
          scores: [
            { profileId: "p1", passAt1: 0.5, medianTokens: 1000, unexecutable: { total: 4, failed: 1, rate: 0.25 }, unexecutableExact: { total: 20, failed: 1, rate: 0.05 } },
            { profileId: "p2", passAt1: 0.5, medianTokens: 1000, unexecutable: { total: 4, failed: 2, rate: 0.5 } },
          ],
        }),
        "utf-8",
      );
      const trends = readBenchTrends(dir);
      expect(trends.get("p1")?.[0]?.unexecutableRate).toBe(0.05);
      expect(trends.get("p1")?.[0]?.unexecutableExact).toBe(true);
      expect(trends.get("p2")?.[0]?.unexecutableRate).toBe(0.5);
      expect(trends.get("p2")?.[0]?.unexecutableExact).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Board trend reads unexecutableRate from bench summaries", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-trend-"));
    try {
      const runs = join(dir, "benchmarks", "runs");
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(
        join(runs, "bench-test-summary.json"),
        JSON.stringify({
          runId: "bench-test",
          date: "2026-12-09",
          suite: "tb",
          live: true,
          scores: [{ profileId: "p1", passAt1: 0.5, medianTokens: 1000, unexecutable: { total: 4, failed: 1, rate: 0.25 } }],
        }),
        "utf-8",
      );
      const trends = readBenchTrends(dir);
      expect(trends.get("p1")?.[0]?.unexecutableRate).toBe(0.25);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("background bash + LSP fallback + websearch parse (M9/M10)", () => {
  test("bg job completes and polls with output + exit code", async () => {
    resetBgJobs();
    const dir = mkdtempSync(join(tmpdir(), "ra-bg-"));
    try {
      const started = await toolBashBackground({ cwd: dir }, "echo bg-hello");
      expect(started).toContain("bg-");
      const id = started.match(/bg-\d+/)![0];
      let out = "";
      for (let i = 0; i < 50; i++) {
        out = toolBashPoll(id);
        if (out.includes("exit")) break;
        await Bun.sleep(100);
      }
      expect(out).toContain("bg-hello");
      expect(out).toContain("exit 0");
      expect(listBgJobs().length).toBe(1);
      expect(toolBashPoll("bg-999")).toContain("unknown");
      // Kill semantics: a long job can be killed and reports it.
      const slow = await toolBashBackground({ cwd: dir }, "sleep 30");
      const slowId = /bg-\d+/.exec(slow)?.[0] ?? "";
      expect(toolBashPoll(slowId, "kill")).toContain("Killed background job");
    } finally {
      resetBgJobs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("LSP nav falls back to a labelled outline/grep result without a server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-lsp-"));
    try {
      writeFileSync(join(dir, "a.ts"), "export function targetFn() { return 1; }\nconst x = targetFn();\n", "utf-8");
      const out = await toolLspNav({ cwd: dir }, "definition", "a.ts", "targetFn");
      expect(out).toContain("targetFn");
      expect(out.toLowerCase()).toMatch(/fallback|outline|grep|lsp/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DuckDuckGo-lite parser extracts result links", () => {
    const html = '<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs" class="result-link">Example Docs</a><td class="result-snippet">The docs.</td>';
    const results = parseDuckDuckGoLite(html);
    expect(results.length).toBe(1);
    expect(results[0]!.url).toBe("https://example.com/docs");
    expect(results[0]!.title).toContain("Example Docs");
  });
});
