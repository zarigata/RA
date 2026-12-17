// tests/board-p9.test.ts — P9 Board overhaul (director order
// 2026-12-13): starter mode for vibe coders, advanced mode with full
// Board power, persisted mode toggle, Ctrl+K palette, de-slop craft
// (contrast computed from the served CSS, no emoji, no external
// assets, narrow first-class), /api/skills + /api/promptup + /api/run
// endpoint behaviour. Render tests slice the served HTML; endpoint
// tests spin a real server on an ephemeral port around the exported
// handler (the daemon wires it after its auth check).

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  AgentTreeStore,
  buildBand,
  buildBoardState,
  handleBoardApi,
  plainStatus,
  renderBoard,
  PROMPT_MAX_CHARS,
  type BoardState,
} from "../src/server/web.ts";
import { BoardRunManager } from "../src/server/board-run.ts";

/** Controlled state: real harness rows, everything user-shaped pinned. */
function controlledState(populated = false): BoardState {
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
  state.tasks = populated
    ? [
        { id: "t1", title: "bakery landing page", status: "done", startedAt: Date.parse("2026-12-13T10:00:00Z"), durationMs: 95_000, nodes: 4, tokensIn: 100, tokensOut: 50, costUsd: 0.02, reuse: 0.5, tests: "pass" },
        { id: "t2", title: "fix the menu button", status: "running", startedAt: Date.now(), durationMs: 5_000, nodes: 2, tokensIn: 10, tokensOut: 5, costUsd: 0, reuse: 0, tests: "unknown" },
      ]
    : [];
  state.checkpoints = populated ? [{ id: "cp1", ts: Date.now(), files: ["index.html", "style.css"] }] : [];
  state.band = {
    ...state.band,
    activeTask: populated ? "fix the menu button" : null,
    activeElapsedMs: populated ? 65_000 : 0,
    runningNodes: populated ? 1 : 0,
    totalNodes: populated ? 2 : 0,
    lanes: [],
    intelligence: null,
  };
  return state;
}

function starterSlice(html: string): string {
  const start = html.indexOf('id="starter-mode"');
  const end = html.indexOf('id="band"');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function cssVars(html: string): Record<string, string> {
  const root = html.slice(html.indexOf(":root{"), html.indexOf("}", html.indexOf(":root{")));
  const vars: Record<string, string> = {};
  for (const m of root.matchAll(/--([\w-]+):(#[0-9a-fA-F]{6})/g)) vars[m[1]!] = m[2]!;
  return vars;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("starter mode render (P9.1)", () => {
  const html = renderBoard(controlledState());
  const starter = starterSlice(html);

  test("default mode is starter, toggle reflects it", () => {
    expect(html).toContain('<body data-mode="starter">');
    expect(html).toContain('id="mode-starter" aria-pressed="true"');
    expect(html).toContain('id="mode-advanced" aria-pressed="false"');
  });

  test("big friendly composer with label, hint, and counter", () => {
    expect(starter).toContain("What do you want to build?");
    expect(starter).toContain('<label for="composer-input">');
    expect(starter).toContain('id="composer-input"');
    expect(starter).toContain('maxlength="50000"');
    expect(starter).toContain('id="composer-count"');
  });

  test("starter template chips fill the composer", () => {
    for (const label of ["A landing page for…", "Fix a bug in…", "A small game…", "Explain this code…"]) {
      expect(starter).toContain(label);
    }
    expect(starter).toContain('class="template-chip"');
    expect(html).toContain("chip.dataset.template");
  });

  test("PromptUp button with before/after and accept/edit/keep-mine", () => {
    expect(starter).toContain('id="promptup-btn"');
    expect(starter).toContain("Improve my words");
    expect(starter).toContain('id="promptup-before"');
    expect(starter).toContain('id="promptup-after"');
    expect(starter).toContain('id="promptup-changes"');
    expect(starter).toContain("What changed, and why");
    expect(starter).toContain('id="promptup-accept"');
    expect(starter).toContain('id="promptup-edit"');
    expect(starter).toContain('id="promptup-keep"');
    expect(starter).toContain("never replaced without you pressing a button");
    expect(html).toContain("apiFetch('/api/promptup'");
  });

  test("one-click Run, obvious Stop and Undo, honest stop note", () => {
    expect(starter).toContain('id="run-btn"');
    expect(starter).toContain('id="stop-btn" disabled');
    expect(starter).toContain('id="undo-btn"');
    expect(starter).toContain('aria-controls="undo-panel"');
    expect(starter).toContain("it asks you here first");
    expect(html).toContain("apiFetch('/api/run'");
  });

  test("plain-language status and teaching empty states", () => {
    expect(starter).toContain('id="starter-status" role="status" aria-live="polite"');
    expect(starter).toContain("Ready when you are");
    expect(starter).toContain("Nothing is running right now");
    expect(starter).toContain("Your results will land here");
    expect(starter).toContain("Nothing here yet — that is normal");
    expect(starter).toContain("How this works");
    expect(starter).toContain("There is nothing to undo yet");
  });

  test("skills as friendly cards, loaded from /api/skills", () => {
    expect(starter).toContain("Skills — ready-made recipes");
    expect(starter).toContain('id="skills-cards"');
    expect(html).toContain("apiFetch('/api/skills')");
    expect(html).toContain("skill-card");
  });

  test("door to advanced is visible from starter", () => {
    expect(starter).toContain('id="starter-to-advanced"');
    expect(starter).toContain("Open Advanced mode");
  });

  test("no jargon in starter markup", () => {
    // "workflow" left the ban list 2026-12-13: the starter workflow
    // launcher teaches the term in plain words in its own section
    // (queue item: launcher from starter mode). Everything else stays.
    const jargon = ["harness", "lane", "pass@1", "moa", "swarm", "tribunal", "escalat", "checkpoint", "legion", "bench", "provider", "token", "session"];
    const lower = starter.toLowerCase();
    for (const word of jargon) expect(lower).not.toContain(word);
    expect(lower).not.toMatch(/\bdiff\b/);
    expect(lower).not.toMatch(/\bnode\b/);
    expect(lower).not.toMatch(/\bmodel\b/);
  });

  test("populated starter: working status, result summary, undo point, recent work", () => {
    const pop = starterSlice(renderBoard(controlledState(true)));
    expect(pop).toContain("Working now");
    expect(pop).toContain("fix the menu button");
    expect(pop).toContain("Latest result");
    expect(pop).toContain("bakery landing page");
    expect(pop).toContain("Automatic checks: passed");
    expect(pop).toContain("Undo point saved");
    expect(pop).toContain("index.html");
    expect(pop).toContain("nothing changes until you say yes");
    expect(pop).not.toContain("ra undo"); // starter undo panel is plain words (2026-12-14 jargon audit)
    expect(pop).toContain("Finished");
    expect(pop).toContain("Working");
  });

  test("hostile task titles stay escaped in starter", () => {
    const state = controlledState(true);
    state.tasks[0]!.title = "<script>alert(1)</script> now";
    const pop = starterSlice(renderBoard(state));
    expect(pop).not.toContain("<script>alert(1)</script>");
    expect(pop).toContain("&lt;script&gt;alert(1)&lt;/script&gt; now");
  });

  test("plainStatus maps every internal status to human words", () => {
    expect(plainStatus("running").word).toBe("Working");
    expect(plainStatus("done").word).toBe("Finished");
    expect(plainStatus("error").word).toBe("Needs attention");
    expect(plainStatus("cancelled").word).toBe("Stopped");
    expect(plainStatus("saved").word).toBe("Saved");
  });
});

describe("starter result/status/undo plain-words (P9 queue)", () => {
  test("path titles and file paths never reach starter; advanced keeps raw files", () => {
    const state = controlledState(true);
    state.tasks[0]!.title = "/home/nick/projects/bakery";
    state.band.activeTask = "/home/nick/projects/bakery";
    state.band.starterActiveTask = undefined;
    state.checkpoints = [{ id: "cp1", ts: Date.now(), files: [
      "/home/nick/projects/bakery/index.html", "/home/nick/projects/bakery/.env",
      "src/style.css", "src/app.ts", "src/extra.ts",
    ] }];
    const html = renderBoard(state);
    const starter = starterSlice(html);
    expect(starter).toContain("Work in bakery");
    expect(starter).toContain("index.html, a private file, style.css, app.ts, and 1 more");
    expect(starter).not.toContain("/home/nick");
    expect(starter).not.toContain(".env");
    expect(starter).not.toContain("src/style.css");
    // Advanced checkpoint list still shows the raw recorded paths.
    expect(html).toContain("/home/nick/projects/bakery/index.html");
  });

  test("buildBand precomputes starterActiveTask; client reads only that", () => {
    const band = buildBand([{
      id: "n1", role: "coder", task: "/home/nick/projects/bakery", status: "running",
      kind: "agent", tokensIn: 0, tokensOut: 0, costUsd: 0,
      startedAt: Date.now(), children: [],
    }], Date.now(), [], null);
    expect(band.activeTask).toBe("/home/nick/projects/bakery");
    expect(band.starterActiveTask).toBe("Work in bakery");
    const html = renderBoard(controlledState(true));
    expect(html).toContain("(s.band.starterActiveTask || 'Your request')");
    expect(html).not.toContain("(s.band.activeTask ||");
  });
});

describe("advanced mode render (P9.2)", () => {
  const html = renderBoard(controlledState(true), { mode: "advanced" });

  test("advanced render: body mode + toggle state", () => {
    expect(html).toContain('<body data-mode="advanced">');
    expect(html).toContain('id="mode-advanced" aria-pressed="true"');
    expect(html).toContain('id="mode-starter" aria-pressed="false"');
  });

  test("all existing Board power present in sections", () => {
    for (const id of ["band", "board-section", "tree-section", "node-panel", "moa-section", "swarm-section", "diff-section", "intelligence-section", "providers-section", "harness-section", "skills-section", "sessions-section"]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("Past tasks");
    expect(html).toContain("Agent tree (live)");
    expect(html).toContain("Harness matrix");
    expect(html).toContain("Native skills registry");
    expect(html).toContain('id="skills-registry"');
    expect(html).toContain('id="advanced-nav"');
  });

  test("both modes server-rendered; CSS shows exactly one", () => {
    expect(html).toContain('id="starter-mode"');
    expect(html).toContain('body[data-mode="starter"] #advanced-mode');
    expect(html).toContain('body[data-mode="advanced"] #starter-mode{display:none}');
  });
});

describe("mode toggle persistence (P9.3)", () => {
  const html = renderBoard(controlledState());
  test("localStorage key ra-board-mode, ?mode= override wins", () => {
    expect(html).toContain("localStorage.getItem('ra-board-mode')");
    expect(html).toContain("localStorage.setItem('ra-board-mode', m)");
    expect(html).toContain("new URLSearchParams(location.search).get('mode')");
    expect(html).toContain("role=\"group\" aria-label=\"Board mode");
  });
});

describe("command palette (P9.2 keyboard-first)", () => {
  const html = renderBoard(controlledState());
  test("palette markup: dialog, combobox, listbox options", () => {
    expect(html).toContain('id="palette" hidden role="dialog" aria-modal="true"');
    expect(html).toContain('id="palette-input"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('id="palette-btn" aria-haspopup="dialog"');
    const options = html.match(/role="option"/g)?.length ?? 0;
    expect(options).toBeGreaterThanOrEqual(12);
    for (const action of ["mode-starter", "mode-advanced", "focus-composer", "promptup", "run", "jump-harness-section", "jump-skills-section"]) {
      expect(html).toContain(`data-action="${action}"`);
    }
  });
  test("Ctrl+K / Cmd+K opens, Esc closes, arrows + Enter navigate", () => {
    expect(html).toContain("(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'");
    expect(html).toContain("e.key === 'Escape'");
    expect(html).toContain("ArrowDown");
    expect(html).toContain("aria-activedescendant");
  });
});

describe("de-slop craft (P9.2)", () => {
  const html = renderBoard(controlledState(true));
  const vars = cssVars(html);

  test("body and secondary text contrast >= 4.5:1 on every surface", () => {
    const pairs: Array<[string, string]> = [
      ["text", "bg"], ["text", "panel"], ["text", "panel2"],
      ["dim", "bg"], ["dim", "panel"], ["dim", "panel2"],
      ["brass2", "bg"], ["brass2", "panel"],
      ["ok", "panel"], ["err", "panel"], ["saved", "panel"], ["run", "panel"],
      ["on-brass", "brass2"],
    ];
    for (const [fg, bg] of pairs) {
      expect(vars[fg], `--${fg} defined`).toBeDefined();
      expect(vars[bg], `--${bg} defined`).toBeDefined();
      expect(contrast(vars[fg]!, vars[bg]!), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("spacing + type scales are CSS custom properties", () => {
    for (const v of ["--s1", "--s4", "--s6", "--fs-sm", "--fs-md", "--fs-xl", "--radius"]) {
      expect(html).toContain(`${v}:`);
    }
  });

  test("no gradients over surfaces, no glassmorphism, no purple", () => {
    // P12.5 slice 17 exception: the opt-in CRT theme's segmented
    // phosphor strip on the header's bottom edge (decoration only,
    // never over text/code/diff). Every gradient occurrence must
    // live inside that one rule; calm themes have none at all.
    const lower = html.toLowerCase();
    const strip = lower.match(/:root\[data-theme="crt"\] header::after\{[^}]*\}/);
    expect(strip).not.toBeNull();
    expect(lower.replace(strip![0], "")).not.toContain("gradient");
    expect(lower).not.toContain("backdrop-filter");
    expect(lower).not.toContain("purple");
  });

  test("no emoji in served HTML; no hieroglyph by default, Egyptian opt-in (P10.5)", () => {
    expect(html).not.toMatch(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u);
    expect(html).not.toMatch(/[\u{13000}-\u{1342F}]/u);
    expect(html).toContain(">FEVERBUG <span class=\"brand-board\">Board</span></h1>");
    const egyptian = renderBoard(controlledState(), { egyptian: true });
    expect(egyptian).toContain('<span class="eye" aria-hidden="true">𓂀</span> ');
    expect(egyptian).toContain('>FEVERBUG <span class="brand-board">Board</span></h1>');
  });

  test("no external assets: zero http/https URLs in served HTML", () => {
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
    expect(html).not.toMatch(/(src|href)\s*=\s*["']\/\//);
  });

  test("inline SVG marks only for icons", () => {
    expect(html).toContain('aria-hidden="true" focusable="false"');
    expect((html.match(/<svg /g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  test("focus-visible, reduced motion, landmarks, skip link", () => {
    expect(html).toContain(":focus-visible{outline:2px solid var(--brass2)");
    expect(html).toContain("@media (prefers-reduced-motion: reduce)");
    expect(html).toContain("transition:none!important");
    expect(html).toContain('<a class="skip-link" href="#composer-input">');
    expect(html).toContain('<nav id="advanced-nav" aria-label="Advanced Board sections">');
    expect(html).toContain("<main>");
    expect(html).toContain("<footer>");
  });

  test("aria labels on interactive elements", () => {
    for (const label of [
      'aria-label="Run what I wrote"',
      'aria-label="Improve my words with PromptUp"',
      'aria-label="Stop the current work"',
      'aria-label="Open quick actions"',
      'aria-label="Search quick actions"',
      'aria-label="Filter tasks"',
      'aria-label="Starter ideas"',
    ]) expect(html).toContain(label);
  });

  test("narrow viewport first-class: 640px + 560px rules, nothing essential clipped", () => {
    const narrow = html.slice(html.indexOf("@media(max-width:640px)"), html.indexOf("@media(max-width:560px)"));
    expect(narrow).toContain(".composer-actions .btn{flex:1 1 100%}");
    expect(narrow).toContain(".skill-cards{grid-template-columns:1fr}");
    expect(narrow).toContain(".template-chips li{flex:1 1 42%}");
    const band = html.slice(html.indexOf("@media(max-width:560px)"));
    expect(band).toContain(".stat-lane{grid-column:1/-1}");
    expect(band).toContain("white-space:normal");
    expect(band).toContain("text-overflow:clip");
    expect(band).toContain(".lbl-full{display:none}");
  });
});

// ------------------------------------------------------------ endpoints

let server: ReturnType<typeof Bun.serve> | null = null;
let base = "";
const fakeSkills = async () => ({
  listSkills: (cwd?: string) => [
    { name: "promptup", description: "Sharpen a rough request", source: "bundled", path: "/skills/promptup/SKILL.md", whenToUse: "vague asks" },
    { name: "de-slop", description: "Remove AI-template tells", source: "user", path: "/home/u/.ra/skills/de-slop/SKILL.md" },
    { name: "", description: "junk row, filtered" },
    "not-an-object",
    { description: "nameless, filtered" },
  ],
});
const fakePromptUp = async () => ({
  promptUpLocal: (prompt: string) => ({
    original: prompt,
    improved: `${prompt.trim()} — with a clear goal, constraints, and a done-check.`,
    changes: [
      { kind: "goal", why: "Said what finished looks like, so RA knows when to stop." },
      { kind: "constraints", why: "Named what must not change." },
      { junk: true },
    ],
    source: "local-rules",
  }),
});

const fakeBoardRun = new BoardRunManager({
  cwd: "/tmp",
  executor: async () => ({ summary: "scripted", filesWritten: [] }),
  recordSession: () => {},
  cancelActive: () => true,
});

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const deps = url.searchParams.get("fake") === "1"
        ? { loadSkillsModule: fakeSkills, loadPromptUpModule: fakePromptUp, boardRun: fakeBoardRun }
        : url.searchParams.get("broken") === "1"
          ? { loadSkillsModule: async () => { throw new Error("no module"); }, loadPromptUpModule: async () => ({}), boardRun: fakeBoardRun }
          : { boardRun: fakeBoardRun };
      const res = await handleBoardApi(req, url, deps);
      return res ?? new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server?.stop(true));

describe("/api/skills", () => {
  test("lists skills via listSkills(), junk rows filtered, shape normalized", async () => {
    const res = await fetch(`${base}/api/skills?fake=1`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.skills.map((s: { name: string }) => s.name)).toEqual(["promptup", "de-slop"]);
    expect(body.skills[0].whenToUse).toBe("vague asks");
    expect(body.skills[0].source).toBe("bundled");
  });

  test("missing module falls back honestly, never 500", async () => {
    const res = await fetch(`${base}/api/skills?broken=1`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skills: [], error: "skills unavailable" });
  });

  test("real module (dynamic import) answers with the contract shape", async () => {
    const res = await fetch(`${base}/api/skills`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.skills)).toBe(true);
    for (const s of body.skills) {
      expect(typeof s.name).toBe("string");
      expect(typeof s.description).toBe("string");
    }
  });
});

describe("/api/promptup", () => {
  const post = (body: unknown, qs = "?fake=1") =>
    fetch(`${base}/api/promptup${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  test("returns original/improved/changes/source, junk changes filtered", async () => {
    const res = await post({ prompt: "make a website" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.original).toBe("make a website");
    expect(body.improved).toContain("make a website");
    expect(body.source).toBe("local-rules");
    expect(body.changes).toHaveLength(3);
    expect(body.changes[0]).toEqual({ kind: "goal", why: "Said what finished looks like, so RA knows when to stop." });
    expect(body.changes[2].kind).toBe("change"); // normalized, not dropped silently
  });

  test("missing prompt is a named 400", async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("prompt_required");
  });

  test("non-string prompt is a named 400", async () => {
    const res = await post({ prompt: 42 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("prompt_required");
  });

  test("empty prompt is a named 400 with a plain next step", async () => {
    const res = await post({ prompt: "   " });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("prompt_empty");
    expect(body.message).toContain("one rough sentence");
  });

  test("oversize prompt is a named 400 with limit + received", async () => {
    const res = await post({ prompt: "x".repeat(PROMPT_MAX_CHARS + 1) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("prompt_too_large");
    expect(body.limit).toBe(PROMPT_MAX_CHARS);
    expect(body.received).toBe(PROMPT_MAX_CHARS + 1);
  });

  test("exactly at the limit is accepted", async () => {
    const res = await post({ prompt: "x".repeat(PROMPT_MAX_CHARS) });
    expect(res.status).toBe(200);
  });

  test("invalid JSON is a named 400", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_json");
  });

  test("missing promptup module is an honest 503, words unchanged", async () => {
    const res = await post({ prompt: "make a website" }, "?broken=1");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("promptup_unavailable");
    expect(body.improved).toBeUndefined();
  });

  test("real module path answers 200-with-shape or honest 503 (parallel crew lands it)", async () => {
    const res = await post({ prompt: "make a small game" }, "");
    const body = await res.json();
    if (res.status === 200) {
      expect(typeof body.improved).toBe("string");
      expect(Array.isArray(body.changes)).toBe(true);
      expect(typeof body.source).toBe("string");
    } else {
      expect(res.status).toBe(503);
      expect(body.error).toBe("promptup_unavailable");
    }
  });
});

describe("/api/run (starter composer)", () => {
  const post = (body: unknown) =>
    fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("validates like promptup before anything else", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ prompt: "" })).status).toBe(400);
    expect((await post({ prompt: "x".repeat(PROMPT_MAX_CHARS + 1) })).status).toBe(400);
  });

  test("starts through the run manager (202 + snapshot), scripted executor", async () => {
    const res = await post({ prompt: "a landing page for my bakery" });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.run.title).toBe("a landing page for my bakery");
    expect(["running", "done"]).toContain(body.run.status);
  });
});

describe("handler routing contract", () => {
  test("unknown paths return null so daemon routes are untouched", async () => {
    const res = await fetch(`${base}/api/state`);
    expect(res.status).toBe(404); // wrapper's fallthrough, handler returned null
    expect(await handleBoardApi(new Request(`${base}/api/board`), new URL(`${base}/api/board`))).toBeNull();
    expect(await handleBoardApi(new Request(`${base}/api/skills`, { method: "POST" }), new URL(`${base}/api/skills`))).toBeNull();
  });
});
