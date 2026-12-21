import { baseClass, mixtureReview, type Proposal } from "./mixture";
import { omitBlankSources } from "./scientificReport";
import { z } from "zod";
import type { CalculationExplanation, CalculationReport } from "./calculation";
import { finalResultSchema, publicRequestIdSchema, type PublicResult, type RequestInput } from "./domain";
import { scientificSectionInputSchema, type ScientificDraft } from "./scientificReport";
import { wasteReviewInputSchema, type WasteDraft } from "./wasteAssessment";

export type SolutionSide = "A" | "B";
export type AgentStatus = "running" | "completed" | "unconfigured" | "failed";
export type EvidenceSource = "PubChem" | "NIOSH";
export type EvidenceKind = "identity" | "hazard" | "incompatibility";
export interface Evidence {
  id: string;
  source: EvidenceSource;
  kind: EvidenceKind;
  solution: SolutionSide;
  title: string;
  url: string;
  excerpt: string;
  retrievedAt: string;
}

export interface Identity {
  solution: SolutionSide;
  state: "matched" | "ambiguous" | "missing";
  records: { name: string; formula: string; cid: number; molecularWeight?: string; smiles?: string }[];
}

export type GapCode =
  | "identity"
  | "identifierUnverified"
  | "concentration"
  | "solvent"
  | "state"
  | "temperature"
  | "quantity"
  | "conditions"
  | "hazards"
  | "incompatibilities"
  | "pubchemUnavailable"
  | "nioshUnavailable"
  | "nioshNoRecord";

export interface EvidenceGap {
  code: GapCode;
  solution?: SolutionSide;
}

export const assessmentSchema = z.strictObject({
  hazardEvidenceIds: z.array(z.uuidv4()).max(12),
  pairConcernEvidenceIds: z.array(z.uuidv4()).max(8),
  uncertainty: z.array(z.enum([
    "substanceOnly",
    "indirectEvidence",
    "conflictingEvidence",
    "formulationUnknown",
    "pairEvidenceMissing",
  ])).max(5),
});
export type AgentAssessment = z.infer<typeof assessmentSchema>;

export interface ResearchRecord {
  url: string;
  title: string;
  excerpt: string;
  retrievedAt: string;
  side?: SolutionSide;
  scope: "lead" | "substance" | "pair";
  source?: "Europe PMC" | "Crossref";
  observation?: "reaction-observed" | "reaction-not-observed";
}

export interface PreliminaryReport {
  research?: {
    records: ResearchRecord[];
    attempts: {url:string;status:"retrieved"|"unverified"|"unavailable"}[];
  };
  mixture?: Proposal;
  autonomous?: { limited: boolean; limitations: string[] };
  identities: Identity[];
  gaps: EvidenceGap[];
  assessment: AgentAssessment | null;
  calculation?: CalculationReport;
  calculationExplanation?: CalculationExplanation;
  scientificReport?: ScientificDraft;
  wasteAssessment?: WasteDraft;
}


export function scientificReferences(
  evidence: Pick<Evidence, "id" | "title" | "url" | "solution">[],
  calculation?: CalculationReport,
) {
  const references = new Map<string, { title: string; url: string; solution?: SolutionSide }>(
    evidence.map(({ id, title, url, solution }) => [id, { title, url, solution }]),
  );
  if (calculation?.status === "calculated") {
    calculation.references.forEach(({ title, url }, index) =>
      references.set("method-" + (index + 1), { title, url, solution: undefined }));
  }
  return references;
}

export const reviewDecisions = ["Approved", "Rejected", "Needs More Information"] as const;
export type ReviewDecision = typeof reviewDecisions[number];
const text = z.string().trim().min(1).max(2500);
const optionalText = z.string().trim().max(2500).nullish().transform(v => v ?? "");
export const publicationSourceSchema = z.strictObject({
  title: z.string().trim().min(1).max(250),
  url: z.url({ protocol: /^https$/ }).max(1500).refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password;
  }),
});
const optionalItems = z.preprocess(v => v === "" || v == null ? [] : v,
  z.array(optionalText).max(12).transform(values => values.filter(Boolean)));
const approvalSchema = z.strictObject({
  mixture: mixtureReview.optional(),
  eligibilityConfirmed: z.literal(true).optional(),
  classification: finalResultSchema.shape.classification.nullish(),
  conditions: optionalText,
  hazards: optionalItems,
  incompatibilities: optionalItems,
  storage: text,
  container: text,
  limitations: optionalItems,
  evidenceIds: z.array(publicRequestIdSchema).max(20).nullish().transform(v => v ?? []),
  externalSources: z.preprocess(omitBlankSources, z.array(publicationSourceSchema).max(5)).nullish().transform(v => v ?? []),
  scientificSections: z.preprocess(v => v === "" || (Array.isArray(v) && !v.length) ? undefined : v, scientificSectionInputSchema.nullish().transform(v => v ?? undefined)),
  wasteAssessment: wasteReviewInputSchema,
  attestation: z.literal(true),
}).refine(({ mixture, eligibilityConfirmed }) => !!mixture || eligibilityConfirmed === true, {path:["eligibilityConfirmed"]})
  .refine(({ evidenceIds, externalSources, wasteAssessment, scientificSections }) =>
    evidenceIds.length + externalSources.length + wasteAssessment.referenceIds.length + wasteAssessment.mixtureSources.length > 0 ||
    !!scientificSections?.some(section => section.referenceIds.length),
    {path:["references"]})
  .transform(value => ({ ...value, classification: value.classification ?? baseClass[value.mixture?.verdict ?? "insufficient"] }));
export const reviewInputSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    runId: publicRequestIdSchema,
    decision: z.literal("Approved"),
    notes: text,
    result: approvalSchema,
  }),
  z.strictObject({
    runId: publicRequestIdSchema,
    decision: z.enum(["Rejected", "Needs More Information"]),
    notes: text,
  }),
]);
export const retryInputSchema = z.strictObject({ runId: publicRequestIdSchema });
export const adminManageLimit = 30;
const adminManageActions = ["archive", "restore", "delete"] as const;
export type AdminManageAction = typeof adminManageActions[number];
export const adminManageSchema = z.strictObject({
  action: z.enum(adminManageActions),
  ids: z.array(publicRequestIdSchema).min(1).max(adminManageLimit),
});

export interface AdminRequestDetail {
  id: string;
  archivedAt: string | null;
  status: import("./domain").PublicRequestStatus;
  createdAt: string;
  updatedAt: string;
  input: RequestInput;
  images: { id: string; solution: SolutionSide }[];
  run: {
    id: string;
    status: AgentStatus;
    failureCode: string | null;
    provider: string | null;
    model: string | null;
  } | null;
  report: PreliminaryReport | null;
  evidence: Evidence[];
  review: { decision: ReviewDecision; reviewerId: string; notes: string; createdAt: string } | null;
  approvedResult: PublicResult | null;
  history: { id: number; status: import("./domain").PublicRequestStatus; actor: string; createdAt: string }[];
  canRetry: boolean;
}

export interface AdminRequestList {
  requests: {
    id: string;
    status: import("./domain").PublicRequestStatus;
    createdAt: string;
    nameA: string;
    nameB: string;
  }[];
  next: string | null;
}
