import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import TextField from "@mui/material/TextField";
import { wasteClassificationLabels, wasteNarrativeLabels } from "../../src/chemistryLabels";
import { scientificReferences, type AdminRequestDetail } from "../../src/review";
import { scientificTextLimit } from "../../src/scientificReport";
import { useLanguage } from "../../src/text";
import {
  undeterminedWaste, wasteHazardCharacteristics, wasteNarrativeFields,
  wasteSegregationCategories, type WasteClassification,
} from "../../src/wasteAssessment";
import { ReviewerSources } from "./ReviewerSources";
import { useAdminText } from "./text";
import type { WasteReviewDraft } from "./wasteText";

export function WasteAssessmentEditor({ request, value, onChange, publicationSources, supported }: {
  request: AdminRequestDetail;
  publicationSources: { title: string; url: string }[];
  supported: boolean;
  value: WasteReviewDraft;
  onChange: (value: WasteReviewDraft) => void;
}) {
  const t = useAdminText();
  const language = useLanguage();
  const references = scientificReferences(request.evidence, request.report?.calculation);

  function update(changes: Partial<WasteReviewDraft>) {
    onChange({ ...value, ...changes, attestation: false });
  }

  function toggle(classification: WasteClassification, checked: boolean) {
    const next = checked ? [...value.classifications.filter((item) => item !== undeterminedWaste), classification]
      : value.classifications.filter((item) => item !== classification);
    update({ classifications: classification === undeterminedWaste || !next.length ? [undeterminedWaste] : next });
  }

  function choice(classification: WasteClassification) {
    return <FormControlLabel key={classification} label={wasteClassificationLabels[classification][language]}
      control={<Checkbox checked={value.classifications.includes(classification)}
        onChange={(_, checked) => toggle(classification, checked)} />} />;
  }

  return <fieldset className="request-fields admin-form">
    <legend>{t("chemicalWasteAssessment")}</legend>
    <p className="muted">{t("wasteReviewText")}</p>
    {choice(undeterminedWaste)}
    {([["wasteSegregation", wasteSegregationCategories], ["wasteHazardCharacteristics", wasteHazardCharacteristics]] as const)
      .map(([label, choices]) => <fieldset key={label} className="request-fields admin-choices">
        <legend>{t(label)}</legend>
        {choices.map(choice)}
      </fieldset>)}
    {wasteNarrativeFields.map((field) => <div className="admin-grid" key={field}>
      {(["en", "ar"] as const).map((locale) => <TextField key={locale} fullWidth multiline
        label={`${t(wasteNarrativeLabels[field])} · ${locale === "en" ? "English" : "العربية"}`} value={value[field][locale]}
        slotProps={{ htmlInput: { maxLength: scientificTextLimit, lang: locale, dir: locale === "en" ? "ltr" : "rtl" } }}
        onChange={(event) => update({ [field]: { ...value[field], [locale]: event.target.value } })} />)}
    </div>)}
    {references.size > 0 && <details>
      <summary>{t("evidenceSelection")} · {value.referenceIds.length}</summary>
      <div className="admin-choices">{[...references].map(([id, { solution, title }]) => {
        const checked = value.referenceIds.includes(id);
        return <FormControlLabel key={id} label={<bdi>{solution ? solution + " · " : ""}{title}</bdi>}
          control={<Checkbox checked={checked} disabled={!checked && value.referenceIds.length >= 20}
            onChange={(_, selected) => update({ referenceIds: selected ? [...value.referenceIds, id]
              : value.referenceIds.filter((item) => item !== id) })} />} />;
      })}</div>
    </details>}
    {!supported && <p className="muted">{value.classifications.map(c => wasteClassificationLabels[c][language]).join(", ")} · {t("wasteMixtureEvidenceRequired")}</p>}
    {publicationSources.map((source, index) => value.mixtureSources.length < 5 &&
      !value.mixtureSources.some(s => s.url === source.url) &&
      <Button type="button" key={index} onClick={() => update({ mixtureSources: [...value.mixtureSources, source] })}>
        {t("reuseWasteSource")} · {source.title}
      </Button>)}
    <ReviewerSources mixture sources={value.mixtureSources} onChange={(mixtureSources) => update({ mixtureSources })} />
    <FormControlLabel label={t("wasteAttestation")}
      control={<Checkbox checked={value.attestation} onChange={(_, attestation) => onChange({ ...value, attestation })} />} />
  </fieldset>;
}
