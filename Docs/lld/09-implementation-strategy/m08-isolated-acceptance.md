# M08 isolated engineering acceptance

**Accepted on 2026-12-15 for isolated engineering.** The owner accepted T01 and T02 at their reviewed heads. The [M07 synthetic acceptance](m07-synthetic-acceptance.md), [active product amendments](../../planning/rd-01-05-controlled-amendment-activation.json), [API §21](../02-api-security/api-contracts.md#21-approved-final-mapping-contracts--p4-b01-and-p4-b02), and [milestone quality gates](codex-task-specifications-quality-gates.md) govern this scope.

| Scope | Exact evidence |
| --- | --- |
| T01 · IMP7B-25 and applicable IMP7B-27 · FR-029–031 / AT-028–030 | [PR #36](https://github.com/rohnn-afk/Founders-Lens/pull/36) reviewed head `70ac03c8b0586685a8d4b82b3371708b2782a394`, [review CI 49307476130](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49307476130), staging `0db4f2900779ce6a0f927337cbc91cb62d7368ae`, [push CI 49314416272](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49314416272). Founder transitions and version fencing, same-idea assumption evidence, independent experiment fields, operational receipts, rollback and browser reload. |
| T02 · IMP7B-26/27 · FR-032/033 / AT-031/032 | [PR #37](https://github.com/rohnn-afk/Founders-Lens/pull/37) reviewed head `4782535d6fa46878c27b09924cf0e65e5b8537db`, [review CI 49529158336](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49529158336), final staging `2344790d820563d60d5cc7833c5e357b1969201a`. Distinct observation and interpretation, scoped atomic evidence capture and replay, historical unknown versus explicit empty, append-only history, and isolated guarded purge ordering. Chromium verified evidence review across pages, two withheld acceptance responses, exact replay and reconciliation after reload. |

The final merge has T01 staging as first parent and the accepted T02 head as second parent, with the reviewed T02 tree. Local staging advanced fast-forward only. [Post-merge CI 49532549716](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49532549716) passed at the exact merge SHA. Its [live job](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49532549716/job/152500339752) ran the disposable PostgreSQL, independent authority, Redis and Chromium pipeline. Image build, smoke and scan and secret/dependency checks passed. Preflight, publication and deployment were skipped. Existing hosted API and web liveness and readiness returned HTTP 200, with the API liveness probe succeeding on retry after an initial timeout. These probes cover the existing deployed services.

The Prisma tree and all eight migrations are byte-identical to the [M07 baseline](m07-synthetic-acceptance.md#provisioning-and-migration-inventory). M08 uses isolated validation role provisioning and the existing privacy and suppression boundaries.

## Accepted limits

- Experiment and learning recovery after the authorized form is lost requires manual reconciliation through saved records. A retained expired receipt denies reuse. A purged receipt cannot recover the original operation.
- Successful historical V1 experiment receipt replay remains unexercised. Approved representations and replay rules remain in force.
- Isolated purge ordering is verified. M10 retains full purge execution and backup restoration proof.
- Hosted validation remains disabled. Engineering acceptance grants no real-provider quality acceptance or public-release approval. The [internal MVP evaluation proposal](../../planning/internal-mvp-evaluation-proposal.md) awaits separate authorization.
