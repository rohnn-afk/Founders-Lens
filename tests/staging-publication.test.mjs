import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStagingTip, verifyArchiveDigest, verifyManifest, verifyPublication } from '../scripts/deployment/verify-staging-publication.mjs';

const sha = 'a'.repeat(40);
const oldSha = 'b'.repeat(40);
const digest = 'sha256:' + 'c'.repeat(64);
const repository = { full_name: 'rohnn-afk/Founders-Lens' };
const job = {
  conclusion: 'success',
  started_at: '2026-12-03T10:00:00Z',
  completed_at: '2026-12-03T10:04:00Z'
};

function publication() {
  const records = {
    'git/ref/heads/staging': { object: { sha } },
    'actions/runs/12': { id: 12, path: '.github/workflows/ci.yml', event: 'workflow_dispatch',
      head_branch: 'staging', head_sha: sha, status: 'completed', conclusion: 'success', repository, head_repository: repository },
    'actions/runs/12/jobs?filter=latest&per_page=100': {
      jobs: ['Build and test', 'Secret and dependency checks', 'Build, smoke-test and scan API and web images',
        'Publish staging workspace'].map(name => ({ ...job, name }))
    },
    'actions/artifacts/34': { id: 34, workflow_run: { id: 12 }, name: 'staging-workspace-release', expired: false,
      size_in_bytes: 600, digest, created_at: '2026-12-03T10:03:00Z' }
  };
  return { records, get: endpoint => records[endpoint] };
}

test('accepts the exact manifest artifact from the successful staging publish job', async () => {
  const { get } = publication();
  assert.equal((await verifyPublication(sha, '12', '34', get)).digest, digest);
});

test('rejects invalid identifiers and a staging tip that has advanced', async () => {
  const { records, get } = publication();
  await assert.rejects(verifyPublication(sha, '../12', '34', get), /numeric/);
  records['git/ref/heads/staging'].object.sha = oldSha;
  await assert.rejects(checkStagingTip(sha, get), /tip mismatch/);
  await assert.rejects(verifyPublication(sha, '12', '34', get), /tip mismatch/);
});

test('rejects another workflow, an old source revision and a failed security job', async () => {
  const { records, get } = publication();
  const run = records['actions/runs/12'];
  run.path = '.github/workflows/other.yml';
  await assert.rejects(verifyPublication(sha, '12', '34', get), /canonical staging publication/);
  run.path = '.github/workflows/ci.yml';
  run.head_sha = oldSha;
  await assert.rejects(verifyPublication(sha, '12', '34', get), /exact staging tip/);
  run.head_sha = sha;
  records['actions/runs/12/jobs?filter=latest&per_page=100'].jobs[1].conclusion = 'failure';
  await assert.rejects(verifyPublication(sha, '12', '34', get), /security/);
});

test('rejects an artifact from another run, an earlier attempt, or an expired artifact', async () => {
  const { records, get } = publication();
  const artifact = records['actions/artifacts/34'];
  artifact.workflow_run.id = 13;
  await assert.rejects(verifyPublication(sha, '12', '34', get), /artifact from/);
  artifact.workflow_run.id = 12;
  artifact.created_at = '2026-12-03T09:59:59Z';
  await assert.rejects(verifyPublication(sha, '12', '34', get), /artifact from/);
  artifact.created_at = '2026-12-03T10:03:00Z';
  artifact.expired = true;
  await assert.rejects(verifyPublication(sha, '12', '34', get), /unexpired/);
});

test('requires both exact image identities and configuration digests', () => {
  const image = role => {
    const repo = 'ghcr.io/rohnn-afk/founders-lens-' + role;
    return { sourceRevision: sha, tag: `${repo}:${sha}`, reference: `${repo}@${digest}`,
      linuxAmd64ManifestDigest: digest, imageConfigDigest: digest };
  };
  const manifest = { sourceRevision: sha, contract: 'workspace-read-v1', api: image('api'), web: image('web') };
  assert.doesNotThrow(() => verifyManifest(manifest, sha));
  assert.throws(() => verifyManifest(manifest, oldSha), /source revision/);
  assert.throws(() => verifyManifest({ ...manifest, web: image('api') }, sha), /invalid web/);
  delete manifest.api.imageConfigDigest;
  assert.throws(() => verifyManifest(manifest, sha), /invalid api/);
});

test('rejects altered archive bytes with a digest-specific error', () => {
  const expected = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.doesNotThrow(() => verifyArchiveDigest(Buffer.from('abc'), expected));
  assert.throws(() => verifyArchiveDigest(Buffer.from('abd'), expected), /archive digest mismatch.*expected.*observed/);
});
