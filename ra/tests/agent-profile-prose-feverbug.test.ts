// tests/agent-profile-prose-feverbug.test.ts — P12.5 slice 20:
// agent/profile prose data says FeverBug. Builtin agent frontmatter
// descriptions/categories (display-only: `agents` CLI, TUI palette/
// explorer, teams JSON; never injected into prompts — TASK hint uses
// role ids only) and harness profile notes (formatProfile display;
// profileFingerprint excludes notes, so evidence cannot void) carry
// no RA/Relic/Anubis/Egyptian brand wording. Internal ids unchanged:
// god-name role ids, profile ids; RA_EGYPTIAN=1 display opt-in intact.
// Agent file BODIES are model-prompt identity — separate residual,
// untouched here.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatCatalog, listCatalog, refreshCatalog, visibleCatalog } from "../src/agents/catalog.ts";
import { HARNESS_PROFILES, formatProfile } from "../src/harness/matrix.ts";
import { profileFingerprint } from "../src/harness/selector.ts";

const BRAND_WORDS = /\bRA\b|Relic|Anubis|Egyptian|hieroglyph|pharaoh|scarab|sphinx/;
const BRAND_WORDS_CI = /relic|anubis|egyptian|hieroglyph|pharaoh|scarab|sphinx/i;

describe("agent catalog prose (P12.5 slice 20)", () => {
  test("builtin descriptions and categories carry no legacy brand wording", () => {
    const builtin = listCatalog().filter((e) => e.scope === "builtin");
    expect(builtin.length).toBeGreaterThanOrEqual(70);
    for (const e of builtin) {
      expect(e.description, `${e.role} description`).not.toMatch(BRAND_WORDS);
      expect(e.description, `${e.role} description`).not.toMatch(BRAND_WORDS_CI);
      expect(e.category, `${e.role} category`).not.toMatch(BRAND_WORDS);
    }
    const orchestrator = builtin.find((e) => e.role === "anubis");
    expect(orchestrator?.description).toStartWith("FeverBug orchestrator.");
  });

  test("role ids unchanged; plain display default, RA_EGYPTIAN=1 opt-in intact", () => {
    const roles = new Set(listCatalog().map((e) => e.role));
    for (const id of ["anubis", "horus", "isis", "maat", "ptah", "sekhmet", "seshat", "thoth"]) {
      expect(roles.has(id), `role id ${id}`).toBe(true);
    }
    const plain = formatCatalog(process.cwd(), {});
    expect(plain).toStartWith("FeverBug agents —");
    expect(plain).toContain("orchestrator — FeverBug orchestrator.");
    expect(plain).not.toMatch(/^\s+anubis —/m);
    const egyptian = formatCatalog(process.cwd(), { RA_EGYPTIAN: "1" });
    expect(egyptian).toMatch(/^\s+anubis — FeverBug orchestrator\./m);
  });

  test("hostile prose: empty and huge custom descriptions render without crash", () => {
    const dir = mkdtempSync(join(tmpdir(), "feverbug-agents-"));
    try {
      mkdirSync(join(dir, ".ra", "agents"), { recursive: true });
      writeFileSync(join(dir, ".ra", "agents", "blank.md"), "---\ndescription: \ncategory: custom\nmode: subagent\n---\nbody\n");
      writeFileSync(join(dir, ".ra", "agents", "huge.md"), `---\ndescription: ${"x".repeat(100_000)}\ncategory: custom\nmode: subagent\n---\nbody\n`);
      refreshCatalog();
      const out = formatCatalog(dir, {});
      expect(out).toContain("blank · project — ");
      // W1-m listing render bounds (2026-12-21): huge descriptions
      // render capped with truncation named, not whole.
      expect(out).toContain("huge · project — " + "x".repeat(2_048) + "… [description truncated in catalog render: 100000 chars exceeds the 2048-char cap]");
      expect(out).not.toContain("x".repeat(2_049));
      expect(visibleCatalog(dir).length).toBeGreaterThanOrEqual(70);
    } finally {
      refreshCatalog();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("harness profile prose (P12.5 slice 20)", () => {
  test("profile notes carry no legacy brand wording; ids unchanged", () => {
    expect(HARNESS_PROFILES.length).toBeGreaterThanOrEqual(100);
    for (const p of HARNESS_PROFILES) {
      expect(p.notes ?? "", `${p.id} notes`).not.toMatch(BRAND_WORDS);
      expect(p.notes ?? "", `${p.id} notes`).not.toMatch(BRAND_WORDS_CI);
      expect(p.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/i);
    }
    const noted = HARNESS_PROFILES.filter((p) => p.notes?.includes("FeverBug"));
    expect(noted.length).toBe(7);
    for (const p of noted) expect(formatProfile(p)).toContain("notes: ");
  });

  test("notes are display-only: fingerprint ignores notes edits", () => {
    const p = HARNESS_PROFILES.find((x) => x.notes?.includes("FeverBug"))!;
    const before = profileFingerprint(p);
    expect(profileFingerprint({ ...p, notes: "anything else" })).toBe(before);
    expect(profileFingerprint({ ...p, notes: "" })).toBe(before);
  });
});
