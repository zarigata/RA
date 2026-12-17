// P12.5 slices 12-13: production brand assets core pack + hero/badge.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { BRAND, brandFaviconSvg } from "../src/brand.ts";
import { BOARD_FAVICON_SVG, buildBoardState, AgentTreeStore, renderBoard } from "../src/server/web.ts";

const root = join(import.meta.dir, "..", "..");
const dir = join(root, "assets", "brand");
const read = (f: string) => readFileSync(join(dir, f), "utf8");
const SVGS = ["mascot.svg","icon-onecolor.svg","wordmark.svg","favicon.svg","lockup-dark.svg","lockup-light.svg","social-card.svg","readme-header.svg","hero-dark.svg","hero-light.svg","release-badge-dark.svg","release-badge-light.svg"];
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
      "lockup-dark.png","lockup-light.png","hero-dark.png","hero-light.png",
      "release-badge-dark.png","release-badge-light.png","ascii.txt","PROVENANCE.md",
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

  test("weight budget: pack < 800 KB, hero/badge caps, favicon < 1 KB", () => {
    const total = readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
    expect(total).toBeLessThan(800_000);
    for (const f of ["hero-dark.png", "hero-light.png"])
      expect(statSync(join(dir, f)).size, f).toBeLessThan(135_000);
    for (const f of ["release-badge-dark.png", "release-badge-light.png"])
      expect(statSync(join(dir, f)).size, f).toBeLessThan(30_000);
    for (const f of ["hero-dark.svg", "hero-light.svg",
      "release-badge-dark.svg", "release-badge-light.svg"])
      expect(statSync(join(dir, f)).size, f).toBeLessThan(8_000);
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

  test("slice 13 hero/badge: dimensions, registry paths, AA text", () => {
    expect(BRAND.assets.heroDark).toBe("assets/brand/hero-dark.svg");
    expect(BRAND.assets.heroLight).toBe("assets/brand/hero-light.svg");
    expect(BRAND.assets.releaseBadgeDark).toBe("assets/brand/release-badge-dark.svg");
    expect(BRAND.assets.releaseBadgeLight).toBe("assets/brand/release-badge-light.svg");
    for (const f of ["hero-dark.svg", "hero-light.svg"])
      expect(read(f)).toContain('viewBox="0 0 1600 800"');
    for (const f of ["release-badge-dark.svg", "release-badge-light.svg"])
      expect(read(f)).toContain('viewBox="0 0 420 120"');
    expect(pngSize("hero-dark.png")).toEqual([1200, 600]);
    expect(pngSize("hero-light.png")).toEqual([1200, 600]);
    expect(pngSize("release-badge-dark.png")).toEqual([420, 120]);
    expect(pngSize("release-badge-light.png")).toEqual([420, 120]);
    const d = BRAND.theme.dark, l = BRAND.theme.light;
    for (const [fg, bg] of [[d.ink, d.void], [d.cyan, d.void], [d.muted, d.void],
      [d.blackInk, l.canvas], [l.cyan, l.canvas], [l.muted, l.canvas]] as const)
      expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  test("slice 13 honesty: registry text only, badge version-agnostic", () => {
    const texts = (f: string) =>
      [...read(f).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    for (const f of ["hero-dark.svg", "hero-light.svg"]) {
      const t = texts(f);
      expect(t.slice(0, 2).join(" ")).toBe(BRAND.tagline);
      expect(t[2]).toBe(BRAND.secondaryLine);
      expect(t[3]).toBe(`by ${BRAND.author} — formerly ${BRAND.formerly}`);
    }
    for (const f of ["release-badge-dark.svg", "release-badge-light.svg"]) {
      expect(texts(f)).toEqual(["release"]);
      expect(read(f)).not.toContain(BRAND.version);
      expect(texts(f).join(" ")).not.toMatch(/\d/);
    }
    for (const f of ["hero-dark.svg", "hero-light.svg",
      "release-badge-dark.svg", "release-badge-light.svg"])
      expect(texts(f).join(" ").toLowerCase(), f)
        .not.toMatch(/\b(best|fastest|superior|beats|outperforms)\b|#1/);
  });

  test("slice 13 deterministic pins + generator external-ref guard", () => {
    const sha = (f: string) =>
      createHash("sha256").update(readFileSync(join(dir, f))).digest("hex");
    // Re-running `bun scripts/brand-assets.ts` must reproduce these
    // byte-for-byte (verified no-diff this slice); drift fails here.
    expect(sha("hero-dark.svg")).toBe("6f57bc6f542b80bfa3936215e042769b120e17bb250a957e015a2a61d57462fd");
    expect(sha("hero-light.svg")).toBe("7940634ff5bebe1ff1f8528b4431168cde0797c64be2d56857611284130f816e");
    expect(sha("release-badge-dark.svg")).toBe("b2c3fea615df06cc1a7a78eb0ca22fda273d6c857c05712b758454e58d92d621");
    expect(sha("release-badge-light.svg")).toBe("4362edb1ac6739be081078d4a5eda2b7ac37ba402a981744a0acba2966437463");
    const gen = readFileSync(join(root, "scripts", "brand-assets.ts"), "utf8");
    expect(gen).toContain("refusing to emit");
    expect(gen).toContain("@import");
    expect(gen).not.toMatch(/fetch\(|https:\/\/(?!www\.w3\.org)/);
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
