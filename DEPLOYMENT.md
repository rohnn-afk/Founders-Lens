# Founder's Lens staging deployment

## Services and ownership

The authenticated web service `founders-lens-workspace-staging` (`srv-dc2r43gm7kps73en5b80`) serves Next.js and Clerk's browser session. The API `founders-lens-staging-api` (`srv-dc2md66k1f9s738eug10`) verifies Clerk, ownership and live suppression clearance for five read operations. Both Render services are image-backed, have Auto-Deploy Off, use their default image commands and monitor `/health/live`. Staging uses synthetic data and approved test identities. Hosted writes, generation and research require separate approval. The public demo is a separate build mode and is outside this release pair.

Both Linux amd64 images use pinned official Node 24 Bookworm Slim bases and run as non-root. The web image uses Next.js standalone output. The API image includes the generated Prisma client and uses restricted Neon connections. The separate Neon privacy authority provides live, fail-closed clearance. Render Free services can sleep after idle and share a monthly compute allowance. Allow for cold startup during verification. See [Render free limits](https://render.com/docs/free).

| Owner | Configuration |
|---|---|
| GitHub repository variables | `FL_STAGING_CLERK_PUBLISHABLE_KEY` for the development Clerk instance, `FL_STAGING_SYNTHETIC_DATA_VERIFIED` for approved synthetic data and test identities, and the two release switches below. |
| Protected GitHub `staging` environment | `RENDER_API_KEY` secret and `RENDER_STAGING_API_SERVICE_ID` / `RENDER_STAGING_WEB_SERVICE_ID` variables. Restrict environment access to the staging branch. Actions publishes to GHCR and Render uses pull-only access. |
| Render web | Runtime `CLERK_SECRET_KEY` and `CLERK_AUTHORIZED_PARTIES` for the exact web origin. The approved public key and API/web origins are set at build time. |
| Render API | `NODE_ENV=production`, `FL_DEPLOYMENT=staging`, `FL_STAGING_ADMISSION=standing-read-only`, `FL_STAGING_PRIMARY_PROVIDER=neon`, and `FL_STAGING_ALLOWED_ACCOUNTS` as the private JSON array of approved internal UUIDs. Preserve the exact Clerk issuer, audience and authorized-party array, the subject and cursor keys, and the authority epoch, namespace and integrity key. |
| Database operator | `MIGRATION_DATABASE_URL` is temporary and administrative. Render gets only `FL_WORKSPACE_DATABASE_URL`, `FL_CONVERSATIONS_DATABASE_URL` and `FL_AUTHORITY_DATABASE_URL` with direct hostname-verified TLS. Keep the primary and authority on separate approved Neon targets. |

The API rejects legacy decision variables and local admission flags even when their values are empty. Keep live service settings in Render and private recovery references in the approved operator store.

## CI and release

Pull requests and pushes run automatic validation, integration and browser tests, image builds, offline smoke tests and security scans. Require **Build and test**, **Secret and dependency checks**, and **Build, smoke-test and scan API and web images**. Push checks use a synthetic Clerk public key and do not upload release images, publish or deploy.

Run **CI → Run workflow** on `staging` and select a mode.

1. **Preflight** inspects both services with GET requests. The protected job reports configuration checks and both live image digests.
2. **Publish** runs the application, security and image checks, then publishes the tested Linux amd64 pair to GHCR. It requires `FL_STAGING_RELEASE_ENABLED=true` and `FL_STAGING_SYNTHETIC_DATA_VERIFIED=true`. Keep `FL_STAGING_PAIRED_RELEASE_READY=false` during publication and review. Record the successful run ID and the numeric artifact ID from the `staging-workspace-release` upload step.
3. **Deploy** takes those two IDs. After activation approval, enable `FL_STAGING_PAIRED_RELEASE_READY` and run this mode with the other two switches still enabled. It verifies the successful publication, artifact checksum and current staging tip, then pulls and scans both published images by digest. The protected deployment job has read-only registry access and performs no build. It deploys the API first and checks identity, readiness and anonymous denial before deploying and checking the frontend. Hosted Swagger and OpenAPI checks follow.
4. Verify the designated account can sign in, read its workspace, refresh and sign out. Confirm denial for anonymous and out-of-scope access.

If staging advances, publish the new tip before deploying. A successful manifest from an older commit, including a commit before this workflow change, cannot activate the new tip. Reuse the original successful publication for deploy retries. A fresh build for a commit that already has GHCR tags can produce different image configurations and will fail the immutable tag check.

The image job records the SHA-256 of each entire tested Docker archive. Publication checks those bytes before loading the archive, then checks that the re-exported Linux amd64 image has the same configuration hash as the tested archive. The release manifest records the registry index, Linux amd64 manifest and configuration digests separately. Deploy verifies the registry chain, pulls the platform manifest by digest and checks the re-exported scan archive's configuration hash. Docker's local image ID is store-dependent and is not used as a configuration digest.

Run `bash tests/staging-image-lifecycle.sh` on a Linux Docker host to exercise the publication and deploy verification functions with a disposable loopback registry. The test needs Docker Buildx, `jq`, `curl` and a Linux daemon that can reach its published loopback ports.

Synthetic staging reports HIGH findings and blocks applicable CRITICAL findings, known exploited vulnerabilities, secret matches and failed or incomplete scans. Other contexts also block HIGH findings. Sanitized reports retain package inventory, applicability and artifact identities. Raw reports stay on the runner and are cleaned up. Preserve release manifests and reviewed evidence in the approved archive. The tested-image upload is a temporary CI handoff.

## Hosted idea write readiness

The accepted staging release uses `standing-read-only`. The hosted product-readiness candidate adds `standing-founder-write` for the approved synthetic account cohort. This profile admits idea creation, versioned detail edits, conversation creation and save-only messages. It uses the existing standing verifier on every request and the existing operation services. The candidate requires separate owner approval and hosted acceptance before the writable profile is used.

Startup verifies both primary reader roles, all configured writers and the independent authority before accepting traffic. After startup, standard readiness and reads require both primary reader roles and live authority. Each write additionally checks the physical target of its own writer pool before execution and before acknowledging success. A degraded writer therefore fails its own operations closed while authorized reads remain available. Capabilities describe mounted operations. A temporarily unavailable operation can still return HTTP 503.

Each API instance can hold up to 20 direct primary connections across five pools and four independent authority connections. For a single-instance deploy with old and new writable instances overlapping, reserve up to 40 primary and eight authority connections plus other clients and operational headroom. Confirm both actual endpoints' connection limits and peak use before activation. Pools connect on demand, default to four seconds for acquisition, and are drained on startup error or process shutdown. The application sets a four-second server statement limit and a 4.5-second driver query limit, with a shorter target identity query limit.

1. Record the live API and web image references and a compatible confidential configuration backup. Verify the pinned primary and independent authority identities, migration records and checksums, TLS, ledger coverage, and the exact Clerk issuer, audience and approved account list.
2. Provision three fresh restricted runtime logins with `LOGIN NOINHERIT` and no role memberships or inherited application grants. From the repository root, open a direct `psql` session as the operator using the connection procedure below and run `\i scripts/database/staging-founder-write-grants.sql`. Keep the script and its relative include in the same checkout. It checks the primary identity and authority separation in the grant transaction before issuing any `GRANT`. Stop on any failure. Verify the allowed column operations and denial of DDL, deletion, generation, authority internals, and migration metadata as the restricted logins.
3. Publish the reviewed staging tip with the deployment gate closed. Set the protected environment's `FL_STAGING_EXPECTED_ADMISSION` to `standing-founder-write` and prepare matching Render API configuration using `FL_STAGING_ADMISSION` and the three runtime-only URLs `FL_STAGING_IDEA_CREATE_DATABASE_URL`, `FL_STAGING_IDEA_EDIT_DATABASE_URL`, and `FL_STAGING_CONVERSATION_WRITE_DATABASE_URL`. Use the same pinned direct Neon primary and `sslmode=verify-full` for all writer URLs. Coordinate staged configuration and image activation through the operator so the current live pair remains available until the candidate is ready.
4. Run protected preflight and deploy the exact published pair after approval. Verify anonymous and foreign-account denial, capability headers, stale edit rejection, idempotent replay, conversation creation, save-only message persistence and readback after reload. Close the deployment gate after acceptance.
5. If the cutover fails, withdraw write admission, restore the compatible read-only configuration without writer URLs, restore the previous accepted image pair using the recovery procedure below, and recheck readiness and denied write routes. Preserve committed data and receipts for reconciliation. Return `FL_STAGING_EXPECTED_ADMISSION` to `standing-read-only`.

## Database changes

Connect to the direct Neon primary by hostname using `psql -X` with `sslmode=verify-full` and a trusted CA store. Supply `expected_identity` and `authority_identity` via `-v` using the independently reviewed [runtime pins](apps/api/src/workspace/staging-targets.ts). For example, use this connection form from the repository root and replace the placeholders with approved values. Supply the password through the operator's approved credential mechanism.

```powershell
psql -X "host=<direct-neon-host> port=5432 dbname=founders_lens_staging user=<login> sslmode=verify-full sslrootcert=system" -v "expected_identity=<reviewed-primary-system:oid>" -v "authority_identity=<reviewed-authority-system:oid>"
```

Run `\conninfo` in that session and confirm the expected direct hostname and an SSL connection before running any script. A successful `verify-full` connection verifies both the hostname and certificate. Neon terminates TLS at its proxy, so server-side `pg_stat_ssl` does not verify client TLS. Run `\i apps/api/scripts/verify-staging-primary.sql` as each restricted reader. Compare recorded migration checksums as the operator. Application readers must be denied access to `_prisma_migrations`. Keep the existing [reader grant contract](scripts/database/staging-read-grants.sql).

### Migration-only operation

Check out the exact reviewed remote `staging` SHA and install the locked dependencies. The CLI checks migration bytes, history and relevant schema markers, the physical primary, the owner login, and hostname-verified TLS. Review the reported pending checksums and consent impact before requesting approval.

Supply the existing direct `neondb_owner` URL with only `?sslmode=verify-full` in a temporary operator shell. Use a secure prompt or the approved operator secret store. This avoids adding a persistent administrative credential or another approval workflow to GitHub Actions. The Prisma engine separately requires strict TLS verification.

```powershell
$env:FL_STAGING_OPERATOR_DATABASE_URL = [Net.NetworkCredential]::new('', (Read-Host 'Direct staging operator URL' -AsSecureString)).Password
try {
  npm.cmd run db:staging:plan -- --revision <reviewed-sha>
} finally {
  Remove-Item Env:FL_STAGING_OPERATOR_DATABASE_URL
}
```

After separate owner approval, confirm the staffed window, pinned branch, selectable UTC PITR point, and absence of external writers. Close other operator sessions. Reinject the URL using the same cleanup pattern and run the command below. The recovery point must be within 30 minutes of execution. The confirmation records operator evidence that the CLI cannot independently obtain.

```powershell
npm.cmd run db:staging:migrate -- --revision <reviewed-sha> --approve <plan-approval> --branch <neon-branch> --recovery-point <utc-timestamp> --confirm operator-approved-staffed-pitr-and-quiescence
```

The command rechecks source, target and plan, runs Prisma deploy once, and verifies the resulting ledger and catalog. It labels branch selection, recovery, staffing and external quiescence as operator attestations. Hosted Prisma uses an 8-second connection timeout and PostgreSQL enforces a 5-second lock timeout and 120-second statement timeout. These are per-operation bounds. Keep the operator session open through verification so its advisory lock stays held. Use `npm.cmd run db:staging:verify -- --revision <reviewed-sha>` with the same credential cleanup for an independent read-only check. Verify API readiness and access using the existing smoke procedure.

An `uncertain` outcome requires read-only inspection of the ledger and catalog before any further action. Keep the report and phase. Engine output is suppressed because it can contain connection or SQL details. Retry, SQL repair, history resolution and restore require a separate recovery decision. Reverify the physical target after any restore.

## Diagnosis and recovery

Use the release job and matching Render Events deploy IDs to distinguish publication, submission, startup, readiness and authentication failures. On an ambiguous submission, reconcile Events before retrying. A ready API can be retained during a partial rollout if the previous frontend is compatible. Otherwise restore the previous accepted immutable pair and its compatible standing configuration after approval. Verify both identities, liveness, readiness, anonymous API denial and authenticated access. Never use the expired signed-admission release as a healthy rollback target.

The accepted recovery baseline is `ae78575e5f84869610da23f000136f8bfdcded43`. Use the archived manifest and acceptance record in the private operator store. The [publication manifest](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47118519747/artifacts/15726163834) and [deployment run](https://github.com/rohnn-afk/Founders-Lens/actions/runs/47121026184) record the exact pair. API deployment `dep-dc8nakajnfac73ed066g` and web deployment `dep-dc8naqajnfac73ed0o9g` passed image identity and smoke checks. The owner confirmed sign-in, authenticated ideas reads, refresh, sign-out and signed-out redirect.

Rollback to this pair, a controlled same-image restart and natural idle wake have not been exercised on this revision. The normal Deploy mode requires the manifest's source to equal the current staging tip. Restoring an older release requires separate approval and compatible configuration, followed by the recovery checks above.

### Previous recovery evidence

The following recorded results are from the prior baseline `e9d56c3a22561868b2ce0f5bda4b29251b902838`. Its [publication evidence](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46828610404) remains part of the recovery history.

| Service | Live deploy ID at verification | GHCR digest | Linux amd64 manifest digest |
|---|---|---|---|
| API | `dep-dc7s4buq1p3s73ehc6bg` | `sha256:9488ef2adee130e46d52541a84dd18096a8f3a3eb1ffaaf7e7eb58d4316299c9` | `sha256:b9208b0cd5dc6c0c24ce77024666526286832b352f009f5825887d54f3e44c2a` |
| Web | `dep-dc7s4kl9fdbs73c6fve0` | `sha256:5e295c47ea4d833967ca3d5ab4df216173b87f07f8fb4975444d3808d2b4187e` | `sha256:684a32b030037873352bbec66089bdb091e6501036821452c96bc984cfd25a5d` |

The [protected post-restart preflight](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46833337745) confirmed the exact image pair and standing admission. Both services returned HTTP 200 for liveness and readiness. Anonymous ideas access returned HTTP 401 while the local signer task was idle. The owner confirmed natural idle wake, same-image restart recovery and authenticated workspace access after restart.

After the local signer task was retired, a [second protected preflight](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46834443231) verified the same deploy IDs, digests and standing admission. Both services remained live and ready, and anonymous ideas access remained denied.

The owner deleted the legacy Render resources `founders-lens-staging-web` and `founders-lens-staging-primary` after confirming the image-backed services worked while both resources were suspended. Data retention on the deleted database was unverified at deletion. The owner confirmed there were no remaining Blueprint or deploy-hook consumers before the legacy Blueprint file was removed. The old `staging_release.read_decisions` mailbox, its schema and the `staging_decision_writer` role were retired. The independent Neon authority and `ledger_reader` permissions were preserved. The [post-retirement preflight](https://github.com/rohnn-afk/Founders-Lens/actions/runs/46937518363) verified the then-live pair and standing admission.

Prior PR #15 runtime assessments and risk records describe superseded image builds and release policy. Their original files are preserved in [the reviewed repository history](https://github.com/rohnn-afk/Founders-Lens/tree/b6c533944542f32ce10b3b293661e9b8ea5655c9/Docs/lld/09-implementation-strategy). Use the release evidence above for the accepted pair.
