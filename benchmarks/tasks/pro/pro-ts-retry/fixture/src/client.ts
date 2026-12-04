import { retry } from "./retry.ts";

export class HttpError extends Error {
  constructor(public status: number) {
    super("HTTP " + status);
  }
}

export async function fetchWithRetry(
  fetchFn: () => Promise<string>,
  sleep: (ms: number) => Promise<void>,
): Promise<string> {
  return retry(fetchFn, {
    maxAttempts: 3,
    baseMs: 100,
    isRetryable: (err) => err instanceof HttpError && err.status >= 500,
    sleep,
  });
}
