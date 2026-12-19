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

  test("nav anchors resolve to FeverBug headings (slice 15)", () => {
    for (const anchor of ["#quick-start", "#why-feverbug", "#how-feverbug-thinks"]) {
      expect(top).toContain(`(${anchor})`);
    }
    expect(readme).toContain("## Why FeverBug");
  });
});

describe("README FEVERBUG body prose (P12.5c slice 15)", () => {
  // Exact compat allowlist: every remaining standalone RA must come from
  // one of these literal substrings (repo slug/URLs, formerly-line,
  // clone dir, benchmark default dir, repo-map root). Each must still be
  // present, so the allowlist cannot silently rot into a loose pass.
  const ALLOWED_RA = [
    "github.com/zarigata/RA",
    "raw.githubusercontent.com/zarigata/RA/main/install-ra.sh",
    "raw.githubusercontent.com/zarigata/RA/<commit>/install-ra.sh",
    "formerly RA — Relic Agent",
    "cd RA",
    "~/Desktop/RA-Tests",
    "\nRA/\n",
  ];

  test("no standalone RA outside the exact compat allowlist", () => {
    let stripped = readme;
    for (const allowed of ALLOWED_RA) {
      expect(readme).toContain(allowed);
      stripped = stripped.split(allowed).join("");
    }
    expect(stripped).not.toMatch(/\bRA\b/);
  });

  test("body headings and prose use FeverBug; hieroglyph default gone", () => {
    for (const heading of [
      "## Why FeverBug",
      "## How FeverBug thinks",
      "## The agent legion",
      "## A good first FeverBug setup",
      "## Where FeverBug is going",
      "| Problem | FeverBug's approach |",
      'alt="FeverBug vibe coding flow"',
      "◆ FeverBug",
    ]) {
      expect(readme).toContain(heading);
    }
    expect(readme).not.toContain("𓂀");
    expect(readme).not.toContain("pharaonic");
    // Egyptian styling is documented as opt-in only.
    expect(readme).toContain("RA_EGYPTIAN=1");
  });

  test("compat surface preserved verbatim", () => {
    for (const compat of [
      "https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh",
      "git clone https://github.com/zarigata/RA.git",
      "`install-ra.sh`",
      "RA_ROUTING=local-first",
      "RA_ASCII=1 ra",
      "RA_LOCAL_ONLY=1",
      "ra.json",
      "docs/SESSION-LOG-2026-11-10.md",
      "`ra`/`anubis` commands",
    ]) {
      expect(readme).toContain(compat);
    }
  });

  test("every in-page anchor resolves; legacy heading anchors kept", () => {
    const slug = (h: string) =>
      h.toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-");
    const targets = new Set<string>();
    for (const m of readme.matchAll(/^#{1,6} (.+)$/gm)) targets.add(slug(m[1]));
    for (const m of readme.matchAll(/<a name="([^"]+)"><\/a>/g)) targets.add(m[1]);
    const links = [...readme.matchAll(/\]\(#([a-z0-9-]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(targets.has(link)).toBe(true);
    // External deep-links to pre-rename headings keep working.
    for (const legacy of ["why-ra", "how-ra-thinks", "the-egyptian-agent-legion", "where-ra-is-going"]) {
      expect(readme).toContain(`<a name="${legacy}"></a>`);
    }
  });

  test("honest status current; no superiority claim phrases in body", () => {
    expect(readme).toContain("not yet proven better than established coding tools");
    expect(readme).toContain("This README now uses the FeverBug name");
    const lower = readme.toLowerCase();
    for (const claim of [
      "outperforms", "superior to", "fastest coding", "best coding agent",
      "best coding tool", "#1 coding", "beats every other",
    ]) {
      expect(lower).not.toContain(claim);
    }
  });
});
