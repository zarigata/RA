// tests/websearch-offline.test.ts — W1-m residual: WEBSEARCH offline
// honesty. Every fetch is a fake injected through the seam (or a
// global stub for the dispatch path); zero network, labelled mocked.
import { describe, expect, test } from "bun:test";
import { toolWebSearch, WEBSEARCH_QUERY_CAP, type WebSearchFetch } from "../src/tools/index.ts";
import { buildToolHint } from "../src/agent.ts";

const LITE_HTML = `<html><body>
<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&rut=x" class='result-link'>Example Docs</a>
<td class='result-snippet'>The example documentation.</td>
<a class='result-link' href="https://bun.sh">Bun</a>
<td class='result-snippet'>Fast runtime.</td>
</body></html>`;

function fakeFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl: WebSearchFetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { impl, calls };
}

describe("WEBSEARCH offline (fake fetch, no network)", () => {
  test("keyless success parses lite HTML and unwraps uddg redirect", async () => {
    const { impl, calls } = fakeFetch(() => new Response(LITE_HTML, { status: 200 }));
    const out = await toolWebSearch("example docs", {}, false, 15000, impl);
    expect(out).toContain("websearch (keyless duckduckgo): example docs");
    expect(out).toContain("1. Example Docs\n   https://example.com/docs\n   The example documentation.");
    expect(out).toContain("2. Bun\n   https://bun.sh");
    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toContain("lite.duckduckgo.com/lite/?q=example%20docs");
  });

  test("keyless HTTP failure names the exact keys", async () => {
    const { impl } = fakeFetch(() => new Response("nope", { status: 503 }));
    const out = await toolWebSearch("q", {}, false, 15000, impl);
    expect(out).toContain("keyless websearch HTTP 503");
    expect(out).toContain("BRAVE_SEARCH_API_KEY or TAVILY_API_KEY");
  });

  test("keyless no-results names the keyed path, never invents hits", async () => {
    const { impl } = fakeFetch(() => new Response("<html>empty</html>", { status: 200 }));
    const out = await toolWebSearch("zzz", {}, false, 15000, impl);
    expect(out).toContain("no keyless results for: zzz");
    expect(out).toContain("BRAVE_SEARCH_API_KEY");
  });

  test("keyless timeout is named as a timeout with next step", async () => {
    const { impl } = fakeFetch((_url, init) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener("abort", () => rej(new Error("AbortError")));
    }));
    const out = await toolWebSearch("slow", {}, false, 20, impl);
    expect(out).toContain("keyless websearch timed out after 20ms");
    expect(out).toContain("WEBFETCH");
  });

  test("keyless network throw names keys and WEBFETCH", async () => {
    const { impl } = fakeFetch(() => { throw new Error("ECONNREFUSED"); });
    const out = await toolWebSearch("q", {}, false, 15000, impl);
    expect(out).toContain("keyless websearch failed");
    expect(out).toContain("BRAVE_SEARCH_API_KEY or TAVILY_API_KEY");
  });

  test("brave success + HTTP failure guidance; key never echoed", async () => {
    const ok = fakeFetch(() => Response.json({ web: [{ title: "T", url: "https://t.example", description: "<b>d</b>" }] }));
    const out = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "fake-key" }, false, 15000, ok.impl);
    expect(out).toContain("websearch (brave): q");
    expect(out).toContain("https://t.example");
    expect(out).not.toContain("fake-key");
    const bad = fakeFetch(() => new Response("x", { status: 401 }));
    const err = await toolWebSearch("q", { BRAVE_SEARCH_API_KEY: "fake-key" }, false, 15000, bad.impl);
    expect(err).toContain("Brave search HTTP 401");
    expect(err).toContain("unset it to use the keyless path");
    expect(err).not.toContain("fake-key");
  });

  test("tavily success + timeout named", async () => {
    const ok = fakeFetch(() => Response.json({ results: [{ title: "T", url: "https://t.example", content: "c" }] }));
    const out = await toolWebSearch("q", { TAVILY_API_KEY: "fake-key" }, false, 15000, ok.impl);
    expect(out).toContain("websearch (tavily): q");
    const slow = fakeFetch((_url, init) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener("abort", () => rej(new Error("AbortError")));
    }));
    const err = await toolWebSearch("q", { TAVILY_API_KEY: "fake-key" }, false, 20, slow.impl);
    expect(err).toContain("websearch timed out after 20ms");
  });

  test("airgap and empty query never call fetch", async () => {
    const { impl, calls } = fakeFetch(() => new Response(LITE_HTML));
    expect(await toolWebSearch("q", {}, true, 15000, impl)).toMatch(/air-gapped/);
    expect(await toolWebSearch("   ", {}, false, 15000, impl)).toMatch(/needs a query/);
    expect(calls.length).toBe(0);
  });

  test("hostile huge query is capped before it reaches the wire", async () => {
    const { impl, calls } = fakeFetch(() => new Response(LITE_HTML));
    await toolWebSearch("x".repeat(100_000), {}, false, 15000, impl);
    expect(calls[0]!.url.length).toBeLessThan(WEBSEARCH_QUERY_CAP + 100);
  });

  test("hint says keyless works (no stale needs-a-key claim)", () => {
    const h = buildToolHint();
    expect(h).toContain("WEBSEARCH <query>");
    expect(h).toContain("keyless works");
    expect(h).not.toContain("needs BRAVE_SEARCH_API_KEY");
  });
});
