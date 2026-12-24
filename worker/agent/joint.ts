import type { PreliminaryReport } from "../../src/review";
import { calculate } from "../chemistry";
import { assessMixture } from "../mixture";
import { researchJobs, supplement } from "../research";
import type { AgentExecutionState, Checkpoint } from "./controller";
import type { ScienceSession } from "./tools";

// Reserve before dispatch. A lost slice can skip optional work but cannot
// replay reads. Keep one slot for finish and every remaining safety lookup.
export async function prepareJoint(session: ScienceSession, state: AgentExecutionState,
  deadline: number, checkpoint: Checkpoint) {
  const {input, matches, evidence, receipts, budget} = session;
  if (state.joint || matches.size !== 2 || deadline-Date.now()<37_000) return;
  const report: PreliminaryReport = {identities:[], gaps:[], assessment:null, calculation:calculate(input)};
  let spare = budget.external - session.requests - 1;
  let fallback=false;
  for (const [side,{record,cas}] of matches) {
    const solution = side==="a"?"A":"B";
    const identity = receipts.find(r=>r.input===side && r.name==="pubchemIdentity" && r.outcome==="success");
    if (!identity || !evidence.some(e=>identity.evidenceIds.includes(e.id) && e.solution===solution &&
        e.kind==="identity" && e.title===record.Title && identity.references.includes(e.url))) return;
    report.identities.push({solution,state:"matched",records:[{
      name:record.Title, cid:record.CID, formula:record.MolecularFormula
    }]});
    const prior = (name:string)=>receipts.some(r=>r.input===side && r.name===name);
    if (!prior("pubchemSafety")) spare--;
    if (!prior("niosh")) spare-=cas==="Unknown"?3:2;
    if (!prior("nioshViaPubchem")) fallback=true;
  }
  // A second failed tool ends execution, so at most one recovery lookup can follow.
  if (fallback) spare-=Math.max(0,budget.failures-1-session.receipts.filter(r=>r.name==="nioshViaPubchem").length);
  report.mixture = assessMixture(input,report,evidence);
  if (report.mixture.support==="model" || report.mixture.conflict) return;
  const reserved = Math.min(spare,researchJobs(input,report,evidence).filter(j=>j.joint).length);
  if (reserved<=0) return;
  session.requests+=reserved;
  state.joint={reserved,elapsed:6000};
  await checkpoint(state,"research_reserved",session);
  const start=Date.now();
  try {
    await supplement(input,report,evidence,reserved,deadline-31_000,undefined,"joint");
    state.joint.research=report.research;
  } catch { /* No supplementary record is required to finish. */ }
  state.joint.elapsed=Math.min(6000,Math.max(0,Date.now()-start));
}
