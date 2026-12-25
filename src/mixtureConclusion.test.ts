import { readFileSync } from "node:fs";
import { interpret, interpretationContext } from "../worker/interpretation";

import { expect, it } from "vitest";
import { blankSolution, type RequestInput } from "./domain";
import { assessMixture } from "../worker/mixture";
import { mixtureConclusion, type Process } from "../worker/mixtureConclusion";
import type { PreliminaryReport } from "./review";

function fixture(first: string, second: string) {
  const liquid = { ...blankSolution, state: "Liquid", solvent: "Water", concentration: "1", unit: "mol/L" } as const;
  const input: RequestInput = { a: { ...liquid, name: first }, b: { ...liquid, name: second }, conditions: "" };
  const report: PreliminaryReport = { identities: [], gaps: [], assessment: null };
  const m = report.mixture = assessMixture(input,report,[]);
  m.unresolved = false;
  m.identities = [
    { side: "A", name: first, cid: 100, formula: "" },
    { side: "B", name: second, cid: first === second ? 100 : second === "Water" ? 962 : 101, formula: "" },
  ];
  return { input, report, m };
}

it.each([
  ["Acetic acid","Potassium hydroxide","neutralization","salt ions","الملح"],
  ["Sodium bicarbonate","Citric acid","acidCarbonate","CO₂","الكربون"],
  ["Potassium iodide","Silver nitrate","precipitation","AgI","الفضة"],
  ["Silver nitrate","Sodium chloride","precipitation","AgCl","الفضة"],
  ["Ethanol","Water","dilution","dilution","التخفيف"],
  ["Urea","Urea","sameSolution","equalize","المذاب"],
])("checks the bilingual result for %s and %s", (a,b,selection,en,ar) => {
  const { input, report } = fixture(a,b);
  const result = mixtureConclusion(input,report,selection as Process);
  expect(result?.en).toContain(en);
  expect(result?.ar).toContain(ar);
  expect(mixtureConclusion(input,report)).toEqual(result);
});

it("respects the submitted acid strength and prioritizes the more specific hazard", () => {
  const { input, report } = fixture("Sulfuric Acid","Ethanol");
  input.a.classifications = ["Oxidizing agent"];
  input.b.classifications = ["Organic"];
  expect(mixtureConclusion(input,report,"acidOrganic")).toBeUndefined();
  input.a.unit = "% w/w";
  input.a.concentration = "98";
  expect(mixtureConclusion(input,report,"oxidation")?.en).toContain("alcohol vapour");
  expect(mixtureConclusion(input,report)?.ar).toContain("أبخرة الكحول");
});

it("rejects unsupported chemistry, absent ingredients and conflicting evidence", () => {
  const { input, report, m } = fixture("Nitric acid","Sodium hydroxide");
  expect(mixtureConclusion(input,report,"precipitation")).toBeUndefined();
  input.b.solvent = "Other";
  expect(mixtureConclusion(input,report,"neutralization")).toBeUndefined();
  input.b.solvent = "Water";
  input.a.quantity = "0";
  expect(mixtureConclusion(input,report,"neutralization")).toBeUndefined();
  input.a.quantity = "10";
  m.evidenceConflict = true;
  expect(mixtureConclusion(input,report,"neutralization")?.en).toMatch(/^Conflicting/);
});

it("uses declared classes conditionally for arbitrary names and never treats them as product evidence", () => {
  const { input, report } = fixture("Sample A","Sample B");
  input.a.classifications = ["Oxidizing agent"];
  input.b.classifications = ["Reducing agent"];
  expect(mixtureConclusion(input,report,"oxidation")?.en).toContain("If the declared");
  expect(mixtureConclusion(input,report,"neutralization")).toBeUndefined();
});

it("distinguishes physical separation from a reaction and checks temperature direction", () => {
  const { input, report, m } = fixture("Sucrose","Hexane");
  input.a.temperature = "15";
  input.b.temperature = "30";
  input.b.solvent = "Neat";
  input.b.classifications = ["Hydrocarbon"];
  expect(mixtureConclusion(input,report,"heatTransfer")?.en).toContain("from B to A");
  expect(mixtureConclusion(input,report,"phaseSeparation")).toBeUndefined();
  m.identities[1].formula = "C6H14";
  expect(mixtureConclusion(input,report,"phaseSeparation")?.ar).toContain("طبقتين");
});

// Use catalog identities only. Quantities, matches and model outputs are synthetic.
const sql=readFileSync("migrations/0007_sustainability_reference.sql","utf8");
const names=Array.from(sql.matchAll(/^VALUES \('reference-[^']+', '[^']+', '([^']+)', '[0-9]/gm),m=>m[1]);
const pairs=names.flatMap((a,i)=>names.slice(i+1).map(b=>[a,b]));
it("covers every unordered pair once",()=>{
  expect(new Set(names).size).toBe(25);
  expect(new Set(pairs.map(p=>p.join("|"))).size).toBe(300);
});
it.each(pairs)("validates sample reasoning and fallback for %s + %s",(a,b)=>{
  const {input,report,m}=fixture(a,b);
  Object.assign(input.a,{quantity:"5",quantityUnit:"mL",temperature:"20"});
  Object.assign(input.b,{quantity:"0.01",quantityUnit:"L",temperature:"24"});
  const candidate={source:0,reasoning:"B contains more moles than A. Reaction extent remains uncertain."};
  const baseline=mixtureConclusion(input,report);
  expect(baseline?.en).toBeTruthy();
  expect(baseline?.ar).toMatch(/[ء-ي]/);
  expect(interpret(undefined,candidate,input)?.en).toContain("0.005");
  const valid=mixtureConclusion(input,report,undefined,candidate);
  expect(valid?.ar).toContain("بالمول");
  expect(valid?.en).toContain("greater in B");
  for (const rejected of [{...candidate,source:1},{source:0,reasoning:"No reaction is possible."},
    {source:0,reasoning:"A contains more moles than B. Reaction extent remains uncertain."}]){
    expect(interpret(undefined,rejected,input)).toBeUndefined();
    expect(mixtureConclusion(input,report,undefined,rejected)).toEqual(baseline);
  }
  const estimate={source:0,reasoning:"A retains 33 percent. Reaction extent remains uncertain."};
  const ambient={...input,a:{...input.a,temperature:"24"}};
  expect(interpret(undefined,estimate,input,true)?.en).toContain("33%");
  expect(mixtureConclusion(ambient,report,undefined,estimate)?.en).toBeTruthy();
  expect(interpret(undefined,estimate,input,false)).toBeUndefined();
  expect(interpret(undefined,{...estimate,reasoning:estimate.reasoning.replace("33","66")},input,true)).toBeUndefined();
  expect(interpret(undefined,estimate,{...input,a:{...input.a,quantity:"Unknown"}},true)).toBeUndefined();
  expect(interpret(undefined,estimate,{...input,a:{...input.a,solvent:"Unknown"}},true)).toBeUndefined();
  input.b.concentration="0.1";
  expect(interpret(undefined,candidate,input)).toBeUndefined();
  m.evidenceConflict=true;
  expect(mixtureConclusion(input,report,undefined,candidate)).toEqual(mixtureConclusion(input,report));
});

it("compares only supported measurements and omits notes",()=>{
  const {input}=fixture("Alpha","Beta");
  Object.assign(input.a,{notes:"private",temperature:"-4",solvent:"Other",customSolvent:"Ethanol",quantity:"2",quantityUnit:"g"});
  Object.assign(input.b,{temperature:"20",quantity:"2",quantityUnit:"mL"});
  const context=interpretationContext(input,undefined,new Map());
  expect(context).toContain('"solvent":"Ethanol"');
  expect(context).toContain('"quantity":2,"quantityUnit":"g"');
  expect(context).not.toContain("private");
  const check=(claim:string)=>interpret(undefined,{source:0,reasoning:claim+". Final temperature remains uncertain."},input);
  expect(check("Quantity matches")).toBeUndefined();
  expect(check("Temperature matches")).toBeUndefined();
  expect(check("Heat flows from B to A")?.ar).toContain("انتقال الحرارة");
  expect(check("Heat flows from A to B")).toBeUndefined();
  expect(check("Solvent differs and temperature differs")?.en).toContain("-4 °C");
});

it("renders a checked conditional dilution for novel identities without claiming compatibility",()=>{
  const {input,report}=fixture("Alpha","Beta");
  Object.assign(input.a,{quantity:"1",quantityUnit:"L"});
  Object.assign(input.b,{quantity:"3",quantityUnit:"L"});
  const result=mixtureConclusion(input,report,undefined,{source:0,reasoning:"B retains 75 percent. Phase behavior remains uncertain."});
  expect(result?.en).toContain("75%");
  expect(result?.ar).toContain("75٪");
  expect(result?.en).toContain("cannot be confirmed or excluded");
});
