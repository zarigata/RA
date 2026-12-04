# RA — Web Interface (P4.6)

> A well-crafted local web UI on top of the daemon (`ra daemon`):
> sessions, the live agent tree, and the harness matrix — Bun-served,
> zero heavy dependencies, RA's Egyptian identity, professional and fast.

## Architecture (slice 1, shipped Wave 0)

```
ra daemon (Bun.serve, ra/src/server/daemon.ts)
├── GET  /                  server-rendered page (ra/src/server/web.ts)
├── GET  /api/state         { sessions[], tree[], harness{}, health{} }
├── GET  /api/tree          nested agent/subagent tree
├── POST /api/tree/event    upsert one tree node (live subagent feed)
├── GET  /api/harness       matrix summary · ?model= → resolved profile
├── GET  /health · /sessions · /session?cwd= · POST /session · DELETE /session
└── AgentTreeStore          in-memory node store, nested on read
```

- **Server-rendered first paint, live after.** `GET /` renders sessions,
  tree, and harness summary into HTML on the server (works with JS off,
  screenshots are truthful), embeds the same state as JSON, then polls
  `/api/state` every 2s and re-renders panels with DOM APIs
  (`textContent` only — session data is never injected as HTML).
- **Escaping.** Every server-interpolated value goes through
  `escapeHtml`; the embedded JSON escapes `<` as `\u003c` so a hostile
  cwd/task string cannot break out of the script block. (The pre-P4.6
  dashboard interpolated session fields unescaped; that hole is closed
  and pinned by test.)
- **Privacy contract unchanged.** Session lists are metadata-only
  (id/cwd/created/message-count/model) in the page, `/api/state`, and
  `/sessions`. Transcripts stay behind `GET /session?cwd=`.
- **Tree model.** Flat node store (`id, sessionId, parentId, role,
  task, status, model, startedAt, endedAt`), nested on read, sorted by
  start time. Statuses: `running | done | error | cancelled | saved`.
  On read, one `saved` root is seeded per persisted session, so the
  tree shows real history instead of an empty stage. Live runs post
  events as subagents spawn/finish (`POST /api/tree/event` with a
  stable `id` per node; re-posting updates status in place).
- **Harness panel.** Matrix summary (profile count, smoke-passed count,
  tier mix) plus, per session with a model override, the resolved
  harness profile it runs under — the web face of P4.2.

## Security posture

The daemon binds `0.0.0.0:8080` by default (external port mapped at a
reverse-proxy layer, per the existing deployment note) and has **no
auth yet**. Slice 1 keeps the pre-existing exposure shape — it does not
widen it (no new write surface beyond tree events, which carry no
transcript data) — but token auth for non-loopback binds is queued
before any wider exposure (P4.6 slice 2). Tree-event writes are
validated (role/task required, status enum) and size-bounded by the
store's in-memory nature; a hostile LAN peer can add tree noise, not
read transcripts.

## Slice 2 (queued)

- TUI/remote client posts live tree events during runs (spawn/complete/
  error), so the tree moves without manual API calls.
- MoA proposal/critic/synthesis view; swarm worktree status;
  checkpoint/diff viewer; provider health + cost/latency dashboards;
  harness matrix browser (per-profile detail + eval scores from
  `benchmarks/RESULTS.md`).
- Token auth + loopback-default bind option; SSE push instead of 2s
  polling if the tree gets busy.

## Screenshot (slice 1, 2026-12-04)

![RA web UI slice 1](assets/ra-web-ui-slice1-2026-12-04.png)

Captured from the live daemon on this machine (44 persisted test
sessions listed — honest clutter from the test suites; the live tree
shows the Wave 0 crew nodes posted via `POST /api/tree/event`).

## Run it

```bash
ra daemon --port 8080
# open http://127.0.0.1:8080/
curl -s localhost:8080/api/state | head
curl -s -X POST localhost:8080/api/tree/event -d '{"role":"ptah","task":"build the thing","status":"running"}'
```
