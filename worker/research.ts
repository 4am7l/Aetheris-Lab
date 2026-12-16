import { validCas, type RequestInput } from "../src/domain";
import type { Evidence, PreliminaryReport } from "../src/review";
import { htmlText, retrieve } from "./sources";

type RecordNote = NonNullable<PreliminaryReport["research"]>["records"][number];
type Job = { url:string; parse:(body:string)=>RecordNote | undefined };
const clean = (text:string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g," ");

export function researchJobs(input:RequestInput, report:PreliminaryReport, evidence:Evidence[]):Job[] {
  const proposal = report.mixture;
  if (!proposal || proposal.unresolved || proposal.identities.length !== 2 || proposal.support !== "insufficient") return [];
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
    const lead=(title:string,url:string,excerpt:string):RecordNote=>({title,url,excerpt,scope:"lead",retrievedAt:new Date().toISOString()});
    const relevant=(title:unknown):title is string=>typeof title==="string" && title.length<=500 &&
      names.every(name=>(" "+clean(title).replace(/[^a-z0-9]+/g," ")+" ").includes(" "+clean(name)+" "));
    const query=names.map(n=>'TITLE_ABS:"'+n+'"').join(" AND ")+" AND (reactivity OR incompatibility)";
    jobs.push({url:"https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&pageSize=3&query="+encodeURIComponent(query),
      parse(body){
        for (const item of JSON.parse(body)?.resultList?.result??[]) {
          if (relevant(item.title) && item.source==="MED" && /^\d+$/.test(item.id))
            return lead(item.title,"https://europepmc.org/article/MED/"+item.id,"Europe PMC · PMID "+item.id);
        }
      }});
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
  remaining:number, deadline:number, read=retrieve) {
  const records:RecordNote[]=[];
  const attempts:{url:string;status:"retrieved"|"unverified"|"unavailable"}[]=[];
  const jobs=researchJobs(input,report,evidence);
  const hosts=new Set<string>();
  const stop=Math.min(deadline,Date.now()+6000);
  for (const job of jobs) {
    const host=new URL(job.url).hostname;
    if (attempts.length>=Math.min(4,remaining) || stop-Date.now()<250) break;
    if (hosts.has(host) || (host==="api.crossref.org" && records.some(r=>r.scope==="lead"))) continue;
    hosts.add(host);
    try {
      const body=await read(job.url,512*1024,AbortSignal.timeout(Math.min(2200,Math.max(1,stop-Date.now()))));
      const entry=body?job.parse(body):undefined;
      if (entry) records.push(entry);
      attempts.push({url:job.url,status:entry?"retrieved":"unverified"});
    } catch { attempts.push({url:job.url,status:"unavailable"}); }
  }
  if (attempts.length) {
    report.research={records,attempts};
    applyDirectWarning(report);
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
