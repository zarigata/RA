import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveIntelligence } from "../src/intelligence-config.ts";
import {
  runTribunal,
  TRIBUNAL_JOURNAL_FINDING_MAX_CHARS,
  TRIBUNAL_JOURNAL_FINDINGS_MAX,
  type FileDiff,
} from "../src/tribunal.ts";
import {
  formatJournalRecord,
  JOURNAL_RENDER_FINDINGS_MAX,
  JOURNAL_RENDER_ITEM_MAX_CHARS,
  type RoutingJournalRecord,
} from "../src/routing-journal.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// W1-m residual (named 2026-12-21 2016Z): journal tribunal
// findings retention — both journal appends embedded every
// finding whole (detail embeds the file path whole, file count
// unbounded), so one record could exceed the journal's own
// 8 MiB trim ceiling / 4 MiB read tail and be cut mid-record
// on read. Proven live on 8c4870c: 2,000 files x 4,000-char
// paths = 8,117,693-char journal line. Mocked/offline only.

function config(verification: Record<string, unknown> = {}): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: "http://localhost:9/v1" } } },
    capability_router: { enabled: false },
    intelligence: {
      mode: "hybrid",
      tiers: { horus: { model: "fakelan/tiny" }, thoth: { model: "fakelan/big" } },
      cloud: { authorized: true },
      verification: { command: "test -f fixed.txt", ...verification },
    },
  } as RaConfig;
}

async function run(over: {
  diff: FileDiff[];
  builderModel?: string;
  diffSource?: string;
  verification?: Record<string, unknown>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "ra-trib-journal-bounds-"));
  const records: RoutingJournalRecord[] = [];
  try {
    writeFileSync(join(dir, "fixed.txt"), "ok");
    const verdict = await runTribunal({
      cwd: dir,
      resolved: resolveIntelligence(config(over.verification)),
      builderModel: over.builderModel ?? "fakelan/tiny",
      taskSummary: "change",
      diff: over.diff,
      diffSource: over.diffSource,
      journal: { append: (r: RoutingJournalRecord) => { records.push(r); return r; } } as never,
    });
    return { verdict, records };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const file = (path: string, addedLines: string[], removedLines: string[] = []): FileDiff =>
  ({ path, before: null, after: addedLines.join("\n"), addedLines, removedLines });

describe("tribunal journal retention bounds", () => {
  test("normal record byte-identical to pre-bound output", async () => {
    const { records } = await run({ diff: [file("a.ts", ["debugger;"])] });
    expect(records.length).toBe(1);
    const rec = records[0]!;
    expect(rec.kind).toBe("tribunal");
    expect(rec.reason).toBe(
      "tribunal FAIL: code=fail · testing=pass · security=pass · formal=insufficient-evidence · visual=not-applicable " +
      "(builder fakelan/tiny judged independently; diff: 1 files +1 -0 via explicit diff)",
    );
    expect(rec.tribunal!.builderModel).toBe("fakelan/tiny");
    expect(rec.tribunal!.roles[0]).toEqual({
      role: "code",
      status: "fail",
      findings: ["debugger-statement: debugger statement added in a.ts"],
    });
  });

  test("huge diff: journal line bounded, verdict keeps every finding", async () => {
    const diff = Array.from({ length: 2000 }, (_, i) =>
      file(`${"p".repeat(4000)}-${i}.ts`, ["debugger;"]));
    const { verdict, records } = await run({ diff });
    expect(verdict.roles[0]!.findings.length).toBe(2001);
    const line = JSON.stringify(records[0]);
    expect(line.length).toBeLessThan(32_768);
    const code = records[0]!.tribunal!.roles[0]!;
    expect(code.findings.length).toBe(TRIBUNAL_JOURNAL_FINDINGS_MAX + 1);
    expect(code.findings[0]).toContain("truncated in journal retention:");
    expect(code.findings[0]).toContain("exceeds the 512-char cap");
    expect(code.findings.at(-1)).toContain("more finding(s) omitted");
    expect(code.findings.at(-1)).toContain("full verdict in the run record");
  });

  test("blocks retained before warns: late block never hidden by warn flood", async () => {
    const diff = [
      ...Array.from({ length: 40 }, (_, i) => file(`w${i}.ts`, ["console.log(1);"])),
      file("late.ts", ["debugger;"]),
    ];
    const { records } = await run({ diff });
    const code = records[0]!.tribunal!.roles[0]!;
    expect(code.findings.some((f) => f.startsWith("debugger-statement:"))).toBe(true);
    expect(code.findings.at(-1)).toContain("(0 block,");
  });

  test("at-cap finding retained whole, over-cap named with exact length", async () => {
    // detail = "debugger statement added in <path>"; rule prefix adds 20.
    const atCapPath = "a".repeat(TRIBUNAL_JOURNAL_FINDING_MAX_CHARS - 20 - "debugger statement added in ".length - ".ts".length) + ".ts";
    const { records } = await run({ diff: [file(atCapPath, ["debugger;"])] });
    const kept = records[0]!.tribunal!.roles[0]!.findings[0]!;
    expect(kept.length).toBe(TRIBUNAL_JOURNAL_FINDING_MAX_CHARS);
    expect(kept).not.toContain("truncated");

    const over = await run({ diff: [file(`${"b".repeat(2000)}.ts`, ["debugger;"])] });
    const cut = over.records[0]!.tribunal!.roles[0]!.findings[0]!;
    expect(cut).toContain(`truncated in journal retention: ${20 + "debugger statement added in ".length + 2003} chars`);
  });

  test("waiver record: weakening details bounded in reason and findings", async () => {
    const diff = Array.from({ length: 100 }, (_, i) => ({
      path: `${"q".repeat(1000)}-${i}.test.ts`,
      before: "expect(a).toBe(1);",
      after: null,
      addedLines: [],
      removedLines: ["expect(a).toBe(1);"],
    })) as FileDiff[];
    const { verdict, records } = await run({ diff, verification: { allow_test_weakening: true } });
    expect(verdict.testWeakening.details.length).toBe(100);
    const waiver = records.find((r) => r.kind === "tribunal-waiver")!;
    expect(waiver).toBeDefined();
    // reason details + testing findings each carry the capped list
    expect(JSON.stringify(waiver).length).toBeLessThan(65_536);
    expect(waiver.reason).toContain("more weakening detail(s) omitted");
    const testing = waiver.tribunal!.roles.find((r) => r.role === "testing")!;
    expect(testing.findings.length).toBeLessThanOrEqual(TRIBUNAL_JOURNAL_FINDINGS_MAX + 1);
  });

  test("huge builder model / diff source bounded in journal only", async () => {
    const huge = "m".repeat(100_000);
    const { verdict, records } = await run({
      diff: [file("a.ts", ["ok"])],
      builderModel: huge,
      diffSource: huge,
    });
    expect(verdict.builderModel).toBe(huge);
    expect(JSON.stringify(records[0]).length).toBeLessThan(4_096);
    expect(records[0]!.reason).toContain("builder model truncated in journal retention: 100000 chars");
    expect(records[0]!.reason).toContain("diff source truncated in journal retention: 100000 chars");
  });

  test("empty diff: no findings, no markers", async () => {
    const { records } = await run({ diff: [] });
    for (const role of records[0]!.tribunal!.roles) {
      expect(role.findings).toEqual([]);
    }
    expect(JSON.stringify(records[0])).not.toContain("journal retention");
  });
});

describe("journal tribunal render bounds (legacy/hostile records)", () => {
  const base = (tribunal: RoutingJournalRecord["tribunal"]): RoutingJournalRecord => ({
    id: "rj-x", at: "2026-12-21T00:00:00.000Z", kind: "tribunal",
    taskSummary: "change", level: "scarab", model: null, reason: "tribunal FAIL", tribunal,
  });

  test("normal record renders byte-identically", () => {
    const out = formatJournalRecord(base({
      verdict: "fail", builderModel: "fakelan/tiny",
      roles: [{ role: "code", status: "fail", findings: ["debugger-statement: debugger statement added in a.ts"] }],
    }));
    expect(out).toContain("    code: fail — debugger-statement: debugger statement added in a.ts");
    expect(out).not.toContain("journal render");
  });

  test("hostile record: roles/findings/items bounded, omission named", () => {
    const out = formatJournalRecord(base({
      verdict: "fail", builderModel: "fakelan/tiny",
      roles: Array.from({ length: 20 }, (_, i) => ({
        role: `role${i}`, status: "fail",
        findings: Array.from({ length: 200 }, () => "x".repeat(8192)),
      })),
    }));
    expect(out.length).toBeLessThan(16 * (JOURNAL_RENDER_FINDINGS_MAX * (JOURNAL_RENDER_ITEM_MAX_CHARS + 128)) + 4096);
    expect(out).toContain("more finding(s) omitted");
    expect(out).toContain("more role(s) omitted");
    expect(out).toContain("finding truncated in journal render: 8192 chars");
  });

  test("hostile shapes render, never throw", () => {
    const out = formatJournalRecord(base({
      verdict: "pass", builderModel: "m",
      roles: [
        { role: "code", status: "pass", findings: [42, null, "ok"] as never },
        null as never,
        { role: 7, status: "x", findings: [] } as never,
      ],
    }));
    expect(out).toContain("code: pass — ok");
  });
});
