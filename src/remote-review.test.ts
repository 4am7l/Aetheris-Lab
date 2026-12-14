import { expect, it } from "vitest";
import { digest, summary, verdict } from "../tests/remoteReview";
import { diagnostic } from "../tests/geminiDiagnostic";

it("reports only controlled categories and validated fields from Gemini failures", async () => {
  const response = Response.json({ error: { status: "INVALID_ARGUMENT", message: "private thought_signature content",
    details: [{ "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [
      { field: "contents[2].role", description: "invalid role private" },
      { field: "contents[2].parts[1].function_response.id", description: "function call id private" },
      { field: "contents[2].parts[1].private" },
    ] }] } }, { status: 400 });
  expect(await diagnostic(response)).toEqual({ category: "INVALID_ARGUMENT",
    fields: ["contents[2].role", "contents[2].parts[1].functionResponse.id"],
    hints: ["thoughtSignature", "callId", "role", "functionCall"] });
  expect(await diagnostic(Response.json({ error: { status: "private" } }))).toEqual({
    category: "UNKNOWN", fields: [], hints: [] });
  expect(await diagnostic(new Response("x".repeat(16385)))).toEqual({ category: "UNREADABLE" });
});

const date = "2026-12-14T12:00:00Z";
const owner = { id: 226231718, type: "User" };
const comment = { id: 11, commit_id: "source", user: owner, created_at: date, updated_at: date, body: ".reject nonce" };
const read = (comments: unknown) => verdict(comments, "source", "nonce", Date.parse(date));
it("binds a decision to the GitHub account, commit, review window and exact challenge", () => {
  expect(read([comment])).toEqual({ approved: false, commentId: 11 });
  for (const patch of [{ user: { ...owner, id: 42 } }, { user: { ...owner, type: "Bot" } },
    { user: null }, { commit_id: "elsewhere" }, { body: ".approve old" }, { body: ".approve nonce extra" },
    { updated_at: "2026-12-14T12:01:00Z" }, { created_at: date.replace("12:", "11:"), updated_at: date.replace("12:", "11:") }]) {
    expect(read([{ ...comment, ...patch }])).toBeUndefined();
  }
  expect(read([{ ...comment, body: ".approve nonce" }])?.approved).toBe(true);
  expect(() => read([comment, { ...comment, body: ".approve nonce" }])).toThrow();
  expect(digest(["draft", 1])).not.toBe(digest(["draft", 2]));
});
it("removes free text and private fields even from nested receipts and usage", () => {
  const hidden = "private text";
  const result = summary({ report: hidden, usage: { tokens: 12, private: hidden }, events: [hidden],
    receipts: [{ kind: "external", name: "niosh", input: "a", outcome: "success", evidence: [],
      message: hidden, exchanges: [{ origin: "CDC", status: 200, cached: false, body: hidden }] }] });
  expect(JSON.stringify(result)).not.toContain(hidden);
  expect(result.usage?.tokens).toBe(12);
  expect(() => summary({ failure: hidden })).toThrow();
});
