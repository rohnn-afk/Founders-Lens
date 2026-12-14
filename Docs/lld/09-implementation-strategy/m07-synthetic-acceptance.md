# M07 synthetic engineering acceptance

**Accepted for the isolated synthetic engineering profile.**

## Baseline and scope

The reviewed [PR #34](https://github.com/rohnn-afk/Founders-Lens/pull/34) head was `0196e81c39bd3ddb433649c9b40efdd3a784560d`. Staging merged it at `04cb1449772792130688bbfe0812fa50edc42520` with the reviewed head as its second parent and an identical tree. Local staging advanced fast-forward-only from `5ba8920e525662f69bb19d8fb35eabb42229dcf2`.

The [approved D01–D09 activation register](../../planning/rd-01-05-controlled-amendment-activation.json), [M06 synthetic predecessor acceptance](m06-core-acceptance.md), and [approved research invocation amendment](../../planning/imp7b-24-research-invocation-amendment.md) govern this review. The scope is founder-controlled memory and bounded synthetic research using the isolated engineering profile.

## Acceptance evidence

| Proof | Evidence |
| --- | --- |
| IMP7B-22 · M07-T01 · Q6D10–12 | [PR #32](https://github.com/rohnn-afk/Founders-Lens/pull/32), staging `e002f8b`, [post-merge CI](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47664204149). Founder-only proposal inspection, accept, edit-and-accept and dismiss. Strong preconditions, proposal and target freshness, same-key replay, rollback, provenance redaction, restricted roles and real context-reader eligibility. |
| IMP7B-23 · M07-T01 · Q6D10–12 | [PR #33](https://github.com/rohnn-afk/Founders-Lens/pull/33), staging `5ba8920`, [post-merge CI](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47683004374). Corrected lineage and bounded history, version-safe edits and removal, tombstones, target invalidation, removed-content replay rejection and context fencing. Chromium exercises stale edit and removal intent. |
| IMP7B-24 · M07-T02 · Q6D10–15 | [Final reviewed-head CI](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49294045612). Default-Off upgrade, versioned settings, automatic/manual admission, opt-out races, replay, deduplication and quota contention. Restricted PostgreSQL, independent authority and real BullMQ exercise delivery, invocation fencing, evidence publication, settlement and recovery. Chromium exercises consent conflict, lost admission acknowledgement, same-key retry, committed evidence and reload. |

Required [post-merge push CI](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49295426159) passed on the exact staging commit. Its [Build and test job](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49295426159/job/151673417616) ran the disposable PostgreSQL, independent-authority and Redis pipeline, including the research Chromium journey and M06/IMP7B-22/23 regressions. Image build, smoke and scan and secret/dependency checks passed. Publishing and deployment jobs were skipped.

G1–G9 evidence comes from the scoped review, build, schema and contract checks, restricted-role and cross-owner tests, PostgreSQL contention and rollback, Redis delivery and recovery, Chromium and security checks. G10 is this engineering handoff with the exact baseline, evidence and remaining limits. Memory and research consume the accepted M06 fencing, cancellation and privacy boundaries.

CI exercises the shared research runtime with disposable connections and independent authority. The dedicated lock and privilege assertions use fixture-controlled database sessions, and Chromium uses fixture authentication and the shared workspace implementation. Local Docker was blocked at network setup during the final recovery work. A fresh operator launch on this workstation, hosted acceptance and real-provider evaluation were not executed.

## Provisioning and migration inventory

The [approved migration inventory and fingerprints](../../../apps/api/scripts/database.mjs) were verified in order: `0001_approved_baseline`, `0002_p9_context`, `0003_p9_provider_receipt`, `0004_m06_selected_context`, `0005_m06_approved_memory`, `0006_m07_memory_lifecycle`, `0007_m07_research_consent`, and `0008_m07_research_provider_invocation`. M07 adds the last three. The local-only recovery routine and grants are provisioned separately from the migration inventory.

Provision the isolated development target with the updated bootstrap before activating research. It needs the admission, dispatch and worker logins, their separate credentials, the checked research outbox view, the consent grant and the current guarded invocation and recovery routines. The launcher enables research when all three credentials are configured. An existing fixture without research credentials keeps research disabled, and partial research configuration fails validation. A new admission also requires the connected worker's readiness lock. Use the [isolated runtime profile](runtime-alignment.md#isolated-research-runtime) and preserve existing local data during operator provisioning.

## Product limits and next slice

Research remains the one-search synthetic profile. Synthetic findings stay identifiable and ineligible as verified real-world citations. Real search, provider spend and invocation reliability, citation quality, model-driven research relevance and hosted readiness require separate authorization and evidence. Uncertain invocation reservations remain held pending authorized reconciliation. M10 deletion/restoration proof, M11 and the retained release obligations remain open.

The smallest next complete slice is **IMP7C-M08-T01**, mapped to IMP7B-25 and the experiment-side portion of IMP7B-27. Implement a founder-confirmed experiment creation and authorized readback roundtrip using explicit v3 title, independent hypothesis, method and success criteria. Use existing same-idea evidence and approved assumption-evidence linking, then prove cross-idea denial, duplicate handling, durable readback and reload. Honor the current versioned HTTP contract, including fresh legacy create rejection and original accepted replay. Any replacement of that contract requires a separately controlled amendment.

The baseline schema already has `Assumption`, `Experiment`, `Learning`, `AssumptionEvidence`, `LearningEvidence` and `EvidenceRecord`. It includes the required experiment hypothesis, plan title guard, immutable learning records and the evidence capture marker. The experiment and learning routes remain design contracts at this baseline. T01 still needs scoped API, privileges, version/idempotency integration, workspace transport and real PostgreSQL and browser evidence. T02 follows with observation, interpretation, explicit-empty versus unknown evidence linkage and purge-order proof. M08 implementation awaits a separate instruction.
