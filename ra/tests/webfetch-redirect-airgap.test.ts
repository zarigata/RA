// tests/webfetch-redirect-airgap.test.ts — W1-m residual named by the
// airgap slice: redirect:"follow" checked only the first host, so a
// local URL could 302 an air-gapped fetch to the cloud. Every hop is
// now re-checked before it is fetched. Fake fetch seam, zero network.
import { describe, expect, test } from "bun:test";
import { toolWebFetch, WEBFETCH_REDIRECT_CAP, type WebSearchFetch } from "../src/tools/index.ts";

function fake(handler: (url: string) => Response) {
  const calls: string[] = []; const modes: unknown[] = [];
  const impl: WebSearchFetch = async (input, init) => {
    calls.push(String(input)); modes.push(init?.redirect);
    return handler(String(input));
  };
  return { impl, calls, modes };
}
const redir = (loc: string, status = 302) => new Response(null, { status, headers: { location: loc } });

describe("WEBFETCH redirect re-check (fake fetch, no network)", () => {
  test("airgap: local -> external redirect refused, external never fetched", async () => {
    const { impl, calls, modes } = fake(() => redir("https://evil.example/secret"));
    const out = await toolWebFetch("http://localhost:8791/x", 1000, true, undefined, impl);
    expect(out).toContain("blocked in air-gapped mode: redirect from localhost:8791 to non-local evil.example; not followed");
    expect(calls).toEqual(["http://localhost:8791/x"]);
    expect(modes).toEqual(["manual"]);
  });

  test("airgap: local -> local relative redirect followed", async () => {
    const { impl, calls } = fake((u) => u.endsWith("/x") ? redir("/y") : new Response("<p>local-y</p>"));
    const out = await toolWebFetch("http://localhost:8791/x", 1000, true, undefined, impl);
    expect(out).toContain("HTTP 200 localhost:8791");
    expect(out).toContain("local-y");
    expect(out).toContain("followed 1 redirect(s)");
    expect(calls.length).toBe(2);
  });

  test("non-airgap: chain followed, header names final host", async () => {
    const { impl } = fake((u) => u.includes("a.example") ? redir("https://b.example/final", 301) : new Response("<p>final</p>"));
    const out = await toolWebFetch("https://a.example/start", 1000, false, undefined, impl);
    expect(out.startsWith("HTTP 200 b.example\n")).toBe(true);
    expect(out).toContain("final");
  });

  test("redirect loop stops at cap, named, bounded calls", async () => {
    const { impl, calls } = fake(() => redir("/loop"));
    const out = await toolWebFetch("https://example.com/loop", 1000, false, undefined, impl);
    expect(out).toContain(`stopped after ${WEBFETCH_REDIRECT_CAP} redirects`);
    expect(calls.length).toBe(WEBFETCH_REDIRECT_CAP + 1);
  });

  test("redirect to non-http protocol refused, never fetched", async () => {
    const { impl, calls } = fake(() => redir("file:///etc/passwd"));
    const out = await toolWebFetch("https://example.com/x", 1000, false, undefined, impl);
    expect(out).toContain("redirect to unsupported protocol: file:");
    expect(calls.length).toBe(1);
  });

  test("invalid / huge Location refused bounded, never fetched", async () => {
    const bad = fake(() => redir("http://[::1"));
    expect(await toolWebFetch("https://example.com/x", 1000, false, undefined, bad.impl))
      .toContain("invalid Location; not followed");
    expect(bad.calls.length).toBe(1);
    const huge = fake(() => redir("https://example.com/" + "a".repeat(100_000)));
    const out = await toolWebFetch("https://example.com/x", 1000, false, undefined, huge.impl);
    expect(out).toContain("redirect target too long");
    expect(out.length).toBeLessThan(300);
    expect(huge.calls.length).toBe(1);
  });

  test("redirect status without Location returns honest status/body", async () => {
    const { impl, calls } = fake(() => new Response("<p>see elsewhere</p>", { status: 302 }));
    const out = await toolWebFetch("https://example.com/x", 1000, false, undefined, impl);
    expect(out).toContain("HTTP 302 example.com");
    expect(out).toContain("see elsewhere");
    expect(calls.length).toBe(1);
  });
});
