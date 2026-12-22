import { describe, expect, test } from "bun:test";
import { renderApprovalPrompt, type ApprovalRequest } from "../src/approvals.ts";
import { formatMcpRows, mcpDebug, type McpServerRow } from "../src/mcp-cli.ts";
import { formatProviderHealth, type ProviderHealthRow } from "../src/provider-health.ts";
import { BRAND } from "../src/brand.ts";

const big = "x".repeat(100_000);
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest =>
  ({ tool: "bash", summary: "ls -la", reason: "permission-ask", ...over });
const mcpRow = (over: Partial<McpServerRow> = {}): McpServerRow =>
  ({ name: "fs", kind: "stdio", target: "mcp-fs", tools: ["read", "write"], status: "up", ...over });
const healthRow = (over: Partial<ProviderHealthRow> = {}): ProviderHealthRow =>
  ({ provider: "p", at: new Date().toISOString(), ok: true, source: "probe", ageMs: 0, stale: false, ...over });

describe("prompt/status render bounds (W1-m)", () => {
  test("normal approval prompt byte-identical", () => {
    const lines = renderApprovalPrompt(req({ detail: "ls -la /tmp", bashPrefix: "ls" }));
    expect(lines[1]).toBe("│ tool: bash — ls -la");
    expect(lines).toContain("│   ls -la /tmp");
    expect(lines).toContain("│ always = persist bash prefix rule: ls *");
    expect(lines.join("\n")).not.toContain("truncated");
    expect(lines.join("\n")).not.toContain("omitted");
  });

  test("approval summary/tool/prefix bounded and named", () => {
    const out = renderApprovalPrompt(req({ summary: big })).join("\n");
    expect(out.length).toBeLessThan(3_000);
    expect(out).toContain("[summary truncated in approval render: 100000 chars exceeds the 2048-char cap]");
    const out2 = renderApprovalPrompt(req({ tool: big, bashPrefix: big })).join("\n");
    expect(out2.length).toBeLessThan(2_000);
    expect(out2).toContain("[tool truncated in approval render");
    expect(out2).toContain("[bash prefix truncated in approval render");
  });

  test("approval detail/diff omission named, normal counts untouched", () => {
    const detail = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    expect(renderApprovalPrompt(req({ detail })).join("\n")).toContain("94 more detail line(s) omitted in approval render");
    const diff = Array.from({ length: 100 }, (_, i) => `+ line ${i}`).join("\n");
    expect(renderApprovalPrompt(req({ diffPreview: diff })).join("\n")).toContain("76 more diff line(s) omitted in approval render");
  });

  test("normal MCP rows byte-identical", () => {
    expect(formatMcpRows([mcpRow({ version: "1.2" })])).toBe(
      `${BRAND.proseName} MCP servers\n  ✓ fs (stdio) mcp-fs\n      tools: read, write (server v1.2)`,
    );
    expect(formatMcpRows([mcpRow({ status: "down", tools: null, error: "boom" })])).toContain("down: boom — next: ra mcp debug fs");
  });

  test("MCP hostile tool list bounded and named", () => {
    const out = formatMcpRows([mcpRow({ tools: Array(1_000).fill("t".repeat(10_000)), version: big })]);
    expect(out.length).toBeLessThan(70_000);
    expect(out).toContain("[tool name truncated in MCP render: 10000 chars exceeds the 512-char cap]");
    expect(out).toContain("900 more tool(s) omitted in MCP render");
    expect(out).toContain("[version truncated in MCP render");
  });

  test("MCP rows/error/warning bounded and named", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => mcpRow({ name: `s${i}` }));
    const out = formatMcpRows(rows);
    expect(out).toContain("Showing 1000 of 10000 MCP servers (9000 more omitted in MCP render");
    const err = formatMcpRows([mcpRow({ name: big, target: big, status: "down", tools: null, error: big })]);
    expect(err.length).toBeLessThan(5_000);
    expect(err).toContain("[error truncated in MCP render");
    const warn = formatMcpRows([mcpRow({ warning: big })]);
    expect(warn).toContain("[warning truncated in MCP render");
  });

  test("mcpDebug unknown-server echo bounded", async () => {
    const out = await mcpDebug(big, {} as never, process.cwd());
    expect(out.length).toBeLessThan(1_500);
    expect(out).toContain("[server name truncated in MCP render");
  });

  test("normal provider health byte-identical", () => {
    expect(formatProviderHealth([healthRow({ model: "m1", latencyMs: 12 })])).toBe(
      "provider health (latest probe per provider/model; stale = older than 24h):\n  p/m1: OK · 0m ago · 12ms · via probe",
    );
  });

  test("provider health hostile row + rows bounded and named", () => {
    const out = formatProviderHealth([healthRow({ provider: big, model: big, ok: false, errorKind: big, detail: big })]);
    expect(out.length).toBeLessThan(5_000);
    expect(out).toContain("[detail truncated in provider-health render: 100000 chars exceeds the 2048-char cap]");
    const rows = Array.from({ length: 10_000 }, (_, i) => healthRow({ provider: `p${i}` }));
    expect(formatProviderHealth(rows)).toContain("Showing 1000 of 10000 provider-health rows (9000 more omitted");
  });

  test("already-marked text un-re-truncated; hostile shapes no crash", () => {
    const marked = `${"z".repeat(2_048)}… [summary truncated in approval render: 100000 chars exceeds the 2048-char cap]`;
    expect(renderApprovalPrompt(req({ summary: marked })).join("\n")).toContain(marked);
    expect(() => renderApprovalPrompt({ tool: 42, summary: null } as never)).not.toThrow();
    expect(() => formatMcpRows(null as never)).not.toThrow();
    expect(() => formatMcpRows([{ name: 42, tools: [null] } as never])).not.toThrow();
    expect(() => formatProviderHealth(null as never)).not.toThrow();
    expect(formatProviderHealth([])).toContain("no probe records yet");
  });
});
