import { describe, expect, test } from "bun:test";
import { APP_NAME, renderSplash, renderTaskComplete, renderStageProgress, hostTag, preferLine, lanTagFromEnv } from "../src/tui.ts";

// RFC 5737 TEST-NET-1 documentation address — never a real host.
const LAN_URL = "http://192.0.2.50:11434";

describe("FeverBug TUI branding (P12.5 slice 5)", () => {
  test("APP_NAME is FeverBug (BRAND registry prose name)", async () => {
    const { BRAND } = await import("../../ra/src/brand.ts");
    expect(APP_NAME).toBe(BRAND.proseName);
    expect(APP_NAME).toBe("FeverBug");
  });

  test("splash shows FEVERBUG, no Relic Agent", () => {
    const splash = renderSplash(undefined, {});
    expect(splash).toContain("FEVERBUG");
    expect(splash).toContain("FeverBug TUI");
    expect(splash).not.toContain("Relic Agent");
  });

  test("splash shows prefer policy", () => {
    expect(renderSplash()).toContain("RA prefer small@");
  });

  test("splash accepts theme override", () => {
    const splash = renderSplash("pharaonic");
    expect(splash).toContain("theme: Pharaonic");
  });

  test("splash shows version", async () => {
    const { RA_VERSION } = await import("../src/version.ts");
    expect(renderSplash()).toContain(RA_VERSION);
  });

  test("task complete banner shows FeverBug", () => {
    const done = renderTaskComplete("fix bug", ["thoth", "ptah"], "summary");
    expect(done).toContain("FeverBug ✓ done");
    expect(done).toContain("FeverBug dev cycle complete.");
  });

  test("task complete embeds lane/prefer/intent", () => {
    const done = renderTaskComplete("write hello", ["thoth", "ptah"], "ok", {
      lane: "RA lane thoth@50 → ptah@cloud",
      intent: "RA intent code",
      prefer: "RA prefer small@50 → big@cloud",
      elapsed: "elapsed: 6.2s",
      files: "files: 1",
    });
    expect(done).toContain("FeverBug ✓ done");
    expect(done).toContain("RA lane thoth@50");
    expect(done).toContain("RA intent code");
    expect(done).toContain("RA prefer small@50");
    expect(done).toContain("elapsed: 6.2s");
    expect(done).toContain("files: 1");
  });

  test("stage progress tags small/LAN vs BIG/cloud", () => {
    expect(renderStageProgress("thoth", "qwen3.8:latest", "plan")).toContain("small/LAN");
    expect(renderStageProgress("ptah", "glm-5.2", "code")).toContain("BIG/cloud");
    expect(renderStageProgress("maat", "gemma:latest", "ok")).toContain("small/LAN");
  });

  test("stage progress includes host @LAN / @cloud", () => {
    expect(renderStageProgress("thoth", "qwen3.8:latest", "plan", { host: "50" })).toContain("@50");
    expect(renderStageProgress("ptah", "glm-5.2", "code", { host: "cloud" })).toContain("@cloud");
  });

  test("stage progress includes took ms", () => {
    expect(renderStageProgress("thoth", "qwen3.8:latest", "plan", { host: "50", ms: 42 })).toContain("took 42ms");
  });

  test("hostTag maps URLs to last octet / local / cloud", () => {
    expect(hostTag(LAN_URL + "/v1", "local")).toBe("50");
    expect(hostTag("http://localhost:11434/v1", "local")).toBe("local");
    expect(hostTag("http://127.0.0.1:11434", "local")).toBe("local");
    expect(hostTag("https://ollama.com/v1", "cloud")).toBe("cloud");
    expect(hostTag("http://myserver:11434", "local")).toBe("myserver");
  });

  test("preferLine derives the host tag from OLLAMA_LAN_URL", () => {
    expect(preferLine({ OLLAMA_LAN_URL: LAN_URL })).toContain("RA prefer small@50 → big@cloud");
    expect(preferLine({ OLLAMA_LAN_URL: "http://localhost:11434" })).toContain("small@local");
  });

  // W1-m entry bounds (2026-12-24): hostile getters/Proxy on env,
  // opts, meta and stages raw-threw out of every render entry.
  test("hostile env/opts/meta/stages degrade, never throw", () => {
    const getter = (key: string) => {
      const o: Record<string, unknown> = {};
      Object.defineProperty(o, key, { get() { throw new Error("boom"); } });
      return o as never;
    };
    const proxy = new Proxy({}, { get() { throw new Error("proxy"); } }) as never;
    expect(preferLine(getter("RA_ASCII"))).toContain("RA prefer small@local");
    expect(preferLine(proxy)).toContain("RA prefer small@local");
    expect(preferLine(null as never)).toContain("RA prefer small@local");
    expect(lanTagFromEnv(getter("OLLAMA_LAN_URL"))).toBe("local");
    expect(lanTagFromEnv(proxy)).toBe("local");
    expect(renderSplash(undefined, getter("RA_EGYPTIAN"))).toContain("FEVERBUG");
    expect(renderSplash(undefined, proxy)).toContain("FEVERBUG");
    expect(renderStageProgress("s", "m", "p", getter("host"))).toContain("stage: s");
    expect(renderStageProgress("s", "m", "p", getter("ms"))).not.toContain("took");
    expect(renderStageProgress("s", "m", "p", proxy)).toContain("stage: s");
    expect(renderTaskComplete("t", ["a"], "s", getter("lane"))).toContain("task: t");
    expect(renderTaskComplete("t", ["a"], "s", proxy)).toContain("task: t");
    const stages: unknown[] = ["a"];
    Object.defineProperty(stages, "0", { get() { throw new Error("elem"); } });
    expect(renderTaskComplete("t", stages as string[], "s")).toContain("task: t");
    const lenProxy = new Proxy(["a"], {
      get(t, prop) { if (prop === "length") throw new Error("len"); return Reflect.get(t, prop); },
    });
    expect(renderTaskComplete("t", lenProxy, "s")).toContain("task: t");
    // Unreadable env value reads as absent, readable neighbours survive.
    const mixed: Record<string, unknown> = { OLLAMA_LAN_URL: LAN_URL };
    Object.defineProperty(mixed, "RA_ASCII", { get() { throw new Error("boom"); } });
    expect(preferLine(mixed as never)).toContain("small@50");
  });

  test("stage ms: negative/absurd elapsed omitted, sane kept", () => {
    for (const ms of [-5, Number.NaN, Number.POSITIVE_INFINITY, 1e21]) {
      expect(renderStageProgress("s", "m", "p", { ms })).not.toContain("took");
    }
    expect(renderStageProgress("s", "m", "p", { ms: 0 })).toContain("took 0ms");
  });
});
