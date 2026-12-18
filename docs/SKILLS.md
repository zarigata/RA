# RA — Native Skills (P9.4 + P9.6)

A skill is a folder with one `SKILL.md`: frontmatter that says what it is
and when it applies, plus a Markdown body of instructions an agent
follows for a task. Skills are how RA carries method — planning,
debugging, de-slopping a UI — as inspectable text instead of model
folklore. The runtime is `ra/src/skills.ts`; bundled skills live in
`ra/skills/`.

## Sources and precedence

First match wins a name. A local copy always shadows the bundled one.

| Precedence | Source | Location |
| --- | --- | --- |
| 1 (highest) | project | `<cwd>/.ra/skills/`, then `<cwd>/.agents/skills/`, walking up 8 levels (nearest first) |
| 2 | user | `~/.ra/skills/`, then compat dirs `~/.agents/skills/`, `~/.claude/skills/`, `~/.codex/skills/`, `~/.cursor/skills/` (read-only courtesy — RA only writes `~/.ra`) |
| 3 (lowest) | bundled | `ra/skills/` shipped with RA, resolved relative to the module file |

Every registry entry carries its provenance: `name`, `description`,
optional `whenToUse`, absolute `path`, and `source`
(`project` | `user` | `bundled`). Wherever a skill body is injected —
the SKILL tool, slash invocation, `ra skills run` — it is labelled with
that source and path. No anonymous instructions.

## Malformed skills are refused by name

Discovery never crashes on a bad skill, and never silently skips one
either. A folder with a `SKILL.md` is refused, by name, in the
diagnostics list when:

- the folder name is not a valid skill name
  (letters/digits/`-`/`_`, starting with a letter or digit),
- the file is unreadable,
- the frontmatter `name:` does not match the folder name,
- the frontmatter `description:` is missing.

A refused skill still claims its name: a broken project `de-slop` does
not silently fall back to the bundled `de-slop` it was meant to shadow.
The diagnostic points at the file to fix. `ra skills list` prints
diagnostics under the registry; `ra skills show|run <malformed>` exits 3
(config) naming the problem; an unknown skill exits 2 (usage) naming the
known skills. See `docs/EXIT_CODES.md`.

Folders without a `SKILL.md` are not skills and are ignored. Optional
extra files (scripts, references) may sit beside `SKILL.md`; the loader
reads only `SKILL.md`.

## Authoring a skill

```markdown
---
name: review-diff
description: Review a diff for correctness, scope creep, and missing tests.
when-to-use: Before merging any change you did not write.
---

# Review diff

## Purpose
…
## When to use
…
## Method
1. …
   Input arrives here: $ARGUMENTS
## Anti-patterns
- …
## Done when
- [ ] …
```

Frontmatter rules:

- `name` — kebab-case, ≤64 chars, must match the folder name.
- `description` — one line, ≤1024 chars. Shown in listings; write what
  the skill does, not why it is great. Folded (`>`) multi-line values
  are accepted.
- `when-to-use` — optional RA-native trigger hint, shown in listings so
  humans and routers can tell when the skill applies. `whenToUse` and
  `when_to_use` spellings are accepted and normalised. It is an extra
  key under the strict agent-skills.io/Codex subset (`checkSkillStrict`
  flags it as an extra key, not a problem — RA honours it, strict
  importers ignore it).
- CRLF files parse identically to LF files.

Body rules, learned the hard way:

- Concrete beats inspiring. Steps name commands, files, and numbers a
  checker could verify. Delete filler adjectives.
- Include the anti-patterns: the tempting shortcut the skill exists to
  prevent is half its value.
- End with done criteria someone else could run.
- `$ARGUMENTS` receives the full input text; `$1`, `$2`, … receive
  individual words (same semantics as slash commands). Arguments with
  no placeholder to land in are appended under an `Arguments:` label —
  never silently dropped.
- Keep the body focused. Injection is capped at 8000 chars in the SKILL
  tool; a skill that needs more is two skills.

Scaffold one with `ra skills new <name>` — it writes the template to
`~/.ra/skills/<name>/SKILL.md`, refuses invalid names, and refuses to
overwrite an existing skill. If the name shadows a bundled or project
skill, it says so.

## CLI

```sh
ra skills list [--cwd DIR] [--json]        # grouped by source, with when-to-use, provenance, use counts + diagnostics
ra skills show <name> [--cwd DIR] [--json] # frontmatter + body, with provenance + use count
ra skills run <name> [args...] [--json]    # body with $ARGUMENTS substituted, labelled source + path
ra skills new <name> [--json]              # scaffold ~/.ra/skills/<name>/SKILL.md
ra skills import <path|https-url> [--project] [--force] [--yes] [--json] # validate-then-install a skill dir, lone SKILL.md, or fetched SKILL.md
ra skills export <name> <dest-dir> [--force] [--json] # write <dest>/<name>/ portable folder shape (RA fields dropped by name)
ra skills remove <name> [--project] [--yes] [--json] # plan-then-delete one user/project copy (bundled refused)
```

`run` is the injection surface: it prints exactly what would be handed
to an agent, so it can be piped, diffed, or audited before use. It does
not execute anything itself.

Skills are also invocable in-session: the SKILL tool (`SKILL list`,
`SKILL <name>`) and slash invocation (`/<skill-name> args`) resolve
through the same registry and precedence. `config.permission.skill`
(`allow` | `ask` | `deny`, default `allow`) gates the SKILL tool.

## Bundled catalogue (P9.6 + P9 queue wave 2)

| Skill | What it does |
| --- | --- |
| `promptup` | Turn a rough request into a buildable prompt — goal, context, constraints, acceptance criteria — showing the before/after. Method behind `ra promptup` and the Board PromptUp button; never silently replaces the user's words. Per-project memory: relevant conventions from the project-root `AGENTS.md`/`RA.md` fold in labelled (secrets redacted first, caps labelled, user words win conflicts) across CLI (`--cwd`/`--no-project`), Board, and TUI `/promptup`. |
| `de-slop` | Review UI/code for AI-slop tells (purple gradients, glassmorphism, emoji icons, flat hierarchy, fake data) and replace them with real palette, type, spacing, drawn marks, honest states. |
| `plan-first` | Scope, files, order, verification, and risks written before code on multi-file or hard-to-undo work. |
| `test-first` | Failing test before the fix/feature; red-to-green as proof; exact numbers reported. |
| `debug-loop` | Reproduce, narrow, hypothesise, one change at a time; suspect your own test path; pin the regression. |
| `ship-it` | Verify-commit-push checklist: read the diff, green tests with numbers, docs current, small commits, remote verified, residuals named. |
| `refactor-safe` | Behaviour-preserving restructure: state the invariant, characterise first, one mechanical step at a time, green after every step, behaviour changes in separate commits. |
| `review-diff` | Adversarial diff review: every hunk read, correctness/error-paths/tests/scope/secrets checked, findings with file, line, trigger scenario, severity. |
| `docs-writer` | Docs verified against the shipped code: task-first structure, examples executed before commit, limits stated plainly, docs land with the code change. |
| `release-notes` | Notes built from the actual commit range and diff: breaking changes first with migration paths, grouped by user impact, numbers measured or absent. |
| `perf-hunt` | Measurement-first performance work: define slow as a number, baseline honestly, profile to the hot spot, one change, re-measure the same way. |

## Low-context and provenance rules (P7 law)

- Listing is cheap: name, description, and when-to-use only. Bodies are
  loaded on invocation, not carried in every prompt.
- Injection happens only when a skill is invoked (explicitly, or by a
  surface that labels it), never silently for every task.
- Every injected body is labelled with source and path, so a human can
  always answer "whose instructions were those?"
- A skill claiming an effect needs a test. Bundled skills are pinned by
  `ra/tests/skills-native.test.ts` (discovery, frontmatter validity,
  section structure, precedence, refusal, CLI).

## Importing a skill (validate-then-install, provenance shown)

`ra skills import <path>` installs a skill from disk — a skill directory
or a lone `SKILL.md` file (which must name itself in frontmatter) — into
`~/.ra/skills` by default, or `<cwd>/.ra/skills` with `--project`.
`ra skills import <https-url>` fetches a single `SKILL.md` from a URL
under the same contract, plus the hash-before-install rules below.

The full contract is validated **before anything is written**; a bad or
hostile source is refused by name with the reason and nothing is
half-installed (install stages beside the target and renames into place;
`--force` swaps the old copy out only after the new one is staged).
Refused by name: missing `SKILL.md`/description/body, frontmatter name
≠ folder name, invalid/traversal names, symlinks anywhere in the tree
(they can point outside the skill), binary junk in `SKILL.md`, and size
caps (SKILL.md 256 KiB, any file 1 MiB, total 8 MiB, 64 files, depth 4).
Malformed source exits 3 (config); collision/usage exits 2.

**Collisions never silently shadow.** If any visible skill already
claims the name — bundled, user, project, or even a refused diagnostic —
import refuses and names the existing source and path. `--force`
proceeds and says plainly what shadows what under the precedence rules.

**Imported skills are untrusted.** A `scripts/` payload installs inert
(no exec permission; RA never runs skill scripts — the loader reads only
`SKILL.md`) and is labelled untrusted everywhere the skill is shown.
Import leaves a provenance manifest (`.ra-import.json`) beside
`SKILL.md`: source exactly as given, import date, and a sha256 of every
installed file. `ra skills list|show` and the Board (starter cards in
plain words, advanced registry raw) show that provenance, and files
changed/missing since import — or scripts added after import — are
flagged by name. Tamper-evident, not tamper-proof: the manifest is a
local file you own. (PROVISIONAL choices, director may overturn:
collision-anywhere needs `--force`; caps above; lone file must carry
its frontmatter name.)

### Portable context: foreign fields dropped by name, export round-trips

Claude Code / Codex (agentskills.io) skill shapes import under one
honesty rule: fields RA maps (`name`, `description`, `when-to-use`,
`license`, `compatibility`, `metadata`) are kept verbatim with the body
byte-preserved; fields RA does **not** honour (`allowed-tools`,
`disable-model-invocation`, `model`, `context`, `agent`, `hooks`, …)
and unknown fields are **dropped by name** — named in the import
warnings, the `--json` `droppedFields` list, and the provenance
manifest — never silently kept as a false promise and never silently
vanished. A Codex `agents/openai.yaml` sidecar installs inert and is
named as not honoured. The source is never modified. (PROVISIONAL
field sets, director may overturn.)

`ra skills export <name> <dest-dir> [--force]` writes the portable
folder shape `<dest>/<name>/SKILL.md` plus support files (inert,
symlinks refused, same caps family as import): portable fields kept
verbatim, RA-native `when-to-use` and unknown fields dropped by name
in the report, `.ra-import.json` excluded by name, a missing
frontmatter `name:` synthesized from the folder and named. Existing
target refuses without `--force`; the original skill is untouched.
Export → import round-trips losslessly.

### Importing from a URL (hash before install)

`ra skills import https://…/SKILL.md [--project] [--force] [--yes]`
fetches **one** `SKILL.md` — multi-file skills (scripts, references)
stay local-import only, so nothing executable ever arrives over the
network. The fetched body must pass the same frontmatter contract as a
lone file (it must name itself); `Content-Type` is never trusted.

Before anything is written, RA prints the install plan: skill name,
description, source URL, final URL after redirects, byte size, and the
**sha256 of the exact bytes** — then installs only after confirmation:
an interactive prompt on a terminal, or `--yes`. Without a terminal
and without `--yes` it installs nothing and says so (exit 2). `--yes`
still prints the plan. In `--json` mode the plan goes to stderr so
stdout stays machine-readable.

Refused by name, nothing installed:

- plain `http://` to anywhere but loopback (`127.0.0.1`, `localhost`,
  `[::1]` — for local development/testing); non-http(s) schemes;
- URLs with embedded credentials (`user:pass@`) — secrets never enter
  provenance, and the refusal never echoes the URL;
- archive URLs (`.zip`, `.tar`, `.tar.gz`, `.tgz`, …) and archive
  magic bytes (zip/gzip/…) in the body, whatever the URL claimed —
  download, review, import the folder from disk instead;
- redirects: more than 5, loops, missing `Location`, any hop that
  downgrades https to plain http, or lands on a credential/archive/
  non-https URL (every hop is re-checked);
- non-200 responses (named with the status), fetch failures, and
  anything over the 256 KiB `SKILL.md` cap — enforced *while
  streaming*, so an endless body is aborted, not buffered — plus a
  15 s overall timeout;
- binary junk, invalid UTF-8, malformed frontmatter.

**Query strings and fragments are redacted** (`?redacted`) in the plan,
in error messages, and in the provenance manifest, so a signed URL
keeps working without its secret persisting. The manifest records both
the source as given and the final URL after redirects (both redacted),
the fetch date, and the sha256; `ra skills list|show` and the Board
registry show the final URL when it differs, and tamper flags work as
for local imports. There is **no silent update channel**: re-importing
an existing name hits the same collision rule as local import
(`--force` required, naming what shadows what). (PROVISIONAL choices:
https-except-loopback, 5 redirects, 15 s timeout, single-file only,
confirmation required.)

### Adding a skill from the Board (paste or link)

The Board's **Add a skill** panel (starter skills section, advanced
registry, Ctrl+K "Add a skill") is the same contract without the
terminal: paste a whole `SKILL.md` or give an https link, press
**Check it first**, and RA validates the full contract and shows a
preview in plain words — name, what it does, where it came from, a
short fingerprint (sha256) of the exact words, where it will live
(your personal skills by default, or only this project), and any
collision/shadowing or untrusted warning by name. Advanced shows the
raw fields (full sha256, bytes, target directory, provenance).

Nothing is added until you confirm that exact preview. Confirm uses a
one-time approval bound to the previewed content hash, target, and
force flag; the previewed bytes are held server-side, so a link
confirm never re-fetches and installs exactly what was previewed.
Cancel, expiry (10 minutes), a changed collision state, or a replayed
approval install nothing, each named. Editing the text after a
preview cancels that preview. If the name is already taken, the
preview issues no approval at all: a checkbox naming what would be
replaced (or shadowed) must be ticked and the preview re-run with
force before anything can be confirmed — never a silent overwrite.

The browser can never name a filesystem path: path-like fields are
refused by name, the user target is `~/.ra/skills`, and the project
target derives from the daemon's cwd only. Paste/link is single-file
only (no scripts ever arrive this way; multi-file skills stay terminal
folder import). Secret-looking values in the content are
vibeguard-redacted before display and warned about — confirming still
saves the exact previewed text, secrets included, so remove them
first unless you mean it. Credential URLs are refused un-echoed, and
the URL policy above (https/loopback, redirects, archives, caps)
applies unchanged. Provenance source is `pasted in the Board` or the
redacted URL (`sourceKind: "paste" | "url"` in `.ra-import.json`).
While a Board run/workflow is active, preview and confirm refuse 409.
(PROVISIONAL: paste provenance label; force via checkbox + re-preview.)

## Removing a skill (plan-then-delete, shadow reveal stated)

`ra skills remove <name>` deletes exactly one skill folder — the
visible copy by default, or the project copy with `--project` — after
printing a plan and asking for confirmation (`--yes` skips the prompt;
a non-terminal without `--yes` removes nothing, exit 2). The Board
carries the same contract: **Remove…** on a starter skill card or in
the advanced registry (Ctrl+K "Remove a skill") previews in plain
words — "Remove this skill? RA will forget how to do this. You can add
it again later." — and confirm uses a one-time approval (10-minute
expiry) bound to name + origin + folder + content identity. Cancel,
expiry, changed content, or a replayed approval remove nothing, each
named. Advanced shows the raw fields (path, origin, sha256, files).
While a Board run/workflow is active, preview and confirm refuse 409
(confirm keeps the approval until expiry). The browser can never name
a path; path-like fields are refused by name.

The plan names every other copy before anything is deleted. Removing
the visible copy **reveals** the copy underneath (project → user →
bundled) and RA starts using that one — stated before confirm, never
a surprise. Removing a hidden copy says plainly that the visible copy
is unchanged. Provenance (imported from where/when, tamper flags,
inert scripts) and real usage counts ride the plan so removal is
informed; **usage history is kept and labelled** with the skill's
name after removal — real counts stay real. A broken (refused-by-
discovery) RA-owned copy is removable, with its problem named:
cleaning up a broken skill is the point.

Refusals are by name and delete nothing:

- **Bundled** skills are built into RA and cannot be removed; add your
  own copy with the same name to shadow one instead.
- **Compat folders** (`~/.agents`, `~/.claude`, `~/.codex`, `~/.cursor`,
  project `.agents`) are read but never deleted from — RA only removes
  skills from its own folders (`~/.ra/skills`, `<project>/.ra/skills`);
  the refusal names the exact folder for hand deletion.
  (PROVISIONAL, 2026-12-13.)
- **Symlinked** skill folders (or a symlinked `SKILL.md`) are refused
  and never followed; nested symlinks are inventoried as links and
  deleted as links, never chased to their targets.
- **Hostile names** (`../`, absolute paths, backslashes) are never
  treated as paths: the name must match an installed folder name
  exactly, or it matches nothing.
- Folders past the inventory caps (2,000 files / 256 MiB) are refused
  with the caps named — delete that one folder by hand.

Execution re-checks the folder's content identity (inventory hash of
every file and link) against the plan; anything changed since the
preview removes nothing. Exactly the one skill folder is deleted —
siblings, parent folders, and the usage store are untouched.

## Making your own skill from the Board (plain words in, SKILL.md out)

`ra skills new <name>` scaffolds a template in `~/.ra/skills/<name>/`
for hand-editing. The Board carries the starter-friendly version:
**Make your own skill** (starter skills section, advanced registry,
Ctrl+K "Make your own skill") takes a name in plain words, a one-line
"what it does", an optional "when to use it", and the instructions.
Preview derives the kebab-case name, builds the exact `SKILL.md`, and
states in plain words where it would live and what it would cover up
or hide behind — a project copy still wins (the new personal copy is
saved but covered here), a bundled/compat copy is shadowed (not
deleted; remove yours and it comes back). Confirm uses a one-time
approval (10-minute expiry) bound to name + content hash + shadow
state and writes exactly the previewed bytes; cancel, expiry, changed
shadow state, or a replayed approval create nothing, each named.
Advanced shows the raw fields (name, path, sha256, bytes). While a
Board run/workflow is active, preview and confirm refuse 409 (confirm
keeps the approval until expiry). The browser can never name a path;
path-like fields are refused by name.

Refusals are by name and create nothing: an existing personal folder
of that name is never overwritten (remove it first or pick another
name); secret-looking text in any field is refused — a skill body is
shown to the model when the skill is used, so secrets must never be
saved into one; instructions cap at 8,000 chars (the injection cap),
one-line fields at 240. Without a `$ARGUMENTS` placeholder the task is
appended under an "Arguments:" label when used, stated at preview.
Creating a skill runs nothing and counts as no use; the result offers
**Use this skill now** (arming only) when the new copy is the visible
one. Personal skills only for now — project-target creation stays
import/CLI. (PROVISIONAL, 2026-12-15.)

## Making your own skill from the TUI

In the TUI skills browser (`/skills`), **n** — or `/skills new`
(optionally `/skills new <plain-words name>`) anywhere, or the palette
entry — makes a skill without leaving the terminal (2026-12-15).
Plain-words steps first (name → what it does → when to use it,
optional), then the instructions open in `$EDITOR` as a labelled doc
(Name / Description / When to use / `---` / instructions; the three
lines stay editable there). Saving the doc shows the same plain-words
preview as the Board — where it would live, what it covers up or
hides behind — because it runs the exact Board create core
(`BoardSkillNewManager` preview → one-time token → confirm): an
existing personal folder is never overwritten, a bundled/compat copy
is shadowed (not deleted), a project copy still wins and the result
says so, secret-looking text in any field is refused un-echoed,
instructions cap at 8,000 chars, and a busy turn refuses before the
editor opens. Cancel at any step (form Esc, editor quit/failure,
preview Esc — which burns the preview token) creates nothing and
leaves no partial file; saving the untouched template refuses on
empty instructions. On confirm the new skill opens in the read
viewer (Esc returns to the refreshed list) — PROVISIONAL landing.
Personal skills only, like the Board. Creating runs nothing and
counts as no use.

## Removing a skill from the TUI

In the TUI skills browser (`/skills`) or the read viewer, **d** — or
`/skills remove <name> [project|user]` anywhere — removes a skill
without leaving the terminal (2026-12-16), through the exact Board
remove core (`BoardSkillRemoveManager` preview → one-time token →
confirm/deny). The preview is plain words: what the skill does, where
it lives (this project only / your personal skills), what copy is
underneath and would be revealed, usage history kept, warnings, and
the exact folder that would go. Bundled/compat/symlink copies refuse
by name; a skill that changed since the preview removes nothing; a
busy turn refuses. Confirm is **y only** — Enter deliberately does
nothing on the remove preview, so muscle-memory Enter cannot delete
(PROVISIONAL); Esc/n keeps the skill and burns the preview token.
Landing is the refreshed skills list, selection clamped
(PROVISIONAL). Removing runs nothing; usage history stays, labelled
with the skill's name.

## Adding a skill from a link in the TUI

In the TUI skills browser (`/skills`), **i** opens a link form — paste
a link to one `SKILL.md` file, Tab picks your personal skills vs this
project only — or `/skills import <https-url> [project|user]` anywhere
adds without leaving the terminal (2026-12-16), through the exact
Board import core (`BoardSkillImportManager` preview → one-time token
→ confirm/deny). The preview is plain words: what the skill does and
when it applies, where it came from, the untrusted warning (RA did
not write it and never runs scripts for added skills), secret
warnings with values redacted, the exact folder, bytes, and a short
fingerprint. Single-file link only — skills with extra files stay
terminal folder import. Credential links refuse un-echoed and are
never fetched; plain http to a public host refuses by the core URL
policy; empty/oversized links refuse before any fetch; a busy turn
refuses. If the name is taken, the first preview only asks to see the
replace preview — a second explicit preview (force re-preview) is
the one that can install, never a silent overwrite; cancelling at
either step keeps the existing skill untouched. Confirm is **y
only** — Enter deliberately does nothing on the preview, so
muscle-memory Enter cannot add an untrusted skill (PROVISIONAL);
Esc/n cancels, installs nothing, and burns the preview token.
Landing is the read viewer of the added skill (PROVISIONAL). Adding
runs nothing and counts as no use.

## Adding a skill by pasting in the TUI

In the TUI skills browser (`/skills`), **p** opens a paste step —
paste the whole `SKILL.md` text someone sent you, Tab picks your
personal skills vs this project only, Enter checks it — or
`/skills paste [project|user]` anywhere opens the same step
(2026-12-16), through the exact Board import core
(`BoardSkillImportManager` preview `kind: "paste"` → one-time token
→ confirm/deny; provenance recorded as "pasted in the TUI"). The
preview is the same plain words as link import: what the skill does
and when it applies, "pasted by you just now", the untrusted warning,
secret warnings with values redacted, the exact folder, bytes, and a
short fingerprint. Single-file text only — skills with extra files
stay terminal folder import. Pasted text is capped at the core
256 KiB SKILL.md byte cap (an over-cap paste is refused whole, never
truncated); terminal control/escape sequences are stripped on
capture and never echoed raw or installed; empty/whitespace paste
and non-skill text refuse by name (core validation); a busy turn
refuses. If the name is taken, the first preview only asks to see
the replace preview — a second explicit preview is the one that can
install, never a silent overwrite; cancelling at either step keeps
the existing skill untouched. Confirm is **y only** — Enter
deliberately does nothing on the preview (PROVISIONAL); Esc/n
cancels, installs nothing, and burns the preview token. Landing is
the read viewer of the added skill (PROVISIONAL). Adding runs
nothing and counts as no use.

## Finding a skill in the TUI browser

In the TUI skills browser (`/skills`), **/** — or just typing a
plain letter — opens a find line (2026-12-16): type plain words
and the list narrows as you type. Every word must appear in a
skill's name, description, or when-to-use (case-insensitive,
hyphens read as spaces, no fuzzy ranking — the palette already
does fuzzy). **Enter** applies the find and returns to browsing,
where **Enter/v/e/d/n/i/p** act on the filtered row exactly as
before; **Esc** clears the find before it closes the browser
(while typing, and again once applied), landing back on the same
skill in the full list. Backspace edits the find, Ctrl+U clears
the line. A find with no matches says so and names the way back
(fewer words, backspace, Esc for all skills; n/i/p still work).
The find runs over the already-loaded list only — nothing is
fetched, counted, or changed — and hostile filter text is capped
(200 characters, mirroring Board search) with terminal control
sequences stripped, never echoed raw.

## Where a skill came from, and how often it was used (TUI)

The TUI skills browser detail pane and the read viewer header state
provenance and real usage in plain words (2026-12-16) — the same
lines family as Board cards and the remove preview, through the
plain-words and skills-usage cores. An imported skill says where it
came from and when ("You added this skill — a web page at
example.com, 3 days ago. Added skills are untrusted; RA never ran
its scripts."), flags files changed/missing/added since import
("Heads up: …", first three named, the rest counted), names inert
script files, and notes a Board/TUI edit without clearing the
changed-since-import flag. A bundled skill reads "Built into RA";
a hand-written copy honestly says there is no import record.
Usage is the real count from `~/.ra/skill-usage.jsonl` ("Used 2
times so far (last used today)."); never-used teaches that
browsing/reading does not count as a use, and unavailable counts
say so instead of faking a zero. Hostile provenance text is
terminal-sanitised and capped before shaping — signed-URL queries,
full paths and secret-looking names are never echoed raw, and a
private-looking file earns a "Careful:" line. Narrow terminals
wrap the same lines (warnings in the accent colour); tiny heights
trim trust lines before body or footer.

## Reading a skill from the Board

**Read this skill** (starter card, advanced registry **Read…**, Ctrl+K
"Read a skill", 2026-12-15) opens the exact instructions RA would
follow — the Board twin of `ra skills show`. The client sends a skill
name only (`POST /api/skills/show`, path fields refused); RA resolves
the winning copy (project > user > bundled) and shows description,
when-to-use, source and import provenance plus the body, capped at
the 8,000-char injection cap with honest truncation and real totals.
Starter reads plain words (secret values, path tokens and signed
URLs hidden, private-file warning flagged); Advanced reads the exact
body, path and source. The viewer also states the real usage count
(2026-12-16, parity with the cards/registry and TUI): Starter
"Used so far — Used 3 times so far (last used yesterday).",
Advanced the exact total/last date/surfaces; never-used teaches
that reading does not count, and unavailable counts say so instead
of faking a zero (`usage` + `usageAvailable` + `usagePlain` in the
show payload, shaped at the boundary so hostile totals/stamps/
surface names are never echoed). Reading runs nothing and counts
as no use;
**Use this skill** in the viewer only arms the composer chip.

## Reading a skill from the TUI

In the TUI skills browser (`/skills`), **v** (or →) on a skill — or
`/skills show <name>` anywhere — opens the same read-only viewer
(2026-12-15): exact instructions RA would follow, capped at the
8,000-char injection cap with honest truncation and the real total,
scrollable with ↑↓/pgup/pgdn/wheel. Enter uses the skill, Esc returns
to the list with your place kept. The TUI is a local advanced surface,
so the body is exact like Board Advanced/`ra skills show` — but
terminal control/escape sequences in skill text are stripped before
rendering, so a hostile imported skill cannot paint over the TUI or
retitle the window. Reading runs nothing and counts as no use.

## Editing a skill from the Board

**Edit this skill** (starter card + viewer, advanced registry
**Edit…**, Ctrl+K "Edit a skill", 2026-12-15) fixes a skill's words
without leaving the Board. The client sends a name only
(`POST /api/skills/edit/load {name, mode}`, 16 KiB cap; path fields
refused); RA resolves the winning copy (project > user > bundled)
and returns description / when-to-use / instructions plus the file's
sha256. Save (`POST /api/skills/edit`, 64 KiB cap — the 8,000-char
instructions cap with worst-case JSON escapes, mirroring skills-new
preview) is bound to that hash: a file changed on disk since load
refuses 409 and nothing is overwritten. The write is atomic
(temp-then-rename), unknown frontmatter lines are preserved
verbatim, and the name is fixed in v1 (PROVISIONAL — renaming is
remove + make). Fields validate like creation: one-line fields
240 chars, instructions 8,000 (the injection cap); an existing body
over the cap refuses honestly rather than truncating into loss.
While a Board run/workflow is active, save refuses 409.

Only RA-owned copies (`.ra/skills`, user or project) are editable —
the winning copy only, so a project skill shadows the personal one
for editing exactly as for use. Bundled skills refuse plainly
("built-in, make your own copy" — the editor offers the make form
with the name prefilled); compat-folder and symlink copies refuse
by name, like removal. A broken RA-owned copy (e.g. missing
description) can be repaired in the editor.

Secrets are the critical case: the starter editor never round-trips
hidden values. A skill whose text looks secret-bearing is locked in
Starter with plain guidance to Advanced/CLI — exact fields are not
even sent — and a crafted starter save refuses with the file
byte-identical, so a redacted placeholder can never overwrite a
real secret. Advanced sees exact text and may preserve or remove
existing secret-looking text, but introducing a new secret value
refuses in both modes (skill text is shown to the model when used).

Editing an imported skill annotates `.ra-import.json`
(`editedAt`/`editedBy`/`editCount`) and deliberately does not
refresh the recorded file hashes: the changed-since-import flag
stays honest and the skill is presented as user-modified, never
re-stamped pristine. Editing runs nothing and counts as no use;
unsaved edits arm the Board leave-guard and cancelling needs an
explicit discard press.

## Editing a skill from the TUI

In the TUI skills browser (`/skills`), **e** on a skill — **e** in the
read viewer, or `/skills edit <name>` anywhere — edits it without
leaving RA (2026-12-15). The winning RA-owned copy opens in `$EDITOR`
(the existing suspend/resume editor path) as a labelled doc:
`Description:` and `When to use:` lines, a `---` separator, then the
instructions; the name is fixed (renaming is remove + make). Saving
goes through the same core as the Board editor in advanced mode (the
TUI is a local advanced surface, exact text): bundled, compat-folder
and symlink copies refuse by name before the editor opens, the save
is bound to the load-time file hash (changed on disk while editing
refuses, nothing overwritten), unknown frontmatter is preserved, a
new secret value refuses and is never echoed, a busy turn refuses,
and imported edits annotate `.ra-import.json` with
`editedBy: "tui"` without re-stamping the recorded hashes. Quitting
without saving, changing nothing, or handing back a malformed doc
(no `---` separator, unlabelled lines above it) changes nothing and
says so. Editing runs nothing and counts as no use; you return to
the list or viewer you came from, refreshed.

## Usage counts (real only)

Actual invocations are counted in `~/.ra/skill-usage.jsonl` — one
append-only line per use carrying skill name, surface, and timestamp
only; no prompt content, nothing leaves the machine. Surfaces counted:
`cli` (`ra skills run`), `agent` (the SKILL tool loading a body),
`slash` (`/<skill>` dispatch — the TUI injects through this path, so
TUI use counts here), and `board` (Board **Use this skill** + Run,
2026-12-15: the client names the skill only, the server resolves it
from the daemon-cwd registry, caps the body at 8,000 chars with the
truncation labelled in-prompt, renders the task into `$ARGUMENTS`,
and runs through the ask-mode Board run manager — approvals gate
every change exactly as a plain Run). Listing or showing a skill is
not a use, and neither is arming the Board composer chip; a busy or
validation-refused Board start records nothing.
Never-used skills show a teaching empty / `usage: null`, never a fake
zero dressed as data; malformed store lines are skipped and counted
(`usageSkippedLines`). Opt out with `RA_NO_TELEMETRY=1`. The store
rotates to one `.old` generation past 8 MiB.
