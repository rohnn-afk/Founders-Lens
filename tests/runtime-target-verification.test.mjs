import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRuntimeTarget } from '../apps/api/dist/privacy/runtime-target-verification.js';

const expected = { primaryTarget: '101:10', authorityIdentity: '202:20', epoch: 'authority-epoch',
  namespace: 'authority-namespace', subjectVersions: [1, 2] };
const snapshot = { authorityIdentity: expected.authorityIdentity, epoch: expected.epoch,
  namespace: expected.namespace, subjectVersions: [1, 2], inventoryDigest: 'authenticated-inventory' };
const pool = (identity = expected.primaryTarget) => ({ query: async () => ({ rows: [{ identity }] }) });

test('live verification checks every primary and reads a new authenticated authority snapshot on every call', async () => {
  let reads = 0;
  const authority = { async runtimeSnapshot() { reads++; return { ...snapshot, inventoryDigest: String(reads) }; } };
  assert.equal((await verifyRuntimeTarget([pool(), pool()], authority, expected)).inventoryDigest, '1');
  assert.equal((await verifyRuntimeTarget([pool(), pool()], authority, expected)).inventoryDigest, '2');
  await assert.rejects(verifyRuntimeTarget([pool(), pool('303:30')], authority, expected));
  assert.equal(reads, 2, 'A mismatched primary must fail before accepting authority evidence');
});

test('missing, malformed and unavailable primaries fail without reading authority', async () => {
  const authority = { runtimeSnapshot() { assert.fail('Primary verification must complete first'); } };
  for (const primaries of [[], [pool('')], [pool('0:10')], [pool('101:0')],
    [{ query: async () => ({ rows: [] }) }], [{ query: async () => { throw new Error('Unavailable primary'); } }]]) {
    await assert.rejects(verifyRuntimeTarget(primaries, authority, expected));
  }
});

test('authority identity, epoch, namespace, exact retained versions and recovery availability remain mandatory', async () => {
  for (const changes of [{ authorityIdentity: '303:30' }, { epoch: 'other' }, { namespace: 'other' },
    { subjectVersions: [] }, { subjectVersions: [1] }, { subjectVersions: [2, 1] }, { subjectVersions: [1, 2, 3] }]) {
    await assert.rejects(verifyRuntimeTarget([pool()], { runtimeSnapshot: async () => ({ ...snapshot, ...changes }) }, expected));
  }
  for (const reason of ['Unavailable authority', 'Unauthenticated inventory', 'Recovery freeze']) {
    await assert.rejects(verifyRuntimeTarget([pool()], { runtimeSnapshot: async () => { throw new Error(reason); } }, expected));
  }
});
