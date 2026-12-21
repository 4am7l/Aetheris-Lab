import { allowed, publicationDecision, baseClass, independentSource, keys, labels, mixtureFields, verdict, type Verdict } from "../../src/mixture";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { finalResultSchema, type PublicResult } from "../../src/domain";
import { publicationSourceSchema, scientificReferences, reviewInputSchema, type AdminRequestDetail, type ReviewDecision } from "../../src/review";
import { resultLabel } from "../../src/reviewText";
import type { ScientificSectionInput } from "../../src/scientificReport";
import { ScientificSectionEditor } from "./ScientificSectionEditor";
import { ReviewerSources } from "./ReviewerSources";
import { WasteAssessmentEditor } from "./WasteAssessmentEditor";
import { prepareScientificSections } from "./scientificText";
import { prepareWasteReview } from "./wasteText";
import { useAdminText as useText } from "./text";
import { useLanguage } from "../../src/text";
import type { AdminTextKey } from "./i18n";
import { wasteEvidence } from "../../src/wasteAssessment";
import { reviewFailure } from "./api";
import { Notice } from "../../src/ui";

type Draft = Record<"conditions" | "hazards" | "incompatibilities" | "storage" | "container" | "limitations", string>;
function prepareReport(request: AdminRequestDetail) {
  const proposal = request.report?.mixture;
  if (!proposal) return { selected: [], sections: [], fields: undefined };
  const sections = prepareScientificSections(request);
  const sources = new Set(proposal.sources.map(s => s.url));
  const ranked = [...request.evidence].sort((a,b) => Number(sources.has(b.url)) - Number(sources.has(a.url)));
  const selected = new Map<string, typeof ranked[number]>();
  for (const item of ranked) {
    const key = JSON.stringify([item.solution, item.url, item.kind, item.excerpt]);
    if (!selected.has(key)) selected.set(key,item);
    if (selected.size === 20) break;
  }
  const rows = [...selected.values()];
  const lines = (kind: "hazard" | "incompatibility") => rows.filter(e=>e.kind===kind)
    .slice(0,6).map(e=>e.solution+" · "+e.excerpt.replace(/\s+/g," ").trim()).join("\n");
  const fields: Draft = {
    conditions: request.input.conditions.trim().length <= 2500 ? request.input.conditions.trim() : "",
    hazards: lines("hazard"), incompatibilities: lines("incompatibility"),
    storage: proposal.narrative.action.en + "\n" + proposal.narrative.action.ar,
    container: "Container compatibility is unverified. Review material specifications.\nلم يُتحقق من توافق العبوة. راجع مواصفات مادتها.",
    limitations: "",
  };
  return { selected: rows.map(e=>e.id), sections, fields };
}

const fieldLabels = {
  conditions: "documentedConditions",
  hazards: "hazards",
  incompatibilities: "incompatibilities",
  storage: "storageAssessment",
  container: "containerAssessment",
  limitations: "limitations",
} as const;

export function ReviewForm({ request, busy, onSubmit, failure }: {
  failure?: unknown;
  request: AdminRequestDetail;
  busy: boolean;
  onSubmit: (body: unknown) => void;
}) {
  const t = useText();
  const lang = useLanguage();
  const incomplete = request.run?.provider === "autonomous-gemini" &&
    (request.run.status !== "completed" || !request.report?.autonomous);
  const [decision, setDecision] = useState<ReviewDecision>(incomplete ? "Needs More Information" : "Approved");
  const [notes, setNotes] = useState("");
  const proposal=request.report?.mixture;
  const [initial] = useState(() => prepareReport(request));
  const [fields, setFields] = useState<Draft>(initial.fields ?? {
    conditions: "", hazards: "", incompatibilities: "", storage: "", container: "", limitations: "",
  });
  const [choice,setChoice]=useState<Verdict>(proposal?.verdict??"insufficient");
  const [narrative,setNarrative]=useState(proposal?.narrative);
  const [confirmed,setConfirmed]=useState(false);
  const [legacy, setClassification] = useState<PublicResult["classification"]>("Insufficient information");
  const classification=proposal?baseClass[choice]:legacy;
  const [selected, setSelected] = useState<string[]>(initial.selected);
  const [externalSources, setExternalSources] = useState<{ title: string; url: string }[]>([]);
  const [scientificSections, setScientificSections] = useState<ScientificSectionInput[]>(initial.sections);
  const [wasteAssessment, setWasteAssessment] = useState(() => prepareWasteReview(request));
  const [attestation, setAttestation] = useState(false);
  const approval = decision === "Approved";

  const references = scientificReferences(request.evidence, request.report?.calculation);
  const known = [...references.values()].map(s => s.url);
  const validSources = externalSources.filter(s => publicationSourceSchema.safeParse(s).success);
  const independent = validSources.some(s => independentSource(s.url, [
    ...known, ...(proposal?.sources ?? []).map(e => e.url), ...(request.report?.research?.records ?? []).map(e => e.url),
  ]));
  const limited = !!request.report?.autonomous?.limited;
  const supported = (v: Verdict) => !!proposal && allowed(proposal, limited, v, independent);
  const preview = proposal && narrative ? publicationDecision(proposal, limited, choice, narrative, independent) : undefined;
  const fallback = preview ? !preview.supported : legacy !== "Insufficient information" && (!independent || limited);
  const waste = wasteEvidence(wasteAssessment, request.report?.wasteAssessment, selected, known);
  function validate() {
    const items = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);
    const base = { runId: request.run?.id, decision, notes };
    const parsed = reviewInputSchema.safeParse(approval ? {
      ...base,
      result: {
        ...fields, classification,
        ...(proposal?{mixture:{verdict:choice,narrative,confirmed}}:{eligibilityConfirmed:confirmed}),
        hazards: items(fields.hazards),
        incompatibilities: items(fields.incompatibilities),
        limitations: preview ? [preview.narrative.uncertainty[lang]] : items(fields.limitations),
        evidenceIds: selected, externalSources, attestation,
        ...(scientificSections.length ? { scientificSections } : {}),
        ...(wasteAssessment ? { wasteAssessment } : {}),
      },
    } : base);
    const errors = new Set<AdminTextKey>();
    if (approval) {
      if (!confirmed) errors.add(proposal ? "verifyMixture" : "eligibilityRequired");
      if (!selected.length && !validSources.length && !wasteAssessment.referenceIds.length &&
          !wasteAssessment.mixtureSources.some(s => publicationSourceSchema.safeParse(s).success) &&
          !scientificSections.some(s => s.referenceIds.length)) errors.add("referenceRequired");
      if (!waste.supported) errors.add("wasteMixtureEvidenceRequired");
    }
    for (const { path } of parsed.error?.issues ?? []) {
      if (path[0] === "notes") errors.add("notesRequired");
      else if (path[1] === "references") errors.add("referenceRequired");
      else if (path[1] === "eligibilityConfirmed") errors.add("eligibilityRequired");
      else if (path[1] === "storage") errors.add("storageRequired");
      else if (path[1] === "container") errors.add("containerRequired");
      else if (path[2] === "classifications") errors.add("classificationRequired");
      else if (path[0] === "runId") errors.add("checkRun");
      else if (path.includes("mixtureSources") || path.includes("externalSources")) errors.add("checkSource");
      else if (path[2] === "confirmed") errors.add("verifyMixture");
      else if (path[1] === "attestation") errors.add("verifyReport");
      else if (path[1] === "wasteAssessment") errors.add(path[2] === "attestation" ? "verifyWaste" : "checkWaste");
      else if (path[1] === "scientificSections") errors.add("checkSections");
      else if (path[1] === "evidenceIds") errors.add("checkEvidence");
      else if (path.length > 1 || path[0] !== "result") errors.add("checkText");
    }
    if (!parsed.success && !errors.size) errors.add("reviewRejected");
    return { parsed, errors: [...errors] };
  }
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (failure) form.current?.querySelectorAll("details").forEach(panel => { panel.open = true; });
  }, [failure]);
  const {parsed, errors: issues} = validate();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !request.run) return;
    if (parsed.success && !issues.length) onSubmit(parsed.data);
  }

  return (
    <section className="panel admin-section">
      <h2 id="review-decision">{t("reviewDecision")}</h2>
      {request.report?.autonomous?.limited && <Notice kind="warning">{lang === "ar"
        ? "توجد ثغرات في الأدلة. يقتصر النشر على نتيجة «معلومات غير كافية»."
        : "Evidence gaps limit publication to an Insufficient information result."}</Notice>}
      <form ref={form} onInvalidCapture={event => {
        for (const panel of event.currentTarget.querySelectorAll("details")) panel.open = true;
      }} onSubmit={submit} className="admin-form">
        <fieldset className="request-fields admin-form" disabled={busy}>
          <TextField select fullWidth label={t("reviewDecision")} value={decision}
            onChange={(event) => { setDecision(event.target.value as ReviewDecision); }}>
            <MenuItem disabled={incomplete} value="Approved">{t("approveAction")}</MenuItem>
            <MenuItem value="Rejected">{t("rejectAction")}</MenuItem>
            <MenuItem value="Needs More Information">{t("moreInfoAction")}</MenuItem>
          </TextField>
          <TextField required fullWidth multiline label={t("reviewerNotes")} value={notes}
            slotProps={{ htmlInput: { maxLength: 2500 } }}
            onChange={(event) => setNotes(event.target.value)} />
          {approval && (
            <>
              <p className="muted">{t("publicationText")}</p>
              {proposal && narrative ? <>
                <TextField select fullWidth label={t("resultClassification")} value={choice}
                  onChange={e=>{setChoice(e.target.value as Verdict);setConfirmed(false);}}>
                  {verdict.options.map(v=><MenuItem key={v} disabled={!supported(v)} value={v}>{labels[v][lang==="ar"?1:0]}</MenuItem>)}
                </TextField>
                <p>{lang==="ar"?"يجب توثيق أي استنتاج أقوى بمصدر مستقل يخص التركيبتين في قسم المراجع أدناه. النصوص باللغتين اختيارية.":"For a stronger claim, add an independent formulation-specific reference below. Either language may be left blank."}</p>

                <div className="mixture-edit">{keys.map(key=><div key={key}>
                  {(["en","ar"] as const).map(l=><label key={l}>{mixtureFields[key][lang==="ar"?1:0]} · {l==="ar"?"العربية":"English"}
                    <textarea rows={3} maxLength={1500} dir={l==="ar"?"rtl":"ltr"} lang={l}
                      value={narrative[key][l]} onChange={event=>{
                        setNarrative({...narrative,[key]:{...narrative[key],[l]:event.target.value}});
                        setConfirmed(false);
                      }}/>
                  </label>)}
                </div>)}</div>
                <FormControlLabel control={<Checkbox checked={confirmed} onChange={(_,v)=>setConfirmed(v)}/>}
                  label={lang==="ar"?"راجعت نتيجة الدمج وتحققت من انطباق الأدلة على المادتين والظروف المحددة.":"I verified the joint assessment against the cited evidence and submitted conditions."}/>
              </> : <TextField select fullWidth label={t("resultClassification")} value={classification}
                onChange={(event) => setClassification(event.target.value as PublicResult["classification"])}>
                {finalResultSchema.shape.classification.options.filter(option =>
                  !request.report?.autonomous?.limited || option === "Insufficient information").map((option) => (
                  <MenuItem key={option} value={option}>{t(resultLabel[option])}</MenuItem>
                ))}
              </TextField>}
              {Object.entries(fields).filter(([name])=>!proposal || name!=="limitations").map(([name, value]) => {
                const key = name as keyof Draft;
                const list = key === "hazards" || key === "incompatibilities" || key === "limitations";
                return <TextField key={name} fullWidth multiline label={proposal && key==="hazards" ? (lang==="ar"?"مخاطر المواد المنفردة":"Individual substance hazards") : t(fieldLabels[key])} value={value}
                  required={key === "storage" || key === "container"}
                  helperText={list ? t("lineItems")
                    : (key === "storage" || key === "container") ? t("adminNotAssessed") : undefined}
                  slotProps={{ htmlInput: { maxLength: list ? 6000 : 2500 } }}
                  onChange={(event) => setFields((current) => ({ ...current, [key]: event.target.value }))} />;
              })}
              <p className="muted">{t("publicationSource")}</p>
              {request.evidence.length > 0 && (
                <fieldset className="request-fields admin-choices">
                  <legend>{t("evidenceSelection")}</legend>
                  {request.evidence.map((item) => (
                    <FormControlLabel key={item.id} label={<bdi>{item.solution} · {item.title}</bdi>}
                      control={<Checkbox disabled={selected.length >= 20 && !selected.includes(item.id)} checked={selected.includes(item.id)} onChange={(_, checked) => {
                        setWasteAssessment(current => ({ ...current, attestation: false }));
                        setSelected((current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id));}
                      } />} />
                  ))}
                </fieldset>
              )}
              {fallback && <Notice kind="warning">{t("unsupportedDecision")}</Notice>}
              {!fallback && preview?.omitted && <Notice kind="warning">{t("omittedEdits")}</Notice>}
              <ReviewerSources sources={externalSources} onChange={sources => { setExternalSources(sources); if (proposal) setConfirmed(false); }} />
              <ScientificSectionEditor request={request} sections={scientificSections} onChange={setScientificSections} />
              {wasteAssessment && <WasteAssessmentEditor request={request} publicationSources={validSources} supported={waste.supported} value={wasteAssessment} onChange={setWasteAssessment} />}
              {!proposal && <FormControlLabel label={t("verifyEligibility")}
                control={<Checkbox checked={confirmed} onChange={(_,checked)=>setConfirmed(checked)} />} />}
              <FormControlLabel label={t("reviewAttestation")}
                control={<Checkbox checked={attestation} onChange={(_, checked) => setAttestation(checked)} />} />
            </>
          )}
          {issues.length > 0 ? <Notice kind="error"><ul id="review-errors" aria-live="polite">{issues.map(key =>
            <li key={key}>{t(key)}</li>)}</ul></Notice> : failure ? <Notice kind="error">{t(reviewFailure(failure))}</Notice> : null}
          <div className="review-submit">
            <Button type="submit" variant="contained" disabled={busy || issues.length > 0} aria-describedby="review-errors">
              {busy ? t("loading") : t(approval ? "publishConfirm" : "saveDecision")}
            </Button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
