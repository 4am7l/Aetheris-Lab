import { mixtureConclusion } from "../mixtureConclusion";
import { supplement } from "../research";
import { nativeLimits } from "./tools";
import { assessMixture } from "../mixture";
import type { D1Database } from "@cloudflare/workers-types";
import { publicInputSchema, unknown, type RequestInput } from "../../src/domain";
import type { Evidence, PreliminaryReport } from "../../src/review";
import type { AIConfig } from "../ai";
import { isSaltBalance } from "../../src/calculation";
import { water, sodiumChloride } from "../chemistry/normalize";
import { calculate } from "../chemistry";
import { assembleScientificReport, scientificContext } from "../scientificReport";
import { assembleWasteDraft } from "../wasteAssessment";
import { loadExecution, runPersistentAgent, type Snapshot } from "./persistence";

// Only server-validated outputs from the current run may enter the private report.
export function validateAssessment(input: RequestInput, data: Snapshot) {
  const state = data.state;
  if (!state || state.phase !== "awaiting_human_review" || data.pending || data.usageUncertain ||
    !state.plan || !state.plan.steps.every(step => data.completed.includes(step.id)) ||
    state.receipts.at(-1)?.name !== "finish" || state.receipts.at(-1)?.outcome !== "success") {
    throw new Error("Incomplete execution");
  }
  const calculation = calculate(input);
  const result = state.results.find(r => r.step.capability === "calculate");
  if (input.calculation && (JSON.stringify(result?.value) !== JSON.stringify(calculation) ||
    !state.receipts.some(r => r.name === "calculate" && r.outcome === "success"))) {
    throw new Error("Calculation mismatch");
  }
  const report: PreliminaryReport = { identities: [], gaps: [], assessment: null, calculation };
  const evidence: Evidence[] = [];
  for (const side of ["a", "b"] as const) {
    const solution = side === "a" ? "A" : "B";
    const receipts = state.receipts.filter(r => r.input === side);
    const identity = receipts.find(r => r.name === "pubchemIdentity");
    const record = data.matches.find(([s]) => s === side)?.[1].record;
    const cidUrl = "https://pubchem.ncbi.nlm.nih.gov/compound/" + record?.CID;
    const items = state.evidence.filter(e => e.solution === solution);
    if (record) {
      if (calculation.status === "calculated") {
        const expected = isSaltBalance(calculation) ? sodiumChloride.cid
          : side === "a" ? calculation.inputs.soluteCid : water.cid;
        if (record.CID !== expected) throw new Error("Calculation identity conflict");
      }
      if (identity?.outcome !== "success" || !items.some(e => identity.evidenceIds.includes(e.id)
        && e.kind === "identity" && e.url === cidUrl && e.title === record.Title)) throw new Error("Invalid identity");
      report.identities.push({ solution, state: "matched", records: [{ cid: record.CID, name: record.Title,
        formula: record.MolecularFormula, molecularWeight: record.MolecularWeight, smiles: record.ConnectivitySMILES }] });
    } else {
      report.identities.push({ solution, state: identity?.outcome === "ambiguous" ? "ambiguous" : "missing", records: [] });
      report.gaps.push({ solution, code: "identity" });
    }
    for (const item of items) {
      const receipt = receipts.find(r => r.outcome === "success" && r.evidenceIds.includes(item.id));
      if (!record || !receipt?.references.includes(item.url) || (item.source === "PubChem"
        ? !["pubchemIdentity", "pubchemSafety"].includes(receipt.name) || item.url.split("#")[0] !== cidUrl
        : !["niosh", "nioshViaPubchem"].includes(receipt.name) || !item.url.startsWith("https://www.cdc.gov/"))) {
        throw new Error("Unbound citation");
      }
      evidence.push(item);
    }
    for (const code of ["concentration", "solvent", "state", "temperature", "quantity"] as const) {
      if (input[side][code] === unknown) report.gaps.push({ code, solution });
    }
    if (!items.some(e => e.kind === "hazard")) report.gaps.push({ solution, code: "hazards" });
    if (!items.some(e => e.kind === "incompatibility")) report.gaps.push({ solution, code: "incompatibilities" });
    for (const r of receipts.filter(r => r.outcome === "failed")) {
      report.gaps.push({ solution, code: r.name === "niosh" ? "nioshUnavailable" : "pubchemUnavailable" });
    }
  }
  if (!input.conditions.trim() && !input.calculation) report.gaps.push({ code: "conditions" });
  report.autonomous = { limitations: state.limitations,
    limited: Boolean(report.gaps.length || state.limitations.length || (input.calculation && calculation.status !== "calculated")) };
  report.mixture = assessMixture(input, report, evidence);
  const context = scientificContext(input, report, evidence);
  if (state.receipts.at(-1)?.finding === "chlorineRelease" &&
      context.candidates.some(c=>c.code === "chlorineRelease")) {
    const explanation = report.mixture.narrative.explanation;
    explanation.en = "The AI flagged possible chlorine release based on the verified pair. " + explanation.en;
    explanation.ar = "حدّد الذكاء الاصطناعي احتمال انطلاق الكلور بعد التحقق من هوية المادتين. " + explanation.ar;
  }
  report.wasteAssessment = assembleWasteDraft(context.data.waste);
  report.scientificReport = assembleScientificReport(context, context.candidates.map(c => c.code), "evidence-review");
  return { report, evidence };
}

export async function processAutonomous(db: D1Database, env: AIConfig, request: string, run: string, started: number, resume = false) {
  const id = await runPersistentAgent(db, request, env, true, { id: run, started, resume });
  if (!id && resume) return;
  const loaded = id ? await loadExecution(db, request, id) : null;
  if (loaded?.data.state?.resume?.next) return;
  const now = new Date().toISOString();
  if (!loaded || loaded.status !== "awaiting_human_review") {
    await db.prepare(`UPDATE public_agent_runs SET status='failed',finished_at=?,failure_code=?
      WHERE id=? AND request_id=? AND status='running' AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(now, loaded?.data.state?.failure ?? "INCOMPLETE", run, request).run();
    return;
  }
  const original = await db.prepare("SELECT input_json FROM public_requests WHERE id=?")
    .bind(request).first<{ input_json: string }>();
  if (!original) return;
  let input: RequestInput;
  let validated: ReturnType<typeof validateAssessment>;
  try {
    input = publicInputSchema.parse(JSON.parse(original.input_json));
    validated = validateAssessment(input, loaded.data);
  } catch {
    await db.prepare(`UPDATE public_agent_runs SET status='failed',finished_at=?,failure_code='VALIDATION_FAILED'
      WHERE id=? AND request_id=? AND status='running' AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(now, run, request).run();
    return;
  }
  const { report, evidence } = validated;
  const state = loaded.data.state!;
  const joint = state.joint;
  // Never renew time at completion. The controller fenced this slice against
  // both the execution lease and its own duration cap.
  const stop = Math.min(state.activeDeadline ?? loaded.data.deadline,
    Date.now() + 6000 - (joint?.elapsed ?? 0));
  try {
    report.research = joint?.research;
    await supplement(input, report, evidence, Math.min(4-(joint?.reserved ?? 0),
      nativeLimits.external-loaded.data.requests), stop, undefined, joint ? "substance" : "all");
    const finish = state.receipts.at(-1);
    report.mixtureConclusion = mixtureConclusion(input, report, finish?.process, finish?.interpretation);
  } catch {
    // Optional research or interpretation must never prevent draft completion.
  }
  // A rejected claim writes no draft. All dependent writes share the same D1 transaction.
  await db.batch([
    db.prepare(`INSERT INTO public_assessment_drafts(run_id,report_json,created_at)
      SELECT a.id,?,? FROM public_agent_runs a JOIN public_request_workflow w ON w.run_id=a.id
      JOIN agent_execution e ON e.id=a.id AND e.request_id=w.request_id
      WHERE a.id=? AND a.request_id=? AND a.status='running' AND w.status='Analyzing'
        AND e.status='awaiting_human_review' AND a.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(JSON.stringify(report), now, run, request),
    db.prepare(`INSERT INTO public_assessment_evidence(id,run_id,source,kind,solution,title,url,excerpt,retrieved_at)
      SELECT value->>'id',d.run_id,value->>'source',value->>'kind',value->>'solution',
        value->>'title',value->>'url',value->>'excerpt',value->>'retrievedAt'
      FROM public_assessment_drafts d,json_each(?) WHERE d.run_id=? AND EXISTS (SELECT 1 FROM public_agent_runs WHERE id=d.run_id AND status='running')`)
      .bind(JSON.stringify(evidence), run),
    db.prepare(`UPDATE public_agent_runs SET status='completed',finished_at=?
      WHERE id=? AND status='running' AND EXISTS (SELECT 1 FROM public_assessment_drafts WHERE run_id=?)`)
      .bind(now, run, run),
  ]);
}
