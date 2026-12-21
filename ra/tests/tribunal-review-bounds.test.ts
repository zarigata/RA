import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveIntelligence } from "../src/intelligence-config.ts";
import {
  runTribunal,
  TRIBUNAL_REVIEW_CRITERIA_MAX,
  TRIBUNAL_REVIEW_REPLY_MAX_CHARS,
  TRIBUNAL_REVIEW_TASK_MAX_CHARS,
  type FileDiff,
  type ModelReviewTransport,
} from "../src/tribunal.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

// W1-m residual (named 2026-12-21 1946Z): model-review prompt
// joined task/criteria/deterministic findings whole, diff render
// built every part before slicing, reply was parsed and
// detail-joined whole — 847,249,984-char prompt and
// 81,940,038-char finding detail on 4b6310a; non-array findings
// threw TypeError. Mocked transport only; no real model calls.

function config(): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: "http://localhost:9/v1" } } },
    capability_router: { enabled: false },
    intelligence: {
      mode: "hybrid",
      tiers: { horus: { model: "fakelan/tiny" }, thoth: { model: "fakelan/big" } },
      cloud: { authorized: true },
      verification: { command: "test -f fixed.txt", model_review: "thoth" },
    },
  } as RaConfig;
}

const okDiff: FileDiff[] = [{ path: "a.ts", before: null, after: "ok", addedLines: ["ok"], removedLines: [] }];

async function run(over: {
  taskSummary?: string;
  acceptanceCriteria?: string[];
  diff?: FileDiff[];
  transport: ModelReviewTransport;
}) {
  const dir = mkdtempSync(join(tmpdir(), "ra-trib-review-bounds-"));
  try {
    writeFileSync(join(dir, "fixed.txt"), "ok");
    return await runTribunal({
      cwd: dir,
      resolved: resolveIntelligence(config()),
      builderModel: "fakelan/tiny",
      taskSummary: over.taskSummary ?? "change",
      acceptanceCriteria: over.acceptanceCriteria,
      diff: over.diff ?? okDiff,
      modelReviewTransport: over.transport,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passReply: ModelReviewTransport = async (model) => ({
  model,
  content: JSON.stringify({ verdict: "pass", findings: [] }),
});

describe("tribunal model-review prompt/reply bounds", () => {
  test("normal prompt byte-identical to pre-bound output", async () => {
    let prompt = "";
    const v = await run({
      acceptanceCriteria: ["works", "tested"],
      transport: async (model, p) => { prompt = p; return passReply(model, p); },
    });
    expect(v.modelReview.status).toBe("applied");
    expect(prompt).toBe([
      "You are an independent code reviewer. You did not write this change. Review the diff for correctness, maintainability, complexity, and security defects.",
      "Task: change",
      "Acceptance criteria: works; tested",
      "Deterministic findings so far: none",
      "Diff (sanitized):",
      "--- a.ts (+1 -0)\n+ ok",
      'Reply with one JSON object only: {"verdict":"pass"|"fail","findings":[{"severity":"block"|"warn","detail":"..."}]}',
    ].join("\n\n"));
  });

  test("huge task + criteria bounded with truncation/omission named", async () => {
    const big = "x".repeat(8_388_608);
    let prompt = "";
    await run({
      taskSummary: big,
      acceptanceCriteria: Array(100).fill(big),
      transport: async (model, p) => { prompt = p; return passReply(model, p); },
    });
    expect(prompt.length).toBeLessThan(20_000);
    expect(prompt).toContain(`task summary truncated: 8388608 chars exceeds the ${TRIBUNAL_REVIEW_TASK_MAX_CHARS}-char review cap`);
    expect(prompt).toContain(`and ${100 - TRIBUNAL_REVIEW_CRITERIA_MAX} more acceptance criterion(s) not shown (100 total)`);
  });

  test("at-cap task and criteria carry no truncation marker", async () => {
    let prompt = "";
    await run({
      taskSummary: "t".repeat(TRIBUNAL_REVIEW_TASK_MAX_CHARS),
      acceptanceCriteria: Array(TRIBUNAL_REVIEW_CRITERIA_MAX).fill("c".repeat(512)),
      transport: async (model, p) => { prompt = p; return passReply(model, p); },
    });
    expect(prompt).not.toContain("truncated");
    expect(prompt).not.toContain("not shown");
  });

  test("deterministic findings overflow named in prompt, count exact", async () => {
    const diff: FileDiff[] = Array.from({ length: 40 }, (_, i) => ({
      path: `f${i}.ts`, before: null, after: "debugger;", addedLines: ["debugger;"], removedLines: [],
    }));
    let prompt = "";
    await run({ diff, transport: async (model, p) => { prompt = p; return passReply(model, p); } });
    expect(prompt).toMatch(/more deterministic finding\(s\) not shown \(\d+ total\)/);
    expect(prompt.length).toBeLessThan(30_000);
  });

  test("huge diff line truncated in prompt with exact total named", async () => {
    const line = "y".repeat(1_000_000);
    let prompt = "";
    await run({
      diff: [{ path: "a.ts", before: null, after: line, addedLines: [line], removedLines: [] }],
      transport: async (model, p) => { prompt = p; return passReply(model, p); },
    });
    expect(prompt).toContain("diff truncated:");
    expect(prompt).toContain("exceeds the 6000-char review cap");
    expect(prompt.length).toBeLessThan(8_000);
  });

  test("oversized reply skipped honestly, deterministic verdict stands", async () => {
    const v = await run({
      transport: async (model) => ({ model, content: "z".repeat(TRIBUNAL_REVIEW_REPLY_MAX_CHARS + 1) }),
    });
    expect(v.modelReview.status).toBe("skipped");
    expect(v.modelReview.reason).toContain("oversized/malformed");
    expect(v.verdict).toBe("pass");
  });

  test("hostile reply shapes never throw: non-array findings, junk entries, non-text content", async () => {
    const v1 = await run({
      transport: async (model) => ({ model, content: JSON.stringify({ verdict: "fail", findings: "nope" }) }),
    });
    expect(v1.modelReview.status).toBe("skipped");
    expect(v1.modelReview.reason).toContain("malformed");

    const v2 = await run({
      transport: async (model) => ({
        model,
        content: JSON.stringify({ verdict: "pass", findings: [null, { detail: 123 }, { severity: "block", detail: "real block" }] }),
      }),
    });
    expect(v2.modelReview.status).toBe("applied");
    expect(v2.verdict).toBe("fail");

    const v3 = await run({
      transport: (async (model: string) => ({ model, content: 42 })) as unknown as ModelReviewTransport,
    });
    expect(v3.modelReview.status).toBe("skipped");
  });

  test("reply findings retention bounded, omission named, late block still fails and shows first", async () => {
    const findings = Array.from({ length: 100 }, (_, i) => ({
      severity: i === 99 ? "block" : "warn",
      detail: i === 99 ? "late block detail" : `warn ${i} ${"w".repeat(200)}`,
    }));
    const v = await run({
      transport: async (model) => ({ model, content: JSON.stringify({ verdict: "pass", findings }) }),
    });
    expect(v.verdict).toBe("fail");
    const f = v.roles.flatMap((r) => r.findings).find((x) => x.rule === "model-review-fail")!;
    expect(f.detail).toContain("late block detail");
    expect(f.detail.indexOf("late block detail")).toBeLessThan(f.detail.indexOf("warn 0"));
    expect(f.detail).toContain("and 68 more model review finding(s) not shown (100 total)");
    expect(f.detail.length).toBeLessThan(10_000);
  });

  test("non-Error transport throw reason bounded", async () => {
    const v = await run({
      transport: async () => { throw "e".repeat(100_000); },
    });
    expect(v.modelReview.status).toBe("skipped");
    expect(v.modelReview.reason!.length).toBeLessThan(300);
  });
});
