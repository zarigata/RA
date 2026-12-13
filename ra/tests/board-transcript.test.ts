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
  type BoardState,
} from "../src/server/web.ts";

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
    expect(plainRole("assistant")).toBe("RA");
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
    expect(t.messages.map((m) => m.plainRole)).toEqual(["Setup note", "You", "RA", "You"]);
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
    expect((await r.json()).error).toContain("id is required");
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
      expect((await r.json()).error).toContain("unknown session");
    }
  });

  test("known id returns the shaped transcript", async () => {
    const r = handleTranscriptApi(url(`?id=${known.id}`), deps);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.ok).toBe(true);
    expect(body.transcript.id).toBe(known.id);
    expect(body.transcript.messages.map((m: { plainRole: string }) => m.plainRole)).toEqual(["You", "RA"]);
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
