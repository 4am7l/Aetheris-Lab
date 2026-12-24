import {mixtureConclusion} from "../worker/mixtureConclusion";
import {expect,it} from "vitest";
import {blankSolution} from "./domain";
import {calculate} from "../worker/chemistry";
import {assessMixture} from "../worker/mixture";
import {supplement} from "../worker/research";
import type {Evidence,PreliminaryReport} from "./review";
import {allowed, groundedEdits} from "./mixture";

function fixture(){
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
  return {input,report,evidence};
}

it("limits fallback requests and never uses a title as interaction evidence",async()=>{
  const {input,report,evidence}=fixture();
  const read=async(url:string)=>{
    if(!url.startsWith("https://api.crossref.org/")) throw new Error("offline");
    return JSON.stringify({message:{items:[{title:["Methanol and Water study"],DOI:"10.1234/fixture"}]}});
  };
  await supplement(input,report,evidence,1,Date.now()+8000,read);
  expect(report.research?.attempts).toHaveLength(1);
  await supplement(input,report,evidence,4,Date.now()+8000,read);
  expect(report.research?.attempts.map(a=>a.status)).toEqual(["unavailable","retrieved"]);
  expect(report.research?.records[0].scope).toBe("lead");
  expect(report.mixture?.support).toBe("insufficient");
  input.a.cas="67-56-1";
  const card:Evidence={...evidence[0],kind:"incompatibility",title:"Methanol · ILO-WHO ICSC via PubChem · 0057 · Chemical Dangers",
    url:evidence[0].url+"#Chemical%20Dangers"};
  // Synthetic grammar fixture, not chemical evidence.
  const response=(text:string)=>async()=>"<title>ICSC 0057 - METHANOL</title> CAS #: 67-56-1 <b>Chemical dangers</b>"+text+"</td>";
  await supplement(input,report,[...evidence,card],3,Date.now()+8000,response("Does not react with Water."));
  expect(report.mixture?.support).toBe("insufficient");
  await supplement(input,report,[...evidence,card],3,Date.now()+8000,response("Reacts with Water. This releases heat."));
  expect(report.mixture?.verdict).toBe("potential");
  expect(report.mixture?.narrative.hazards.ar).toContain("حرارة");
  expect(report.mixture?.sources.at(-1)?.url).toContain("p_card_id=0057");
});

it("keeps opposing pair observations and permits only an insufficient publication",async()=>{
  const {input,report,evidence}=fixture();
  const articles=[
    {title:"Synthetic positive",abstractText:"Methanol reacted with water."},
    {title:"Synthetic negative",abstractText:"Water did not react with methanol."},
    {title:"Methanol and water method",abstractText:"Methanol reacted with a reagent. Water was used for extraction."},
  ];
  await supplement(input,report,evidence,2,Date.now()+8000,async url=>{
    expect(url).toContain("resultType=core");
    return JSON.stringify({resultList:{result:articles.map((article,index)=>({...article,source:"MED",id:String(index+1)}))}});
  });
  expect(report.research?.records.map(r=>[r.scope,r.observation])).toEqual([
    ["pair","reaction-observed"],["pair","reaction-not-observed"],["lead",undefined],
  ]);
  const proposal=report.mixture!;
  expect(proposal.evidenceConflict).toBe(true);
  expect(proposal.sources.map(s=>s.url)).toEqual(expect.arrayContaining([
    "https://europepmc.org/article/MED/1","https://europepmc.org/article/MED/2",
  ]));
  expect(allowed(proposal,false,"compatible",true)).toBe(false);
  expect(allowed(proposal,false,"incompatible",true)).toBe(false);
  expect(allowed(proposal,false,"insufficient",false)).toBe(true);
  expect(groundedEdits(proposal,"insufficient",{...proposal.narrative,outcome:{en:"Safe",ar:"آمن"}})).toBe(false);
});

it.each([
  ["Alpha","Beta","reacted to form a precipitate","precipitation"],
  ["Gamma","Delta","are immiscible","phase separation"],
  ["Epsilon","Zeta","did not react","no observed reaction"],
])("prioritizes a bound observation for %s and %s over conditional class warnings",async(a,b,verb,finding)=>{
  const {input,report,evidence}=fixture();
  const m=report.mixture!;
  m.identities[0].name=a;
  m.identities[1].name=b;
  input.a.classifications=["Oxidizing agent"];
  input.b.classifications=["Organic"];
  m.narrative.hazards.en="Mandatory hazard";
  await supplement(input,report,evidence,2,Date.now()+8000,async url=>{
    expect(decodeURIComponent(url)).toContain(a);
    return JSON.stringify({resultList:{result:[{source:"MED",id:"567",title:"Synthetic",
      abstractText:a+" and "+b+" "+verb+"."}]}});
  });
  const result=mixtureConclusion(input,report,"oxidation");
  expect(result?.en).toContain(finding);
  expect(result?.en).toContain("Mandatory hazard");
  expect(result!.en.indexOf(finding)).toBeLessThan(result!.en.indexOf("If the declared"));
  expect(result?.ar).toContain("567");
  expect(mixtureConclusion(input,report,undefined,{source:1,reasoning:"The abstract reports heat release. This may imply warming. Final temperature remains uncertain because composition may differ."})).toEqual(result);
});

it("prioritizes joint searches even with a safety card and a title-only Europe PMC hit",async()=>{
  const {input,report,evidence}=fixture();
  input.a.cas="67-56-1";
  evidence.push({...evidence[0],kind:"incompatibility",title:"Methanol · ILO-WHO ICSC via PubChem · 0057 · Chemical Dangers",
    url:evidence[0].url+"#Chemical%20Dangers"});
  const endpoints:URL[]=[];
  const read=async(url:string)=>{
    endpoints.push(new URL(url));
    return JSON.stringify({resultList:{result:[{source:"MED",id:"987",title:"Methanol and Water"}]}});
  };
  await supplement(input,report,evidence,4,Date.now()-1,read);
  expect(endpoints).toEqual([]);
  await supplement(input,report,evidence,3,Date.now()+6000,read);
  expect(endpoints[0].searchParams.get("query")).toContain('TITLE:"Methanol Water"~4');
  expect(endpoints[0].searchParams.get("query")).toContain("TITLE_ABS:reaction");
  expect(endpoints[1].searchParams.get("select")).toBe("DOI,title");
  expect(endpoints.map(u=>u.hostname)).toEqual(["www.ebi.ac.uk","api.crossref.org","chemicalsafety.ilo.org"]);
  expect(report.research?.records[0].scope).toBe("lead");
  expect(mixtureConclusion(input,report)?.en).toContain("Co-mentions");
});

it("permits a sourced explanation of uncertainty but no inference of reaction from metadata",async()=>{
  const {input,report,evidence}=fixture();
  await supplement(input,report,evidence,2,Date.now()+8000,async url=>url.includes("crossref")?
    JSON.stringify({message:{items:[{title:["Viscosity and density of Methanol and Water"],DOI:"10.1234/mock"}]}}):"{}");
  const reasoning="The record mentions viscosity and density. Phase behavior remains uncertain because temperature and composition may differ.";
  const valid=mixtureConclusion(input,report,undefined,{source:1,reasoning});
  expect(valid?.en).toContain(reasoning);
  expect(valid?.ar).toContain("اللزوجة");
  for(const invalid of [reasoning.replace("density","reaction"),reasoning+" Safe.",reasoning.replace("composition","instructions")]){
    expect(mixtureConclusion(input,report,undefined,{source:1,reasoning:invalid})).toEqual(mixtureConclusion(input,report));
  }
});
