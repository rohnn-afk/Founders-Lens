# M06 core acceptance

**M06 CORE ACCEPTED · Synthetic engineering profile**

The owner explicitly approved the D01–D09 replacement terms and the synthetic core boundary reviewed in [PR #30](https://github.com/rohnn-afk/Founders-Lens/pull/30) at `66830a24679cb0f6577f59a2667ffec0ceab6f38`. It merged into staging at `bacbe9759a0d84e6ad53b4e5f43906c21ff3a8ce`. The accepted runtime baseline is **`c58a84298f6142981a6cf831361889782e3a85c8`**. The branch delta from that runtime baseline is documentation only. [Controlled approval and file fingerprints](../../planning/rd-01-05-controlled-amendment-activation.json).

## Accepted evidence

| Mandatory gate | Verified evidence for the accepted profile |
|---|---|
| Identity, idea scope and live independent privacy authority | INV-001/002, NFR-001–003 and SEC-001–003. Required CI checked restricted database roles, privacy authority privileges and lifecycle, scope, denied execution and fail-closed clearance. |
| Context and safe committed output | IMP7B-18 (`223c9d4`) covers context epoch, bounded rebuild and stale publication fencing. IMP7B-20 (`d662908`) covers schema validation and canonical committed transcript. FR-004/019/020/028, INV-004/005/007/009 and SEC-004 remain binding. |
| Durable submission, cancellation, publication and bounded recovery | FR-008/010–012/047, AT-007/009–011/046 and REL-001/002. Verified duplicate submission, outbox dispatch, leases and cancellation. T02-A proved settlement/publication rollback. T02-B proved clearance expiry under lock, overlapping recovery and receipt integrity. T02-C proved lost-delivery offline exhaustion and terminal idempotence. |
| Live observation and authorized reconciliation | IMP7B-19 (`3aa19bb`) covers disconnect, expiry, status-only SSE and generation/transcript GET recovery without an extra invocation. Applies to the AT-008 status subset and FR-046/AT-045. |
| Budget and truthful accounting | IMP7B-21 (`cdda176`) covers atomic contention, zero calls on denial, safe settlement and conservative uncertain usage without automatic reinvocation. FR-045/AT-044, NFR-012 and OPS-001 remain binding. |

All three T02 cases passed in the [PR #29 disposable job](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47635763663/job/146038437791) at `ffad623`, and again in the [exact accepted staging job](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47637168165/job/146042929092). Required build/test, security and image checks passed for the accepted commit. Local Docker and the original pinned T02 fixture were **BLOCKED** during the verification task. The original fixture is retained.

## Activated dependency and retained gates

Owner-accepted M06 core satisfies M07’s engineering predecessor. IMP7B-22 is **READY FOR SEPARATE IMPLEMENTATION AUTHORIZATION** under the [canonical future memory contract](../02-api-security/api-contracts.md#approved-future-imp7b-22-memory-review-contract). IMP7B-23 provenance/correction/removal and IMP7B-24 research admission remain separate. M07 application work remains unstarted by this approval.

Controlled provider integration retains the AT-008 content portion, partial-content interruption and first-content latency. Phase 6/M11 retains all-six strategy behavior and real-provider quality. Memory and research actions, evidence cards, assumption/experiment actions and comparison cards retain their planned owners and AT-013/019. No new hosted verification or provider evaluation was run.

M08 and separately authorized evaluation precede the focused internal candidate. M09 Snapshot PDF follows M08 outside that candidate and remains a full M11 predecessor. FR-005 portability/deletion, M10 independent deletion and restore, hosted security and privacy, provider review, spending and all public-release evidence remain required. Full M06 product acceptance, hosted acceptance and public-release readiness remain open.
