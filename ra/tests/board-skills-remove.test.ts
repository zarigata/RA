// tests/board-skills-remove.test.ts — P9 queue: Board "Remove a skill".
// Card/registry button → preview in plain words (shadow/reveal stated
// before confirm, provenance + usage shown) → one-time token deletes
// exactly that folder; deny/expire/changed/replay/busy remove nothing;
// bundled/compat/symlink/hostile refused by name; client never names
// a path. No network, no models.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillRemoveManager } from "../src/server/board-skills-remove.ts";
import { AgentTreeStore, buildBoardState, handleBoardApi, renderBoard, type BoardState } from "../src/server/web.ts";
import { discoverSkills } from "../src/skills.ts";
import { importSkill } from "../src/skills-import.ts";
import { sha256Hex } from "../src/skills-provenance.ts";
import { recordSkillUse, skillUsageCounts } from "../src/skills-usage.ts";

const posixOnly = process.platform === "win32" ? test.skip : test;

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-remove-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

function skillMd(name: string, description = `Does ${name} things.`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody of ${name}.\n`;
}

function writeSkill(skillsDir: string, name: string, content = skillMd(name)): string {
  const dir = join(skillsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
  return dir;
}

const userDir = (f: ReturnType<typeof fixture>, name: string) => join(f.home, ".ra", "skills", name);
const projDir = (f: ReturnType<typeof fixture>, name: string) => join(f.proj, ".ra", "skills", name);

function manager(f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}) {
  return new BoardSkillRemoveManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled, ...extra });
}

function previewOk(mgr: BoardSkillRemoveManager, input: unknown) {
  const out = mgr.preview(input);
  if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
  return out.value;
}

describe("board skill remove: happy paths", () => {
  test("preview describes plainly and removes nothing; confirm deletes exactly that folder", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "Tidies alpha things."));
    const sibling = writeSkill(join(f.home, ".ra", "skills"), "beta");
    recordSkillUse("alpha", "cli", { home: f.home });
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { name: "alpha", origin: "user" });
    expect(token).toBeTruthy();
    expect(preview.summary).toContain("Remove this skill? FeverBug will forget how to do this");
    expect(preview.summary).toContain("You can add it again later");
    expect(preview.description).toBe("Tidies alpha things.");
    expect(preview.livesPlain).toContain("every project");
    expect(preview.visible).toBe(true);
    expect(preview.underneath).toEqual([]);
    expect(preview.shadowPlain).toContain("no other copy underneath");
    expect(preview.usage?.total).toBe(1);
    expect(preview.usagePlain).toContain("history is kept");
    expect(preview.sha256).toBe(sha256Hex(readFileSync(join(dir, "SKILL.md"))));
    expect(preview.dir).toBe(dir);
    expect(existsSync(dir)).toBe(true);

    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.message).toContain("Removed “alpha”");
    expect(out.value.message).toContain("usage history");
    expect(out.value.revealed).toBeNull();
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(sibling, "SKILL.md"))).toBe(true);
    expect(skillUsageCounts({ home: f.home }).counts.get("alpha")?.total).toBe(1);

    // Replay: same token removes nothing, named unknown.
    const replay = mgr.confirm(token);
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.status).toBe(404);
    expect(existsSync(join(sibling, "SKILL.md"))).toBe(true);
  });

  test("shadow reveal stated before confirm; confirm reveals underneath copy", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    writeSkill(f.bundled, "alpha", skillMd("alpha", "Bundled alpha."));
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { name: "alpha", origin: "project" });
    expect(preview.shadowPlain).toContain("Underneath this copy is");
    expect(preview.shadowPlain).toContain("reveals it");
    expect(preview.underneath.map((c) => c.source)).toEqual(["user", "bundled"]);
    expect(preview.summary).toContain("start using the copy underneath");
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.revealed?.source).toBe("user");
    expect(out.value.message).toContain("now the one FeverBug uses");
    expect(existsSync(projDir(f, "alpha"))).toBe(false);
    expect(discoverSkills(f.proj, { home: f.home, bundledDir: f.bundled }).skills.find((s) => s.name === "alpha")?.description).toBe("User alpha.");
  });

  test("hidden copy preview says removal changes nothing visible", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { name: "alpha", origin: "user" });
    expect(preview.visible).toBe(false);
    expect(preview.hiddenBy.map((c) => c.source)).toEqual(["project"]);
    expect(preview.shadowPlain).toContain("will not change which");
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.wasVisible).toBe(false);
    expect(out.value.message).toContain("unchanged");
    expect(existsSync(userDir(f, "alpha"))).toBe(false);
    expect(existsSync(projDir(f, "alpha"))).toBe(true);
  });

  test("provenance + tamper flags shown before confirm", () => {
    const f = fixture();
    const src = join(f.root, "src");
    writeSkill(src, "gamma");
    importSkill(join(src, "gamma"), { cwd: f.proj, home: f.home, bundledDir: f.bundled });
    writeFileSync(join(userDir(f, "gamma"), "SKILL.md"), skillMd("gamma", "Edited after import."));
    const { preview } = previewOk(manager(f), { name: "gamma", origin: "user" });
    expect(preview.provenancePlain).toContain("You added this skill — gamma in src on this computer");
    expect(preview.imported?.source).toBe(join(src, "gamma"));
    expect(preview.warnings.join(" ")).toContain("changed since import");
  });

  test("broken copy preview names the problem and still removes", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "broken", "no frontmatter\n");
    const mgr = manager(f);
    const { preview, token } = previewOk(mgr, { name: "broken", origin: "user" });
    expect(preview.problem).toContain("description missing");
    expect(preview.warnings.join(" ")).toContain("currently broken");
    expect(mgr.confirm(token).ok).toBe(true);
    expect(existsSync(userDir(f, "broken"))).toBe(false);
  });
});

describe("board skill remove: token lifecycle", () => {
  test("deny removes nothing; confirm after deny is unknown", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const mgr = manager(f);
    const { token } = previewOk(mgr, { name: "alpha", origin: "user" });
    expect(mgr.deny(token)).toBe(true);
    expect(mgr.deny(token)).toBe(false);
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  test("expired token removes nothing, named expired", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    let now = 1_000_000;
    const mgr = manager(f, { now: () => now, tokenTtlMs: 60_000 });
    const { token } = previewOk(mgr, { name: "alpha", origin: "user" });
    now += 61_000;
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(410);
      expect(out.message).toContain("expired");
    }
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  test("content changed after preview: confirm removes nothing, named changed", () => {
    const f = fixture();
    const dir = writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const mgr = manager(f);
    const { token } = previewOk(mgr, { name: "alpha", origin: "user" });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "Changed after preview."));
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.status).toBe(409);
      expect(out.error).toBe("skill_remove_changed");
    }
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
    // Token consumed by the failed confirm: no replay.
    expect(mgr.confirm(token).ok).toBe(false);
  });

  test("busy: preview refuses 409; confirm refuses 409 but keeps approval", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    let busy = true;
    const mgr = manager(f, { busy: () => busy });
    const blocked = mgr.preview({ name: "alpha", origin: "user" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.status).toBe(409);
    busy = false;
    const { token } = previewOk(mgr, { name: "alpha", origin: "user" });
    busy = true;
    const held = mgr.confirm(token);
    expect(held.ok).toBe(false);
    if (!held.ok) expect(held.status).toBe(409);
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
    busy = false;
    expect(mgr.confirm(token).ok).toBe(true);
    expect(existsSync(userDir(f, "alpha"))).toBe(false);
  });

  test("missing/garbage token and input refused plainly", () => {
    const f = fixture();
    const mgr = manager(f);
    expect(mgr.confirm(undefined).ok).toBe(false);
    expect(mgr.confirm("").ok).toBe(false);
    expect(mgr.confirm(42).ok).toBe(false);
    expect(mgr.preview(null).ok).toBe(false);
    expect(mgr.preview({}).ok).toBe(false);
    expect(mgr.preview({ name: "alpha", origin: "bundled" }).ok).toBe(false);
  });
});

describe("board skill remove: refusals by name", () => {
  test("bundled refused by name in plain words, detail raw", () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha");
    const out = manager(f).preview({ name: "alpha" });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe("skill_remove_bundled");
      expect(out.message).toContain("built into FeverBug");
      expect(out.message).toContain("Nothing was removed");
      expect(out.detail).toContain("bundled skills cannot be removed");
    }
    expect(existsSync(join(f.bundled, "alpha"))).toBe(true);
  });

  test("compat copy refused; client path fields refused", () => {
    const f = fixture();
    writeSkill(join(f.home, ".claude", "skills"), "alpha");
    const mgr = manager(f);
    const compat = mgr.preview({ name: "alpha", origin: "user" });
    expect(compat.ok).toBe(false);
    if (!compat.ok) expect(compat.error).toBe("skill_remove_compat");
    for (const field of ["path", "dir", "cwd", "home", "folder"]) {
      const out = mgr.preview({ name: "alpha", origin: "user", [field]: "/tmp/evil" });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe("skill_remove_path_refused");
    }
    expect(existsSync(join(f.home, ".claude", "skills", "alpha"))).toBe(true);
  });

  test("hostile names match nothing and remove nothing", () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const mgr = manager(f);
    for (const hostile of ["../alpha", "..\\alpha", "/etc/passwd", "alpha/SKILL.md", "a".repeat(5_000), ""]) {
      const out = mgr.preview({ name: hostile, origin: "user" });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.message).toContain("Nothing was removed");
    }
    expect(existsSync(userDir(f, "alpha"))).toBe(true);
  });

  posixOnly("symlinked skill folder refused by name, never followed", () => {
    const f = fixture();
    const real = writeSkill(join(f.root, "elsewhere"), "alpha");
    mkdirSync(join(f.home, ".ra", "skills"), { recursive: true });
    symlinkSync(real, userDir(f, "alpha"));
    const out = manager(f).preview({ name: "alpha", origin: "user" });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe("skill_remove_symlink");
      expect(out.message).toContain("shortcut");
    }
    expect(existsSync(join(real, "SKILL.md"))).toBe(true);
  });

  test("starter preview words carry no internal jargon or raw path", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "User alpha."));
    const { preview } = previewOk(manager(f), { name: "alpha", origin: "project" });
    const plain = [preview.summary, preview.livesPlain, preview.shadowPlain, preview.usagePlain, ...preview.warnings].join(" ").toLowerCase();
    for (const word of ["harness", "lane", "pass@1", "moa", "swarm", "tribunal", "checkpoint", "legion", "bench", "provider", "token", "session", "sha256", "provenance", "frontmatter", "symlink", f.proj.toLowerCase(), f.home.toLowerCase()]) {
      expect(plain).not.toContain(word);
    }
  });
});

describe("board skill remove: API + render", () => {
  function controlledState(): BoardState {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    state.intelligence = null;
    state.hybridBench = null;
    state.sessions = [];
    state.tree = [];
    state.moa = [];
    state.swarm = [];
    state.providers = { configured: [], rows: [] };
    state.workflowRuns = [];
    state.compare = null;
    state.compareError = null;
    state.tasks = [];
    state.checkpoints = [];
    return state;
  }

  test("API routes preview/confirm/deny through handleBoardApi", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const deps = { cwd: f.proj, home: f.home, boardSkillRemove: manager(f) };
    const post = (path: string, body: unknown) =>
      handleBoardApi(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), new URL(`http://127.0.0.1${path}`), deps);

    const previewRes = await post("/api/skills/remove/preview", { name: "alpha", origin: "user" });
    expect(previewRes?.status).toBe(200);
    const previewBody = (await previewRes!.json()) as { token: string; preview: { name: string } };
    expect(previewBody.preview.name).toBe("alpha");

    const denyRes = await post("/api/skills/remove/deny", { token: previewBody.token });
    expect(denyRes?.status).toBe(200);
    expect(existsSync(userDir(f, "alpha"))).toBe(true);

    const again = await post("/api/skills/remove/preview", { name: "alpha", origin: "user" });
    const againBody = (await again!.json()) as { token: string };
    const confirmRes = await post("/api/skills/remove/confirm", { token: againBody.token });
    expect(confirmRes?.status).toBe(200);
    expect(existsSync(userDir(f, "alpha"))).toBe(false);

    const pathy = await post("/api/skills/remove/preview", { name: "alpha", path: "/tmp/evil" });
    expect(pathy?.status).toBe(400);
  });

  test("starter: remove host + plain words, no jargon; palette carries Remove a skill", () => {
    const html = renderBoard(controlledState());
    expect(html).toContain('id="skill-remove-out" aria-live="polite"');
    expect(html).toContain("Remove… on its card");
    expect(html).toContain('data-action="remove-skill"');
    expect(html).toContain("Remove a skill");
    const start = html.indexOf('id="skills-heading"');
    const end = html.indexOf('id="skill-import"');
    const section = html.slice(start, end).toLowerCase();
    for (const word of ["harness", "lane", "sha256", "provenance", "token", "frontmatter"]) {
      expect(section).not.toContain(word);
    }
  });

  test("advanced: raw contract in registry note + footer", () => {
    const html = renderBoard(controlledState(), { mode: "advanced" });
    expect(html).toContain('id="skill-remove-out-adv" aria-live="polite"');
    expect(html).toContain("POST /api/skills/remove/preview|confirm|deny");
    expect(html).toContain("bundled and compat copies are refused by name");
  });

  test("client: endpoints wired, textContent only, focus return, escape denies", () => {
    const html = renderBoard(controlledState());
    const start = html.indexOf("// Remove a skill:");
    const end = html.indexOf("// Workflow launcher");
    expect(start).toBeGreaterThan(-1);
    const client = html.slice(start, end);
    expect(client).toContain("/api/skills/remove/preview");
    expect(client).toContain("/api/skills/remove/confirm");
    expect(client).toContain("/api/skills/remove/deny");
    expect(client).not.toContain("innerHTML");
    expect(client).toContain("skillRemoveFocusBack");
    expect(client).toContain("head.focus()");
    expect(client).toContain("loadSkills()");
    expect(client).toContain("Yes, remove this skill");
    expect(client).toContain("Cancel — keep this skill");
    expect(html).toContain("skill-remove-btn");
    expect(html).toContain("Built into FeverBug — it cannot be removed.");
  });

  test("served client JS parses; narrow rules cover remove buttons", () => {
    const html = renderBoard(controlledState());
    const start = html.lastIndexOf("<script>");
    const end = html.lastIndexOf("</script>");
    const client = html.slice(start + "<script>".length, end);
    expect(() => new Function(client)).not.toThrow();
    expect(html).toContain(".skill-card .skill-remove-btn{margin-top:var(--s3)}");
    expect(html).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("board skill remove: starter plain-words completion", () => {
  const NOW = Date.parse("2026-12-14T12:00:00Z");
  function writeImported(f: ReturnType<typeof fixture>, source: string, extra: Record<string, unknown> = {}) {
    const dir = writeSkill(join(f.home, ".ra", "skills"), "gamma",
      skillMd("gamma", "Reads /home/someone/.env and/or C:\\Users\\someone\\notes.txt for you."));
    writeFileSync(join(dir, ".env"), "x=1\n");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "api-token.sh"), "echo hi\n");
    writeFileSync(join(dir, ".ra-import.json"), JSON.stringify({
      kind: "ra-skill-import", version: 1, name: "gamma", source, sourceKind: "url",
      importedAt: "2026-12-11T12:00:00Z", untrusted: true,
      scripts: ["scripts/run.sh", "scripts/id_rsa", "scripts/api-token.sh"],
      files: [
        { path: "SKILL.md", sha256: sha256Hex(readFileSync(join(dir, "SKILL.md"))), bytes: 1 },
        { path: ".env", sha256: "0".repeat(64), bytes: 1 },
        { path: "id_rsa", sha256: "0".repeat(64), bytes: 1 },
      ],
      ...extra,
    }));
    return dir;
  }
  const plainOf = (p: Record<string, any>) => JSON.stringify([
    p.summary, p.plainDescription, p.livesPlain, p.shadowPlain,
    p.provenancePlain, p.usagePlain, p.plainWarnings,
  ]);

  test("hostile imported preview: starter plain leaks nothing, advanced raw kept", () => {
    const f = fixture();
    writeImported(f, "https://example.com/skills/gamma.md?token=sekrit123&sig=abc");
    recordSkillUse("gamma", "cli", { home: f.home, now: () => new Date("2026-12-13T12:00:00Z") });
    const { preview } = previewOk(manager(f, { now: () => NOW }), { name: "gamma", origin: "user" });
    const plain = plainOf(preview as unknown as Record<string, any>);
    for (const leak of ["someone", ".env", "id_rsa", "api-token", "sekrit123", "sig=abc", "C:", "\\Users", "/home/", "2026-12-11", "2026-12-13"]) {
      expect(plain).not.toContain(leak);
    }
    expect(preview.provenancePlain).toContain("a web page at example.com");
    expect(preview.provenancePlain).toContain("3 days ago");
    expect(preview.usagePlain).toContain("last used yesterday");
    expect(preview.plainWarnings.join(" ")).toContain("a private file changed since you imported it");
    expect(preview.plainWarnings.join(" ")).toContain("a private file is missing since you imported it");
    expect(preview.plainWarnings.join(" ")).toContain("a private file was added after you imported it");
    expect(preview.plainWarnings.join(" ")).toContain("script files (run.sh, a private file, a private file)");
    expect(preview.plainDescription).toContain("and/or");
    expect(preview.privateFile).toBe(true);
    // Advanced raw fields unchanged.
    expect(preview.imported?.source).toContain("example.com/skills/gamma.md");
    expect(preview.imported?.source).not.toContain("sekrit123");
    expect(preview.imported?.importedAt).toBe("2026-12-11T12:00:00Z");
    expect(preview.warnings.join(" ")).toContain(".env (changed since import)");
    expect(preview.warnings.join(" ")).toContain("scripts/id_rsa");
    expect(preview.description).toContain("/home/someone/.env");
    expect(preview.usage?.lastAt).toContain("2026-12-13");
  });

  test("home-path and private-file sources read plain; huge/control source capped", () => {
    const f = fixture();
    writeImported(f, "/home/someone/downloads/gamma");
    const a = previewOk(manager(f, { now: () => NOW }), { name: "gamma", origin: "user" }).preview;
    expect(a.provenancePlain).toContain("gamma in downloads on this computer");
    expect(a.provenancePlain).not.toContain("someone");

    const g = fixture();
    writeImported(g, "C:\\Users\\someone\\api-token.txt");
    const b = previewOk(manager(g, { now: () => NOW }), { name: "gamma", origin: "user" }).preview;
    expect(b.provenancePlain).toContain("a private file on this computer");
    expect(b.provenancePlain).not.toContain("someone");
    expect(b.privateFile).toBe(true);

    const h = fixture();
    writeImported(h, `/home/someone/${"x".repeat(500)}\u0007dir/gamma`);
    const c = previewOk(manager(h, { now: () => NOW }), { name: "gamma", origin: "user" }).preview;
    expect(c.provenancePlain).not.toContain("someone");
    expect(c.provenancePlain).not.toContain("\u0007");
    expect(c.provenancePlain!.length).toBeLessThan(220);
  });

  test("shadow copy problem/description paths never reach starter; broken warning plain", () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    // Underneath user copy is broken: problem text is discovery's own.
    writeSkill(join(f.home, ".ra", "skills"), "alpha", "no frontmatter\n");
    const { preview } = previewOk(manager(f), { name: "alpha", origin: "project" });
    expect(preview.shadowPlain).toContain("currently broken and FeverBug cannot use it");
    expect(preview.shadowPlain).not.toContain("frontmatter");
    expect(preview.underneath[0]?.problem).toContain("frontmatter");

    const g = fixture();
    writeSkill(join(g.proj, ".ra", "skills"), "alpha", skillMd("alpha", "Project alpha."));
    writeSkill(join(g.home, ".ra", "skills"), "alpha",
      skillMd("alpha", "Uses /home/someone/.env daily."));
    const p2 = previewOk(manager(g), { name: "alpha", origin: "project" }).preview;
    expect(p2.shadowPlain).not.toContain("someone");
    expect(p2.shadowPlain).not.toContain(".env");
    expect(p2.shadowPlain).toContain("a private file");
    expect(p2.privateFile).toBe(true);
    expect(p2.underneath[0]?.description).toContain("/home/someone/.env");

    const h = fixture();
    writeSkill(join(h.home, ".ra", "skills"), "broken", "no frontmatter\n");
    const p3 = previewOk(manager(h), { name: "broken", origin: "user" }).preview;
    expect(p3.plainWarnings.join(" ")).toContain("currently broken and FeverBug cannot use it");
    expect(p3.plainWarnings.join(" ")).not.toContain("frontmatter");
    expect(p3.warnings.join(" ")).toContain("frontmatter");
  });

  test("client slice: starter reads plain only, private warning both modes, result detail advanced-only", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    const html = renderBoard(state);
    const slice = html.slice(html.indexOf("function renderSkillRemovePreview"), html.indexOf("// Workflow launcher"));
    expect(slice).toContain("p.plainWarnings");
    expect(slice).toContain("p.plainDescription");
    expect(slice).toContain("detail ? (p.warnings || []) : (p.plainWarnings || [])");
    expect(slice).toContain("a private file — settings or secrets — is named in this check");
    expect(slice).not.toContain("for (const w of (p.warnings || []))");
    expect(slice).toContain("detail && p.imported ? 'imported (untrusted) from ' + p.imported.source");
    expect(slice).toContain("if (detail) out.appendChild(el('p', 'skill-import-meta', 'Removed: ' + body.result.removedDir");
    expect(slice).toContain("if (detail && body.detail)");
  });
});
