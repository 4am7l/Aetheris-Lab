import { Fold } from "../../src/components/Assessment";
import { useLanguage } from "../../src/text";
import { isSaltBalance, type CalculationExplanation, type CalculationReport as Report } from "../../src/calculation";
import { useAdminText } from "./text";

export default function CalculationReport({ report, explanation }: {
  report: Report;
  explanation?: CalculationExplanation;
}) {
  const t = useAdminText();
  const ar = useLanguage()==="ar";
  const inputs = ar?"المدخلات الموحّدة":"Normalized inputs";
  const results = ar?"النتائج":"Results";
  const limits = ar?"حدود الحساب":"Calculation limitations";
  return <Fold icon="assignment" title={t("calculationTitle")}>
    {report.status === "calculated" ? <>
      <Fold title={ar?"النموذج المدعوم":"Supported model"}><p><bdi>{report.model.id} · v{report.model.version}</bdi></p></Fold>
      {isSaltBalance(report) ? <>
        <Fold title={ar?"المعادلة":"Equation"}><p><bdi dir="ltr">NaCl(aq) → Na⁺(aq) + Cl⁻(aq)</bdi></p></Fold>
        <Fold title={results}><p>{t("ionBalance")}{" "}
          <strong><bdi dir="ltr">{Number(report.amountMolPerIon.toPrecision(6))} mol · {Number(report.molPerLPerIon.toPrecision(6))} mol/L</bdi></strong>
        </p></Fold>
        <Fold title={inputs}>
        {report.stocks.map(({ molPerL, volumeL }, index) =>
          <p key={index}><bdi dir="ltr">{index === 0 ? "A" : "B"} · {molPerL} mol/L × {volumeL} L</bdi></p>)}
        <p><bdi dir="ltr">V(final) = {report.finalVolumeL} L · {report.temperatureK} K</bdi></p>
        </Fold><Fold title={limits}><p>{t("saltLimits")}</p></Fold>
      </> : <>
        <Fold title={results}><p>{t("analyticalConcentration")}{" "}
          <strong><bdi dir="ltr">{Number(report.result.analyticalMolPerL.toPrecision(6))} mol/L</bdi></strong>
        </p></Fold>
        <Fold title={inputs}>
        <p><bdi dir="ltr">{report.inputs.stockMolPerL} mol/L × {report.inputs.stockVolumeL} L ÷ {report.inputs.finalVolumeL} L · {report.inputs.temperatureK} K</bdi></p>
        </Fold><Fold title={limits}><p>{t("dilutionLimits")}</p></Fold>
      </>}
      <ul>{report.references.map(({ url, title, locator, checkedOn }) => <li key={url}>
        <a href={url} target="_blank" rel="noreferrer" className="text-link"><bdi>{title}</bdi></a>
        {" · "}<bdi>{locator}</bdi>{" · "}<time dateTime={checkedOn}>{checkedOn}</time>
      </li>)}</ul>
    </> : <>
      <p>{t(report.status === "unsupported" ? "calculationUnsupported" : "calculationMissing")}</p>
      <ul>{report.reasons.map(({ code, side }) => <li key={code + (side ?? "")}>
        {side ? `${t("solution")} ${side} · ` : ""}{t(code)}
      </li>)}</ul>
    </>}
    {explanation && <p>{t(explanation.focus)}</p>}
  </Fold>;
}
