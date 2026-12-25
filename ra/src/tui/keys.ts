// tui/keys.ts — raw terminal input decoding (pure decode, testable).
// Turns raw stdin bytes into structured keys: printable text, control
// combos, navigation, mouse events, and bracketed paste.

import { decodeMouse, type MouseEvent } from "./mouse.ts";

export type Key =
  | { type: "text"; text: string }
  | { type: "enter" }
  | { type: "tab" }
  | { type: "shifttab" }
  | { type: "backspace" }
  | { type: "delete" }
  | { type: "up" }
  | { type: "down" }
  | { type: "left" }
  | { type: "right" }
  | { type: "home" }
  | { type: "end" }
  | { type: "pgup" }
  | { type: "pgdn" }
  | { type: "escape" }
  | { type: "ctrl"; name: string }
  | { type: "paste"; text: string }
  | { type: "mouse"; event: MouseEvent }
  | { type: "f"; n: number }
  /** terminal reply to an OSC query (e.g. background color), body between OSC and terminator */
  | { type: "osc"; body: string };

export interface DecodeResult {
  keys: Key[];
  /** bytes retained waiting for the rest of an escape sequence */
  pending: string;
}

const CTRL_NAMES: Record<string, string> = {
  "\x01": "a", "\x02": "b", "\x03": "c", "\x04": "d", "\x05": "e", "\x06": "f",
  "\x07": "g", "\x08": "h", "\x0b": "k", "\x0c": "l", "\x0e": "n", "\x0f": "o",
  "\x10": "p", "\x11": "q", "\x12": "r", "\x13": "s", "\x14": "t", "\x15": "u",
  "\x16": "v", "\x17": "w", "\x18": "x", "\x19": "y", "\x1a": "z",
};

/** W1-m entry bounds (PROVISIONAL): raw stdin is hostile input.
 *  Junk chunk/pending degrade to "" (never coerced into invented
 *  text, never a throwing-toString crash); emitted text/paste/OSC
 *  and keys-per-call are capped, and an incomplete sequence is
 *  retained only up to its cap — over-cap paste emits truncated,
 *  over-cap CSI/OSC/mouse fragments drop whole — so `pending`
 *  can never grow without bound across chunks. Normal terminal
 *  input decodes byte-identical. */
export const KEYS_TEXT_MAX_CHARS = 262_144;
export const KEYS_PASTE_MAX_CHARS = 262_144;
export const KEYS_OSC_MAX_CHARS = 4_096;
export const KEYS_SEQUENCE_MAX_CHARS = 4_096;
export const KEYS_MAX_KEYS = 32_768;
export const KEYS_PENDING_MAX_CHARS = KEYS_PASTE_MAX_CHARS + 16;

/** Decode a chunk of raw input. Keep `pending` and prepend future chunks. */
export function decodeKeys(chunk: string, pending = ""): DecodeResult {
  const keys: Key[] = [];
  let buf = (typeof pending === "string" ? pending.slice(0, KEYS_PENDING_MAX_CHARS) : "")
    + (typeof chunk === "string" ? chunk : "");

  while (buf.length) {
    if (keys.length >= KEYS_MAX_KEYS) return { keys, pending: buf.slice(0, KEYS_PENDING_MAX_CHARS) };
    // Bracketed paste: \x1b[200~ ... \x1b[201~
    if (buf.startsWith("\x1b[200~")) {
      const end = buf.indexOf("\x1b[201~");
      if (end < 0) {
        if (buf.length > KEYS_PASTE_MAX_CHARS + 6) {
          keys.push({ type: "paste", text: buf.slice(6, 6 + KEYS_PASTE_MAX_CHARS) });
          return { keys, pending: "" };
        }
        return { keys, pending: buf };
      }
      keys.push({ type: "paste", text: buf.slice(6, Math.min(end, 6 + KEYS_PASTE_MAX_CHARS)) });
      buf = buf.slice(end + 6);
      continue;
    }
    // SGR mouse: \x1b[<b;x;yM|m
    if (buf.startsWith("\x1b[<")) {
      const m = /^(\x1b\[<\d+;\d+;\d+[Mm])/.exec(buf);
      if (!m) return { keys, pending: buf.length > KEYS_SEQUENCE_MAX_CHARS ? "" : buf };
      const ev = decodeMouse(m[1].slice(2));
      if (ev) keys.push({ type: "mouse", event: ev });
      buf = buf.slice(m[1].length);
      continue;
    }
    // CSI sequences
    if (buf.startsWith("\x1b[")) {
      const m = /^\x1b\[([0-9;]*)([A-Za-z~])/.exec(buf);
      if (!m) return { keys, pending: buf.length > KEYS_SEQUENCE_MAX_CHARS ? "" : buf };
      const params = m[1];
      const fin = m[2];
      keys.push(...csiToKeys(params, fin));
      buf = buf.slice(m[0].length);
      continue;
    }
    // OSC sequences: \x1b] ... \x07 or \x1b\\  (terminal color reports etc.)
    if (buf.startsWith("\x1b]")) {
      const bel = buf.indexOf("\x07");
      const st = buf.indexOf("\x1b\\");
      if (bel < 0 && st < 0) return { keys, pending: buf.length > KEYS_SEQUENCE_MAX_CHARS ? "" : buf };
      const end = bel >= 0 && (st < 0 || bel < st) ? bel + 1 : st + 2;
      keys.push({ type: "osc", body: buf.slice(2, Math.min(end - (bel >= 0 && (st < 0 || bel < st) ? 1 : 2), 2 + KEYS_OSC_MAX_CHARS)) });
      buf = buf.slice(end);
      continue;
    }
    // SS3 F-keys: \x1bO P Q R S
    if (buf.startsWith("\x1bO")) {
      if (buf.length < 3) return { keys, pending: buf };
      const fin = buf[2];
      const fkeys: Record<string, number> = { P: 1, Q: 2, R: 3, S: 4 };
      if (fkeys[fin]) keys.push({ type: "f", n: fkeys[fin] });
      buf = buf.slice(3);
      continue;
    }
    // ESC alone (possibly a prefix of a longer sequence)
    if (buf.startsWith("\x1b")) {
      if (buf.length === 1) return { keys, pending: buf };
      // alt+key: \x1b followed by a printable
      const next = buf[1];
      if (next >= " " && next <= "~") {
        keys.push({ type: "text", text: next });
        buf = buf.slice(2);
        continue;
      }
      keys.push({ type: "escape" });
      buf = buf.slice(1);
      continue;
    }
    const ch = buf[0];
    if (ch === "\r" || ch === "\n") { keys.push({ type: "enter" }); buf = buf.slice(1); continue; }
    if (ch === "\t") { keys.push({ type: "tab" }); buf = buf.slice(1); continue; }
    if (ch === "\x7f" || ch === "\x08") { keys.push({ type: "backspace" }); buf = buf.slice(1); continue; }
    if (CTRL_NAMES[ch]) { keys.push({ type: "ctrl", name: CTRL_NAMES[ch] }); buf = buf.slice(1); continue; }
    if (ch < " ") { buf = buf.slice(1); continue; } // ignore other control bytes
    // Printable UTF-8 run: consume the whole grapheme-ish run at once.
    let i = 0;
    while (i < buf.length && buf[i] >= " " && buf[i] !== "\x7f") i++;
    keys.push({ type: "text", text: buf.slice(0, Math.min(i, KEYS_TEXT_MAX_CHARS)) });
    buf = buf.slice(i);
  }
  return { keys, pending: "" };
}

function csiToKeys(params: string, fin: string): Key[] {
  if (params.length > 32) return [];
  switch (fin) {
    case "A": return [{ type: "up" }];
    case "B": return [{ type: "down" }];
    case "C": return [{ type: "right" }];
    case "D": return [{ type: "left" }];
    case "H": return [{ type: "home" }];
    case "F": return [{ type: "end" }];
    case "Z": return [{ type: "shifttab" }];
    case "~": {
      const n = parseInt(params || "0", 10);
      if (n === 1 || n === 7) return [{ type: "home" }];
      if (n === 4 || n === 8) return [{ type: "end" }];
      if (n === 3) return [{ type: "delete" }];
      if (n === 5) return [{ type: "pgup" }];
      if (n === 6) return [{ type: "pgdn" }];
      return [];
    }
    default: return [];
  }
}
