# Own-work task (harvested from ra history)

feat(p6.4): error-visibility fidelity — shaped tool output, preserved error lines, OUTPUT retrieval

A previous change to this codebase implemented the work above and added tests pinning it. Those tests currently fail against this tree. Re-implement the change so the tests pass.

Files the original change touched (tests excluded):
- ra/src/agent.ts
- ra/src/harness/repair.ts
- ra/src/harness/wiring.ts
- ra/src/legion/tool-workers.ts
- ra/src/tool-output.ts
- ra/src/tools/index.ts
- scripts/offline-tests.txt

Rules: do not edit test files — the verifier restores pristine copies. Run the relevant tests to confirm before finishing.
