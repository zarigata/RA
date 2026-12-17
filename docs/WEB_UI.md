# RA — The Board (P4.6 v2, P9 two-mode overhaul 2026-12-13)

> Two audiences, one Board. **Starter mode** (default for new users):
> plain words, one big composer, for a vibe coder who never used an AI
> coding tool. **Advanced mode**: the full control plane — Band
> telemetry, past-task Board, live Legion tree, MoA, swarm,
> checkpoints, providers, harness browser, skills registry. Bun-served,
> zero dependencies, server-rendered first paint, SSE live push.
> Reference for the shape: Ponytail v5.3's band + board
> (DietrichGebert/ponytail, MIT) — RA writes its own.

## Run it

```bash
ra web                    # starts the daemon if needed, opens the browser
ra web --port 8791 --no-open
ra daemon --host 0.0.0.0  # non-loopback: web token required (see Auth)
```

## Architecture

```
ra daemon (Bun.serve, ra/src/server/daemon.ts)
├── GET  /                  the Board, server-rendered (ra/src/server/web.ts)
├── GET  /api/events        SSE: state + telemetry push (no polling)
├── GET  /api/board         full Board state JSON
├── GET  /api/state         slice-1 state contract (kept for API clients)
├── GET  /api/tree          nested agent/subagent tree
├── POST /api/tree/event    upsert one tree node (Legion spawn/finish feed)
├── GET  /api/diff?file=    checkpoint → current line diff
├── GET  /api/harness       matrix summary · ?model= → resolved profile
├── GET  /api/workflow-runs workflow run summaries (compare picker)
├── GET  /api/workflow-compare?a=&b=  per-step run diff (P5.5)
├── GET  /api/skills        native skills registry (P9; web.ts handler)
├── POST /api/promptup      PromptUp before/after (P9; web.ts handler)
├── POST /api/run           starter composer run {prompt, skill?} (P9 queue #1, below)
├── GET  /api/run           Board run snapshot (status + pending approvals)
├── POST /api/run/stop      stop the Board run (deny pending + cancel)
├── POST /api/run/approval  decide a parked approval {id, decision}
├── GET  /api/session-transcript?id=  one conversation, redacted + capped (P9 queue)
├── GET  /api/workflows     saved workflows + broken-file failures (P9 queue)
├── POST /api/workflows/preview  plan preview + one-time approval token
├── POST /api/workflows/launch   launch exactly the previewed plan {token}
├── POST /api/workflows/deny     deny a previewed plan {token} — nothing runs
├── GET  /api/workflows/run      workflow run snapshot (progress + approvals)
├── POST /api/undo/preview  latest undo point, per-file plain preview + token
├── POST /api/undo          confirm exactly the previewed undo {token}
├── POST /api/undo/deny     "Keep everything" {token} — nothing restored
├── POST /api/skills/import/preview  paste/link preview + one-time token (P9 queue)
├── POST /api/skills/import/confirm  install exactly the previewed bytes {token}
├── POST /api/skills/import/deny     cancel a previewed import {token} — nothing added
├── POST /api/skills/remove/preview  name+origin preview (shadow/reveal) + one-time token
├── POST /api/skills/remove/confirm  delete exactly the previewed folder {token}
├── POST /api/skills/remove/deny     cancel a previewed removal {token} — nothing removed
├── POST /api/workflows/stop     stop the workflow run (deny pending + cancel)
├── POST /api/workflows/approval decide a parked per-tool approval {id, decision}
├── GET  /health · /sessions · /session?cwd= · POST /session · DELETE /session
└── AgentTreeStore          in-memory node store, nested on read
```

- **Server-rendered first paint, live after.** `GET /` renders Band,
  Board, tree, and every view into HTML on the server (works with JS
  off, screenshots are truthful), embeds the same state as JSON, then
  subscribes to `/api/events`. Tree/session mutations broadcast a fresh
  `state` event; a 5s `telemetry` tick keeps the Band clock honest.
  Client updates use DOM APIs with `textContent` only.
- **Escaping.** Every server-interpolated value goes through
  `escapeHtml`; embedded JSON escapes `<` as `\u003c`. Pinned by test
  since slice 1.
- **Privacy contract.** Session lists carry metadata plus a redacted
  first-user-words preview (≤120 chars) — never message bodies. Full
  transcripts come only from `GET /api/session-transcript?id=`
  (P9 queue, below), secret-redacted with caps labelled; the raw
  `GET /session?cwd=` stays an API-client route behind the same auth.

## Modes (P9.1–P9.3)

Both modes are server-rendered into one page; CSS shows exactly one.
The header toggle is always visible in both modes — neither mode hides
the door to the other. Choice persists in `localStorage`
(`ra-board-mode`); `?mode=starter|advanced` overrides the saved
preference (and saves the override). No saved preference and no
parameter = starter.

- **Starter** — "What do you want to build?" composer with starter
  template chips, an **Improve my words** (PromptUp) button that shows
  before/after plus a plain-language what-changed list with
  Accept / Edit / Keep-mine (never silently replaces), one-click
  **Run**, obvious **Stop** and **Undo**, plain-language live status
  (human words only — no lanes/harness/pass@1 jargon; test-pinned),
  readable latest-result + undo-point summary, skills as friendly
  cards with **Read this skill** (2026-12-15: exact instructions in a plain-words viewer, `POST /api/skills/show` name-only, reading counts nothing; Advanced **Read…** + Ctrl+K **Read a skill**) and **Use this skill** (2026-12-15: arms a removable
  plain-words chip in the composer — nothing runs and no use counts
  until **Run** posts `{prompt, skill}`; the server resolves the
  name from the daemon-cwd registry, caps the body at 8,000 chars
  labelled in-prompt, renders the task into `$ARGUMENTS`, and runs
  through the same ask-mode manager; Advanced registry **Use…** and
  Ctrl+K **Use a skill** arm the same chip; usage surface `board`
  recorded only on a started run), **Edit this skill** on each card
  and in the viewer (2026-12-15: name-only
  `POST /api/skills/edit/load` + hash-bound `POST /api/skills/edit`;
  winning RA-owned copy only, name fixed, unknown frontmatter
  preserved, bundled refused with make-your-own-copy guidance,
  starter locks secret-bearing skills so hidden values can never be
  overwritten, imported edits annotated user-modified; Advanced
  registry **Edit…** + Ctrl+K **Edit a skill**; editing counts
  nothing) and a plain-words **Find a skill** search (shared query with
  Advanced **Filter skills**; starter matches plain words only,
  revealed at ≥7 skills, live count, 2026-12-15), teaching empty
  states, errors in plain language with the next step.
- **Advanced** — every existing Board surface below, reorganised
  behind section nav, plus the full skills registry and a keyboard-first
  **Ctrl+K command palette** (jump to section, switch mode, composer /
  PromptUp / Run actions; arrows + Enter, Esc closes). In Starter the
  palette lists only plain-words commands — Advanced section jumps
  (MoA/harness/worktrees) stay hidden until Advanced; the footer is
  plain words in Starter and the full API reference in Advanced
  (2026-12-14 starter jargon audit, test-pinned).
- **Run / Stop / approvals (P9 queue #1, 2026-12-13):** `POST /api/run`
  starts the real `ra run` pipeline (`runFullDevTask`) through
  `BoardRunManager` (`ra/src/server/board-run.ts`): one Board run at a
  time (busy = `409 run_busy` with the live snapshot, never queued),
  session recorded (user turn + assistant summary, `inProgress`
  marker), plain-language status polled from `GET /api/run` every 2s
  while busy. The page IS the approval surface: the run's
  `ApprovalBroker` is forced to mode `ask` (the web never
  auto-approves, even when config mode is `auto` — PROVISIONAL safety
  call; persisted rules the user already granted still apply), and
  every ask parks as a pending approval the starter panel decides in
  plain words (Allow this once / Allow for this run / Always allow /
  Say no; diff preview shown for edits). Undecided approvals deny
  after 15 minutes. `POST /api/run/stop` denies pending approvals and
  cancels the agent run; idle stop is a named `409 nothing_running`.
  Snapshots are secret-redacted and size-capped. Starter approval
  text is server-precomputed plain words (`plainApprovalText`:
  "index.html in bakery", secret-looking files read "a private
  file" with an explicit private-file warning; commands and diff
  content stay verbatim so the decision stays informed) and the
  starter result lists plain changed-file names; advanced keeps
  the raw summary/diff/paths. Approval panels (run + workflow) are
  focus-safe under the 2s poll (2026-12-15): identical polls skip
  the rebuild, changed rebuilds restore keyboard focus to the same
  decision button, a sent decision stays disabled across rebuilds
  (a failed POST re-enables for retry — the server refuses a second
  decision on a resolved id), and a polite sr-only announcer speaks
  plain words once when a new approval parks.
- **Undo (P9 queue, 2026-12-13):** the starter **Undo** button (and
  Ctrl+K "Undo the last change") opens a live preview of the latest
  undo point — per file in plain words (will go back / already
  matches / created after the save, will be removed / saved copy
  missing / will not be touched, with the reason), real +/− line
  counts from the actual diff, the save time, and a clear warning
  that edits since the save to those files will be lost and the undo
  point is used up. **Yes, undo it** / **Keep everything** decide;
  the result reports restored/removed/already-matching by name and
  offers the next undo point. Advanced mode's Checkpoints section
  gives the latest checkpoint the same affordance with its raw id;
  older checkpoints stay view/diff-only (undo goes newest-first,
  same as `ra undo` — PROVISIONAL). Safety contract, mirroring the
  workflow launcher: preview mutates nothing and issues a one-time
  token (10-minute expiry) bound to the checkpoint id plus hashes of
  the current files and saved copies; confirm takes the token only
  (the client can never name a path, cwd or checkpoint — daemon cwd
  only) and restores nothing if the token is unknown/expired/
  replayed, a newer undo point appeared, or any file changed since
  the preview — each refusal named with its status. While a Board
  run or workflow is active, preview and confirm refuse `409`
  (approval kept for retry). The checkpoint manifest is on-disk
  data, so `checkpoint.ts` validates every entry for Board and CLI
  alike: traversal/absolute/backslash paths, hostile checkpoint ids,
  snapshot-store escapes and any symlinked component refuse by name
  and are never written or deleted (PROVISIONAL: even links pointing
  back inside refuse — undo never follows links). Files absent at
  save time are deleted on restore (CLI `ra undo` gained this too,
  and now reports restored/removed/refused/remaining); snapshots are
  raw bytes, so binary files round-trip and are labelled in preview
  instead of line-counted. Display cap 100 files (totals honest),
  inspect cap 2,000 entries (beyond that the preview refuses by name
  and points at terminal `ra undo`).
- **Transcript viewer (P9 queue, 2026-12-13):** starter mode gains
  **Your past conversations** (what you asked first, when, message
  count, **Read it**); advanced sessions table gains a **Read** button
  per row; Ctrl+K gains "Read a past conversation". One shared panel
  serves both modes — starter reads plain words (You / RA / Setup
  note, "secret-looking value was hidden"), advanced reads raw roles
  + char counts. Search-inside + role filter with an honest
  "Showing X of Y", long messages collapse behind Show-the-whole-
  message, Esc closes and focus returns to the opener.
  Starter meta is plain words only (`ra/src/server/plain-words.ts`,
  server-precomputed): "in bakery · yesterday · 4 messages" — plain
  project name + date words, never the raw path or an ISO date; the
  home folder reads "your home folder" (username never shown),
  secret-looking folder names read "a private folder", root/missing
  reads "no project folder". Advanced keeps the raw cwd + ISO
  timestamps. Starter Recent work follows the same rule (path-like
  task titles become "Work in <name>"). Starter message heads are
  plain too: "yesterday at 2:49 am · 9 words" (plain time + real
  word count, server-precomputed per message; "no time saved" /
  "empty message" when honest); advanced heads keep the ISO
  timestamp + char count. Starter Latest result / Working now /
  undo-point file lists follow the same rule (2026-12-14): plain
  task title ("Work in bakery", server-precomputed
  `starterActiveTask`; the SSE client reads only that) and plain
  file names only — "index.html, a private file, style.css,
  menu.html, and 1 more" — never folder paths, secret-looking
  names (`.env`, key files) read "a private file"; advanced
  checkpoint list keeps the raw recorded paths. The undo preview
  and undo result follow the same rule (2026-12-14): starter rows
  read "index.html in src" / "a private file" (server-precomputed
  `plainFile` + `privateFileCount`, brass private-file warning in
  both modes), saved time reads "today at 4:18 am", refused entries
  get plain reasons ("it points outside this project", "it passes
  through a shortcut link") and non-text files say so; the starter
  client never reads raw `file`/result lists (test-pinned).
  Advanced undo keeps raw paths, raw refusal reasons and ISO times.
  `GET /api/session-transcript?id=` shapes the record in
  `ra/src/server/transcript.ts`: vibeguard redaction (counted, shown),
  newest 200 messages / 20k chars per message / 400k total, every cap
  labelled in the payload (`omittedMessages`, per-message
  `truncated`) — a partial transcript is never presented as whole.
  The id is matched exactly against the session-store scan, never
  used as a path; unknown/hostile ids 404 by name. Content reaches
  the DOM via `textContent` only (test-pinned). Screenshots
  `docs/assets/ra-board-transcript-{starter,starter-narrow,advanced}-2026-12-13.png`
  (scripted fixture session, labelled).
- **Workflow launcher (P9 queue, 2026-12-13):** starter gains
  **Saved workflows — ready-made multi-step jobs**; advanced gains the
  same launcher as a Workflows section with raw detail (lanes,
  budgets, scopes, file); Ctrl+K gains "Run a saved workflow". A
  workflow is a TypeScript program on the user's computer — tool/check
  steps run real commands in both modes, a live run spends model
  calls — so the Board never launches from a bare click
  (`ra/src/server/board-workflow.ts`):
  1. **List** (`GET /api/workflows`) — plain-language cards; broken
     workflow files are named with their errors, never silently
     skipped; empty list is a teaching state. Listing loads each
     workflow module to read its plan (same trust as
     `ra workflow list` / hooks — the user's own code), and the UI
     says so.
  2. **Plan preview** (`POST /api/workflows/preview {name, inputs,
     mode}`) — inputs form from the declared schema, mode choice
     (**Practice run** = recorded lanes, no AI models called, no
     model cost, tool/check steps still really run — starter default,
     PROVISIONAL; **Real run** = live, may cost money, budget cap
     labelled a limit not a price quote), then the exact plan in
     plain words: every step, write scopes, commands the plan can
     run, warnings. Starter plan words are server-precomputed plain
     fields (2026-12-14): command lines read as what they do
     ("Run the saved \u201cPublish\u201d script", "Read a code file"),
     secret-looking files read "a private file" with a brass warning
     in both modes, write scopes read by kind and count, step notes
     lose their forEach jargon,
     input defaults display in plain words (an untouched field still
     submits the real default), workflow card/plan descriptions and
     input labels/help read in plain words (operator jargon swapped
     server-side — "Fetch timeout (milliseconds)", "Ranking page web
     addresses…"; mostly-jargon help falls back to an honest
     stand-in, boolean inputs read Yes/No), broken-file rows are
     plain, and
     budget/pack totals are advanced-only; the starter client never
     reads raw commands/scopes/notes/errors (test-pinned), advanced
     keeps them all raw. Names match exactly against the loaded list,
     never as paths (hostile names 404 by name); inputs are capped
     and re-validated server-side. The preview issues a one-time
     approval token (10-minute expiry) bound to a hash of that plan.
  3. **Approve / deny** — **Approve and run this plan**
     (`POST /api/workflows/launch {token}`) re-loads the workflow and
     re-checks the plan hash: what runs is what was approved, and a
     changed plan is refused by name. **Not now**
     (`POST /api/workflows/deny`) kills the token. Deny, expiry, and
     changed plan all run nothing; editing inputs/mode after preview
     invalidates the preview in the UI. Busy (composer run or another
     workflow) is `409` and the approval is kept until expiry.
  4. **Run** — existing machinery: `runWorkflow` on the Legion
     scheduler (pack binding incl. pack-inventory expansion, run
     record checkpointed as usual), session recorded, plain-language
     progress + result (redacted, capped, truncation labelled),
     **Stop** denies parked approvals and cancels active agents
     (a step already running a command may finish — the result says
     what actually happened). Per-tool asks inside live agent steps
     park on this page: the workflow runner now threads an
     `ApprovalBroker` into its live lane, and the Board forces mode
     `ask` (web never auto-approves, PROVISIONAL; 15-minute deny
     timeout). Recorded-mode token/cost numbers are labelled practice
     estimates; live cost is labelled price-table, provider bill is
     truth. Starter run words are server-precomputed plain fields
     (2026-12-14): progress reads "Working on steps: analyse, check"
     (no runner wave jargon), result/error path tokens read plain
     file labels with secret-looking names as "a private file" plus
     a brass warning in both modes, a failed status reads plain
     steps-finished words, and token totals + record id are
     advanced-only; the starter client never reads raw
     progress/result/error (test-pinned), advanced keeps them raw.
  Screenshots `docs/assets/ra-board-workflow-launcher{,-narrow}-2026-12-13.png`
  (real shipped workflow list + review-change plan preview from the
  daemon; nothing was launched). Tests inject a scripted executor +
  loader (recorded lane, labelled) — no test executes a real
  workflow module or spends a model call; the director's first real
  launch is the live proof.
- **Daemon wiring:** the P9 endpoints live in `ra/src/server/web.ts`
  as `handleBoardApi(req, url, deps)` (returns `null` for paths it
  does not own). The daemon must call it **after** its token-auth
  check, before the 404 fallthrough, passing its project `cwd`:
  `const p9 = await handleBoardApi(req, url, { cwd, boardRun, boardWorkflow }); if (p9) return p9;`
  (daemon owns one `BoardRunManager` + one `BoardWorkflowManager`,
  cross-wired so only one Board job runs at a time)
  Same auth as `/api/state` / `/api/board` / `/api/events`. Passing
  `?mode=` through to `renderBoard(state, { mode })` in the daemon's
  `GET /` is the matching one-liner (client-side override works
  without it; no-JS advanced needs it).
- **Skills / PromptUp loading:** `GET /api/skills` dynamically imports
  `../skills.ts` `listSkills()` and normalizes rows; a missing
  module/shape returns `{skills: [], error: "skills unavailable"}`
  (200, plain empty state — never a 500, never invented skills). Rows
  also carry import `provenance` (untrusted label, source, tamper flags)
  and real `usage` counts from `~/.ra/skill-usage.jsonl` (`null` =
  never used, a teaching empty — never a fake number; coverage labelled
  in the registry footnote). Import from the Board (**Add a skill**,
  P9 queue) reuses the CLI contract: paste/link → plain-words preview
  → one-time token installs exactly the previewed bytes (URL bytes
  cached server-side at preview, never re-fetched); collision needs a
  checkbox naming what it replaces plus a force re-preview; the
  client can never name a path (user target default, project from
  daemon cwd); secrets redacted before display; busy Board job 409.
  Starter skill cards read plain words (2026-12-14): source reads
  "Your skill" / "Built into RA", an imported skill's origin reads
  "cool-skill in downloads on this computer" / "a web page at
  example.com" (never the full path, username, or URL query) with a
  private-file warning when secret-looking, tamper flags read plain
  file + reason, and the import collision checkbox names the
  existing path in advanced only; advanced registry keeps raw
  source/tampered/path.
  See `docs/SKILLS.md`.
  `POST /api/promptup {prompt}` dynamically imports
  `../promptup-project.ts` `promptUpForProject` (daemon cwd — never a
  client-supplied path) and returns
  `{original, improved, changes: [{kind, why}], source, project?}`;
  per-project memory folds relevant `AGENTS.md`/`RA.md` conventions in
  labelled (secrets redacted first, caps/conflicts named in `changes`); validation
  is named 400s (`invalid_json`, `prompt_required`, `prompt_empty`,
  `prompt_too_large` over 50,000 chars); a missing module/shape is an
  honest `503 promptup_unavailable` and the user's words stay put.

## Views (advanced mode)

- **Band** — live task cost, tokens in/out, active-task elapsed,
  model + harness in use, test status, agent counts, per-lane usage
  windows with reset countdowns. Cost sums priced models only;
  models with usage but no price on file are counted and labelled
  unpriced, never shown as $0. At ≤560px the Band becomes a
  two-column grid with the lane strip stacked full-width: short
  labels, wrapping values (full text in the title), no truncation
  (P5.5, screenshot below).
- **Board** — past tasks (tree roots + workflow/bench run records):
  cost, tokens, time, tests, node count, and *reuse* — the share of
  the task's nodes executed by zero-token tool workers, defined on
  screen. Filter by text/status. **Run comparison** (P5.5): pick two
  workflow runs to diff them per step (Δ tokens/time/cost, outcome
  changes highlighted, steps present in only one run named);
  server-rendered via `?compare=<a>,<b>`, live via
  `/api/workflow-compare`. Diff math in `ra/src/server/run-compare.ts`.
- **Tree** — the live agent/subagent tree. Finished branches render
  collapsed (`<details>`), running branches open; click a node for
  role/kind/model/harness/budget/result. Proven at 128 nodes
  (seeded fixture test + screenshot below).
- **MoA** — team boards from `~/.ra/teams/`: layer-1 proposals,
  layer-2 critics, mission status.
- **Swarm** — swarm manifests for the daemon's project: status,
  task/result counts, worktrees.
- **Checkpoints** — checkpoint list for the project; click a file
  for its checkpoint → current diff (`/api/diff`). The latest
  checkpoint carries **Undo this checkpoint…** (same preview +
  one-time-token contract as starter Undo, raw id shown); older
  checkpoints are view/diff-only, labelled with why.
- **Providers** — configured providers, per-model usage tokens/cost
  from the ledger (`~/.ra/usage.json`), mean MoA card latency.
- **Intelligence** (P7 M5) — adaptive-hybrid observability from
  real stores only: ladder L0–L4 with local/external routes, active
  level + model + objective, why-this-model (latest routing-journal
  record), escalation reasons + outcomes, quality-tribunal verdicts
  (per-role), budget burn (caps + lane windows), memories retrieved
  + experience counts, registry success rates, provider health
  (persisted probes, staleness labelled), hardware + fit estimates.
  The Band gains an intelligence strip (mode/level, escalations,
  tribunal). Absent data renders as absent.
- **Skills** (P9) — full native registry table (name, description,
  source, real use counts with last-used + surfaces, import provenance,
  path) loaded live from `GET /api/skills`; starter mode shows the same
  list as friendly cards with plain-words provenance ("Imported by you
  from … — RA treats it as untrusted") and "Used N times so far". Both
  modes carry the **Add a skill** import panel (paste/link → preview →
  one-time confirm; Ctrl+K entry; starter plain words with short
  fingerprint, advanced raw sha256/target/provenance) and **Remove…**
  on each user/project skill (starter card, advanced registry column;
  Ctrl+K "Remove a skill"): preview states in plain words what would
  go, what copy is underneath and would be revealed, provenance and
  real usage (history kept, labelled); one-time confirm deletes
  exactly that folder; bundled cards say "Built into RA — it cannot be
  removed", and bundled/compat/symlink copies are refused by name.
  Advanced preview adds raw path/origin/sha256/files. The client names
  a skill + origin only, never a path.
- **Harness** — all matrix profiles with tier, budget, edit format,
  repair strategy, eval status, per-profile smoke results, latest
  bench pass@1, and a **trend** column (P5.5): hand-computed SVG
  sparklines of pass@1 + median tokens across every summary in
  `benchmarks/runs/` — live lanes brass, recorded lanes greyed and
  labelled ("no live runs yet" until the feverdream wave lands).
  The panel always renders from the live matrix; a freshness test
  pins rendered count == matrix count.

## Auth

Loopback (`127.0.0.1`) is the default bind and needs no token. Any
non-loopback bind requires the web token: `RA_WEB_TOKEN` env,
`--token`, or `~/.ra/web-token` (generated 0600 on first
non-loopback start). Clients present it as `Authorization: Bearer`,
`x-ra-token`, the `ra_token` cookie, or `?token=` (sets the cookie).
Comparison is constant-time. `/health` stays public (pid only).
The pairing cookie lasts 30 days and renews itself: its value stamps
the issue time, and a cookie-authenticated request with a day-old (or
legacy unstamped) cookie earns a fresh 30 days, so an actively-used
Board never silently unpairs — an idle browser still expires. Expiry
is enforced server-side too (2026-12-17): a replayed stamped cookie
at/past 30 days is refused `401 pairing_expired` however it is
presented (Max-Age alone only asks the browser to drop it); the
printed `?token=` re-pair link still works over an expired cookie and
issues a fresh pairing. Legacy unstamped cookies renew into stamped
form on first use. A 401 carries a plain-words recovery note (re-open
the Board link RA printed at start to pair again).
This closes the slice-1 auth gap: the daemon no longer defaults to
`0.0.0.0`.

Drive-by guard (2026-12-15): because the loopback bind needs no token,
every route (health included) first checks the request is not a website
drive-by — the `Host` header must name this daemon (loopback names on a
loopback bind, so DNS rebinding is refused by name; bind host or loopback
on a specific non-loopback bind; a wildcard bind relies on its enforced
token), a present `Origin` must be same-host (cross-origin simple POSTs
to `/api/run` and friends are refused before any side effect), and
`Sec-Fetch-Site: cross-site` is refused on state-changing methods. No
CORS headers are ever emitted. CLI clients (no `Origin`) and the
same-origin Board are unaffected.

Auth-failure rate limit (2026-12-15): presented-but-wrong tokens are
counted per socket address (never a forwarded-for header); over 20 in
60 s the daemon answers 429 + `Retry-After` without comparing the token
at all. A missing token is a first visit and is never counted; a
correct token clears the bucket.

Auth-refusal audit (2026-12-15): wrong-token 401s, rate-limit 429s, and
drive-by 403s are recorded in a bounded in-memory ring (newest 200) with
per-kind totals since daemon start — restart clears it. Entries are
secret-free by construction: kind, time, whitelisted method, pathname
only (never the query string, where `?token=` lives), socket client
address, and drive-by category. Presented tokens, headers, cookies,
bodies, and user agents are never recorded. Read it auth-gated at
`GET /api/auth-audit` or in the Advanced Board **Sign-in guard**
section; Starter mode does not surface it.

## Craft law

Hand-written CSS, ink/stone/brass (director-approved 2026-12-04),
elevated in P9: real type hierarchy + spacing scale as CSS custom
properties, real numbers only. No gradients, no glassmorphism, no
template cards, no emoji icons (inline SVG/CSS marks only — the
Pareto star and the tok-up gate label included). Body and secondary
text contrast is **≥ 4.5:1 on every surface**, computed in
`ra/tests/board-p9.test.ts` from the served CSS variables (the
dim-brown weakness judged 2026-12-13 is dead). Hieroglyphs are
decorative only (`aria-hidden`, text fallback beside them).
`prefers-reduced-motion` respected, `:focus-visible` states, aria
labels on interactive elements, semantic landmarks + skip link.
Narrow viewport is first-class: ≤640px starter rules (full-width
actions, stacked cards/chips) on top of the P5.5 ≤560px Band grid —
nothing essential clipped at 390px (Band truncation residual dead).
Zero external assets: no http/https URLs in the served HTML
(test-pinned), works offline on loopback. The director's eyeball is
the gate; crew screenshots are provisional.

## Screenshots (2026-12-04, seeded demo data)

128-node Legion fixture + demo sessions/usage/team board, captured
from the live daemon with headless Chrome; node detail and checkpoint
diff exercised by click.

![Board 1280×720](assets/ra-board-1280x720-2026-12-04.png)

![Board narrow viewport](assets/ra-board-narrow-2026-12-04.png)

The Legion pilot on the live Board (real run, 2026-12-04): baseline
and Legion leads with their subagent trees; the Legion's 12
subagents expanded — tool workers, drafters, smoke/test workers,
verify.

![Legion pilot on the Board](assets/ra-board-legion-pilot-2026-12-04.png)

![Fleet pack proof on the Board](assets/ra-board-pack-proof-2026-12-04.png)

P4.7 fleet pack proof (2026-12-04): the `pack-mmorpg-proof-legion`
tree expanded — 9 zero-token tool workers (pack tools `count-py-tests`,
`git-head` beside global glob/read/git) plus scout/verify/docs nodes.
The proof runs read-only against the fleet tree; see
`benchmarks/fleet-pack-proof-2026-12-04.md`.

![Workflow run on the Board](assets/ra-board-workflow-p49-2026-12-04.png)

P4.9 saved workflows (2026-12-04): a `pack-inventory` workflow run
in the live tree — workflow root → step nodes (tool workers,
parallel scouts) → subagent nodes with their resolved models.
Finished workflow runs also merge into the past-tasks Board from
`~/.ra/workflows/runs/` records, so they survive daemon restarts.
See `docs/WORKFLOWS.md`.

Meta-watch live runs on the past-tasks Board (2026-12-05, first
live fetch — both runs DONE/pass; 368 tok/1.9 s is the live
26-row fetch `wf-mxado3vi-meta-watch`):

![Meta-watch live runs](assets/ra-board-metawatch-2026-12-05.png)

Slice 1 (Wave 0) capture kept for the record:
[ra-web-ui-slice1-2026-12-04.png](assets/ra-web-ui-slice1-2026-12-04.png).

## Screenshots (2026-12-04, P5.5 round 2)

Workflow run comparison (real records: mmorpg vs zaryville
`pack-inventory` runs, server-rendered via `?compare=`):

![Workflow run comparison](assets/ra-board-compare-p55-2026-12-04.png)

Bench trends on the harness browser (100 profiles; recorded lanes
greyed, honest "no live runs yet" note in the summary line):

![Bench trends](assets/ra-board-trends-p55-2026-12-04.png)

Narrow Band at 420×800 after the P5.5 fix — short labels, wrapping
values, lane strips full-width with legible reset countdowns; the
capture rig asserts zero truncated stat values:

![Narrow Band](assets/ra-board-narrow-p55-2026-12-04.png)

## Screenshots (2026-12-04, P6 scoping)

Harness browser at P6 entry, rendered from the live stores (real
`~/.ra` usage ledger + workflow runs, repo bench summaries): 100
profiles, smoke gate 2197/2197, latest bench recorded-lane
(qwen3-coder-30b), trend honestly "no live runs yet — recorded
runs shown greyed", Gate column "not gated" — the exact state P6.1
converts to live points once a working feverdream token lands:

![P6 entry state](assets/ra-board-p6-2026-12-04.png)

## Screenshots (2026-12-07, P7 M5 intelligence surfaces)

Seeded journal/experience/health data (labelled `[seeded]` in-frame;
registry success-rate rows are real bench evidence), captured via
the local headless-Chrome rig against a seeded-HOME daemon:

![Band intelligence strip](assets/ra-board-p7-band-2026-12-07.png)

![Intelligence ladder + why-this-model](assets/ra-board-p7-intelligence-2026-12-07.png)

![Escalations + tribunal + budget burn](assets/ra-board-p7-escalation-2026-12-07.png)

![Intelligence narrow](assets/ra-board-p7-intelligence-narrow-2026-12-07.png)
