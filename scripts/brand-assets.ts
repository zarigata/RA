// P12.5 slices 12-13 — FEVERBUG production brand assets (core pack
// + website hero / release badge, slice 13).
// Hand-authored original vector geometry in BRAND registry tokens;
// no traced art, no concept-webp reuse, no webfont (wordmark is
// filled path letterforms). Regenerate: bun scripts/brand-assets.ts
// Rasters via ImageMagick `convert` (local tooling, zero runtime deps).
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, brandFaviconSvg } from "../ra/src/brand.ts";

const D = BRAND.theme.dark, L = BRAND.theme.light;
const OUT = join(import.meta.dir, "..", "assets", "brand");
mkdirSync(OUT, { recursive: true });
const files: string[] = [];
function write(name: string, body: string) {
  // Hostile guard: generated SVGs must never carry script, external
  // references, or remote fonts — refuse to emit rather than ship one.
  if (name.endsWith(".svg")) {
    const stripped = body.replace("http://www.w3.org/2000/svg", "");
    if (/<script|href=|@import|url\(\s*['"]?https?:|https?:\/\//i.test(stripped))
      throw new Error(`refusing to emit ${name}: external/script reference`);
  }
  writeFileSync(join(OUT, name), body.endsWith("\n") ? body : body + "\n");
  files.push(name);
}
function raster(svg: string, png: string, w: number, h = w) {
  const r = Bun.spawnSync(["convert", "-background", "none", "-density", "288",
    join(OUT, svg), "-resize", `${w}x${h}!`, "-define", "png:format=png32",
    "-strip", join(OUT, png)]);
  if (r.exitCode !== 0) throw new Error(`convert ${png}: ${r.stderr.toString()}`);
  files.push(png);
}

/* ---- mascot geometry (512 box, transparent) ---- */
// Six bent legs + bent antennae, thick ink under-stroke, colour core.
function mascot(): string {
  const leg = (d: string) =>
    `<path d="${d}" fill="none" stroke="${D.blackInk}" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${d}" fill="none" stroke="${D.violet}" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
  const legs = [
    "M150 300 L78 268 L44 306", "M142 356 L62 356 L34 402", "M156 414 L92 456 L66 502",
    "M362 300 L434 268 L468 306", "M370 356 L450 356 L478 402", "M356 414 L420 456 L446 502",
  ].map(leg).join("");
  const ant = (d: string, cx: number, cy: number, tip: string) =>
    `<path d="${d}" fill="none" stroke="${D.blackInk}" stroke-width="26" stroke-linecap="round"/>` +
    `<path d="${d}" fill="none" stroke="${D.violet}" stroke-width="11" stroke-linecap="round"/>` +
    `<circle cx="${cx}" cy="${cy}" r="21" fill="${tip}" stroke="${D.blackInk}" stroke-width="10"/>`;
  return legs +
    ant("M196 96 C160 58 128 52 96 30", 92, 28, D.lime) +
    ant("M316 96 C352 58 384 52 416 30", 420, 28, D.cyan) +
    // beetle shell: split wing cases under the CRT head
    `<path d="M256 252 C176 252 128 322 128 402 C128 468 182 508 256 508 C330 508 384 468 384 402 C384 322 336 252 256 252 Z" fill="${D.violet}" stroke="${D.blackInk}" stroke-width="14"/>` +
    `<path d="M256 252 C336 252 384 322 384 402 C384 468 330 508 256 508 Z" fill="${D.panel3}"/>` +
    `<rect x="246" y="262" width="20" height="236" rx="10" fill="${D.lime}"/>` +
    `<circle cx="188" cy="352" r="17" fill="${D.cream}"/><circle cx="212" cy="428" r="12" fill="${D.cyan}"/>` +
    `<circle cx="326" cy="352" r="17" fill="${D.lime}"/><circle cx="302" cy="428" r="12" fill="${D.cream}"/>` +
    `<path d="M160 300 C176 282 200 270 226 266" fill="none" stroke="${D.cream}" stroke-width="13" stroke-linecap="round"/>` +
    // CRT head: cream case, void screen, mismatched phosphor eyes
    `<rect x="128" y="84" width="256" height="196" rx="42" fill="${D.cream}" stroke="${D.blackInk}" stroke-width="14"/>` +
    `<rect x="152" y="106" width="208" height="138" rx="28" fill="${D.void}"/>` +
    `<path d="M168 128 H344 M168 222 H344" stroke="${D.cyan}" stroke-width="5" stroke-linecap="round" opacity="0.55"/>` +
    `<circle cx="212" cy="162" r="24" fill="${D.lime}"/><circle cx="220" cy="154" r="8" fill="${D.void}"/>` +
    `<rect x="282" y="140" width="42" height="42" rx="10" fill="${D.cyan}"/><circle cx="296" cy="154" r="7" fill="${D.void}"/>` +
    `<path d="M216 206 C238 228 276 228 298 204" fill="none" stroke="${D.lime}" stroke-width="11" stroke-linecap="round"/>` +
    `<circle cx="182" cy="262" r="9" fill="${D.coral}"/><circle cx="212" cy="262" r="9" fill="${D.amber}"/>` +
    `<rect x="292" y="254" width="62" height="15" rx="7" fill="${D.blackInk}"/>` +
    `<circle cx="128" cy="182" r="17" fill="${D.violet}" stroke="${D.blackInk}" stroke-width="9"/>` +
    `<circle cx="384" cy="182" r="17" fill="${D.violet}" stroke="${D.blackInk}" stroke-width="9"/>`;
}
const svg = (vb: string, body: string, title: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" role="img" aria-label="${title}"><title>${title}</title>${body}</svg>`;

write("mascot.svg", svg("0 0 512 512", mascot(), "FEVERBUG CRT-beetle mascot"));

/* ---- one-color small icon (single fill, reads at 16px) ---- */
const mono = D.blackInk;
write("icon-onecolor.svg", svg("0 0 64 64",
  `<path fill="${mono}" fill-rule="evenodd" d="M14 6 L22 16 H42 L50 6 L54 10 L45 20 H19 L10 10 Z ` +
  `M12 20 H52 V42 H12 Z M18 26 H29 V37 H18 Z M35 26 H46 V37 H35 Z ` +
  `M20 44 H44 C50 48 52 54 50 60 H14 C12 54 14 48 20 44 Z ` +
  `M12 46 L4 42 L2 47 L11 52 Z M12 54 L5 58 L8 62 L14 58 Z M52 46 L60 42 L62 47 L53 52 Z M52 54 L59 58 L56 62 L50 58 Z"/>`,
  "FEVERBUG one-color icon"));

/* ---- colour small icon = production favicon shapes, transparent ---- */
write("favicon.svg", brandFaviconSvg());

/* ---- wordmark: filled segment letterforms, sheared, no font ---- */
type Seg = [number, number, number, number]; // x,y,w,h in 76x112 cell
const GLYPH: Record<string, Seg[]> = {
  F: [[0,0,20,112],[0,0,72,20],[0,46,58,18]],
  E: [[0,0,20,112],[0,0,72,20],[0,46,58,18],[0,92,72,20]],
  V: [], // diagonal polygons below
  R: [[0,0,20,112],[0,0,66,20],[46,0,20,64],[0,46,66,18]],
  B: [[0,0,20,112],[0,0,62,20],[42,0,20,112],[0,46,62,18],[0,92,62,20]],
  U: [[0,0,20,112],[56,0,20,112],[0,92,76,20]],
  G: [[0,0,76,20],[0,0,20,112],[0,92,76,20],[56,52,20,60],[34,52,42,18]],
};
function wordmark(main: string, accent: string): string {
  const word = "FEVERBUG";
  let out = "", x = 0;
  for (const ch of word) {
    const fill = x >= 5 * 92 ? accent : main;
    if (ch === "V") {
      out += `<path fill="${fill}" d="M${x} 0 h22 L${x + 38} 76 L${x + 54} 0 h22 L${x + 50} 112 H${x + 26} Z"/>`;
    } else if (ch === "R") {
      out += GLYPH.R!.map(([a,b,w,h]) => `<rect x="${x+a}" y="${b}" width="${w}" height="${h}" fill="${fill}"/>`).join("") +
        `<path fill="${fill}" d="M${x+34} 64 h22 L${x+76} 112 h-24 L${x+34} 82 Z"/>`;
    } else {
      out += GLYPH[ch]!.map(([a,b,w,h]) => `<rect x="${x+a}" y="${b}" width="${w}" height="${h}" fill="${fill}"/>`).join("");
    }
    x += 92;
  }
  // antenna tick over the final G — the bug in the word
  out += `<path d="M${x - 30} -6 L${x - 6} -34" stroke="${accent}" stroke-width="11" stroke-linecap="round"/>` +
    `<circle cx="${x - 2}" cy="-38" r="11" fill="${accent}"/>`;
  return `<g transform="translate(24 52) skewX(-7)">${out}</g>`;
}
const WM_W = 24 + 8 * 92 + 40, WM_H = 190;
write("wordmark.svg", svg(`0 0 ${WM_W} ${WM_H}`, wordmark(D.ink, D.lime), "FEVERBUG wordmark"));

/* ---- lockups (transparent; dark = for dark ground, light = for light) ---- */
function lockup(main: string, accent: string, title: string) {
  return svg(`0 0 ${512 + WM_W + 30} 512`,
    `<g>${mascot()}</g><g transform="translate(${512 + 30} 161) scale(1)">${wordmark(main, accent)}</g>`, title);
}
write("lockup-dark.svg", lockup(D.ink, D.lime, "FEVERBUG lockup for dark backgrounds"));
write("lockup-light.svg", lockup(D.blackInk, L.violet, "FEVERBUG lockup for light backgrounds"));

/* ---- social card 1200x630 + README header 1600x400 ---- */
function card(w: number, h: number, title: string) {
  const dots = `<defs><pattern id="dots" width="44" height="44" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="3" fill="${D.panel3}"/></pattern></defs><rect width="${w}" height="${h}" fill="url(#dots)"/>`;
  const ms = h * 0.78, mx = w * 0.045, my = (h - ms) / 2;
  const tx = mx + ms + w * 0.04, scale = Math.min((w - tx - w * 0.04) / WM_W, h * 0.42 / WM_H);
  return svg(`0 0 ${w} ${h}`,
    `<rect width="${w}" height="${h}" fill="${D.void}"/>${dots}` +
    `<rect x="14" y="14" width="${w - 28}" height="${h - 28}" fill="none" stroke="${D.violet}" stroke-width="4"/>` +
    `<g transform="translate(${mx} ${my}) scale(${ms / 512})">${mascot()}</g>` +
    `<g transform="translate(${tx} ${h * 0.20}) scale(${scale})">${wordmark(D.ink, D.lime)}</g>` +
    `<text x="${tx + 6}" y="${h * 0.20 + WM_H * scale + h * 0.11}" font-family="Verdana, Geneva, sans-serif" font-size="${Math.round(h * 0.040)}" fill="${D.ink}">Code like it's 1999. Think like it's tomorrow.</text>` +
    `<text x="${tx + 6}" y="${h * 0.20 + WM_H * scale + h * 0.19}" font-family="Verdana, Geneva, sans-serif" font-size="${Math.round(h * 0.034)}" fill="${D.cyan}">by FeverDream.dev — formerly RA</text>`,
    title);
}
write("social-card.svg", card(1200, 630, "FEVERBUG social card"));
write("readme-header.svg", card(1600, 400, "FEVERBUG README header"));

/* ---- website hero 1600x800, dark + light (slice 13, assets only) ---- */
// Calm flat ground, no texture over text; mascot right, wordmark +
// registry tagline left. Text is registry-sourced, no claims/metrics.
function hero(dark: boolean) {
  const bg = dark ? D.void : L.canvas;
  const main = dark ? D.ink : D.blackInk;
  const accent = dark ? D.lime : L.violet;
  const frame = dark ? D.violet : L.violet;
  const sub = dark ? D.cyan : L.cyan;
  const muted = dark ? D.muted : L.muted;
  const [tag1, tag2] = ["Code like it's 1999.", "Think like it's tomorrow."];
  if (`${tag1} ${tag2}` !== BRAND.tagline) throw new Error("hero tagline drifted from registry");
  const font = `font-family="Verdana, Geneva, sans-serif"`;
  return svg("0 0 1600 800",
    `<rect width="1600" height="800" fill="${bg}"/>` +
    `<rect x="18" y="18" width="1564" height="764" fill="none" stroke="${frame}" stroke-width="4"/>` +
    `<rect x="18" y="18" width="56" height="12" fill="${accent}"/>` +
    `<rect x="1526" y="770" width="56" height="12" fill="${accent}"/>` +
    `<g transform="translate(985 122) scale(${556 / 512})">${mascot()}</g>` +
    `<g transform="translate(92 196) scale(0.92)">${wordmark(main, accent)}</g>` +
    `<rect x="98" y="408" width="180" height="10" fill="${accent}"/>` +
    `<text x="96" y="492" ${font} font-size="42" fill="${main}">${tag1}</text>` +
    `<text x="96" y="550" ${font} font-size="42" fill="${main}">${tag2}</text>` +
    `<text x="96" y="634" ${font} font-size="30" fill="${sub}">${BRAND.secondaryLine}</text>` +
    `<text x="96" y="686" ${font} font-size="26" fill="${muted}">by ${BRAND.author} — formerly ${BRAND.formerly}</text>`,
    dark ? "FEVERBUG website hero, dark" : "FEVERBUG website hero, light");
}
write("hero-dark.svg", hero(true));
write("hero-light.svg", hero(false));

/* ---- release badge 420x120, dark + light (slice 13) ---- */
// Version-agnostic by design: no version number, no metrics, no
// superiority claim — just the mark, wordmark, and the word release.
function releaseBadge(dark: boolean) {
  const bg = dark ? D.void : L.canvas;
  const main = dark ? D.ink : D.blackInk;
  const accent = dark ? D.lime : L.violet;
  const sub = dark ? D.cyan : L.cyan;
  return svg("0 0 420 120",
    `<rect width="420" height="120" rx="24" fill="${bg}" stroke="${accent}" stroke-width="4"/>` +
    `<g transform="translate(14 14) scale(${92 / 512})">${mascot()}</g>` +
    `<g transform="translate(122 14) scale(0.30)">${wordmark(main, accent)}</g>` +
    `<circle cx="382" cy="34" r="9" fill="${accent}"/>` +
    `<text x="128" y="104" font-family="Verdana, Geneva, sans-serif" font-size="27" letter-spacing="5" fill="${sub}">release</text>`,
    dark ? "FEVERBUG release badge, dark" : "FEVERBUG release badge, light");
}
write("release-badge-dark.svg", releaseBadge(true));
write("release-badge-light.svg", releaseBadge(false));

write("ascii.txt",
  "  \\o/   FEVERBUG\n" +
  "  [o o]  by FeverDream.dev\n" +
  "  \\_v_/  formerly RA\n" +
  "  /|_|\\\n");

raster("mascot.svg", "mascot.png", 512);
for (const s of [16, 32, 64, 128, 256]) raster("favicon.svg", `favicon-${s}.png`, s);
raster("social-card.svg", "social-card.png", 1200, 630);
raster("readme-header.svg", "readme-header.png", 1600, 400);
raster("lockup-dark.svg", "lockup-dark.png", 1024, Math.round(1024 * 512 / (512 + WM_W + 30)));
raster("lockup-light.svg", "lockup-light.png", 1024, Math.round(1024 * 512 / (512 + WM_W + 30)));
raster("hero-dark.svg", "hero-dark.png", 1200, 600);
raster("hero-light.svg", "hero-light.png", 1200, 600);
raster("release-badge-dark.svg", "release-badge-dark.png", 420, 120);
raster("release-badge-light.svg", "release-badge-light.png", 420, 120);

/* ---- provenance (inventory weights from disk) ---- */
const rows = files.sort().map((f) => `| ${f} | ${statSync(join(OUT, f)).size} |`);
const total = files.reduce((n, f) => n + statSync(join(OUT, f)).size, 0);
writeFileSync(join(OUT, "PROVENANCE.md"),
`# FEVERBUG production brand assets — provenance (P12.5 slices 12-13)

- Source: original hand-authored vector geometry written in-repo in
  \`scripts/brand-assets.ts\` (CRT-beetle mascot, one-color icon,
  segment-letterform wordmark — filled paths, no webfont; slice 13 adds
  the 1600x800 website hero (PNG raster 1200x600, SVG is the master)
  + 420x120 release badge, dark/light,
  reusing that geometry — badge is version-agnostic, no version,
  metrics, or superiority claim). Colours are
  BRAND registry tokens from \`ra/src/brand.ts\` only (violet
  \`${D.violet}\`, lime \`${D.lime}\`, cyan \`${D.cyan}\`, void
  \`${D.void}\`, cream \`${D.cream}\`, black ink \`${D.blackInk}\`,
  panel3 \`${D.panel3}\`, coral \`${D.coral}\`, amber \`${D.amber}\`,
  ink \`${D.ink}\`, muted \`${D.muted}\`, light violet \`${L.violet}\`,
  light canvas \`${L.canvas}\`, light cyan \`${L.cyan}\`, light muted
  \`${L.muted}\`).
- Not used: the concept mood board
  (\`docs/muse/assets/feverbug-brand-concept.webp\`), any traced or
  third-party art, any generated image, EZpenguin assets.
- Ownership/license: project-owned artwork, same licence as the
  repository (see repo licence file); no third-party rights claimed
  or needed. Director eyeball is the craft gate (slices 1-13 owed);
  crew eyeball provisional.
- Regenerate: \`bun scripts/brand-assets.ts\` (SVG + ASCII written
  directly; PNG rasters via local ImageMagick \`convert -background
  none -density 288 <svg> -resize <WxH>! -define png:format=png32
  -strip <png>\`). Zero new runtime dependencies.
- Placement PROVISIONAL: \`assets/brand/\` (production assets) vs
  \`docs/assets/\` (dated captures/proofs) — director may move.
- Residuals: marketing/README copy (c); checklist (d); EXE/CRT
  optional theme. P12.5(a) asset list complete with slice 13.

| file | bytes |
|---|---|
${rows.join("\n")}
| **total (excl. this doc)** | **${total}** |
`);
console.log(`brand assets: ${files.length} files, ${total} bytes -> assets/brand/`);
