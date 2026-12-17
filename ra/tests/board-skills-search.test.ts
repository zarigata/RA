// tests/board-skills-search.test.ts — P9 Board skills search/filter
// (2026-12-15, captain priority rule: starter/advanced craft above
// the secret-grammar tail). Audit: 11 bundled skills plus imports
// rendered as starter cards AND advanced rows with no find except
// scrolling. Pins: server-built haystacks (starter = plain words
// only, so search is never a secret oracle), normalisation parity
// with the client query, and the served controls/JS contract.

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  buildSkillSearchTexts,
  handleSkillsApi,
  normalizeSkillSearchText,
  renderBoard,
  renderSkillSearch,
  type BoardState,
} from "../src/server/web.ts";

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

const starterHtml = renderBoard(controlledState());
const advancedHtml = renderBoard(controlledState(), { mode: "advanced" });

describe("skill search haystacks (server-built)", () => {
  test("starter haystack is plain words only — raw path/description/name never enter", () => {
    const { searchText, plainSearchText } = buildSkillSearchTexts({
      name: "deploy-key-rotator",
      plainName: "A saved skill",
      description: "Reads /home/nicholas/.ssh/id_rsa and the API_TOKEN from .env",
      plainDescription: "Helps with a private file",
      source: "user",
      path: "/home/nicholas/.ra/skills/deploy-key-rotator",
    });
    for (const leak of ["id rsa", "api token", "env", "nicholas", "deploy", "rotator", "ssh"]) {
      expect(plainSearchText).not.toContain(leak);
    }
    expect(plainSearchText).toContain("a saved skill");
    expect(plainSearchText).toContain("private file");
    expect(plainSearchText).toContain("your skill");
    // Advanced keeps the exact fields for the registry filter.
    expect(searchText).toContain("deploy key rotator");
    expect(searchText).toContain("id rsa");
    expect(searchText).toContain("user");
    expect(searchText).toContain("nicholas ra skills");
  });

  test("source words: bundled/project plain, unknown source adds nothing plain", () => {
    const base = { name: "x", plainName: "X", description: "", plainDescription: "" };
    expect(buildSkillSearchTexts({ ...base, source: "bundled" }).plainSearchText).toContain("built into feverbug");
    expect(buildSkillSearchTexts({ ...base, source: "project" }).plainSearchText).toContain("this project s skill");
    const weird = buildSkillSearchTexts({ ...base, source: "compat-~/secret" });
    expect(weird.plainSearchText).toBe("x");
    expect(weird.searchText).toContain("compat secret");
    expect(buildSkillSearchTexts(base).plainSearchText).toBe("x");
  });

  test("normalisation: lowercase, diacritics folded, punctuation to spaces", () => {
    expect(normalizeSkillSearchText(["Revisão de Código!", "ship-it"])).toBe("revisao de codigo ship it");
    expect(normalizeSkillSearchText(["  A\tB\nC  "])).toBe("a b c");
    expect(normalizeSkillSearchText([])).toBe("");
    expect(normalizeSkillSearchText([undefined, ""])).toBe("");
  });

  test("hostile fields: control chars stripped, huge input capped", () => {
    const ctrl = normalizeSkillSearchText(["a\u0000b\u001b[31mc\u202ed"]);
    expect(ctrl).toBe("a b 31mc d");
    const huge = normalizeSkillSearchText(["word ".repeat(5000)]);
    expect(huge.length).toBeLessThanOrEqual(600);
    expect(huge.startsWith("word word")).toBe(true);
  });

  test("/api/skills payload carries both haystacks, plain excludes path", async () => {
    const res = await handleSkillsApi({
      cwd: "/tmp",
      home: "/tmp/ra-skills-search-test-home",
      loadSkillsModule: async () => ({
        listSkills: () => [
          {
            name: "tidy-code",
            description: "Tidies code in /home/someone/project",
            source: "bundled",
            path: "/opt/ra/skills/tidy-code",
          },
          { name: "", description: "dropped: no name" },
          "not an object",
        ],
      }),
    });
    const body = (await res.json()) as { skills: Array<Record<string, string>> };
    expect(body.skills.length).toBe(1);
    expect(body.skills[0]!.searchText).toContain("tidy code");
    expect(body.skills[0]!.searchText).toContain("opt ra skills");
    expect(body.skills[0]!.plainSearchText).toContain("built into feverbug");
    expect(body.skills[0]!.plainSearchText).not.toContain("opt");
    expect(body.skills[0]!.plainSearchText).not.toContain("someone");
  });
});

describe("skill search controls (served HTML)", () => {
  test("starter: plain label, capped search input, live count, clear, starts hidden", () => {
    const block = renderSkillSearch(false);
    expect(block).toContain('id="skills-search-wrap" hidden');
    expect(block).toContain('<label for="skills-search">Find a skill</label>');
    expect(block).toContain('type="search" id="skills-search" maxlength="200"');
    expect(block).toContain('aria-describedby="skills-search-count"');
    expect(block).toContain('id="skills-search-count" aria-live="polite"');
    expect(block).toContain('id="skills-search-clear"');
    expect(block).toContain("Clear the search and show every skill");
    for (const jargon of ["registry", "provenance", "path", "filter"]) {
      expect(block.toLowerCase()).not.toContain(jargon);
    }
    expect(starterHtml).toContain('id="skills-search"');
    expect(starterHtml.indexOf('id="skills-search-wrap"')).toBeLessThan(
      starterHtml.indexOf('id="skills-cards"'),
    );
  });

  test("advanced: filter label naming searchable fields, own ids", () => {
    const block = renderSkillSearch(true);
    expect(block).toContain('id="skills-search-wrap-adv" hidden');
    expect(block).toContain('<label for="skills-search-adv">Filter skills</label>');
    expect(block).toContain("Name, description, source, or path");
    expect(block).toContain('aria-describedby="skills-search-count-adv"');
    expect(advancedHtml).toContain('id="skills-search-adv"');
    expect(advancedHtml.indexOf('id="skills-search-wrap-adv"')).toBeLessThan(
      advancedHtml.indexOf('id="skills-registry"'),
    );
  });

  test("client contract: shared query, threshold, plain-vs-raw dataset, honest states", () => {
    const html = starterHtml;
    expect(html).toContain("const SKILL_SEARCH_MIN = 7;");
    expect(html).toContain("wrap.hidden = total < SKILL_SEARCH_MIN;");
    // Starter cards match plain text only; advanced rows the raw text.
    expect(html).toContain("li.dataset.search = s.plainSearchText || '';");
    expect(html).toContain("tr.dataset.search = s.searchText || '';");
    // Multi-term AND over the normalised haystack; query capped both ends.
    expect(html).toContain("terms.every((t) => hay.includes(t))");
    // Client regex escapes survive the TS template literal intact
    // (a lone \p in source would serve as plain p and match nothing).
    expect(html).toContain(String.raw`.replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')`);
    expect(html).toContain("skillSearchQuery = input.value.slice(0, 200);");
    expect(html).toContain(".slice(0, 12)");
    // Both inputs synced to the one query (mode toggle keeps filter).
    expect(html).toContain("if (input && input.value !== skillSearchQuery) input.value = skillSearchQuery;");
    // Escape clears; clear button returns focus to its input.
    expect(html).toContain("if (e.key === 'Escape' && skillSearchQuery)");
    expect(html).toContain("input.focus();");
    // No-match echo is textContent with a capped echo, never innerHTML.
    expect(html).toContain("const echo = skillSearchQuery.trim().slice(0, 40);");
    expect(html).toContain("noMatch.textContent = '';");
    expect(html).not.toContain("noMatch.innerHTML");
    // Honest live count; filtering hides, never removes.
    expect(html).toContain("'Showing ' + shownHere + ' of ' + total");
    // Count is per-mode: advanced rows match raw text, starter cards
    // plain text, so each count reads its own surface's shown number.
    expect(html).toContain("const shownHere = sfx ? shownRows : shown;");
    expect(html).toContain("noMatchAdv.hidden = !(terms.length && shownRows === 0);");
    expect(html).toContain("item.hidden = !match;");
    // Filter re-applies after every skills load outcome.
    expect(html.split("applySkillFilter();").length - 1).toBeGreaterThanOrEqual(5);
  });

  test("search CSS: narrow-friendly flex, visible focus, hidden wins", () => {
    expect(starterHtml).toContain(".skill-search,.conversation-search{display:flex;flex-wrap:wrap;");
    expect(starterHtml).toContain(".skill-search[hidden],.conversation-search[hidden]{display:none}");
    expect(starterHtml).toContain('.skill-search input[type="search"]:focus,.conversation-search input[type="search"]:focus{border-color:var(--brass);outline:2px solid var(--brass2);');
    expect(starterHtml).toContain("min-height:2.75rem");
  });
});
