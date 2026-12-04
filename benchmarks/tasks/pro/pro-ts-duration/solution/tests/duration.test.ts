import { test, expect } from "bun:test";
import { formatDuration } from "../src/duration.ts";
import { jobLine } from "../src/report.ts";

test("formats h/m/s", () => {
  expect(formatDuration(3661)).toBe("1h 1m 1s");
  expect(formatDuration(3600)).toBe("1h");
  expect(formatDuration(120)).toBe("2m");
  expect(formatDuration(45)).toBe("45s");
  expect(formatDuration(0)).toBe("0s");
  expect(formatDuration(600)).toBe("10m");
});

test("rejects negative and fractional", () => {
  expect(() => formatDuration(-1)).toThrow();
  expect(() => formatDuration(1.5)).toThrow();
});

test("report uses the formatter", () => {
  expect(jobLine("build", 3661)).toBe("build: 1h 1m 1s");
  expect(jobLine("test", 0)).toBe("test: 0s");
});
