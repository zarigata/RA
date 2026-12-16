# FEVERBUG — proposed total rebrand (FeverDream.dev, 2026-12-16)

Owner direction: abandon RA's Egyptian mythology and existing visual identity. Use the owner's EZpenguin as the sibling-product style reference. Preserve Ponytail's usability and the harness repair mandates. This is a proposed name and visual system for owner sign-off, not permission to rename the repository, delete data, or publish a release. Existing RA repository remains the engineering source of truth until approval.

## Proposed visual reference

![Original FEVERBUG Y2K weirdcore visual concept](assets/feverbug-brand-concept.webp)

Concept generated for the owner's review; optimized WebP in this branch. This is an original mood board, not a final standalone logo or production screenshot. Use its mascot silhouette, CRT head, violet/lime split and retro ink treatment as guide; produce separate approved brand assets before rollout.

## Name and character
- Working name: FEVERBUG (display wordmark FEVERBUG; prose FeverBug; command `feverbug`, optionally `fb` only after collision checking). By FeverDream.dev. Before promotion check GitHub/npm/PyPI/brew/binary conflicts, domain and trademark availability; search is not a clearance opinion.
- Positioning: local-first, provider-agnostic AI coding agent, with evidence-driven cloud escalation and verification. Not a malware/virus tool.
- Main tagline: "Code like it's 1999. Think like it's tomorrow."
- Secondary short line: "Your machine. Your rules."
- Tone: irreverent, a little uncanny, clever, concise. Treat users as engineers and tinkerers. No false sentience, superhuman promises, fake superlatives, fake metrics or jokes in errors/permissions.
- Mascot concept: living computer bug, an original six-legged electric beetle/gremlin with a chunky translucent violet CRT-monitor head, two mismatched neon phosphor eyes on the screen (slightly surreal early generative AI), bent antennae with glowing tips, cream plastic details, thick black ink outlines and rough screenprint texture, an expressive mischievous smile. Not a penguin, not a real product/logo, no skulls or Egyptian symbols. The mascot should read as chaotic but useful and friendly. Keep a minimal icon silhouette for favicon/terminal, and detailed artwork only on marketing, optional welcome/about and stickers. Do not make the mascot cover the coding surface.

## FeverDream family design
Read the actual sibling reference https://github.com/zarigata/EZpenguin including docs/WEBSITE.md, docs/assets/style.css, docs/assets/ezpenguin-logo.webp and docs/assets/social-preview.png. EZpenguin uses wild cartoon mascot, acid green #CAFF16, lilac #B6A0FF, dark green-black ground #10110F, bold display type, desktop-style buttons/window headers and pixel borders. Borrow the visual grammar, do not reuse its penguin or copy the entire website layout. FEVERBUG should belong to the same family while owning violet/CRT/early AI weirdcore as its own signature.

Proposed palette (adjust contrast pairings after measuring):
- void #111019, ink #F1EFE7, muted #B4B1C5, panel #1B1928, bevel #3D3752
- plasma violet #AC91FF (brand primary), acid lime #CAFF16 (active/positive accent shared with EZpenguin), CRT cyan #70F4DA (info), electric coral #FF6D85 (errors), amber #FFCB68 (warning)
- cream case #E8DFC7, black ink #121117; light theme warm canvas #F5F2E8 and dark ink; verify AA body contrast in both themes. Never use color alone.
- Display type: chunky condensed italic/tech arcade wordmark, system fallback Impact/Arial Black. App body: readable system sans or Verdana; code/status: ui-monospace/Lucida Console/Monaco. No remote font dependency.
- Public website/README: old webpage energy, Y2K desktop-window title bars, 1px pixel borders with occasional hard offset shadow, subtle dot matrix/checkerboard pattern, asymmetrical bold hero and mascot, analog scanline/low-resolution glitch motifs in noninteractive art. Optional decorative early-AI textures: uncanny gradient blobs, weird 3D wireframes, mismatched geometry, pixel failures. No flashing, animation required, fake OS security dialog or deceptive download controls.
- Product UI: clean, functional, Ponytail-like layout/spacing/status presentation, compact and crisp. Use restrained violet/lime accents and thin retro chrome as framing, not competing decoration. Default calm dark/light/system, optional EXE/CRT theme for stronger weirdcore. Never apply texture/scanlines across code, diff, text or accessibility-critical surfaces. No full-screen splash or audio by default.

## Product nomenclature (override prior Egyptian branding)
Public shell FEVERBUG CLI / FEVERBUG Workspace / FEVERBUG Board / FEVERBUG Band. Retire god names in normal UI. Functional role names: Planner, Builder, Verifier, Reviewer, Researcher, Memory, Router; internal ids stay stable until migration registry is proven. Keep advanced agent graph, skills and providers available. No anthropomorphic fake progress. Keep existing HORUS project separate; no claim it is part of this product unless explicitly integrated. All service/provider status remains accurate.
Example launch:
```text
FEVERBUG / by FeverDream.dev                         local-first
~/projects/builder  ·  main

> fix the tests

  Read 4 files
  Edited src/parser.ts   +8 -2
  Tests: 24 passed

  Qwen · LAN · 18.4s · 8.2k tokens · $0 cloud spend
> _
```
Illustrative only, never seed as live values. Brand visible once, task content dominant. Compact Band expandable; Board historical data and Workspace actual coding separate as specified in RA-DAILY-DRIVER-UX-V2.md.

## Exact rollout checklist
1. Brand assets: get owner sign-off on name and concept. Create original mascot artwork transparent master PNG/WebP, high contrast one-color small icon/terminal ASCII and vector wordmark, 16/32/64/128/256 favicons/icons, dark/light lockups, 1200x630 social card, README header, release badge, website hero. Include source/license/provenance. Keep optimized assets locally served and low weight; no third-party logo or assets.
2. Inventory all human-visible RA, Relic Agent, Anubis, Egyptian references: README, docs/wiki, CLI help/version/startup, prompts, Board titles, session export, browser metadata/favicons, theme names, install/update scripts, package metadata, social/release assets, logs, tests, i18n. Separate brand labels from protocol/internal identifiers. Do not mass search-replace across code or mutate historical benchmark rows. New visible UI label FEVERBUG only on approved implementation; docs say formerly RA during migration.
3. Create central brand registry for display name, command, version, author link, theme tokens, asset paths. Maintain original version numbers/history/licensing. Ensure all UI surfaces share actual state not independent mock rendering. CLI/Board work must pass existing UX acceptance. Keep existing configuration keys and aliases (`ra`, `anubis`, RA_* env, project RA.md, ~/.ra, old schema keys) as backward-compatible inputs initially, with clear transition docs. Avoid silently rewriting user project config. New `feverbug` launcher should dispatch the same CLI. Test PATH collision, opt-in migration, idempotency, rollback and recovery of checkpoints, sessions, skills, permissions, budgets, endpoints, aliases, local-only flags. Do not copy secrets to extra files. No destructive rename, symlink overwrite, GitHub repo rename, package publish, history rewrite or removal of legacy commands without owner review. 
4. Marketing site, install docs, wiki and GitHub README: follow actual EZpenguin layout principles and mascot energy, but distinct palette/structure and original art. Primary actions: install/start, documentation, source, verified benchmarks. Accurate compatibility limits and real version. No claims of superiority before valid live comparisons; no imitation of proprietary product UI.
5. Test with same fixture/hardware before and after. Run CLI --help/version, JSON/NDJSON and legacy/new commands, PTY snapshots at 40/80/120 cols, actual browser runs 375/768/1440, dark/light accessibility, offline launch and no external dependencies, security/approval/cancel and resume, upgrade from current RA state. Run `bash scripts/verify-release.sh`. Publish actual before/after screenshots plus actual results. No rebranding changes to harness configuration, inference/prompt logic or metrics except mandated evidence-driven improvements. Owner visual approval required.

## Artistic generation brief
Design an original Y2K underground developer-tool brand concept board: FEVERBUG, by FeverDream.dev. Use a mischievous electric CRT-headed beetle mascot in a gritty hand-inked sticker illustration, translucent violet plastic, off-white highlights, vivid acid lime screen phosphor, subtle cyan and coral. Surround with restrained retro desktop-window details, halftone, weirdcore low-res surreal wireframe shapes. Bold legible wordmark. Show one small icon and a simple terminal/Board visual direction distinct from the reference. Dark violet-black background. No Egyptian art, penguin, famous characters, proprietary OS logo or mock performance claims. Treat as mood/concept, not a production screenshot. Generate separate transparent mascot and high-resolution logo after approval.

## Priority and handoff
Continue P0 harness gate and regression work; brand is not a substitute for reliability. Use RA-PONYTAIL-ENGINEERING.md and RA-DAILY-DRIVER-UX-V2.md as functional truth, this file as updated visual truth. A staged branding PR is acceptable before name approval; no public rename until approved. Capture changes and real tests, not a roadmap alone.
