// tests/board-conversations-search.test.ts — P9 Board conversations
// search/filter (2026-12-15, captain priority rule: starter/advanced
// craft above the secret-grammar tail). Audit: skills got search/
// filter but past conversations had none — starter showed only the
// newest 6, advanced listed the capped newest 100 unfiltered. Pins:
// server-built haystacks (starter = plain title/meta words only, so
// search is never a path/id/username oracle), newest-6-until-query
// starter rendering, and the served controls/JS contract.

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  buildConversationSearchTexts,
  renderBoard,
  renderConversationSearch,
  renderStarterConversations,
  STARTER_CONVERSATIONS_SHOWN,
  type BoardState,
} from "../src/server/web.ts";

type Session = BoardState["sessions"][number];

function session(i: number, over: Partial<Session> = {}): Session {
  const starterTitle = `conversation number ${i} about topic${i}`;
  const starterMeta = `in bakery · yesterday · ${i + 2} messages`;
  return {
    id: `sess-${i}`,
    cwd: "/home/nicholas/bakery",
    created: 1_765_000_000_000 + i * 1000,
    updated: null,
    messages: i + 2,
    preview: starterTitle,
    starterTitle,
    starterMeta,
    ...buildConversationSearchTexts({
      id: `sess-${i}`,
      cwd: "/home/nicholas/bakery",
      preview: starterTitle,
      model: null,
      created: 1_765_000_000_000 + i * 1000,
      starterTitle,
      starterMeta,
    }),
    model: null,
    harness: null,
    ...over,
  };
}

function controlledState(sessions: Session[]): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.sessions = sessions;
  state.sessionsTotal = sessions.length;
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

describe("conversation search haystacks (server-built)", () => {
  test("starter haystack is plain title/meta only — path, id, username, model never enter", () => {
    const { searchText, plainSearchText } = buildConversationSearchTexts({
      id: "sess-9f8e7d6c",
      cwd: "/home/nicholas/projects/bakery",
      preview: "Fix the bakery menu page",
      model: "gpt-secret-model",
      created: Date.UTC(2026, 11, 15, 10, 30, 0),
      starterTitle: "Fix the bakery menu page",
      starterMeta: "in bakery · yesterday · 4 messages",
    });
    for (const leak of ["nicholas", "home", "projects", "sess", "9f8e7d6c", "gpt", "secret", "model", "2026"]) {
      expect(plainSearchText).not.toContain(leak);
    }
    expect(plainSearchText).toContain("fix the bakery menu page");
    expect(plainSearchText).toContain("in bakery yesterday 4 messages");
    // Advanced keeps the exact fields the sessions table shows.
    expect(searchText).toContain("fix the bakery menu page");
    expect(searchText).toContain("sess 9f8e7d6c");
    expect(searchText).toContain("home nicholas projects bakery");
    expect(searchText).toContain("2026 12 15");
    expect(searchText).toContain("gpt secret model");
  });

  test("secret-looking folder: plain meta words only, folder name absent", () => {
    const { plainSearchText } = buildConversationSearchTexts({
      id: "sess-x",
      cwd: "/home/nicholas/api-token-vault",
      preview: "",
      model: null,
      created: 0,
      starterTitle: "Conversation in a private folder",
      starterMeta: "in a private folder · today · 2 messages",
    });
    expect(plainSearchText).not.toContain("vault");
    expect(plainSearchText).not.toContain("token");
    expect(plainSearchText).toContain("private folder");
  });

  test("hostile fields: control chars stripped, huge preview capped, bad dates safe", () => {
    const ctrl = buildConversationSearchTexts({
      id: "a\u0000b",
      cwd: "/tmp/\u001b[31mred",
      preview: "x\u202ey",
      created: Number.NaN,
      starterTitle: "hello\u0007world",
      starterMeta: "in tmp · today · 1 message",
    });
    expect(ctrl.plainSearchText).toBe("hello world in tmp today 1 message");
    expect(ctrl.searchText).not.toContain("\u0000");
    const huge = buildConversationSearchTexts({
      preview: "word ".repeat(5000),
      starterTitle: "word ".repeat(5000),
      starterMeta: "",
    });
    expect(huge.searchText.length).toBeLessThanOrEqual(600);
    expect(huge.plainSearchText.length).toBeLessThanOrEqual(600);
    for (const created of [0, -5, Number.POSITIVE_INFINITY]) {
      const t = buildConversationSearchTexts({ created, starterTitle: "t", starterMeta: "m" });
      expect(t.searchText).toBe("");
    }
  });
});

describe("conversation search controls (served HTML)", () => {
  test("starter: plain label, capped search input, live count, clear, starts hidden", () => {
    const block = renderConversationSearch(false);
    expect(block).toContain('id="conversations-search-wrap" hidden');
    expect(block).toContain('<label for="conversations-search">Find a past conversation</label>');
    expect(block).toContain('type="search" id="conversations-search" maxlength="200"');
    expect(block).toContain('aria-describedby="conversations-search-count"');
    expect(block).toContain('id="conversations-search-count" aria-live="polite"');
    expect(block).toContain('id="conversations-search-clear"');
    expect(block).toContain("Clear the search and show your newest conversations again");
    for (const jargon of ["cwd", "session", "filter", "registry", "path"]) {
      expect(block.toLowerCase()).not.toContain(jargon);
    }
  });

  test("advanced: filter label naming searchable fields, own ids", () => {
    const block = renderConversationSearch(true);
    expect(block).toContain('id="conversations-search-wrap-adv" hidden');
    expect(block).toContain('<label for="conversations-search-adv">Filter sessions</label>');
    expect(block).toContain("Preview, session id, cwd, date, or model");
    expect(block).toContain('aria-describedby="conversations-search-count-adv"');
    expect(block).toContain('id="conversations-search-count-adv" aria-live="polite"');
  });

  test("board: starter control above the list, advanced above the table, no-match slots", () => {
    const html = renderBoard(controlledState([session(1)]));
    expect(html.indexOf('id="conversations-search-wrap"')).toBeLessThan(
      html.indexOf('id="starter-conversations"'),
    );
    expect(html.indexOf('id="conversations-search-wrap-adv"')).toBeLessThan(
      html.indexOf('id="sessions"'),
    );
    expect(html).toContain('id="conversations-no-match-adv" hidden');
  });
});

describe("starter conversations rendering (newest shown, all searchable)", () => {
  test("all loaded render with plain haystack; only newest 6 visible pre-query", () => {
    const sessions = Array.from({ length: 9 }, (_, i) => session(i));
    const html = renderStarterConversations(controlledState(sessions));
    const items = html.match(/<li data-search="[^"]*"( hidden)?>/g) ?? [];
    expect(items.length).toBe(9);
    expect(items.filter((li) => li.includes(" hidden")).length).toBe(9 - STARTER_CONVERSATIONS_SHOWN);
    expect(items.slice(0, STARTER_CONVERSATIONS_SHOWN).every((li) => !li.includes("hidden"))).toBe(true);
    // Plain haystack only: no username, path, or session id in data-search.
    for (const li of items) {
      expect(li).not.toContain("nicholas");
      expect(li).not.toContain("sess");
      expect(li).not.toContain("/home");
    }
    expect(html).toContain('id="conversations-no-match" hidden');
  });

  test("exactly at the shown count: nothing hidden; empty keeps teaching state", () => {
    const six = renderStarterConversations(
      controlledState(Array.from({ length: STARTER_CONVERSATIONS_SHOWN }, (_, i) => session(i))),
    );
    expect(six.match(/<li data-search="[^"]*" hidden>/g)).toBeNull();
    const empty = renderStarterConversations(controlledState([]));
    expect(empty).toContain("No conversations yet — that is normal.");
    expect(empty).not.toContain("data-search");
  });

  test("advanced rows carry the raw haystack", () => {
    const html = renderBoard(controlledState([session(3)]), { mode: "advanced" });
    expect(html).toContain('data-search="conversation number 3 about topic3 sess 3 home nicholas bakery');
  });
});

describe("conversation search client contract", () => {
  const html = renderBoard(controlledState([]));

  test("shared query, threshold, plain-vs-raw dataset, honest states", () => {
    expect(html).toContain("const CONVERSATION_SEARCH_MIN = 7;");
    expect(html).toContain("const STARTER_CONVERSATIONS_SHOWN = 6;");
    expect(html).toContain("wrap.hidden = total < CONVERSATION_SEARCH_MIN;");
    // Starter rows match plain text only; advanced rows the raw text.
    expect(html).toContain("li.dataset.search = sess.plainSearchText || '';");
    expect(html).toContain("tr.dataset.search = s.searchText || '';");
    // No query: starter shows newest 6; a query searches all loaded.
    expect(html).toContain(": i >= STARTER_CONVERSATIONS_SHOWN;");
    // Multi-term AND; query capped both ends (input + terms).
    expect(html).toContain("conversationSearchQuery = input.value.slice(0, 200);");
    expect(html).toContain("terms.every((t) => hay.includes(t))");
    // Both inputs synced to the one query (mode toggle keeps filter).
    expect(html).toContain("if (input && input.value !== conversationSearchQuery) input.value = conversationSearchQuery;");
    // Escape clears; clear button returns focus to its input.
    expect(html).toContain("if (e.key === 'Escape' && conversationSearchQuery)");
    // No-match echo is textContent with a capped echo, never innerHTML.
    expect(html).toContain("const echo = conversationSearchQuery.trim().slice(0, 40);");
    expect(html).toContain("noMatch.textContent = '';");
    expect(html).not.toContain("noMatch.innerHTML");
    // Honest counts both modes + cap labelling (older not searched).
    expect(html).toContain("'Showing ' + shown + ' of ' + total");
    expect(html).toContain("'Showing ' + shownRows + ' of ' + total + ' loaded sessions.'");
    expect(html).toContain("older sessions are not searched");
    expect(html).toContain("search only looks through the newest ' + total + ' shown here");
    expect(html).toContain("'Showing the newest ' + Math.min(STARTER_CONVERSATIONS_SHOWN, total)");
    // Filter re-applies on every SSE render with fresh totals.
    expect(html).toContain("conversationTotals = { loaded: s.sessions.length, total: s.sessionsTotal || s.sessions.length };");
    expect(html.split("applyConversationFilter();").length - 1).toBeGreaterThanOrEqual(4);
    // Filtering hides the focused Read button -> focus lands on search.
    expect(html).toContain("active.closest('li[data-search], tr[data-search]')");
  });

  test("search CSS: narrow-friendly flex, visible focus, hidden wins", () => {
    expect(html).toContain(".skill-search,.conversation-search{display:flex;flex-wrap:wrap;");
    expect(html).toContain(".skill-search[hidden],.conversation-search[hidden]{display:none}");
    expect(html).toContain(".conversation-list li[hidden]{display:none}");
    expect(html).toContain('.conversation-search input[type="search"]:focus{border-color:var(--brass);outline:2px solid var(--brass2);');
  });
});
