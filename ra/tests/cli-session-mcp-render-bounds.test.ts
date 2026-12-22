import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boundCliText, CLI_PROSE_MAX } from "../src/cli-output.ts";

const H = "x".repeat(100_000);
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
function run(...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf-8", timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("cli session/mcp render bounds (W1-m)", () => {
  test("normal values byte-identical, hostile capped named", () => {
    expect(boundCliText("abc", "id", "session")).toBe("abc");
    expect(boundCliText(H, "id", "session")).toContain("id truncated in session render: 100000 chars exceeds the 512-char cap");
    expect(boundCliText(H, "error", "mcp", CLI_PROSE_MAX).length).toBeLessThan(2_200);
    expect(boundCliText(null, "id", "session")).toBe("");
    expect(boundCliText(undefined, "id", "session")).toBe("");
  });

  test("spawned hostile argv echoes truncated (session + mcp)", () => {
    const s = run("session", H);
    expect(s.code).not.toBe(0);
    expect(s.err.length).toBeLessThan(1_500);
    expect(s.err).toContain("subcommand truncated in session render: 100000 chars exceeds the 512-char cap");
    const m = run("mcp", H);
    expect(m.code).not.toBe(0);
    expect(m.err.length).toBeLessThan(1_500);
    expect(m.err).toContain("subcommand truncated in mcp render: 100000 chars exceeds the 512-char cap");
    const t = run("session", "show", H);
    expect(t.err.length).toBeLessThan(1_500);
    expect(t.err).toContain("id truncated in session render");
  });

  test("spawned normal echoes unchanged", () => {
    expect(run("session", "bogus").err).toContain("ra session: unknown subcommand 'bogus'.");
    expect(run("mcp", "bogus").err).toContain("ra mcp: unknown subcommand 'bogus'.");
  });

  test("cli.ts wiring: session/mcp echoes+catches bounded (negative control)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    for (const frag of [
      'boundCliText(switchId, "id", "sessions")',
      'boundCliText(session.cwd, "cwd", "sessions", CLI_PROSE_MAX)',
      'boundCliText(target, "id", "session")',
      'boundCliText(atRaw, "--at", "session")',
      'boundCliText(fromRaw, "--from", "session")',
      'boundCliText(name, "server", "mcp")',
      'boundCliText(envVar, "--env", "mcp")',
      'boundCliText(e instanceof Error ? e.message : e, "error", "session rewind", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "session import", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "mcp skills", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "mcp tasks", CLI_PROSE_MAX)',
      'boundCliText(e instanceof Error ? e.message : e, "error", "mcp add", CLI_PROSE_MAX)',
    ]) expect(cli).toContain(frag);
    for (const frag of [
      "session switched: ${switchId}",
      "unknown subcommand '${sub ?? \"\"}'. Usage: ${SESSION_USAGE}",
      "unknown subcommand '${sub ?? \"\"}'. Usage: ${MCP_USAGE}",
      "session '${target}' not found",
      "server '${name}' not found",
      "ra session rewind: ${e instanceof Error",
      "ra mcp skills: ${e instanceof Error",
    ]) expect(cli).not.toContain(frag);
  });
});
