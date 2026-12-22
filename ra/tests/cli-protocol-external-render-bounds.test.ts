import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { formatProtocolPlanHeaderCli, formatProtocolRowsFileCli } from "../src/cli-output.ts";

const H = "x".repeat(100_000);

describe("cli protocol/external render bounds (W1-m)", () => {
  test("normal plan header + rows-file byte-identical", () => {
    expect(formatProtocolPlanHeaderCli({ runId: "protocol-plan-tb-seed1", lane: "mock", seed: 1, manifestSha: "abcdef0123456789" }))
      .toBe("Protocol plan protocol-plan-tb-seed1 · lane mock (NOT live) · seed 1 · manifest abcdef012345…");
    expect(formatProtocolRowsFileCli({ rows: 12, path: "/tmp/rows.jsonl", bytes: 3456, sha256: "0123456789abcdef", overwrote: false }))
      .toBe("rows: 12 JSONL row(s) -> /tmp/rows.jsonl (3456 bytes, sha256 0123456789ab…)");
    expect(formatProtocolRowsFileCli({ rows: 1, path: "r.jsonl", bytes: 9, sha256: "ab", overwrote: true }))
      .toBe("rows: 1 JSONL row(s) -> r.jsonl (9 bytes, sha256 ab…, overwrote via --force)");
  });

  test("hostile header/rows-file fields capped with named truncation", () => {
    const head = formatProtocolPlanHeaderCli({ runId: H, lane: H, seed: H, manifestSha: H });
    expect(head.length).toBeLessThan(2_500);
    expect(head).toContain("runId truncated in bench protocol render: 100000 chars exceeds the 512-char cap");
    expect(head).toContain("seed truncated in bench protocol render: 100000 chars exceeds the 512-char cap");
    const rows = formatProtocolRowsFileCli({ rows: 3, path: H, bytes: 4, sha256: H, overwrote: true });
    expect(rows.length).toBeLessThan(2_500);
    expect(rows).toContain("path truncated in bench protocol render: 100000 chars exceeds the 2048-char cap");
  });

  test("hostile shapes render instead of throwing", () => {
    expect(() => formatProtocolPlanHeaderCli(null)).not.toThrow();
    expect(() => formatProtocolRowsFileCli(undefined)).not.toThrow();
    expect(formatProtocolRowsFileCli({ rows: "x", path: null, bytes: NaN, sha256: null }))
      .toBe("rows: 0 JSONL row(s) ->  (0 bytes, sha256 …)");
  });

  test("cli.ts wiring: header/rows/echoes/catches go through bounds (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("formatProtocolPlanHeaderCli(manifest)");
    expect(cli).toContain("formatProtocolRowsFileCli(rowsFile)");
    expect(cli).toContain('boundCliText(psub, "subcommand", "bench protocol")');
    expect(cli).toContain('boundCliText(id, "arm", "bench protocol")');
    for (const surface of ["bench external-bar", "bench protocol", "bench", "bench external"]) {
      expect(cli).toContain(`boundCliText(e instanceof Error ? e.message : e, "error", "${surface}", CLI_PROSE_MAX)`);
    }
    expect(cli).not.toContain("Protocol plan ${manifest.runId}");
    expect(cli).not.toContain("-> ${rowsFile.path}");
    expect(cli).not.toContain("unknown subcommand '${psub}'");
    expect(cli).not.toContain("unknown arm '${id}'");
    expect(cli).not.toContain("ra bench external-bar: ${String(e");
    expect(cli).not.toContain("ra bench protocol: ${String(e");
    expect(cli).not.toContain("ra bench external: ${String(e");
  });
});
