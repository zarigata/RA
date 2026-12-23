// W1-m: list-imported/verify manifest-row render bounds.
// Negative control (2026-12-23 probe at dfbbcc8): null manifest
// row raw-threw TypeError on both list-imported (r.id) and verify
// (r.hookDefs), 100K id/path/note/source rendered whole (300,086
// chars list, 200,143 verify), 5,000 rows rendered whole
// (152,826 / 368,941 chars). No paid models.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pluginsCommand, PLUGINS_RENDER_ROWS_MAX } from "../src/commands/plugins.ts";
import { verifyImported } from "../src/plugins/import.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
const huge = "x".repeat(100_000);

function homeWith(imports: unknown): string {
  const home = tmp.dir("ra-plugins-manifest-");
  mkdirSync(join(home, ".ra"), { recursive: true });
  writeFileSync(join(home, ".ra", "imports.json"), JSON.stringify({ imports }));
  return home;
}

describe("plugins manifest-row render bounds", () => {
  test("junk rows named, never raw TypeError (list + verify)", () => {
    for (const row of [null, "junk", 42, [1, 2]]) {
      const home = homeWith([row]);
      const list = pluginsCommand(["list-imported"], { home });
      expect(list.code).toBe(0);
      expect(list.text).toContain("junk manifest row");
      const verify = pluginsCommand(["verify"], { home });
      expect(verify.code).toBe(1);
      expect(verify.text).toContain("(junk manifest row) [mismatch]");
      expect(verifyImported(home)[0].state).toBe("mismatch");
    }
  });

  test("huge fields truncated by name in list and verify renders", () => {
    const home = homeWith([{ id: huge, name: huge, targetPath: huge, note: huge, installSource: huge, targetDigest: huge }]);
    const list = pluginsCommand(["list-imported"], { home });
    expect(list.text.length).toBeLessThan(3_000);
    expect(list.text).toContain("[id truncated in plugins render: 100000 chars");
    expect(list.text).toContain("[target path truncated in plugins render");
    expect(list.text).toContain("[install source truncated in plugins render");
    const verify = pluginsCommand(["verify"], { home });
    expect(verify.text.length).toBeLessThan(3_000);
    expect(verify.text).toContain("truncated in plugins render");
  });

  test("row count capped with named omission; at-cap no omission", () => {
    const many = Array.from({ length: 5_000 }, (_, i) => ({ id: `p${i}`, name: `p${i}`, targetPath: null }));
    const home = homeWith(many);
    const list = pluginsCommand(["list-imported"], { home });
    expect(list.text).toContain(`Showing ${PLUGINS_RENDER_ROWS_MAX} of 5000 imports`);
    expect(list.text).not.toContain("p4999");
    const verify = pluginsCommand(["verify"], { home });
    expect(verify.text).toContain(`Showing ${PLUGINS_RENDER_ROWS_MAX} of 5000 imports`);
    const atCap = homeWith(many.slice(0, PLUGINS_RENDER_ROWS_MAX));
    expect(pluginsCommand(["list-imported"], { home: atCap }).text).not.toContain("omitted in plugins render");
  });

  test("junk field types never crash or fake hooks-runnable", () => {
    const home = homeWith([{ id: 42, name: 42, targetPath: 7, note: {}, installSource: [], hooksEnabled: "yes", targetDigest: 9, hookDefs: "junk", hookDigest: 9 }]);
    const list = pluginsCommand(["list-imported"], { home });
    expect(list.code).toBe(0);
    expect(list.text).not.toContain("[hooks RUNNABLE]");
    expect(list.text).toContain("[unpinned]");
    const verify = pluginsCommand(["verify"], { home });
    expect(verify.code).toBe(0);
    expect(verify.text).toContain("[unpinned]");
  });

  test("normal manifest listing and verify byte-identical shape", () => {
    const home = homeWith([
      { id: "skill:demo", name: "demo", targetPath: "/tmp/demo.md", hooksEnabled: true, targetDigest: "sha256:abcdef0123456789", installSource: "local:/src" },
      { id: "mcp:demo", name: "demo-mcp", targetPath: null, note: "paste-only snippet" },
    ]);
    const list = pluginsCommand(["list-imported"], { home });
    expect(list.text).toContain("  skill:demo → /tmp/demo.md [hooks RUNNABLE] [pin sha256:abcdef012345…] [src local:/src]");
    expect(list.text).toContain("  mcp:demo → (no files — paste-only snippet) [unpinned]");
    const verify = pluginsCommand(["verify"], { home });
    expect(verify.text).toContain("2 import(s), 1 refused");
    expect(verify.text).toContain("✗ skill:demo [missing] installed target vanished: /tmp/demo.md");
    expect(verify.code).toBe(1);
  });
});
