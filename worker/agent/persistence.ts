import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { publicInputSchema } from "../../src/domain";
import type { AIConfig } from "../ai";
import { callCeiling, recoveryExhausted, runAgent, type AgentExecutionState, type Checkpoint } from "./controller";
import { models, routes, vendor } from "./transport";
import { goalFor, limits, validatePlan, type AgentGoal } from "./plan";
import { researchSchema } from "./planner";
import { revisionSchema } from "./replanner";
import { evidence, nativeLimits, registry, type Permission, type ScienceSession, type IdentityMatch, type Side } from "./tools";

const clock = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const permissions: Permission[] = ["local", "pubchem", "cdc"];
const encoder = new TextEncoder();
async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

export interface Snapshot {
  boundary?: Parameters<Checkpoint>[1];
  goal: AgentGoal;
  deadline: number;
  permissions: Permission[];
  version: number | null;
  state?: Omit<AgentExecutionState, "events">;
  requests: number;
  usageUncertain: boolean;
  pending?: { tool: string; input: string; receipt: string };
  completed: string[];
  matches: [Side, IdentityMatch][];
  fingerprints: string[];
  queries: string[];
  failedQueries: string[];
  callIds: string[];
}

type Status = "running" | "interrupted" | "failed" | "awaiting_human_review";
interface Row {
  status: Status;
  snapshot: string;
  digest: string;
  deadline: number;
  generation: number;
  anchor: string;
  input_json: string;
}

function checksum(request: string, run: string, generation: number, snapshot: string) {
  return hash(JSON.stringify([request, run, generation, snapshot]));
}

// Read-only inspection. Only the current append-only log anchor can authenticate a snapshot
// against accidental corruption. D1 administrators remain inside the trust boundary.
export async function loadExecution(db: D1Database, request: string, run: string) {
  const row = await db.prepare(`SELECT e.status,e.snapshot,e.digest,e.deadline,e.generation,p.input_json,
    (SELECT digest FROM agent_activity WHERE run_id=e.id ORDER BY sequence DESC LIMIT 1) anchor
    FROM agent_execution e JOIN public_requests p ON p.id=e.request_id
    WHERE e.id=? AND e.request_id=? AND e.schema_version=1`).bind(run, request).first<Row>();
  if (!row) return null;
  if (row.digest !== row.anchor || row.digest !== await checksum(request, run, row.generation, row.snapshot)) {
    throw new Error("Invalid checkpoint");
  }
  const data: Snapshot = JSON.parse(row.snapshot);
  const goal = goalFor(publicInputSchema.parse(JSON.parse(row.input_json)));
  if (JSON.stringify(data.goal) !== JSON.stringify(goal) || data.deadline !== row.deadline ||
    JSON.stringify(data.permissions) !== JSON.stringify(permissions)) throw new Error("Invalid execution context");
  const state = data.state;
  if (state) {
    const count = z.int().nonnegative();
    if (state.resume) {
      count.max(7).parse(state.resume.attempts);
      count.max(Math.min(state.calls, state.resume.attempts)).parse(state.resume.httpFailures ?? 0);
    }
    count.max(callCeiling(state)).parse(state.calls);
    count.max(nativeLimits.external).parse(data.requests);
    count.max(nativeLimits.replanCalls).parse(state.replanCalls);
    count.parse(state.tokens);
    count.parse(state.functionCalls);
    if (state.phase !== "failed") {
      count.max(nativeLimits.functions).parse(state.functionCalls);
      count.max(nativeLimits.tokens).parse(state.tokens);
    }
    if (row.status !== "interrupted" && row.status !== "running" && state.phase !== row.status) {
      throw new Error("Invalid terminal phase");
    }
    count.max(nativeLimits.failures).parse(state.failures);
    if (state.plan) {
      validatePlan(state.plan, goal, limits);
      researchSchema.parse(state.research);
    }
    if (state.initial) {
      validatePlan(state.initial.plan, goal, limits);
      researchSchema.parse(state.initial.research);
    }
    for (const revision of state.revisions) validatePlan(revision.graph, goal, limits);
    z.array(revisionSchema).max(nativeLimits.revisions).parse(state.revisions);
    z.array(evidence).parse(state.evidence);
    for (const receipt of state.receipts) {
      if (!Object.hasOwn(registry, receipt.name) ||
        receipt.evidenceIds.some(id => !state.evidence.some(item => item.id === id))) throw new Error("Invalid receipt");
    }
  }
  return { status: row.status, data, generation: row.generation };
}

// No takeover or replay, even for a well-formed snapshot. Preserve the last bytes for review.
export async function interruptExpired(db: D1Database, request: string, run: string) {
  return db.prepare(`UPDATE agent_execution SET owner=NULL,status='interrupted',sequence=sequence+1,
    delta='[{"type":"execution_interrupted","outcome":"lease_expired"}]'
    WHERE request_id=? AND id=? AND status='running' AND lease_until<=${clock}
    RETURNING id`).bind(request, run).first<{ id: string }>();
}

export async function runPersistentAgent(db: D1Database, request: string, config: AIConfig, enabled = false,
  claimInfo?: { id: string; started: number; resume?: boolean }) {
  if (enabled !== true) return null;
  const row = await db.prepare("SELECT input_json FROM public_requests WHERE id=?")
    .bind(request).first<{ input_json: string }>();
  if (!row) return null;
  const input = publicInputSchema.parse(JSON.parse(row.input_json));
  const run = claimInfo?.id ?? crypto.randomUUID();
  const owner = crypto.randomUUID();
  const started = claimInfo?.started ?? Date.now();
  const durable = config.AUTO_RECOVERY === "true" && !!claimInfo;
  const lease = started + (durable ? 1800000 : 240000);
  const until = Math.min(Date.now() + 210000, lease);
  const deadline = Math.min(started + nativeLimits.durationMs, lease - 15000);
  const prior = claimInfo?.resume ? await loadExecution(db, request, run) : null;
  if (claimInfo?.resume && (!prior || prior.status !== "running" || prior.data.pending ||
      !prior.data.state?.resume || prior.data.state.resume.end !== lease ||
      !["waiting", "research_reserved", "model_reserved", "plan_saved", "revision_saved"].includes(prior.data.boundary ?? ""))) return null;
  const data: Snapshot = prior?.data ?? {
    goal: goalFor(input), deadline, permissions, version: null, requests: 0, usageUncertain: false,
    completed: [], fingerprints: [], matches: [], queries: [], failedQueries: [], callIds: [],
  };
  const initial = JSON.stringify(data);
  const claim = prior ? await db.prepare(`UPDATE agent_execution SET owner=?,retry_at=NULL,slice_until=?
    WHERE id=? AND request_id=? AND generation=? AND status='running' AND retry_at<=${clock}+1
    AND lease_until>${clock}+15000 AND EXISTS (SELECT 1 FROM public_request_workflow w
      JOIN public_agent_runs a ON a.id=w.run_id WHERE w.request_id=? AND w.run_id=? AND a.status='running'
      AND w.archived_at IS NULL AND w.status='Analyzing' AND a.lease_until=?)
    RETURNING id`).bind(owner, until, run, request, prior.generation, request, run, new Date(lease).toISOString()).first()
    : await db.prepare(`INSERT INTO agent_execution
    (id,request_id,status,owner,started,lease_until,deadline,sequence,snapshot,digest,delta)
    SELECT ?,w.request_id,'running',?,?,?,?,1,?,?,'[{"type":"run_created"}]'
    FROM public_request_workflow w JOIN public_requests p ON p.id=w.request_id
    WHERE w.request_id=? AND ((?=0 AND w.status='Submitted') OR (w.status='Analyzing' AND w.run_id=?
      AND EXISTS (SELECT 1 FROM public_agent_runs a WHERE a.id=w.run_id AND a.request_id=w.request_id
        AND a.provider='autonomous-gemini' AND a.status='running' AND a.lease_until=? AND ${clock}<?)))
      AND w.archived_at IS NULL AND p.input_json=?
    ON CONFLICT(request_id) DO NOTHING RETURNING id`)
    .bind(run, owner, started, lease, deadline, initial, await checksum(request, run, 0, initial),
      request, Number(Boolean(claimInfo)), run, new Date(lease).toISOString(), deadline, row.input_json).first();
  if (!claim) return null;

  let generation = prior?.generation ?? 0;
  const completed = data.completed;
  const oldQueries = data.queries;
  const stored = prior ? { ...prior.data } : undefined;
  const available = routes(config);
  const blocked = durable ? (await db.prepare("SELECT model,until_ms FROM model_cooldown WHERE until_ms>?")
    .bind(Date.now()).all<{model:string; until_ms:number}>()).results : [];
  const readyAt = (model: string) => blocked.find(b => b.model === model)?.until_ms ?? 0;
  const previous = data.state?.resume?.model;
  // A minute cron can wake just after a 60-second cooldown expires.
  // Prefer a different ready model after failure, and stay on a working one.
  const interrupted = data.state?.resume?.cooldown || prior?.data.boundary === "model_reserved";
  const ready = available.filter(m => !readyAt(m));
  const selected = ready.find(m => interrupted ? m !== previous : m === previous) ?? ready[0];
  const restored: AgentExecutionState | undefined = durable ? {
    phase: "received", calls: 0, tokens: 0, functionCalls: 0, failures: 0, replanCalls: 0, results: [],
    evidence: [], receipts: [], revisions: [], limitations: [], ...data.state, events: [],
    resume: { model: available[0], end: lease, attempts: 0, ...data.state?.resume },
  } : undefined;
  const route = restored?.resume;
  if (restored && route) {
    if (prior?.data.boundary === "model_reserved") {
      // This model has no remote tools. A lost reply consumes its slot, never a scientific dispatch.
      route.unknownUsage = (route.unknownUsage ?? 0) + 1;
      route.consecutive = (route.consecutive ?? route.attempts) + 1;
      route.attempts++;
      restored.events.push({ type: "temporary_ai_interruption", outcome: "lost_model_reply", model: route.model, provider: vendor(route.model), attempt: restored.calls });
    }
    if (prior) restored.events.push({ type: "continuing_assessment" });
    if (selected && selected !== route.model) {
      restored.events.push({ type: vendor(route.model) === vendor(selected)
        ? "switching_model" : "switching_to_backup_provider" });
    }
    route.model = selected ?? route.model;
    restored.provider = vendor(route.model);
    delete route.next;
    delete route.cooldown;
    delete route.reason;
  }
  let cursor = 0;
  let receipts = data.state?.receipts.length ?? 0;
  let poisoned = false;
  let session: ScienceSession | undefined;
  let priorTokens = 0;
  const checkpoint: Checkpoint = async (state, boundary, current, receipt) => {
    if (poisoned) throw new Error("Checkpoint unavailable");
    // A thrown write may have committed. Never issue another write or dispatch on that path.
    poisoned = true;
    session = current ?? session;
    const { events, ...progress } = state;
    const terminal = boundary === "terminal";
    const status: Status = !terminal ? "running" : state.phase === "awaiting_human_review"
      ? "awaiting_human_review" : state.intervention ? "interrupted" : "failed";
    if (boundary === "model_reserved") {
      priorTokens = state.tokens;
      data.usageUncertain = true;
    } else if (state.tokens > priorTokens) data.usageUncertain = false;
    if (boundary === "waiting" && state.resume) {
      const r = state.resume;
      if (r.reason === "slice") {
        r.consecutive = 0;
        if (r.modelFailures) delete r.modelFailures[r.model];
      }
      const earliest = Math.min(...available.map(m => m === r.model && r.cooldown ? r.cooldown : readyAt(m)));
      r.next = Math.max(earliest, Date.now());
      if (r.next >= lease - 15000) {
        r.next = lease - 15000;
        events.push({ type: "all_providers_temporarily_unavailable" });
      }
      if (r.cooldown) data.usageUncertain = false;
      events.push({ type: r.reason === "slice" ? "progress_saved" : "waiting_for_provider" });
    }
    if (durable) data.boundary = boundary;
    data.state = progress;
    data.version = state.plan ? state.revisions.length : null;
    data.fingerprints = state.revisions.map(r => [r.observation.receipt, r.change.input, r.change.require].join(":"));
    data.completed = completed.concat(events.flatMap(e => e.type === "step_completed" ? [e.id] : []));
    data.pending = receipt && boundary !== "tool_finished"
      ? { tool: receipt.name, input: receipt.input, receipt: receipt.id } : undefined;
    if (session) {
      data.requests = session.requests;
      data.matches = [...session.matches];
      data.queries = oldQueries.concat(await Promise.all([...session.responses.keys()].map(hash)));
      if (state.resume) {
        state.resume.seen = [...session.seenCalls ?? []];
        state.resume.failed = [...session.failedQueries ?? []];
      }
      data.failedQueries = await Promise.all([...(session.failedQueries ?? [])].map(hash));
      data.callIds = await Promise.all([...(session.seenCalls ?? [])].map(hash));
    }
    // Never persist upstream bodies, request headers, prompts or raw exception messages.
    const delta: object[] = events.slice(cursor).map(event =>
      event.type === "temporary_ai_interruption" && !event.outcome && state.resume
        ? { ...event, attempt: state.calls, provider: state.provider, model: state.resume.model,
          outcome: state.resume.reason, cooldownUntil: state.resume.cooldown }
        : event);
    const termination = terminal ? delta.pop() : undefined;
    if (data.pending) delta.push({ type: boundary, ...data.pending });
    if (boundary === "model_reserved") {
      const provider = state.provider ?? "gemini";
      delta.push({ type: boundary, attempt: state.calls, provider, model: state.resume?.model ?? models[provider] });
    }
    for (const item of state.receipts.slice(receipts)) {
      const detail = { receipt: item.id, tool: item.name, outcome: item.outcome, evidence: item.evidenceIds };
      delta.push({ type: "tool_finished", ...detail });
      if (item.evidenceIds.length && !item.cachedFrom) delta.push({ type: "evidence_validated", ...detail });
    }
    if (termination) delta.push(termination);
    delta.push({ type: "checkpoint_saved", outcome: status });
    // Arm a delayed continuation only at a boundary with no outstanding scientific work.
    const safe = boundary === "research_reserved" || boundary === "model_reserved" || boundary === "plan_saved" || boundary === "revision_saved";
    const retryAt = state.resume?.next ?? (durable && safe ? until : null);
    const snapshot = JSON.stringify(data);
    const digest = await checksum(request, run, generation + 1, snapshot);
    const saved = await db.prepare(`UPDATE agent_execution SET generation=generation+1,
      snapshot=?,digest=?,delta=?,sequence=sequence+?,status=?,owner=?,retry_at=?,slice_until=?
      WHERE id=? AND request_id=? AND owner=? AND generation=? AND status='running'
      AND lease_until>${clock} AND coalesce(slice_until,lease_until)>${clock}
      AND (?='failed' OR ?>${clock}) RETURNING id`)
      .bind(snapshot, digest, JSON.stringify(delta), delta.length, status, terminal ? null : boundary === "waiting" ? crypto.randomUUID() : owner,
        retryAt, durable ? until : null,
        run, request, owner, generation, status, durable ? until : deadline).first();
    if (!saved) throw new Error("Execution fenced");
    generation++;
    cursor = events.length;
    receipts = state.receipts.length;
    poisoned = false;
    // The existing cooldown trigger runs only for waiting rows. Retain the
    // last provider failure for other assessments even when this one stops.
    if (terminal && state.resume?.cooldown) {
      await db.prepare(`INSERT INTO model_cooldown(model,until_ms) VALUES(?,?)
        ON CONFLICT(model) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)`)
        .bind(state.resume.model, state.resume.cooldown).run();
    }
  };
  if (restored && route && recoveryExhausted(restored)) {
    restored.intervention = true;
    restored.phase = "failed";
    restored.failure = "BUDGET";
    restored.events.push({ type: "recovery_budget_exhausted" }, { type: "execution_terminated" });
    await checkpoint(restored, "terminal");
    return run;
  }
  if (restored && route && !selected) {
    route.reason = "cooldown";
    await checkpoint(restored, "waiting");
    return run;
  }
  await runAgent(input, config, { enabled: true, native: { permissions, replanning: true },
    checkpoint, restored, snapshot: stored, deadline: durable ? until - 15000 : deadline, leaseUntil: until });
  return run;
}
