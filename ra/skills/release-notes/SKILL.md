---
name: release-notes
description: Turn a range of commits into honest release notes — user-visible changes grouped and verified against the diff, breaking changes first, nothing claimed that did not ship.
when-to-use: Cutting a release, publishing a changelog entry, or telling users what changed between two versions.
---

# Release notes

## Purpose

Release notes are a contract with the reader: what changed for them,
what might break, what they must do. The failure modes are the commit
dump (forty internal messages nobody can parse) and the highlight reel
(three shiny features, silence about the breaking change). This skill
builds notes from the actual diff, grouped by user impact, with every
claim traceable to a change that shipped.

The release to write notes for: $ARGUMENTS

## When to use

- Tagging a version or publishing a build users will install.
- A changelog entry for a batch of merged work.
- Announcing an update where users must act (migrate, re-auth, opt in).

Do not use it for internal status reports — that is a different
audience and a different honesty problem. Do not write notes for a
release that has not been built and tested; notes describe the
artifact that exists, not the one intended.

## Method

1. **Fix the range.** Previous release tag or commit to this one:
   `git log <prev>..<this> --oneline` plus the diff stat. The range is
   stated in the notes or the changelog heading, so a reader can audit
   the claim. Unreleased or reverted work is excluded, however good
   the commit message sounded.
2. **Verify against the diff, not the messages.** Commit messages
   lie by optimism and by staleness. Spot-check each claimed change
   in the diff; a feature behind a flag that defaults off is noted
   as such, with how to enable it.
3. **Group by user impact.** Breaking changes and required actions
   first, then new features, then fixes, then internal changes in one
   compressed line or omitted. Each item says what the user can now
   do or what stops going wrong — not which module was refactored.
4. **Breaking means breaking.** Removed flags, changed defaults,
   migrated formats, dropped platforms: named explicitly with the
   migration path and, where it exists, the version that will remove
   the old behaviour. If nothing breaks, say so in one line.
5. **Numbers are measured or absent.** Test counts, performance
   claims, and size changes come from runs on the release artifact,
   labelled with their scope. No "faster" without a before/after;
   no "more stable" without saying what stopped crashing.
6. **Credit and provenance.** Contributors named as they wish to be
   named; generated or recorded evidence labelled as such. Known
   issues that ship anyway are listed — a known-issues section is
   cheaper than a support thread.
7. **Read it as an upgrader.** Could a user on the previous version
   decide in one minute whether to upgrade and what to do after?
   If the notes need the codebase open to understand, rewrite.

## Anti-patterns

- Pasting `git log` output and calling it notes.
- Announcing the roadmap as if it shipped.
- Burying a breaking change under "miscellaneous improvements".
- Version numbers, dates, or download links copied from the last
  release and not re-checked.
- "Bug fixes and performance improvements" with nothing named.
- Notes written before the release artifact passed its tests.

## Done when

- [ ] The commit range is fixed and every claim traces to the diff.
- [ ] Breaking changes and required actions lead, with migration paths.
- [ ] Items are grouped by user impact, in user language.
- [ ] Every number was measured on the release artifact, scope labelled.
- [ ] Known issues are listed; an upgrader can decide in one minute.
