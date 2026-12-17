import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";

const root = join(import.meta.dir, "..", "..");
const readme = readFileSync(join(root, "README.md"), "utf8");
const top = readme.slice(0, readme.indexOf("## Vibe coding"));

describe("README FEVERBUG header (P12.5c slice 14)", () => {
  test("production header asset referenced and on disk, old hero gone from top", () => {
    expect(top).toContain(`src="${BRAND.assets.readmeHeader}"`);
    expect(existsSync(join(root, BRAND.assets.readmeHeader))).toBe(true);
    expect(top).not.toContain("ra-hero");
    expect(top).toContain('alt="FEVERBUG"');
  });

  test("registry tagline, secondary line, author and formerly-RA line", () => {
    expect(top).toContain(BRAND.tagline);
    expect(top).toContain(BRAND.secondaryLine);
    expect(top).toContain(`formerly ${BRAND.formerly} — Relic Agent`);
    expect(top).toContain(`[${BRAND.author}](${BRAND.authorLink})`);
  });

  test("new + legacy commands both named (compat preserved)", () => {
    expect(top).toContain("`feverbug`");
    for (const legacy of BRAND.legacyCommands) {
      expect(top).toContain(`\`${legacy}\``);
    }
  });

  test("accurate limits, no superiority claim, no unverified counts", () => {
    expect(top).toContain("not yet proven better");
    expect(top.toLowerCase()).not.toMatch(
      /\b(best|fastest|#1|number one|beats|outperforms|superior)\b/,
    );
    expect(top).not.toContain("agents-76");
  });

  test("nav anchors still resolve to existing headings", () => {
    for (const anchor of ["#quick-start", "#why-ra", "#how-ra-thinks"]) {
      expect(top).toContain(`(${anchor})`);
    }
    expect(readme).toContain("## Why RA");
  });
});
