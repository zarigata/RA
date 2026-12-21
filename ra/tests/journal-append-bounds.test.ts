import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boundJournalCandidates,
  boundJournalRecordForAppend,
  RoutingJournal,
  JOURNAL_APPEND_PROSE_MAX_CHARS,
  JOURNAL_APPEND_REASON_MAX_CHARS,
  JOURNAL_CANDIDATES_MAX,
  type RoutingJournalRecord,
} from "../src/routing-journal.ts";

// W1-m residual (named 2026-12-21 2116Z): journal append()
// chokepoint trusted constructors — task/reason/identifier fields
// capped at construction sites, not at append. Proven live on
// 646a356: one hostile record (200k-char fields, 100 candidates,
// 20x20 tribunal) returned 141,208,002 JSON chars and the journal
// file trimmed itself to 1 byte (line past the 8 MiB ceiling, cut
// as a partial first line) — evidence destroyed. Offline only.

const BIG = "x".repeat(200_000);

function base(over: Partial<RoutingJournalRecord> = {}): RoutingJournalRecord {
  return {
    id: "rj-test",
    at: "2026-12-21T00:00:00.000Z",
    kind: "route",
    taskSummary: "fix the parser",
    level: "horus",
    model: "fakelan/tiny",
    candidates: [
      { model: "fakelan/tiny", level: "horus", score: 0.9 },
      { model: "fakelan/big", level: "thoth", score: 0.5, rejected: "below floor" },
    ],
    chosen: "fakelan/tiny",
    reason: "evidence score highest",
    ...over,
  };
}

describe("journal append chokepoint bounds (W1-m)", () => {
  test("normal record passes through byte-identical, key order kept", () => {
    const rec = base({
      inputs: { complexity: 0.4, complexitySignals: { files: 3, scarabSignals: "none" }, failureHistory: 0, mode: "balanced" },
      escalation: { trigger: "stall", previousModel: "a/b", previousLevel: "horus", guidanceSummary: "try smaller" },
      memory: { experienceId: "exp-1", score: 0.8, strategySummary: "split the task", applied: true },
      tribunal: { verdict: "pass", builderModel: "a/b", roles: [{ role: "code", status: "pass", findings: ["ok"] }] },
      tools: ["grep"],
    });
    expect(JSON.stringify(boundJournalRecordForAppend(rec))).toBe(JSON.stringify(rec));
  });

  test("already construction-bounded fields are not re-truncated (marker kept)", () => {
    const pool = Array.from({ length: 100 }, (_, i) => ({
      model: i === 99 ? "chosen/model" : `m${i}-${"y".repeat(4_000)}`,
      level: "horus" as const,
      score: i / 100,
      ...(i === 99 ? {} : { rejected: "z".repeat(4_000) }),
    }));
    const boundedPool = boundJournalCandidates(pool, "chosen/model", "horus");
    expect(boundedPool.length).toBe(JOURNAL_CANDIDATES_MAX + 1);
    const rec = base({ candidates: boundedPool, chosen: "chosen/model", model: "chosen/model" });
    const out = boundJournalRecordForAppend(rec);
    expect(JSON.stringify(out.candidates)).toBe(JSON.stringify(boundedPool));
    // Tribunal finding already at 512 + named suffix survives whole.
    const finding = `${"f".repeat(512)}… [finding truncated in journal retention: 9000 chars exceeds the 512-char cap]`;
    const trec = base({ tribunal: { verdict: "fail", builderModel: "a/b", roles: [{ role: "code", status: "fail", findings: [finding] }] } });
    expect(boundJournalRecordForAppend(trec).tribunal!.roles[0]!.findings[0]).toBe(finding);
  });

  test("hostile record bounded at append, truncation/omission named, chosen first", () => {
    const candidates = Array.from({ length: 500 }, (_, i) => ({
      model: i === 499 ? "chosen/model" : `m${i}-${BIG}`,
      level: "ra" as const,
      score: 1,
      ...(i === 499 ? {} : { rejected: BIG }),
    }));
    const rec = {
      ...base(),
      id: BIG, at: BIG, taskSummary: BIG, model: "chosen/model", duty: BIG,
      tools: Array.from({ length: 200 }, () => BIG),
      inputs: {
        complexity: 1, failureHistory: 0, mode: BIG, budgetState: BIG, privacy: BIG,
        complexitySignals: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, BIG])),
      },
      candidates, chosen: "chosen/model", reason: BIG,
      errorKind: BIG, alternative: BIG, outcome: BIG,
      escalation: { trigger: BIG, previousModel: BIG, previousLevel: "ra", selectedModel: BIG, fingerprintHash: BIG, guidanceSummary: BIG, deniedBy: BIG },
      memory: { experienceId: BIG, score: 1, strategySummary: BIG, applied: true },
      tribunal: {
        verdict: "fail", builderModel: BIG, modelReview: BIG,
        roles: Array.from({ length: 50 }, () => ({ role: BIG, status: BIG, findings: Array.from({ length: 50 }, () => BIG) })),
      },
      extraHostile: BIG,
      extraNested: { deep: { deeper: [BIG, BIG] } },
    } as unknown as RoutingJournalRecord;
    const out = boundJournalRecordForAppend(rec);
    const json = JSON.stringify(out);
    expect(json.length).toBeLessThan(700_000) // worst-case sum of caps, << 8 MiB trim ceiling;
    expect(out.taskSummary.length).toBeLessThanOrEqual(JOURNAL_APPEND_PROSE_MAX_CHARS + 128);
    expect(out.taskSummary).toContain("task summary truncated in journal retention: 200000 chars");
    expect(out.reason.length).toBeLessThanOrEqual(JOURNAL_APPEND_REASON_MAX_CHARS + 128);
    expect(out.reason).toContain("reason truncated in journal retention: 200000 chars");
    expect(out.candidates!.length).toBe(JOURNAL_CANDIDATES_MAX + 1);
    expect(out.candidates![0]!.model).toBe("chosen/model");
    expect(out.candidates![JOURNAL_CANDIDATES_MAX]!.model).toContain("more candidate(s) omitted");
    expect(out.tools!.length).toBe(65);
    expect(out.tools![64]).toContain("136 more tool(s) omitted");
    expect(Object.keys(out.inputs!.complexitySignals).length).toBe(65);
    expect(out.tribunal!.roles.length).toBe(17);
    expect(out.tribunal!.roles[16]!.findings[0]).toContain("34 more role(s) omitted");
    expect(out.tribunal!.roles[0]!.findings.length).toBe(41);
    expect(out.tribunal!.roles[0]!.findings[40]).toContain("10 more finding(s) omitted");
    expect(json).toContain("extraHostile truncated in journal retention");
    // Idempotent: bounding the bounded record changes nothing.
    expect(JSON.stringify(boundJournalRecordForAppend(out))).toBe(json);
  });

  test("append() writes the bounded record and returns it; file survives", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-journal-append-"));
    const path = join(dir, "journal.jsonl");
    const journal = new RoutingJournal(path);
    const out = journal.append(base({ taskSummary: BIG, reason: BIG }));
    expect(out.taskSummary.length).toBeLessThan(BIG.length);
    const line = readFileSync(path, "utf-8").trim();
    expect(line).toBe(JSON.stringify(out));
    expect(statSync(path).size).toBeLessThan(100_000);
    const read = journal.read();
    expect(read.length).toBe(1);
    expect(read[0]!.taskSummary).toContain("truncated in journal retention");
    rmSync(dir, { recursive: true, force: true });
  });

  test("malformed candidates/tools/signals never throw, omission named", () => {
    const rec = {
      ...base(),
      tools: [42, null, { nested: BIG }],
      inputs: { complexity: 1, failureHistory: 0, mode: "balanced", complexitySignals: { a: { deep: BIG }, b: 2 } },
      candidates: [null, { model: 7 }, { model: "ok/model", level: "horus", score: null }],
      tribunal: { verdict: "pass", builderModel: "a/b", roles: [null, { role: "code", status: "pass", findings: [9, "fine"] }] },
      circular: null as unknown,
    } as unknown as RoutingJournalRecord & { circular: unknown };
    rec.circular = rec;
    const out = boundJournalRecordForAppend(rec);
    const json = JSON.stringify(out);
    expect(json.length).toBeLessThan(20_000);
    expect(json).toContain("2 malformed candidate(s) omitted");
    expect(json).toContain("circular journal circular omitted");
    expect(out.candidates!.some((c) => c.model === "ok/model")).toBe(true);
  });

  test("at-cap prose/reason pass through whole", () => {
    const task = "t".repeat(JOURNAL_APPEND_PROSE_MAX_CHARS);
    const reason = "r".repeat(JOURNAL_APPEND_REASON_MAX_CHARS);
    const out = boundJournalRecordForAppend(base({ taskSummary: task, reason }));
    expect(out.taskSummary).toBe(task);
    expect(out.reason).toBe(reason);
  });
});
