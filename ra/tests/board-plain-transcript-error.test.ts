// tests/board-plain-transcript-error.test.ts — P9 loop: starter
// transcript-open error in plain words. The unknown-session error
// used to echo the raw session id to Starter (ids can be project
// paths) and the missing/overlong errors were jargon; the client
// rendered body.error verbatim in both modes. Server now sends a
// stable error code + advanced message (exact id kept) + starter
// plainMessage (never the id/path/jargon); starter client renders
// plainMessage only. Recorded/mocked only — no model, no paid API.

import { describe, expect, test } from "bun:test";
import {
  AgentTreeStore,
  buildBoardState,
  handleTranscriptApi,
  renderBoard,
} from "../src/server/web.ts";

const url = (qs: string) => new URL(`http://127.0.0.1/api/session-transcript${qs}`);
const miss = { findSessionById: () => null };

function expectPlainClean(plain: string, forbidden: string[]) {
  for (const f of forbidden) expect(plain).not.toContain(f);
  expect(plain).not.toMatch(/\bsession\b/i);
  expect(plain).not.toMatch(/\bid\b/i);
  expect(plain).not.toContain("?id=");
  expect(plain.toLowerCase()).not.toContain("transcript");
  expect(plain).toContain("Nothing changed");
  expect(plain).toContain("past conversations");
}

describe("GET /api/session-transcript errors: code + message + plainMessage", () => {
  test("missing id: stable code, advanced message, plain next step", async () => {
    const r = handleTranscriptApi(url(""), miss);
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("transcript_id_required");
    expect(body.message).toContain("id is required");
    expectPlainClean(body.plainMessage, ["transcript_id_required"]);
  });

  test("overlong id: stable code, plain, no lookup, id never echoed plain", async () => {
    let looked = false;
    const id = "marker-" + "w".repeat(600);
    const r = handleTranscriptApi(url(`?id=${encodeURIComponent(id)}`), {
      findSessionById: () => { looked = true; return null; },
    });
    expect(r.status).toBe(400);
    expect(looked).toBe(false);
    const body = await r.json();
    expect(body.error).toBe("transcript_id_too_long");
    expect(body.message).toContain("too long");
    expectPlainClean(body.plainMessage, ["marker-", "wwww", "transcript_id_too_long"]);
  });

  const hostile: Array<[string, string[]]> = [
    ["/tmp/bakery", ["/tmp/bakery", "bakery", "/tmp"]],
    ["/home/nicholas/.env", ["nicholas", ".env", "/home"]],
    ["C:\\Users\\nicholas\\secret-project", ["nicholas", "secret-project", "C:\\"]],
    ["https://files.example/x?sig=abc123secret&exp=999", ["sig=", "abc123secret", "files.example"]],
    ["sk-" + "a".repeat(30), ["sk-", "a".repeat(20)]],
    ["party\u{1F389}\u0007bell", ["party", "\u{1F389}", "bell"]],
    ["marker-" + "w".repeat(500), ["marker-", "wwww"]],
    ["<script>alert(1)</script>", ["<script>", "alert(1)"]],
    ["../../etc/passwd", ["passwd", "../"]],
  ];

  test("unknown hostile ids: 404, exact advanced message, plain carries none of it", async () => {
    for (const [id, forbidden] of hostile) {
      const r = handleTranscriptApi(url(`?id=${encodeURIComponent(id)}`), miss);
      expect(r.status).toBe(404);
      const body = await r.json();
      expect(body.ok).toBe(false);
      expect(body.error).toBe("transcript_unknown_session");
      // Advanced keeps the exact user-supplied id as debug evidence.
      expect(body.message).toBe(`unknown session: ${id}`);
      expectPlainClean(body.plainMessage, [...forbidden, "transcript_unknown_session"]);
    }
  });

  test("plainMessage is one fixed sentence regardless of id (no interpolation)", async () => {
    const plains = new Set<string>();
    for (const [id] of hostile) {
      const body = await handleTranscriptApi(url(`?id=${encodeURIComponent(id)}`), miss).json();
      plains.add(body.plainMessage);
    }
    expect(plains.size).toBe(1);
  });
});

describe("client wiring pins", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
  const start = html.indexOf("async function openTranscript");
  const slice = html.slice(start, html.indexOf("document.addEventListener('click'", start));

  test("starter branch reads plainMessage only, fixed plain fallback", () => {
    expect(start).toBeGreaterThan(-1);
    expect(slice).toContain("body.plainMessage || 'Something went wrong on this computer. Nothing changed");
    expect(slice).toContain("plainErr");
    // The old verbatim render is gone; advanced branch keeps exact text.
    expect(slice).not.toContain("el('p', 'transcript-meta', body.error");
    expect(slice).toContain(": (body.message || body.error ||");
    // Starter (plainMessage) is chosen before the advanced fields.
    expect(slice.indexOf("body.plainMessage")).toBeLessThan(slice.indexOf("body.message"));
  });

  test("adjacent body.error renders stay inside advanced mode (audit pin)", () => {
    const adv = html.indexOf('id="advanced-mode"');
    expect(adv).toBeGreaterThan(-1);
    // Diff viewer, compare, skills registry: advanced-only surfaces,
    // hidden in Starter — their body.error renders cannot leak plain.
    expect(html.indexOf('id="diff-section"')).toBeGreaterThan(adv);
    expect(html.indexOf('id="compare-out"')).toBeGreaterThan(adv);
    expect(html.indexOf('id="skills-registry"')).toBeGreaterThan(adv);
    // The transcript panel is shared (before advanced) — hence this slice.
    expect(html.indexOf('id="transcript-panel"')).toBeLessThan(adv);
  });
});
