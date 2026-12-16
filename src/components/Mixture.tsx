import { keys, labels, mixtureFields, type Mixture } from "../mixture";
import { useLanguage } from "../text";
import { Notice } from "../ui";
import { Fold } from "./Assessment";
import "./mixture.css";

export function MixtureSummary({ data, draft=false, archived=false }: {data:Mixture;draft?:boolean;archived?:boolean}) {
  const lang=useLanguage();
  const ar=lang==="ar";
  const i=ar?1:0;
  const strength={
    reviewed:["Reviewer-supplied pair evidence","دليل خاص بالمزيج من المراجع"],
    interaction:["Qualitative interaction evidence","دليل نوعي على التفاعل"],
    model:["Calculation scope only","نطاق الحساب فقط"],
    insufficient:["No validated pair evidence","لا يوجد دليل متحقق منه للمزيج"],
  };
  return <section className="mixture-summary">
    <div className="mixture-heading">
      {!archived && <h2>{ar?"نتيجة دمج المحلولين":"Mixture Assessment Result"}</h2>}
      <span>{draft?(ar?"مقترح للمراجعة":"Proposed for review"):(ar?"اعتمده المراجع":"Reviewer approved")}</span>
    </div>
    <h3>{labels[data.verdict][i]}</h3>
    <p>{data.narrative.outcome[lang]}</p>
    <Notice kind="warning"><strong>{mixtureFields.hazards[i]}</strong>
      <p>{data.narrative.hazards[lang]}</p>
      <strong>{mixtureFields.action[i]} · {data.narrative.action[lang]}</strong>
    </Notice>
    <p><strong>{ar?"كفاية الأدلة":"Evidence sufficiency"}</strong> · {strength[data.support][i]}</p>
    <p>{data.narrative.uncertainty[lang]}</p>
  </section>;
}

export function JointDetails({data}:{data:Mixture}) {
  const lang=useLanguage();
  const ar=lang==="ar";
  return <>
    {(["A","B"] as const).map(side=>{
      const id=data.identities.find(d=>d.side===side);
      return <Fold key={side} title={ar?"تحليل المحلول "+side:"Solution "+side+" analysis"} icon="science" count={id?.formula}>
        {id?<p dir="auto"><bdi>{id.name} · {id.formula} · CID {id.cid}</bdi></p>:
          <p>{ar?"لم تُؤكّد الهوية المرجعية.":"Reference identity unresolved."}</p>}
      </Fold>;
    })}
    <Fold title={ar?"التحليل العلمي المشترك":"Joint scientific analysis"} icon="assignment">
      <p>{ar?"الهويات مرجعية. الكميات والتركيز والظروف واردة من مقدم الطلب وليست قياسات مستقلة.":"Identities are reference matches. Quantities, concentrations and conditions come from the submission and were not independently measured."}</p>
      {keys.filter(key=>key==="explanation"||key==="missing").map(key=>
        <div key={key}><strong>{mixtureFields[key][ar?1:0]}</strong><p>{data.narrative[key][lang]}</p></div>)}
      {data.sources.map(s=><p key={s.url}><a className="text-link" href={s.url} target="_blank" rel="noreferrer">{s.title}</a></p>)}
    </Fold>
  </>;
}
