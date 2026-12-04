// Web UI slice 1 (P4.6): daemon-served control plane — live sessions,
// live agent/subagent tree, harness profile per session model. Bun-served,
// zero dependencies. The page is server-rendered from current state (first
// paint needs no JS), then polls /api/state and re-renders with DOM APIs
// (textContent only — session data is never injected as HTML).
//
// Tree events arrive via POST /api/tree/event (the TUI/remote client will
// post live subagent events in slice 2; slice 1 ships the API, the store,
// session seeding, and the live view). Architecture: docs/WEB_UI.md.

import { listHarnessProfiles, resolveHarness } from "../harness/matrix.ts";
import { listSessions, type Session } from "./session.ts";

export type TreeStatus = "running" | "done" | "error" | "cancelled" | "saved";

export interface TreeNode {
  id: string;
  sessionId?: string;
  parentId?: string;
  role: string;
  task: string;
  status: TreeStatus;
  model?: string;
  startedAt: number;
  endedAt?: number;
  children: TreeNode[];
}

export interface TreeEvent {
  id?: string;
  sessionId?: string;
  parentId?: string;
  role: string;
  task: string;
  status?: TreeStatus;
  model?: string;
}

const STATUSES = new Set<TreeStatus>(["running", "done", "error", "cancelled", "saved"]);

/** In-memory agent tree: flat node store, nested on read. */
export class AgentTreeStore {
  private nodes = new Map<string, Omit<TreeNode, "children">>();
  private seq = 0;

  upsert(event: TreeEvent): TreeNode {
    const id = event.id ?? `node-${++this.seq}`;
    const existing = this.nodes.get(id);
    const status = event.status && STATUSES.has(event.status) ? event.status : existing?.status ?? "running";
    const node: Omit<TreeNode, "children"> = {
      id,
      sessionId: event.sessionId ?? existing?.sessionId,
      parentId: event.parentId ?? existing?.parentId,
      role: event.role,
      task: event.task,
      status,
      model: event.model ?? existing?.model,
      startedAt: existing?.startedAt ?? Date.now(),
      endedAt: status === "running" ? undefined : existing?.endedAt ?? Date.now(),
    };
    this.nodes.set(id, node);
    return { ...node, children: [] };
  }

  /** Seed one root per persisted session so the tree is never empty theatre. */
  seedFromSessions(sessions: Session[]): void {
    for (const s of sessions) {
      if (this.nodes.has(s.id)) continue;
      this.nodes.set(s.id, {
        id: s.id,
        sessionId: s.id,
        role: "session",
        task: s.cwd,
        status: "saved",
        model: s.modelOverride,
        startedAt: s.created ?? 0,
        endedAt: s.created ?? 0,
      });
    }
  }

  tree(): TreeNode[] {
    const byId = new Map<string, TreeNode>();
    for (const n of this.nodes.values()) byId.set(n.id, { ...n, children: [] });
    const roots: TreeNode[] = [];
    for (const node of byId.values()) {
      const parent = node.parentId ? byId.get(node.parentId) : undefined;
      if (parent && parent.id !== node.id) parent.children.push(node);
      else roots.push(node);
    }
    const sort = (list: TreeNode[]) => {
      list.sort((a, b) => a.startedAt - b.startedAt);
      for (const n of list) sort(n.children);
    };
    sort(roots);
    return roots;
  }

  get size(): number {
    return this.nodes.size;
  }

  clear(): void {
    this.nodes.clear();
  }
}

export interface WebState {
  ok: true;
  generatedAt: string;
  health: { pid: number; uptimeMs: number };
  sessions: Array<{
    id: string;
    cwd: string;
    created: number;
    messages: number;
    model: string | null;
    harness: { profileId: string; tier: string; evalStatus: string } | null;
  }>;
  tree: TreeNode[];
  harness: {
    profiles: number;
    tiers: Record<string, number>;
    smokePassed: number;
  };
}

export function buildWebState(store: AgentTreeStore, startedAt: number): WebState {
  const sessions = listSessions();
  store.seedFromSessions(sessions);
  const profiles = listHarnessProfiles();
  const tiers: Record<string, number> = {};
  for (const p of profiles) tiers[p.tier] = (tiers[p.tier] ?? 0) + 1;
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    health: { pid: process.pid, uptimeMs: Date.now() - startedAt },
    sessions: sessions.map((s) => {
      const profile = s.modelOverride ? resolveHarness(s.modelOverride) : null;
      return {
        id: s.id,
        cwd: s.cwd,
        created: s.created,
        messages: s.messages.length,
        model: s.modelOverride ?? null,
        harness: profile
          ? { profileId: profile.id, tier: profile.tier, evalStatus: profile.evalStatus }
          : null,
      };
    }),
    tree: store.tree(),
    harness: {
      profiles: profiles.length,
      tiers,
      smokePassed: profiles.filter((p) => p.evalStatus === "smoke-passed").length,
    },
  };
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function statusDot(status: TreeStatus): string {
  return `<span class="dot dot-${status}" title="${status}"></span>`;
}

function renderTree(nodes: TreeNode[]): string {
  if (!nodes.length) return `<p class="empty">No agent activity yet. POST /api/tree/event or start a session.</p>`;
  const render = (list: TreeNode[]): string =>
    `<ul class="tree">${list
      .map(
        (n) =>
          `<li>${statusDot(n.status)}<span class="role">${escapeHtml(n.role)}</span> ` +
          `<span class="task">${escapeHtml(n.task)}</span>` +
          (n.model ? ` <span class="model">${escapeHtml(n.model)}</span>` : "") +
          ` <span class="status">${escapeHtml(n.status)}</span>` +
          (n.children.length ? render(n.children) : "") +
          `</li>`,
      )
      .join("")}</ul>`;
  return render(nodes);
}

function renderSessions(state: WebState): string {
  if (!state.sessions.length) return `<p class="empty">No sessions yet.</p>`;
  const rows = state.sessions
    .map(
      (s) =>
        `<tr><td class="mono">${escapeHtml(s.id)}</td><td>${s.messages}</td>` +
        `<td>${escapeHtml(new Date(s.created || 0).toISOString().slice(0, 19).replace("T", " "))}</td>` +
        `<td class="mono">${escapeHtml(s.cwd)}</td>` +
        `<td>${s.harness ? `${escapeHtml(s.harness.profileId)} <span class="tier">${escapeHtml(s.harness.tier)}</span>` : '<span class="dim">default lane</span>'}</td></tr>`,
    )
    .join("");
  return `<table><thead><tr><th>Session</th><th>Msgs</th><th>Created</th><th>cwd</th><th>Harness profile</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const CLIENT_JS = `
const stateEl = document.getElementById('ra-state');
let state = JSON.parse(stateEl.textContent);
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function renderTreeInto(container, nodes) {
  container.textContent = '';
  if (!nodes.length) { container.appendChild(el('p', 'empty', 'No agent activity yet.')); return; }
  const build = (list) => {
    const ul = el('ul', 'tree');
    for (const n of list) {
      const li = el('li');
      const dot = el('span', 'dot dot-' + n.status); dot.title = n.status; li.appendChild(dot);
      li.appendChild(el('span', 'role', n.role));
      li.appendChild(el('span', 'task', ' ' + n.task));
      if (n.model) li.appendChild(el('span', 'model', ' ' + n.model));
      li.appendChild(el('span', 'status', ' ' + n.status));
      if (n.children && n.children.length) li.appendChild(build(n.children));
      ul.appendChild(li);
    }
    return ul;
  };
  container.appendChild(build(nodes));
}
function renderSessionsInto(container, sessions) {
  container.textContent = '';
  if (!sessions.length) { container.appendChild(el('p', 'empty', 'No sessions yet.')); return; }
  const table = el('table');
  const thead = el('thead'); const htr = el('tr');
  for (const h of ['Session', 'Msgs', 'Created', 'cwd', 'Harness profile']) htr.appendChild(el('th', null, h));
  thead.appendChild(htr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const s of sessions) {
    const tr = el('tr');
    tr.appendChild(el('td', 'mono', s.id));
    tr.appendChild(el('td', null, String(s.messages)));
    tr.appendChild(el('td', null, new Date(s.created || 0).toISOString().slice(0, 19).replace('T', ' ')));
    tr.appendChild(el('td', 'mono', s.cwd));
    tr.appendChild(el('td', null, s.harness ? s.harness.profileId + ' (' + s.harness.tier + ')' : 'default lane'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody); container.appendChild(table);
}
function render(s) {
  document.getElementById('health').textContent = 'daemon pid ' + s.health.pid + ' · up ' + Math.round(s.health.uptimeMs / 1000) + 's · ' + s.generatedAt;
  document.getElementById('session-count').textContent = s.sessions.length + ' session(s)';
  renderSessionsInto(document.getElementById('sessions'), s.sessions);
  renderTreeInto(document.getElementById('tree'), s.tree);
  document.getElementById('harness-summary').textContent =
    s.harness.profiles + ' harness profiles · ' + s.harness.smokePassed + ' smoke-passed · tiers: ' +
    Object.entries(s.harness.tiers).map(([k, v]) => k + ' ' + v).join(' · ');
}
render(state);
setInterval(async () => {
  try { const r = await fetch('/api/state'); if (r.ok) render(await r.json()); } catch {}
}, 2000);
`;

export function renderDashboard(state: WebState): string {
  const embedded = JSON.stringify(state).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RA Dashboard — Relic Agent</title>
<style>
:root{--bg:#0d0f12;--panel:#14181e;--panel2:#1a1f27;--line:#2a3038;--text:#e8e2d4;--dim:#9a958a;--gold:#c9a227;--gold2:#e6c34a;--ok:#57c785;--err:#e05d4f;--run:#e6c34a;--saved:#7d8aa0}
*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:var(--bg);color:var(--text)}
header{display:flex;align-items:baseline;gap:1rem;padding:1.1rem 1.5rem;border-bottom:2px solid var(--gold);background:linear-gradient(180deg,#171b21,#0d0f12)}
header h1{font-size:1.35rem;margin:0;letter-spacing:.04em}header h1 .eye{color:var(--gold2)}
header .sub{color:var(--dim);font-size:.85rem}#health{margin-left:auto;color:var(--dim);font-size:.8rem;font-family:ui-monospace,monospace}
main{display:grid;grid-template-columns:1fr 1fr;gap:1rem;padding:1rem 1.5rem;max-width:1400px;margin:0 auto}
@media(max-width:900px){main{grid-template-columns:1fr}}
section{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:1rem 1.1rem}
section h2{font-size:.95rem;margin:0 0 .7rem;color:var(--gold2);letter-spacing:.06em;text-transform:uppercase}
section.wide{grid-column:1/-1}
table{border-collapse:collapse;width:100%;font-size:.85rem}th,td{border-bottom:1px solid var(--line);padding:.45rem .5rem;text-align:left;vertical-align:top}
th{color:var(--dim);font-weight:600;font-size:.75rem;text-transform:uppercase;letter-spacing:.05em}
.mono{font-family:ui-monospace,SFMono-Regular,monospace;font-size:.78rem;word-break:break-all}
.tier,.dim{color:var(--dim)}.empty{color:var(--dim)}
ul.tree{list-style:none;margin:.2rem 0;padding-left:1.1rem;border-left:1px solid var(--line)}
ul.tree>li{margin:.3rem 0;font-size:.88rem}
.role{font-weight:700;color:var(--gold2)}.model{color:var(--dim);font-family:ui-monospace,monospace;font-size:.78rem}
.status{color:var(--dim);font-size:.78rem;text-transform:uppercase;letter-spacing:.05em}
.dot{display:inline-block;width:.55rem;height:.55rem;border-radius:50%;margin-right:.45rem;background:var(--saved)}
.dot-running{background:var(--run)}.dot-done{background:var(--ok)}.dot-error{background:var(--err)}.dot-cancelled{background:var(--err)}.dot-saved{background:var(--saved)}
#harness-summary{font-size:.9rem;line-height:1.5}
footer{padding:.8rem 1.5rem;color:var(--dim);font-size:.8rem;border-top:1px solid var(--line)}
code{font-family:ui-monospace,monospace;color:var(--gold2)}
</style></head>
<body>
<header><h1><span class="eye">𓂀</span> RA Dashboard</h1><span class="sub">Relic Agent — sessions · agent tree · harness</span><span id="health">daemon pid ${state.health.pid}</span></header>
<main>
<section class="wide"><h2>Sessions — <span id="session-count">${state.sessions.length} session(s)</span></h2><div id="sessions">${renderSessions(state)}</div></section>
<section><h2>Agent tree (live)</h2><div id="tree">${renderTree(state.tree)}</div></section>
<section><h2>Harness matrix</h2><p id="harness-summary">${state.harness.profiles} harness profiles · ${state.harness.smokePassed} smoke-passed</p>
<p class="dim">Per-model tuned profiles (P4.2). A session with a model override shows the profile it runs under. Full matrix: <code>ra harness list</code> · API: <code>GET /api/harness</code></p></section>
</main>
<footer>RA daemon web UI slice 1 (P4.6) · polls <code>/api/state</code> every 2s · tree events: <code>POST /api/tree/event</code> · sessions are metadata-only here; transcripts stay behind <code>GET /session?cwd=</code></footer>
<script type="application/json" id="ra-state">${embedded}</script>
<script>${CLIENT_JS}</script>
</body></html>`;
}
