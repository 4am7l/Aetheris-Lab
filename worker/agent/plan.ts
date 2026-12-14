import { z } from "zod";
import { unknown, type RequestInput, type Solution } from "../../src/domain";
import { substanceReferencesByCas } from "../../src/data/substanceReferences";
import { calculate } from "../chemistry";
import { normalizeSolution } from "../chemistry/normalize";

export const limits = {
  steps: 7, calls: 1, durationMs: 30_000, failures: 1, bytes: 32_768, tokens: 8192,
};
export type AgentBudget = typeof limits;
export class AgentError extends Error {
  constructor(readonly code: "INVALID_PLAN" | "BUDGET" | "STEP_FAILED" | "INVALID_INPUT" | "USAGE_MISSING"
    | "UNAUTHORIZED" | "INVALID_CALL" | "REPLAN_REQUIRED" | "INVALID_RESULT"
    | "INVALID_REVISION" | "NO_PROGRESS") {
    super(code);
  }
}

// Free text stays local. The planning task needs measurement data and identifier availability.
function describe(solution: Solution) {
  const { state, temperatureK, concentration, quantity } = normalizeSolution(solution);
  return {
    state, temperatureK, concentration, quantity,
    hasName: solution.name !== unknown, hasFormula: solution.formula !== unknown,
    cas: solution.cas, hasSolvent: solution.solvent !== unknown,
  };
}

export function goalFor(input: RequestInput) {
  return {
    objective: input.calculation ? "assess declared calculation and input gaps" : "assess input gaps",
    a: describe(input.a), b: describe(input.b), calculation: input.calculation ?? null,
  };
}
export type AgentGoal = ReturnType<typeof goalFor>;

export const capabilities = {
  inspect: { objective: "identify missing data", output: "gaps", completion: "fields checked",
    justification: "flag missing declarations" },
  normalize: { objective: "normalize measurements", output: "measurements", completion: "units checked",
    justification: "compare declared quantities" },
  reference: { objective: "check local CAS index", output: "reference", completion: "match or absence recorded",
    justification: "locate a source for review" },
  calculate: { objective: "evaluate declared method", output: "calculation", completion: "engine status recorded",
    justification: "check model applicability" },
} as const;

const id = z.enum(["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
const values = Object.values(capabilities);
export const planSchema = z.strictObject({
  steps: z.array(z.strictObject({
    id, capability: z.enum(["inspect", "normalize", "reference", "calculate"]),
    input: z.enum(["a", "b", "request"]), dependencies: z.array(id).max(6),
    objective: z.enum(values.map(v => v.objective)),
    output: z.enum(values.map(v => v.output)),
    completion: z.enum(values.map(v => v.completion)),
    justification: z.enum(values.map(v => v.justification)),
  })).min(1).max(limits.steps),
});
export type AgentPlan = z.infer<typeof planSchema>;
export type AgentStep = AgentPlan["steps"][number];

export function eligible(goal: AgentGoal) {
  return (["a", "b"] as const).map(side => ({
    side, inspect: true, normalize: Boolean(goal[side].quantity || goal[side].concentration || goal[side].temperatureK !== null),
    reference: goal[side].cas !== unknown,
  }));
}

export type AgentDecision = AgentStep | "review" | "blocked";
export function nextStep(plan: AgentPlan, done: Set<string>): AgentDecision {
  const pending = plan.steps.filter(step => !done.has(step.id));
  if (!pending.length) return "review";
  return pending.find(step => step.dependencies.every(dep => done.has(dep))) ?? "blocked";
}

export function validatePlan(raw: unknown, goal: AgentGoal, budget: AgentBudget): AgentPlan {
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) throw new AgentError("INVALID_PLAN");
  const plan = parsed.data;
  if (plan.steps.length > budget.steps) throw new AgentError("BUDGET");
  const ids = new Set(plan.steps.map(step => step.id));
  const actions = new Set<string>();
  const sides = eligible(goal);
  for (const step of plan.steps) {
    const { capability, input, dependencies } = step;
    const action = capability + ":" + input;
    const permitted = capability === "calculate" ? input === "request" && goal.calculation
      : sides.find(s => s.side === input)?.[capability];
    const spec = capabilities[capability];
    if (!permitted || actions.has(action) || step.objective !== spec.objective || step.output !== spec.output
      || step.completion !== spec.completion || step.justification !== spec.justification
      || new Set(dependencies).size !== dependencies.length || dependencies.some(dep => !ids.has(dep))) {
      throw new AgentError("INVALID_PLAN");
    }
    actions.add(action);
  }
  if (ids.size !== plan.steps.length || !actions.has("inspect:a") || !actions.has("inspect:b")
    || (goal.calculation && !actions.has("calculate:request"))) throw new AgentError("INVALID_PLAN");
  const visited = new Set<string>();
  while (visited.size < ids.size) {
    const next = nextStep(plan, visited);
    if (typeof next === "string") throw new AgentError("INVALID_PLAN");
    visited.add(next.id);
  }
  return plan;
}

export function executeStep(step: AgentStep, input: RequestInput) {
  if (step.input === "request" && step.capability === "calculate") return calculate(input);
  if (step.input === "request") throw new AgentError("INVALID_PLAN");
  const side = input[step.input];
  switch (step.capability) {
    case "inspect":
      return { missing: (["name", "formula", "cas", "state", "concentration", "temperature", "quantity", "solvent"] as const)
        .filter(field => side[field] === unknown) };
    case "normalize": {
      const { state, temperatureK, concentration, quantity } = normalizeSolution(side);
      return { state, temperatureK, concentration, quantity };
    }
    case "reference":
      return { source: substanceReferencesByCas.get(side.cas)?.source ?? null };
    default:
      throw new AgentError("INVALID_PLAN");
  }
}
