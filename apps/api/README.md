# API

The Express API validates HTTP input, resolves Clerk principals, enforces ownership and live privacy clearance, and commits workspace changes in PostgreSQL.

- [main.ts](src/main.ts) starts the server. [app.ts](src/app.ts) composes the HTTP boundary and health endpoints.
- [workspace](src/workspace) owns ideas, conversations and transcript reads. [submission](src/submission) admits founder messages and commits outbox work. [generation](src/generation) owns generation commands and live observation.
- [security](src/security) and [privacy](src/privacy) establish the identity and suppression boundaries. [persistence](src/persistence) and [Prisma](prisma) own database access and executable migrations.

Extend the owning module. Keep transport, use cases and persistence separate, and align any mounted route change with its OpenAPI contract. Use [local startup](../../README.md#daily-local-development) for development and [API authentication](API-AUTHENTICATION.md) for signed-in calls. The [staging workspace reference](WORKSPACE-API.md) describes the hosted read surface. Run `npm run db:validate` and the relevant [contract tests](../../tests/README.md).
