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
