import { describe, expect, test } from "bun:test";
import { formatRaEnv } from "../../anubis/src/ra-env.ts";
import { formatBox, roleDisplayName, levelDisplayName, getPalette } from "../../anubis/src/ui.ts";
import { hostTag, preferLine, renderStageProgress, renderTaskComplete, renderSplash } from "../../anubis/src/tui.ts";
import { formatDiagnostics } from "../src/diagnostics.ts";
import { formatProviderReported } from "../src/usage-lanes.ts";

// W1-m residual (2026-12-22): ra-env URL renders, ui formatBox,
// diagnostics file field, formatProviderReported observedAt and tui
// renders echoed env/config/store/provider fields whole. Proven
// pre-fix on 145d734 (10K-char fields): raEnv 40,151, preferLine
// 10,050, formatBox 1,020,715 (pad amplification: 1,000 short lines +
// one 10K line = 10,035,016), stage 120,163, task-complete
// 13,004,031, diagnostics 1,065,751, provider-reported 10,041;
// hostile shapes threw, NaN/Infinity rendered as numbers. Offline
// only, no model runs.

const big = "x".repeat(10_000);

describe("env/box/tui/diag render bounds (W1-m)", () => {
  test("hostile renders are bounded and name truncation/omission", () => {
    const env = formatRaEnv({ OLLAMA_LAN_URL: big, OLLAMA_LOCAL_URL: big, OLLAMA_BASE_URL: big });
    expect(env.length).toBeLessThan(3_000);
    expect(env).toContain("[truncated in render: 10000 chars total]");
    expect(preferLine({ OLLAMA_LAN_URL: `http://${big}` }).length).toBeLessThan(500);

    const box = formatBox(big, Array(100).fill(big).join("\n"));
    expect(box.length).toBeLessThan(500_000);
    expect(box).toContain("[truncated in render:");
    const pad = formatBox("t", [...Array(1000).fill("a"), big].join("\n"));
    expect(pad.length).toBeLessThan(20_000);
    expect(pad).toContain("more lines omitted in render");

    const stage = renderStageProgress(big, big, big, { host: big, env: {} });
    expect(stage.length).toBeLessThan(10_000);
    const task = renderTaskComplete(big, Array(100).fill(big), big, {
      lane: big, intent: big, prefer: big, elapsed: big, files: big, env: {},
    });
    expect(task.length).toBeLessThan(80_000);
    expect(task).toContain("[truncated in render:");

    const diag = formatDiagnostics(
      Array(101).fill({ file: big, line: 1, severity: "error", message: big }) as never,
    );
    expect(diag.length).toBeLessThan(150_000);
    expect(diag).toContain("[file truncated in render: 10000 chars total]");

    const provider = formatProviderReported({
      providerReported: { remainingTokens: 5, observedAt: big },
    } as never)!;
    expect(provider.length).toBeLessThan(300);
    expect(provider).toContain("[truncated in render: 10000 chars total]");
  });

  test("hostile shapes render instead of throwing; non-finite never renders as a number", () => {
    expect(() => formatRaEnv({ OLLAMA_LAN_URL: 5 } as never)).not.toThrow();
    expect(() => formatRaEnv(null as never)).not.toThrow();
    expect(() => formatBox(null as never, 5 as never)).not.toThrow();
    expect(() => renderStageProgress(null as never, 5 as never, null as never)).not.toThrow();
    expect(() => renderTaskComplete(null as never, "nope" as never, null as never)).not.toThrow();
    expect(() => renderSplash(5 as never, null as never)).not.toThrow();
    expect(formatDiagnostics([null] as never)).toBe("(no diagnostics)");
    expect(formatDiagnostics(null as never)).toBe("(no diagnostics)");
    expect(formatProviderReported(null as never)).toBeNull();
    expect(
      formatProviderReported({
        providerReported: { remainingTokens: NaN, resetInMs: Infinity, observedAt: "t" },
      } as never),
    ).toBeNull();
    expect(roleDisplayName(null as never, {})).toBe("");
    expect(levelDisplayName(5 as never, {})).toBe("");
    expect(getPalette(null as never).name).toBe("Stone");
    expect(hostTag(null as never, "local")).toBe("lan");
  });

  test("crafted already-marked mega-fields do not bypass the cap", () => {
    const crafted = `${"y".repeat(100_000)}… [truncated in render: 100000 chars total]`;
    expect(formatBox(crafted, "x").length).toBeLessThan(2_000);
    expect(formatRaEnv({ OLLAMA_LAN_URL: crafted }).length).toBeLessThan(2_000);
    // Legit already-capped output stays un-re-truncated.
    const capped = `${"y".repeat(512)}… [truncated in render: 10000 chars total]`;
    expect(formatRaEnv({ OLLAMA_LAN_URL: capped })).toContain(capped);
  });

  test("normal output is unchanged", () => {
    expect(formatRaEnv({})).toContain("OLLAMA_LAN_URL=http://localhost:11434");
    expect(formatBox("Title", "Line 1\nLine 2")).toContain("│ Line 1  │");
    expect(hostTag("http://192.168.1.20:11434", "local")).toBe("20");
    expect(preferLine({})).toStartWith("RA prefer small@");
    expect(renderStageProgress("thoth", "glm-5.2", "x", { env: {} })).toContain("stage: planner");
    expect(formatDiagnostics([{ file: "a.ts", line: 1, severity: "error", message: "x" }])).toBe(
      "a.ts:1: error: x",
    );
    expect(
      formatProviderReported({
        providerReported: {
          remainingTokens: 12345, remainingRequests: 67, resetInMs: 3_600_000,
          observedAt: "2026-12-22T06:00:00Z",
        },
      } as never),
    ).toBe(
      "provider-reported: 12,345 tok left · 67 req left · resets in 1h 00m (observed 2026-12-22T06:00:00Z)",
    );
  });
});
