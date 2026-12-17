import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// P12.5 slice 21: flow-SVG legacy filename residual. The flow diagram's
// content was already FeverBug (slice 16); only its filename was legacy.
// Successor `docs/assets/feverbug-vibecoding-flow.svg` is a byte-copy and
// the README points at it. Legacy `ra-vibecoding-flow.svg` and the
// Egyptian `ra-hero.svg` stay byte-untouched for external link compat
// (the GitHub mirror cannot carry deletions, and external links may
// point at them); no live in-repo doc may reference the legacy names
// except the documented compat note in docs/FEVERBUG-CHECKLIST.md.
// Historical benchmark fixtures and ROADMAP entries are out of scope.
const SUCCESSOR = "docs/assets/feverbug-vibecoding-flow.svg";
const LEGACY_FLOW = "docs/assets/ra-vibecoding-flow.svg";
const LEGACY_HERO = "docs/assets/ra-hero.svg";

describe("flow SVG FEVERBUG filename (P12.5 slice 21)", () => {
  test("successor exists, is a self-contained valid SVG, FeverBug identity", () => {
    const svg = read(SUCCESSOR);
    expect(svg.trimStart().startsWith("<svg ")).toBe(true);
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    expect(svg).toContain('viewBox="0 0 1400 760"');
    expect(svg).toContain("<title id=\"title\">How FeverBug turns a vibe into verified code</title>");
    for (const token of [BRAND.theme.dark.violet, BRAND.theme.dark.lime, BRAND.theme.dark.cyan]) {
      expect(svg).toContain(token);
    }
    expect(svg).not.toMatch(/\bRA\b/);
    for (const legacy of ["Relic", "ANUBIS", "Egyptian", "<script"]) {
      expect(svg).not.toContain(legacy);
    }
    // Self-contained: no external resource references (xmlns aside).
    expect(svg).not.toMatch(/(?:href|src)\s*=\s*"https?:/);
  });

  test("successor is an honest byte-copy; legacy files stay present untouched", () => {
    // Byte-copy pin: restyling either file must update this test on purpose.
    expect(read(SUCCESSOR)).toBe(read(LEGACY_FLOW));
    expect(existsSync(join(root, LEGACY_FLOW))).toBe(true);
    expect(existsSync(join(root, LEGACY_HERO))).toBe(true);
    // Hero is the retired Egyptian banner, kept only for link compat;
    // its FeverBug successors live in assets/brand/ (hero-*.svg).
    expect(read(LEGACY_HERO)).toContain("<title id=\"title\">RA — Relic Agent</title>");
    expect(existsSync(join(root, "assets/brand/hero-dark.svg"))).toBe(true);
    expect(existsSync(join(root, "assets/brand/readme-header.svg"))).toBe(true);
  });

  test("README references the successor and the reference resolves", () => {
    const readme = read("README.md");
    expect(readme).toContain(`src="${SUCCESSOR}"`);
    expect(readme).not.toContain("ra-vibecoding-flow");
    expect(readme).not.toContain("ra-hero");
    expect(existsSync(join(root, SUCCESSOR))).toBe(true);
  });

  test("no live doc references legacy SVG names except documented compat", () => {
    const docs = readdirSync(join(root, "docs"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `docs/${f}`);
    for (const p of ["README.md", ...docs]) {
      const text = read(p);
      if (p === "docs/FEVERBUG-CHECKLIST.md") {
        // The one allowed mention: the compat note naming both the
        // successor and the legacy files kept for external links.
        expect(text).toContain(SUCCESSOR);
        expect(text).toContain("byte-untouched");
        continue;
      }
      expect(text, `${p} must not reference legacy flow SVG`).not.toContain("ra-vibecoding-flow");
      expect(text, `${p} must not reference legacy hero SVG`).not.toContain("ra-hero");
    }
  });
});
