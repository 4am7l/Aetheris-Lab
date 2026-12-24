import { z } from "zod";
import type { RequestInput } from "../src/domain";
import type { PreliminaryReport, ResearchRecord } from "../src/review";

export const interpretation = z.strictObject({
  source:z.int().min(1).max(20),
  reasoning:z.string().min(20).max(320).regex(/^[A-Za-z ,.]+$/),
});
export type Interpretation = z.infer<typeof interpretation>;
type Research = PreliminaryReport["research"];

const topics={
  solubility:"الذوبانية",dissolution:"الذوبان",miscibility:"الامتزاج",precipitation:"الترسيب",
  viscosity:"اللزوجة",density:"الكثافة",interaction:"التآثر",reaction:"التفاعل",equilibrium:"الاتزان",
};
type Topic=keyof typeof topics;
function leadTopics(record:ResearchRecord) {
  if (record.scope!=="lead" || !record.source) return [];
  const words=(record.title+" "+record.excerpt).toLowerCase().split(/[^a-z]+/);
  return (Object.keys(topics) as Topic[]).filter(t=>words.includes(t));
}

function fact(record:ResearchRecord) {
  if (record.scope!=="pair" || record.source!=="Europe PMC" ||
      !/^https:\/\/europepmc\.org\/article\/MED\/\d+$/.test(record.url)) return;
  if (record.observation==="reaction-not-observed") return "no observed reaction";
  if (record.effect) return record.effect;
  if (record.observation==="reaction-observed") return "a reaction";
}

const consequences = {
  "heat release":["warming","ارتفاع الحرارة"],
  "precipitation":["a solid phase","ظهور طور صلب"],
  "phase separation":["distinct liquid layers","ظهور طبقات سائلة منفصلة"],
  "complete miscibility":["a single liquid phase","تكوّن طور سائل واحد"],
  "a reaction":["chemical change","حدوث تغير كيميائي"],
  "no observed reaction":["undetected change","حدوث تغير لم يُرصد"],
};
const findings = {
  "heat release":"انطلاق حرارة", precipitation:"تكوّن راسب",
  "phase separation":"انفصال الأطوار","complete miscibility":"الامتزاج التام",
  "a reaction":"حدوث تفاعل","no observed reaction":"عدم رصد تفاعل",
};
const limits = {
  "temperature":"درجة الحرارة", "concentration":"التركيز", "solvent":"المذيب",
  "physical state":"الحالة الفيزيائية", "composition":"التركيب",
};
const uncertainties = {
  "final temperature":"درجة الحرارة النهائية","reaction extent":"مدى التفاعل",
  "phase behavior":"سلوك الأطوار","product identity":"هوية النواتج",
};

export function interpretationContext(input:RequestInput,research:Research,matches:import("./agent/tools").ScienceSession["matches"]) {
  // Neither submitted text nor upstream prose belongs in a function declaration.
  const facts=research?.records.flatMap((r,i)=>fact(r)?[{source:i+1,observation:fact(r)}]:[]).slice(0,5);
  const leads=research?.records.flatMap((r,i)=>{
    const mentions=leadTopics(r);
    return mentions.length?[{source:i+1,mentions}]:[];
  }).slice(0,4);
  const samples=[input.a,input.b].map((s,i)=>({cid:matches.get(i?"b":"a")?.record.CID,
    formula:matches.get(i?"b":"a")?.record.MolecularFormula?.slice(0,80),state:s.state,aqueous:s.solvent==="Water",neat:["Pure","Neat"].includes(s.solvent),
    temperature:s.temperature==="Unknown"?null:Number(s.temperature),
    concentration:s.concentration==="Unknown"?null:Number(s.concentration),unit:s.unit}));
  return "Optional. Interpret A+B using one numbered source. Prefer observations over mentions. No procedures, products or safety claims. "+
    "Write: The abstract reports OBSERVATION. This may imply CONSEQUENCE. X remains uncertain because Y may differ. "+
    "If only mentions exist, use instead: The record mentions TOPIC. X remains uncertain because Y may differ. Use one or two exact topics joined by and. Mentions never prove effects. "+
    "Copy observation exactly. Infer consequence from "+Object.values(consequences).map(v=>v[0]).join(", ")+
    ". Choose the most relevant uncertainty X from "+Object.keys(uncertainties).join(", ")+
    " and explain it with one or two study/sample differences Y (join with and) from "+Object.keys(limits).join(", ")+
    ". "+JSON.stringify({samples,facts:facts??[],leads:leads??[]});
}

// Validate the observation, physical implication and applicability argument
// separately. Translate only proven clauses, never untrusted model strings.
export function interpret(research:Research, value?:Interpretation) {
  const parsed=interpretation.safeParse(value);
  if (!parsed.success) return;
  const {source,reasoning}=parsed.data;
  const record=research?.records[source-1];
  if (!record) return;
  const observation=fact(record);
  const match=/^(.+)\. ([a-z ]+) remains uncertain because ([a-z ]+) may differ\.$/i.exec(reasoning);
  if (!match) return;
  let premise:string;
  if (observation) {
    const implied=consequences[observation];
    if (match[1].toLowerCase()!=="the abstract reports "+observation+". this may imply "+implied[0]) return;
    premise="يشير الملخص إلى "+findings[observation]+"، مما قد يعني "+implied[1];
  } else {
    const mention=/^The record mentions ([a-z ]+)$/i.exec(match[1]);
    if (!mention) return;
    const selected=mention[1].toLowerCase().split(" and ") as Topic[];
    if (selected.length>2 || new Set(selected).size!==selected.length ||
        !selected.every(t=>leadTopics(record).includes(t))) return;
    premise="يذكر المرجع "+selected.map(t=>topics[t]).join(" و");
  }
  const x=match[2].toLowerCase() as keyof typeof uncertainties;
  const factors=match[3].toLowerCase().split(" and ") as (keyof typeof limits)[];
  if (!Object.hasOwn(uncertainties,x) || factors.length>2 || new Set(factors).size!==factors.length ||
      !factors.every(f=>Object.hasOwn(limits,f))) return;
  return {en:reasoning,scope:record.scope,ar:premise+
    ". لا يمكن الجزم بشأن "+uncertainties[x]+" لاحتمال اختلاف "+factors.map(f=>limits[f]).join(" و")+".",url:record.url};
}

export function observed(research:Research) {
  const records=research?.records.filter(r=>fact(r));
  const record=records?.find(r=>r.effect) ?? records?.[0];
  const observation=record && fact(record);
  if (observation) return {en:"The abstract reports "+observation+".",ar:"يشير الملخص إلى "+findings[observation]+".",url:record.url};
}
