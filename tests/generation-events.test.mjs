import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { generationRoutes } from '../apps/api/dist/generation/routes.js';
import { streamGeneration } from '../apps/api/dist/generation/events.js';
import { SecurityError } from '../apps/api/dist/security/errors.js';
import { waitForTerminalEvent } from '../apps/web/features/workspace/generation-events.ts';

const id = '00000000-0000-4000-8000-000000000001';
const output = '00000000-0000-4000-8000-000000000002';
const headers = { Accept: 'text/event-stream', Authorization: 'Bearer fixture.owner.session' };

async function setup(t) {
  const state = { reads: 0, active: true, suppressed: false, status: 'PENDING' };
  const app = express();
  app.use(generationRoutes({ async status(principal, target) {
    state.reads++;
    if (state.suppressed || principal.localUserId !== 'owner' || target !== id) {
      throw new SecurityError('RESOURCE_NOT_FOUND');
    }
    return { id, status: state.status, outputMessageId: output, selected: true };
  } }, async req => {
    const auth = req.get('Authorization');
    if (!state.active || !auth) return null;
    return { localUserId: auth === headers.Authorization ? 'owner' : 'foreign', sessionId: 'fixture-session' };
  }, { events: true, statusOnly: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const request = (custom = headers, suffix = '/events') => fetch('http://127.0.0.1:' + server.address().port + '/generations/' + id + suffix,
    { headers: custom, signal: AbortSignal.timeout(8_000) });
  return { state, request };
}

test('SSE reauthorizes and emits ordered durable states, including terminal reconnect', async t => {
  const { request, state } = await setup(t);
  assert.equal((await request({ Accept: 'text/event-stream' })).status, 401);
  assert.equal((await request({ ...headers, Authorization: 'Bearer fixture.foreign.session' })).status, 404);
  assert.equal((await request({ ...headers, Accept: 'application/json' })).status, 406);
  assert.equal((await request({ ...headers, 'Last-Event-ID': '2' })).status, 400);
  const response = await request();
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform');
  state.status = 'RUNNING';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let stream = '';
  while (!stream.includes('"status":"RUNNING"')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    stream += decoder.decode(chunk.value, { stream: true });
  }
  state.status = 'COMPLETED';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    stream += decoder.decode(chunk.value, { stream: true });
  }
  reader.releaseLock();
  assert.deepEqual([...stream.matchAll(/"status":"([^"]+)"/g)].map(match => match[1]), ['PENDING', 'RUNNING', 'COMPLETED']);
  const reconnect = await request();
  assert.match(await reconnect.text(), /^event: generation\.completed\ndata: .*"outputMessageId":/);
});

test('suppression closes live observation and also denies an authoritative read', async t => {
  const { request, state } = await setup(t);
  const stream = await request();
  state.suppressed = true;
  state.status = 'COMPLETED';
  const frames = await stream.text();
  assert.match(frames, /event: stream\.error/);
  assert.doesNotMatch(frames, /generation\.completed|outputMessageId/);
  assert.equal((await request(headers, '')).status, 404);
  assert.equal((await request()).status, 404);
});

test('stream expiry closes real HTTP while a status read is pending and suppresses its late result', { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const initial = { id, status: 'RUNNING', selected: false };
  const app = express();
  app.get('/events', (_request, res) => streamGeneration(res, initial, () => {
    entered.resolve();
    return pending.promise;
  }, { windowMs: 250, pollMs: 1 }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/events');
  await entered.promise;
  const frames = await response.text();
  assert.match(frames, /"status":"RUNNING"/);
  assert.doesNotMatch(frames, /generation\.completed|stream\.error/);
  pending.resolve({ ...initial, status: 'COMPLETED', outputMessageId: output });
});

test('socket close stops checks and a revoked session receives no terminal data', async t => {
  const { request, state } = await setup(t);
  const disconnected = await request();
  await disconnected.body.cancel();
  const revoked = await request();
  const reads = state.reads;
  state.active = false;
  state.status = 'COMPLETED';
  const frames = await revoked.text();
  assert.match(frames, /event: stream\.error/);
  assert.doesNotMatch(frames, /generation\.completed|outputMessageId/);
  assert.equal(state.reads, reads);
});

test('stream quota limits concurrent attachments per account', async t => {
  const { request } = await setup(t);
  const active = await Promise.all(Array.from({ length: 4 }, () => request()));
  try {
    assert.ok(active.every(response => response.status === 200));
    assert.equal((await request()).status, 429);
  } finally { await Promise.all(active.map(response => response.body.cancel())); }
});

test('browser SSE parser handles fragmented frames and ignores foreign or stale observations', async () => {
  const text = ': heartbeat\n\nevent: generation.completed\ndata: ' +
    JSON.stringify({ schemaVersion: 1, generationId: id, status: 'COMPLETED', emittedAt: '2026-01-01T00:00:00Z',
      outputMessageId: output, selected: true }) + '\n\n';
  const bytes = new TextEncoder().encode(text);
  const make = () => new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  assert.equal(await waitForTerminalEvent(make(), output), false);
  assert.equal(await waitForTerminalEvent(make(), id), true);
  const missingOutput = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(text.replace(`,"outputMessageId":"${output}"`, '')));
    controller.close();
  } });
  assert.equal(await waitForTerminalEvent(missingOutput, id), false);
});

test('browser abort releases a pending stream read even if underlying cancellation hangs', { timeout: 5000 }, async () => {
  const abort = new AbortController();
  let cancellations = 0;
  const body = new ReadableStream({ cancel() { cancellations++; return new Promise(() => {}); } });
  const watching = waitForTerminalEvent(body, id, abort.signal);
  abort.abort();
  assert.equal(await watching, false);
  assert.equal(body.locked, false);
  assert.equal(cancellations, 1);
});
