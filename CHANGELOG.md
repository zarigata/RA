# Changelog

## 1.0.0 — pending live gate (P8 W5)

Release criteria status (2026-12-09):
- [x] All suites green: ra 1635/0, anubis 394/5skip/0, cli-smoke 33/33, harness smoke 5672/5672 (118 profiles)
- [x] Audit blockers B1–B5 closed (approvals, sessions, plan/diff review, headless flags, model/effort); 9/12 majors, minors landed; M2 IDE scoped out (named), M3 packaged binary + fresh-machine CI proof open, M4 image attach open
- [x] Fresh-clone install proof: clone → `bun test` 1635/0, `ra --help`/`doctor` clean (two fresh-clone defects found + fixed: bench .log fixtures lost to *.log ignore; memory chain leaking foreign ~/AGENTS.md)
- [ ] Live tuned cells for ≥4 families (captain fires benchmarks/V1_FIRE_LIST.md Wave 1+2; tuned today: glm-5.3, glm-5.3-flash, bonsai-code-27b — re-gate owed)
- [ ] Hybrid 900s re-fire evidence (fire list Wave 3)
- [x] Docs: V1_AUDIT.md, INSTALL.md, HARNESS_MATRIX.md coverage table, EXIT_CODES.md

### V1.0 programme (P8)
- W1 audit vs OpenCode/Codex/Claude Code (docs/V1_AUDIT.md)
- W2 reliability: CLI fuzz 298 cases 47→0, store-corruption + provider-chaos hardening, stress bounds, Board narrow fixes
- W3 harness maximisation: 118 profiles, 20/20 served-model coverage, per-family repair dialects, unexecutable-rate reporting
- W4 front door: approval broker, sessions (continue/fork/rewind/redo), plan mode + edit-diff review, headless CI flags, model/effort surfaces, `ra init`, terminal polish
- W5 gate: fresh-clone proof + this changelog; version bumps to 1.0.0 when the live cells land

### P7 adaptive hybrid intelligence
- Five-level ladder (Scarab→RA), evidence-based routing, gateway-enforced modes/budgets, escalation + mentor protocol, verified experience store, quality tribunal, Board Intelligence observability
- §18 live hybrid measurement published (run hybrid-2026-12-08T15-55-25)

### Earlier
- P4 meta harness programme: 112→118-profile matrix, repair dialects, regression gate, own-work harvest
- Legion runtime, fleet packs, hooks, typed workflows, Board v2
