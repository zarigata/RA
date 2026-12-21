// tests/board-skill-md-bounded.test.ts — W1-m residual 2026-12-21:
// Board skill edit/import read SKILL.md whole unbounded while the
// loader caps it at SKILL_MD_MAX_BYTES (1 MiB). A hostile/huge
// SKILL.md hung edit-open (>35 s on a 200 MB file, proven pre-fix)
// and buffered whole into the daemon on import collision hashing.
// Now: edit load/save bounded at the loader cap with an honest
// oversize lock (never truncates), import collision hash streamed
// in fixed chunks (digest identical, same-size swaps still caught).

import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBoardSkillEdit, saveBoardSkillEdit } from "../src/server/board-skills-edit.ts";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";
import { SKILL_MD_MAX_BYTES } from "../src/skills.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-md-bounded-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;
const editOpts = (f: F) => ({ cwd: f.proj, home: f.home, bundledDir: f.bundled });

const md = (name: string, body = `Body of ${name}.`) =>
  `---\nname: ${name}\ndescription: Does ${name} things.\n---\n\n# ${name}\n\n${body}\n`;

/** Sparse SKILL.md of `size` bytes with valid frontmatter at the head. */
function writeSparseSkill(f: F, name: string, size: number): string {
  const dir = join(f.home, ".ra", "skills", name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "SKILL.md");
  writeFileSync(path, md(name));
  truncateSync(path, size);
  return path;
}

describe("board skill edit: SKILL.md bounded at loader cap", () => {
  test("oversize SKILL.md locks honestly on load, no fields, no hang", () => {
    const f = fixture();
    const path = writeSparseSkill(f, "big", SKILL_MD_MAX_BYTES + 4096);
    for (const mode of ["starter", "advanced"] as const) {
      const out = loadBoardSkillEdit({ name: "big", mode }, editOpts(f));
      if (!out.ok) throw new Error(out.message);
      expect(out.value.editable).toBe(false);
      expect(out.value.lockReason).toContain(`${SKILL_MD_MAX_BYTES + 4096} bytes`);
      expect(out.value.lockReason).toContain(`${SKILL_MD_MAX_BYTES}-byte`);
      expect(out.value.plainLockReason).toContain("far larger");
      expect(out.value.baseSha256).toBeUndefined();
      expect(out.value.instructions).toBeUndefined();
    }
    expect(statSync(path).size).toBe(SKILL_MD_MAX_BYTES + 4096);
  });

  test("oversize save refuses locked and leaves the file untouched", () => {
    const f = fixture();
    const path = writeSparseSkill(f, "big", SKILL_MD_MAX_BYTES * 4);
    const out = saveBoardSkillEdit(
      { name: "big", mode: "advanced", baseSha256: "0".repeat(64), description: "New.", instructions: "Do it." },
      editOpts(f),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(422);
      expect(out.error).toBe("skill_edit_locked");
    }
    expect(statSync(path).size).toBe(SKILL_MD_MAX_BYTES * 4);
  });

  test("normal skill still loads editable and saves (bound is not a break)", () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), md("alpha"));
    const load = loadBoardSkillEdit({ name: "alpha", mode: "advanced" }, editOpts(f));
    if (!load.ok) throw new Error(load.message);
    expect(load.value.editable).toBe(true);
    const save = saveBoardSkillEdit(
      { name: "alpha", mode: "advanced", baseSha256: load.value.baseSha256, description: "Does alpha things.", instructions: "New body." },
      editOpts(f),
    );
    if (!save.ok) throw new Error(save.message);
    expect(readFileSync(join(dir, "SKILL.md"), "utf-8")).toContain("New body.");
  });

  test("SKILL.md as a directory is refused by name, never opened", () => {
    const f = fixture();
    mkdirSync(join(f.home, ".ra", "skills", "odd", "SKILL.md"), { recursive: true });
    const out = loadBoardSkillEdit({ name: "odd", mode: "advanced" }, editOpts(f));
    // Enumeration already excludes a non-file SKILL.md; the bounded
    // read is the second wall. Either way: named refusal, no hang.
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.status).toBe(404);
  });
});

describe("board skill import: collision hash streamed", () => {
  test("huge existing SKILL.md: force preview + unchanged confirm installs", async () => {
    const f = fixture();
    writeSparseSkill(f, "alpha", 32 * 1024 * 1024);
    const mgr = new BoardSkillImportManager(editOpts(f));
    const text = md("alpha", "Replacement body.");
    const first = await mgr.preview({ kind: "paste", text });
    if (!first.ok) throw new Error(first.message);
    expect(first.value.token).toBeUndefined();
    const forced = await mgr.preview({ kind: "paste", text, force: true });
    if (!forced.ok) throw new Error(forced.message);
    expect(forced.value.token).toBeTruthy();
    const out = mgr.confirm(forced.value.token);
    if (!out.ok) throw new Error(out.message);
    expect(readFileSync(join(f.home, ".ra", "skills", "alpha", "SKILL.md"), "utf-8")).toBe(text);
  });

  test("same-size content swap of huge existing SKILL.md refuses at confirm", async () => {
    const f = fixture();
    const path = writeSparseSkill(f, "alpha", 32 * 1024 * 1024);
    const mgr = new BoardSkillImportManager(editOpts(f));
    const forced = await mgr.preview({ kind: "paste", text: md("alpha", "Replacement."), force: true });
    if (!forced.ok) throw new Error(forced.message);
    // Same size, different bytes deep in the file: a size-only mark
    // would miss this; the streamed digest must not.
    const fd = openSync(path, "r+");
    writeSync(fd, Buffer.from("SWAPPED"), 0, 7, 16 * 1024 * 1024);
    closeSync(fd);
    const out = mgr.confirm(forced.value.token);
    expect(out.ok).toBe(false);
    expect(statSync(path).size).toBe(32 * 1024 * 1024);
  });
});
