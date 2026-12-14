import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { publicInputSchema } from "../../src/domain";
import type { AIConfig } from "../ai";
import { runAgent, type AgentExecutionState, type Checkpoint } from "./controller";
import { models } from "./transport";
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
    count.max(nativeLimits.calls).parse(state.calls);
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
  return { status: row.status, data };
}

// No takeover or replay, even for a well-formed snapshot. Preserve the last bytes for review.
export async function interruptExpired(db: D1Database, request: string, run: string) {
  return db.prepare(`UPDATE agent_execution SET owner=NULL,status='interrupted',sequence=sequence+1,
    delta='[{"type":"execution_interrupted","outcome":"lease_expired"}]'
    WHERE request_id=? AND id=? AND status='running' AND lease_until<=${clock}
    RETURNING id`).bind(request, run).first<{ id: string }>();
}

export async function runPersistentAgent(db: D1Database, request: string, config: AIConfig, enabled = false,
  claimInfo?: { id: string; started: number }) {
  if (enabled !== true) return null;
  const row = await db.prepare("SELECT input_json FROM public_requests WHERE id=?")
    .bind(request).first<{ input_json: string }>();
  if (!row) return null;
  const input = publicInputSchema.parse(JSON.parse(row.input_json));
  const run = claimInfo?.id ?? crypto.randomUUID();
  const owner = crypto.randomUUID();
  const started = claimInfo?.started ?? Date.now();
  const deadline = started + nativeLimits.durationMs;
  const lease = started + 240_000;
  const data: Snapshot = {
    goal: goalFor(input), deadline, permissions, version: null, requests: 0, usageUncertain: false,
    completed: [], fingerprints: [], matches: [], queries: [], failedQueries: [], callIds: [],
  };
  const initial = JSON.stringify(data);
  const claim = await db.prepare(`INSERT INTO agent_execution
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

  let generation = 0;
  let cursor = 0;
  let receipts = 0;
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
    data.state = progress;
    data.version = state.plan ? state.revisions.length : null;
    data.fingerprints = state.revisions.map(r => [r.observation.receipt, r.change.input, r.change.require].join(":"));
    data.completed = events.flatMap(e => e.type === "step_completed" ? [e.id] : []);
    data.pending = receipt && boundary !== "tool_finished"
      ? { tool: receipt.name, input: receipt.input, receipt: receipt.id } : undefined;
    if (session) {
      data.requests = session.requests;
      data.matches = [...session.matches];
      data.queries = await Promise.all([...session.responses.keys()].map(hash));
      data.failedQueries = await Promise.all([...(session.failedQueries ?? [])].map(hash));
      data.callIds = await Promise.all([...(session.seenCalls ?? [])].map(hash));
    }
    const delta: object[] = events.slice(cursor);
    const termination = terminal ? delta.pop() : undefined;
    if (data.pending) delta.push({ type: boundary, ...data.pending });
    if (boundary === "model_reserved") {
      const provider = state.provider ?? "gemini";
      delta.push({ type: boundary, attempt: state.calls, provider, model: models[provider] });
    }
    for (const item of state.receipts.slice(receipts)) {
      const detail = { receipt: item.id, tool: item.name, outcome: item.outcome, evidence: item.evidenceIds };
      delta.push({ type: "tool_finished", ...detail });
      if (item.evidenceIds.length && !item.cachedFrom) delta.push({ type: "evidence_validated", ...detail });
    }
    if (termination) delta.push(termination);
    delta.push({ type: "checkpoint_saved", outcome: status });
    const snapshot = JSON.stringify(data);
    const digest = await checksum(request, run, generation + 1, snapshot);
    const saved = await db.prepare(`UPDATE agent_execution SET generation=generation+1,
      snapshot=?,digest=?,delta=?,sequence=sequence+?,status=?,owner=?
      WHERE id=? AND request_id=? AND owner=? AND generation=? AND status='running'
      AND lease_until>${clock} AND (?='failed' OR deadline>${clock}) RETURNING id`)
      .bind(snapshot, digest, JSON.stringify(delta), delta.length, status, terminal ? null : owner,
        run, request, owner, generation, status).first();
    if (!saved) throw new Error("Execution fenced");
    generation++;
    cursor = events.length;
    receipts = state.receipts.length;
    poisoned = false;
  };
  await runAgent(input, config, { enabled: true, native: { permissions, replanning: true },
    checkpoint, deadline, leaseUntil: lease });
  return run;
}
