import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../apps/api/dist/app.js';
import { stagingConfig } from '../apps/api/dist/workspace/staging-config.js';
import { workspaceCors } from '../apps/api/dist/workspace/cors.js';
import { localConversationRoutes, workspaceIdeaListRoutes } from '../apps/api/dist/workspace/routes.js';
import { WorkspaceError } from '../apps/api/dist/workspace/contracts.js';
import { SecurityError } from '../apps/api/dist/security/errors.js';
import { Router } from 'express';
import { stagingReadRoutes } from '../apps/api/dist/workspace/staging-composition.js';
import { standingStagingAdmission } from '../apps/api/dist/workspace/standing-staging-admission.js';

const settings = {
  NODE_ENV: 'production', FL_DEPLOYMENT: 'staging', PORT: '8080',
  FL_WEB_ORIGIN: 'https://web.example.test',
  FL_WORKSPACE_DATABASE_URL: 'postgresql://fl_p6_workspace:fixture@primary-postgres.railway.internal/founders_lens_staging',
  FL_CONVERSATIONS_DATABASE_URL: 'postgresql://fl_p8_conversations:fixture@primary-postgres.railway.internal/founders_lens_staging',
  FL_AUTHORITY_DATABASE_URL: 'postgresql://ledger_reader:fixture@privacy-postgres.railway.internal/ledger'
};

test('standing read verification remains available during writer loss while writes stay fenced', async () => {
  const origin = 'https://founders-lens-workspace-staging.onrender.com';
  const epoch = 'a115d5fa-0d57-465f-819d-d7515d798100';
  const namespace = 'hmac-sha256-v1:1afb0b62b94a4c8783cf887df4d444f5fde9640f5b886459232080c990c19fa5';
  const admission = standingStagingAdmission({ NODE_ENV: 'production', FL_DEPLOYMENT: 'staging', RENDER: 'true',
    FL_STAGING_PRIMARY_PROVIDER: 'neon', FL_STAGING_ADMISSION: 'standing-founder-write',
    FL_AUTHORITY_EPOCH: epoch, FL_AUTHORITY_NAMESPACE: namespace,
    FL_STAGING_ALLOWED_ACCOUNTS: '["11111111-1111-4111-8111-111111111111"]' }, origin);
  const primary = { query: async () => ({ rows: [{ identity: '7711730470614474440:24576' }] }) };
  const writer = { query: async () => { throw new Error('Writer offline'); } };
  let authorityOnline = true;
  const authority = { async runtimeSnapshot() {
    if (!authorityOnline) throw new Error('Authority offline');
    return { authorityIdentity: '7711490023970028889:16397', epoch, namespace, subjectVersions: [1] };
  } };
  const denied = { code: 'DEPENDENCY_UNAVAILABLE' };
  await assert.rejects(admission.verifyStartup(primary, primary, authority, [writer]), { check: 'primary_identity' });
  await admission.verify(primary, primary, authority);
  await assert.rejects(admission.verify(primary, primary, authority, [writer]), denied);
  await assert.rejects(admission.verify(primary, primary, authority, [{ query: async () => ({ rows: [{ identity: '1:2' }] }) }]), denied);
  authorityOnline = false;
  await assert.rejects(admission.verify(primary, primary, authority), denied);
  await assert.rejects(admission.verify(primary, primary, authority, [primary]), denied);
});

test('founder writes require all three dedicated credentials on the staging primary', () => {
  const database = 'primary-postgres.railway.internal/founders_lens_staging';
  const writes = {
    FL_STAGING_IDEA_CREATE_DATABASE_URL: 'postgresql://fl_p7_idea_create:fixture@' + database,
    FL_STAGING_IDEA_EDIT_DATABASE_URL: 'postgresql://fl_idea_edit:fixture@' + database,
    FL_STAGING_CONVERSATION_WRITE_DATABASE_URL: 'postgresql://fl_staging_conversation_write:fixture@' + database
  };
  const enabled = { ...settings, ...writes, FL_STAGING_ADMISSION: 'standing-founder-write' };
  assert.equal(stagingConfig(settings).writes, undefined);
  assert.equal(stagingConfig(enabled).writes.conversation.username, 'fl_staging_conversation_write');
  assert.throws(() => stagingConfig({ ...settings, ...writes }));
  assert.throws(() => stagingConfig({ ...enabled, FL_STAGING_IDEA_EDIT_DATABASE_URL: undefined }));
  assert.throws(() => stagingConfig({ ...enabled, FL_STAGING_IDEA_EDIT_DATABASE_URL:
    writes.FL_STAGING_IDEA_EDIT_DATABASE_URL.replace('primary-postgres', 'other-postgres') }));
});

test('hosted edit preflight and advertised permission follow the mounted profile', async t => {
  const origin = 'https://web.example.test';
  const unavailable = async () => { throw new Error('Unexpected command'); };
  for (const enabled of [false, true]) {
    const router = stagingReadRoutes(origin, unavailable, { ideas: unavailable },
      { idea: unavailable, conversations: unavailable, conversation: unavailable, history: unavailable },
      enabled ? { createIdea: unavailable, patchIdea: unavailable, create: unavailable, save: unavailable } : undefined);
    const app = createApp(router);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/v1';
    const headers = { Origin: origin, 'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'authorization,content-type,if-match' };
    assert.equal((await fetch(endpoint + '/ideas/example', { method: 'OPTIONS', headers })).status, enabled ? 204 : 404);
    assert.equal((await fetch(endpoint + '/ideas/example', { method: 'OPTIONS',
      headers: { ...headers, Origin: 'https://other.example.test' } })).status, 403);
  }
});

test('staging bounds database connection acquisition', () => {
  assert.equal(stagingConfig(settings).connectionTimeoutMillis, 4000);
  for (const value of ['1500', '3500', '5000']) {
    const env = { ...settings, FL_STAGING_DB_CONNECT_TIMEOUT_MS: value };
    assert.equal(stagingConfig(env).connectionTimeoutMillis, Number(value));
  }
  for (const value of ['', '0', '1499', '5001', '4e3', '4000.0', ' 4000', '4000\n']) {
    const env = { ...settings, FL_STAGING_DB_CONNECT_TIMEOUT_MS: value };
    assert.throws(() => stagingConfig(env), /Invalid staging database connection timeout/);
  }
});

test('staging requires exact origins, independent private services and restricted credentials', () => {
  assert.equal(stagingConfig(settings).port, 8080);
  for (const changes of [
    { NODE_ENV: 'development' }, { RAILWAY_ENVIRONMENT_NAME: 'production' },
    { PORT: '0' }, { PORT: '1e3' }, { FL_WEB_ORIGIN: 'https://web.example.test/' },
    { FL_WEB_ORIGIN: 'http://web.example.test' }, { GROQ_API_KEY: 'fixture' }, { FL_P9_SUBMIT: '1' },
    { FL_CONVERSATIONS_DATABASE_URL: settings.FL_WORKSPACE_DATABASE_URL },
    { FL_AUTHORITY_DATABASE_URL: settings.FL_AUTHORITY_DATABASE_URL.replace('privacy-postgres', 'primary-postgres') },
    { FL_AUTHORITY_DATABASE_URL: settings.FL_AUTHORITY_DATABASE_URL.replace('privacy-postgres.railway.internal', '127.0.0.1') }
  ]) assert.throws(() => stagingConfig({ ...settings, ...changes }));
});

test('Render requires private primary logins and a verified TLS authority endpoint', () => {
  const render = {
    ...settings, RENDER: 'true',
    FL_WORKSPACE_DATABASE_URL: settings.FL_WORKSPACE_DATABASE_URL.replace('primary-postgres.railway.internal', 'dpg-fixture-a'),
    FL_CONVERSATIONS_DATABASE_URL: settings.FL_CONVERSATIONS_DATABASE_URL.replace('primary-postgres.railway.internal', 'dpg-fixture-a'),
    FL_AUTHORITY_DATABASE_URL: 'postgresql://ledger_reader:fixture@authority.example.test/suppression_proof?sslmode=verify-full'
  };
  assert.equal(stagingConfig(render).bindHost, '0.0.0.0');
  assert.equal(stagingConfig(settings).bindHost, '::');
  for (const authority of [
    render.FL_AUTHORITY_DATABASE_URL.replace('verify-full', 'require'),
    render.FL_AUTHORITY_DATABASE_URL.replace('?sslmode=verify-full', ''),
    render.FL_AUTHORITY_DATABASE_URL + '&sslmode=disable',
    render.FL_AUTHORITY_DATABASE_URL.replace('authority.example.test', '127.0.0.1')
  ]) assert.throws(() => stagingConfig({ ...render, FL_AUTHORITY_DATABASE_URL: authority }));
  assert.throws(() => stagingConfig({ ...render, NODE_TLS_REJECT_UNAUTHORIZED: '0' }));
  assert.throws(() => stagingConfig({ ...render, FL_WORKSPACE_DATABASE_URL: settings.FL_WORKSPACE_DATABASE_URL }));
});

test('readiness fails when dependency evidence is lost and browser CORS remains exact and read only', async t => {
  let verified = true;
  const router = Router();
  router.use(workspaceCors(false, { create: false, save: false }, undefined, settings.FL_WEB_ORIGIN));
  const ideaId = 'e2ef13d2-bbcd-47dc-b546-cc0cb6fb80bc';
  const conversationId = 'eb53c219-84a2-45b3-93d3-b20874d7e52c';
  const time = '2026-01-01T00:00:00.000Z';
  const idea = { id: ideaId, title: 'Fixture', version: 1, status: 'ACTIVE', createdAt: time, updatedAt: time };
  const conversation = { id: conversationId, ideaId, status: 'ACTIVE', proactiveResearch: false, version: 1 };
  const page = items => ({ items, page: { hasMore: false, nextCursor: null } });
  const owned = (principal, id, dto) => {
    if (principal.localUserId !== 'owner' || id !== dto.id) throw new WorkspaceError(404, 'RESOURCE_NOT_FOUND');
    return dto;
  };
  const authenticate = async req => {
    switch (req.get('Authorization')) {
      case 'Bearer fixture': return { localUserId: 'owner' };
      case 'Bearer foreign': return { localUserId: 'foreign' };
      case 'Bearer unbound': throw new SecurityError('ACCOUNT_UNAVAILABLE');
      default: throw new SecurityError('UNAUTHENTICATED');
    }
  };
  router.use(workspaceIdeaListRoutes({ ideas: async principal => page(principal.localUserId === 'owner' ? [idea] : []) }, authenticate));
  router.use(localConversationRoutes({
    idea: async (principal, id) => owned(principal, id, idea),
    conversations: async (principal, id) => { owned(principal, id, idea); return page([conversation]); },
    conversation: async (principal, id) => owned(principal, id, conversation),
    history: async (principal, id) => { owned(principal, id, conversation); return page([]); }
  }, authenticate));
  const server = createApp(router, async () => { if (!verified) throw new Error('Fixture outage'); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const headers = { Origin: settings.FL_WEB_ORIGIN, Authorization: 'Bearer fixture' };
  assert.equal((await fetch(endpoint + '/health/ready')).status, 200);
  const preflight = await fetch(endpoint + '/api/v1/ideas', { method: 'OPTIONS', headers: {
    Origin: settings.FL_WEB_ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization'
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), settings.FL_WEB_ORIGIN);
  const requests = [
    ['/ideas', page([idea])],
    ['/ideas/' + ideaId, idea],
    ['/ideas/' + ideaId + '/conversations', page([conversation])],
    ['/conversations/' + conversationId, conversation],
    ['/conversations/' + conversationId + '/messages', page([])]
  ];
  for (const [path, body] of requests) {
    const url = endpoint + '/api/v1' + path;
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200, path);
    assert.deepEqual(await response.json(), body);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.ok(response.headers.get('X-Request-Id'));
    if (path === '/ideas') assert.equal(response.headers.get('X-Workspace-Conversations'), 'enabled');
    const denied = await fetch(url, { headers: { ...headers, Authorization: 'Bearer unbound' } });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.code, 'ACCOUNT_UNAVAILABLE');
    const foreign = await fetch(url, { headers: { ...headers, Authorization: 'Bearer foreign' } });
    assert.equal(foreign.status, path === '/ideas' ? 200 : 404);
    const foreignBody = await foreign.json();
    if (path === '/ideas') assert.deepEqual(foreignBody, page([]));
    else assert.equal(foreignBody.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal((await fetch(url + '?unexpected=true', { headers })).status, 400);
    for (const method of ['POST', 'HEAD']) {
      assert.equal((await fetch(url, { method, headers })).status, 404);
    }
  }
  assert.equal((await fetch(endpoint + '/api/v1/ideas', { headers: { Origin: settings.FL_WEB_ORIGIN } })).status, 401);
  assert.equal((await fetch(endpoint + '/api/v1/ideas', { headers: { ...headers, Origin: 'https://foreign.example.test' } })).status, 403);
  assert.equal((await fetch(endpoint + '/api/v1/ideas', { method: 'POST', headers })).status, 404);
  verified = false;
  assert.equal((await fetch(endpoint + '/health/ready')).status, 503);
  assert.equal((await fetch(endpoint + '/health/live')).status, 200);
});

test('Render accepts a separate direct Oregon Neon primary with verified TLS', () => {
  const host = 'ep-workspace-fixture.us-west-2.aws.neon.tech';
  const connection = (role, target = host) =>
    'postgresql://' + role + ':fixture@' + target + '/founders_lens_staging?sslmode=verify-full';
  const neon = {
    ...settings, RENDER: 'true', FL_STAGING_PRIMARY_PROVIDER: 'neon',
    FL_WORKSPACE_DATABASE_URL: connection('fl_p6_workspace'),
    FL_CONVERSATIONS_DATABASE_URL: connection('fl_p8_conversations'),
    FL_AUTHORITY_DATABASE_URL: 'postgresql://ledger_reader:fixture@ep-authority.us-west-2.aws.neon.tech/ledger?sslmode=verify-full'
  };
  assert.equal(stagingConfig(neon).workspace.hostname, host);
  const clusterHost = host.replace('.', '.c-4.');
  const primaryAt = target => ({
    FL_WORKSPACE_DATABASE_URL: connection('fl_p6_workspace', target),
    FL_CONVERSATIONS_DATABASE_URL: connection('fl_p8_conversations', target)
  });
  assert.equal(stagingConfig({ ...neon, ...primaryAt(clusterHost) }).workspace.hostname, clusterHost);
  for (const target of [
    clusterHost.replace('.', '-pooler.'),
    clusterHost.replace('us-west-2', 'us-east-2'),
    clusterHost.replace('c-4', 'c-example'),
    clusterHost + '.example.test'
  ]) assert.throws(() => stagingConfig({ ...neon, ...primaryAt(target) }));
  assert.throws(() => stagingConfig({ ...neon, ...primaryAt(clusterHost),
    FL_AUTHORITY_DATABASE_URL: 'postgresql://ledger_reader:fixture@' + host + '/ledger?sslmode=verify-full'
  }), /separate primary and authority/);
  for (const changes of [
    { FL_STAGING_PRIMARY_PROVIDER: 'unknown' },
    { FL_STAGING_PRIMARY_PROVIDER: undefined },
    { RENDER: undefined },
    { FL_WORKSPACE_DATABASE_URL: neon.FL_WORKSPACE_DATABASE_URL.replace('verify-full', 'require') },
    { FL_WORKSPACE_DATABASE_URL: connection('fl_p6_workspace', host.replace('.', '-pooler.')) },
    { FL_WORKSPACE_DATABASE_URL: connection('fl_p6_workspace', host + ':5433') },
    { FL_CONVERSATIONS_DATABASE_URL: connection('fl_p8_conversations', host.replace('workspace', 'other')) },
    { FL_AUTHORITY_DATABASE_URL: connection('ledger_reader', host.replace('.', '-pooler.')) }
  ]) assert.throws(() => stagingConfig({ ...neon, ...changes }));
});
