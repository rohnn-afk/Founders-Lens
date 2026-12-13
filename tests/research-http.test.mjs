import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { registeredOperations } from '../apps/api/dist/documentation/routes.js';
import { openApi } from '../apps/api/dist/documentation/specification.js';
import { researchRoutes } from '../apps/api/dist/research/routes.js';
import { attachRequestContext } from '../apps/api/dist/security/request-context.js';

test('research admission HTTP accepts only a scoped manual request and returns a durable job location', async t => {
  const ideaId = randomUUID(), jobId = randomUUID(), principal = { localUserId: randomUUID() };
  const calls = [];
  const job = { id: jobId, ideaId, status: 'QUEUED', createdAt: '2026-12-13T00:00:00.000Z' };
  const service = async (actor, idea, key, intent) => {
    calls.push({ actor, idea, key, intent });
    return job;
  };
  const app = express();
  app.use(attachRequestContext);
  const router = researchRoutes(service, { job: async () => job },
    async req => req.get('Authorization') ? principal : null);
  app.use('/api/v1', router);
  const specification = openApi([], registeredOperations(router));
  assert.ok(specification.paths['/api/v1/ideas/{ideaId}/research-jobs'].post.responses[202].headers.Location);
  assert.ok(specification.paths['/api/v1/research-jobs/{researchJobId}'].get.responses[200]);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const collection = base + '/api/v1/ideas/' + ideaId + '/research-jobs';
  const headers = { Authorization: 'synthetic', 'Content-Type': 'application/json' };
  const body = { question: 'What is the synthetic evidence?' };
  assert.equal((await fetch(collection, { method: 'POST', headers, body: JSON.stringify(body) })).status, 400);
  const keyed = { ...headers, 'Idempotency-Key': 'fixture-key' };
  const forbidden = await fetch(collection, { method: 'POST', headers: keyed,
    body: JSON.stringify({ ...body, kind: 'automatic' }) });
  assert.equal(forbidden.status, 400);
  assert.deepEqual(calls, []);
  const response = await fetch(collection, { method: 'POST', headers: keyed, body: JSON.stringify(body) });
  assert.equal(response.status, 202);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls, [{ actor: principal, idea: ideaId, key: 'fixture-key', intent: { kind: 'manual', request: body } }]);
  const location = response.headers.get('location');
  assert.equal(location, '/api/v1/research-jobs/' + jobId);
  const result = await fetch(base + location, { headers });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), job);
});
