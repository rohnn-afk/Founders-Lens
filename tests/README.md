# Tests

Run `npm test` from the root to build the workspaces and run the default `*.test.mjs` suite. The suite covers API contracts, workspace UI and controllers, dispatcher and worker behavior, privacy boundaries, and release verification. Use `npm run test:boundaries` for import boundaries and `npm run test:smoke` for process startup boundaries.

Use behavior and boundary names so related tests are easy to find. For example, `workspace-read-contract.test.mjs` exercises the HTTP contract and `workspace-read-postgres.test.mjs` exercises persistence. [Fixtures](fixtures) contain synthetic test inputs, isolated database grants and Compose definitions. Their fixed names and target identities can be part of acceptance evidence.

Live integration modes are opt-in. Follow the [generation runbook](../scripts/acceptance/local-generation.md) and use disposable PostgreSQL, authority and Redis targets. The [image lifecycle test](staging-image-lifecycle.sh) exercises save, load, push and pull against a disposable registry. The [canonical workflow](../.github/workflows/ci.yml) shows the complete CI commands.
