// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blankSolution, solventOptions } from "./domain";
import { ar, en } from "./i18n";
import Analysis from "./pages/Analysis";
import Receipt from "./pages/Receipt";
import Requests from "./pages/Requests";
import { getServiceStatus } from "./services/publicRequests";
import { saveReceipt } from "./services/receipts";
import { LanguageContext, TextContext } from "./text";

declare const jsdom: { window: Pick<Window, "localStorage"> };

configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 15000 });

const id = "7f8cc568-039d-4ba3-97b4-709444133fad";
const token = "a".repeat(64);
const receiptPath = "/requests/" + id + "/receipt";
const storageKey = "aetheris.receipt.v1." + id;
const receipt = {
  id,
  status: "Submitted",
  createdAt: "2026-11-20T12:00:00.000Z",
  updatedAt: "2026-11-20T12:00:00.000Z",
} as const;
const fetchMock = vi.fn<typeof fetch>();

function Location() {
  const { pathname, search, hash } = useLocation();
  return <output aria-label="Current URL">{pathname + search + hash}</output>;
}

function mount(path = "/analysis", language: "en" | "ar" = "en") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <LanguageContext value={language}><TextContext value={(key) => language === "ar" ? ar[key] ?? en[key] : en[key]}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Location />
          <Routes>
            <Route path="/analysis" element={<Analysis />} />
            <Route path="/requests" element={<Requests />} />
            <Route path="/requests/:id/receipt" element={<Receipt />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </TextContext></LanguageContext>,
  );
}

function enterSolution(letter: "A" | "B", name: string) {
  const card = screen
    .getByRole("heading", { name: "Solution " + letter })
    .closest("section")!;
  fireEvent.click(within(card).getByRole("button", { name: en.manual }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox", { name: en.name }), {
    target: { value: name },
  });
  for (const [field,value] of Object.entries({formula:"H2O", concentration:"1",quantity:"10"})) {
    fireEvent.change(dialog.querySelector("#input-"+letter+"-"+field)!, {target:{value}});
  }
  for (const [label,value] of [[en.unit,"mol/L"],[en.quantityUnit,"mL"],[en.state,"Liquid"]]) {
    fireEvent.change(within(dialog).getByRole("combobox",{name:label}),{target:{value}});
  }
  return dialog;
}

function fillRequest() {
  for (const letter of ["A", "B"] as const) {
    const dialog = enterSolution(letter, "Sample " + letter);
    fireEvent.click(within(dialog).getByRole("button", { name: en.confirm }));
  }
  fireEvent.change(screen.getByRole("textbox", { name: en.conditions }), {
    target: { value: "Room temperature" },
  });
  return screen.getByRole("button", { name: en.submitRequest });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).startsWith("/api/impact/green/")) {
      return Promise.resolve(Response.json({lines:[],liters:0.75,cost:null,material:null,carbon:null,approved:false}));
    }
    return fetchMock(...args);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real submission", () => {
  it("posts the exact form contract once for two rapid clicks and tracks the returned receipt", async () => {
    let respond!: (response: Response) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            respond = resolve;
          }),
      )
      .mockResolvedValueOnce(Response.json(receipt));
    mount();
    const submit = fillRequest();

    act(() => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, request] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/requests");
    expect(request).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(request?.body as string)).toEqual({
      a: { ...blankSolution, concentration: "1", unit: "mol/L", quantity: "10", quantityUnit: "mL", state: "Liquid", formula:"H2O", name: "Sample A", ph: "Unknown" },
      b: { ...blankSolution, concentration: "1", unit: "mol/L", quantity: "10", quantityUnit: "mL", state: "Liquid", formula:"H2O", name: "Sample B", ph: "Unknown" },
      conditions: "Room temperature",
    });
    expect(
      (screen.getByRole("button", { name: en.submitting }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    respond(
      Response.json({ ...receipt, trackingToken: token }, { status: 201 }),
    );
    expect(
      await screen.findByRole("heading", { name: en.receipt }),
    ).toBeTruthy();
    expect(screen.getByText(id)).toBeTruthy();
    expect(screen.getByText(en.submitted)).toBeTruthy();
    expect(
      screen
        .getByText(new Date(receipt.createdAt).toLocaleString())
        .closest("time")?.dateTime,
    ).toBe(receipt.createdAt);
    expect(screen.getByRole("heading", { name: en.noVerdict })).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]).toEqual([
      "/api/requests/" + id,
      expect.objectContaining({
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
        redirect: "error",
      }),
    ]);
    expect(
      JSON.parse(localStorage.getItem(storageKey) ?? "").trackingToken,
    ).toBe(token);
    expect(screen.getByLabelText("Current URL").textContent).toBe(receiptPath);
    expect(document.body.textContent).not.toContain(token);
  });

  it.each(solventOptions)("keeps pH available for the %s solvent selection", (solvent) => {
    mount();
    const dialog = within(enterSolution("A", "Sample A"));
    const selection = dialog.getByRole<HTMLSelectElement>("combobox", { name: en.solvent });
    expect([...selection.options].map((option) => option.value)).toEqual(["Water", "Neat", "Pure", "Unknown", "Other"]);
    fireEvent.change(selection, { target: { value: solvent } });
    expect(Boolean(dialog.queryByRole("textbox", { name: en.purity }))).toBe(solvent === "Neat" || solvent === "Pure");
    expect(Boolean(dialog.queryByRole("textbox", { name: en.customSolvent }))).toBe(solvent === "Other");
    const ph = dialog.getByRole<HTMLSelectElement>("combobox", { name: en.phStatus });
    expect([...ph.options].map((option) => option.value)).toEqual(["Unknown", "Not Applicable", "manual"]);
    fireEvent.change(ph, { target: { value: "manual" } });
    expect(dialog.getByRole("textbox", { name: en.preMixingPh })).toBeTruthy();
    expect(dialog.queryByText(en.chemicalWasteAssessment)).toBeNull();
  });

  it("submits different Pure and Neat declarations, including unknown purity and inapplicable pH", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: "INVALID_REQUEST" }, { status: 400 }));
    mount();
    const a = within(enterSolution("A", "Sample A"));
    fireEvent.change(a.getByRole("combobox", { name: en.solvent }), { target: { value: "Pure" } });
    const purity = a.getByRole<HTMLInputElement>("textbox", { name: en.purity });
    expect(purity.value).toBe("");
    expect(purity.placeholder).toBe(en.unknown);
    fireEvent.change(purity, { target: { value: "101" } });
    fireEvent.click(a.getByRole("button", { name: en.confirm }));
    expect(a.getByText(en.purityInvalid)).toBeTruthy();
    fireEvent.change(purity, { target: { value: "98.5" } });
    fireEvent.change(a.getByRole("combobox", { name: en.phStatus }), { target: { value: "manual" } });
    fireEvent.change(a.getByRole("textbox", { name: en.preMixingPh }), { target: { value: "-0.25" } });
    for (const name of ["Organic", "Alcohol", "Other"]) fireEvent.click(a.getByRole("checkbox", { name }));
    fireEvent.change(a.getByRole("textbox", { name: en.customClassification }), { target: { value: "Supplier grade" } });
    fireEvent.click(a.getByRole("button", { name: en.confirm }));

    const b = within(enterSolution("B", "Sample B"));
    fireEvent.change(b.getByRole("combobox", { name: en.solvent }), { target: { value: "Neat" } });
    expect(b.getByRole<HTMLInputElement>("textbox", { name: en.purity }).value).toBe("");
    fireEvent.change(b.getByRole("combobox", { name: en.phStatus }), { target: { value: "Not Applicable" } });
    fireEvent.click(b.getByRole("checkbox", { name: "Salt" }));
    fireEvent.click(b.getByRole("button", { name: en.confirm }));
    fireEvent.click(screen.getByRole("button", { name: en.submitRequest }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      a: { solvent: "Pure", purity: "98.5", ph: "-0.25", classifications: ["Organic", "Alcohol", "Other"], customClassification: "Supplier grade" },
      b: { solvent: "Neat", purity: "Unknown", ph: "Not Applicable", classifications: ["Salt"] },
    });
  });

  it("localizes the classified inputs and accepts an independent custom solvent name in Arabic", () => {
    mount("/analysis", "ar");
    const card = screen.getByRole("heading", { name: `${ar.solution} A` }).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: ar.manual }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox", { name: ar.name }), { target: { value: "عيّنة" } });
    for (const [key,value] of Object.entries({formula:"H2O",quantity:"10",concentration:"1"})) {
      fireEvent.change(document.getElementById("input-A-"+key)!,{target:{value}});
    }
    for (const [name,value] of [[ar.unit,"mol/L"],[ar.quantityUnit,"mL"],[ar.state,"Liquid"]]) {
      fireEvent.change(dialog.getByRole("combobox",{name}),{target:{value}});
    }
    const solvent = dialog.getByRole<HTMLSelectElement>("combobox", { name: ar.solvent });
    expect([...solvent.options].map(({ text }) => text)).toEqual(["الماء", "غير مخفّف", "نقي", "غير معروف", "أخرى"]);
    fireEvent.change(solvent, { target: { value: "Other" } });
    fireEvent.change(dialog.getByRole("textbox", { name: ar.customSolvent }), { target: { value: "مذيب موثق" } });
    expect(dialog.getByRole("group", { name: ar.chemicalClassification })).toBeTruthy();
    expect(dialog.getByRole("option", { name: ar.notApplicable })).toBeTruthy();
    expect(dialog.queryByText(ar.chemicalWasteAssessment!)).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: ar.confirm }));
    expect(within(card).getByText("أخرى · مذيب موثق")).toBeTruthy();
  });

  it("submits the measured final volume only after an explicit dilution declaration", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: "INVALID_REQUEST" }, { status: 400 }));
    mount();
    const submit = fillRequest();
    fireEvent.click(screen.getByRole("checkbox", { name: en.dilutionOptIn }));
    const volume = screen.getByRole("textbox", { name: en.dilutionFinalVolume });
    fireEvent.change(volume, { target: { value: "500 mL" } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(volume, { target: { value: "500.0" } });
    fireEvent.click(submit);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).calculation).toEqual({
      kind: "aqueous-dilution", assumptionsConfirmed: true,
      finalVolume: { value: "500.0", unit: "mL" },
    });
    await screen.findByText(en.submissionInvalid);
  });

  it("rejects invalid input in the dialog and shows a safe error for server validation failures", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: token }, { status: 400 }),
    );
    mount();
    const dialog = enterSolution("A", "Sample A");
    const quantity = within(dialog).getByRole("textbox", { name: en.quantity });
    fireEvent.change(quantity, { target: { value: "1" } });
    fireEvent.change(within(dialog).getByRole("combobox", {name:en.quantityUnit}), {target:{value:"Unknown"}});
    fireEvent.click(within(dialog).getByRole("button", { name: en.confirm }));
    expect(screen.getByText("Choose a quantity unit.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: en.cancel }));
    fireEvent.click(fillRequest());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(en.submissionInvalid);
    expect(alert.textContent).not.toContain(token);
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it.each(["network", "unavailable"] as const)(
    "requires explicit confirmation to retry an unconfirmed %s failure",
    async (failure) => {
      if (failure === "network")
        fetchMock.mockRejectedValueOnce(new Error(token));
      else
        fetchMock.mockResolvedValueOnce(
          Response.json({ error: token }, { status: 503 }),
        );
      fetchMock
        .mockResolvedValueOnce(
          Response.json({ ...receipt, trackingToken: token }, { status: 201 }),
        )
        .mockResolvedValueOnce(Response.json(receipt));
      mount();
      fireEvent.click(fillRequest());

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(en.submissionUnconfirmed);
      expect(alert.textContent).not.toContain(token);
      expect(
        (
          screen.getByRole("textbox", {
            name: en.conditions,
          }) as HTMLTextAreaElement
        ).value,
      ).toBe("Room temperature");
      fireEvent.click(screen.getByRole("button", { name: en.retry }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: en.submitAgain,
        }),
      );
      expect(
        await screen.findByRole("heading", { name: en.receipt }),
      ).toBeTruthy();
    },
  );

  it("blocks retry during Retry-After and waits for an intentional click", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
    );
    mount();
    const submit = fillRequest();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(submit);
    });

    expect(screen.getByRole("alert").textContent).toContain(en.rateLimited);
    const retry = screen.getByRole("button", {
      name: en.retry,
    }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText(en.retryAvailable)).toBeTruthy();
    expect(retry.disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("receipt tracking", () => {
  it("shows current progress and reveals a result only after approved tracking data arrives", async () => {
    const result = {
      classification: "Insufficient information",
      conditions: "Reviewed conditions",
      hazards: [], incompatibilities: [], storage: "Not assessed", container: "Not assessed",
      limitations: ["No matching formulation data"],
      sources: [{ title: "Scientific reference", url: "https://www.cdc.gov/niosh/npg/npg.html" }],
      scientificReport: [{
        topic: "concentrations", en: "Verified reviewed concentration · 0.0075 mol/L",
        ar: "التركيز المراجع · \u20660.0075 mol/L\u2069",
        sources: [{ title: "Method reference", url: "https://webbook.nist.gov/cgi/cbook.cgi?ID=C7647145" }],
      }],
      wasteAssessment: {
        classifications: ["Aqueous waste", "Inorganic waste", "Corrosive waste"],
        justification: { en: "Reviewer-edited waste justification", ar: "التعليل الذي راجعه المختص" },
        hazards: { en: "Reviewed hazard data", ar: "بيانات الخطورة المراجعة" },
        limitations: { en: "Reviewed waste limits", ar: "القيود المراجعة" },
        missingInformation: { en: "Remaining waste evidence gaps", ar: "الأدلة الناقصة" },
        sources: [{ title: "Reviewed mixture reference", url: "https://example.org/mixture" }],
      },
      reviewedAt: receipt.updatedAt,
    };
    saveReceipt({ ...receipt, trackingToken: token });
    fetchMock.mockResolvedValueOnce(Response.json({ ...receipt, status: "Pending Review", result }))
      .mockResolvedValueOnce(Response.json({ ...receipt, status: "Approved", result }));
    mount(receiptPath);
    expect(await screen.findByText(en.pendingReviewStatus)).toBeTruthy();
    expect(screen.getByText(en.noVerdict)).toBeTruthy();
    expect(screen.queryByText(result.conditions)).toBeNull();
    expect(screen.queryByText(result.scientificReport[0].en)).toBeNull();
    expect(screen.queryByRole("heading", { name: en.chemicalWasteAssessment })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: en.refreshReceipt }));
    expect(await screen.findByRole("heading", { name: en.insufficientResult })).toBeTruthy();
    expect(await screen.findByText("0.75 L")).toBeTruthy();
    expect(screen.getByText(result.conditions)).toBeTruthy();
    expect(screen.getByText(result.scientificReport[0].en)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Method reference" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(await screen.findByRole("link", { name: "Method reference" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: en.chemicalWasteAssessment })).toBeTruthy();
    expect(screen.getByRole("heading", { name: en.wasteSegregation })).toBeTruthy();
    expect(screen.getByRole("heading", { name: en.wasteHazardCharacteristics })).toBeTruthy();
    expect(screen.getByText(result.wasteAssessment.justification.en)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Reviewed mixture reference" })).toBeTruthy();
    expect(screen.queryByText(en.noVerdict)).toBeNull();
    expect(localStorage.getItem(storageKey)).not.toContain(result.conditions);
    expect(document.body.textContent).not.toContain(token);
    cleanup();
    fetchMock.mockResolvedValueOnce(Response.json({ ...receipt, status: "Approved", result }));
    mount(receiptPath, "ar");
    expect((await screen.findByText(result.scientificReport[0].ar)).getAttribute("dir")).toBe("rtl");
    expect(screen.queryByText(result.scientificReport[0].en)).toBeNull();
    expect(screen.getByRole("heading", { name: ar.chemicalWasteAssessment })).toBeTruthy();
    expect(screen.getByText("نفايات مائية")).toBeTruthy();
    expect(screen.getByText(result.wasteAssessment.justification.ar).getAttribute("dir")).toBe("rtl");
  });

  it("uses the saved token after remount and removes it on confirmation", async () => {
    saveReceipt({ ...receipt, trackingToken: token });
    fetchMock.mockResolvedValue(Response.json(receipt));
    mount(receiptPath);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      Authorization: "Bearer " + token,
    });
    fireEvent.click(screen.getByRole("button", { name: en.forgetReceipt }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: en.remove,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: en.requests }),
    ).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBeNull();
    cleanup();
    mount(receiptPath);
    expect((await screen.findByRole("alert")).textContent).toContain(
      en.receiptMissing,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404])("shows the same unavailable receipt message for HTTP %i", async (status) => {
    saveReceipt({ ...receipt, trackingToken: token });
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: token }, { status }),
    );
    mount(receiptPath);
    expect((await screen.findByRole("alert")).textContent).toContain(
      en.receiptMissing,
    );
    expect(screen.queryByText(en.submitted)).toBeNull();
    expect(screen.queryByText(id)).toBeNull();
    expect(document.body.textContent).not.toContain(token);
    expect(localStorage.getItem(storageKey)).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the Arabic unavailable receipt message when access is denied", async () => {
    saveReceipt({ ...receipt, trackingToken: token });
    fetchMock.mockResolvedValueOnce(Response.json({ error: token }, { status: 403 }));
    mount(receiptPath, "ar");
    expect((await screen.findByRole("alert")).textContent).toContain(ar.receiptMissing);
    expect(screen.queryByText(id)).toBeNull();
    expect(document.body.textContent).not.toContain(token);
  });

  it.each(["network", "service"] as const)("keeps a temporary %s tracking error retryable", async (failure) => {
    saveReceipt({ ...receipt, trackingToken: token });
    if (failure === "network") fetchMock.mockRejectedValueOnce(new Error(token));
    else fetchMock.mockResolvedValueOnce(Response.json({ error: token }, { status: 503 }));
    mount(receiptPath);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(en.trackingUnavailable);
    expect(alert.textContent).not.toContain(en.receiptMissing);
    expect(document.body.textContent).not.toContain(token);
    expect(localStorage.getItem(storageKey)).not.toBeNull();
    expect((screen.getByRole("button", { name: en.refreshReceipt }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps service-status authorization errors separate from missing receipts", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: token }, { status: 403 }));
    await expect(getServiceStatus(new AbortController().signal)).rejects.toMatchObject({ code: "unavailable" });
  });

  it("can track and remove a receipt in the tab when persistent storage fails", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage full");
    });
    saveReceipt({ ...receipt, trackingToken: token });
    fetchMock.mockResolvedValueOnce(Response.json(receipt));
    mount(receiptPath);
    expect(await screen.findByText(en.receiptTemporary)).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: en.forgetReceipt }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: en.remove,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: en.requests }),
    ).toBeTruthy();
  });
});
