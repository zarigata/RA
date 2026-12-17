import { describe, expect, test } from "bun:test";
import { formatSelfcheck } from "../src/selfcheck.ts";

describe("formatSelfcheck", () => {
  test("returns FeverBug TUI branding even when endpoints are down", async () => {
    const { ok, text } = await formatSelfcheck(
      { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest" },
      {
        OLLAMA_LAN_URL: "http://127.0.0.1:1",
        OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
      },
    );
    expect(ok).toBe(false);
    expect(text).toContain("FeverBug TUI");
    expect(text).toContain("FeverBug ping");
    expect(text).toContain("FeverBug lanes");
    expect(text).toContain("FeverBug models");
    expect(text).toContain("FeverBug which");
    expect(text).toContain("FeverBug selfcheck FAIL");
  });
});
