import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { authorityIdentity, primaryIdentity } from '../src/workspace/staging-targets.ts';
import { DatabaseCliError, migrationPrefix, prismaDeploy, reviewedMigration, root, sha256 } from './database.mjs';

const database = 'founders_lens_staging';
const operator = 'neondb_owner';
const revisionPattern = /^[a-f0-9]{40}$/;
const tracked = ['apps/api/prisma', 'apps/api/scripts/database.mjs', 'apps/api/scripts/staging-database.mjs',
  'apps/api/src/workspace/staging-targets.ts', 'prisma.config.mjs', 'package.json', 'package-lock.json'];

const reject = message => { throw new DatabaseCliError(message); };
const git = (...args) => execFileSync('git', args, { cwd: root, timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
async function source(revision, steps) {
  if (!revisionPattern.test(revision ?? '')) reject('Supply the exact reviewed staging SHA with --revision.');
  try {
    const upstream = git('ls-remote', 'origin', 'refs/heads/staging').toString().trim().split(/\s+/)[0];
    if (upstream !== revision || git('rev-parse', 'HEAD').toString().trim() !== revision) throw new Error();
    git('diff', '--quiet', '--no-ext-diff', revision, '--', ...tracked);
    const lock = JSON.parse(git('show', revision + ':package-lock.json'));
    const installed = JSON.parse(await readFile(path.join(root, 'node_modules/prisma/package.json'), 'utf8'));
    if (installed.version !== lock.packages['node_modules/prisma'].version) throw new Error();
    const files = git('ls-tree', '-r', '--name-only', revision, '--', 'apps/api/prisma/migrations').toString().trim().split(/\r?\n/);
    const paths = steps.map(step => 'apps/api/prisma/migrations/' + step.name + '/migration.sql');
    if (files.filter(file => file.endsWith('/migration.sql')).join('\n') !== paths.join('\n')) throw new Error();
    for (const [index, file] of paths.entries()) {
      if (sha256(git('show', revision + ':' + file)) !== steps[index].checksum ||
          sha256(await readFile(path.join(root, file))) !== steps[index].checksum) throw new Error();
    }
  } catch { reject('Checkout, migration bytes, installed Prisma or remote staging tip do not match the reviewed revision.'); }
}

export function stagingUrl(value) {
  let url;
  try { url = new URL(value); } catch { reject('Supply FL_STAGING_OPERATOR_DATABASE_URL in the operator process.'); }
  if (url.protocol !== 'postgresql:' || url.username !== operator || !url.password ||
      !/^ep-[a-z0-9-]+(?:\.c-[0-9]+)?\.us-west-2\.aws\.neon\.tech$/.test(url.hostname) ||
      url.hostname.split('.')[0].endsWith('-pooler') || (url.port && url.port !== '5432') ||
      url.pathname !== '/' + database || url.search !== '?sslmode=verify-full' || url.hash) {
    reject('Staging requires the direct Neon primary operator URL with only sslmode=verify-full.');
  }
  return url;
}

export function stagingPrismaUrl(url) {
  const engine = new URL(url.href);
  engine.searchParams.set('sslaccept', 'strict');
  engine.searchParams.set('connect_timeout', '8');
  // Server-side bounds leave PostgreSQL responsible for canceling its own work.
  engine.searchParams.set('options', '-c lock_timeout=5000 -c statement_timeout=120000');
  return engine.href;
}

function connect(url) {
  return new pg.Client({ host: url.hostname, port: Number(url.port || 5432), database, user: operator,
    password: decodeURIComponent(url.password), ssl: { servername: url.hostname, rejectUnauthorized: true },
    options: '-c default_transaction_read_only=on', connectionTimeoutMillis: 8_000,
    statement_timeout: 8_000, query_timeout: 10_000, application_name: 'founders-lens-staging-migration-check' });
}

export function assertStagingTarget(observed, tls) {
  if (!tls || observed?.database !== database || observed.identity !== primaryIdentity ||
      observed.identity === authorityIdentity || observed.role !== operator ||
      !observed.owner || observed.recovery || observed.authority) reject('Staging physical target, TLS or operator verification failed.');
}

export async function observe(client, steps) {
  const { rows: [target] } = await client.query(`SELECT current_database() AS database, current_user AS role,
      current_user = session_user AND pg_get_userbyid(d.datdba) = current_user AS owner,
      c.system_identifier::text || ':' || d.oid::text AS identity, pg_is_in_recovery() AS recovery,
      to_regnamespace('authority') IS NOT NULL AS authority
    FROM pg_catalog.pg_control_system() c, pg_catalog.pg_database d WHERE d.datname=current_database()`);
  assertStagingTarget(target, client.connection.stream.authorized === true);
  const { rows } = await client.query(`SELECT migration_name, checksum, finished_at, rolled_back_at
    FROM public."_prisma_migrations" ORDER BY started_at, migration_name`);
  const applied = migrationPrefix(steps, rows);
  if (applied < 5) reject('Staging history precedes the accepted 0005 baseline.');
  const { rows: [schema] } = await client.query(`SELECT
    ARRAY(SELECT tablename::text FROM pg_catalog.pg_tables WHERE schemaname='public') AS tables,
    EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='p9_context' AND p.proname='approved_revision_lineage') AS lineage,
    EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='p9_context' AND p.proname='guard_review_memory_status') AS memory_guard,
    EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public."ConfirmedMemory"'::regclass AND tgname='memory_review_removed_immutable' AND NOT tgisinternal AND tgenabled='O') AS memory_trigger,
    EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='p9_context'
      AND p.proname='read_with_approved_memory' AND p.prosecdef AND p.prosrc LIKE '%approved_revision_lineage%') AS lineage_reader,
    (SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
      WHERE d.adrelid='public."Conversation"'::regclass AND a.attname='proactiveResearch') AS consent_default,
    EXISTS (SELECT FROM pg_enum WHERE enumtypid='public."EvidenceOrigin"'::regtype AND enumlabel='SYNTHETIC') AS synthetic,
    EXISTS (SELECT FROM pg_attribute WHERE attrelid='public."ResearchJob"'::regclass AND attname='leaseClaimant' AND NOT attisdropped) AS claimant,
    to_regnamespace('m07_research') IS NOT NULL AS research_schema,
    (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='m07_research' AND p.proname IN ('lock_execution','authorize_invocation','observe_usage')) AS research_functions,
    (SELECT count(*)::int FROM pg_constraint WHERE conrelid=to_regclass('public."ResearchProviderInvocation"')
      AND contype IN ('p','f','c') AND convalidated) AS receipt_constraints,
    EXISTS (SELECT FROM pg_roles WHERE rolname IN ('fl_p6_workspace','fl_p8_conversations')
      AND has_any_column_privilege(oid,'public._prisma_migrations','SELECT')) AS reader_metadata_access`);
  const expectedTables = new Set(['_prisma_migrations', ...steps.slice(0, applied).flatMap(step => step.publicTables)]);
  const actualTables = new Set(schema.tables.filter(table => table !== 'playing_with_neon'));
  if (actualTables.size !== expectedTables.size || [...expectedTables].some(table => !actualTables.has(table)) ||
      schema.lineage !== (applied >= 6) || schema.memory_guard !== (applied >= 6) || schema.memory_trigger !== (applied >= 6) ||
      schema.lineage_reader !== (applied >= 6) || schema.reader_metadata_access ||
      schema.consent_default !== (applied >= 7 ? 'false' : 'true') ||
      schema.synthetic !== (applied >= 8) || schema.claimant !== (applied >= 8) || schema.research_schema !== (applied >= 8) ||
      schema.research_functions !== (applied >= 8 ? 3 : 0) ||
      schema.receipt_constraints !== (applied >= 8 ? 4 : 0)) reject('Staging catalog does not match the recorded migration prefix.');
  const { rows: [counts] } = await client.query(`SELECT
    (SELECT count(*)::int FROM public."Conversation" WHERE "proactiveResearch") AS consent_rows,
    (SELECT count(*)::int FROM public."Conversation" WHERE "proactiveResearch" AND "metadataVersion"=2147483647) AS overflow_rows,
    (SELECT count(*)::int FROM public."ResearchJob" WHERE status='RUNNING' OR "leaseUntil">clock_timestamp()) AS running_or_leased,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
      AND backend_type='client backend') AS observed_clients,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
      AND backend_type='client backend' AND (backend_xid IS NOT NULL OR
        (state='active' AND query ~* '^[[:space:]]*(INSERT|UPDATE|DELETE|MERGE|COPY|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)([[:space:]]|$)'))) AS active_writers`);
  return { identity: target.identity, applied, pending: steps.slice(applied),
    schema: { ...schema, tables: [...actualTables].sort() }, checks: counts };
}

export function executionApproval(values, plan, now = Date.now()) {
  const point = Date.parse(values['recovery-point'] ?? '');
  if (values.approve !== plan.approval || !plan.pending.length ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(values.branch ?? '') ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(values['recovery-point'] ?? '') ||
      !Number.isFinite(point) || point > now || now - point > 30 * 60_000 ||
      values.confirm !== 'operator-approved-staffed-pitr-and-quiescence' ||
      plan.checks.overflow_rows || plan.checks.running_or_leased || plan.checks.active_writers) {
    reject('Execution requires the current plan approval, a fresh UTC recovery point, operator confirmation and database quiescence.');
  }
}

export function consumeStagingUrl(environment = process.env) {
  const value = environment.FL_STAGING_OPERATOR_DATABASE_URL;
  delete environment.FL_STAGING_OPERATOR_DATABASE_URL;
  return stagingUrl(value);
}

export function assertStablePlan(state, latest) {
  const pending = value => value.pending.map(step => [step.name, step.checksum]);
  if (state.identity !== latest.identity || state.applied !== latest.applied ||
      JSON.stringify(pending(state)) !== JSON.stringify(pending(latest)) ||
      JSON.stringify(state.schema) !== JSON.stringify(latest.schema) ||
      state.checks.consent_rows !== latest.checks.consent_rows) {
    reject('Staging migration history, target or approval-bound data changed after planning. Run a new plan.');
  }
}

export function assertQuiescent(state) {
  if (state.checks.overflow_rows || state.checks.running_or_leased || state.checks.active_writers) {
    reject('Staging has active writers, research work or metadata overflow risk. No migration was started.');
  }
}

export async function executeStagingMigration({ client, url, revision, steps, state, plan, values,
  observeState = observe, verifySource = source,
  deploy = value => prismaDeploy(value, { hosted: true }), onStarting = () => {}, isConnected = () => true }) {
  executionApproval(values, plan);
  const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(73619420, 1) AS acquired');
  if (!lock.acquired) reject('Another staging migration operator already holds the lock.');
  await verifySource(revision, steps);
  const latest = await observeState(client, steps);
  assertStablePlan(state, latest);
  assertQuiescent(latest);
  executionApproval(values, plan);
  onStarting();
  await deploy(stagingPrismaUrl(url));
  if (!isConnected()) reject('The preflight connection was lost during deployment. Inspect the target without retrying.');
  const final = await observeState(client, steps);
  if (final.pending.length || (state.applied < 7 && final.applied >= 7 && final.checks.consent_rows)) {
    reject('Post-migration checks did not confirm the expected state.');
  }
  return final;
}

export async function stagingCommand(command, args) {
  let phase = 'inputs';
  let client;
  let started = false;
  let disconnected = false;
  const report = result => console.log(JSON.stringify({ command, phase, ...result }));
  try {
    if (!['staging-plan', 'staging-migrate', 'staging-verify'].includes(command)) reject('Unknown staging database operation.');
    const { values } = parseArgs({ args, options: {
      revision: { type: 'string' }, approve: { type: 'string' }, branch: { type: 'string' },
      'recovery-point': { type: 'string' }, confirm: { type: 'string' }
    } });
    const url = consumeStagingUrl();
    phase = 'source';
    const { steps } = await reviewedMigration();
    await source(values.revision, steps);
    phase = 'read-only preflight';
    client = connect(url);
    client.on('error', () => { disconnected = true; });
    await client.connect();
    const state = await observe(client, steps);
    const plan = { revision: values.revision, ...state, approval: sha256(JSON.stringify({
      revision: values.revision, identity: state.identity, applied: state.applied, pending: state.pending,
      schema: state.schema, consentRows: state.checks.consent_rows
    })) };
    if (command === 'staging-plan') { report({ outcome: 'planned', ...plan }); return; }
    if (command === 'staging-verify') {
      if (state.pending.length) reject('Staging verification found pending migrations.');
      report({ outcome: 'verified', ...plan }); return;
    }
    const final = await executeStagingMigration({ client, url, revision: values.revision, steps, state, plan, values,
      onStarting: () => {
        phase = 'deploy';
        report({ outcome: 'starting', ...plan, operatorAttestations: { branchSelection: values.branch,
          recoveryPoint: values['recovery-point'], recoveryAvailability: 'attested',
          staffedWindow: 'attested', externalQuiescence: 'attested' } });
        started = true;
      }, isConnected: () => !disconnected });
    phase = 'post-migration verification';
    report({ outcome: 'verified', revision: values.revision, ...final });
  } catch (error) {
    report({ outcome: started ? 'uncertain' : 'blocked',
      reason: error instanceof DatabaseCliError ? error.message : 'Operation did not complete; inspect the reported phase.' });
    process.exitCode = 1;
  } finally { await client?.end().catch(() => {}); }
}
