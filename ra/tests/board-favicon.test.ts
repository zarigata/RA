// tests/board-favicon.test.ts — P9 Board favicon + theme-color
// (2026-12-15): every Board load 404'd /favicon.ico (console noise,
// blank tab icon) and the head had no theme-color, so mobile chrome
// clashed with the ink Board. Pins: crafted ink/stone/brass Eye SVG
// served same-origin (CSP img-src 'self'), head link + theme-color
// equal to --bg, /favicon.ico redirects to the one real icon,
// day-long private cache with ETag revalidation (304), HEAD/OPTIONS/
// 405 parity, and auth posture unchanged on a non-loopback bind.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { allowedMethods, startDaemon } from "../src/server/daemon.ts";
import {
  AgentTreeStore,
  BOARD_CSS,
  BOARD_FAVICON_SVG,
  BOARD_THEME_COLOR,
  buildBoardState,
  renderBoard,
} from "../src/server/web.ts";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());

const LOOP_PORT = 4394;
const AUTH_PORT = 4401;
const TOKEN = "favicon-test-token-0123456789";
let loopServer: ReturnType<typeof startDaemon> | null = null;
let authServer: ReturnType<typeof startDaemon> | null = null;

beforeAll(() => {
  const cwd = tmpTracker.dir("ra-favicon-");
  loopServer = startDaemon({ port: LOOP_PORT, cwd });
  authServer = startDaemon({ port: AUTH_PORT, host: "0.0.0.0", token: TOKEN, cwd });
});

afterAll(() => {
  loopServer?.stop(true);
  authServer?.stop(true);
});

describe("favicon asset", () => {
  test("FEVERBUG beetle SVG: registry tokens, no script, no external refs, small (P12.5 slice 1)", () => {
    expect(BOARD_FAVICON_SVG.startsWith("<svg ")).toBe(true);
    expect(BOARD_FAVICON_SVG).toContain('viewBox="0 0 64 64"');
    for (const colour of ["#111019", "#AC91FF", "#CAFF16", "#70F4DA"]) {
      expect(BOARD_FAVICON_SVG).toContain(colour);
    }
    expect(BOARD_FAVICON_SVG).not.toContain("<script");
    expect(BOARD_FAVICON_SVG).not.toContain("href=");
    // The xmlns namespace URI is an identifier, never fetched; no
    // other URL may appear.
    expect(BOARD_FAVICON_SVG.replace("http://www.w3.org/2000/svg", "")).not.toContain("http");
    expect(BOARD_FAVICON_SVG.length).toBeLessThan(1024);
  });

  test("theme-color equals the Board --bg (no chrome seam, no drift)", () => {
    const bg = BOARD_CSS.match(/--bg:(#[0-9a-f]{6})/)?.[1];
    expect(bg).toBeDefined();
    expect(BOARD_THEME_COLOR).toBe(bg);
  });

  test("Board head links the icon + theme-color in both modes", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp", null, null);
    for (const mode of ["starter", "advanced"] as const) {
      const html = renderBoard(state, { mode });
      expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
      expect(html).toContain(`<meta name="theme-color" content="${BOARD_THEME_COLOR}">`);
      // Head only: the icon link must precede the title/body.
      expect(html.indexOf('rel="icon"')).toBeLessThan(html.indexOf("<body"));
    }
  });

  test("route table: both icon paths are known GET routes", () => {
    expect(allowedMethods("/favicon.svg")).toEqual(["GET", "HEAD", "OPTIONS"]);
    expect(allowedMethods("/favicon.ico")).toEqual(["GET", "HEAD", "OPTIONS"]);
  });
});

describe("favicon serving (live daemon)", () => {
  const base = `http://127.0.0.1:${LOOP_PORT}`;

  test("GET /favicon.svg: 200, svg type, exact bytes, cache + security headers", async () => {
    const res = await fetch(`${base}/favicon.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("img-src 'self'");
    expect(await res.text()).toBe(BOARD_FAVICON_SVG);
  });

  test("ETag revalidation: matching If-None-Match answers bodyless 304", async () => {
    const first = await fetch(`${base}/favicon.svg`);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    await first.text();
    const second = await fetch(`${base}/favicon.svg`, { headers: { "If-None-Match": etag! } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
    const junk = await fetch(`${base}/favicon.svg`, { headers: { "If-None-Match": '"nope"' } });
    expect(junk.status).toBe(200);
    await junk.text();
  });

  test("GET /favicon.ico: 301 to the one real icon, never a 404", async () => {
    const res = await fetch(`${base}/favicon.ico`, { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/favicon.svg");
    const followed = await fetch(`${base}/favicon.ico`);
    expect(followed.status).toBe(200);
    expect(await followed.text()).toBe(BOARD_FAVICON_SVG);
  });

  test("HEAD mirrors GET headers with empty body; OPTIONS/405 parity", async () => {
    const head = await fetch(`${base}/favicon.svg`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toContain("image/svg+xml");
    expect(Number(head.headers.get("content-length"))).toBe(BOARD_FAVICON_SVG.length);
    expect(await head.text()).toBe("");
    const options = await fetch(`${base}/favicon.svg`, { method: "OPTIONS" });
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toContain("GET");
    const wrong = await fetch(`${base}/favicon.svg`, { method: "POST" });
    expect(wrong.status).toBe(405);
    await wrong.text();
  });

  test("unknown icon-ish paths stay honest 404s", async () => {
    for (const path of ["/favicon.png", "/apple-touch-icon.png", "/favicon.svg/extra"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(404);
      await res.text();
    }
  });
});

describe("favicon auth posture (non-loopback bind)", () => {
  const base = `http://127.0.0.1:${AUTH_PORT}`;

  test("unpaired probe gets 401; paired cookie/bearer gets the icon", async () => {
    const anon = await fetch(`${base}/favicon.svg`);
    expect(anon.status).toBe(401);
    await anon.text();
    const bearer = await fetch(`${base}/favicon.svg`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(bearer.status).toBe(200);
    expect(await bearer.text()).toBe(BOARD_FAVICON_SVG);
    const wrong = await fetch(`${base}/favicon.ico`, {
      headers: { Authorization: "Bearer wrong-token-0123456789" },
      redirect: "manual",
    });
    expect(wrong.status).toBe(401);
    await wrong.text();
  });
});
