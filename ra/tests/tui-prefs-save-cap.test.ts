// tui-prefs-save-cap.test.ts — savePrefs must never write a prefs file
// loadPrefs refuses (PREFS_MAX_BYTES). Pre-fix: a compact near-cap
// tui.json (unknown keys from other tools/versions, preserved by
// design) loaded, then one theme save re-serialised pretty past the
// cap — reload read {}, onboarded lost (wizard re-asks), and every
// later save refused the oversize file forever.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPrefs, savePrefs, PREFS_MAX_BYTES, type TuiPrefs } from "../src/tui/prefs.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempPath(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-prefs-cap-"));
  dirs.push(d);
  return join(d, "tui.json");
}
function fatPrefs(n: number): TuiPrefs {
  const obj: TuiPrefs = { onboarded: true };
  for (let i = 0; i < n; i++) obj[`k${i}`] = "v".repeat(50);
  return obj;
}

describe("tui prefs save cap", () => {
  test("save of compact near-cap prefs stays loadable, keys intact", () => {
    const p = tempPath();
    writeFileSync(p, JSON.stringify(fatPrefs(4300)));
    expect(statSync(p).size).toBeLessThanOrEqual(PREFS_MAX_BYTES);
    // Pretty form crosses the cap; compact must be used instead.
    expect(Buffer.byteLength(JSON.stringify(fatPrefs(4300), null, 2) + "\n"))
      .toBeGreaterThan(PREFS_MAX_BYTES);
    const r = savePrefs({ theme: "feverbug" }, p);
    expect(r.ok).toBe(true);
    expect(statSync(p).size).toBeLessThanOrEqual(PREFS_MAX_BYTES);
    const reloaded = loadPrefs(p);
    expect(reloaded.onboarded).toBe(true);
    expect(reloaded.theme).toBe("feverbug");
    expect(Object.keys(reloaded).length).toBe(4302);
    // And the next save still works (not bricked).
    expect(savePrefs({ theme: "x" }, p).ok).toBe(true);
    expect(loadPrefs(p).onboarded).toBe(true);
  });

  test("crossing save refuses by name, existing prefs byte-identical", () => {
    const p = tempPath();
    expect(savePrefs({ onboarded: true, theme: "a" }, p).ok).toBe(true);
    const before = readFileSync(p, "utf-8");
    const r = savePrefs({ theme: "y".repeat(300_000) }, p);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/prefs.*bytes.*cap|refusing/);
    expect(readFileSync(p, "utf-8")).toBe(before);
    expect(loadPrefs(p)).toEqual({ onboarded: true, theme: "a" });
  });

  test("multibyte counted as UTF-8 bytes, not chars", () => {
    const p = tempPath();
    // ~150k chars (under cap as chars) but ~300 KB as UTF-8 bytes.
    const r = savePrefs({ theme: "é".repeat(150_000) }, p);
    expect(r.ok).toBe(false);
    expect(existsSync(p)).toBe(false);
  });

  test("normal save byte-identical to pretty form", () => {
    const p = tempPath();
    const r = savePrefs({ onboarded: true, theme: "feverbug" }, p);
    expect(r.ok).toBe(true);
    expect(readFileSync(p, "utf-8"))
      .toBe(JSON.stringify({ onboarded: true, theme: "feverbug" }, null, 2) + "\n");
    expect(loadPrefs(p)).toEqual({ onboarded: true, theme: "feverbug" });
  });
});
