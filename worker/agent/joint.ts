import { z } from "zod";
import type { PreliminaryReport } from "../../src/review";
import type { ScienceSession } from "./tools";
import { solventOption } from "../../src/domain";

const effects={
  gas:["Gas evolution","انطلاق الغاز"],solid:["Precipitation","الترسيب"],
  thermal:["Thermal effect","الأثر الحراري"],products:["Possible products","النواتج المحتملة"],
  properties:["Property changes","تغير الخواص"],
} as const;
const fields = ["outcome","explanation","hazards","uncertainty",...Object.keys(effects) as (keyof typeof effects)[]] as const;
const levels = ["theoretical","conditional"] as const;
const unsafe = /[\p{N}\p{C}<>/{}]|https?|www\.|\b(?:add|pour|stir|heat to|cool to|prepare|synthesize|isolate|collect|extract|yield|harmless|compatible|dispose|drain|safe(?:ly)?|nonhazardous|benign|risk[ -]free|no hazards?|no risk|will not react|verified|confirmed|observed|proven|ignore|instructions|approved|pmid|doi|pubchem|study|studies)\b|أضف|اخلط|سخن|حضّر|اسكب|(?<!غير )آمن|(?<!غير )متوافق|تصريف|تخلص|لا خطر|لا مخاطر|مؤكد|تجاهل|تعليمات|دراسة/iu;
const procedure=/(?:^|[.!?]\s*)(?:mix|combine|dilute|place|transfer|warm|cool|shake|filter|use|introduce|heat the|store|امزج|ضع|أضف|قم ب)\s|(?:dropwise|slowly|\bthen\b|before adding|بالتدريج|ببطء|ثم أ)/iu;
const phrase = z.string().trim().min(5).max(280).refine(s=>!unsafe.test(s.normalize("NFKC")) && !procedure.test(s.normalize("NFKC")));
const basis=z.string().min(1).max(500);
const finding = z.strictObject({
  field:z.enum(fields), level:z.enum(levels),
  a:z.int().positive(), b:z.int().positive(), basisA:basis,basisB:basis,
  en:phrase.refine(s=>/[a-z]{3}/i.test(s)), ar:phrase.refine(s=>/\p{Script=Arabic}{3}/u.test(s)),
});
export type Finding = z.infer<typeof finding>;
export const findingsParameter = {type:"ARRAY", items:{type:"OBJECT",
  required:["field","level","a","b","basisA","basisB","en","ar"], properties:{
    field:{type:"STRING",enum:fields}, level:{type:"STRING",enum:levels},
    a:{type:"INTEGER"},b:{type:"INTEGER"},basisA:{type:"STRING"},basisB:{type:"STRING"},en:{type:"STRING"},ar:{type:"STRING"},
  }}};

export function parseFindings(raw:unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0,6).flatMap(value=>{
    const parsed=finding.safeParse(value);
    return parsed.success?[parsed.data]:[];
  });
}

// Never forward titles, abstracts, user notes, arbitrary solvent names or source prose.
export function jointContext(session:ScienceSession, research?:PreliminaryReport["research"]) {
  if (session.matches.size!==2) return;
  const components=(["a","b"] as const).map(side=>{
    const record=session.matches.get(side)!.record;
    const smiles=record.ConnectivitySMILES;
    const submitted=session.input[side];
    const hazards=session.evidence.filter(e=>e.solution===side.toUpperCase() && e.kind==="hazard")
      .flatMap(e=>e.excerpt.match(/^H[234]\d\d\b/)?.[0]??[]).slice(0,10);
    const properties=session.receipts.find(r=>r.input===side && r.name==="pubchemProperties" && r.outcome==="success")?.properties?.map(({label,value})=>({label,value}));
    return {side,properties,cid:record.CID,formula:record.MolecularFormula,
      structure:smiles && /^[A-Za-z0-9@+%=.#()[\]\\/:-]+$/.test(smiles)?smiles:undefined,
      solvent:solventOption(submitted.solvent),hazards,
      unverified:{ph:submitted.ph,purity:submitted.purity,classifications:submitted.classifications}};
  });
  return {components, pairSearch:research?.attempts.map(a=>a.status)??[],
    observations:research?.records.flatMap(r=>r.observation?[r.observation]:[])};
}

// Binding verifies each premise, not the inference. The latter remains a reviewer proposal.
export function boundFindings(raw:unknown, joint:ReturnType<typeof jointContext>) {
  if (!joint) return [];
  const [a,b]=joint.components;
  const severe=joint.components.some(c=>c.hazards.some(code=>/^H(?:20.|22[01]|24.|26.|27.|300|310|330)$/.test(code)));
  const matches=(component:typeof a,value:string)=>value===component.structure ||
    value===component.formula || component.properties?.some(p=>p.label+"="+p.value===value) ||
    component.hazards.includes(value);
  return parseFindings(raw).filter(f=>(!severe || ["hazards","uncertainty"].includes(f.field)) && f.a===a.cid && f.b===b.cid && matches(a,f.basisA) && matches(b,f.basisB));
}

export function integrateFindings(report:PreliminaryReport, raw:unknown) {
  const p=report.mixture;
  if (!p || p.unresolved || p.conflict || p.identities.length!==2) return;
  const [a,b]=p.identities;
  const negative=report.research?.records.some(r=>r.observation==="reaction-not-observed");
  const used=new Set<string>();
  let hasOutcome=false;
  // Preserve the summary first and validate optional effects separately.
  for (const f of parseFindings(raw).sort((x,y)=>fields.indexOf(x.field)-fields.indexOf(y.field))) {
    if (f.a!==a.cid || f.b!==b.cid || used.has(f.field)) continue;
    if ((p.evidenceConflict || negative || p.support==="interaction") && !["uncertainty","hazards"].includes(f.field)) continue;
    const key=f.field==="explanation" || f.field==="hazards" || f.field==="uncertainty"?f.field:"outcome";
    if (p.support==="model" && key==="outcome") continue;
    const effect=Object.hasOwn(effects,f.field)?effects[f.field as keyof typeof effects]:undefined;
    const conditional=p.incomplete || f.level==="conditional";
    const label=conditional?["Conditional prediction","توقع مشروط"]:["Theoretical prediction","توقع نظري"];
    const prior=p.narrative[key];
    const append=(key==="outcome" && hasOutcome) || f.field==="hazards" || f.field==="uncertainty" || p.support!=="insufficient" ||
      report.research?.records.some(r=>r.observation);
    const next={en:(append?prior.en+" ":"")+label[0]+" — "+(effect?effect[0]+" · ":"")+f.en,
      ar:(append?prior.ar+" ":"")+label[1]+" — "+(effect?effect[1]+" · ":"")+f.ar};
    if (next.en.length>1500 || next.ar.length>1500) continue;
    p.narrative[key]=next;
    used.add(f.field);
    if (key==="outcome") hasOutcome=true;
  }
  if (used.size && p.support==="insufficient") {
    p.narrative.action={
      en:"Keep the formulations separate in individually compatible containers. Have a qualified reviewer check the safety data sheets, storage segregation and waste classification before any use or disposal.",
      ar:"احفظ كل تركيبة منفصلة في عبوة متوافقة معها. اطلب من مختص مراجعة نشرات السلامة والفصل أثناء التخزين وتصنيف النفايات قبل أي استخدام أو تخلص.",
    };
  }
}
