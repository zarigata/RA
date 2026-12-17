# FEVERBUG production brand assets — provenance (P12.5 slice 12)

- Source: original hand-authored vector geometry written in-repo in
  `scripts/brand-assets.ts` (CRT-beetle mascot, one-color icon,
  segment-letterform wordmark — filled paths, no webfont). Colours are
  BRAND registry tokens from `ra/src/brand.ts` only (violet
  `#AC91FF`, lime `#CAFF16`, cyan `#70F4DA`, void
  `#111019`, cream `#E8DFC7`, black ink `#121117`,
  panel3 `#2C2845`, coral `#FF6D85`, amber `#FFCB68`,
  ink `#F1EFE7`, light violet `#4A2BC4`).
- Not used: the concept mood board
  (`docs/muse/assets/feverbug-brand-concept.webp`), any traced or
  third-party art, any generated image, EZpenguin assets.
- Ownership/license: project-owned artwork, same licence as the
  repository (see repo licence file); no third-party rights claimed
  or needed. Director eyeball is the craft gate (slices 1-12 owed);
  crew eyeball provisional.
- Regenerate: `bun scripts/brand-assets.ts` (SVG + ASCII written
  directly; PNG rasters via local ImageMagick `convert -background
  none -density 288 <svg> -resize <WxH>! -define png:format=png32
  -strip <png>`). Zero new runtime dependencies.
- Placement PROVISIONAL: `assets/brand/` (production assets) vs
  `docs/assets/` (dated captures/proofs) — director may move.
- Residuals: website hero, release badge (P12.5(a) remainder);
  marketing/README copy (c); checklist (d); EXE/CRT optional theme.

| file | bytes |
|---|---|
| ascii.txt | 73 |
| favicon-128.png | 9311 |
| favicon-16.png | 816 |
| favicon-256.png | 23784 |
| favicon-32.png | 2002 |
| favicon-64.png | 4523 |
| favicon.svg | 885 |
| icon-onecolor.svg | 483 |
| lockup-dark.png | 65894 |
| lockup-dark.svg | 5979 |
| lockup-light.png | 65884 |
| lockup-light.svg | 5981 |
| mascot.png | 63485 |
| mascot.svg | 3926 |
| readme-header.png | 75132 |
| readme-header.svg | 6624 |
| social-card.png | 97881 |
| social-card.svg | 6708 |
| wordmark.svg | 2121 |
| **total (excl. this doc)** | **441492** |
