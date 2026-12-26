// src/pipeline.ts — sequential pipeline validation (pure, testable)

export const ORCHESTRATOR = "anubis";

export const DEFAULT_PIPELINE_STAGES: readonly string[] = Object.freeze([
  "thoth",    // Reasoning / Planning
  "ptah",     // Implementation
  "maat",     // Diagnosis / Bug Hunting
  "sekhmet",  // Adversarial Review
  "ptah",     // Fix
  "sekhmet",  // Final Adversarial Check
  "seshat",   // Final Documentation
]);

/** W1-m entry bounds (PROVISIONAL, 2026-12-26): hostile probe found
 * null/undefined/Symbol/number/throwing-proxy stage lists raw-threw, a
 * bare string "ptah" validated, junk entries ([null,42,{},Symbol]) and
 * blank stages validated, "Anubis"/" anubis " bypassed the orchestrator
 * guard, huge stage lists/names were unbounded, planPipeline stored
 * null/Symbol/huge tasks verbatim, and the returned plan aliased the
 * caller's array and DEFAULT_PIPELINE_STAGES (mutating a plan mutated
 * the module default). Now: real arrays of bounded non-blank real
 * strings only, orchestrator matched case/padding-insensitively, task a
 * bounded real string, plans copy stages, default frozen. Sane output
 * byte-identical (snapshot old-vs-new); caps PROVISIONAL. */
export const MAX_PIPELINE_STAGES = 64;
export const MAX_PIPELINE_STAGE_CHARS = 128;
export const MAX_PIPELINE_TASK_CHARS = 100_000;

export function validateStages(stages: readonly string[]): boolean {
  try {
    if (!Array.isArray(stages)) return false;
    if (stages.length === 0 || stages.length > MAX_PIPELINE_STAGES) return false;
    for (const stage of stages) {
      if (typeof stage !== "string") return false;
      if (stage.length > MAX_PIPELINE_STAGE_CHARS) return false;
      const name = stage.trim();
      if (name.length === 0) return false;
      // orchestrator may not appear as a stage (prevents infinite loop);
      // case/padding variants are the same stage to a human reader.
      if (name.toLowerCase() === ORCHESTRATOR) return false;
    }
    return true;
  } catch {
    return false; // hostile proxy / throwing getter: unreadable = invalid
  }
}

export interface PipelinePlan {
  task: string;
  stages: string[];
}

export function planPipeline(
  task: string,
  stages: readonly string[] = DEFAULT_PIPELINE_STAGES,
): PipelinePlan | null {
  if (typeof task !== "string" || task.length > MAX_PIPELINE_TASK_CHARS) return null;
  if (!validateStages(stages)) return null;
  return { task, stages: [...stages] };
}
