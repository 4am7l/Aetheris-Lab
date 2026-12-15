// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Assessment, Controls } from "../../src/components/Assessment";
import { fireEvent, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageContext } from "../../src/text";
import { AgentActivity } from "./AgentActivity";

const step = { id: "s1", capability: "inspect", input: "a" };
const data = {
  status: "interrupted", review: "Pending Review", started: "2026-12-14T00:00:00Z",
  initial: { plan: { steps: [step] } }, plan: { steps: [step] }, completed: ["s1"],
  revisions: [{ id: "r1", trigger: "insufficient", change: { require: "niosh", input: "a" } }],
  pending: "niosh", receipts: [{ name: "pubchemIdentity", input: "a", outcome: "success",
    source: "PubChem", finished: 1234, exchanges: [{ origin: "PubChem", cached: true }], evidence: ["ref"] }],
  evidence: [{ id: "ref", title: "Ethanol", source: "PubChem", url: "https://pubchem.ncbi.nlm.nih.gov/compound/702" }],
  usage: { calls: 3 }, limitations: [], events: [{ sequence: 5, time: "2026-12-14T00:00:01Z", kind: "plan_revised" }],
};
function show(lang: "en" | "ar", response: Response) {
  vi.stubGlobal("fetch", vi.fn(async () => response));
  render(<LanguageContext.Provider value={lang}><QueryClientProvider client={new QueryClient()}>
    <Assessment><Controls /><AgentActivity id="fixture" /></Assessment>
  </QueryClientProvider></LanguageContext.Provider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["en", "ar"] as const)("shows recovery events and the selected provider in %s", async lang => {
  const kinds = ["temporary_ai_interruption", "retrying_ai_request", "switching_to_backup_provider",
    "continuing_assessment", "all_providers_temporarily_unavailable", "model_reserved"];
  show(lang, Response.json({ ...data, events: kinds.map((kind, sequence) => ({
    sequence, time: data.started, kind, ...(kind === "model_reserved" && { provider: "groq", model: "openai/gpt-oss-120b" }),
  })) }));
  expect(await screen.findByText("groq / openai/gpt-oss-120b")).toBeTruthy();
  expect(screen.getByText(lang === "ar" ? /التحويل إلى مزود احتياطي/ : /switching to backup provider/)).toBeTruthy();
  expect(screen.getByText(lang === "ar" ? /جميع المزودين/ : /all providers temporarily unavailable/)).toBeTruthy();
});

it.each(["en", "ar"] as const)("shows real plan history, cached citations and incomplete state in %s", async lang => {
  const ar = lang === "ar";
  show(lang, Response.json(data));
  expect(screen.getByRole("status",{hidden:true}).textContent).toContain(ar ? "تحميل" : "Loading");
  fireEvent.click(screen.getByText(ar?"توسيع الكل":"Expand all"));
  expect((await screen.findByRole("alert")).textContent).toContain(ar ? "غير مكتمل" : "Incomplete");
  expect(screen.getByText(ar ? "الخطة الأولية" : "Initial plan")).toBeTruthy();
  expect(screen.getByText(ar ? "الخطة الحالية" : "Current plan")).toBeTruthy();
  expect(screen.getByText(/r1/)).toBeTruthy();
  expect(screen.getByText(ar ? /الذاكرة المؤقتة/ : /cached/)).toBeTruthy();
  expect(screen.getByText(ar ? /تعديل الخطة/ : /plan revised/)).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe(data.evidence[0].url);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("distinguishes unavailable activity from an empty run", async () => {
  show("en", new Response(null, { status: 503 }));
  fireEvent.click(screen.getByText("Expand all"));
  expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
  cleanup();
  show("en", Response.json({ ...data, receipts: [], events: [] }));
  expect(await screen.findByText("No completed operations")).toBeTruthy();
});
