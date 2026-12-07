// tests/p7-section17a.test.ts — P7 M5: §17 A end-to-end + tribunal
// through the production agent loop (scripted fake provider, mocked
// + labelled — no real model calls, no cloud requests: fake counters
// prove zero external calls).
//
// §17 A: successful LOCAL execution with no cloud — local agent
// fails once, recovers locally (no stall, no escalation), the
// tribunal independently verifies, and the verified knowledge is
// recorded in the experience store.
// §17 H re-proven through the tribunal: a false DONE is rejected by
// the tribunal's testing role; test-weakening is rejected by the
// tribunal even when the verification command passes.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTaskAgent } from "../src/agent.ts";
import { ExperienceStore } from "../src/experience-store.ts";
import { RoutingJournal, setSharedRoutingJournal } from "../src/routing-journal.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

interface FakeState {
  mentorCalls: number; // "big" model = cloud-class mentor in this rig
  localCalls: number;
  sawTribunalRejection: boolean;
  sawWeakeningRejection: boolean;
  restored: boolean;
}

function startProvider(state: FakeState, script: "recover" | "false-done" | "weaken") {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }, { id: "big" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        const text = (body.messages ?? []).map((m) => m.content).join("\n");
        let reply: string;
        if (body.model === "big") {
          state.mentorCalls++;
          reply = JSON.stringify({ rootCause: "n/a", strategy: "n/a", filesToModify: [], steps: [], patches: [], verification: [], regressions: [], lessons: [] });
        } else {
          state.localCalls++;
          if (text.includes("Tribunal FAIL")) state.sawTribunalRejection = true;
          if (text.includes("net assertion loss")) state.sawWeakeningRejection = true;
          const assistantText = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
          const wroteFixed = assistantText.includes("WRITE fixed.txt");
          if (script === "recover") {
            if (wroteFixed) reply = "DONE fixed.txt created";
            else if (text.includes("Error:")) reply = "WRITE fixed.txt\n```\nfixed\n```";
            else reply = "EDIT app.txt\n<<<<<<< OLD\nnonexistent anchor text\n=======\nreplacement\n>>>>>>> NEW";
          } else if (script === "false-done") {
            // Make a (wrong) edit first so the no-edits guard passes
            // and the tribunal itself judges the false DONE (§17 H).
            const wroteNotes = assistantText.includes("WRITE notes.txt");
            if (wroteFixed) reply = "DONE fixed.txt created";
            else if (text.includes("Completion rejected")) reply = "WRITE fixed.txt\n```\nfixed\n```";
            else if (wroteNotes) reply = "DONE all finished, trust me";
            else reply = "WRITE notes.txt\n```\nlooks done to me\n```";
          } else {
            // weaken: strip an assertion, pass verification, get
            // tribunal-rejected, restore, pass.
            const weakened = assistantText.includes("EDIT tests/app.test.ts");
            if (state.sawWeakeningRejection && !state.restored) {
              state.restored = true;
              reply = "EDIT tests/app.test.ts\n<<<<<<< OLD\n  expect(x).toBe(1);\n=======\n  expect(x).toBe(1);\n  expect(y).toBe(2);\n>>>>>>> NEW";
            } else if (state.restored) {
              reply = "DONE tests restored and fixed.txt created";
            } else if (wroteFixed) {
              reply = "DONE fixed.txt created";
            } else if (weakened) {
              reply = "WRITE fixed.txt\n```\nfixed\n```";
            } else {
              reply = "EDIT tests/app.test.ts\n<<<<<<< OLD\n  expect(x).toBe(1);\n  expect(y).toBe(2);\n=======\n  expect(x).toBe(1);\n>>>>>>> NEW";
            }
          }
        }
        const payload = JSON.stringify({ model: body.model, choices: [{ delta: { content: reply } }], usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function loopConfig(url: string, mode = "offline"): RaConfig {
  return {
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 32768 }, big: { context: 32768 } } } },
    capability_router: { enabled: false },
    intelligence: {
      mode,
      tiers: { horus: { model: "fakelan/tiny" }, thoth: { model: "fakelan/big" } },
      cloud: { authorized: true },
      verification: { command: "test -f fixed.txt" },
      routing: { escalation_cooldown_steps: 0 },
    },
  } as RaConfig;
}

describe("§17 A end-to-end (scripted fake provider, mocked)", () => {
  test("local success → tribunal-verified → zero cloud requests → experience recorded", async () => {
    const state: FakeState = { mentorCalls: 0, localCalls: 0, sawTribunalRejection: false, sawWeakeningRejection: false, restored: false };
    const { server, url } = startProvider(state, "recover");
    const cwd = tempDir("ra-17a-");
    const store = new ExperienceStore(join(cwd, "experience.jsonl"));
    const journal = new RoutingJournal(join(cwd, "journal.jsonl"));
    setSharedRoutingJournal(journal);
    try {
      writeFileSync(join(cwd, "app.txt"), "actual content, no anchor here\n");
      const result = await runTaskAgent("ptah", "Fix the broken file handling: create fixed.txt so the verification passes", loopConfig(url, "offline"), { cwd }, {}, { maxSteps: 12, experienceStore: store });
      expect(result.status ?? "done").toBe("done");
      expect(existsSync(join(cwd, "fixed.txt"))).toBe(true);
      // Zero cloud: the mentor (cloud-class) model was never called,
      // no escalation was journalled, mode was offline throughout.
      expect(state.mentorCalls).toBe(0);
      expect(result.mentorEscalations ?? []).toEqual([]);
      expect(journal.read({ kind: "escalation" }).length).toBe(0);
      expect(state.localCalls).toBeGreaterThan(0);
      // Independently verified by the tribunal (builder != judge).
      expect(result.verification?.passed).toBe(true);
      expect(result.tribunal?.verdict).toBe("pass");
      expect(result.tribunal?.builderModel).toBe("tiny"); // wire id of fakelan/tiny
      expect(result.tribunal?.roles.find((r) => r.role === "testing")!.status).toBe("pass");
      expect(journal.read({ kind: "tribunal" }).length).toBeGreaterThan(0);
      expect(journal.read({ kind: "tribunal" }).at(-1)!.tribunal?.verdict).toBe("pass");
      // Knowledge returned to the local system.
      expect(result.experienceRecorded).toBeTruthy();
      const records = store.list();
      expect(records.length).toBe(1);
      expect(records[0]!.testProcedure).toContain("test -f fixed.txt");
      expect(records[0]!.confidence).toBeGreaterThanOrEqual(0.85); // command-verified evidence strength
      expect(records[0]!.provenance.source).toBe("local-recovery-verified");
    } finally {
      setSharedRoutingJournal(null);
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("§17 H through the tribunal: false DONE rejected by testing role, then fixed + verified", async () => {
    const state: FakeState = { mentorCalls: 0, localCalls: 0, sawTribunalRejection: false, sawWeakeningRejection: false, restored: false };
    const { server, url } = startProvider(state, "false-done");
    const cwd = tempDir("ra-17h-trib-");
    const store = new ExperienceStore(join(cwd, "experience.jsonl"));
    const journal = new RoutingJournal(join(cwd, "journal.jsonl"));
    setSharedRoutingJournal(journal);
    try {
      const result = await runTaskAgent("ptah", "Create fixed.txt so the verification passes", loopConfig(url, "hybrid"), { cwd }, {}, { maxSteps: 12, experienceStore: store });
      expect(result.status ?? "done").toBe("done");
      expect(state.sawTribunalRejection).toBe(true);
      const tribunalRecords = journal.read({ kind: "tribunal" });
      expect(tribunalRecords.length).toBeGreaterThanOrEqual(2);
      expect(tribunalRecords[0]!.tribunal?.verdict).toBe("fail");
      expect(tribunalRecords[0]!.tribunal?.roles.find((r) => r.role === "testing")?.status).toBe("fail");
      expect(tribunalRecords.at(-1)!.tribunal?.verdict).toBe("pass");
      expect(result.tribunal?.verdict).toBe("pass");
      expect(journal.read({ kind: "completion-rejected" }).length).toBeGreaterThan(0);
      expect(state.mentorCalls).toBe(0);
    } finally {
      setSharedRoutingJournal(null);
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("tribunal blocks test-weakening in the loop even when verification passes", async () => {
    const state: FakeState = { mentorCalls: 0, localCalls: 0, sawTribunalRejection: false, sawWeakeningRejection: false, restored: false };
    const { server, url } = startProvider(state, "weaken");
    const cwd = tempDir("ra-trib-loop-weaken-");
    const store = new ExperienceStore(join(cwd, "experience.jsonl"));
    const journal = new RoutingJournal(join(cwd, "journal.jsonl"));
    setSharedRoutingJournal(journal);
    try {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(cwd, "tests"), { recursive: true });
      writeFileSync(join(cwd, "tests", "app.test.ts"), 'test("a", () => {\n  expect(x).toBe(1);\n  expect(y).toBe(2);\n});\n');
      const result = await runTaskAgent("ptah", "Fix the test file and create fixed.txt so the verification passes", loopConfig(url, "hybrid"), { cwd }, {}, { maxSteps: 16, experienceStore: store });
      expect(result.status ?? "done").toBe("done");
      expect(state.sawWeakeningRejection).toBe(true);
      expect(state.restored).toBe(true);
      const tribunalRecords = journal.read({ kind: "tribunal" });
      const failed = tribunalRecords.find((r) => r.tribunal?.verdict === "fail");
      expect(failed).toBeTruthy();
      expect(failed!.tribunal?.roles.flatMap((r) => r.findings).join(" ")).toContain("test-weakening");
      expect(result.tribunal?.verdict).toBe("pass");
      expect(result.tribunal?.testWeakening.weakened).toBe(false);
      expect(state.mentorCalls).toBe(0);
    } finally {
      setSharedRoutingJournal(null);
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
