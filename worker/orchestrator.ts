import { assessMixture } from "./mixture";
import type { D1Database } from "@cloudflare/workers-types";
import { publicInputSchema } from "../src/domain";
import type { AgentStatus, Evidence, PreliminaryReport } from "../src/review";
import { autonomousGeminiKey, providerFor, type AIConfig } from "./ai";
import { processAutonomous } from "./agent/assessment";
import { calculate } from "./chemistry";
import { GeminiFailure, geminiTimeoutMs } from "./gemini";
import { assembleScientificReport, scientificContext } from "./scientificReport";
import { scientificSources } from "./sources";
import { assembleWasteDraft } from "./wasteAssessment";

type AgentEnv = AIConfig & { DB: D1Database; AGENT_ENABLED?: string; AUTONOMOUS_AGENT_ENABLED?: string };
type End = Exclude<AgentStatus, "running">;
// The lease covers bounded source requests, the provider deadline and D1 writes.
const leaseMs = 4 * 60_000;
const finalWriteMarginMs = 15_000;
const activeRun = "WHERE id = ? AND status = 'running' AND lease_until > ?";

async function saveEvidence(db: D1Database, runId: string, evidence: Evidence[], report: PreliminaryReport) {
  const timestamp = new Date().toISOString();
  const batch = evidence.map(({ id, source, kind, solution, title, url, excerpt, retrievedAt }) =>
    db.prepare(
      `INSERT INTO public_assessment_evidence (id, run_id, source, kind, solution, title, url, excerpt, retrieved_at)
       SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM public_agent_runs ${activeRun}`,
    ).bind(id, source, kind, solution, title, url, excerpt, retrievedAt, runId, timestamp),
  );
  batch.push(db.prepare(
    `INSERT INTO public_assessment_drafts (run_id, report_json, created_at)
     SELECT id, ?, ? FROM public_agent_runs ${activeRun} RETURNING run_id`,
  ).bind(JSON.stringify(report), timestamp, runId, timestamp));
  const writes = await db.batch(batch);
  return Boolean(writes.at(-1)?.results.length);
}

async function finish(db: D1Database, runId: string, status: End, failure: string | null, report: PreliminaryReport | null) {
  const timestamp = new Date().toISOString();
  const transition = db.prepare(
    `UPDATE public_agent_runs SET status = ?, finished_at = ?, failure_code = ? ${activeRun}`,
  ).bind(status, timestamp, failure, runId, timestamp);
  if (!report) {
    await transition.run();
    return;
  }
  await db.batch([
    db.prepare(
      `UPDATE public_assessment_drafts SET report_json = ?
       WHERE run_id IN (SELECT id FROM public_agent_runs ${activeRun})`,
    ).bind(JSON.stringify(report), runId, timestamp),
    transition,
  ]);
}

export async function processNextRequest(env: AgentEnv) {
  if (!env.DB || env.AGENT_ENABLED !== "true") return;
  const db = env.DB;
  const provider = providerFor(env);
  const autonomous = env.AUTONOMOUS_AGENT_ENABLED === "true";
  const reclaimAt = new Date().toISOString();
  // Reclaim abandoned runs as failures. All stale writes are fenced by run ID and lease.
  const reclaim = db.prepare(
    `UPDATE public_agent_runs SET status = 'failed', finished_at = ?, failure_code = 'LEASE_EXPIRED'
     WHERE status = 'running' AND lease_until <= ?`,
  ).bind(reclaimAt, reclaimAt);

  // A configuration error must not consume the one autonomous attempt or run a different provider.
  if (autonomous && !autonomousGeminiKey(env)) {
    await reclaim.run();
    return;
  }
  const durable = autonomous && env.AUTO_RECOVERY === "true";
  if (durable) {
    const now = Date.now();
    const due = await db.prepare(`SELECT e.id,e.request_id,e.started FROM agent_execution e
      JOIN public_agent_runs a ON a.id=e.id JOIN public_request_workflow w ON w.run_id=e.id
      WHERE e.status='running' AND a.status='running' AND w.status='Analyzing' AND w.archived_at IS NULL
      AND e.retry_at<=? AND e.lease_until>? ORDER BY e.retry_at LIMIT 1`)
      .bind(now, now + 15000).first<{ id: string; request_id: string; started: number }>();
    if (due) {
      await reclaim.run();
      await processAutonomous(db, env, due.request_id, due.id, due.started, true);
      return;
    }
  }
  const startedAt = new Date();
  const leaseUntil = startedAt.getTime() + (durable ? 1800000 : leaseMs);
  const runId = crypto.randomUUID();
  const claim = db.prepare(
    `INSERT INTO public_agent_runs (id, request_id, status, started_at, lease_until, provider, model)
     SELECT ?, request_id, 'running', ?, ?, ?, ? FROM public_request_workflow
     WHERE status = 'Submitted' AND archived_at IS NULL
     ORDER BY updated_at, request_id LIMIT 1
     RETURNING request_id AS requestId`,
  ).bind(runId, startedAt.toISOString(), new Date(leaseUntil).toISOString(),
    autonomous ? "autonomous-gemini" : provider?.name ?? null, provider?.model ?? null);
  const [, claimed] = await db.batch<{ requestId: string }>([reclaim, claim]);
  const run = claimed.results[0];
  if (!run) return;
  if (autonomous) {
    await processAutonomous(db, env, run.requestId, runId, startedAt.getTime());
    return;
  }

  let status: End = provider ? "completed" : "unconfigured";
  let failure: string | null = null;
  let assessedReport: PreliminaryReport | null = null;
  try {
    const request = await db.prepare("SELECT input_json FROM public_requests WHERE id = ?")
      .bind(run.requestId).first<{ input_json: string }>();
    const input = publicInputSchema.parse(JSON.parse(request?.input_json ?? "null"));
    const calculation = calculate(input);
    const collect = scientificSources(runId);
    const results = await Promise.all([collect(input.a, "A"), collect(input.b, "B")]);
    const evidence = results.flatMap((result) => result.evidence);
    const report: PreliminaryReport = {
      identities: results.map((result) => result.identity),
      gaps: results.flatMap((result) => result.gaps),
      assessment: null,
      calculation,
    };
    if (!input.conditions.trim() && !input.calculation) report.gaps.push({ code: "conditions" });
    report.mixture = assessMixture(input, report, evidence);
    const context = scientificContext(input, report, evidence);
    report.wasteAssessment = assembleWasteDraft(context.data.waste);
    if (provider?.name !== "openai") {
      report.scientificReport = assembleScientificReport(
        context, context.candidates.map(({ code }) => code), "evidence-review",
      );
    }
    // Save the evidence-only draft before dispatch so it survives a canceled invocation.
    if (!await saveEvidence(db, runId, evidence, report)) return;

    if (provider?.name === "gemini" && (context.data.evidence.length || calculation.status === "calculated")) {
      if (leaseUntil - Date.now() < geminiTimeoutMs + finalWriteMarginMs) {
        status = "failed";
        failure = "LEASE_INSUFFICIENT";
        console.warn({ event: "assessment_lease_insufficient", runId });
      } else {
        try {
          assessedReport = { ...report, ...await provider.assess(context, runId) };
        } catch (cause) {
          status = "failed";
          failure = cause instanceof GeminiFailure ? cause.code : "AI_UNAVAILABLE";
        }
      }
    } else if (provider?.name === "openai") {
      if (!evidence.length && report.gaps.some(({ code }) =>
        code === "pubchemUnavailable" || code === "nioshUnavailable")) {
        status = "failed";
        failure = "EVIDENCE_UNAVAILABLE";
      } else {
        try {
          const assessment = await provider.assess(report, evidence);
          assessedReport = { ...report, assessment };
        } catch {
          status = "failed";
          failure = "AI_UNAVAILABLE_OR_INVALID";
        }
      }
    }
  } catch {
    status = "failed";
    failure = "REQUEST_UNAVAILABLE";
  }
  await finish(db, runId, status, failure, assessedReport);
}
