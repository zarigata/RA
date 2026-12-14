// tests/board-workflow-plain-warnings.test.ts — P9 loop: starter
// workflow plan warnings write-scope plain words. The warning used
// to list Starter write scopes as operator file/folder labels
// ("matrix.ts in harness", "group-{index}.ts in drafts"). Starter
// now reads what kind of places and how many; Advanced keeps the
// exact scopes. Mocked lane only — no workflow executed, no model,
// no paid API.

import { describe, expect, test } from "bun:test";
import { plainWriteScope } from "../src/server/plain-words.ts";
import { shapeWorkflowPreview } from "../src/server/board-workflow.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";

describe("plainWriteScope", () => {
  test("real matrix-refresh scopes read as kind + count, no names", () => {
    const scope = plainWriteScope([
      ".ra-workflows/matrix-refresh/drafts/group-{index}.ts",
      "ra/src/harness/matrix.ts",
      "ra/tests/harness-matrix.test.ts",
    ]);
    expect(scope.privateFile).toBe(false);
    expect(scope.text).toBe(
      "1 place decided when it runs, 1 code file, and 1 automatic-check file",
    );
    for (const leak of ["matrix", "harness", "drafts", "{index}", ".ts", "/"]) {
      expect(scope.text).not.toContain(leak);
    }
  });

  test("kinds: web, picture, text, data, settings, media, unknown", () => {
    expect(plainWriteScope(["site/index.html"]).text).toBe("1 web page file");
    expect(plainWriteScope(["art/logo.png", "art/banner.jpg"]).text).toBe("2 picture files");
    expect(plainWriteScope(["notes/readme.md"]).text).toBe("1 text file");
    expect(plainWriteScope(["exports/rows.csv"]).text).toBe("1 data file");
    expect(plainWriteScope(["app.toml"]).text).toBe("1 settings file");
    expect(plainWriteScope(["sound/theme.mp3"]).text).toBe("1 sound or video file");
    expect(plainWriteScope(["odd/thing.xyz"]).text).toBe("1 file");
    expect(plainWriteScope(["Makefile"]).text).toBe("1 file");
  });

  test("folders read by role, never by operator name", () => {
    expect(plainWriteScope(["src"]).text).toBe("1 code folder");
    expect(plainWriteScope(["tests"]).text).toBe("1 automatic-check folder");
    expect(plainWriteScope(["docs"]).text).toBe("1 writing folder");
    expect(plainWriteScope(["assets"]).text).toBe("1 pictures-and-sounds folder");
    expect(plainWriteScope(["scripts"]).text).toBe("1 saved-helpers folder");
    expect(plainWriteScope(["src/**/*.ts"]).text).toBe("1 code folder");
    expect(plainWriteScope(["bakery/orders"]).text).toBe("1 folder in your project");
    expect(plainWriteScope(["."]).text).toBe("your whole project folder");
    expect(plainWriteScope([".."]).text).toBe("1 folder outside your project");
    expect(plainWriteScope(["../sibling"]).text).toBe("1 folder outside your project");
    expect(plainWriteScope(["/"]).text).toBe("a folder covering the whole computer");
    expect(plainWriteScope(["~"], "/home/someone").text).toBe("your home folder");
    expect(plainWriteScope(["/home/someone"], "/home/someone").text).toBe("your home folder");
  });

  test("private scopes flag first and are never named", () => {
    const scope = plainWriteScope([
      "src/app.ts",
      "/home/someone/bakery/.env",
      "keys/prod.key",
      "C:\\Users\\someone\\api-token.txt",
      "~/.ssh/id_rsa",
      "secrets/notes.txt",
    ]);
    expect(scope.privateFile).toBe(true);
    expect(scope.text.startsWith("5 private files")).toBe(true);
    for (const leak of [".env", "prod.key", "api-token", "id_rsa", "someone", "secrets", "C:"]) {
      expect(scope.text).not.toContain(leak);
    }
  });

  test("placeholders and duplicates: decided once, counted once", () => {
    expect(plainWriteScope(["{input.fixFile}", "{input.fixFile}"]).text)
      .toBe("1 place decided when it runs");
    expect(plainWriteScope(["src/a.ts", "src/a.ts", "src/b.ts"]).text)
      .toBe("2 code files");
  });

  test("many scopes cap at four kinds with an honest remainder", () => {
    const scope = plainWriteScope([
      "a.ts", "b.html", "c.png", "d.md", "e.csv", "f.toml", "g.mp3",
    ]);
    expect(scope.text).toContain("3 more places");
    expect(scope.text.split(",").length).toBeLessThanOrEqual(5);
    const huge = plainWriteScope(
      Array.from({ length: 600 }, (_, i) => `src/file-${i}.ts`),
    );
    expect(huge.text).toContain("more places");
    expect(huge.text.length).toBeLessThan(120);
  });

  test("hostile and empty input never leak or invent", () => {
    expect(plainWriteScope([])).toEqual({ text: "", privateFile: false });
    expect(plainWriteScope(undefined)).toEqual({ text: "", privateFile: false });
    expect(plainWriteScope("src")).toEqual({ text: "", privateFile: false });
    expect(plainWriteScope([42, null, ""])).toEqual({ text: "1 folder in your project", privateFile: false });
    const hostile = plainWriteScope([
      `src/${"x".repeat(400)}.ts`,
      "src/\u0000\u001b[31mred.ts",
      "/home/someone/sk-abcdefghijklmnopqrstuvwx1234567890.txt",
    ]);
    for (const leak of ["xxxx", "someone", "sk-", "\u001b"]) {
      expect(hostile.text).not.toContain(leak);
    }
    expect(hostile.privateFile).toBe(true);
  });
});

describe("starter plan preview warnings (hostile)", () => {
  const def: WorkflowDef = {
    name: "matrix-refresh",
    description: "Refresh the table",
    budgetTokens: 10_000,
    steps: [
      {
        kind: "agent", id: "draft", role: "scout", prompt: "x", budgetTokens: 1_000,
        write: true,
        scopes: [
          ".ra-workflows/matrix-refresh/drafts/group-{index}.ts",
          "ra/src/harness/matrix.ts",
          "ra/tests/harness-matrix.test.ts",
          "/home/someone/bakery/.env",
        ],
      },
    ],
  };

  test("plainWarnings kind+count only; warnings/writes raw for advanced", () => {
    const p = shapeWorkflowPreview(def, "/w/matrix-refresh.ts", {}, "recorded");
    const plain = p.plainWarnings.join(" ");
    expect(plain).toContain("1 private file");
    expect(plain).toContain("1 place decided when it runs");
    expect(plain).toContain("1 code file");
    expect(plain).toContain("1 automatic-check file");
    for (const leak of ["matrix.ts", "harness", "drafts", "{index}", ".env", "someone", ".ts"]) {
      expect(plain).not.toContain(leak);
    }
    expect(p.privateFile).toBe(true);
    // Advanced raw fields unchanged.
    expect(p.warnings.join(" ")).toContain("group-{index}.ts");
    expect(p.writes).toContain("ra/src/harness/matrix.ts");
  });

  test("clean plan: no private flag, plain scope sentence", () => {
    const clean: WorkflowDef = {
      ...def,
      steps: [{ ...def.steps[0]!, scopes: ["src"] } as WorkflowDef["steps"][number]],
    };
    const p = shapeWorkflowPreview(clean, "/w/x.ts", {}, "recorded");
    expect(p.privateFile).toBeUndefined();
    expect(p.plainWarnings.join(" ")).toContain("Some steps can change files: 1 code folder.");
  });
});
