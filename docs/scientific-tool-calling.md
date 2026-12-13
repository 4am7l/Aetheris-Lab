# Phase 2 — native scientific tool calling

## Activation and authority

The internal entry point is `runAgent(input, config, { enabled: true, native: { permissions: ["local", "pubchem", "cdc"] } })`. Only a trusted caller supplies permissions and budgets. Omit enabled to disable all work. Omit native to retain the Phase 1 path. No public request can opt in. Production cron, authentication, report assembly, waste review, approval, storage and publication paths are unchanged. No writes or new bindings.

## From plan to action

1. Revalidate input and run the [structured planner](agent-core.md). Native plans add a strict research scope per side. None allows local actions only. PubChem requires an identity attempt and permits hazard retrieval. Occupational also permits CDC retrieval. Inspection must finish before the corresponding identity call. Local plan steps must run exactly once and dependencies must be complete.
2. On each turn the controller computes authorized offers from the plan, completed steps, identity matches, prior receipts and permissions. It declares only those names and input enums. The entire returned batch is checked against one snapshot. A call cannot depend on a sibling. Independent calls execute serially for predictable limits. No argument can specify a URL, method, calculation parameter, credential, query or command.
3. Return bounded validated observations, including missing values, normalized measurements, calculation status, matched formula and molecular weight, evidence counts and selected field labels. Never forward raw HTML, evidence prose or model-generated quantitative conclusions. The next selection can depend on previous observations. A request to expand research scope returns REPLAN_REQUIRED. There is no automatic replanning.
4. Only offer finish after all steps and required identity attempts. Accept it alone. This is a terminal review request. Missing or conflicting evidence stays unresolved. The controller checks completion and stops at scientific validation and human review. No safety determination, disposal instruction or publishable response is generated.

## Gemini protocol

The [Hydrogen guide](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) describes client-managed generateContent history. Use the existing gemini-4-hydrogen model. Keep the JSON-schema planning request separate from native turns. Native turns use [functionCallingConfig ANY](https://aistudio.google.com/api-reference/caching) with server-filtered declarations. [GenerateContent](https://aistudio.google.com/api-reference/generate-content) supplies candidate content, functionCall, functionResponse, finish reasons and usageMetadata.

Keep original model parts, order, call IDs and opaque thought signatures in transient history. Reply in one function turn with ordered response parts and matching IDs when present. Never copy a signature to a sibling. Model text cannot trigger an action. The controller accepts a single STOP candidate, rejects blocked or malformed replies and fails closed on missing usage. HTTP 429 and configuration errors stop execution. [Google error guidance](https://aistudio.google.com/docs/troubleshooting) describes retryable conditions. Phase 2 does not automatically retry.

## Registry and provenance

| Tools | Scope and limits |
|---|---|
| inspect, normalize, calculate | Local deterministic operations on the original validated input. The calculation adapter invokes the existing method and reports its status. NIST sodium chloride data is a pinned reference in worker/chemistry/nacl.ts. No NIST request. |
| reference | Local CAS citation index. A link does not establish a live match. |
| pubchemIdentity | PubChem PUG properties, 128 KiB per read. Existing identityOf checks supplied identifiers, disagreement and formula-only ambiguity. |
| pubchemSafety | Matched CID only. PubChem PUG View safety records, 1 MiB. |
| niosh | Resolve missing CAS through PubChem if necessary. Check unique CDC index match and profile CAS before extracting occupational evidence. Index 1 MiB, profile 768 KiB. |
| nioshViaPubchem | Only after direct failure, using existing NIOSH attribution and CDC link validation. Up to 4 MiB. Counts as PubChem traffic. |
| finish | Local control signal. No reviewer or publication capability. |

Receipts contain a server UUID, tool, validated side or request reference, timing in epoch milliseconds, outcome, method or source, evidence IDs, links and transport observations. Evidence holds bounded excerpts for private review. External text is untrusted. Keep receipts and evidence private. Response caching is local to one run and keyed by the server URL. Repeated calls in a batch reuse the first output. Later completed operations leave the offer set. Cached call receipts point to the original and contain no synthetic HTTP event. Transport observations distinguish local cache hits, origin and HTTP status. Upstream cache indicators are hints only. Tests replace HTTP with deterministic fixtures. No durable history or general-purpose network interface exists.

## Resource envelope

Pass lower positive ceilings in native.limits. These are isolated evaluation limits, not measured production capacity.

- Seven plan steps, up to three normal external operations per side, one fallback or repeat and a terminal request motivate 15 function calls. Ten Gemini requests include planning and allow grouping independent calls. Long strictly serial plans can terminate early.
- Fourteen scientific reads cover two sides with up to three identity queries, a safety query, a CAS query and two CDC reads each. Additional fallback reads compete for this budget. One equivalent repeat and two operational failures maximum. Invalid plans and unauthorized calls terminate immediately.
- Each HTTP source read gets up to 8 seconds, a tool up to 16 seconds and each Gemini call up to 30 seconds. The shared 180-second ceiling takes priority. A supplied leaseUntil reserves at least 15 seconds. The existing 240-second lease and [Cloudflare scheduled wall limit](https://developers.cloudflare.com/workers/platform/limits/) leave headroom for isolated runs. Do not append the existing 120-second report inference to this envelope. Account CPU and subrequest capacity remain unverified.
- 64 KiB per Gemini request, 32 KiB per reply, 4 KiB per returned observation. Planning permits 2,048 output tokens. Native turns default to 1,024 for small argument batches. Cumulative usage is limited to 48,000 reported tokens, allowing roughly 4,800 per request including replay. Post-response accounting cannot prevent charges already incurred. Invalid responses terminate without further attempts. Local synchronous parsing is checked at boundaries.

## Verification on 13 December 2026

A bounded Node smoke harness ran the actual registry handlers and sourceReader with synthetic ethanol CAS 64-17-5 and formula C2H6O. These were independent adapter checks outside the model loop. No application cache hit, fixture or fallback was used. No upstream cache hit was indicated.

| Source | HTTP and duration | Validated observation |
|---|---|---|
| [PubChem properties](https://pubchem.ncbi.nlm.nih.gov/compound/702) | 200, 2,481 ms HTTP, 2,509 ms adapter | Unique CID 702, C2H6O, molecular weight 46.07 |
| [PubChem safety](https://pubchem.ncbi.nlm.nih.gov/compound/702#GHS%20Classification) | 200, 2,269 ms HTTP, 2,293 ms adapter | 6 hazard and 3 incompatibility entries |
| [CDC CAS index](https://www.cdc.gov/niosh/npg/npgdcas.html) and [NIOSH profile](https://www.cdc.gov/niosh/npg/npgd0262.html) | 200 and 200, 3,423 and 3,484 ms HTTP, 6,917 ms adapter | Matching CAS, 12 entries including exposure routes, symptoms and target organs |

An initial default Node CDC request received 403. A subsequent request identifying the application and accepting HTML succeeded. The native CDC adapter uses those headers. Worker egress behavior is unverified. No local Gemini key was available. Native protocol, safety and sequence tests use mocked responses. Live Gemini selection and end-to-end execution remain unverified.

Run `npm test -- src/native-agent.test.ts` for Phase 2. Run `npm test` for regressions. The admin navigation tests preload the two real lazy modules to avoid charging cold module transforms against asynchronous DOM queries. The review test scopes role checks to labelled controls. The archive test waits for updated row text before resolving accessible links and buttons. Suspense, StrictMode, fetch, route changes, assertions and timeouts remain active. Test timing still depends on host load.

Phase 3 can consume REPLAN_REQUIRED, remaining budgets and validated observations to propose a revision. Recheck all dependencies and permissions before dispatch. Preserve evidence ownership and the same approval boundary. No revision loop or Phase 4 storage is implemented.
