import { describe, expect, test } from "bun:test";
import { formatRaHome } from "../src/ra-home.ts";

// RFC 5737 TEST-NET-1 documentation address — never a real host.
const LAN_URL = "http://192.0.2.50:11434";

describe("formatRaHome", () => {
  test("FeverBug branding + paths", () => {
    const s = formatRaHome({
      anubis: "/proj/anubis",
      global: "/Users/x/.ra",
      lastCwd: "/tmp/work",
      env: { OLLAMA_LAN_URL: LAN_URL },
    });
    expect(s.startsWith("FeverBug home")).toBe(true);
    expect(s).toContain("anubis: /proj/anubis");
    expect(s).toContain("global: /Users/x/.ra");
    expect(s).toContain("last-cwd: /tmp/work");
    expect(s).toContain("RA prefer small@50");
  });
  test("hostile getters/proxy/env degrade, never throw (W1-m)", () => {
    const boom = () => { throw new Error("boom"); };
    const s = formatRaHome({
      get anubis() { return boom(); },
      global: "/g",
      get lane() { return boom(); },
      env: { get RA_ASCII() { return boom(); }, OLLAMA_LAN_URL: LAN_URL },
    } as never);
    expect(s).toContain("anubis: \n");
    expect(s).toContain("global: /g");
    expect(s).toContain("last-cwd: (none)");
    expect(s).toContain("RA prefer small@50");
    const p = formatRaHome(new Proxy({}, { get: boom }) as never);
    expect(p.startsWith("FeverBug home")).toBe(true);
    expect(p).toContain("RA prefer small@local");
  });
});
