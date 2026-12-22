import { describe, expect, test } from "bun:test";
import { formatCost, formatReport, formatSessionUsage } from "../src/cost.ts";
import { formatPings } from "../src/ping.ts";
import { formatDiscovery } from "../src/lan.ts";
import { formatValidationErrors } from "../src/validation.ts";
import { formatLanes } from "../src/lanes.ts";
import { formatContext } from "../src/context-limits.ts";
import { formatEndpointFailure } from "../src/endpoint-errors.ts";
import { formatProfile } from "../src/profiles.ts";
import { formatProviders } from "../src/capability.ts";
import { formatAssignments } from "../src/router.ts";
import { formatRaHome } from "../src/ra-home.ts";
import { formatRaStatus } from "../src/ra-status.ts";
import { capRenderField, capRenderList } from "../src/truncate.ts";

// W1-m residual (2026-12-22): anubis cost/providers/context/endpoint/
// discovery/lanes/pings/quota/validation renders echoed config/store/
// provider fields whole, rows uncapped. Proven pre-fix (10K-char fields
// x 100 rows): discovery 102,021,449 chars, assignments 3,020,379,
// pings 3,001,145, session usage 2,003,119, validation 2,001,125,
// report 1,002,819; hostile shapes threw. Offline only, no model runs.

process.env.RA_QUOTA_PATH = "/tmp/ra-provider-ops-render-bounds-quota.json";
const big = "x".repeat(10_000);
const rows = <T>(make: () => T, n = 100): T[] => Array.from({ length: n }, make);

describe("provider/ops render bounds (W1-m)", () => {
  test("hostile renders are bounded and name truncation/omission", () => {
    const report = formatReport(rows(() => ({ model: big, inputTokens: 1, outputTokens: 2, cost: 1 })) as never, 0);
    expect(report.length).toBeLessThan(70_000);
    expect(report).toContain("[truncated in render: 10000 chars total]");
    expect(report).toContain("TOTAL: $100.000000"); // total over ALL rows

    const session = formatSessionUsage(rows(() => ({ session: big, model: big, inputTokens: 1, outputTokens: 2, cost: 1 })) as never, 0);
    expect(session.length).toBeLessThan(130_000);
    expect(session).toContain("TOTAL: $100.000000");

    const pings = formatPings(rows(() => ({ name: big, url: big, ok: false, ms: 1, error: big })) as never);
    expect(pings.length).toBeLessThan(200_000);
    expect(pings).toContain("RA prefer small@down");

    const discovery = formatDiscovery(
      rows(() => ({ host: big, port: 11434, provider: big, name: big, models: Array(100).fill(big) })) as never,
    );
    expect(discovery.length).toBeLessThan(900_000);
    expect(discovery).toContain("Found 100 LAN provider(s)");
    expect(discovery).toContain("[+75 more omitted in render]");

    const validation = formatValidationErrors({
      valid: false,
      errors: rows(() => ({ field: big, message: big, severity: "error" as const })),
    });
    expect(validation.length).toBeLessThan(130_000);

    const assignments = formatAssignments(rows(() => ({ role: big, model: big, source: big })) as never, {});
    expect(assignments.length).toBeLessThan(120_000);

    expect(formatLanes({ model: big, small_model: big }, { OLLAMA_LAN_URL: big, OLLAMA_LOCAL_URL: big }).length)
      .toBeLessThan(5_000);
    expect(formatContext({ windowTokens: 1e308, source: big } as never).length).toBeLessThan(500);
    expect(formatEndpointFailure({ class: big, message: big, action: big, detail: big } as never).length)
      .toBeLessThan(3_000);
    expect(formatProfile(big).length).toBeLessThan(1_500);
    expect(formatRaHome({ anubis: big, global: big, lastCwd: big, lane: big, intent: big, env: {} }).length)
      .toBeLessThan(10_000);
    expect(formatRaStatus({ cwd: big, profile: big, model: big, small: big, last: null, usage: big }).length)
      .toBeLessThan(20_000);
    expect(formatProviders({ model: big, small_model: big } as never, {}).length).toBeLessThan(10_000);
  });

  test("row caps name the omitted count; totals stay over all rows", () => {
    const report = formatReport(
      rows(() => ({ model: "m", inputTokens: 1, outputTokens: 1, cost: 2 }), 150) as never, 0,
    );
    expect(report).toContain("[+50 more models omitted in render]");
    expect(report).toContain("TOTAL: $300.000000");
    const discovery = formatDiscovery(
      rows(() => ({ host: "h", port: 1, provider: "p", name: "n", models: ["a"] }), 150) as never,
    );
    expect(discovery).toContain("[+50 more hosts omitted in render]");
    expect(discovery).toContain("Found 150 LAN provider(s)");
  });

  test("hostile shapes render instead of throwing", () => {
    expect(formatReport(null as never)).toBe("No usage recorded.");
    expect(formatSessionUsage(undefined as never)).toBe("No usage recorded.");
    expect(formatPings(null as never)).toContain("RA prefer");
    expect(formatDiscovery(null as never)).toBe("No LAN model servers found.");
    expect(formatValidationErrors(null as never)).toBe("");
    expect(formatContext(null as never)).toContain("ctx 0");
    expect(formatEndpointFailure(null as never)).toContain("Action:");
    expect(formatLanes(null as never, null as never)).toContain("lanes");
    expect(formatAssignments(null as never, null as never)).toContain("ROLE");
    expect(formatRaHome(null as never)).toContain("home");
    expect(formatRaStatus(null as never)).toContain("status");
    expect(formatProviders(null as never, null as never)).toContain("providers");
    expect(formatProviders({ provider: { x: null, y: { models: null } }, model: 42 } as never, {})).toContain("providers");
    expect(formatCost(null as never, Number.NaN)).toBe("cost unknown");
    expect(formatCost("x/y", Number.POSITIVE_INFINITY)).toBe("cost unknown");
  });

  test("normal output is unchanged; already-marked text is not re-truncated", () => {
    expect(formatReport([{ model: "openai/gpt-x", inputTokens: 10, outputTokens: 5, cost: 0.001234 }], 0))
      .toContain("openai/gpt-x: 10 in / 5 out — $0.001234");
    expect(formatContext({ windowTokens: 131072, source: "table" })).toBe("ctx 128K·table");
    expect(formatDiscovery([{ host: "192.168.1.9", port: 11434, provider: "ollama-lan", name: "Ollama", models: ["a", "b"] }]))
      .toContain("+ 192.168.1.9:11434  Ollama     models: a, b");
    const marked = `${"y".repeat(600)}… [truncated in render: 10000 chars total]`;
    expect(capRenderField(marked)).toBe(marked);
    expect(capRenderList(["a", "b"], ", ")).toBe("a, b");
    expect(capRenderField("short")).toBe("short");
  });
});
