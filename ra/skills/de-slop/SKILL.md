---
name: de-slop
description: Review and fix AI-slop tells in UI and code — generic gradients, glassmorphism, emoji icons, flat hierarchy, fake data — replacing them with real design decisions.
when-to-use: A screen, page, or codebase looks machine-generated, or before showing any UI work to a human for judgement.
---

# De-slop

## Purpose

AI-generated interfaces share a look: purple-blue gradients, frosted
glass cards, emoji as icons, everything rounded, everything centred,
three identical feature cards, and numbers nobody measured. It reads as
"generated" in two seconds and it buries the actual content. De-slop is
the review pass that finds those tells and replaces each one with a
deliberate decision: a real palette, a type hierarchy, a spacing system,
drawn marks, honest states.

The surface to review: $ARGUMENTS

## When to use

- Before any UI is shown to a human whose judgement matters.
- A screen looks "fine" but generic — no identity, no hierarchy.
- Copy is full of filler ("seamless", "elevate", "unlock", "delve").
- Code has the same disease: needless abstraction, comments restating
  the line below them, error handling for impossible cases.

Do not use it to redecorate a working, already-designed surface to your
own taste. De-slop removes tells; it does not impose a new identity
over an approved one.

## Method

1. **Look at the real thing.** Render it or screenshot it, desktop and
   narrow. Never grade a UI from its source code alone.
2. **Kill the gradient-and-glass default.** No purple/blue gradient
   backgrounds, no glassmorphism (frosted translucent cards over blur),
   no glow shadows. Pick a palette with a reason: a ground, a surface,
   ink for text, one accent used sparingly. Flat colour, chosen on
   purpose, beats a gradient chosen by habit.
3. **Replace emoji icons with drawn marks.** Inline SVG or CSS shapes in
   one consistent stroke/fill language. Emoji render differently on every
   platform and instantly date the work as generated.
4. **Build a type hierarchy.** At most two families. Sizes step by a
   ratio, not by feel; weight and colour separate levels, not just size.
   Body text is readable first: check contrast numerically (4.5:1 for
   body text), especially muted browns and greys on tinted grounds.
5. **Use a spacing system.** One base unit (4 or 8 px), every margin and
   padding a multiple of it. Alignment to a grid the eye can find.
   Inconsistent spacing is the loudest amateur tell after gradients.
6. **Honest states.** Empty states say what is empty and what to do
   next, in the product's voice — not a stock illustration and "Nothing
   here yet!". Loading, error, and offline states exist and name the
   actual problem. Every number on screen comes from a real store;
   no simulated metrics, no decorative charts with invented data.
7. **Cut the copy.** Delete filler adjectives and throat-clearing.
   Labels name the thing ("Run tests", not "Get started"). If a
   sentence could sit on any product's page, rewrite it or remove it.
8. **Same pass on code.** Remove abstractions with one caller, comments
   that narrate the obvious, defensive branches for states that cannot
   occur. Prefer the boring, direct implementation a maintainer would
   write.
9. **Re-render and compare.** Before/after screenshots, both widths.
   Check focus order, keyboard reach, and reduced-motion behaviour
   while you are there.

## Anti-patterns

- Swapping one default for another: gradient removed, but now every
  card is the same bordered box with the same shadow.
- "Premium" as a synonym for dark background plus gold text.
- Centring everything because left-aligned looked empty.
- Adding animation to hide that nothing is happening; motion must
  explain a change or it goes.
- Grading your own work PASS from a thumbnail. Zoom in; check the
  narrow viewport; read the actual words on the screen.
- Invented testimonials, fake counts, placeholder avatars shipped as if
  real.

## Done when

- [ ] No gradient/glass/emoji-icon tells remain, or each survivor has a
      written reason tied to the product's identity.
- [ ] Type hierarchy is visible at a squint; body contrast measures
      at least 4.5:1.
- [ ] Spacing follows one system; alignment is consistent.
- [ ] Empty/loading/error states are honest and specific; every number
      is real and traceable to its source.
- [ ] Before/after screenshots (desktop + narrow) prove the change.
