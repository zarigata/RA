// P12.5 slice 12: production brand assets core pack.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { BRAND, brandFaviconSvg } from "../src/brand.ts";
import { BOARD_FAVICON_SVG, buildBoardState, AgentTreeStore, renderBoard } from "../src/server/web.ts";

const root = join(import.meta.dir, "..", "..");
const dir = join(root, "assets", "brand");
const read = (f: string) => readFileSync(join(dir, f), "utf8");
const SVGS = ["mascot.svg","icon-onecolor.svg","wordmark.svg","favicon.svg","lockup-dark.svg","lockup-light.svg","social-card.svg","readme-header.svg"];
const registryHex = new Set(
  [...Object.values(BRAND.theme.dark), ...Object.values(BRAND.theme.light)]
    .map((v) => v.toUpperCase()),
);
function pngSize(f: string): [number, number] {
  const b = readFileSync(join(dir, f));
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}
function luminance(hex: string): number {
  const ch = (i: number) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("FEVERBUG production assets (P12.5 slice 12)", () => {
  test("all core files exist; registry paths resolve", () => {
    for (const f of [...SVGS, "mascot.png","social-card.png","readme-header.png",
      "lockup-dark.png","lockup-light.png","ascii.txt","PROVENANCE.md",
      ...[16,32,64,128,256].map((s) => `favicon-${s}.png`)])
      expect(existsSync(join(dir, f)), f).toBe(true);
    for (const p of Object.values(BRAND.assets))
      expect(existsSync(join(root, p)), p).toBe(true);
    expect(read("ascii.txt")).toContain("FEVERBUG");
  });

  test("SVGs well-formed shell, no script/external refs, registry colours only", () => {
    for (const f of SVGS) {
      const s = read(f);
      expect(s.startsWith("<svg "), f).toBe(true);
      expect(s.trimEnd().endsWith("</svg>"), f).toBe(true);
      expect(s).toContain("viewBox=");
      expect(s).not.toContain("<script");
      expect(s.replace("http://www.w3.org/2000/svg", "")).not.toContain("http");
      expect(s).not.toContain("href=");
      for (const m of s.matchAll(/#[0-9A-Fa-f]{6}/g))
        expect(registryHex.has(m[0].toUpperCase()), `${f} ${m[0]}`).toBe(true);
    }
  });

  test("mascot master transparent (no full-bleed bg), CRT-beetle parts present", () => {
    const s = read("mascot.svg");
    expect(s).toContain('viewBox="0 0 512 512"');
    expect(s).not.toMatch(/<rect width="512"/);
    expect(s).toContain(BRAND.theme.dark.cream); // CRT case
    expect(s).toContain(BRAND.theme.dark.lime);
    expect(s).toContain(BRAND.theme.dark.cyan);
    expect(pngSize("mascot.png")).toEqual([512, 512]);
    const b = readFileSync(join(dir, "mascot.png"));
    expect([4, 6]).toContain(b[25]); // PNG colour type has alpha
  });

  test("one-color icon single fill; wordmark is paths, no font dependency", () => {
    const hexes = new Set([...read("icon-onecolor.svg").matchAll(/#[0-9A-Fa-f]{6}/g)]
      .map((m) => m[0].toUpperCase()));
    expect(hexes).toEqual(new Set([BRAND.theme.dark.blackInk.toUpperCase()]));
    const w = read("wordmark.svg");
    expect(w).not.toContain("<text");
    expect(w).not.toContain("font-family");
    expect((w.match(/<rect|<path/g) ?? []).length).toBeGreaterThan(20);
  });

  test("favicon set dimensions + social/readme dimensions", () => {
    for (const s of [16, 32, 64, 128, 256])
      expect(pngSize(`favicon-${s}.png`)).toEqual([s, s]);
    expect(pngSize("social-card.png")).toEqual([1200, 630]);
    expect(pngSize("readme-header.png")).toEqual([1600, 400]);
    expect(read("social-card.svg")).toContain('viewBox="0 0 1200 630"');
  });

  test("lockups present, transparent, AA text pairings computed", () => {
    for (const f of ["lockup-dark.svg", "lockup-light.svg"]) {
      expect(read(f)).not.toMatch(/<rect width="1[0-9]{3}"/);
      expect(read(f)).toContain(BRAND.theme.dark.cream);
    }
    const d = BRAND.theme.dark, l = BRAND.theme.light;
    for (const [fg, bg] of [[d.ink, d.void], [d.lime, d.void], [d.cyan, d.void],
      [d.blackInk, l.canvas], [l.violet, l.canvas]] as const)
      expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  test("weight budget: pack < 500 KB, favicon < 1 KB", () => {
    const total = readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
    expect(total).toBeLessThan(500_000);
    expect(BOARD_FAVICON_SVG.length).toBeLessThan(1024);
  });

  test("provenance inventory matches disk", () => {
    const doc = read("PROVENANCE.md");
    expect(doc).toContain("hand-authored");
    expect(doc).toContain("bun scripts/brand-assets.ts");
    for (const f of readdirSync(dir).filter((f) => f !== "PROVENANCE.md")) {
      expect(doc, f).toContain(`| ${f} | ${statSync(join(dir, f)).size} |`);
    }
  });

  test("Board wiring: served favicon == production asset, header CRT mark", () => {
    expect(BOARD_FAVICON_SVG).toBe(brandFaviconSvg());
    expect(read("favicon.svg").trim()).toBe(BOARD_FAVICON_SVG);
    const page = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null));
    expect(page).toContain('<link rel="icon" href="/favicon.svg"');
    expect(page).toContain(`fill="${BRAND.theme.dark.cream}"`);
    expect(page).not.toContain("unsafe-inline");
  });
});
