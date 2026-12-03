# Contributing

Use one checkout. Keep `main` stable and integrate reviewed changes into `staging` through short-lived `feature/*`, `fix/*`, `docs/*`, `refactor/*` or `chore/*` branches. Preserve existing work and stashes; never force-push shared history.

Run `npm ci`, then `npm run dev` for the isolated local application. Use `npm run dev:status` and `npm run dev:stop` for its lifecycle. Docker Compose retains local PostgreSQL and Redis data. See README for private configuration prerequisites.

Make focused conventional commits. Open a PR into staging and require the Build and test, Secret and dependency checks, and image build/security jobs. Update OpenAPI when mounted contracts change. Follow AGENTS.md for security and test requirements.

Name implementation files for their domain and responsibility. Test filenames describe the behavior and, when relevant, the boundary under test, such as `workspace-read-postgres.test.mjs`. Preserve version identifiers that carry contract meaning and identifiers bound to migrations, fixture identities or approved evidence. When renaming, check package commands, CI, Docker build contexts, dynamic imports and documentation as well as static imports.

DEPLOYMENT.md owns release operations. The canonical runtime-alignment plan owns environment and admission contracts. Do not enable release switches or sensitive hosted capabilities before their acceptance gates pass. The public demo is outside the authenticated release coordinator.
