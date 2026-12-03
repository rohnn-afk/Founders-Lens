# Local generation composition

[local-generation-runtime.mjs](local-generation-runtime.mjs) composes the built API, dispatcher and worker modules for daily development and isolated acceptance. It owns the process wiring. The application workspaces own their business rules and adapters.

Keep local target verification, operator credentials and capability selection at the established startup boundaries. Extend the owning workspace first and connect it here only when local composition needs to change. See the [generation runbook](../../scripts/acceptance/local-generation.md).
