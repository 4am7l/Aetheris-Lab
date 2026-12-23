import type { D1Database } from "@cloudflare/workers-types";
import { loadExecution } from "./persistence";

export async function activity(db: D1Database, request: string) {
  const run = await db.prepare(`SELECT a.id,a.status,a.failure_code,a.started_at,a.finished_at,w.status AS workflow
    FROM public_request_workflow w JOIN public_agent_runs a ON a.id=w.run_id AND a.request_id=w.request_id
    WHERE w.request_id=? AND a.provider='autonomous-gemini'`).bind(request)
    .first<{ id: string; status: string; failure_code: string | null; started_at: string; finished_at: string | null; workflow: string }>();
  if (!run) return null;
  const loaded = await loadExecution(db, request, run.id);
  const data = loaded?.data;
  const state = data?.state;
  const events = await db.prepare(`SELECT sequence,kind,occurred_at AS time,plan_version AS version,
    json_extract(detail,'$.tool') AS tool,json_extract(detail,'$.outcome') AS outcome,
    json_extract(detail,'$.provider') AS provider,json_extract(detail,'$.model') AS model
    FROM agent_activity WHERE request_id=? AND run_id=? ORDER BY sequence DESC LIMIT 200`)
    .bind(request, run.id).all<{ sequence: number; kind: string; time: string; version: number | null;
      tool: string | null; outcome: string | null; provider?: string; model?: string }>();
  return {
    status: run.status === "failed" ? (run.failure_code === "LEASE_EXPIRED" || loaded?.status === "interrupted"
      || state?.failure === "AI_TIMEOUT" ? "interrupted" : "failed")
      : loaded?.status ?? run.status,
    started: run.started_at, finished: run.finished_at, review: run.workflow,
    initial: state?.initial, plan: state?.plan, research: state?.research, revisions: state?.revisions ?? [],
    completed: data?.completed ?? [], pending: data?.pending?.tool,
    receipts: state?.receipts.map(r => ({ name: r.name, input: r.input, outcome: r.outcome, kind: r.kind,
      source: r.source, finished: r.finished, evidence: r.evidenceIds, exchanges: r.exchanges.map(e => ({
        origin: e.origin, cached: e.cached || Boolean(e.upstreamCache), status: e.status,
      })) })) ?? [],
    evidence: state?.evidence.map(({ id, source, title, url }) => ({ id, source, title, url })) ?? [],
    persistencePending: loaded?.status === "awaiting_human_review" && run.status !== "completed" && run.failure_code !== "VALIDATION_FAILED",
    responseIssue: state?.responseIssue, responseStage: state?.responseStage,
    correctionUsed: state?.correctionUsed,
    limitations: state?.limitations ?? [], failure: state?.failure ?? run.failure_code,
    usage: { calls: state?.calls, tokens: state?.tokens, uncertain: data?.usageUncertain || Boolean(state?.resume?.unknownUsage), requests: data?.requests,
      functions: state?.functionCalls, failures: state?.failures, attempts: state?.replanCalls },
    events: events.results,
  };
}
