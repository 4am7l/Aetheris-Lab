import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const repo = "4am7l/Aetheris-Lab";
const owner = 226231718;
const count = z.int().nonnegative();
const code = z.string().regex(/^[A-Z_]{2,50}$/);
const tool = z.object({
  name: z.enum(["pubchemIdentity", "pubchemProperties", "pubchemSafety", "niosh", "nioshViaPubchem"]),
  input: z.enum(["a", "b"]), outcome: z.enum(["success", "failed", "empty", "cached", "ambiguous"]),
  evidence: z.array(z.uuid()), exchanges: z.array(z.object({
    origin: z.enum(["PubChem", "CDC"]), cached: z.boolean(), status: count.optional(),
  })),
});
const trace = z.object({
  status: z.enum(["awaiting_human_review", "running", "failed", "interrupted"]).optional(),
  failure: code.nullish(), receipts: z.array(z.object({ kind: z.string() }).passthrough()).optional(),
  usage: z.object({ calls: count.optional(), tokens: count.optional(), requests: count.optional(),
    functions: count.optional(), uncertain: z.boolean().optional(), attempts: count.optional() }).optional(),
  revisions: z.array(z.unknown()).optional(), events: z.array(z.unknown()).optional(),
  initial: z.object({ plan: z.object({ steps: z.array(z.object({
    capability: z.enum(["inspect", "normalize", "reference", "calculate"]), input: z.enum(["a", "b", "request"]),
  })) }) }).nullish(),
});
export function summary(raw: unknown) {
  const data = trace.parse(raw);
  return { status: data.status, failure: data.failure, usage: data.usage, revisions: data.revisions?.length,
    events: data.events?.length, steps: data.initial?.plan.steps,
    receipts: data.receipts?.filter(r => r.kind === "external").map(r => tool.parse(r)) };
}

export function emit(data: object) {
  appendFileSync(process.env.AETHERIS_SUMMARY!, JSON.stringify(data) + "\n");
}

const comment = z.object({
  id: count, user: z.object({ id: count, type: z.string() }).nullable(), commit_id: z.string(),
  body: z.string(), created_at: z.string(), updated_at: z.string(),
});
export function verdict(raw: unknown, sha: string, challenge: string, start: number) {
  const decisions = z.array(comment).parse(raw).filter(c =>
    c.user?.id === owner && c.user.type === "User" && c.commit_id === sha &&
    c.created_at === c.updated_at && Date.parse(c.created_at) >= start &&
    [".approve " + challenge, ".reject " + challenge].includes(c.body.trim()));
  if (decisions.length > 1) throw new Error("Conflicting reviews");
  const match = decisions[0];
  if (match) return { approved: match.body.trim() === ".approve " + challenge, commentId: match.id };
}

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function waitForOwner(hash: string, rawLinks: unknown, gaps: number) {
  const sha = z.string().regex(/^[0-9a-f]{40}$/).parse(process.env.AETHERIS_SOURCE);
  const run = z.string().regex(/^\d+$/).parse(process.env.GITHUB_RUN_ID);
  const attempt = z.string().regex(/^\d+$/).parse(process.env.GITHUB_RUN_ATTEMPT);
  const challenge = [run, attempt, randomUUID(), hash].join(".");
  const links = z.array(z.object({ id: z.uuid(), url: z.string().regex(
    /^https:\/\/(?:pubchem\.ncbi\.nlm\.nih\.gov\/compound\/\d+(?:#[\w%.-]+)?|www\.cdc\.gov\/niosh\/npg\/npgd\d{4}\.html)$/,
  ) })).parse(rawLinks);
  const start = Math.floor(Date.now() / 1000) * 1000;
  emit({ stage: "private_draft_validated", gaps, links,
    proposed: "Insufficient information. No mixture safety determination. Synthetic reviewer selection of aqueous waste only. No disposal authorization. Mixture evidence required.",
    reviewAt: "https://github.com/" + repo + "/commit/" + sha,
    approve: ".approve " + challenge, reject: ".reject " + challenge, seconds: 600 });
  const deadline = start + 600_000;
  while (Date.now() < deadline) {
    await delay(12_000);
    if (Date.now() >= deadline) break;
    const response = await fetch("https://api.github.com/repos/" + repo + "/commits/" + sha + "/comments?per_page=100", {
      headers: { Authorization: "Bearer " + process.env.AETHERIS_COMMENT_TOKEN, "Cache-Control": "no-cache" },
      redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || response.headers.get("link")?.includes('rel="next"')) throw new Error("Review unavailable");
    const result = verdict(await response.json(), sha, challenge, start);
    if (result && Date.now() < deadline) {
      emit({ stage: result.approved ? "owner_approved" : "owner_rejected", commentId: result.commentId });
      if (!result.approved) throw new Error("Rejected");
      return;
    }
  }
  emit({ stage: "expired" });
  throw new Error("Review expired");
}
