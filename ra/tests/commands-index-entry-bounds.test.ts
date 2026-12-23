// W1-m: commands/index.ts dispatchCommand entry null/hostile bounds.
// Negative control (2026-12-23 probe at d989e08): null/number/object
// raw raw TypeError, null context / junk plugins/session/reply raw
// TypeError, hostile context getter raw Error, 2M-char slash input
// accepted whole (split/joined, handed whole to plugin emit),
// NUL command echoed into the Unknown reply. Huge unknown-command
// echo was already bounded (612 chars). No paid models.
import { describe, expect, test } from "bun:test";
import { dispatchCommand, COMMAND_RAW_MAX_CHARS } from "../src/commands/index.ts";
import { UsageError } from "../src/exit-codes.ts";

function makeCtx() {
  const replies: string[] = [];
  const emitted: Array<{ event: string; command: string }> = [];
  const session = { simpleMode: false, messages: [] as unknown[] };
  const ctx = {
    config: {},
    session,
    plugins: { emit: async (event: string, payload: { command: string }) => { emitted.push({ event, command: payload.command }); return {}; } },
    ctx: { cwd: "/tmp" },
    reply: (t: string) => replies.push(t),
  };
  return { ctx: ctx as never, replies, emitted, session };
}
async function rejects(p: Promise<unknown>): Promise<Error> {
  try { await p; } catch (e) { return e as Error; }
  throw new Error("expected rejection");
}

describe("commands/index dispatchCommand entry bounds", () => {
  test("junk raw refuses by name, never raw TypeError", async () => {
    const { ctx } = makeCtx();
    for (const raw of [null, undefined, 42, {}, [], true]) {
      const err = await rejects(dispatchCommand(raw as never, ctx));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(/slash command must be text/);
    }
    const nul = await rejects(dispatchCommand("/he\x00lp", ctx));
    expect(nul).toBeInstanceOf(UsageError);
    expect(nul.message).toMatch(/must not contain NUL/);
  });

  test("over-cap slash input refuses whole; at-cap still parses", async () => {
    const { ctx, replies, emitted } = makeCtx();
    const over = "/" + "x".repeat(COMMAND_RAW_MAX_CHARS);
    const err = await rejects(dispatchCommand(over, ctx));
    expect(err).toBeInstanceOf(UsageError);
    expect(err.message).toMatch(/over the 262144-char cap; refused whole/);
    expect(emitted).toHaveLength(0);
    const atCap = "/help " + "x".repeat(COMMAND_RAW_MAX_CHARS - 6);
    expect(atCap.length).toBe(COMMAND_RAW_MAX_CHARS);
    expect(await dispatchCommand(atCap, ctx)).toBe(true);
    expect(replies[0]).toContain("commands:");
    expect(emitted[0]!.command.length).toBe(COMMAND_RAW_MAX_CHARS);
  });

  test("junk context shapes refuse by name, never raw throw", async () => {
    const { ctx } = makeCtx();
    const base = ctx as unknown as Record<string, unknown>;
    const cases: Array<[unknown, RegExp]> = [
      [null, /context could not be read/],
      [undefined, /context could not be read/],
      ["x", /context could not be read/],
      [[], /context could not be read/],
      [{}, /config must be an object/],
      [{ ...base, config: null }, /config must be an object/],
      [{ ...base, config: [] }, /config must be an object/],
      [{ ...base, session: null }, /session must be an object/],
      [{ ...base, session: { messages: "x" } }, /session must be an object/],
      [{ ...base, plugins: null }, /plugins must provide emit/],
      [{ ...base, plugins: {} }, /plugins must provide emit/],
      [{ ...base, plugins: { emit: "x" } }, /plugins must provide emit/],
      [{ ...base, ctx: null }, /workspace must be a directory path/],
      [{ ...base, ctx: { cwd: 42 } }, /workspace must be a directory path/],
      [{ ...base, ctx: { cwd: "" } }, /workspace must be a directory path/],
      [{ ...base, ctx: { cwd: "/tmp\x00x" } }, /workspace must be a directory path/],
      [{ ...base, ctx: { cwd: "/tmp\nx" } }, /workspace must be a directory path/],
      [{ ...base, reply: "x" }, /reply must be a function/],
      [{ ...base, reply: undefined }, /reply must be a function/],
    ];
    for (const [bad, re] of cases) {
      const err = await rejects(dispatchCommand("/help", bad as never));
      expect(err).toBeInstanceOf(UsageError);
      expect(err.message).toMatch(re);
    }
  });

  test("hostile getters refuse by name, never raw throw", async () => {
    const { ctx } = makeCtx();
    const base = ctx as unknown as Record<string, unknown>;
    const hostileCtx = Object.defineProperty({ ...base }, "plugins", { enumerable: true, get() { throw new Error("boom"); } });
    expect((await rejects(dispatchCommand("/help", hostileCtx as never))).message)
      .toMatch(/context could not be read/);
    const hostileEmit = { ...base, plugins: Object.defineProperty({}, "emit", { get() { throw new Error("boom"); } }) };
    expect((await rejects(dispatchCommand("/help", hostileEmit as never))).message)
      .toMatch(/context could not be read/);
    const hostileCwd = { ...base, ctx: Object.defineProperty({}, "cwd", { get() { throw new Error("boom"); } }) };
    expect((await rejects(dispatchCommand("/help", hostileCwd as never))).message)
      .toMatch(/context could not be read/);
  });

  test("plain non-slash text returns false without touching context", async () => {
    expect(await dispatchCommand("hello", null as never)).toBe(false);
    expect(await dispatchCommand("", null as never)).toBe(false);
    expect(await dispatchCommand("   ", null as never)).toBe(false);
    expect(await dispatchCommand("x".repeat(2_000_000), null as never)).toBe(false);
  });

  test("normal dispatch byte-identical; session mutations persist", async () => {
    const { ctx, replies, emitted, session } = makeCtx();
    expect(await dispatchCommand("/help", ctx)).toBe(true);
    expect(replies[0]).toContain("commands:");
    expect(replies[0]).not.toContain("truncated");
    expect(emitted).toEqual([{ event: "tui.command.execute", command: "/help" }]);
    expect(await dispatchCommand("/", ctx)).toBe(true);
    expect(replies.at(-1)).toBe("Unknown: /. Try /help");
    expect(await dispatchCommand("/boguscmd", ctx)).toBe(true);
    expect(replies.at(-1)).toBe("Unknown: /boguscmd. Try /help");
    // shallow copy shares session: /simple mutation lands on caller's object
    expect(await dispatchCommand("/simple on", ctx)).toBe(true);
    expect(session.simpleMode).toBe(true);
    expect(replies.at(-1)).toBe("Simple mode ON — use /plan then /code");
    session.messages.push({ role: "user", content: "hi" });
    expect(await dispatchCommand("/clear", ctx)).toBe(true);
    expect(session.messages).toEqual([]);
    // huge unknown echo stays bounded under the cap
    expect(await dispatchCommand("/" + "y".repeat(100_000), ctx)).toBe(true);
    expect(replies.at(-1)!.length).toBeLessThan(1_000);
    expect(replies.at(-1)).toContain("truncated in command render: 100000 chars");
  });
});
