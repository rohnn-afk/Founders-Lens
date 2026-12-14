import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { Redis } from 'ioredis';

export const DEV_TARGET = Object.freeze({ primaryPort: 55447, authorityPort: 55448, redisPort: 56387,
  primaryDatabase: 'founders_lens_dev_local', authorityDatabase: 'suppression_proof' });
const origin = 'http://127.0.0.1:3000';
export const devConfigFiles = Object.freeze({ operator: '.dev-local/config/operator.env',
  runtime: '.dev-local/config/runtime.env', worker: '.dev-local/config/worker.env' });
const identitySql = `SELECT system_identifier::text AS cluster, d.oid::text AS oid
  FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`;

async function ignoredManifest(path) {
  if (spawnSync('git', ['check-ignore', '-q', '--', path], { stdio: 'ignore' }).status !== 0) {
    throw new Error(`Local manifest is not Git-ignored: ${path}`);
  }
  try {
    return parseEnv(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Missing local configuration file: ${path}`);
    throw new Error(`Unable to read local configuration file: ${path}`);
  }
}

/** Read only development Clerk inputs and derive the loopback configuration. */
export async function loadDevelopmentClerk() {
  const source = await ignoredManifest('.env.local');
  const names = ['CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY', 'CLERK_INSTANCE_ID',
    'CLERK_ISSUER', 'CLERK_AUDIENCE', 'CLERK_TEST_USER_ID'];
  if (!source.CLERK_PUBLISHABLE_KEY?.startsWith('pk_test_') || !source.CLERK_SECRET_KEY?.startsWith('sk_test_') ||
    names.some(name => !source[name]) || !/^user_[A-Za-z0-9]+$/.test(source.CLERK_TEST_USER_ID)) {
    throw new Error('Clerk Development configuration in .env.local is incomplete or invalid');
  }
  const issuer = URL.parse(source.CLERK_ISSUER);
  if (issuer?.protocol !== 'https:' || issuer.origin !== source.CLERK_ISSUER ||
    Buffer.from(source.CLERK_PUBLISHABLE_KEY.slice(8), 'base64').toString('utf8') !== issuer.host + '$' ||
    source.CLERK_AUDIENCE !== JSON.stringify(['founders-lens-staging-api'])) {
    throw new Error('Clerk Development issuer or audience in .env.local is invalid');
  }
  return { ...Object.fromEntries(names.map(name => [name, source[name]])),
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: source.CLERK_PUBLISHABLE_KEY,
    NEXT_PUBLIC_FL_WEB_ORIGIN: origin, NEXT_PUBLIC_FL_API_ORIGIN: 'http://127.0.0.1:3001',
    FL_WEB_ORIGIN: origin, CLERK_AUTHORIZED_PARTIES: JSON.stringify([origin]) };
}

/** Private files own values; ambient staging variables never override local configuration. */
export async function loadDevConfig(environment = process.env) {
  if (environment.NODE_ENV === 'production' || environment.FL_DEPLOYMENT !== undefined ||
    environment.FL_PUBLIC_DEMO === 'true') throw new Error('Daily development requires a local process');
  const [operator, runtime, worker, clerk] = await Promise.all([
    ...Object.values(devConfigFiles).map(ignoredManifest), loadDevelopmentClerk()
  ]);
  const required = (values, name) => {
    const value = values[name];
    if (!value) throw new Error(`Missing local configuration: ${name}`);
    return value;
  };
  const authorityNames = ['FL_P6_AUTHORITY_EPOCH', 'FL_P6_AUTHORITY_NAMESPACE', 'FL_P6_INTEGRITY_KEY'];
  const pick = (values, names) => Object.fromEntries(names.map(name => [name, required(values, name)]));
  const api = pick(runtime, [
    ...authorityNames,
    'FL_LOCAL_PRIMARY_PORT',
    'FL_LOCAL_AUTHORITY_PORT',
    'FL_LOCAL_PRIMARY_DATABASE',
    'FL_P6_WORKSPACE_PASSWORD',
    'FL_P6_SUBJECT_KEY_V1',
    'FL_SUPPRESSION_READER_PASSWORD',
    'FL_P8_CONVERSATIONS_PASSWORD',
    'FL_P9_SUBMIT_PASSWORD',
    'FL_P7_IDEA_CREATE_PASSWORD',
    'FL_IDEA_EDIT_PASSWORD'
  ]);
  if (runtime.FL_MEMORY_REVIEW_PASSWORD !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(runtime.FL_MEMORY_REVIEW_PASSWORD)) throw new Error('Invalid local memory review credential');
    api.FL_MEMORY_REVIEW_PASSWORD = runtime.FL_MEMORY_REVIEW_PASSWORD;
  }
  if (runtime.FL_VALIDATION_PASSWORD !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(runtime.FL_VALIDATION_PASSWORD)) throw new Error('Invalid local validation credential');
    api.FL_VALIDATION_PASSWORD = runtime.FL_VALIDATION_PASSWORD;
  }
  for (const name of ['FL_P6_PRIMARY_ADMIN_PASSWORD', 'FL_SUPPRESSION_ADMIN_PASSWORD',
    'FL_SUPPRESSION_READER_PASSWORD', 'FL_SUPPRESSION_WRITER_PASSWORD', 'FL_P9_REDIS_PASSWORD',
    'FL_P6_GENESIS_KEY']) {
    if (!/^[a-f0-9]{64}$/.test(required(operator, name))) throw new Error(`Invalid local configuration: ${name}`);
  }
  let encoded;
  try { encoded = JSON.parse(Buffer.from(required(runtime, 'FL_P6_GENESIS'), 'base64url').toString('utf8')); }
  catch { throw new Error('Local database genesis envelope is invalid'); }
  if (!encoded?.record) throw new Error('Local database genesis envelope is invalid');
  const expected = createHmac('sha256', Buffer.from(operator.FL_P6_GENESIS_KEY, 'hex'))
    .update(JSON.stringify(['p6-fresh-genesis-v1', encoded.record])).digest('hex');
  if (encoded.integrity !== expected || encoded.record?.version !== 1 ||
    encoded.record?.primary?.cluster === encoded.record?.authority?.cluster ||
    !/^[0-9]+$/.test(encoded.record?.primary?.cluster ?? '') ||
    !/^[0-9]+$/.test(encoded.record?.authority?.cluster ?? '')) {
    throw new Error('Local database genesis differs from the protected manifest');
  }
  for (const [name, value] of Object.entries({ FL_LOCAL_PRIMARY_PORT: String(DEV_TARGET.primaryPort),
    FL_LOCAL_AUTHORITY_PORT: String(DEV_TARGET.authorityPort), FL_LOCAL_PRIMARY_DATABASE: DEV_TARGET.primaryDatabase })) {
    if (api[name] !== value) throw new Error(`Unexpected local target: ${name}`);
  }
  if (worker.FL_P9_RETAINED_VERSIONS !== '1' || authorityNames.some(name => worker[name] !== api[name])) {
    throw new Error('Local authority configuration differs across processes');
  }
  const research = [runtime.FL_RESEARCH_ADMISSION_PASSWORD, worker.FL_RESEARCH_WORKER_PASSWORD,
    worker.FL_RESEARCH_DISPATCH_PASSWORD];
  if (research.some(value => value !== undefined) && !research.every(value => /^[0-9a-f]{64}$/.test(value ?? ''))) {
    throw new Error('Incomplete local research credentials');
  }
  if (runtime.FL_RESEARCH_ADMISSION_PASSWORD) api.FL_RESEARCH_ADMISSION_PASSWORD = runtime.FL_RESEARCH_ADMISSION_PASSWORD;
  return Object.freeze({ operator, api, clerk, genesis: encoded.record,
    worker: { ...pick(worker, [...authorityNames, 'FL_P9_RETAINED_VERSIONS', 'FL_P9_REDIS_URL',
      'FL_P9_AUTHORITY_DATABASE_URL', 'FL_P9_DISPATCH_DATABASE_URL', 'FL_P9_VERIFIER_DATABASE_URL',
      'FL_P9_WORKER_DATABASE_URL']), ...(worker.FL_RESEARCH_WORKER_PASSWORD && {
        FL_RESEARCH_WORKER_PASSWORD: worker.FL_RESEARCH_WORKER_PASSWORD,
        FL_RESEARCH_DISPATCH_PASSWORD: worker.FL_RESEARCH_DISPATCH_PASSWORD }) } });
}

/** Recheck both PostgreSQL control identities and Redis before starting app processes. */
export async function verifyDevInfrastructure(config) {
  const primary = new pg.Client({ host: '127.0.0.1', port: DEV_TARGET.primaryPort,
    database: DEV_TARGET.primaryDatabase, user: 'postgres', password: config.operator.FL_P6_PRIMARY_ADMIN_PASSWORD,
    connectionTimeoutMillis: 3000 });
  const authority = new pg.Client({ host: '127.0.0.1', port: DEV_TARGET.authorityPort,
    database: DEV_TARGET.authorityDatabase, user: 'postgres', password: config.operator.FL_SUPPRESSION_ADMIN_PASSWORD,
    connectionTimeoutMillis: 3000 });
  let redis;
  try {
    await Promise.all([primary.connect(), authority.connect()]);
    const [app, ledger] = await Promise.all([primary.query(identitySql), authority.query(identitySql)]);
    for (const [actual, expected] of [[app.rows[0], config.genesis.primary], [ledger.rows[0], config.genesis.authority]]) {
      if (actual?.cluster !== expected.cluster || actual?.oid !== String(expected.oid)) {
        throw new Error('Local PostgreSQL identity changed');
      }
    }
    redis = new Redis({ host: '127.0.0.1', port: DEV_TARGET.redisPort,
      password: config.operator.FL_P9_REDIS_PASSWORD, lazyConnect: true,
      connectTimeout: 3000, maxRetriesPerRequest: 0, retryStrategy: () => null });
    redis.on('error', () => {});
    if (await redis.ping() !== 'PONG') throw new Error('Local Redis is unavailable');
    return { primary: `${app.rows[0].cluster}:${app.rows[0].oid}`,
      authority: `${ledger.rows[0].cluster}:${ledger.rows[0].oid}`, redis: 'ready' };
  } finally {
    redis?.disconnect();
    await Promise.allSettled([primary.end(), authority.end()]);
  }
}
