import { parseJson, readBytes } from "../worker/http";

// Qualification only. Never copy provider strings, even field paths, into Actions logs.
const statuses = ["INVALID_ARGUMENT", "FAILED_PRECONDITION", "PERMISSION_DENIED", "UNAUTHENTICATED",
  "NOT_FOUND", "RESOURCE_EXHAUSTED", "INTERNAL", "UNAVAILABLE", "DEADLINE_EXCEEDED"];
const topics = [
  ["thoughtSignature", /thought[ _-]?signature/i],
  ["callId", /(?:function[ _]?(?:call|response)|call)[ ._-]?(?:id|identifier)\b/i],
  ["role", /\brole\b/i],
  ["functionResponse", /function[ _]?response/i],
  ["functionCall", /function[ _]?call/i],
  ["declarations", /function[ _]?declaration/i],
  ["generationConfig", /generation[ _]?config|thinking[ _]?level|response[ _]?schema/i],
  ["apiKey", /api[ _]?key/i],
] as const;

export async function diagnostic(response: Response) {
  const bytes = await readBytes(response, 16_384);
  if (bytes instanceof Response) return { category: "UNREADABLE" };
  const parsed = parseJson(bytes) as { error?: { status?: unknown; message?: unknown; details?: unknown } } | null;
  const error = parsed?.error;
  const category = statuses.find(s => s === error?.status) ?? "UNKNOWN";
  const messages = [error?.message];
  const fields = new Set<string>();
  if (Array.isArray(error?.details)) for (const detail of error.details) {
    if (detail?.["@type"] !== "type.googleapis.com/google.rpc.BadRequest" ||
      !Array.isArray(detail.fieldViolations)) continue;
    for (const violation of detail.fieldViolations) {
      messages.push(violation?.description);
      if (typeof violation?.field !== "string") continue;
      const field = violation.field.replace(/_([a-z])/g, (_: string, c: string) => c.toUpperCase());
      if (/^(?:contents\[\d{1,2}\](?:\.role|\.parts\[\d{1,2}\](?:\.(?:thoughtSignature|function(?:Call|Response)(?:\.(?:id|name|args|response))?))?)?|tools\[\d\](?:\.functionDeclarations\[\d{1,2}\])?|toolConfig|generationConfig(?:\.(?:responseJsonSchema|thinkingConfig|maxOutputTokens))?)$/.test(field)) {
        fields.add(field);
      }
    }
  }
  return { category, fields: [...fields].slice(0, 8),
    hints: topics.filter(([, pattern]) => messages.some(m => typeof m === "string" && pattern.test(m))).map(([k]) => k) };
}
