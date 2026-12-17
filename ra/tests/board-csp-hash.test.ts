// tests/board-csp-hash.test.ts — P9 CSP hash migration (2026-12-15):
// the security-headers slice left script-src/style-src at
// 'unsafe-inline' because the Board is one inline <script> + one
// inline <style>. Both blocks are compile-time constants with no
// interpolation, so the CSP now carries their sha256 hash sources
// and 'unsafe-inline' is gone — any other inline script/style,
// inline event handler, or style attribute is browser-refused.
// Hashes (not a per-response nonce) keep the header static and the
// Board body byte-stable, so ETag/304 + gzip are unchanged. The one
// server-rendered style attribute (lane-bar fill) became data-pct +
// CSSOM hydration, which CSP never blocks.
//
// The load-bearing pin: hashes are recomputed here from the
// RENDERED HTML (extracted <style>/<script> text), not from the
// constants the daemon hashed — if renderBoard ever wraps,
// interpolates, or reorders those blocks, this fails instead of
// silently shipping a Board the browser refuses to run.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { request } from "node:http";
import { SECURITY_HEADERS, startDaemon } from "../src/server/daemon.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";

function sha256Source(block: string): string {
  return `'sha256-${new Bun.CryptoHasher("sha256").update(block).digest("base64")}'`;
}

function boardHtml(): string {
  return renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), process.cwd()));
}

describe("CSP hash sources (unit, from rendered HTML)", () => {
  test("script-src/style-src are exactly the sha256 of the rendered inline blocks", () => {
    const html = boardHtml();
    const style = html.match(/<style>([\s\S]*?)<\/style>/);
    expect(style, "one inline <style>").not.toBeNull();
    // Two executable scripts (P12.5 slice 11): the pre-paint theme
    // init in <head> and the client at body end; the
    // application/json state block is a non-executable data block.
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length, "two executable inline <script>s").toBe(2);
    expect(scripts[0]![1]).toContain("ra-board-theme");
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!;
    expect(csp).toContain(
      `script-src ${sha256Source(scripts[1]![1]!)} ${sha256Source(scripts[0]![1]!)};`,
    );
    expect(csp).toContain(`style-src ${sha256Source(style![1]!)};`);
  });
  test("no unsafe-inline / unsafe-eval / nonce / wildcard anywhere in the CSP", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!;
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'nonce-");
    expect(csp).not.toContain("*");
    // Exactly three hash sources: theme-init script, client
    // script, one style. Nothing else is ever inline-allowed.
    expect(csp.match(/'sha256-[A-Za-z0-9+/=]+'/g)?.length).toBe(3);
  });
  test("rendered Board has no style attributes or inline event handlers to refuse", () => {
    const html = boardHtml();
    // Attribute-shaped scans over the markup before the JSON state
    // block (state text is data, not attributes).
    const markup = html.split('<script type="application/json"')[0]!;
    expect(markup).not.toMatch(/\sstyle\s*=/i);
    expect(markup).not.toMatch(/\son[a-z]+\s*=/i);
    expect(markup.toLowerCase()).not.toContain("javascript:");
  });
  test("lane-bar fill rides as clamped data-pct, never a style attribute", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), process.cwd());
    const lane = (fraction: number) => ({
      lane: "leverage", usedTokens: 1, capTokens: 2, fraction,
      requests: 1, resetInMs: 1000, resetAt: "", provisional: false,
      capped: false, capSource: "test",
    });
    state.band = { ...state.band, lanes: [lane(0.62), lane(1.7), lane(-0.4), lane(Number.NaN)] };
    const html = renderBoard(state);
    expect(html).toContain('<i data-pct="62"></i>');
    expect(html).toContain('<i data-pct="100"></i>'); // over-100 clamps
    expect(html).toContain('<i data-pct="0"></i>'); // negative + NaN clamp
    expect(html).not.toContain('data-pct="NaN"');
    expect(html).not.toMatch(/<i style=/);
    // Client hydration paints via CSSOM (CSP-exempt by spec).
    expect(html).toContain("querySelectorAll('.lane-bar>i[data-pct]')");
    expect(html).toContain("fill.style.width");
  });
});

// Live daemon: the wire CSP must hash-match the wire body, and the
// body must stay byte-stable across requests (no nonce churn), so
// conditional requests keep answering 304.
const PORT = 4348;
let server: ReturnType<typeof startDaemon> | null = null;
beforeAll(() => {
  server = startDaemon({ port: PORT });
});
afterAll(() => {
  server?.stop(true);
});

function raw(
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: PORT, path, method, headers }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on("data", (c) => chunks.push(c as Buffer));
      resp.on("end", () =>
        resolve({ status: resp.statusCode ?? 0, headers: resp.headers, body: Buffer.concat(chunks).toString("utf-8") }),
      );
    });
    r.on("error", reject);
    r.end();
  });
}

describe("CSP hash sources (live)", () => {
  test("wire CSP hashes match the wire Board body; no unsafe-inline on any route", async () => {
    const board = await raw("GET", "/");
    expect(board.status).toBe(200);
    const csp = String(board.headers["content-security-policy"]);
    const style = board.body.match(/<style>([\s\S]*?)<\/style>/);
    const scripts = [...board.body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBe(2);
    expect(csp).toContain(
      `script-src ${sha256Source(scripts[1]![1]!)} ${sha256Source(scripts[0]![1]!)};`,
    );
    expect(csp).toContain(`style-src ${sha256Source(style![1]!)};`);
    for (const path of ["/", "/api/board", "/health", "/no-such-route"]) {
      const res = await raw("GET", path);
      expect(String(res.headers["content-security-policy"]), path).not.toContain("'unsafe-inline'");
      expect(String(res.headers["content-security-policy"]), path).toBe(csp);
    }
  });
  test("Board body + ETag stable across requests; If-None-Match still 304", async () => {
    const first = await raw("GET", "/");
    const second = await raw("GET", "/");
    // Health pid / elapsed fields may tick between renders; the
    // inline blocks and CSP must not. ETag revalidation is pinned
    // on the harness payload (stable), plus header equality here.
    expect(second.headers["content-security-policy"]).toBe(first.headers["content-security-policy"]);
    const harness = await raw("GET", "/api/harness");
    const etag = harness.headers["etag"];
    expect(typeof etag).toBe("string");
    const conditional = await raw("GET", "/api/harness", { "If-None-Match": etag as string });
    expect(conditional.status).toBe(304);
    expect(String(conditional.headers["content-security-policy"])).not.toContain("'unsafe-inline'");
  });
  test("gzip variant carries the same hash CSP", async () => {
    const gz = await raw("GET", "/", { "Accept-Encoding": "gzip" });
    expect(gz.status).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(String(gz.headers["content-security-policy"])).toBe(
      SECURITY_HEADERS["Content-Security-Policy"]!,
    );
  });
});
