# FEVERBUG production brand assets — provenance (P12.5 slices 12-13)

- Source: original hand-authored vector geometry written in-repo in
  `scripts/brand-assets.ts` (CRT-beetle mascot, one-color icon,
  segment-letterform wordmark — filled paths, no webfont; slice 13 adds
  the 1600x800 website hero (PNG raster 1200x600, SVG is the master)
  + 420x120 release badge, dark/light,
  reusing that geometry — badge is version-agnostic, no version,
  metrics, or superiority claim). Colours are
  BRAND registry tokens from `ra/src/brand.ts` only (violet
  `#AC91FF`, lime `#CAFF16`, cyan `#70F4DA`, void
  `#111019`, cream `#E8DFC7`, black ink `#121117`,
  panel3 `#2C2845`, coral `#FF6D85`, amber `#FFCB68`,
  ink `#F1EFE7`, muted `#B4B1C5`, light violet `#4A2BC4`,
  light canvas `#F5F2E8`, light cyan `#0B6B5C`, light muted
  `#45415C`).
- Not used: the concept mood board
  (`docs/muse/assets/feverbug-brand-concept.webp`), any traced or
  third-party art, any generated image, EZpenguin assets.
- Ownership/license: project-owned artwork, same licence as the
  repository (see repo licence file); no third-party rights claimed
  or needed. Director eyeball is the craft gate (slices 1-13 owed);
  crew eyeball provisional.
- Regenerate: `bun scripts/brand-assets.ts` (SVG + ASCII written
  directly; PNG rasters via local ImageMagick `convert -background
  none -density 288 <svg> -resize <WxH>! -define png:format=png32
  -strip <png>`). Zero new runtime dependencies.
- Placement PROVISIONAL: `assets/brand/` (production assets) vs
  `docs/assets/` (dated captures/proofs) — director may move.
- Residuals: marketing/README copy (c); checklist (d); EXE/CRT
  optional theme. P12.5(a) asset list complete with slice 13.

| file | bytes |
|---|---|
| ascii.txt | 73 |
| favicon-128.png | 9311 |
| favicon-16.png | 816 |
| favicon-256.png | 23784 |
| favicon-32.png | 2002 |
| favicon-64.png | 4523 |
| favicon.svg | 885 |
| hero-dark.png | 104152 |
| hero-dark.svg | 6837 |
| hero-light.png | 126832 |
| hero-light.svg | 6839 |
| icon-onecolor.svg | 483 |
| lockup-dark.png | 65894 |
| lockup-dark.svg | 5979 |
| lockup-light.png | 65884 |
| lockup-light.svg | 5981 |
| mascot.png | 63485 |
| mascot.svg | 3926 |
| readme-header.png | 75132 |
| readme-header.svg | 6624 |
| release-badge-dark.png | 21699 |
| release-badge-dark.svg | 6273 |
| release-badge-light.png | 25275 |
| release-badge-light.svg | 6275 |
| social-card.png | 97881 |
| social-card.svg | 6708 |
| wordmark.svg | 2121 |
| **total (excl. this doc)** | **745674** |
