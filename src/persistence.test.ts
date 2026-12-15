import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { testDatabase } from "../tests/d1";
import { mockProviderOutage, mockScience } from "../tests/mockScience";
import { interruptExpired, loadExecution, runPersistentAgent } from "../worker/agent/persistence";
import { blankSolution } from "./domain";
import { retryAfter } from "../worker/agent/transport";
import { runAgent } from "../worker/agent/controller";

const files = readdirSync("migrations").filter(f => f.endsWith(".sql")).sort()
  .map(f => readFileSync("migrations/" + f, "utf8"));
const sample = {
  a: { ...blankSolution, name: "Unknown", cas: "64-17-5", formula: "C2H6O", notes: "private note" },
  b: { ...blankSolution, name: "Water" }, conditions: "private condition",
};
const config = { AGENT_API_KEY: "fixture-only" };
const insert = "INSERT INTO public_requests VALUES ('req',?,'Submitted','now','now')";
let sql: DatabaseSync;
let db: D1Database;
beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  db = testDatabase(sql);
  for (const file of files.slice(0, 12)) sql.exec(file);
  sql.prepare(insert).run(JSON.stringify(sample));
  sql.exec("INSERT INTO public_request_tokens VALUES ('req',lower(hex(randomblob(32))))");
  for (const file of files.slice(12)) sql.exec(file);
});
afterEach(() => { sql.close(); vi.unstubAllGlobals(); });

function start() { return runPersistentAgent(db, "req", config, true); }

it.each([503, 502, 504, 429, "UND_ERR_CONNECT_TIMEOUT", "EAI_AGAIN"])(
  "reserves a new attempt before recovering from %s", async status => {
    const mock = mockScience();
    if (typeof status === "number") mock.mockResolvedValueOnce(new Response(null,
      { status, headers: { "Retry-After": "0" } }));
    else mock.mockRejectedValueOnce(new TypeError("connect", { cause: { code: status } }));
    const id = await start();
    expect(await loadExecution(db, "req", id!)).toMatchObject({ status: "awaiting_human_review",
      data: { requests: 4, state: { calls: 8, tokens: 700 } } });
    expect(sql.prepare("SELECT count(*) n FROM agent_activity WHERE kind='model_reserved'").get()?.n).toBe(8);
    expect(mock.mock.calls.filter(([url]) => url.includes("googleapis.com"))).toHaveLength(8);
  });

it("can start structured planning on Cerebras after two Gemini 503s and use native tools", async () => {
  const mock = mockProviderOutage("cerebras", 1);
  const id = await runPersistentAgent(db, "req", { ...config, CEREBRAS_API_KEY: "private-c" }, true);
  expect(await loadExecution(db, "req", id!)).toMatchObject({ status: "awaiting_human_review",
    data: { state: { calls: 9, tokens: 700, provider: "cerebras" } } });
  const requests = mock.mock.calls.filter(([url]) => url.includes("cerebras.ai")).map(([, init]) => JSON.parse(String(init.body)));
  expect(requests[0]).toMatchObject({ model: "qwen-3.8-27b", response_format: { type: "json_schema" } });
  expect(requests[1].tool_choice).toBe("required");
  expect(JSON.stringify(requests)).not.toMatch(/private condition|private note|fixture-only|private-c|thoughtSignature/);
});

it("honors Retry-After and refuses to outlive the operation deadline", async () => {
  expect(retryAfter("5", 0)).toBe(5000);
  expect(retryAfter("Thu, 01 Jan 1970 00:00:05 GMT", 1000)).toBe(4000);
  const mock = mockScience().mockResolvedValueOnce(new Response(null, { status: 429,
    headers: { "Retry-After": "90" } }));
  const id = await start();
  expect(mock).toHaveBeenCalledTimes(1);
  expect(await loadExecution(db, "req", id!)).toMatchObject({ status: "interrupted",
    data: { state: { calls: 1, failure: "AI_RATE_LIMITED" } } });
  expect(await start()).toBeNull();
});

it("stops after three unavailable providers and retains fenced state without credentials", async () => {
  const mock = mockScience().mockImplementation(async () => new Response("private error", { status: 503 }));
  const id = await runPersistentAgent(db, "req", { ...config, GROQ_API_KEY: "private-g", CEREBRAS_API_KEY: "private-c" }, true);
  expect(mock.mock.calls.map(([url]) => new URL(url).hostname)).toEqual([
    "generativelanguage.googleapis.com", "api.groq.com", "api.cerebras.ai"]);
  expect(await loadExecution(db, "req", id!)).toMatchObject({ status: "interrupted",
    data: { state: { calls: 3, provider: "cerebras", failure: "AI_UNAVAILABLE" } } });
  expect(current().snapshot + JSON.stringify(sql.prepare("SELECT * FROM agent_activity").all()))
    .not.toMatch(/fixture-only|private-g|private-c|private error/);
  expect(await start()).toBeNull();
});

it.each([400, 401, 403, 404])("does not retry or switch on %s", async status => {
  const calls = mockScience().mockResolvedValueOnce(new Response(null, { status }));
  const id = await runPersistentAgent(db, "req", { ...config, GROQ_API_KEY: "private" }, true);
  expect(calls).toHaveBeenCalledTimes(1);
  expect((await loadExecution(db, "req", id!))?.data.state?.failure).toBe("AI_CONFIGURATION");
});

it.each([{ calls: 1 }, { durationMs: 500 }])("never resets the remaining reservation budget %o", async limits => {
  const calls = mockScience().mockResolvedValueOnce(new Response(null, { status: 503 }));
  const reservations: number[] = [];
  const state = await runAgent(sample, config, { enabled: true, native: { permissions: ["local"], limits },
    checkpoint: async (state, boundary) => { if (boundary === "model_reserved") reservations.push(state.calls); } });
  expect(state?.phase).toBe("failed");
  expect(calls).toHaveBeenCalledTimes(1);
  expect(reservations).toEqual([1]);
});
function current() {
  return sql.prepare("SELECT * FROM agent_execution").get() as {id: string; snapshot: string; sequence: number};
}

it("preserves historical receipts, gates activation and supports authorized deletion", async () => {
  expect(sql.prepare("SELECT token_sha256 FROM public_request_tokens").get()?.token_sha256).toHaveLength(64);
  expect(sql.prepare("SELECT name FROM sqlite_master WHERE name='agent_expiry'").get()).toBeTruthy();
  expect(await runPersistentAgent(db, "req", config)).toBeNull();
  expect(current()).toBeUndefined();
  mockScience();
  await start();
  expect(() => sql.exec("DELETE FROM agent_activity")).toThrow();
  sql.exec("INSERT INTO public_request_management_events(request_id,action,actor,created_at) VALUES('req','delete','admin','now')");
  expect(current()).toBeUndefined();
});

it("persists revisions, identity, evidence, counters and ordered events without approval", async () => {
  mockScience();
  const ids = await Promise.all([start(), start()]);
  expect(ids.filter(Boolean)).toHaveLength(1);
  const { id, snapshot, sequence } = current();
  expect(await loadExecution(db, "other", id)).toBeNull();
  const loaded = await loadExecution(db, "req", id);
  expect(loaded?.status).toBe("awaiting_human_review");
  expect(loaded?.data).toMatchObject({ version: 1, requests: 4, completed: ["s1", "s2"],
    state: { calls: 7, tokens: 700, replanCalls: 1, functionCalls: 6, research: { a: "occupational" } } });
  expect(loaded?.data.matches).toHaveLength(1);
  expect(loaded?.data.state?.receipts[2].evidenceIds).toContain(loaded?.data.state?.evidence[0].id);
  const events = sql.prepare("SELECT * FROM agent_activity ORDER BY sequence").all();
  expect(events.map(e => e.sequence)).toEqual(Array.from({ length: sequence }, (_, i) => i + 1));
  expect(events.map(e => e.kind)).toEqual(expect.arrayContaining(["run_created", "plan_revised", "evidence_validated",
    "scientific_validation_required", "human_review_required", "execution_terminated"]));
  expect(snapshot + JSON.stringify(events)).not.toMatch(/opaque-signature|fixture-only|private note|private condition/);
  expect(sql.prepare("SELECT status FROM public_request_workflow").get()?.status).toBe("Submitted");
  for (const table of ["public_review_decisions", "public_assessment_drafts", "public_agent_runs"]) {
    expect(sql.prepare("SELECT * FROM " + table).get()).toBeUndefined();
  }
  expect(await interruptExpired(db, "req", id)).toBeNull();
  sql.exec("UPDATE agent_execution SET snapshot=json_set(snapshot,'$.state.evidence[0].title','forged')");
  await expect(loadExecution(db, "req", id)).rejects.toThrow("Invalid checkpoint");
  expect(await start()).toBeNull();
});

it.each(["plan", "turn", "read", "revision", "revised"])("fences lost ownership during %s without replay", async stage => {
  let revised = false;
  const calls = mockScience(point => {
    if (revised && point === "turn") point = "revised";
    if (point === "revision") revised = true;
    if (stage === point) sql.exec("UPDATE agent_execution SET owner='replacement'");
  });
  await expect(start()).rejects.toThrow();
  const { id, snapshot } = current();
  const prior = await loadExecution(db, "req", id);
  expect(prior?.status).toBe("running");
  expect(await interruptExpired(db, "req", id)).toBeNull();
  if (stage === "read") {
    expect(prior?.data.requests).toBe(1);
    expect(prior?.data.pending?.tool).toBe("pubchemIdentity");
    expect(prior?.data.state?.receipts).toHaveLength(2);
  } else expect(prior?.data.usageUncertain).toBe(true);
  if (stage === "revision") expect(prior?.data.state).toMatchObject({ replanCalls: 1, tokens: 400, calls: 5 });
  if (stage === "revised") expect(prior?.data.state?.revisions[0].id).toBe("r1");
  expect(() => sql.exec("UPDATE agent_execution SET deadline=deadline+1")).toThrow();
  sql.function("julianday", { varargs: true }, () => 2440587.5 + (Date.now() + 250_000) / 86400000);
  expect(await interruptExpired(db, "req", id)).toBeTruthy();
  expect(await interruptExpired(db, "req", id)).toBeNull();
  expect(current().snapshot).toBe(snapshot);
  expect(await loadExecution(db, "req", id)).toEqual({ ...prior, status: "interrupted" });
  const count = calls.mock.calls.length;
  expect(await start()).toBeNull();
  expect(calls).toHaveBeenCalledTimes(count);
});

it("rolls back the checkpoint and stops before dispatch on event write failure", async () => {
  sql.exec("CREATE TRIGGER fault BEFORE INSERT ON agent_activity WHEN NEW.sequence>1 BEGIN SELECT RAISE(ABORT,'fault'); END;");
  const calls = mockScience();
  await expect(start()).rejects.toThrow();
  expect(current().sequence).toBe(1);
  expect(calls).not.toHaveBeenCalled();
});

it("records unknown usage after a Gemini timeout and never retries", async () => {
  const calls = mockScience(() => { throw new DOMException("timeout", "TimeoutError"); });
  const id = await start();
  expect(await loadExecution(db, "req", id!)).toMatchObject({ status: "failed", data: {
    usageUncertain: true, state: { calls: 1, failure: "AI_TIMEOUT", assessment: "unresolved" },
  } });
  expect(await start()).toBeNull();
  expect(calls).toHaveBeenCalledTimes(1);
});

it("runs the controller against local workerd D1 with fresh migrations", async () => {
  const { getPlatformProxy, unstable_splitSqlQuery } = await import("wrangler");
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ persist: false });
  try {
    db = proxy.env.DB;
    for (const file of files) {
      const statements = unstable_splitSqlQuery(file);
      for (let i = 0; i < statements.length; i += 80) {
        await db.batch(statements.slice(i, i + 80).map(command => db.prepare(command)));
      }
    }
    await db.prepare(insert).bind(JSON.stringify(sample)).run();
    const key = process.env.AETHERIS_LIVE_TEST === "1" ? process.env.AETHERIS_LOCAL_GEMINI_KEY : undefined;
    if (process.env.AETHERIS_LIVE_TEST === "1" && !key) throw new Error("Missing local Gemini key");
    if (!key) mockScience();
    const id = await runPersistentAgent(db, "req", key ? { AGENT_API_KEY: key } : config, true);
    const loaded = await loadExecution(db, "req", id!);
    expect(loaded?.status).toBe("awaiting_human_review");
    expect(loaded?.data.state?.initial).toBeDefined();
    expect(loaded?.data.state?.receipts.length).toBeGreaterThan(1);
    expect(await start()).toBeNull();
  } finally {
    await proxy.dispose();
  }
}, 210_000);

it("retains the committed plan when starting a tool fails and spends no HTTP budget", async () => {
  sql.exec(`CREATE TRIGGER fault BEFORE INSERT ON agent_activity WHEN NEW.kind='tool_started'
    BEGIN SELECT RAISE(ABORT,'fault'); END;`);
  const calls = mockScience();
  await expect(start()).rejects.toThrow();
  const loaded = await loadExecution(db, "req", current().id);
  expect(loaded?.data.state?.plan?.steps).toHaveLength(2);
  expect(loaded?.data.requests).toBe(0);
  expect(loaded?.data.state?.receipts).toEqual([]);
  expect(calls).toHaveBeenCalledTimes(2);
});

it("denies a stale completion after the lease expires even before cleanup", async () => {
  const calls = mockScience(stage => {
    if (stage === "read") sql.function("julianday", { varargs: true }, () => 2440587.5 + (Date.now() + 250_000) / 86400000);
  });
  await expect(start()).rejects.toThrow();
  const { id } = current();
  expect(await interruptExpired(db, "req", id)).toBeTruthy();
  const loaded = await loadExecution(db, "req", id);
  expect(loaded?.data.pending?.tool).toBe("pubchemIdentity");
  expect(loaded?.data.state?.evidence).toEqual([]);
  expect(calls).toHaveBeenCalledTimes(4);
});

it("records a failed revision request and preserves prior scientific evidence", async () => {
  mockScience(stage => {
    if (stage === "revision") throw new Error("provider failure");
  });
  const id = await start();
  const loaded = await loadExecution(db, "req", id!);
  expect(loaded?.status).toBe("failed");
  expect(loaded?.data.state?.evidence).toHaveLength(1);
  expect(loaded?.data.state?.revisions).toEqual([]);
  expect(sql.prepare("SELECT * FROM agent_activity WHERE kind='revision_rejected'").get()).toBeTruthy();
});
