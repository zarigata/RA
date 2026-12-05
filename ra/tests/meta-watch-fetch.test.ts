// tests/meta-watch-fetch.test.ts — P6: meta-watch live-seam proof.
// An in-process fixture HTTP server serves ranking pages in the
// shapes the snapshot-fetch tool worker normalises (JSON array,
// HTML table); the workflow fetches → normalises → scout delta →
// branch, both routes, with token counts. Fetch failures (404,
// timeout) fail the run by name with no META_LOG draft. Live
// sources (OpenRouter/BenchLeader/Ollama) differ only by URL config.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listWorkflowRuns, resolveInputs, runWorkflow, validateWorkflow } from "../src/workflows/index.ts";
import metaWatch from "../../workflows/meta-watch.ts";

const PREVIOUS = [
  { model: "Claude Opus 4.5", rank: 8, source: "fixture" },
  { model: "Gemini 3 Pro", rank: 2, source: "fixture" },
  { model: "GPT-5.5", rank: 5, source: "fixture" },
];

function startFixture() {
  const seenUAs: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seenUAs.push(req.headers.get("user-agent") ?? "");
      if (url.pathname === "/rankings-above.json") {
        return Response.json([
          { model: "Claude Opus 4.5", rank: 3 },
          { model: "Gemini 3 Pro", rank: 2 },
          { model: "GPT-5.5", rank: 6 },
        ]);
      }
      if (url.pathname === "/rankings-below.json") {
        return Response.json([
          { model: "Claude Opus 4.5", rank: 7 },
          { model: "Gemini 3 Pro", rank: 2 },
          { model: "GPT-5.5", rank: 5 },
        ]);
      }
      if (url.pathname === "/rankings.html") {
        return new Response(
          `<html><body><table>
            <tr><th>Rank</th><th>Model</th></tr>
            <tr><td>3</td><td>Claude Opus 4.5</td></tr>
            <tr><td>2</td><td>Gemini 3 Pro</td></tr>
            <tr><td>6</td><td>GPT-5.5</td></tr>
          </table></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      if (url.pathname === "/slow.json") {
        await Bun.sleep(2_000);
        return Response.json([]);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { base: `http://127.0.0.1:${server.port}`, seenUAs, stop: () => server.stop(true) };
}

async function runWithSources(sources: string[], extra: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "ra-meta-fetch-"));
  const runs = mkdtempSync(join(tmpdir(), "ra-meta-fetch-runs-"));
  process.env.RA_WORKFLOWS_RUNS_DIR = runs;
  try {
    const inputs = resolveInputs(metaWatch, {
      sources: JSON.stringify(sources),
      previous: JSON.stringify(PREVIOUS),
      threshold: "3",
      date: "2026-12-04",
      ...extra,
    });
    const record = await runWorkflow(metaWatch, { cwd, inputs, runsDir: runs });
    return { record, cwd, runs };
  } finally {
    delete process.env.RA_WORKFLOWS_RUNS_DIR;
  }
}

describe("meta-watch live seam (fixture server)", () => {
  test("validator accepts the fetch-seam definition", () => {
    expect(validateWorkflow(metaWatch).errors).toEqual([]);
    const resolved = resolveInputs(metaWatch, { date: "2026-12-04" });
    expect(resolved.sources).toEqual([]);
    expect(resolved.fetchTimeoutMs).toBe(15_000);
  });

  test("JSON source: fetched rows drive the above-threshold draft route", async () => {
    const fx = startFixture();
    const { record, cwd, runs } = await runWithSources([`${fx.base}/rankings-above.json`]);
    try {
      expect(record.status).toBe("completed");

      const fetchStep = record.steps.find((s) => s.stepId === "fetch-sources")!;
      expect(fetchStep.status).toBe("done");
      expect(fetchStep.tokensIn + fetchStep.tokensOut).toBe(0); // zero-token tool worker
      // Rows travel by snapshot file (summaries compress to ~1200
      // chars); the summary carries the bounded ok line only.
      expect(fetchStep.summary).toContain("snapshot-fetch-ok rows=3");
      // Browser-like UA on the wire (Cloudflare-shaped sources).
      expect(fx.seenUAs.some((ua) => ua.includes("Mozilla/5.0"))).toBe(true);

      const readSources = record.steps.find((s) => s.stepId === "read-sources")!;
      expect(readSources.status).toBe("done");
      expect(readSources.summary).toContain("snapshot-normalize-ok rows=3");
      const snapshotFile = JSON.parse(readFileSync(join(cwd, ".ra", "meta-watch", "snapshot.json"), "utf8")) as unknown[];
      expect(snapshotFile).toContainEqual({ model: "Claude Opus 4.5", rank: 3, source: expect.stringContaining("127.0.0.1") });

      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.summary).toContain("delta=5");
      expect(scout.summary).toContain("verdict=above");

      const draft = record.steps.find((s) => s.stepId === "draft-entry")!;
      expect(draft.status).toBe("done");
      expect(draft.summary).toContain("meta-watch: ranking movement above threshold");
      expect(draft.summary).toContain("127.0.0.1"); // source = fetched host
      expect(record.steps.find((s) => s.stepId === "entry-gate")!.summary).toContain("gate PASS");
      expect(record.totals.tokensIn + record.totals.tokensOut).toBeGreaterThan(0);

      const listed = listWorkflowRuns(runs);
      expect(listed.length).toBe(1);
      expect(listed[0]!.status).toBe("completed");
    } finally {
      fx.stop();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("HTML table source: table rows normalise to the same snapshot shape", async () => {
    const fx = startFixture();
    const { record, cwd, runs } = await runWithSources([`${fx.base}/rankings.html`]);
    try {
      expect(record.status).toBe("completed");
      const fetchStep = record.steps.find((s) => s.stepId === "fetch-sources")!;
      expect(fetchStep.status).toBe("done");
      expect(fetchStep.summary).toContain("snapshot-fetch-ok rows=3");
      const snapshotFile = JSON.parse(readFileSync(join(cwd, ".ra", "meta-watch", "snapshot.json"), "utf8")) as unknown[];
      expect(snapshotFile).toContainEqual({ model: "Claude Opus 4.5", rank: 3, source: expect.stringContaining("127.0.0.1") });
      expect(snapshotFile).toContainEqual({ model: "Gemini 3 Pro", rank: 2, source: expect.stringContaining("127.0.0.1") });
      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.summary).toContain("delta=5");
      expect(scout.summary).toContain("verdict=above");
      expect(record.steps.find((s) => s.stepId === "entry-gate")!.summary).toContain("gate PASS");
    } finally {
      fx.stop();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("below-threshold JSON source records the no-change note", async () => {
    const fx = startFixture();
    const { record, cwd, runs } = await runWithSources([`${fx.base}/rankings-below.json`]);
    try {
      expect(record.status).toBe("completed");
      const scout = record.steps.find((s) => s.stepId === "scout")!;
      expect(scout.summary).toContain("delta=1");
      expect(scout.summary).toContain("verdict=below");
      const note = record.steps.find((s) => s.stepId === "no-change")!;
      expect(note.status).toBe("done");
      expect(note.summary).toContain("no ranking change above threshold");
      expect(record.steps.find((s) => s.stepId === "draft-entry")?.status).toBe("skipped");
      expect(record.steps.find((s) => s.stepId === "quiet-gate")!.summary).toContain("gate PASS");
    } finally {
      fx.stop();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("404 source: named workflow failure, no META_LOG draft", async () => {
    const fx = startFixture();
    const { record, cwd, runs } = await runWithSources([`${fx.base}/missing.json`]);
    try {
      expect(record.status).toBe("failed");
      const fetchStep = record.steps.find((s) => s.stepId === "fetch-sources")!;
      expect(fetchStep.testStatus).toBe("fail");
      expect(fetchStep.summary).toContain("snapshot-fetch:");
      expect(fetchStep.summary).toContain("HTTP 404");
      expect(record.steps.find((s) => s.stepId === "fetch-route")!.summary).toContain("fetch-failed");
      expect(record.steps.find((s) => s.stepId === "fetch-failed")!.summary).toContain("gate FAIL");
      // Run result is the branch verdict; the named fetch error is the
      // fetch step's summary in the persisted record.
      expect(record.result ?? "").toContain("fetch-failed");
      // Nothing downstream produced a draft from a half-fetched snapshot.
      expect(record.steps.find((s) => s.stepId === "draft-entry")?.status).toBe("skipped");
      expect(record.steps.find((s) => s.stepId === "no-change")?.status).toBe("skipped");
      expect(record.result ?? "").not.toContain("meta-watch: ranking movement");
      expect(record.result ?? "").not.toContain("no ranking change above threshold");
      const listed = listWorkflowRuns(runs);
      expect(listed.length).toBe(1);
      expect(listed[0]!.status).not.toBe("completed");
    } finally {
      fx.stop();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });

  test("slow source: timeout fails by name inside the fetch deadline", async () => {
    const fx = startFixture();
    const { record, cwd, runs } = await runWithSources([`${fx.base}/slow.json`], { fetchTimeoutMs: "300" });
    try {
      expect(record.status).toBe("failed");
      const fetchStep = record.steps.find((s) => s.stepId === "fetch-sources")!;
      expect(fetchStep.testStatus).toBe("fail");
      expect(fetchStep.summary).toContain("snapshot-fetch:");
      expect(fetchStep.summary).toContain("timeout after 300ms");
      expect(record.result ?? "").toContain("fetch-failed");
      expect(record.steps.find((s) => s.stepId === "draft-entry")?.status).toBe("skipped");
    } finally {
      fx.stop();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
    }
  });
});
