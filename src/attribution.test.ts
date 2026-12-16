import { expect, it } from "vitest";
import { blankSolution } from "./domain";
import { identityOf, pubchemSafety } from "../worker/sources";

const chemical = { CID: 887, Title: "Methanol", MolecularFormula: "CH4O" };
const cameo = { ReferenceNumber: 20, Name: "METHANOL", SourceName: "CAMEO Chemicals",
  URL: "https://cameochemicals.noaa.gov/chemical/3874" };
const card = { ReferenceNumber: 78, Name: "METHANOL", SourceName: "ILO-WHO International Chemical Safety Cards (ICSCs)",
  URL: "https://chemicalsafety.ilo.org/dyn/icsc/showcard.display?p_card_id=0057" };
function read(Reference: unknown[]) {
  return async () => JSON.stringify({ Record: { RecordNumber: 887, Reference, Section:
    ["Reactivity Profile", "Chemical Dangers", "GHS Classification"].map((TOCHeading, index) => ({
      TOCHeading, Information: [{ ReferenceNumber: [20, 78, 5][index], Name: "GHS Hazard Statements",
        Value: { StringWithMarkup: [{ String: ["profile", "card", "H225: fixture"][index] }] } }],
    })) } });
}
it("distinguishes attributed records from direct retrieval", async () => {
  const rows = await pubchemSafety(chemical, read([cameo, card]));
  expect(rows[0].title).toContain("NOAA CAMEO via PubChem · 3874");
  expect(rows[1].title).toContain("ILO-WHO ICSC via PubChem · 0057");
  expect(rows.every(row => row.source === "PubChem")).toBe(true);
});
it("preserves primary evidence when attribution is ambiguous or mismatched", async () => {
  for (const refs of [[cameo, cameo], [{ ...cameo, Name: "Methanol blend" }], [{ ...cameo, URL: "https://example.org" }]]) {
    const rows = await pubchemSafety(chemical, read(refs));
    expect(rows.map(row => row.excerpt)).toEqual(["H225: fixture"]);
  }
});

it.each([
  ["(C2H5)2O", "matched"], ["(C2H5)3O", "ambiguous"], ["(C2H5)0O", "ambiguous"],
  ["(C2H5)999999999O", "ambiguous"], ["(C2H5O", "ambiguous"],
])("checks grouped formula %s against resolved identifiers", async (formula, expected) => {
  const record = { CID: 3283, Title: "Diethyl Ether", MolecularFormula: "C4H10O" };
  const result = await identityOf({ ...blankSolution, name: record.Title, cas: "60-29-7", formula },
    async () => JSON.stringify({ PropertyTable: { Properties: [record] } }));
  expect(result.state).toBe(expected);
});

it("requires agreement for the aqueous ammonia synonym", async()=>{
  const solution={...blankSolution,name:"Ammonia solution",cas:"1336-21-6",formula:"NH4OH"};
  const read=async(url:string)=>url.includes("Ammonia%20solution")?null:JSON.stringify({PropertyTable:{Properties:[
    {CID:14923,Title:"Ammonium Hydroxide",MolecularFormula:"H5NO"}
  ]}});
  expect((await identityOf(solution,read)).state).toBe("matched");
  expect((await identityOf({...solution,formula:"NH3"},read)).state).toBe("ambiguous");
});
