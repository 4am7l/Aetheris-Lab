# Phase 3 — adaptive scientific research

## Activation

This is a private, in-memory evaluation path. The trusted caller must pass all three switches.

```ts
await runAgent(input, config, {
  enabled: true,
  native: { permissions: ["local", "pubchem", "cdc"], replanning: true },
  leaseUntil,
});
```

Never populate options from a public request. Omitting enabled keeps the agent off. Omitting native preserves Phase 1. Omitting replanning preserves the Phase 2 behavior, including REPLAN_REQUIRED for out-of-scope requests. No scheduled Worker, public endpoint, reviewer endpoint, D1 schema or deployment configuration enables the new mode.

## Decisions and authority

The controller retains the original graph and scope. The native loop evaluates actual receipts after each nonterminal batch. Local steps still use their validated dependencies. At most one actionable gap per batch goes to Gemini. Other limitations remain visible. A gap never grants permission.

| Observation | Permitted response |
|---|---|
| Inspection completed, usable identifier available, research disabled for that side | A standalone requestResearch proposal may request PubChem identity. |
| Matched identity in PubChem scope | A standalone proposal may request occupational research if CDC is permitted. An equivalent singleton out-of-scope call is treated only as a proposal. |
| PubChem safety has no hazards or has hazards without incompatibility evidence | Consider CDC occupational evidence for the matched side. No inference about mixture safety follows from these counts. |
| CDC unavailable after a timeout, network failure, rate limit, HTTP 408 or 5xx | Consider NIOSH-attributed PubChem deposits or unused PubChem safety evidence. Direct failure remains recorded. |
| Missing CAS dependency or insufficient occupational evidence | Consider an unused PubChem safety lookup. No fabricated CAS or identity. |
| Missing or ambiguous identity | The current identity adapter has already considered the submitted identifiers. Keep the side unresolved and withhold downstream tools. There is no independent authorized resolver. |
| Unsupported calculation or missing measurements | Keep the engine status and flag the limitation. A revision cannot replace the method. |
| Denied permission, invalid output, permanent source error, malformed call or revision | Stop without retrying or using a permissive fallback. |

A control proposal consumes a function slot without creating a scientific receipt. Only inspected sides can expand. The initial research scope must fit the session permissions. Instructions in evidence excerpts never enter the replanning prompt.

## Revision contract

The server derives a shortlist from the current receipt, permissions, validated matches and operation history. Gemini chooses a change and supplies a complete revised local graph. The strict response contains:

- id r1 or r2, zero-based parentVersion, trigger and observation with exact receipt UUID and evidence UUIDs.
- change.require and change.input defining the additional mandatory capability and side.
- graph.steps and research.a / research.b. Existing IDs, inputs, operations and prerequisites are preserved. Pending work can be reordered or gain acyclic dependencies.
- A closed operational justification and fixed completion condition requiring validation and human review.

The server revalidates the entire graph through validatePlan. The new scope and justification must match the selected server offer. Evidence must belong to the triggering receipt and side. Completed nodes must be identical. Unknown keys, unsupported methods, extra steps, cycles, overwrites and budget fields are rejected. No URLs, executable arguments, review decisions or claims can be inserted. The first new native turn exposes only the required action. The controller cannot finish before it runs.

## Continuity and loop prevention

A revision replaces only the active plan and research scope. State retains the initial plan, accepted revisions, completed IDs, local results, actual receipts, evidence, matches, HTTP response cache, failed query set, function IDs, counters and original deadline. Completed work is never copied into synthetic receipts. Actor-visible observations contain controlled status, source, evidence kinds and IDs. Private text and signed history stay out of revision context.

The combination of receipt ID and side-bound operation is the progress check. An accepted receipt cannot trigger another revision. An action already attempted on a side cannot become a new requirement. Scope only grows along permitted edges. This prevents equivalent or alternating revisions even if their IDs or array order differ. A failed URL cannot be fetched again within the execution. A repeated HTTP read satisfied from the existing response cache still records its cache status.

Signed model turns and ordered function responses are preserved within an uninterrupted native interaction. Replanning starts a separate structured generateContent request with no native declarations. A successful revision begins a fresh native interaction with the new graph, completed IDs and sanitized observation summaries. No old signatures, fabricated function responses or model reasoning are spliced into that interaction.

## Shared budget and termination

The existing 180-second execution ceiling and 15-second lease reserve apply once. Each provider call has at most 30 seconds. Adaptive mode stops with less than one second left before a new native request. Revision preflight also reserves capacity for the required dispatch and terminal turn, outstanding local steps and one additional scientific action. Every subsequent call independently checks its limits. The reserve is a minimum, not a guarantee that an upstream service will respond.

| Resource | Ceiling per execution |
|---|---:|
| Accepted revisions / revision attempts | 2 / 2 |
| Revision request and response | 16 KiB each, also subject to the lower transport limit |
| Gemini calls including planning, tools and revisions | 10 |
| Function requests including expansion | 15 |
| Scientific HTTP reads | 14 |
| Failed operations | 2 |
| Reported Gemini tokens | 48,000 |

Use lower positive native.limits values for tests. The revision ceilings are revisions, replanCalls and revisionBytes. A budget violation, invalid revision or failed model request terminates the run without a model retry. Token reporting is post-response and cannot prevent already billed usage. Counters are conservative attempts, including requests rejected during serialization.

Typed events cover evaluation, gaps, requests, attempts, generated and rejected revisions, validation, application, resumption and budget exhaustion. Limitations are conservative and remain even after an alternate source succeeds. A completed preflight is pending_validation or unresolved and stops at awaiting_human_review. A failed run is unresolved. Neither outcome authorizes publication, handling, disposal or a scientific conclusion. Durable review remains in the existing application.

## Verification and future work

Run `npm test -- src/replanning.test.ts` for mocked Gemini and scientific HTTP tests. Coverage includes divergent sequences, alternative sources, provenance binding, graph constraints, no-progress rejection, continuity, budget exhaustion and review gating. Phase 1 and Phase 2 suites protect existing modes.

Read-only smoke verification on 13 December 2026 used synthetic ethanol CAS 64-17-5. The existing PubChem adapters returned CID 702 and nine safety records. Direct CDC retrieval returned 12 entries from the matched NIOSH profile. All four reads returned HTTP 200 without an application cache hit. This verified adapter access only. There was no authorized local Gemini key. Live Gemini revision generation, end-to-end protocol behavior and Cloudflare execution headroom are unverified.

Phase 4 can persist versioned snapshots and append-only events tied to a run and lease. Store receipt and evidence references, consumed budgets, deadline, completed operation keys and sanitized failure codes. Require atomic version checks before issuing or accepting work after recovery. Do not persist raw prompts, signatures, private reasoning or credentials. No persistence work is included here.
