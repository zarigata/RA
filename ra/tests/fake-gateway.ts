// fake-gateway.ts — in-process fake OpenAI-compatible gateway
// (P5.1-prep test fixture). Serves /v1/models (opus-5 + free models,
// x-ratelimit-* headers) and /v1/chat/completions (usage-bearing
// replies; scripted 429-with-reset per model). The token is a dummy
// literal that exists only in test code — no real credential ever
// appears here. Everything the live feverdream wave will do is
// proven against this first, offline and labelled.

export const FAKE_TOKEN = "fake-gateway-token-for-tests-only";

export interface FakeGateway {
  /** Base URL incl. /v1, ready for a provider block. */
  baseURL: string;
  port: number;
  calls: Array<{ path: string; model?: string; userAgent?: string }>;
  /** Next chat call for this model answers 429 with retry-after + reset. */
  rateLimitNext(model: string, retryAfterMs: number): void;
  stop(): void;
}

export function startFakeGateway(opts: {
  models?: string[];
  tokenCap?: number;
  requestCap?: number;
  remainingTokens?: number;
  remainingRequests?: number;
  resetInMs?: number;
  now?: () => number;
} = {}): FakeGateway {
  const models = opts.models ?? ["opus-5", "minimax-m2.5", "deepseek-v4.1-flash"];
  const now = opts.now ?? (() => Date.now());
  const limited = new Map<string, number>();
  const calls: FakeGateway["calls"] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      if (auth !== `Bearer ${FAKE_TOKEN}`) {
        return Response.json({ error: { message: "Invalid gateway token", type: "authentication_error" } }, { status: 401 });
      }
      const resetEpochS = Math.floor((now() + (opts.resetInMs ?? 3_600_000)) / 1000);
      const rlHeaders = {
        "x-ratelimit-limit-tokens": String(opts.tokenCap ?? 500_000),
        "x-ratelimit-limit-requests": String(opts.requestCap ?? 300),
        "x-ratelimit-remaining-tokens": String(opts.remainingTokens ?? opts.tokenCap ?? 500_000),
        "x-ratelimit-remaining-requests": String(opts.remainingRequests ?? opts.requestCap ?? 300),
        "x-ratelimit-reset": String(resetEpochS),
      };
      if (url.pathname === "/v1/models") {
        calls.push({ path: url.pathname, userAgent: req.headers.get("user-agent") ?? undefined });
        return Response.json({ data: models.map((id) => ({ id, object: "model" })) }, { headers: rlHeaders });
      }
      if (url.pathname === "/v1/chat/completions") {
        return req.json().then((body: { model?: string }) => {
          const model = String(body?.model ?? "");
          calls.push({ path: url.pathname, model });
          const retryAfterMs = limited.get(model);
          if (retryAfterMs != null) {
            limited.delete(model);
            return Response.json(
              { error: { message: "rate limit exceeded", type: "rate_limit_error" } },
              {
                status: 429,
                headers: {
                  ...rlHeaders,
                  "retry-after": String(Math.ceil(retryAfterMs / 1000)),
                  "x-ratelimit-reset": String(Math.floor((now() + retryAfterMs) / 1000)),
                },
              },
            );
          }
          return Response.json(
            {
              id: "chatcmpl-fake",
              object: "chat.completion",
              model,
              choices: [{ message: { role: "assistant", content: "fake gateway reply" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
            },
            { headers: rlHeaders },
          );
        });
      }
      return Response.json({ error: { message: "not found" } }, { status: 404 });
    },
  });
  return {
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    port: server.port,
    calls,
    rateLimitNext(model, retryAfterMs) { limited.set(model, retryAfterMs); },
    stop() { server.stop(true); },
  };
}
