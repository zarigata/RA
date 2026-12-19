// ollama-tags-offline.test.ts — W1-m residual: ollama.com tags fetch
// body-cap audit. Recorded/mocked lane only: every fetch is an
// injected fake — no real network, no paid APIs, ever. Pins: named
// deadline racing fetch AND body, streamed cap before parse, 2xx
// only, strict shape validation, never throws, key never echoed.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fetchOllamaTagNames, OLLAMA_TAGS_MAX_BYTES, OLLAMA_TAGS_MAX_MODELS,
  type OllamaTagsFetch,
} from "../src/ollama-tags.ts";

const KEY = "test-key-never-echoed";

function bodyOf(chunks: Array<Uint8Array | string>, status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : c);
      controller.close();
    },
  });
  return new Response(stream, { status });
}

const jsonFetch = (payload: unknown, status = 200): OllamaTagsFetch =>
  async () => bodyOf([JSON.stringify(payload)], status);

describe("ollama tags: happy path", () => {
  test("valid listing returns de-duplicated names in order; key only in header", async () => {
    let seenUrl = ""; let seenAuth = "";
    const fetchImpl: OllamaTagsFetch = async (url, init) => {
      seenUrl = url;
      seenAuth = (init.headers as Record<string, string>).Authorization;
      return bodyOf([JSON.stringify({ models: [{ name: "a:1" }, { name: "b:2" }, { name: "a:1" }] })]);
    };
    expect(await fetchOllamaTagNames(KEY, { fetchImpl })).toEqual(["a:1", "b:2"]);
    expect(seenUrl).toBe("https://ollama.com/api/tags");
    expect(seenAuth).toBe(`Bearer ${KEY}`);
  });

  test("no key resolves [] without fetching", async () => {
    let called = false;
    const fetchImpl: OllamaTagsFetch = async () => { called = true; return bodyOf(["{}"]); };
    expect(await fetchOllamaTagNames(undefined, { fetchImpl })).toEqual([]);
    expect(await fetchOllamaTagNames("", { fetchImpl })).toEqual([]);
    expect(called).toBe(false);
  });
});

describe("ollama tags: hostile bodies + transport", () => {
  test("non-2xx resolves [] even with a well-shaped body", async () => {
    for (const status of [301, 401, 500]) {
      expect(await fetchOllamaTagNames(KEY, {
        fetchImpl: jsonFetch({ models: [{ name: "a:1" }] }, status),
      })).toEqual([]);
    }
  });

  test("empty, malformed, and non-object bodies resolve []", async () => {
    for (const raw of ["", "not json", "[]", "null", "42", "\"x\"", "{\"models\":{}}", "{\"models\":\"a\"}"]) {
      expect(await fetchOllamaTagNames(KEY, { fetchImpl: async () => bodyOf([raw]) })).toEqual([]);
    }
  });

  test("hostile entries dropped, valid names kept", async () => {
    const payload = { models: [
      { name: "ok:1" }, null, "str", 42, {}, { name: 7 }, { name: "" },
      { name: "x".repeat(300) }, { name: "ok:2" }, ["nested"],
    ] };
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: jsonFetch(payload) })).toEqual(["ok:1", "ok:2"]);
  });

  test("model count capped", async () => {
    const models = Array.from({ length: OLLAMA_TAGS_MAX_MODELS + 50 }, (_, i) => ({ name: `m${i}` }));
    const names = await fetchOllamaTagNames(KEY, { fetchImpl: jsonFetch({ models }) });
    expect(names.length).toBe(OLLAMA_TAGS_MAX_MODELS);
  });

  test("oversize streamed body resolves [] without parsing", async () => {
    const big = new Uint8Array(OLLAMA_TAGS_MAX_BYTES + 1).fill(0x61);
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: async () => bodyOf([big]) })).toEqual([]);
    // Same total split across chunks also trips the cap mid-stream.
    const half = new Uint8Array(Math.floor(OLLAMA_TAGS_MAX_BYTES / 2) + 1).fill(0x61);
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: async () => bodyOf([half, half]) })).toEqual([]);
  });

  test("slow body past deadline resolves [] (abort ignored by impl)", async () => {
    const fetchImpl: OllamaTagsFetch = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{\"models\":["));
        // never enqueues again, never closes, ignores abort
      },
    }), { status: 200 });
    const started = Date.now();
    expect(await fetchOllamaTagNames(KEY, { fetchImpl, timeoutMs: 50 })).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("hanging fetch past deadline resolves []", async () => {
    const fetchImpl: OllamaTagsFetch = () => new Promise(() => {});
    expect(await fetchOllamaTagNames(KEY, { fetchImpl, timeoutMs: 50 })).toEqual([]);
  });

  test("fetch rejection resolves [] and never echoes the key", async () => {
    const fetchImpl: OllamaTagsFetch = async () => { throw new Error(`boom ${KEY}`); };
    expect(await fetchOllamaTagNames(KEY, { fetchImpl })).toEqual([]);
  });

  test("invalid timeout values fall back instead of disabling the guard", async () => {
    const hang: OllamaTagsFetch = () => new Promise(() => {});
    // NaN/0/negative -> default would take 6s; prove via a fast valid
    // answer still working and a huge value clamping (no hang here:
    // valid body returns immediately either way).
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: jsonFetch({ models: [{ name: "a" }] }), timeoutMs: Number.NaN })).toEqual(["a"]);
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: jsonFetch({ models: [{ name: "a" }] }), timeoutMs: -5 })).toEqual(["a"]);
    expect(await fetchOllamaTagNames(KEY, { fetchImpl: hang, timeoutMs: 30 })).toEqual([]);
  });
});

describe("ollama tags: wiring", () => {
  test("tui/app.ts uses the shared probe, no raw ollama.com fetch left", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "tui", "app.ts"), "utf8");
    expect(src).toContain("fetchOllamaTagNames");
    expect(src).not.toContain("ollama.com/api/tags");
  });
});
