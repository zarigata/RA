// src/validation.ts — Configuration and environment validation
import { capRenderField, renderArr, renderOmitted, safeGet, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface ValidationError {
  field: string;
  message: string;
  severity: "error" | "warning";
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

export function validateEnvironment(): ConfigValidationResult {
  const errors: ValidationError[] = [];
  const env = process.env;

  // Check for at least one provider key
  const hasAnthropicKey = !!env.ANTHROPIC_API_KEY;
  const hasOpenAiKey = !!env.OPENAI_API_KEY;
  const hasGoogleKey = !!env.GOOGLE_GENERATIVE_AI_API_KEY;
  const hasOllamaKey = !!env.OLLAMA_API_KEY;
  const hasZaiKey = !!env.ZAI_API_KEY;
  const hasDeepseekKey = !!env.DEEPSEEK_API_KEY;
  const hasGroqKey = !!env.GROQ_API_KEY;
  const hasLanUrl = !!env.OLLAMA_LAN_URL;
  const hasLocalUrl = !!env.OLLAMA_LOCAL_URL;

  if (!hasAnthropicKey && !hasOpenAiKey && !hasGoogleKey && !hasOllamaKey && !hasZaiKey && !hasDeepseekKey && !hasGroqKey && !hasLanUrl && !hasLocalUrl) {
    errors.push({
      field: "API_KEYS",
      message: "No provider API keys found in .env. At least one is required.",
      severity: "error",
    });
  }

  // Warn about incomplete keys
  if (env.ANTHROPIC_API_KEY === "sk-ant-" || env.ANTHROPIC_API_KEY === "sk-ant-...") {
    errors.push({
      field: "ANTHROPIC_API_KEY",
      message: "Placeholder value detected. Replace with actual key.",
      severity: "warning",
    });
  }

  return {
    valid: errors.filter((e) => e.severity === "error").length === 0,
    errors,
  };
}

// W1-m entry bounds (caps PROVISIONAL): config is caller/file
// data — null/junk shapes, hostile getters, inherited agent,
// junk/overlong models and unbounded role spam degrade to
// named warnings/errors instead of throwing or echoing whole.
// Normal configs produce byte-identical results.
const MODEL_MAX = 512;
const ROLES_MAX = 512;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o: unknown, k: string): boolean => {
  try { return isObj(o) && Object.hasOwn(o, k); } catch { return false; }
};

export function validateAgentConfig(config: Record<string, any>): ConfigValidationResult {
  const errors: ValidationError[] = [];

  const agent = hasOwn(config, "agent") ? safeGet(config, "agent") : undefined;
  if (!isObj(agent)) {
    errors.push({
      field: "config.agent",
      message: "Agent configuration missing or invalid",
      severity: "error",
    });
    return { valid: false, errors };
  }

  const roles = ["anubis", "thoth", "ptah", "maat", "sekhmet", "isis", "seshat", "horus"];
  let allRoles: string[];
  try { allRoles = Object.keys(agent); } catch { allRoles = []; }
  const assignedRoles = allRoles.slice(0, ROLES_MAX);

  // Warn if no roles are assigned
  if (allRoles.length === 0) {
    errors.push({
      field: "config.agent",
      message: "No roles have model assignments. Using defaults.",
      severity: "warning",
    });
  }

  // Check for invalid role names
  for (const role of assignedRoles) {
    const shownRole = capRenderField(role);
    if (!roles.includes(role)) {
      errors.push({
        field: `config.agent.${shownRole}`,
        message: `Unknown role "${shownRole}". Valid roles: ${roles.join(", ")}`,
        severity: "warning",
      });
    }

    const agentCfg = safeGet(agent, role);
    const model = hasOwn(agentCfg, "model") ? safeGet(agentCfg, "model") : undefined;
    if (model === undefined || model === "") {
      errors.push({
        field: `config.agent.${shownRole}.model`,
        message: `No model assigned to role "${shownRole}". Will use default.`,
        severity: "warning",
      });
    } else if (typeof model !== "string" || model.length > MODEL_MAX) {
      errors.push({
        field: `config.agent.${shownRole}.model`,
        message: `Model assigned to role "${shownRole}" is invalid. Will use default.`,
        severity: "warning",
      });
    }
  }

  if (allRoles.length > ROLES_MAX) {
    errors.push({
      field: "config.agent",
      message: `Too many role assignments: checked first ${ROLES_MAX} of ${allRoles.length}; ${allRoles.length - ROLES_MAX} omitted.`,
      severity: "warning",
    });
  }

  return {
    valid: errors.filter((e) => e.severity === "error").length === 0,
    errors,
  };
}

export function formatValidationErrors(result: ConfigValidationResult): string {
  const errors = renderArr<ValidationError>(safeGet(result, "errors"));
  if (errors.length === 0) return "";

  const errorLines = errors.slice(0, RENDER_ITEMS_MAX).map(
    (e) => `[${capRenderField(safeGet(e, "severity"), 32).toUpperCase()}] ${capRenderField(safeGet(e, "field"))}: ${capRenderField(safeGet(e, "message"))}`
  );
  const omitted = renderOmitted(errors.length, RENDER_ITEMS_MAX, "errors");
  if (omitted) errorLines.push(omitted);

  return `Configuration Validation:\n${errorLines.join("\n")}`;
}

export function logValidationResult(result: ConfigValidationResult, label = "Config"): void {
  const msg = formatValidationErrors(result);
  if (msg) {
    console.warn(`\n${capRenderField(label, 128)}\n${msg}\n`);
  }
}
