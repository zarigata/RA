// W1-m apply-profiles-cli hostile-content bounds (2026-12-26).
// Probe pre-fix: duplicate id in one batch inserted 3x (pins counted
// duplicates), >256 entries / oversize entry died as uncaught stack
// dumps, and updateCountPins throwing (total >100k) ran AFTER the
// matrix write, leaving a partial apply. applyCandidatesToMatrix had
// the same in-batch duplicate hole. Sane behaviour unchanged.
import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyCandidatesToMatrix } from "../src/legion/pilot.ts";

const CLI = join(import.meta.dir, "../src/legion/apply-profiles-cli.ts");
const MATRIX_SRC = 'export const HARNESS_PROFILES = [\n  profile("a", {\n  }),\n];\n';

function setup(drafts: Record<string, string>, matrixSrc = MATRIX_SRC) {
  const d = mkdtempSync(join(tmpdir(), "ra-apply-profiles-"));
  const matrix = join(d, "matrix.ts"), testF = join(d, "matrix.test.ts"), draftsDir = join(d, "drafts");
  mkdirSync(draftsDir);
  writeFileSync(matrix, matrixSrc);
  writeFileSync(testF, "expect(HARNESS_PROFILES.length).toBe(1);\n");
  for (const [n, c] of Object.entries(drafts)) writeFileSync(join(draftsDir, n), c);
  const run = () => spawnSync("bun", ["run", CLI, matrix, testF, draftsDir], { encoding: "utf-8", timeout: 30_000 });
  return { d, matrix, testF, run };
}

describe("legion apply-profiles hostile-content bounds", () => {
  test("duplicate id within/across drafts inserts once; pins count uniques", () => {
    const s = setup({
      "group-1.ts": '  profile("b", {\n  }),\n  profile("b", {\n  }),',
      "group-2.ts": '  profile("b", {\n  }),\n  profile("c", {\n  }),',
    });
    try {
      const r = s.run();
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("inserted:b,c");
      expect(r.stdout).toContain("total profiles: 3");
      const m = readFileSync(s.matrix, "utf-8");
      expect((m.match(/profile\("b"/g) ?? []).length).toBe(1);
      expect(readFileSync(s.testF, "utf-8")).toContain("toBe(3)");
      // Idempotent re-run: nothing new inserted.
      const r2 = s.run();
      expect(r2.status).toBe(0);
      expect(r2.stdout).toContain("inserted:\n");
      expect(readFileSync(s.matrix, "utf-8")).toBe(m);
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });

  test(">256 entries refuses by name, nothing written, no stack dump", () => {
    const many = Array.from({ length: 300 }, (_, i) => `  profile("m${i}", {\n  }),`).join("\n");
    const s = setup({ "group-1.ts": many });
    try {
      const r = s.run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("refusing, nothing written");
      expect(r.stderr).not.toContain("at insertMatrixEntries");
      expect(readFileSync(s.matrix, "utf-8")).toBe(MATRIX_SRC);
      expect(readFileSync(s.testF, "utf-8")).toContain("toBe(1)");
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });

  test("oversize single entry refuses by name, nothing written", () => {
    const s = setup({ "group-1.ts": '  profile("big", {\n    note: "' + "x".repeat(300_000) + '",\n  }),' });
    try {
      const r = s.run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("refusing, nothing written");
      expect(readFileSync(s.matrix, "utf-8")).toBe(MATRIX_SRC);
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });

  test("count-pin refusal happens BEFORE any write (no partial apply)", () => {
    const many = Array.from({ length: 100_001 }, () => '  profile("x", {\n  }),').join("\n");
    const src = `export const HARNESS_PROFILES = [\n${many}\n];\n`;
    const s = setup({ "group-1.ts": '  profile("b", {\n  }),' }, src);
    try {
      const r = s.run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("refusing, nothing written");
      expect(readFileSync(s.matrix, "utf-8")).toBe(src);
      expect(readFileSync(s.testF, "utf-8")).toContain("toBe(1)");
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });

  test("applyCandidatesToMatrix dedupes duplicate ids in one batch", () => {
    const cand = (id: string) => ({ id, model: id, family: "f", tier: "mid-cloud", aliases: [id], patch: {}, evidence: "e" });
    const out = applyCandidatesToMatrix(MATRIX_SRC, [cand("b"), cand("b"), cand("a")] as never);
    expect(out.inserted).toEqual(["b"]);
    expect((out.source.match(/profile\("b"/g) ?? []).length).toBe(1);
  });
});
