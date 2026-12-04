export interface RetryOptions {
  maxAttempts: number;
  baseMs: number;
  isRetryable: (err: unknown) => boolean;
  sleep: (ms: number) => Promise<void>;
}

export async function retry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!opts.isRetryable(err)) throw err;
      if (attempt < opts.maxAttempts) {
        await opts.sleep(opts.baseMs * 2 ** (attempt - 1));
      }
    }
  }
  throw lastErr;
}
