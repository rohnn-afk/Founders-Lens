# Founders-Lens
An AI-powered thinking partner helping entrepreneurs challenge assumptions, explore real-world evidence, and turn business ideas into actionable experiments.

The product name is **Founder's Lens**; “Thinking Partner” describes its positioning. The MVP is a private, authenticated workspace for conversations, reviewed idea memory, bounded evidence research, experiments and reflection, and reviewed Idea Snapshot PDF exports.

Local development supports signed-in idea creation and editing, conversations, and offline generation with persisted replies. Hosted staging serves the authenticated read-only workspace. The public demo is a separate build mode.

The current milestone, **M06**, covers approved AI context, response validation and live observation. The [implementation roadmap](Docs/lld/09-implementation-strategy/implementation-readiness-integration-review.md#local-implementation-acceptance--2026-11-26) records accepted local behavior and remaining product gates. See the [generation runbook](scripts/acceptance/local-generation.md) for scoped provider evaluation.

## Repository map

The web uses Next.js and Clerk. The Node.js Express API uses Zod, Prisma and PostgreSQL. The dispatcher sends durable outbox events to BullMQ on Redis, and the worker processes generation jobs. PostgreSQL owns the committed result.

| Directory | Responsibility |
|---|---|
| [apps/web](apps/web/README.md) | Browser presentation, session integration and API client |
| [apps/api](apps/api/README.md) | HTTP contracts, authorization, use cases and persistence |
| [apps/dispatcher](apps/dispatcher/README.md) | Transactional outbox delivery and reconciliation |
| [apps/worker](apps/worker/README.md) | Leased generation execution and finalization |
| [apps/generation](apps/generation/README.md) | Shared local runtime composition, outside the npm workspace list |
| [scripts](scripts/README.md) | Local startup, database operations, validation and release entry points |
| [tests](tests/README.md) | Contracts, regression tests and isolated acceptance fixtures |
| [Docs](Docs/README.md) | Product requirements, architecture, approved contracts and evidence |

GitHub Actions runs validation automatically. The protected staging workflow has separate Preflight, Publish and Deploy modes. [Deployment](DEPLOYMENT.md) owns the operator procedure.

Start with the [documentation index](Docs/README.md) for canonical specifications, approval status, validation evidence and open blockers.

Product and engineering documents:

- [PRD](Docs/requirements/PRD.md): product intent, audience, journeys, and initial scope proposals.
- [SRS](Docs/requirements/SRS.md): MVP behavior, confirmed product decisions, invariants, and acceptance criteria; supersedes conflicting PRD proposals.
- [HLD](Docs/architecture/HLD.md): architecture, deployment boundaries, trust, and failure handling.
- [Database LLD](Docs/lld/01-database/logical-design.md): logical entities, transactions, and integrity rules.
- [ADR-013: Express with TypeScript](Docs/architecture/adr/013-express-typescript-api.md): the backend decision confirmed on 2026-11-15, superseding the earlier Fastify choice.

## API reference

Start the application with `npm run dev`. Swagger UI is at [http://127.0.0.1:3001/docs](http://127.0.0.1:3001/docs), and the OpenAPI 3.1 document is at [http://127.0.0.1:3001/openapi.json](http://127.0.0.1:3001/openapi.json). The workspace runtime adds its admitted operations at startup.

See the [API authentication guide](apps/api/API-AUTHENTICATION.md) for the signed-in developer workflow and documentation modes. See [Deployment](DEPLOYMENT.md) for staging configuration, automatic CI, manual releases and recovery.

## Daily local development

The approved scope and acceptance evidence are in [Local runtime alignment](Docs/lld/09-implementation-strategy/runtime-alignment.md).

Start the isolated daily development runtime with:

```powershell
npm.cmd run dev
```

Install the pinned Node and npm versions from `package.json`, then run `npm ci`. Start Docker Desktop with the `desktop-linux` context and put the designated Clerk Development settings in the repository-root `.env.local`. Use [.env.example](.env.example) for the setting names. The launcher supplies loopback origins, generates project-owned database credentials on first setup, and verifies the primary, independent authority and Redis before starting the API, web app, dispatcher and offline worker. Open `http://127.0.0.1:3000/app` and sign in with the designated Clerk Development account.

| Configuration | Owner and consumers |
|---|---|
| `.env.local` | Developer-managed Clerk Development settings. The launcher passes only the public key, secret key and authorized parties to Next.js. The API receives identity verification settings. |
| `.env.operator.local` | Local administrative and migration URLs and standalone Compose credentials. Used by `db:plan`, `db:provision`, `db:migrate` and the opt-in Compose integration check. Keep separate from application configuration. |
| `.env.test.local` | Optional Groq fixture provider key and approved quota settings. Used by the offline acceptance runner, provider diagnostics and the admitted local generation worker. |
| `.dev-local/config/` | Launcher-managed operator, API and generation settings bound to the persistent daily Compose volumes. The launcher passes only the settings each runtime consumes. Preserve these files with the corresponding volumes. |

Isolated acceptance targets keep their own credentials, target guards and signed decisions under `.dev-local/acceptance/`. The [acceptance runbook](scripts/acceptance/local-generation.md) describes the offline and signed generation profiles. Keep hosted recovery and operator credentials under `.dev-local/operations/`. Those records are separate from daily inputs and never loaded into application processes. Configure Next.js through the launcher and leave app-directory dotenv files absent so Next.js cannot silently load a second profile.

```powershell
npm.cmd run dev:status
npm.cmd run dev:stop
```

The launcher holds loopback port 3002 from preflight through shutdown, so two daily launches cannot share the generated runtime directories. The frontend uses Turbopack and its default development cache. The production build uses webpack. Run builds and Next type generation after the daily runtime has stopped to avoid competing writes to generated web files.

The launcher watches API, dispatcher and worker TypeScript with the installed compiler. After a successful build it gracefully restarts the backend group. Type errors keep the last successful processes running until corrected. `dev:status` follows the active process IDs. Use `dev:stop` to stop the owned process tree and persistent Compose services. On Windows the web tree is terminated together to avoid orphaning the Next.js server.

With daily services stopped and Playwright Chromium installed, run `npm run test:dev-browser` to check launch exclusivity, a real hot edit, four warm restarts, idle behavior in existing and fresh tabs, and navigation to the signed-out workspace boundary. It briefly edits and restores the homepage source. Keep the checkout idle while it runs.

The compiled dispatcher publishes and reconciles outbox events. The compiled worker consumes generation jobs and recovers expired leases. Their normal `start` commands require explicit local admission and reject hosted activation.

If Clerk sign-in succeeds but the workspace reports that it could not verify your session and the ideas request returns HTTP 401, check the workstation clock. The API verifies session token timestamps with zero clock tolerance. On Windows, open **Settings → Time & language → Date & time**, select **Sync now**, and reload the workspace. See the [local Clerk clock check](scripts/acceptance/local-generation.md#local-clerk-clock-check) for an offset measurement command.

The P6 and P9 acceptance environments remain separate. Use `scripts/acceptance/local-generation.md` and `scripts/acceptance/offline-generation.mjs` when you need signed operator-key acceptance coverage; do not reuse their databases, volumes, manifests or keys for daily development.

## Validation

For standalone local dev/test databases, use `npm run db:plan` to inspect setup, `npm run db:provision` once for a fresh instance, `npm run db:status` to inspect migration history, and `npm run db:migrate` to apply pending migrations and reconcile local runtime grants. Daily `npm run dev` applies migrations to its separate guarded database. To propose a migration, use the locked Prisma CLI with `migrate dev --create-only` against the standalone local development database and its configured local shadow. Review the generated SQL, commit it as a new numbered directory, and preserve applied migration bytes. See the [hosted migration procedure](DEPLOYMENT.md#migration-only-operation) for staging.

Run `npm run lint`, `npm run typecheck` and `npm test` from the repository root with the pinned toolchain. `npm test` builds all workspaces first. See [tests](tests/README.md) for focused checks and opt-in integration tests.

### Docker lifecycle and safe cleanup

Canonical local projects are `fl-dev-local` for daily development and `fl-p9-cedar-acceptance` for the retained acceptance environment. The root `founders-lens-local` and `fl-p6-local` projects are also persistent. Audit before removing anything:

```powershell
npm.cmd run docker:status
```

Disposable integration-test containers and unused volumes can be cleaned automatically from the audited allowlist:

```powershell
npm.cmd run docker:cleanup:test
```

This never removes daily development, P6, the retained acceptance environment, historical acceptance projects, databases, authority records, or operator keys. To remove a historical acceptance project, first inspect `docker:status`, then name the exact project and confirm explicitly:

```powershell
npm.cmd run docker:cleanup:legacy -- fl-p9-offline-acceptance --confirm
```

Do not use broad `docker system prune`, `docker volume prune`, or `docker rm $(docker ps -aq)` commands in this repository. Development does not build or publish release images; release-image builds remain CI-only.
