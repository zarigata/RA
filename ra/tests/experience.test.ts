// tests/experience.test.ts — P7 M4: verified-solution store,
// retrieval, dedupe/contradiction/expiry, restart recovery (§17 K),
// training export gating, config refusal of auto-training, the
// `ra experience` CLI, and the §17 G compaction-requirements pin.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planCompactionV2 } from "../src/compaction.ts";
import { runExperienceCommand } from "../src/experience-cli.ts";
import { ExperienceStore, type RecordVerifiedInput } from "../src/experience-store.ts";
import { fingerprintFailure } from "../src/failure-fingerprint.ts";
import { validateIntelligenceBlock } from "../src/intelligence-config.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function verifiedInput(over: Partial<RecordVerifiedInput> = {}): RecordVerifiedInput {
  return {
    problemCategory: "edit-format-reject",
    description: "EDIT anchor not found when fixing the parser",
    technology: ["typescript"],
    fingerprint: "fp-anchor-1",
    fingerprintClass: "edit-format-reject",
    rootCause: "stale anchor text",
    failedStrategies: ["EDIT with remembered anchor"],
    successfulStrategy: "re-read the file, then EDIT with the exact anchor",
    verifiedSolution: "re-read parser.ts and applied the edit with the live anchor",
    testProcedure: "bun test parser",
    modelUsed: "fakelan/tiny",
    evidenceRefs: ["run-1", "rj-1"],
    verification: { testsPassed: true, method: "command", detail: "bun test parser passed" },
    projectScope: "/proj",
    reusability: "project",
    provenance: { source: "local-recovery-verified", taskSummary: "fix parser", model: "fakelan/tiny", runId: "run-1" },
    ...over,
  };
}

describe("experience store: verified-only gate", () => {
  test("unverified output is refused — never becomes knowledge", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      expect(() => store.recordVerified(verifiedInput({ verification: { testsPassed: false, method: "none", detail: "model said done" } }))).toThrow(/unverified/);
      expect(() => store.recordVerified(verifiedInput({ evidenceRefs: [] }))).toThrow(/evidenceRefs/);
      expect(store.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("verified record stores schema fields + verification-based confidence", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      const { record, reinforced } = store.recordVerified(verifiedInput());
      expect(reinforced).toBe(false);
      expect(record.memoryClass).toBe("verified-solution");
      expect(record.confidence).toBeGreaterThan(0.8);
      expect(record.provenance.source).toBe("local-recovery-verified");
      expect(record.status).toBe("active");
      expect(store.get(record.id)?.successfulStrategy).toContain("re-read");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dedupe: same fingerprint + strategy reinforces instead of duplicating", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      const a = store.recordVerified(verifiedInput());
      const b = store.recordVerified(verifiedInput({ evidenceRefs: ["run-2"] }));
      expect(b.reinforced).toBe(true);
      expect(b.record.id).toBe(a.record.id);
      expect(b.record.reinforcements).toBe(1);
      expect(b.record.evidenceRefs).toContain("run-2");
      expect(store.list().length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("contradiction: same fingerprint, conflicting verified solutions flag both; stronger evidence ranks first", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      const a = store.recordVerified(verifiedInput());
      store.recordVerified(verifiedInput({ evidenceRefs: ["run-2"] })); // reinforce a
      const b = store.recordVerified(verifiedInput({ successfulStrategy: "rewrite the whole file with WRITE", verifiedSolution: "rewrote parser.ts", evidenceRefs: ["run-3"] }));
      expect(b.contradiction).toBe(a.record.id);
      expect(store.get(a.record.id)?.status).toBe("contradicted");
      expect(store.get(b.record.id)?.status).toBe("contradicted");
      const hits = store.search({ fingerprint: "fp-anchor-1" });
      expect(hits.length).toBe(2);
      expect(hits[0]!.record.id).toBe(a.record.id); // reinforced → stronger evidence first
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("temporary-context records expire; expired records never surface", () => {
    const dir = tempDir("ra-exp-");
    try {
      let now = Date.parse("2026-12-07T00:00:00Z");
      const store = new ExperienceStore(join(dir, "exp.jsonl"), { tempTtlHours: 1, now: () => now });
      store.recordVerified(verifiedInput({ memoryClass: "temporary-context", fingerprint: "fp-temp" }));
      expect(store.search({ fingerprint: "fp-temp" }).length).toBe(1);
      now += 2 * 3600_000;
      const reloaded = new ExperienceStore(join(dir, "exp.jsonl"), { tempTtlHours: 1, now: () => now });
      expect(reloaded.search({ fingerprint: "fp-temp" })).toEqual([]);
      expect(reloaded.list().length).toBe(0);
      expect(reloaded.list({ includeExpired: true }).length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("failure patterns require evidence and stay lower-confidence", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      expect(() => store.recordFailurePattern({
        fingerprint: "fp-x", fingerprintClass: "timeout", description: "d", failedStrategies: [], evidenceRefs: [],
        provenance: { source: "s", taskSummary: "t", model: "m" },
      })).toThrow(/evidenceRefs/);
      const rec = store.recordFailurePattern({
        fingerprint: "fp-x", fingerprintClass: "timeout", description: "timed out 3×", failedStrategies: ["retry"],
        evidenceRefs: ["run-9"], provenance: { source: "agent-run-failure", taskSummary: "t", model: "m" },
      });
      expect(rec.memoryClass).toBe("failure-pattern");
      expect(rec.confidence).toBeLessThan(0.7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("retrieval + restart recovery (§17 K)", () => {
  test("fingerprint exact match dominates; category/tech/text contribute", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      store.recordVerified(verifiedInput());
      store.recordVerified(verifiedInput({ fingerprint: "fp-other", problemCategory: "timeout", description: "gateway timeout on upload", successfulStrategy: "retry with backoff", verifiedSolution: "backoff retry" }));
      const hits = store.search({ fingerprint: "fp-anchor-1", text: "parser anchor edit failing" });
      expect(hits[0]!.record.fingerprint).toBe("fp-anchor-1");
      expect(hits[0]!.score).toBeGreaterThan(0.5);
      expect(hits[0]!.reasons.join(" ")).toContain("fingerprint");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restart: a fresh store instance recovers records without duplication", () => {
    const dir = tempDir("ra-exp-");
    try {
      const path = join(dir, "exp.jsonl");
      const first = new ExperienceStore(path);
      first.recordVerified(verifiedInput());
      // Simulate process restart: new instance, same file.
      const second = new ExperienceStore(path);
      expect(second.list().length).toBe(1);
      const again = second.recordVerified(verifiedInput({ evidenceRefs: ["run-after-restart"] }));
      expect(again.reinforced).toBe(true); // dedupe survives restart — no duplicated work
      expect(second.list().length).toBe(1);
      expect(second.search({ fingerprint: "fp-anchor-1" }).length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("corrupt lines are skipped, never fatal", () => {
    const dir = tempDir("ra-exp-");
    try {
      const path = join(dir, "exp.jsonl");
      const store = new ExperienceStore(path);
      store.recordVerified(verifiedInput());
      writeFileSync(path, `${readFileSync(path, "utf-8")}not json at all\n{"type":"record","record":{"version":99}}\n`);
      const reloaded = new ExperienceStore(path);
      expect(reloaded.list().length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("training export + config gates", () => {
  test("export disabled by default; enabled export is sanitized + labelled", () => {
    const dir = tempDir("ra-exp-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      store.recordVerified(verifiedInput({ verifiedSolution: "used token sk-1234567890abcdefghij in the fix" }));
      expect(() => store.exportTraining({ enabled: false })).toThrow(/disabled by default/);
      const jsonl = store.exportTraining({ enabled: true });
      expect(jsonl).toContain("training-data export — not training; no weights modified");
      expect(jsonl).not.toContain("sk-1234567890abcdefghij");
      const lines = jsonl.trim().split("\n").map((l) => JSON.parse(l));
      expect(lines[0].type).toBe("header");
      expect(lines[1].type).toBe("sft");
      expect(lines[1].messages[1].content).toContain("Strategy:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("config refuses automatic_weight_training: true", () => {
    const issues = validateIntelligenceBlock({ memory: { automatic_weight_training: true } });
    expect(issues.join(" ")).toContain("automatic_weight_training");
    expect(validateIntelligenceBlock({ memory: { automatic_weight_training: false } })).toEqual([]);
  });
});

describe("ra experience CLI", () => {
  test("list/show/search/export surfaces + gating", () => {
    const dir = tempDir("ra-exp-cli-");
    try {
      const store = new ExperienceStore(join(dir, "exp.jsonl"));
      const { record } = store.recordVerified(verifiedInput());
      const list = runExperienceCommand(["list"], { store });
      expect(list.code).toBe(0);
      expect(list.text).toContain(record.id);
      const show = runExperienceCommand(["show", record.id, "--json"], { store });
      expect(show.code).toBe(0);
      expect((show.data as { id: string }).id).toBe(record.id);
      const search = runExperienceCommand(["search", "parser anchor"], { store });
      expect(search.code).toBe(0);
      expect(search.text).toContain("score");
      const gated = runExperienceCommand(["export", "--training"], { store, exportEnabled: false });
      expect(gated.code).toBe(2);
      expect(gated.text).toContain("disabled by default");
      const out = join(dir, "training.jsonl");
      const exported = runExperienceCommand(["export", "--training", "--out", out], { store, exportEnabled: true });
      expect(exported.code).toBe(0);
      expect(readFileSync(out, "utf-8")).toContain("not training");
      expect(runExperienceCommand(["bogus"], { store }).code).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("§17 G pin: compaction preserves requirements", () => {
  test("compaction plan keeps the task anchor (objective + acceptance criteria) verbatim in the head", () => {
    const requirement = "ACCEPTANCE: verification command `bun test` must exit 0; never weaken tests to pass.";
    const messages = [
      { role: "system" as const, content: "system prompt" },
      { role: "user" as const, content: `Task: fix the parser. ${requirement}` },
      ...Array.from({ length: 12 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `middle message ${i} ${"padding ".repeat(200)}` })),
      { role: "assistant" as const, content: "latest work" },
    ];
    const plan = planCompactionV2(messages, { thresholdChars: 4000, verbatimTail: 2 });
    expect(plan).not.toBeNull();
    const headText = plan!.head.map((m) => m.content).join("\n");
    expect(headText).toContain(requirement);
    // The verbatim tail keeps the newest work byte-for-byte.
    expect(plan!.verbatimTail.map((m) => m.content)).toContain("latest work");
  });

  test("fingerprint survives as retrieval key across compaction-shaped text", () => {
    const a = fingerprintFailure("Error: anchor not found at /a/b/parser.ts:10:3");
    const b = fingerprintFailure("Error: anchor not found at /x/y/parser.ts:99:1");
    expect(a.hash).toBe(b.hash);
  });
});
