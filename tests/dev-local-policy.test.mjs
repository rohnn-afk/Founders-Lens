import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalDevelopmentClearance, localDevelopmentSelected } from '../apps/api/dist/privacy/local-development-clearance.js';
import { localGenerationPolicy } from '../apps/api/dist/generation/local-policy.js';
import { outboxRepository } from '../apps/dispatcher/dist/outbox-repository.js';

const primaryIdentity = '7713198280176709671:16384';
const authorityIdentity = '7713198278989594662:16384';
const accountId = '11111111-1111-4111-8111-111111111111';
const first = '22222222-2222-4222-8222-222222222222';
const second = '33333333-3333-4333-8333-333333333333';
const env = { NODE_ENV: 'development', FL_DEV_LOCAL_POLICY: '1', FL_P9_ISOLATED: '1',
  FL_P9_LOCAL_RUNTIME: 'deterministic', FL_LOCAL_PRIMARY_PORT: '55447', FL_LOCAL_AUTHORITY_PORT: '55448',
  FL_LOCAL_PRIMARY_DATABASE: 'founders_lens_dev_local', FL_DEV_PRIMARY_IDENTITY: primaryIdentity,
  FL_DEV_AUTHORITY_IDENTITY: authorityIdentity, FL_P6_AUTHORITY_EPOCH: '44444444-4444-4444-8444-444444444444',
  FL_P6_AUTHORITY_NAMESPACE: 'hmac-sha256-v1:' + 'a'.repeat(64) };
const snapshot = () => ({ authorityIdentity, epoch: env.FL_P6_AUTHORITY_EPOCH,
  namespace: env.FL_P6_AUTHORITY_NAMESPACE, subjectVersions: [1], inventoryDigest: 'b'.repeat(64) });
const pool = { options: { host: '127.0.0.1', port: 55447, database: 'founders_lens_dev_local',
  user: 'fl_p9_submit', connectionTimeoutMillis: 1500 }, async query() { return { rows: [{ identity: primaryIdentity }] }; } };

test('daily policy rejects hosted, acceptance, paid-provider and wrong-target modes', () => {
  for (const override of [{ NODE_ENV: 'production' }, { FL_DEPLOYMENT: 'staging' },
    { FL_P9_OFFLINE_ACCEPTANCE: '1' }, { GROQ_API_KEY: 'synthetic' },
    { FL_LOCAL_PRIMARY_PORT: '5432' }]) {
    assert.throws(() => localDevelopmentSelected({ ...env, ...override }));
  }
  assert.throws(() => createLocalDevelopmentClearance({ env, primary: { options: { ...pool.options, user: 'postgres' } },
    authority: { runtimeSnapshot: snapshot }, purpose: 'founders-lens:local-generation:submit' }));
});

test('daily permit rechecks both stores and renews only after live verification', async () => {
  let reads = 0;
  let authorityIdentityNow = authorityIdentity;
  const clearance = createLocalDevelopmentClearance({ env, primary: { ...pool,
    async query() { reads++; return { rows: [{ identity: primaryIdentity }] }; } },
  authority: { async runtimeSnapshot() { return { ...snapshot(), authorityIdentity: authorityIdentityNow }; } },
  purpose: 'founders-lens:local-generation:submit' });
  const clock = Date.now;
  try {
    const start = clock();
    Date.now = () => start;
    const initial = await clearance.verifiedDecision();
    assert.equal(initial.purpose, 'founders-lens:local-generation:submit');
    assert.deepEqual(await clearance.verifiedDecision(), initial);
    Date.now = () => start + 300_001;
    const renewed = await clearance.verifiedDecision();
    assert.ok(renewed.expiresAt > initial.expiresAt);
    assert.equal(reads, 3);
    authorityIdentityNow = '9999999999999999999:16384';
    await assert.rejects(clearance.verifiedDecision(), { code: 'DEPENDENCY_UNAVAILABLE' });
  } finally { Date.now = clock; }
});

test('daily permits renew for authenticated inventory changes but deny authority failure and key drift', async () => {
  let current = snapshot();
  let unavailable = false;
  const clearance = createLocalDevelopmentClearance({ env, primary: pool,
    authority: { async runtimeSnapshot() {
      if (unavailable) throw new Error('Authority frozen for recovery');
      return current;
    } }, purpose: 'founders-lens:local-generation:submit' });
  const first = await clearance.verifiedDecision();
  current = { ...current, inventoryDigest: 'c'.repeat(64) };
  const renewed = await clearance.verifiedDecision();
  assert.equal(renewed.inventoryDigest, current.inventoryDigest);
  assert.notDeepEqual(renewed, first);
  unavailable = true;
  await assert.rejects(clearance.verifiedDecision(), { code: 'DEPENDENCY_UNAVAILABLE' });
  unavailable = false;
  current = { ...current, subjectVersions: [1, 2] };
  await assert.rejects(clearance.verifiedDecision(), { code: 'DEPENDENCY_UNAVAILABLE' });
});

test('daily offline admission accepts any owned active conversation but no foreign account', () => {
  const { allows } = localGenerationPolicy({ model: 'gemini-3.1-flash-lite', priceVersion: 'v1:offline-fixture',
    maximumMicrosPerMillionTokens: '1500000', budgetMicros: '150000000', tokenBudget: '100000000',
    requestsPerMinute: '6', maximumAdmissions: '100', accountId }, true, false, true);
  assert.equal(allows(accountId, first, 'Synthetic question one'), true);
  assert.equal(allows(accountId, second, 'Synthetic question two'), true);
  assert.equal(allows('55555555-5555-4555-8555-555555555555', first, 'Synthetic question'), false);
});

test('dispatcher discovery remains account scoped when no conversation is pinned', async () => {
  const statements = [];
  const repository = outboxRepository({ async query(sql, values) {
    statements.push({ sql, values }); return { rows: [] };
  } }, { accountId });
  assert.deepEqual(await repository.publishedCandidates(), []);
  assert.deepEqual(statements[0].values, [accountId, null]);
  assert.match(statements[0].sql, /i\."ownerId"=\$1::uuid/);
});
