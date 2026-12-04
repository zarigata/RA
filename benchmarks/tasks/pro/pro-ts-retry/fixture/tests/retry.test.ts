import { test, expect } from "bun:test";
import { retry } from "../src/retry.ts";
import { fetchWithRetry, HttpError } from "../src/client.ts";

function fakeSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); } };
}

test("succeeds after retryable failures with exponential backoff", async () => {
  const { waits, sleep } = fakeSleep();
  let calls = 0;
  const out = await retry(async () => {
    calls++;
    if (calls < 3) throw new HttpError(503);
    return "ok";
  }, { maxAttempts: 3, baseMs: 100, isRetryable: (e) => e instanceof HttpError, sleep });
  expect(out).toBe("ok");
  expect(calls).toBe(3);
  expect(waits).toEqual([100, 200]);
});

test("does not retry non-retryable errors", async () => {
  const { waits, sleep } = fakeSleep();
  let calls = 0;
  await expect(retry(async () => {
    calls++;
    throw new HttpError(400);
  }, { maxAttempts: 3, baseMs: 100, isRetryable: (e) => e instanceof HttpError && e.status >= 500, sleep })).rejects.toThrow("HTTP 400");
  expect(calls).toBe(1);
  expect(waits).toEqual([]);
});

test("gives up after maxAttempts and throws the last error", async () => {
  const { waits, sleep } = fakeSleep();
  let calls = 0;
  await expect(fetchWithRetry(async () => {
    calls++;
    throw new HttpError(500);
  }, sleep)).rejects.toThrow("HTTP 500");
  expect(calls).toBe(3);
  expect(waits).toEqual([100, 200]);
});
