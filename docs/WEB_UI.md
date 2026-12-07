# RA — The Board (P4.6 v2)

> RA's control plane: Band telemetry, past-task Board, live Legion tree,
> MoA, swarm, checkpoints, providers, harness browser. Bun-served,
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
- **Privacy contract unchanged.** Session lists are metadata-only
  everywhere. Transcripts stay behind `GET /session?cwd=`.

## Views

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
  for its checkpoint → current diff (`/api/diff`).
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
This closes the slice-1 auth gap: the daemon no longer defaults to
`0.0.0.0`.

## Craft law

Hand-written CSS, ink/stone/brass, one accent, dense dev-tool
layout, real numbers only. No gradients, no glass, no template
cards, no emoji icons. The director's eyeball is the gate.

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
