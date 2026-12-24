import { describe, expect, test } from "bun:test";
import { formatRaModels } from "../src/models-list.ts";

describe("formatRaModels", () => {
  test("header always FeverBug models even when probes fail", async () => {
    const s = await formatRaModels(
      { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" },
      {
        OLLAMA_LAN_URL: "http://127.0.0.1:1",
        OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
      },
    );
    expect(s.startsWith("FeverBug models")).toBe(true);
    expect(s).toContain("config BIG:");
    expect(s).toContain("qwen3.8:latest");
    expect(s).toContain("glm-5.2");
  });

  const dead = {
    OLLAMA_LAN_URL: "http://127.0.0.1:1",
    OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
    RA_LOCAL_ONLY: "1",
  };

  test("normal dead-endpoint output byte-identical pin", async () => {
    const s = await formatRaModels(
      { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" },
      dead,
    );
    expect(s).toBe([
      "FeverBug models",
      "config BIG: ollama-cloud/glm-5.2",
      "config small: ollama-lan/qwen3.8:latest",
      "small probe failed: ProviderError: No reachable small Ollama (tried OLLAMA_LAN_URL and localhost)",
      "BIG @cloud: (OLLAMA_API_KEY unset)",
      "RA prefer small@? → big@down",
    ].join("\n"));
  });

  test("hostile cfg/env getters read as unset, never throw", async () => {
    const cfg = {};
    Object.defineProperty(cfg, "model", { get() { throw new Error("cfg boom"); } });
    Object.defineProperty(cfg, "small_model", { get() { throw new Error("cfg boom"); } });
    const env: Record<string, unknown> = { ...dead };
    Object.defineProperty(env, "OLLAMA_API_KEY", { get() { throw new Error("env boom"); } });
    const s = await formatRaModels(cfg as never, env as never);
    expect(s).toContain("config BIG: (unset)");
    expect(s).toContain("config small: (unset)");
    expect(s).toContain("BIG @cloud: (OLLAMA_API_KEY unset)");
    expect(s).toContain("big@down");
  });

  test("hostile thrown error renders unknown, never throws", async () => {
    const env: Record<string, unknown> = { RA_LOCAL_ONLY: "1" };
    Object.defineProperty(env, "OLLAMA_LAN_URL", {
      get() { throw { toString() { throw new Error("err boom"); } }; },
    });
    const s = await formatRaModels({ model: "a/b" }, env as never);
    expect(s).toContain("small probe failed: unknown error");
  });

  test("non-string small_model does not corrupt a successful probe", async () => {
    const srv = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: () => Response.json({ models: [{ name: "qwen3.8:latest" }] }),
    });
    try {
      const live = {
        OLLAMA_LAN_URL: `http://127.0.0.1:${srv.port}`,
        OLLAMA_LOCAL_URL: `http://127.0.0.1:${srv.port}`,
        RA_LOCAL_ONLY: "1",
      };
      const normal = await formatRaModels(
        { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" }, live);
      expect(normal).toBe([
        "FeverBug models",
        "config BIG: ollama-cloud/glm-5.2",
        "config small: ollama-lan/qwen3.8:latest",
        "small @local (1): qwen3.8:latest",
        "  notable: qwen3.8:latest",
        "BIG @cloud: (OLLAMA_API_KEY unset)",
        "RA prefer small@local → big@down",
      ].join("\n"));
      for (const junk of [42, Symbol("x"), { includes() { throw new Error("boom"); } }]) {
        const s = await formatRaModels({ model: "a/b", small_model: junk } as never, live);
        expect(s).toContain("config small: (unset)");
        expect(s).toContain("small @local (1): qwen3.8:latest");
        expect(s).not.toContain("small probe failed");
      }
    } finally {
      srv.stop(true);
    }
  });
});
