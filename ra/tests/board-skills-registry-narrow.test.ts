// tests/board-skills-registry-narrow.test.ts — P9 Board advanced
// skills registry narrow viewport (ROADMAP 627, 2026-12-16).
// The 10-column registry used to sideways-scroll inside its section
// at phone width, with Read/Edit/Use/Remove far off-screen right.
// At <=900px each row is now a stacked card: same DOM, same exact
// fields and buttons, keyboard order = visual order, column names
// carried on data-label. Pins cover the served CSS + client JS —
// the exact code the browser runs — including hostile shapes
// (huge name/path/provenance wraps un-clipped, tampered + usage
// lines intact, filtered rows stay hidden, empty registry).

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
  state.checkpoints = [];
  return state;
}

const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });
const starterHtml = renderBoard(controlledState());

function narrowBlock(html: string): string {
  const start = html.indexOf("/* ---- skills registry stacked rows");
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("\n}\n", html.indexOf("@media(max-width:900px){", start));
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe("skills registry narrow stacked rows (CSS)", () => {
  const css = narrowBlock(advancedHtml);

  test("stacked block is scoped to <=900px and the registry only", () => {
    expect(css).toContain("@media(max-width:900px){");
    const body = css.slice(css.indexOf("@media(max-width:900px){"));
    for (const line of body.split("\n")) {
      const rule = line.trim();
      if (!rule || rule.startsWith("@media") || rule === "}") continue;
      expect(rule.startsWith("#skills-registry")).toBe(true);
    }
  });

  test("no sideways scroll: table min-width dropped, scroll region visible, chevron off", () => {
    expect(css).toContain("#skills-registry table{display:block;min-width:0;width:100%}");
    expect(css).toContain("#skills-registry .table-scroll-inner{overflow-x:visible}");
    expect(css).toContain('#skills-registry .table-scroll[data-more-right="true"]::after{display:none}');
    // the generic narrow table floor must not re-impose scrolling here
    expect(css).not.toContain("min-width:40rem");
    expect(css).not.toContain("overflow-x:auto");
  });

  test("header row visually hidden, not display:none (names stay in the a11y tree)", () => {
    expect(css).toContain(
      "#skills-registry thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
    );
    expect(css).not.toContain("#skills-registry thead{display:none}");
  });

  test("each row is a card; filtered-out rows stay hidden", () => {
    expect(css).toContain("#skills-registry tbody tr{display:block;");
    expect(css).toContain("border-top:2px solid var(--brass)");
    // display:block would override the UA [hidden] rule — the
    // search filter sets row.hidden, so this pin is load-bearing.
    expect(css).toContain("#skills-registry tbody tr[hidden]{display:none}");
  });

  test("hostile huge name/path/provenance wraps un-clipped", () => {
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip");
    expect(css).toContain("min-width:0;max-width:none;position:static;box-shadow:none");
    expect(css).toContain("#skills-registry td:first-child{");
    expect(css).toContain("white-space:normal;overflow-wrap:anywhere}");
    // no ellipsis clipping anywhere in the stacked layout
    expect(css).not.toContain("text-overflow:ellipsis");
    expect(css).not.toContain("#skills-registry td{white-space:nowrap");
    expect(css).not.toContain("td:first-child{white-space:nowrap");
  });

  test("every field keeps its column name via data-label; skill name leads", () => {
    expect(css).toContain("#skills-registry td::before{content:attr(data-label);");
    expect(css).toContain("#skills-registry td:first-child::before{display:none}");
  });

  test("actions wrap under their own skill with real touch targets", () => {
    expect(css).toContain("#skills-registry td.skill-action-cell{display:inline-block;");
    expect(css).toContain("#skills-registry td.skill-action-cell::before{display:none}");
    expect(css).toContain("#skills-registry td.skill-action-cell .btn{min-height:2.75rem}");
    // built-in skills keep their honest non-button state
    expect(css).toContain("#skills-registry td.skill-action-cell .skill-meta{");
  });

  test("ink/stone/brass identity, no emoji, reduced-motion + focus rules untouched", () => {
    expect(css).toContain("background:var(--panel2)");
    expect(css).toContain("border:1px solid var(--line)");
    expect(css).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    expect(advancedHtml).toContain("@media (prefers-reduced-motion: reduce)");
    expect(advancedHtml).toContain(":focus-visible{outline:2px solid var(--brass2)");
    // no transition/animation introduced by the stacked layout
    expect(css).not.toContain("transition");
    expect(css).not.toContain("animation");
  });

  test("starter mode carries the same stylesheet (mode switch needs no reload)", () => {
    expect(narrowBlock(starterHtml)).toBe(css);
  });
});

describe("skills registry narrow stacked rows (client builder)", () => {
  test("cells get data-labels in exact column order; last four are action cells", () => {
    expect(advancedHtml).toContain(
      "const cellLabels = ['Skill', 'What it does', 'Source', 'Uses', 'Provenance', 'Path', 'Read', 'Edit', 'Use', 'Remove'];",
    );
    expect(advancedHtml).toContain("td.dataset.label = cellLabels[i] || '';");
    expect(advancedHtml).toContain("if (i >= 6) td.classList.add('skill-action-cell');");
    // header row and label list agree, column for column
    expect(advancedHtml).toContain(
      "for (const h of ['Skill', 'What it does', 'Source', 'Uses', 'Provenance', 'Path', 'Read', 'Edit', 'Use', 'Remove'])",
    );
  });

  test("same exact fields: usage, provenance, tampered and path lines intact", () => {
    expect(advancedHtml).toContain("u.total + ' (last ' + String(u.lastAt || '').slice(0, 10)");
    expect(advancedHtml).toContain("'imported (untrusted) from ' + s.imported.source");
    expect(advancedHtml).toContain("for (const t of ((s.imported && s.imported.tampered) || []))");
    expect(advancedHtml).toContain("prov.appendChild(el('span', 'skill-warn', t));");
    expect(advancedHtml).toContain("tr.appendChild(el('td', 'mono', s.path || '—'));");
    expect(advancedHtml).toContain("Uses are real counts from ~/.ra/skill-usage.jsonl");
  });

  test("same buttons, same aria-labels, DOM order = keyboard order", () => {
    const read = advancedHtml.indexOf("'Read the ' + s.name + ' skill — exact SKILL.md body");
    const edit = advancedHtml.indexOf("'Edit the ' + s.name + ' skill — exact fields");
    const use = advancedHtml.indexOf("'Use the ' + s.name + ' skill — arms it in the Starter composer");
    const remove = advancedHtml.indexOf("'Remove the ' + s.source + ' skill ' + s.name");
    expect(read).toBeGreaterThan(-1);
    expect(edit).toBeGreaterThan(read);
    expect(use).toBeGreaterThan(edit);
    expect(remove).toBeGreaterThan(use);
    // labels are attached after all cells exist — no reordering
    const labels = advancedHtml.indexOf("const cellLabels =");
    expect(labels).toBeGreaterThan(remove);
  });

  test("empty + failed registry states unchanged", () => {
    expect(advancedHtml).toContain("'No skills found (bundled, user, or project).'");
    expect(advancedHtml).toContain("'Skills unavailable (request failed).'");
    expect(advancedHtml).toContain('id="skills-registry"');
  });

  test("search filter still hides rows by hidden attribute (CSS pin above covers display)", () => {
    expect(advancedHtml).toContain("document.querySelectorAll('#skills-registry tbody tr[data-search]')");
    expect(advancedHtml).toContain("item.hidden = !match;");
  });
});
