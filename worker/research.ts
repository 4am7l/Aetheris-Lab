import { validCas, type RequestInput } from "../src/domain";
import type { Evidence, PreliminaryReport } from "../src/review";
import { htmlText, retrieve } from "./sources";

type RecordNote = NonNullable<PreliminaryReport["research"]>["records"][number];
type Job = { url:string; parse:(body:string)=>RecordNote | RecordNote[] | undefined };
const clean = (text:string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g," ");
const terms = (value:string) => " " + clean(value).replace(/[^a-z0-9]+/g," ").trim() + " ";

function literatureRecords(body:string, names:string[]):RecordNote[] {
  const items:unknown = JSON.parse(body)?.resultList?.result;
  if (!Array.isArray(items)) return [];
  return items.slice(0,5).flatMap(item => {
    if (item?.source !== "MED" || typeof item.id !== "string" || !/^\d{1,12}$/.test(item.id) ||
        typeof item.title !== "string" || !item.title.trim() || item.title.length > 600) return [];
    const abstract = typeof item.abstractText === "string" ? htmlText(item.abstractText.slice(0,18_000)) : "";
    const pair = names.map(terms);
    const sentence = abstract.split(/(?<=[.!?])\s+/).find(line =>
      line.length <= 850 && pair.every(name => terms(line).includes(name)) &&
      /\b(react(?:s|ed|ion|ivity)?|incompatib\w*|precipitat\w*|neutraliz\w*|solub\w*|miscib\w*|complex\w*|equilibri\w*|dissolv\w*)\b/i.test(line));
    if (!sentence && !pair.every(name => terms(item.title).includes(name))) return [];
    // Only an explicit observation with both substances as the subjects is
    // eligible for automated interpretation. Other excerpts are reviewer leads.
    const normalized = clean(sentence ?? "").replace(/\.$/, "");
    const observation = [names, [...names].reverse()].reduce<RecordNote["observation"]>((found,[a,b]) => {
      const subject = clean(a) + " and " + clean(b);
      if (normalized === subject + " reacted" || normalized === clean(a) + " reacted with " + clean(b) ||
          normalized === "a reaction was observed between " + subject)
        return "reaction-observed";
      if (normalized === subject + " did not react" || normalized === clean(a) + " did not react with " + clean(b) ||
          normalized === "no reaction was observed between " + subject)
        return "reaction-not-observed";
      return found;
    }, undefined);
    return [{source:"Europe PMC", title:item.title, url:"https://europepmc.org/article/MED/"+item.id,
      excerpt:sentence ?? "Europe PMC · PMID "+item.id, scope:observation?"pair":"lead", observation,
      retrievedAt:new Date().toISOString()} satisfies RecordNote];
  });
}

export const searchTopics = ["physical properties","reactivity","stability","equilibrium","hazards","unrestricted"] as const;
export type SearchTopic=typeof searchTopics[number];
export function pairJob(input:RequestInput, components:{side:string;name:string}[], topic?:SearchTopic):Job|undefined {
    const names=components.map(c=>c.name);
    if (names.length!==2 || !names.every(n=>/^[a-z0-9 (),.-]{3,80}$/i.test(n))) return;
    const identities=components.map(({name,side})=>{
      const cas=(side==="A"?input.a:input.b).cas;
      const nameQuery='TITLE_ABS:"'+name+'"';
      return cas!=="Unknown" && validCas(cas) ? '('+nameQuery+' OR TITLE_ABS:"'+cas+'")' : nameQuery;
    });
    const query=identities.join(" AND ")+(topic==="unrestricted"?"":topic?" AND "+topic:
      " AND (reactivity OR incompatibility OR reaction OR solubility OR miscibility OR complexation OR precipitation)");
    return {url:"https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&pageSize=5&query="+encodeURIComponent(query),
      parse:body => literatureRecords(body,names)};
}

export function researchJobs(input:RequestInput, report:PreliminaryReport, evidence:Evidence[]):Job[] {
  const proposal = report.mixture;
  if (!proposal || proposal.unresolved || proposal.identities.length !== 2 || proposal.support === "model" ||
      proposal.identities[0].cid === proposal.identities[1].cid) return [];
  const jobs:Job[] = [];
  const names = proposal.identities.map(i=>i.name);
  for (const {side,name,cid} of proposal.identities) {
    const solution = side==="A"?input.a:input.b;
    const cas = solution.cas;
    if (cas==="Unknown" || !validCas(cas)) continue;
    const record = (url:string, title:string, excerpt:string):RecordNote =>
      ({url,title,excerpt,side,scope:"substance",retrievedAt:new Date().toISOString()});
    for (const row of evidence) {
      if (row.solution!==side || row.source!=="PubChem" || !row.url.startsWith("https://pubchem.ncbi.nlm.nih.gov/compound/"+cid+"#")) continue;
      const cameo = / · NOAA CAMEO via PubChem · (\d+) · Reactivity Profile$/.exec(row.title);
      const card = / · ILO-WHO ICSC via PubChem · (\d{4}) · Chemical Dangers$/.exec(row.title);
      if (!cameo && !card) continue;
      const url = cameo ? "https://cameochemicals.noaa.gov/chemical/"+cameo[1] :
        "https://chemicalsafety.ilo.org/dyn/icsc/showcard.display?p_card_id="+card![1];
      jobs.push({url,parse(body) {
        const title = htmlText(/<title[^>]*>([^<]+)<\/title>/i.exec(body)?.[1]??"");
        const subject = cameo ? title.split("|")[0] : title.replace(/^ICSC \d{4}\s*-\s*/i,"");
        if (title.length>600 || clean(subject)!==clean(name)) return;
        const id = cameo ? /id="th-cas"[\s\S]{0,2000}?<li>\s*([0-9-]+)/i : /CAS #:\s*([0-9-]+)/i;
        if (id.exec(body)?.[1]!==cas) return;
        const field = cameo ? /Reactivity Profile<\/div>\s*<div class="field_contents">([\s\S]{1,12000}?)<\/div>/i :
          /<b>Chemical dangers<\/b>([\s\S]{1,6000}?)<\/td>/i;
        const excerpt = htmlText(field.exec(body)?.[1]??"");
        if (excerpt) return record(url,title,excerpt.length>900?excerpt.slice(0,899)+"…":excerpt);
      }});
    }
    if (!report.identities.find(i=>i.solution===side)?.records[0]?.molecularWeight) {
      const url="https://webbook.nist.gov/cgi/cbook.cgi?ID=C"+cas.replaceAll("-","")+"&Units=SI";
      jobs.push({url,parse(body){
        if (/CAS Registry Number:<\/strong>\s*([0-9-]+)/.exec(body)?.[1]!==cas) return;
        const weight=/Molecular weight<\/a>:\s*<\/strong>\s*(\d+(?:\.\d+)?)<\/li>/.exec(body)?.[1];
        if (weight) return record(url,"NIST Chemistry WebBook · "+name,"CAS "+cas+" · Molecular weight "+weight);
      }});
    }
  }
  if (names.every(n=>/^[a-z0-9 (),.-]{3,80}$/i.test(n))) {
    const lead=(title:string,url:string,excerpt:string):RecordNote=>({title,url,excerpt,scope:"lead",source:"Crossref",retrievedAt:new Date().toISOString()});
    const relevant=(title:unknown):title is string=>typeof title==="string" && title.length<=500 &&
      names.every(name=>terms(title).includes(terms(name)));
    jobs.push(pairJob(input,proposal.identities)!);
    jobs.push({url:"https://api.crossref.org/works?rows=3&query.title="+encodeURIComponent(names.join(" ")+" reactivity"),
      parse(body){
        for (const item of JSON.parse(body)?.message?.items??[]) {
          if (relevant(item.title?.[0]) && /^10\.\d{4,9}\/[a-z0-9._()-]+$/i.test(item.DOI))
            return lead(item.title[0],"https://doi.org/"+item.DOI,"Crossref · DOI "+item.DOI);
        }
      }});
  }
  return [...new Map(jobs.map(job=>[job.url,job])).values()].sort((a,b)=>Number(a.url.includes("webbook.nist.gov"))-Number(b.url.includes("webbook.nist.gov")));
}

export async function supplement(input:RequestInput, report:PreliminaryReport, evidence:Evidence[],
  remaining:number, deadline:number, read=retrieve, prior?:PreliminaryReport["research"]) {
  const records:RecordNote[]=[...prior?.records??[]];
  const attempts:{url:string;status:"retrieved"|"unverified"|"unavailable"}[]=[...prior?.attempts??[]];
  const jobs=researchJobs(input,report,evidence);
  const hosts=new Set(attempts.map(a=>new URL(a.url).hostname));
  const cap=Math.min(4,remaining+attempts.length);
  const stop=Math.min(deadline,Date.now()+6000);
  for (const job of jobs) {
    const host=new URL(job.url).hostname;
    if (attempts.length>=cap || stop-Date.now()<250) break;
    if (hosts.has(host) || (host==="api.crossref.org" && records.some(r=>r.source==="Europe PMC"))) continue;
    hosts.add(host);
    try {
      const body=await read(job.url,512*1024,AbortSignal.timeout(Math.min(2200,Math.max(1,stop-Date.now()))));
      const entry=body?job.parse(body):undefined;
      const entries=Array.isArray(entry)?entry:entry?[entry]:[];
      for (const record of entries) {
        if (!records.some(saved=>saved.url===record.url && saved.excerpt===record.excerpt)) records.push(record);
      }
      attempts.push({url:job.url,status:entries.length?"retrieved":"unverified"});
    } catch { attempts.push({url:job.url,status:"unavailable"}); }
  }
  if (attempts.length) {
    report.research={records,attempts};
    applyDirectWarning(report);
    reconcileObservations(report);
  }
}

function reconcileObservations(report:PreliminaryReport) {
  const proposal=report.mixture;
  if (!proposal || proposal.conflict) return;
  const observations=report.research?.records.filter(record=>record.scope==="pair" && record.observation) ?? [];
  const observed=observations.some(record=>record.observation==="reaction-observed");
  const notObserved=observations.some(record=>record.observation==="reaction-not-observed");
  if (!observed && !(notObserved && proposal.support==="interaction")) return;
  for (const {url,title} of observations) {
    if (!proposal.sources.some(source=>source.url===url)) proposal.sources.push({url,title});
  }
  if (notObserved) {
    proposal.evidenceConflict=true;
    proposal.verdict="insufficient";
    proposal.narrative.outcome={
      en:"Retrieved sources disagree about whether a reaction was observed.",
      ar:"تختلف المصادر المسترجعة بشأن رصد تفاعل بين المادتين."
    };
    proposal.narrative.explanation={
      en:"The evidence includes a reaction report or incompatibility warning and an abstract reporting no reaction. Their methods and conditions may differ. Review the full sources and their applicability to these samples.",
      ar:"تشمل الأدلة تقريرًا عن تفاعل أو تحذيرًا من عدم التوافق وملخصًا يفيد بعدم رصد تفاعل. قد تختلف الطرق والظروف. راجع المصادر الكاملة ومدى انطباقها على العينتين."
    };
    proposal.narrative.uncertainty=proposal.narrative.explanation;
    return;
  }
  if (proposal.support==="insufficient") {
    proposal.narrative.explanation={
      en:"An indexed abstract reports a reaction for this pair. The full study and its applicability to the submitted conditions require review.",
      ar:"يفيد ملخص مفهرس برصد تفاعل بين المادتين. تتطلب الدراسة الكاملة ومدى انطباقها على الظروف المقدمة مراجعة."
    };
  }
}

// Strict standalone records only. Longer narratives, qualifications, negations
// and ambiguous lists remain reviewer evidence and never become predictions.
export function applyDirectWarning(report:PreliminaryReport) {
  const proposal=report.mixture;
  if (!proposal || proposal.support!=="insufficient" || proposal.unresolved || proposal.conflict) return;
  for (const row of report.research?.records??[]) {
    if (row.scope!=="substance" || !row.side) continue;
    const card=row.url.startsWith("https://chemicalsafety.ilo.org/");
    if (!card && !row.url.startsWith("https://cameochemicals.noaa.gov/chemical/")) continue;
    const self=proposal.identities.find(i=>i.side===row.side);
    const other=proposal.identities.find(i=>i.side!==row.side);
    if (!self || !other || self.cid===other.cid) continue;
    const sentence=clean(row.excerpt);
    const subject=clean(self.name)+" ";
    const pattern=/^reacts( violently)? with ([a-z0-9 ,()-]+)\.(?: this (produces|releases|forms) (heat|a precipitate|a toxic gas|a flammable gas|a corrosive gas)\.)?$/;
    const match=pattern.exec(sentence.startsWith(subject)?sentence.slice(subject.length):card?sentence:"");
    if (!match || match[2]!==clean(other.name)) continue;
    const effects:Record<string,[string,string]>={
      "heat":["Heat release is reported.","يشير المرجع إلى انطلاق حرارة."],
      "a precipitate":["Precipitation is reported.","يشير المرجع إلى تكوّن راسب."],
      "a toxic gas":["Toxic gas formation is reported.","يشير المرجع إلى تكوّن غاز سام."],
      "a flammable gas":["Flammable gas formation is reported.","يشير المرجع إلى تكوّن غاز قابل للاشتعال."],
      "a corrosive gas":["Corrosive gas formation is reported.","يشير المرجع إلى تكوّن غاز أكّال."],
    };
    const effect=effects[match[4]]??["",""];
    proposal.support="interaction";
    proposal.verdict="potential";
    proposal.sources.push({url:row.url,title:row.title});
    proposal.narrative.outcome={
      en:"A reaction is reported between the identified substances. Its extent in these formulations is unknown.",
      ar:"يوثق المرجع تفاعلاً بين المادتين المحددتين. مدى التفاعل في هاتين التركيبتين غير معلوم."
    };
    proposal.narrative.explanation={
      en:"The direct record for "+self.name+" names "+other.name+". Check the actual concentrations, solvents and physical states before applying the warning.",
      ar:"يذكر السجل المباشر لمادة "+self.name+" مادة "+other.name+" بالاسم. تحقق من التركيز والمذيب والحالة الفيزيائية لكل مادة عند مراجعة التحذير."
    };
    proposal.narrative.hazards={
      en:[match[1]?"A violent reaction is reported.":"Contact may be hazardous.",effect[0]].join(" ").trim(),
      ar:[match[1]?"يوثق المرجع تفاعلاً عنيفًا.":"قد يشكل التلامس خطرًا.",effect[1]].join(" ").trim()
    };
    proposal.narrative.uncertainty={
      en:"The reference does not verify these samples. Product quantities, temperature change and final pH remain unknown.",
      ar:"لا يتحقق المرجع من العينات المقدمة. تبقى كميات النواتج والتغير الحراري والأس الهيدروجيني النهائي غير معلومة."
    };
    return;
  }
}
