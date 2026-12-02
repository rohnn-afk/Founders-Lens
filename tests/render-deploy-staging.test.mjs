import assert from 'node:assert/strict';
import test from 'node:test';
import { deployStaging } from '../scripts/deployment/render-deploy-staging.mjs';

const sourceRevision = 'a'.repeat(40);
const image = 'ghcr.io/rohnn-afk/founders-lens-api';
const reference = image + '@sha256:' + 'b'.repeat(64);
const platform = 'sha256:' + 'c'.repeat(64);
const webReference = image.replace(/api$/, 'web') + '@sha256:' + 'e'.repeat(64);
const release = { sourceRevision, contract: 'workspace-read-v1',
  api: { reference, sourceRevision, linuxAmd64ManifestDigest: platform },
  web: { reference: webReference, sourceRevision, linuxAmd64ManifestDigest: platform } };
const api = 'https://founders-lens-staging-api.onrender.com';
const web = 'https://founders-lens-workspace-staging.onrender.com';
const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/staging',
  GITHUB_SHA: sourceRevision, GITHUB_REPOSITORY: 'rohnn-afk/Founders-Lens',
  RENDER_STAGING_API_SERVICE_ID: 'srv-fixture', RENDER_STAGING_WEB_SERVICE_ID: 'srv-web', RENDER_API_KEY: 'fixture' };

function transport(calls, { service = {}, mode = 'standing-read-only', status = 'live', sha = platform, denied = 401,
  history = [], submission = 201, webStatus = 'live' } = {}) {
  return async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, ...init });
    assert.equal(init.redirect, 'error');
    if (url.startsWith(api)) {
      assert.equal(init.headers, undefined);
      return new Response(null, { status: path.startsWith('/health/') ? 200 : denied });
    }
    if (url.startsWith(web)) return new Response(null, { status: 200 });
    if (path.startsWith('/v1/services/srv-web')) {
      if (path.endsWith('/srv-web')) return Response.json({ id: 'srv-web', name: 'founders-lens-workspace-staging',
        type: 'web_service', autoDeploy: 'no', imagePath: webReference,
        serviceDetails: { runtime: 'image', url: web, healthCheckPath: '/health/live' } });
      if (init.method === 'POST') return Response.json({ id: 'dep-web' }, { status: 201 });
      if (path.endsWith('/deploys')) return Response.json([]);
      return Response.json({ status: webStatus, image: { ref: webReference, sha: platform } });
    }
    assert.equal(new URL(url).origin, 'https://api.render.com');
    assert.match(path, /^\/v1\/services\/srv-fixture(?:\/|$)/);
    if (path.endsWith('/srv-fixture')) return Response.json({ id: 'srv-fixture', name: 'founders-lens-staging-api',
      type: 'web_service', autoDeploy: 'no', imagePath: reference,
      serviceDetails: { runtime: 'image', url: api, healthCheckPath: '/health/ready' }, ...service });
    if (path.includes('/env-vars/')) return Response.json({ value: mode });
    if (init.method === 'POST') return Response.json({ id: 'dep-fixture' }, { status: submission });
    if (path.endsWith('/deploys')) return Response.json(history);
    return Response.json({ status, image: { ref: reference, sha } });
  };
}

const run = (calls, options) => deployStaging(env, release, transport(calls, options), async () => {}, () => {});

test('preflights both services and deploys API before web by digest', async () => {
  const calls = [];
  await run(calls);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => JSON.parse(c.body)), [{ imageUrl: reference }, { imageUrl: webReference }]);
  assert.deepEqual(calls.slice(-3).map(c => c.path), ['/health/live', '/health/ready', '/sign-in']);
});

test('refuses unsafe context, demo target, missing standing admission or active deploy', async () => {
  const calls = [];
  await assert.rejects(deployStaging({ ...env, GITHUB_REF: 'refs/heads/main' }, release, transport(calls)), /Check staging ref/);
  assert.equal(calls.length, 0);
  await assert.rejects(run(calls, { service: { name: 'founders-lens-staging-web' } }), /policy/);
  await assert.rejects(run(calls, { mode: 'environment' }), /standing admission/);
  await assert.rejects(run(calls, { history: [{ deploy: { status: 'update_in_progress' } }] }), /active deploy/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});

test('fails on rejected submission, wrong digest, failed deployment or leaked workspace', async () => {
  await assert.rejects(run([], { submission: 503 }), /HTTP 503/);
  await assert.rejects(run([], { sha: 'sha256:' + 'd'.repeat(64) }), /live digest/);
  const calls = [];
  await assert.rejects(run(calls, { status: 'update_failed' }), /deploy failed/);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => JSON.parse(c.body)), [{ imageUrl: reference }]);
  await assert.rejects(run([], { denied: 200 }), /unauthenticated read/);
  await assert.rejects(run([], { status: 'queued' }), /timed out/);
});

test('reports a partial rollout without submitting a second API deploy', async () => {
  const calls = [], reports = [];
  await assert.rejects(deployStaging(env, release, transport(calls, { webStatus: 'update_failed' }),
    async () => {}, message => reports.push(JSON.parse(message))), /deploy failed/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 2);
  assert.equal(reports.at(-1).event, 'staging_pair_incomplete');
});

test('rejects an incompatible web revision before either deployment', async () => {
  const calls = [];
  await assert.rejects(deployStaging(env, { ...release, web: { ...release.web, sourceRevision: 'b'.repeat(40) } },
    transport(calls)), /artifact configuration/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});

test('manual preflight inspects both services and reports safe live identities without deploying', async () => {
  const calls = [], reports = [];
  const request = transport(calls, { service: { name: 'untrusted-provider-data' },
    history: [{ deploy: { id: 'dep-previous', status: 'live', image: { ref: reference, sha: platform } } }] });
  await assert.rejects(deployStaging({ ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' }, undefined, request,
    async () => {}, message => reports.push(JSON.parse(message)), true), /preflight rejected/);
  assert.ok(calls.every(c => c.method === 'GET'));
  assert.equal(reports[0].fields.name, false);
  assert.deepEqual(reports[0].live, { id: 'dep-previous', reference, digest: platform });
  assert.equal(reports.at(-1).service, 'web');
  assert.equal(JSON.stringify(reports).includes('untrusted-provider-data'), false);
});

test('preflight-only rejects push events before accessing Render', async () => {
  const calls = [];
  await assert.rejects(deployStaging(env, undefined, transport(calls), async () => {}, () => {}, true), /Check staging ref/);
  assert.equal(calls.length, 0);
});
