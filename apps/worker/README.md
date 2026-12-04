# Worker

The worker consumes generation jobs, reads admitted context, invokes the selected provider, and finalizes replies under a verified lease. PostgreSQL is the source of truth for selected output.

[main.ts](src/main.ts) starts the local worker. [generation-consumer.ts](src/generation-consumer.ts) owns queue consumption. [generation-worker.ts](src/generation-worker.ts) coordinates execution and [generation-repository.ts](src/generation-repository.ts) persists results. Context, provider policy and provider adapters live alongside them.

Keep provider calls behind admission and budget checks. Preserve lease fencing and context-epoch checks through finalization. Use `npm run build --workspace=@founders-lens/worker` and `node --test tests/generation-worker.test.mjs tests/generation-context.test.mjs` from the root.

PostgreSQL serializes dispatch authorization with idea epoch changes. If the epoch changes first, the worker can rebuild once on the original lease and reservation, subject to the leased reader's lineage checks. The trusted worker rechecks authority and lease after authorization. The transaction ends before provider I/O, so removal after authorization can race with transmission. The current lease holder can record `CONTEXT_CHANGED` with fresh clearance while preserving the selected answer. Recovery preserves committed cancellation and keeps uncertain usage reserved when a dispatch marker exists without a receipt.
