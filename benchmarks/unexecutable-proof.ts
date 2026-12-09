// Unexecutable-rate recorded-lane proof (W3, 2026-12-08).
//
// ROADMAP proof criterion: "a recorded-lane run with planted dialect
// failures reports the rate exactly". This script plants a known mix
// of dialect shapes per profile leg through the real repair machinery
// (repairToolCall + attemptedToolCall, exactly what the runner calls)
// and asserts repairFailureRate reports the planted rate to the call.
//
// Run: bun benchmarks/unexecutable-proof.ts   (exit 1 on mismatch)
//
// Planted per leg (20 attempted calls + 2 prose non-attempts):
//   - 12 clean RA-text calls            → executable at every level
//   - 4 dialect calls (kimi/deepseek/mistral/think-strip)
//                                       → executable (encodings/repairs)
//   - 4 garbage attempts (unknown tool JSON, truncated-at-strict
//     shape, pythonic unknown, empty-brace JSON)
//                                       → unexecutable at every level
// Expected call-level rate: 4/20 = 0.20 for every leg. Prose replies
// are not attempts and must not enter the denominator.

import { resolveHarness } from "../ra/src/harness/matrix.ts";
import { repairToolCall } from "../ra/src/harness/repair.ts";
import { attemptedToolCall } from "../ra/src/harness/wiring.ts";
import { legUnexecutableRate, repairFailureRate, type RepairAttempt } from "../ra/src/harness/failures.ts";

const CLEAN = Array.from({ length: 12 }, (_, i) => `READ src/file${i}.ts`);
const DIALECT = [
  '<|tool_call_begin|>functions.read:0<|tool_call_argument_begin|>{"path": "src/a.ts"}<|tool_call_end|>',
  '<｜tool▁call▁begin｜>function<｜tool▁sep｜>bash\n```json\n{"command": "bun test"}\n```<｜tool▁call▁end｜>',
  '[TOOL_CALLS] [{"name": "grep", "arguments": {"pattern": "TODO"}}]',
  "<think>checking the parser</think>\nREAD src/b.ts",
];
const GARBAGE = [
  '{"name":"teleport","arguments":{"where":"mars"}}',
  '{"name":"read","arguments":{"path":"src/c.ts"', // truncated: strict/lenient fail, aggressive recovers — counted per leg below
  'teleport(where="mars")',
  "{}",
];
const PROSE = ["I looked at the file and it seems fine.", "The answer is probably in the config."];

const LEGS = ["glm-5.3", "qwen3.8-27b", "claude-opus-5.5", "loop9b"];

let failures = 0;
for (const leg of LEGS) {
  const profile = resolveHarness(leg);
  const attempts: RepairAttempt[] = [];
  const rows: Array<{ failureClass?: string }> = [];
  for (const raw of [...CLEAN, ...DIALECT, ...GARBAGE, ...PROSE]) {
    const attempted = attemptedToolCall(raw);
    const result = repairToolCall(raw, profile);
    attempts.push({ attempted, ok: result.ok });
    if (attempted) rows.push(result.ok ? {} : { failureClass: "tool-call-malformed" });
  }
  // The truncated-JSON plant is recoverable only at aggressive; the
  // expected rate is therefore exact per repair level, not one number.
  const expectedFailed = profile.toolCall.repair === "aggressive" ? 3 : 4;
  const expectedRate = expectedFailed / 20;
  const rate = repairFailureRate(attempts);
  const legRate = legUnexecutableRate(rows);
  const ok =
    rate.total === 20 &&
    rate.failed === expectedFailed &&
    rate.rate === expectedRate &&
    legRate.total === 20 &&
    legRate.failed === expectedFailed &&
    legRate.rate === expectedRate;
  if (!ok) failures++;
  console.log(
    `${ok ? "✓" : "✗"} ${leg.padEnd(18)} repair=${profile.toolCall.repair.padEnd(10)} ` +
      `call-level ${rate.failed}/${rate.total} = ${rate.rate?.toFixed(2)} (expected ${expectedRate.toFixed(2)}) · ` +
      `row-proxy ${legRate.failed}/${legRate.total} = ${legRate.rate?.toFixed(2)}`,
  );
}

if (failures) {
  console.error(`unexecutable-proof: FAIL (${failures} leg(s) mismatch the planted rate)`);
  process.exit(1);
}
console.log("unexecutable-proof: PASS — planted dialect failures report exactly, prose excluded from the denominator");
