// imports-manifest-save-cap.test.ts — saveManifest must never write a
// manifest loadManifest refuses (IMPORT_MANIFEST_MAX_BYTES). Pre-fix:
// compact hook-heavy manifest loaded, then even a remove re-serialised
// pretty past the cap and bricked import/remove/verify forever.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importEntry, loadManifest, removeImported, manifestPath, IMPORT_MANIFEST_MAX_BYTES } from "../src/plugins/import.ts";

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "ra-imp-cap-"));
  mkdirSync(join(home, ".ra"), { recursive: true });
  return home;
}
const hookRec = (i: number) => ({
  id: `s:plugin:p${i}`, source: "claude-code", kind: "plugin", name: `p${i}`,
  originPath: "/x", targetPath: null, importedAt: "2026-12-26T00:00:00Z",
  hookDefs: Array.from({ length: 200 }, (_, j) => ({ event: "SessionStart", matcher: "*", command: `echo ${j} ${"y".repeat(40)}`, timeout: 30 })),
});
function seedCompactNearCap(home: string): number {
  const imports: unknown[] = [];
  let body = "";
  while (body.length < IMPORT_MANIFEST_MAX_BYTES - 60_000) { imports.push(hookRec(imports.length)); body = JSON.stringify({ imports }); }
  writeFileSync(manifestPath(home), body);
  return imports.length;
}

describe("imports manifest save cap", () => {
  test("remove from compact near-cap manifest stays loadable, records intact", () => {
    const home = tempHome();
    try {
      const n = seedCompactNearCap(home);
      expect(loadManifest(home).imports.length).toBe(n);
      expect(removeImported("p0", home)).toBe(true);
      expect(statSync(manifestPath(home)).size).toBeLessThanOrEqual(IMPORT_MANIFEST_MAX_BYTES);
      const after = loadManifest(home).imports;
      expect(after.length).toBe(n - 1);
      expect(after[0]!.name).toBe("p1");
      expect(after[0]!.hookDefs!.length).toBe(200);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("import crossing the cap refuses by name, manifest byte-identical", () => {
    const home = tempHome();
    try {
      // Seed compact within a few hundred bytes of the cap so one more
      // record crosses even compact serialisation.
      const imports: unknown[] = [hookRec(0)];
      let body = JSON.stringify({ imports });
      const filler = { ...hookRec(1), name: "filler", id: "s:plugin:filler", hookDefs: undefined, note: "" };
      imports.push(filler);
      const base = JSON.stringify({ imports }).length;
      filler.note = "x".repeat(IMPORT_MANIFEST_MAX_BYTES - base - 100);
      body = JSON.stringify({ imports });
      writeFileSync(manifestPath(home), body);
      expect(() => importEntry(
        { source: "claude-code", kind: "mcp", name: "new-mcp", path: "/x", data: { command: "echo" } } as never,
        home,
      )).toThrow(/over the 4194304-byte read cap/);
      expect(readFileSync(manifestPath(home), "utf8")).toBe(body);
      expect(loadManifest(home).imports.length).toBe(2);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("multibyte bytes-not-chars: refusal leaves manifest and files untouched", () => {
    const home = tempHome();
    try {
      const target = join(home, "victim.md");
      writeFileSync(target, "keep me");
      const imports = [
        { id: "s:command:victim", source: "claude-code", kind: "command", name: "victim", originPath: "/x", targetPath: target, importedAt: "2026-12-26T00:00:00Z" },
        { id: "s:plugin:fat", source: "claude-code", kind: "plugin", name: "fat", originPath: "/x", targetPath: null, importedAt: "2026-12-26T00:00:00Z", note: "" },
      ];
      // Chars under cap, UTF-8 bytes over it (é = 2 bytes).
      const base = JSON.stringify({ imports }).length;
      imports[1]!.note = "é".repeat(Math.floor((IMPORT_MANIFEST_MAX_BYTES - base) / 2) + 1000);
      const body = JSON.stringify({ imports });
      expect(body.length).toBeLessThan(IMPORT_MANIFEST_MAX_BYTES);
      expect(Buffer.byteLength(body, "utf-8")).toBeGreaterThan(IMPORT_MANIFEST_MAX_BYTES);
      writeFileSync(manifestPath(home), body);
      // Loader refuses oversize bytes already; use a loadable variant:
      // shrink note so file loads, but removing victim still crosses
      // only if bytes counted — instead assert save path via import.
      imports[1]!.note = "é".repeat(Math.floor((IMPORT_MANIFEST_MAX_BYTES - base - 100) / 2));
      const loadable = JSON.stringify({ imports });
      writeFileSync(manifestPath(home), loadable);
      expect(loadManifest(home).imports.length).toBe(2);
      expect(() => importEntry(
        { source: "claude-code", kind: "mcp", name: "new-mcp", path: "/x", data: { command: "echo" } } as never,
        home,
      )).toThrow(/over the 4194304-byte read cap/);
      expect(readFileSync(manifestPath(home), "utf8")).toBe(loadable);
      expect(existsSync(target)).toBe(true);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("normal manifest byte-identical pretty", () => {
    const home = tempHome();
    try {
      const r = importEntry(
        { source: "claude-code", kind: "mcp", name: "tiny", path: "/x", data: { command: "echo" } } as never,
        home,
      );
      expect(r.status).toBe("imported");
      const raw = readFileSync(manifestPath(home), "utf8");
      expect(raw).toBe(JSON.stringify({ imports: [r.record] }, null, 2));
      expect(loadManifest(home).imports.length).toBe(1);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
