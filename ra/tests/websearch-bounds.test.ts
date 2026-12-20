// tests/websearch-bounds.test.ts — W1-m residual: WEBSEARCH body-cap
// audit. Fake fetch only, zero network, labelled mocked lane.
import { describe, expect, test } from "bun:test";
import { toolWebSearch, WEBSEARCH_BODY_CAP, type WebSearchFetch } from "../src/tools/index.ts";

const fake = (handler: () => Response | Promise<Response>): WebSearchFetch =>
  async () => handler();

/** Endless-ish chunk stream; records cancel. */
function oversizeStream() {
  let cancelled = false;
  const chunk = new Uint8Array(65536).fill(120);
  const stream = new ReadableStream<Uint8Array>({
    pull(c) { c.enqueue(chunk); },
    cancel() { cancelled = true; },
  });
  return { res: new Response(stream, { status: 200 }), cancelled: () => cancelled };
}

describe("WEBSEARCH body bounds (mocked)", () => {
  test("brave oversize body discarded + stream cancelled, never parsed", async () => {
    const o = oversizeStream();
    const out = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "k" }, false, 15000, fake(() => o.res));
    expect(out).toContain(`exceeded ${WEBSEARCH_BODY_CAP} bytes`);
    expect(o.cancelled()).toBe(true);
  });

  test("tavily oversize body discarded + cancelled", async () => {
    const o = oversizeStream();
    const out = await toolWebSearch("q", { TAVILY_API_KEY: "k" }, false, 15000, fake(() => o.res));
    expect(out).toContain("Tavily search response exceeded");
    expect(o.cancelled()).toBe(true);
  });

  test("keyless oversize HTML discarded + cancelled, keys named", async () => {
    const o = oversizeStream();
    const out = await toolWebSearch("q", {}, false, 15000, fake(() => o.res));
    expect(out).toContain("keyless websearch response exceeded");
    expect(out).toContain("BRAVE_SEARCH_API_KEY");
    expect(o.cancelled()).toBe(true);
  });

  test("non-ok unread bodies cancelled (brave + keyless)", async () => {
    for (const env of [{ BRAVE_SEARCH_API_KEY: "k" }, {}]) {
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(c) { c.enqueue(new Uint8Array(10)); },
        cancel() { cancelled = true; },
      });
      const out = await toolWebSearch("q", env, false, 15000, fake(() => new Response(stream, { status: 503 })));
      expect(out).toContain("HTTP 503");
      expect(cancelled).toBe(true);
    }
  });

  test("malformed JSON and wrong shape named, raw body never echoed", async () => {
    const bad = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "k" }, false, 15000,
      fake(() => new Response("not-json-secret-body", { status: 200 })));
    expect(bad).toContain("malformed JSON");
    expect(bad).not.toContain("secret-body");
    const shape = await toolWebSearch("q", { TAVILY_API_KEY: "k" }, false, 15000,
      fake(() => Response.json({ results: "nope" })));
    expect(shape).toContain("unexpected response shape");
    const arr = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "k" }, false, 15000,
      fake(() => Response.json([1, 2, 3])));
    expect(arr).toContain("unexpected response shape");
  });

  test("garbage entries dropped, hit/title/url caps enforced", async () => {
    const web = [null, 42, "x", { title: 7, url: null },
      ...Array.from({ length: 9 }, (_, i) => ({
        title: `<b>${"T".repeat(500)}</b>`,
        url: `https://e.example/${"u".repeat(5000)}`,
        description: "d".repeat(500),
      }))];
    const out = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "k" }, false, 15000,
      fake(() => Response.json({ web })));
    expect(out).toContain("websearch (brave): q");
    expect(out).not.toContain("6. ");
    expect(out).not.toContain("<b>");
    expect(out.length).toBeLessThan(5 * (200 + 2048 + 200) + 100);
  });

  test("stalled body cannot hang past deadline", async () => {
    const stream = new ReadableStream<Uint8Array>({ pull() { /* never enqueue */ } });
    const out = await toolWebSearch("q", {}, false, 30, fake(() => new Response(stream, { status: 200 })));
    expect(out).toContain("keyless websearch timed out after 30ms");
  });

  test("empty/missing result arrays stay honest no-results", async () => {
    const out = await toolWebSearch("zzz", { BRAVE_SEARCH_API_KEY: "k" }, false, 15000,
      fake(() => Response.json({})));
    expect(out).toContain("(no results for: zzz)");
  });
});
