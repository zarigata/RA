// W1-m residual (2026-12-20): compaction re-injection read bounds.
// buildReinjectionSet read todos.json/plan.md/edited files whole then
// sliced (huge file OOMs compaction, fifo blocks it) and rendered the
// open-todo list uncapped. Now stat-first caps PROVISIONAL, oversize
// named, non-files never opened, caller caps clamped.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReinjectionSet, COMPACTION_TODOS_MAX_BYTES, COMPACTION_PER_FILE_CHAR_CAP_MAX } from "../src/compaction.ts";

function fixture(fn: (cwd: string) => void) {
  const cwd = mkdtempSync(join(tmpdir(), "ra-compact-bounds-"));
  try { mkdirSync(join(cwd, ".ra"), { recursive: true }); fn(cwd); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
}
const sparse = (path: string, size: number, head = "") => {
  writeFileSync(path, head); const fd = openSync(path, "r+"); truncateSync(fd, size); closeSync(fd);
};

describe("compaction re-injection read bounds", () => {
  test("oversize todos.json named too large, untouched, no parse", () => fixture((cwd) => {
    const p = join(cwd, ".ra", "todos.json");
    sparse(p, COMPACTION_TODOS_MAX_BYTES + 1, '[{"id":1,"text":"x","done":false}]');
    const item = buildReinjectionSet({ cwd, editedFiles: [], maxFiles: 5 }).find((i) => i.name.includes("todos"));
    expect(item?.body).toContain("too large to re-inject");
    expect(statSync(p).size).toBe(COMPACTION_TODOS_MAX_BYTES + 1);
  }));
  test("huge plan.md and edited file are head reads, labelled truncated", () => fixture((cwd) => {
    sparse(join(cwd, ".ra", "plan.md"), 50 * 1024 * 1024, "PLAN-HEAD\n");
    sparse(join(cwd, "big.ts"), 50 * 1024 * 1024, "FILE-HEAD\n");
    const items = buildReinjectionSet({ cwd, editedFiles: ["big.ts"], maxFiles: 5 });
    for (const name of [".ra/plan.md", "big.ts"]) {
      const item = items.find((i) => i.name === name)!;
      expect(item.body.length).toBeLessThan(4_100);
      expect(item.body).toContain("truncated at 4000 chars");
    }
    expect(items.find((i) => i.name === "big.ts")!.body).toContain("FILE-HEAD");
  }));
  test("fifo plan/edited/todos never opened (no block), named unreadable", () => fixture((cwd) => {
    for (const p of [join(cwd, ".ra", "plan.md"), join(cwd, ".ra", "todos.json"), join(cwd, "pipe.ts")])
      expect(spawnSync("mkfifo", [p]).status).toBe(0);
    const items = buildReinjectionSet({ cwd, editedFiles: ["pipe.ts"], maxFiles: 5 });
    expect(items.find((i) => i.name === ".ra/plan.md")?.body).toContain("unreadable");
    expect(items.find((i) => i.name.includes("todos"))?.body).toContain("unreadable");
    expect(items.find((i) => i.name === "pipe.ts")?.body).toContain("unreadable");
  }));
  test("many open todos rendered capped + labelled; malformed entries skipped", () => fixture((cwd) => {
    const todos = Array.from({ length: 5_000 }, (_, i) => ({ id: i, text: `task ${i} ${"x".repeat(40)}`, done: false }));
    writeFileSync(join(cwd, ".ra", "todos.json"), JSON.stringify([...todos, null, { text: 3 }, "junk"]));
    const item = buildReinjectionSet({ cwd, editedFiles: [], maxFiles: 5 }).find((i) => i.name.includes("todos"))!;
    expect(item.body.length).toBeLessThan(4_100);
    expect(item.body).toContain("5000 open todos total");
  }));
  test("hostile caller caps clamped; normal sizes unchanged", () => fixture((cwd) => {
    writeFileSync(join(cwd, "a.ts"), "y".repeat(200_000));
    writeFileSync(join(cwd, ".ra", "todos.json"), JSON.stringify([{ id: 1, text: "ship", done: false }]));
    const items = buildReinjectionSet({ cwd, editedFiles: ["a.ts"], maxFiles: Number.NaN, charCapPerFile: Number.POSITIVE_INFINITY });
    expect(items.filter((i) => i.kind === "file")).toEqual([]); // NaN maxFiles -> none, not all
    const items2 = buildReinjectionSet({ cwd, editedFiles: ["a.ts"], maxFiles: 5, charCapPerFile: 10 ** 12 });
    const f = items2.find((i) => i.name === "a.ts")!;
    expect(f.body.length).toBeLessThan(COMPACTION_PER_FILE_CHAR_CAP_MAX + 100);
    expect(f.body).toContain(`truncated at ${COMPACTION_PER_FILE_CHAR_CAP_MAX} chars`);
    expect(items2.find((i) => i.name.includes("todos"))?.body).toBe("- [ ] 1. ship");
  }));
});
