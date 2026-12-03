# Web

Next.js renders the workspace and public demo. The browser obtains a Clerk token and sends it to the Express API, which owns authorization and persistence.

- [app](app) owns routes, layouts and health endpoints. [proxy.ts](proxy.ts) handles the Clerk request boundary.
- [features/workspace](features/workspace) owns workspace views, request adapters and route-scoped controllers. The [session composition](features/workspace/workspace-session.tsx) connects the browser session to these features.

Keep business authorization in the API. Extend views and controllers within their feature, using the existing request adapter and response contracts. Use [local startup](../../README.md#daily-local-development), then run `npm run build --workspace=@founders-lens/web` or the [workspace tests](../../tests/README.md).
