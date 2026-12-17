// tests/board-workflow-plain-input-help.test.ts — P9 queue
// (2026-12-14): workflow input-help descriptions were only
// path-plain — jargon in the help ("Harness profile id…", "JSON
// array or HTML table", "bind with --pack") still reached
// Starter, and input labels were raw camelCase (fetchTimeoutMs).
// Server now precomputes plain help + plain label with the same
// jargon-swap machinery as the workflow card; Advanced keeps the
// raw words. Hostile help (mostly-jargon, paths, secrets, huge,
// control chars, emoji) must fail safe to honest plain words.

import { describe, expect, test } from "bun:test";
import { summarizeWorkflow } from "../src/server/board-workflow.ts";
import {
  PLAIN_WORKFLOW_INPUT_HELP_CAP,
  PLAIN_WORKFLOW_INPUT_HELP_FALLBACK,
  plainInputName,
  plainWorkflowInputHelp,
} from "../src/server/plain-words.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";
import reviewChange from "../../workflows/review-change.ts";
import pilotFix from "../../workflows/pilot-fix.ts";
import matrixRefresh from "../../workflows/matrix-refresh.ts";
import metaWatch from "../../workflows/meta-watch.ts";
import packInventory from "../../workflows/pack-inventory.ts";
import profileIterate from "../../workflows/profile-iterate.ts";

const JARGON =
  /\b(?:moa|legion|harness|worktrees?|lanes?|tokens?|daemon|sse|apis?|pid|terminal|endpoint|urls?|cwd|argv)\b|(?<!\.)\b(?:json|html)\b|pass@/i;

describe("bundled workflows: real input help is starter-plain, advanced raw", () => {
  const bundled = [reviewChange, pilotFix, matrixRefresh, metaWatch, packInventory, profileIterate];

  for (const def of bundled) {
    test(`${def.name}: every input plain + label plain + raw kept`, () => {
      const summary = summarizeWorkflow({ def, file: `/w/${def.name}.ts` });
      expect(summary.inputs.length).toBeGreaterThan(0);
      for (const input of summary.inputs) {
        const raw = def.inputs![input.name]!.description ?? "";
        expect(input.description).toBe(raw);
        expect(JARGON.test(input.plainDescription)).toBe(false);
        expect(input.plainDescription).not.toContain("[{");
        expect(input.plainDescription).not.toContain("`");
        expect(input.plainDescription).not.toContain("--");
        expect(input.descriptionPrivateFile).toBe(false);
        // Starter label is words, never camelCase code.
        expect(/[a-z][A-Z]/.test(input.plainName)).toBe(false);
        expect(input.plainName.length).toBeGreaterThan(0);
      }
    });
  }

  test("named bundled help reads in plain words", () => {
    const byName = (def: WorkflowDef, name: string) =>
      summarizeWorkflow({ def, file: "/w/x.ts" }).inputs.find((i) => i.name === name)!;
    expect(byName(reviewChange, "range").plainDescription).toBe("Git range to review");
    expect(byName(reviewChange, "testFiles").plainDescription).toBe("Automatic check files for the changed part (inside ra/)");
    expect(byName(reviewChange, "testFiles").plainName).toBe("Automatic check files");
    expect(byName(packInventory, "pack").plainDescription)
      .toBe("Project guide to list (the input is the usual choice)");
    expect(byName(metaWatch, "fetchTimeoutMs").plainName).toBe("Fetch timeout (milliseconds)");
    expect(byName(metaWatch, "fetchTimeoutMs").plainDescription)
      .toBe("Per-source fetch deadline for the ranking fetch helper.");
    expect(byName(metaWatch, "sources").plainDescription).toContain("web addresses");
    expect(byName(metaWatch, "date").plainDescription).toBe("Entry date, year-month-day.");
    expect(byName(profileIterate, "profile").plainName).toBe("AI model setup");
    expect(byName(profileIterate, "runId").plainName).toBe("Run name");
    expect(byName(profileIterate, "runId").plainDescription)
      .toBe("Source automatic check summary run name (run name-summary.json in runs).");
    expect(byName(matrixRefresh, "candidates").plainDescription)
      .toBe("Suggested AI model setups to draft: list");
    expect(byName(pilotFix, "fence").plainName).toBe("Agreed file list");
    expect(byName(pilotFix, "fixFrom").plainDescription)
      .toBe("Practice run: exact text the repeatable builder replaces");
  });
});

describe("unknown workflow input help is translated, not leaked", () => {
  test("jargon swaps keep the meaning in plain words", () => {
    const out = plainWorkflowInputHelp(
      "The lane for the bakery page review, with its harness and token limit noted for today",
    );
    expect(JARGON.test(out.text)).toBe(false);
    expect(out.text).toContain("AI choice");
    expect(out.text).toContain("AI model setup");
    expect(out.text).toContain("AI usage limit");
    const infra = plainWorkflowInputHelp(
      "Watch the daemon over SSE and the API for the shop page, noting the pid each morning",
    );
    expect(JARGON.test(infra.text)).toBe(false);
    expect(infra.text).toContain("FeverBug on this computer");
    expect(infra.text).toContain("live updates");
    expect(infra.text).toContain("process number");
  });

  test("short plain help passes through, capitalised, no invented full stop", () => {
    expect(plainWorkflowInputHelp("Replacement text").text).toBe("Replacement text");
    expect(plainWorkflowInputHelp("tidy the photos").text).toBe("Tidy the photos");
    expect(plainWorkflowInputHelp("What to investigate").text).toBe("What to investigate");
  });

  test("schema shapes, backticks, typed options, and format jargon plain", () => {
    const out = plainWorkflowInputHelp(
      "Rows as [{id, rank}] from `sources`, bind with --pack; JSON array or HTML table",
    );
    for (const leak of ["[{", "`", "--pack", "JSON", "HTML"]) {
      expect(out.text).not.toContain(leak);
    }
    expect(out.text).toContain("list");
    expect(out.text).toContain("web table");
  });

  test("paths, windows paths, and secret names never leak; private flag set", () => {
    const out = plainWorkflowInputHelp(
      "Folder like /home/someone/bakery or C:\\Users\\someone\\notes.txt; the .env beside ~/.ssh/id_rsa",
    );
    for (const leak of ["/home/someone", "someone", ".env", "id_rsa", "C:", "\\Users"]) {
      expect(out.text).not.toContain(leak);
    }
    expect(out.text).toContain("a private file");
    expect(out.privateFile).toBe(true);
  });

  test("prose slashes stay prose", () => {
    expect(plainWorkflowInputHelp("Pick tea and/or coffee, half 1/2 each for the shop").text)
      .toBe("Pick tea and/or coffee, half 1/2 each for the shop");
  });

  test("emoji and control characters stripped", () => {
    expect(plainWorkflowInputHelp("🎉 Celebrate the launch 🚀 today").text)
      .toBe("Celebrate the launch today");
    const ctrl = plainWorkflowInputHelp("Tidy\u0001 the\u0007 shop\nfolder\ttoday");
    expect(ctrl.text).toBe("Tidy the shop folder today");
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u001f\u007f]/.test(ctrl.text)).toBe(false);
  });
});

describe("hostile input help fails safe", () => {
  for (const [label, description] of [
    ["missing", undefined],
    ["null", null],
    ["number", 42],
    ["empty", ""],
    ["whitespace", "   \n\t "],
  ] as Array<[string, unknown]>) {
    test(`${label}: no help line, no invented purpose`, () => {
      expect(plainWorkflowInputHelp(description)).toEqual({ text: "", privateFile: false });
    });
  }

  test("emoji-only help falls back honestly", () => {
    expect(plainWorkflowInputHelp("🎉🚀").text).toBe(PLAIN_WORKFLOW_INPUT_HELP_FALLBACK);
  });

  test("mostly-jargon help falls back; private-file flag preserved", () => {
    const out = plainWorkflowInputHelp("MoA Legion harness worktree lane token daemon SSE API pid pass@1");
    expect(out.text).toBe(PLAIN_WORKFLOW_INPUT_HELP_FALLBACK);
    expect(out.privateFile).toBe(false);
    const secret = plainWorkflowInputHelp("MoA Legion harness worktree lane token daemon .env");
    expect(secret.text).toBe(PLAIN_WORKFLOW_INPUT_HELP_FALLBACK);
    expect(secret.privateFile).toBe(true);
    expect(plainWorkflowInputHelp("lane token").text).toBe(PLAIN_WORKFLOW_INPUT_HELP_FALLBACK);
  });

  test("huge help is capped, jargon-free, and ends cleanly", () => {
    const huge = `Review the bakery menu and check prices. ${"MoA harness token ".repeat(400)}`;
    const out = plainWorkflowInputHelp(huge);
    expect(out.text.length).toBeLessThanOrEqual(PLAIN_WORKFLOW_INPUT_HELP_CAP);
    expect(JARGON.test(out.text)).toBe(false);
    const plain = plainWorkflowInputHelp("Check the shop shelves. ".repeat(100));
    expect(plain.text.length).toBeLessThanOrEqual(PLAIN_WORKFLOW_INPUT_HELP_CAP);
    expect(plain.text.endsWith(".") || plain.text.endsWith("…")).toBe(true);
  });
});

describe("plain input names", () => {
  test("camelCase and units become words", () => {
    expect(plainInputName("fetchTimeoutMs")).toBe("Fetch timeout (milliseconds)");
    expect(plainInputName("testFiles")).toBe("Automatic check files");
    expect(plainInputName("runId")).toBe("Run name");
    expect(plainInputName("snapshotFile")).toBe("Saved copy file");
    expect(plainInputName("range")).toBe("Range");
    expect(plainInputName("dry-run_now")).toBe("Dry run now");
  });

  test("hostile names read Setting, never leak", () => {
    expect(plainInputName("/home/someone/.env")).toBe("Setting");
    expect(plainInputName("apiToken")).toBe("Setting");
    expect(plainInputName("")).toBe("Setting");
    expect(plainInputName(undefined)).toBe("Setting");
    expect(plainInputName("🎉")).toBe("Setting");
    const huge = plainInputName("a".repeat(200));
    expect(huge.length).toBeLessThanOrEqual(49);
  });
});

describe("summary wiring + adjacent starter input surfaces", () => {
  const def: WorkflowDef = {
    name: "hostile-inputs",
    description: "Tidy the bakery site for the weekend rush",
    budgetTokens: 10_000,
    inputs: {
      targetFolder: {
        type: "string",
        default: "/home/someone/bakery/.env",
        description: "The lane harness folder for the bakery page review today",
      },
    },
    steps: [
      { kind: "agent", id: "look", title: "look", role: "scout", prompt: "x", budgetTokens: 1_000 },
    ],
  };

  test("plain help + label precomputed; raw help and raw default kept for advanced", () => {
    const input = summarizeWorkflow({ def, file: "/w/x.ts" }).inputs[0]!;
    expect(input.plainName).toBe("Target folder");
    expect(JARGON.test(input.plainDescription)).toBe(false);
    expect(input.description).toBe("The lane harness folder for the bakery page review today");
    // Defaults display stays path-plain (value-bearing, no jargon
    // swap that would misstate what an untouched field submits).
    expect(input.plainDefaultValue).toBe("a private file");
    expect(input.defaultValue).toBe("/home/someone/bakery/.env");
  });

  test("client wiring: starter reads plain label/help/Yes-No, advanced raw", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    const slice = html.slice(html.indexOf("function wfRenderList"), html.indexOf("function wfRenderRun"));
    expect(slice).toContain("detail ? input.name : (input.plainName || input.name)");
    expect(slice).toContain("detail ? input.description : input.plainDescription");
    expect(slice).toContain("input.descriptionPrivateFile");
    expect(slice).toContain("v === 'true' ? 'Yes' : 'No'");
    expect(slice).not.toContain("el('span', 'input-help', input.description)");
  });
});
