# Phase 8 qualification

The autonomous workflow requires live Gemini qualification and deployed resource measurements before activation. The assessment was based on Phase 5–7 commit `65cc8ceabff5b07165438a4403ab16e5ce2ecaed`. It used disposable local D1, synthetic inputs and read-only production metadata. Production releases, records, migrations, flags and secrets were left untouched.

## Security and reliability

| Severity | Finding | Disposition |
| --- | --- | --- |
| High operational | The scheduler accepted any configured Gemini model when claiming autonomous work. The native transports then rejected models other than Hydrogen, consuming the submission's only autonomous attempt and sending it to failed review. | A shared configuration check now gates claims, health reporting, structured planning and native turns. Missing keys, unsupported models and other providers leave the queue intact. The health indicator verifies configuration only. |
| Critical / high / low, development tools | The original full npm audit reported one critical entry (`cross-spawn`), three high entries (`ws` and its Miniflare/Wrangler parent entries) and one low entry (`minimatch`). The affected packages were in the lint, test or local tooling tree. The production-only audit was clean. | Targeted lockfile updates move these dependencies and Wrangler's required Workerd packages to patched versions. Both final audits reported zero advisories. |
| Medium | Scheduled assessment processing on Workers Free may run into its 10 ms CPU budget or D1 query ceiling during larger runs. | Activation requires the account tier and measured deployed CPU, D1 and memory to be verified. |
| Medium | Reviewer authentication represents all qualified reviewers as `password:admin`. Session revocation, CSRF and credential rotation are supported, but the audit cannot attribute a decision to an individual reviewer. | Existing design limitation. Limit password access to qualified reviewers. |
| Medium | Public uploads buffer multipart bodies, validate file signatures and dimensions, and store files privately. Concurrent near-limit requests can increase isolate memory pressure. | Profile representative uploads in isolation. The public per-IP Worker rate-limit binding is local to a Cloudflare location and does not cap a distributed intake queue globally. |

Tracked files and reachable Git history were scanned with Gitleaks 8.30.1 and 100% redaction. The tracked tree had zero findings. The history scan returned three documentation candidates. Their source locations and surrounding commit diffs yielded no confirmed credential. The historical candidates were `docs/phase-5-chemistry.md:16` at `2e80232`, and `docs/cloudflare.md:36` at `d2864fd` and line 84 at `08efe2d`. The scan is pattern-based and does not establish that every historical credential format would be found. [cross-spawn advisories](https://github.com/advisories/GHSA-w3gc-668g-rf8f) · [ws advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [minimatch advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w)

- Public submission validates JSON and multipart size, shape and file headers. Tracking requires the per-request bearer token and compares the stored SHA-256 digest. The public route joins only the approved decision for the current run. API errors avoid internal exception text.
- Review routes require the Pages proxy, exact origin, a valid session and CSRF on authenticated mutations. Activity, evidence, photo and publication queries are scoped to the requested record and active run. Drafts are immutable, publication is guarded by eligibility and the decision transaction, and deletion records an audit event before cascading private data and queuing object cleanup.
- The model sees bounded inputs and observations. The registry accepts enumerated inputs, filters tools by stage and permissions, checks results and uses fixed scientific hosts and paths with redirects disabled. It has no approval, publication, generic URL fetch, SQL or command tool. Server-side plan, revision and science checks still govern the draft. Prompt injection can affect what the model attempts or whether a run succeeds. Production resistance to broad adversarial traffic was outside local verification.
- D1 parameter binding, atomic claims, owner and generation fencing, snapshot digests, append-only activity and batch rollback were reviewed. Expired or uncertain operations remain interrupted and cannot replay through the legacy scheduler. A checkpoint checksum detects accidental corruption within the trusted D1 boundary.
- Local tests exercise provider timeout and malformed reply, HTTP 429, missing and conflicting identity, unavailable scientific sources, unsupported calculations, D1 write errors, stale leases, concurrent ticks, interruption, draft transaction rollback, unauthorized review and duplicate publication. The rate-limit regression asserts the provider error is retained and review does not receive a draft.

## Gemini qualification

Google lists `gemini-4-hydrogen` on Gemini Developer API free and paid tiers and documents structured outputs and function calling. The application makes separate JSON-schema planning and native function-calling requests. Native history preserves complete model turns and opaque thought signatures. Function responses carry the originating call ID when supplied. A revised graph starts a separate conversation with validated observations. Project access, quota, real schema acceptance, multi-turn behavior, billed usage and trigger-driven live replanning remain unverified without an authorized test key. Public PubChem and CDC NIOSH endpoints independently returned HTTP 200 and corroborated the ethanol fixture identifiers. This did not exercise Gemini dispatch. [Hydrogen model](https://aistudio.google.com/docs/models/gemini-4-hydrogen) · [Hydrogen guide](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) · [Function calling](https://aistudio.google.com/docs/function-calling) · [Structured output](https://aistudio.google.com/docs/structured-output) · [API keys](https://aistudio.google.com/docs/api-key)

From the repository root, use PowerShell with a temporary key from an authorized test project. The input is masked and the test uses disposable local D1. It sends the synthetic fixture to Gemini. Use a project with suitable usage controls. Revoke the temporary credential through the test project when finished.

```powershell
$key = Read-Host 'Temporary Gemini test project key' -AsSecureString
try {
    $env:AETHERIS_LOCAL_GEMINI_KEY = [System.Net.NetworkCredential]::new('', $key).Password
    $env:AETHERIS_LIVE_TEST = '1'
    npm.cmd test -- --disableConsoleIntercept src/autonomous.test.ts -t 'publishes only'
    if ($LASTEXITCODE -ne 0) { throw "Live local qualification failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item Env:AETHERIS_LOCAL_GEMINI_KEY, Env:AETHERIS_LIVE_TEST -ErrorAction SilentlyContinue
    $key.Dispose()
}
```

Review the tool receipts for PubChem identity and, when the model selects eligible occupational research, CDC NIOSH. Record a revision only if the provider run encounters a genuine trigger and the validation path accepts it. Record provider failure code, HTTP status if available and failing stage. Do not include credentials, thought signatures, tracking tokens or private evidence in the qualification record.

## Cloudflare limits and local measurements

| Resource | Documented limit and qualification |
| --- | --- |
| Scheduled wall time and CPU | 15-minute wall time. At the configured one-minute interval, Free permits 10 ms CPU and Paid defaults to 30 seconds CPU with a maximum of 5 minutes. Network and D1 waits are excluded. The application's 180-second wall budget and four-minute lease fit the scheduled wall limit. The controller reserves a minimum of 15 seconds of lease time. |
| Requests and connections | 50 external subrequests per invocation on Free, 10,000 default on Paid, and six simultaneous connections awaiting headers on either plan. Up to 10 Gemini and 14 science requests are reserved and dispatched sequentially on the autonomous path. The same cron can also perform one batched R2 deletion. |
| D1 operations | 50 queries per invocation on Free and 1,000 on Paid. A batch is one binding query for this quota; statements and database triggers still contribute row usage. A conservative code-path sum is 67 queries including setup, up to 10 model reservations, 30 tool start/finish checkpoints, 14 HTTP reservations, plan and revision checkpoints, terminal and draft work, and R2 queue bookkeeping. Some maxima cannot necessarily co-occur. This does not establish Free-plan compatibility. |
| D1 sizes | 500 MB per Free database and 10 GB per Paid database. Each string, BLOB or row is limited to 2 MB and there are at most 100 bound parameters per statement. The checkpoint schema caps a serialized snapshot at 512 KiB. Evidence publication uses JSON within a D1 batch. |
| Memory and HTTP sizes | 128 MB per isolate. Free and Pro zone request bodies are capped at 100 MB, Business at 200 MB and Enterprise defaults to 500 MB. Workers have no enforced response-body size ceiling. Intake permits 32 KiB JSON or up to two 10 MiB images plus multipart overhead. The agent has 64 KiB model requests, 32 KiB model response reads and bounded scientific reads, up to 4 MiB for the largest fallback. |
| R2 and routing | Existing Standard bucket bound as `IMAGES`, with the managed public endpoint disabled and no custom domains. Private reads require the authenticated Worker route. |

The model budget is 48,000 reported total tokens, 15 function calls, two accepted revisions and two replan attempts within the shared 10-request model budget. Limits are evaluated after a response as applicable, so the last billed response can exceed the reported-token ceiling. Production Billing Read permission was unavailable and the plan remains unknown. Cron, D1 migration names, R2 domain settings and Pages service bindings were verified read-only. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

The local workerd/D1 ethanol fixture used mocked Gemini and scientific traffic. On the updated lockfile, two overlapping cron calls took 1,685 ms through private draft completion and issued 35 D1 binding-query equivalents across both calls. The fixture used 7 model requests, 4 scientific HTTP reservations, 6 function calls and 1 replan. The 700 tokens came from mocked usage metadata. The final checkpoint was 6,302 bytes at generation 26 with 74 activity events. Evidence was 716 bytes, the draft 2,442 bytes, the admin activity response 12,357 bytes and the approved result 874 bytes. A run on the original lockfile took 707 ms. These were individual runs under different host loads. The query count excludes trigger-internal writes and is based on prepared statements with batches counted once. Draft generation is included in the wall time. No isolated generation or deployed CPU or memory measurement was taken.

```sh
AETHERIS_MEASURE_TEST=1 npm test -- --disableConsoleIntercept src/autonomous.test.ts -t 'publishes only'
```

The public receipt polls every 30 seconds until terminal, the open active admin detail every 15 seconds and running agent activity every 10 seconds. The admin inbox polls every 60 seconds after a successful query. The public Chromium check covers keyboard, touch, both languages and themes, report PDFs and private R2 download. The autonomous browser check covers bilingual private agent activity and the approved-only result. The admin entry chunk measured 772.90 kB minified and 243.92 kB gzip. The chunk exceeds Vite's 500 kB advisory. No browser profile identified enough evidence to justify splitting the frontend in this phase.

## Monthly operating estimates

Paid Gemini Standard Hydrogen pricing is $1.50 per million input tokens and $7.50 per million output tokens, including thinking. Estimate 12,000 input and 3,000 output tokens per assessment including resent history, or $0.0405 each. The token assumptions are illustrative. Live token usage is unknown. Estimate up to 30 Worker/Pages Functions calls per assessment plus 43,200 monthly cron ticks, 100 ms CPU per assessment plus 2 ms per cron tick, 300 D1 rows read and 150 written per assessment plus 5 rows read per scheduled tick, and 64 KiB D1 growth per assessment. R2 assumes 25% of assessments upload one 2 MiB image, up to two reads per image and a 30-day average storage footprint. These are planning inputs. Production billing metrics remain unmeasured.

| Monthly assessments | Gemini estimate | Worker and Pages base | D1 and R2 incremental | Paid total |
| ---: | ---: | ---: | ---: | ---: |
| 100 | $4.05 | $5.00 | $0.00 | **$9.05** |
| 1,000 | $40.50 | $5.00 | $0.00 | **$45.50** |
| 10,000 | $405.00 | $5.00 | $0.00 | **$410.00** |

Paid Workers include 10 million requests and 30 million CPU ms/month. D1 includes 25 billion reads, 50 million writes and 5 GB account storage. R2 Standard includes 10 GB-month, 1 million Class A and 10 million Class B operations. At 10,000 assessments, the model assumes about 0.66 GB of new D1 data monthly and 5.24 GB-month of R2 at steady state. Thirty days is a cost assumption, not a retention policy. Current R2 Standard overage is $0.015/GB-month for qualifying existing subscriptions, rising to $0.0185 on the published transition schedule, plus $4.50/million Class A and $0.36/million Class B. The estimate assumes shared quotas remain available and excludes taxes and unrelated account traffic. PubChem and CDC were reached through public endpoints without a project billing integration.

At the 48,000-token budget valued entirely at output pricing, Gemini alone would cost about $36, $360 and $3,600 at the three volumes, before any response overshoot. Retained images, long context, polling, replan frequency, unsuccessful model requests, and shared account usage can raise costs. Free Gemini access is documented, subject to project rate limits and data terms. Free Worker activation is not qualified. [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## RoboCraft evidence

| Requirement | Status | Evidence |
| --- | --- | --- |
| Autonomous runtime goal decomposition | Verified locally with mocks. Live unverified. | Structured goal and plan are persisted and checked. The existing test exercises a revision. |
| Two distinct real external tools | Live endpoints independently verified. Live model selection unverified. | PubChem identity and CDC NIOSH ethanol references responded successfully. Both are exercised by native call fixtures. |
| Real externally verifiable action | Verified locally with mocked providers and real local D1. Hosted action unverified. | Authenticated approval writes an immutable decision and the original token retrieves the result through the tracking API. |
| Human approval before continuing | Verified locally with mocked providers. | Signed-out and premature approval fail. Public tracking hides the draft until a reviewer acts. Duplicate approval fails. |

Demonstrate the synthetic ethanol submission first. Show the tracking receipt awaiting review, then the private plan, receipts, evidence gaps and any real revision in Agent Activity. Approve a limited result using a qualified review session and refresh tracking with the original token. Demonstrate the existing methanol-dilution fixture separately as a software-only deterministic calculation with eligibility and limitations visible. Keep the demo isolated. If live evidence is unavailable, label the model and tool responses as mocks during the walkthrough.
