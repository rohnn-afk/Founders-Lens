import test from 'node:test';
import assert from 'node:assert/strict';
import { standingStagingAdmission } from '../apps/api/dist/workspace/standing-staging-admission.js';

const origin = 'https://founders-lens-workspace-staging.onrender.com';
const account = '11111111-1111-4111-8111-111111111111';
const env = {
  FL_DEPLOYMENT: 'staging', NODE_ENV: 'production', RENDER: 'true', FL_STAGING_PRIMARY_PROVIDER: 'neon',
  FL_STAGING_ADMISSION: 'standing-read-only', FL_STAGING_ALLOWED_ACCOUNTS: JSON.stringify([account]),
  FL_AUTHORITY_EPOCH: 'a115d5fa-0d57-465f-819d-d7515d798100',
  FL_AUTHORITY_NAMESPACE: 'hmac-sha256-v1:1afb0b62b94a4c8783cf887df4d444f5fde9640f5b886459232080c990c19fa5'
};
const pool = (identity = '7711730470614474440:24576') => ({ query: async () => ({ rows: [{ identity }] }) });
const snapshot = { authorityIdentity: '7711490023970028889:16397', epoch: env.FL_AUTHORITY_EPOCH,
  namespace: env.FL_AUTHORITY_NAMESPACE, subjectVersions: [1] };

test('startup retries a transient connection failure once without bypassing authority checks', async t => {
  const admission = standingStagingAdmission(env, origin);
  const log = t.mock.method(console, 'error', () => {});
  const transient = Object.assign(new Error('private database detail'), { code: 'ECONNRESET' });
  const read = t.mock.fn(async () => snapshot);
  read.mock.mockImplementationOnce(async () => { throw transient; });
  await admission.verifyStartup(pool(), pool(), { runtimeSnapshot: read });
  assert.equal(read.mock.callCount(), 2);
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]), {
    event: 'staging_workspace_startup_check_failed', check: 'authority_snapshot',
    outcome: 'transient_connection', attempt: 1, retry: true
  });
  await assert.rejects(admission.verifyStartup(pool('1:2'), pool(), { runtimeSnapshot: read }),
    { check: 'primary_identity', outcome: 'identity_mismatch' });
  assert.equal(read.mock.callCount(), 2);
});

test('standing admission requires explicit hosted staging settings and an allowlisted account', () => {
  for (const override of [{ FL_DEPLOYMENT: 'production' }, { NODE_ENV: 'development' },
    { FL_DEV_LOCAL_POLICY: '1' }, { FL_STAGING_DECISION_SOURCE: 'authority' }, { FL_STAGING_ALLOWED_ACCOUNTS: '[]' }]) {
    assert.throws(() => standingStagingAdmission({ ...env, ...override }, origin));
  }
  assert.throws(() => standingStagingAdmission(env, 'https://other.example'));
  const admission = standingStagingAdmission(env, origin);
  admission.assertAccount(account);
  assert.throws(() => admission.assertAccount('22222222-2222-4222-8222-222222222222'), { code: 'ACCOUNT_UNAVAILABLE' });
});

test('live verification rejects wrong targets and unavailable or frozen authority and recovers after restart', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let read = async () => snapshot;
  const authority = { runtimeSnapshot: () => read() };
  const verify = admission => admission.verify(pool(), pool(), authority);
  const admission = standingStagingAdmission(env, origin);
  await verify(admission);
  // Standing policy accepts the adapter's current authenticated inventory;
  // it does not pin a signed acceptance digest or synthesize a signed grant.
  read = async () => ({ ...snapshot, inventoryDigest: 'changed-authenticated-inventory' });
  await verify(admission);
  t.mock.timers.tick(16 * 60_000);
  await verify(admission);
  for (const [primary, transcript] of [[pool('1:2'), pool()], [pool(), pool('1:2')]]) {
    await assert.rejects(admission.verify(primary, transcript, authority), { code: 'DEPENDENCY_UNAVAILABLE' });
  }
  read = async () => ({ ...snapshot, authorityIdentity: '1:2' });
  await assert.rejects(verify(admission), { code: 'DEPENDENCY_UNAVAILABLE' });
  read = async () => ({ ...snapshot, subjectVersions: [2] });
  await assert.rejects(verify(admission), { code: 'DEPENDENCY_UNAVAILABLE' });
  read = async () => { throw new Error('Suppression authority is frozen for recovery'); };
  await assert.rejects(verify(admission), { code: 'DEPENDENCY_UNAVAILABLE' });
  read = async () => snapshot;
  await verify(standingStagingAdmission(env, origin));
});
