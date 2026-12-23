import { Fold } from "../../src/components/Assessment";
import { useQuery } from "@tanstack/react-query";
import { useLanguage } from "../../src/text";
import { adminActivity } from "./api";

const labels: Record<string, string> = {
  switching_model: "جارٍ تبديل النموذج", progress_saved: "حُفظ التقدم", waiting_for_provider: "بانتظار توفر المزوّد",
  temporary_ai_interruption: "انقطاع مؤقت في خدمة الذكاء الاصطناعي", retrying_ai_request: "إعادة محاولة الاتصال بالمزود",
  switching_to_backup_provider: "التحويل إلى مزود احتياطي", continuing_assessment: "متابعة التقييم",
  all_providers_temporarily_unavailable: "جميع المزودين غير متاحين مؤقتًا",
  recovery_budget_exhausted: "نفدت محاولات الاسترداد المتاحة",
  running: "قيد التنفيذ", interrupted: "انقطع التنفيذ", failed: "فشل", success: "نجح", empty: "لا نتائج",
  cached: "من الذاكرة المؤقتة", ambiguous: "ملتبس", awaiting_human_review: "بانتظار المراجعة البشرية",
  inspect: "فحص المدخلات", calculate: "الحساب", normalize: "توحيد الوحدات", reference: "مرجع محلي",
  pubchemProperties: "الخواص الفيزيائية والكيميائية من PubChem",
  finish: "إنهاء الفحص", pubchemIdentity: "تحديد الهوية عبر PubChem", pubchemSafety: "بيانات السلامة من PubChem",
  niosh: "بيانات CDC", nioshViaPubchem: "بيانات NIOSH عبر PubChem", plan_validated: "التحقق من الخطة",
  tool_started: "بدء الأداة", tool_finished: "انتهاء الأداة", checkpoint_saved: "حفظ التقدم",
  human_review_required: "يلزم تقييم بشري", evidence_validated: "التحقق من الأدلة", plan_revised: "تعديل الخطة",
  execution_interrupted: "انقطاع التنفيذ", run_created: "إنشاء المهمة", model_reserved: "حجز طلب للنموذج",
  http_reserved: "حجز طلب خارجي", execution_terminated: "انتهاء التنفيذ", scientific_validation_required: "يلزم تحقق علمي",
  identity_unresolved: "الهوية غير محسومة", unsupported_calculation: "حساب غير مدعوم", missing_measurements: "قياسات ناقصة",
  insufficient_evidence: "الأدلة غير كافية", source_failed: "تعذر الوصول للمصدر", dependency_unavailable: "متطلب غير متاح",
  planning_started: "بدء التخطيط", plan_generated: "إنشاء الخطة", goal_received: "استلام الهدف",
  step_started: "بدء خطوة", step_completed: "اكتمال خطوة", step_failed: "فشل خطوة", evidence_gap: "نقص في الأدلة",
  evaluation_started: "بدء التقييم", replanning_started: "بدء إعادة التخطيط", replanning_requested: "طلب إعادة التخطيط",
  revision_generated: "إنشاء تعديل", revision_validated: "التحقق من التعديل", revision_rejected: "رفض التعديل",
  execution_resumed: "استئناف التنفيذ", lease_expired: "انتهاء المهلة", none: "لا بحث", occupational: "مهني",
  insufficient: "نقص الأدلة", scope: "توسيع البحث", source_unavailable: "تعذّر الوصول للمصدر",
  hazard_observed: "رصد خطر", dependency: "متطلب ناقص", plan_rejected: "رفض الخطة",
  budget_exhausted: "نفاد الموارد", replanning_budget_exhausted: "نفاد محاولات تعديل الخطة",
  "Pending Review": "بانتظار المراجعة", Approved: "معتمد", Rejected: "مرفوض", Analyzing: "قيد التحليل",
  "Needs More Information": "يلزم المزيد من المعلومات",
};

export function AgentActivity({ id }: { id: string }) {
  const lang = useLanguage();
  const t = (en: string, ar: string) => lang === "ar" ? ar : en;
  const label = (key: string) => lang === "ar" && labels[key] || key.replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\bai\b/g, "AI");
  const date = (value: number | string) => new Date(value).toLocaleString(lang);
  const query = useQuery({
    queryKey: ["admin", "activity", id], queryFn: ({ signal }) => adminActivity(id, signal),
    refetchInterval: ({ state }) => !state.error && state.data?.status === "running" ? 10_000 : false,
    gcTime: 0, retry: false,
  });
  const data = query.data;
  return <section className="panel admin-section agent-activity">
    <Fold icon="construction" title={t("Autonomous agent activity", "نشاط الوكيل المستقل")} count={data?.events.length}>
    {query.isPending && <p role="status">{t("Loading activity…", "جارٍ تحميل النشاط…")}</p>}
    {query.isError && <p role="alert">{t("Activity unavailable", "النشاط غير متاح")}{" "}
      <button type="button" className="text-link" onClick={() => void query.refetch()}>{t("Retry", "إعادة المحاولة")}</button></p>}
    {data && <>
      <strong>{label(data.status)} · {label(data.review)}</strong>
      <p>{date(data.started)} {data.finished && " – " + date(data.finished)}</p>
      {data.review === "Pending Review" && <p>{t("An authenticated reviewer must decide before publication.",
        "يلزم قرار مراجع مسجّل الدخول قبل النشر.")}</p>}
      {data.status === "interrupted" && <p role="alert">{t("Incomplete execution. Pending actions were not replayed.",
        "التنفيذ غير مكتمل. لم تُكرر الإجراءات المعلقة.")}</p>}
      {data.pending && <p>{t("Unconfirmed", "غير مؤكد")} · {label(data.pending)}</p>}
      <p>{t("Saved evidence entries", "عناصر الأدلة المحفوظة")} · {data.evidence.length}</p>
      {data.persistencePending && <p role="alert">{t("Final draft storage is unconfirmed. Check the saved execution before retrying.",
        "لم يتأكد حفظ المسودة النهائية. راجع التنفيذ المحفوظ قبل إعادة المحاولة.")}</p>}
      {data.responseIssue && <p role="status">
        {data.responseStage === "joint" ? t("Joint assessment", "التقييم المشترك") : t("Tool selection", "اختيار الأداة")} · {({
          truncated: t("Output token limit reached", "بلغ الرد حد الرموز"),
          malformed: t("Malformed function call", "استدعاء دالة غير صالح"),
          incomplete: t("Missing model content", "محتوى الرد مفقود"),
          schema: t("Invalid response structure", "بنية الرد غير صالحة"),
          arguments: t("Missing call or invalid arguments", "استدعاء مفقود أو معاملات غير صالحة"),
          finishReason: t("Provider stopped generation", "أوقف المزود التوليد"),
        })[data.responseIssue]}
      </p>}
      {data.correctionUsed && <p>{t("One correction scheduled", "جرت جدولة تصحيح واحد")}</p>}
      {data.failure && <p>{data.failure === "BUDGET" ? t("Execution budget exhausted", "نفدت ميزانية التنفيذ")
        : data.failure === "AI_INVALID_RESPONSE" ? t("Invalid model response. Automatic recovery stopped.", "رد النموذج غير صالح. توقف الاسترداد التلقائي.") : data.failure}</p>}
      {data.limitations.map((value, i) => <p key={i}>{label(value)}</p>)}
      {data.initial && <Fold title={t("Initial plan", "الخطة الأولية")}>
        {data.initial.plan.steps.map(s => <p key={s.id}>{s.id} · {label(s.capability)} · {s.input}</p>)}</Fold>}
      {data.plan && <Fold title={t("Current plan", "الخطة الحالية")}>
        {data.plan.steps.map(s => <p key={s.id}>{s.id} · {label(s.capability)} · {s.input} · {
          data.completed.includes(s.id) ? t("Complete", "مكتملة") : t("Pending", "معلقة")}</p>)}
        {data.research && <p>A · {label(data.research.a)} / B · {label(data.research.b)}</p>}</Fold>}
      <Fold title={t("Revisions and recovery","التعديلات والاسترداد")} count={data.revisions.length}>{data.revisions.map(r => <p key={r.id}>{t("Revision", "تعديل")} {r.id} · {label(r.trigger)} → {label(r.change.require)} · {r.change.input}</p>)}
      </Fold><Fold title={t("Tool results", "نتائج الأدوات")} count={data.receipts.length}>
      {!data.receipts.length && <p>{t("No completed operations", "لا عمليات مكتملة")}</p>}
      {data.receipts.map((r, i) => <div className="activity-entry" key={i}>
        <strong>{label(r.name)} · {r.input} · {label(r.outcome)}</strong>
        <p>{r.name === "nioshViaPubchem" ? t("Fallback", "مصدر بديل") : r.kind === "local-reference"
          ? t("Local reference", "مرجع محلي") : r.kind === "deterministic" ? t("Deterministic", "حتمي") : r.source}
          {" · "}{date(r.finished)}</p>
        {r.exchanges.map((e, j) => <span key={j}>{e.origin} {e.cached ? label("cached") :
          e.status ? t("External response", "استجابة خارجية") : t("No response", "دون استجابة")} {e.status} </span>)}
        {data.evidence.filter(e => r.evidence.includes(e.id)).map(e =>
          <p key={e.id}><a className="text-link" href={e.url} target="_blank" rel="noreferrer">{e.source} · <bdi>{e.title}</bdi></a></p>)}
      </div>)}
      </Fold>
      <Fold title={t("Model and provider activity","نشاط النماذج والمزودين")}>
        {data.events.filter(e=>e.provider).map(e=><p key={e.sequence}>{date(e.time)} · {e.provider} / {e.model} · {label(e.kind)}</p>)}
      </Fold>
      <Fold title={t("Usage","الاستهلاك")}><p>{t("AI attempts", "محاولات الذكاء الاصطناعي")} {data.usage.calls ?? 0} · HTTP {data.usage.requests ?? 0} · {t("Functions", "الدوال")} {data.usage.functions ?? 0}
        {" · "}{t("Tokens", "الرموز")} {data.usage.tokens ?? 0}{data.usage.uncertain && " + ?"}</p>
      </Fold><Fold title={t("Recent events", "الأحداث الأخيرة")}>
        <ol>{data.events.map(e => <li key={e.sequence}><time dateTime={e.time}>{date(e.time)}</time>
          {" · "}{label(e.kind)} {e.provider && <bdi>{e.provider} / {e.model}</bdi>} {e.tool && label(e.tool)} {e.outcome && label(e.outcome)}</li>)}</ol>
      </Fold>
    </>}
  </Fold></section>;
}
