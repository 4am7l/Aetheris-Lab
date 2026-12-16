import { substanceReferencesByCas } from "../../src/data/substanceReferences";
import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { unknown, publicRequestIdSchema } from "../../src/domain";
import { total, type GreenDetail, type GreenLine, type GreenRecord } from "../../src/impact/green";
import { liters, evidenceKey } from "../../src/impact/model";
import { json,error } from "../http";
import { bearer } from "./access";
import { body } from "./io";
import { receiptAuthorized } from "./ledger";
import { assessedStocks, formulaKey } from "./quantities";
import { formulationMatch, type GuideRow } from "./fixedGuide";

type Rate = GuideRow & {waste:string};
type Row = {id:string; input:string; date:string; decision:string|null; classification:string|null; action:string|null; estimate:string|null; reviews:string};
const organic = new Set(["acetic-acid","acetone","chloroform","dichloromethane","diethyl-ether","ethanol","formaldehyde","hexane","isopropanol","methanol"]);
const quotes:Record<string,{price:number;source:string}> = {
  ethanol:{price:12.60/2.5,source:"https://abchemjo.com/store/7076357/"},
  isopropanol:{price:3.50,source:"https://herbline.store/product/march-pure-isopropyl-alcohol-99-9-1000ml/"}
};
// Imported retail comparison only. No disposal or emissions rate follows from a quote.
const illustrative = [
  { cas:"7732-18-5", formula:"H2O", names:["distilled water","ماء مقطر","الماء المقطر"],
    packageJod:66, packageLiters:1, source:"https://www.ubuy.com.jo/ar/product/81775GYQ2-distilled-water-1-liter" }
];
// Historical Jordanian fees per tonne. Water-equivalent planning scenario only.
const fees = { organic:296, inorganic:173 };
function calculate(row:Row, rates:Rate[]):GreenDetail {
  const stocks = assessedStocks(row.input);
  const reviews = JSON.parse(row.reviews) as Record<string,number>;
  const lines = (["A","B"] as const).map((side):GreenLine=>{
    const {input,measure}=stocks[side];
    const volume=(input.state==="Liquid" || input.state===unknown) && measure ? liters(measure) : null;
    const line:GreenLine={side,volumeOnly:input.state===unknown,name:input.name,liters:volume,material:null,cost:null,carbon:null};
    const comparison = illustrative.find(q=>q.cas===input.cas && formulaKey(q.formula)===formulaKey(input.formula) &&
      q.names.some(n=>evidenceKey(n)===evidenceKey(input.name)));
    if (comparison && volume!==null && input.state==="Liquid" && input.concentration===unknown &&
        [unknown,"Pure","Neat","Water"].includes(input.solvent) && reviews[side]!==0) {
      const rate=comparison.packageJod/comparison.packageLiters;
      return {...line,rate,source:comparison.source,material:volume*rate,comparison:true};
    }
    const named = rates.filter(r => [r.nameAr,r.nameEn,...(substanceReferencesByCas.get(r.cas)?.aliases ?? [])]
      .some(n=>evidenceKey(n)===evidenceKey(input.name)));
    const byCas = input.cas!==unknown && !!input.cas;
    const ref=byCas ? rates.find(r=>r.cas===input.cas) :
      named.length===1 && formulaKey(input.formula)===formulaKey(named[0].formula) ? named[0] : undefined;
    if (byCas && named.some(r=>r.cas!==input.cas)) return line;
    if(!ref || formulationMatch(input,ref)==="different" || reviews[side]===0 ||
      (input.formula!==unknown && input.formula && formulaKey(input.formula)!==formulaKey(ref.formula))) return line;
    const matched=input.state==="Liquid" && (reviews[side]===1 || formulationMatch(input,ref)==="match");
    const key=ref.id.replace(/^reference-/,"");
    const disposal=(organic.has(key)?fees.organic:fees.inorganic)/1000;
    const quote=key==="isopropanol" && !(input.unit.startsWith("%") && Number(input.concentration)===99.9 || Number(input.purity)===99.9) ? undefined : quotes[key];
    const rate=quote?.price ?? (ref.price-disposal);
    return {...line,waste:ref.waste,rate,disposal,source:quote?.source,strength:ref.concentration,matched,guide:ref.price,
      factor:matched?ref.factor:undefined,material:volume===null?null:volume*rate,
      cost:volume===null?null:volume*(rate+disposal),carbon:volume!==null && matched?volume*ref.factor:null};
  });
  return {...total(lines),lines,approved:!!row.decision,incompatible:row.classification==="Incompatible",
    date:row.date,action:null,partial:lines.some(l=>l.cost===null || l.carbon===null)};
}

export async function greenRows(db:D1Database,base:string,args:(string|null)[]) {
  const [guide,records]=await db.batch([
    db.prepare("SELECT g.*,c.waste_category waste FROM fixed_guide_reference g JOIN chemical_references c ON c.id=g.id"),
    db.prepare(`WITH selected AS ${base}
    SELECT DISTINCT b.id,b.date,b.classification,r.input_json AS input,v.id decision,p.action,p.estimate,
      (SELECT json_group_object(g.side,g.applicable) FROM assessment_guide_reviews g WHERE g.request_id=b.id AND g.run_id=w.run_id
       AND g.id=(SELECT max(x.id) FROM assessment_guide_reviews x WHERE x.request_id=b.id AND x.run_id=w.run_id AND x.side=g.side)) reviews
    FROM selected b JOIN public_requests r ON r.id=b.id JOIN public_request_workflow w ON w.request_id=b.id
    LEFT JOIN public_review_decisions v ON v.request_id=b.id AND v.run_id=w.run_id AND w.status='Approved' AND v.decision='Approved'
    LEFT JOIN prevention_confirmations p ON p.request_id=b.id AND p.decision_id=v.id
    WHERE w.archived_at IS NULL ORDER BY b.date DESC`).bind(...args)
  ]);
  return (records.results as Row[]).map(row=>{
    const detail:GreenDetail=row.estimate ? JSON.parse(row.estimate) : calculate(row,guide.results as Rate[]);
    detail.action=row.action;
    const {liters,cost,material,carbon,partial,date,action}=detail;
    const fees=detail.lines.flatMap(l=>l.disposal!==undefined && l.liters!==null?[l.disposal*l.liters]:[]);
    detail.disposalCost=fees.length?fees.reduce((a,b)=>a+b,0):null;
    const summary:GreenRecord={disposalCost:detail.disposalCost,liters,cost,material,carbon,partial,date,action};
    return {id:row.id,decision:row.decision,detail,summary};
  });
}

export async function greenOperation(request:Request, db:D1Database,id:string,admin=false) {
  if(!publicRequestIdSchema.safeParse(id) || (!admin && !await receiptAuthorized(db,id,bearer(request)))) return error("NOT_FOUND",404);
  const [item]=await greenRows(db,`(SELECT r.id,r.created_at date,json_extract(v.approved_result_json,'$.classification') classification
    FROM public_requests r JOIN public_request_workflow w ON w.request_id=r.id LEFT JOIN public_review_decisions v
    ON v.request_id=r.id AND v.run_id=w.run_id AND w.status='Approved' AND v.decision='Approved' WHERE r.id=?)`,[id]);
  if(!item) return error("NOT_FOUND",404);
  if(request.method==="GET") return json(item.detail);
  const data=await body(request,z.strictObject({action:z.enum(["prevented","reused"]),confirmed:z.literal(true)}));
  if(data instanceof Response) return data;
  if(admin || !item.decision || item.detail.lines.some(l=>!l.liters || l.volumeOnly) ) return error("NOT_ELIGIBLE",409);
  if(item.detail.action) return item.detail.action===data.action ? json(item.detail) : error("ALREADY_CONFIRMED",409);
  const result=await db.prepare(`INSERT INTO prevention_confirmations(request_id,decision_id,action,confirmed_at,estimate)
    SELECT w.request_id,v.id,?,?,? FROM public_request_workflow w JOIN public_review_decisions v ON v.request_id=w.request_id AND v.run_id=w.run_id
    WHERE w.request_id=? AND v.id=? AND w.archived_at IS NULL AND w.status='Approved' AND v.decision='Approved'
    ON CONFLICT(request_id) DO NOTHING RETURNING request_id`).bind(data.action,new Date().toISOString(),JSON.stringify(item.detail),id,item.decision).first();
  return result ? json({...item.detail,action:data.action}) : error("ALREADY_CONFIRMED",409);
}
