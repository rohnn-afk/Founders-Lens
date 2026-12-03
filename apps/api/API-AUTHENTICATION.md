# API authentication

## Use the signed-in workspace

1. Open the Founder's Lens frontend at the exact origin configured for the target API. For the local profile, use http://127.0.0.1:3000. For staging, use the approved staging frontend configured in Render.
2. Sign in to the matching Clerk environment with an active, bound test account. Open the ideas list or one of your synthetic conversations. The workspace obtains a short-lived session token through Clerk's `getToken()` for its API requests, sends it as `Authorization: Bearer <JWT>`, and keeps it in memory for the request. The API checks the configured issuer, audience and authorized party, verifies the session, and resolves the existing account. Workspace access also requires current authority clearance and ownership of the requested resource.
3. Compare the workspace request's method, path, status and `X-Request-Id` with the reference. Share only the request ID and sanitized observations when investigating an issue. Keep authorization headers, tokens and exports of browser network traffic out of logs, tickets and persistent browser storage.

An invalid or expired session returns 401. An unavailable account can return 403, and an inaccessible resource typically returns 404. Refresh the session through the frontend after a 401. A 503 may indicate unavailable dependencies, clearance or a requested projection. Staging admits only the configured web origin and the read surface.

## Swagger modes

| `FL_API_DOCS` | Availability | Swagger requests |
| --- | --- | --- |
| `reference` (default) | Local and staging | Browse the reference and download the specification |
| `off` | Local and staging | Documentation routes are disabled |
| `local-health` | Loopback development API | Run the two public health probes from Swagger |

Use the signed-in workspace for protected requests. The Swagger page suppresses bearer entry and disables persistent authorization. Its assets ship with the API and use the API's existing Content Security Policy.

## Operations and environments

The daily development profile is started with `npm.cmd run dev`. It validates the isolated loopback PostgreSQL primary, independent local authority and Redis before supervising the API, web app, dispatcher and deterministic offline worker. The selected Clerk Development account is the only account admitted by this local profile. It can use all of its owned active conversations without P9 acceptance manifests or signed P9 decisions. Local operational admission rechecks both database identities and current authority evidence. Product authentication, ownership, suppression and transactional rules remain enforced. `npm.cmd run dev:status` reports dependency and process readiness; `npm.cmd run dev:stop` stops the application and the daily Compose containers while retaining volumes.

The P6/P9 acceptance profiles remain separate from daily development and continue to use their signed decisions, selected fixtures and acceptance contracts. Use the [local generation runbook](../../scripts/acceptance/local-generation.md) for those targets. Hosted staging uses standing read-only admission and live authority checks. See [Deployment](../../DEPLOYMENT.md) for the hosted configuration.

Staging documents its health probes and five workspace reads after the staging composition starts. Memory, research, streaming, preference updates, cancel and regeneration have no mounted staging operations. The isolated local generation profile mounts the events URL when generation is admitted. The offline provider delivers a complete response, so the stream reports state changes and a terminal notification. Reconnect with a current bearer and without a replay cursor. Status and transcript reads recover the committed response. Disconnect leaves the worker running.

The daily profile uses only the isolated `fl-dev-local` project and deterministic offline generation. It does not enable Groq, Gemini, hosted writes or staging activation. Other local acceptance commands documented in `scripts/acceptance/local-generation.md` are purpose-specific and are not required for routine development.

With the standard P6 operator environment loaded, run `node tests/clerk-session-browser.test.mjs --prepare-idea-editor` with `P6_OPERATOR_CONFIRM=prepare-local-idea-editor`. Then run the same script with `--sign-idea-edit` and `P6_OPERATOR_CONFIRM=approve-local-idea-edit`. Load `.dev-local/acceptance/idea-edit-writer.env` and `.dev-local/acceptance/idea-edit-permission.env` into the local API with `FL_IDEA_EDIT=1`.

When adding a runtime operation, register it through `documentedRoute`, add its contract in `src/documentation/specification.ts`, and mount its router with `mountDocumentedRouter` when composing a workspace. Reuse the runtime Zod contracts and update the route-coverage fixtures in `tests/openapi.test.mjs`.
