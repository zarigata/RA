# Fix the retry helper

`src/retry.ts` should: attempt `fn` up to `maxAttempts` times total; retry only when `isRetryable(err)` is true; wait `baseMs * 2^(attempt-1)` before each retry via the injected `sleep`. `src/client.ts` wraps it for a flaky fetch. The tests (`bun test`) pin the exact behaviour — make them pass without modifying them.
