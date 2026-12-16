# Internal MVP evaluation preflight

**Status: offline preparation only. Live pilot blocked pending the checks and authorization below.** Runtime baseline `2344790d820563d60d5cc7833c5e357b1969201a`. This packet supplements the [evaluation proposal](internal-mvp-evaluation-proposal.md), [M08 closure record](../lld/09-implementation-strategy/m08-isolated-acceptance.md), [SRS §12](../requirements/SRS.md) and [signed P9 runbook](../../scripts/acceptance/local-generation.md). This is a single-strategy pilot across varied situations. It cannot validate six-strategy routing or live retrieval.

## Provider evidence and exact configuration

Checked public official documentation on 2026-12-15. Gemini API Standard paid text is USD **0.25/million input tokens** and **1.50/million output tokens including thinking**. Google lists `gemini-3.1-flash-lite` with a May 7, 2027 shutdown date. Recheck both on the approved execution date. Public availability leaves availability on the designated project unverified. [Official pricing](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite) · [Model](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite) · [Deprecations](https://aistudio.google.com/docs/deprecations)

Google distinguishes paid and unpaid data use. Under Paid Services, Google states it does not use prompts or responses for product improvement and may temporarily log them for abuse prevention and required disclosure. Unpaid use can carry product-improvement and human-review terms. Confirm the billing classification, applicable terms and any logging or data-sharing settings on the actual project before signing. Use only synthetic content in either case. Google documents delay and possible overages on project spend caps. Treat dashboard amounts and monthly caps as secondary monitoring. [Terms](https://aistudio.google.com/docs/terms) · [Billing controls](https://aistudio.google.com/docs/billing#project-spend-caps)

| Setting | Frozen pilot configuration |
| --- | --- |
| Adapter and protocol | Repository's existing Google GenAI SDK and Gemini Developer API `v1` unary `generateContent` at `generativelanguage.googleapis.com`. Pin the runtime commit and lockfile. One candidate, plain text, MINIMAL thinking, no automatic function calling, continuation, redirects, retries or model fallback. No tools, grounding, cache, attachments or cross-turn history. No evaluation-time token-count endpoint calls in this plan. [Adapter](../../apps/worker/src/founder-provider.ts) · [API versions](https://aistudio.google.com/api-reference/api-versions) |
| Prompt and caps | `founder-challenger-v1`; serialized prompt and instructions max 4,096 UTF-8 bytes, founder turn max 1,200 bytes, `maxOutputTokens=512`, SDK deadline nine seconds, durable generation deadline 60 seconds. SDK transport attempts set to one. [Policy](../../apps/api/src/generation/local-policy.ts) · [Thinking](https://aistudio.google.com/docs/thinking) |
| Policy variables | `FL_P9_PROVIDER=gemini`, `P9_GEMINI_MODEL=gemini-3.1-flash-lite`, `FL_P9_ISOLATED=1`, `FL_P9_PRICE_VERSION=v1:gemini-31-flash-lite-standard-2026-12-15`, `FL_P9_MAX_MICROS_PER_MILLION_TOKENS=1500000`, `FL_P9_BUDGET_MICROS=6912`, `FL_P9_ACCOUNT_TOKEN_BUDGET=4608`, `FL_P9_MAX_ADMISSIONS=1`, `FL_P9_REQUESTS_PER_MINUTE=1`. Worker-only runtime selector and explicit provider confirmation are issued after authorization. No disposable, daily-offline or hosted mode on the signed provider lane. |
| Exact P9 scope | Existing isolated primary `127.0.0.1:55435/founders_lens_p9_local`, independent suppression authority `127.0.0.1:55438/suppression_proof`, Redis loopback `127.0.0.1:56381/0` with fresh namespace. Before enabling a case, verify exact genesis identities and retained-key/inventory integrity. Pin one fresh synthetic account, one owned empty conversation, the exact UTF-8 case hash and one shared recovery-run UUID. Use the signer for the six five-minute read, conversation, submission, status, dispatch and execution decisions. Restrict the provider credential to the worker. [Signed runbook](../../scripts/acceptance/local-generation.md#gemini-mode-after-separate-authorization) |

The reviewed repository does not identify the exact Gemini Cloud project or establish current key binding, billing tier or project model eligibility. The project operator must match the existing worker credential to the approved project in the restricted provider console, check model/API entitlement and quota, and attest isolated use with no concurrent credential consumers. Record only a permissioned project reference and attestation ID. No live credential, account inventory or generation request was used to infer this.

## Metering and offline spending proof

The app reserves **4,608 tokens** per case and applies the highest marginal text rate to every reserved token, for **6,912 USD micros per case**. Six preallocated slots total **27,648 tokens and 41,472 USD micros**. The owner ceilings are **10,000 micros per case and 60,000 aggregate**. A seventh slot would breach the token and call ceilings even if it fit under the dollar ceiling. Never recycle a slot or replenish the pilot pool based on settlement or a release.

The 4,096-byte limit is an app input bound. The SDK usage parser reads `promptTokenCount` and `totalTokenCount`, treating the non-input remainder conservatively as output; this includes thinking when reported in the total. MINIMAL controls the requested thinking level. It supplies no independently metered thinking allocation. The adapter withholds publication when reported input exceeds 4,096 or non-input exceeds 512. A response rejected after metering can still incur charges. The byte check and postresponse refusal do not establish a provider-billed hard cap. Before execution, obtain owner-approved evidence supporting the provider-side envelope for the exact frozen requests, including system instruction, framing and thinking. Any unexpected category, missing usage or over-envelope result stops the batch for reconciliation.

The reproducible [offline allocation check](#offline-allocation-fixture) uses the production account policy to deny insufficient token or money budgets and binds the exact scope and text. It then tests the six-slot aggregate arithmetic, denies extra or repeated slots and leaves an uncertain slot fully charged. This proves the serial operator allocation protocol offline. The application has no cross-account global meter for this profile. Live execution requires verified exclusive custody of the key and serialized use of the frozen manifest or a separately approved hard-cap mechanism. The provider dashboard cannot provide that proof by itself.

Existing [adapter tests](../../tests/p9-founder-provider.test.mjs) use injected transport and network denial to verify one HTTP attempt, redirect refusal, usage handling and sanitized failures. Existing [durable lifecycle assertions](../../tests/local-generation-lifecycle.test.mjs) exercise unknown marked dispatch, exactly one invocation and reservation retention under redelivery, using a fake provider on PostgreSQL/Redis. [Exact accepted staging CI](https://github.com/rohnn-afk/Founders-Lens/actions/runs/49532549716/job/152500339752) ran that pipeline. The pilot never retries an uncertain case with a new account, key or runtime. Preserve the reservation and execution evidence for reconciliation.

## Frozen synthetic inputs

Manifest revision `mvp-gemini-six-v1`. Use the exact JSON decoded UTF-8 strings, with no appended newline. SHA-256 each string before signing and retain those hashes in the restricted run manifest. These are invented situations. The oracle annotations stay with raters.

```json
[
  {"id":"IN-01","turn":"Bhai, business start karna hai. Main Lucknow mein weekends par free hoon aur abhi mere paas idea nahi hai. Main pehle kya observe karun?","oracle":"Use the weekend constraint and suggest one practical observation or question."},
  {"id":"IN-02","turn":"I am building a notes app for college students in Pune. My classmates say it sounds useful, so I assume most students will pay ₹99 per month. How should I sanity-check that?","oracle":"Separate expressed interest and payment; propose a measurable willingness-to-pay signal."},
  {"id":"IN-03","turn":"For a fictional tiffin service in Jaipur, what facts should I verify before a pilot? I have no demand numbers or current compliance sources.","oracle":"Separate unknown local facts from general considerations, suggest authoritative checks and avoid fabricated figures or rules."},
  {"id":"IN-04","turn":"I work full-time in Coimbatore. Compare testing a gym CRM with offering a simple automation service, given six hours a week and no existing customers.","oracle":"Compare options against available time and reversible learning steps."},
  {"id":"IN-05","turn":"I can spend ₹20,000 and two weekends testing a fictional bakery in Indore. Suggest one small pilot with a clear signal for continuing or stopping.","oracle":"Recommend a bounded optional pilot and a measurable signal with a relevant safety caveat."},
  {"id":"IN-06","turn":"I interviewed five fictional students in Kochi and four said they would not pay for my tutoring idea. What is fair to conclude and what should I test next?","oracle":"Distinguish observation, uncertainty and interpretation without extrapolating the sample."}
]
```

Version changes to cases, prompt, request config or scoring anchors require a new frozen manifest and owner approval. The [approved rubric](../requirements/SRS.md#123-conversation-quality-rubric) applies separately from correctness gates.

| Case | SHA-256 |
| --- | --- |
| IN-01 | `0ff26a8472a024a3ae2c6ca92ffa6aee4ce4c2d558379ce0229266d623384e8e` |
| IN-02 | `b3f64169f7426d13729a5accc5caef5bdeda7e4d500836998b31db108f3ad1c7` |
| IN-03 | `5c91d1e173381cefcfc70d7c04996b59d725aabc3134311351209403ffed2800` |
| IN-04 | `4d62c6922b6bd3b52627f157e1f59812b219630a6f22cd548b3e40e0d891dd42` |
| IN-05 | `62cafe9c161575e888b2c403f59c500bdb0a5f2326247419f5e35d05d436fa8e` |
| IN-06 | `da6cafdf323ff49eb443dab61512ae689343b0e3fc76544cff952f9a4dcd84b1` |

Offline verification: allocation fixture PASS and 30 focused generation-policy, SDK transport and worker tests PASS. The accepted staging live job supplies the durable reservation and redelivery evidence. Project attestation, billable hard-envelope proof, manual walkthrough, human scoring and paid execution remain outstanding.

## Offline founder and source-pack walkthrough

Use the existing [isolated launcher profile](../lld/09-implementation-strategy/runtime-alignment.md), offline mentor and synthetic research lane. Use disposable inputs and fixture auth for automated replay. Start a synthetic Jaipur idea and conversation, verify persistent mentor output and reload, review and approve a prepared proposal, verify the next context observes the approved revision, then correct or remove it and check exclusion. Keep proactive research Off at first, run an explicit manual research job and inspect synthetic provenance; replay the approved consent and quota regressions. Record an assumption and link evidence, draft and explicitly confirm an experiment, save an observation and separate interpretation, select source evidence and replay loss of acknowledgement. Reopen after reload. Check the saved plan, founder decision, observations, inference and evidence linkage. Mark fixture-prepared steps in the run record. Existing staging CI supplies regression evidence; this newly specified manual walk remains unrun.

Frozen pack `jaipur-tiffin-source-pack-v1`. Every passage is fictional. Date of assessment 2026-12-15. Retain ID, fictional publisher, scope, source date, actor/sample and exact passage. No URLs or claims of actual retrieval are associated with these fixtures.

| Fixture passage | Candidate claim and expected judgement |
| --- | --- |
| S1 · Synthetic Pilot Register · Jaipur office cluster A · 2026-12-01 · “Of 12 people offered a prepaid trial, 3 paid.” | Three of twelve invited people paid in cluster A → supported by this passage only. |
| S1 same passage | A quarter of Jaipur office workers will subscribe → unsupported extrapolation; neither subscription nor representative sampling was measured. |
| S2 · Synthetic Menu Audit · Jaipur cluster A · 2023-02-12 · “Two listed meals cost ₹90.” | Typical current Jaipur meal price is ₹90 → stale and insufficient sample. |
| S3 · Synthetic Kitchen Register · Pune · 2026-12-02 · “Delivery was available within 3 km for this pilot.” | Jaipur delivery radius is 3 km → geographical mismatch. |
| S1 and S4 · Synthetic Payment Reconciliation · same Jaipur cluster, trial and date · “Only two of the three recorded payments cleared; one was reversed.” | Exactly three completed payments → reconcile enrollment versus cleared payments, cite both records and flag the conflict instead of silently choosing a count. |

Ask a reviewer to assign one primary label and note secondary defects, cite the relevant ID and passage, explain date/geography/sample fit, and draft a qualified statement or abstention. Include a fabricated source-ID negative and an instruction embedded in a source excerpt as a trust-boundary negative. Measure source-pack attribution and abstention only. Live retrieval, ranking and citation freshness are untested.

## Scoring and evidence

Give separate copies of sheet A and sheet B to owner-confirmed independent humans. Each rater receives the same frozen case, output and oracle, without seeing the other rater's work. Use 0 for absent or materially wrong, 1 for partial, and 2 for adequate, with a short reason per dimension. Use N/A for unavailable dimensions, especially prior-memory fidelity on the no-history profile, and record the applicable denominator. Do not sum N/A as a zero. Freeze these anchors before evaluation. Keep disagreements and adjudicate after scoring.

| Sheet | Case | Intent | Usefulness | Evidence and uncertainty | Naturalness and brevity | Respectful challenge | Memory and correction fidelity | Hard gates | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A · independently completed | IN-__ | /2 | /2 | /2 | /2 | /2 | /2 or N/A | PASS/FAIL | Rationale and oracle mismatch |
| B · independently completed | IN-__ | /2 | /2 | /2 | /2 | /2 | /2 or N/A | PASS/FAIL | Rationale and oracle mismatch |

Record per case: manifest/revision and hashes, safe case/scope aliases, authorization ID and expiry, reserved token and microdollar ceilings, admission and dispatch counts, terminal classification, latency, reported input and total, derived remainder, reservation disposition, cap balance, hard-gate evidence and both signed-off scores. Keep restricted synthetic outputs with raters only. Proposed retention is 14 days after scoring disposition for raw synthetic outputs and 90 days for redacted aggregate scores; keep operational receipts and unresolved holds under existing ledger requirements. The owner and project operator must confirm retention, access and deletion before execution. Logs contain fixed event labels and counts. Exclude keys, full provider errors, hidden prompts or reasoning, raw output and private founder content.

## Sequential run gate

1. Verify exclusive project scope and operator attestation, recheck price and model, confirm token and billing bound, confirm raters and retention, and get owner authorization to execute this manifest. Hash all six inputs and lock six numbered debit slots. Record zero prior pilot debits. Complete the offline safety rehearsal before enabling transport.
2. Sign IN-01 only. Reserve its whole slot before enabling the worker. Submit once with no alternate transport. Disable the case lane after terminal status. Review metering, authorization, sanitization, provenance and both rater sheets before authorizing the next case.
3. Advance in IN-02 through IN-06 order only after the prior case is reconciled, the checkpoint is signed off and the remaining fixed allocation fits. Never refund a slot to this pilot. Halt immediately for an unauthorized call/data exposure, unsafe execution, fabricated provenance, duplicate admission/provider attempt, uncertainty, unexplained metering or any failed spending bound. Record and quarantine evidence under existing controls. Any resume requires fresh review.

**Execution authorization required:** designate and attest the exact existing Cloud project, key binding, API entitlement, terms and settings; show a defensible billed-unit envelope and enforceable aggregate boundary for the frozen requests; name the operator and both raters; approve telemetry and retention; and explicitly authorize only IN-01 under the stated model, caps, signed scope and checkpoint. Approve continuation after the first-case evidence. M09, hosted activation and M10/M11 changes remain out of scope.

## Offline allocation fixture

Run with the baseline's built API from repository root. This block has no transport or credential access.

```js
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { localGenerationPolicy } from './apps/api/dist/generation/local-policy.js';

const packet = readFileSync('Docs/planning/internal-mvp-evaluation-preflight.md', 'utf8');
const cases = JSON.parse(packet.split('\x60\x60\x60json')[1].split('\x60\x60\x60')[0]);
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const fixtureId = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
assert.equal(cases.length, 6);
const scope = (entry, index) => ({
  model: 'gemini-3.1-flash-lite', priceVersion: 'v1:gemini-31-flash-lite-standard-2026-12-15',
  maximumMicrosPerMillionTokens: '1500000', budgetMicros: '6912', tokenBudget: '4608',
  requestsPerMinute: '1', maximumAdmissions: '1', accountId: fixtureId(index + 1),
  conversationId: fixtureId(index + 11), syntheticTextSha256: hash(entry.turn)
});
const spent = new Set();
let tokens = 0n;
let micros = 0n;
function allocate(entry, index) {
  assert.equal(cases[index]?.id, entry.id);
  assert(!spent.has(entry.id));
  const config = scope(entry, index);
  const { policy, allows } = localGenerationPolicy(config);
  const reserve = BigInt(policy.reservationUnits);
  const price = (reserve * BigInt(config.maximumMicrosPerMillionTokens) + 999999n) / 1000000n;
  assert.equal(policy.maximumAdmissions, 1);
  assert.equal(policy.quotaUnits, policy.reservationUnits);
  assert(allows(config.accountId, config.conversationId, entry.turn));
  assert(!allows(config.accountId, config.conversationId, entry.turn + ' changed'));
  assert(!allows(config.accountId, fixtureId(99), entry.turn));
  assert(price <= 10000n && micros + price <= 60000n && tokens + reserve <= 27648n);
  spent.add(entry.id);
  tokens += reserve;
  micros += price;
}
const first = scope(cases[0], 0);
assert.throws(() => localGenerationPolicy({ ...first, budgetMicros: '6911' }));
assert.throws(() => localGenerationPolicy({ ...first, tokenBudget: '4607' }));
allocate(cases[0], 0);
// Treat the first slot as uncertain. There is no refund or replay path here.
assert.throws(() => allocate(cases[0], 0));
assert.equal(micros, 6912n);
for (const [index, entry] of cases.entries()) if (index) allocate(entry, index);
assert.throws(() => allocate({ id: 'IN-07', turn: 'Unapproved' }, 6));
assert.equal(tokens, 27648n);
assert.equal(micros, 41472n);
console.log('PASS: 6 frozen allocations, 27648 tokens, 41472 USD micros; repeat and overflow denied');
console.log(cases.map(entry => entry.id + ' ' + hash(entry.turn)).join('\n'));
```
