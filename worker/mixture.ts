import type { RequestInput } from "../src/domain";
import type { Evidence, PreliminaryReport } from "../src/review";
import type { Proposal } from "../src/mixture";
import { isSaltBalance } from "../src/calculation";

const both = (en:string, ar:string) => ({en,ar});
const source = ({title,url}:{title:string;url:string}) => ({title,url});
const missingNames = {
  concentration:["concentration","التركيز"], solvent:["solvent","المذيب"], quantity:["quantity","الكمية"],
  state:["physical state","الحالة الفيزيائية"],temperature:["temperature","درجة الحرارة"],
} as const;
// Bounded secondary lookup in the NIOSH Pocket Guide. Each entry specifies a
// substance and the class of the OTHER verified substance, not an outcome model.
const guide = [
  {cid:313, cas:"7647-01-0", partner:14798, title:"NIOSH · Hydrogen chloride · Hydroxides", page:"0332"},
  {cid:14798, cas:"1310-73-2", partner:313, title:"NIOSH · Sodium hydroxide · Acids", page:"0565"},
];
export const chlorineReference = {
  title: "CDC / ATSDR · Chlorine exposure from bleach and hydrochloric acid",
  url: "https://www.atsdr.cdc.gov/toxguides/toxguide-172.pdf",
};
export function chlorinePair(input: RequestInput, a?: number, b?: number) {
  return ((a === 313 && b === 23665760) || (a === 23665760 && b === 313)) &&
    [input.a,input.b].every((s,i) => s.state === "Liquid" && s.solvent === "Water" &&
      (s.cas === "Unknown" || s.cas === ((i ? b : a) === 313 ? "7647-01-0" : "7681-52-9")) &&
      (s.concentration === "Unknown" || Number(s.concentration) > 0) &&
      (s.quantity === "Unknown" || Number(s.quantity) > 0));
}
export function assessMixture(input:RequestInput, report:PreliminaryReport, evidence:Evidence[]):Proposal {
  const identities:Proposal["identities"]=[];
  const missing:Array<ReturnType<typeof both>>=[];
  const sources:Proposal["sources"]=[];
  let conflict=false;
  let context=false;
  for (const side of ["A","B"] as const) {
    const submitted=side==="A"?input.a:input.b;
    const identity=report.identities.find(i=>i.solution===side);
    const record=identity?.state==="matched" && identity.records.length===1 ? identity.records[0] : undefined;
    const citation=evidence.find(e=>e.solution===side && e.kind==="identity" && e.source==="PubChem" &&
      e.url==="https://pubchem.ncbi.nlm.nih.gov/compound/"+record?.cid);
    const expected=guide.find(g=>g.cid===record?.cid);
    if (!record || !citation || report.gaps.some(g=>g.solution===side && g.code==="identifierUnverified") ||
      (expected && submitted.cas!=="Unknown" && submitted.cas!==expected.cas)) {
      missing.push(both(side+" · verified identity and identifiers",side+" · تأكيد الهوية والمعرّفات"));
    } else {
      identities.push({side,name:record.name,formula:record.formula,cid:record.cid});
      sources.push(source(citation));
    }
    for (const key of Object.keys(missingNames) as (keyof typeof missingNames)[]) {
      if (!submitted[key] || submitted[key]==="Unknown" || (key==="quantity" && submitted.quantityUnit==="Unknown") ||
          (key==="concentration" && (submitted.unit==="Unknown" || Number(submitted.concentration)===0))) {
        missing.push(both(side+" · "+missingNames[key][0],side+" · "+missingNames[key][1]));
      }
    }
    if (submitted.notes.trim() || submitted.customSolvent || submitted.customClassification || submitted.purity==="Unknown") context=true;
    const acid=submitted.classifications?.includes("Acid") || record?.cid===313;
    const base=submitted.classifications?.includes("Base") || record?.cid===14798;
    const ph=Number(submitted.ph);
    if ((acid && base) || (Number.isFinite(ph) && ((acid && ph>=7)||(base && ph<=7)))) conflict=true;
  }
  if (!input.conditions.trim() && !input.calculation) missing.push(both("environmental conditions","الظروف البيئية"));
  if (context) missing.push(both("verify composition and notes","التحقق من التركيب والملاحظات"));
  if (conflict) missing.push(both("resolve inconsistent pH or classifications","تسوية تعارض الأس الهيدروجيني أو التصنيف"));
  const unresolved=identities.length!==2;
  const incomplete=unresolved || missing.length>0;
  const [a,b]=identities;
  const pair=unresolved?[]:guide.filter(g=>(g.cid===a.cid && g.partner===b.cid)||(g.cid===b.cid && g.partner===a.cid));
  const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase()
    .replace(/\s+/g, " ").replace(/\.$/, "");
  function identifiers(other: Proposal["identities"][number]) {
    const aliases = new Set([normalize(other.name), "cid " + other.cid, "pubchem cid " + other.cid]);
    for (const entry of evidence) {
      if (entry.solution !== other.side || entry.kind !== "identity" || entry.source !== "NIOSH") continue;
      if (entry.title.endsWith(" · Synonyms")) {
        for (const alias of entry.excerpt.split(/[,;]/).map(normalize)) if (alias.length > 2) aliases.add(alias);
      } else if (/^CAS \d{2,7}-\d{2}-\d$/.test(entry.excerpt)) {
        aliases.add(normalize(entry.excerpt));
        aliases.add(entry.excerpt.slice(4));
      }
    }
    return aliases;
  }
  // Only exact members of the structured CDC incompatibility list qualify.
  // Never match arbitrary substrings, negative prose, GHS hazards or user notes.
  const classEvidence = new Set<Evidence>();
  const direct=evidence.filter(e=>{
    if(unresolved || e.excerpt.length>=900 || e.kind!=="incompatibility") return false;
    const other=e.solution==="A"?b:a;
    const aliases=identifiers(other);
    if (e.source==="PubChem") {
      const self=e.solution==="A"?a:b;
      const expected="https://pubchem.ncbi.nlm.nih.gov/compound/"+self.cid+"#";
      if (!e.url.startsWith(expected)) return false;
      const attributed = e.title.includes("NOAA CAMEO via PubChem · ") && e.title.endsWith(" · Reactivity Profile")
        || e.title.includes("ILO-WHO ICSC via PubChem · ") && e.title.endsWith(" · Chemical Dangers");
      if (!attributed && !e.title.endsWith("Hazardous Reactivities and Incompatibilities")) return false;
      if (attributed && e.excerpt.length < 900) {
        // Only a complete affirmative sentence with both subjects bound.
        const sentence = normalize(e.excerpt);
        if (["reacts with ", "reacts violently with ", "is incompatible with "].some(verb =>
          [...aliases].some(alias => sentence === normalize(self.name) + " " + verb + alias ||
            (e.title.endsWith(" · Chemical Dangers") && sentence === verb + alias)))) return true;
      }
      const match=/^incompatible with ([^.;]+)\.?$/i.exec(e.excerpt);
      return !!match && match[1].split(/,| and /i).some(token=>aliases.has(normalize(token)));
    }
    if(e.source!=="NIOSH" ||
      !/^https:\/\/www\.cdc\.gov\/niosh\/npg\/npgd\d{4}\.html$/i.test(e.url) ||
      !e.title.endsWith("Incompatibilities & Reactivities")) return false;
    const entries = e.excerpt.split("[")[0].split(/[,;]/).map(normalize);
    if (entries.some(token=>aliases.has(token))) return true;
    // Class membership must come from the other CID's reported GHS statements.
    const oxidizer = evidence.find(row => row.solution === other.side && row.kind === "hazard" &&
      row.source === "PubChem" && row.url === "https://pubchem.ncbi.nlm.nih.gov/compound/" + other.cid + "#GHS%20Classification" &&
      row.title.endsWith(" · GHS Classification") && /^H27[012](?:\s|:)/.test(row.excerpt));
    if (oxidizer && entries.some(token => /^(oxidizers|oxidizing agents|oxidants)$/.test(token))) {
      classEvidence.add(oxidizer);
      return true;
    }
    return false;
  });
  const chlorine=!unresolved && chlorinePair(input,a.cid,b.cid);
  if (chlorine) sources.push(chlorineReference);
  const interaction=chlorine || direct.length>0 || pair.length>0;
  sources.push(...[...classEvidence].map(source),...direct.map(source),...pair.map(g=>({title:g.title,url:"https://www.cdc.gov/niosh/npg/npgd"+g.page+".html"})));
  const aqueousPair=pair.length>0 && [input.a,input.b].every(s=>s.solvent==="Water" && s.state==="Liquid");
  if (aqueousPair) sources.push({title:"NOAA CAMEO · Sodium hydroxide solution · Reactivity profile",
    url:"https://cameochemicals.noaa.gov/chemical/1499"});
  const calc=report.calculation;
  const model=calc?.status==="calculated"?calc:null;
  if(model) sources.push(...model.references.map(source));
  const scoped=pair.length>0 && !incomplete && !report.autonomous?.limited &&
    [input.a,input.b].every(s=>s.solvent==="Water" && s.state==="Liquid" && Number(s.concentration)>0 && Number(s.quantity)>0);
  // A limited execution does not invalidate already verified qualitative warnings.
  const verdict=unresolved?"insufficient":scoped?"incompatible":
    interaction?"potential":(report.autonomous?.limited || incomplete)?"insufficient":"indeterminate";
  const support=interaction?"interaction":model?"model":"insufficient";
  const outcome=chlorine?both(
    "Mixing aqueous hydrochloric acid and sodium hypochlorite can release toxic chlorine gas (Cl₂). Keep separate.",
    "قد يؤدي خلط محلولي حمض الهيدروكلوريك وهيبوكلوريت الصوديوم إلى انطلاق غاز الكلور السام (Cl₂). أبقِهما منفصلين."):
    aqueousPair?both(
    scoped?"Acid–base neutralization is expected, with heat release. The extent depends on the actual composition and amounts.":
      "If the submitted aqueous compositions are correct, acid–base neutralization may release heat. The extent is unresolved.",
    scoped?"يُتوقع تعادل حمضي قاعدي يصاحبه انطلاق حرارة. يعتمد مدى التفاعل على التركيب والكميات الفعلية.":
      "إذا صحت التراكيب المائية المقدمة فقد يحدث تعادل حمضي قاعدي تنطلق معه حرارة. لم يُحسم مدى التفاعل."):
    interaction?both(
    "The cited incompatibility records flag contact between "+a.name+" and "+b.name+". A hazardous interaction is possible. The records do not establish the outcome for the submitted formulations.",
    "تشير مراجع عدم التوافق إلى خطر محتمل عند تلامس "+a.name+" و"+b.name+". لا تحدد المراجع النتيجة للتركيبتين المقدمتين."):
    model ? (isSaltBalance(model)?
      both("The model gives a nominal concentration of "+Number(model.molPerLPerIon.toPrecision(6))+" mol/L per ion in the combined solution.",
        "يعطي النموذج تركيزًا اسميًا لكل أيون في المحلول المدمج قدره "+Number(model.molPerLPerIon.toPrecision(6))+" mol/L."):
      both("The submitted dilution gives a nominal analytical concentration of "+Number(model.result.analyticalMolPerL.toPrecision(6))+" mol/L.",
        "التركيز التحليلي الاسمي وفق بيانات التخفيف هو "+Number(model.result.analyticalMolPerL.toPrecision(6))+" mol/L.")):
    unresolved?both("The pair cannot be evaluated until both identities are resolved.","لا يمكن تقييم التفاعل قبل تأكيد هوية المادتين."):
    both("The available records do not establish what will happen when these formulations are combined.",
      "لا تحدد السجلات المتاحة ما يحدث عند دمج هاتين التركيبتين.");
  const explanation=chlorine?both(
    "Acidification of hypochlorite can release chlorine. The initial pH values cannot rule out this hazard.",
    "قد يؤدي تحمّض الهيبوكلوريت إلى تحرر الكلور. لا تستبعد قيم الأس الهيدروجيني قبل الخلط هذا الخطر."):
    pair.length?both("NIOSH lists hydroxides for hydrogen chloride and acids for sodium hydroxide. Both matched substances fall within these opposing classes.",
    "تدرج NIOSH الهيدروكسيدات ضمن ما يتعارض مع كلوريد الهيدروجين، والأحماض ضمن ما يتعارض مع هيدروكسيد الصوديوم. تنطبق الفئتان على المادتين المحددتين."):
    classEvidence.size?both("NIOSH lists oxidizers as incompatible with one constituent. The other has an oxidizing GHS classification in PubChem. This class warning does not establish a reaction for the submitted concentrations.",
      "تدرج NIOSH المؤكسدات ضمن المواد غير المتوافقة مع أحد المكوّنين، ويصنف سجل PubChem المكوّن الآخر كمؤكسد. لا يثبت هذا التحذير وقوع تفاعل عند التركيزات المقدمة."):
    direct.length?both("The incompatibility record for one verified identity explicitly names the other.",
      "تذكر قائمة عدم التوافق المرجعية لإحدى المادتين المادة الأخرى بالاسم."):
    model?both("The validated balance uses submitted quantities and final volume. It does not determine chemical compatibility.",
      "يعتمد الميزان المتحقق منه على الكميات والحجم النهائي المقدمين ولا يحدد التوافق الكيميائي."):
    both("Individual substance records do not establish a joint reaction. Submitted classifications and pH are unverified.",
      "لا تثبت سجلات المواد المنفردة وقوع تفاعل مشترك. التصنيف والأس الهيدروجيني المدخلان غير متحقق منهما.");
  if(chlorine) missing.push(both("Check formulation and additives against both safety data sheets for a quantitative assessment.",
    "للتقييم الكمي، تحقّق من التركيب والإضافات في نشرتَي بيانات السلامة."));
  else if(!scoped) missing.push(both("evidence for this pair under the stated conditions","دليل يخص المادتين في الظروف المحددة"));
  return {identities,unresolved,incomplete,conflict,verdict,support,
    sources:[...new Map(sources.map(s=>[s.url,s])).values()],
    narrative:{outcome,explanation,
      hazards:chlorine?both("Chlorine inhalation can cause coughing, breathing difficulty and lung injury.",
        "قد يسبب استنشاق الكلور سعالًا وصعوبة في التنفس وإصابة الرئتين."):aqueousPair?both("Heat release can cause local heating. Residual corrosivity cannot be ruled out.",
        "قد يؤدي انطلاق الحرارة إلى تسخين موضعي. ولا يمكن استبعاد بقاء خواص أكّالة للمزيج."):
        interaction?both("Contact may cause a hazardous interaction. Its severity is unknown.","قد يؤدي التلامس إلى تفاعل خطر غير معلوم الشدة."):
        both("Mixture hazards remain uncharacterized. Absence of a reported interaction does not establish safety.",
          "لم تتحدد مخاطر المزيج. غياب دليل على التفاعل لا يثبت السلامة."),
      action:chlorine?both("Do not mix. If already mixed, leave for fresh air immediately and contact emergency services.",
        "لا تخلط المادتين. إذا حدث الخلط، اخرج فورًا إلى الهواء الطلق واتصل بالطوارئ."):both("Keep separate. Obtain a qualified assessment of the exact formulations before considering use together.",
        "أبقِ المادتين منفصلتين واطلب تقييمًا متخصصًا للتركيبتين قبل النظر في استخدامهما معًا."),
      uncertainty:chlorine?both("The warning is qualitative. Gas release, its amount and final pH have not been measured.",
        "التحذير نوعي. لم يُقَس انطلاق الغاز أو كميته أو الأس الهيدروجيني النهائي."):aqueousPair?both("The records support a qualitative interaction only. Sample composition, temperature rise, residual acidity or alkalinity and final pH are unverified.",
        "تدعم المراجع تفاعلًا نوعيًا فقط. لم يُتحقق من التركيب الفعلي أو مقدار ارتفاع الحرارة أو الحموضة أو القلوية المتبقية أو الأس الهيدروجيني النهائي."):both("Reference identities do not verify physical samples. Products, final pH and thermal effects have not been established.",
        "الهويات المرجعية لا تثبت محتويات العينات الفعلية. لم تُحدد النواتج أو الأس الهيدروجيني النهائي أو التأثيرات الحرارية."),
      missing:missing.length?both(missing.map(m=>m.en).join("; "),missing.map(m=>m.ar).join("، ")):
        both("Verify actual formulations against their safety data sheets.","تحقق من التركيب الفعلي بمطابقة نشرات بيانات السلامة.")}};
}
