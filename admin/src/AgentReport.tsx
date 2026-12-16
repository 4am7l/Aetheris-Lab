import { MixtureSummary, JointDetails } from "../../src/components/Mixture";
import { Fold } from "../../src/components/Assessment";
import { useLanguage } from "../../src/text";
import { findingContent } from "./scientificText";
import { scientificReferences, type AdminRequestDetail, type Evidence, type GapCode } from "../../src/review";
import { WasteAssessmentSection } from "../../src/components/WasteAssessmentSection";
import CalculationReport from "./CalculationReport";
import { ScientificAssessment } from "./ScientificAssessment";
import type { AdminTextKey } from "./i18n";
import { useAdminText as useText } from "./text";
import { Notice } from "../../src/ui";
import { prepareWasteReview } from "./wasteText";

const gapLabels: Record<GapCode, AdminTextKey> = {
  identity: "identityMissing",
  identifierUnverified: "extraIdentifiers",
  concentration: "concentration",
  solvent: "solvent",
  state: "state",
  temperature: "temperature",
  quantity: "quantity",
  conditions: "conditions",
  hazards: "hazards",
  incompatibilities: "incompatibilities",
  pubchemUnavailable: "pubchemUnavailable",
  nioshUnavailable: "nioshUnavailable",
  nioshNoRecord: "nioshNoRecord",
};
const identityLabels = {
  matched: "identityMatched", ambiguous: "identityAmbiguous", missing: "identityMissing",
} as const;

function EvidenceLink({ evidence }: { evidence: Evidence }) {
  return <a href={evidence.url} target="_blank" rel="noreferrer" className="text-link">
    <bdi>{evidence.title}</bdi>
  </a>;
}

export function AgentReport({ request, children }: { request: AdminRequestDetail; children: React.ReactNode }) {
  const t = useText();
  const { run, report, evidence } = request;
  const waste = report?.wasteAssessment && prepareWasteReview(request);
  const references = scientificReferences(evidence, report?.calculation);
  const wasteSources = new Map<string, { title: string; url: string }>();
  for (const id of waste?.referenceIds ?? []) {
    const source = references.get(id);
    if (source) wasteSources.set(source.url, { title: source.title, url: source.url });
  }
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const language = useLanguage();
  const ar = language === "ar";
  const safety = report?.scientificReport?.findings.filter(f => ["safety","fire","exposure","environment"].includes(f.topic)) ?? [];
  const records = new Map<string, Evidence[]>();
  for (const item of evidence) {
    const key = JSON.stringify([item.source,item.solution,item.title,item.kind,item.url,item.excerpt,item.retrievedAt]);
    records.set(key,[...(records.get(key) ?? []),item]);
  }
  const unique = [...records.values()].sort(([a],[b]) => (a.source+a.solution).localeCompare(b.source+b.solution));
  const sections = report?.assessment && [
    ["agentHazards", report.assessment.hazardEvidenceIds],
    ["agentPairConcerns", report.assessment.pairConcernEvidenceIds],
  ] as const;

  return (
    <section className="panel admin-section">
      {report?.mixture ? request.approvedResult ?
        <Fold title={ar?"المقترح الأصلي قبل المراجعة":"Original proposal before review"} icon="assignment">
          <MixtureSummary data={report.mixture} draft archived/>
          <JointDetails data={report.mixture}/>
        </Fold> : <MixtureSummary data={report.mixture} draft/> : <h2>{t("preliminaryAssessment")}</h2>}
      {report && !report.mixture && <p>{ar?"لا يتضمن هذا السجل تحليلًا موثقًا للمزيج.":"This earlier draft has no validated joint assessment."}</p>}
      {!run && <Notice>{t("agentWaiting")}</Notice>}
      {run?.status === "running" && <Notice>{t("agentRunning")}</Notice>}
      {run?.status === "unconfigured" && <Notice kind="warning">{t("agentUnconfigured")}</Notice>}
      {run?.status === "completed" && run.provider === "gemini" && report?.scientificReport?.origin === "evidence-review" &&
        <Notice>{t("insufficientGrounding")}</Notice>}
      {run?.status === "failed" && <Notice kind="warning">
        {t("agentFailed")} {run.failureCode && <bdi className="small mono">{run.failureCode}</bdi>}
      </Notice>}
      {report && <>
        <Notice kind="warning">{t("preliminaryCaution")}
          {safety.map(f => <p key={f.code}>{findingContent(f.code,request,language)[language]}</p>)}
          {waste && <p>{waste.hazards[language]}</p>}
          {report.autonomous?.limited && <p>{ar?"الأدلة غير كافية":"Insufficient evidence"}</p>}
        </Notice>
        <p className="assessment-badge">{t("evidenceGaps")} · {report.gaps.length} · {t("retrievedEvidence")} · {unique.length}</p>
      </>}
      {children}
      {report?.mixture && !request.approvedResult && <JointDetails data={report.mixture}/>}
      {report && <>
        <Fold icon="science" title={ar?"التحليل العلمي":"Scientific analysis"} count={report.scientificReport?.findings.length}>
          <Fold title={t("catalogMatches")}>
              {report.identities.map((identity) => (
                <div key={identity.solution}>
                  <p><strong>{t("solution")} {identity.solution}</strong> · {t(identityLabels[identity.state])}</p>
                  {identity.records.length > 0 && <ul>
                    {identity.records.map((record) => (
                      <li key={record.cid}><bdi>{record.name} · {record.formula} · CID {record.cid}</bdi></li>
                    ))}
                  </ul>}
                </div>
              ))}
          </Fold>
          {report.mixture && !request.approvedResult && <p>{report.mixture.narrative.explanation[language]}</p>}
          <ScientificAssessment request={request} />
        </Fold>
        <Fold icon="verified_user" title={ar?"المخاطر الكيميائية والتفاعلات":"Chemical hazards and interactions"} count={unique.filter(([e])=>e.kind!=="identity").length}>
          {report.mixture && !request.approvedResult && <Fold title={ar?"مخاطر دمج المحلولين":"Mixture-specific hazards"}>
            <p>{report.mixture.narrative.hazards[language]}</p>
          </Fold>}
          {(["A","B"] as const).map(side => {
            const items = unique.filter(([e])=>e.solution===side && e.kind!=="identity");
            return <Fold key={side} title={t("solution")+" "+side} count={items.length}>
              {!items.length && <p>{t("noRetrievedEvidence")}</p>}
              {items.map(([e])=><p key={e.id}><EvidenceLink evidence={e}/> · <bdi>{e.excerpt}</bdi></p>)}
            </Fold>;
          })}
          {sections && sections.map(([key, ids]) => (
              <Fold key={key} title={t(key)} count={ids.length}>
                {ids.length ? <ul>{ids.map((id) => {
                  const item = byId.get(id);
                  return item && <li key={id}>{item.solution} · <EvidenceLink evidence={item} /></li>;
                })}</ul> : <p>{t("noAgentFlags")}</p>}
              </Fold>
            ))}
          <Fold title={ar?"احتياطات السلامة":"Safety precautions"}>{t("preliminaryCaution")}</Fold>
        </Fold>
        {report.calculation && <CalculationReport report={report.calculation} explanation={report.calculationExplanation} />}
        {waste && <WasteAssessmentSection assessment={{ ...waste, sources: [...wasteSources.values()] }} />}
        <Fold icon="info" title={ar?"القيود العلمية وعدم اليقين":"Scientific limitations and uncertainty"} count={report.gaps.length}>
          {report.mixture && !request.approvedResult && <p>{report.mixture.narrative.missing[language]}</p>}
          {report.gaps.length>0 && <Fold title={t("evidenceGaps")}>
            <ul>{report.gaps.map(({code,solution})=><li key={code+(solution??"")}>{solution && t("solution")+" "+solution+" · "}{t(gapLabels[code])}</li>)}</ul>
          </Fold>}
            {report.assessment && (
              <section>

                <ul>
                  {[...new Set(["substanceOnly", ...report.assessment.uncertainty] as const)]
                    .map((code) => <li key={code}>{t(code)}</li>)}
                </ul>
              </section>
            )}
        </Fold>
        </>
      }
      <Fold icon="search" title={t("retrievedEvidence")} count={unique.length + (report?.research?.records.length ?? 0)}>
        {report?.research?.records.map(r=><article key={r.url}>
          <a className="text-link" href={r.url} target="_blank" rel="noreferrer"><bdi>{r.title}</bdi></a>
          <p>{r.source && <bdi>{r.source} · </bdi>}{r.scope==="pair"
            ? (language==="ar"?"رصد في ملخص يخص المادتين. مدى انطباقه على العينتين غير متحقق منه.":"Pair observation from an abstract. Applicability to these samples is unverified.")
            : r.scope==="lead"
              ? (language==="ar"?"نتيجة بحث للمراجعة":"Literature search result for review")
              : (language==="ar"?"استرجاع مباشر لبيانات المادة":"Direct substance record")} · {r.side} · {r.retrievedAt}</p>
          <blockquote dir="auto">{r.excerpt}</blockquote>
        </article>)}
        {report?.mixture?.sources.filter(source=>!evidence.some(item=>item.url===source.url) && !report.research?.records.some(r=>r.url===source.url)).map(source=>
          <p key={source.url}><a className="text-link" href={source.url} target="_blank" rel="noreferrer">{source.title}</a></p>)}
        {evidence.length === 0 && <p className="muted">{t("noRetrievedEvidence")}</p>}
        {unique.map(([item,...aliases]) => (
          <Fold key={item.id} title={[item.source,item.solution, item.solution==="A"?request.input.a.name:request.input.b.name,item.title].join(" · ")}>
          <article id={"evidence-" + item.id}>
            {aliases.map(e=><span key={e.id} id={"evidence-"+e.id}/>)}
            <div className="small muted">{t("solution")} {item.solution} · <bdi>{item.source}</bdi></div>
            <EvidenceLink evidence={item} />
            <p>{t(item.kind==="identity"?"catalogMatches":item.kind==="hazard"?"hazards":"incompatibilities")}</p>
            {report?.scientificReport?.findings.filter(f=>[item,...aliases].some(e=>f.referenceIds.includes(e.id))).map(f=>
              <p key={f.code}>{findingContent(f.code,request,language)[language]}</p>)}
            {report?.assessment && <p className="small muted">{t("substanceOnly")}</p>}
            <p dir="auto">{item.excerpt}</p>
            <time className="small muted" dateTime={item.retrievedAt}>
              {new Date(item.retrievedAt).toLocaleString(document.documentElement.lang || undefined)}
            </time>
          </article></Fold>
        ))}
      </Fold>
    </section>
  );
}
