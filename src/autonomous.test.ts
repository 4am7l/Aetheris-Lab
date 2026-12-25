import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker, { type Env } from "../worker";
import { calculate } from "../worker/chemistry";
import { capabilities } from "../worker/agent/plan";
import benchmark from "../tests/fixtures/methanol-dilution.json";
import { blankSolution, publicInputSchema } from "./domain";
import { testDatabase } from "../tests/d1";
import { mockProviderOutage, mockScience } from "../tests/mockScience";
import { digest, emit, summary, waitForOwner } from "../tests/remoteReview";
import { defaultGeminiModel } from "../worker/gemini";
import { diagnostic } from "../tests/geminiDiagnostic";
import { models } from "../worker/agent/transport";
import { onRequest } from "../admin/functions/api/admin/[[route]]";

const files = readdirSync("migrations").filter(f => f.endsWith(".sql")).sort()
  .map(f => readFileSync("migrations/" + f, "utf8"));
const sample = { a: { ...blankSolution, concentration: "1", unit: "mol/L", quantity: "10", quantityUnit: "mL", state: "Liquid", name: "Ethanol", cas: "64-17-5", formula: "C2H6O" },
  b: { ...blankSolution, concentration: "1", unit: "mol/L", quantity: "10", quantityUnit: "mL", state: "Liquid", formula:"H2O", name: "Water" }, conditions: "Synthetic evidence review only" };
const origin = "https://admin.example.test";
let env: Env;
let sql: DatabaseSync;
let cookie = "";
let csrf = "";
beforeEach(() => {
  cookie = csrf = "";
  sql = new DatabaseSync(":memory:");
  for (const file of files) sql.exec(file);
  const limiter = { limit: async () => ({ success: true }) };
  env = { DB: testDatabase(sql), ADMIN_PASSWORD: crypto.randomUUID(), ADMIN_ORIGIN: origin,
    ADMIN_PROXY_SECRET: randomBytes(32).toString("hex"), AGENT_ENABLED: "true", AUTONOMOUS_AGENT_ENABLED: "true",
    AGENT_API_KEY: "fixture-only", SUBMISSION_LIMIT: limiter, TRACKING_LIMIT: limiter } as unknown as Env;
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { configurable: true, value: timingSafeEqual });
});
afterEach(() => {
  Reflect.deleteProperty(crypto.subtle, "timingSafeEqual");
  sql.close();
  vi.unstubAllGlobals();
});

function admin(path: string, body?: unknown) {
  const request = new Request(origin + "/api/admin/" + path, {
    method: body ? "POST" : "GET", headers: { Origin: origin, "Content-Type": "application/json",
      "CF-Connecting-IP": "192.0.2.1", Cookie: cookie, "X-CSRF-Token": csrf },
    body: body ? JSON.stringify(body) : undefined,
  });
  return onRequest({ request, env: { ...env, AETHERIS_API: { fetch: r => worker.fetch(r, env) } } });
}
async function login() {
  const response = await admin("auth/login", { password: env.ADMIN_PASSWORD });
  expect(response.status).toBe(200);
  cookie = response.headers.get("Set-Cookie")!.split(";")[0];
  csrf = (await response.json()).csrfToken;
}
async function submit(input: unknown = sample) {
  const response = await worker.fetch(new Request("https://example.test/api/requests", { method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.1" }, body: JSON.stringify(input) }), env);
  expect(response.status).toBe(201);
  const receipt = await response.json();
  const { id, trackingToken } = receipt;
  const path = "requests/" + id;
  return { receipt, path, id, trackingToken, track: (token = trackingToken) => worker.fetch(
    new Request("https://example.test/api/" + path, { headers: { Authorization: "Bearer " + token,
      "CF-Connecting-IP": "192.0.2.1" } }), env) };
}
const schedule = () => worker.scheduled({} as Parameters<typeof worker.scheduled>[0], env);

it("publishes only the reviewed autonomous draft through local D1 tracking", async () => {
  const remote = process.env.AETHERIS_REMOTE === "1";
  if (remote) {
    expect(process.env.AETHERIS_LIVE_TEST).toBe("1");
    expect(process.env.AETHERIS_MEASURE_TEST).toBe("1");
    expect(defaultGeminiModel).toBe("gemini-4-hydrogen");
    expect(process.env.AETHERIS_COMMENT_TOKEN).toBeTruthy();
    expect(process.env.AETHERIS_LOCAL_GEMINI_KEY?.trim()).toBeTruthy();
  }
  const { getPlatformProxy, unstable_splitSqlQuery } = await import("wrangler");
  const proxy = await getPlatformProxy<Pick<Env, "DB">>({ persist: false });
  try {
    env.DB = proxy.env.DB;
    for (const file of files) {
      const statements = unstable_splitSqlQuery(file);
      for (let i = 0; i < statements.length; i += 80) {
        await env.DB.batch(statements.slice(i, i + 80).map(q => env.DB.prepare(q)));
      }
    }
    const live = process.env.AETHERIS_LIVE_TEST === "1";
    const transport = { continuationAttempts: 0, signedAttempts: 0, backupTurns: 0,
      attempts: [] as { provider: string; model: string; status: number }[],
      continuations: 0, signedContinuations: 0, statuses: [] as number[] };
    if (live) {
      if (!process.env.AETHERIS_LOCAL_GEMINI_KEY) throw new Error("Missing local test key");
      env.AGENT_API_KEY = process.env.AETHERIS_LOCAL_GEMINI_KEY;
      if (remote) {
        env.GROQ_API_KEY = process.env.GROQ_API_KEY;
        env.CEREBRAS_API_KEY = process.env.CEREBRAS_API_KEY;
      }
      const send = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: RequestInfo | URL, options?: RequestInit) => {
        if (typeof url !== "string" || typeof options?.body !== "string") return send(url, options);
        const provider = url.startsWith("https://generativelanguage.googleapis.com/") ? "gemini"
          : url === "https://api.groq.com/openai/v1/chat/completions" ? "groq"
          : url === "https://api.cerebras.ai/v1/chat/completions" ? "cerebras" : null;
        if (!provider) return send(url, options);
        // Observe forwarded history without retaining any request, signature or header.
        const continued = options.body.includes('"functionResponse"');
        const signed = continued && options.body.includes('"thoughtSignature"');
        if (continued) transport.continuationAttempts++;
        if (signed) transport.signedAttempts++;
        const response = await send(url, options);
        transport.attempts.push({ provider, model: models[provider], status: response.status });
        if (provider !== "gemini" && response.ok && JSON.parse(options.body).tools) transport.backupTurns++;
        transport.statuses.push(response.status);
        if (remote && !response.ok) {
          const info = await diagnostic(response.clone()).catch(() => ({ category: "UNREADABLE" }));
          emit({ stage: "provider_error", provider, request: transport.statuses.length, http: response.status,
            continued, signed, ...info });
        }
        if (response.ok && continued) transport.continuations++;
        if (response.ok && signed) transport.signedContinuations++;
        return response;
      });
    } else if (process.env.AETHERIS_MOCK_OUTAGE === "1") {
      env.GROQ_API_KEY = "test-groq";
      mockProviderOutage();
    } else mockScience();
    const measure = process.env.AETHERIS_MEASURE_TEST === "1";
    let prepares = 0;
    let batches = 0;
    let batchedStatements = 0;
    if (measure) {
      const db = env.DB;
      env.DB = Object.create(db, {
        prepare: { value: (query: string) => {
          prepares++;
          return db.prepare(query);
        } },
        batch: { value: (statements: Parameters<typeof db.batch>[0]) => {
          batches++;
          batchedStatements += statements.length;
          return db.batch(statements);
        } },
      });
    }
    const alternate = live && process.env.AETHERIS_DEMO_CASE === "ethanol-workplace";
    const { receipt, path, track, trackingToken } = await submit(alternate ? {
      ...sample, a: { ...sample.a, name: "Ethanol" },
      conditions: "Synthetic workplace review of ethanol and water. Evaluate occupational inhalation evidence. Air concentration and ventilation are unknown.",
    } : sample);
    expect((await admin(path + "/activity")).status).toBe(401);
    const beforeSchedule = performance.now();
    const queriesBeforeSchedule = prepares - batchedStatements + batches;
    const cpu = process.cpuUsage();
    const rss = process.memoryUsage.rss();
    await Promise.all([schedule(), schedule()]);
    const used = process.cpuUsage(cpu);
    const endRss = process.memoryUsage.rss();
    const scheduleMs = Math.round(performance.now() - beforeSchedule);
    const scheduleQueries = prepares - batchedStatements + batches - queriesBeforeSchedule;
    if (live || measure) {
      await login();
      const trace = await (await admin(path + "/activity")).json();
      if (remote) {
        emit({ stage: "schedule", primary: defaultGeminiModel, alternate, scheduleMs, scheduleQueries,
          nodeCpuUs: used.user + used.system, rss, endRss,
          transport, ...summary(trace) });
      } else console.info("Local schedule", JSON.stringify({ live, scheduleMs, scheduleQueries: measure ? scheduleQueries : null,
        nodeCpuUs: used.user + used.system, rss, endRss, status: trace.status, failure: trace.failure,
        receipts: trace.receipts, usage: trace.usage, revisions: trace.revisions?.length, transport }));
      cookie = csrf = "";
    }
    expect(await (await track()).json()).toMatchObject({ status: "Pending Review" });
    expect(await (await track()).json()).not.toHaveProperty("result");
    expect((await admin(path + "/decision", {})).status).toBe(401);
    await login();
    const detail = await (await admin(path)).json();
    const log = await (await admin(path + "/activity")).json();
    expect(log.status).toBe("awaiting_human_review");
    expect(log.initial.plan.steps.length).toBeGreaterThanOrEqual(2);
    expect(log.receipts.some((r: { name: string; outcome: string }) =>
      r.name === "pubchemIdentity" && r.outcome === "success")).toBe(true);
    expect(log.events.some((e: { kind: string }) => e.kind === "human_review_required")).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(/opaque-signature|fixture-only|owner|trackingToken|input_json/);
    expect(JSON.stringify(log)).not.toContain(trackingToken);
    if (!live) {
      expect(summary(log).receipts?.some(r => r.name === "niosh")).toBe(true);
      expect(log.revisions).toHaveLength(1);
      expect(log.receipts.some((r: { name: string }) => r.name === "niosh")).toBe(true);
    } else {
      if (transport.backupTurns) {
        expect(log.events.some((e: { kind: string }) => e.kind === "switching_to_backup_provider")).toBe(true);
        expect(transport.backupTurns + transport.continuations).toBeGreaterThan(1);
      } else expect(transport.continuations).toBeGreaterThan(0);
      for (const [name, origin] of [["pubchemIdentity", "PubChem"], ["niosh", "CDC"]]) {
        expect(log.receipts).toContainEqual(expect.objectContaining({
          name, kind: "external", outcome: "success", evidence: expect.arrayContaining([expect.any(String)]),
          exchanges: expect.arrayContaining([expect.objectContaining({ origin, status: 200 })]),
        }));
      }
    }
    expect(detail.report.scientificReport).toBeTruthy();
    expect(detail.report.identities[0].state).toBe("matched");
    expect(detail.evidence.length).toBeGreaterThan(0);
    const other = await submit();
    expect((await admin(other.path + "/activity")).status).toBe(404);
    expect((await track(other.trackingToken)).ok).toBe(false);
    const narrative = { en: "Insufficient mixture evidence.", ar: "الأدلة على الخليط غير كافية." };
    const decision = { runId: detail.run.id, decision: "Approved", notes: "Private synthetic review", result: {
      eligibilityConfirmed:true, mixture:{verdict:"insufficient",narrative:detail.report.mixture.narrative,confirmed:true},
      classification: "Insufficient information", hazards: [], incompatibilities: [], conditions: "Synthetic review",
      storage: "Not assessed", container: "Not assessed", limitations: ["Mixture evidence required"],
      evidenceIds: [detail.evidence[0].id], externalSources: [], attestation: true,
      wasteAssessment: { classifications: ["Aqueous waste"], justification: narrative, hazards: narrative,
        limitations: narrative, missingInformation: narrative, referenceIds: [], mixtureSources: [{title:"Fixture formulation",url:"https://example.org/reviewed-mixture"}], attestation: true },
    } };
    expect((await admin(other.path + "/decision", decision)).ok).toBe(false);
    expect((await admin(path + "/decision", {...decision,result:{...decision.result,eligibilityConfirmed:false}})).status).toBe(400);
    expect((await admin(path + "/decision", {...decision,result:{...decision.result,attestation:false}})).status).toBe(400);
    if (!live) {
      expect(detail.report.autonomous.limited).toBe(true);
      expect((await admin(path + "/decision", { ...decision,
        result: { ...decision.result, eligibilityConfirmed:false } })).status).toBe(400);
    }
    await expect(env.DB.prepare("UPDATE public_assessment_drafts SET report_json='{}'").run()).rejects.toThrow();
    if (remote) {
      expect(detail.report.autonomous.limited).toBe(true);
      expect(log.events.some((e: { kind: string }) => e.kind === "scientific_validation_required")).toBe(true);
      const fingerprint = (record: typeof detail, activity: typeof log) =>
        digest([record.run.id, record.report, record.evidence, activity, decision.result]);
      const hash = fingerprint(detail, log);
      await waitForOwner(hash, log.evidence, detail.report.gaps.length);
      const current = await (await admin(path)).json();
      const activity = await (await admin(path + "/activity")).json();
      expect(fingerprint(current, activity)).toBe(hash);
      expect(await (await track()).json()).not.toHaveProperty("result");
    } else if (live) {
      console.info("Private synthetic review", JSON.stringify({ plan: log.initial, revisions: log.revisions,
        draft: detail.report, evidence: detail.evidence, proposedDecision: decision.result }, null, 2));
      const { spawnSync } = await import("node:child_process");
      const review = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "exit (New-Object -ComObject WScript.Shell).Popup('After reviewing the terminal draft and evidence, approve the synthetic Insufficient information decision?', 300, 'Aetheris local reviewer', 292)"],
      { env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
      if (review.status !== 6) throw new Error("Explicit local reviewer approval required");
    }
    expect((await admin(path + "/decision", decision)).status).toBe(200);
    expect((await admin(path + "/decision", decision)).status).toBe(409);
    const published = await (await track()).json();
    expect(published).toMatchObject({ status: "Approved", result: { classification: "Insufficient information" } });
    expect(published.result.mixture.narrative).toEqual(decision.result.mixture.narrative);
    expect(published.result.mixture).not.toHaveProperty("confirmed");
    expect(JSON.stringify(published)).not.toMatch(/Private synthetic|agent_activity|receipts|reviewerId|opaque-signature|images/);
    if (process.env.AETHERIS_BROWSER_TEST === "1") {
      const { inspectInBrowser } = await import("../tests/agentBrowser");
      await inspectInBrowser(env, receipt, cookie);
    }
    for (const table of ["public_agent_runs", "agent_execution", "public_assessment_drafts", "public_review_decisions"]) {
      expect((await env.DB.prepare("SELECT count(*) AS n FROM " + table).first<{n: number}>())?.n).toBe(1);
    }
    if (measure) {
      const payloadBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
      const checkpoint = await proxy.env.DB.prepare(`SELECT length(CAST(snapshot AS BLOB)) AS bytes,
        generation, (SELECT count(*) FROM agent_activity WHERE run_id = agent_execution.id) AS events
        FROM agent_execution WHERE id = ?`).bind(detail.run.id).first();
      if (remote) emit({ stage: "approved_report_retrieved", checkpoint, scheduleMs, scheduleQueries,
        resultBytes: payloadBytes(published.result) });
      else console.info("Assessment measurement", JSON.stringify({
        live, scheduleMs, scheduleQueries, checkpoint, usage: log.usage, evidenceBytes: payloadBytes(detail.evidence),
        draftBytes: payloadBytes(detail.report), activityBytes: payloadBytes(log), resultBytes: payloadBytes(published.result),
      }));
    }
  } finally { await proxy.dispose(); }
}, process.env.AETHERIS_REMOTE === "1" ? 850_000 : process.env.AETHERIS_LIVE_TEST === "1" ? 540_000 : 220_000);

it("switches after PubChem without replay and keeps the scientifically validated draft private", async () => {
  env.GROQ_API_KEY = "test-groq";
  const mock = mockProviderOutage();
  const { path, track } = await submit();
  await schedule();
  await login();
  const log = await (await admin(path + "/activity")).json();
  expect(log.status).toBe("awaiting_human_review");
  expect(log.usage).toMatchObject({ calls: 9, tokens: 700, requests: 5 });
  expect(log.events).toContainEqual(expect.objectContaining({ kind: "model_reserved", provider: "groq",
    model: "openai/gpt-oss-120b" }));
  const lookups = mock.mock.calls.map(([url]) => url).filter(url => url.includes("/property/"));
  expect(lookups).toHaveLength(2);
  expect(new Set(lookups).size).toBe(2);
  const backup = mock.mock.calls.filter(([u]) => u.includes("api.groq.com")).map(([, init]) => String(init.body));
  expect(backup).toHaveLength(4);
  expect(backup[0]).toContain("pubchemIdentity");
  expect(backup[1]).toContain("json_schema");
  expect(JSON.stringify(log) + backup.join("")).not.toMatch(/opaque-signature|thoughtSignature|fixture-only|test-groq/);
  expect((await (await admin(path)).json()).report.scientificReport).toBeTruthy();
  expect(await (await track()).json()).not.toHaveProperty("result");
  expect(sql.prepare("SELECT count(*) AS n FROM public_review_decisions").get()?.n).toBe(0);
});

it.each(["timeout", "invalid", "unauthorized", "rate limited"])("stops %s before approval", async mode => {
  const mock = mockScience();
  if (mode === "timeout") mock.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  else if (mode === "invalid") mock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP",
    content: { parts: [{ text: "{}" }] } }], usageMetadata: { totalTokenCount: 1 } }));
  else if (mode === "rate limited") mock.mockImplementation(async () => new Response(null, { status: 429 }));
  else {
    const original = mock.getMockImplementation()!;
    mock.mockImplementationOnce(original).mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP",
      content: { role: "model", parts: [{ functionCall: { name: "publish", args: { input: "request" } } }] } }],
      usageMetadata: { totalTokenCount: 1 } }));
  }
  const { path } = await submit();
  await schedule();
  await login();
  const detail = await (await admin(path)).json();
  expect(detail.run.status).toBe("failed");
  if (mode === "rate limited") expect(detail.run.failureCode).toBe("AI_RATE_LIMITED");
  expect(detail.report).toBeNull();
  expect(detail.canRetry).toBe(false);
  expect((await admin(path + "/retry", { runId: detail.run.id })).status).toBe(409);
  expect((await admin(path + "/decision", { runId: detail.run.id, notes: "Missing evidence",
    decision: "Needs More Information" })).status).toBe(200);
});

it("closes an abandoned run after flag rollback without repeating operations", async () => {
  const { path } = await submit();
  const calls = mockScience(stage => {
    if (stage === "read") sql.exec("UPDATE agent_execution SET owner='lost'");
  });
  await expect(schedule()).rejects.toThrow();
  const count = calls.mock.calls.length;
  env.AUTONOMOUS_AGENT_ENABLED = "false";
  sql.exec("UPDATE public_agent_runs SET lease_until='2000-01-01T00:00:00.000Z'");
  await schedule();
  await login();
  const log = await (await admin(path + "/activity")).json();
  expect(log.status).toBe("interrupted");
  expect(log.receipts).toHaveLength(2);
  expect(calls).toHaveBeenCalledTimes(count);
});

it.each([true, false])("checks the declared deterministic model and leaves evidence gaps visible, eligible=%s", async eligible => {
  const input = eligible ? benchmark : { ...benchmark, a: { ...benchmark.a, name: "Ethanol", formula: "C2H6O", cas: "64-17-5" } };
  const { path } = await submit({...input,b:{...input.b,concentration:"100",unit:"% w/w",quantity:"475",quantityUnit:"mL"}});
  const steps = ["a", "b"].map((side, i) => ({ id: "s" + (i + 1), capability: "inspect", input: side,
    dependencies: [], ...capabilities.inspect }));
  const plan = { research: { a: "none", b: "none" }, steps: [...steps,
    { id: "s3", capability: "calculate", input: "request", dependencies: ["s1", "s2"], ...capabilities.calculate }] };
  const turns = [["inspect:a", "inspect:b"], ["calculate:request"], ["finish:request"]];
  let first = true;
  vi.stubGlobal("fetch", async () => {
    const parts = first ? [{ text: JSON.stringify(plan) }] : turns.shift()!.map(item => {
      const [name, input] = item.split(":");
      return { functionCall: { name, args: { input } } };
    });
    first = false;
    return Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }],
      usageMetadata: { totalTokenCount: 100 } });
  });
  await schedule();
  await login();
  const { report } = await (await admin(path)).json();
  expect(report.calculation).toEqual(calculate(publicInputSchema.parse(input)));
  expect(report.calculation.status).toBe(eligible ? "calculated" : "unsupported");
  expect(report.gaps).toContainEqual({ solution: "A", code: "identity" });
  expect(report.wasteAssessment.supportedClassifications).toEqual([]);
});

it.each(["conflict", "unavailable"])("does not invent identity or evidence after %s", async mode => {
  const { path } = await submit();
  const mock = mockScience();
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (url, init) => {
    if (url.includes("/property/")) return mode === "unavailable" ? new Response(null, { status: 503 }) :
      Response.json({ PropertyTable: { Properties: [{ CID: 962, Title: "Water", MolecularFormula: "H2O" }] } });
    return original(url, init);
  });
  await schedule();
  await login();
  const detail = await (await admin(path)).json();
  expect(detail.evidence).toEqual([]);
  const activity = await (await admin(path + "/activity")).json();
  expect(activity.receipts.at(-1).outcome).toBe(mode === "conflict" ? "ambiguous" : "failed");
  expect(detail.run.status).toBe("failed");
});

it("rejects an approval before the draft exists and rolls back draft writes on evidence failure", async () => {
  const { path, id } = await submit();
  await login();
  sql.exec("CREATE TRIGGER fault BEFORE INSERT ON public_assessment_evidence BEGIN SELECT RAISE(ABORT,'fault'); END;");
  mockScience();
  await expect(schedule()).rejects.toThrow();
  const { run } = await (await admin(path)).json();
  expect(run.status).toBe("running");
  expect(sql.prepare("SELECT * FROM public_assessment_drafts").get()).toBeUndefined();
  expect(() => sql.prepare("INSERT INTO public_review_decisions VALUES(?,?,?,'fixture','Approved','notes','{}','now')")
    .run(crypto.randomUUID(), id, run.id)).toThrow("Incomplete autonomous execution");
  expect((await admin(path + "/decision", { decision: "Rejected", runId: run.id, notes: "Too early" })).status).toBe(409);
});

it.each(["missing key", "unsupported model", "other provider"])("leaves submissions unclaimed with %s", async (reason) => {
  const { track } = await submit();
  if (reason === "missing key") delete env.AGENT_API_KEY;
  else if (reason === "unsupported model") env.AI_MODEL = "unavailable-model";
  else Object.assign(env, { AI_PROVIDER: "openai", AI_MODEL: "other-model", AGENT_SYSTEM_PROMPT: "Fixture" });
  const health = await worker.fetch(new Request("https://example.test/api/health"), env);
  expect(await health.json()).toMatchObject({ agent: "unconfigured" });
  const calls = mockScience();
  await schedule();
  expect((await (await track()).json()).status).toBe("Submitted");
  expect(calls).not.toHaveBeenCalled();
});

const execution = () => sql.prepare("SELECT status, snapshot, retry_at FROM agent_execution").get()!;
const progress = () => JSON.parse(String(execution().snapshot));
// The hosted cron ticks a minute apart. Local SQLite and Node clocks can
// disagree by several ms on Windows. Wait for the D1 claim clock to catch
// up only for checkpoints already eligible in Node, never skip a cooldown.
async function tick() {
  const due = Number(execution()?.retry_at);
  if (due && due <= Date.now()) {
    const clock = sql.prepare("SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS ms");
    for (let i = 0; i < 10 && Number(clock.get()?.ms) < due; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  return schedule();
}
async function drain() {
  for (let i = 0; i < 12 && execution().status === "running"; i++) await tick();
}
it.each([1,4])("continues Hydrogen quota failure on turn %i with qualified Flash Lite", async fail => {
  env.AUTO_RECOVERY = "true";
  env.QUALIFIED_MODELS = "gemini-3.5-flash-lite";
  const mock = mockScience();
  const original = mock.getMockImplementation()!;
  let calls = 0;
  mock.mockImplementation(async (url, init) => {
    if (url.includes("hydrogen") && ++calls === fail) return new Response("daily", { status: 429 });
    if (url.includes("flash-lite")) expect(String(init.body)).not.toContain("thoughtSignature");
    return original(url, init);
  });
  const { track } = await submit();
  for (let i = 0; i < fail; i++) await tick();
  expect(progress().state.resume.reason).toBe("daily");
  const evidence = progress().state.evidence;
  if (fail === 4) expect(evidence.length).toBeGreaterThan(0);
  await Promise.all([tick(), tick()]);
  expect(progress().state.calls).toBe(fail + 1);
  await drain();
  expect(execution().status).toBe("awaiting_human_review");
  expect(progress().state.evidence).toEqual(expect.arrayContaining(evidence));
  expect(progress().state.receipts.filter((r: {name:string}) => r.name === "pubchemIdentity")).toHaveLength(1);
  expect(calls).toBe(fail);
  expect(progress().state.tokens).toBe(700);
  expect(await (await track()).json()).toMatchObject({ status: "Pending Review" });
  expect(sql.prepare("SELECT * FROM public_review_decisions").get()).toBeUndefined();
});
it("continues across scheduled invocations from Gemini to qualified Groq", async () => {
  env.AUTO_RECOVERY = "true";
  env.GROQ_API_KEY = "fixture";
  env.QUALIFIED_MODELS = models.groq;
  mockProviderOutage();
  await submit();
  await tick();
  await drain();
  expect(execution().status).toBe("awaiting_human_review");
  expect(progress().state.provider).toBe("groq");
});
it.each([1,5])("parks all unavailable routes and bounds %i timeouts", async count => {
  env.AUTO_RECOVERY = "true";
  env.GROQ_API_KEY = "unqualified";
  const mock = mockScience();
  const original = mock.getMockImplementation()!;
  let attempts = 0;
  mock.mockImplementation(async (url, init) => {
    if (++attempts <= count) throw new DOMException("timeout", "TimeoutError");
    return original(url, init);
  });
  await submit();
  await tick();
  await tick();
  expect(attempts).toBe(1);
  for (let i = 0; i < count; i++) {
    sql.exec("UPDATE agent_execution SET retry_at=1 WHERE status='running'; DELETE FROM model_cooldown");
    await tick();
  }
  await drain();
  expect(execution().status).toBe(count === 1 ? "awaiting_human_review" : "interrupted");
  expect(progress().state.calls).toBe(count === 1 ? 8 : 5);
});

it("resumes a lost model reply only after its fenced slice expires", async () => {
  env.AUTO_RECOVERY = "true";
  const mock = mockScience();
  await submit();
  sql.exec(`CREATE TRIGGER simulate_cut BEFORE UPDATE OF sequence ON agent_execution
    WHEN OLD.generation=1 BEGIN SELECT RAISE(ABORT,'Worker cut'); END`);
  await expect(schedule()).rejects.toThrow();
  sql.exec("DROP TRIGGER simulate_cut");
  await tick();
  expect(mock).toHaveBeenCalledTimes(1);
  expect(progress().boundary).toBe("model_reserved");
  sql.exec("UPDATE agent_execution SET retry_at=1,slice_until=1");
  await tick();
  await drain();
  expect(progress().state.resume.unknownUsage).toBe(1);
  expect(execution().status).toBe("awaiting_human_review");
});

it("respects a qualified primary and preserves the request when its context is rejected", async () => {
  env.AUTO_RECOVERY = "true";
  env.PRIMARY_MODEL = env.QUALIFIED_MODELS = "gemini-3.5-flash-lite";
  const mock = mockScience();
  mock.mockResolvedValueOnce(new Response("context_length_exceeded", {status:400}));
  const {track} = await submit();
  await tick();
  expect(mock.mock.calls[0][0]).toContain("gemini-3.5-flash-lite");
  expect(await (await track()).json()).toMatchObject({status:"Analyzing",progress:"waitingProvider"});
  await drain();
  expect(mock.mock.calls[1][0]).toContain("gemini-4-hydrogen");
  expect(execution().status).toBe("awaiting_human_review");
});

it("retains a validated plan after three planning and two post-inspection outages", async () => {
  env.AUTO_RECOVERY = "true";
  env.PRIMARY_MODEL = env.QUALIFIED_MODELS = "gemini-3.5-flash-lite";
  const mock = mockScience();
  const original = mock.getMockImplementation()!;
  let n = 0;
  mock.mockImplementation(async (url, init) => {
    if (!url.includes("googleapis.com")) return original(url, init);
    n++;
    if (n === 1) return new Response("private body", { status: 429 });
    if (n === 2) throw new TypeError("private network error");
    if (n === 3) throw new DOMException("timeout", "TimeoutError");
    if (n === 6 || n === 7) return new Response("private body", { status: 503 });
    return original(url, init);
  });
  const { track } = await submit();
  for (let i = 0; i < 12; i++) {
    // Advance the mock scheduler past the relevant cooldowns.
    sql.exec("UPDATE agent_execution SET retry_at=1 WHERE status='running'; DELETE FROM model_cooldown");
    await tick();
  }
  expect(execution().status).toBe("awaiting_human_review");
  expect(progress().state.calls).toBe(12);
  expect(progress().state.resume.httpFailures).toBe(3);
  expect(progress().state.resume.unknownUsage).toBe(2);
  expect(progress().state.revisions).toHaveLength(1);
  expect(progress().state.resume.attempts).toBe(5);
  expect(progress().state.receipts.map((r:{name:string}) => r.name)).toEqual(["inspect","inspect","pubchemIdentity","pubchemSafety","niosh","finish"]);
  expect(progress().state.evidence.length).toBeGreaterThan(0);
  const logs = sql.prepare("SELECT detail FROM agent_activity WHERE kind='temporary_ai_interruption' ORDER BY sequence")
    .all().map(row => JSON.parse(String(row.detail)));
  expect(logs.map(e => e.outcome)).toEqual(["http_429","network","timeout","http_503","http_503"]);
  expect(logs.map(e => e.attempt)).toEqual([1,2,3,6,7]);
  expect(logs.map(e => e.model)).toEqual(["gemini-3.5-flash-lite", models.gemini,
    "gemini-3.5-flash-lite", models.gemini, "gemini-3.5-flash-lite"]);
  expect(JSON.stringify(logs)).not.toContain("private");
  expect(await (await track()).json()).toMatchObject({status:"Pending Review",progress:"reviewReady"});
});

it("persists increasing cooldowns and never serves a failed run as an approved report", async () => {
  env.AUTO_RECOVERY = "true";
  mockScience().mockImplementation(async () => new Response(null,{status:503}));
  const { track } = await submit();
  for (const seconds of [60,120,240,240,240]) {
    sql.exec("UPDATE agent_execution SET retry_at=1 WHERE status='running'; DELETE FROM model_cooldown");
    const start = Date.now();
    await tick();
    expect(Number(sql.prepare("SELECT until_ms FROM model_cooldown").get()?.until_ms)).toBeGreaterThanOrEqual(start + seconds * 1000);
  }
  expect(execution().status).toBe("interrupted");
  const receipt = await (await track()).json();
  expect(receipt.progress).toBe("recoveryEnded");
  expect(receipt).not.toHaveProperty("result");
  expect(sql.prepare("SELECT * FROM public_assessment_drafts").get()).toBeUndefined();
});

it.each(["chlorineRelease","request"])("checks the verified aqueous pair at the AI review step (%s)",async selection=>{
  const common={...blankSolution,state:"Liquid",solvent:"Water",unit:"% w/w",quantity:"100",quantityUnit:"mL",temperature:"25",classifications:["Inorganic"]};
  const {path}=await submit({
    a:{...common,name:"Hydrochloric acid",formula:"HCl",cas:"7647-01-0",ph:"1",concentration:"1"},
    b:{...common,name:"Sodium hypochlorite",formula:"NaOCl",cas:"7681-52-9",ph:"13",concentration:"12"},conditions:""
  });
  const steps=["a","b"].map((input,i)=>({id:"s"+(i+1),capability:"inspect",input,dependencies:[],...capabilities.inspect}));
  const turns=[["inspect:a","inspect:b"],["pubchemIdentity:a","pubchemIdentity:b"],["finish:"+selection]];
  let first=true, offered=false, calls=0;
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    if(String(url).includes("pubchem.ncbi.nlm.nih.gov/rest/pug/compound/")){
      const acid=/7647-01-0|Hydrochloric/i.test(String(url));
      const record=acid?{CID:313,Title:"Hydrogen Chloride",MolecularFormula:"ClH"}:
        {CID:23665760,Title:"Sodium Hypochlorite",MolecularFormula:"ClNaO"};
      return Response.json({PropertyTable:{Properties:[record]}});
    }
    if(!String(url).includes("generativelanguage.googleapis.com")) return new Response(null,{status:404});
    calls++;
    offered ||= String(init.body).includes("chlorineRelease") && String(init.body).includes("mixtureResult");
    const parts=first?[{text:JSON.stringify({steps,research:{a:"pubchem",b:"pubchem"}})}]:turns.shift()!.map(item=>{
      const [name,input]=item.split(":");
      return {functionCall:{name,args:{input,...(name==="finish" && {mixtureResult: selection==="request" ? {invalid:true} : "precipitation"})}}};
    });
    first=false;
    return Response.json({candidates:[{finishReason:"STOP",content:{role:"model",parts}}],usageMetadata:{totalTokenCount:100}});
  });
  await schedule();
  await login();
  const {report}=await (await admin(path)).json();
  expect(offered).toBe(true);
  expect(calls).toBe(4);
  expect(report.mixtureConclusion.en).toContain("Cl₂");
  expect(report.mixtureConclusion.ar).toContain("الكلور");
  expect(report.mixture.verdict).toBe("potential");
  expect(report.mixture.narrative.outcome.ar).toContain("الكلور السام");
  expect(report.mixture.narrative.explanation.en.includes("The AI flagged")).toBe(selection==="chlorineRelease");
});

it.each(["interpreted","malformed","legacy"])("researches both identities on a resumed slice after initial expiry (%s)",async mode=>{
  env.AUTO_RECOVERY="true";
  const {path}=await submit({...sample,a:{...sample.a,name:"Alpha",formula:"C2H6O",cas:"Unknown"},
    b:{...sample.b,name:"Beta",formula:"H2O"}});
  const steps=["a","b"].map((input,i)=>({id:"s"+(i+1),capability:"inspect",input,dependencies:[],...capabilities.inspect}));
  const turns=[["inspect","inspect"],["pubchemIdentity","pubchemIdentity"],["finish"]];
  const reasoning="Physical state matches. The abstract reports heat release. This may imply warming. Final temperature remains uncertain because composition and concentration may differ.";
  let calls=0, reads=0, context="";
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    if (url.includes("/property/")) {
      const first=/alpha/i.test(url);
      return Response.json({PropertyTable:{Properties:[{CID:first?111:222,Title:first?"Alpha":"Beta",MolecularFormula:first?"C2H6O":"H2O"}]}});
    }
    if (url.includes("europepmc")) {
      reads++;
      return Response.json({resultList:{result:[{source:"MED",id:"123",title:"Synthetic observation",abstractText:"Alpha and Beta reacted exothermically."}]}});
    }
    if (!url.includes("googleapis.com")) return new Response(null,{status:404});
    const extra=mode==="legacy"?{}:{mixtureResult:mode==="malformed"?{source:1,reasoning:"unsupported product"}:{source:1,reasoning}};
    const parts=calls++===0?[{text:JSON.stringify({steps,research:{a:"pubchem",b:"pubchem"}})}]:
      turns.shift()!.map((name,i)=>({functionCall:{name,args:name==="finish"?{input:"request",...extra}:{input:i?"b":"a"}}}));
    context=String(init.body);
    return Response.json({candidates:[{finishReason:"STOP",content:{role:"model",parts}}],usageMetadata:{totalTokenCount:100}});
  });
  await schedule();
  await tick();
  await tick();
  const expired=progress().deadline+1000;
  const now=vi.spyOn(Date,"now").mockReturnValue(expired);
  try { await tick(); } finally { now.mockRestore(); }
  expect(execution().status).toBe("awaiting_human_review");
  expect(progress().state.activeDeadline).toBeGreaterThan(expired);
  expect(progress().requests).toBeLessThanOrEqual(14);
  expect([reads,calls]).toEqual([1,4]);
  expect(context).toContain("heat release");
  await login();
  const {report}=await (await admin(path)).json();
  expect(report.research.records[0].scope).toBe("pair");
  expect(report.mixtureConclusion.en).toContain("heat release");
  expect(report.mixtureConclusion.en.includes(reasoning)).toBe(mode==="interpreted");
  expect(report.mixtureConclusion.en).not.toContain("unsupported product");
  expect(report.mixtureConclusion.ar).toContain("حرارة");
});
