# Dispatcher

The dispatcher relays committed PostgreSQL outbox events to BullMQ. It does not own generation results or make provider calls.

[main.ts](src/main.ts) starts the explicitly admitted local process. [dispatch.ts](src/dispatch.ts) owns publication and reconciliation. [outbox-repository.ts](src/outbox-repository.ts) handles durable outbox state, and [generation-queue.ts](src/generation-queue.ts) owns queue transport.

Keep database and queue adapters separate. Preserve retry and duplicate-publication handling when changing delivery. Use `npm run build --workspace=@founders-lens/dispatcher` and `node --test tests/outbox-dispatcher.test.mjs` from the root.
