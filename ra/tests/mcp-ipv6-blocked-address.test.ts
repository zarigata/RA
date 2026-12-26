// MCP Inspector 2.21 follow-up (ROADMAP meta queue 2026-12-26): IPv6
// blocked-address completeness for the MCP SSRF guard. Probe pre-fix:
// embedded-IPv4 forms in hex (::7f00:1, NAT64/6to4 metadata embeds,
// ::ffff:0:… translated), site-local, multicast, discard, Teredo,
// documentation/benchmarking/ORCHID and SRv6 ranges all classified
// PUBLIC, so a public MCP endpoint could redirect into them. Now a real
// group parser classifies: embedded forms defer to the embedded IPv4
// (public embeds stay public), IANA non-global specials are private,
// and everything outside global unicast 2000::/3 fails closed.
import { describe, expect, test } from "bun:test";
import { assertMcpHopAllowed, classifyMcpHost } from "../src/mcp.ts";

const cls = (h: string) => classifyMcpHost(`http://[${h}]/`);

describe("IPv6 blocked-address completeness", () => {
  test("embedded private IPv4 cannot dress as public (hex forms)", () => {
    for (const h of [
      "::7f00:1", // compatible loopback
      "::a00:1", // compatible 10.0.0.1
      "::a9fe:a9fe", // compatible metadata 169.254.169.254
      "::ffff:7f00:1", // mapped loopback
      "::ffff:0:7f00:1", // translated loopback
      "::ffff:0:a9fe:a9fe", // translated metadata
      "64:ff9b::7f00:1", // NAT64 well-known loopback
      "64:ff9b::a9fe:a9fe", // NAT64 metadata
      "64:ff9b:1::7f00:1", // NAT64 local-use
      "2002:7f00:1::1", // 6to4 loopback
      "2002:a9fe:a9fe::1", // 6to4 metadata
      "2002:c0a8:101::1", // 6to4 192.168.1.1
    ]) expect(cls(h), h).toBe("private");
  });

  test("non-global special ranges are private", () => {
    for (const h of [
      "::", "::1", "fe80::1", "febf::1", "fec0::1", "fc00::1", "fd00::1",
      "ff02::1", "100::1", "5f00::1", "2001::1", // Teredo 2001::/32
      "2001:0:4136:e378:8000:63bf:3fff:fdd2", // Teredo, obfuscated client
      "2001:2::1", // benchmarking
      "2001:db8::1", "3fff::1", // documentation
      "2001:10::1", "2001:20::1", "2001:2f::1", // ORCHID / ORCHIDv2
      "2001:1::1", "2001:1::2", // PCP / TURN anycast
      "4000::1", // unallocated, outside 2000::/3
    ]) expect(cls(h), h).toBe("private");
  });

  test("public IPv6 and public embeds stay public", () => {
    for (const h of [
      "2606:4700:4700::1111", "2001:4860:4860::8888", "2001:3::1",
      "2001:4:112::1", "2001:30::1", "3fff:1000::1",
      "::808:808", "::ffff:808:808", "::ffff:0:808:808",
      "64:ff9b::808:808", "2002:808:808::1",
    ]) expect(cls(h), h).toBe("public");
  });

  test("public->embedded-private hop refused by name; configured stays allowed", () => {
    expect(() => assertMcpHopAllowed("https://mcp.example.com/", "http://[64:ff9b::a9fe:a9fe]/"))
      .toThrow(/SSRF guard.*public->private/);
    expect(() => assertMcpHopAllowed("https://mcp.example.com/", "http://[::7f00:1]:11434/"))
      .toThrow(/SSRF guard/);
    expect(() => assertMcpHopAllowed("http://[::1]:9000/", "http://[::1]:9001/")).not.toThrow();
    expect(() => assertMcpHopAllowed("https://a.example.com/", "https://[2606:4700::1]/")).not.toThrow();
  });

  test("zone ids and malformed literals are invalid, never public", () => {
    expect(cls("fe80::1%25eth0")).toBe("invalid");
    expect(classifyMcpHost("http://[::ffff:999.1.1.1]/")).toBe("invalid");
    expect(classifyMcpHost("http://[12345::]/")).toBe("invalid");
  });
});
