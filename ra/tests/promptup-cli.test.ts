// promptup-cli.test.ts — P9.5 `ra promptup` CLI surface (coordinator wiring).
// Pins: improved brief + what-changed list, --json contract, usage exit 2,
// concrete details preserved through the CLI.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function run(argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 30000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("ra promptup CLI (P9.5)", () => {
  test("vague ask becomes a structured brief with what-changed list", () => {
    const r = run(["promptup", "make a todo app with login and dark mode"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("## Goal");
    expect(r.stdout).toContain("## Done when");
    expect(r.stdout).toContain("What PromptUp changed");
  });

  test("--json returns the PromptUpResult contract", () => {
    const r = run(["promptup", "--json", "fix the login button on Safari"]);
    expect(r.status).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.original).toBe("fix the login button on Safari");
    expect(parsed.improved).toContain("Safari");
    expect(parsed.source).toBe("local-rules");
    expect(Array.isArray(parsed.changes)).toBe(true);
    expect(parsed.changes.length).toBeGreaterThan(0);
    for (const c of parsed.changes) {
      expect(typeof c.kind).toBe("string");
      expect(typeof c.why).toBe("string");
    }
  });

  test("concrete details survive verbatim through the CLI", () => {
    const r = run(["promptup", "--json", 'add a +50 card costing $4.99 in src/cards.ts, label it "Save and continue, please"']);
    expect(r.status).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.improved).toContain("+50");
    expect(parsed.improved).toContain("$4.99");
    expect(parsed.improved).toContain("src/cards.ts");
    expect(parsed.improved).toContain("Save and continue, please");
  });

  test("missing prompt is a named usage error, exit 2", () => {
    const r = run(["promptup"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Usage: ra promptup");
  });

  test("help topic exists", () => {
    const r = run(["help", "promptup"]);
    expect(r.status).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("promptup");
  });
});
