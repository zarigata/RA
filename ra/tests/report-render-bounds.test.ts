import { describe, expect, test } from "bun:test";
import { formatPermissions } from "../src/permissions-view.ts";
import { formatSmokeReport } from "../src/harness/smoke.ts";
import { formatScanReport } from "../src/security/secret-scan.ts";
import { formatConfigShow, formatConfigPath, formatConfigValidate } from "../src/config-cli.ts";

const big = "x".repeat(100_000);
const marked = `${"y".repeat(512)}… [bash prefix truncated in render: 100000 chars exceeds the 512-char cap]`;

describe("report render bounds (W1-m)", () => {
  test("normal permissions byte-identical shape, no markers", () => {
    const out = formatPermissions({ permission: { mode: "ask", tool: { bash: "allow" }, bashPrefixes: ["ls", "git status"] } } as never, "/tmp/ra.json");
    expect(out).toContain("mode: ask (");
    expect(out).toContain("persisted bash prefixes (always-allow): ls *, git status *");
    expect(out).toContain("config /tmp/ra.json");
    expect(out).not.toContain("truncated");
    expect(out).not.toContain("omitted");
  });
  test("permissions hostile prefixes/fields/path bounded + named", () => {
    const cfg = { permission: { mode: big, tool: { bash: "allow" }, bashPrefixes: Array(1000).fill(big) }, edit_review: big, sandbox: { mode: big, network: big } } as never;
    const out = formatPermissions(cfg, big);
    expect(out.length).toBeLessThan(70_000);
    expect(out).toContain("[bash prefix truncated in render: 100000 chars exceeds the 512-char cap]");
    expect(out).toContain("900 more bash prefix(es) omitted in render (100-item cap)");
    expect(out).toContain("[mode truncated in render");
    expect(out).toContain("[config path truncated in render");
  });
  test("permissions already-marked prefix not re-truncated; hostile shapes no crash", () => {
    const out = formatPermissions({ permission: { bashPrefixes: [marked] } } as never, "/tmp/ra.json");
    expect(out).toContain(`${marked} *`);
    expect(() => formatPermissions(null as never, null as never)).not.toThrow();
    expect(() => formatPermissions({ permission: { bashPrefixes: [1, null, {}] } } as never, "/x")).not.toThrow();
  });

  test("normal smoke byte-identical shape", () => {
    const out = formatSmokeReport({ generatedAt: "", ok: false, totals: { profiles: 1, checks: 2, passed: 1, failed: 1 }, profiles: [{ id: "p1", checks: 2, passed: 1, failed: 1, failures: ["schema: bad"] }] } as never);
    expect(out).toContain("✗ p1");
    expect(out).toContain("      schema: bad");
    expect(out).not.toContain("truncated");
    expect(out).not.toContain("omitted");
  });
  test("smoke hostile id/failures/rows bounded + named", () => {
    const one = formatSmokeReport({ ok: false, totals: { profiles: 1, checks: 1, passed: 0, failed: 1 }, profiles: [{ id: big, checks: 1, passed: 0, failed: 1, failures: [big] }] } as never);
    expect(one.length).toBeLessThan(3_500);
    expect(one).toContain("[profile id truncated in render");
    expect(one).toContain("[failure truncated in render");
    const many = formatSmokeReport({ ok: false, totals: { profiles: 5000, checks: 5000, passed: 0, failed: 5000 }, profiles: Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, checks: 1, passed: 0, failed: 200, failures: Array(200).fill("f") })) } as never);
    expect(many).toContain("4000 more profile row(s) omitted in render (1000-row cap)");
    expect(many).toContain("100 more failure(s) omitted in render (100-item cap)");
    expect(() => formatSmokeReport(null as never)).not.toThrow();
    expect(() => formatSmokeReport({ profiles: [null, { failures: "no" }] } as never)).not.toThrow();
  });

  const finding = (over: object = {}) => ({ classification: "suspected-real", class: "provider-key", fingerprint: "abc123", lengthBucket: "32-63", paths: ["src/a.ts"], lines: [7], commits: ["abc1234"], commitCount: 1, blobCount: 1, reason: null, ...over });
  const scan = (over: object = {}) => ({ repo: "/repo", head: "abc1234", commitsScanned: 3, blobsScanned: 9, blobsSkippedBinary: 0, blobsSkippedOversized: 0, malformedLines: 0, emptyHistory: false, findings: [finding()], suspected: 1, placeholders: 0, byClass: { "provider-key": 1 }, ...over });
  test("normal scan byte-identical shape", () => {
    const out = formatScanReport(scan() as never);
    expect(out).toContain("[suspected-real] provider-key fp=abc123 len=32-63 src/a.ts:7 commits=abc1234 blobs=1");
    expect(out).not.toContain("truncated");
    expect(out).not.toContain("omitted");
  });
  test("scan hostile fields/lists/rows bounded + named", () => {
    const out = formatScanReport(scan({ repo: big, head: big, byClass: { [big]: 1 }, findings: [finding({ class: big, fingerprint: big, paths: Array(1000).fill(big), lines: Array(10000).fill(123456), commits: Array(1000).fill(big), commitCount: 99999, reason: big })] }) as never);
    expect(out.length).toBeLessThan(300_000);
    expect(out).toContain("[repo truncated in render");
    expect(out).toContain("more path(s) omitted in render (100-item cap)");
    expect(out).toContain("[reason truncated in render");
    const many = formatScanReport(scan({ findings: Array.from({ length: 5000 }, () => finding()), suspected: 5000 }) as never);
    expect(many).toContain("4000 more finding row(s) omitted in render (1000-row cap)");
    expect(() => formatScanReport(null as never)).not.toThrow();
    expect(() => formatScanReport({ findings: [null, { paths: "no" }] } as never)).not.toThrow();
  });

  const insp = (over: object = {}) => ({ configPath: "/tmp/ra.json", searched: [{ path: "/tmp/ra.json", kind: "home", exists: true, selected: true }], projectOverride: { exists: false, path: "/tmp/.ra/project.json" }, issues: [], resolved: { model: "m1", agent: { effort: "high" }, empty: {} }, sources: { model: "file:/tmp/ra.json" }, raw: null, ...over });
  test("normal config show/path/validate byte-identical shape", () => {
    const out = formatConfigShow(insp() as never);
    expect(out).toContain("searched: /tmp/ra.json [selected]");
    expect(out).toContain("  model = m1  [file:/tmp/ra.json]");
    expect(out).toContain("  agent.effort = high  [file]");
    expect(out).not.toContain("empty");
    expect(out).not.toContain("truncated");
    expect(formatConfigPath(insp() as never)).toContain("1. /tmp/ra.json (home) ← selected");
    expect(formatConfigValidate(insp() as never)).toContain("valid (no errors, no warnings)");
  });
  test("config-show hostile echoes bounded + named, secrets still masked", () => {
    const resolved: Record<string, unknown> = { api_key: "sk-live-secret-value" };
    for (let i = 0; i < 5000; i++) resolved[`k${i}`] = big.slice(0, 1000);
    const out = formatConfigShow(insp({ configPath: big, searched: Array(1000).fill({ path: big, kind: "x", exists: true, selected: true }), projectOverride: { exists: true, path: big }, issues: Array(1000).fill({ file: big, message: big, expected: big, severity: "error" }), resolved }) as never);
    expect(out.length).toBeLessThan(6_200_000);
    expect(out).toContain("[config path truncated in render");
    expect(out).toContain("900 more searched path(s) omitted in render (100-item cap)");
    expect(out).toContain("more resolved key(s) omitted in render (1000-row cap)");
    expect(out).not.toContain("sk-live-secret-value");
  });
  test("config hostile shapes no crash (circular/bigint/deep/null)", () => {
    const circ: Record<string, unknown> = { a: 1n }; circ.self = circ;
    expect(() => formatConfigShow(insp({ resolved: circ }) as never)).not.toThrow();
    let deep: Record<string, unknown> = { leaf: "x" };
    for (let i = 0; i < 5000; i++) deep = { n: deep };
    expect(() => formatConfigShow(insp({ resolved: deep }) as never)).not.toThrow();
    expect(() => formatConfigShow(null as never)).not.toThrow();
    expect(() => formatConfigPath(null as never)).not.toThrow();
    expect(() => formatConfigValidate(null as never)).not.toThrow();
    const v = formatConfigValidate(insp({ issues: Array(2000).fill({ file: big, message: big, expected: big, severity: "warning" }) }) as never);
    expect(v).toContain("1000 more warning(s) omitted in render (1000-row cap)");
  });
});
