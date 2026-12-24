import type { RequestInput, Solution } from "../src/domain";
import type { PreliminaryReport } from "../src/review";
import { chlorinePair } from "./mixture";

export const processes = ["neutralization", "acidCarbonate", "precipitation", "oxidation",
  "dilution", "acidOrganic", "sameSolution", "phaseSeparation", "heatTransfer", "uncertain"] as const;
export type Process = typeof processes[number];

const both = (en: string, ar: string) => ({ en, ar });
const aqueous = (s: Solution) => s.state === "Liquid" && s.solvent === "Water";
const present = (s: Solution) => (s.quantity === "Unknown" || Number(s.quantity) > 0) &&
  (s.concentration === "Unknown" || Number(s.concentration) > 0);
const acid = (name: string) => /^(hydrochloric acid|hydrogen chloride|sulfuric acid|nitric acid|phosphoric acid|acetic acid|hydrobromic acid|formic acid|citric acid)$/i.test(name);
const alkali = "(?:lithium|sodium|potassium|rubidium|cesium)";
const hydroxide = new RegExp("^" + alkali + " hydroxide$", "i");
const carbonate = new RegExp("^" + alkali + " (?:bi|hydrogen )?carbonate$", "i");
const halide = new RegExp("^" + alkali + " (chloride|bromide|iodide)$", "i");

// Only verified identities can support a product. Declared classes alone can
// prompt a conditional warning, never identify a product or establish safety.
function candidates(input: RequestInput, m: NonNullable<PreliminaryReport["mixture"]>) {
  const options = new Map<Process, ReturnType<typeof both>>();
  const a = m.identities.find(i => i.side === "A");
  const b = m.identities.find(i => i.side === "B");
  if (!a || !b || m.unresolved || m.conflict || m.evidenceConflict ||
      !present(input.a) || !present(input.b)) return options;
  const water = aqueous(input.a) && aqueous(input.b);
  if (a.cid === b.cid) {
    if (a.cid === 962) return options;
    if (water) options.set("sameSolution", both(
      "The same dissolved substance is present on both sides. Concentrations may equalize, and dilution can change the temperature. Check for additives before assuming compatibility.",
      "تحتوي العينتان على المذاب نفسه. قد يتجانس التركيز وقد تتغير الحرارة بفعل التخفيف. تحقّق من الإضافات قبل افتراض التوافق."));
    return options;
  }
  for (const [x,y,s,t] of [[a,b,input.a,input.b],[b,a,input.b,input.a]] as const) {
    if (aqueous(s) && t.state === "Liquid" && ["Pure","Neat"].includes(t.solvent) &&
        t.classifications?.includes("Hydrocarbon") && /^C\d*H\d+$/.test(y.formula)) {
      options.set("phaseSeparation", both(
        "The hydrocarbon and aqueous solution may form separate liquid layers. Additives can change this behaviour. Flammable vapours are possible. Avoid ignition sources.",
        "قد ينفصل الهيدروكربون والمحلول المائي إلى طبقتين سائلتين. قد تغيّر الإضافات هذا السلوك. يُحتمل تصاعد أبخرة قابلة للاشتعال، فتجنّب مصادر الاشتعال."));
    }
    if (water && s.classifications?.includes("Acid") && t.classifications?.includes("Base") &&
        Number(s.ph) < 7 && Number(t.ph) > 7) {
      options.set("neutralization", both(
        "The declared pH values and classes suggest partial neutralization with possible heating. The final pH and products depend on the actual composition. Residual corrosivity is possible.",
        "تشير قيم الأس الهيدروجيني والتصنيفات المُدخلة إلى احتمال تعادل جزئي وارتفاع الحرارة. يعتمد الأس الهيدروجيني النهائي والنواتج على التركيب الفعلي، وقد يبقى المزيج أكّالًا."));
    }
    if (water && acid(x.name) && !(Number(s.ph) >= 7) && !(Number(t.ph) <= 7)) {
      if (hydroxide.test(y.name)) options.set("neutralization", both(
        "Aqueous acid–base neutralization is expected to form water and salt ions and release heat. Excess acid or base can leave the liquid corrosive.",
        "يُتوقع تعادل الحمض والقاعدة في الماء وتكوّن الماء وأيونات الملح وانطلاق حرارة. قد يبقى السائل أكّالًا عند وجود فائض من الحمض أو القاعدة."));
      if (carbonate.test(y.name)) options.set("acidCarbonate", both(
        "Acidification of dissolved carbonate may release carbon dioxide (CO₂). Bubbling can cause splashes and pressure can build in closed containers.",
        "قد يؤدي تحمّض الكربونات الذائبة إلى انطلاق ثاني أكسيد الكربون (CO₂). قد يسبب الفوران تناثر السائل وارتفاع الضغط في الأوعية المغلقة."));
    }
    const ion = halide.exec(y.name)?.[1].toLowerCase();
    if (water && /^silver (?:nitrate|acetate|fluoride)$/i.test(x.name) && ion) {
      const product = ion === "chloride" ? "AgCl" : ion === "bromide" ? "AgBr" : "AgI";
      options.set("precipitation", both(
        `A silver halide (${product}) may precipitate if the dissolved ion concentrations exceed its solubility limit. Avoid contact with the solid and remaining solution.`,
        `قد يترسّب هاليد الفضة (${product}) إذا تجاوزت تراكيز الأيونات الذائبة حد الذوبانية. تجنّب ملامسة الراسب والمحلول المتبقي.`));
    }
    if (s.state === "Liquid" && t.state === "Liquid" && /^(sulfuric|nitric) acid$/i.test(x.name) &&
        s.unit === "% w/w" && Number(s.concentration) >= 90 && Number(s.concentration) <= 100 &&
        /^(methanol|ethanol|propan-1-ol|propan-2-ol|isopropyl alcohol|1-propanol|2-propanol)$/i.test(y.name)) {
      options.set("acidOrganic", both(
        "Contact between concentrated acid and alcohol can release intense heat. Corrosive splashes and ignition of alcohol vapour are possible. Specific reaction products are uncertain. Keep away from ignition sources.",
        "قد تنطلق حرارة شديدة عند تلامس الحمض المركّز والكحول، مع احتمال تناثر سائل أكّال واشتعال أبخرة الكحول. لا يمكن الجزم بنواتج التفاعل. أبعد المادتين عن مصادر الاشتعال."));
    }
    if (s.classifications?.includes("Oxidizing agent") &&
        (t.classifications?.includes("Reducing agent") || t.classifications?.includes("Organic"))) {
      options.set("oxidation", both(
        "If the declared classifications are correct, oxidation may release heat and create a fire hazard. Products and severity cannot be predicted from these classifications.",
        "إذا صحّ التصنيف المُدخل فقد تحدث أكسدة تنطلق معها حرارة وينشأ خطر حريق. لا يكفي التصنيف لتحديد النواتج أو شدة التفاعل."));
    }
    if (aqueous(s) && y.cid === 962 && t.state === "Liquid" && ["Pure","Neat","Water"].includes(t.solvent)) {
      options.set("dilution", both(
        "If the water is pure, dilution should lower the dissolved substance’s concentration. Heat release and splashing are possible. The final temperature is unknown.",
        "إذا كان الماء نقيًا فيُتوقع أن يقل تركيز المذاب بفعل التخفيف. قد تنطلق حرارة ويتناثر السائل، ولا تُعرف درجة الحرارة النهائية."));
    }
  }
  // A temperature difference supports heat transfer, never a claim about reaction enthalpy.
  const ta = Number(input.a.temperature), tb = Number(input.b.temperature);
  if (!options.size && m.support === "insufficient" && Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    const hot = ta > tb ? "A" : "B", cold = ta > tb ? "B" : "A";
    options.set("heatTransfer", both(
      `Heat should flow from ${hot} to ${cold} on contact. A reaction, its products and the final temperature remain uncertain. Check thermal and pressure hazards.`,
      `يُتوقع انتقال الحرارة من ${hot} إلى ${cold} عند التلامس. لم يُحسم حدوث تفاعل أو نواتجه أو درجة الحرارة النهائية. تحقّق من مخاطر الحرارة والضغط.`));
  }
  return options;
}

export function mixtureConclusion(input: RequestInput, report: PreliminaryReport, selection?: Process) {
  const m = report.mixture;
  if (!m) return;
  const a = m.identities.find(i => i.side === "A");
  const b = m.identities.find(i => i.side === "B");
  const { outcome, hazards, action, explanation } = m.narrative;
  if (m.evidenceConflict || m.conflict) return both(
    "Conflicting evidence or input data prevent a reliable prediction. " + hazards.en + " " + action.en,
    "يمنع التعارض في الأدلة أو البيانات التنبؤ الموثوق بالنتيجة. " + hazards.ar + " " + action.ar);
  if (a && b && chlorinePair(input,a.cid,b.cid)) return both(
    "Toxic chlorine gas (Cl₂) may be released and cause lung injury. " +
      "Do not mix. If already mixed, move to fresh air and contact emergency services.",
    "قد ينطلق غاز الكلور السام (Cl₂) ويسبب إصابة الرئتين. لا تخلط المادتين. إذا حدث الخلط فانتقل إلى الهواء الطلق واتصل بالطوارئ.");
  if (m.support === "interaction" && report.research?.records.some(r =>
    r.scope === "substance" && m.sources.some(source => source.url === r.url))) {
    return both([outcome.en,hazards.en,action.en].join(" "),[outcome.ar,hazards.ar,action.ar].join(" "));
  }
  if (m.support === "model") return both(
    [outcome.en,hazards.en,action.en].join(" "),[outcome.ar,hazards.ar,action.ar].join(" "));
  const options = candidates(input,m);
  // Reject an unsupported model choice. The admin reader can still summarize the saved evidence.
  if (selection && !options.has(selection)) return;
  const chosen = selection && options.get(selection);
  const result = options.get("acidOrganic") ?? options.get("acidCarbonate") ?? chosen ?? options.values().next().value;
  if (result) return both(
    result.en + " Keep separate pending specialist review.",
    result.ar + " أبقِ المادتين منفصلتين لحين مراجعة مختص.");
  if (m.support === "insufficient" && !m.unresolved && !report.research?.records.some(r => r.observation === "reaction-observed")) {
    const gap = m.narrative.missing;
    return both(
      "A reaction or physical change cannot be predicted reliably. Check " + gap.en.split("; ").slice(0,2).join(" and ") + ". Keep the substances separate pending review.",
      "لا يمكن التنبؤ بثقة بتفاعل أو تغير فيزيائي. تحقّق من " + gap.ar.split("، ").slice(0,2).join(" و") + ". أبقِ المادتين منفصلتين لحين المراجعة.");
  }
  const detail = m.support === "interaction" ? outcome :
    m.unresolved ? outcome : explanation;
  return both([detail.en,hazards.en,action.en].join(" "),[detail.ar,hazards.ar,action.ar].join(" "));
}
