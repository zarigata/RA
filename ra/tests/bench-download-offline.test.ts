// tests/bench-download-offline.test.ts — W1-m residual: external-bench
// downloadCached offline honesty. Every fetch is a fake injected through
// the seam; zero network, labelled mocked. Siblings: websearch/webfetch.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { downloadCached, type DownloadFetch } from "../src/benchmark/external/tasks.ts";

function dir() { return mkdtempSync(join(tmpdir(), "ra-dl-")); }
function fake(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: string[] = [];
  const impl: DownloadFetch = async (input, init) => { calls.push(String(input)); return handler(String(input), init); };
  return { impl, calls };
}

describe("downloadCached offline (fake fetch, no network)", () => {
  test("success writes exact bytes; second call is cache hit, zero fetch", async () => {
    const d = dir();
    try {
      const { impl, calls } = fake(() => new Response(new Uint8Array([1, 2, 3])));
      const p = await downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: impl });
      expect([...readFileSync(p)]).toEqual([1, 2, 3]);
      const p2 = await downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: impl });
      expect(p2).toBe(p); expect(calls.length).toBe(1);
      expect(readdirSync(d)).toEqual(["x.gz"]); // no .part left behind
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("zero-byte cache file is poison, re-downloaded not trusted", async () => {
    const d = dir();
    try {
      writeFileSync(join(d, "x.gz"), "");
      const { impl, calls } = fake(() => new Response("real"));
      const p = await downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: impl });
      expect(readFileSync(p, "utf8")).toBe("real"); expect(calls.length).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("HTTP error named with status + next step, nothing cached", async () => {
    const d = dir();
    try {
      const { impl } = fake(() => new Response("nope", { status: 404 }));
      await expect(downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: impl }))
        .rejects.toThrow(/404.*Next:/s);
      expect(readdirSync(d)).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("timeout named as timeout, stalled body cannot hang past it", async () => {
    const d = dir();
    try {
      const stall: DownloadFetch = async () => new Response(new ReadableStream({ start() {} }));
      await expect(downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: stall, timeoutMs: 50 }))
        .rejects.toThrow(/timed out after 50ms.*Next:/s);
      expect(readdirSync(d)).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("oversize body refused by cap, nothing cached", async () => {
    const d = dir();
    try {
      const { impl } = fake(() => new Response(new Uint8Array(100)));
      await expect(downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: impl, maxBytes: 10 }))
        .rejects.toThrow(/exceeds 10 bytes.*Next:/s);
      expect(readdirSync(d)).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("empty body refused, network throw named, traversal file refused pre-fetch", async () => {
    const d = dir();
    try {
      const empty = fake(() => new Response(""));
      await expect(downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: empty.impl }))
        .rejects.toThrow(/empty.*Next:/s);
      const boom = fake(() => { throw new Error("socket reset"); });
      await expect(downloadCached("https://example.test/x.gz", d, "x.gz", { fetchImpl: boom.impl }))
        .rejects.toThrow(/socket reset.*Next:/s);
      await expect(downloadCached("https://example.test/x.gz", d, "../evil", { fetchImpl: boom.impl }))
        .rejects.toThrow(/file name/);
      expect(boom.calls.length).toBe(1); // traversal never fetched
      expect(existsSync(join(d, "..", "evil"))).toBe(false);
      expect(readdirSync(d)).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
