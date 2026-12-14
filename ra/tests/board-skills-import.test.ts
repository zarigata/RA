// tests/board-skills-import.test.ts — P9 queue: Board "Add a skill".
// Paste/link → preview in plain words → one-time token installs
// exactly the previewed bytes; deny/expire/changed/replay install
// nothing; collision needs an explicit replace confirmation; hostile
// paste/URL refusals reuse the CLI validators. URL tests use a
// recorded/mocked fetcher only — no real network, no models.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardSkillImportManager } from "../src/server/board-skills-import.ts";
import { AgentTreeStore, buildBoardState, handleBoardApi, renderBoard, type BoardState } from "../src/server/web.ts";
import { discoverSkills } from "../src/skills.ts";
import { IMPORT_CAPS, type SkillFetcher } from "../src/skills-import.ts";
import { readImportManifest, sha256Hex } from "../src/skills-provenance.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-board-skill-import-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}

function skillMd(name: string, description = `Does ${name} things.`, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\n${body}\n`;
}

function manager(f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}) {
  return new BoardSkillImportManager({ cwd: f.proj, home: f.home, bundledDir: f.bundled, ...extra });
}

function writeSkill(dir: string, name: string, content = skillMd(name)): string {
  const skillDir = join(dir, name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), content);
  return join(skillDir, "SKILL.md");
}

const userSkill = (f: ReturnType<typeof fixture>, name: string) =>
  join(f.home, ".ra", "skills", name, "SKILL.md");

async function previewOk(mgr: BoardSkillImportManager, input: unknown) {
  const out = await mgr.preview(input);
  if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
  return out.value;
}

function fakeResponse(body: string | Buffer, status = 200, headers: Record<string, string> = {}) {
  const data = typeof body === "string" ? Buffer.from(body, "utf-8") : body;
  return {
    status,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    body: (async function* () { yield new Uint8Array(data); })(),
  };
}

describe("board skill import: paste happy path", () => {
  test("preview describes plainly and installs nothing; confirm installs exact bytes + provenance", async () => {
    const f = fixture();
    const mgr = manager(f);
    const text = skillMd("alpha", "Tidies alpha things.", "Do the alpha steps carefully.");
    const { preview, token } = await previewOk(mgr, { kind: "paste", text });
    expect(token).toBeTruthy();
    expect(preview.name).toBe("alpha");
    expect(preview.description).toBe("Tidies alpha things.");
    expect(preview.whenToUse).toBe("When alpha applies.");
    expect(preview.sourcePlain).toContain("pasted by you");
    expect(preview.sha256).toBe(sha256Hex(Buffer.from(text, "utf-8")));
    expect(preview.sha256Short).toBe(preview.sha256.slice(0, 12));
    expect(preview.target).toBe("user");
    expect(preview.targetPlain).toContain("every project");
    expect(preview.targetDir).toBe(join(f.home, ".ra", "skills", "alpha"));
    expect(preview.collision).toBeNull();
    expect(preview.requiresForce).toBe(false);
    expect(preview.scripts).toEqual([]);
    expect(preview.bodyPreview).toContain("Do the alpha steps");
    expect(preview.warnings.join(" ")).toContain("untrusted");
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);

    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.message).toContain("Added “alpha”");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toBe(text);
    const manifest = readImportManifest(join(f.home, ".ra", "skills", "alpha"));
    expect(manifest?.sourceKind).toBe("paste");
    expect(manifest?.source).toBe("pasted in the Board");
    expect(manifest?.untrusted).toBe(true);
    const entry = discoverSkills(f.proj, { home: f.home, bundledDir: f.bundled }).skills.find((s) => s.name === "alpha");
    expect(entry?.source).toBe("user");
    expect(entry?.imported?.source).toBe("pasted in the Board");

    // Replay: same token installs nothing and changes nothing.
    const replay = mgr.confirm(token);
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.status).toBe(404);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toBe(text);
  });

  test("project target derives from daemon cwd only", async () => {
    const f = fixture();
    const mgr = manager(f);
    const { preview, token } = await previewOk(mgr, { kind: "paste", text: skillMd("beta"), target: "project" });
    expect(preview.targetPlain).toBe("only this project");
    expect(preview.targetDir).toBe(join(f.proj, ".ra", "skills", "beta"));
    const out = mgr.confirm(token);
    expect(out.ok).toBe(true);
    expect(existsSync(join(f.proj, ".ra", "skills", "beta", "SKILL.md"))).toBe(true);
    expect(existsSync(userSkill(f, "beta"))).toBe(false);
  });

  test("deny installs nothing; confirm after deny is unknown", async () => {
    const f = fixture();
    const mgr = manager(f);
    const { token } = await previewOk(mgr, { kind: "paste", text: skillMd("gamma") });
    expect(mgr.deny(token)).toBe(true);
    expect(mgr.deny(token)).toBe(false);
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("skill_import_unknown");
    expect(existsSync(userSkill(f, "gamma"))).toBe(false);
  });

  test("expired and missing tokens install nothing, each named", async () => {
    const f = fixture();
    let now = 1_000_000;
    const mgr = manager(f, { now: () => now, tokenTtlMs: 60_000 });
    const { token } = await previewOk(mgr, { kind: "paste", text: skillMd("delta") });
    now += 61_000;
    const expired = mgr.confirm(token);
    expect(expired.ok).toBe(false);
    if (!expired.ok) { expect(expired.status).toBe(410); expect(expired.message).toContain("expired"); }
    const missing = mgr.confirm(undefined);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(400);
    const unknown = mgr.confirm("never-issued");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.status).toBe(404);
    expect(existsSync(userSkill(f, "delta"))).toBe(false);
  });

  test("collision state changing after preview refuses confirm (changed)", async () => {
    const f = fixture();
    const mgr = manager(f);
    const { token } = await previewOk(mgr, { kind: "paste", text: skillMd("epsilon", "New epsilon.") });
    // Someone installs a same-name skill between preview and confirm.
    const existingPath = writeSkill(join(f.home, ".ra", "skills"), "epsilon", skillMd("epsilon", "Old epsilon."));
    const out = mgr.confirm(token);
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.status).toBe(409); expect(out.error).toBe("skill_import_changed"); }
    expect(readFileSync(existingPath, "utf-8")).toContain("Old epsilon.");
  });

  test("busy Board work refuses preview and confirm 409; approval kept", async () => {
    const f = fixture();
    let busy = true;
    const mgr = manager(f, { busy: () => busy });
    const refused = await mgr.preview({ kind: "paste", text: skillMd("zeta") });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.status).toBe(409);
    busy = false;
    const { token } = await previewOk(mgr, { kind: "paste", text: skillMd("zeta") });
    busy = true;
    const busyConfirm = mgr.confirm(token);
    expect(busyConfirm.ok).toBe(false);
    if (!busyConfirm.ok) expect(busyConfirm.status).toBe(409);
    expect(existsSync(userSkill(f, "zeta"))).toBe(false);
    busy = false;
    expect(mgr.confirm(token).ok).toBe(true);
    expect(existsSync(userSkill(f, "zeta"))).toBe(true);
  });
});

describe("board skill import: collision + explicit force", () => {
  test("same-name user skill: no token until force re-preview naming the replace", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha", skillMd("alpha", "Old alpha."));
    const mgr = manager(f);
    const first = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "New alpha.") });
    expect(first.token).toBeUndefined();
    expect(first.preview.requiresForce).toBe(true);
    expect(first.preview.collision?.kind).toBe("existing");
    expect(first.preview.collision?.plain).toContain("already have a skill called “Alpha”");
    expect(first.preview.collision?.replacesPlain).toContain("replace the existing “Alpha”");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("Old alpha.");

    const second = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "New alpha."), force: true });
    expect(second.token).toBeTruthy();
    expect(second.preview.force).toBe(true);
    const out = mgr.confirm(second.token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.warnings.join(" ")).toContain("replaced the existing user skill 'alpha'");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("New alpha.");
  });

  test("bundled shadow is named; force installs user copy that shadows it", async () => {
    const f = fixture();
    writeSkill(f.bundled, "alpha", skillMd("alpha", "Bundled alpha."));
    const mgr = manager(f);
    const first = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "Mine.") });
    expect(first.token).toBeUndefined();
    expect(first.preview.collision?.source).toBe("bundled");
    expect(first.preview.collision?.plain).toContain("hide the existing one");
    const second = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "Mine."), force: true });
    const out = mgr.confirm(second.token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.warnings.join(" ")).toContain("shadows the bundled skill");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("Mine.");
  });

  test("refused diagnostic claiming the name is a named collision", async () => {
    const f = fixture();
    writeSkill(join(f.proj, ".ra", "skills"), "broken", "no frontmatter here\n");
    const mgr = manager(f);
    const { preview, token } = await previewOk(mgr, { kind: "paste", text: skillMd("broken") });
    expect(token).toBeUndefined();
    expect(preview.collision?.kind).toBe("refused");
    expect(preview.collision?.plain).toContain("broken skill folder");
  });
});

describe("board skill import: hostile paste", () => {
  test("traversal and hostile names refused, nothing installed", async () => {
    const f = fixture();
    const mgr = manager(f);
    for (const name of ["../evil", "a/b", "..", "-leading", "has space", "x".repeat(65)]) {
      const out = await mgr.preview({ kind: "paste", text: skillMd(name) });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.message).toContain("Nothing was added");
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("huge, binary, missing frontmatter/description/body, empty refused by name", async () => {
    const f = fixture();
    const mgr = manager(f);
    const huge = skillMd("alpha") + "x".repeat(IMPORT_CAPS.skillMdBytes);
    const cases: Array<[unknown, string]> = [
      [{ kind: "paste", text: huge }, "at most"],
      [{ kind: "paste", text: "---\nname: alpha\ndescription: d\n---\n\nbody\0junk\n" }, "NUL"],
      [{ kind: "paste", text: "# just a heading\n\nNo header at all.\n" }, "name"],
      [{ kind: "paste", text: "---\nname: alpha\n---\n\nBody.\n" }, "description"],
      [{ kind: "paste", text: "---\nname: alpha\ndescription: d\n---\n" }, "no body"],
      [{ kind: "paste", text: "   \n" }, "Paste the whole"],
      [{ kind: "paste", text: 42 }, "Paste the whole"],
      [{ kind: "carrier-pigeon", text: skillMd("alpha") }, "Choose one"],
      [{ kind: "paste", text: skillMd("alpha"), target: "everywhere" }, "pick one"],
      [null, "Paste the skill text"],
      ["paste", "Paste the skill text"],
    ];
    for (const [input, needle] of cases) {
      const out = await mgr.preview(input);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.message + (out.detail ?? "")).toContain(needle);
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("client-supplied filesystem paths are refused by name", async () => {
    const f = fixture();
    const mgr = manager(f);
    for (const field of ["path", "targetDir", "cwd", "home", "destination", "folder"]) {
      const out = await mgr.preview({ kind: "paste", text: skillMd("alpha"), [field]: "/tmp/evil" });
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(400);
        expect(out.error).toBe("skill_import_path_refused");
        expect(out.message).not.toContain("/tmp/evil");
      }
    }
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("secret-bearing paste: hidden in preview, warned, exact bytes only on confirm", async () => {
    const f = fixture();
    const mgr = manager(f);
    const secret = "sk-" + "A".repeat(32);
    const text = skillMd("alpha", `Uses ${secret} internally.`, `Set api_key=${secret} then work.`);
    const { preview, token } = await previewOk(mgr, { kind: "paste", text });
    expect(preview.secretCount).toBeGreaterThan(0);
    const shown = JSON.stringify(preview);
    expect(shown).not.toContain(secret);
    expect(preview.warnings.join(" ")).toContain("secret-looking");
    expect(preview.warnings.join(" ")).toContain("hidden in this preview");
    // Deny path: nothing lands.
    expect(mgr.deny(token)).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("starter preview words carry no internal jargon", async () => {
    const f = fixture();
    const mgr = manager(f);
    const { preview } = await previewOk(mgr, { kind: "paste", text: skillMd("alpha") });
    const plain = [preview.summary, preview.sourcePlain, preview.targetPlain, ...preview.warnings].join(" ").toLowerCase();
    for (const word of ["harness", "lane", "pass@1", "moa", "swarm", "tribunal", "checkpoint", "legion", "bench", "provider", "token", "session", "sha256", "provenance", "frontmatter"]) {
      expect(plain).not.toContain(word);
    }
  });
});

describe("board skill import: URL (mocked fetcher only)", () => {
  test("redirect + signed query: preview hashes first, confirm installs previewed bytes, never re-fetches", async () => {
    const f = fixture();
    const first = skillMd("alpha", "Fetched alpha v1.");
    const second = skillMd("alpha", "Fetched alpha v2 — must never land.");
    let calls = 0;
    const fetcher: SkillFetcher = async (url) => {
      calls++;
      if (url.includes("/old")) return fakeResponse("", 302, { location: "/skills/alpha/SKILL.md?sig=FAKE-SIG" });
      return fakeResponse(calls <= 2 ? first : second);
    };
    const mgr = manager(f, { fetcher });
    const { preview, token } = await previewOk(mgr, {
      kind: "url",
      url: "https://skills.example.test/old/SKILL.md?token=FAKE-SIGNED",
    });
    expect(preview.sourceKind).toBe("url");
    expect(preview.redirects).toBe(1);
    expect(preview.sourceUrl).toContain("?redacted");
    expect(preview.finalUrl).toContain("?redacted");
    expect(JSON.stringify(preview)).not.toContain("FAKE-SIGNED");
    expect(JSON.stringify(preview)).not.toContain("FAKE-SIG");
    expect(preview.sha256).toBe(sha256Hex(Buffer.from(first, "utf-8")));
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
    const callsAtPreview = calls;
    const out = mgr.confirm(token);
    if (!out.ok) throw new Error(out.message);
    expect(calls).toBe(callsAtPreview); // confirm never re-fetches
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toBe(first);
    const manifest = readImportManifest(join(f.home, ".ra", "skills", "alpha"));
    expect(manifest?.sourceKind).toBe("url");
    expect(manifest?.source).toContain("?redacted");
    expect(manifest?.finalUrl).toContain("?redacted");
    expect(JSON.stringify(manifest)).not.toContain("FAKE");
  });

  test("credential URL refused un-echoed; fetcher never called", async () => {
    const f = fixture();
    let calls = 0;
    const fetcher: SkillFetcher = async () => { calls++; return fakeResponse(skillMd("alpha")); };
    const mgr = manager(f, { fetcher });
    const out = await mgr.preview({ kind: "url", url: "https://user:FAKE-PASS@skills.example.test/SKILL.md" });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).not.toContain("FAKE-PASS");
      expect(out.detail ?? "").not.toContain("FAKE-PASS");
      expect(out.message).toContain("password inside it");
    }
    expect(calls).toBe(0);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("http non-loopback, archive, and non-200 refused by name", async () => {
    const f = fixture();
    const mgr = manager(f, { fetcher: async () => fakeResponse("nope", 404) });
    const http = await mgr.preview({ kind: "url", url: "http://skills.example.test/SKILL.md" });
    expect(http.ok).toBe(false);
    if (!http.ok) expect(http.message).toContain("https");
    const archive = await mgr.preview({ kind: "url", url: "https://skills.example.test/alpha.zip" });
    expect(archive.ok).toBe(false);
    if (!archive.ok) expect(archive.message).toContain("archive");
    const missing = await mgr.preview({ kind: "url", url: "https://skills.example.test/SKILL.md" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("404");
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("loopback http allowed through the same policy (mocked fetcher)", async () => {
    const f = fixture();
    const mgr = manager(f, { fetcher: async () => fakeResponse(skillMd("local")) });
    const { preview, token } = await previewOk(mgr, { kind: "url", url: "http://127.0.0.1:9999/SKILL.md" });
    expect(preview.name).toBe("local");
    expect(mgr.confirm(token).ok).toBe(true);
  });
});

describe("board skill import: API routes", () => {
  const req = (path: string, body: unknown) =>
    new Request(`http://127.0.0.1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  test("preview → confirm → deny round-trip; confirm is token-only", async () => {
    const f = fixture();
    const deps = { cwd: f.proj, home: f.home, boardSkillImport: manager(f) };
    const previewRes = await handleBoardApi(
      req("/api/skills/import/preview", { kind: "paste", text: skillMd("alpha") }),
      new URL("http://127.0.0.1/api/skills/import/preview"),
      deps,
    );
    expect(previewRes?.status).toBe(200);
    const previewBody = await previewRes!.json();
    expect(previewBody.preview.name).toBe("alpha");
    expect(previewBody.token).toBeTruthy();
    // Path fields on confirm are ignored by design: token decides.
    const confirmRes = await handleBoardApi(
      req("/api/skills/import/confirm", { token: previewBody.token, path: "/tmp/evil", cwd: "/tmp" }),
      new URL("http://127.0.0.1/api/skills/import/confirm"),
      deps,
    );
    expect(confirmRes?.status).toBe(200);
    expect(existsSync(userSkill(f, "alpha"))).toBe(true);
    expect(existsSync("/tmp/evil")).toBe(false);
    const denyRes = await handleBoardApi(
      req("/api/skills/import/deny", { token: "gone" }),
      new URL("http://127.0.0.1/api/skills/import/deny"),
      deps,
    );
    expect(denyRes?.status).toBe(404);
  });

  test("invalid JSON and client path in preview are 400s", async () => {
    const f = fixture();
    const deps = { cwd: f.proj, home: f.home, boardSkillImport: manager(f) };
    const bad = await handleBoardApi(
      req("/api/skills/import/preview", "{nope"),
      new URL("http://127.0.0.1/api/skills/import/preview"),
      deps,
    );
    expect(bad?.status).toBe(400);
    const pathy = await handleBoardApi(
      req("/api/skills/import/preview", { kind: "paste", text: skillMd("alpha"), targetDir: "/tmp/evil" }),
      new URL("http://127.0.0.1/api/skills/import/preview"),
      deps,
    );
    expect(pathy?.status).toBe(400);
    const body = await pathy!.json();
    expect(body.error).toBe("skill_import_path_refused");
  });
});

describe("board skill import: render + craft", () => {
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

  test("starter panel: plain words, labelled controls, no jargon", () => {
    const html = renderBoard(controlledState());
    const start = html.indexOf('id="skill-import"');
    const end = html.indexOf('id="workflows-heading"');
    expect(start).toBeGreaterThan(-1);
    const panel = html.slice(start, end);
    expect(panel).toContain("Add a skill");
    expect(panel).toContain("Paste the skill text");
    expect(panel).toContain("Give a link");
    expect(panel).toContain("Check it first");
    expect(panel).toContain("For me, in every project");
    expect(panel).toContain("Only this project");
    expect(panel).toContain('aria-label="Skill text to add"');
    expect(panel).toContain('aria-label="Link to the skill file"');
    expect(panel).toContain('id="skill-import-out" aria-live="polite"');
    const lower = panel.toLowerCase();
    for (const word of ["harness", "lane", "pass@1", "moa", "swarm", "tribunal", "checkpoint", "legion", "bench", "provider", "token", "session", "sha256", "provenance"]) {
      expect(lower).not.toContain(word);
    }
    expect(lower).not.toMatch(/\bmodel\b/);
  });

  test("advanced panel: raw contract; palette carries Add a skill", () => {
    const html = renderBoard(controlledState(), { mode: "advanced" });
    expect(html).toContain('id="skill-import-adv"');
    expect(html).toContain("Add a skill (import)");
    expect(html).toContain("POST /api/skills/import/preview");
    expect(html).toContain(".ra-import.json");
    expect(html).toContain("one-time token");
    expect(html).toContain("Add a skill");
    expect(html).toContain('data-action="add-skill"');
  });

  test("client: endpoints wired, textContent only, focus return, edit invalidates", () => {
    const html = renderBoard(controlledState());
    const start = html.indexOf("// Add a skill:");
    const end = html.indexOf("// Workflow launcher");
    expect(start).toBeGreaterThan(-1);
    const client = html.slice(start, end);
    expect(client).toContain("/api/skills/import/preview");
    expect(client).toContain("/api/skills/import/confirm");
    expect(client).toContain("/api/skills/import/deny");
    expect(client).not.toContain("innerHTML");
    expect(client).toContain("previewBtn.focus()");
    expect(client).toContain("head.focus()");
    expect(client).toContain("invalidate");
    expect(client).toContain("skill-import-replace");
    expect(client).toContain("loadSkills()");
  });

  test("served client JS parses (no template-literal escape breakage)", () => {
    const html = renderBoard(controlledState());
    const start = html.lastIndexOf("<script>");
    const end = html.lastIndexOf("</script>");
    expect(start).toBeGreaterThan(-1);
    const client = html.slice(start + "<script>".length, end);
    expect(() => new Function(client)).not.toThrow();
  });

  test("narrow + reduced-motion rules cover the panel", () => {
    const html = renderBoard(controlledState());
    expect(html).toContain(".skill-import .composer-actions .btn{flex:1 1 100%}");
    expect(html).toContain("prefers-reduced-motion: reduce");
    expect(html).toContain(".skill-import-fact-label{flex-basis:100%}");
  });
});

describe("starter skill card plain-words (hostile)", () => {
  test("imported source + tampered plain; raw kept for advanced; collision path advanced-only", async () => {
    const req = new Request("http://127.0.0.1/api/skills");
    const res = await handleBoardApi(req, new URL(req.url), {
      loadSkillsModule: async () => ({
        listSkills: () => [
          {
            name: "cool", description: "Does cool things.", source: "user",
            path: "/home/someone/.ra/skills/cool",
            imported: {
              source: "/home/someone/downloads/cool-skill", importedAt: "2026-12-13T00:00:00Z",
              untrusted: true, scripts: ["scripts/run.sh"],
              tampered: ["scripts/run.sh (changed since import)", ".env (added after import)"],
            },
          },
          {
            name: "webby", description: "From the web.", source: "user",
            imported: {
              source: "https://example.com/skills/webby.md?token=sekrit123", importedAt: "2026-12-13T00:00:00Z",
              untrusted: true, scripts: [], tampered: [],
            },
          },
          {
            name: "keyish", description: "From a private place.", source: "project",
            imported: {
              source: "C:\\Users\\someone\\api-token.txt", importedAt: "2026-12-13T00:00:00Z",
              untrusted: true, scripts: [], tampered: [],
            },
          },
        ],
      }),
    });
    expect(res).not.toBeNull();
    const body = (await res!.json()) as { skills: Array<Record<string, any>> };
    const [cool, webby, keyish] = body.skills;
    expect(cool!.imported.plainSource).toBe("cool-skill in downloads on this computer");
    expect(cool!.imported.plainTampered).toEqual([
      "run.sh changed since you imported it",
      "a private file was added after you imported it",
    ]);
    expect(cool!.imported.privateFile).toBe(true);
    expect(webby!.imported.plainSource).toBe("a web page at example.com");
    expect(webby!.imported.privateFile).toBeUndefined();
    expect(keyish!.imported.plainSource).toBe("a private file on this computer");
    expect(keyish!.imported.privateFile).toBe(true);
    const plain = JSON.stringify(body.skills.map((s) => [s.imported.plainSource, s.imported.plainTampered]));
    for (const leak of ["someone", ".env", "api-token", "sekrit123", "C:", "\\Users"]) {
      expect(plain).not.toContain(leak);
    }
    // Advanced raw fields unchanged.
    expect(cool!.imported.source).toBe("/home/someone/downloads/cool-skill");
    expect(cool!.imported.tampered[0]).toContain("scripts/run.sh");
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    expect(html).toContain("s.imported.plainSource");
    expect(html).toContain("s.imported.plainTampered");
    expect(html).toContain("it came from a private file");
    expect(html).toContain("detail && p.collision.kind === 'existing'");
    expect(html).not.toContain("'Imported by you from ' + s.imported.source");
    expect(html).not.toContain("for (const t of (s.imported.tampered || [])) li.appendChild");
  });
});

describe("starter skill-import plain-words (hostile)", () => {
  test("paste preview: description/when/body paths + secret names plain; raw kept for advanced", async () => {
    const f = fixture();
    const mgr = manager(f);
    const text = [
      "---",
      "name: leaky",
      "description: Reads /home/someone/bakery/.env and C:\\Users\\someone\\notes\\id_rsa for and/or checks.",
      "when-to-use: When /home/someone/bakery/config.yml changes.",
      "---",
      "",
      "# leaky",
      "",
      "Open /home/someone/bakery/src/app.ts then the .env file; prose and/or 1/2 stays.",
      "",
    ].join("\n");
    const { preview } = await previewOk(mgr, { kind: "paste", text });
    const plain = [preview.plainDescription, preview.plainWhenToUse, preview.plainBodyPreview, preview.sourcePlain, ...preview.plainWarnings].join(" ");
    for (const leak of ["someone", ".env", "id_rsa", "C:", "\\Users", "/home/"]) {
      expect(plain).not.toContain(leak);
    }
    expect(preview.plainDescription).toContain("a private file");
    expect(preview.plainDescription).toContain("and/or");
    expect(preview.plainBodyPreview).toContain("app.ts in src");
    expect(preview.plainBodyPreview).toContain("1/2");
    expect(preview.privateFile).toBe(true);
    // Advanced raw fields unchanged.
    expect(preview.description).toContain("/home/someone/bakery/.env");
    expect(preview.bodyPreview).toContain("/home/someone/bakery/src/app.ts");
  });

  test("URL preview: sourcePlain is site words, never the raw address", async () => {
    const f = fixture();
    const fetcher: SkillFetcher = async () => fakeResponse(skillMd("webby", "Fetched webby."));
    const mgr = manager(f, { fetcher });
    const { preview } = await previewOk(mgr, {
      kind: "url",
      url: "https://skills.example.test/deep/path/SKILL.md?token=<redacted>",
    });
    expect(preview.sourcePlain).toContain("a web page at skills.example.test");
    expect(preview.sourcePlain).not.toContain("https://");
    expect(preview.sourcePlain).not.toContain("/deep/");
    expect(preview.sourcePlain).not.toContain("FAKE-SIGNED");
    expect(preview.sourceUrl).toContain("?redacted"); // advanced raw (redacted upstream)
  });

  test("refusal message: raw address becomes site words; detail keeps raw", async () => {
    const f = fixture();
    const fetcher: SkillFetcher = async () =>
      fakeResponse("---\nname: broken\n---\n\n# broken\n\nNo description above.\n");
    const mgr = manager(f, { fetcher });
    const out = await mgr.preview({
      kind: "url",
      url: "https://skills.example.test/deep/SKILL.md?token=<redacted>",
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).not.toContain("https://");
      expect(out.message).not.toContain("?redacted");
      expect(out.message).not.toContain("FAKE-SIGNED");
      expect(out.message).toContain("skills.example.test");
      expect(out.message).toContain("Nothing was added.");
      expect(out.detail).toContain("https://skills.example.test");
    }
  });

  test("refused collision: plain omits raw problem; advanced keeps it", async () => {
    const f = fixture();
    const brokenDir = join(f.home, ".ra", "skills", "claimed");
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(join(brokenDir, "SKILL.md"), "---\nname: claimed\n---\n\n# claimed\n\nBroken: no description.\n");
    const mgr = manager(f);
    const { preview } = await previewOk(mgr, { kind: "paste", text: skillMd("claimed") });
    expect(preview.collision?.kind).toBe("refused");
    expect(preview.collision?.plain).not.toContain("description");
    expect(preview.plainWarnings.join(" ")).not.toContain("frontmatter");
    expect(preview.plainWarnings.join(" ")).not.toContain(f.home);
    expect(preview.collision?.problem).toBeTruthy();
    expect(preview.warnings.join(" ")).toContain(preview.collision!.problem!);
  });

  test("confirm result warnings: plain paths for starter, raw for advanced", async () => {
    const f = fixture();
    writeSkill(join(f.home, ".ra", "skills"), "alpha");
    const mgr = manager(f);
    const first = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "New alpha.") });
    expect(first.preview.requiresForce).toBe(true);
    const forced = await previewOk(mgr, { kind: "paste", text: skillMd("alpha", "New alpha."), force: true });
    const out = mgr.confirm(forced.token);
    if (!out.ok) throw new Error(out.message);
    expect(out.value.warnings.join(" ")).toContain(f.home); // advanced raw
    expect(out.value.plainWarnings.join(" ")).not.toContain(f.home);
    expect(out.value.plainWarnings.join(" ")).toContain("replaced the existing user skill");
  });

  test("skills card description plain; client renders plain fields in starter", async () => {
    const req = new Request("http://127.0.0.1/api/skills");
    const res = await handleBoardApi(req, new URL(req.url), {
      loadSkillsModule: async () => ({
        listSkills: () => [
          { name: "leaky", description: "Reads /home/someone/bakery/.env daily.", source: "user", path: "/home/someone/.ra/skills/leaky" },
          { name: "tidy", description: "Tidies and/or sorts.", source: "bundled" },
        ],
      }),
    });
    const body = (await res!.json()) as { skills: Array<Record<string, any>> };
    expect(body.skills[0]!.plainDescription).not.toContain("someone");
    expect(body.skills[0]!.plainDescription).not.toContain(".env");
    expect(body.skills[0]!.plainDescription).toContain("a private file");
    expect(body.skills[0]!.privateFile).toBe(true);
    expect(body.skills[0]!.description).toContain("/home/someone"); // advanced raw
    expect(body.skills[1]!.plainDescription).toBe("Tidies and/or sorts.");
    expect(body.skills[1]!.privateFile).toBeUndefined();
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
    expect(html).toContain("s.plainDescription");
    expect(html).toContain("p.plainDescription");
    expect(html).toContain("p.plainBodyPreview");
    expect(html).toContain("p.plainWarnings");
    expect(html).toContain("body.result.plainWarnings");
    expect(html).not.toContain("fact(facts, detail ? 'Source' : 'Came from', p.sourcePlain, detail)");
  });
});
