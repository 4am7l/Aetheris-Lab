# Phase 9A local qualification

Live qualification is pending. Keep autonomous production activation off. The owner confirmed Workers Free. No Gemini credential was available to the qualification shell. No real tool receipts, live usage, signature handling, replan or human decision were observed.

## Windows judge run

Use a clean interactive Windows desktop PowerShell window with Node 26, Git, and an authorized Gemini project restricted to free usage. Close screen sharing during secret entry. Use a temporary key and revoke it afterwards. Never put it in a file, shell command, transcript or chat.

```powershell
git clone --single-branch --branch feature/phase-9-live-qualification https://github.com/4am7l/Aetheris-Lab.git Aetheris-9A
Set-Location Aetheris-9A
npm.cmd ci
if ($LASTEXITCODE) { throw 'Dependency installation failed' }
.\scripts\qualify-local.ps1
```

Enter the key at the masked prompt. The launcher sets AETHERIS_LOCAL_GEMINI_KEY only for the local process tree and clears it on exit. Use a trusted machine. Child processes can read inherited environment variables. The run uses disposable D1, the real Worker handlers, synthetic data and gemini-4-hydrogen. No Cloudflare login or remote resources are needed. The public submission and tracking calls run in process. The test harness logs into the local admin proxy with a generated test password. This demonstrates session and CSRF checks without verifying the individual reviewer's identity.

1. The initial ethanol identifier (CAS 64-17-5, formula C2H6O, unknown name) and water test exercises evidence resolution. Look for a runtime plan, successful pubchemIdentity and direct niosh receipts, HTTP 200 exchanges at PubChem and CDC, evidence IDs and a private draft. Deposited data through PubChem alone does not qualify.
2. If selection misses either source, inspect the trace. For a fresh synthetic occupational exposure question run `.\scripts\qualify-local.ps1 -Workplace` once. It supplies the ethanol name and states the missing ventilation and exposure information. Neither submission dictates a tool. Never replay a stranded run.
3. A qualified reviewer should inspect the terminal draft, evidence and proposed limited decision. Select Yes in the Windows dialog only if the insufficient-information decision is justified. No, timeout or a failed dialog stops publication. Do not infer mixture safety or exposure levels. The test checks the authenticated decision, duplicate rejection and approved result through the original bearer token. The temporary database disappears after the run.
4. Record only the Local schedule and Assessment measurement summaries. Keep the private review output local. Confirm actual revisions against evidence before claiming replanning. A zero count leaves replanning unverified. Check transport.statuses and signedContinuations. The latter counts successful HTTP responses to requests containing function responses and a thought signature field. Zero leaves signature compatibility unverified. Do not log signed parts, headers, credentials or tracking tokens.

For a separate offline-provider browser rehearsal after installing dependencies, run `npm.cmd run build`, `npx.cmd playwright install chromium --only-shell`, then set `$env:AETHERIS_BROWSER_TEST='1'` and run `npm.cmd test -- src/autonomous.test.ts -t 'publishes only'` in a clean session. This automates approval and checks the bilingual activity view and public result with mocked providers.

## Hosting decision

[D1 limits](https://developers.cloudflare.com/d1/platform/limits/) count a batch once toward 50 queries per invocation. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) specify 10 ms CPU per Free cron, 128 MB per isolate and 50 external subrequests. Up to 10 model plus 14 science requests are sequential. Scheduled image cleanup can also perform one R2 bulk delete and up to two D1 calls. The fixture has no image bucket.

The scheduler now batches expiry and ordered claim with RETURNING. Both commit or roll back together, so a failed claim can defer expiry until the next tick. Invalid autonomous configuration still performs expiry alone. The independent execution claim verifies the input and lease. Every model reservation, tool start and finish, HTTP reservation, plan revision and terminal checkpoint retains its ordering. Combining across network boundaries would lose durable interruption evidence. Skipping the queue lookup could strand deletions. Snapshot serialization, hashing and validation remain necessary for integrity. No replay, budget or permission changes were made.

The Phase 8 conservative sum falls from 67 to 66 per eligible invocation. This includes 10 model reservations, 30 tool boundaries, 14 HTTP reservations and 12 other operations including housekeeping. These maxima may not coincide. No safe bound of 50 has been demonstrated.

Two overlapping mocked cron invocations fell from 35 to 33 binding equivalents, counted as prepares minus batched statements plus batches. This excludes trigger writes and daily row charges. One local run took 1,577 ms wall time, with 624,000 microseconds of Node process CPU and RSS 267,923,456 to 272,732,160 bytes. These are test process samples including harness overhead, excluding separate workerd, with no isolate peak or deployed CPU measurement. Generation 26 had a 6,301-byte checkpoint and 74 events. Seven simulated model calls reported 700 tokens, six functions, four science requests and one revision. The draft was 2,442 bytes.

Use the local run for qualification before promising a live demo. Hosted approval needs measured isolate headroom and a proven D1 bound. Further restructuring requires owner review.

## Rehearsal results

Typecheck, lint, Worker check, both production builds, 14 fresh local migrations and Wrangler 4.173.1 deploy --dry-run passed. The build warned about chunk size. All 90 autonomous and request tests passed with browser inspection enabled. That mocked schedule took 1,213 ms, used 33 binding queries, 500,000 microseconds Node CPU and 267,907,072 to 272,994,304 bytes RSS. The browser verified bilingual activity and the approved public result. It used automated approval. The live-only Windows dialog and provider transport remain untested.

The complete serial suite passed 384/384 in 233.45 seconds across 17 files. Earlier parallel runs encountered local Wrangler registry permission errors and UI timeouts. Workspace-local temporary and configuration directories and one Vitest worker resolved these without changing assertions or UI timeouts.
