import {expect,it} from "vitest";
import {blankSolution} from "./domain";
import {calculate} from "../worker/chemistry";
import {assessMixture} from "../worker/mixture";
import {supplement} from "../worker/research";
import type {Evidence,PreliminaryReport} from "./review";

it("limits fallback requests and never uses a title as interaction evidence",async()=>{
  const input={a:{...blankSolution,name:"Methanol"},b:{...blankSolution,name:"Water"},conditions:""};
  const report:PreliminaryReport={identities:[],gaps:[],assessment:null,calculation:calculate(input)};
  const evidence:Evidence[]=[];
  for(const solution of ["A","B"] as const){
    const cid=solution==="A"?887:962;
    const name=solution==="A"?"Methanol":"Water";
    report.identities.push({solution,state:"matched",records:[{name,cid,formula:"fixture"}]});
    evidence.push({id:crypto.randomUUID(),solution,kind:"identity",source:"PubChem",url:"https://pubchem.ncbi.nlm.nih.gov/compound/"+cid,
      title:name,excerpt:name,retrievedAt:new Date().toISOString()});
  }
  report.mixture=assessMixture(input,report,evidence);
  const read=async(url:string)=>{
    if(!url.startsWith("https://api.crossref.org/")) throw new Error("offline");
    return JSON.stringify({message:{items:[{title:["Methanol and Water study"],DOI:"10.1234/fixture"}]}});
  };
  await supplement(input,report,evidence,1,Date.now()+8000,read);
  expect(report.research?.attempts).toHaveLength(1);
  await supplement(input,report,evidence,4,Date.now()+8000,read);
  expect(report.research?.attempts.map(a=>a.status)).toEqual(["unavailable","retrieved"]);
  expect(report.research?.records[0].scope).toBe("lead");
  expect(report.mixture.support).toBe("insufficient");
  input.a.cas="67-56-1";
  const card:Evidence={...evidence[0],kind:"incompatibility",title:"Methanol · ILO-WHO ICSC via PubChem · 0057 · Chemical Dangers",
    url:evidence[0].url+"#Chemical%20Dangers"};
  // Synthetic grammar fixture, not chemical evidence.
  const response=(text:string)=>async()=>"<title>ICSC 0057 - METHANOL</title> CAS #: 67-56-1 <b>Chemical dangers</b>"+text+"</td>";
  await supplement(input,report,[...evidence,card],1,Date.now()+8000,response("Does not react with Water."));
  expect(report.mixture.support).toBe("insufficient");
  await supplement(input,report,[...evidence,card],1,Date.now()+8000,response("Reacts with Water. This releases heat."));
  expect(report.mixture.verdict).toBe("potential");
  expect(report.mixture.narrative.hazards.ar).toContain("حرارة");
  expect(report.mixture.sources.at(-1)?.url).toContain("p_card_id=0057");
});
