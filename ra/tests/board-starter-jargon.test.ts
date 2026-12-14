// tests/board-starter-jargon.test.ts — P9 starter jargon-leak audit
// (2026-12-14): the footer API/SSE reference rendered in Starter, the
// Ctrl+K palette listed Advanced section jumps (MoA/harness/worktree)
// in Starter, and the starter undo panel mentioned the terminal.
// Starter is plain words; Advanced keeps the technical truth. The
// palette visibility helper is extracted from the served client JS
// and hostile-tested directly, so pins cover the browser's code.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, type BoardState } from "../src/server/web.ts";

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
  state.checkpoints = [{ id: "cp1", ts: Date.now(), files: ["index.html"] }];
  return state;
}

const starterHtml = renderBoard(controlledState());
const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });

// Jargon a starter vibe coder must never meet on a starter surface.
const JARGON: Array<[string, RegExp]> = [
  ["daemon", /\bdaemon\b/i],
  ["SSE", /\bSSE\b/],
  ["api path", /\/api\//],
  ["pid", /\bpid\b/i],
  ["lane", /\blanes?\b/i],
  ["harness", /\bharness\b/i],
  ["worktree", /\bworktrees?\b/i],
  ["MoA", /\bMoA\b/],
  ["pass@", /pass@/i],
  ["terminal", /\bterminal\b/i],
  ["ra undo", /\bra undo\b/],
  ["HTTP verb", /\b(GET|POST)\s+\//],
  ["control plane", /control plane/i],
  ["token", /\btokens?\b/i],
  ["endpoint", /\bendpoint\b/i],
];

function expectJargonFree(surface: string, slice: string) {
  for (const [name, re] of JARGON) {
    expect(re.test(slice), `${surface} leaks ${name}`).toBe(false);
  }
}

function sliceBetween(html: string, from: string, to: string): string {
  const start = html.indexOf(from);
  expect(start, `missing ${from}`).toBeGreaterThan(-1);
  const end = html.indexOf(to, start);
  expect(end, `missing ${to}`).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe("footer wording by mode", () => {
  test("both variants server-rendered in both modes (CSS picks)", () => {
    for (const html of [starterHtml, advancedHtml]) {
      expect(html).toContain('<span class="footer-starter">');
      expect(html).toContain('<span class="footer-advanced">');
    }
  });

  test("starter footer is plain words, honest about where the page talks", () => {
    const foot = sliceBetween(starterHtml, '<span class="footer-starter">', "</span>");
    expectJargonFree("starter footer", foot);
    expect(foot).toContain("plain words");
    expect(foot).toContain("your own computer");
    expect(foot).toContain("Advanced");
  });

  test("advanced footer keeps the full API reference", () => {
    const foot = sliceBetween(advancedHtml, '<span class="footer-advanced">', "</footer>");
    for (const needle of ["SSE", "/api/events", "/api/state", "POST /api/promptup", "POST /api/undo", "one-time token"]) {
      expect(foot).toContain(needle);
    }
  });

  test("CSS gates each variant to its mode (works with no JS)", () => {
    expect(starterHtml).toContain('body[data-mode="starter"] footer .footer-starter{display:inline}');
    expect(starterHtml).toContain('body[data-mode="advanced"] footer .footer-advanced{display:inline}');
    expect(starterHtml).toContain("footer .footer-starter,footer .footer-advanced{display:none}");
  });
});

describe("starter surface audit (header + starter sections + undo)", () => {
  test("header is jargon-free in starter render", () => {
    expectJargonFree("header", sliceBetween(starterHtml, "<header>", 'id="connection-notice"'));
  });

  test("starter sections are jargon-free (empty state)", () => {
    expectJargonFree("starter-mode", sliceBetween(starterHtml, 'id="starter-mode"', 'id="band"'));
  });

  test("starter undo panel with a checkpoint stays plain", () => {
    const panel = sliceBetween(starterHtml, 'id="undo-panel"', 'id="starter-status"');
    expectJargonFree("undo panel", panel);
    expect(panel).toContain("nothing changes until you say yes");
  });

  test("mode toggle aria-label is plain in both modes", () => {
    for (const html of [starterHtml, advancedHtml]) {
      expect(html).toContain('aria-label="Board mode: Starter for plain words, Advanced for every detail"');
    }
  });
});

describe("palette mode gating", () => {
  const items = [...starterHtml.matchAll(/data-action="([^"]+)" data-palette-mode="([^"]+)"[^>]*><span>([^<]*)<\/span>/g)]
    .map((m) => ({ action: m[1], mode: m[2], label: m[3] }));

  test("every command carries a palette mode; jumps are advanced-only", () => {
    expect(items.length).toBeGreaterThan(15);
    for (const it of items) {
      expect(["both", "advanced"]).toContain(it.mode);
      if (it.action.startsWith("jump-")) expect(it.mode).toBe("advanced");
    }
    expect(items.filter((i) => i.mode === "advanced").length).toBe(10);
  });

  test("starter-visible palette labels are jargon-free; the Advanced door stays", () => {
    const visible = items.filter((i) => i.mode === "both");
    expectJargonFree("starter palette", visible.map((i) => i.label).join(" · "));
    expect(visible.some((i) => i.action === "mode-advanced")).toBe(true);
    expect(visible.some((i) => i.action === "mode-starter")).toBe(true);
  });

  test("advanced keeps the technical jump labels", () => {
    const labels = items.map((i) => i.label).join(" · ");
    expect(labels).toContain("MoA proposals");
    expect(labels).toContain("Harness matrix");
    expect(labels).toContain("Swarm worktrees");
  });
});

type Visible = (itemMode: unknown, boardMode: unknown, query: unknown, text: unknown) => boolean;
function extractVisible(html: string): Visible {
  const start = html.indexOf("function paletteItemVisible");
  const end = html.indexOf("// palette-visibility:end", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const fn = new Function(`${html.slice(start, end)}\nreturn paletteItemVisible;`)() as Visible;
  expect(typeof fn).toBe("function");
  return fn;
}

describe("paletteItemVisible hostile cases (extracted client code)", () => {
  const visible = extractVisible(starterHtml);

  test("starter hides advanced commands even on exact jargon match", () => {
    expect(visible("advanced", "starter", "harness", "Jump: Harness matrix and gate advanced")).toBe(false);
    expect(visible("advanced", "starter", "", "Jump: MoA proposals and critics advanced")).toBe(false);
    expect(visible("advanced", "starter", "jump", "Jump: Swarm worktrees advanced")).toBe(false);
  });

  test("advanced shows everything the query matches", () => {
    expect(visible("advanced", "advanced", "harness", "Jump: Harness matrix")).toBe(true);
    expect(visible("advanced", "advanced", "", "anything")).toBe(true);
    expect(visible("both", "advanced", "undo", "Undo the last change")).toBe(true);
  });

  test("starter actions list in starter; query still filters", () => {
    expect(visible("both", "starter", "", "Run what I wrote")).toBe(true);
    expect(visible("both", "starter", "run", "Run what I wrote")).toBe(true);
    expect(visible("both", "starter", "zzz-no-match", "Run what I wrote")).toBe(false);
  });

  test("unknown/missing board mode fails safe to starter", () => {
    for (const mode of [undefined, null, "", "STARTER", "bogus", 42]) {
      expect(visible("advanced", mode, "", "Jump: Harness")).toBe(false);
      expect(visible("both", mode, "", "Run")).toBe(true);
    }
  });

  test("hostile query/text shapes never throw", () => {
    expect(visible("both", "starter", "x".repeat(100_000), "Run")).toBe(false);
    expect(visible("both", "starter", null, null)).toBe(true);
    expect(visible("both", "starter", "  RUN  ", "Run what I wrote")).toBe(true);
    expect(visible(undefined, "starter", "", "Run")).toBe(true);
    expect(visible("advanced", "advanced", undefined, undefined)).toBe(true);
  });

  test("client filter wires dataset mode + body mode through the helper", () => {
    expect(starterHtml).toContain("paletteItemVisible(li.dataset.paletteMode, boardMode, paletteInput.value, li.textContent)");
    expect(starterHtml).toContain("document.body.dataset.mode === 'advanced' ? 'advanced' : 'starter'");
  });
});
