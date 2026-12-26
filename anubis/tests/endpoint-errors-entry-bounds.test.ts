import { describe, expect, test } from "bun:test";
import {
  ENDPOINT_FAILURE_CLASSES, classifyEndpointFailure, formatEndpointFailure,
  parseProviderRateLimit, parseRetryHints, scrubEndpointText,
} from "../src/endpoint-errors.ts";

// W1-m delegate beyond routing (loop 0116Z): endpoint-errors claimed
// "never throws on hostile input" but raw-threw on throwing header
// getters/get(), Symbol/non-string header values, null classify
// input, throwing input getters, non-string errorCode/message/body,
// and junk caps; cancelled:"false" classified as cancelled, junk
// header objects were coerced via valueOf, and the class list was
// mutable. Offline only; sane inputs byte-identical (snapshot proof
// in claim file ra-loop-2026-12-26-0116).

const getter = (o: Record<string, unknown>, k: string) =>
  Object.defineProperty(o, k, { get() { throw new Error("boom-secret"); } });
const NOW = 1_800_000_000_000;

describe("endpoint-errors entry bounds (W1-m)", () => {
  test("sane classification/scrub/hints unchanged", () => {
    expect(scrubEndpointText("error at https://api.example.com/v1 key sk-abcdefgh12345678"))
      .toBe("error at <endpoint> key <redacted>");
    expect(parseRetryHints({ "retry-after": "30" }, NOW)).toEqual({ retryAfterMs: 30_000 });
    expect(parseRetryHints(new Headers({ "retry-after": "5" }), NOW)).toEqual({ retryAfterMs: 5_000 });
    expect(parseProviderRateLimit({ "x-ratelimit-limit-tokens": "1000" }, NOW)).toEqual({ tokenCap: 1000 });
    expect(classifyEndpointFailure({ status: 429, headers: { "retry-after": "30" }, now: NOW }).class)
      .toBe("rate-limited-429");
    expect(classifyEndpointFailure({ errorCode: "ENOTFOUND", now: NOW }).class).toBe("dns");
    expect(classifyEndpointFailure({ cancelled: true, status: 500, now: NOW }).class).toBe("cancelled");
    expect(formatEndpointFailure(classifyEndpointFailure({ status: 500, now: NOW })))
      .toContain("[server-5xx]");
  });

  test("hostile scrub inputs degrade, never throw or coerce", () => {
    for (const junk of [null, undefined, 42, Symbol("x"), {}, []]) {
      expect(scrubEndpointText(junk as never)).toBe("");
    }
    expect(scrubEndpointText({ toString() { throw new Error("boom"); } } as never)).toBe("");
    for (const cap of [Symbol("c"), -5, NaN, "3", Infinity]) {
      expect(scrubEndpointText("hello world hello", cap as never)).toBe("hello world hello");
    }
    const huge = scrubEndpointText("a".repeat(1_000_000));
    expect(huge.length).toBeLessThan(300);
    expect(huge).toContain("1000000 chars");
    expect(scrubEndpointText("x".repeat(5000), 1e9).length).toBeLessThanOrEqual(8192 + 40);
  });

  test("hostile header bags degrade, junk values never coerced", () => {
    expect(parseRetryHints({ get() { throw new Error("boom"); } } as never, NOW)).toEqual({});
    expect(parseRetryHints(getter({}, "get") as never, NOW)).toEqual({});
    expect(parseRetryHints(getter({}, "retry-after") as never, NOW)).toEqual({});
    expect(parseRetryHints({ "retry-after": Symbol("x") } as never, NOW)).toEqual({});
    expect(parseRetryHints({ "retry-after": { valueOf: () => 5 } } as never, NOW)).toEqual({});
    expect(parseRetryHints({ get: () => Symbol("x") } as never, NOW)).toEqual({});
    expect(parseRetryHints(Symbol("h") as never, NOW)).toEqual({});
    expect(parseProviderRateLimit({ get() { throw new Error("boom"); } } as never, NOW)).toBeUndefined();
    expect(parseProviderRateLimit({ "x-ratelimit-limit-tokens": { valueOf: () => 42 } } as never, NOW))
      .toBeUndefined();
    // Inherited record values are not provider headers.
    const inherited = Object.create({ "retry-after": "30" });
    expect(parseRetryHints(inherited, NOW)).toEqual({});
  });

  test("hostile classify inputs degrade to unknown, junk flags ignored", () => {
    for (const junk of [null, undefined, 42, Symbol("x"), "429"]) {
      expect(classifyEndpointFailure(junk as never).class).toBe("unknown");
    }
    expect(classifyEndpointFailure(getter({}, "status") as never).class).toBe("unknown");
    expect(classifyEndpointFailure({ errorCode: 42 } as never).class).toBe("unknown");
    expect(classifyEndpointFailure({ message: Symbol("x") } as never).class).toBe("unknown");
    expect(classifyEndpointFailure({ body: 42 } as never).class).toBe("unknown");
    expect(classifyEndpointFailure({ status: "429" } as never).class).toBe("unknown");
    expect(classifyEndpointFailure({ cancelled: "false", status: 500, now: NOW }).class).toBe("server-5xx");
    expect(classifyEndpointFailure({ cancelled: 1, status: 500, now: NOW }).class).toBe("server-5xx");
    expect(classifyEndpointFailure({ configured: "no", status: 500, now: NOW }).class).toBe("server-5xx");
    expect(classifyEndpointFailure({
      status: 429, headers: { get() { throw new Error("boom"); } }, now: NOW,
    } as never).class).toBe("rate-limited-429");
    const out = classifyEndpointFailure({ message: "x".repeat(1_000_000), now: NOW });
    expect(out.class).toBe("unknown");
    expect(JSON.stringify(out)).not.toContain("boom-secret");
  });

  test("format + class list are bounded/frozen", () => {
    expect(formatEndpointFailure(getter({}, "class") as never)).toBe("[]  Action: ");
    expect(formatEndpointFailure(null as never)).toBe("[]  Action: ");
    expect(Object.isFrozen(ENDPOINT_FAILURE_CLASSES)).toBe(true);
    expect(ENDPOINT_FAILURE_CLASSES).toContain("unknown");
  });
});
