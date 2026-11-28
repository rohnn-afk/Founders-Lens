# Local runtime alignment

Status: Milestones B–D accepted locally. The daily launcher starts the shared API, web, dispatcher, and offline worker directly after validating isolated Compose infrastructure and the protected Clerk development configuration. Browser, rollover, and restart evidence is recorded below; hosted and P9 acceptance paths remain separate.

## Outcome and boundaries

Daily development should start one isolated, persistent PostgreSQL primary, independent authority, Redis, API, web app, dispatcher, and offline worker. An approved Clerk development account should use owned ideas and active conversations without repeating P9 acceptance setup. Automated tests retain disposable fixtures. P9 acceptance and hosted staging retain their existing signed decisions, privacy checks, identities, and fail-closed rules.

The current launcher, validated configuration, and Docker tooling live in `scripts/dev-local.mjs`, `scripts/dev-local-config.mjs`, and `scripts/docker-local.mjs`. `compose.dev.yaml` fixes the loopback target and persistent volumes. The Prisma CLI uses `prisma.config.mjs`; API runtime database construction remains separate. Local runtime composition is in `apps/api/src/workspace/read-only-composition.ts`, with readiness exposed through `apps/api/src/main.ts` and `apps/web/app/health/ready/route.ts`. Existing fixture helpers and SQL grants are reused for the isolated development target. No migration SQL or hosted configuration changes are part of this milestone.

## Implementation sequence

1. Validate and stabilize the development launcher: exact target and credential checks, idempotent start, readiness based on API and dependency state, process ownership, graceful shutdown, and actionable errors. Preserve existing local volumes and data.
2. Separate routine development admission from P9 acceptance orchestration. Scope it to verified loopback services, the development database identity, the designated account, and offline generation. Reject hosted and production activation. Keep the P9 signed acceptance path intact.
3. Apply account-scoped offline generation consistently in API, dispatcher, and worker for every owned active conversation. Retain Clerk authentication, ownership, transactional outbox, idempotency, and persistence.
4. Run focused tests and the authenticated browser journey. Cover two owned conversations, foreign-account denial, operation beyond the prior acceptance expiry, restart persistence, readiness failures, and hosted-mode rejection.

Broad renames and staging deployment are deferred until those behaviors are verified. Hosted writes and paid AI remain disabled.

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

The checkpoint does not establish live development acceptance. Passing static checks and a local image build verifies configuration, not the authenticated user journey.
