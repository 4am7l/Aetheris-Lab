import { labels, type Mixture } from "../mixture";
import { useLanguage } from "../text";
import { Notice } from "../ui";
import { Fold } from "./Assessment";
import "./mixture.css";

export function MixtureSummary({ data, draft=false, archived=false }: {data:Mixture;draft?:boolean;archived?:boolean}) {
  const lang=useLanguage();
  const ar=lang==="ar";
  const i=ar?1:0;
  return <section className="mixture-summary">
    <div className="mixture-heading">
      {!archived && <h2>{ar?"النتيجة المتوقعة لدمج المحلولين":"Expected Mixture Outcome"}</h2>}
      <span>{labels[data.verdict][i]}{draft && (ar?" · مقترح":" · Proposed")}</span>
    </div>
    <p dir="auto">{data.narrative.outcome[lang]}</p>
    <Notice kind="warning">{data.narrative.action[lang]}</Notice>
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
  </>;
}
