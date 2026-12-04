// Background daemon — owns session state over HTTP. The TUI/CLI is a thin
// client that talks to this daemon, so sessions survive terminal disconnects
// and multiple clients can share state.

import { loadSession, saveSession, appendMessage, listSessions, deleteSession, type Session } from "./session.ts";
import { AgentTreeStore, buildWebState, renderDashboard, type TreeEvent } from "./web.ts";
import { listHarnessProfiles, resolveHarness } from "../harness/matrix.ts";

export interface DaemonOptions {
  port?: number;
  /** Bind address. Defaults to env `RA_DAEMON_HOST`, then `0.0.0.0` so the page
   *  is reachable behind a reverse proxy (external 7788 → internal 8080). */
  host?: string;
}

/** Internal port the daemon binds on. External port (e.g. 7788) is mapped at the
 *  proxy/tunnel layer (nginx, cloudflared, SSH -L, etc.). */
const DEFAULT_PORT = 8080;
/** Default bind host. `0.0.0.0` accepts traffic on every interface so the page
 *  is reachable through the external→internal port mapping. */
const DEFAULT_HOST = "0.0.0.0";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function readBody(req: Request): Promise<Record<string, unknown>> {
  return req.json().catch(() => ({}));
}

/** Start the daemon HTTP server. Returns the server handle. */
export function startDaemon(opts: DaemonOptions = {}) {
  const envPort = process.env.RA_DAEMON_PORT ? Number(process.env.RA_DAEMON_PORT) : NaN;
  const port = opts.port ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : DEFAULT_PORT);
  const host = opts.host ?? process.env.RA_DAEMON_HOST ?? DEFAULT_HOST;

  const startedAt = Date.now();
  const treeStore = new AgentTreeStore();

  const server = Bun.serve({
    port,
    hostname: host,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      // GET /health
      if (req.method === "GET" && path === "/health") {
        return json({ ok: true, pid: process.pid });
      }

      // GET / — web UI slice 1 (P4.6): server-rendered sessions + live
      // agent tree + harness summary; polls /api/state. All interpolated
      // values are HTML-escaped in web.ts (the old dashboard was not).
      if (req.method === "GET" && (path === "/" || path === "/dashboard")) {
        return new Response(renderDashboard(buildWebState(treeStore, startedAt)), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      // GET /api/state — everything the web UI renders (metadata only).
      if (req.method === "GET" && path === "/api/state") {
        return json(buildWebState(treeStore, startedAt));
      }

      // GET /api/tree — nested agent/subagent tree.
      if (req.method === "GET" && path === "/api/tree") {
        treeStore.seedFromSessions(listSessions());
        return json({ tree: treeStore.tree() });
      }

      // POST /api/tree/event { id?, sessionId?, parentId?, role, task,
      // status?, model? } — upsert one agent-tree node (live subagent feed).
      if (req.method === "POST" && path === "/api/tree/event") {
        const body = await readBody(req);
        const role = typeof body.role === "string" ? body.role.trim() : "";
        const task = typeof body.task === "string" ? body.task.trim() : "";
        if (!role || !task) return json({ ok: false, error: "role and task are required strings" }, 400);
        const event: TreeEvent = {
          role,
          task,
          ...(typeof body.id === "string" ? { id: body.id } : {}),
          ...(typeof body.sessionId === "string" ? { sessionId: body.sessionId } : {}),
          ...(typeof body.parentId === "string" ? { parentId: body.parentId } : {}),
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.status === "string" ? { status: body.status as TreeEvent["status"] } : {}),
        };
        return json({ ok: true, node: treeStore.upsert(event) });
      }

      // GET /api/harness[?model=] — matrix summary, or one resolved profile.
      if (req.method === "GET" && path === "/api/harness") {
        const model = url.searchParams.get("model");
        if (model) return json({ model, profile: resolveHarness(model) });
        return json({
          profiles: listHarnessProfiles().map((p) => ({
            id: p.id,
            model: p.model,
            family: p.family,
            tier: p.tier,
            evalStatus: p.evalStatus,
            contextBudget: p.contextBudget,
            editFormat: p.editFormat,
            repair: p.toolCall.repair,
          })),
        });
      }

      // GET /sessions — metadata only. Full transcripts (potentially huge,
      // secret-bearing) stay behind GET /session?cwd=; the list endpoint
      // never embeds message bodies (privacy + payload-size fix).
      if (req.method === "GET" && path === "/sessions") {
        const sessions = listSessions().map((s) => ({
          id: s.id,
          cwd: s.cwd,
          created: s.created,
          messages: s.messages.length,
          model: s.modelOverride ?? null,
          status: "saved",
        }));
        return json({ sessions });
      }

      // GET /session?cwd=...
      if (req.method === "GET" && path === "/session") {
        const cwd = url.searchParams.get("cwd") ?? process.cwd();
        return json({ session: loadSession(cwd) });
      }

      // POST /session  { cwd, role, content }  → append a message
      if (req.method === "POST" && path === "/session") {
        const body = await readBody(req);
        const cwd = String(body.cwd ?? process.cwd());
        const session = loadSession(cwd);
        const role = (body.role as Session["messages"][number]["role"]) ?? "user";
        const content = String(body.content ?? "");
        appendMessage(session, role, content);
        return json({ session });
      }

      // DELETE /session?cwd=...&id=...
      if (req.method === "DELETE" && path === "/session") {
        const id = url.searchParams.get("id");
        if (id) {
          const ok = deleteSession(id);
          return json({ ok }, ok ? 200 : 404);
        }
        return json({ ok: false, error: "missing id" }, 400);
      }

      return json({ error: "not found" }, 404);
    },
  });

  return server;
}
