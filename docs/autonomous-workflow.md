# Autonomous assessment and reviewer verification

## Scope and selection

The public submission contract, private photos and hashed tracking tokens are unchanged.
Both switches must be the literal string `true` to schedule the new path. Both are off in the example environment.

| AGENT_ENABLED | AUTONOMOUS_AGENT_ENABLED | Effect |
|---|---|---|
| unset or false | any | No scheduled assessment or lease cleanup |
| true | unset or false | Existing scientific workflow and cleanup |
| true | true | Persistent Gemini workflow and cleanup |

No route starts the model. Only the trusted scheduler chooses the executor. A missing
Gemini provider leaves new work queued in autonomous mode. Never substitute a different
provider. The native transport enforces the existing `gemini-4-hydrogen` model.

The scheduled handler takes one submitted, unarchived request using the existing
public_agent_runs insert-select and queue trigger. The public running index and
Analyzing state exclude competing invocations, including after switching modes.
The provider marker `autonomous-gemini` selects a single branch. The internal claim
requires the same request, run UUID, lease end, active public owner and unchanged input.
The claims are separate conditional writes. An interruption between them consumes the
public claim until expiry. No external operation occurs before both claims succeed.

The model and registry use the existing permissions and limits. All planning, research,
revisions and checkpoints share the public start time, 180-second execution deadline
and four-minute lease, retaining the minimum 15-second reserve. Limits remain 10 Gemini
requests, 15 function requests, 14 scientific reads, 48,000 reported tokens, two
failures, two revision attempts and two accepted revisions. Snapshot writes and D1
subrequests cost real time and quota. Verify the target Worker plan's CPU, memory,
subrequest, D1 row-size and scheduled invocation limits under load before activation.
See [Phase 4](persistent-agent.md) for snapshot and uncertainty semantics.

## Scientific boundary and review

Finishing requires a successful terminal receipt, complete validated steps and no
unresolved dispatch. The adapter verifies the anchored checkpoint, joins each observation
to a successful receipt and side, checks PubChem CID links, and retains attributed CDC
links for NIOSH records obtained through PubChem. It re-evaluates the declared
calculation with the existing engine, compares the complete output and checks any
matched identities against the method. No additional external research or model
assessment runs. Missing identifiers, unsupported methods, evidence gaps and retrieval
failures remain limitations. Only the existing scientific context, evidence-review
assembler and waste rules generate draft findings. No handling or disposal is authorized.

A single D1 batch inserts the private draft under the active public lease, transfers
evidence with original UUIDs and transitions to Pending Review. A failed statement
rolls everything back. Migration 0014 locks the draft against updates or deletion
outside the audited purge path. The run UUID is the immutable draft version. The
existing decision endpoint requires an authenticated reviewer, CSRF, active request,
matching run and pending status. Approval requires a completed run and draft, validated
references, attestations and applicable waste review. Limited drafts can publish only
an explicit **Insufficient information** result. Failed or interrupted work allows
rejection or a request for more information. A human-authored result in
public_review_decisions.approved_result_json is the publication record. The review
trigger changes the status. The existing bearer-token endpoint returns only the
approved public projection. It never exposes the activity log.

On the next enabled sweep a public lease expiry closes the internal owner in the
same SQL transaction using the Phase 4 interruption transition. Checkpoints, counters
and pending dispatches survive. If post-processing was interrupted after the internal
run stopped, the public failure takes precedence in activity. No uncertain operation
is replayed. Autonomous runs have no retry endpoint. Legacy retries retain their existing
authorization and history. A corrupt checkpoint blocks scientific transfer and activity
inspection. Investigate it privately without reconstructing model messages.

## Administrative inspection

Open a request in the existing reviewer application. The authenticated GET route
`/api/admin/requests/{id}/activity` resolves the current public run from the request.
It accepts no caller-selected execution ID. Reviewers have the existing platform-wide
scope. This introduces no per-institution roles. The projected response includes
initial and current plans, accepted revisions, completed steps, receipts, cache
indicators, sources, limitations, counters and the latest 200 stored events in descending
sequence. No raw checkpoint, prompts, signatures, private images, tokens or lease
credentials are returned. English and Arabic views use the existing direction setting.
Activity polls every ten seconds while running, stops on errors or terminal status,
and refreshes with the review status. No progress estimates are generated.

## Local verification

Use the repository Node version and a disposable directory. Run from the repository root.

```sh
npm ci
node_modules/.bin/wrangler d1 migrations apply DB --local --persist-to .wrangler/autonomous-verification
npm run typecheck
npm run lint
npm run worker:check
npm run build
npm test -- src/autonomous.test.ts admin/src/AgentActivity.test.tsx src/persistence.test.ts
npm test
npm test -- --maxWorkers=1
AETHERIS_BROWSER_TEST=1 npm test -- src/autonomous.test.ts -t "publishes only"
```

The last command needs built assets and Playwright Chromium. Install it with
`npx playwright install chromium` or set AETHERIS_TEST_CHROMIUM to a local executable.
Playwright routes the two test origins to built files and the actual Pages function
and Worker handlers backed by disposable workerd D1. The test reviewer explicitly
submits the decision through the authenticated API. The browser inspects the bilingual
timeline and published tracking page. Run the legacy browser suites separately with
the local setup in [sustainability](sustainability.md). They require the agent disabled.

### Live Gemini on Windows PowerShell

Use a dedicated authorized test credential in a fresh shell. Do not use production
secrets, permanent environment variables, shell transcripts or checked-in files.
Install dependencies first. This test can incur API costs. Only the synthetic fixture
is submitted. The approval is a test decision in disposable local D1.

```powershell
$key = Read-Host 'Local Gemini test key' -AsSecureString
try {
    $env:AETHERIS_LOCAL_GEMINI_KEY = [System.Net.NetworkCredential]::new('', $key).Password
    $env:AETHERIS_LIVE_TEST = '1'
    npm.cmd test -- src/autonomous.test.ts -t 'publishes only'
    if ($LASTEXITCODE -ne 0) { throw 'Live verification failed' }
} finally {
    Remove-Item Env:AETHERIS_LOCAL_GEMINI_KEY, Env:AETHERIS_LIVE_TEST -ErrorAction SilentlyContinue
    $key.Dispose()
}
```

The test requires a matched first identity and PubChem receipt. It logs tool names
and revision count only. Inspect the actual tool sequence. A run without CDC or a
revision does not verify those branches. Do not force a false gap. The test assumes
neither a particular numerical result nor a safety conclusion.

## Demonstration and release

1. Use the synthetic ethanol CAS 64-17-5, formula C2H6O, and water fixture in
   src/autonomous.test.ts. Inspect missing measurements, identity receipts and actual
   revisions if any. Review an uncertainty report and verify token retrieval.
2. Use tests/fixtures/methanol-dilution.json unchanged. Inspect how a declared method
   changes planning and compare the calculation with the engine. Check whether both
   identities support a waste proposal. These cases are software inputs only.

| RoboCraft criterion | Verification |
|---|---|
| Runtime goal decomposition | Implemented and verified locally with mocks |
| PubChem and CDC tools | Implemented and verified locally with mocks |
| Durable publication and tracking | Implemented and verified locally with mocks |
| Mandatory human approval | Implemented and verified locally with mocks |

The assessment lifecycle uses real local D1, authentication, decision and tracking
code. Gemini and scientific HTTP are mocked by default. Prior independent adapter
checks do not establish live model selection. The missing authorized Gemini credential
blocks live qualification. Before deployment verify model access, both live scientific
services, resource headroom, reviewer authentication, R2 privacy, rate limits and
rollback in an approved staging environment. Review all migrations through 0014
before any rollout. Keep the feature disabled pending separate release authorization.

## Verification record, 14 December 2026

Node 24.22.3, Vitest 4.1.12, Wrangler 4.166.0 and system Chromium.
The following local checks exited 0.

| Check | Result |
|---|---|
| TypeScript, ESLint, worker check, public and admin builds | Passed |
| Fresh local Wrangler D1 | All 14 migrations |
| Focused persistence, workflow and activity tests | 27/27 |
| Default Vitest run | 381/381 in 17 files, 123.14 seconds |
| Single worker | 381/381 in 17 files, 79.31 seconds |
| Browser-enabled D1 lifecycle | One selected test passed |
| Existing admin Playwright suite | Eight language, theme and viewport combinations |
| Existing public Playwright suite | Both groups passed, including all 25 catalogue entries |

The public suite used Vite and local Wrangler. Chromium needed paced search changes
and a route transition wait. The old ethanol URL returned 404 before its canonical
lookup succeeded. The local HTTPS Pages runtime stalled and restarted. The existing
admin suite therefore used a temporary loopback HTTPS harness with the real Pages
function and Worker, the repository SQLite adapter and the isolated local database.
The separate browser-enabled lifecycle used workerd D1 and both built applications.
No remote deployment, live provider call or production write was involved.
