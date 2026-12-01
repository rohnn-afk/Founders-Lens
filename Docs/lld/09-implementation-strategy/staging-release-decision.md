# Staging release decision — 2026-11-30 IST

**Recommendation: HOLD. No release or new exception is approved.** Keep both release switches false and all current gates unchanged. This assessment covers internal, authenticated, read-only staging only; it grants no production, write or inference capability.

## Candidate and evidence

PR #15 source: `d52703f450435f0536c1e82a72a0ef65f96e288b`. [CI 46297487865](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46297487865) passed build/test, secret/dependency checks and both image smoke tests. Both image scans report exactly the two HIGH findings below and zero secret matches.

| Built linux/amd64 artifact | OCI platform manifest from CI |
| --- | --- |
| API | `sha256:51e2bbebfc855760a74d26328c14e207671cc02d9f7c7cb2302e22134a495b41` |
| Authenticated web | `sha256:08dc9b43eb173245d732ccd20f1bc25244fe60f695841e28d811cfc6c5fb90c7` |

These are unpublished PR artifacts, not GHCR rollback references. The frontend uses a synthetic public Clerk key; the actual staging merge must build and scan its configured pair and record new immutable identities. The scan evidence artifact is `15324193362`, digest `sha256:f76fa764ca6f7843c889d32984197bcb5d7683dc539f97c77b55fe7132709693`, retained on GitHub until **2027-02-27 18:50:26 UTC**. Local reports are preserved under `.dev-local/security-evidence/pr15/46297487865/`.

## Exposure and residual risk

| Finding | Trigger and current exposure |
| --- | --- |
| [CVE-2026-107494](https://openssl-library.org/news/secadv/20261124.txt) | A malicious QUIC peer can grow the connection-ID retirement queue until memory exhaustion. No QUIC client/server or experimental QUIC flags were found in the reviewed application entry points and Docker commands. |
| [CVE-2026-124709](https://openssl-library.org/news/secadv/20261117.txt) | A QUIC server can retain repeatedly reset, rejected streams until memory exhaustion. The reviewed application origin serves HTTP over TCP; no application QUIC server is configured. |

Upstream rates both LOW; the unchanged Trivy gate rates the installed package HIGH. Apparent application reachability is low, but this is a source/configuration assessment, not an exploitation test or a claim that the binaries are fixed. Clerk and non-root execution would not prevent an exposed QUIC memory-exhaustion attack. Provider-edge TLS is outside this artifact assessment.

The pinned Distroless index remains `sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121`: Node 24.22.3 embeds OpenSSL 3.5.9 (`node_shared_openssl=false`), alongside system `libssl3t64` 3.5.9-1~deb13u1. Updating the system package alone does not fix the embedded copy. The [dated binary/upstream evidence](deployment-runtime-choice.md#pr-15-integration-and-upstream-recheck--2026-11-30-ist) remains applicable; Docker Desktop was stopped during this housekeeping review, so no new live image probe was run.

## Expiry, remediation and cutover

The historical API-only exception expires **2026-12-25 12:32:47 UTC**; its reviewed source scope does **not** cover this pair. No approval window is inherited or extended. Reassess on the scheduled **December 1** OpenSSL release, or earlier for changed advisories, dependencies, runtime flags or artifact identities; HOLD persists until an approved replacement decision.

Required actions: obtain supported Node/Distroless artifacts fixing **both** system and embedded OpenSSL (upstream targets 3.5.10), pin and verify their provenance/inventory, then pass the unchanged scans and required merge-SHA CI. Submit any alternative time-bounded risk acceptance for explicit owner approval before changing policy or gates. After security clearance, obtain approval for the concrete paired configuration/rollback cutover, including any release-switch activation, and use the existing protected coordinator. Verify signed-in and denied access beyond 15 minutes and across restart; retain renewal tooling until rollback compatibility is proven. No registry, hosted configuration or data change is authorized by this record.

## Pending decision for an interim release

Proposed only, subject to explicit owner approval. Limit acceptance to the two listed unfixed Debian HIGH findings for the internal read-only API and authenticated web, for at most 72 hours after approval or until a supported fix becomes available, whichever occurs first. Record each actual staging image digest, source fingerprint, runtime binary hashes and scan evidence separately before approval. Revoke on any changed identity, advisory, exposure or enabled capability. The embedded OpenSSL assessment must accompany both artifact reviews. All other findings retain the existing blocking rules.
