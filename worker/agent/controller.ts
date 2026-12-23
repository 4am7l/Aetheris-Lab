import { publicInputSchema } from "../../src/domain";
import type { AIConfig } from "../ai";
import { GeminiFailure, type GeminiFailureCode } from "../gemini";
import { nativeLoop, type Research } from "./native";
import type { Limitation, Revision } from "./replanner";
import { nativeLimits, type NativeBudget, type Permission, type Receipt, type ScienceSession } from "./tools";
import type { Evidence } from "../../src/review";
import { geminiPlanner, nativePlan, type AgentPlanner } from "./planner";
import {
  AgentError, executeStep, goalFor, limits, nextStep, validatePlan,
  type AgentBudget, type AgentPlan, type AgentStep,
} from "./plan";

type Failure = AgentError["code"] | GeminiFailureCode;
type Phase = "received" | "planning" | "plan_validated" | "executing" | "evaluating" | "replanning" | "validating"
  | "awaiting_human_review" | "failed" | "completed";
export type AgentEvent =
  | { type: "temporary_ai_interruption"; outcome?: "lost_model_reply"; model?: string; provider?: string; attempt?: number }
  | { type: "switching_model" | "progress_saved" | "waiting_for_provider" | "retrying_ai_request" | "switching_to_backup_provider" |
    "continuing_assessment" | "all_providers_temporarily_unavailable" | "recovery_budget_exhausted" }
  | { type: "evaluation_started" | "replanning_started" | "revision_generated" | "revision_validated"
      | "revision_rejected" | "plan_revised" | "execution_resumed" | "replanning_budget_exhausted" }
  | { type: "evidence_gap"; receipt: string }
  | { type: "replanning_requested"; receipt: string; trigger: Revision["trigger"] }
  | { type: "goal_received" | "planning_started" | "plan_generated" | "plan_validated" | "plan_rejected"
      | "budget_exhausted" | "scientific_validation_required" | "human_review_required" | "execution_terminated" }
  | { type: "step_started" | "step_completed" | "step_failed"; id: AgentStep["id"] };

// An entirely unavailable route still gets only four retries. A validated plan
// unlocks two additional recoveries within the original call and time limits.
export function recoveryExhausted(state: AgentExecutionState) {
  const r = state.resume;
  return !!r && (r.attempts > (state.plan ? 6 : 4) || (r.consecutive ?? r.attempts) > 4);
}

// Preserve the ten model turns for science. Only a confirmed transient
// HTTP rejection can consume one of four extra transport slots.
export function callCeiling(state: Pick<AgentExecutionState, "resume">) {
  return nativeLimits.calls + Math.min(state.resume?.httpFailures ?? 0, 4);
}

export interface AgentExecutionState {
  responseIssue?: "truncated" | "malformed" | "incomplete" | "schema" | "arguments" | "finishReason";
  responseStage?: "joint" | "tools";
  correctionUsed?: boolean;
  findings?: import("./joint").Finding[];
  pairResearch?: import("../../src/review").PreliminaryReport["research"];
  resume?: {
    model: string; end: number; attempts: number; next?: number; reason?: string; cooldown?: number;
    httpFailures?: number;
    consecutive?: number;
    modelFailures?: Record<string, number>;
    gap?: import("./replanner").Gap; required?: Revision["change"]; repeats?: number;
    cache?: [string, { receipt: Receipt; output: unknown }][];
    seen?: string[]; failed?: string[]; unknownUsage?: number;
  };
  provider?: keyof typeof import("./transport").models;
  intervention?: boolean;
  initial?: { plan: AgentPlan; research: Research };
  revisions: Revision[];
  limitations: Limitation[];
  assessment?: "unresolved" | "pending_validation";
  replanCalls: number;
  functionCalls: number;
  phase: Phase;
  receipts: Receipt[];
  evidence: Evidence[];
  research?: Research;
  plan?: AgentPlan;
  results: { step: AgentStep; value: ReturnType<typeof executeStep> }[];
  events: AgentEvent[];
  failure?: Failure;
  calls: number;
  tokens: number;
  failures: number;
}

export type Boundary = "model_reserved" | "plan_saved" | "revision_saved" | "tool_started"
  | "waiting" | "http_reserved" | "tool_finished" | "terminal";
export type Checkpoint = (state: AgentExecutionState, boundary: Boundary, session?: ScienceSession,
  receipt?: Receipt) => Promise<void>;

interface Options {
  restored?: AgentExecutionState;
  snapshot?: import("./persistence").Snapshot;
  checkpoint?: Checkpoint;
  deadline?: number;
  enabled?: boolean;
  native?: { permissions: Permission[]; limits?: Partial<NativeBudget>; replanning?: boolean };
  budget?: Partial<AgentBudget>;
  leaseUntil?: number;
  planner?: AgentPlanner;
  execute?: typeof executeStep;
}

// Internal only. The caller owns storage. No publication or approval transition.
export async function runAgent(raw: unknown, config: AIConfig, options: Options = {}): Promise<AgentExecutionState | null> {
  if (options.enabled !== true) return null;
  const state: AgentExecutionState = options.restored ?? {
    phase: "received", receipts: [], evidence: [], results: [], events: [], calls: 0, tokens: 0, failures: 0,
    revisions: [], limitations: [], replanCalls: 0, functionCalls: 0,
  };
  const emit = (event: AgentEvent) => state.events.push(event);
  const started = Date.now();
  const native = options.native;
  const ceiling = native ? { ...limits, ...nativeLimits, calls: callCeiling(state) } : limits;
  const budget = { ...ceiling, ...options.budget, ...native?.limits };
  const deadline = Math.min(options.deadline ?? Infinity, started + budget.durationMs, (options.leaseUntil ?? Infinity) - 15_000);
  function checkTime() {
    if (!(Date.now() < deadline)) throw new AgentError("BUDGET");
  }
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const input = publicInputSchema.safeParse(raw);
    if (!input.success) throw new AgentError("INVALID_INPUT");
    const goal = goalFor(input.data);
    const done = new Set<string>(options.snapshot?.completed);
    if (!state.plan) {
      emit({ type: "goal_received" });
      for (const key of Object.keys(ceiling) as (keyof AgentBudget)[]) {
        if (!Number.isSafeInteger(budget[key]) || budget[key] < 1 || budget[key] > ceiling[key]) {
          throw new AgentError("BUDGET");
        }
      }
      checkTime();
      if (budget.steps < (goal.calculation ? 3 : 2) || state.calls >= budget.calls) throw new AgentError("BUDGET");
      state.phase = "planning";
      emit({ type: "planning_started" });
      state.calls++;
      await options.checkpoint?.(state, "model_reserved");
      checkTime();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new GeminiFailure("AI_TIMEOUT"));
          abort.abort();
        }, Math.min(deadline - Date.now(), 30_000));
      });
      const planner = options.planner ?? geminiPlanner(config, native && options.checkpoint
        ? { state, deadline, budget: budget as NativeBudget, checkpoint: options.checkpoint } : undefined);
      const response = await Promise.race([planner({ goal, budget, native: Boolean(native),
        requestBytes: native ? (budget as NativeBudget).requestBytes : undefined }, abort.signal), timeout]);
      state.tokens += response.tokens;
      checkTime();
      if (timer !== undefined) clearTimeout(timer);
      emit({ type: "plan_generated" });
      if (!Number.isSafeInteger(state.tokens) || state.tokens < 1 || state.tokens > budget.tokens) {
        throw new AgentError("BUDGET");
      }
      try {
        if (native) {
          const parsed = nativePlan.safeParse(response.plan);
          if (!parsed.success) throw new AgentError("INVALID_PLAN");
          if (native.replanning && (!native.permissions.includes("local") ||
            Object.values(parsed.data.research).some(scope =>
              (scope !== "none" && !native.permissions.includes("pubchem")) ||
              (scope === "occupational" && !native.permissions.includes("cdc"))))) {
            throw new AgentError("UNAUTHORIZED");
          }
          state.research = parsed.data.research;
          state.plan = validatePlan({ steps: parsed.data.steps }, goal, budget);
        } else state.plan = validatePlan(response.plan, goal, budget);
      } catch (error) {
        emit({ type: "plan_rejected" });
        throw error;
      }
      state.phase = "plan_validated";
      emit({ type: "plan_validated" });
    }
    if (!state.plan) throw new AgentError("INVALID_PLAN");
    const execute = options.execute ?? executeStep;
    state.phase = "executing";
    if (native && state.research) {
      state.initial ??= { plan: state.plan, research: state.research };
      if (!options.snapshot?.state?.plan) await options.checkpoint?.(state, "plan_saved");
      await nativeLoop(config, input.data, goal, state.plan, state.research, state, budget as NativeBudget,
        new Set(native.permissions), done, deadline, native.replanning === true, options.checkpoint, options.snapshot);
      if (state.resume?.next) return state;
    } else for (let i = 0; i < state.plan.steps.length; i++) {
      checkTime();
      const step = nextStep(state.plan, done);
      if (typeof step === "string") throw new AgentError("INVALID_PLAN");
      emit({ type: "step_started", id: step.id });
      try {
        const value = execute(step, input.data);
        checkTime();
        state.results.push({ step, value });
        done.add(step.id);
        emit({ type: "step_completed", id: step.id });
      } catch (error) {
        emit({ type: "step_failed", id: step.id });
        if (error instanceof AgentError) throw error;
        throw new AgentError("STEP_FAILED");
      }
    }
    state.phase = "validating";
    emit({ type: "scientific_validation_required" });
    checkTime();
    if (nextStep(state.plan, done) !== "review") throw new AgentError("INVALID_PLAN");
    if (native?.replanning) state.assessment = state.limitations.length ? "unresolved" : "pending_validation";
    state.phase = "awaiting_human_review";
    emit({ type: "human_review_required" });
  } catch (error) {
    const r = state.resume;
    const timeout = (error instanceof GeminiFailure && error.code === "AI_TIMEOUT") ||
      (error instanceof Error && error.name === "TimeoutError");
    if (r && (timeout || (error instanceof GeminiFailure &&
        (error.code === "AI_RATE_LIMITED" || error.code === "AI_UNAVAILABLE")))) {
      emit({ type: "temporary_ai_interruption" });
      if (timeout) r.unknownUsage = (r.unknownUsage ?? 0) + 1;
      r.reason ??= timeout ? "timeout" : "unavailable";
      if (/^http_(429|502|503|504)$/.test(r.reason) || r.reason === "daily") {
        r.httpFailures = (r.httpFailures ?? 0) + 1;
        budget.calls = callCeiling(state);
      }
      const failures = r.modelFailures ??= {};
      const count = failures[r.model] = (failures[r.model] ?? 0) + 1;
      r.cooldown = Math.max(r.cooldown ?? 0, Date.now() + 60_000 * 2 ** Math.min(count - 1, 2));
      r.consecutive = (r.consecutive ?? r.attempts) + 1;
      r.attempts++;
      if (!recoveryExhausted(state) && state.calls < budget.calls && Date.now() + 60000 < r.end &&
          (!r.gap || state.replanCalls < (budget as NativeBudget).replanCalls)) {
        r.next = Date.now();
        await options.checkpoint?.(state, "waiting");
        return state;
      }
      emit({ type: "recovery_budget_exhausted" });
      state.intervention = true;
    }
    if (native?.replanning) state.assessment = "unresolved";
    state.phase = "failed";
    state.failure = error instanceof AgentError || error instanceof GeminiFailure ? error.code
      : error instanceof Error && error.name === "TimeoutError" ? "AI_TIMEOUT" : "AI_UNAVAILABLE";
    state.failures++;
    if (state.failure === "BUDGET" || state.failure === "AI_TIMEOUT" || state.failures >= budget.failures) {
      emit({ type: "budget_exhausted" });
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (!state.resume?.next) emit({ type: "execution_terminated" });
  }
  await options.checkpoint?.(state, "terminal");
  return state;
}
