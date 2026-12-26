// Legion scheduler (P4.11). Two lanes — LLM calls (bounded by provider
// rate limits; default 4 concurrent) and tool workers (bounded by
// local resources; default 16) — each with a priority queue and a hard
// queue cap. The cap is the backpressure: beyond it, submissions are
// rejected loudly instead of piling unbounded work onto a rate limit.
// "128 subagents" is a roster cap, never 128 simultaneous LLM calls.

export type Lane = "llm" | "tool";

/** Hard caps: junk options can never unbound a lane or its queue. */
export const SCHEDULER_MAX_CONCURRENCY = 128;
export const SCHEDULER_MAX_QUEUE = 100_000;

export class QueueFullError extends Error {
  constructor(lane: Lane, cap: number) {
    // Entry bounds (W1-m 2026-12-26): never stringify a hostile
    // lane/cap into the message (throwing toString raw-threw,
    // huge values echoed unbounded). Sane shape byte-identical.
    const safeLane = lane === "llm" || lane === "tool" ? lane : "unknown";
    const safeCap =
      typeof cap === "number" && Number.isFinite(cap)
        ? Math.min(Math.max(Math.floor(cap), 0), SCHEDULER_MAX_QUEUE)
        : 0;
    super(`legion ${safeLane} lane queue full (cap ${safeCap})`);
    this.name = "QueueFullError";
  }
}

interface Job<T> {
  priority: number;
  seq: number;
  run: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

export interface SchedulerOptions {
  llmConcurrency?: number;
  toolConcurrency?: number;
  maxQueue?: number;
}

function boundedConcurrency(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return fallback;
  return Math.min(Math.floor(value), SCHEDULER_MAX_CONCURRENCY);
}

function boundedQueue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 256;
  return Math.min(Math.max(Math.floor(value), 0), SCHEDULER_MAX_QUEUE);
}

function boundedPriority(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Read one option field; a throwing getter/Proxy trap reads absent
 * for that field only, never raw-throws out of the constructor. */
function readOption(opts: object, key: keyof SchedulerOptions): unknown {
  try {
    return (opts as SchedulerOptions)[key];
  } catch {
    return undefined;
  }
}

export class Scheduler {
  private lanes: Record<Lane, { concurrency: number; running: number; queue: Job<unknown>[] }> = {
    llm: { concurrency: 4, running: 0, queue: [] },
    tool: { concurrency: 16, running: 0, queue: [] },
  };
  private maxQueue: number;
  private seq = 0;
  completed = 0;
  peakRunning: Record<Lane, number> = { llm: 0, tool: 0 };

  constructor(opts: SchedulerOptions = {}) {
    // Entry bounds (W1-m): junk options (null, NaN, Infinity,
    // negative, string) fall back to defaults/clamps — a hostile
    // concurrency must never hang the lane (negative) or unbound
    // it (Infinity), and a NaN queue cap must never disable
    // backpressure.
    // Snapshot each field exactly once (W1-m 2026-12-26): a
    // throwing getter/Proxy previously raw-threw here; now that
    // field alone falls back, sane neighbours survive, and later
    // caller mutation cannot rewire the lanes.
    const o = opts && typeof opts === "object" ? opts : {};
    this.lanes.llm.concurrency = boundedConcurrency(readOption(o, "llmConcurrency"), 4);
    this.lanes.tool.concurrency = boundedConcurrency(readOption(o, "toolConcurrency"), 16);
    this.maxQueue = boundedQueue(readOption(o, "maxQueue"));
  }

  submit<T>(lane: Lane, priority: number, run: () => Promise<T>): Promise<T> {
    if (lane !== "llm" && lane !== "tool") {
      // Never echo the lane: hostile toString raw-threw and a
      // huge string was reflected unbounded (W1-m 2026-12-26).
      return Promise.reject(new TypeError("legion scheduler: unknown lane"));
    }
    if (typeof run !== "function") {
      return Promise.reject(new TypeError("legion scheduler: run must be a function"));
    }
    const l = this.lanes[lane];
    if (l.running + l.queue.length >= l.concurrency + this.maxQueue) {
      return Promise.reject(new QueueFullError(lane, this.maxQueue));
    }
    return new Promise<T>((resolve, reject) => {
      l.queue.push({
        priority: boundedPriority(priority),
        seq: this.seq++,
        run: run as () => Promise<unknown>,
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.pump(lane);
    });
  }

  private pump(lane: Lane): void {
    const l = this.lanes[lane];
    while (l.running < l.concurrency && l.queue.length) {
      // Highest priority first; FIFO within a priority.
      let best = 0;
      for (let i = 1; i < l.queue.length; i++) {
        const a = l.queue[i]!;
        const b = l.queue[best]!;
        if (a.priority > b.priority || (a.priority === b.priority && a.seq < b.seq)) best = i;
      }
      const [job] = l.queue.splice(best, 1);
      l.running++;
      this.peakRunning[lane] = Math.max(this.peakRunning[lane], l.running);
      // A sync-throwing or non-promise-returning run must settle
      // through the same path as an async rejection — never leak
      // the lane slot (a leaked slot deadlocks the lane forever).
      let result: Promise<unknown>;
      try {
        result = Promise.resolve(job!.run());
      } catch (e) {
        result = Promise.reject(e);
      }
      result.then(
          (v) => {
            this.completed++;
            job!.resolve(v);
          },
          (e) => {
            this.completed++;
            job!.reject(e);
          },
        )
        .finally(() => {
          l.running--;
          this.pump(lane);
        });
    }
  }

  stats(): Record<Lane, { running: number; queued: number; concurrency: number }> {
    return {
      llm: { running: this.lanes.llm.running, queued: this.lanes.llm.queue.length, concurrency: this.lanes.llm.concurrency },
      tool: { running: this.lanes.tool.running, queued: this.lanes.tool.queue.length, concurrency: this.lanes.tool.concurrency },
    };
  }
}
