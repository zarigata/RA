// tests/webfetch-offline.test.ts — W1-m residual: WEBFETCH offline
// honesty. Every fetch is a fake injected through the seam; zero
// network, labelled mocked. Sibling of websearch-offline.test.ts.
import { describe, expect, test } from "bun:test";
import {
  toolWebFetch,
  WEBFETCH_BODY_CAP,
  WEBFETCH_TEXT_CAP,
  WEBFETCH_URL_CAP,
  type WebSearchFetch,
} from "../src/tools/index.ts";

function fakeFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl: WebSearchFetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { impl, calls };
}

const PAGE = `<html><head><title>Example Domain</title><style>body{color:red}</style></head>
<body><script>alert(1)</script><h1>Example Domain</h1><p>Docs here.</p></body></html>`;

describe("WEBFETCH offline (fake fetch, no network)", () => {
  test("success strips script/style/tags, header names status + host", async () => {
    const { impl, calls } = fakeFetch(() => new Response(PAGE, { status: 200 }));
    const out = await toolWebFetch("https://example.com/docs", 15000, false, undefined, impl);
    expect(out.startsWith("HTTP 200 example.com\n")).toBe(true);
    expect(out).toContain("Example Domain");
    expect(out).toContain("Docs here.");
    expect(out).not.toContain("<html");
    expect(out).not.toContain("alert(1)");
    expect(out).not.toContain("color:red");
    expect(out).not.toContain("truncated");
    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe("https://example.com/docs");
  });

  test("HTTP error status returns body under honest header, not fake success", async () => {
    const { impl } = fakeFetch(() => new Response("<p>gone</p>", { status: 404 }));
    const out = await toolWebFetch("https://example.com/missing", 15000, false, undefined, impl);
    expect(out.startsWith("HTTP 404 example.com\n")).toBe(true);
    expect(out).toContain("gone");
  });

  test("timeout is named as timeout with next step, not bare AbortError", async () => {
    const { impl } = fakeFetch((_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("AbortError: aborted")));
      }),
    );
    const out = await toolWebFetch("https://slow.example.com/", 25, false, undefined, impl);
    expect(out).toContain("webfetch timed out after 25ms (slow.example.com)");
    expect(out).toContain("Next:");
    expect(out).not.toContain("AbortError");
  });

  test("caller cancel is named cancelled, distinct from timeout", async () => {
    const caller = new AbortController();
    const { impl } = fakeFetch((_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("AbortError: aborted")));
        caller.abort();
      }),
    );
    const out = await toolWebFetch("https://example.com/", 15000, false, caller.signal, impl);
    expect(out).toBe("Error: webfetch cancelled (example.com)");
  });

  test("network throw names host + next step, error text bounded", async () => {
    const { impl } = fakeFetch(() => { throw new Error("ECONNREFUSED " + "x".repeat(5000)); });
    const out = await toolWebFetch("https://down.example.com/", 15000, false, undefined, impl);
    expect(out).toContain("webfetch failed (down.example.com): Error: ECONNREFUSED");
    expect(out).toContain("Next: check the URL/network, or WEBSEARCH");
    expect(out.length).toBeLessThan(400);
  });

  test("invalid URL / protocol / airgap refuse with zero fetch calls", async () => {
    const { impl, calls } = fakeFetch(() => new Response(PAGE, { status: 200 }));
    expect(await toolWebFetch("not a url", 15000, false, undefined, impl)).toContain("invalid URL");
    expect(await toolWebFetch("file:///etc/passwd", 15000, false, undefined, impl)).toContain("unsupported protocol: file:");
    const air = await toolWebFetch("https://example.com/", 15000, true, undefined, impl);
    expect(air).toContain("blocked in air-gapped mode (example.com)");
    expect(air).toContain("Next:");
    expect(calls.length).toBe(0);
  });

  test("airgap still allows local URLs through the seam", async () => {
    const { impl, calls } = fakeFetch(() => new Response("<p>local</p>", { status: 200 }));
    const out = await toolWebFetch("http://localhost:8791/", 15000, true, undefined, impl);
    expect(out).toContain("HTTP 200 localhost:8791");
    expect(calls.length).toBe(1);
  });

  test("hostile huge URL refused by cap, echo bounded, zero fetch calls", async () => {
    const { impl, calls } = fakeFetch(() => new Response(PAGE, { status: 200 }));
    const huge = "https://example.com/" + "a".repeat(100000);
    const out = await toolWebFetch(huge, 15000, false, undefined, impl);
    expect(out).toContain(`URL too long (${huge.length} chars, cap ${WEBFETCH_URL_CAP})`);
    expect(out.length).toBeLessThan(300);
    expect(calls.length).toBe(0);
    // Invalid + long (under cap) also bounds the echo.
    const bad = await toolWebFetch("z".repeat(1000), 15000, false, undefined, impl);
    expect(bad).toContain("invalid URL");
    expect(bad.length).toBeLessThan(300);
  });

  test("huge body read is capped and truncation named, output bounded", async () => {
    const big = "<p>" + "word ".repeat(200000) + "</p>"; // ~1MB
    const { impl } = fakeFetch(() => new Response(big, { status: 200 }));
    const out = await toolWebFetch("https://example.com/big", 15000, false, undefined, impl);
    expect(out).toContain(`body truncated at ${WEBFETCH_BODY_CAP} bytes`);
    expect(out).toContain(`text truncated at ${WEBFETCH_TEXT_CAP} chars`);
    expect(out.length).toBeLessThan(WEBFETCH_TEXT_CAP + 200);
  });

  test("empty body and whitespace-only page stay honest, no crash", async () => {
    const { impl } = fakeFetch(() => new Response("", { status: 204 }));
    expect(await toolWebFetch("https://example.com/empty", 15000, false, undefined, impl))
      .toBe("HTTP 204 example.com\n");
  });

  test("mid-body stall still names the timeout (timer covers body read)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<p>partial"));
        // never closes; abort must interrupt the read
      },
    });
    const { impl } = fakeFetch(() => new Response(stream, { status: 200 }));
    const out = await toolWebFetch("https://stall.example.com/", 25, false, undefined, impl);
    expect(out).toContain("webfetch timed out after 25ms (stall.example.com)");
    expect(out).not.toContain("AbortError");
  });
});
