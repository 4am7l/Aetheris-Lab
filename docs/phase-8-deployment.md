# Phase 8 deployment and rollback

This runbook is for a separately approved release. Phase 8 ran no deployment, remote migration, flag change or production write. Keep autonomous execution off until the [qualification gates](phase-8-qualification.md) pass.

## Existing production baseline

The read-only Phase 8 inspection observed the following. Reconfirm every identifier and deployment before release.

| Resource | Observed configuration |
| --- | --- |
| Worker | `aetheris-lab-api`, `https://aetheris-lab-api.4am7l.workers.dev`, version `64fcefb1-6165-4da7-a9a2-0f9fece1cb95` at 100%, compatibility date `2026-11-20` |
| Database | `DB` → `aetheris-lab-db`, ID `81233c23-e705-42c4-add1-94a7727bc41f`. All 12 migrations 0001–0012 recorded. 0013 and 0014 pending. |
| Other Worker bindings | `IMAGES` → `aetheris-lab-private-images` (Standard, public domains disabled). `SUBMISSION_LIMIT` → namespace 1001, five/minute. `TRACKING_LIMIT` → namespace 1002, 30/minute. Cron `* * * * *`. |
| Worker settings | `AGENT_ENABLED=true`, `AUTONOMOUS_AGENT_ENABLED` absent, `AI_PROVIDER=gemini`, `AI_MODEL=gemini-4-hydrogen`. Worker secret bindings `ADMIN_PASSWORD`, `ADMIN_PROXY_SECRET` and `AGENT_API_KEY` present by name. |
| Public Pages | `aetheris-lab`, `https://aetheris-lab.pages.dev`, repository root, current build `npm run build`, output `dist`, deployment `4f048b06-0e51-4197-be7b-3b1a9be3fec7` |
| Admin Pages | `aetheris-admin`, `https://aetheris-admin.pages.dev`, root `admin`, build `npm --prefix .. ci && npm --prefix .. run build:admin`, output `dist`, deployment `426602a9-41dc-4dbe-810f-062538ac326a` |
| Pages release policy | Both production projects deploy from `main` and had automatic production and preview builds enabled. Both production service bindings `AETHERIS_API` target the Worker. Both deployed commits were `584eaea7df63c83dea5e59c178cd81372da8e034`. |

Read-only HTTP baseline was 200 at both public health endpoints and 401 at the signed-out admin session endpoint. Billing permissions did not expose the Workers tier. Stage measurements that use Paid limits must first establish the actual account tier and applicable configured ceilings.

## 1. Qualify the approved revision locally and in isolation

Run from the repository root using the lockfile. Use Node 26 as specified by CI for the release build. Use the existing isolated environment if available. Verify its Worker, D1 and R2 identifiers and admin origin before taking any action. A Pages preview URL alone is not proof of isolation. If no isolated environment exists, run the local verification only and treat hosted qualification as pending. Production service bindings are unsuitable for a synthetic test.

```sh
npm ci
npm run lint
npm run typecheck
npm run worker:check
npm test
npm test -- --maxWorkers=1
npm run build
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/phase8-qualification
npx wrangler deploy --dry-run --outdir .wrangler/phase8-worker
```

Complete the opt-in live local Gemini check and isolated browser flows. On an existing hosted isolated copy, exercise the autonomous case, the legacy case and rollback. Capture Worker invocation CPU, wall time, subrequests, memory failures, D1 row metrics, response sizes and configured ceilings. Require enough headroom for maximum eligible workloads and concurrent image intake, including cron photo cleanup.

## 2. Capture baseline and back up D1

Capture production Worker version and flag values, both Pages deployment IDs and source SHAs, binding names and project branch controls. Confirm the active rate-limit namespaces and a private R2 bucket. In the dashboard check the secret names, and confirm the admin site's proxy secret is configured for the matching Worker and origin. Do not print or export secret values.

```sh
npx wrangler deployments list --name aetheris-lab-api
npx wrangler secret list --name aetheris-lab-api
npx wrangler d1 migrations list aetheris-lab-db --remote
```

Record the UTC timestamp and D1 Time Travel bookmark immediately before applying the pending migrations. Use a private encrypted backup location outside the repository. The SQL export contains production records and must stay under the production data access and retention rules. Verify the completed export, checksum and an isolated restore rehearsal before continuing. For a quiet recovery point, take the backup during the approved maintenance window after allowing in-flight writes to settle.

```sh
npx wrangler d1 time-travel info aetheris-lab-db --timestamp "$PRE_RELEASE_UTC"
npx wrangler d1 export aetheris-lab-db --remote --output "$PRIVATE_BACKUP_PATH"
sha256sum "$PRIVATE_BACKUP_PATH"
```

[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) · [D1 export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

## 3. Apply compatible migrations during the approved release

Pause automatic production builds for both Pages projects before updating the production branch so the Worker can release first. Keep the public intake and approved tracking paths on the known-good release until the new Worker and Pages deployments are ready. On the approved revision, verify the pending set matches the release plan.

- `0013_agent_execution.sql` adds owner-fenced execution state and trigger-maintained activity history. It references the existing workflow schema and does not backfill requests.
- `0014_autonomous_review.sql` adds trigger checks for draft immutability, approval eligibility and expired autonomous ownership. Its autonomous guards are conditional on the run provider. It depends on the 0013 tables.
- If any 0001–0012 migration is missing on the release target, stop and reconcile the full supported migration chain and deployed schema before proceeding. Verify read-only schema and migration state again after the approved apply.

```sh
npx wrangler d1 migrations list aetheris-lab-db --remote
npx wrangler d1 migrations apply aetheris-lab-db --remote
npx wrangler d1 migrations list aetheris-lab-db --remote
```

[Wrangler D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## 4. Release the Worker first, then both Pages projects

Keep `AUTONOMOUS_AGENT_ENABLED` absent or explicitly `false` at initial rollout. Preserve the existing `AGENT_ENABLED=true` if the legacy queue should continue through release. Use `AGENT_ENABLED=false` only if the approved maintenance window requires suspending all scheduled assessments. The cron still runs private-photo cleanup with the agent off. Keep both rate-limit bindings, the existing D1 and R2 resources, cron, and production origin configuration.

```sh
npm run worker:deploy -- --keep-vars
npx wrangler deployments list --name aetheris-lab-api
```

Verify the Worker deployment and the actual flags after rollout. Keep the Git release process for both existing Pages projects. Release the same reviewed Git revision to the configured production branch only under the separately approved release process. Through **Workers & Pages → Pages project → Deployments**, initiate the approved production build via the existing Git integration, or re-enable approved production branch builds for the single reviewed release commit. Branches labelled `[CF-Pages-Skip]` are for Phase 8 review. Use the approved production release commit and verify that the deployment recorded its exact SHA.

- On public Pages, preserve the repository root and output `dist`. The existing `npm run build` command emits the correct public output and also builds admin. The repository's public-only command is `npm run build:public`.
- On admin Pages, preserve root `admin`, output `dist`, `SKIP_DEPENDENCY_INSTALL=true` and build command `npm --prefix .. ci && npm --prefix .. run build:admin`. Both projects use `NODE_VERSION=26` for release.
- Check the production `AETHERIS_API` service binding on both projects. Admin Pages also needs `ADMIN_ORIGIN=https://aetheris-admin.pages.dev` and the matching `ADMIN_PROXY_SECRET`. `ADMIN_PASSWORD` and `AGENT_API_KEY` stay on the Worker. No frontend build variable should contain a secret.

[Pages Git integration and skip prefix](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/) · [Pages service bindings](https://developers.cloudflare.com/pages/functions/bindings/#service-bindings) · [Worker secret configuration](https://developers.cloudflare.com/workers/configuration/secrets/)

## 5. Smoke test, activate and monitor

1. While autonomous is off, check 200 at the Worker and public Pages `/api/health`, 401 at admin Pages `/api/admin/session` while signed out and 404 for admin routes via public Pages. With a qualified reviewer, verify session and existing data access. Check an approved receipt with its existing authorized token. Keep its token out of shell history and logs. Run all synthetic write and approval smoke checks in isolation first. Any production synthetic submission requires specific release approval and normal authenticated review.
2. Qualify the account tier, quotas, current billing and observed deployed CPU and D1 headroom. Verify a genuine live trace, review restriction, publication and tracking in isolation. Confirm a qualified reviewer is available for the production activation window and assess the existing Submitted queue. The flag switches processing for every eligible queued submission, including older queued submissions.
3. In the production Worker's **Settings → Variables and Secrets**, confirm exact `AI_PROVIDER=gemini`, `AI_MODEL=gemini-4-hydrogen` and the `AGENT_API_KEY` secret name. Set `AGENT_ENABLED=true` and `AUTONOMOUS_AGENT_ENABLED=true` only with activation approval. Deploy this configuration to 100% of traffic. Check a cron invocation and verify the expected request reached Pending Review with private draft and activity. Verify reviewer approval before public result visibility. Escalate provider/configuration errors, stranded runs, D1 quota problems or CPU terminations before increasing volume.
4. To return to legacy processing, deploy `AUTONOMOUS_AGENT_ENABLED=false` with `AGENT_ENABLED=true` to 100%. Already claimed autonomous runs have their own immutable run ID. They finish in the original invocation or reach interrupted review after lease expiry on a later tick. The legacy scheduler claims only Submitted work. The reviewer retry operation refuses autonomous runs. To suspend all scheduling, deploy both flags false. Expiry reconciliation of assessments resumes when `AGENT_ENABLED` returns to true.

## 6. Roll back

Start by deactivating autonomous processing. Prefer the flag rollback on this compatible Worker because it preserves the autonomous interruption and review safeguards. Pause reviewer mutations if a version rollback is needed after an autonomous run has started. Confirm any in-flight run has finished or has expired and been reconciled, and preserve the existing request, activity and review records.

If a Pages or Worker regression requires a release rollback, use each Pages project's recorded known-good production deployment and a Worker revision compatible with the current records. Use the Pages dashboard rollback action. For the Worker, verify the version ID, its secret and flag configuration, and the post-rollback scheduled state before executing the approved command.

```sh
npx wrangler rollback "$APPROVED_WORKER_VERSION_ID" --name aetheris-lab-api
```

Before rolling back to a Worker predating autonomous guards after activation, keep scheduled work off and reviewer mutations paused until compatibility is confirmed. Avoid a Worker version with an obsolete password or proxy credential. Code rollback does not roll D1 or R2 back. Keep additive migrations 0013 and 0014 applied during code rollback. If D1 itself needs restoration, use a separately approved recovery plan, take a second backup of the current state, assess writes after the bookmark, and reconcile D1 references to R2 before reopening traffic. Repeat the read-only smoke checks and document the final deployment IDs and both flag states.

[Worker rollback limitations](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) · [Pages rollbacks](https://developers.cloudflare.com/pages/configuration/rollbacks/)
