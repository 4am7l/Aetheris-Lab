import { Fold } from "./Assessment";
import { wasteClassificationLabels, wasteNarrativeLabels } from "../chemistryLabels";
import { useLanguage, useText } from "../text";
import { Notice } from "../ui";
import {
  undeterminedWaste, wasteHazardCharacteristics, wasteNarrativeFields, wasteSegregationCategories, type ReviewedWasteAssessment,
} from "../wasteAssessment";

export function WasteAssessmentSection({ assessment }: { assessment: ReviewedWasteAssessment }) {
  const language = useLanguage();
  const t = useText();
  const { classifications, sources } = assessment;
  return <section className="waste-assessment">
    <Notice kind="warning">{t("wasteScope")}</Notice>
    <Fold icon={assessment.reviewerSelected ? "science" : "verified_user"} title={t("chemicalWasteAssessment")} count={classifications.length}>
    <Fold title={t("proposedWasteClassifications")}>
    {classifications.includes(undeterminedWaste) && <p>{wasteClassificationLabels[undeterminedWaste][language]}</p>}
    {([["wasteSegregation", wasteSegregationCategories], ["wasteHazardCharacteristics", wasteHazardCharacteristics]] as const)
      .map(([label, values]) => {
        const included = values.filter((value) => classifications.includes(value));
        return included.length > 0 && <section key={label}>
          <h5>{t(label)}</h5>
          <ul>{included.map((value) => <li key={value}>{wasteClassificationLabels[value][language]}</li>)}</ul>
        </section>;
      })}
    </Fold>
    {wasteNarrativeFields.map((field) => <Fold key={field} title={t(wasteNarrativeLabels[field])}>
      <p className="preserve-lines" dir={language === "ar" ? "rtl" : "ltr"}>
        {assessment[field][language]}
      </p>
    </Fold>)}
    {assessment.reviewerSelected && <p>{language === "ar"
      ? "تصنيف اختاره المراجع. لا يشير إلى تحقق علمي مستقل ولا يصرّح بالتخلص."
      : "Classification selected by the reviewer. It does not indicate independent scientific verification or authorize disposal."}</p>}
    {sources.length > 0 && <section>
      <h4>{t("references")}</h4>
      <ul>{sources.map(({ title, url }) => <li key={url}>
        <a className="text-link" href={url} target="_blank" rel="noreferrer"><bdi>{title}</bdi></a>
      </li>)}</ul>
    </section>}
    </Fold>
  </section>;
}
