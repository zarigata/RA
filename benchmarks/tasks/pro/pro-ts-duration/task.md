# Implement formatDuration

`src/duration.ts` exports `formatDuration(totalSeconds)` but it is not implemented. Spec: whole seconds only (throw on negative or non-integer); output joins non-zero h/m/s parts with single spaces (`3661` -> `"1h 1m 1s"`, `120` -> `"2m"`, `45` -> `"45s"`); `0` -> `"0s"`. `src/report.ts` must use it: `jobLine(name, seconds)` returns `"<name>: <formatted>"`. Make `bun test` pass. Do not modify the tests.
