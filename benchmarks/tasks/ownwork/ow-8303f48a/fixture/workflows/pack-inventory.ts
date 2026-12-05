// pack-inventory — the P4.7 fleet proof as a saved workflow,
// generalised in P5.4: steps are DERIVED from the bound pack's
// inventory spec (ra/src/workflows/pack-inventory.ts), so the same
// workflow inventories any pack — mmorpg, zaryville, fuse-racers,
// erathia — instead of hard-coding one test surface.
//
// Run: `ra workflow run pack-inventory --pack zaryville`
// (--pack wins; the `pack` input default binds mmorpg for compat).
// Read-class tool workers inventory the test surface → one scout per
// inventory group → cross-check → gate → report. Counts come from
// tool artifacts via the proof's counting helpers, never model prose.
// The CLI equivalent is `ra pack proof <pack>` (ra/src/packs/proof.ts).
//
// Recorded mode: expansion-built handlers parse the labelled evidence
// sections in their prompts — tool workers fully real, LLM lanes
// recorded, exactly the pilot/proof contract.

import { defineWorkflow } from "../ra/src/workflows/index.ts";

export default defineWorkflow({
  name: "pack-inventory",
  description: "Read-only test-suite inventory of a fleet project through its pack (steps derived from the pack inventory spec)",
  inputs: {
    pack: { type: "string", default: "mmorpg", description: "Pack to inventory (bind with --pack; the input is the default binding)" },
  },
  budgetTokens: 200_000,
  packInventory: true,
  steps: [],
});
