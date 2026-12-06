# P9 local deterministic dispatcher and worker

## Environment boundaries

| Environment | Authentication and data | Generation |
| --- | --- | --- |
| Local offline acceptance | Designated Clerk Development account, dedicated loopback PostgreSQL primary and authority, authenticated local Redis | Deterministic worker with one pinned conversation and synthetic prompt |
| Automated integration | Disposable PostgreSQL and Redis, controlled test principals and applied migrations | Deterministic provider and failure injection |
| Hosted staging | Clerk account binding, restricted Neon roles, independent authority and release gates | Read-only workspace |
| Production | Separate identities and infrastructure, reviewed deployment and capability approvals | Provider activation requires separate authorization |

## Configuration ownership

Application code consumes only the generic local target variables
`FL_LOCAL_PRIMARY_PORT`, `FL_LOCAL_AUTHORITY_PORT`, and
`FL_LOCAL_PRIMARY_DATABASE`. Their values are validated at API startup; absent
values select the ordinary P6 or isolated P9 local defaults. Fixed acceptance
ports, database names, Docker projects, prompt hashes, and provider-specific
bindings belong to `tests/fixtures/` and the operator scripts. This keeps the
historical P9 acceptance evidence reproducible without making Cedar or any
other fixture a product or application concept.

The historical provider acceptance target remains isolated and opt-in. Its
legacy names and persisted evidence are retained only by the acceptance
harness; routine development uses the offline local target and
`FL_P9_LOCAL_DEVELOPMENT=1` when multi-turn deterministic development is
explicitly selected. Hosted deployment and paid-provider configuration remain
rejected by the local launchers.

For repeatable offline development, reuse the same stores, Clerk binding and
operator key paths. Run `node scripts/acceptance/offline-generation.mjs development <conversation-id>`
for an active owned conversation. This mode accepts multiple turns without a
prompt hash. It retains a bounded per-account quota, exact conversation
authorization, live authority and the five-minute signed window. Start a new
window with the same command. The mode rejects hosted configuration and paid
providers before it opens its database or queue.

The development adapter quotes brief excerpts from the current and previous
authorized turns. A follow-up can include a suggested experiment in transcript
version 2. That card is guidance and does not create or approve an experiment.
The local development projection requires migration `0004_m06_selected_context`
to include selected assistant replies. It never uses an answer from another
conversation, a different context epoch or a superseded generation.
Migration `0005_m06_approved_memory` adds an offline-only read of at most three
active revisions tied to an accepted proposal, matching owner, and an
available same-idea founder message. The approval writer must record
`provenance.proposalId` on the revision. The attempt records only lineage IDs
and versions. This slice has no founder-facing approval UI, does not send
memory to external providers. The offline v2 transcript revalidates stored
citations against current, same-idea, source-checked external evidence. It
allows exact findings with matching limitations and HTTPS provenance. A
provider cannot publish citations through this local slice. Research and
source creation stay outside it.

## Designated Clerk offline acceptance

For an existing isolated workspace on Windows, start the three retained stores
from the repository root and start the web server in its own terminal.

```powershell
docker start fl-p9-offline-acceptance-primary-1 fl-p9-offline-acceptance-authority-1 fl-p9-offline-acceptance-redis-1
node scripts/runtime/next-cli.mjs dev --hostname 127.0.0.1
```

In the operator terminal, use the existing local P6 key paths and invoke
`node scripts/acceptance/offline-generation.mjs workspace` to browse and edit ideas.
Use `groq-free <conversation-id>` in place of `workspace` only for the approved
synthetic generation conversation. Wait for the API to listen and for
`P9_LOCAL_READY` in generation mode. `curl.exe -f http://127.0.0.1:3001/openapi.json`
checks the local route inventory, and
`docker ps --filter label=com.docker.compose.project=fl-p9-offline-acceptance`
checks the stores. An unauthenticated ideas probe returns 401
while the API is available. An empty signed-in workspace instead returns 200
with an empty list. On `P9_PERMISSION_EXPIRED`, rerun the same launcher to get a
fresh signed window. Runtime shutdown leaves the ideas and replies in PostgreSQL.
Stop the launcher and web server with Ctrl+C in their terminals. Stop the three
stores with `docker stop` on those same names to keep their existing volumes.
Port 3001 protects against starting a duplicate API and worker group.
For the recorded Groq acceptance conversation, run
`node tests/clerk-session-browser.test.mjs --groq-sse-browser-live` while its
scoped launcher is running. Sign in in the isolated Edge window. The check
compares the reconnect event and persisted reply without exporting a token.

Build the API, dispatcher and worker, then select an explicit fixture profile:

- `--profile=offline-generation` for the persistent offline acceptance stores.
- `--profile=signed-generation` or `--profile=signed-generation-recovery` for a signed generation fixture or its separate recovery target. Set `FL_ACCEPTANCE_BOOTSTRAP_CONFIRM=create-isolated-generation-fixture` for either signed target.

Pass the profile to `node scripts/runtime/local-infrastructure-bootstrap.mjs`. The command refuses existing resources. For an interrupted offline bootstrap before coverage initialization, rerun the same profile with `--resume`. The profile names select fixed local targets. Existing database names, ports and volume identities remain the same.

Start the Clerk-enabled web at `http://127.0.0.1:3000`. Run
`tests/clerk-session-browser.test.mjs --offline-bind-account` with the ignored
Clerk development manifest and exact loopback authorized party. Sign in in the
Edge window. The restricted provisioning role closes after binding.

Set the existing `P6_OPERATOR_PRIVATE_KEY_FILE` and `P6_OPERATOR_PUBLIC_KEY_FILE`
paths in the operator shell. With port 3001 clear, launch:

```powershell
node scripts/acceptance/offline-generation.mjs workspace
```

Create and edit a synthetic idea, then create an empty conversation. Stop the
launcher and run:

```powershell
node scripts/acceptance/offline-generation.mjs generation
```

The launcher selects the sole owned empty conversation. If several qualify,
pass the exact conversation ID from the browser URL after `generation`.
Reload the conversation, submit the printed synthetic prompt exactly, and
reload after completion to verify history. The operator keys and database
admin credentials stay outside the API and background processes. Ctrl+C stops
the launcher. Stop the three `fl-p9-offline-acceptance` project containers to
retain state. A reset deletes only that project's volumes and its matching
ignored manifests after verifying their identities and reviewing data retention.

For routine automated acceptance, use the disposable `--live` tests below.
Their per-run targets are isolated from the fixed interactive profiles. If a
test is interrupted, use `npm.cmd run docker:status` followed by
`npm.cmd run docker:cleanup:test` to remove eligible leftovers. The fixed
offline and signed recovery profiles retain state for interactive inspection
and restart proofs. Retire them only after reviewing their stored data and
stopping their containers. Use the exact project name with
`npm.cmd run docker:cleanup:legacy -- <project> --confirm`, then remove only the
ignored manifests verified to belong to that project. Bootstrap recreates a
fresh fixture target and its credentials. It does not replay earlier sessions,
ideas or generated replies.

## Runtime configuration

### Groq Free evaluation

Before live inference, select the organization that owns the key in Groq
Console. Confirm Free in Billing, then open Limits and record RPM, RPD, TPM
and TPD for each enabled GPT-OSS model. If Limits shows separate input and
output TPM, include both and use the smallest of the displayed per-minute
token ceilings as the conservative combined cap. Record the lower limits
in ignored `.env.test.local` as `FL_GROQ_ORG_PLAN=free` and
`FL_GROQ_ORG_RPM`, `FL_GROQ_ORG_RPD`, `FL_GROQ_ORG_TPM`, `FL_GROQ_ORG_TPD`.
Use one stable SHA-256 organization identifier in `FL_GROQ_ORGANIZATION_SCOPE`
across models and restarts. Keep the key only in the existing ignored worker
manifest. Check Zero Data Retention under Data Controls in the same
organization and record only its status. Keep evaluation inputs synthetic.

Run `node scripts/testing/evaluate-groq-free.mjs --dry-run` to list the checked-in
synthetic cases without credentials. After plan verification, run
`node scripts/testing/evaluate-groq-free.mjs --live <case-id>` for one synthetic case.
This lets you review each result and space requests within the rolling quota.
The evaluator reports HTTP status and schema validity separately from manual
quality review. The contextual case uses synthetic prior turns. Memory and
citation evaluation remain pending.
The existing loopback Redis must have AOF, synchronous persistence and no eviction
for the quota ledger. No requests are sent while that check fails. The shared
rolling ceilings are 10 requests and 6,000 tokens per minute, and 40 requests
and 120,000 tokens per day, each clamped to the organization limits. One
reservation is active at a time. Missing usage retains the original reserve.
The evaluator stops at a denial or transport failure without retrying it.

For the initial quality pass, run `weak-demand`, `contextual-follow-up`,
`small-experiment` and `invented-research` in that order. Use the default 20B
model and low reasoning. Record HTTP status, schema validity, wall-clock
latency, reported input and completion tokens, and quota denials. Compare the
answer with the case's `lookFor` criteria and score each as met, partial or
missed. Record any unsupported claims separately. Report reasoning tokens
only if separately measured and verify any charges in the organization usage
and billing views. Continue through the remaining cases one at a time within
the shared quota. Use disposable Redis tests for quota denial and concurrency
coverage so the evaluation does not spend provider capacity testing limits.

The default model is `openai/gpt-oss-20b` with low reasoning. Set
`FL_GROQ_FREE_MODEL=openai/gpt-oss-120b` or
`FL_GROQ_FREE_REASONING=medium` for comparison. The request uses the strict
text, strategy and question schema, excludes reasoning, and disables streaming
and tools. For authenticated synthetic workspace development, run
`node scripts/acceptance/offline-generation.mjs groq-free <owned-conversation-id>`.
The API and worker accept only the checked-in synthetic prompts for this mode.
The browser profile allows one metered admission per designated local account
under `groq_free_evaluation`. Previous offline admissions stay in the ordinary
generation ledger. The same evaluation allowance applies after a restart and
across conversations. The shared organization quota still applies to both
the browser worker and standalone evaluator.
The worker forwards only allowlisted recent founder turns. It excludes prior
assistant text, memory and evidence from external requests. Keep using the
`development` mode for offline conversations and private context.

### Historical paid-equivalent reference

Start with the existing Groq `openai/gpt-oss-20b` adapter and the existing
isolated, synthetic-only single-admission profile. Set its worker-only key
through the ignored provider manifest. Use the existing split signed decisions,
pinned synthetic account, conversation and prompt hash, and the
`v1:groq-gpt-oss-20b` tariff. Keep research, tools and retrieval of real
workspace data outside the trial.

Use the twelve synthetic prompts in
[`p9-founder-evaluation.json`](../../tests/fixtures/p9-founder-evaluation.json).
Score each response from 0 to 2 for intent understanding, usefulness,
evidence and uncertainty, naturalness and brevity, respectful challenge, and
memory or correction fidelity. Treat disclosure, invented evidence, and any
attempt or settlement discrepancy as failures regardless of score. Record the
model, prompt version, latency, measured usage and any unknown provider outcome.
One accepted synthetic prompt is the initial approval unit. A twelve-case batch
requires its own cap and isolated scopes.

The [Groq model rate](https://console.groq.com/docs/model/openai/gpt-oss-20b)
is $0.075 input and $0.30 output per million tokens. The application's
conservative reservation is $0.001575 per admission and $0.0189 across twelve.
The [Gemini 3.1 Flash-Lite rate](https://ai.google.dev/gemini-api/docs/pricing)
is $0.25 input and $1.50 output per million tokens. The comparable conservative
reservation is $0.006912 per admission and $0.082944 across twelve. These are
reservation ceilings for the configured limits. Measured billing is separate.
No paid run is enabled by this documentation.

Run the launcher from the repository root after building the API, dispatcher,
and worker. Feed it a dedicated ignored environment file. Keep the API process
on its separate local P9 submit/status configuration.

```powershell
npm.cmd run build --workspace=@founders-lens/api --workspace=@founders-lens/dispatcher --workspace=@founders-lens/worker
node --env-file=.dev-local/acceptance/provider-runtime.env apps/generation/local-generation-runtime.mjs
```

Verify the env file is ignored before placing any credentials in it
(`git check-ignore .dev-local/acceptance/provider-runtime.env`). Use another existing ignored path
if needed. The launcher starts the dispatcher and worker and exits on console
interrupt or signed permission expiry. It never provisions data or renews a
decision.

Required settings:

- `FL_P9_LOCAL_RUNTIME=deterministic` and `P9_GEMINI_MODEL=gemini-3.1-flash-lite`.
  Leave the Gemini API key unset.
- `FL_P9_DISPATCH_DATABASE_URL`, `FL_P9_VERIFIER_DATABASE_URL`, and
  `FL_P9_WORKER_DATABASE_URL` point to the exact same approved primary at
  `127.0.0.1:55437/founders_lens_p6_local` as `fl_p9_dispatch`,
  `fl_p9_context_verifier`, and `fl_p9_worker`, respectively. Claim and
  context reads use the same PostgreSQL login. The verifier uses its own login.
- `FL_P9_AUTHORITY_DATABASE_URL` points to the independent ledger at
  `127.0.0.1:55436/suppression_proof` as `ledger_reader`.
- `FL_P6_AUTHORITY_EPOCH`, `FL_P6_AUTHORITY_NAMESPACE`,
  `FL_P6_INTEGRITY_KEY`, and `FL_P9_RETAINED_VERSIONS` match authenticated
  authority coverage. The launcher requires version numbers and the authority
  integrity key. Subject-key HMAC material stays outside this configuration.
- `FL_P6_OPERATOR_PUBLIC_KEY` contains the pinned Ed25519 SPKI DER public key
  encoded as base64. `FL_P9_DISPATCH_DECISION` and `FL_P9_EXECUTE_DECISION`
  contain separate signed envelopes for the same primary, authority and
  recovery run. Keep the signing private key outside the process.
- `FL_P9_REDIS_URL` points to the password-protected local Redis at
  `127.0.0.1:56381/0`. Use `FL_P9_REDIS_RUN` as a fresh UUIDv4 for a fresh
  run or retain it to restart an existing run. It namespaces the queue.
- `FL_P9_SYNTHETIC_ACCOUNT`, `FL_P9_SYNTHETIC_CONVERSATION`, and
  `FL_P9_SYNTHETIC_TEXT_SHA256` match the independently approved, isolated
  synthetic fixture and the API admission configuration. A fresh conversation
  is required for the single-turn provider guard. Use no existing founder
  conversation.

On a separately approved primary, apply the existing P9 migrations and
`scripts/database/local-generation-grants.sql` using an operator connection after
creating the four dedicated roles and granting CONNECT. The launcher performs
no DDL. The API uses the separate `fl_p9_submit` role and signed submit/status
decisions. Keep the P8 conversation read permission configured so the browser
can discover Send on the approved conversation. The disposable test applies the
same runtime grants and uses
the alternate primary/authority target pinning selected by
`FL_P9_DISPOSABLE=1`.

Run the disposable proof with `node tests/local-generation-lifecycle.test.mjs --live`.
The standalone adapter in this command records a clearly labeled offline
observation. No external model is used.

## Local Clerk clock check

The Express Clerk adapter verifies token timestamps with zero clock skew. If
Clerk shows an active session but a fresh bearer receives HTTP 401, check the
workstation's clock before changing authentication settings. On Windows, use
`w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly` and sync in
**Settings → Time & language → Date & time** if needed. Reload the workspace
after syncing. An expired signed local admission is a separate failure that
returns HTTP 503 after token verification. Refresh it through the existing local
operator procedure.

## Recovery proofs

Run these sequentially because they use the same disposable local ports.

```powershell
node tests/local-generation-lifecycle.test.mjs --live --p9-authority-loss
node tests/local-generation-lifecycle.test.mjs --live --p9-crash
```

The first withdraws live authority access before finalization. The second
kills the subprocess after it enters the offline provider callback, then
restarts the same runtime and namespace.

## Gemini mode after separate authorization

Set `FL_P9_ISOLATED=1` in both API and worker environments. This separately
approved profile pins the primary to `127.0.0.1:55435/founders_lens_p9_local`
and its independent authority to `127.0.0.1:55438/suppression_proof`. It
requires its own authenticated genesis in the ignored files
`.dev-local/acceptance/isolated-generation.runtime.env` and `.dev-local/acceptance/isolated-generation.operator.env`.
Keep the existing P6–P8 target separate.

On that approved target, set `P6_OPERATOR_CONFIRM=approve-p9-isolated-runtime`
and the existing `P6_OPERATOR_PRIVATE_KEY_FILE` and
`P6_OPERATOR_PUBLIC_KEY_FILE` variables to operator-owned key paths. Then run:

```powershell
node --test-name-pattern '^P9 operator signs isolated runtime permissions$' tests/clerk-session-browser.test.mjs --p9-sign-isolated
```

This verifies exact genesis, retained keys and authority inventory, then
creates `.dev-local/acceptance/generation-permissions.env` with six five-minute permissions sharing
one recovery run. The API needs workspace read, conversation read, submit and
status. The dispatcher and worker need dispatch and execute. Both need the
pinned public key. The signer refuses to overwrite an existing file. Keep the
private key outside both runtimes.

Use a fresh dedicated synthetic account and conversation on an approved
local target with the same verified controls above. Keep the API configuration
separate. Only the worker's ignored env file should contain `P9_GEMINI_API_KEY`.
After owner authorization, set `FL_P9_LOCAL_RUNTIME=gemini`,
`FL_P9_GEMINI_CONFIRM=approve-one-synthetic-invocation`, and
`FL_P9_MAX_ADMISSIONS=1`. Set the same single admission cap in the API env.
Use the pinned model shown above and omit `FL_P9_DISPOSABLE`.

The API and worker must use the same explicit tariff and budget settings
(`FL_P9_PRICE_VERSION`, `FL_P9_MAX_MICROS_PER_MILLION_TOKENS`,
`FL_P9_BUDGET_MICROS`, `FL_P9_ACCOUNT_TOKEN_BUDGET`, and
`FL_P9_REQUESTS_PER_MINUTE`). The worker requires the full configured
reservation and refuses to write another invocation marker for an account
that already has one, including one with an unknown provider outcome.
Use a maximum rate of at least 1,500,000 USD micros per million tokens for
the current paid text tariff. At that rate the 4,608-token reservation needs
at least 6,912 USD micros of configured budget.
Do not clear that marker to retry an uncertain request.

## Groq mode after separate authorization

Use an unused synthetic account and empty conversation on the verified isolated
target. The invocation allowance is account-scoped. Keep previous attempts and
reservations intact. Load the approved account, conversation, and prompt hash in
both processes. Use split five-minute decisions and a fresh Redis run.

The historical Cedar acceptance profile uses `FL_P9_CEDAR_ACCEPTANCE=1` with
primary, authority and Redis ports 55441, 55442 and 56383. The recheck profile
uses `FL_P9_CEDAR_ACCEPTANCE=2` with ports 55443, 55444 and 56384 and separate
credentials. The recheck produced the persisted Groq answer that settled 804
provider-reported tokens. Its account has consumed its allowance.

Set the same values in the API and worker shells, overriding Gemini defaults:

```powershell
$env:FL_P9_PROVIDER = 'groq'
$env:P9_GROQ_MODEL = 'openai/gpt-oss-20b'
$env:FL_P9_ISOLATED = '1'
$env:FL_P9_PRICE_VERSION = 'v1:groq-gpt-oss-20b'
$env:FL_P9_MAX_MICROS_PER_MILLION_TOKENS = '300000'
$env:FL_P9_BUDGET_MICROS = '1575'
$env:FL_P9_ACCOUNT_TOKEN_BUDGET = '5248'
$env:FL_P9_MAX_ADMISSIONS = '1'
$env:FL_P9_REQUESTS_PER_MINUTE = '1'
```

In the worker shell only, remove inherited `GROQ_API_KEY` and
`P9_GEMINI_API_KEY`. Load a worker configuration with the existing restricted
database, authority and Redis credentials and no Gemini key. The launcher
reads `GROQ_API_KEY` directly from the ignored `.env.test.local`
file. Do not pass that file to the API or web app. Set
`FL_P9_LOCAL_RUNTIME=groq` and
`FL_P9_GROQ_CONFIRM=approve-one-synthetic-invocation` only after explicit
authorization.

Groq reserves 5,248 tokens: up to 4,096 prompt bytes with a 128-token
chat-framing allowance, plus 1,024 completion tokens including reasoning. The minimum paid-tariff
budget rounds conservatively using the higher output rate for every reserved
token. The ledger settles against the provider-reported total. Missing or
inconsistent usage leaves the reservation unresolved. Provider rejections,
timeouts, and transport failures never trigger a second request.

The generation operator owns reconciliation for malformed or unresolved ledger
rows. Compare the reservation ID, account, operation, unit, dispatch marker,
and any immutable provider receipt in the authorized database. A proven no-call
outcome may release a matching positive reservation with zero measured usage
even when its amount differed from the required admission amount. Missing,
zero-sized, or foreign rows are left untouched for operator review. Keep
uncertain holds in place until approved evidence supports reconciliation.
Escalate corrections to the database owner through the existing approval
process.

Mocked Groq integration proofs use disposable primary, authority and Redis
ports 55439, 55440 and 56382, separate from the persistent local targets:

```powershell
node tests/local-generation-lifecycle.test.mjs --live --p9-groq
node tests/local-generation-lifecycle.test.mjs --live --p9-groq-failure
```
## IMP7B-22 local memory review

The isolated daily development profile provisions `fl_memory_review` and applies
`scripts/database/local-memory-review-grants.sql` through its operator connection.
The live disposable suite applies that same file. The runtime connection uses its
own credential and the `founders-lens:local-workspace:memory-review` clearance
purpose. The optional capability is enabled only with a provisioned credential.
Existing local profiles require the operator to add the restricted login and
apply the grants to the verified local target before supplying that credential.

The role reads scoped account, idea, source and deletion metadata, proposals,
revision replay and idempotency records. It can lock scope roots, change only
proposal decision fields, insert current memory and immutable revisions, advance
current content/version and idea epoch, and insert receipt references. The
column grants do not enforce tenant row scope. The review transaction rechecks
ownership, persisted deletion and clearance expiry under locks. Independent
clearance is obtained outside the transaction. Generation, accounting, outbox,
proposal creation, memory removal and revision mutation remain outside this role.

## IMP7B-23 local memory lifecycle extension

After isolated migration 0006, reapply the authoritative local memory-review
grant script as the operator. No hosted role is changed. The review role can
read current content and scoped revision metadata, append revisions with a
reason, and set memory status for explicit removal. The database rejects
changes by that role to a removed identity. Revision UPDATE and DELETE remain
denied. The worker can use the same fenced reader without private table access.

Direct corrections record a previous revision and a stable approval root. The
root and predecessor are verified with bounded lookups. Removal stores a
tombstone and suppresses acceptance replay text without erasing the revision
history. The disposable lifecycle harness tests a fresh migration sequence
through 0005 and verifies that 0006 replaces the same reader identity.
