import { scientificContext } from "../worker/scientificReport";
import { it, expect } from "vitest";
import { blankSolution, publicInputSchema, type RequestInput } from "./domain";
import { assessMixture } from "../worker/mixture";
import { calculate } from "../worker/chemistry";
import { allowed, publicationDecision, groundedEdits, independentSource, mixtureReview } from "./mixture";
import type { Evidence, PreliminaryReport } from "./review";
import benchmark from "../tests/fixtures/methanol-dilution.json";

const sample = {...blankSolution, solvent:"Water", state:"Liquid", concentration:"1", unit:"g/L", temperature:"20", quantity:"1", quantityUnit:"L"} as const;
const input:RequestInput={a:{...sample,name:"Hydrogen chloride",formula:"HCl",cas:"7647-01-0"},
  b:{...sample,name:"Sodium hydroxide",formula:"NaOH",cas:"1310-73-2"},conditions:"Synthetic test record"};
function fixture(submission:RequestInput, cids=[313,14798]) {
  const report:PreliminaryReport={identities:[],gaps:[],assessment:null,calculation:calculate(submission)};
  const evidence:Evidence[]=[];
  cids.forEach((cid,index)=>{
    const solution=index?"B":"A";
    const {name,formula}=index?submission.b:submission.a;
    report.identities.push({solution,state:"matched",records:[{name,formula,cid}]});
    evidence.push({solution,id:crypto.randomUUID(),title:name,kind:"identity",source:"PubChem",
      url:"https://pubchem.ncbi.nlm.nih.gov/compound/"+cid,excerpt:formula,retrievedAt:new Date().toISOString()});
  });
  return {report,evidence};
}
it("distinguishes a scoped calculation from compatibility",()=>{
  const data=publicInputSchema.parse(benchmark);
  const {report,evidence}=fixture(data,[887,962]);
  const result=assessMixture(data,report,evidence);
  expect(result.support).toBe("model");
  expect(groundedEdits(result,result.verdict,result.narrative)).toBe(true);
  expect(groundedEdits(result,result.verdict,{...result.narrative,outcome:{...result.narrative.outcome,en:"Final pH 7"}})).toBe(false);
  expect(result.narrative.outcome.en).toContain("0.102");
  expect(result.verdict).not.toBe("compatible");
  expect(allowed(result,false,"compatible",false)).toBe(false);
});
it("binds the NIOSH class rule to both identities in either order",()=>{
  for(const reverse of [true,false]){
    const submitted=reverse?{...input,a:input.b,b:input.a}:input;
    const {report,evidence}=fixture(submitted,reverse?[14798,313]:undefined);
    const result=assessMixture(submitted,report,evidence);
    expect(result.verdict).toBe("incompatible");
    expect(result.narrative.outcome.en).toContain("neutralization");
    expect(result.narrative.hazards.ar).toContain("الحرارة");
    expect(result.sources.some(s=>s.url.endsWith("/chemical/1499"))).toBe(true);
    expect(result.sources.filter(s=>s.url.includes("cdc.gov"))).toHaveLength(2);
    expect(allowed(result,false,"compatible",true)).toBe(false);
    expect(result.narrative.explanation.ar).toContain("NIOSH");
  }
});
it("retains the qualitative concern when conditions are incomplete and respects the limited-run gate",()=>{
  const data={...input,conditions:"",a:{...input.a,quantity:"Unknown"}};
  const {report,evidence}=fixture(data);
  const result=assessMixture(data,report,evidence);
  expect(result.verdict).toBe("potential");
  expect(result.narrative.missing.en).toContain("A · quantity");
  const limited=assessMixture(data,{...report,autonomous:{limited:true,limitations:[]}},evidence);
  expect(limited.verdict).toBe("potential");
  expect(limited.support).toBe("interaction");
  expect(allowed(limited,true,"potential",false)).toBe(true);
  expect(allowed(limited,true,"incompatible",true)).toBe(false);
});
it("does not resolve unknowns, contradictory identifiers or unsupported calculations by guessing",()=>{
  const {report,evidence}=fixture(input);
  expect(assessMixture(input,report,evidence.slice(1)).verdict).toBe("insufficient");
  expect(assessMixture({...input,a:{...input.a,cas:"7732-18-5"}},report,evidence).unresolved).toBe(true);
  const data={...input,b:{...sample,name:"Water",formula:"H2O"}};
  const other=fixture(data,[313,962]);
  other.evidence.push({...other.evidence[0],kind:"hazard",excerpt:"Water"});
  const result=assessMixture(data,other.report,other.evidence);
  expect(result.verdict).toBe("indeterminate");
  expect(result.support).toBe("insufficient");
  expect(result.narrative.outcome.en).not.toContain("mol/L");
  expect(mixtureReview.safeParse({verdict:result.verdict,narrative:result.narrative,confirmed:false}).success).toBe(true);
  expect(independentSource("https://example.org/a#b",["https://example.org/a"])).toBe(false);
});

it("uses an exact pair statement without promoting a loose name match",()=>{
  const submitted={...input,b:{...sample,name:"Water",formula:"H2O"}};
  const {report,evidence}=fixture(submitted,[313,962]);
  const item:Evidence={...evidence[0],kind:"incompatibility",url:evidence[0].url+"#Hazardous",
    title:"Synthetic · Hazardous Reactivities and Incompatibilities",excerpt:"Not incompatible with Water."};
  expect(assessMixture(submitted,report,[...evidence,item]).support).toBe("insufficient");
  expect(assessMixture(submitted,report,[...evidence,{...item,excerpt:"Incompatible with Water."}]).verdict).toBe("potential");
});

it("checks a verified synonym and CAS against incompatibility records without quantitative inputs", () => {
  const submission = {...input, b: {...input.b, name:"Water", formula:"H2O", quantity:"Unknown"}};
  const {report,evidence}=fixture(submission,[313,962]);
  const reference="https://www.cdc.gov/niosh/npg/npgd0332.html";
  const identity:Evidence={...evidence[1],source:"NIOSH",url:reference,title:"Fixture · Synonyms",excerpt:"Dihydrogen monoxide"};
  const cas:Evidence={...identity,title:"Fixture",excerpt:"CAS 7732-18-5"};
  for (const excerpt of ["Dihydrogen monoxide","7732-18-5","CID 962"]) {
    const interaction:Evidence={...evidence[0],source:"NIOSH",kind:"incompatibility",url:reference,title:"Fixture · Incompatibilities & Reactivities",excerpt};
    expect(assessMixture(submission,report,[...evidence,identity,cas,interaction]).verdict).toBe("potential");
  }
});

it("binds a class warning to the opposite CID and never infers a specific reaction",()=>{
  const data={...input,a:{...sample,name:"Fixture A"},b:{...sample,name:"Fixture B",quantity:"Unknown"}};
  const {report,evidence}=fixture(data,[123,456]);
  const list:Evidence={...evidence[0],source:"NIOSH",kind:"incompatibility",title:"A · Incompatibilities & Reactivities",
    url:"https://www.cdc.gov/niosh/npg/npgd0001.html",excerpt:"Oxidizers, metals"};
  const hazard:Evidence={...evidence[1],kind:"hazard",title:"B · GHS Classification",
    url:evidence[1].url+"#GHS%20Classification",excerpt:"H272: fixture"};
  const check=(e:Evidence)=>assessMixture(data,report,[...evidence,list,e]);
  expect(check(hazard).verdict).toBe("potential");
  expect(check(hazard).sources).toContainEqual({title:hazard.title,url:hazard.url});
  expect(check({...hazard,url:evidence[0].url+"#GHS%20Classification"}).support).toBe("insufficient");
  expect(check({...hazard,excerpt:"H225: fixture"}).support).toBe("insufficient");
});

it("allows empty, null and single-language joint assessments without publishing unsupported claims", () => {
  const {report,evidence}=fixture(input);
  const proposal=assessMixture(input,report,evidence);
  const conflict={...proposal,evidenceConflict:true};
  for (const narrative of [null,undefined,{}, { outcome: null, uncertainty:{ar:""} }]) {
    const blank=mixtureReview.parse({confirmed:true,narrative});
    expect(groundedEdits(conflict,"insufficient",blank.narrative)).toBe(true);
    expect(publicationDecision(conflict,false,"insufficient",blank.narrative,false).omitted).toBe(false);
  }
  const edits=mixtureReview.parse({confirmed:true,narrative:{outcome:{en:"Safe", ar:null}}}).narrative;
  const safe=publicationDecision(conflict,false,"compatible",edits,true);
  expect(safe).toMatchObject({verdict:"insufficient",supported:false,omitted:true,narrative:{outcome:{en:"",ar:""}}});
  expect(publicationDecision(conflict,false,"insufficient",edits,true).narrative.outcome.en).toBe("");
  const single=mixtureReview.parse({confirmed:true,narrative:{outcome:{en:"Incompatible."}}}).narrative;
  expect(publicationDecision(proposal,false,"incompatible",single,false).narrative.outcome).toEqual({en:"Incompatible.",ar:""});
});

it("keeps an evidence-backed chlorine warning in either order even with missing conditions",()=>{
  const common = {...sample, quantity:"100",quantityUnit:"mL",temperature:"25",unit:"% w/w",classifications:["Inorganic"]} as const;
  const acid = {...common,name:"Hydrochloric acid",cas:"7647-01-0",formula:"HCl",ph:"1",concentration:"1"};
  const bleach = {...common,name:"Sodium hypochlorite",cas:"7681-52-9",formula:"NaOCl",ph:"13",concentration:"12"};
  for(const reverse of [true,false]){
    const data=publicInputSchema.parse({a:reverse?bleach:acid,b:reverse?acid:bleach,conditions:""});
    const {report,evidence}=fixture(data,reverse?[23665760,313]:[313,23665760]);
    report.autonomous={limited:true,limitations:[]};
    const result=report.mixture=assessMixture(data,report,evidence);
    expect(result.verdict).toBe("potential");
    expect(result.narrative.outcome.ar).toContain("غاز الكلور السام");
    expect(result.narrative.outcome.en).toContain("chlorine gas");
    expect(publicationDecision(result,true,result.verdict,result.narrative,false).supported).toBe(true);
    expect(scientificContext(data,report,evidence).candidates).toContainEqual(expect.objectContaining({code:"chlorineRelease",required:true}));
    expect(assessMixture(data,report,evidence.slice(1)).verdict).toBe("insufficient");
    const wrong={...data,b:{...data.b,cas:"1310-73-2"}};
    expect(assessMixture(wrong,report,evidence).narrative.outcome.en).not.toContain("chlorine gas");
  }
});
