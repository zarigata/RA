// tui/splash.ts — startup splash: big gradient ASCII logo over a tiled dim
// background pattern, plus terminal recoloring helpers (pure, testable).

import { truncateVisible } from "./markdown.ts";
import { t } from "../i18n.ts";

export const LOGO: string[] = [
  "██████╗  █████╗ ",
  "██╔══██╗██╔══██╗",
  "██████╔╝███████║",
  "██╔══██╗██╔══██║",
  "██║  ██║██║  ██║",
  "╚═╝  ╚═╝╚═╝  ╚═╝",
];

export const ASCII_LOGO: string[] = [
  "RRRR    AAA ",
  "R   R  A   A",
  "RRRR   AAAAA",
  "R  R   A   A",
  "R   R  A   A",
];

export const TAGLINE = "R E L I C   A G E N T";

/** Interpolate two #rrggbb colors, t in [0,1] (pure). */
export function mixColor(a: string, b: string, t: number): [number, number, number] {
  const pa = hex(a), pb = hex(b);
  const c = pa.map((v, i) => Math.round(v + (pb[i] - v) * Math.min(1, Math.max(0, t))));
  return [c[0], c[1], c[2]];
}

function hex(h: string): [number, number, number] {
  const s = (typeof h === "string" ? h : "").replace("#", "");
  const full = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  const v = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(v)) return [255, 255, 255];
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const rgbSeq = (c: [number, number, number]) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;

const hexFg = (hexColor: string) => {
  const [r, g, b] = hex(hexColor);
  return `\x1b[38;2;${r};${g};${b}m`;
};

// Width-1 ASCII/box tiles only: every cell is exactly one terminal column.
const TILE = ["·", "/", ":", "\\", "-", "░", "|", "+"];
const ASCII_TILE = [".", "/", ":", "\\", "-", ".", "|", "+"];

/**
 * Build the splash frame lines.
 * Layer 1: dim tiled pattern filling width×height.
 * Layer 2: gradient logo + tagline centered on top (composited by column).
 */
export function renderSplashFrame(opts: {
  width: number;
  height: number;
  accent: string;
  accent2: string;
  muted: string;
  version: string;
  ascii?: boolean;
  /** Lane summary when a model choice exists, e.g. "small@lan → big@cloud". */
  lane?: string;
  /** First-run hint: shown instead of `lane` when no model is configured. */
  setupNeeded?: boolean;
  /** Most useful next command line (omitted on narrow terminals). */
  nextCommand?: string;
}): string[] {
  // W1-m bounds (PROVISIONAL): W x H tile loop was uncapped (hostile
  // dims hang/OOM); clamp to a generous terminal envelope, hostile
  // shapes render the default frame, normal output byte-identical.
  const o = (opts && typeof opts === "object" ? opts : {}) as typeof opts;
  const clampDim = (v: unknown, fallback: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.floor(v))) : fallback;
  const W = clampDim(o.width, 80, 512), H = clampDim(o.height, 24, 256);
  const { accent, accent2, muted } = o;
  opts = o;
  const logo = opts.ascii ? ASCII_LOGO : LOGO;
  const tile = opts.ascii ? ASCII_TILE : TILE;
  const dimFg = (hexColor: string, level: number) => {
    const [r, g, b] = hex(hexColor);
    const f = level / 20;
    return `\x1b[38;2;${Math.round(r * f)};${Math.round(g * f)};${Math.round(b * f)}m`;
  };
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let row = "";
    for (let x = 0; x < W; x++) {
      row += tile[(y * 7 + x * 5) % tile.length];
    }
    lines.push(`\x1b[2m${dimFg(muted, 9 + ((y * 3) % 6))}${row}\x1b[0m`);
  }
  const composite = (rowIndex: number, text: string, style: (s: string) => string) => {
    if (rowIndex < 0 || rowIndex >= H) return;
    const tileRow = lines[rowIndex];
    const plain = tileRow.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
    const left = Math.max(0, Math.floor((W - text.length) / 2));
    const head = plain.slice(0, left);
    const tail = plain.slice(left + text.length);
    lines[rowIndex] = head + style(text) + tail;
  };
  const logoH = logo.length + 3;
  const top = Math.max(0, Math.floor((H - logoH) / 2) - 1);
  for (let i = 0; i < logo.length; i++) {
    const t = i / Math.max(1, logo.length - 1);
    const color = rgbSeq(mixColor(accent, accent2, t));
    const text = logo[i];
    const rowIndex = top + i;
    if (rowIndex < 0 || rowIndex >= H) continue; // tiny terminals: clip, never crash
    const tileRow = lines[rowIndex];
    const plain = tileRow.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
    const left = Math.max(0, Math.floor((W - text.length) / 2));
    const head = plain.slice(0, left);
    const tail = plain.slice(left + text.length);
    lines[rowIndex] = head + color + text + "\x1b[0m" + tail;
  }
  const tagText = TAGLINE;
  composite(top + logo.length + 1, tagText, (s) => `\x1b[1m${hexFg(muted)}${s}\x1b[0m`);
  const verText = t("v{0}  ·  press any key to begin", truncateVisible(typeof opts.version === "string" ? opts.version : "", 64));
  composite(top + logo.length + 2, verText, (s) => `\x1b[2m${hexFg(muted)}${s}\x1b[0m`);
  // Lane / setup hint + next command: two centred muted lines under the version.
  const laneText = (typeof opts.lane === "string" ? opts.lane : undefined) ?? (opts.setupNeeded ? t("no model yet — run ra setup after this screen") : undefined);
  if (laneText) composite(top + logo.length + 3, truncateVisible(laneText, W), (s) => `\x1b[2m${hexFg(muted)}${s}\x1b[0m`);
  if (typeof opts.nextCommand === "string" && opts.nextCommand && W >= 68) {
    composite(top + logo.length + 4, truncateVisible(opts.nextCommand, W), (s) => `\x1b[2m${hexFg(muted)}${s}\x1b[0m`);
  }
  return lines;
}

/** Parse an OSC 11 color-report reply like "\x1b]11;rgb:1c1c/1c1c/1c1c\x07" (pure). */
export function parseOscColorReply(chunk: string): string | null {
  const m = /\x1b\]1[01];rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})(\x07|\x1b\\)/.exec(chunk);
  if (!m) return null;
  const norm = (v: string) => {
    const n = parseInt(v, 16);
    const max = Math.pow(16, v.length) - 1;
    return Math.round((n / max) * 255);
  };
  return `#${[norm(m[1]), norm(m[2]), norm(m[3])].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Relative luminance of #rrggbb (pure). */
export function luminance(hexColor: string): number {
  const [r, g, b] = hex(hexColor);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export const OSC_TITLE = (text: string) => `\x1b]0;${text}\x07`;
export const OSC_QUERY_BG = "\x1b]11;?\x07";
