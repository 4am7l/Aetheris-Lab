// @vitest-environment jsdom
import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Link, MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
// Warm the real lazy modules before timing route transitions in jsdom.
// React.lazy, Suspense, authentication and query loading still run on navigation.
import "../../src/impact/Workspace";
import "../../src/impact/Operation";
import { blankSolution } from "../../src/domain";
import type { AdminRequestDetail } from "../../src/review";
import { adminText } from "./i18n";

declare const jsdom: { window: { localStorage: Storage } };
const fetchMock = vi.fn<typeof fetch>();
const clients: QueryClient[] = [];
const createdAt = "2026-01-01T00:00:00Z";
// The signed-in route and review workspace load through successive asynchronous boundaries.
configure({ asyncUtilTimeout: 5000 });
function detail(id: string): AdminRequestDetail {
  return { id, status: "Submitted", createdAt, updatedAt: createdAt, archivedAt: null,
    input: { a: { ...blankSolution, name: `${id} detail` }, b: blankSolution, conditions: "" },
    images: [], evidence: [], history: [], run: null, report: null, review: null,
    approvedResult: null, canRetry: false };
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (path) => {
    const url = String(path);
    if (url === "/api/admin/session") return Response.json({ reviewer: { login: "admin" }, csrfToken: "token" });
    if (url.includes("?")) return Response.json({ requests: ["first", "second"].map((id) => ({
      id, nameA: `${id} chemical`, nameB: "Water", status: "Submitted", createdAt,
    })), next: null });
    return Response.json(detail(url.split("/").at(-1)!));
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function Navigation() {
  const navigate = useNavigate();
  return <nav aria-label="Test navigation">
    <Link to="/requests/first">Open first</Link><Link to="/requests/second">Open second</Link>
    <Link to="/reviews/first">Review first</Link>
    <button onClick={() => void navigate(-1)}>History back</button>
    <button onClick={() => void navigate(1)}>History forward</button>
  </nav>;
}
function mount(path = "/") {
  const client = new QueryClient();
  clients.push(client);
  render(<StrictMode><QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Navigation /><App />
  </MemoryRouter></QueryClientProvider></StrictMode>);
}

it("opens a read-only assessment breakdown from the authenticated sustainability dashboard", async () => {
  const fallback = fetchMock.getMockImplementation()!;
  const unavailable = { value: null, covered: 0 };
  const values = { estimate: 4, realized: null, carbon: null, verifiedCarbon: null,
    estimatedWaste: null, estimatedWasteKg: null, waste: null, wasteKg: null };
  const row = { id: "first", date: createdAt, completedAt: createdAt, status: "Approved", names: ["Sample", "Water"], ...values };
  fetchMock.mockImplementation(async (path, options) => {
    const url = String(path);
    if (url === "/api/admin/impact/directory") return Response.json({ institutions: [], departments: [], labs: [] });
    if (url.startsWith("/api/admin/impact/overview?")) return Response.json({ totals: {
      assessments: 1, completed: 1, approved: 1, incompatibilities: 0, estimatedFinancial: { value: 4, covered: 1 },
      verifiedFinancial: unavailable, carbon: unavailable, verifiedCarbon: unavailable, estimatedAvoided: unavailable,
      estimatedAvoidedKg: unavailable, avoided: unavailable, avoidedKg: unavailable,
    }, series: [], laboratories: [], chemicals: [], incompatibilities: [], log: [row], next: null });
    if (url === "/api/admin/requests/first") return Response.json({ ...detail("first"), status: "Approved", approvedResult: {
      classification: "Insufficient information", conditions: "", hazards: [], incompatibilities: [],
      storage: "", container: "", limitations: [], sources: [], reviewedAt: createdAt,
    } });
    if (url === "/api/admin/impact/green/first") return Response.json({
      liters:0.25, material:1, cost:1.25, carbon:0.02, lines:[], approved:true, action:null,
    });
    if (url === "/api/admin/impact/operations/first") return Response.json({
      ...row, assessed: { liters: 0.25, kilograms: null }, fixedGuide: [],
    });
    return fallback(path, options);
  });
  mount("/impact");
  expect(await screen.findByRole("heading", { name: "Cumulative totals" })).toBeTruthy();
  const link = screen.getByRole("link", { name: /Sample · Water/ });
  fireEvent.click(link);
  fireEvent.click(await screen.findByText("Reviewed statistics and impact PDF"));
  expect(await screen.findByRole("heading", { name: "Verified real-world outcomes" })).toBeTruthy();
  expect(await screen.findByText("1.25 JOD")).toBeTruthy();
  expect(screen.getByText("4.000 JOD")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /submit for verification|save estimate/i })).toBeNull();
  expect(fetchMock.mock.calls.filter(([path]) => String(path).startsWith("/api/admin/impact"))
    .every(([, options]) => options?.method === "GET")).toBe(true);
}, 15_000);

it("queues a failed assessment for the same request and shows the retry confirmation", async () => {
  const failed: AdminRequestDetail = {
    ...detail("first"), status: "Pending Review", canRetry: true,
    run: { id: "failed-run", status: "failed", failureCode: "AI_TIMEOUT", provider: "gemini", model: "gemini-4-hydrogen" },
  };
  const reply = deferred();
  const retry = vi.fn();
  let queued = false;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path, options) => {
    if (path === "/api/admin/requests/first") return Response.json(queued ? detail("first") : failed);
    if (path === "/api/admin/requests/first/retry") {
      retry(options?.method, new Headers(options?.headers).get("X-CSRF-Token"), JSON.parse(String(options?.body)));
      return reply.promise;
    }
    return fallback(path, options);
  });
  mount("/requests/first");
  const button = await screen.findByRole("button", { name: adminText("retryAgent") });
  fireEvent.click(button);
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
  expect(retry).toHaveBeenCalledExactlyOnceWith("POST", "token", { runId: "failed-run" });
  queued = true;
  reply.resolve(Response.json({ status: "Submitted" }));
  expect(await screen.findByText(adminText("agentRetryQueued"))).toBeTruthy();
  expect(screen.queryByRole("button", { name: adminText("retryAgent") })).toBeNull();
});

it("reviews independent declarations and submits corrected bilingual scientific and waste assessments", async () => {
  const evidenceId = "cd682442-bf0c-4d70-a803-5259ed9d0d83";
  const request: AdminRequestDetail = {
    ...detail("first"),
    status: "Pending Review",
    input: {
      a: { ...blankSolution, name: "Sample A", solvent: "Neat", purity: "98.5", ph: "Not Applicable", classifications: ["Organic", "Alcohol"] },
      b: { ...blankSolution, name: "Sample B", solvent: "Pure", purity: "Unknown", ph: "-0.4", classifications: ["Salt", "Other"],
        customClassification: "Custom class" },
      conditions: "",
    },
    images: [{ id: "photo", solution: "A" }],
    run: { id: "7ded9144-6a1d-4fa7-989e-4bbf82680ddb", status: "completed", failureCode: null,
      provider: "gemini", model: "gemini-4-hydrogen" },
    report: {
      identities: [], gaps: [], assessment: null,
      scientificReport: { version: 1, origin: "gemini", findings: [
        { topic: "safety", code: "reviewRequired", basis: "interpretation", referenceIds: [] },
      ] },
      wasteAssessment: { classifications: ["Undetermined"], supportedClassifications: [], basis: "insufficient",
        referenceIds: [evidenceId], hazardReferenceIds: [], missing: [{ code: "mixtureEvidence" }] },
    },
    evidence: [{
      id: evidenceId, source: "PubChem", solution: "A",
      kind: "identity", title: "Reference substance", url: "https://pubchem.ncbi.nlm.nih.gov/compound/962",
      excerpt: "CID 962 · H2O", retrievedAt: createdAt,
    }],
  };
  const approval = vi.fn();
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path, options) => {
    if (path === "/api/admin/requests/first") return Response.json(request);
    if (path === "/api/admin/requests/first/decision") {
      expect(new Headers(options?.headers).get("X-CSRF-Token")).toBe("token");
      approval(JSON.parse(String(options?.body)));
      return Response.json({ status: "Approved" });
    }
    return fallback(path, options);
  });
  mount("/requests/first");
  fireEvent.click(await screen.findByText("Expand all", { selector: "button" }));
  expect(await screen.findByRole("heading", { name: adminText("geminiScientificReport") })).toBeTruthy();
  expect((await screen.findByRole("img", { name: /solution A/i })).getAttribute("src")).toBe("/api/admin/requests/first/images/photo");
  expect(screen.getByText("98.5%")).toBeTruthy();
  expect(screen.getByText("Not Applicable")).toBeTruthy();
  expect(screen.getByText("-0.4")).toBeTruthy();
  expect(screen.getByText(/Custom class/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: adminText("chemicalWasteAssessment") })).toBeTruthy();
  fireEvent.click(screen.getByLabelText(adminText("language")));
  expect(screen.getByText(adminText("chemicalWasteAssessment", "ar"), { selector: "legend" })).toBeTruthy();
  expect(screen.getByText("غير مخفّف")).toBeTruthy();
  expect(document.documentElement.dir).toBe("rtl");
  fireEvent.click(screen.getByLabelText(adminText("language", "ar")));

  fireEvent.click(screen.getByRole("button", { name: adminText("copyScientificSections") }));
  // Avoid recomputing accessible names for every multiline field after each edit.
  // Locate the labelled textarea first, then verify its role, visibility and accessible name.
  function reviewTextbox(name: string | RegExp) {
    const control = screen.getByLabelText(name, {
      selector: "textarea", normalizer: value => value.replace(/\s*\*\s*$/, "").trim(),
    });
    return within(control.parentElement!).getByRole("textbox", { name });
  }
  const field = reviewTextbox(/Overall chemical safety assessment · English/);
  expect((field as HTMLInputElement).value).toContain("indeterminate");
  fireEvent.change(field, { target: { value: "Safety classification remains indeterminate after review." } });
  const arabic = reviewTextbox(/Overall chemical safety assessment · العربية/);
  expect(arabic.getAttribute("dir")).toBe("rtl");
  fireEvent.change(arabic, { target: { value: "ظل تصنيف السلامة غير محسوم بعد المراجعة." } });
  for (const key of ["reviewerNotes", "storageAssessment", "containerAssessment"] as const) {
    fireEvent.change(reviewTextbox(adminText(key)), { target: { value: "Reviewer assessment." } });
  }
  const citations = screen.getByRole("group", { name: adminText("evidenceSelection") });
  fireEvent.click(within(citations).getByRole("checkbox", { name: /A · Reference substance/ }));
  const waste = within(screen.getByText(adminText("chemicalWasteAssessment"), { selector: "legend" }).closest("fieldset")!);
  expect(waste.getByLabelText<HTMLInputElement>("Undetermined").checked).toBe(true);
  fireEvent.click(waste.getByLabelText("Aqueous waste"));
  fireEvent.click(waste.getByLabelText("Inorganic waste"));
  expect(waste.getByLabelText<HTMLInputElement>("Undetermined").checked).toBe(false);
  fireEvent.click(waste.getByRole("button", { name: adminText("wasteAddReference") }));
  fireEvent.change(waste.getByRole("textbox", { name: adminText("sourceTitle") }), { target: { value: "Reviewed formulation" } });
  fireEvent.change(waste.getByRole("textbox", { name: adminText("sourceUrl") }), { target: { value: "https://example.org/formulation" } });
  const verified = waste.getByLabelText<HTMLInputElement>(adminText("wasteAttestation"));
  fireEvent.click(verified);
  fireEvent.change(waste.getByLabelText(/Scientific justification · English/),
    { target: { value: "Verified the proposed waste categories against the formulation evidence." } });
  const wasteArabic = waste.getByLabelText(/Scientific justification · العربية/);
  expect(wasteArabic.getAttribute("dir")).toBe("rtl");
  fireEvent.change(wasteArabic, { target: { value: "تأكد المراجع من فئات النفايات في المرجع." } });
  expect(verified.checked).toBe(false);
  fireEvent.click(screen.getByLabelText(adminText("verifyEligibility")));
  fireEvent.click(screen.getByRole("checkbox", { name: adminText("reviewAttestation") }));
  fireEvent.click(screen.getByRole("button", { name: adminText("publishConfirm") }));
  expect(approval).not.toHaveBeenCalled();
  expect(screen.getByText(adminText("verifyWaste"))).toBeTruthy();
  expect((reviewTextbox(adminText("reviewerNotes")) as HTMLTextAreaElement).value).toBe("Reviewer assessment.");
  const publish = screen.getByRole<HTMLButtonElement>("button", { name: adminText("publishConfirm") });
  expect(publish.disabled).toBe(true);
  fireEvent.click(verified);
  expect(publish.disabled).toBe(false);
  fireEvent.change(reviewTextbox(adminText("storageAssessment")), {target:{value:" "}});
  expect(publish.disabled).toBe(true);
  expect(screen.getByText(adminText("storageRequired"))).toBeTruthy();
  fireEvent.change(reviewTextbox(adminText("storageAssessment")), {target:{value:"Reviewer assessment."}});
  expect(publish.disabled).toBe(false);
  fireEvent.click(publish);
  await waitFor(() => expect(approval).toHaveBeenCalledWith(expect.objectContaining({
    runId: request.run?.id,
    decision: "Approved",
    result: expect.objectContaining({
      scientificSections: [{
        topic: "safety", en: "Safety classification remains indeterminate after review.",
        ar: "ظل تصنيف السلامة غير محسوم بعد المراجعة.", referenceIds: [],
      }],
      wasteAssessment: expect.objectContaining({
        classifications: ["Aqueous waste", "Inorganic waste"], referenceIds: [evidenceId], attestation: true,
        justification: { en: "Verified the proposed waste categories against the formulation evidence.", ar: "تأكد المراجع من فئات النفايات في المرجع." },
        mixtureSources: [{ title: "Reviewed formulation", url: "https://example.org/formulation" }],
      }),
    }),
  })));
}, 600_000);

function mockManagement() {
  const records = new Map([["first", detail("first")], ["second", detail("second")]]);
  const changes: { action: string; ids: string[] }[] = [];
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path, options) => {
    const url = new URL(String(path), "https://admin.example");
    if (url.pathname === "/api/admin/requests/manage") {
      expect(options?.method).toBe("POST");
      expect(new Headers(options?.headers).get("X-CSRF-Token")).toBe("token");
      const change = JSON.parse(String(options?.body)) as typeof changes[number];
      changes.push(change);
      for (const id of change.ids) {
        if (change.action === "delete") records.delete(id);
        else records.get(id)!.archivedAt = change.action === "archive" ? createdAt : null;
      }
      return Response.json({ changed: change.ids.length });
    }
    if (url.pathname === "/api/admin/requests") {
      const archived = url.searchParams.has("archived");
      return Response.json({ requests: Array.from(records.values()).filter((record) => Boolean(record.archivedAt) === archived)
        .map(({ id, createdAt: time }) => ({ id, createdAt: time, nameA: `${id} chemical`, nameB: "Water", status: "Submitted" })), next: null });
    }
    if (url.pathname.startsWith("/api/admin/requests/")) {
      const record = records.get(url.pathname.split("/").at(-1)!);
      return record ? Response.json(record) : Response.json({}, { status: 404 });
    }
    return fallback(path, options);
  });
  return changes;
}

it("archives a selected record and restores it from the archived view", async () => {
  const changes = mockManagement();
  mount();
  // Wait for the row text before resolving its accessible link. Avoid repeatedly
  // computing names across the entire queue while a refetch is pending.
  async function row(name: RegExp) {
    const label = await screen.findByText(name);
    const entry = within(label.closest("a")!.parentElement!);
    expect(entry.getByRole("link", { name })).toBeTruthy();
    return entry;
  }
  function clickButton(name: string) {
    const button = screen.getByText(name, { selector: "button" });
    fireEvent.click(within(button.parentElement!).getByRole("button", { name }));
  }
  const active = await row(/first chemical/);
  clickButton("Manage records");
  fireEvent.click(active.getByRole("checkbox", { name: "Select request first" }));
  clickButton("Archive");
  await waitFor(() => expect(screen.queryByText(/first chemical/)).toBeNull());
  expect(screen.queryByRole("link", { name: /first chemical/ })).toBeNull();
  await row(/second chemical/);
  clickButton("Archived requests");
  const archived = await row(/first chemical/);
  fireEvent.click(archived.getByRole("checkbox", { name: "Select request first" }));
  clickButton("Restore");
  await screen.findByText("No requests match this filter.");
  clickButton("Active requests");
  await row(/first chemical/);
  expect(changes).toEqual([{ action: "archive", ids: ["first"] }, { action: "restore", ids: ["first"] }]);
});

it("confirms bulk deletion and never sends a delete on cancel", async () => {
  const changes = mockManagement();
  mount();
  await screen.findByRole("link", { name: /first chemical/ });
  fireEvent.click(screen.getByRole("button", { name: "Manage records" }));
  for (const id of ["first", "second"]) fireEvent.click(screen.getByRole("checkbox", { name: `Select request ${id}` }));
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  let dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/Records to delete: 2/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(changes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Delete permanently" }));
  await screen.findByText("No requests match this filter.");
  expect(changes).toEqual([{ action: "delete", ids: ["first", "second"] }]);
});

it("deletes only the open request from its details and returns to the queue", async () => {
  const changes = mockManagement();
  mount("/requests/first");
  await screen.findByText("first detail");
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Delete permanently" }));
  await screen.findByRole("link", { name: /second chemical/ });
  expect(screen.queryByRole("link", { name: /first chemical/ })).toBeNull();
  expect(changes).toEqual([{ action: "delete", ids: ["first"] }]);
});
it("opens a review by clicking the actual queue link without reloading", async () => {
  const pending = deferred();
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((path, options) => String(path).endsWith("/first")
    ? pending.promise.then((response) => response.clone()) : fallback(path, options));
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  expect(await screen.findByRole("heading", { name: "Review request" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Loading");
  await act(async () => { pending.resolve(Response.json(detail("first"))); });
  expect(await screen.findByText("first detail")).toBeTruthy();
});
it.each(["/requests/first", "/reviews/first"])("loads the direct detail URL %s", async (path) => {
  mount(path);
  expect(await screen.findByText("first detail")).toBeTruthy();
});
it("opens the review alias through client navigation", async () => {
  mount();
  await screen.findByRole("link", { name: /first chemical/ });
  fireEvent.click(screen.getByRole("link", { name: "Review first" }));
  expect(await screen.findByText("first detail")).toBeTruthy();
});
it("preserves Arabic and RTL during detail navigation", async () => {
  localStorage.setItem("aetheris.lang", "ar");
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  expect(screen.getByRole("heading", { name: adminText("adminRequest", "ar") })).toBeTruthy();
  expect(document.documentElement.dir).toBe("rtl");
});
it("navigates between reviews and through browser history", async () => {
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Open second" }));
  expect(await screen.findByText("second detail")).toBeTruthy();
  expect(screen.queryByText("first detail")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "History back" }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "History back" }));
  expect(await screen.findByRole("link", { name: /first chemical/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "History forward" }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "History forward" }));
  expect(await screen.findByText("second detail")).toBeTruthy();
}, 30_000);
it("opens reviews and restores the queue when scrollTo returns a promise", async () => {
  const scrollTo = vi.mocked(window.scrollTo).mockImplementation(() => Promise.resolve());
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "History back" }));
  expect(await screen.findByRole("link", { name: /first chemical/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "History forward" }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
});
it("cancels the abandoned review and ignores its late response", async () => {
  const pending = deferred();
  const signals: AbortSignal[] = [];
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((path, options) => {
    if (String(path).endsWith("/first")) {
      signals.push(options!.signal!);
      // Deliberately resolve even after cancellation to exercise stale responses.
      return pending.promise.then((response) => response.clone());
    }
    return fallback(path, options);
  });
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  await waitFor(() => expect(signals.length).toBeGreaterThan(0));
  fireEvent.click(screen.getByRole("link", { name: "Open second" }));
  expect(await screen.findByText("second detail")).toBeTruthy();
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  await act(async () => { pending.resolve(Response.json(detail("first"))); });
  expect(screen.queryByText("first detail")).toBeNull();
  expect(screen.getByText("second detail")).toBeTruthy();
});
it.each(["http", "network"])("shows a retryable %s failure during navigation", async (failure) => {
  let allowSuccess = false;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((path, options) => {
    if (String(path).endsWith("/first") && !allowSuccess) {
      return failure === "http" ? Promise.resolve(Response.json({}, { status: 500 }))
        : Promise.reject(new TypeError("Failed to fetch"));
    }
    return fallback(path, options);
  });
  mount();
  fireEvent.click(await screen.findByRole("link", { name: /first chemical/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/Unable|load|request/i);
  allowSuccess = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("first detail")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("accepts an explicitly designated study without requiring duplicate citation entry", async () => {
  const { ReviewForm } = await import("./ReviewForm");
  const submit = vi.fn();
  const id = crypto.randomUUID();
  const request: AdminRequestDetail = {
    ...detail(crypto.randomUUID()), status: "Pending Review",
    run: { id: crypto.randomUUID(), status: "completed", provider: "autonomous-gemini", model: null, failureCode: null },
    report: { identities: [], gaps: [], assessment: null, autonomous: { limited: true, limitations: [] },
      wasteAssessment: { classifications: ["Undetermined"], basis: "insufficient", supportedClassifications: [],
        missing: [{ code: "identity" }], referenceIds: [], hazardReferenceIds: [] } },
    evidence: [{ id, source: "PubChem", solution: "A", kind: "identity", title: "Test citation",
      url: "https://pubchem.ncbi.nlm.nih.gov/compound/962", excerpt: "fixture", retrievedAt: createdAt }],
  };
  const { container } = render(<ReviewForm request={request} busy={false} onSubmit={submit} />);
  const form = container.querySelector("form")!;
  for (const field of form.querySelectorAll<HTMLTextAreaElement>("textarea[required]")) {
    if (!field.value) fireEvent.change(field, { target: { value: "Insufficient information for a conclusion." } });
  }
  fireEvent.submit(form);
  expect(screen.getByText(adminText("verifyReport"))).toBeTruthy();
  expect(screen.getByText(adminText("verifyWaste"))).toBeTruthy();
  fireEvent.click(screen.getByLabelText(adminText("reviewAttestation")));
  fireEvent.click(screen.getByLabelText(adminText("wasteAttestation")));
  fireEvent.submit(form);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText(adminText("referenceRequired"))).toBeTruthy();
  expect(screen.getByText(adminText("classificationRequired"))).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Aqueous waste"));
  fireEvent.click(screen.getByText(adminText("addReference")));
  fireEvent.change(screen.getByLabelText(/Reference title/), {target:{value:"Formulation study"}});
  fireEvent.change(screen.getByLabelText(/Reference URL/), {target:{value:"https://example.org/study"}});
  expect(screen.queryByText(adminText("referenceRequired"))).toBeNull();
  expect(form.querySelector("#review-errors")?.textContent).toContain(adminText("wasteMixtureEvidenceRequired"));
  fireEvent.click(screen.getByText(/Use for waste classification/));
  fireEvent.click(screen.getByLabelText(adminText("verifyEligibility")));
  fireEvent.click(screen.getByLabelText(adminText("wasteAttestation")));
  fireEvent.submit(form);
  expect(submit).toHaveBeenCalledOnce();
  expect(submit.mock.calls[0][0].result.wasteAssessment.mixtureSources).toEqual(
    [{title:"Formulation study",url:"https://example.org/study"}]);
}, 600_000);

it("distinguishes actionable response codes without rendering untrusted text", async () => {
  const { adminAction, AdminError, reviewFailure } = await import("./api");
  fetchMock.mockResolvedValueOnce(Response.json({error:"INCOMPLETE"},{status:409}));
  const error = await adminAction("test","decision",{},"fixture").catch(e => e);
  expect(reviewFailure(error)).toBe("checkRun");
  expect(reviewFailure(new AdminError(409,"STALE_REVIEW"))).toBe("adminStale");
  expect(reviewFailure(new AdminError(400,"INVALID_EVIDENCE"))).toBe("checkEvidence");
  expect(reviewFailure(new AdminError(403,"FORBIDDEN"))).toBe("reviewSession");
  expect(reviewFailure(new AdminError(500,"untrusted"))).toBe("reviewNetwork");
});
