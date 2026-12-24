// tests/setup-entry-bounds.test.ts — W1-m anubis setup.ts entry
// bounds. Pre-fix live at 0d2da23: scanLocalTargets null/hostile
// env threw, junk/rejecting scanFn killed discovery, junk models
// passed through, huge/non-http LAN URLs became probe targets;
// deriveSubnet null/junk/hostile threw, 999-octet address derived
// an invalid subnet; scanProgressLine null/hostile threw, NaN
// rendered; pickDefaults null/junk/hostile threw, junk status
// types returned as lanes, 100k model name picked whole;
// saveSetupChoice junk lanes written into ra.json, cloudKey
// newlines injected extra .env lines, junk existing provider
// shapes threw or char-spread; setupResult null/junk threw,
// models aliased the caller's array.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deriveSubnet, foundContextLine, pickDefaults, saveSetupChoice,
  scanLanTargets, scanLocalTargets, scanProgressLine, setupResult,
  type SetupFound,
} from "../../anubis/src/setup.ts";

const boom = () => { throw new Error("boom"); };
const hostile = (key: string) => Object.defineProperty({}, key, { get: boom });
const F = (over: Partial<SetupFound> = {}): SetupFound => ({
  host: "127.0.0.1", port: 11434, provider: "ollama-lan", name: "Ollama",
  models: ["qwen3:4b"], ms: 10, ...over,
});
const tmp = () => mkdtempSync(join(tmpdir(), "ra-setup-bounds-"));

describe("setup entry bounds", () => {
  test("scanLocal junk env/scanFn/models degrade, normal identical", async () => {
    expect((await scanLocalTargets(null as never, async () => ["m"])).found).toHaveLength(3);
    expect((await scanLocalTargets(hostile("OLLAMA_LAN_URL") as never, async () => ["m"])).found).toHaveLength(3);
    expect((await scanLocalTargets({}, 42 as never)).found).toEqual([]);
    expect((await scanLocalTargets({}, async () => { throw new Error("x"); })).found).toEqual([]);
    expect((await scanLocalTargets({}, async () => "abc" as never)).found).toEqual([]);
    const junk = await scanLocalTargets({}, async () => ["m", 7, "", "x".repeat(300)] as never);
    expect(junk.found[0]?.models).toEqual(["m"]);
    const normal = await scanLocalTargets({ OLLAMA_LAN_URL: "http://192.168.1.50:11434" },
      async (_h, port) => (port === 11434 ? ["qwen3:4b"] : null));
    expect(normal.targets.at(-1)).toMatchObject({ host: "192.168.1.50", port: 11434 });
    expect(normal.found.map((f) => f.host)).toEqual(["127.0.0.1", "192.168.1.50"]);
  });

  test("configured LAN URL gated: scheme/host/length, never steered", async () => {
    const probed: Array<[string, number]> = [];
    const scan = async (h: string, p: number) => { probed.push([h, p]); return ["m"]; };
    for (const url of ["file:///etc/passwd", "ftp://192.168.1.9:21", "http://999.1.1.9:11434",
      "http://192.168.1.9:11434/" + "x".repeat(100_000), 42, "not a url"]) {
      const res = await scanLocalTargets({ OLLAMA_LAN_URL: url } as never, scan);
      expect(res.targets).toHaveLength(3);
    }
    expect(probed.every(([h]) => h === "127.0.0.1")).toBe(true);
    const v6 = await scanLocalTargets({ OLLAMA_LAN_URL: "http://[::1]:11434" }, scan);
    expect(v6.targets.at(-1)).toMatchObject({ host: "[::1]", port: 11434 });
  });

  test("deriveSubnet junk/hostile/octet bounds, normal identical", () => {
    expect(deriveSubnet(null as never)).toBeNull();
    expect(deriveSubnet({ eth0: "x", eth1: [null, 42] } as never)).toBeNull();
    expect(deriveSubnet(hostile("eth0") as never)).toBeNull();
    expect(deriveSubnet({ eth0: [hostile("family")] } as never)).toBeNull();
    expect(deriveSubnet({ eth0: [{ family: "IPv4", internal: false, address: "999.1.1.5" }] } as never)).toBeNull();
    expect(deriveSubnet({ eth0: [{ family: "IPv4", internal: true, address: "192.168.1.5" }] } as never)).toBeNull();
    expect(deriveSubnet({ eth0: [{ family: "IPv4", internal: false, address: "192.168.1.5" }] } as never))
      .toBe("192.168.1.0/24");
  });

  test("scanLan/progress junk degrade, normal identical", async () => {
    expect((await scanLanTargets(42 as never)).skippedReason).toContain("No local network");
    const res = await scanLanTargets("10.0.0.0/16", boom as never, async () => ["m"]);
    expect(res.found).toHaveLength(3);
    expect(scanProgressLine("192.168.1.0/24", { probed: 10, total: 254, found: 1, elapsedMs: 1500 }))
      .toBe("Scanning 192.168.1.0/24 … 10/254 hosts · 1 found · 1.5s");
    expect(scanProgressLine("s", null as never)).toBe("Scanning s … 0/0 hosts · 0 found · 0.0s");
    expect(scanProgressLine("x".repeat(10_000), hostile("probed") as never).length).toBeLessThan(300);
    expect(scanProgressLine("s", { probed: NaN, total: Infinity, found: -1, elapsedMs: NaN }))
      .toBe("Scanning s … 0/0 hosts · 0 found · 0.0s");
    expect(foundContextLine(null as never, 42 as never)).toBe("ctx 8K·default");
  });

  test("pickDefaults junk/hostile/huge degrade, normal identical", () => {
    expect(pickDefaults(null as never, null as never)).toEqual({ small: undefined, big: undefined });
    expect(pickDefaults([null, 42, F({ models: "abc" as never })], {}).small).toBeUndefined();
    expect(pickDefaults([], hostile("currentSmallOk") as never).small).toBeUndefined();
    expect(pickDefaults([hostile("models") as never], {}).small).toBeUndefined();
    expect(pickDefaults([], { currentSmallOk: "yes", small_model: 42, currentBigOk: 1, model: {} } as never))
      .toEqual({ small: undefined, big: undefined });
    expect(pickDefaults([F({ provider: 42 as never })], {}).small).toBeUndefined();
    expect(pickDefaults([F({ models: ["qwen3" + "x".repeat(100_000)] })], {}).small).toBeUndefined();
    expect(pickDefaults([F()], { small_model: "ollama-lan/qwen3:4b", model: "ollama-cloud/glm-5.2", currentSmallOk: true, currentBigOk: true }))
      .toEqual({ small: "ollama-lan/qwen3:4b", big: "ollama-cloud/glm-5.2" });
    expect(pickDefaults([F()], {}).small).toBe("ollama-lan/qwen3:4b");
  });

  test("save/result junk refused or dropped, no .env injection, normal identical", () => {
    expect(() => saveSetupChoice(null as never)).toThrow(/root must be/);
    expect(() => saveSetupChoice({ root: 42, found: [] } as never)).toThrow(/root must be/);
    const root = tmp();
    try {
      expect(() => saveSetupChoice({ root, found: [], cloudKey: "abc\nINJECTED=1" }))
        .toThrow(/cloud key refused/);
      expect(existsSync(join(root, "ra.json"))).toBe(false); // refused before any write
      expect(existsSync(join(root, ".env"))).toBe(false);
      expect(() => saveSetupChoice({ root, found: [], cloudKey: 42 } as never)).toThrow(/cloud key refused/);
      // junk lanes never land in ra.json; junk provider shapes repaired
      writeFileSync(join(root, "ra.json"), JSON.stringify({ provider: "junk" }));
      saveSetupChoice({ root, found: [F()], small: 42, big: {}, cloudKey: "sk-test-1" } as never);
      const saved = JSON.parse(readFileSync(join(root, "ra.json"), "utf-8"));
      expect(saved.small_model).toBeUndefined();
      expect(saved.model).toBeUndefined();
      expect(saved.provider["ollama-lan"].baseURL).toBe("http://127.0.0.1:11434/v1");
      expect(saved.provider["ollama-cloud"].options.apiKey).toBe("{env:OLLAMA_API_KEY}");
      expect(readFileSync(join(root, ".env"), "utf-8")).toBe("OLLAMA_API_KEY=sk-test-1\n");
      // normal save identical
      const root2 = tmp();
      try {
        saveSetupChoice({ root: root2, found: [F()], small: "ollama-lan/qwen3:4b" });
        const s2 = JSON.parse(readFileSync(join(root2, "ra.json"), "utf-8"));
        expect(s2.small_model).toBe("ollama-lan/qwen3:4b");
        expect(s2.provider["ollama-lan"].models).toEqual(["qwen3:4b"]);
      } finally { rmSync(root2, { recursive: true, force: true }); }
    } finally { rmSync(root, { recursive: true, force: true }); }
    // setupResult: junk drops, no aliasing, normal identical
    expect(setupResult(null as never)).toMatchObject({ ok: false, found: [] });
    const models = ["m"];
    const r = setupResult({ ok: true, small: "ollama-lan/m", found: [F({ models })], warnings: ["w", 7] as never });
    models.push("injected");
    expect(r.found[0]?.models).toEqual(["m"]);
    expect(r.warnings).toEqual(["w"]);
    expect(r).toMatchObject({ ok: true, small: "ollama-lan/m" });
    expect(setupResult({ ok: true, found: [], warnings: "x" as never }).warnings).toBeUndefined();
  });
});
