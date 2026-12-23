import { z } from "zod";
import { unknown, type RequestInput } from "../../src/domain";
import type { Evidence } from "../../src/review";
import {
  physicalProperties, compoundCas, directNiosh, identityOf, nioshDeposits, pubchemSafety, retrieve, SourceFailure,
  type Citation, type Compound,
} from "../sources";
import { AgentError, executeStep, type AgentStep } from "./plan";

export const nativeLimits = {
  calls: 10, functions: 15, external: 14, repeats: 1, toolMs: 16_000,
  durationMs: 180_000, requestBytes: 65_536, bytes: 32_768, tokens: 48_000,
  outputTokens: 3072, failures: 2, resultBytes: 4096,
  revisions: 2, replanCalls: 2, revisionBytes: 16_384,
};
export type NativeBudget = typeof nativeLimits;
export type Side = "a" | "b";
type Target = AgentStep["input"];
export type Permission = "local" | "pubchem" | "cdc";
type Origin = "PubChem" | "CDC";
interface Exchange {
  origin: Origin;
  status?: number;
  cached: boolean;
  upstreamCache?: boolean;
  started: number;
  durationMs: number;
}
export interface Receipt {
  id: string;
  name: ToolName;
  input: Target;
  kind: "external" | "local-reference" | "deterministic";
  started: number;
  finished: number;
  durationMs: number;
  outcome: "success" | "empty" | "failed" | "cached" | "ambiguous";
  error?: string;
  evidenceIds: string[];
  references: string[];
  exchanges: Exchange[];
  properties?: {label:string;value:string;url:string}[];
  source: string;
  cachedFrom?: string;
}

const args = z.strictObject({ input: z.enum(["a", "b", "request"]) });
export const evidence = z.strictObject({
  id: z.uuid(), source: z.enum(["PubChem", "NIOSH"]), kind: z.enum(["identity", "hazard", "incompatibility"]),
  solution: z.enum(["A", "B"]), retrievedAt: z.iso.datetime(), title: z.string().min(1).max(700),
  excerpt: z.string().min(1).max(900),
  url: z.string().regex(/^https:\/\/(?:pubchem\.ncbi\.nlm\.nih\.gov\/compound\/\d+(?:#[\w%.-]+)?|www\.cdc\.gov\/niosh\/npg\/npgd\d{4}\.html)$/),
});
const citations = z.strictObject({
  count: z.int().nonnegative(), hazards: z.int().nonnegative(), incompatibilities: z.int().nonnegative(),
  headings: z.array(z.string().max(80)).max(12),
});
const measure = z.strictObject({ value: z.number(), unit: z.string().max(12) }).nullable();
const identity = z.strictObject({
  state: z.enum(["matched", "ambiguous", "missing"]), cid: z.int().positive().optional(),
  formula: z.string().max(500).optional(), molecularWeight: z.string().max(20).optional(),
});
const controllerArgs = z.strictObject({ input: z.literal("request") });

export interface IdentityMatch { record: Compound; cas: string }

export interface ScienceSession {
  input: RequestInput;
  budget: NativeBudget;
  permissions: ReadonlySet<Permission>;
  matches: Map<Side, IdentityMatch>;
  evidence: Evidence[];
  receipts: Receipt[];
  results: { step: AgentStep; value: ReturnType<typeof executeStep> }[];
  requests: number;
  seenCalls?: Set<string>;
  reserveRead?: (receipt: Receipt) => Promise<void>;
  responses: Map<string, { body: string | null; status: number }>;
  failedQueries?: Set<string>;
}
interface Context {
  session: ScienceSession;
  target: Target;
  step?: AgentStep;
  receipt: Receipt;
  read: typeof retrieve;
}

function local({ step, session, receipt }: Context) {
  if (!step) throw new AgentError("INVALID_PLAN");
  const result = executeStep(step, session.input);
  session.results.push({ step, value: result });
  if ("status" in result) {
    if (result.status === "calculated") receipt.references = result.references.map(ref => ref.url);
    return { status: result.status, model: result.status === "calculated" ? result.model.id : null };
  }
  if ("source" in result && result.source) receipt.references.push(result.source);
  return result;
}

function record(ctx: Context, items: Citation[]) {
  const validated = items.map(item => evidence.parse({
    ...item, id: crypto.randomUUID(), solution: ctx.target === "a" ? "A" : "B", retrievedAt: new Date().toISOString(),
  }));
  for (const item of validated) {
    ctx.session.evidence.push(item);
    ctx.receipt.evidenceIds.push(item.id);
    ctx.receipt.references.push(item.url);
  }
  if (!items.length) ctx.receipt.outcome = "empty";
  return {
    count: items.length, hazards: items.filter(item => item.kind === "hazard").length,
    incompatibilities: items.filter(item => item.kind === "incompatibility").length,
    // These are controlled field names, never the source's free-form body.
    headings: items.flatMap(item => {
      const field = item.title.split(" · ").at(-1);
      return field && /^(Symptoms|Target Organs|Exposure Routes|Flash Point|GHS Classification|Solubility|Density)$/.test(field)
        ? [field] : [];
    }).slice(0, 12),
  };
}

async function resolve(ctx: Context) {
  const { session, target, read } = ctx;
  if (target === "request") throw new AgentError("INVALID_PLAN");
  const match = await identityOf(session.input[target], read);
  if (match.state !== "matched") {
    ctx.receipt.outcome = match.state === "ambiguous" ? "ambiguous" : "empty";
    return { state: match.state };
  }
  const row = match.records[0];
  const result = identity.parse({ state: match.state, cid: row.CID, formula: row.MolecularFormula,
    molecularWeight: row.MolecularWeight });
  record(ctx, [{ source: "PubChem", kind: "identity", title: row.Title,
    url: "https://pubchem.ncbi.nlm.nih.gov/compound/" + row.CID,
    excerpt: ["CID " + row.CID, row.MolecularFormula, row.MolecularWeight].filter(Boolean).join(" · ") }]);
  session.matches.set(target, { record: row, cas: match.cas });
  return result;
}

async function collect(ctx: Context) {
  const { session, target, read, receipt } = ctx;
  const match = target !== "request" && session.matches.get(target);
  if (!match) throw new AgentError("INVALID_PLAN");
  if (receipt.name === "pubchemSafety") return record(ctx, await pubchemSafety(match.record, read));
  if (receipt.name === "nioshViaPubchem") return record(ctx, await nioshDeposits(match.record, read));
  if (match.cas === unknown) {
    if (!session.permissions.has("pubchem")) throw new AgentError("UNAUTHORIZED");
    match.cas = await compoundCas(match.record.CID, read);
  }
  return record(ctx, match.cas === unknown ? [] : await directNiosh(match.cas, read));
}

// Only complete quantitative values or controlled solubility terms cross the model boundary.
const propertyLabels=new Set(["Solubility","Density","Boiling Point","Melting Point","Dissociation Constants","pKa"]);
const propertyValue=/^(?:(?:pKa\s*=?\s*)?[-+]?\d{1,6}(?:\.\d{1,8})?\s*(?:°?C|K|g\/mL|mg\/L|g\/L|g\/cm3)?|(?:very |slightly |freely |practically )?(?:soluble|insoluble|miscible|immiscible) in water)(?: at \d{1,3} ?°?C)?$/i;
async function properties({session,target,read,receipt}:Context) {
  const match=target!=="request" && session.matches.get(target);
  if (!match) throw new AgentError("INVALID_CALL");
  const cid=match.record.CID;
  const body=await read("https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/"+cid+
    "/JSON?heading=Chemical%20and%20Physical%20Properties",1024*1024);
  let data;
  try { data=body && JSON.parse(body)?.Record; }
  catch { data=null; } // Malformed optional data provides no usable property.

  const rows=data?.RecordNumber===cid ? physicalProperties(data.Section,
    "https://pubchem.ncbi.nlm.nih.gov/compound/"+cid,propertyLabels).filter(row=>propertyValue.test(row.value)) : [];
  if (!rows.length) receipt.outcome="empty";
  receipt.properties=rows;
  receipt.references=rows.map(row=>row.url);
  return {values:rows.map(({label,value})=>({label,value}))};
}

type Handler = (ctx: Context) => unknown;
function tool(purpose: string, limitation: string, source: string, permission: Permission,
  output: z.ZodType, handler: Handler, timeoutMs = 16_000, maxBytes = 1024 * 1024) {
  return {
    purpose, limitation, source, permission, output, handler, input: args,
    kind: permission !== "local" ? "external" as const
      : source === "CAS index" ? "local-reference" as const : "deterministic" as const,
    timeoutMs: permission === "local" ? 1000 : timeoutMs,
    maxBytes: permission === "local" ? 4096 : maxBytes,
    provenance: permission === "local" ? "method or reference" : "transport and evidence",
    dedup: "tool and validated input",
  };
}

export const registry = {
  inspect: tool("Find missing declarations", "Submitted values only", "input", "local",
    z.strictObject({ missing: z.array(z.string()).max(8) }), local),
  normalize: tool("Normalize units", "No chemical inference", "normalizeSolution", "local",
    z.strictObject({ temperatureK: z.number().nullable(), state: z.string().nullable(), quantity: measure, concentration: measure }), local),
  reference: tool("Check local CAS citation", "Not live verification", "CAS index", "local",
    z.strictObject({ source: z.url().nullable() }), local),
  calculate: tool("Run declared model", "Return eligibility status only", "calculate", "local",
    z.strictObject({ status: z.enum(["calculated", "unsupported", "needs-information"]), model: z.string().nullable() }), local),
  pubchemIdentity: tool("Resolve identifiers and molecular properties", "Unique corroborated records only",
    "PubChem", "pubchem", identity, resolve, 16_000, 128 * 1024),
  pubchemProperties: tool("Check solubility, dissociation and physical properties","Reference values only", "PubChem","pubchem",
    z.object({values:z.array(z.object({label:z.string(),value:z.string()})).max(12)}),properties),
  pubchemSafety: tool("Retrieve PubChem hazard records", "Substance only", "PubChem", "pubchem", citations, collect),
  niosh: tool("Check CDC occupational exposure evidence", "Exact CAS only", "CDC NIOSH", "cdc", citations, collect),
  nioshViaPubchem: tool("Check deposited NIOSH evidence after CDC failure", "PubChem transport only",
    "PubChem / NIOSH", "pubchem", citations, collect, 8000, 4 * 1024 * 1024),
  finish: { ...tool("Stop for independent review", "No approval", "controller", "local",
    z.strictObject({ review: z.literal(true) }), () => ({ review: true })), input: controllerArgs },
};
export type ToolName = keyof typeof registry;

export function sourceReader(session: ScienceSession, receipt: Receipt, signal: AbortSignal): typeof retrieve {
  return async (url, maxBytes) => {
    const { origin, pathname } = new URL(url);
    const pubchem = origin === "https://pubchem.ncbi.nlm.nih.gov" && pathname.startsWith("/rest/");
    const cdc = origin === "https://www.cdc.gov" && /^\/niosh\/npg\/npgd(?:cas|\d{4})\.html$/.test(pathname);
    if ((!pubchem && !cdc) || !session.permissions.has(pubchem ? "pubchem" : "cdc")) throw new AgentError("UNAUTHORIZED");
    const saved = session.responses.get(url);
    const entry: Exchange = { origin: pubchem ? "PubChem" : "CDC", cached: Boolean(saved), started: Date.now(), durationMs: 0 };
    if (saved) {
      receipt.exchanges.push({ ...entry, status: saved.status });
      return saved.body;
    }
    if (session.failedQueries?.has(url)) throw new AgentError("NO_PROGRESS");
    if (session.requests >= session.budget.external) throw new AgentError("BUDGET");
    signal.throwIfAborted();
    session.requests++;
    receipt.exchanges.push(entry);
    await session.reserveRead?.(receipt);
    signal.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 8000);
    try {
      const body = await retrieve(url, Math.min(maxBytes, registry[receipt.name].maxBytes), controller.signal, response => {
        entry.status = response.status;
        entry.upstreamCache = /hit/i.test(response.headers.get("x-cache") ?? response.headers.get("cf-cache-status") ?? "")
          || Number(response.headers.get("age")) > 0;
      }, cdc ? { Accept: "text/html", "User-Agent": "Aetheris-Lab/0.1 (scientific reference verification; https://github.com/4am7l/Aetheris-Lab)" } : undefined);
      if (entry.status) session.responses.set(url, { body, status: entry.status });
      return body;
    } catch (error) {
      session.failedQueries?.add(url);
      if (entry.status === 429) throw new SourceFailure("RATE_LIMITED", 429);
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      entry.durationMs = Date.now() - entry.started;
    }
  };
}
