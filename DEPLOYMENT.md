# Founder's Lens staging deployment

## Foundation investigation — 2026-12-01

Candidate `27b83d79f30d0259ba4b4456a34cc350d44b076c`, CI run
`46446253370`: application validation, disposable integration checks, dependency
and secret checks, both image builds and both smoke tests passed. Both scan steps
failed on CVE-2026-107494 and CVE-2026-124709 in Debian libssl3t64
3.5.9-1~deb13u1 and embedded Node OpenSSL 3.5.9. Historical CI also failed during report encryption. CI now retains sanitized summaries.
The advisory target is OpenSSL 3.5.10; a scheduled upstream release is not proof
that a supported Node/Distroless replacement is available or verified.

No live Render digest, events or configuration were retrieved in this investigation.
These CI failures establish blocked candidate promotion, not a live startup root cause.
API startup denial now includes a fixed stage code without exception text or secrets.

### Free-tier feasibility gate

Render Free offers 512 MB per web service, sleeps after 15 idle minutes and shares
750 instance hours per workspace/month. Two continuously active services exceed
that budget. Free background workers are unavailable. Consolidating all four roles
into one web service is a candidate, not an accepted topology: measure aggregate
RSS under Next.js cold startup and concurrent requests, database pool usage,
shutdown and interrupted-job recovery before changing the paired coordinator.
Separate role credentials in sibling processes do not provide container-level
isolation. Preserve existing trust boundaries until that review passes.

Keep Neon primary and independent authority. Do not use expiring Render Postgres
or volatile Redis as durable suppression authority. Upstash documents BullMQ
compatibility but warns of commands even while idle; measure actual command
consumption and current free quotas before selecting it. Preserve PostgreSQL
outbox recovery and the existing BullMQ worker path. Sleeping compute cannot
promise background progress; queued work resumes only after an ordinary request
wakes an admitted runtime. No artificial keep-alive traffic is permitted.

The smallest currently supported free configuration remains the existing paired
read-only services used intermittently within the shared budget. Complete MVP
hosting is pending measured consolidation and queue/provider budget evidence;
do not enable hosted writes or generation based on this assessment.

Sources: https://render.com/docs/free,
https://render.com/articles/how-much-does-cloud-application-hosting-cost-for-small-businesses,
https://upstash.com/docs/redis/integrations/bullmq.

### Operator evidence required before cutover

In Render Events record API/web deploy IDs and immutable image identities. In
Settings verify image source, command, Auto-Deploy Off and health paths. Compare
environment setting names with the exact deployed revision without exporting
secret values. The candidate requires standing-read-only admission and rejects
legacy decision settings; the older deployed image may still require the signer.
Keep both release switches disabled until scans, recipient configuration, schema
compatibility, signed-in/denied access, restart and compatible rollback pass.
Retain the prior approved digest and its admission configuration; do not retire
the signer or manual rollback tooling before successful cutover.

## Current deployment decision

The paired API and authenticated web release at `e9d56c3a22561868b2ce0f5bda4b29251b902838` is the accepted standing-admission recovery baseline. Staging pushes run validation. Releases require an explicit staging dispatch. Paired activation is off during recovery verification.

### Recovery evidence and retirement gate

The [baseline release](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46828610404) passed fresh container startup, liveness, readiness, anonymous API denial and hosted OpenAPI checks. The owner verified sign-in, ideas retrieval, refresh, sign-out, signed-out redirection and re-authentication. The [protected live identity check](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46830024650) confirmed standing admission and the exact image pair. The Windows signer task was idle during the subsequent healthy public probes.

| Service | Live deploy ID at verification | GHCR digest | Linux amd64 manifest digest |
|---|---|---|---|
| API | `dep-dc7s4buq1p3s73ehc6bg` | `sha256:9488ef2adee130e46d52541a84dd18096a8f3a3eb1ffaaf7e7eb58d4316299c9` | `sha256:b9208b0cd5dc6c0c24ce77024666526286832b352f009f5825887d54f3e44c2a` |
| Web | `dep-dc7s4kl9fdbs73c6fve0` | `sha256:5e295c47ea4d833967ca3d5ab4df216173b87f07f8fb4975444d3808d2b4187e` | `sha256:684a32b030037873352bbec66089bdb091e6501036821452c96bc984cfd25a5d` |

Retain the release manifest and the matching private standing configuration with the existing recovery evidence. The previous signed-admission release had an expired mailbox and is unsuitable as a healthy recovery target.

Same-image restart recovery passed on 2026-12-02. After the owner restarted both services, the [protected preflight](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46833337745) confirmed the same live deploy IDs, image references, Linux amd64 digests and standing read-only admission. Public probes returned HTTP 200 for both services' liveness and readiness and HTTP 401 for anonymous ideas access. The local Windows signer task was Ready and idle during the checks.

Idle wake remains unverified. Record actual Render spin-down before probing idle wake. Repeat the signed-in workspace check with the designated account after recovery. Preserve the baseline pair and keep legacy tooling until the remaining checks pass.

After this evidence passes, remove the hosted-only signer entry points and service definition, signing and renewal scripts, unused signed staging composition, manual API deploy command and their dedicated tests. Reconcile the disposable mailbox test caller before removing the mailbox provisioning SQL. Verify no active Render Blueprint or hook depends on the historical source configuration. Shared local recovery clearance and independent privacy authority remain active. Hosted resource, secret and privilege removal requires separate approval.

The [staging release decision](Docs/lld/09-implementation-strategy/staging-release-decision.md) binds the current OpenSSL assessment to the exact candidate and CI evidence. It records a hold, not an exception or release approval.

Render's native Node runtime is a possible later simplification, not an approved cutover. The pinned Node build still needs verified embedded OpenSSL and system-library inventory plus an enforced security gate equivalent to the current image scan. Moving to a managed runtime does not remediate Node's embedded OpenSSL findings. Render Free web services sleep after 15 minutes idle, share 750 monthly instance hours per workspace, and support rollback to only the two most recent prior deploys. Free Render Postgres expires after 30 days; free Key Value data is in-memory and can be lost on restart. Neither is suitable as the durable primary database or independent privacy authority. The current external Neon primary and independent authority must remain intact. See the dated runtime assessment in [deployment-runtime-choice.md](Docs/lld/09-implementation-strategy/deployment-runtime-choice.md).

Work in the primary checkout. Push a focused branch and open its PR into `staging`. Require **Build and test**, **Secret and dependency checks**, and **Build, smoke-test and scan API and web images** in branch protection. Before merging, replace the former API-only check name in the staging ruleset with this image job. Merge after review.

## Release flow

Staging push CI repeats the checks against the merge SHA. It builds the Linux amd64 API image, smoke-tests it offline, and scans its filesystem and configuration. Applicable critical findings, known-exploited findings and secret matches block promotion. Download `workspace-image-scans` and `workspace-promotion-scans` for redacted findings and exception decisions.


After the paired cutover below, the protected `staging` job publishes already-tested API and authenticated web images with `GITHUB_TOKEN`, using tags named for the full SHA. The job is serialized and checks the staging tip before publication and deployment. Download `staging-workspace-release` for both immutable registry references and platform manifests. The public demo remains outside this promotion.

The job polls the Render deploy ID and confirms the expected image, then checks API liveness, readiness, and unauthenticated denial. A failed check fails the release job. A dropped submission response is ambiguous. Check the Render **Events** page before trying again. A successful health probe does not replace a signed-in workspace check.

## Generated release artifacts

`release/` is an ignored, temporary CI handoff directory, created only when saving tested images or downloading the image artifact for promotion. It is excluded from Docker build contexts. CI uploads scan evidence, tested images and the immutable release manifest before removing the local directory on success. Failed jobs retain their working files for the remainder of the job; scan diagnostics are uploaded even on failure. Web scanner configuration and registry inspection scratch files use temporary directories with exit cleanup. Do not use the source checkout as a release archive.

Keep approved registry digests, hosted rollback configuration and GitHub artifacts under the existing retention policy; the two-day tested-image upload is a promotion handoff, not a durable rollback archive. Local security reports and provenance are retained under ignored `.dev-local/security-evidence/`, with a housekeeping hash manifest. Unclassified source/metadata backups remain there until their recovery value is established. A potentially required rollback image must be preserved in the approved private archive before deleting its local copy. This cleanup does not authorize deleting registry images, persistent volumes, keys or rollback tooling.

## OpenAPI release checks

The existing API image serves Swagger UI and OpenAPI 3.1. The **Build and test** job validates the specification and checks it against the staging route registrations. The image smoke test verifies that the production container can serve the specification and its bundled Swagger assets without network access.

Leave `FL_API_DOCS` unset or set it to `reference` on the existing Render API. Set it to `off` to disable the documentation routes. Staging publishes the health probes and five authenticated workspace reads as a browsable reference. Verify these URLs after the protected release succeeds.

- Swagger UI at [https://founders-lens-staging-api.onrender.com/docs](https://founders-lens-staging-api.onrender.com/docs)
- OpenAPI JSON at [https://founders-lens-staging-api.onrender.com/openapi.json](https://founders-lens-staging-api.onrender.com/openapi.json)

Run the scan and smoke gates on every candidate and rescan before publication.

## Configuration ownership

### Paired release cutover

The paired coordinator publishes both tested linux/amd64 artifacts from one SHA and records their digests and `workspace-read-v1` contract in `staging-workspace-release`. API readiness and unauthenticated denial must pass before the web deploy begins. The preceding frontend must support the candidate API during this interval. Review the five read operations, response contracts, origins and Clerk configuration against the currently serving frontend before promotion. Release additive API changes first and defer removal until both the previous and candidate frontend no longer need the old contract.

Follow the staging release controls below for publication and activation. Restrict the GitHub staging environment to the protected staging branch. Set repository variable `FL_STAGING_CLERK_PUBLISHABLE_KEY` to the approved development publishable key. The image fixes the two approved public origins at build time. Give Actions write access and Render pull-only access to both private GHCR packages (`founders-lens-api` and `founders-lens-web`). In the protected GitHub staging environment set `RENDER_STAGING_API_SERVICE_ID` and `RENDER_STAGING_WEB_SERVICE_ID` to the exact API and authenticated frontend IDs and keep `RENDER_API_KEY` in environment secrets.

Pull-request image checks use a synthetic public Clerk key. Staging-branch image builds require the configured development key and fail if it is absent. The staging merge builds and scans the actual publishable image before promotion; the pull-request artifact is never published.

The pinned Trivy image scanner misidentifies the verified public Clerk development publishable key as a Stripe publishable token. The web scan uses one generated exact-prefix allow rule because this Trivy rule matches only the first 32 characters after `pk_test_`. It keeps all built-in rules, adds a Clerk secret-key rule, and tests that distinct Stripe and Clerk secrets still fail.

After release approval, configure both existing authenticated services as image-backed with Auto-Deploy Off and their image commands. Switching source can trigger a deployment, so schedule this step as part of the approved cutover. Render owns the web Clerk secret and authorized parties at runtime. Match any existing public environment overrides to the image values. Save the API standing policy and account allowlist together with removal of the legacy decision source and static decision variables. Preserve the prior releases and configuration for rollback. Keep the public demo outside this change.

After cutover validation, disable competing deploy hooks and stop using the manual API deploy command. Retire the operator task and legacy tooling after the agreed rollback window and the standing policy browser, restart and sustained readiness checks. Enable paired activation after both services pass preflight and the cutover is approved.

For a partial rollout, use the coordinator's reported digest and deploy IDs to reconcile Render Events, especially after an ambiguous submission. Keep the previous frontend with the new API only while their contract is compatible. Fix the cause, then rerun the same staging SHA to reuse a matching live digest. If that pair cannot serve correctly, restore the prior approved pair and its compatible admission configuration via a reviewed revert or supervised Render rollback. Verify both digest identities, readiness and the authenticated workspace before resuming promotion. During the first cutover, record the previous frontend Git revision if it has no image digest.

Render's service environment is authoritative for each deployed service. Use its private local manifest only for preparation and recovery. Keep one operator-owned configuration source for the signer, with its own restricted credentials. GitHub's staging environment holds release credentials only. Keep shared deployment parameters such as the authority epoch identical across these boundaries and verify them before release. Never combine the API, frontend and signer secrets into a shared dotenv file.

`render.yaml` documents the older source-build services and is not the paired image release source of truth. Do not sync it during cutover. Keep the manual API deploy command solely for the currently hosted image and rollback until both image-backed services pass the approved cutover. Retire both paths only after confirming that no live Blueprint or rollback procedure depends on them.

The tracked `.env.example` is the local-development template. Historical phase fixtures are optional. Restore only the specific ignored files needed for an approved local test and keep them separate from deployment configuration.

## Renewing the staging read decisions

The existing supervised Windows signer is the current staging publisher. Use `npm.cmd run signer:check`, `npm.cmd run signer:start`, `npm.cmd run signer:status` and `npm.cmd run signer:stop` from the primary checkout. Sleep, shutdown or logoff interrupts renewal. Readiness and guarded reads fail closed as the last five-minute pair expires. Feed the sanitized status events into operator monitoring before relying on unattended uptime.

A separately approved, always-on operator host runs `node scripts/security/renew-staging-decisions.mjs` under a dedicated service account and a restart policy. Build its dependencies from the reviewed release using locked npm install, Prisma generation and the API build. Keep the existing private key under the operator account on an encrypted volume with a restricted ACL. A service manager may present a transient private key file to that account. Render and GitHub Actions receive only the public key. Keep database credentials in the operator service's protected configuration.

The signer uses the existing operator signer settings from `scripts/security/sign-staging-read.mjs`, plus `FL_CONFIRM_STAGING_RENEWAL=approve-continuous-staging-read-only` and `FL_STAGING_DECISION_WRITER_URL`. For continuous operation the operator must approve both signing flags. Use the verified direct TLS endpoints, pin both database identities and reuse the existing authority epoch, namespace and integrity key. Avoid an interactive workstation that sleeps. Use a supervised host with synchronized time and collect its logs. Confirm it can successfully publish at least once per minute under normal conditions before enabling automatic promotion.

The approved authority operator would create a dedicated non-admin `staging_decision_writer` login and apply `scripts/database/staging-decision-mailbox.sql` transactionally on the verified authority database. The writer receives only the mailbox privileges shown there. The API's current authority reader receives column-scoped SELECT. No application migration or existing ledger-row change is required. These hosted changes require separate authorization.

Each publication atomically replaces the complete pair with a newer pair, after fresh verified authority evidence and target checks. The signer renews every 60 seconds and retries failures every 10 seconds. Configure an alert when no `staging_decisions_published` event arrives for two minutes or repeated `staging_decision_renewal_failed` events occur. Alert on API readiness loss too. Confirm alerts and run the signer for multiple five-minute lifetimes. The API rereads the mailbox and validates both decisions, their expiry, both targets and live authority evidence on startup and guarded reads. There is no fallback on mailbox errors. Restart after expiry succeeds once a fresh pair is available and the service starts again.

## Smoke and rollback

After activation, use the designated Clerk account on the authenticated workspace and verify that the signed-in ideas request succeeds, including an empty result. Separately verify denial for an unbound account and access to foreign records using approved existing test identities and data. Do not put a user's token or account password in CI. Automated positive browser checks require a separately approved test identity and credential flow.

Check the GitHub Actions release job and the corresponding Render Events entry by deploy ID. Readiness failures can mean the mailbox is absent, the signer is late, the target evidence changed, or the API cannot reach its database. Check signer events before retrying. Keep staging release artifacts and approved digests. Prefer reverting through a PR and allowing CI to promote the verified revert. For a supervised immediate rollback, deploy only a previously approved image digest through the API service and repeat the same health and authorization checks. A digest that requires static decisions needs its own fresh authorization window.

## Hosted idea write readiness

The first proposed write window covers creating an idea and editing its title
or summary for one designated Clerk account using synthetic data. Conversation
writes, generation and external inference require separate review. Staging
currently mounts read routes. The local write decisions and database fixtures
are scoped to loopback and carry no hosted authority.

1. Review a staging composition change that mounts only idea creation and editing
   under separate, short-lived, account-bound write decisions. Bind each decision
   to the verified staging primary, authority identity, epoch and purpose. Retain
   live ownership, suppression and expiry checks before the transaction and
   freshness checks at commit. Leave the signed read pair independent.
2. Review exact column grants for restricted staging writer credentials against
   the existing transactions. Keep the runtime read roles separate. Confirm
   idempotency receipts, optimistic version checks, rollback and foreign-account
   denial with disposable PostgreSQL before proposing hosted grants.
3. Obtain explicit approval for the account, reviewed digest, role changes and
   supervised activation window. Verify create, edit, replay, stale `If-Match`,
   foreign-account denial and expiry with approved synthetic data. Close the
   window by withdrawing write admission and restoring the approved read-only
   digest. Verify denied writes, working reads and unchanged public-demo access.
   Handle any retained test data through the existing privacy procedure.

Target only `founders-lens-staging-api` and the authenticated workspace at
`https://founders-lens-workspace-staging.onrender.com`. The primary is Neon
`quiet-brook-02876602`, branch `br-bitter-king-ar3i0jto`, database
`founders_lens_staging` (`7711730470614474440:24576`). The independent authority
is `neondb` (`7711490023970028889:16397`), with epoch
`a115d5fa-0d57-465f-819d-d7515d798100`. Reverify these identities over direct,
hostname-verified TLS before applying approved grants.

The current staging router, signer and mailbox support reads only. A reviewed
write candidate must default to disabled and independently require an exact
allowlisted internal account resolved by Clerk, plus matching signed create and
edit admission for that account and the live authority scope. Do not reuse
the signed read pair or the local write switches. Use distinct restricted writer
logins based on the reviewed column grants in
`tests/fixtures/p7-idea-create-grants.sql` and `tests/fixtures/idea-edit-grants.sql`.
Those SQL files target a local database. Review the exact hosted grants and
effective privileges before provisioning either login.

During the approved window, sign in with the designated staging account, create
one synthetic idea, edit its title or summary, then reload and verify the change.
The operator verifies same-key replay, stale-version rejection and denied writes
for non-allowlisted accounts. Before the window closes, disable write admission
and restore the verified read-only digest. The baseline from staging commit
`f938df6aea749e2fc07c7ac59825bd22e21bd151` is
`ghcr.io/rohnn-afk/founders-lens-api@sha256:b3e05becb303508e05a5784830a2ec516d4fccd05a2d5974e44d5cc05e0e605b`.
Confirm the rollback digest and its security approval before opening the window.
Repeat the write-denial and read
checks, verify the public demo, and revoke the temporary writer access under the
approved rollback scope.

## Staging release controls

Pull requests and pushes run CI validation. To publish the verified pair, manually run CI on `staging` with `preflight_only=false` and `FL_STAGING_RELEASE_ENABLED=true`. Set `FL_STAGING_PAIRED_RELEASE_READY=true` only for an approved hosted deployment. Use `preflight_only=true` to inspect Render without building or publishing images.

For workspace-read-v1, verify the deployed schema supports the five documented reads with the restricted runtime roles on both the candidate and preceding API. Record the applied migration identifiers and compatible rollback digest before activation. The repository migration history currently ends at 0005_m06_approved_memory. A missing required table, column or grant blocks cutover. Apply any required additive schema change separately under review before deployment. Never run migrations with the application credentials.

## Staging image security policy

Restricted staging reports HIGH findings and blocks applicable CRITICAL findings, CISA KEV matches at any severity, secret matches and incomplete scans. Other contexts also block HIGH findings. Set the repository variable FL_STAGING_SYNTHETIC_DATA_VERIFIED=true only after confirming synthetic founder content and approving the standing account allowlist. The release job requires this confirmation. Revoke it if the dataset or access scope changes. The evaluator keeps the Bookworm zlib finding visible and marks it inapplicable only when the scanned image matches the verified Debian libz binary. See https://security-tracker.debian.org/tracker/CVE-2023-45853. Summaries include image identity, revision, scanner version, findings and counts. Raw scanner reports are removed at scanner exit.

For the approved API cutover set FL_STAGING_ADMISSION=standing-read-only, FL_STAGING_PRIMARY_PROVIDER=neon and FL_STAGING_ALLOWED_ACCOUNTS to a JSON array of approved internal account UUIDs. Remove FL_STAGING_DECISION_SOURCE, FL_STAGING_IDEAS_DECISION, FL_STAGING_TRANSCRIPT_DECISION and FL_DEV_LOCAL_POLICY from the candidate environment. Preserve the previous configuration privately with the rollback digest. Keep release and activation switches off until separately authorized.
