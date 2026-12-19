// tui/theme.ts — readable TUI palettes (P9 Crew D, director 2026-12-13).
//
// The Pharaonic identity stays (ink-brown ground, brass/gold accents), but
// its muted #78350f on background #3f2c00 is ~1.6:1 contrast — and app.ts
// additionally wrapped muted text in ANSI dim (\x1b[2m), double-dimming
// body/info text into illegibility. The palette table lives in
// anubis/src/ui.ts (shared with Board/doctor); the TUI adapts it here:
// muted (and foreground, if ever needed) is blended toward the palette's
// own foreground until it clears WCAG 4.5:1 against the background, so
// every theme — not just Pharaonic — is readable and none regresses.
// Hue family is preserved by blending within the palette, never greying.

import type { ColorPalette } from "../../../anubis/src/ui.ts";

/** WCAG AA contrast floor for body/muted TUI text. */
export const BODY_CONTRAST_FLOOR = 4.5;

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  const part = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** WCAG relative luminance of a #rgb/#rrggbb colour (0..1). */
export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/** WCAG contrast ratio between two colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Blend `color` toward `toward` in small steps until it clears `floor`
 * against `background`. Already-readable colours return unchanged
 * (identity preserved); unparseable colours return as-is.
 */
export function ensureContrast(color: string, background: string, toward: string, floor = BODY_CONTRAST_FLOOR): string {
  if (contrastRatio(color, background) >= floor) return color;
  const from = hexToRgb(color);
  const to = hexToRgb(toward);
  if (!from || !to) return color;
  for (let step = 1; step <= 20; step++) {
    const t = step / 20;
    const blended = rgbToHex([
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t,
    ]);
    if (contrastRatio(blended, background) >= floor) return blended;
  }
  return rgbToHex(to);
}

/**
 * The palette as the TUI paints it: foreground + muted guaranteed readable
 * on the background. Accent/success/warning/error are large/bold chrome
 * and keep their authored values.
 */
export function readablePalette(palette: ColorPalette): ColorPalette {
  const pole = relativeLuminance(palette.background) > 0.35 ? "#000000" : "#ffffff";
  const foreground = ensureContrast(palette.foreground, palette.background, pole);
  // Muted blends toward the (now readable) foreground first — same hue
  // family — and only falls back to the pole if that cannot clear 4.5:1.
  let muted = ensureContrast(palette.muted, palette.background, foreground);
  if (contrastRatio(muted, palette.background) < BODY_CONTRAST_FLOOR) {
    muted = ensureContrast(muted, palette.background, pole);
  }
  return { ...palette, foreground, muted };
}

/**
 * Authored muted/background contrast + whether readablePalette will
 * recolor muted at paint time (W1-m residual). Adaptation is silent
 * by design in the paint path; doctor and the /theme picker use this
 * to name it, so a user theme whose muted differs from authored is
 * explained instead of mysterious. Null for unparseable/hostile
 * palettes (never throws, never invents a ratio).
 */
export function mutedAdaptation(palette: ColorPalette): { ratio: number; adapted: boolean } | null {
  const hex = /^#[0-9a-fA-F]{6}$/;
  if (!palette || typeof palette.muted !== "string" || typeof palette.background !== "string") return null;
  if (!hex.test(palette.muted) || !hex.test(palette.background)) return null;
  const ratio = contrastRatio(palette.muted, palette.background);
  return { ratio, adapted: ratio < BODY_CONTRAST_FLOOR };
}
