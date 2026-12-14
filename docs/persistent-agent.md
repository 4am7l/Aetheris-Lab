# Persistent agent preflight

This is the historical Phase 4 standalone design. For scheduled execution and authenticated activity see [Phases 5–7](autonomous-workflow.md).

## Integration boundary

Only trusted Worker code may invoke `runPersistentAgent(db, requestId, config, true)`.
Omitting the fourth argument disables it. There is no route, scheduled call, production
flag change or deployment. The result is a run UUID or null for disabled or ineligible
work. A database error rejects the call. Look up the run by request ID before
investigating an ambiguous write. Never initiate a second model session to repair it.

Phase 3 treated an in-flight receipt as success in memory, appended deterministic
results before output validation, kept HTTP counters in a transient session and
held all signed turns in memory. The persistent path stages receipts until settlement,
rolls back failed local results and checkpoints attempts before dispatch. The original
in-memory entry point remains available.

The actual public queue uses public_request_workflow and public_agent_runs.
Inserting a legacy run fires public_run_start and changes workflow state. Its finish
trigger hands work to administrators. The independent preflight deliberately avoids
both triggers. It cannot write a public draft, approve, release a tracking token,
authorize disposal or publish. Existing evidence and approved results remain where
they are. External evidence text is untrusted, even when it passes field validation.
Render it as text only. Limitations, gaps, failed receipts and unsupported calculations
remain visible. Even an uninterrupted finish requires scientific validation and a
human decision. An interrupted snapshot describes the last checkpoint only.
Always consult the outer run status.

## Storage and concurrency

Apply migrations in lexical order on a disposable local database from the repository root.

```sh
npm ci
node_modules/.bin/wrangler d1 migrations apply DB --local --persist-to "$(mktemp -d)"
npm test -- src/persistence.test.ts
```

Migration 0013 adds two tables on DB. No existing row is backfilled.
agent_execution has a UUID primary key and a unique public workflow request FK.
One insert-select against the submitted, unarchived request and unchanged input
both creates and claims the execution. A duplicate loses the unique-key race,
including after termination. There is no automatic second attempt. The partial
agent_expiry index supports finding abandoned leases. A four-minute lease follows
the existing scheduler duration. A fixed 180-second deadline leaves at least
15 seconds for D1. Each update checks the run, request, private owner UUID,
generation, running status and D1 clock in the same statement. Only failure
finalization may pass the deadline while still leased. Terminal writes clear the
owner. No renewal or ownership transfer is supported.

agent_activity has a composite run and sequence primary key. SQL triggers
append the bounded event delta with the state change in one SQLite statement.
A failed event insert rolls back that checkpoint. Sequence defines order even
when database timestamps coincide. Each row includes request, UTC time,
event kind, plan version when known, digest and a controlled JSON detail object.
Kinds include model and HTTP reservations, tool starts and outcomes, evidence
IDs, revision decisions, validation, review, checkpoint and termination events.
Updates and deletes are blocked except for cascading cleanup under the existing
audited administrative request deletion. No prompt, model message, arbitrary
exception text, image, tracking token, raw response cache or thought signature
is an event field.

Snapshot format 1 stores the normalized goal, plan zero, current plan and scope,
accepted revision graphs and receipt/action fingerprints, completed IDs,
deterministic results, limitations, validated evidence, matches, receipts, pending
tool identity, allowed permissions, deadline, attempt counters and usage uncertainty.
SHA-256 fingerprints replace raw cache keys, failed URLs and call IDs. Receipt
keys and cachedFrom preserve deduplication history. The current snapshot has a
512 KiB byte cap. Rewriting it costs more than normalized incremental inserts,
but binds small bounded runs to a consistent generation without duplicating
reports or writing partial evidence to publication tables. Overflow fails closed.
The append-only digest binds request, run, generation and serialized bytes.
loadExecution requires both IDs, checks this anchor against the latest activity,
recomputes the goal, checks context, counters, plan graphs, revisions, evidence
and receipt references. A mismatch rejects inspection. Integrity checks assume
trusted database administration. They provide no cryptographic protection
against privileged database replacement.

## Interruption and budgets

The controller reserves every Gemini attempt and every uncached scientific read
before sending. Tool starts record pending IDs without a successful receipt.
Each completed operation is checkpointed before the next dispatch. The original
limits remain 10 Gemini attempts, 15 function calls, 14 scientific reads, two
failures, two revision attempts and two accepted revisions. Reported tokens
are cumulative with a 48,000 ceiling. A provider response can report an overage
or request an oversized batch. Record the count and stop before more work.
An unresolved model reservation means unknown spend. No remaining allowance
can be used after interruption. In-memory cache hits consume no network read.
There is no recovery retry, even for read-only tools. Ordinary Phase 3 alternatives
require new authorized operations and remain inside the same budgets.

If a write fails, the writer stops. A response may have been lost after commit.
After lease expiry call `interruptExpired(db, requestId, runId)` internally.
It atomically closes only an expired running record, leaves the original bytes
intact and appends one interruption event. It needs no trusted checkpoint input.
A corrupt snapshot must stay quarantined. Inspect valid data with
`loadExecution(db, requestId, runId)` for authorized review only. Recovery never
executes stored data. A pending tool may have run externally. D1 and upstream
services cannot guarantee exactly-once completion. There is no signature
reconstruction, replay, automated cleanup schedule or automatic continuation.

## Verification and next integration

The persistence suite uses node:sqlite with the repository adapter for historical
migration, race, corruption and failure injection. The local workerd test uses
Wrangler getPlatformProxy with persist disabled, real D1 SQL and all migrations.
It runs the real controller with mocked Gemini and scientific HTTP by default.
For a single optional live run in Bash, use only an authorized local test key.
The synthetic ethanol and water fixture may cause bounded read-only scientific
queries. The test asserts a persisted plan, tool receipts and review handoff.

```bash
read -rsp 'Local Gemini test key ' AETHERIS_LOCAL_GEMINI_KEY
echo
AETHERIS_LIVE_TEST=1 AETHERIS_LOCAL_GEMINI_KEY="$AETHERIS_LOCAL_GEMINI_KEY" npm test -- src/persistence.test.ts -t 'local workerd D1'
unset AETHERIS_LOCAL_GEMINI_KEY
```

Live Gemini, deployed latency, CPU and D1 capacity remain unverified.
Phase 5 should choose one executor at the existing scheduler claim before any
legacy scientific work. Coordinate the public run and internal claim atomically,
use one ownership fence, and map validated receipts into the existing scientific
validator and private draft transaction. Do not run both pipelines. Keep existing
review, publication and tracking checks. Include an expiry sweep and an
authorized incomplete-review path before enabling any traffic.

## Local verification record, 14 December 2026

Verified parent 07fe38d6ca49e8d386ae621fba2e327796ba0211 on the Phase 3 branch.
Node 24.22.3, Wrangler 4.166.0, Vitest 4.1.12. The sandbox used HOME=/tmp
and WRANGLER_SEND_METRICS=false for final checks. All commands below exited 0.

| Command | Result |
| --- | --- |
| `node_modules/.bin/wrangler d1 migrations apply DB --local --persist-to /tmp/lab-final` | 13 migrations applied locally |
| `npm run typecheck` | passed |
| `npm run lint` | passed |
| `npm run worker:check` | passed |
| `npm run build` | public and admin passed |
| `npm test -- src/persistence.test.ts` | 13/13 including one workerd D1 test |
| `npm test --` | 367/367 across 15 files in 94.33 s |
| `npm test -- --maxWorkers=1` | 367/367 across 15 files in 71.68 s |

Wrangler warned about environment proxies. Rollup removed misplaced Zod annotations
and warned about an admin chunk over 500 kB. The initial npm cache and Wrangler
registry were unwritable under the default home. A temporary cache and home resolved
both. The development expiry simulation initially registered the wrong SQLite
function arity and was corrected before the final runs. No authorized local Gemini
key was present. No live provider verification, remote migration or deployment ran.
