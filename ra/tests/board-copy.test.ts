// tests/board-copy.test.ts — P9 Board copy buttons (2026-12-15,
// captain priority rule: starter craft/a11y above the
// secret-grammar tail). Nothing on the Board could be copied except
// by hand-selecting text. Now: per-message Copy in the transcript
// viewer (full message, honest "Copy shown part" when truncated),
// "Copy shown messages" respecting search/role filter, and "Copy
// result" on the starter Latest result card. Copies only what is
// already shown/redacted server-side — secrets never re-enter via
// the clipboard. The pure helper is extracted from the served
// client JS and hostile-tested with fake clipboard/document, so
// the pins cover the exact code the browser runs.

import { describe, expect, test } from "bun:test";
import { AgentTreeStore, buildBoardState, renderBoard, type BoardState } from "../src/server/web.ts";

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
    ? [{ id: "t1", title: "bakery landing page", status: "done", startedAt: Date.parse("2026-12-13T10:00:00Z"), durationMs: 95_000, nodes: 4, tokensIn: 100, tokensOut: 50, costUsd: 0.02, reuse: 0.5, tests: "pass" }]
    : [];
  state.checkpoints = populated ? [{ id: "cp1", ts: Date.now(), files: ["index.html", "style.css"] }] : [];
  return state;
}

const starterHtml = renderBoard(controlledState(true));
const emptyHtml = renderBoard(controlledState(false));

function clientJs(html: string): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

const js = clientJs(starterHtml);

type FakeBtn = { textContent: string; dataset: Record<string, string>; focus: () => void };
type CopyFn = (text: string, btn: FakeBtn, plain: boolean) => Promise<boolean>;

function extractCopy(env: { navigator: unknown; document: unknown; timers: Array<() => void> }): CopyFn {
  const start = js.indexOf("async function copyBoardText");
  const end = js.indexOf("document.addEventListener('click'", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    "navigator", "document", "setTimeout",
    `${js.slice(start, end)}\nreturn copyBoardText;`,
  ) as (n: unknown, d: unknown, t: unknown) => CopyFn;
  return factory(env.navigator, env.document, (fn: () => void) => { env.timers.push(fn); return 0; });
}

function fakeBtn(label = "Copy this message"): FakeBtn {
  return { textContent: label, dataset: {}, focus() {} };
}
function fakeDoc(execResult: boolean) {
  const made: Array<Record<string, unknown>> = [];
  return {
    made,
    body: { appendChild() {} },
    createElement() {
      const ta: Record<string, unknown> = {
        value: "", style: {}, setAttribute() {}, select() {}, remove() {},
      };
      made.push(ta);
      return ta;
    },
    execCommand: () => execResult,
  };
}

describe("copyBoardText (extracted client code)", () => {
  test("clipboard API success: plain-words feedback, label restored", async () => {
    const written: string[] = [];
    const timers: Array<() => void> = [];
    const copy = extractCopy({
      navigator: { clipboard: { writeText: async (t: string) => { written.push(t); } } },
      document: fakeDoc(false),
      timers,
    });
    const btn = fakeBtn();
    expect(await copy("hello bakery", btn, true)).toBe(true);
    expect(written).toEqual(["hello bakery"]);
    expect(btn.textContent).toBe("Copied — ready to paste");
    expect(timers.length).toBe(1);
    timers[0]!();
    expect(btn.textContent).toBe("Copy this message");
  });

  test("advanced feedback stays terse", async () => {
    const copy = extractCopy({
      navigator: { clipboard: { writeText: async () => {} } },
      document: fakeDoc(false),
      timers: [],
    });
    const btn = fakeBtn("Copy message");
    expect(await copy("x", btn, false)).toBe(true);
    expect(btn.textContent).toBe("Copied");
  });

  test("clipboard rejection falls back to textarea copy", async () => {
    const doc = fakeDoc(true);
    const copy = extractCopy({
      navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
      document: doc,
      timers: [],
    });
    const btn = fakeBtn();
    expect(await copy("fallback text", btn, true)).toBe(true);
    expect(doc.made.length).toBe(1);
    expect(doc.made[0]!.value).toBe("fallback text");
    expect(btn.textContent).toBe("Copied — ready to paste");
  });

  test("no clipboard API (non-secure context) uses the fallback", async () => {
    const copy = extractCopy({ navigator: {}, document: fakeDoc(true), timers: [] });
    const btn = fakeBtn();
    expect(await copy("lan http", btn, true)).toBe(true);
  });

  test("total failure says so in plain words, never throws", async () => {
    const copy = extractCopy({
      navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
      document: fakeDoc(false),
      timers: [],
    });
    const btn = fakeBtn();
    expect(await copy("nope", btn, true)).toBe(false);
    expect(btn.textContent).toBe("Copy did not work — select the text by hand");
    const btn2 = fakeBtn("Copy message");
    expect(await copy("nope", btn2, false)).toBe(false);
    expect(btn2.textContent).toBe("Copy failed");
  });

  test("huge and hostile text passes through unchanged (text, never markup)", async () => {
    const written: string[] = [];
    const copy = extractCopy({
      navigator: { clipboard: { writeText: async (t: string) => { written.push(t); } } },
      document: fakeDoc(false),
      timers: [],
    });
    const huge = `<script>alert(1)</script>\n`.repeat(5000);
    expect(await copy(huge, fakeBtn(), true)).toBe(true);
    expect(written[0]).toBe(huge);
    expect(await copy("", fakeBtn(), true)).toBe(true);
    expect(written[1]).toBe("");
  });
});

describe("copy buttons render + client wiring", () => {
  test("Latest result card carries Copy result; teaching empty state does not", () => {
    expect(starterHtml).toContain('data-copy-result aria-live="polite">Copy result</button>');
    expect(emptyHtml).not.toContain(">Copy result</button>");
    expect(emptyHtml).toContain("Your results will land here.");
  });

  test("result copy reads the rendered card, stripping heading and button lines", () => {
    expect(js).toContain("btn.closest('.result-card')");
    expect(js).toContain("l !== 'Latest result' && l !== 'Copy result'");
  });

  test("per-message copy copies the full message, honest when truncated", () => {
    expect(js).toContain("copyBoardText(m.content, copyBtn, plain)");
    expect(js).toContain("'Copy shown part'");
    expect(js).toContain("'Copy this message'");
    expect(js).toContain("'Copy message'");
    // Never the collapsed 1200-char preview.
    expect(js).not.toContain("copyBoardText(m.content.slice");
  });

  test("copy-shown respects search + role filter and disables at zero", () => {
    expect(js).toContain("transcript-copy-shown");
    expect(js).toContain("'Copy shown messages'");
    expect(js).toContain("copyShown.disabled = shown === 0");
    const start = js.indexOf("copyShown.addEventListener");
    const slice = js.slice(start, start + 900);
    expect(slice).toContain("if (role && m.role !== role) continue;");
    expect(slice).toContain("m.content.toLowerCase().indexOf(q) === -1");
    expect(slice).toContain("(plain ? m.plainRole : m.role)");
  });

  test("feedback is announced politely; no emoji icons; whole client parses", () => {
    expect(js).toContain("copyBtn.setAttribute('aria-live', 'polite')");
    expect(js).toContain("copyShown.setAttribute('aria-live', 'polite')");
    for (const label of ["Copy result", "Copy this message", "Copy shown messages", "Copied — ready to paste"]) {
      expect(label).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    }
    expect(() => new Function(js)).not.toThrow();
  });
});
