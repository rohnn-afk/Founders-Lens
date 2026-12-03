# Scripts

Scripts are entry points for developers, CI and approved operators. Application rules belong in the workspaces.

| Directory | Purpose |
|---|---|
| [development](development) | Daily process supervision, private configuration and scoped Docker lifecycle |
| [runtime](runtime) | Local infrastructure bootstrap and Next.js launcher |
| [database](database) | Explicit, reviewed role and grant procedures |
| [acceptance](acceptance) | Isolated generation profiles and bounded provider diagnostics |
| [testing](testing) | Toolchain checks, image and hosted smoke tests, and synthetic evaluation |
| [security](security) | Container scan policy, runtime inventory and sanitized evidence |
| [deployment](deployment) | Artifact publication and verification, and paired Render coordination |

Use root package scripts for daily work. Use the [generation runbook](acceptance/local-generation.md) for opt-in acceptance and the [deployment runbook](../DEPLOYMENT.md) for hosted operations. Keep credentials scoped to the consuming process.
