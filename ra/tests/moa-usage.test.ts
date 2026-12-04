// tests/moa-usage.test.ts — P5.6 MoA token accounting: provider-reported
// usage wins, chars/4 is the labelled fallback, and the split survives
// into the result totals, the team board cards, and the formatted report.

import { describe, expect, test, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatLayered, runLayeredMoa } from "../src/moa/layers.ts";
import type { RaConfig } from "../../anubis/src/config.ts";
import type { TaskResult } from "../src/agent.ts";

const boardDir = mkdtempSync(join(tmpdir(), "ra-moa-usage-"));
afterAll(() => rmSync(boardDir, { recursive: true, force: true }));

const config: RaConfig = {
  model: "ollama-cloud/glm-5.2",
  small_model: "ollama-lan/qwen3.8:latest",
  agent: {},
  moa: { roles: ["thoth", "ptah", "maat", "sekhmet"], parallel: true, layers: 2 },
};

const fakeSynth = async () => "synthesis";

describe("MoA usage accounting (P5.6)", () => {
  test("provider usage is recorded as measured, per card and in totals", async () => {
    const result = await runLayeredMoa("measured task", config, { cwd: process.cwd() }, {
      models: ["m1"],
      layers: 1,
      boardName: "usage-measured",
      boardRoot: boardDir,
      synthesize: fakeSynth,
      runAgent: async (role): Promise<TaskResult> => ({
        role, model: "m1", output: "proposal src/x.ts",
        tokensIn: 1234, tokensOut: 567, costUsd: 0.01, tokensEstimated: false,
      }),
    });
    const card = result.results[0]!;
    expect(card.tokensIn).toBe(1234);
    expect(card.tokensOut).toBe(567);
    expect(card.estimated).toBe(false);
    expect(card.estTokensIn).toBe(1234); // back-compat alias stays in sync
    expect(result.usage.tokensIn).toBe(1234);
    expect(result.usage.tokensOut).toBe(567);
    expect(result.usage.estimatedTokensIn).toBe(0);
    expect(result.usage.byLane.volume).toEqual({ tokensIn: 1234, tokensOut: 567, estimatedTokensIn: 0, estimatedTokensOut: 0 });
    expect(result.usage.byLane.leverage.tokensIn).toBe(0);
    expect(card.lane).toBe("volume");

    // Board card carries the measured split for the web MoA view.
    const board = JSON.parse(readFileSync(join(boardDir, "usage-measured", "board.json"), "utf-8"));
    expect(board.cards[0].tokensIn).toBe(1234);
    expect(board.cards[0].tokensEstimated).toBe(false);
    expect(board.cards[0].lane).toBe("volume");

    const text = formatLayered(result);
    expect(text).toContain("1801 tok");
    expect(text).not.toContain("(estimated)");
    expect(text).toContain("1801 measured · 0 estimated");
  });

  test("missing provider usage falls back to labelled chars/4 estimates", async () => {
    const result = await runLayeredMoa("estimated task", config, { cwd: process.cwd() }, {
      models: ["m1"],
      layers: 1,
      boardName: "usage-estimated",
      boardRoot: boardDir,
      synthesize: fakeSynth,
      runAgent: async (role): Promise<TaskResult> => ({ role, model: "m1", output: "proposal src/x.ts" }),
    });
    const card = result.results[0]!;
    expect(card.estimated).toBe(true);
    expect(card.tokensIn).toBe(Math.ceil("estimated task".length / 4) + 500);
    expect(card.tokensOut).toBe(Math.ceil("proposal src/x.ts".length / 4));
    expect(result.usage.tokensIn).toBe(0);
    expect(result.usage.estimatedTokensIn).toBe(card.tokensIn);

    const board = JSON.parse(readFileSync(join(boardDir, "usage-estimated", "board.json"), "utf-8"));
    expect(board.cards[0].tokensEstimated).toBe(true);

    const text = formatLayered(result);
    expect(text).toContain("(estimated)");
    expect(text).toContain("0 measured");
  });

  test("mixed run: totals split measured vs estimated per card", async () => {
    const result = await runLayeredMoa("mixed task", config, { cwd: process.cwd() }, {
      models: ["m1", "m2"],
      layers: 1,
      boardName: "usage-mixed",
      boardRoot: boardDir,
      synthesize: fakeSynth,
      runAgent: async (role, _task, cfg): Promise<TaskResult> => {
        const model = cfg.agent?.[role]?.model ?? "m1";
        return model === "m2"
          ? { role, model, output: "measured proposal", tokensIn: 2000, tokensOut: 300, tokensEstimated: false }
          : { role, model, output: "estimated proposal" };
      },
    });
    expect(result.usage.tokensIn).toBe(2000);
    expect(result.usage.tokensOut).toBe(300);
    expect(result.usage.estimatedTokensIn).toBeGreaterThan(0);
    expect(result.results.find((r) => r.model === "m2")!.estimated).toBe(false);
    expect(result.results.find((r) => r.model === "m1")!.estimated).toBe(true);
  });

  test("a run whose totals include estimated chats is not 'measured'", async () => {
    const result = await runLayeredMoa("partial usage task", config, { cwd: process.cwd() }, {
      models: ["m1"],
      layers: 1,
      boardName: "usage-partial",
      boardRoot: boardDir,
      synthesize: fakeSynth,
      runAgent: async (role): Promise<TaskResult> => ({
        role, model: "m1", output: "proposal",
        tokensIn: 900, tokensOut: 100, tokensEstimated: true, // some chats lacked usage
      }),
    });
    expect(result.results[0]!.estimated).toBe(true);
    expect(result.results[0]!.tokensIn).toBe(900); // best available counts still recorded
    expect(result.usage.estimatedTokensIn).toBe(900);
  });
});

describe("lane attribution (feverdream policy)", () => {
  test("opus-5 models attribute to leverage; free gateway to volume; local servers to local", async () => {
    const { laneForModel } = await import("../src/lanes.ts");
    expect(laneForModel("feverdream/claude-opus-5")).toBe("leverage");
    expect(laneForModel("opus5")).toBe("leverage");
    expect(laneForModel("feverdream/minimax-m2.5")).toBe("volume");
    // P5.1-prep: local servers are their own accounting lane (own
    // hardware, uncapped by default); Ollama Cloud is hosted → volume.
    expect(laneForModel("ollama-lan/qwen3.8:latest")).toBe("local");
    expect(laneForModel("ollama-cloud/glm-5.2")).toBe("volume");

    const laneConfig: RaConfig = { ...config, model: "feverdream/claude-opus-5", small_model: "feverdream/minimax-m2.5" };
    const result = await runLayeredMoa("lane task", laneConfig, { cwd: process.cwd() }, {
      models: ["feverdream/claude-opus-5", "feverdream/minimax-m2.5"],
      layers: 1,
      boardName: "usage-lanes",
      boardRoot: boardDir,
      synthesize: fakeSynth,
      runAgent: async (role, _task, cfg): Promise<TaskResult> => {
        const model = cfg.agent?.[role]?.model ?? "feverdream/minimax-m2.5";
        return { role, model, output: `proposal from ${model}`, tokensIn: 1000, tokensOut: 100, tokensEstimated: false };
      },
    });
    expect(result.usage.byLane.leverage).toEqual({ tokensIn: 1000, tokensOut: 100, estimatedTokensIn: 0, estimatedTokensOut: 0 });
    expect(result.usage.byLane.volume).toEqual({ tokensIn: 1000, tokensOut: 100, estimatedTokensIn: 0, estimatedTokensOut: 0 });
    expect(result.results.find((r) => r.model.includes("opus"))!.lane).toBe("leverage");
    const board = JSON.parse(readFileSync(join(boardDir, "usage-lanes", "board.json"), "utf-8"));
    expect(board.cards.some((c: { lane?: string }) => c.lane === "leverage")).toBe(true);
    expect(formatLayered(result)).toContain("lanes: leverage 1100 tok · volume 1100 tok");
  });
});
