// tests/lan-entry-bounds.test.ts — W1-m anubis lan.ts entry
// bounds. Pre-fix live at ab3c305: expandSubnet(null) threw,
// 999-octet subnets expanded; scanHost interpolated junk hosts
// into the probe URL (path/userinfo steering) and junk ports;
// scanSubnetBounded null/hostile opts threw, concurrency NaN
// silently scanned nothing, Infinity ran 254-wide, timeoutMs was
// never forwarded, throwing onProgress / rejecting scanFn killed
// the scan, junk string models passed through as models;
// buildLanConfig null/entry threw, __proto__ provider set the
// providers prototype, models aliased the caller's array;
// formatDiscovery threw on hostile field getters.
import { describe, expect, test } from "bun:test";
import {
  buildLanConfig, expandSubnet, formatDiscovery, isValidLanHost,
  LAN_CONCURRENCY_MAX, LAN_PORTS, scanHost, scanSubnet, scanSubnetBounded,
} from "../../anubis/src/lan.ts";

const boom = () => { throw new Error("boom"); };
const hostile = (key: string) => Object.defineProperty({}, key, { get: boom });

describe("lan entry bounds", () => {
  test("expandSubnet junk/octet/bits bounds, normal identical", () => {
    for (const junk of [null, undefined, 42, {}, [], "x".repeat(100)]) {
      expect(expandSubnet(junk as never)).toEqual([]);
    }
    expect(expandSubnet("999.1.1.0/24")).toEqual([]);
    expect(expandSubnet("01.1.1.0/24")).toEqual([]);
    expect(expandSubnet("10.0.0.0/999")).toEqual([]);
    expect(expandSubnet("192.168.1.0/24")).toHaveLength(254);
    expect(expandSubnet("192.168.1.0/24")[0]).toBe("192.168.1.1");
    expect(expandSubnet("10.0.0.0/16")).toEqual(["10.0.0.1"]);
    expect(expandSubnet("0.0.0.0/24")).toHaveLength(254);
  });

  test("scanHost refuses URL-steering hosts/junk ports, valid identical", async () => {
    const urls: string[] = [];
    const fakeFetch = async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ data: [{ id: "m1" }, { id: 7 }, null] }), { status: 200 });
    };
    for (const host of ["evil.example/x?y=1", "user:pass@evil.example", "a b", "a#b", "", null, 42, "999.1.1.1", "01.2.3.4"]) {
      expect(await scanHost(host as never, 11434, 300, fakeFetch as never)).toBeNull();
    }
    for (const port of [0, -1, 65_536, 99_999, NaN, 1.5, "11434", null]) {
      expect(await scanHost("192.168.1.5", port as never, 300, fakeFetch as never)).toBeNull();
    }
    expect(urls).toEqual([]); // nothing steered was ever probed
    expect(await scanHost("192.168.1.5", 11434, 300, 42 as never)).toBeNull();
    expect(await scanHost("my-pc.local", 11434, 300, fakeFetch as never)).toEqual(["m1"]);
    expect(urls).toEqual(["http://my-pc.local:11434/v1/models"]);
    expect(isValidLanHost("[::1]")).toBe(true);
    expect(isValidLanHost("localhost")).toBe(true);
  });

  test("bounded opts junk/hostile degrade, NaN scans, Infinity capped, timeout forwarded", async () => {
    await expect(scanSubnetBounded("garbage", null as never)).rejects.toThrow(/invalid CIDR/);
    await expect(scanSubnetBounded("x".repeat(5_000))).rejects.toThrow(/invalid CIDR: x{128}/);
    let calls = 0;
    const seen: unknown[][] = [];
    const scanFn = async (...a: unknown[]) => { calls++; seen.push(a); return null; };
    await scanSubnetBounded("10.0.0.0/16", { concurrency: NaN, timeoutMs: 7_777, scanFn: scanFn as never });
    expect(calls).toBe(3);
    expect(seen[0]).toEqual(["10.0.0.1", 11434, 7_777]);
    let cur = 0, max = 0;
    await scanSubnetBounded("192.168.1.0/24", {
      concurrency: Infinity,
      scanFn: (async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 1)); cur--; return null; }) as never,
    });
    expect(max).toBeLessThanOrEqual(32);
    cur = 0; max = 0;
    await scanSubnetBounded("192.168.1.0/24", {
      concurrency: 10_000,
      scanFn: (async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 1)); cur--; return null; }) as never,
    });
    expect(max).toBeLessThanOrEqual(LAN_CONCURRENCY_MAX);
    const opts = hostile("concurrency");
    Object.defineProperty(opts, "scanFn", { value: async () => ["m"] });
    expect(await scanSubnetBounded("10.0.0.0/16", opts as never)).toHaveLength(3);
    expect(await scanSubnetBounded("10.0.0.0/16", { scanFn: 42 as never })).toEqual([]);
  });

  test("throwing progress / rejecting probe / junk models never kill a scan", async () => {
    const found = await scanSubnetBounded("10.0.0.0/16", {
      onProgress: boom,
      scanFn: (async (_h: string, port: number) => {
        if (port === 11434) throw new Error("probe boom");
        if (port === 1234) return "abc"; // junk models
        return ["m", 7, "", "x".repeat(300)];
      }) as never,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ port: 8080, models: ["m"] });
    const signal = hostile("aborted");
    expect(await scanSubnetBounded("10.0.0.0/16", {
      signal: signal as never, scanFn: (async () => ["m"]) as never,
    })).toHaveLength(3);
    expect(await scanSubnet("10.0.0.0/16", (async () => { throw new Error("x"); }) as never)).toEqual([]);
    expect(await scanSubnet(null as never)).toEqual([]);
    expect(await scanSubnet("10.0.0.0/16", 42 as never)).toEqual([]);
    const viaSubnet = await scanSubnet("10.0.0.0/16",
      (async (_h: string, port: number) => (port === 11434 ? ["gemma"] : null)) as never);
    expect(viaSubnet).toEqual([{ host: "10.0.0.1", port: 11434, provider: "ollama-lan", name: "Ollama", models: ["gemma"] }]);
  });

  test("buildLanConfig junk entries, __proto__ provider, no aliasing, normal identical", () => {
    expect(buildLanConfig(null as never)).toEqual({ providers: {} });
    expect(buildLanConfig([null, 42, "x"] as never)).toEqual({ providers: {} });
    const models = ["m"];
    const cfg = buildLanConfig([
      { host: "1.2.3.4", port: 11434, provider: "__proto__", name: "x", models: ["evil"] },
      { host: "evil.example/x", port: 11434, provider: "steered", name: "x", models: ["evil"] },
      { host: "1.2.3.4", port: 99_999, provider: "badport", name: "x", models: ["evil"] },
      { host: "1.2.3.4", port: 11434, provider: "empty", name: "x", models: [] },
      hostile("provider") as never,
      { host: "192.168.1.50", port: 11434, provider: "ollama-lan", name: "Ollama", models },
    ]);
    expect(Object.keys(cfg.providers)).toEqual(["ollama-lan"]);
    expect(cfg.providers["ollama-lan"]).toEqual({ baseURL: "http://192.168.1.50:11434/v1", models: ["m"] });
    models.push("injected");
    expect(cfg.providers["ollama-lan"]!.models).toEqual(["m"]);
    expect(({} as Record<string, unknown>).baseURL).toBeUndefined();
  });

  test("formatDiscovery hostile fields degrade, LAN_PORTS frozen, normal identical", () => {
    expect(formatDiscovery(null as never)).toBe("No LAN model servers found.");
    const text = formatDiscovery([hostile("host") as never]);
    expect(text).toContain("Found 1 LAN provider(s).");
    expect(formatDiscovery([
      { host: "1.2.3.4", port: 11434, provider: "ollama-lan", name: "Ollama", models: ["gemma"] },
    ])).toBe("+ 1.2.3.4:11434  Ollama     models: gemma\nFound 1 LAN provider(s). Use /models to select.");
    expect(Object.isFrozen(LAN_PORTS)).toBe(true);
    expect(LAN_PORTS.every((d) => Object.isFrozen(d))).toBe(true);
  });
});
