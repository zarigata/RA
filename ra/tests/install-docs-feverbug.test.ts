import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const installMd = read("docs/INSTALL.md");
const installSh = read("install-ra.sh");
const install = read("install");
const flow = read("docs/assets/feverbug-vibecoding-flow.svg");

// P12.5(c) slice 16: install/marketing docs + flow-SVG visible prose say
// FeverBug; every remaining standalone RA must come from an exact compat
// allowlist entry (repo slug/URLs, formerly-line, clone dir, legacy
// comment). Each entry must still be present so the list cannot rot.
function expectNoRaOutside(text: string, allowed: string[]) {
  let stripped = text;
  for (const a of allowed) {
    expect(text).toContain(a);
    stripped = stripped.split(a).join("");
  }
  expect(stripped).not.toMatch(/\bRA\b/);
}

describe("install docs FEVERBUG prose (P12.5c slice 16)", () => {
  test("INSTALL.md: FeverBug prose, exact compat allowlist", () => {
    expect(installMd).toContain("# Installing FeverBug");
    expect(installMd).toContain(`formerly ${BRAND.formerly} — Relic Agent`);
    expect(installMd).toContain("`feverbug` command and the legacy `ra` / `anubis`");
    expectNoRaOutside(installMd, [
      "formerly RA — Relic Agent",
      "raw.githubusercontent.com/zarigata/RA/main/install-ra.sh",
      "github.com/zarigata/RA.git ~/RA",
      "cd ~/RA",
      "github.com/zarigata/RA.git $HOME\\RA",
      "cd $HOME\\RA",
    ]);
  });

  test("INSTALL.md compat surface + honest limits preserved", () => {
    for (const compat of [
      "curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash",
      "git clone https://github.com/zarigata/RA.git",
      "`RA_*`",
      "`~/.ra`",
      "`ra.json`",
      ".\\ra\\bin\\ra.cmd doctor",
      "ra completions powershell",
      '"sandbox": { "allow_unsandboxed": true }',
      "explicit consent, never silent",
      "never writes a\nliteral secret",
    ]) {
      expect(installMd).toContain(compat);
    }
    const lower = installMd.toLowerCase();
    for (const claim of ["outperforms", "superior to", "fastest", "best coding"]) {
      expect(lower).not.toContain(claim);
    }
  });

  test("INSTALL.md links resolve (in-page anchors + local files)", () => {
    const slug = (h: string) =>
      h.toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-");
    const targets = new Set<string>();
    for (const m of installMd.matchAll(/^#{1,6} (.+)$/gm)) targets.add(slug(m[1]));
    for (const m of installMd.matchAll(/\]\(#([a-z0-9-]+)\)/g)) {
      expect(targets.has(m[1])).toBe(true);
    }
    // External links stay on their documented hosts.
    for (const m of installMd.matchAll(/\]\((https?:\/\/[^)]+)\)/g)) {
      expect(m[1]).toMatch(/^https:\/\/(bun\.sh|github\.com|raw\.githubusercontent\.com)\b/);
    }
  });

  test("installer scripts: FeverBug visible prose, compat verbatim", () => {
    expect(installSh).toContain('say "FEVERBUG (formerly RA) one-liner install"');
    expect(installSh).toContain('say "cloning FeverBug → $DEST_DIR"');
    expect(install).toContain('echo "FeverBug installed → $DEST/ra (legacy command, same CLI)"');
    expectNoRaOutside(installSh, [
      "raw.githubusercontent.com/zarigata/RA/main/install-ra.sh",
      "formerly RA)",
      "https://github.com/zarigata/RA.git",
      "$HOME/RA",
      "(formerly RA) one-liner",
    ]);
    expectNoRaOutside(install, ["(formerly RA, P12.4)", "(formerly RA) →"]);
    // Compat identifiers untouched.
    for (const compat of [
      'REPO_URL="https://github.com/zarigata/RA.git"',
      "RA_INSTALL_ROOT",
      "RA_INSTALL_DIR",
      "RA_REPO_URL",
      "RA_INSTALL_FORCE=1",
      "install-ra:",
    ]) {
      expect(installSh).toContain(compat);
    }
    for (const compat of ["RA_INSTALL_DIR", "RA_LAN_URL", "$HOME/.ra", "ra.json", "anubis/.env"]) {
      expect(install).toContain(compat);
    }
  });

  test("flow SVG: FeverBug text, registry palette, no Egyptian names", () => {
    expect(flow).toContain("How FeverBug turns a vibe into verified code");
    expect(flow).toContain("FeverBug treats vibe coding as an orchestration problem");
    expect(flow).toContain("02 · ORCHESTRATION");
    expect(flow).toContain("Planner · Builder · Verifier");
    expect(flow).not.toMatch(/\bRA\b/);
    for (const god of ["ANUBIS", "Thoth", "Ptah", "Sekhmet", "Ma’at"]) {
      expect(flow).not.toContain(god);
    }
    // Registry dark tokens, no legacy brass/cream palette.
    for (const token of [BRAND.theme.dark.void, BRAND.theme.dark.violet, BRAND.theme.dark.lime, BRAND.theme.dark.cyan]) {
      expect(flow).toContain(token);
    }
    for (const legacy of ["#c79547", "#eac981", "#f5e9d1", "#8d6738"]) {
      expect(flow).not.toContain(legacy);
    }
    expect(flow).not.toContain("<script");
  });
});
