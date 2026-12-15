import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { useState, type FormEvent } from "react";
import { finalResultSchema, type PublicResult } from "../../src/domain";
import { needsWasteReview, reviewInputSchema, type AdminRequestDetail, type ReviewDecision } from "../../src/review";
import { resultLabel } from "../../src/reviewText";
import type { ScientificSectionInput } from "../../src/scientificReport";
import { ScientificSectionEditor } from "./ScientificSectionEditor";
import { ReviewerSources } from "./ReviewerSources";
import { WasteAssessmentEditor } from "./WasteAssessmentEditor";
import { prepareWasteReview } from "./wasteText";
import { useAdminText as useText } from "./text";
import { useLanguage } from "../../src/text";
import type { AdminTextKey } from "./i18n";
import { supportedWasteSelection } from "../../src/wasteAssessment";
import { AdminError } from "./api";
import { Notice } from "../../src/ui";

type Draft = Record<"conditions" | "hazards" | "incompatibilities" | "storage" | "container" | "limitations", string>;
const fieldLabels = {
  conditions: "documentedConditions",
  hazards: "hazards",
  incompatibilities: "incompatibilities",
  storage: "storageAssessment",
  container: "containerAssessment",
  limitations: "limitations",
} as const;

export function reviewFailure(error: unknown): AdminTextKey {
  if (!(error instanceof AdminError)) return "reviewNetwork";
  if (error.status === 401 || error.status === 403) return "reviewSession";
  if (error.status === 413) return "reviewLarge";
  switch (error.code) {
    case "INVALID_EVIDENCE": return "checkEvidence";
    case "INCOMPLETE": return "checkRun";
    case "STALE_REVIEW": return "adminStale";
    case "MIXTURE_EVIDENCE_REQUIRED": return "mixtureSourceRequired";
    case "WASTE_MIXTURE_EVIDENCE_REQUIRED": return "wasteMixtureEvidenceRequired";
    case "WASTE_REVIEW_REQUIRED": return "verifyWaste";
    case "INVALID_REVIEW": return "reviewRejected";
    default: return error.status === 409 ? "adminStale" : "reviewNetwork";
  }
}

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
  const [fields, setFields] = useState<Draft>({
    conditions: "", hazards: "", incompatibilities: "", storage: "", container: "", limitations: "",
  });
  const [classification, setClassification] = useState<PublicResult["classification"]>("Insufficient information");
  const [selected, setSelected] = useState<string[]>([]);
  const [externalSources, setExternalSources] = useState<{ title: string; url: string }[]>([]);
  const [scientificSections, setScientificSections] = useState<ScientificSectionInput[]>([]);
  const [wasteAssessment, setWasteAssessment] = useState(() => needsWasteReview(request.input, request.report)
    ? prepareWasteReview(request) : undefined);
  const [attestation, setAttestation] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const approval = decision === "Approved";

  function validate() {
    const items = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);
    const base = { runId: request.run?.id, decision, notes };
    const parsed = reviewInputSchema.safeParse(approval ? {
      ...base,
      result: {
        ...fields, classification,
        hazards: items(fields.hazards),
        incompatibilities: items(fields.incompatibilities),
        limitations: items(fields.limitations),
        evidenceIds: selected, externalSources, attestation,
        ...(scientificSections.length ? { scientificSections } : {}),
        ...(wasteAssessment ? { wasteAssessment } : {}),
      },
    } : base);
    const needsMixtureSource = approval && classification === "Compatible under documented conditions" && !externalSources.length;
    const errors = new Set<AdminTextKey>();
    if (approval && !selected.length && !externalSources.length) errors.add("publicationSource");
    if (needsMixtureSource) errors.add("mixtureSourceRequired");
    if (approval && wasteAssessment && !supportedWasteSelection(wasteAssessment.classifications,
      wasteAssessment.referenceIds, request.report?.wasteAssessment) && !wasteAssessment.mixtureSources.length) {
      errors.add("wasteMixtureEvidenceRequired");
    }
    for (const { path } of parsed.error?.issues ?? []) {
      if (path[0] === "runId") errors.add("checkRun");
      else if (path.includes("mixtureSources") || path.includes("externalSources")) errors.add("checkSource");
      else if (path[1] === "attestation") errors.add("verifyReport");
      else if (path[1] === "wasteAssessment") errors.add(path[2] === "attestation" ? "verifyWaste" : "checkWaste");
      else if (path[1] === "scientificSections") errors.add("checkSections");
      else if (path[1] === "evidenceIds") errors.add("checkEvidence");
      else if (path.length > 1 || path[0] !== "result") errors.add("checkText");
    }
    if (!parsed.success && !errors.size) errors.add("reviewRejected");
    return { parsed, errors: [...errors] };
  }
  const issues = attempted ? validate().errors : [];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !request.run) return;
    const { parsed, errors } = validate();
    setAttempted(true);
    if (parsed.success && !errors.length) onSubmit(parsed.data);
  }

  return (
    <section className="panel admin-section">
      <h2>{t("reviewDecision")}</h2>
      {request.report?.autonomous?.limited && <Notice kind="warning">{lang === "ar"
        ? "توجد ثغرات في الأدلة. يقتصر النشر على نتيجة «معلومات غير كافية»."
        : "Evidence gaps limit publication to an Insufficient information result."}</Notice>}
      <form onSubmit={submit} className="admin-form">
        <fieldset className="request-fields admin-form" disabled={busy}>
          <TextField select fullWidth label={t("reviewDecision")} value={decision}
            onChange={(event) => { setDecision(event.target.value as ReviewDecision); setAttempted(false); }}>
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
              <TextField select fullWidth label={t("resultClassification")} value={classification}
                onChange={(event) => setClassification(event.target.value as PublicResult["classification"])}>
                {finalResultSchema.shape.classification.options.filter(option =>
                  !request.report?.autonomous?.limited || option === "Insufficient information").map((option) => (
                  <MenuItem key={option} value={option}>{t(resultLabel[option])}</MenuItem>
                ))}
              </TextField>
              {Object.entries(fields).map(([name, value]) => {
                const key = name as keyof Draft;
                const list = key === "hazards" || key === "incompatibilities" || key === "limitations";
                return <TextField key={name} fullWidth multiline label={t(fieldLabels[key])} value={value}
                  required={key !== "hazards" && key !== "incompatibilities"}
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
                      control={<Checkbox disabled={selected.length >= 20 && !selected.includes(item.id)} checked={selected.includes(item.id)} onChange={(_, checked) =>
                        setSelected((current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id))
                      } />} />
                  ))}
                </fieldset>
              )}
              {classification === "Compatible under documented conditions" &&
                <Notice kind="warning">{t("mixtureSourceRequired")}</Notice>}
              <ReviewerSources sources={externalSources} onChange={setExternalSources} />
              <ScientificSectionEditor request={request} sections={scientificSections} onChange={setScientificSections} />
              {wasteAssessment && <WasteAssessmentEditor request={request} value={wasteAssessment} onChange={setWasteAssessment} />}
              <FormControlLabel label={t("reviewAttestation")}
                control={<Checkbox checked={attestation} onChange={(_, checked) => setAttestation(checked)} />} />
            </>
          )}
          {issues.length > 0 ? <Notice kind="error"><ul>{issues.map(key =>
            <li key={key}>{t(key)}</li>)}</ul></Notice> : failure ? <Notice kind="error">{t(reviewFailure(failure))}</Notice> : null}
          <div>
            <Button type="submit" variant="contained" disabled={busy}>
              {busy ? t("loading") : t(approval ? "publishConfirm" : "saveDecision")}
            </Button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
