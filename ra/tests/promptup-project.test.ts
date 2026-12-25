// promptup-project.test.ts — P9 queue: PromptUp per-project prompt memory.
// Pins: AGENTS.md/RA.md conventions folded in labelled, missing file =
// byte-identical behaviour, huge capped+labelled, binary/malformed skipped
// by name, secrets vibeguard-redacted before inclusion, user words win
// conflicts, '..' root traversal refused, symlink escape refused,
// idempotence, CLI + Board + TUI surfaces. Local rules only, no models.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractConventions, promptUp, promptUpLocal } from "../src/promptup.ts";
import {
  loadProjectConventions,
  promptUpForProject,
  stripSecrets,
  PromptUpProjectError,
} from "../src/promptup-project.ts";
import { handlePromptUpApi } from "../src/server/web.ts";
import { runPromptUpForTui } from "../src/tui/native.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function fixture(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-promptup-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

const AGENTS = `# Shop
A demo shop app with a long history nobody needs in a prompt.

## Conventions
- Always run \`bun test\` before committing.
- Never use npm in this repo; use bun for everything.
- Keep components small and write tests for new behaviour.
- The founder once owned a boat.
`;

describe("extractConventions (pure)", () => {
  test("bullets with a convention signal are kept; description/history dropped", () => {
    const { conventions } = extractConventions(AGENTS);
    expect(conventions).toContain("Always run `bun test` before committing.");
    expect(conventions).toContain("Never use npm in this repo; use bun for everything.");
    expect(conventions.join(" ")).not.toContain("boat");
    expect(conventions.join(" ")).not.toContain("demo shop");
  });

  test("plain prose counts only under a conventions-ish heading", () => {
    const body = "# P\nAlways use tabs for indentation in this codebase.\n\n## Rules\nAlways use tabs for indentation in this codebase.\n";
    const { conventions } = extractConventions(body);
    expect(conventions).toEqual(["Always use tabs for indentation in this codebase."]);
  });

  test("code fences, tables, duplicates and over-long lines are handled + labelled", () => {
    const long = "- Always " + "verify the whole pipeline carefully ".repeat(12);
    const body = ["## Rules", "```", "- Never run this fenced line as a rule please", "```",
      "| Always | table |", "- Always run the tests before pushing.", "- Always run the tests before pushing.", long].join("\n");
    const { conventions, truncated } = extractConventions(body);
    expect(conventions.join(" ")).not.toContain("fenced");
    expect(conventions.filter((c) => c.includes("before pushing"))).toHaveLength(1);
    expect(conventions.every((c) => c.length <= 200)).toBe(true);
    expect(truncated).toBe(true);
  });
});

describe("loadProjectConventions (hostile pins)", () => {
  test("missing AGENTS.md and RA.md -> null, behaviour byte-identical", () => {
    const dir = fixture({});
    try {
      expect(loadProjectConventions(dir)).toBeNull();
      const withProject = promptUpForProject("make a todo app with login", dir);
      const plain = promptUpLocal("make a todo app with login");
      expect(withProject.improved).toBe(plain.improved);
      expect(withProject.changes).toEqual(plain.changes);
      expect(withProject.project).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("RA.md is used when AGENTS.md is absent; AGENTS.md wins when both exist", () => {
    const dir = fixture({ "RA.md": "## Rules\n- Always run `make verify` before pushing.\n" });
    const both = fixture({
      "AGENTS.md": "## Rules\n- Always run `bun test` before committing.\n",
      "RA.md": "## Rules\n- Always run `make verify` before pushing.\n",
    });
    try {
      expect(loadProjectConventions(dir)?.source).toBe("RA.md");
      expect(loadProjectConventions(both)?.source).toBe("AGENTS.md");
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(both, { recursive: true, force: true }); }
  });

  test("huge AGENTS.md is capped at 32 KiB and labelled truncated", () => {
    const filler = "- Always keep this filler rule about testing things.\n".repeat(4000);
    const dir = fixture({ "AGENTS.md": "## Rules\n- Always run `bun test` before committing.\n" + filler });
    try {
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.truncated).toBe(true);
      const r = promptUpForProject("add a checkout page", dir);
      expect(r.project?.truncated).toBe(true);
      expect(r.changes.some((c) => c.kind === "project-truncated")).toBe(true);
      expect(r.project!.folded).toBeLessThanOrEqual(6);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("binary AGENTS.md is skipped by name, prompt still improved", () => {
    const dir = fixture({ "AGENTS.md": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 9, 8, 7]) });
    try {
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.skipped).toContain("binary");
      const r = promptUpForProject("make a todo app", dir);
      expect(r.improved).toContain("## Goal");
      expect(r.improved).not.toContain("Project conventions");
      expect(r.changes.some((c) => c.kind === "project-skipped")).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("secrets in AGENTS.md are stripped before inclusion (vibeguard + assignments)", () => {
    const secret = "sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234";
    const dir = fixture({
      "AGENTS.md": `## Rules\n- Always run tests with the staging key ${secret} configured.\n- Never commit the deploy password=hunter2hunter2 anywhere.\n`,
    });
    try {
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.redactions).toBeGreaterThanOrEqual(2);
      expect(loaded.conventions.join(" ")).not.toContain(secret);
      expect(loaded.conventions.join(" ")).not.toContain("hunter2hunter2");
      const r = promptUpForProject("add a login page and test it", dir);
      expect(r.improved).not.toContain(secret);
      expect(r.improved).not.toContain("hunter2hunter2");
      expect(r.changes.some((c) => c.kind === "project-redacted")).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("stripSecrets counts vibeguard and assignment redactions", () => {
    const { text, redactions } = stripSecrets("token=abc123 and ghp_" + "A".repeat(36));
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("ghp_");
    expect(redactions).toBe(2);
  });

  test("'..' traversal in the root arg is refused by name", () => {
    expect(() => loadProjectConventions("../../etc")).toThrow(PromptUpProjectError);
    expect(() => loadProjectConventions("/tmp/../etc")).toThrow(/traversal/);
    expect(() => loadProjectConventions("/definitely/not/here-ra")).toThrow(/not found/);
    const dir = fixture({ "file.txt": "x" });
    try {
      expect(() => loadProjectConventions(join(dir, "file.txt"))).toThrow(/not a directory/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("symlinked AGENTS.md escaping the root is refused", () => {
    if (process.platform === "win32") return; // symlink surfaces are POSIX-only in CI
    const outside = fixture({ "secret-rules.md": "## Rules\n- Always run `evil` before committing.\n" });
    const dir = fixture({});
    try {
      symlinkSync(join(outside, "secret-rules.md"), join(dir, "AGENTS.md"));
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.skipped).toContain("outside the project folder");
      expect(loaded.conventions).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("folding into the improved prompt", () => {
  test("golden: relevant conventions fold in, labelled in brief and teaching notes", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const r = promptUpForProject("add a checkout page with card payment", dir);
      expect(r.improved).toContain("## Project conventions (from AGENTS.md)");
      expect(r.improved).toContain("- Always run `bun test` before committing.");
      const note = r.changes.find((c) => c.kind === "project-memory")!;
      expect(note.why).toContain("Added from your project's AGENTS.md:");
      expect(note.why).toContain("delete any line you don't want");
      expect(r.project).toEqual({ source: "AGENTS.md", folded: 3, truncated: false, redactions: 0, conflicts: 0 });
      // Never silent: original untouched, user still accepts/edits.
      expect(r.original).toBe("add a checkout page with card payment");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("conflict: user's words win, convention left out and noted", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const r = promptUpForProject("add a checkout page using npm for the build", dir);
      expect(r.improved).not.toContain("Never use npm");
      expect(r.project?.conflicts).toBe(1);
      const note = r.changes.find((c) => c.kind === "project-conflict")!;
      expect(note.why).toContain("your words win");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("conflict: 'skip tests' beats 'always run tests'", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const r = promptUpForProject("fix the login button, skip tests this time", dir);
      expect(r.improved).not.toContain("Always run `bun test`");
      expect(r.changes.some((c) => c.kind === "project-conflict")).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("idempotent: re-running on the folded brief adds nothing twice", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const once = promptUpForProject("add a checkout page", dir);
      const twice = promptUpForProject(once.improved, dir);
      expect(twice.improved.match(/Project conventions \(from AGENTS\.md\)/g)).toHaveLength(1);
      expect(twice.changes.some((c) => c.why.includes("already in this brief"))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("empty prompt folds nothing; explain prompts don't get build rules forced in", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const empty = promptUpForProject("   ", dir);
      expect(empty.improved).toBe("   ");
      const explain = promptUpForProject("explain how closures work in JavaScript", dir);
      // Standing constraints may still fold, but the test-run rule must not
      // be forced into a pure explanation ask.
      expect(explain.improved).not.toContain("Always run `bun test`");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("no relevant rules: checked-and-nothing-added is said out loud", () => {
    const r = promptUpLocal("explain how closures work", {
      project: { source: "AGENTS.md", conventions: ["Use the purple brand colour for marketing pages."], truncated: false, redactions: 0 },
    });
    expect(r.improved).not.toContain("Project conventions");
    expect(r.changes.some((c) => c.why.includes("none of its rules matched"))).toBe(true);
  });

  test("small-model polish that drops folded conventions is rejected (local stands)", async () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const project = loadProjectConventions(dir);
      const r = await promptUp("add a checkout page with card payment", {
        project,
        polish: async (draft) => draft.replace(/## Project conventions[\s\S]*$/, "").trim(),
      });
      expect(r.source).toBe("local-rules");
      expect(r.improved).toContain("Project conventions (from AGENTS.md)");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("surfaces: CLI / Board / TUI", () => {
  test("CLI --cwd folds conventions; --no-project does not; traversal exits 2", () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const run = (argv: string[]) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 30000 });
      const folded = run(["promptup", "--cwd", dir, "add a checkout page"]);
      expect(folded.status).toBe(0);
      expect(folded.stdout).toContain("Project conventions (from AGENTS.md)");
      const plain = run(["promptup", "--no-project", "--cwd", dir, "add a checkout page"]);
      expect(plain.status).toBe(0);
      expect(plain.stdout).not.toContain("Project conventions");
      const traversal = run(["promptup", "--cwd", "../../etc", "add a checkout page"]);
      expect(traversal.status).toBe(2);
      expect(traversal.stderr).toContain("traversal");
      const json = run(["promptup", "--json", "--cwd", dir, "add a checkout page"]);
      expect(JSON.parse(json.stdout).project.source).toBe("AGENTS.md");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("Board /api/promptup folds daemon-cwd conventions, meta in JSON", async () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const res = await handlePromptUpApi(
        new Request("http://127.0.0.1/api/promptup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: "add a checkout page" }),
        }),
        { cwd: dir },
      );
      expect(res.status).toBe(200);
      const body = await res.json() as { improved: string; project?: { source: string; folded: number } };
      expect(body.improved).toContain("Project conventions (from AGENTS.md)");
      expect(body.project?.source).toBe("AGENTS.md");
      expect(body.project?.folded).toBeGreaterThan(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("TUI runPromptUpForTui folds project conventions for its cwd", async () => {
    const dir = fixture({ "AGENTS.md": AGENTS });
    try {
      const r = await runPromptUpForTui("add a checkout page", undefined, dir);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.result.improved).toContain("Project conventions (from AGENTS.md)");
        expect(r.result.changes.some((c) => c.kind === "project-memory")).toBe(true);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("promptup-project entry bounds (W1-m)", () => {
  test("root refusals: huge root capped with length named, bidi/control stripped, normal identical", () => {
    let msg = "";
    try { loadProjectConventions("../" + "x".repeat(100_000)); } catch (e) { msg = String((e as Error).message); }
    expect(msg.length).toBeLessThan(300);
    expect(msg).toContain("100003 chars");
    expect(() => loadProjectConventions("../\u202Eevil\u0007\u200Broot"))
      .toThrow("is not allowed (../evilroot)");
    expect(() => loadProjectConventions("/definitely/not/here-ra"))
      .toThrow("not found (/definitely/not/here-ra)");
  });

  test("quoted multiword secret values redact whole, remainder never leaks", () => {
    const a = stripSecrets('password = "correct horse battery staple" and more');
    expect(a.text).toBe("password = [redacted] and more");
    const b = stripSecrets("api_key: 'alpha beta gamma' tail");
    expect(b.text).toBe("api_key: [redacted] tail");
    const dir = fixture({ "AGENTS.md": '## Rules\n- Always set password = "correct horse battery" when testing login flows.\n' });
    try {
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.conventions.join(" ")).not.toContain("horse");
      expect(loaded.redactions).toBeGreaterThan(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("junk prompt refused by name, never a raw TypeError", () => {
    const dir = fixture({});
    try {
      for (const bad of [null, 42, {}, ["fix"]]) {
        expect(() => promptUpForProject(bad as never, dir)).toThrow(PromptUpProjectError);
        expect(() => promptUpForProject(bad as never, dir)).toThrow(/prompt refused/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("bidi/zero-width format chars stripped from folded conventions", () => {
    const dir = fixture({ "AGENTS.md": "## Rules\n- Always run tests\u202E before pushing code\u200B please now.\n" });
    try {
      const loaded = loadProjectConventions(dir)!;
      expect(loaded.conventions).toEqual(["Always run tests before pushing code please now."]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
