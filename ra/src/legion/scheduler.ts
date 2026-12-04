// Legion scheduler (P4.11). Two lanes — LLM calls (bounded by provider
// rate limits; default 4 concurrent) and tool workers (bounded by
// local resources; default 16) — each with a priority queue and a hard
// queue cap. The cap is the backpressure: beyond it, submissions are
// rejected loudly instead of piling unbounded work onto a rate limit.
// "128 subagents" is a roster cap, never 128 simultaneous LLM calls.

export type Lane = "llm" | "tool";

export class QueueFullError extends Error {
  constructor(lane: Lane, cap: number) {
    super(`legion ${lane} lane queue full (cap ${cap})`);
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
    if (opts.llmConcurrency) this.lanes.llm.concurrency = opts.llmConcurrency;
    if (opts.toolConcurrency) this.lanes.tool.concurrency = opts.toolConcurrency;
    this.maxQueue = opts.maxQueue ?? 256;
  }

  submit<T>(lane: Lane, priority: number, run: () => Promise<T>): Promise<T> {
    const l = this.lanes[lane];
    if (l.running + l.queue.length >= l.concurrency + this.maxQueue) {
      return Promise.reject(new QueueFullError(lane, this.maxQueue));
    }
    return new Promise<T>((resolve, reject) => {
      l.queue.push({
        priority,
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
      job!
        .run()
        .then(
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
