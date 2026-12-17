// tests/board-transcript.test.ts — P9 queue: Board session transcript
// viewer. Pure shaping (redaction, caps labelled, newest kept),
// /api/session-transcript behaviour, starter "past conversations" +
// advanced Read buttons render, hostile content stays text.

import { describe, expect, test } from "bun:test";
import {
  buildTranscript,
  plainRole,
  sessionPreview,
  SESSION_PREVIEW_CHARS,
  TRANSCRIPT_CHAR_CAP,
  TRANSCRIPT_MESSAGE_CAP,
  TRANSCRIPT_TOTAL_CHAR_CAP,
} from "../src/server/transcript.ts";
import type { Session } from "../src/server/session.ts";
import {
  AgentTreeStore,
  buildBoardState,
  handleBoardApi,
  handleTranscriptApi,
  renderBoard,
  renderStarterConversations,
  renderStarterRecent,
  type BoardState,
} from "../src/server/web.ts";
import {
  plainProjectLabel,
  plainApprovalText,
  plainPathLabel,
  plainFileList,
  plainFileName,
  plainTaskTitle,
  plainProjectName,
  plainWhen,
  plainMessageWhen,
  plainMessageLength,
  countWords,
  starterConversationMeta,
  starterConversationTitle,
  PLAIN_PROJECT_NAME_CAP,
} from "../src/server/plain-words.ts";

function session(messages: Session["messages"], extra: Partial<Session> = {}): Session {
  return {
    id: "sess-test-1",
    cwd: "/tmp/bakery",
    messages,
    simpleMode: false,
    created: 1_700_000_000_000,
    updated: 1_700_000_100_000,
    ...extra,
  };
}

const msg = (role: Session["messages"][number]["role"], content: string, ts = 1_700_000_000_000) => ({ role, content, ts });

describe("plainRole", () => {
  test("starter words for every role", () => {
    expect(plainRole("user")).toBe("You");
    expect(plainRole("assistant")).toBe("FeverBug");
    expect(plainRole("system")).toBe("Setup note");
  });
});

describe("buildTranscript", () => {
  test("counts, chars and timestamps come from the whole session", () => {
    const t = buildTranscript(session([
      msg("system", "setup", 1000),
      msg("user", "build a bakery site", 2000),
      msg("assistant", "done — index.html", 3000),
      msg("user", "add opening hours", 4000),
    ]));
    expect(t.messageCount).toBe(4);
    expect(t.omittedMessages).toBe(0);
    expect(t.counts).toEqual({ user: 2, assistant: 1, system: 1 });
    expect(t.totalChars).toBe(5 + 19 + 17 + 17);
    expect(t.firstTs).toBe(1000);
    expect(t.lastTs).toBe(4000);
    expect(t.messages.map((m) => m.plainRole)).toEqual(["Setup note", "You", "FeverBug", "You"]);
    expect(t.messages.map((m) => m.index)).toEqual([0, 1, 2, 3]);
    expect(t.updated).toBe(1_700_000_100_000);
    expect(t.model).toBeNull();
  });

  test("empty session is honest zeros, not a crash", () => {
    const t = buildTranscript(session([]));
    expect(t.messageCount).toBe(0);
    expect(t.messages).toEqual([]);
    expect(t.counts).toEqual({ user: 0, assistant: 0, system: 0 });
    expect(t.firstTs).toBeNull();
    expect(t.lastTs).toBeNull();
    expect(t.redactions).toBe(0);
  });

  test("secrets are redacted and counted, never shipped raw", () => {
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const t = buildTranscript(session([msg("user", `my key is ${secret} please use it`)]));
    expect(t.messages[0]!.content).not.toContain(secret);
    expect(t.messages[0]!.content).toContain("__VIBEGUARD_");
    expect(t.messages[0]!.redactions).toBe(1);
    expect(t.redactions).toBe(1);
    // chars still reports the ORIGINAL length (real number).
    expect(t.messages[0]!.chars).toBe(`my key is ${secret} please use it`.length);
  });

  test("per-message cap truncates and labels it", () => {
    const big = "x".repeat(TRANSCRIPT_CHAR_CAP + 500);
    const t = buildTranscript(session([msg("assistant", big)]));
    expect(t.messages[0]!.content.length).toBe(TRANSCRIPT_CHAR_CAP);
    expect(t.messages[0]!.truncated).toBe(true);
    expect(t.messages[0]!.chars).toBe(TRANSCRIPT_CHAR_CAP + 500);
  });

  test("message cap keeps the newest, counts the omitted, indexes stay original", () => {
    const many = Array.from({ length: TRANSCRIPT_MESSAGE_CAP + 25 }, (_, i) => msg("user", `m${i}`, i));
    const t = buildTranscript(session(many));
    expect(t.messages.length).toBe(TRANSCRIPT_MESSAGE_CAP);
    expect(t.omittedMessages).toBe(25);
    expect(t.messages[0]!.index).toBe(25);
    expect(t.messages[0]!.content).toBe("m25");
    expect(t.messages[t.messages.length - 1]!.content).toBe(`m${TRANSCRIPT_MESSAGE_CAP + 24}`);
    // Counts still describe the whole session.
    expect(t.counts.user).toBe(TRANSCRIPT_MESSAGE_CAP + 25);
  });

  test("total char budget drops oldest first and labels the drop", () => {
    const chunk = "y".repeat(TRANSCRIPT_CHAR_CAP);
    const n = Math.ceil(TRANSCRIPT_TOTAL_CHAR_CAP / TRANSCRIPT_CHAR_CAP) + 3;
    const t = buildTranscript(session(Array.from({ length: n }, () => msg("assistant", chunk))));
    const shown = t.messages.reduce((sum, m) => sum + m.content.length, 0);
    expect(shown).toBeLessThanOrEqual(TRANSCRIPT_TOTAL_CHAR_CAP);
    expect(t.omittedMessages).toBeGreaterThan(0);
    expect(t.messages[t.messages.length - 1]!.index).toBe(n - 1);
  });

  test("one huge message is still shown (capped), never an empty payload", () => {
    const t = buildTranscript(session([msg("user", "z".repeat(TRANSCRIPT_TOTAL_CHAR_CAP * 2))]));
    expect(t.messages.length).toBe(1);
    expect(t.messages[0]!.truncated).toBe(true);
    expect(t.omittedMessages).toBe(0);
  });
});

describe("sessionPreview", () => {
  test("first user words win, whitespace collapsed", () => {
    const s = session([msg("system", "setup noise"), msg("user", "  build   me\na bakery site  "), msg("assistant", "ok")]);
    expect(sessionPreview(s)).toBe("build me a bakery site");
  });

  test("falls back to first message; empty session previews empty", () => {
    expect(sessionPreview(session([msg("assistant", "hello there")]))).toBe("hello there");
    expect(sessionPreview(session([]))).toBe("");
  });

  test("long previews cap with an ellipsis; secrets never preview", () => {
    const long = sessionPreview(session([msg("user", "a".repeat(400))]));
    expect(long.length).toBeLessThanOrEqual(SESSION_PREVIEW_CHARS);
    expect(long.endsWith("…")).toBe(true);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789abcd";
    expect(sessionPreview(session([msg("user", `token ${secret}`)]))).not.toContain(secret);
  });
});

describe("GET /api/session-transcript", () => {
  const known = session([msg("user", "hi"), msg("assistant", "hello")]);
  const deps = { findSessionById: (id: string) => (id === known.id ? known : null) };
  const url = (qs: string) => new URL(`http://127.0.0.1/api/session-transcript${qs}`);

  test("missing id is a named 400", async () => {
    const r = handleTranscriptApi(url(""), deps);
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.error).toBe("transcript_id_required");
    expect(body.message).toContain("id is required");
    expect(body.plainMessage).toContain("past conversations");
  });

  test("overlong id is a named 400 before any lookup", async () => {
    let looked = false;
    const r = handleTranscriptApi(url(`?id=${"x".repeat(600)}`), {
      findSessionById: () => { looked = true; return null; },
    });
    expect(r.status).toBe(400);
    expect(looked).toBe(false);
  });

  test("unknown and hostile ids 404 by name, never crash", async () => {
    for (const id of ["nope", "../../etc/passwd", "<script>alert(1)</script>", "a/b/c"]) {
      const r = handleTranscriptApi(url(`?id=${encodeURIComponent(id)}`), deps);
      expect(r.status).toBe(404);
      const body = await r.json();
      expect(body.error).toBe("transcript_unknown_session");
      expect(body.message).toBe(`unknown session: ${id}`);
      expect(body.plainMessage).not.toContain(id);
    }
  });

  test("known id returns the shaped transcript", async () => {
    const r = handleTranscriptApi(url(`?id=${known.id}`), deps);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.ok).toBe(true);
    expect(body.transcript.id).toBe(known.id);
    expect(body.transcript.messages.map((m: { plainRole: string }) => m.plainRole)).toEqual(["You", "FeverBug"]);
  });

  test("primary session id that is a project path still resolves", async () => {
    const primary = session([msg("user", "hi")], { id: "/tmp/bakery" });
    const r = handleTranscriptApi(url(`?id=${encodeURIComponent("/tmp/bakery")}`), {
      findSessionById: (id) => (id === primary.id ? primary : null),
    });
    expect(r.status).toBe(200);
  });

  test("routed through handleBoardApi; other paths still fall through", async () => {
    const hit = await handleBoardApi(new Request(url(`?id=${known.id}`)), url(`?id=${known.id}`), deps);
    expect(hit?.status).toBe(200);
    const miss = await handleBoardApi(new Request("http://127.0.0.1/api/nope"), new URL("http://127.0.0.1/api/nope"), deps);
    expect(miss).toBeNull();
  });
});

function controlledState(populated: boolean): BoardState {
  const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
  state.intelligence = null;
  state.hybridBench = null;
  state.tree = [];
  state.moa = [];
  state.swarm = [];
  state.providers = { configured: [], rows: [] };
  state.workflowRuns = [];
  state.compare = null;
  state.compareError = null;
  state.tasks = [];
  state.sessions = populated
    ? [{
        id: "sess-bakery",
        cwd: "/tmp/bakery",
        created: 1_700_000_000_000,
        updated: 1_700_000_100_000,
        messages: 4,
        preview: "build a one-page website for my bakery",
        starterTitle: "build a one-page website for my bakery",
        starterMeta: "in bakery · 14 Nov 2023 · 4 messages",
        model: null,
        harness: null,
      }]
    : [];
  return state;
}

describe("Board render: transcript entry points", () => {
  test("starter lists past conversations in plain words with Read buttons", () => {
    const html = renderBoard(controlledState(true), { mode: "starter" });
    const start = html.indexOf('id="conversations-heading"');
    expect(start).toBeGreaterThan(-1);
    const slice = html.slice(start, html.indexOf('id="band"'));
    expect(slice).toContain("Your past conversations");
    expect(slice).toContain("build a one-page website for my bakery");
    expect(slice).toContain("4 messages");
    expect(slice).toContain('data-session-id="sess-bakery"');
    expect(slice).toContain("Read it");
    // Starter copy stays jargon-free in this section (class names
    // are plumbing, not copy — strip them before checking).
    const visible = slice.replace(/class="[^"]*"/g, "").toLowerCase();
    for (const jargon of ["transcript", "harness", "session id"]) {
      expect(visible).not.toContain(jargon);
    }
  });

  test("starter teaches when there are no conversations yet", () => {
    const html = renderBoard(controlledState(false), { mode: "starter" });
    expect(html).toContain("No conversations yet — that is normal.");
  });

  test("advanced sessions table gains a Read button per row", () => {
    const html = renderBoard(controlledState(true), { mode: "advanced" });
    expect(html).toContain("<th>Transcript</th>");
    expect(html).toContain('aria-label="Read transcript of session sess-bakery"');
  });

  test("shared panel shell, palette command and honest footer", () => {
    const html = renderBoard(controlledState(true));
    expect(html).toContain('id="transcript-panel" hidden role="region" aria-label="Conversation transcript"');
    expect(html).toContain('data-action="read-conversation"');
    expect(html).toContain("Read a past conversation");
    expect(html).toContain("/api/session-transcript?id=");
    expect(html).not.toContain("transcripts stay behind");
  });

  test("hostile preview and id are escaped in server render", () => {
    const state = controlledState(true);
    state.sessions[0]!.preview = '<script>alert("x")</script>';
    state.sessions[0]!.starterTitle = '<script>alert("x")</script>';
    state.sessions[0]!.id = '"><img src=x onerror=alert(1)>';
    const html = renderBoard(state);
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).not.toContain('"><img src=x');
    expect(html).toContain("&lt;script&gt;");
  });

  test("client viewer fetches the endpoint and never uses innerHTML", () => {
    const html = renderBoard(controlledState(true));
    const start = html.indexOf("// ---- Transcript viewer");
    expect(start).toBeGreaterThan(-1);
    const slice = html.slice(start, html.indexOf("render(state);", start));
    expect(slice).toContain("/api/session-transcript?id=");
    expect(slice).not.toContain("innerHTML");
    expect(slice).toContain("textContent");
    // Search + role filter + collapse + Esc-close are wired.
    expect(slice).toContain("transcript-search");
    expect(slice).toContain("transcript-role");
    expect(slice).toContain("Show the whole message");
    expect(slice).toContain("Escape");
  });
});

// P9 queue: starter transcript meta plain-words. Starter never
// shows the raw project path or an ISO date; advanced keeps both.
describe("plain words: project name", () => {
  const home = "/home/nick";

  test("folder name verbatim, trailing slash and windows separators", () => {
    expect(plainProjectName("/home/nick/projects/bakery", home)).toBe("bakery");
    expect(plainProjectName("/home/nick/projects/bakery/", home)).toBe("bakery");
    expect(plainProjectName("/home/nick/projects/bakery///", home)).toBe("bakery");
    expect(plainProjectName("C:\\Users\\nick\\bakery", home)).toBe("bakery");
    expect(plainProjectName("~/bakery", home)).toBe("bakery");
    expect(plainProjectLabel("/srv/bakery", home)).toBe("in bakery");
  });

  test("home folder never leaks the username segment", () => {
    expect(plainProjectName("/home/nick", home)).toBe("your home folder");
    expect(plainProjectName("/home/nick/", home)).toBe("your home folder");
    expect(plainProjectName("/Users/nick", home)).toBe("your home folder");
    expect(plainProjectName("C:\\Users\\nick", home)).toBe("your home folder");
    expect(plainProjectName("~", home)).toBe("your home folder");
    expect(plainProjectLabel("/home/nick", home)).toBe("in your home folder");
  });

  test("missing, root and relative-dot paths say no project folder", () => {
    for (const bad of ["", "   ", "/", "///", ".", "..", "C:\\", "C:", undefined, null, 42, {}]) {
      expect(plainProjectName(bad, home)).toBe("no project folder");
    }
    expect(plainProjectLabel("", home)).toBe("no project folder");
  });

  test("secret-looking folder names are a private folder, never echoed", () => {
    for (const cwd of [
      "/home/nick/api_key_prod",
      "/home/nick/.env",
      "/home/nick/my-secret-stuff",
      "/home/nick/sk-live-abcdef",
      "/home/nick/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
    ]) {
      expect(plainProjectName(cwd, home)).toBe("a private folder");
    }
  });

  test("huge and unicode names cap cleanly; control chars stripped", () => {
    const huge = plainProjectName(`/x/${"a".repeat(500)}`, home);
    expect(huge.length).toBeLessThanOrEqual(PLAIN_PROJECT_NAME_CAP);
    expect(huge.endsWith("…")).toBe(true);
    expect(plainProjectName("/x/padaria-ação", home)).toBe("padaria-ação");
    expect(plainProjectName("/x/ba\u0007kery", home)).toBe("bakery");
  });
});

describe("plain words: date words", () => {
  const now = new Date(2026, 11, 13, 12, 0, 0).getTime();
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();

  test("today / yesterday / days / weeks against an explicit now", () => {
    expect(plainWhen(at(2026, 11, 13, 0), now)).toBe("today");
    expect(plainWhen(at(2026, 11, 13, 23), now)).toBe("today");
    expect(plainWhen(at(2026, 11, 12, 23), now)).toBe("yesterday");
    expect(plainWhen(at(2026, 11, 10), now)).toBe("3 days ago");
    expect(plainWhen(at(2026, 11, 6), now)).toBe("a week ago");
    expect(plainWhen(at(2026, 11, 3), now)).toBe("a week ago");
    expect(plainWhen(at(2026, 10, 29), now)).toBe("2 weeks ago");
  });

  test("older than a month is a plain date, never an ISO stamp", () => {
    expect(plainWhen(at(2026, 10, 3), now)).toBe("3 Nov 2026");
    expect(plainWhen(at(2023, 10, 14), now)).toBe("14 Nov 2023");
  });

  test("missing/invalid says so; clock skew reads today, far future dates", () => {
    for (const bad of [undefined, null, 0, -5, NaN, "2026-12-13"]) {
      expect(plainWhen(bad, now)).toBe("no date saved");
    }
    expect(plainWhen(at(2026, 11, 14, 1), now)).toBe("today");
    expect(plainWhen(at(2027, 0, 5), now)).toBe("5 Jan 2027");
  });
});

describe("plain words: starter meta + title", () => {
  const now = new Date(2026, 11, 13, 12).getTime();
  const yesterday = new Date(2026, 11, 12, 18).getTime();

  test("meta is project + date words + count, no path, no ISO date", () => {
    const meta = starterConversationMeta(
      { cwd: "/home/nick/projects/bakery", created: yesterday, updated: yesterday, messages: 4 },
      now,
      "/home/nick",
    );
    expect(meta).toBe("in bakery · yesterday · 4 messages");
    expect(meta).not.toContain("/home");
    expect(meta).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("singular message, missing date, missing project stay plain", () => {
    expect(
      starterConversationMeta({ cwd: "", created: 0, updated: null, messages: 1 }, now, "/home/nick"),
    ).toBe("no project folder · no date saved · 1 message");
  });

  test("title falls back to plain project words, never the raw path", () => {
    expect(starterConversationTitle({ cwd: "/home/nick/bakery", preview: "" }, "/home/nick"))
      .toBe("Conversation in bakery");
    expect(starterConversationTitle({ cwd: "", preview: "" }, "/home/nick"))
      .toBe("A past conversation");
    expect(starterConversationTitle({ cwd: "/x/y", preview: "make it pop" }, "/home/nick"))
      .toBe("make it pop");
  });
});

describe("plain words: starter render path-absence, advanced raw", () => {
  const now = new Date(2026, 11, 13, 12).getTime();

  function stateWith(cwd: string, preview: string): BoardState {
    const state = controlledState(true);
    const s = state.sessions[0]!;
    s.cwd = cwd;
    s.preview = preview;
    // No precomputed fields: the render fallback must still be plain.
    s.starterTitle = "";
    s.starterMeta = "";
    s.updated = new Date(2026, 11, 12, 18).getTime();
    s.created = s.updated;
    return state;
  }

  test("starter list shows plain meta; full raw path and parents absent", () => {
    const html = renderStarterConversations(
      stateWith("/home/someone/private-tree/bakery", ""),
      now,
    );
    expect(html).toContain("Conversation in bakery");
    expect(html).toContain("in bakery · yesterday · 4 messages");
    expect(html).not.toContain("/home/someone");
    expect(html).not.toContain("private-tree");
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("starter section of the full page carries no raw path either", () => {
    const state = stateWith("/home/someone/private-tree/bakery", "");
    state.sessions[0]!.starterTitle = "Conversation in bakery";
    state.sessions[0]!.starterMeta = "in bakery · yesterday · 4 messages";
    const html = renderBoard(state, { mode: "starter" });
    const start = html.indexOf('id="conversations-heading"');
    const slice = html.slice(start, html.indexOf('id="band"'));
    expect(slice).toContain("in bakery · yesterday · 4 messages");
    expect(slice).not.toContain("/home/someone");
    expect(slice).not.toContain("private-tree");
  });

  test("advanced sessions table still shows the raw path + ISO created", () => {
    const html = renderBoard(stateWith("/home/someone/private-tree/bakery", ""), { mode: "advanced" });
    expect(html).toContain("/home/someone/private-tree/bakery");
    expect(html).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  });

  test("transcript payload carries plain label + date words beside raw cwd", () => {
    const t = buildTranscript(
      session([msg("user", "hello")], {
        cwd: "/home/someone/private-tree/bakery",
        updated: new Date(2026, 11, 12, 18).getTime(),
      }),
      now,
    );
    expect(t.projectLabel).toBe("in bakery");
    expect(t.whenWords).toBe("yesterday");
    expect(t.cwd).toBe("/home/someone/private-tree/bakery");
  });

  test("client starter render uses precomputed plain words, never sess.cwd", () => {
    const html = renderBoard(controlledState(true));
    const start = html.indexOf("function renderStarterConversations");
    const slice = html.slice(start, html.indexOf("let transcriptReturnFocus", start));
    expect(slice).toContain("sess.starterTitle");
    expect(slice).toContain("sess.starterMeta");
    expect(slice).not.toContain("sess.cwd");
    // Panel meta: plain branch reads projectLabel/whenWords.
    expect(html).toContain("t.projectLabel");
    expect(html).toContain("t.whenWords");
  });
});

describe("plain words: starter recent work", () => {
  const now = new Date(2026, 11, 13, 12).getTime();

  test("path-like task titles become plain project words", () => {
    expect(plainTaskTitle("/home/nick/projects/bakery", "/home/nick")).toBe("Work in bakery");
    expect(plainTaskTitle("/home/nick", "/home/nick")).toBe("Work in your home folder");
    expect(plainTaskTitle("/", "/home/nick")).toBe("Saved work");
    expect(plainTaskTitle("fix the header and/or footer", "/home/nick"))
      .toBe("fix the header and/or footer");
    expect(plainTaskTitle("", "/home/nick")).toBe("Saved work");
  });

  test("recent list shows date words and no raw path (server render)", () => {
    const state = controlledState(true);
    state.tasks = [{
      id: "t1", title: "/home/someone/private-tree/bakery", status: "done",
      startedAt: new Date(2026, 11, 12, 18).getTime(), durationMs: 1000,
      nodes: 1, tokensIn: 0, tokensOut: 0, costUsd: 0, reuse: 0, tests: "pass",
    }];
    const html = renderStarterRecent(state, now);
    expect(html).toContain("Work in bakery");
    expect(html).toContain("yesterday");
    expect(html).not.toContain("/home/someone");
    expect(html).not.toContain("private-tree");
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("client recent render uses precomputed plain words only", () => {
    const html = renderBoard(controlledState(true));
    const start = html.indexOf("const recent = document.getElementById('starter-recent')");
    const slice = html.slice(start, html.indexOf("// PromptUp:", start));
    expect(slice).toContain("t.starterTitle");
    expect(slice).toContain("t.starterWhen");
    expect(slice).not.toContain("t.title");
    expect(slice).not.toContain("toISOString");
  });
});

describe("plain words: starter message heads", () => {
  const now = new Date(2026, 11, 13, 12, 0, 0).getTime();
  const at = (y: number, m: number, d: number, h = 12, min = 0) =>
    new Date(y, m, d, h, min).getTime();

  test("time words: today/yesterday/days/old date, 12-hour clock edges", () => {
    expect(plainMessageWhen(at(2026, 11, 13, 14, 32), now)).toBe("today at 2:32 pm");
    expect(plainMessageWhen(at(2026, 11, 12, 9, 5), now)).toBe("yesterday at 9:05 am");
    expect(plainMessageWhen(at(2026, 11, 10, 0, 0), now)).toBe("3 days ago at 12:00 am");
    expect(plainMessageWhen(at(2026, 11, 13, 12, 0), now)).toBe("today at 12:00 pm");
    expect(plainMessageWhen(at(2023, 10, 14, 23, 59), now)).toBe("14 Nov 2023 at 11:59 pm");
    expect(plainMessageWhen(at(2026, 11, 13, 14, 32), now)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("invalid/future timestamps stay honest", () => {
    for (const bad of [undefined, null, 0, -5, NaN, Infinity, "2026-12-13"]) {
      expect(plainMessageWhen(bad, now)).toBe("no time saved");
    }
    expect(plainMessageWhen(at(2026, 11, 14, 1, 0), now)).toBe("today at 1:00 am");
    expect(plainMessageWhen(at(2027, 0, 5, 8, 0), now)).toBe("5 Jan 2027 at 8:00 am");
  });

  test("word count + length words are real, empty/singular/huge pinned", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t ")).toBe(0);
    expect(countWords("hello")).toBe(1);
    expect(countWords("  make   it\npop  ")).toBe(3);
    expect(plainMessageLength(0)).toBe("empty message");
    expect(plainMessageLength(1)).toBe("1 word");
    expect(plainMessageLength(42)).toBe("42 words");
    expect(plainMessageLength(12345)).toBe("12,345 words");
    for (const bad of [undefined, null, NaN, -3, "42"]) {
      expect(plainMessageLength(bad)).toBe("empty message");
    }
  });

  test("transcript payload carries plain head beside raw ts/chars", () => {
    const t = buildTranscript(
      session([
        msg("user", "make it pop please", at(2026, 11, 12, 14, 32)),
        msg("assistant", "", at(2026, 11, 12, 14, 33)),
      ]),
      now,
    );
    expect(t.messages[0]!.plainWhen).toBe("yesterday at 2:32 pm");
    expect(t.messages[0]!.words).toBe(4);
    expect(t.messages[0]!.plainLength).toBe("4 words");
    expect(t.messages[0]!.chars).toBe(18);
    expect(t.messages[0]!.ts).toBe(at(2026, 11, 12, 14, 32));
    expect(t.messages[1]!.plainLength).toBe("empty message");
  });

  test("served client: starter head reads plain fields, advanced keeps ISO+chars", () => {
    const html = renderBoard(controlledState(true));
    const start = html.indexOf("function renderTranscriptMessages");
    const slice = html.slice(start, html.indexOf("async function openTranscript", start));
    expect(slice).toContain("m.plainWhen");
    expect(slice).toContain("m.plainLength");
    expect(slice).toContain("transcriptWhen(m.ts)");
    expect(slice).toContain("' chars'");
    // Plain branch comes first and never touches chars/ISO helpers.
    const plainBranch = slice.slice(slice.indexOf("if (plain)"), slice.indexOf("} else {"));
    expect(plainBranch).not.toContain("chars");
    expect(plainBranch).not.toContain("transcriptWhen");
  });
});

describe("plain words: starter file names (result/status/undo)", () => {
  test("file name only, never the folder path", () => {
    expect(plainFileName("/home/nick/projects/bakery/index.html")).toBe("index.html");
    expect(plainFileName("src/pages/menu.css")).toBe("menu.css");
    expect(plainFileName("C:\\Users\\nick\\bakery\\app.ts")).toBe("app.ts");
    expect(plainFileName("index.html")).toBe("index.html");
    expect(plainFileName("my résumé page.html")).toBe("my résumé page.html");
  });

  test("secret-looking names read as a private file", () => {
    for (const f of ["/home/nick/bakery/.env", ".env.local", "config/api-key.txt",
      "secrets/token.json", "home/id_rsa", "certs/server.pem", "keys/signing.key",
      "x/sk-abcdefghijklmnopqrstuvwx"]) {
      expect(plainFileName(f)).toBe("a private file");
    }
  });

  test("missing/hostile input says a file, huge names capped, controls stripped", () => {
    for (const bad of [undefined, null, 42, "", "   ", "/", "..", "."]) {
      expect(plainFileName(bad)).toBe("a file");
    }
    expect(plainFileName(`a/${"x".repeat(200)}.html`).length).toBeLessThanOrEqual(48);
    expect(plainFileName("a/ind\u0007ex.html")).toBe("index.html");
  });

  test("file list caps with an honest and-N-more", () => {
    expect(plainFileList(["/a/index.html", "b/style.css"])).toBe("index.html, style.css");
    expect(plainFileList(["a/1.ts", "a/2.ts", "a/3.ts", "a/4.ts", "a/5.ts", "a/6.ts"]))
      .toBe("1.ts, 2.ts, 3.ts, 4.ts, and 2 more");
    expect(plainFileList([])).toBe("");
    expect(plainFileList("index.html")).toBe("");
    expect(plainFileList([null, "/home/nick/.env"])).toBe("a file, a private file");
  });
});

describe("plain words: starter approval text (approval + run-result)", () => {
  const home = "/home/nick";
  test("paths become file + plain folder; username/full path never shown", () => {
    expect(plainApprovalText("edit /home/nick/bakery/index.html", home))
      .toEqual({ text: "edit index.html in bakery", privateFile: false });
    expect(plainApprovalText("WRITE /home/nick/notes.txt", home).text)
      .toBe("WRITE notes.txt in your home folder");
    expect(plainApprovalText("edit C:\\Users\\nick\\bakery\\app.ts", home).text)
      .toBe("edit app.ts in bakery");
    expect(plainApprovalText("BASH rm -rf /home/nick/old-site", home).text)
      .toBe("BASH rm -rf old-site in your home folder");
    expect(plainPathLabel("/index.html", home)).toBe("index.html");
    expect(plainPathLabel("index.html", home)).toBe("index.html");
  });

  test("secret-looking files become a private file + warning flag", () => {
    for (const t of [
      "edit /home/nick/bakery/.env",
      "cat ~/.ssh/id_rsa",
      "Review edit to /srv/app/config/secret.key before it applies",
      "then .env.local.",
      "edit config/api-token.json",
    ]) {
      const r = plainApprovalText(t, home);
      expect(r.privateFile).toBe(true);
      expect(r.text).toContain("a private file");
      expect(r.text).not.toContain("nick");
      expect(r.text).not.toContain(".env");
      expect(r.text).not.toContain("id_rsa");
    }
  });

  test("commands, diff content, URLs and prose slashes stay verbatim", () => {
    expect(plainApprovalText("BASH bun test && git status", home))
      .toEqual({ text: "BASH bun test && git status", privateFile: false });
    expect(plainApprovalText("see https://example.com/a/b and/or 1/2", home).text)
      .toBe("see https://example.com/a/b and/or 1/2");
    expect(plainApprovalText("- const x = 1;\n+ const x = 2;", home).text)
      .toBe("- const x = 1;\n+ const x = 2;");
    expect(plainApprovalText(undefined, home)).toEqual({ text: "", privateFile: false });
    expect(plainApprovalText(42, home)).toEqual({ text: "", privateFile: false });
  });

  test("starter client renders plain approval/result only; advanced keeps raw", () => {
    const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"), { mode: "starter" });
    // Starter approval renderer: plain fields + private warning, never raw.
    const starter = html.slice(html.indexOf("function renderApprovals"), html.indexOf("function renderRunResult"));
    expect(starter).toContain("appendApprovalText(block, a, false)");
    expect(starter).toContain("a.plainBashPrefix");
    expect(starter).not.toContain("a.summary");
    expect(starter).not.toContain("a.diffPreview");
    expect(starter).not.toContain("a.bashPrefix");
    // Run result: plain changed files only.
    const result = html.slice(html.indexOf("function renderRunResult"), html.indexOf("function applyRunSnapshot"));
    expect(result).toContain("run.plainFilesWritten");
    expect(result).not.toContain("run.filesWritten");
    // Shared helper: detail (advanced) raw, starter plain, warning both.
    const helper = html.slice(html.indexOf("function appendApprovalText"), html.indexOf("function renderApprovals"));
    expect(helper).toContain("a.plainSummary");
    expect(helper).toContain("a.plainDiffPreview");
    expect(helper).toContain("a.privateFile");
    expect(helper).toContain("touches a private file");
    // Workflow approvals pass their host detail flag through.
    expect(html).toContain("appendApprovalText(block, a, detail)");
  });
});
