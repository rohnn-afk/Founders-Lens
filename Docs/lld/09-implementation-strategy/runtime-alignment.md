# Local runtime alignment

Status: Milestone B in progress. The isolated Compose target, private local Clerk manifest, configuration checks, database identity verification, and restart-safe data volumes are validated. The application launcher still uses the P9 acceptance composition and therefore does not yet satisfy daily-runtime acceptance.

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

An actual `npm run dev` attempt applied no pending migrations and built API, dispatcher, and worker, then stopped before API readiness because the P9 acceptance procedure requires exactly one selected conversation. The designated account currently has two. Removing one or selecting a fixed conversation would violate daily-development requirements. Milestone C must replace that acceptance-specific admission path with a verified, local-only operational policy and account-scoped generation across all owned active conversations. Keep hosted activation and signed P9 acceptance unchanged.

## Checkpoint classification

- Runtime and local tooling: launcher, Docker lifecycle helper, readiness changes, isolated target fixture, bootstrap and acceptance wiring, local grants, tests, ignore rules, and README instructions. Retained together for review.
- Prisma and image compatibility: CLI configuration moved from TypeScript to JavaScript, with matching command, Docker build-context, and scan-path updates. Retained because the API image build depends on the CLI config path.
- Staging documentation corrections: preserved in a separate named Git stash for later documentation review.
- Next-generated route metadata and web agent file: preserved in a separate named Git stash; excluded from the runtime checkpoint.

The checkpoint does not establish live development acceptance. Passing static checks and a local image build verifies configuration, not the authenticated user journey.
