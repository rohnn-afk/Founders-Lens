import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { Redis } from 'ioredis';

export const DEV_TARGET = Object.freeze({ primaryPort: 55447, authorityPort: 55448, redisPort: 56387,
  primaryDatabase: 'founders_lens_dev_local', authorityDatabase: 'suppression_proof' });
const origin = 'http://127.0.0.1:3000';
const clerkFile = '.env.dev-local-clerk.local';
const identitySql = `SELECT system_identifier::text AS cluster, d.oid::text AS oid
  FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`;

async function ignoredManifest(path) {
  if (spawnSync('git', ['check-ignore', '-q', '--', path], { stdio: 'ignore' }).status !== 0) {
    throw new Error(`Local manifest is not Git-ignored: ${path}`);
  }
  return parseEnv(await readFile(path, 'utf8'));
}

/** Clone only verified development-instance values; local origins never edit staging credentials. */
export async function ensureDevClerkManifest() {
  if (existsSync(clerkFile)) return;
  const source = await ignoredManifest('.env.clerk-staging.local');
  const names = ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY',
    'CLERK_INSTANCE_ID', 'CLERK_ISSUER', 'CLERK_AUDIENCE', 'CLERK_TEST_USER_ID'];
  if (!source.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith('pk_test_') ||
    !source.CLERK_SECRET_KEY?.startsWith('sk_test_') || names.some(name => !source[name])) {
    throw new Error('Existing Clerk Development credentials are incomplete');
  }
  const values = Object.fromEntries(names.map(name => [name, source[name]]));
  Object.assign(values, { NEXT_PUBLIC_FL_WEB_ORIGIN: origin, NEXT_PUBLIC_FL_API_ORIGIN: 'http://127.0.0.1:3001',
    FL_WEB_ORIGIN: origin, CLERK_AUTHORIZED_PARTIES: JSON.stringify([origin]) });
  await writeFile(clerkFile, Object.entries(values).map(([name, value]) => `${name}=${value}`).join('\n') + '\n',
    { flag: 'wx', mode: 0o600 });
}

/** Private files own values; ambient staging variables never override local configuration. */
export async function loadDevConfig(environment = process.env) {
  if (environment.NODE_ENV === 'production' || environment.FL_DEPLOYMENT !== undefined ||
    environment.FL_PUBLIC_DEMO === 'true') throw new Error('Daily development requires a local process');
  const [operator, runtime, api, worker, clerk, clerkSource] = await Promise.all([
    '.env.dev-local-primary.operator.local', '.env.dev-local-primary.runtime.local',
    '.env.dev-local-api.local', '.env.dev-local-worker.local', clerkFile, '.env.clerk-staging.local'
  ].map(ignoredManifest));
  const required = (values, name) => {
    const value = values[name];
    if (!value) throw new Error(`Missing local configuration: ${name}`);
    return value;
  };
  for (const name of ['FL_P6_PRIMARY_ADMIN_PASSWORD', 'FL_SUPPRESSION_ADMIN_PASSWORD',
    'FL_SUPPRESSION_READER_PASSWORD', 'FL_SUPPRESSION_WRITER_PASSWORD', 'FL_P9_REDIS_PASSWORD',
    'FL_P6_GENESIS_KEY']) {
    if (!/^[a-f0-9]{64}$/.test(required(operator, name))) throw new Error(`Invalid local configuration: ${name}`);
  }
  const encoded = JSON.parse(Buffer.from(required(runtime, 'FL_P6_GENESIS'), 'base64url').toString('utf8'));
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
    if (api[name] !== value || runtime[name] !== value) throw new Error(`Unexpected local target: ${name}`);
  }
  if (required(clerk, 'CLERK_AUTHORIZED_PARTIES') !== JSON.stringify([origin]) ||
    required(clerk, 'NEXT_PUBLIC_FL_WEB_ORIGIN') !== origin ||
    required(clerk, 'NEXT_PUBLIC_FL_API_ORIGIN') !== 'http://127.0.0.1:3001' ||
    required(clerk, 'FL_WEB_ORIGIN') !== origin ||
    !required(clerk, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY').startsWith('pk_test_') ||
    required(clerk, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY') !== required(clerk, 'CLERK_PUBLISHABLE_KEY') ||
    !required(clerk, 'CLERK_SECRET_KEY').startsWith('sk_test_') ||
    !/^user_[A-Za-z0-9]+$/.test(required(clerk, 'CLERK_TEST_USER_ID'))) {
    throw new Error('Clerk development origin or account configuration is invalid');
  }
  for (const name of ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY',
    'CLERK_INSTANCE_ID', 'CLERK_ISSUER', 'CLERK_AUDIENCE', 'CLERK_TEST_USER_ID']) {
    if (clerk[name] !== clerkSource[name]) throw new Error(`Clerk development instance mismatch: ${name}`);
  }
  const issuer = new URL(required(clerk, 'CLERK_ISSUER'));
  if (issuer.protocol !== 'https:' || issuer.origin !== issuer.href.replace(/\/$/, '') ||
    required(clerk, 'CLERK_AUDIENCE') !== JSON.stringify(['founders-lens-staging-api'])) {
    throw new Error('Clerk issuer or audience is invalid');
  }
  if (worker.FL_P9_RETAINED_VERSIONS !== '1' ||
    api.FL_P6_AUTHORITY_EPOCH !== runtime.FL_P6_AUTHORITY_EPOCH ||
    worker.FL_P6_AUTHORITY_EPOCH !== runtime.FL_P6_AUTHORITY_EPOCH ||
    api.FL_P6_AUTHORITY_NAMESPACE !== runtime.FL_P6_AUTHORITY_NAMESPACE ||
    worker.FL_P6_AUTHORITY_NAMESPACE !== runtime.FL_P6_AUTHORITY_NAMESPACE) {
    throw new Error('Local authority configuration differs across processes');
  }
  return Object.freeze({ operator, runtime, api, worker, clerk, genesis: encoded.record });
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
