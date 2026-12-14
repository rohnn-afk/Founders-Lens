/** Create one explicitly selected disposable local target. Stop on existing resources or unexpected identity. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { Redis } from 'ioredis';
import { p9AcceptanceTarget, p9RecheckTarget, p9OfflineTarget, devLocalTarget } from '../../tests/fixtures/p9-targets.mjs';
import { createSuppressionLedger } from '../../apps/api/dist/security/suppression-ledger.js';
import { DOCKER_PROJECTS } from '../development/docker-projects.mjs';

import { devConfigFiles } from '../development/local-config.mjs';

const profiles = new Map([
  ['--profile=development', { target: devLocalTarget, project: DOCKER_PROJECTS.daily }],
  ['--profile=offline-generation', { target: p9OfflineTarget, project: 'fl-p9-offline-acceptance' }],
  ['--profile=signed-generation', { target: p9AcceptanceTarget, project: DOCKER_PROJECTS.acceptance }],
  ['--profile=signed-generation-recovery', { target: p9RecheckTarget, project: 'fl-p9-cedar-recheck' }]
]);
const selected = process.argv.slice(2).filter(arg => profiles.has(arg));
const profile = selected[0];
const dev = profile === '--profile=development';
const offline = dev || profile === '--profile=offline-generation';
const recheck = profile === '--profile=signed-generation-recovery';
const resume = offline && process.argv.includes('--resume');
const { target, project } = profiles.get(profile) ?? {};
const root = '.dev-local/acceptance/' + profile?.slice('--profile='.length);
const files = dev ? Object.values(devConfigFiles)
  : (offline ? ['operator', 'runtime', 'worker'] : ['operator', 'runtime', 'api', 'worker'])
    .map(role => root + '.' + role + '.env');
const roles = {
  fl_p6_workspace: 'FL_P6_WORKSPACE_PASSWORD', fl_p6_provision: 'FL_P6_PROVISION_PASSWORD',
  fl_p8_conversations: 'FL_P8_CONVERSATIONS_PASSWORD', fl_p9_submit: 'FL_P9_SUBMIT_PASSWORD',
  fl_p9_dispatch: 'FL_P9_DISPATCH_PASSWORD', fl_p9_context_verifier: 'FL_P9_VERIFIER_PASSWORD',
  fl_p9_worker: 'FL_P9_WORKER_PASSWORD'
};
if (offline) Object.assign(roles, { fl_p7_idea_create: 'FL_P7_IDEA_CREATE_PASSWORD', fl_idea_edit: 'FL_IDEA_EDIT_PASSWORD' });
if (dev) Object.assign(roles, { fl_memory_review: 'FL_MEMORY_REVIEW_PASSWORD', fl_validation: 'FL_VALIDATION_PASSWORD',
  fl_research_admission: 'FL_RESEARCH_ADMISSION_PASSWORD', fl_research_worker: 'FL_RESEARCH_WORKER_PASSWORD',
  fl_research_dispatch: 'FL_RESEARCH_DISPATCH_PASSWORD' });
const fresh = () => randomBytes(32).toString('hex');
const docker = (args, env = process.env, input) => {
  const command = spawnSync('docker', ['--context', 'desktop-linux', ...args], { env, input, encoding: 'utf8', timeout: 90_000 });
  assert.ok(command.status === 0, 'Fixture Docker command failed');
  return command.stdout.trim();
};
const save = (path, values) => writeFile(path, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n',
  { flag: 'wx', mode: 0o600 });

async function verifyPort(port) {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen({ host: '127.0.0.1', port, exclusive: true }, resolve));
  await new Promise(resolve => socket.close(resolve));
}

async function storeIdentity(pool) {
  const { rows } = await pool.query(`SELECT system_identifier::text AS cluster, oid::text AS oid
    FROM pg_catalog.pg_control_system(), pg_catalog.pg_database WHERE datname=current_database()`);
  return rows[0];
}

async function waitForStore(pool) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const id = await storeIdentity(pool).catch(() => undefined);
    if (id) return id;
    await sleep(1000);
  }
  throw new Error('Fixture database did not become ready');
}

const pools = [];
let redis;
let phase = 'authorization';
const step = value => { phase = value; };
try {
  assert.ok(selected.length === 1 && process.argv.slice(2).every(arg => profiles.has(arg) || arg === '--resume') &&
    (!process.argv.includes('--resume') || offline), 'Select one local fixture profile');
  assert.ok(process.env.NODE_ENV !== 'production' && process.env.FL_DEPLOYMENT === undefined &&
    (!dev || process.env.FL_DEV_LOCAL_BOOTSTRAP === '1') &&
    process.env.FL_P9_CEDAR_ACCEPTANCE === undefined &&
    (offline || process.env.FL_ACCEPTANCE_BOOTSTRAP_CONFIRM === 'create-isolated-generation-fixture'),
    'Local bootstrap authorization required');
  step('ignored local manifest audit');
  await mkdir(dev ? '.dev-local/config' : '.dev-local/acceptance', { recursive: true, mode: 0o700 });
  for (const [index, file] of files.entries()) {
    assert.ok(existsSync(file) === (resume && index === 0) && spawnSync('git', ['check-ignore', '-q', '--', file]).status === 0,
      'Cedar local configuration already exists or is not ignored');
  }
  step('Docker engine verification');
  assert.equal(docker(['info', '--format', '{{.OSType}}']), 'linux');
  const existingProjectResources = Boolean(docker(['ps', '-a', '--filter', 'name=' + project, '--format', '{{.ID}}']) ||
    docker(['volume', 'ls', '--filter', 'name=' + project, '-q']));
  if (!resume) {
    step('disposable resource and port audit');
    assert.ok(!existingProjectResources, 'Local Docker resources already exist');
    await Promise.all([target.primaryPort, target.authorityPort, target.redisPort].map(verifyPort));
  }
  step('historical cluster identity audit');
  const historicalFiles = dev ? ['.dev-local/acceptance/workspace.runtime.env', '.dev-local/acceptance/offline-generation.runtime.env'] : offline ? ['.dev-local/acceptance/workspace.runtime.env'] :
    ['.dev-local/acceptance/isolated-generation.runtime.env', ...(recheck ? ['.dev-local/acceptance/signed-generation.runtime.env'] : [])];
  const historicalClusters = new Set();
  for (const file of historicalFiles.filter(existsSync)) {
    const priorEnv = parseEnv(await readFile(file, 'utf8'));
    const prior = JSON.parse(Buffer.from(priorEnv.FL_P6_GENESIS, 'base64url').toString('utf8')).record;
    historicalClusters.add(prior.primary.cluster);
    historicalClusters.add(prior.authority.cluster);
  }
  step('local credential preparation');
  const names = [...Object.values(roles), 'FL_P6_PRIMARY_ADMIN_PASSWORD', 'FL_SUPPRESSION_ADMIN_PASSWORD',
    'FL_SUPPRESSION_READER_PASSWORD', 'FL_SUPPRESSION_WRITER_PASSWORD', 'FL_P6_INTEGRITY_KEY', 'FL_P6_CHALLENGE_KEY',
    'FL_P6_SUBJECT_KEY_V1', 'FL_P6_GENESIS_KEY', 'FL_P9_REDIS_PASSWORD'];
  const env = resume ? parseEnv(await readFile(files[0], 'utf8')) : Object.fromEntries(names.map(name => [name, fresh()]));
  assert.ok(Object.keys(env).length === names.length && names.every(name => /^[a-f0-9]{64}$/.test(env[name] ?? '')),
    'Invalid local bootstrap credentials');
  if (!resume) await save(files[0], env);
  step('Compose startup');
  const compose = (await readFile('tests/fixtures/p9-cedar-acceptance.compose.yaml', 'utf8'))
    .replaceAll('fl-p9-cedar-acceptance', project).replaceAll(p9AcceptanceTarget.database, target.database)
    .replaceAll(String(p9AcceptanceTarget.primaryPort), String(target.primaryPort))
    .replaceAll(String(p9AcceptanceTarget.authorityPort), String(target.authorityPort))
    .replaceAll(String(p9AcceptanceTarget.redisPort), String(target.redisPort));
  if (resume || !existingProjectResources) docker(['compose', '--project-directory', 'tests/fixtures', '-f', '-', 'up', '-d', '--pull', 'never'],
    { ...process.env, ...env }, compose);
  step('Compose resource identity audit');
  for (const [service, port, internal, path] of [
    ['primary', target.primaryPort, '5432/tcp', '/var/lib/postgresql/data'],
    ['authority', target.authorityPort, '5432/tcp', '/var/lib/postgresql/data'],
    ['redis', target.redisPort, '6379/tcp', '/data']
  ]) {
    const [resource] = JSON.parse(docker(['inspect', `${project}-${service}-1`]));
    const binding = resource.HostConfig.PortBindings[internal];
    assert.ok(resource.Config.Labels['com.docker.compose.project'] === project && binding?.length === 1 &&
      binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === String(port) &&
      resource.Mounts.some(mount => mount.Name === `${project}_${service}-data` && mount.Destination === path),
    'Cedar Docker isolation could not be verified');
  }
  step('database readiness');
  const pool = (port, database, user, password) => {
    const client = new pg.Pool({ host: '127.0.0.1', port, database, user, password, connectionTimeoutMillis: 1000 });
    pools.push(client);
    return client;
  };
  const primary = pool(target.primaryPort, target.database, 'postgres', env.FL_P6_PRIMARY_ADMIN_PASSWORD);
  const authority = pool(target.authorityPort, 'suppression_proof', 'postgres', env.FL_SUPPRESSION_ADMIN_PASSWORD);
  const [primaryId, authorityId] = await Promise.all([waitForStore(primary), waitForStore(authority)]);
  assert.ok(primaryId.cluster !== authorityId.cluster && !historicalClusters.has(primaryId.cluster) && !historicalClusters.has(authorityId.cluster),
    'Cedar target does not have independent cluster identities');
  if (resume) {
    const [{ rows: [app] }, { rows: [ledgerState] }] = await Promise.all([
      primary.query('SELECT count(*)::int AS accounts FROM public."UserAccount"'),
      authority.query(`SELECT (SELECT count(*) FROM authority.coverage) +
        (SELECT count(*) FROM authority.intent) + (SELECT count(*) FROM authority.recovery_progress) AS occupied`)
    ]);
    assert.ok(app.accounts === 0 && Number(ledgerState.occupied) === 0, 'Local genesis is no longer fresh');
  }
  step('non-destructive migration');
  const pgUrl = (port, database, user, password) => `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`;
  const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma.config.mjs'],
    { env: { ...process.env, SHADOW_DATABASE_URL: '', MIGRATION_DATABASE_URL: pgUrl(target.primaryPort, target.database, 'postgres',
      env.FL_P6_PRIMARY_ADMIN_PASSWORD) }, stdio: 'ignore', timeout: 60_000 });
  assert.ok(migration.status === 0, 'Fixture migrations did not apply');
  step('restricted role and grant setup');
  for (const [role, name] of Object.entries(roles)) {
    if (resume && (await primary.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) continue;
    await primary.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${env[name]}'`);
  }
  const localGrants = offline ? ['tests/fixtures/p7-idea-create-grants.sql', 'tests/fixtures/idea-edit-grants.sql'] : [];
  for (const grants of ['tests/fixtures/p6-primary-grants.sql', 'tests/fixtures/p8-conversation-grants.sql', ...localGrants]) {
    await primary.query((await readFile(grants, 'utf8')).replaceAll('founders_lens_p6_local', target.database));
  }
  await primary.query(`GRANT CONNECT ON DATABASE ${target.database} TO fl_p9_submit, fl_p9_dispatch, fl_p9_worker, fl_p9_context_verifier`);
  await primary.query(await readFile('scripts/database/local-generation-grants.sql', 'utf8'));
  if (dev) {
    await primary.query(`GRANT CONNECT ON DATABASE ${target.database} TO fl_validation`);
    await primary.query(await readFile('scripts/database/local-validation-grants.sql', 'utf8'));
    await primary.query(await readFile('scripts/database/local-memory-review-grants.sql', 'utf8'));
    await primary.query(await readFile('scripts/database/local-research-consent-grants.sql', 'utf8'));
    await primary.query(`GRANT CONNECT ON DATABASE ${target.database} TO fl_research_admission,fl_research_worker,fl_research_dispatch`);
    for (const name of ['admission', 'invocation', 'dispatch']) {
      await primary.query(await readFile('scripts/database/local-research-' + name + '-grants.sql', 'utf8'));
    }
  }
  await primary.query('ALTER ROLE fl_p6_provision NOLOGIN PASSWORD NULL');
  await authority.query(`REVOKE CONNECT, TEMPORARY ON DATABASE postgres,template1 FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ledger_reader`);
  step('authority coverage setup');
  const mac = (key, data) => createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(data)).digest('hex');
  const epoch = randomUUID(), subjectVersions = [1];
  const namespace = 'hmac-sha256-v1:' + mac(env.FL_P6_CHALLENGE_KEY, ['deletion-challenge-namespace-v1']);
  await authority.query('INSERT INTO authority.coverage(singleton,epoch,integrity,subject_versions,challenge_namespace) VALUES(true,$1,$2,$3,$4)',
    [epoch, mac(env.FL_P6_INTEGRITY_KEY, ['suppression-coverage-v2', epoch, subjectVersions, namespace]), subjectVersions, namespace]);
  const reader = pool(target.authorityPort, 'suppression_proof', 'ledger_reader', env.FL_SUPPRESSION_READER_PASSWORD);
  const ledger = createSuppressionLedger(reader, { epoch, challengeNamespace: namespace, subjectVersions,
    integrityKey: Buffer.from(env.FL_P6_INTEGRITY_KEY, 'hex') });
  const snapshot = await ledger.runtimeSnapshot();
  assert.deepEqual(await ledger.inventory(), []);
  step('Redis readiness');
  const redisUrl = `redis://:${env.FL_P9_REDIS_PASSWORD}@127.0.0.1:${target.redisPort}/0`;
  redis = new Redis(redisUrl, { lazyConnect: true, connectTimeout: 1000, retryStrategy: () => null, maxRetriesPerRequest: 0 });
  redis.on('error', () => {});
  assert.equal(await redis.ping(), 'PONG');
  const record = { version: 1, primary: primaryId, authority: authorityId, epoch, namespace, subjectVersions,
    inventoryDigest: snapshot.inventoryDigest };
  const shared = Object.fromEntries(['FL_P6_AUTHORITY_EPOCH', 'FL_P6_AUTHORITY_NAMESPACE', 'FL_P6_INTEGRITY_KEY']
    .map(name => [name, name === 'FL_P6_AUTHORITY_EPOCH' ? epoch : name === 'FL_P6_AUTHORITY_NAMESPACE' ? namespace : env[name]]));
  const api = { ...shared, FL_LOCAL_PRIMARY_PORT: String(target.primaryPort), FL_LOCAL_AUTHORITY_PORT: String(target.authorityPort),
    FL_LOCAL_PRIMARY_DATABASE: target.database, FL_P6_WORKSPACE_PASSWORD: env.FL_P6_WORKSPACE_PASSWORD, FL_P6_SUBJECT_KEY_V1: env.FL_P6_SUBJECT_KEY_V1,
    FL_SUPPRESSION_READER_PASSWORD: env.FL_SUPPRESSION_READER_PASSWORD, FL_P8_CONVERSATIONS_PASSWORD: env.FL_P8_CONVERSATIONS_PASSWORD,
    FL_P9_SUBMIT_PASSWORD: env.FL_P9_SUBMIT_PASSWORD,
    ...(dev && { FL_MEMORY_REVIEW_PASSWORD: env.FL_MEMORY_REVIEW_PASSWORD, FL_RESEARCH_ADMISSION_PASSWORD: env.FL_RESEARCH_ADMISSION_PASSWORD,
      FL_VALIDATION_PASSWORD: env.FL_VALIDATION_PASSWORD }),
    ...(offline && { FL_P7_IDEA_CREATE_PASSWORD: env.FL_P7_IDEA_CREATE_PASSWORD, FL_IDEA_EDIT_PASSWORD: env.FL_IDEA_EDIT_PASSWORD }) };
  await save(files[1], { ...api, FL_P6_GENESIS: Buffer.from(JSON.stringify({ record,
    integrity: mac(env.FL_P6_GENESIS_KEY, ['p6-fresh-genesis-v1', record]) })).toString('base64url') });
  if (!offline) await save(files[2], api);
  await save(files[offline ? 2 : 3], { ...shared, FL_P9_RETAINED_VERSIONS: '1', FL_P9_REDIS_URL: redisUrl,
    FL_P9_AUTHORITY_DATABASE_URL: pgUrl(target.authorityPort, 'suppression_proof', 'ledger_reader', env.FL_SUPPRESSION_READER_PASSWORD),
    FL_P9_DISPATCH_DATABASE_URL: pgUrl(target.primaryPort, target.database, 'fl_p9_dispatch', env.FL_P9_DISPATCH_PASSWORD),
    FL_P9_VERIFIER_DATABASE_URL: pgUrl(target.primaryPort, target.database, 'fl_p9_context_verifier', env.FL_P9_VERIFIER_PASSWORD),
    FL_P9_WORKER_DATABASE_URL: pgUrl(target.primaryPort, target.database, 'fl_p9_worker', env.FL_P9_WORKER_PASSWORD),
    ...(dev && { FL_RESEARCH_WORKER_PASSWORD: env.FL_RESEARCH_WORKER_PASSWORD, FL_RESEARCH_DISPATCH_PASSWORD: env.FL_RESEARCH_DISPATCH_PASSWORD }) });
  console.log(JSON.stringify({ primary: primaryId, authority: authorityId, redis: 'READY' }));
} catch (error) {
  const detail = error?.code === 'ERR_ASSERTION' && typeof error.message === 'string' ? `: ${error.message}` :
    /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? ` (SQLSTATE ${error.code})` : '';
  console.error(`Local bootstrap stopped during ${phase}${detail}. Inspect only the selected project before attempting recovery.`);
  process.exitCode = 1;
} finally {
  redis?.disconnect();
  await Promise.all(pools.map(pool => pool.end()));
}
