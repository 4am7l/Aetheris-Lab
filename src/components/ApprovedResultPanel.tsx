import { MixtureSummary, JointDetails } from "./Mixture";
import { useLanguage, useText } from "../text";
import type { PublicResult } from "../domain";
import { resultLabel } from "../reviewText";
import { scientificLabels } from "../scientificLabels";
import { Notice } from "../ui";
import { WasteAssessmentSection } from "./WasteAssessmentSection";
import { Controls, Fold } from "./Assessment";

export function ApprovedResultPanel({ result, admin = false }: { result: PublicResult; admin?: boolean }) {
  const t = useText();
  const language = useLanguage();
  const ar = language === "ar";
  const science = result.scientificReport ?? [];
  const sources = new Map<string, {title:string; url:string; topics:Set<string>}>();
  function include({title,url}:{title:string;url:string}, topic?:string) {
    const key = JSON.stringify([title,url]);
    const record = sources.get(key) ?? {title,url,topics:new Set<string>()};
    if (topic) record.topics.add(topic);
    sources.set(key,record);
  }
  result.sources.forEach(s => include(s));
  result.mixture?.sources.forEach(s=>include(s,ar?"دليل الدمج":"Mixture evidence"));
  science.forEach(f => f.sources.forEach(s => include(s, scientificLabels[f.topic][language])));
  result.wasteAssessment?.sources.forEach(s => include(s,t("chemicalWasteAssessment")));
  const warnings = [...new Set([...result.hazards,...result.incompatibilities])];
  const limits = [...new Set(result.limitations)].filter(item =>
    !result.mixture || !Object.values(result.mixture.narrative.uncertainty).includes(item));
  const groups = [
    [ar?"التحليل العلمي":"Scientific analysis","science",science.filter(f=>!["safety","exposure","fire","environment","stoichiometry","concentrations","uncertainty","missing"].includes(f.topic))],
    [ar?"الحسابات العلمية":"Scientific calculations","assignment",science.filter(f=>["stoichiometry","concentrations"].includes(f.topic))],
  ] as const;
  const findings = (items: typeof science) => items.map(({topic,en,ar:arabic,sources:refs},i) =>
    <Fold key={topic+i} title={scientificLabels[topic][language]}>
      <p className="preserve-lines" dir={ar?"rtl":"ltr"}>{ar?arabic:en}</p>
      {refs.map(({url,title},j)=><p key={j}><a className="text-link" target="_blank" rel="noreferrer" href={url}>{title}</a></p>)}
    </Fold>);
  return <section className="approved-result panel">
    {result.mixture ? <MixtureSummary data={result.mixture}/> :
      <p className="muted">{ar?"لا يتضمن هذا التقرير السابق استنتاجًا موثقًا خاصًا بدمج المحلولين.":"This earlier report has no separately validated mixture conclusion."}</p>}
    <div>{!result.mixture && <span className="assessment-badge">{t("expertResult")}</span>} <small className="muted">{t("reviewedAt")} {new Date(result.reviewedAt).toLocaleDateString(language)}</small></div>
    {!result.mixture && <h2>{t(resultLabel[result.classification])}</h2>}
    <Notice kind="warning">{t("approval")}
      {result.wasteAssessment && <p>{result.wasteAssessment.hazards[language]}</p>}
      {!result.mixture && warnings.map(item=><p key={item} dir="auto">{item}</p>)}
      {science.filter(f=>["safety","exposure","fire","environment"].includes(f.topic)).map((f,i)=><p key={i} className="preserve-lines">{f[language]}</p>)}
    </Notice>
    <p dir="auto"><strong>{t("storage")} · </strong>{result.storage}</p>
    <p className="small muted">{
      (ar?"المراجع المعتمدة":"Reviewed references")+" · "+sources.size}</p>
    {!admin && <Controls print />}
    {result.mixture && <JointDetails data={result.mixture}/>}
    <Fold icon="assignment" title={t("documentedConditions")}><p dir="auto">{result.conditions}</p></Fold>
    {result.mixture && !groups[0][2].length && <Fold icon="science" title={groups[0][0]}>
      <p>{result.mixture.narrative.explanation[language]}</p>
    </Fold>}
    {groups.map(([title,icon,items])=>items.length>0 && <Fold key={icon} icon={icon} title={title} count={items.length}>{icon==="science" && result.mixture && <p>{result.mixture.narrative.explanation[language]}</p>}{findings(items)}</Fold>)}
    <Fold icon="verified_user" title={t("hazards")} count={result.mixture?undefined:warnings.length}>
      {result.mixture && <>
        <Fold title={ar?"مخاطر دمج المحلولين":"Mixture-specific hazards"}><p>{result.mixture.narrative.hazards[language]}</p></Fold>
        {!!warnings.length && <Fold title={ar?"المخاطر الأخرى الموثقة":"Other documented hazards"}>
          {warnings.map(item=><p key={item} dir="auto">{item}</p>)}
        </Fold>}
      </>}
      <Fold title={t("storage")}><p dir="auto">{result.container}</p></Fold>
      {!result.mixture && result.incompatibilities.length>0 && <Fold title={t("incompatibilities")}>{result.incompatibilities.map(item=><p dir="auto" key={item}>{item}</p>)}</Fold>}
    </Fold>
    <Fold icon="search" title={t("references")} count={sources.size}>
      {[...sources].sort((a,b)=>a[1].url.localeCompare(b[1].url)).map(([key,s])=>
        <Fold key={key} title={s.title}>
          <p>{[...s.topics].join(" · ")}</p>
          <a className="text-link" href={s.url} target="_blank" rel="noreferrer"><bdi>{s.url}</bdi></a>
        </Fold>)}
    </Fold>
    {result.wasteAssessment && <WasteAssessmentSection assessment={result.wasteAssessment} />}
    <Fold icon="info" title={result.mixture?(ar?"القيود العلمية والمعلومات الناقصة":"Scientific limitations and missing information"):t("limitations")} count={limits.length}>
      {result.mixture && <p>{result.mixture.narrative.missing[language]}</p>}
      <ul>{limits.map(item=><li dir="auto" key={item}>{item}</li>)}</ul>
      {findings(science.filter(f=>["uncertainty","missing"].includes(f.topic)))}
    </Fold>
  </section>;
}
