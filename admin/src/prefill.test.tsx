// @vitest-environment jsdom
import {cleanup, render, screen} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {blankSolution} from "../../src/domain";
import type {AdminRequestDetail, PreliminaryReport} from "../../src/review";
import {assessMixture} from "../../worker/mixture";
import {ReviewForm} from "./ReviewForm";

afterEach(cleanup);
it("prefills an evidence-linked bilingual draft without confirming or submitting it",()=>{
  const input={a:blankSolution,b:blankSolution,conditions:"Observed conditions"};
  const id=crypto.randomUUID();
  const report:PreliminaryReport={identities:[],gaps:[],assessment:null,scientificReport:{version:1,origin:"evidence-review",
    findings:[{topic:"safety",code:"reviewRequired",basis:"interpretation",referenceIds:[id]}]}};
  report.mixture=assessMixture(input,report,[]);
  const createdAt=new Date().toISOString();
  const request:AdminRequestDetail={id:crypto.randomUUID(),status:"Pending Review",createdAt,updatedAt:createdAt,
    archivedAt:null,input,images:[],history:[],run:null,review:null,approvedResult:null,canRetry:false,report,
    evidence:[{id,solution:"A",source:"PubChem",kind:"hazard",title:"Fixture record",url:"https://pubchem.ncbi.nlm.nih.gov/compound/962",
      excerpt:"Synthetic hazard",retrievedAt:createdAt}]};
  const submit=vi.fn();
  render(<ReviewForm request={request} busy={false} onSubmit={submit}/>);
  for(const value of [input.conditions,"A · Synthetic hazard",report.mixture.narrative.outcome.ar,report.mixture.narrative.outcome.en])
    expect(screen.getAllByDisplayValue(value).length).toBeGreaterThan(0);
  const checked=screen.getAllByRole("checkbox",{checked:true}).filter(box=>box.closest("label")?.textContent!=="Undetermined");
  expect(checked.length).toBe(2);
  expect(checked.every(box=>box.closest("label")?.textContent?.includes("Fixture record"))).toBe(true);
  expect(submit).not.toHaveBeenCalled();
},30000);
