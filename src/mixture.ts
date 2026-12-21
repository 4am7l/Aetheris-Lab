import { z } from "zod";

export const labels = {
  compatible: ["Compatible within a validated scientific scope", "متوافق ضمن نطاق علمي متحقق منه"],
  incompatible: ["Incompatible", "غير متوافق"],
  potential: ["Potentially incompatible", "احتمال عدم التوافق"],
  indeterminate: ["Indeterminate", "غير محسوم"],
  insufficient: ["Insufficient information", "معلومات غير كافية"],
} as const;
export const mixtureFields = {
  outcome: ["Expected outcome", "النتيجة المتوقعة"],
  explanation: ["Scientific explanation", "التفسير العلمي"],
  hazards: ["Mixture-specific hazards", "مخاطر دمج المحلولين"],
  action: ["Recommended action", "الإجراء الموصى به"],
  uncertainty: ["Uncertainty and limits", "عدم اليقين والحدود"],
  missing: ["Information needed", "المعلومات المطلوبة"],
} as const;
export const keys = Object.keys(mixtureFields) as (keyof typeof mixtureFields)[];
const text = z.string().trim().min(1).max(1500);
const optionalPhrase = z.string().trim().max(1500).nullish().transform(v => v ?? "");
const sentence = z.preprocess(v => v === "" || v == null ? {} : v,
  z.strictObject({ en: optionalPhrase, ar: optionalPhrase }));
const narrative = z.strictObject({
  outcome: sentence, explanation: sentence, hazards: sentence, action: sentence,
  uncertainty: sentence, missing: sentence,
});
export const verdict = z.enum(["compatible","incompatible","potential","indeterminate","insufficient"]);
export type Verdict = z.infer<typeof verdict>;
export const baseClass = {
  compatible: "Compatible under documented conditions",
  incompatible: "Incompatible",
  potential: "Conditional or context-dependent",
  indeterminate: "Conditional or context-dependent",
  insufficient: "Insufficient information",
} as const;
export const mixtureReview = z.strictObject({
  verdict: verdict.nullish().transform(value => value ?? "insufficient"),
  narrative: z.preprocess(value => value == null || value === "" ? {} : value, narrative),
  confirmed: z.boolean().nullish() });
export type Narrative = z.infer<typeof narrative>;
export const mixtureResult = z.strictObject({
  verdict, narrative,
  support: z.enum(["reviewed","interaction","model","insufficient"]),
  sources: z.array(z.strictObject({title:text,url:z.url({protocol:/^https$/})})),
  identities: z.array(z.strictObject({side:z.enum(["A","B"]),name:text,formula:text,cid:z.number().int().positive()})).max(2),
});
export type Mixture = z.infer<typeof mixtureResult>;
export type Proposal = Mixture & { unresolved:boolean; incomplete:boolean; conflict:boolean; evidenceConflict?:boolean };

export function allowed(proposal: Proposal, limited: boolean, decision: Verdict, independent: boolean) {
  if (decision === "insufficient") return true;
  if (proposal.evidenceConflict) return false;
  if (decision === "potential" && proposal.verdict === "potential" && proposal.support === "interaction" &&
      !proposal.unresolved && !proposal.conflict) return true;
  if (limited || proposal.unresolved) return false;
  if (decision === "indeterminate") return true;
  if (decision === "potential") return proposal.support === "interaction" || independent;
  if (decision === "incompatible") return (independent && !proposal.incomplete) || proposal.verdict === "incompatible";
  return independent && !proposal.incomplete && !proposal.conflict && proposal.support !== "interaction";
}

export function independentSource(url: string, known: string[]) {
  const canonical = (s:string) => {
    const u = new URL(s);
    return u.origin + u.pathname.replace(/\/+$/, "");
  };
  try { return !known.some(s=>canonical(s)===canonical(url)); } catch { return false; }
}

// Mixture narratives are qualitative. Reuse the exact validated model value
// only in its original field, never accept a new numerical forecast from text.
export function groundedEdits(proposal:Proposal, decision:Verdict, edits:Narrative) {
  for (const lang of ["en","ar"] as const) {
    for (const key of keys) {
      const phrase=edits[key][lang].trim();
      if (!phrase) continue;
      if (decision !== proposal.verdict && key === "outcome" && phrase === proposal.narrative[key][lang].trim()) return false;
      if (phrase===proposal.narrative[key][lang].trim()) continue;
      if (decision === "insufficient" && ["outcome","explanation"].includes(key)) return false;
      if (proposal.evidenceConflict && ["outcome","explanation","uncertainty"].includes(key)) return false;
      if (/\p{Nd}/u.test(phrase)) return false;
    }
  }
  return true;
}

// A review can omit either language. Never retain a draft conclusion after a
// change of verdict or publish unsupported edits as a verified joint result.
export function publicationDecision(proposal: Proposal, limited: boolean, decision: Verdict,
  edits: Narrative, independent: boolean) {
  const supported = allowed(proposal, limited, decision, independent);
  const effective = supported ? decision : "insufficient";
  const checked = narrative.parse({});
  let omitted = false;
  for (const key of keys) {
    for (const lang of ["en","ar"] as const) {
      const phrase = edits[key][lang].trim();
      if (!phrase) continue;
      const stale = effective !== proposal.verdict && phrase === proposal.narrative[key][lang].trim();
      const candidate = { ...checked, [key]: { ...checked[key], [lang]: phrase } };
      if (!supported || stale || !groundedEdits(proposal, effective, candidate)) omitted = true;
      else checked[key][lang] = phrase;
    }
  }
  return { verdict: effective, narrative: checked, omitted, supported };
}
