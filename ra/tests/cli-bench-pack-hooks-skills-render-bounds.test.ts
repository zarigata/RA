// W1-m residual: cli.ts bench/pack/hooks/skills inline joins +
// listing renders. Hostile shape: 5,000 disk/config rows x 100K
// fields rendered whole uncapped pre-fix.
import { describe, expect, test } from "bun:test";
import {
  boundCliJoin, formatBenchCoderPlanCli, formatBenchControlsCliList,
  formatBenchHarvestCli, formatBenchLivePlanCli, formatBenchOwnworkPlanCli,
  formatBenchSummaryCli, formatBenchTaskCliList, formatBenchTransitionsCli,
  formatHooksListCli, formatHooksTestCli, formatPackInitCli,
  formatPackListCli, formatPackProofInventoryCli, formatPackShowCli,
  formatPackValidateCli, formatSkillShowCli, formatSkillsListCli,
} from "../src/cli-output.ts";
import { readFileSync } from "node:fs";

const H = "x".repeat(100_000);
const many = <T,>(v: T) => Array.from({ length: 5_000 }, () => v);

describe("cli bench/pack/hooks/skills bounds", () => {
  test("bench listings capped, normal byte-identical", () => {
    expect(formatBenchTaskCliList([{ meta: { suite: "tb", id: "t1", difficulty: "easy", title: "Fix it" } }]))
      .toBe(`tb/${"t1".padEnd(24)} ${"easy".padEnd(7)} Fix it`);
    const tasks = formatBenchTaskCliList(many({ meta: { suite: H, id: H, difficulty: H, title: H } }));
    expect(tasks.split("\n")).toHaveLength(101);
    expect(tasks).toContain("more omitted in bench list render");
    expect(formatBenchControlsCliList([{ ok: true, suite: "tb", taskId: "t1", detail: "ok" }]))
      .toBe("OK   tb/t1 — ok\ncontrols: 1/1 ok");
    const controls = formatBenchControlsCliList(many({ ok: false, suite: H, taskId: H, detail: H }));
    expect(controls.split("\n")).toHaveLength(102);
    expect(controls).toContain("controls: 0/5000 ok");
    expect(formatBenchHarvestCli("/r", { considered: 2, kept: [{ id: "a", commit: "1234567890", subject: "s" }], dropped: [{ commit: "abcdef1234", reason: "no" }] }))
      .toBe("harvest from /r: 2 candidates considered\n  KEPT a 12345678 — s\n  dropped abcdef12 — no");
    const harvest = formatBenchHarvestCli("/r", { considered: 5000, kept: many({ id: H, commit: H, subject: H }), dropped: many({ commit: H, reason: H }) });
    expect(harvest.length).toBeLessThan(600_000);
    expect(harvest).toContain("more omitted in bench harvest render");
    expect(formatBenchOwnworkPlanCli([{ meta: { id: "a", difficulty: "hard", title: "T", provenance: { commit: "1234567890" } } }]))
      .toContain("  a [hard] T ← 12345678");
    expect(formatBenchOwnworkPlanCli(many({ meta: { id: H, difficulty: H, title: H, provenance: { commit: H } } })))
      .toContain("more omitted in bench plan render");
    const cell = { suite: "tb", profileId: "qwen", tasks: 3, runs: 2, estTokens: 1000, command: "ra bench run" };
    expect(formatBenchLivePlanCli({ scaffoldVersion: "v1", cells: [cell], totalEstTokens: 1000, instructions: ["go"] }))
      .toBe(`Live bench plan (scaffold v1) — 1 cells, est. 1,000 tokens total\ntb ${"qwen".padEnd(22)} 3 tasks × 2 runs · est 1,000 tok · ra bench run\n\n- go`);
    const coder = formatBenchCoderPlanCli({ scaffoldVersion: H, cells: many({ ...cell, profileId: H, command: H }), coderProfileIds: many(H), totalEstTokens: 1, instructions: many(H) });
    expect(coder).toContain("more profiles omitted in bench plan render");
    expect(coder.length).toBeLessThan(700_000);
    const summary = formatBenchSummaryCli({ runId: "r1", suite: "tb", model: "m", live: false, scaffoldVersion: "v1", date: "2026-12-22", scores: [{ profileId: "qwen", passAt1: 0.5, runsPerTask: 3, passAtK: 0.75, unexecutable: { rate: 0.1, failed: 1, total: 10 }, medianTokens: 100, medianWallMs: 200, totalCostUsd: 0.123456 }] }, {});
    expect(summary).toContain("pass@1 50.0% · pass@3 75.0% · unexec 10.0% (1/10 rows, proxy) · median 100 tok / 200ms · $0.1235");
    expect(formatBenchSummaryCli({ runId: H, scores: many({ profileId: H }) }, {})).toContain("more omitted in bench summary render");
    expect(formatBenchTransitionsCli([{ profileId: "qwen", tuned: true, reason: "earned" }], ["qwen"]))
      .toBe("  tuned[qwen]: YES — earned\ntuned profiles: qwen");
    expect(formatBenchTransitionsCli(many({ profileId: H, tuned: false, reason: H }), many(H)))
      .toContain("more profiles omitted in bench summary render");
    expect(boundCliJoin(many(H), "bench manifest", "; ", "errors", 2048)).toContain("more errors omitted in bench manifest render");
    expect(boundCliJoin(["a", "b"], "x")).toBe("a, b");
    expect(boundCliJoin(null, "x")).toBe("");
  });

  test("pack/hooks listings capped, normal byte-identical", () => {
    expect(formatPackListCli([{ name: "mmorpg", root: "/r", languages: ["ts"], tools: 2, readTools: 1, scopedSuites: 3, battery: "full", inventoryItems: 4 }], []))
      .toBe("mmorpg  /r  [ts]  tools 2 (1 read) · scoped suites 3 · battery full · inventory 4");
    const packs = formatPackListCli(many({ name: H, root: H, languages: many(H), tools: 1, readTools: 1, scopedSuites: 1, battery: H, inventoryItems: 1 }), many({ file: H, errors: many(H) }));
    expect(packs).toContain("more omitted in pack list render");
    expect(packs.length).toBeLessThan(4_000_000);
    expect(formatPackInitCli({ name: "p", packPath: "/p.json", raMdPath: "/RA.md", languages: [], tools: 1, scopedSuites: ["a"], inventoryItems: 2, notes: ["n"] }))
      .toBe("pack init: p scaffolded\npack: /p.json\nbrief: /RA.md\nlanguages: unrecognised · tools 1 · scoped suites a · inventory items 2\nnotes:\n- n");
    expect(formatPackShowCli({ name: "p", version: "1", description: "d", tools: [{ name: "t", class: "read" }], suites: { scoped: [{ name: "a" }], battery: { name: "full" } } }, "/r", ["t"]))
      .toBe("p v1 — d\nroot: /r\ntools: t(read)\nscoped suites: a\nbattery: full\nread-only legion tools: t");
    expect(formatPackShowCli({ name: H, version: H, description: H, tools: many({ name: H, class: H }), suites: { scoped: many({ name: H }), battery: { name: H } } }, H, many(H)))
      .toContain("more tools omitted in pack show render");
    expect(formatPackValidateCli(true, [{ name: "p" }], [])).toBe("pack validate: p valid");
    expect(formatPackValidateCli(false, [], [{ file: "p.json", errors: ["bad"] }], "p"))
      .toBe("pack validate FAILED:\np.json: bad\nunknown pack 'p' (fix: ra pack list shows known packs)");
    expect(formatPackProofInventoryCli([{ label: "suites", count: 1234 }, { label: "x", count: null }])).toBe("suites 1,234");
    expect(formatPackProofInventoryCli(many({ label: H, count: 1 }))).toContain("more inventory items omitted in pack proof render");

    expect(formatHooksListCli([])).toBe("no hooks declared (add a `hooks` array to ra.json — see docs/HOOKS.md)");
    expect(formatHooksListCli([{ name: "h", event: "PreEdit", matcher: "*", mode: "enforce", blocking: true, timeoutMs: 500, command: "echo hi", source: "config" }]))
      .toBe("h  PreEdit  [*]  blocking  500ms  echo hi  (config)");
    const hooks = formatHooksListCli(many({ name: H, event: H, matcher: H, mode: "shadow", blocking: false, timeoutMs: 1, command: H, source: H }));
    expect(hooks.split("\n")).toHaveLength(101);
    expect(hooks).toContain("more omitted in hooks list render");
    expect(formatHooksTestCli({ firings: [], blocked: false }, "PreEdit", "bash")).toBe("no hooks match PreEdit for tool 'bash' — allowed");
    expect(formatHooksTestCli({ firings: [{ hook: "h", source: "config", action: "allow", ms: 3 }], blocked: false }, "PreEdit", "bash"))
      .toBe("h (config): allow [3ms]\ndecision: allowed");
    expect(formatHooksTestCli({ firings: many({ hook: H, source: H, action: H, reason: H, annotation: H, ms: 1 }), blocked: true, blockedBy: H }, "PreEdit", "bash"))
      .toContain("more omitted in hooks test render");
  });

  test("skills listings capped, normal byte-identical, body whole", () => {
    const usage = new Map([["a", { total: 2, lastAt: "2026-12-22T00:00:00Z" }]]);
    expect(formatSkillsListCli("FeverBug", [{ name: "a", source: "bundled", description: "does x" }], [], usage))
      .toBe("bundled skills (1):\n  a — does x\n    used 2 times (last 2026-12-22)");
    expect(formatSkillsListCli("FeverBug", [], [], new Map()))
      .toBe("no skills found (bundled ra/skills, ~/.ra/skills, or .ra/skills in this project)");
    const skill = { name: H, source: "user", description: H, whenToUse: H, imported: { source: H, finalUrl: H + "y", importedAt: H, scripts: many(H), tampered: many(H) } };
    const list = formatSkillsListCli("FeverBug", many(skill), many({ name: H, source: H, problem: H, path: H }), new Map());
    expect(list).toContain("more omitted in skills list render");
    expect(list).toContain("more scripts omitted in skills list render");
    expect(list.length).toBeLessThan(4_000_000);
    expect(formatSkillShowCli({ name: "a", source: "bundled", description: "d", path: "/a.md", body: "BODY" }, null, "FeverBug"))
      .toBe("a [bundled] — d\npath: /a.md\nused: never yet\n\nBODY");
    const show = formatSkillShowCli({ name: H, source: H, description: H, path: H, whenToUse: H, body: "BODY", imported: { source: H, importedAt: H, scripts: many(H), tampered: many(H) } }, null, "FeverBug");
    expect(show).toContain("more scripts omitted in skills show render");
    expect(show.endsWith("\n\nBODY")).toBe(true);
  });

  test("cli.ts wires bounded formatters (source pin)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    for (const fn of ["formatBenchTaskCliList(flat)", "formatBenchControlsCliList(controls)",
      "formatBenchHarvestCli(repo, result)", "formatBenchCoderPlanCli(plan)", "formatBenchLivePlanCli(plan)",
      "formatBenchSummaryCli(summary, store.tuned)", "formatPackListCli(rows, failures)",
      "formatPackShowCli(pack, out.resolvedRoot, out.readOnlyLegionTools)", "formatHooksListCli(rows)",
      "formatHooksTestCli(outcome, event, toolName)",
      "formatSkillsListCli(APP_NAME, skills, diagnostics, usageReport.counts)",
      "formatSkillShowCli(skill, u, BRAND.proseName)"]) {
      expect(cli).toContain(fn);
    }
    expect(cli).not.toContain("flat.map((t) => `${t.meta.suite}");
    expect(cli).not.toContain("skills.map((s) => s.name).join");
    expect(cli).not.toContain("allErrors.join");
  });
});
