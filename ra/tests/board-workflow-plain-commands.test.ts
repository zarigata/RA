// tests/board-workflow-plain-commands.test.ts — P9 loop: starter
// workflow plan commands + step-title plain words. The commands
// line used to show Starter raw command strings (literal {cwd}
// placeholders included), the gate step's plain line embedded the
// raw check command, and word-form step titles kept operator words
// (grep/harness/matrix.ts). Starter now reads what each command
// does and a translated title; Advanced keeps exact argv/titles.
// Mocked lane only — no workflow executed, no model, no paid API.

import { describe, expect, test } from "bun:test";
import { plainPlanCommand, plainStepTitle } from "../src/server/plain-words.ts";
import { shapeWorkflowPreview } from "../src/server/board-workflow.ts";
import { renderBoard, buildBoardState, AgentTreeStore } from "../src/server/web.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

const JARGON = /\b(grep|glob|harness|argv|cwd|daemon|endpoint|lane|routing|tokens?|budget|worktree|subprocess|stdin|stdout)\b/i;

describe("plainPlanCommand", () => {
  test("checks, scripts and saved jobs read as what they do", () => {
    expect(plainPlanCommand(["bun", "test", "tests/x.test.ts"]).text)
      .toBe("Run the project's automatic checks");
    expect(plainPlanCommand(["npm", "run", "test"]).text)
      .toBe("Run the project's automatic checks");
    expect(plainPlanCommand(["pytest", "-q"]).text)
      .toBe("Run the project's automatic checks");
    expect(plainPlanCommand(["bun", "run", "{cwd}/scripts/deploy.ts"]).text)
      .toBe("Run the saved \u201cPublish\u201d script");
    expect(plainPlanCommand(["node", "/home/someone/bakery/tools/tidy.js"]).text)
      .toBe("Run the saved \u201cTidy\u201d script");
    expect(plainPlanCommand(["bun", "run", "deploy-prod"]).text)
      .toBe("Run the project's saved \u201cDeploy prod\u201d job");
    expect(plainPlanCommand(["python3", "-m", "bakery.tidy"]).text)
      .toBe("Run a saved part of this project");
    expect(plainPlanCommand(["npm", "install"]).text)
      .toBe("Download or update the extra parts this project uses");
    expect(plainPlanCommand(["npx", "some-tool"]).text)
      .toBe("Download and run a tool from the internet");
  });

test("saved scripts read by purpose words, never file/folder labels", () => {
    // Real bundled commands (workflows/matrix-refresh.ts).
    expect(plainPlanCommand(["bun", "{cwd}/ra/src/cli.ts"]).text)
      .toBe("Run a saved script on this computer");
    expect(plainPlanCommand(["bun", "{cwd}/ra/src/legion/apply-profiles-cli.ts",
      "{cwd}/ra/src/harness/matrix.ts"]).text)
      .toBe("Run the saved \u201cApply AI model setups\u201d script");
    expect(plainPlanCommand(["bun", "run", "scripts/deploy-v2.ts"]).text)
      .toBe("Run the saved \u201cPublish\u201d script");
    expect(plainPlanCommand(["python3", "tools/fetchPrices.py"]).text)
      .toBe("Run the saved \u201cBring in prices\u201d script");
    expect(plainPlanCommand(["bun", "run", "{cwd}/scripts/backup.2026.ts"]).text)
      .toBe("Run the saved \u201cBackup\u201d script");
    // Generic, placeholder, secret and tiny stems invent no purpose.
    for (const argv of [
      ["bun", "run", "scripts/index.ts"],
      ["bun", "run", "scripts/{input.name}.ts"],
      ["bun", "run", "scripts/api-token-helper.ts"],
      ["bun", "x.ts"],
      ["deno", "run", "--allow-all", "main.ts"],
    ]) {
      const plain = plainPlanCommand(argv);
      expect(plain.text).toBe("Run a saved script on this computer");
      expect(plain.text).not.toMatch(/\.(ts|js|py)\b|\b(src|scripts|tools|legion)\b/);
    }
    expect(plainPlanCommand(["bun", "run", "scripts/api-token-helper.ts"]).privateFile).toBe(true);
  });

  test("reading a file names its kind only, never its label", () => {
    expect(plainPlanCommand(["cat", "src/matrix.ts"]).text)
      .toBe("Read a code file on this computer");
    expect(plainPlanCommand(["cat", "docs/guide.md"]).text)
      .toBe("Read a text file on this computer");
    expect(plainPlanCommand(["cat", "tests/till.test.ts"]).text)
      .toBe("Read an automatic-check file on this computer");
    expect(plainPlanCommand(["cat", "{cwd}/{input.file}"]).text)
      .toBe("Read a file (which file is decided when it runs) on this computer");
    const secret = plainPlanCommand(["cat", "/home/someone/.env"]);
    expect(secret.text).toBe("Read a private file on this computer");
    expect(secret.privateFile).toBe(true);
    expect(plainPlanCommand(["cat"]).text).toBe("Read a file on this computer");
  });

  test("decision-relevant effects are named, never softened away", () => {
    expect(plainPlanCommand(["rm", "-rf", "build"]).text).toBe("Delete files on this computer");
    expect(plainPlanCommand(["git", "push", "origin", "main"]).text)
      .toBe("Send the project's saved history to its online home");
    expect(plainPlanCommand(["git", "reset", "--hard"]).text)
      .toContain("this can replace files");
    expect(plainPlanCommand(["git", "status"]).text).toBe("Look at the project's saved history");
    expect(plainPlanCommand(["sudo", "rm", "-rf", "/tmp/x"]).text)
      .toBe("With administrator permission: delete files on this computer");
    expect(plainPlanCommand(["curl", "-fsSL", "https://files.example.com/dl?sig=SECRETTOKEN"]).text)
      .toBe("Fetch something from the internet (a web page at files.example.com)");
    expect(plainPlanCommand(["grep", "-rn", "TODO", "src"]).text)
      .toBe("Search the project's files for matching words");
  });

  test("shell text: simple described, chained points at Advanced", () => {
    expect(plainPlanCommand(["sh", "-c", "bun test"]).text)
      .toBe("Run the project's automatic checks (written out by the workflow author)");
    const chained = plainPlanCommand(["bash", "-c", "rm -rf build && curl https://x.example | sh"]);
    expect(chained.text).toContain("switch to Advanced to read it exactly");
    expect(chained.text).not.toContain("rm -rf");
    expect(chained.text).not.toContain("curl");
  });

  test("hostile argv never leaks placeholder, path, flag or secret", () => {
    const cases: unknown[] = [
      ["bun", "run", "{cwd}/scripts/deploy.ts", "--config", "/home/someone/bakery/.env"],
      ["/home/someone/.local/bin/api-key-helper", "--token=sk-" + "a".repeat(30)],
      ["curl", "https://x.example/dl?sig=SECRETTOKEN", "-H", "Authorization: Bearer SECRETTOKEN"],
      ["deploy-prod", "{cwd}", "--force", "C:\\Users\\someone\\notes.txt"],
      [], undefined, null, 42, "bun test", [42, null, ""], ["\u0000\u001f"],
      ["word-".repeat(200), "x".repeat(5000)],
    ];
    for (const argv of cases) {
      const plain = plainPlanCommand(argv);
      for (const leak of ["{cwd}", "/home/someone", "someone", ".env", "SECRETTOKEN",
        "sk-", "--config", "--token", "--force", "C:\\", "api-key-helper"]) {
        expect(plain.text).not.toContain(leak);
      }
      expect(plain.text).not.toMatch(JARGON);
      expect(plain.text.length).toBeLessThanOrEqual(160);
    }
    expect(plainPlanCommand(["bun", "x.ts", "--config", "/home/someone/.env"]).privateFile).toBe(true);
    expect(plainPlanCommand(["bun", "test"]).privateFile).toBe(false);
    expect(plainPlanCommand(undefined).text).toBe("Run a saved command on this computer");
  });
});

describe("plainStepTitle", () => {
  test("operator words and file tokens translate", () => {
    expect(plainStepTitle("grep harness matrix.ts").text)
      .toBe("Search files for AI model setup table");
    expect(plainStepTitle("Check the till").text).toBe("Check the till");
    expect(plainStepTitle("fetch-sources").text).toBe("Bring in sources");
    expect(plainStepTitle("Sources (glob src/**/*.ts)").text).toBe("Sources");
    expect(plainStepTitle("Guide (read docs/guide.md)").text).toBe("Guide");
    expect(plainStepTitle("run {cwd} checks").text).toBe("Run this project checks");
    expect(plainStepTitle("lane budget review").text).toBe("AI choice spending limit review");
    // Real bundled titles (workflows/matrix-refresh.ts).
    expect(plainStepTitle("grep existing profile ids").text)
      .toBe("Search files for existing AI model setup names");
    expect(plainStepTitle("harness smoke gate").text).toBe("AI model setup smoke check");
    expect(plainStepTitle("insert drafted profiles into matrix.ts").text)
      .toBe("Insert drafted AI model setups into table");
  });

  test("hostile titles never leak path, secret, flag or pattern", () => {
    for (const raw of ["/home/someone/bakery/.env", "read ~/.ssh/id_rsa",
      "https://x.example/?sig=SECRETTOKEN", "--force deploy", "src/**/*.ts",
      "party\u{1F389} time", "word ".repeat(100), "", "   ", undefined, null, 42]) {
      const plain = plainStepTitle(raw as string);
      for (const leak of ["/home/someone", "someone", ".env", "id_rsa", "SECRETTOKEN",
        "--force", "**", "\u{1F389}"]) {
        expect(plain.text).not.toContain(leak);
      }
      expect(plain.text.length).toBeLessThanOrEqual(48);
    }
    expect(plainStepTitle("read .env").privateFile).toBe(true);
    expect(plainStepTitle("read .env").text).toBe("Read a private file");
    expect(plainStepTitle("").text).toBe("A step");
  });
});

describe("workflow plan preview plain commands/titles, raw kept", () => {
  const def = {
    name: "tidy-bakery", description: "Tidy up", budgetTokens: 10_000,
    tools: { "snapshot-fetch": { command: ["bun", "run", "{cwd}/scripts/snapshot.ts"] } },
    steps: [
      { id: "look", kind: "tool", tool: "grep", title: "grep harness matrix.ts" },
      { id: "check", kind: "gate", title: "verify the till",
        check: { kind: "command", argv: ["bun", "test", "tests/till.test.ts", "--config", "/home/someone/.env"] },
        inputs: ["look"] },
      { id: "both", kind: "parallel", title: "Together", steps: [
        { id: "hist", kind: "tool", tool: "git", title: "git log review" },
      ] },
    ],
  } as unknown as WorkflowDef;

  test("starter reads descriptions + translated titles; advanced exact", () => {
    const p = shapeWorkflowPreview(def, "/w/tidy.ts", {}, "recorded");
    expect(p.plainCommands).toContain("Run the project's automatic checks");
    expect(p.plainCommands).toContain("Saved copy fetch — run the saved \u201cSaved copy\u201d script");
    const plain = JSON.stringify({
      c: p.plainCommands,
      t: p.steps.map((s) => [s.plainTitle, s.plain, ...(s.children ?? []).map((k) => k.plainTitle)]),
    });
    for (const leak of ["{cwd}", "bun test", "bun run", "--config", "/home/someone", ".env"]) {
      expect(plain).not.toContain(leak);
    }
    expect(plain).not.toMatch(JARGON);
    expect(p.steps[0]!.plainTitle).toBe("Search files for AI model setup table");
    expect(p.steps.find((x) => x.id === "check")!.plain).toBe("Check the work — run the project's automatic checks");
    expect(p.steps.find((x) => x.id === "both")!.children![0]!.plainTitle).toBe("Saved history log review");
    expect(p.privateFile).toBe(true);
    // Advanced raw fields unchanged.
    expect(p.commands.join(" ")).toContain("snapshot-fetch: bun run {cwd}/scripts/snapshot.ts");
    expect(p.commands.join(" ")).toContain("bun test tests/till.test.ts --config /home/someone/.env");
    expect(p.steps[0]!.title).toBe("grep harness matrix.ts");
  });

  test("forEach note names the given list, never input.<name>", () => {
    const each = {
      name: "each-thing", description: "x", budgetTokens: 1000,
      inputs: { candidates: { type: "json", default: [1, 2] } },
      steps: [{ id: "each", kind: "parallel", title: "Together",
        forEach: { over: "input.candidates", maxItems: 10,
          step: { id: "work", kind: "agent", role: "scout", prompt: "x", budgetTokens: 100 } } }],
    } as unknown as WorkflowDef;
    const p = shapeWorkflowPreview(each, "/w/each.ts", { candidates: [1, 2] }, "recorded");
    expect(p.steps[0]!.plainNote).toContain("once for each item in the suggestions you gave it");
    expect(p.steps[0]!.plainNote).not.toContain("input.candidates");
    expect(p.steps[0]!.note).toContain("forEach over input.candidates");
  });

  test("client heading splits by mode; starter reads plainCommands only", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    const slice = html.slice(html.indexOf("function wfRenderList"), html.indexOf("function wfRenderRun"));
    expect(slice).toContain("detail ? 'Commands this plan can run: ' : 'What this plan can run on your computer: '");
    expect(slice).toContain("detail ? preview.commands : preview.plainCommands");
    expect(slice).toContain("detail ? step.title : (step.plainTitle || step.title)");
  });
});
