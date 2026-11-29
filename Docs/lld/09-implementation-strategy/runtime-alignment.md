# Local runtime alignment

Status: Milestones B–F verified locally; repository organization checkpoint ready for review. The daily launcher starts the shared API, web, dispatcher, and offline worker directly after validating isolated Compose infrastructure and the protected Clerk development configuration. Browser, rollover, and restart evidence is recorded below; hosted and P9 acceptance paths remain separate.

## Outcome and boundaries

Daily development should start one isolated, persistent PostgreSQL primary, independent authority, Redis, API, web app, dispatcher, and offline worker. An approved Clerk development account should use owned ideas and active conversations without repeating P9 acceptance setup. Automated tests retain disposable fixtures. P9 acceptance and hosted staging retain their existing signed decisions, privacy checks, identities, and fail-closed rules.

The current launcher, validated configuration, and Docker tooling live in `scripts/development/local-runtime.mjs`, `scripts/development/local-config.mjs`, and `scripts/development/docker-projects.mjs`. `compose.dev.yaml` fixes the loopback target and persistent volumes. The Prisma CLI uses `prisma.config.mjs`; API runtime database construction remains separate. Local runtime composition is in `apps/api/src/workspace/local-composition.ts`, with readiness exposed through `apps/api/src/main.ts` and `apps/web/app/health/ready/route.ts`. Existing fixture helpers and SQL grants are reused for the isolated development target. No migration SQL or hosted configuration changes are part of this milestone.

## Implementation sequence

1. Validate and stabilize the development launcher: exact target and credential checks, idempotent start, readiness based on API and dependency state, process ownership, graceful shutdown, and actionable errors. Preserve existing local volumes and data.
2. Separate routine development admission from P9 acceptance orchestration. Scope it to verified loopback services, the development database identity, the designated account, and offline generation. Reject hosted and production activation. Keep the P9 signed acceptance path intact.
3. Apply account-scoped offline generation consistently in API, dispatcher, and worker for every owned active conversation. Retain Clerk authentication, ownership, transactional outbox, idempotency, and persistence.
4. Run focused tests and the authenticated browser journey. Cover two owned conversations, foreign-account denial, operation beyond the prior acceptance expiry, restart persistence, readiness failures, and hosted-mode rejection.

Staging deployment remains outside this work. Hosted writes and paid AI remain disabled.

## Verified progress and remaining boundary

The protected local manifests validate without printing values. `fl-dev-local` Compose starts the three existing containers with healthy checks. Read-only PostgreSQL control identity checks matched the protected genesis for both independent databases, and Redis responded after a stop/start cycle with all three volumes retained. The Clerk development credentials were copied into a separate ignored loopback manifest; its instance and keys must continue matching the protected source.

The daily launcher now uses `FL_DEV_LOCAL_POLICY=1` only with the verified loopback primary and independent authority identities, the designated Clerk account, and the offline provider. It does not consume P9 signed decisions or a fixed conversation ID. Each operational check re-verifies primary and authority state; product authentication, ownership, suppression, idempotency, and transaction boundaries remain in the shared services. Dispatcher and worker discovery is limited to the designated account and independently checks each attempt's resource scope.

On 2026-11-29 local time, `npm run dev` reached API and web readiness with no pending migrations. An authenticated browser submitted one synthetic offline prompt in each of two owned conversations and confirmed the replies remained visible after reload. Read-only local PostgreSQL inspection found two distinct completed generation attempts, one committed assistant message per conversation, and two published outbox events. The Next.js development server initially entered a reload loop; a fresh generated cache restored stable navigation. The launcher now stops the Windows web process tree so it cannot leave an orphaned Next.js server after shutdown.

At 2026-11-28 19:36:25 UTC, more than five minutes after startup, the live API still returned 200 for liveness and readiness and 401 for unauthenticated ideas. Readiness rechecks the local primary and authority clearance. After a full stop and restart of the application and the three Compose containers, both completed attempts and assistant messages remained in PostgreSQL; no migrations were pending. The updated Windows launcher then stopped with ports 3000 and 3001 closed and no orphaned Next.js child. Hosted writes, paid AI, and staging deployment remain outside this change.

## Checkpoint classification

- Runtime and local tooling: launcher, Docker lifecycle helper, readiness changes, isolated target fixture, bootstrap and acceptance wiring, local grants, tests, ignore rules, and README instructions. Retained together for review.
- Prisma and image compatibility: CLI configuration moved from TypeScript to JavaScript, with matching command, Docker build-context, and scan-path updates. Retained because the API image build depends on the CLI config path.
- Staging documentation corrections: preserved in a separate named Git stash for later documentation review.
- Next-generated route metadata and web agent file: preserved in a separate named Git stash; excluded from the runtime checkpoint.

The baseline checkpoint preceded live acceptance; the browser, persistence, rollover, and restart evidence above established Milestones B–D locally.

## Milestones E–F: reliability and organization

The daily runtime has one supervisor. A second start exits before touching Compose. On Windows shutdown, the supervisor terminates the Next.js process tree, then stops the API, dispatcher/worker and only the `fl-dev-local` containers; persistent volumes remain. `dev:status` reports the stopped container name and dependent API/web readiness failures. A stopped local authority made API readiness return 503; restarting that container restored readiness without restarting the application or changing data.

The script tree is grouped by development, runtime, testing, acceptance, database, security and deployment responsibilities. The shared local generation coordinator is named for its actual role, while P9 acceptance keeps its signed policy. The permanent API workspace composition and web session module no longer carry read-only names after gaining guarded writes and generation. The root Windows signer entry point remains as a compatibility shim for an existing scheduled task; the implementation lives under security. Framework entry points and database migrations retain their required locations. No application schema or hosted configuration changed.

The earlier continuous Next.js reload could not be reproduced after removing an orphaned server and regenerating the cache. A fresh headless browser held the root page stable for 20 seconds, including during concurrent Next route type generation; it made one immediate development reload. The exact trigger of the earlier sustained loop remains unproven. Avoid treating that observation as a reason to weaken Clerk or cache behavior.

## Organization checkpoint verification

The UTF-8 source decodes correctly; the earlier corrupted display came from the PowerShell default encoding. The reorganized runtime passed the authenticated browser check: the user confirmed the idea and new offline assistant reply persisted after reload. Script moves update imports, package commands, tests, CI, deployment scripts and runbooks together. The Windows signer compatibility entry point remains for existing scheduled tasks. No hosted release is implied by local acceptance.

## Canonical development and deployment architecture amendment

Status: standing restricted staging policy approved in principle; the contract amendment and equivalent security verification below must pass before activation. This section owns the implementation sequence. DEPLOYMENT.md will own operator instructions, README daily commands, and API-AUTHENTICATION.md the mounted authentication contract. Historical acceptance evidence remains historical. No new policy is active yet; current vulnerability gates and expiry remain binding.

### Target and contract

- Daily development uses the existing verified loopback profile, designated Clerk account and offline provider. Disposable tests and explicitly signed acceptance retain separate configurations and data.
- Ordinary hosted staging uses one explicit standing policy: deployment=staging, exact approved primary and authority identities, authority epoch/namespace/retained subject-key versions, exact Clerk issuer/audience/web origin, approved internal accounts, and an explicit read-only capability set. Missing, conflicting or unsupported configuration denies startup. Production and local settings cannot select this policy. Writes and external inference remain disabled.
- Staging operational admission checks both restricted primary connections and an authenticated live authority snapshot on startup/readiness and protected access. It must preserve inventory integrity, recovery freeze detection and all current checks independent of the operator signature. No stale authorization fallback. Shared application services continue enforcing Clerk identity, account lifecycle, resource ownership, deletion/suppression and transactional invariants.
- Amend ordinary staging admission to remove the operator signature, five-minute deployment decision, recovery-run token and mailbox-pair requirement. Do not fabricate signed-decision objects for the standing policy. Separate genuine resource/privacy verification from signed exceptional approval once, then compose the same checks in standing staging and signed acceptance/recovery. Preserve signed decision canonicalization, signatures, purposes and five-minute expiry for exceptional procedures.
- Standing identity configuration is not proof that a restored database is safe. Preserve the fresh-target recovery model: freeze access through the independent authority before recovery, reconcile complete retained suppression history, verify target identity and recovery evidence, then use exceptional signed approval before adopting a new target. Same-identity in-place restores remain unsupported; define a verifiable recovery fence before claiming otherwise. Ordinary configuration edits must never silently approve recovery or reseal authority state.

### One release path and configuration owner

GitHub PR checks -> reviewed staging merge -> merge-SHA checks -> tested artifacts -> private GHCR immutable digests -> serialized protected staging deployment -> bounded readiness and security smoke checks. The release switch stays off during migration. GitHub Actions is the sole release coordinator; Render Auto-Deploy stays off. No operator Docker publication or parallel direct-deploy command after cutover.

Build API and authenticated frontend from the same approved SHA. Publish their tested artifacts without rebuilding during promotion. Extend the existing image pipeline with a standard authenticated-web artifact; validate public build-time origins and Clerk publishable key, and supply the Clerk secret only at runtime. Record both digests, source SHA, scan evidence and compatible contract version in one release manifest. Deploy API first, then authenticated web, with compatibility across the previous and new versions; no cross-service atomicity is assumed. Fail and stop promotion on either failure. The public-demo service is explicitly excluded.

Render owns per-service runtime secrets and settings; ignored local manifests are preparation/recovery copies. GitHub's protected staging environment owns deployment credentials and approved nonsecret build parameters. The release manifest owns artifact identities. Package manifests/lockfile and pinned Dockerfiles own dependency inputs. No credentials in artifacts or a combined frontend/API/operator dotenv. Maintain private registry pull-only access and scoped Actions publication rights.

Rollback selects a previously verified compatible API/web pair and repeats current security, privacy, identity and readiness checks. Never restore historical database state or expired authorization as part of code rollback. Prefer a revert PR; an emergency rollback must invoke the same coordinator with a previously approved manifest and explicit approval. Preserve diagnostics and the prior serving revision where the provider permits; document partial frontend/API failure recovery.

### Ordered implementation and retirement

1. Amend the runtime/API/security contracts and tests to distinguish standing operational admission from exceptional recovery approval. Specify the full recovery fence and account allowlist behavior before replacing any guard.
2. Extract only the existing shared live identity/authority checks from runtime-recovery-clearance into a cohesive verifier. Add the strictly validated standing staging composition using that verifier; retain resource checks in application services. Keep one selected policy per process, with no permissive fallback or duplicate verification implementation.
3. Verify locally/disposably all equivalence criteria below. Update staging config validation, readiness/capabilities, API docs and configuration templates. No hosted mutation is required for this step.
4. Extend the existing CI coordinator and manifest for paired authenticated frontend/API artifacts, smoke checks and rollback. Test with simulated Render calls and disposable containers; preserve current scanners, tested-image reuse, concurrency and tip checks. Review current image vulnerabilities independently.
5. Obtain approval for the concrete hosted configuration cutover and release. Save a rollback manifest and encrypted configuration backup. Deploy the verified replacement, observe authenticated access beyond three former decision lifetimes and across restart, then withdraw obsolete decision configuration. Keep promotion disabled until these gates pass.
6. Explicitly disable/unregister the Windows signer task after replacement verification; preserve encrypted key material for approved exceptional procedures. Remove the continuous renewal service/scripts, legacy static-decision deployment command, root signer shim and signer npm commands in the same reviewed retirement. Retain one purpose-scoped exceptional signing entry point. Do not leave a permanent compatibility shim.
7. Retire mailbox reader/writer credentials and schema through a separately approved hosted privilege/schema operation only after no active revision depends on them. Preserve ledger coverage, intents, recovery history, account bindings and application data. Finish runbook consolidation and enable automatic staging promotion only after required gates pass.

### Acceptance gates

- Reject local/production activation, wrong database/role/identity, mismatched Clerk origin/issuer/audience, unbound or nonallowlisted accounts, foreign resources and any unapproved capability.
- Deny missing/corrupt authority evidence, unknown retained key versions, suppression, deletion, recovery freeze, incomplete restore reconciliation and unavailable primary/authority. Verify recovery remains denied until its exceptional procedure completes.
- Prove authorized read availability beyond 15 minutes, process restart and dependency interruption/recovery without the Windows signer; maintain 401/403/404 boundaries and fail-closed 503 behavior.
- Preserve signed acceptance/recovery tests for expiry, signature tampering, wrong purpose/target and replay. No long-lived synthetic decision substitutes.
- Verify both image inventories/provenance, TLS, non-root execution, no secrets/build tools, exact SHA/digests, scanners, browser sign-in/workspace, Swagger, public-demo isolation and paired rollback. Use disposable writes; hosted reads only until separately approved.
- Exercise superseded release, overlapping deployment, ambiguous Render response, partial API/web rollout and rollback failure. CI success alone does not establish hosted acceptance.

Vulnerability exception redesign is outside this amendment. Existing source/binary review rules, finding scope and December 25, 2026 expiry continue to block incompatible releases. No paid infrastructure or new provider is needed by this plan.

### Standing policy implementation checkpoint

The candidate API requires `FL_STAGING_ADMISSION=standing-read-only` and `FL_STAGING_ALLOWED_ACCOUNTS` as a nonempty JSON array of internal account UUIDs. It requires the existing Render Neon staging target and authenticated frontend origin. Both restricted primary pools must match the approved control identity. The independent ledger must authenticate its live inventory and match the approved authority identity, epoch, namespace and retained version. A recovery freeze denies access. Adopting another primary requires the exceptional signed recovery procedure and a reviewed change to the pinned identity.

The current hosted revision still uses renewal. Cutover must apply the standing settings and remove the legacy decision source and static pair together. Keep the signer available for rollback until hosted browser, restart and sustained readiness checks pass. Local tests exercise restart by recreating the admission verifier and use a controlled clock for elapsed time. They do not establish live hosted availability.

The paired coordinator candidate now checks standing admission and preflights both Render services before deployment. It promotes scanned API and web images from one SHA, verifies the API before starting the frontend, and reports incomplete releases with digest information. DEPLOYMENT.md owns the manual cutover and rollback procedure. The existing hosted release remains on its current configuration until cutover. The previously skipped live PostgreSQL authorization suite passed all 11 checks against disposable containers.

The web image scanner now validates the baked-in Clerk development publishable key and generates one exact-prefix allow rule for Trivy's Stripe publishable-token false positive. A focused scanner regression proves distinct test/live Stripe tokens, Clerk secret keys and unrelated credentials remain visible. The web image still has two blocking Debian OpenSSL highs; no release exception or hosted setting changed. The existing manual deploy command and Render Blueprint remain available only for the current hosted release and rollback until the paired cutover is verified.

### Executable backend and development watch checkpoint — 2026-11-29

The API entry point serves its selected workspace; dispatcher and worker entry points now select their actual responsibilities from the existing shared local generation composition. Dispatcher owns publication and published-event reconciliation. Worker owns consumption and expired-lease recovery. Each opens only its role's processing pool plus verifier/authority connections. Shared scope, identity, signed acceptance expiry, offline provider, idempotency and privacy checks remain in force. Only these two process entry points may import the cross-workspace composition root; processing modules retain their workspace boundaries. The combined composition remains the explicit acceptance/fault-injection runner and uses the same startup and cleanup functions.

`npm run dev` is the sole application development launcher. TypeScript's installed watch compiler rebuilds the backend projects and restarts their group only after successful compilation. Compiler errors retain the previous running group. The supervisor uses IPC to close HTTP, queue and database resources on Windows before replacement, tracks replacement PIDs, and stops compiler watchers on shutdown. No watch dependency was added. The old backend `dev` scripts and root component shortcuts were removed; acceptance launches its separate web fixture directly. ESLint excludes private/generated runtime directories before enumeration, retaining maintained source coverage.

Local verification passed: backend builds, workspace typecheck, root lint, 20 focused lifecycle/policy/boundary/smoke tests, and the live disposable PostgreSQL/independent-authority/Redis integration test. That integration now completes offline generation through the real dispatcher/worker entry points, persists the answer, restarts both processes and redelivers without duplicate execution. Compiler-watch fixtures cover valid edits, errors, correction and graceful process exit. A shutdown requested during generation startup is retained until resources can close.

The actual daily launcher reached readiness, rejected a duplicate start, rebuilt/restarted all three backend processes after a temporary source edit, removed their prior PIDs and retained the frontend process. Restoring the source triggered another successful rebuild; API readiness and unauthenticated 401 remained intact. Stop and cold restart retained all three Docker volumes, reported no pending migrations and returned to readiness. A bounded retry now handles PostgreSQL's explicit `57P03` starting-up state observed after Compose reported health; identity and authority failures are not retried. Final shutdown leaves the runtime stopped. No new browser sign-in/submission acceptance, hosted verification, paid inference or deployment was performed in this checkpoint.
