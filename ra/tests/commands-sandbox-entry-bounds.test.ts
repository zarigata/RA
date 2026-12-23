// W1-m: commands/sandbox.ts dispatch entry null/hostile bounds.
// Negative control (2026-12-23 probe at 91c2267): null args raw
// TypeError, string args iterated char-wise ('s' unknown action),
// null cwd silently accepted, numeric cwd raw TypeError in path
// join, null config TypeError, hostile config getter raw throw,
// junk sandbox string spread char-wise, junk allow_credential_paths
// TypeError, 100k argv accepted, NUL/newline cwd rendered whole.
// Huge action echoes were already bounded (1,616 chars). No paid models.
import { describe, expect, test } from "bun:test";
import { sandboxCommand, SANDBOX_ARGS_MAX } from "../src/commands/sandbox.ts";
import { UsageError } from "../src/exit-codes.ts";

const cfg = {} as Parameters<typeof sandboxCommand>[2];
const huge = "x".repeat(100_000);
async function rejects(p: Promise<unknown>): Promise<Error> {
  try { await p; } catch (e) { return e as Error; }
  throw new Error("expected rejection");
}

describe("commands/sandbox dispatch entry bounds", () => {
  test("junk args refuse by name, never raw TypeError", async () => {
    for (const args of [null, undefined, "status", 42, {}]) {
      const err = await rejects(sandboxCommand(args as never, "/tmp", cfg));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(/arguments must be a list/);
    }
    for (const args of [[null], [42], ["status", 42], ["exec", "--", 42], [undefined]]) {
      const err = await rejects(sandboxCommand(args as never, "/tmp", cfg));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(/must be a string/);
    }
  });

  test("argv over the 256 cap refuses whole; at-cap still parses", async () => {
    const err = await rejects(sandboxCommand(["status", ...Array(SANDBOX_ARGS_MAX).fill("--json")], "/tmp", cfg));
    expect(err.message).toMatch(/over the 256-argument cap/);
    const atCap = await sandboxCommand(["status", ...Array(SANDBOX_ARGS_MAX - 1).fill("--json")], "/tmp", cfg);
    expect(atCap.code).toBe(0);
    expect(atCap.text).toContain("Workspace: /tmp\n");
  });

  test("junk cwd refuses by name, never raw throw or silent accept", async () => {
    for (const bad of [null, undefined, 42, {}, "", "/tmp\x00x", "/tmp\nx"]) {
      const err = await rejects(sandboxCommand(["status"], bad as never, cfg));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(/workspace must be a directory path/);
    }
    // huge string cwd keeps pinned render-cap behaviour, data whole
    const hostile = await sandboxCommand(["status"], `/${huge}`, cfg);
    expect(hostile.text).toContain("workspace truncated in sandbox render");
    expect((hostile.data as { cwd: string }).cwd).toBe(`/${huge}`);
  });

  test("junk config/sandbox refuse by name; null config = omitted", async () => {
    const hostile = Object.defineProperty({}, "sandbox", { get() { throw new Error("boom"); } });
    expect((await rejects(sandboxCommand(["status"], "/tmp", hostile as never))).message)
      .toMatch(/config could not be read/);
    const hostileField = { sandbox: Object.defineProperty({}, "mode", { get() { throw new Error("boom"); } }) };
    expect((await rejects(sandboxCommand(["status"], "/tmp", hostileField as never))).message)
      .toMatch(/config could not be read/);
    for (const bad of ["x", 42, []]) {
      expect((await rejects(sandboxCommand(["status"], "/tmp", bad as never))).message)
        .toMatch(/config must be an object/);
    }
    for (const bad of ["x", 42, [], null]) {
      expect((await rejects(sandboxCommand(["status"], "/tmp", { sandbox: bad } as never))).message)
        .toMatch(/config section must be an object/);
    }
    expect((await sandboxCommand(["status"], "/tmp", null as never)).code).toBe(0);
  });

  test("junk sandbox fields refuse by name", async () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ mode: 42 }, /sandbox\.mode must be/],
      [{ mode: "yolo" }, /sandbox\.mode must be/],
      [{ network: "maybe" }, /sandbox\.network must be/],
      [{ allow_unsandboxed: "yes" }, /allow_unsandboxed must be/],
      [{ allow_credential_paths: "~/.ssh" }, /allow_credential_paths must be a list/],
      [{ allow_credential_paths: [42] }, /allow_credential_paths must be a list/],
      [{ hosts: "example.com" }, /sandbox\.hosts must be a list/],
      [{ hosts: Array(257).fill("a.example") }, /sandbox\.hosts must be a list/],
    ];
    for (const [sandbox, re] of cases) {
      const err = await rejects(sandboxCommand(["status"], "/tmp", { sandbox } as never));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(re);
    }
    const ok = await sandboxCommand(["status"], "/tmp",
      { sandbox: { mode: "read-only", network: "deny", hosts: [], allow_credential_paths: [] } } as never);
    expect(ok.code).toBe(0);
  });

  test("normal dispatch + exactly-cap echoes byte-identical", async () => {
    expect((await sandboxCommand([], "/tmp", cfg)).code).toBe(0);
    expect((await sandboxCommand(["help"], "/tmp", cfg)).text).toContain("ra sandbox exec");
    const status = await sandboxCommand(["status"], "/tmp", cfg);
    expect(status.text).toContain("Workspace: /tmp\n");
    expect(status.text).not.toContain("truncated");
    expect((await rejects(sandboxCommand(["bogus"], "/tmp", cfg))).message)
      .toContain("unknown sandbox action 'bogus' (fix: use status or exec)");
    const cap = "y".repeat(512);
    expect((await rejects(sandboxCommand([cap], "/tmp", cfg))).message)
      .toContain(`unknown sandbox action '${cap}'`);
    const over = await rejects(sandboxCommand(["y".repeat(513)], "/tmp", cfg));
    expect(over.message).toContain("truncated in sandbox render: 513 chars");
    const hugeErr = await rejects(sandboxCommand([huge], "/tmp", cfg));
    expect(hugeErr.message.length).toBeLessThan(3_000);
  });
});
