// tui-skill-import.test.ts — P9 TUI parity: "add a skill from a link".
// Board + CLI could add a skill from a link with a preview; the TUI
// could only list/read/edit/make/remove. `i` / `/skills import`: the
// exact Board import core (preview → one-time token → confirm/deny).
// Hostile focus: credential/http/huge links un-echoed, recorded
// fetcher only (no real network), collision two-step replace +
// cancel-at-replace, secret warning redacted in preview, busy,
// missing core, form keys, narrow terminal.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  emptySkillImportForm, importSkillForTui, skillImportFormKey,
  skillImportPreviewDecision, type SkillImportPreviewView,
} from "../src/tui/native.ts";
import { nativeCommandEntries } from "../src/tui/palette.ts";
import {
  renderSkillImportOverlay, renderSkillImportPreviewOverlay, renderSkillsOverlay,
} from "../src/tui/overlays.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

function fixture() {
  const root = tmpTracker.dir("ra-tui-skill-import-");
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled };
}
type F = ReturnType<typeof fixture>;

function skillMd(name: string, description = `Does ${name} things.`, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\n${body}\n`;
}
function fakeResponse(body: string, status = 200) {
  const data = Buffer.from(body, "utf-8");
  return {
    status,
    headers: { get: (_n: string) => null },
    body: (async function* () { yield new Uint8Array(data); })(),
  };
}
const userSkill = (f: F, name: string) => join(f.home, ".ra", "skills", name, "SKILL.md");
const deps = (f: F, decide: (p: SkillImportPreviewView) => Promise<boolean>, extra: Record<string, unknown> = {}) => ({
  decide, home: f.home, bundledDir: f.bundled, ...extra,
});
const yes = async () => true;
const no = async () => false;
const URL_OK = "https://example.test/skills/alpha/SKILL.md";

describe("preview decision keys (untrusted guard)", () => {
  test("y adds; esc/n/ctrl+c cancels; enter deliberately does nothing", () => {
    expect(skillImportPreviewDecision({ type: "text", text: "y" })).toBe("add");
    expect(skillImportPreviewDecision({ type: "text", text: "Y" })).toBe("add");
    expect(skillImportPreviewDecision({ type: "escape" })).toBe("cancel");
    expect(skillImportPreviewDecision({ type: "text", text: "n" })).toBe("cancel");
    expect(skillImportPreviewDecision({ type: "ctrl", name: "c" })).toBe("cancel");
    expect(skillImportPreviewDecision({ type: "enter" })).toBeNull();
    expect(skillImportPreviewDecision({ type: "text", text: "i" })).toBeNull();
    expect(skillImportPreviewDecision({ type: "down" })).toBeNull();
  });
});

describe("link form keys", () => {
  test("type/paste appends, whitespace dropped, backspace deletes, tab flips target", () => {
    let form = emptySkillImportForm();
    form = skillImportFormKey(form, { type: "paste", text: " https://example.test/a/SKILL.md \n" }).form;
    expect(form.url).toBe("https://example.test/a/SKILL.md");
    expect(form.target).toBe("user");
    form = skillImportFormKey(form, { type: "tab" }).form;
    expect(form.target).toBe("project");
    form = skillImportFormKey(form, { type: "tab" }).form;
    expect(form.target).toBe("user");
    form = skillImportFormKey(form, { type: "backspace" }).form;
    expect(form.url.endsWith("SKILL.m")).toBe(true);
  });
  test("enter on empty refuses by name; enter with link is done; esc cancels", () => {
    const empty = skillImportFormKey(emptySkillImportForm(), { type: "enter" });
    expect(empty.action).toBe("none");
    expect(empty.form.error).toContain("Paste a link");
    const done = skillImportFormKey(emptySkillImportForm(URL_OK), { type: "enter" });
    expect(done.action).toBe("done");
    expect(skillImportFormKey(done.form, { type: "escape" }).action).toBe("cancel");
    expect(skillImportFormKey(done.form, { type: "ctrl", name: "c" }).action).toBe("cancel");
  });
  test("huge paste is capped with a plain error, never unbounded", () => {
    const r = skillImportFormKey(emptySkillImportForm(), { type: "paste", text: "x".repeat(10_000) });
    expect(r.form.url.length).toBe(2048);
    expect(r.form.error).toContain("longer than FeverBug will follow");
  });
});

describe("import round-trip (recorded fetcher only)", () => {
  test("preview describes plainly, installs nothing until y, then exact bytes land", async () => {
    const f = fixture();
    const seen: SkillImportPreviewView[] = [];
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, async (p) => {
      seen.push(p);
      expect(existsSync(userSkill(f, "alpha"))).toBe(false);
      return true;
    }, { fetcher: async () => fakeResponse(skillMd("alpha", "Tidies alpha things.")) }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.added).toBe(true);
    expect(r.name).toBe("alpha");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.plainSummary).toContain("press y");
    expect(seen[0]!.plainSummary).not.toContain("button");
    expect(seen[0]!.sourcePlain).not.toContain("advanced mode");
    expect(seen[0]!.plainWarnings.join(" ")).toContain("untrusted");
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("Tidies alpha things.");
  });

  test("cancel at preview installs nothing", async () => {
    const f = fixture();
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, no, {
      fetcher: async () => fakeResponse(skillMd("alpha")),
    }));
    expect(r.ok && !r.added).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("project target lands in the project, not personal skills", async () => {
    const f = fixture();
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      target: "project",
      fetcher: async () => fakeResponse(skillMd("alpha")),
    }));
    expect(r.ok && r.added).toBe(true);
    expect(existsSync(join(f.proj, ".ra", "skills", "alpha", "SKILL.md"))).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });

  test("collision needs the second replace preview; cancel there keeps the old skill", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "The old alpha."));
    const seen: SkillImportPreviewView[] = [];
    let calls = 0;
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, async (p) => {
      seen.push(p);
      calls++;
      return calls === 1; // agree to replace preview, then cancel
    }, { fetcher: async () => fakeResponse(skillMd("alpha", "The new alpha.")) }));
    expect(r.ok && !r.added).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.requiresForce).toBe(true);
    expect(seen[0]!.replacesPlain).toContain("replace");
    expect(seen[1]!.requiresForce).toBe(false);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The old alpha.");
  });

  test("collision replace confirmed twice installs the new skill", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "The old alpha."));
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      fetcher: async () => fakeResponse(skillMd("alpha", "The new alpha.")),
    }));
    expect(r.ok && r.added).toBe(true);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The new alpha.");
  });

  test("cancel at the collision preview never re-previews with force", async () => {
    const f = fixture();
    const dir = join(f.home, ".ra", "skills", "alpha");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skillMd("alpha", "The old alpha."));
    let fetches = 0;
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, no, {
      fetcher: async () => { fetches++; return fakeResponse(skillMd("alpha", "The new alpha.")); },
    }));
    expect(r.ok && !r.added).toBe(true);
    expect(fetches).toBe(1);
    expect(readFileSync(userSkill(f, "alpha"), "utf-8")).toContain("The old alpha.");
  });

  test("secret in fetched skill: preview warns and never shows the value", async () => {
    const f = fixture();
    const secret = "sk-" + "A".repeat(32);
    const seen: SkillImportPreviewView[] = [];
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, async (p) => { seen.push(p); return false; }, {
      fetcher: async () => fakeResponse(skillMd("alpha", "Does alpha things.", `Use key ${secret} here.`)),
    }));
    expect(r.ok && !r.added).toBe(true);
    expect(seen[0]!.secretCount).toBeGreaterThan(0);
    expect(JSON.stringify(seen[0])).not.toContain(secret);
  });
});

describe("hostile links refuse un-echoed, fetcher untouched where promised", () => {
  test("credential link refused, password never echoed, fetcher never called", async () => {
    const f = fixture();
    let calls = 0;
    const r = await importSkillForTui("https://user:hunter2pass@example.test/SKILL.md", f.proj, deps(f, yes, {
      fetcher: async () => { calls++; return fakeResponse(skillMd("alpha")); },
    }));
    expect(r.ok).toBe(false);
    expect(r.message).not.toContain("hunter2pass");
    expect(calls).toBe(0);
  });
  test("plain http to a public host refused by the core policy", async () => {
    const f = fixture();
    const r = await importSkillForTui("http://example.test/SKILL.md", f.proj, deps(f, yes, {
      fetcher: async () => fakeResponse(skillMd("alpha")),
    }));
    expect(r.ok).toBe(false);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });
  test("empty and huge links refuse before any fetch", async () => {
    const f = fixture();
    let calls = 0;
    const fetcher = async () => { calls++; return fakeResponse(skillMd("alpha")); };
    expect((await importSkillForTui("   ", f.proj, deps(f, yes, { fetcher }))).ok).toBe(false);
    expect((await importSkillForTui(`https://example.test/${"a".repeat(3000)}`, f.proj, deps(f, yes, { fetcher }))).ok).toBe(false);
    expect(calls).toBe(0);
  });
  test("404 and non-skill bytes refuse, install nothing", async () => {
    const f = fixture();
    expect((await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      fetcher: async () => fakeResponse("nope", 404),
    }))).ok).toBe(false);
    expect((await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      fetcher: async () => fakeResponse("just some words, no header"),
    }))).ok).toBe(false);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });
  test("busy turn refuses before fetching; missing core refuses by name", async () => {
    const f = fixture();
    let calls = 0;
    const busy = await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      busy: () => true,
      fetcher: async () => { calls++; return fakeResponse(skillMd("alpha")); },
    }));
    expect(busy.ok).toBe(false);
    expect(calls).toBe(0);
    const missing = await importSkillForTui(URL_OK, f.proj, deps(f, yes, {
      importer: async () => ({}),
    }));
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain("BoardSkillImportManager");
  });
  test("decide throwing cancels and installs nothing", async () => {
    const f = fixture();
    const r = await importSkillForTui(URL_OK, f.proj, deps(f, async () => { throw new Error("boom"); }, {
      fetcher: async () => fakeResponse(skillMd("alpha")),
    }));
    expect(r.ok && !r.added).toBe(true);
    expect(existsSync(userSkill(f, "alpha"))).toBe(false);
  });
});

describe("rendering", () => {
  const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
  const preview: SkillImportPreviewView = {
    name: "alpha", plainName: "Alpha", plainSummary: "Adding “Alpha” to your personal skills — nothing is added until you press y.",
    plainDescription: "Tidies alpha things.", plainWhenToUse: "When alpha applies.",
    sourcePlain: "fetched from example.test", targetPlain: "your personal skills, for every project",
    target: "user", plainWarnings: ["RA did not write this skill and cannot vouch for it."],
    privateFile: false, secretCount: 0, requiresForce: false,
    sha256Short: "0123456789ab", bytes: 321, plainBodyPreview: "# alpha\n\nBody of alpha.", bodyTruncated: false,
    targetDir: "/home/someone/.ra/skills/alpha",
  };
  test("form + preview render desktop and narrow, footer names y/esc", () => {
    const form = renderSkillImportOverlay({ screenW: 100, screenH: 30, style, form: emptySkillImportForm(URL_OK) }).join("\n");
    expect(form).toContain("Add a skill from a link");
    expect(form).toContain("your personal skills");
    expect(form).toContain("enter check it");
    const narrowForm = renderSkillImportOverlay({ screenW: 44, screenH: 24, style, form: { url: URL_OK, target: "project" } });
    for (const line of narrowForm) expect(line.length).toBeLessThanOrEqual(44);
    const wide = renderSkillImportPreviewOverlay({ screenW: 100, screenH: 36, style, preview }).join("\n");
    expect(wide).toContain("y add the skill");
    expect(wide).toContain("fingerprint 0123456789ab");
    const narrow = renderSkillImportPreviewOverlay({ screenW: 44, screenH: 24, style, preview });
    for (const line of narrow) expect(line.length).toBeLessThanOrEqual(44);
    expect(narrow.join("\n")).toContain("y add");
  });
  test("collision preview names the replace step", () => {
    const text = renderSkillImportPreviewOverlay({
      screenW: 100, screenH: 36, style,
      preview: { ...preview, requiresForce: true, replacesPlain: "replace the existing “Alpha” skill in your personal skills" },
    }).join("\n");
    expect(text).toContain("That name is taken");
    expect(text).toContain("y see the replace preview");
  });
  test("browser footer + palette advertise i add / /skills import", () => {
    const browser = renderSkillsOverlay({
      screenW: 110, screenH: 24, style,
      skills: [{ name: "alpha", description: "Does alpha things.", source: "user" }],
      selected: 0,
    }).lines.join("\n");
    expect(browser).toContain("i add from link");
    expect(nativeCommandEntries().map((e) => e.label)).toContain("/skills import");
  });
});
