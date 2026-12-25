// tests/tui-keys-mouse-entry-bounds.test.ts — W1-m hostile-bounds:
// tui/keys.ts + tui/mouse.ts entry delegates (raw terminal input).
// Junk types never throw or coerce into invented text, mouse
// code/coords are finite/in-range or refused whole, hex junk falls
// back white, emitted text/paste/OSC/keys are capped, and pending
// retention is bounded across chunks. Valid input byte-identical.
// Recorded/mocked only; no model calls.
import { describe, expect, test } from "bun:test";
import {
  decodeKeys, KEYS_MAX_KEYS, KEYS_OSC_MAX_CHARS, KEYS_PASTE_MAX_CHARS,
  KEYS_PENDING_MAX_CHARS, KEYS_TEXT_MAX_CHARS,
} from "../src/tui/keys.ts";
import { decodeMouse, fg, bg, hexToRgb, MOUSE_COORD_MAX } from "../src/tui/mouse.ts";

// biome-ignore lint/suspicious/noExplicitAny: hostile entry values
const hostile = (v: unknown): any => v;
const evil = { toString() { throw new Error("boom /home/secret"); } };

describe("tui keys/mouse entry bounds", () => {
  test("valid mouse/hex/keys decode byte-identical", () => {
    expect(decodeMouse("<0;12;40M")).toEqual({ kind: "press", button: "left", x: 12, y: 40 });
    expect(decodeMouse("<65;5;5m")).toEqual({ kind: "wheel-down", button: "none", x: 5, y: 5 });
    expect(hexToRgb("#ff8800")).toEqual([255, 136, 0]);
    expect(hexToRgb("#0f0")).toEqual([0, 255, 0]);
    expect(fg("#ff8800")).toBe("\x1b[38;2;255;136;0m");
    expect(bg("#0f0")).toBe("\x1b[48;2;0;255;0m");
    expect(decodeKeys("/the\r\x1b[A\x10")).toEqual({
      keys: [{ type: "text", text: "/the" }, { type: "enter" }, { type: "up" }, { type: "ctrl", name: "p" }],
      pending: "",
    });
    const split = decodeKeys("\x1b");
    expect(decodeKeys("[A", split.pending)).toEqual({ keys: [{ type: "up" }], pending: "" });
    expect(decodeKeys("\x1b[200~hello\x1b[201~")).toEqual({ keys: [{ type: "paste", text: "hello" }], pending: "" });
  });

  test("junk mouse/hex never throw, coerce, or half-parse", () => {
    for (const v of [123, null, undefined, {}, [], evil]) {
      expect(decodeMouse(hostile(v))).toBeNull();
      expect(hexToRgb(hostile(v))).toEqual([255, 255, 255]);
    }
    expect(fg(hostile(undefined))).toBe("\x1b[38;2;255;255;255m");
    for (const v of ["#ff88zz", "#12345", "#1234567", "", "#", "zzzzzz", `#${"f".repeat(100_000)}`]) {
      expect(hexToRgb(v)).toEqual([255, 255, 255]);
    }
  });

  test("mouse code/coords finite and in range or refused whole", () => {
    expect(decodeMouse(`<0;${"9".repeat(400)};5M`)).toBeNull();
    expect(decodeMouse(`<${"9".repeat(400)};5;5M`)).toBeNull();
    expect(decodeMouse("<0;0;0M")).toBeNull();
    expect(decodeMouse(`<0;${MOUSE_COORD_MAX + 1};5M`)).toBeNull();
    expect(decodeMouse(`<0;${MOUSE_COORD_MAX};5M`)?.x).toBe(MOUSE_COORD_MAX);
    expect(decodeKeys(`\x1b[<0;${"9".repeat(400)};5M`)).toEqual({ keys: [], pending: "" });
  });

  test("junk chunk/pending degrade to empty, never invented text", () => {
    for (const v of [123, null, undefined, {}, [], evil]) {
      expect(decodeKeys(hostile(v))).toEqual({ keys: [], pending: "" });
      expect(decodeKeys("a", hostile(v))).toEqual({ keys: [{ type: "text", text: "a" }], pending: "" });
    }
  });

  test("huge text/paste/OSC emitted capped, following input still decodes", () => {
    const text = decodeKeys("a".repeat(1_000_000));
    expect(text.keys).toHaveLength(1);
    expect((text.keys[0] as { text: string }).text).toHaveLength(KEYS_TEXT_MAX_CHARS);
    const paste = decodeKeys(`\x1b[200~${"b".repeat(1_000_000)}\x1b[201~x`);
    expect((paste.keys[0] as { text: string }).text).toHaveLength(KEYS_PASTE_MAX_CHARS);
    expect(paste.keys[1]).toEqual({ type: "text", text: "x" });
    const osc = decodeKeys(`\x1b]${"c".repeat(1_000_000)}\x07x`);
    expect((osc.keys[0] as { body: string }).body).toHaveLength(KEYS_OSC_MAX_CHARS);
    expect(osc.keys[1]).toEqual({ type: "text", text: "x" });
  });

  test("incomplete sequences retain bounded pending across chunks", () => {
    for (const frag of ["\x1b]", "\x1b[", "\x1b[<"]) {
      const r = decodeKeys(frag + "9".repeat(1_000_000));
      expect(r.pending).toBe("");
      expect(decodeKeys("a", r.pending).keys).toEqual([{ type: "text", text: "a" }]);
    }
    const paste = decodeKeys(`\x1b[200~${"b".repeat(1_000_000)}`);
    expect(paste.pending).toBe("");
    expect((paste.keys[0] as { text: string }).text).toHaveLength(KEYS_PASTE_MAX_CHARS);
    // A legit split paste under the cap still completes.
    const part = decodeKeys("\x1b[200~hel");
    expect(part.pending.length).toBeLessThanOrEqual(KEYS_PENDING_MAX_CHARS);
    expect(decodeKeys("lo\x1b[201~", part.pending).keys).toEqual([{ type: "paste", text: "hello" }]);
  });

  test("keys per call capped, remainder returned as bounded pending", () => {
    const r = decodeKeys("\r".repeat(KEYS_MAX_KEYS + 100_000));
    expect(r.keys).toHaveLength(KEYS_MAX_KEYS);
    expect(r.pending.length).toBeLessThanOrEqual(KEYS_PENDING_MAX_CHARS);
    expect(decodeKeys("", r.pending).keys.length).toBeGreaterThan(0);
  });

  test("huge CSI params consume without keys or throw", () => {
    expect(decodeKeys(`\x1b[${"9".repeat(400)}~a`)).toEqual({
      keys: [{ type: "text", text: "a" }], pending: "",
    });
    expect(decodeKeys("\x1b[3~").keys).toEqual([{ type: "delete" }]);
  });
});
