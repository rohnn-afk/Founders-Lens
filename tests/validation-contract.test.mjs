import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { openApi } from '../apps/api/dist/documentation/specification.js';
import { registeredOperations } from '../apps/api/dist/documentation/routes.js';
import { checkAssumptionChange, checkExperimentChange, experimentCreate, experimentPatch, experimentWriteQuery,
  learningCreate, learningCreateLegacy, learningWriteQuery } from
  '../apps/api/dist/validation/contracts.js';
import { validationRoutes } from '../apps/api/dist/validation/routes.js';
import { attachRequestContext } from '../apps/api/dist/security/request-context.js';

test('current experiment input requires an explicit hypothesis and rejects unsupported edits', () => {
  const body = { title: 'Trial title', method: 'Observe five trials', hypothesis: 'Three trials will finish' };
  assert.deepEqual(experimentCreate.parse(body), body);
  assert.equal(experimentCreate.safeParse({ title: body.title, method: body.method }).success, false);
  assert.equal(experimentCreate.safeParse({ ...body, method: ' \0 ' }).success, false);
  assert.equal(experimentPatch.safeParse({ successCriteria: 'New threshold' }).success, false);
  assert.equal(experimentPatch.safeParse({}).success, false);
  assert.equal(experimentWriteQuery.safeParse({ projectionVersion: '2' }).success, false);
});

test('founder decisions use the approved transition graph', () => {
  assert.doesNotThrow(() => checkAssumptionChange('PROPOSED', 'ACTIVE'));
  assert.throws(() => checkAssumptionChange('DISMISSED', 'ACTIVE'), { status: 409 });
  assert.doesNotThrow(() => checkExperimentChange('SUGGESTED', 'PLANNED'));
  assert.doesNotThrow(() => checkExperimentChange('SUGGESTED', 'IN_PROGRESS'));
  assert.doesNotThrow(() => checkExperimentChange('SUGGESTED', 'COMPLETED'));
  assert.throws(() => checkExperimentChange('COMPLETED', 'IN_PROGRESS'), { status: 409 });
});

test('learning projections preserve distinct observations and bound the raw evidence selection', () => {
  const evidenceId = randomUUID();
  const body = { interpretation: 'Repeat the experiment', observation: null, evidenceIds: [evidenceId, evidenceId] };
  assert.deepEqual(learningCreate.parse(body), body);
  assert.deepEqual(learningCreateLegacy.parse({ reflection: 'Legacy reflection' }), { reflection: 'Legacy reflection' });
  assert.equal(learningCreate.safeParse({ ...body, evidenceIds: Array(21).fill(evidenceId) }).success, false);
  assert.equal(learningCreate.safeParse({ ...body, approvedById: evidenceId }).success, false);
  assert.equal(learningCreateLegacy.safeParse({ reflection: 'Legacy reflection', observation: 'Unexpected' }).success, false);
  assert.equal(learningWriteQuery.safeParse({ projectionVersion: '4' }).success, false);
});

test('all validation endpoints are documented from the mounted router', () => {
  const operations = registeredOperations(validationRoutes({}, async () => null));
  assert.equal(operations.length, 11);
  const paths = openApi([], operations).paths;
  assert.ok(paths['/api/v1/ideas/{ideaId}/experiments'].post.responses[201].headers.ETag);
  assert.ok(paths['/api/v1/assumptions/{assumptionId}/evidence-links/{evidenceId}'].delete.responses[204]);
  assert.ok(paths['/api/v1/experiments/{experimentId}/learnings'].post.responses[201]);
  assert.ok(paths['/api/v1/ideas/{ideaId}/learnings'].get.responses[200]);
});

test('validation rejects missing and weak versions and a relationship DELETE body before service calls', async t => {
  const app = express();
  app.use(attachRequestContext);
  app.use('/api/v1', validationRoutes({}, async () => ({})));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const experiment = base + '/experiments/' + randomUUID() + '?projectionVersion=3';
  const patch = { method: 'PATCH', body: '{}', headers: { 'Content-Type': 'application/json' } };
  assert.equal((await fetch(experiment, patch)).status, 428);
  assert.equal((await fetch(experiment, { ...patch, headers: { ...patch.headers, 'If-Match': 'W/"v1"' } })).status, 400);
  const link = base + '/assumptions/' + randomUUID() + '/evidence-links/' + randomUUID();
  assert.equal((await fetch(link, { ...patch, method: 'DELETE' })).status, 400);
});
