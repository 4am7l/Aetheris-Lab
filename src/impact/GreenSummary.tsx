import { Fold } from "../components/Assessment";
import { useState } from "react";
import { Button } from "@mui/material";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "../text";
import { type LabApi, words } from "./client";
import { FormError } from "./Inputs";
import { total, type GreenValues, type GreenRecord, type GreenDetail } from "./green";
import { MetricCards } from "./Statistics";

function useLabels(){
  const lang=useLanguage();
  const t=(en:string,ar:string)=>words(lang,en,ar);
  const format=(n:number|null,u:string)=>n===null?"—":new Intl.NumberFormat(lang,{maximumSignificantDigits:6}).format(n)+" "+u;
  return {t,format};
}
function Figures({data,count}:{data:GreenValues;count?:number}){
  const {t,format}=useLabels();
  return <MetricCards items={[
    {title:t("Estimated savings","الوفر التقديري"),value:format(data.cost,"JOD")},
    {title:t("Waste avoided","النفايات المتجنبة"),value:format(data.liters,"L")},
    {title:t("Avoided emissions","الانبعاثات المتجنبة"),value:format(data.carbon,"kg CO₂e")},
    count===undefined?{title:t("Material value","قيمة المواد"),value:format(data.material,"JOD")}:
    {title:t("Assessments","التقييمات"),value:count}
  ]}/>;
}
export function GreenTotals({rows}:{rows:GreenRecord[]}){
  const {t,format}=useLabels();
  const confirmed=rows.filter(r=>r.action);
  const months=[...new Set(rows.map(r=>r.date.slice(0,7)))].sort().reverse();
  return <>
    <h3>{t("User-confirmed prevention · estimated impact","منع الهدر بتأكيد المستخدم · أثر تقديري")}</h3>
    <Figures data={total(confirmed)} count={confirmed.length}/>
    <h3>{t("Potential if all inputs were preserved","الأثر المحتمل عند الحفاظ على جميع المدخلات")}</h3>
    <Figures data={total(rows)} count={rows.length}/>
    <p className="muted">{t("Assessments with a price estimate","تقييمات بتقدير سعري")} · <bdi>{rows.filter(r=>r.cost!==null).length}/{rows.length}</bdi>
    {" · "}{t("With applicable carbon factors","بعوامل كربونية منطبقة")} · <bdi>{rows.filter(r=>r.carbon!==null).length}/{rows.length}</bdi></p>
    {rows.length>0 && rows.every(r=>r.carbon===null)&&<p>{t("No measured volume with a confirmed match to a guide formulation and concentration.","لا يوجد حجم مقاس بتركيبة وتركيز مطابقين للدليل بشكل مؤكد.")}</p>}
    <p>{t("Potential includes confirmed actions. Do not add the two. Estimates cover known inputs only. A dash means no applicable data. These figures are separate from audited outcomes.",
    "يشمل المحتمل الحالات المؤكدة فلا تجمعهما. التقدير للمدخلات القابلة للحساب فقط. تشير الشرطة إلى غياب بيانات مناسبة. تبقى هذه القيم منفصلة عن النتائج المدققة.")}</p>
    <details className="impact-details" open><summary>{t("Environmental history by assessment month","سجل الأثر البيئي حسب شهر التقييم")}</summary>
    {!months.length?<p>{t("No assessments in this selection.","لا توجد تقييمات ضمن هذا النطاق.")}</p>:
    <div style={{overflowX:"auto"}}><table style={{width:"100%",textAlign:"start",borderSpacing:"1rem .6rem"}}>
    <thead><tr>{[t("Month","الشهر"),t("Scope","النطاق"),t("Count","العدد"),"JOD","L","kg CO₂e"].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{months.map(m=>[rows,confirmed].map((set,i)=>{
      const group=set.filter(r=>r.date.startsWith(m));
      const values=total(group);
      return <tr key={m+i} style={{textAlign:"center"}}><td>{m}</td><td>{i?t("Confirmed","مؤكد"):t("Potential","محتمل")}</td><td>{group.length}</td>
      {[values.cost,values.liters,values.carbon].map((v,j)=><td key={j}>{format(v,"")}</td>)}</tr>;
    }))}</tbody></table></div>}</details>
  </>;
}

export function GreenSummary({id,api,owner=false}:{id:string;api:LabApi;owner?:boolean}){
  const {t,format}=useLabels();
  const [choice,setChoice]=useState("");
  const client=useQueryClient();
  const key=["green",id,owner];
  const path="/green/"+id;
  const query=useQuery({queryKey:key,queryFn:({signal})=>api<GreenDetail>(path,undefined,signal),gcTime:0,retry:false,refetchInterval:30000});
  const save=useMutation({mutationFn:()=>api<GreenDetail>(path,{action:choice,confirmed:true}),
    onSuccess:data=>{client.setQueryData(key,data);void client.invalidateQueries({queryKey:["personal-impact"]});}});
  const d=Array.isArray(query.data?.lines)?query.data:undefined;
  return <section className="panel impact-panel">
    <h2>{t("Sustainability · hypothetical prevention","الاستدامة · تقدير افتراضي لمنع الهدر")}</h2>
    <FormError error={query.error||save.error}/>
    {query.isPending&&<p role="status">{t("Calculating…","جارٍ الحساب…")}</p>}
    {d&&<>
      <Figures data={d}/>
      {d.disposalCost!=null && <p>{t("Modeled disposal included in potential savings","تكلفة التخلص المقدرة المشمولة في الوفر المحتمل")} · <bdi>{format(d.disposalCost,"JOD")}</bdi></p>}
      {d.lines.some(l=>l.liters===null || l.volumeOnly)&&<p>{t("Full-volume confirmation requires measured liquid volumes for both inputs.","يتطلب تأكيد الحفاظ على الكميتين حجمًا مقاسًا لكل سائل.")}</p>}
      <p>{d.incompatible?t("Keeping incompatible inputs separate may preserve stock and avoid hazardous mixed waste.","قد يحافظ فصل المواد غير المتوافقة على المخزون ويجنب تكوين نفايات مختلطة خطرة."):
      t("Avoiding an unnecessary mixture may preserve materials and reduce waste treatment.","قد يسهم تجنّب الخلط غير الضروري في حفظ المواد وتقليل معالجة النفايات.")} {t("No mixing or savings assumed. This is not safety clearance.","لا يفترض التقدير حدوث خلط أو وفر فعلي، ولا يمنح تصريحًا بالخلط.")}</p>
      {d.partial&&<div role="note"><strong>{t("Partial estimates","تقديرات جزئية")}</strong>
      {d.lines.map(l=><div key={l.side}>{l.volumeOnly?l.side+t(" · Physical state unconfirmed."," · الحالة الفيزيائية غير مؤكدة."):l.liters===null?l.side+t(" · Measured liquid volume missing."," · ينقص حجم السائل المقاس."):
        l.comparison?l.side+t(" · Imported comparison only. Excluded from savings."," · سعر مستورد للمقارنة فقط ولا يدخل في الوفورات."):
        l.cost===null?l.side+t(" · No matching formulation or price. Volume only."," · لا توجد تركيبة أو تسعيرة مطابقة. احتُسب الحجم فقط."):
        !l.matched?l.side+t(" · Guide price scenario only. Concentration or formulation is unconfirmed for carbon."," · تقدير سعري فقط. التركيز أو التركيبة غير مؤكدة لحساب الكربون."):""}</div>)}</div>}
      <Fold icon="science" title={t("Prices, assumptions and calculations","الأسعار والافتراضات وطريقة الحساب")}>
      {d.lines.map(l=><div key={l.side}><h4>{l.side} · <bdi>{l.name}</bdi> · {format(l.liters,"L")}</h4>
      {l.comparison && l.source && <p><a href={l.source} target="_blank" rel="noreferrer">{t("Imported retail comparison, excluding shipping and customs","سعر تجزئة مستورد للمقارنة، دون الشحن والجمارك")}</a> · {format(l.rate!,"JOD/L")} · {format(l.material,"JOD")}</p>}
      {!l.comparison && l.rate!==undefined&&<>
        {!l.matched && <p>{t("Illustrative price for the guide formulation only. The submitted concentration or grade has not been matched.","سعر استرشادي لتركيبة الدليل فقط. لم تُثبت مطابقة التركيز أو الدرجة المدخلة.")}</p>}
        <p>{t("Guide concentration and provisional waste category","تركيز الدليل وتصنيف النفايات الأولي")} · {l.strength} · {l.waste}</p>
        <p>{l.source?<a href={l.source} target="_blank" rel="noreferrer">{t("Jordan retail proxy","سعر تجزئة أردني استرشادي")} · {l.source.includes("abchemjo")?"12.60 JOD / 2.5 L":"3.50 JOD / 1 L"}</a>:t("Material estimate from combined guide rate","قيمة المادة المقدرة من سعر الدليل الإجمالي")+" ("+format(l.guide!,"JOD/L")+")"} · {format(l.rate,"JOD/L")} + {format(l.disposal!,"JOD/L")} {t("disposal","للتخلص")} · {format(l.cost,"JOD")}</p>
        {l.factor!==undefined&&<p>{format(l.factor,"kg CO₂e/L")} × {format(l.liters,"L")} = {format(l.carbon,"kg CO₂e")}</p>}
      </>}</div>)}
      <p>{t("Scenario assumes all documented liquid would be discarded and replaced. Sum liters × (purchase + disposal). Carbon uses only matched guide factors. Guide rates are provisional. Without retail pricing, material is the combined rate less modeled disposal.",
      "يفترض السيناريو التخلص من كامل حجم السوائل الموثق واستبداله. نجمع حاصل ضرب اللترات في مجموع سعري الشراء والتخلص. الكربون لعوامل الدليل المطابقة فقط. قيم الدليل تقديرية. عند غياب سعر التجزئة تُقدّر قيمة المادة بطرح تكلفة التخلص المفترضة من سعر الدليل الإجمالي.")}</p>
      <p><a href="https://jfranews.com.jo/article/383034" target="_blank" rel="noreferrer">{t("Historical Jordan fee scenario","سيناريو الرسوم الأردنية التاريخية")}</a> · {t("296 JOD/t organic, 173 inorganic liquid. Water-equivalent 1 kg/L for comparison only, not actual density or a current quote.","296 دينارًا للطن العضوي و173 للسائل غير العضوي. مكافئ مائي 1 كغ/لتر للمقارنة فقط، وليس كثافة فعلية أو عرض سعر حاليًا.")}</p>
      </Fold>
      {d.action?<p role="status"><strong>{d.action==="reused"?t("Safe reuse confirmed by user","أكد المستخدم إعادة الاستخدام الآمن"):t("Waste prevention confirmed by user","أكد المستخدم منع الهدر")}</strong> · {t("Values remain estimates.","تبقى القيم تقديرية.")}</p>:
      owner&&d.approved&&d.lines.every(l=>l.liters && !l.volumeOnly)&&<fieldset className="impact-details">
        <legend>{t("Optional confirmation of a past action","تأكيد اختياري لإجراء سابق")}</legend>
        <p>{t("Only confirm if you actually prevented disposal of both full quantities. Never mix to confirm. Each assessment counts once.","أكد فقط إن تجنبت فعليًا التخلص من كامل الكميتين. لا تخلط للتأكيد. يُحتسب التقييم مرة واحدة.")}</p>
        {["prevented","reused"].map(a=><p key={a}><label><input type="radio" name={"action-"+id} checked={choice===a} onChange={()=>setChoice(a)}/>
        {a==="prevented"?t("I kept both quantities separate and preserved them.","أبقيت الكميتين منفصلتين وحافظت عليهما."):t("I safely reused both under approved procedures.","أعدت استخدام الكميتين بأمان وفق الإجراءات المعتمدة.")}</label></p>)}
        <Button variant="contained" disabled={!choice||save.isPending} onClick={()=>save.mutate()}>{t("Confirm completed action","تأكيد الإجراء المنجز")}</Button>
      </fieldset>}
    </>}
  </section>;
}
