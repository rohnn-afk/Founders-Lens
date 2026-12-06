# IMP7B-24 durable research invocation amendment

**Owner approved against draft commit `91721fea45779080e7ec4493eebcc87d85b83c42`.** The separately approved consent migration 0007 remains unchanged.

Research claim and provider dispatch have different recovery rules. An expired claim before dispatch can be replaced under the delivery limits. An expired claim after dispatch may have spent capacity. The current job has lease and lifecycle fields, and the ledger can reserve or settle units. Neither stores an independently durable authorization for one invocation and its measured result before the evidence publication transaction. Reusing the generation receipt would bind research to an unrelated attempt. Using the research start timestamp for authorization would conflate claim and dispatch, and there would still be no immutable receipt to recover known usage after publication rolls back.

## Approved forward-only migration 0008

Add a single `ResearchProviderInvocation` record per research job.

| Field | Type and invariant |
| --- | --- |
| `researchJobId` | UUID primary key and foreign key to `ResearchJob.id`, cascading on approved research-job purge |
| `leaseEpoch` | Positive integer. Immutable after insert. Identifies the fenced claim that authorized dispatch. |
| `authorizedAt` | Database-clock timestamptz. Immutable after insert. |
| `measuredUnits` | Nullable smallint constrained to 1 when populated for the one-search synthetic profile. Null denotes usage unconfirmed. |
| `observedAt` | Nullable database-clock timestamptz. Must be present exactly when measured units are present and at or after authorization. |

Use the job UUID as the existing `UsageLedger.reservationId` for the research operation and define research search units separately from generation tokens. The invocation record carries neither query nor provider body. Use insert-only dispatch and a guarded single transition from unconfirmed to measured. No field can be reset, and the invocation row cannot be deleted by application runtime roles.

The job's lease epoch fences replacement claims, while `leaseClaimant` binds the current epoch to its recorded worker identity. Both must match at authorization and observation. The `SYNTHETIC` evidence origin identifies test findings durably. The existing source-check constraint continues to require `EXTERNAL_SOURCE` for checked-source evidence.

Under account → idea → job locks, verify active ownership, independent clearance on the actual database identity, claimant epoch, database-clock deadline and the exact research reservation. Insert the invocation before calling the provider. Only the transaction that inserts it may dispatch. No transaction spans provider work. Once the row exists, recovery cannot acquire another dispatch authorization. This guarantees at most one authorized call and permits zero calls if the worker stops after committing authorization.

On a measured result, record usage once through a fenced receipt operation. Evidence and terminal-state publication require fresh active authorization, fence and deadline checks and settle the recorded usage in the same transaction. If publication rolls back, recover known settlement from the receipt while protecting terminal state and evidence. If no receipt exists after authorization, leave the reservation charged against availability pending reconciliation. Release only when dispatch was never authorized. A fact arriving after the permitted receipt boundary remains conservatively unresolved and must never authorize another call.

Only the research execution authority may insert or record usage, through guarded routines with fixed search paths, restricted execution and no direct mutation grants. Research recovery may read the opaque authorization and measured fields through its fenced recovery boundary and apply scoped ledger settlement or release. Admission, dispatch, generation and memory-review roles receive no receipt mutation authority. The approved privacy purge authority owns removal. No hosted grants or runtime DDL are proposed.

Existing migration history and data stay intact. Do not backfill authorization or measured results. Check for legacy nonterminal research rows before mounting consumers and quarantine any whose dispatch history cannot be established. Verify fresh installation, upgrade, effective permissions, authorization/finalization rollback, known settlement after publication failure, ambiguous dispatch, and overlapping recovery against disposable PostgreSQL and Redis. Keep admission and execution unmounted until the durable boundary is approved, implemented and verified.
