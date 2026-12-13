# Phase 1 — private assessment planning

This page describes the local Phase 1 mode. See [Phase 2 scientific tool calling](scientific-tool-calling.md) for the separately enabled native path and its budgets.

This is an isolated Worker module for assessment preparation. There is no public route, cron integration, new binding, migration or persisted agent state. The scheduled assessment still runs through `worker/orchestrator.ts`. Import `runAgent` from `worker/agent/controller.ts` in a trusted internal caller. Without an explicit third argument `{ enabled: true }` it returns null before parsing input or calling a provider. Never populate options from request data.

## Lifecycle

1. Reparse the request through `publicInputSchema`. Build an AgentGoal from the declared method, measurement data, CAS and identifier availability. Omit free text, photos, receipt data and secrets. CAS and quantities still describe submitted materials. Use synthetic input for evaluation.
2. `geminiPlanner` sends the goal, limits, eligible sides and capability descriptions to the existing gemini-4-hydrogen generateContent API. It uses LOW thinking, JSON schema and the same envelope and thought filtering as the report adapter. Only the API key header carries the credential. Treat every input as data. Never concatenate evidence into system instructions.
3. Validate the entire graph before executing any action. `planSchema` defines a strict steps array. Each step has an ID s1–s7, capability, input, dependencies and four controlled strings for objective, output, completion and justification. These describe the operation, never private reasoning. Unknown fields, metadata mismatches, duplicate operations or IDs, invalid sides, repeated or missing dependencies and cycles fail closed.
4. Both sides require inspection. A declared method requires exactly one request-level calculation. The model chooses optional normalization and local CAS reference checks when eligible, dependencies and priority. The controller dispatches the first ready step in model order and records actual results. No fallback graph or retries. A local reference is a citation candidate only. A missing match gives null. The deterministic calculation can return unsupported or needs-information.
5. The controller checks completion and stops at awaiting_human_review with scientific validation still required. This is an in-memory handoff only. It cannot approve, create a review record, generate a publishable report or authorize disposal. Completed is reserved for a future trusted transition. Existing identity, evidence, waste and reviewer gates must still run before any real publication.

## Budgets and observations

The optional budget object uses positive integer ceilings. Defaults are 7 steps, 1 planner attempt, 1 failure, 30,000 ms total, 32,768 response bytes and 8,192 reported total tokens. A zero allowance prevents execution. Calls and failures are deliberately capped at one for this phase. Supplying leaseUntil in epoch milliseconds reserves 15 seconds for the caller. The timer aborts asynchronous planning. Synchronous local operations are checked at step boundaries and cannot be preempted mid-call.

The output request caps generation at the lower of 2,048 and the token budget. Total usage is checked after the response. This cannot prevent already incurred input or thinking charges. Missing usage or over-budget consumption prevents dispatch. State includes the validated plan, local results, counters and ordered event codes. The call counter counts planner attempts, including failed configuration checks. Events omit raw responses and exception messages. Treat results as private. On failure discard partial results for decision purposes.

## Verification and next boundary

Run `npm test -- src/agent.test.ts` for deterministic mocked HTTP, dependency ordering, goal projections, denial cases, deadlines and termination. Run the normal typecheck, lint, Worker check, full tests and build for regression coverage. No live model or external scientific call is established by these tests.

Phase 2 may add a restricted scientific adapter at executeStep and a native function-calling transport behind AgentPlanner. Keep authorization server-side, bind identifiers to validated inputs, attach provenance and distinguish actual upstream requests from cached citations. Preserve signed model parts intact in any future multi-turn transport. The current text extractor is for single-turn structured output only. Revisit lease accounting before extending the call limit. Adaptive replanning, persistent recovery and activity UI remain future work.
