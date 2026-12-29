// Opt-in HTTP integration composition. Owns disposable Docker resources and
// joins the API, dispatcher and worker through their real persistence adapters.
import assert from 'node:assert/strict';
import { execFile, execFileSync, fork, spawn } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import test from 'node:test';
import { leasedContextReader } from '../apps/worker/dist/leased-context-reader.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { Queue, createIORedisClient } from 'bullmq';
import { PrismaClient } from '../apps/api/dist/generated/prisma/client.js';
import { createSubmissionRepository } from '../apps/api/dist/submission/repository.js';
import { createSubmissionService } from '../apps/api/dist/submission/service.js';
import { memoryReviewService } from '../apps/api/dist/memory-review/service.js';
import { memoryReviewRoutes } from '../apps/api/dist/workspace/routes.js';
import { localGenerationPolicy } from '../apps/api/dist/generation/local-policy.js';
import { submissionRoutes } from '../apps/api/dist/submission/routes.js';
import { submissionOperation } from '../apps/api/dist/submission/contracts.js';
import { createGenerationRepository } from '../apps/api/dist/generation/repository.js';
import { createGenerationService } from '../apps/api/dist/generation/service.js';
import { generationRoutes } from '../apps/api/dist/generation/routes.js';
import { localConversationOperations } from '../apps/api/dist/workspace/local-conversations.js';
import { createResearchAdmission } from '../apps/api/dist/research/admission.js';
import { createResearchReads } from '../apps/api/dist/research/reads.js';
import { researchProfile } from '../apps/api/dist/research/contracts.js';
import { createResearchWorker } from '../apps/worker/dist/research-worker.js';
import { startLocalResearch } from '../apps/generation/local-research-runtime.mjs';
import { researchRoutes } from '../apps/api/dist/research/routes.js';
import { validationRoutes } from '../apps/api/dist/validation/routes.js';
import { createValidationService } from '../apps/api/dist/validation/service.js';
import { attachRequestContext } from '../apps/api/dist/security/request-context.js';
import { localConversationRoutes } from '../apps/api/dist/workspace/routes.js';
import { suppressionScopeKey } from '../apps/api/dist/security/suppression-authority.js';
import { dispatcher } from '../apps/dispatcher/dist/dispatch.js';
import { outboxRepository } from '../apps/dispatcher/dist/outbox-repository.js';
import { generationQueue } from '../apps/dispatcher/dist/generation-queue.js';
import { generationRepository } from '../apps/worker/dist/generation-repository.js';
import { generationWorker } from '../apps/worker/dist/generation-worker.js';
import { syntheticContextResponse } from '../apps/worker/dist/generation-context.js';
import { deterministicFounderProvider, founderPrompt } from '../apps/worker/dist/founder-provider.js';
import { groqFounderProvider } from '../apps/worker/dist/groq-provider.js';
import { groqFreeQuota } from '../apps/worker/dist/groq-free-quota.js';
import { freeGroqPolicy } from '../apps/worker/dist/groq-free-policy.js';
import { generationConsumer } from '../apps/worker/dist/generation-consumer.js';
import { createContextGrantIssuer, createExecutionAuthorizer } from '../apps/api/dist/generation/execution-scope.js';
import { createSuppressionLedger } from '../apps/api/dist/security/suppression-ledger.js';
import { createRuntimeRecoveryClearance } from '../apps/api/dist/privacy/runtime-recovery-clearance.js';
import { startLocalGeneration } from '../apps/generation/local-generation-runtime.mjs';
import { stopBackend } from '../scripts/development/backend-watch.mjs';

// Exercise the same executable boundaries as daily development, using only
// disposable credentials and the signed offline fixture's authority.
async function startGenerationProcesses(env, report) {
  const children = [];
  const close = async () => {
    const results = await Promise.allSettled(children.map(child => stopBackend(child)));
    assert.ok(results.every(result => result.status === 'fulfilled'), 'Generation processes must close cleanly');
  };
  try {
    for (const role of ['dispatcher', 'worker']) {
      const child = fork(`apps/${role}/dist/main.js`, [], { env: { ...process.env, ...env },
        execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      children.push(child);
      let output = '', ready = false;
      child.stdout.on('data', data => {
        output += data.toString();
        let newline;
        while ((newline = output.indexOf('\n')) !== -1) {
          const line = output.slice(0, newline);
          output = output.slice(newline + 1);
          if (JSON.parse(line).event === 'P9_DETERMINISTIC_INVOCATION') report('P9_DETERMINISTIC_INVOCATION');
        }
      });
      child.stderr.resume();
      child.on('message', message => { if (message?.type === 'ready') ready = true; });
      await until(() => {
        assert.equal(child.exitCode, null, role + ' exited before readiness');
        return ready;
      });
    }
    return { close };
  } catch (error) { await close(); throw error; }
}

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const express = require('express');
const { PrismaPg } = require('@prisma/adapter-pg');
const label = 'founders-lens.m05-e2e-run';
const database = 'founders_lens_m05_e2e_test';
const pgImage = 'docker.io/library/postgres:17.12-bookworm@sha256:40865bc877a289da75963d97d72b59633f639fc5af7a4e856bfa3714cae5b536';
const redisImage = 'docker.io/library/redis:7.4.12-bookworm@sha256:2e3eb11462c4e3759e6972678dd051d150ff54b1e60714b3c33b701260172a90';
const checksum = '19fcf7f5f144d1ff39a00a489193392e9deaa60617ebe2f42a8ee576e203032b';
const roles = { api: 'fl_m05_t02_api', worker: 'fl_m05_t02_worker', fixture: 'fl_m05_t02_fixture', dispatch: 'fl_m05_e2e_dispatcher' };
const policy = { operationType: 'generation', unit: 'synthetic_unit', reservationUnits: 1,
  quotaUnits: 5, deadlineMs: 120_000, receiptTtlMs: 120_000 };
const meteredPolicy = { ...policy, unit: 'tokens', reservationUnits: 4608,
  quotaUnits: 9216, requestsPerMinute: 1, currentTurnBytes: 1200 };
const secret = () => randomBytes(32).toString('hex');
const browserMode = process.argv.includes('--browser');
const groqCase = process.argv.includes('--p9-groq-failure') ? 'failure'
  : process.argv.includes('--p9-groq') ? 'success' : undefined;
const p9Fault = process.argv.includes('--p9-crash') ? 'crash' :
  process.argv.includes('--p9-authority-loss') ? 'authority-loss' :
  process.argv.includes('--p9-expiry') ? 'expiry' : undefined;
const edge = process.env.WORKSPACE_EDGE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browserMessage = 'Browser founder message';
const correction = 'Correction: the pilot serves clinics.';
const correctionMessage = correction + ' ' + 'x'.repeat(1200) + 'outside the bound';
const fixtureMessages = new Set(['Synthetic USER', browserMessage, correctionMessage]);

function restrictedPool(name, credentials) {
  return new Pool({ connectionString: 'postgresql://' + roles[name] + ':' + credentials[name] +
    '@127.0.0.1:55439/' + database, statement_timeout: 5000 });
}

async function loopback(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function unusedPort() {
  const server = createServer();
  const port = await loopback(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function browserJourney({ account, idea, url, token, allowed, delivered, setFake, verifyUsage, memoryReviewCase, researchCase }) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'fl-m05-browser-'));
  const children = [];
  let proxy, socket;
  function child(command, args, cwd) {
    const result = spawn(command, args, { cwd, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    result.on('error', () => {});
    children.push(result);
    return result;
  }
  try {
    const web = join(root, 'apps', 'web');
    await mkdir(web, { recursive: true });
    await cp('tsconfig.base.json', join(root, 'tsconfig.base.json'));
    for (const entry of ['app', 'features', 'package.json', 'tsconfig.json', 'next.config.ts', 'next-env.d.ts', 'app-mode.ts']) {
      await cp(join('apps', 'web', entry), join(web, entry), { recursive: true });
    }
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), linkType);
    const webDependencies = join(process.cwd(), 'apps', 'web', 'node_modules');
    if (await access(webDependencies).then(() => true, () => false)) {
      await symlink(webDependencies, join(web, 'node_modules'), linkType);
    }
    const source = await readFile('tests/fixtures/m05-workspace-browser.tsx', 'utf8');
    await writeFile(join(web, 'app', 'app', 'layout.tsx'), source.replace('__M05_FIXTURE_ACCOUNT__', account));
    if (researchCase) {
      const endpointPath = join(web, 'features', 'workspace', 'endpoints.ts');
      const before = await readFile(endpointPath, 'utf8');
      const after = before.replace("return { origin: 'http://127.0.0.1:3000', api: 'http://127.0.0.1:3001/api/v1' };",
        "const origin = typeof window === 'undefined' ? 'http://127.0.0.1' : window.location.origin;\n" +
        "    return { origin, api: origin + '/__m05/api' };");
      assert.notEqual(after, before);
      await writeFile(endpointPath, after);
    }
    const next = require.resolve('next/dist/bin/next');
    const nextPort = await unusedPort(), edgePort = await unusedPort();
    await promisify(execFile)(process.execPath, [next, 'build', '--webpack'], {
      cwd: web, windowsHide: true, timeout: 120_000, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
    });
    child(process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', String(nextPort)], web);
    let loseSubmission = true, pauseStatus = false, archived = false, deny = false, dispatchFailure;
    let nextGeneration, first = memoryReviewCase?.conversation ?? researchCase?.conversation;
    let loseResearch = Boolean(researchCase), competeWithConsent = Boolean(researchCase);
    let loseExperiment = Boolean(researchCase), browserExperimentId;
    const researchKeys = [];
    const experimentKeys = [];
    const learningRequests = [];
    let memoryListReads = 0;
    let browserMemoryId;
    const browserCorrection = 'Confirmed through browser correction';
    const competingCorrection = 'Concurrent founder correction';
    let competeWithBrowser = Boolean(memoryReviewCase);
    const browserMemoryVersions = [];
    const browserProposalVersions = [];
    const observedStreams = new Set();
    const ideaPath = '/ideas/' + idea;
    const assistantText = 'Identify the assumption that would change your decision.';
    const metadata = () => {
      const timestamp = new Date().toISOString();
      const status = archived ? 'ARCHIVED' : 'ACTIVE';
      return { idea: { id: idea, title: 'Synthetic idea', version: 1, status, createdAt: timestamp, updatedAt: timestamp },
        conversation: { id: first, ideaId: idea, title: 'Synthetic conversation', version: 1, status, proactiveResearch: false } };
    };
    const json = (res, status, data) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify(data));
    proxy = createServer(async (req, res) => {
      try {
        const origin = 'http://127.0.0.1:' + proxy.address().port;
        if (req.headers.host !== new URL(origin).host || req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, {});
        const target = new URL(req.url, origin);
        if (target.origin !== origin) return json(res, 403, {});
        if (!target.pathname.startsWith('/__m05/api/')) {
          if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, {});
          const next = await fetch('http://127.0.0.1:' + nextPort + target.pathname + target.search, { redirect: 'manual' });
          res.writeHead(next.status, { 'Content-Type': next.headers.get('content-type') ?? 'application/octet-stream' });
          return res.end(Buffer.from(await next.arrayBuffer()));
        }
        const path = target.pathname.slice('/__m05/api'.length);
        const method = req.method;
        const event = /^\/generations\/([a-f0-9-]{36})\/events$/.exec(path);
        if (event && method === 'GET' && !target.search && allowed.has(event[1])) {
          const controller = new AbortController();
          const closed = () => controller.abort();
          res.once('close', closed);
          try {
            const reply = await fetch(url + path, { signal: controller.signal,
              headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' } });
            if (reply.ok) observedStreams.add(event[1]);
            res.writeHead(reply.status, { 'Content-Type': reply.headers.get('Content-Type') ?? 'application/json' });
            if (reply.body) await pipeline(Readable.fromWeb(reply.body), res);
            else res.end();
            return;
          } finally { res.off('close', closed); }
        }
        const conversationPath = '/conversations/' + first;
        const { idea: fixtureIdea, conversation } = metadata();
        if (memoryReviewCase && method === 'GET' && !target.search) {
          if (path === ideaPath) return json(res, 200, fixtureIdea);
          if (path === conversationPath) return json(res, 200, { ...conversation, canReviewMemory: true });
        }
        if (method === 'GET' && !target.search) {
          if (archived && path === ideaPath) return json(res, 200, fixtureIdea);
          if (archived && first && path === conversationPath) return json(res, 200, conversation);
        }
        const attempt = /^\/generations\/([a-f0-9-]{36})(\/cancel)?$/.exec(path);
        const generationRead = attempt && allowed.has(attempt[1]) && !attempt[2] && method === 'GET';
        const cancellation = attempt && allowed.has(attempt[1]) && attempt[2] === '/cancel' && method === 'POST';
        const messages = path === conversationPath + '/messages';
        const correlation = path.startsWith(conversationPath + '/submissions/') &&
          /^[a-f0-9-]{36}$/.test(path.slice((conversationPath + '/submissions/').length));
        const regeneration = path === conversationPath + '/regenerations' && method === 'POST';
        const collection = path === ideaPath + '/conversations';
        const create = collection && !first && method === 'POST';
        const workspaceRead = method === 'GET' && (path === ideaPath || collection || (first && path === conversationPath));
        const memoryList = memoryReviewCase && method === 'GET' && path === ideaPath + '/memory-proposals';
        const approvedMemories = memoryReviewCase && method === 'GET' && path === ideaPath + '/memory';
        const memoryHistory = browserMemoryId && method === 'GET' && path === '/memory/' + browserMemoryId + '/revisions';
        const memoryChange = browserMemoryId && method === 'PATCH' && path === '/memory/' + browserMemoryId;
        const memoryDecision = memoryReviewCase && method === 'POST' &&
          path === '/memory-proposals/' + memoryReviewCase.proposal + '/accept';
        const researchSubmit = researchCase && method === 'POST' && path === ideaPath + '/research-jobs';
        const researchRead = researchCase && method === 'GET' &&
          [ideaPath + '/research-jobs', ideaPath + '/evidence'].includes(path);
        const consent = researchCase && method === 'PATCH' && path === conversationPath;
        const validation = researchCase && (path === ideaPath + '/assumptions' || path === ideaPath + '/experiments' ||
          path === ideaPath + '/learnings' || /^\/(?:assumptions|experiments)\/[a-f0-9-]{36}(?:\/(?:evidence-links|learnings))?$/.test(path));
        if (!(workspaceRead || create || generationRead || cancellation || (messages && ['GET', 'POST'].includes(method)) ||
          (correlation && method === 'GET') || regeneration || memoryList || memoryDecision || approvedMemories || memoryHistory ||
          memoryChange || researchSubmit || researchRead || consent || validation) ||
          [...target.searchParams.keys()].some(key => !(messages && method === 'GET' && key === 'cursor') &&
            !(validation && key === 'projectionVersion') && !((researchRead || validation) && key === 'cursor'))) return json(res, 404, {});
        if (deny) return json(res, 404, { error: { code: 'NOT_FOUND' } });
        if (memoryList) memoryListReads++;
        if (pauseStatus && generationRead) {
          res.setHeader('Retry-After', '90');
          return json(res, 429, { error: { code: 'RATE_LIMITED' } });
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 128 * 1024) return json(res, 413, {});
          chunks.push(chunk);
        }
        if (memoryDecision && Buffer.concat(chunks).toString() !== '{}') return json(res, 400, {});
        const memoryBody = memoryChange ? Buffer.concat(chunks).toString() : undefined;
        if (memoryChange && ![JSON.stringify({ text: browserCorrection }), '{"status":"REMOVED"}'].includes(memoryBody)) {
          return json(res, 400, {});
        }
        if (memoryChange) browserMemoryVersions.push(req.headers['if-match']);
        if (memoryDecision) browserProposalVersions.push(req.headers['if-match']);
        if (memoryChange && competeWithBrowser) {
          competeWithBrowser = false;
          const competing = await fetch(url + path, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token,
            'If-Match': req.headers['if-match'], 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: competingCorrection }), redirect: 'error' });
          assert.equal(competing.status, 200);
          await competing.body?.cancel();
        }
        if (consent && competeWithConsent) {
          competeWithConsent = false;
          const competing = await fetch(url + path, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token,
            'If-Match': req.headers['if-match'], 'Content-Type': 'application/json' },
          body: JSON.stringify({ proactiveResearch: true }), redirect: 'error' });
          assert.equal(competing.status, 200);
          await competing.body?.cancel();
        }
        const reply = await fetch(url + path + target.search, { method,
          headers: { Authorization: 'Bearer ' + token,
            ...(req.headers['idempotency-key'] && { 'Idempotency-Key': req.headers['idempotency-key'] }),
            ...((memoryDecision || memoryChange || consent || (validation && method === 'PATCH')) && { 'If-Match': req.headers['if-match'] }),
            ...(length && { 'Content-Type': 'application/json' }) },
          body: length ? Buffer.concat(chunks) : undefined, redirect: 'error' });
        const data = await reply.json();
        if (researchCase && method === 'GET' && path === conversationPath && reply.status === 200) {
          return json(res, 200, { ...data, canResearch: true, canUpdateResearchConsent: true, canValidate: true });
        }
        if (researchSubmit) {
          researchKeys.push(req.headers['idempotency-key']);
          if (loseResearch && reply.status === 202) {
            loseResearch = false;
            return json(res, 503, { error: { code: 'FIXTURE_LOST_ACKNOWLEDGEMENT' } });
          }
        }
        if (validation && method === 'POST' && path === ideaPath + '/experiments') {
          experimentKeys.push(req.headers['idempotency-key']);
          if (reply.status === 201) browserExperimentId = data.id;
          if (loseExperiment && reply.status === 201) {
            loseExperiment = false;
            return json(res, 503, { error: { code: 'FIXTURE_LOST_ACKNOWLEDGEMENT' } });
          }
        }
        if (validation && method === 'POST' && path.endsWith('/learnings')) {
          learningRequests.push({ key: req.headers['idempotency-key'], body: Buffer.concat(chunks).toString(), path, id: data.id });
          if (learningRequests.length <= 2 && reply.status === 201) {
            return json(res, 503, { error: { code: 'FIXTURE_LOST_ACKNOWLEDGEMENT' } });
          }
        }
        if (memoryDecision && reply.status === 200) browserMemoryId = data.id;
        if (memoryChange && memoryBody === '{"status":"REMOVED"}' && reply.status === 200) {
          return json(res, 503, { error: { code: 'DEPENDENCY_UNAVAILABLE' } });
        }
        if (create && reply.status === 201) {
          assert.equal(data.ideaId, idea);
          first = data.id;
        }
        if (collection && method === 'GET' && reply.status === 200) {
          return json(res, 200, { ...data, canCreate: reply.headers.get('X-Workspace-Conversation-Creation') === 'enabled' });
        }
        if (reply.status === 202 && ((messages && method === 'POST') || regeneration)) {
          nextGeneration = messages ? data.generationId : data.id;
          allowed.add(nextGeneration);
          if (messages && loseSubmission) {
            loseSubmission = false;
            return json(res, 500, { error: { code: 'FIXTURE_LOST_ACKNOWLEDGEMENT' } });
          }
        }
        if (reply.headers.has('Retry-After')) res.setHeader('Retry-After', reply.headers.get('Retry-After'));
        return json(res, reply.status, data);
      } catch {
        if (res.headersSent || res.destroyed) return res.destroy();
        return json(res, 503, { error: { code: 'DEPENDENCY_UNAVAILABLE' } });
      }
    });
    const port = await loopback(proxy);
    const origin = 'http://127.0.0.1:' + port;
    await until(async () => (await fetch('http://127.0.0.1:' + nextPort).catch(() => null))?.ok);
    const chromium = Boolean(memoryReviewCase || researchCase);
    const executable = chromium ? (await import('playwright')).chromium.executablePath() : edge;
    child(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      ...(chromium ? ['--no-sandbox'] : []),
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + edgePort,
      '--user-data-dir=' + join(root, 'profile'), 'about:blank']);
    const endpoint = await until(async () => {
      try { return (await (await fetch('http://127.0.0.1:' + edgePort + '/json/list')).json())
        .find(page => page.type === 'page')?.webSocketDebuggerUrl; }
      catch { return false; }
    });
    assert.equal(new URL(endpoint).hostname, '127.0.0.1');
    socket = new WebSocket(endpoint);
    await once(socket, 'open');
    const workspaceErrors = [];
    socket.addEventListener('message', event => {
      const { method, params } = JSON.parse(event.data);
      if (method === 'Runtime.exceptionThrown') workspaceErrors.push('Uncaught browser exception');
      if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type) &&
        params.args.some(arg => typeof arg.value === 'string' && /same key|hydration|did not match/i.test(arg.value))) {
        workspaceErrors.push('React key or hydration diagnostic');
      }
    });
    let sequence = 0;
    async function cdp(method, params = {}) {
      const id = ++sequence, result = Promise.withResolvers();
      const timeout = setTimeout(() => result.reject(new Error('Browser command timed out: ' + method)), 6000);
      const receive = event => {
        const data = JSON.parse(event.data);
        if (data.id !== id) return;
        if (data.error) result.reject(new Error(method));
        else result.resolve(data.result);
      };
      socket.addEventListener('message', receive);
      try { socket.send(JSON.stringify({ id, method, params })); return await result.promise; }
      finally { clearTimeout(timeout); socket.removeEventListener('message', receive); }
    }
    async function evaluate(expression) {
      const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error('Browser assertion could not evaluate');
      return result.result.value;
    }
    const text = value => browserWait(() => evaluate('document.body.innerText.includes(' + JSON.stringify(value) + ')'), value);
    async function browserWait(check, label) {
      for (let attempt = 0; attempt < 160; attempt++) {
        try { const result = await check(); if (result) return result; }
        catch { /* Navigation can briefly replace the execution context. */ }
        await sleep(125);
      }
      const page = await evaluate('document.querySelector("main")?.innerText ?? document.body.innerText');
      throw new Error('Browser did not reach: ' + label + '. View: ' + page.slice(researchCase ? -1000 : 0, researchCase ? undefined : 500));
    }
    async function press(name, buttons = 'button') {
      if (['Think', 'Research', 'Assumptions', 'Memory', 'Experiments', 'Learnings'].includes(name)) {
        await browserWait(() => evaluate('Boolean(document.querySelector("#idea-navigation"))'), 'workspace navigation');
        if (await evaluate('document.querySelector("#idea-navigation").getClientRects().length === 0')) {
          await press('Workspace menu');
        }
      }
      const selector = '[...document.querySelectorAll(' + JSON.stringify(buttons) +
        ')].find(b=>(b.getAttribute("aria-label") ?? b.textContent.trim())===' + JSON.stringify(name) + '&&!b.disabled&&b.getClientRects().length)';
      await browserWait(() => evaluate('Boolean(' + selector + ')'), name);
      await evaluate(selector + '.focus()');
      assert.equal(await evaluate('(document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim())'), name);
      const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...space, text: ' ', unmodifiedText: ' ' });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
    }
    await cdp('Page.bringToFront');
    await cdp('Runtime.enable');
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 720, deviceScaleFactor: 1, mobile: true });
    async function captureWorkspace(label, selector) {
      const directory = process.env.FL_WORKSPACE_SCREENSHOTS;
      if (!directory) return;
      await mkdir(directory, { recursive: true });
      for (const [device, width, height] of [['desktop', 1440, 900], ['mobile', 375, 720]]) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: device === 'mobile' });
        await evaluate(`document.querySelector('#workspace-think') ? window.scrollTo(0, 0) :
          document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'start'})`);
        await cdp('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, label + ' ' + device + ' overflow');
        const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await writeFile(join(directory, label + '-' + device + '.png'), Buffer.from(shot.data, 'base64'));
      }
    }
    if (researchCase) {
      await cdp('Page.navigate', { url: origin + '/app/ideas/' + idea + '/conversations/' + first });
      await browserWait(() => evaluate("Boolean(document.querySelector('summary[aria-label=\"Conversation settings\"]'))"), 'conversation settings');
      assert.equal(await evaluate('document.querySelectorAll("#workspace-think").length'), 1);
      assert.equal(await evaluate('document.querySelectorAll("[aria-label=Research]").length'), 1);
      assert.equal(await evaluate('document.querySelector("[aria-label=Research]").getClientRects().length'), 0);
      await press('Conversation settings', 'summary');
      await text('Proactive research Off');
      await press('Turn proactive research on');
      await text('Consent changed.');
      await press('Check current setting');
      await text('Proactive research On');
      await press('Turn proactive research off');
      await text('Proactive research Off');
      await browserWait(() => evaluate(`(() => {
        const button = [...document.querySelectorAll('[aria-label="Proactive research"] button')]
          .find(item => item.textContent.trim() === 'Turn proactive research on' && !item.disabled);
        if (!button) return false;
        button.focus();
        return document.activeElement === button;
      })()`), 'focus the confirmed consent control');
      const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...escape });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...escape });
      assert.equal(await evaluate('document.activeElement.matches("details > summary") && document.activeElement.getAttribute("aria-label") === "Conversation settings"'), true);
      await press('Research');
      await text('No research requests yet.');
      await captureWorkspace('research-empty', '[aria-label="Research"]');
      await press('New research request', 'summary');
      await evaluate(`(() => {
        const field = document.querySelector('#research-question');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Browser synthetic research');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await press('Request research');
      await text('Acceptance could not be confirmed');
      await press('Think');
      await browserWait(() => evaluate('document.querySelector("#workspace-research")?.hidden === true'),
        'Think hides the research view');
      await press('Research');
      await press('Retry same request');
      await text('Research request accepted.');
      await text('Synthetic test finding');
      await evaluate(`document.querySelector('[aria-label="Research requests"] li button').click()`);
      await text('Synthetic evidence · not a verified source');
      await captureWorkspace('research', '[aria-label="Research"]');
      assert.equal(researchKeys.length, 2);
      assert.ok(researchKeys[0] && researchKeys[0] === researchKeys[1]);
      const documentStart = await evaluate('performance.timeOrigin');
      await cdp('Page.reload');
      await browserWait(async () => (await evaluate('performance.timeOrigin')) !== documentStart, 'research page reload');
      await press('Conversation settings', 'summary');
      await text('Proactive research Off');
      await press('Conversation settings', 'summary');
      await press('Research');
      await text('Browser synthetic research');
      await text('Synthetic test finding');
      await press('Assumptions');
      const fill = (label, value) => evaluate(`(() => {
        const field = [...document.querySelectorAll('label')].find(el => el.textContent.trim() === ${JSON.stringify(label)})?.control;
        const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await browserWait(() => evaluate('Boolean(document.querySelector("#validation-assumption"))'), 'assumption form');
      await press('New assumption', 'summary');
      await fill('Assumption', 'Browser founder assumption');
      await press('Save proposed assumption');
      await text('Evidence for Browser founder assumption');
      await evaluate(`(() => {
        const field = [...document.querySelectorAll('select')].find(el => el.options[0]?.textContent === 'Select evidence');
        field.value = field.options[1].value;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await press('Associate evidence');
      await text('Supports ·');
      await researchCase.addNewerEvidence();
      await press('Refresh validation records');
      await text('Linked evidence is outside this page or unavailable.');
      await press('Older evidence', '[aria-label="Assumption evidence"] button');
      await text('Synthetic test finding · Supports');
      await captureWorkspace('assumptions', '[aria-label="Business validation"]');
      await press('Experiments');
      await text('No experiments saved.');
      await captureWorkspace('experiments-empty', '[aria-label="Business validation"]');
      await press('Design an experiment', 'summary');
      await evaluate(`(() => {
        const field = [...document.querySelectorAll('select')].find(el => el.options[0]?.textContent === 'No assumption selected');
        field.value = field.options[1].value;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await fill('Experiment title', 'Browser experiment label');
      await fill('Hypothesis', 'Browser independent hypothesis');
      await fill('Method', 'Browser experiment method');
      await fill('Success criteria (optional)', 'Browser criteria');
      await press('Save suggested experiment');
      await press('Retry same experiment request');
      await browserWait(() => evaluate('document.body.innerText.includes("Saved.")'), 'experiment replay');
      assert.equal(experimentKeys.length, 2);
      assert.ok(experimentKeys[0] && experimentKeys[0] === experimentKeys[1]);
      await press('Confirm experiment');
      await text('Planned');
      await press('Record learning');
      await text('Experiment Browser experiment label');
      await fill('Observation (optional)', 'Three founders returned.');
      await fill('Interpretation', 'Follow up with a larger group.');
      await evaluate(`document.querySelector('[aria-label="Business validation"] fieldset input[type="checkbox"]').click()`);
      await press('Newest evidence', '[aria-label="Business validation"] form nav button');
      await text('Fixture evidence on the newer page');
      assert.match(await evaluate(`document.querySelector('[aria-label="Selected evidence for learning"]').innerText`), /Synthetic test finding/);
      await press('Save learning');
      await text('The result could not be confirmed.');
      await press('Think');
      await press('Experiments');
      await press('Retry same learning request');
      await text('The result could not be confirmed.');
      assert.equal(learningRequests.length, 2);
      assert.ok(learningRequests[0].key && learningRequests[0].id);
      assert.deepEqual(learningRequests[1], learningRequests[0]);
      await press('Learnings');
      await text('Three founders returned.');
      await text('Follow up with a larger group.');
      await press('Experiments');
      await press('Edit experiment');
      await fill('Edited title', 'Browser stale label');
      assert.ok(browserExperimentId);
      const competitor = await fetch(url + '/experiments/' + browserExperimentId + '?projectionVersion=3', {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'If-Match': '"v2"', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Browser competing label' }), redirect: 'error'
      });
      assert.equal(competitor.status, 200);
      assert.equal((await competitor.json()).version, 3);
      await press('Save experiment edits');
      await text('This item changed.');
      await text('Browser competing label');
      const validationDocument = await evaluate('performance.timeOrigin');
      await cdp('Page.reload');
      await browserWait(async () => (await evaluate('performance.timeOrigin')) !== validationDocument, 'validation page reload');
      await press('Experiments');
      await text('Browser competing label');
      await text('Browser independent hypothesis');
      await text('Browser experiment method');
      await text('Browser criteria');
      await text('Browser founder assumption');
      await captureWorkspace('experiments', '[aria-label="Business validation"]');
      await press('Learnings');
      await text('Three founders returned.');
      await text('Follow up with a larger group.');
      await captureWorkspace('learning', '[aria-label="Business validation"]');
      await press('Assumptions');
      await text('Browser founder assumption');
      await press('Review evidence');
      await text('Supports ·');
      assert.equal(experimentKeys.length, 2, 'Reload reconciles through reads without submitting another experiment');
      assert.equal(learningRequests.length, 2, 'Reload reads learning without resubmitting it');
      assert.equal(await evaluate(`document.body.innerText.includes('Retry same learning request')`), false);
      assert.deepEqual(workspaceErrors, []);
      return;
    }
    if (memoryReviewCase) {
      const buttonExists = name => evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()===' +
        JSON.stringify(name) + ')');
      const fillText = (selector, value) => evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      const compete = async (version, correctedText) => {
        const reply = await fetch(url + '/memory/' + browserMemoryId, { method: 'PATCH',
          headers: { Authorization: 'Bearer ' + token, 'If-Match': '"v' + version + '"', 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: correctedText }), redirect: 'error', signal: AbortSignal.timeout(5000) });
        assert.equal(reply.status, 200);
        assert.equal((await reply.json()).version, version + 1);
      };
      await cdp('Page.navigate', { url: origin + '/app/ideas/' + idea + '/conversations/' + first });
      await press('Memory');
      await text(memoryReviewCase.text);
      await captureWorkspace('memory', '[aria-label="Memory review"]');
      await text('Source conversation');
      await press('Edit and approve');
      await fillText('[aria-label="Memory review"] textarea', 'Old proposal draft');
      const beforeProposalRefresh = await memoryReviewCase.snapshot();
      await memoryReviewCase.advanceProposal();
      await press('Refresh proposals');
      await text('This proposal changed. Review the current version before editing again.');
      assert.equal(await buttonExists('Approve edited text'), false);
      assert.deepEqual(browserProposalVersions, []);
      assert.deepEqual(await memoryReviewCase.snapshot(), beforeProposalRefresh);
      await press('Approve');
      await text('Memory approved.');
      assert.deepEqual(browserProposalVersions, ['"v2"']);
      const targetGone = `(() => {
        const proposals = document.querySelector('[aria-label="Memory review"]');
        return proposals && !proposals.innerText.includes(${JSON.stringify(memoryReviewCase.text)});
      })()`;
      await browserWait(() => evaluate(targetGone), 'completed proposal leaves the pending list');
      const readsBeforeReload = memoryListReads;
      await cdp('Page.reload');
      await press('Memory');
      await browserWait(() => memoryListReads > readsBeforeReload, 'fresh proposal GET after reload');
      await text(memoryReviewCase.remainingText);
      assert.equal(await evaluate(targetGone), true);
      await text(memoryReviewCase.text);
      async function openCorrection() {
        await press('Correct memory');
        await fillText('[aria-label="Approved memory"] textarea', browserCorrection);
      }
      await openCorrection();
      const refreshedCorrection = 'Correction committed while the draft was open';
      await compete(1, refreshedCorrection);
      const beforeCorrectionRefresh = await memoryReviewCase.snapshot();
      await press('Refresh approved memory');
      await text(refreshedCorrection);
      await text('This memory changed. Review the current version before starting again.');
      assert.equal(await buttonExists('Save correction'), false);
      assert.deepEqual(browserMemoryVersions, []);
      assert.deepEqual(await memoryReviewCase.snapshot(), beforeCorrectionRefresh);
      await openCorrection();
      await press('Save correction');
      await text('The memory could not be changed. Review the current version.');
      await text(competingCorrection);
      await openCorrection();
      await press('Save correction');
      await text('Memory correction saved.');
      await text(browserCorrection);
      assert.deepEqual(browserMemoryVersions, ['"v2"', '"v3"']);
      await press('View revisions');
      await text('Founder correction');
      await press('Close revisions');
      await press('Remove memory');
      const refreshedRemoval = 'Correction committed while removal was open';
      await compete(4, refreshedRemoval);
      const beforeRemovalRefresh = await memoryReviewCase.snapshot();
      await press('Refresh approved memory');
      await text(refreshedRemoval);
      await text('This memory changed. Review the current version before starting again.');
      assert.equal(await buttonExists('Confirm removal'), false);
      assert.deepEqual(browserMemoryVersions, ['"v2"', '"v3"']);
      assert.deepEqual(await memoryReviewCase.snapshot(), beforeRemovalRefresh);
      await press('Remove memory');
      await press('Confirm removal');
      await text('The change could not be confirmed.');
      assert.deepEqual(browserMemoryVersions, ['"v2"', '"v3"', '"v5"']);
      await press('View last changed memory history');
      await text('Removed by founder');
      await cdp('Page.reload');
      await press('Memory');
      await text('Approved memory');
      await browserWait(() => evaluate(`(() => {
        const active = document.querySelector('[aria-label="Approved memory"]');
        return active?.querySelector('article') && !active.innerText.includes(${JSON.stringify(browserCorrection)});
      })()`), 'removed correction stays outside active memory after reload');
      assert.deepEqual(workspaceErrors, []);
      return;
    }
    await cdp('Page.navigate', { url: origin + '/app/ideas/' + idea + '/think' });
    await text('Synthetic idea');
    await press('Create conversation');
    await browserWait(() => first && evaluate('location.pathname.endsWith(' + JSON.stringify('/conversations/' + first) + ')'), 'created conversation');
    await text('No saved messages.');
    await evaluate(`(() => {
      const field = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(browserMessage)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press('Send message');
    await text('Acceptance is unknown.');
    pauseStatus = true;
    await press('Check Again');
    await text('Status observation paused.');
    assert.equal(await evaluate('document.body.innerText.includes(' + JSON.stringify(assistantText) + ')'), false);
    pauseStatus = false;
    await cdp('Page.reload');
    await text('Generation pending.');
    const accepted = nextGeneration;
    await browserWait(() => observedStreams.has(accepted), 'browser SSE connection');
    const eventUrl = url + '/generations/' + accepted + '/events';
    const eventHeaders = { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' };
    const observe = () => fetch(eventUrl, { headers: eventHeaders, signal: AbortSignal.timeout(15_000) });
    const live = await observe();
    assert.equal(live.status, 200);
    assert.match(live.headers.get('content-type'), /^text\/event-stream/);
    await delivered(accepted);
    const frames = await live.text();
    assert.match(frames, /event: generation\.status[^]*"status":"PENDING"[^]*event: generation\.completed/);
    const reconnect = await observe();
    assert.match(await reconnect.text(), /^event: generation\.completed/);
    await text(assistantText);
    await captureWorkspace('think', '[aria-label="Messages"]');
    await verifyUsage(accepted, first);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    let release, entered;
    const running = new Promise(resolve => { entered = resolve; });
    setFake(() => new Promise(resolve => { release = resolve; entered(); }));
    await press('Regenerate');
    const replacement = await browserWait(() => nextGeneration !== accepted && nextGeneration, 'regeneration acceptance');
    void delivered(replacement).catch(error => { dispatchFailure = error; });
    await Promise.race([running, sleep(4000).then(() => { throw dispatchFailure ?? new Error('Replacement did not start'); })]);
    await text(assistantText);
    try {
      await press('Stop');
      await text('Cancellation requested.');
    } finally { release('Uncommitted replacement'); }
    await text('Generation cancelled.');
    await text(assistantText);
    assert.equal(await evaluate('document.body.innerText.includes("Uncommitted replacement")'), false);
    archived = true;
    await cdp('Page.reload');
    await text('Archived (read only)');
    await text(assistantText);
    assert.equal(await evaluate('Boolean(document.querySelector("textarea"))'), false);
    deny = true;
    await cdp('Page.reload');
    await text('This workspace item is unavailable.');
    assert.equal(await evaluate('document.body.innerText.includes(' + JSON.stringify(assistantText) + ')'), false);
  } finally {
    socket?.close();
    proxy?.closeAllConnections();
    if (proxy) await new Promise(resolve => proxy.close(resolve));
    for (const process of children.reverse()) {
      if (process.exitCode === null && process.signalCode === null) {
        const finished = once(process, 'exit').catch(() => {});
        process.kill();
        await finished;
      }
    }
    const owned = await realpath(root);
    assert.equal(dirname(owned), temp);
    assert.match(basename(owned), /^fl-m05-browser-[a-zA-Z0-9]+$/);
    await rm(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function docker(args, input) {
  try {
    return execFileSync('docker', args, { input, encoding: 'utf8', windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch { throw new Error('Isolated Docker operation failed: ' + args[0]); }
}

function inspect(id, run, resource, binding, image) {
  const shape = '{{.Id}}|{{.Name}}|{{.Config.Image}}|{{json .Config.Labels}}|{{json .HostConfig.PortBindings}}|{{json .Mounts}}';
  const [actual, name, actualImage, labels, ports, mounts] = docker(['inspect', '--format', shape, id]).split('|');
  assert.deepEqual([actual, name, actualImage, JSON.parse(labels)[label], JSON.parse(ports), JSON.parse(mounts)],
    [id, '/m05-e2e-' + run + '-' + resource, image, run, binding, []]);
}

async function until(check) {
  for (let n = 0; n < 80; n++) {
    const result = await check();
    if (result) return result;
    await sleep(100);
  }
  throw new Error('Timed out waiting for isolated integration state');
}

async function verifyResearchInvocationBoundary(admin, password, account, idea) {
  const job = randomUUID();
  const { rows: [binding] } = await admin.query(`SELECT system_identifier::text || ':' || d.oid::text AS target,
    clock_timestamp() + interval '30 seconds' AS clearance FROM pg_control_system(), pg_database d
    WHERE d.datname = current_database()`);
  await admin.query(`INSERT INTO public."ResearchJob"
    (id,"ideaId",query,"dedupeKey",budget,status,"leaseEpoch","leaseClaimant","leaseUntil","deadlineAt")
    VALUES ($1,$2,'Synthetic test','fixture','{}','RUNNING',1,'fixture-claimant',
      clock_timestamp()+interval '30 seconds',clock_timestamp()+interval '30 seconds')`, [job, idea]);
  const worker = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_research_worker', password,
    max: 2, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
  const args = [account, idea, job, 'fixture-claimant', 1, binding.target, binding.clearance];
  const authorize = 'SELECT m07_research.authorize_invocation($1,$2,$3,$4,$5,$6,$7) AS accepted';
  const observe = 'SELECT m07_research.observe_usage($1,$2,$3,$4,$5,$6,$7,$8) AS accepted';
  try {
    assert.equal((await worker.query(authorize, args)).rows[0].accepted, false);
    await admin.query(`INSERT INTO public."UsageLedger"
      (id,"accountId","operationType",provider,"reservationId","reservedUnits","measuredUnits",unit,"reconciliationKey")
      VALUES ($1,$2,'RESEARCH','synthetic-search-v1',$3,1,0,'SEARCH',$4)`,
    [randomUUID(), account, job, 'research-v1:' + job]);
    await admin.query('UPDATE public."UsageLedger" SET "reservedUnits"=2 WHERE "reservationId"=$1', [job]);
    assert.equal((await worker.query(authorize, args)).rows[0].accepted, false);
    await admin.query('UPDATE public."UsageLedger" SET "reservedUnits"=1 WHERE "reservationId"=$1', [job]);
    assert.equal((await worker.query(authorize, [...args.slice(0, 6), new Date(0)])).rows[0].accepted, false);
    const first = await worker.connect();
    const second = await worker.connect();
    try {
      const { rows: [backend] } = await second.query('SELECT pg_backend_pid() AS pid');
      await first.query('BEGIN');
      assert.equal((await first.query(authorize, args)).rows[0].accepted, true);
      const competing = second.query(authorize, args).then(result => result.rows[0].accepted, error => error);
      try {
        await until(async () => (await admin.query('SELECT cardinality(pg_blocking_pids($1)) AS count',
          [backend.pid])).rows[0].count > 0);
        await first.query('COMMIT');
        assert.equal(await competing, false);
      } finally {
        await first.query('ROLLBACK');
        await competing;
      }
    } finally {
      second.release();
      first.release();
    }
    await assert.rejects(worker.query('DELETE FROM public."ResearchProviderInvocation"'), { code: '42501' });
    await assert.rejects(worker.query('UPDATE public."ResearchProviderInvocation" SET "measuredUnits"=1'), { code: '42501' });
    assert.equal((await worker.query(observe, [...args, 1])).rows[0].accepted, true);
    assert.equal((await worker.query(observe, [...args, 1])).rows[0].accepted, true);
    assert.equal((await worker.query(observe, [...args, 0])).rows[0].accepted, false);
    const { rows: [receipt] } = await admin.query(`SELECT "measuredUnits", "observedAt">="authorizedAt" AS ordered
      FROM public."ResearchProviderInvocation" WHERE "researchJobId"=$1`, [job]);
    assert.deepEqual(receipt, { measuredUnits: 1, ordered: true });
    const publish = 'SELECT m07_research.publish_job($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) AS accepted';
    const findings = JSON.stringify([{ finding: 'A synthetic finding.', limitations: 'Test only.' }]);
    const publication = [...args, 'succeeded', findings];
    assert.equal((await worker.query(publish, [...args, 'succeeded', JSON.stringify([{ finding: 'Missing limitations' }])]))
      .rows[0].accepted, false);
    assert.equal((await worker.query(publish, [...publication.slice(0, 4), 2, ...publication.slice(5)])).rows[0].accepted,
      false);
    const attempt = await worker.connect();
    try {
      await attempt.query('BEGIN');
      assert.equal((await attempt.query(publish, publication)).rows[0].accepted, true);
    } finally {
      await attempt.query('ROLLBACK');
      attempt.release();
    }
    assert.equal((await admin.query('SELECT id FROM public."EvidenceRecord" WHERE "researchJobId"=$1', [job])).rowCount, 0);
    assert.equal((await admin.query('SELECT "reservationState" AS state FROM public."UsageLedger" WHERE "reservationId"=$1',
      [job])).rows[0].state, 'RESERVED');
    assert.equal((await admin.query('SELECT "measuredUnits" FROM public."ResearchProviderInvocation" WHERE "researchJobId"=$1',
      [job])).rows[0].measuredUnits, 1);
    assert.equal((await worker.query(publish, publication)).rows[0].accepted, true);
    assert.equal((await worker.query(publish, publication)).rows[0].accepted, false);
    const { rows: [published] } = await admin.query(`SELECT j.status, u."reservationState", e.origin, e.trust
      FROM public."ResearchJob" j JOIN public."UsageLedger" u ON u."reservationId"=j.id
      JOIN public."EvidenceRecord" e ON e."researchJobId"=j.id WHERE j.id=$1`, [job]);
    assert.deepEqual(published, { status: 'SUCCEEDED', reservationState: 'SETTLED', origin: 'SYNTHETIC', trust: 'UNASSESSED' });
    for (const [state, reservation, errorCode] of [
      ['unused', 'RELEASED', 'EXECUTION_EXHAUSTED'],
      ['uncertain', 'RESERVED', 'PROVIDER_OUTCOME_UNKNOWN'],
      ['measured', 'SETTLED', 'PUBLICATION_UNAVAILABLE'],
      ['suppressed', 'SETTLED', 'SCOPE_UNAVAILABLE']
    ]) {
      const expiredJob = randomUUID();
      await admin.query(`INSERT INTO public."ResearchJob"
        (id,"ideaId",query,"dedupeKey",budget,status,"leaseEpoch","leaseClaimant","leaseUntil","deadlineAt")
        VALUES ($1,$2,'Synthetic recovery',$3,'{"profile":"synthetic-search-v1"}','RUNNING',1,
          'fixture-claimant',clock_timestamp()+interval '30 seconds',clock_timestamp()+interval '30 seconds')`,
      [expiredJob, idea, state]);
      await admin.query(`INSERT INTO public."UsageLedger"
        (id,"accountId","operationType",provider,"reservationId","reservedUnits","measuredUnits",unit,"reconciliationKey")
        VALUES ($1,$2,'RESEARCH','synthetic-search-v1',$3,1,0,'SEARCH',$4)`,
      [randomUUID(), account, expiredJob, 'research-v1:' + expiredJob]);
      const expiredArgs = [account, idea, expiredJob, ...args.slice(3)];
      if (state === 'uncertain') {
        let syntheticCalls = 0;
        const lostAck = createResearchWorker({
          claim: async () => ({ accountId: account, ideaId: idea, jobId: expiredJob, claimant: 'fixture-claimant',
            epoch: 1, expiresAt: binding.clearance.getTime() }),
          authorizeInvocation: async () => {
            assert.equal((await worker.query(authorize, expiredArgs)).rows[0].accepted, true);
            throw new Error('Lost committed dispatch acknowledgement');
          },
          observeUsage: async () => assert.fail('Unexpected usage observation'),
          publish: async () => assert.fail('Unexpected evidence publication')
        }, async () => { syntheticCalls++; return { measuredUnits: 1, result: [] }; });
        await assert.rejects(lostAck(expiredJob, new AbortController().signal), /Lost committed dispatch acknowledgement/);
        assert.equal(syntheticCalls, 0);
      } else if (state === 'measured' || state === 'suppressed') {
        assert.equal((await worker.query(authorize, expiredArgs)).rows[0].accepted, true);
        assert.equal((await worker.query(observe, [...expiredArgs, 1])).rows[0].accepted, true);
      }
      const deletion = state === 'suppressed' ? randomUUID() : null;
      if (deletion) {
        await admin.query(`INSERT INTO public."DataOperation"
          (id,"accountId","ideaId",kind,"deadlineAt","clerkInstanceId","ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
          SELECT $1::uuid,id,$2,'DELETE_IDEA',clock_timestamp()+interval '120 seconds',"clerkInstanceId","subjectKey",
            $1::uuid::text,'DELETION_REQUESTED','synthetic' FROM public."UserAccount" WHERE id=$3`, [deletion, idea, account]);
        assert.equal((await worker.query(publish, [...expiredArgs, 'succeeded', findings])).rows[0].accepted, false);
      }
      await admin.query(`UPDATE public."ResearchJob" SET "leaseUntil"=clock_timestamp()-interval '1 second',
        "deadlineAt"=clock_timestamp()-interval '1 second' WHERE id=$1`, [expiredJob]);
      const recover = 'SELECT m07_research.recover_job($1,$2,$3,$4) AS recovered';
      const recoverArgs = [account, expiredJob, binding.target, binding.clearance];
      if (state === 'measured') {
        const snapshot = async () => (await admin.query(`SELECT to_jsonb(j) AS job,to_jsonb(u) AS reservation,
          to_jsonb(r) AS receipt,(SELECT count(*) FROM public."EvidenceRecord" WHERE "researchJobId"=j.id) AS evidence
          FROM public."ResearchJob" j JOIN public."UsageLedger" u ON u."reservationId"=j.id
          JOIN public."ResearchProviderInvocation" r ON r."researchJobId"=j.id WHERE j.id=$1`, [expiredJob])).rows;
        const before = await snapshot();
        // The first lock exercises the post-scope check. The ledger lock lets
        // recovery reach settlement and exercises rollback at the final check.
        for (const [table, column, id] of [['UserAccount', 'id', account], ['UsageLedger', 'reservationId', expiredJob]]) {
          const lock = await admin.connect();
          const contender = await worker.connect();
          let pending;
          try {
            const { rows: [{ pid }] } = await contender.query('SELECT pg_backend_pid() AS pid');
            await lock.query('BEGIN');
            await lock.query(`SELECT id FROM public."${table}" WHERE "${column}"=$1 FOR UPDATE`, [id]);
            const { rows: [{ expiry }] } = await lock.query("SELECT clock_timestamp()+interval '800 milliseconds' AS expiry");
            pending = contender.query(recover, [...recoverArgs.slice(0, 3), expiry]);
            void pending.catch(() => {});
            await until(async () => (await lock.query('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid])).rows[0].blocked);
            await lock.query('SELECT pg_sleep(greatest(0,extract(epoch FROM ($1::timestamptz-clock_timestamp())))+0.01)', [expiry]);
            await lock.query('COMMIT');
            assert.equal((await pending).rows[0].recovered, false);
          } finally {
            await lock.query('ROLLBACK');
            await pending?.catch(() => {});
            contender.release();
            lock.release();
          }
          assert.deepEqual(await snapshot(), before);
        }
      }
      assert.equal((await worker.query(recover, recoverArgs)).rows[0].recovered, true);
      assert.equal((await worker.query(recover, recoverArgs)).rows[0].recovered, false);
      assert.equal((await worker.query(authorize, expiredArgs)).rows[0].accepted, false);
      const { rows: [recovered] } = await admin.query(`SELECT j.status,j."errorCode",u."reservationState"
        FROM public."ResearchJob" j JOIN public."UsageLedger" u ON u."reservationId"=j.id WHERE j.id=$1`, [expiredJob]);
      assert.deepEqual(recovered, { status: deletion ? 'CANCELLED' : 'FAILED', errorCode, reservationState: reservation });
      if (deletion) await admin.query('DELETE FROM public."DataOperation" WHERE id=$1', [deletion]);
    }
    const interruptedJob = randomUUID();
    await admin.query(`INSERT INTO public."ResearchJob"
      (id,"ideaId",query,"dedupeKey",budget,status,"leaseEpoch","leaseClaimant","leaseUntil","deadlineAt","executionAttempts")
      VALUES ($1,$2,'Interrupted before invocation','interrupted','{"profile":"synthetic-search-v1"}','RUNNING',1,
        'fixture-claimant',clock_timestamp()-interval '1 second',clock_timestamp()+interval '30 seconds',1)`,
    [interruptedJob, idea]);
    await admin.query(`INSERT INTO public."UsageLedger"
      (id,"accountId","operationType",provider,"reservationId","reservedUnits","measuredUnits",unit,"reconciliationKey")
      VALUES ($1,$2,'RESEARCH','synthetic-search-v1',$3,1,0,'SEARCH',$4)`,
    [randomUUID(), account, interruptedJob, 'research-v1:' + interruptedJob]);
    assert.equal((await worker.query('SELECT m07_research.recover_job($1,$2,$3,$4) AS recovered',
      [account, interruptedJob, binding.target, binding.clearance])).rows[0].recovered, true);
    const { rows: [replacement] } = await worker.query('SELECT * FROM m07_research.claim_job($1,$2,$3,$4,$5,$6)',
      [account, idea, interruptedJob, 'replacement-claimant', binding.target, binding.clearance]);
    assert.equal(replacement.epoch, 2);
    assert.equal((await worker.query(authorize, [account, idea, interruptedJob, ...args.slice(3)])).rows[0].accepted, false);
  } finally {
    await worker.end();
  }
}

async function postgres(id, run, credentials) {
  const migration = await readFile('apps/api/prisma/migrations/0001_approved_baseline/migration.sql');
  assert.equal(createHash('sha256').update(migration).digest('hex'), checksum);
  const adminUrl = 'postgresql://bootstrap:' + credentials.bootstrap + '@127.0.0.1:55439/' + database;
  const admin = new Pool({ connectionString: adminUrl, connectionTimeoutMillis: 300, max: 1 });
  try {
    await until(() => admin.query('SELECT 1').catch(() => false));
    const { rows: [identity] } = await admin.query(`SELECT current_database() AS db, current_user AS role,
      current_setting('server_version_num')::int/10000 AS major`);
    assert.deepEqual(identity, { db: database, role: 'bootstrap', major: 17 });
    await admin.query('BEGIN');
    try {
      await admin.query(migration.toString());
      await admin.query(`CREATE TABLE "_prisma_migrations" (id varchar(36) primary key, checksum varchar(64) not null,
        finished_at timestamptz, migration_name varchar(255) not null, logs text, rolled_back_at timestamptz,
        started_at timestamptz not null default now(), applied_steps_count integer not null default 0)`);
      await admin.query('INSERT INTO "_prisma_migrations" (id,checksum,migration_name,finished_at,applied_steps_count) VALUES ($1,$2,$3,now(),1)',
        [randomUUID(), checksum, '0001_approved_baseline']);
      // Identifiers are fixed and generated secrets are hex, never caller input.
      await admin.query(`COMMENT ON DATABASE ${database} IS 'isolated M05-E2E run ${run}';
        REVOKE CONNECT ON DATABASE postgres,template1,${database} FROM PUBLIC`);
      for (const [key, role] of Object.entries(roles)) {
        await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${credentials[key]}';
          GRANT CONNECT ON DATABASE ${database} TO ${role}`);
      }
      if (!browserMode) {
        await admin.query(`CREATE ROLE fl_memory_review LOGIN NOINHERIT PASSWORD '${credentials.memoryReview}'`);
        await admin.query(`GRANT INSERT ("targetMemoryId","expectedMemoryVersion") ON public."MemoryProposal" TO ${roles.fixture}`);
        await admin.query(`GRANT UPDATE (status) ON public."Conversation" TO ${roles.fixture}`);
        await admin.query(`GRANT SELECT ("accountId",key), UPDATE ("expiresAt")
          ON public."IdempotencyRecord" TO ${roles.fixture}`);
        await admin.query(`CREATE ROLE fl_purge_owner NOLOGIN NOINHERIT;
          CREATE ROLE fl_learning_purge_fixture_setup NOLOGIN NOINHERIT;
          GRANT fl_purge_owner,fl_learning_purge_fixture_setup TO ${roles.fixture} WITH INHERIT FALSE;
          GRANT USAGE ON SCHEMA public TO fl_purge_owner,fl_learning_purge_fixture_setup;
          GRANT SELECT ON public."Idea",public."DataOperation" TO fl_purge_owner;
          GRANT SELECT (id),DELETE ON public."Learning" TO fl_purge_owner;
          GRANT SELECT ("learningId"),DELETE ON public."LearningEvidence" TO fl_purge_owner;
          GRANT SELECT (id), UPDATE (status) ON public."Idea" TO fl_learning_purge_fixture_setup;
          GRANT INSERT (id,"accountId","ideaId",kind,status,"deadlineAt","leaseEpoch","leaseUntil","clerkInstanceId",
            "ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
            ON public."DataOperation" TO fl_learning_purge_fixture_setup;
          GRANT INSERT (id,"ideaId","experimentId",interpretation,"approvedById") ON public."Learning" TO ${roles.fixture}`);
        await admin.query((await readFile('apps/api/prisma/migrations/0002_p9_context/migration.sql')).toString());
        await admin.query((await readFile('apps/api/prisma/migrations/0003_p9_provider_receipt/migration.sql')).toString());
        await admin.query((await readFile('apps/api/prisma/migrations/0004_m06_selected_context/migration.sql')).toString());
        await admin.query((await readFile('apps/api/prisma/migrations/0005_m06_approved_memory/migration.sql')).toString());
        const { rows: [readerBefore] } = await admin.query(`SELECT oid FROM pg_proc
          WHERE oid='p9_context.read_with_approved_memory(uuid,integer,integer)'::regprocedure`);
        await admin.query(await readFile('apps/api/prisma/migrations/0006_m07_memory_lifecycle/migration.sql', 'utf8'));
        const { rows: [readerAfter] } = await admin.query(`SELECT oid FROM pg_proc
          WHERE oid='p9_context.read_with_approved_memory(uuid,integer,integer)'::regprocedure`);
        assert.deepEqual(readerBefore, readerAfter);
        await admin.query(await readFile('scripts/database/local-memory-review-grants.sql', 'utf8'));
        await admin.query(`CREATE ROLE fl_p9_context LOGIN NOINHERIT PASSWORD '${credentials.context}';
          CREATE ROLE fl_p9_context_verifier LOGIN NOINHERIT PASSWORD '${credentials.contextVerifier}';
          CREATE ROLE fl_p9_submit LOGIN NOINHERIT PASSWORD '${credentials.standaloneSubmit}';
          CREATE ROLE fl_p9_dispatch LOGIN NOINHERIT PASSWORD '${credentials.standaloneDispatch}';
          CREATE ROLE fl_p9_worker LOGIN NOINHERIT PASSWORD '${credentials.standaloneWorker}';
          CREATE ROLE fl_p9_other_context LOGIN NOINHERIT PASSWORD '${credentials.context}';
          GRANT CONNECT ON DATABASE ${database} TO fl_p9_context, fl_p9_context_verifier, fl_p9_other_context,
            fl_p9_dispatch, fl_p9_worker, fl_p9_submit`);
        await admin.query((await readFile('tests/fixtures/p9-context-grants.sql')).toString());
        await admin.query(`GRANT INSERT ("orchestrationMetadata") ON public."GenerationAttempt" TO ${roles.api};
          GRANT SELECT ("occurredAt") ON public."UsageLedger" TO ${roles.api};
          GRANT SELECT ON public."GenerationProviderReceipt" TO ${roles.fixture};
          GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ${roles.api}`);
        await admin.query(`GRANT SELECT ("dispatchAuthorizedAt","errorCode","contextEpoch"), UPDATE ("leaseClaimant","deadlineAt")
          ON public."GenerationAttempt" TO ${roles.fixture}`);
        await admin.query(`GRANT INSERT (provenance) ON public."MemoryRevision" TO ${roles.fixture};
          GRANT SELECT ("contextEpoch") ON public."Idea" TO ${roles.fixture};
          GRANT UPDATE ("contextEpoch") ON public."Idea" TO ${roles.fixture};
          GRANT UPDATE ("reservedUnits","reservationId","accountId") ON public."UsageLedger" TO ${roles.fixture};
          GRANT SELECT (id,"ideaId",status,"currentVersion"), INSERT ("currentVersion"),
            UPDATE (status,"currentVersion","currentContent","updatedAt")
            ON public."ConfirmedMemory" TO ${roles.fixture};
          GRANT INSERT (id,"ideaId","sourceMessageId","resultMemoryId",kind,candidate,status,"reviewedById","reviewedAt")
            ON public."MemoryProposal" TO ${roles.fixture};
          GRANT INSERT (id,"ideaId",origin,trust,finding,"sourceTitle","sourceLocator","retrievedAt",limitations)
            ON public."EvidenceRecord" TO ${roles.fixture};
          GRANT UPDATE (content) ON public."Message" TO ${roles.fixture};
          GRANT EXECUTE ON FUNCTION p9_context.read_with_approved_memory(uuid,integer,integer) TO fl_p9_context`);
        await admin.query(`GRANT USAGE ON SCHEMA p9_context TO fl_p9_other_context;
          GRANT EXECUTE ON FUNCTION p9_context.read_attempt(uuid,integer,integer) TO fl_p9_other_context`);
      }
      const consentAccount = randomUUID(), consentIdea = randomUUID();
      const inheritedConsent = randomUUID(), existingOptOut = randomUUID(), freshConversation = randomUUID();
      await admin.query(`INSERT INTO public."UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey","updatedAt")
        VALUES ($1,$2,'consent-migration-fixture',$3,now())`, [
        consentAccount, 'consent-' + consentAccount, createHash('sha256').update(consentAccount).digest('hex')
      ]);
      await admin.query(`INSERT INTO public."Idea" (id,"ownerId",title,"updatedAt")
        VALUES ($1,$2,'Synthetic consent migration',now())`, [consentIdea, consentAccount]);
      await admin.query(`INSERT INTO public."Conversation" (id,"ideaId","updatedAt","metadataVersion")
        VALUES ($1,$2,now(),4)`, [inheritedConsent, consentIdea]);
      await admin.query(`INSERT INTO public."Conversation" (id,"ideaId","updatedAt","metadataVersion","proactiveResearch")
        VALUES ($1,$2,now(),4,false)`, [existingOptOut, consentIdea]);
      await admin.query('COMMIT');
      await admin.query(await readFile('apps/api/prisma/migrations/0007_m07_research_consent/migration.sql', 'utf8'));
      await admin.query(await readFile('apps/api/prisma/migrations/0008_m07_research_provider_invocation/migration.sql', 'utf8'));
      await admin.query('BEGIN');
      await admin.query(`INSERT INTO public."Conversation" (id,"ideaId","updatedAt") VALUES ($1,$2,now())`,
        [freshConversation, consentIdea]);
      const { rows: consentRows } = await admin.query(`SELECT id,"proactiveResearch","metadataVersion"
        FROM public."Conversation" WHERE "ideaId"=$1 ORDER BY "metadataVersion"`, [consentIdea]);
      assert.deepEqual(consentRows, [
        { id: freshConversation, proactiveResearch: false, metadataVersion: 1 },
        { id: existingOptOut, proactiveResearch: false, metadataVersion: 4 },
        { id: inheritedConsent, proactiveResearch: false, metadataVersion: 5 }
      ]);
      await admin.query('COMMIT');
      if (!browserMode) {
        await admin.query(`CREATE ROLE fl_research_worker LOGIN NOINHERIT PASSWORD '${credentials.researchWorker}';
          GRANT CONNECT ON DATABASE ${database} TO fl_research_worker`);
        await admin.query(await readFile('scripts/database/local-research-invocation-grants.sql', 'utf8'));
        await verifyResearchInvocationBoundary(admin, credentials.researchWorker, consentAccount, consentIdea);
        await admin.query(`CREATE ROLE fl_p8_conversations LOGIN NOINHERIT PASSWORD '${credentials.consent}'`);
        const conversationGrants = await readFile('tests/fixtures/p8-conversation-grants.sql', 'utf8');
        await admin.query(conversationGrants.replace('founders_lens_p6_local', database));
        await admin.query(await readFile('scripts/database/local-research-consent-grants.sql', 'utf8'));
        await admin.query(`CREATE ROLE fl_research_admission LOGIN NOINHERIT PASSWORD '${credentials.researchAdmission}';
          GRANT CONNECT ON DATABASE ${database} TO fl_research_admission;
          GRANT SELECT (id,"ideaId"), UPDATE ("deadlineAt") ON public."ResearchJob" TO ${roles.fixture}`);
        await admin.query(await readFile('scripts/database/local-research-admission-grants.sql', 'utf8'));
        await admin.query(`CREATE ROLE fl_research_dispatch LOGIN NOINHERIT PASSWORD '${credentials.researchDispatch}';
          GRANT CONNECT ON DATABASE ${database} TO fl_research_dispatch`);
        await admin.query(await readFile('scripts/database/local-research-dispatch-grants.sql', 'utf8'));
        await admin.query(`CREATE ROLE fl_validation LOGIN NOINHERIT PASSWORD '${credentials.validation}';
          GRANT CONNECT ON DATABASE ${database} TO fl_validation`);
        await admin.query(await readFile('scripts/database/local-validation-grants.sql', 'utf8'));
        await admin.query(`CREATE FUNCTION public.m08_fixture_reject_receipt() RETURNS trigger
          LANGUAGE plpgsql SET search_path=pg_catalog AS $$
          BEGIN
            IF NEW.key='fixture-force-rollback' AND NEW."operationType" IN ('postIdeasIdeaIdExperiments','postExperimentsExperimentIdLearnings') THEN
              RAISE SQLSTATE '23514';
            END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER m08_fixture_reject_receipt BEFORE INSERT ON public."IdempotencyRecord"
            FOR EACH ROW EXECUTE FUNCTION public.m08_fixture_reject_receipt()`);
      }
    } catch (error) {
      await admin.query('ROLLBACK');
      throw error;
    }
    await admin.query(await readFile('tests/m05-local-generation-grants.sql', 'utf8'));
    if (browserMode) await admin.query(`
      GRANT SELECT (title,summary,version,"createdAt","updatedAt") ON "Idea" TO ${roles.api};
      GRANT SELECT (title,"metadataVersion","proactiveResearch","createdAt","updatedAt"),
        INSERT (id,"ideaId",title,status,"metadataVersion","proactiveResearch","nextSequence","createdAt","updatedAt")
        ON "Conversation" TO ${roles.api};
    `);
    if (!browserMode) await admin.query(await readFile('scripts/database/local-generation-grants.sql', 'utf8'));
    await admin.query(await readFile('tests/m05-t02-bootstrap.sql', 'utf8'));
    // Prove that the baseline and earlier test grants expose no context reader.
    const worker = restrictedPool('worker', credentials);
    try {
      const { rows: [identity] } = await worker.query('SELECT current_user AS role,current_database() AS db');
      assert.deepEqual(identity, { role: roles.worker, db: database });
      await assert.rejects(worker.query('SELECT m06_context.read_attempt($1,$2,$3,$4)',
        [randomUUID(), 1, 0, Date.now() + 1000]), { code: '3F000' });
    } finally { await worker.end(); }
    await admin.query(await readFile('tests/m06-context-bootstrap.sql', 'utf8'));
    assert.equal((await admin.query('SELECT checksum FROM "_prisma_migrations"')).rows[0].checksum, checksum);
    await admin.query('ALTER ROLE bootstrap NOLOGIN PASSWORD NULL');
    docker(['exec', id, 'rm', '/tmp/bootstrap']);
  } finally { await admin.end(); }
}

async function verify(pool, name, run) {
  const { rows: [row] } = await pool.query(`SELECT current_user AS role,current_database() AS db,
    shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') AS run,
    has_column_privilege('public."Message"','content','SELECT') AS content,
    has_column_privilege('public."GenerationAttempt"','orchestrationMetadata','SELECT') AS metadata,
    has_column_privilege('public."UsageLedger"','reservationState','UPDATE') AS settlement,
    has_schema_privilege('public','CREATE') AS ddl, has_database_privilege('postgres','CONNECT') AS cross_db,
    (SELECT rolcanlogin FROM pg_roles WHERE rolname='bootstrap') AS bootstrap,
    (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='t02_receipts' AND has_function_privilege(current_user,p.oid,'EXECUTE')) AS functions`);
  assert.deepEqual(row, { role: roles[name], db: database, run: 'isolated M05-E2E run ' + run,
    content: name === 'api', metadata: false, settlement: name === 'worker', ddl: false,
    cross_db: false, bootstrap: false, functions: name === 'worker' ? 2 : name === 'fixture' ? 1 : 0 });
  await assert.rejects(pool.query('SELECT "orchestrationMetadata" FROM "GenerationAttempt" WHERE false'), { code: '42501' });
  await assert.rejects(pool.query('SELECT "currentContent" FROM "ConfirmedMemory" WHERE false'), { code: '42501' });
  await assert.rejects(pool.query('SELECT content FROM "MemoryRevision" WHERE false'), { code: '42501' });
  if (name !== 'worker') {
    await assert.rejects(pool.query('SELECT m06_context.read_attempt(NULL,1,1,1)'), { code: '42501' });
  } else {
    const { rows: [definer] } = await pool.query(`SELECT r.rolcanlogin,r.rolinherit,r.rolsuper,r.rolbypassrls,p.prosecdef,
      p.proconfig, has_function_privilege(current_user,p.oid,'EXECUTE') AS execute
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
      WHERE n.nspname='m06_context' AND p.proname='read_attempt'`);
    assert.deepEqual(definer, { rolcanlogin: false, rolinherit: false, rolsuper: false,
      rolbypassrls: false, prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'], execute: true });
  }
  if (name !== 'api') await assert.rejects(pool.query('SELECT content FROM "Message" WHERE false'), { code: '42501' });
  if (name !== 'worker') {
    await assert.rejects(pool.query(`UPDATE "UsageLedger" SET "reservationState"='RELEASED' WHERE false`), { code: '42501' });
    await assert.rejects(pool.query('SELECT t02_receipts.record_usage(NULL,1)'), { code: '42501' });
  }
}

/** Exercise the new function through separate authenticated PostgreSQL logins. */
async function verifyContextProjection(credentials, attempt, lease, epoch, selectedOutput, approvedMemory, lineageChanged = false) {
  const connect = (user, password) => new Pool({ host: '127.0.0.1', port: 55439, database, user, password, max: 1 });
  const reader = connect('fl_p9_context', credentials.context);
  const wrong = connect('fl_p9_other_context', credentials.context);
  const issuer = connect('fl_p9_context_verifier', credentials.contextVerifier);
  const setup = connect(roles.fixture, credentials.fixture);
  const read = async (pool, id = attempt, attemptLease = lease, context = epoch) =>
    (await pool.query('SELECT p9_context.read_attempt($1,$2,$3) AS context', [id, attemptLease, context])).rows[0].context;
  try {
    assert.equal(await read(reader), null);
    await setup.query('UPDATE "GenerationAttempt" SET "leaseClaimant"=$2 WHERE id=$1', [attempt, 'fl_p9_context']);
    await issuer.query(`INSERT INTO p9_context.context_grant VALUES ($1,$2,$3,clock_timestamp()+interval '2 seconds')
      ON CONFLICT (attempt_id) DO UPDATE SET lease_epoch=EXCLUDED.lease_epoch,
        context_epoch=EXCLUDED.context_epoch, valid_until=EXCLUDED.valid_until`,
      [attempt, lease, epoch]);
    assert.equal(await read(wrong), null);
    assert.equal(await read(reader, randomUUID()), null);
    assert.equal(await read(reader, attempt, lease + 1), null);
    assert.equal(await read(reader, attempt, lease, epoch + 1), null);
    const projection = await leasedContextReader(reader, async (id, claim, context) => {
      assert.deepEqual([id, claim, context], [attempt, lease, epoch]);
    }, approvedMemory !== undefined)({ id: attempt, contextEpoch: epoch }, { epoch: lease });
    if (lineageChanged) {
      assert.equal(projection, null);
      return projection;
    }
    assert.ok(projection?.current.text);
    const expected = Array.isArray(approvedMemory) ? approvedMemory : approvedMemory ? [approvedMemory] : [];
    assert.deepEqual(projection.memory.map(item => item.id), expected);
    if (expected.length) {
      const { rows: [stored] } = await issuer.query(`SELECT "orchestrationMetadata"->'memoryLineage' AS lineage
        FROM public."GenerationAttempt" WHERE id=$1`, [attempt]);
      assert.equal(stored.lineage.length, 1);
      assert.deepEqual(Object.keys(stored.lineage[0]).sort(), ['memoryId', 'proposalId', 'revisionId', 'sourceMessageId', 'version']);
      assert.equal(stored.lineage[0].memoryId, expected[0]);
    }
    assert.ok(projection.previous.length <= 3);
    if (selectedOutput) assert.deepEqual(projection.previous.map(turn => turn.assistant?.id), [selectedOutput]);
    if (approvedMemory === null) assert.deepEqual(projection.previous, []);
    assert.equal(await read(reader), null);
    await issuer.query(`INSERT INTO p9_context.context_grant VALUES ($1,$2,$3,clock_timestamp()-interval '1 second')`,
      [attempt, lease, epoch]);
    assert.equal(await read(reader), null);
    await assert.rejects(reader.query('SELECT content FROM public."Message"'), { code: '42501' });
    await assert.rejects(reader.query('SELECT * FROM public."MemoryProposal"'), { code: '42501' });
    await assert.rejects(reader.query('UPDATE public."GenerationAttempt" SET "leaseClaimant"=session_user'), { code: '42501' });
    await assert.rejects(reader.query('DELETE FROM p9_context.context_grant'), { code: '42501' });
    await assert.rejects(reader.query('CREATE TABLE p9_context.denied (id integer)'), { code: '42501' });
    await assert.rejects(issuer.query('SELECT content FROM "Message"'), { code: '42501' });
    return projection;
  } finally {
    await Promise.all([reader.end(), wrong.end(), issuer.end(), setup.end()]);
  }
}

async function independentAuthority(credentials, primary, reader, admin) {
  await until(() => admin.query('SELECT 1').catch(() => false));
  const sql = await readFile('tests/fixtures/suppression-ledger-bootstrap.sql', 'utf8');
  await admin.query(sql.replace(/^\\getenv .*$/gm, '')
    .replace(":'reader_password'", "'" + credentials.authorityReader + "'")
    .replace(":'writer_password'", "'" + credentials.authorityWriter + "'"));
  const epoch = randomUUID(), integrityKey = randomBytes(32), subjectVersions = [1];
  const challengeKey = randomBytes(32);
  const namespace = 'hmac-sha256-v1:' + createHmac('sha256', challengeKey)
    .update(JSON.stringify(['deletion-challenge-namespace-v1'])).digest('hex');
  const seal = versions => createHmac('sha256', integrityKey)
    .update(JSON.stringify(['suppression-coverage-v2', epoch, versions, namespace])).digest('hex');
  await admin.query('GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ledger_reader');
  await admin.query('INSERT INTO authority.coverage VALUES(true,$1,$2,$3,$4)', [epoch, seal(subjectVersions), subjectVersions, namespace]);
  const ledger = createSuppressionLedger(reader, { epoch, integrityKey, subjectVersions, challengeNamespace: namespace });
  const snapshot = await ledger.runtimeSnapshot();
  const target = await primary.query(`SELECT system_identifier::text || ':' || d.oid::text AS identity
    FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`);
  const keys = generateKeyPairSync('ed25519'), recoveryRun = randomUUID();
  const clearancePurpose = purpose => purpose.includes(':') ? purpose : 'founders-lens:local-generation:' + purpose;
  function signed(purpose, changes = {}) {
    const issuedAt = Date.now();
    const bytes = Buffer.from(JSON.stringify({ version: 1, purpose: clearancePurpose(purpose),
      primaryTarget: target.rows[0].identity, authorityIdentity: snapshot.authorityIdentity, namespace,
      epoch, recoveryRun, inventoryDigest: snapshot.inventoryDigest, subjectVersions, issuedAt, expiresAt: issuedAt + 120_000,
      ...changes }));
    return JSON.stringify({ payload: bytes.toString('base64url'),
      signature: sign(null, bytes, keys.privateKey).toString('base64url') });
  }
  return { ledger, signed, async suppressIdea(scope, subject) {
    const writer = new Pool({ host: '127.0.0.1', port: 55440, database: 'suppression_proof',
      user: 'ledger_writer', password: credentials.authorityWriter, connectionTimeoutMillis: 1500, statement_timeout: 4000 });
    try {
      const validUntil = Date.now() + 10_000;
      await createSuppressionLedger(writer, { epoch, integrityKey, subjectVersions, challengeKey })
        .reserve({ scope, operationId: randomUUID(), fingerprint: secret(), policyVersion: 'synthetic-memory-review' },
          { identity: { instanceId: scope.instanceId, subject, sessionId: 'sess_synthetic', expiresAt: validUntil },
            challengeId: 'memory_review_fixture', validUntil });
    } finally { await writer.end(); }
  }, async retained(versions) {
    await admin.query('UPDATE authority.coverage SET subject_versions=$1,integrity=$2', [versions, seal(versions)]);
  }, env: { FL_P6_AUTHORITY_EPOCH: epoch, FL_P6_AUTHORITY_NAMESPACE: namespace,
    FL_P6_INTEGRITY_KEY: integrityKey.toString('hex'),
    FL_P6_OPERATOR_PUBLIC_KEY: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    FL_P9_RETAINED_VERSIONS: subjectVersions.join(',') },
  decision(purpose, connection = primary, changes = {}) {
    const decision = signed(purpose, changes);
    return createRuntimeRecoveryClearance({ decision, operatorPublicKey: keys.publicKey, primary: connection,
      authority: ledger, retainedSubjectVersions: subjectVersions, purpose: clearancePurpose(purpose) }).verifiedDecision;
  } };
}

async function verifyResearchAdmission({ trusted, fixture, principal, idea, first, messageId, credentials, redisUrl, prefix }) {
  const pool = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_research_admission',
    password: credentials.researchAdmission, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
  const consentPool = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_p8_conversations',
    password: credentials.consent, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
  const client = new PrismaClient({ adapter: new PrismaPg(pool) });
  const consentClient = new PrismaClient({ adapter: new PrismaPg(consentPool) });
  const validationPool = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_validation',
    password: credentials.validation, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
  const validationClient = new PrismaClient({ adapter: new PrismaPg(validationPool) });
  const validation = createValidationService(validationClient, trusted.ledger.authority, randomBytes(32),
    () => trusted.decision('founders-lens:local-workspace:validation', validationPool)());
  try {
    const decision = trusted.decision('founders-lens:local-research:admit', pool);
    const admit = createResearchAdmission(client, trusted.ledger.authority, decision);
    const question = 'Synthetic research question';
    const manual = { kind: 'manual', request: { question } };
    await assert.rejects(admit(principal, idea, 'automatic-off', { kind: 'automatic', request: { question },
      conversationId: first, triggerMessageId: messageId }), { code: 'AUTOMATIC_RESEARCH_UNAVAILABLE' });
    const accepted = await admit(principal, idea, 'manual-first', manual);
    assert.equal(accepted.status, 'QUEUED');
    assert.deepEqual(await admit(principal, idea, 'manual-first', manual), accepted);
    assert.deepEqual(await admit(principal, idea, 'manual-equivalent', { ...manual, request: { question: ' ' + question + '  ' } }), accepted);
    assert.equal((await fixture.query('SELECT id FROM public."UsageLedger" WHERE "reservationId"=$1', [accepted.id])).rowCount, 1);
    assert.equal((await fixture.query('SELECT id FROM public."OutboxEvent" WHERE "aggregateId"=$1', [accepted.id])).rowCount, 1);
    await assert.rejects(admit(principal, idea, 'manual-first', { ...manual, request: { question: 'Different synthetic question' } }),
      { code: 'IDEMPOTENCY_KEY_REUSED' });
    const consentDecision = trusted.decision('founders-lens:local-workspace:update-research-consent', consentPool);
    const binding = await consentDecision();
    const verifyConsent = async () => (await consentDecision()).expiresAt;
    const settings = localConversationOperations(consentClient, trusted.ledger.authority, randomBytes(32), {
      read: verifyConsent, consent: { target: binding.primaryTarget, verify: verifyConsent }
    });
    const on = await settings.consent(principal, first, '"v1"', true);
    const automatic = { kind: 'automatic', request: { question: 'Automatic synthetic research' },
      conversationId: first, triggerMessageId: messageId };
    const automaticJob = await admit(principal, idea, 'automatic-first', automatic);
    assert.equal(automaticJob.status, 'QUEUED');
    const consentLock = await consentPool.connect();
    let optOut, racedAdmission;
    try {
      await consentLock.query('BEGIN');
      await consentLock.query('SELECT id FROM public."UserAccount" WHERE id=$1 FOR UPDATE', [principal.localUserId]);
      const waiting = async role => (await fixture.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0) AS waiting`, [role])).rows[0].waiting;
      optOut = settings.consent(principal, first, '"v' + on.version + '"', false);
      void optOut.catch(() => {});
      await until(() => waiting('fl_p8_conversations'));
      racedAdmission = assert.rejects(admit(principal, idea, 'automatic-races-off', automatic),
        { code: 'AUTOMATIC_RESEARCH_UNAVAILABLE' });
      void racedAdmission.catch(() => {});
      await until(() => waiting('fl_research_admission'));
      await consentLock.query('COMMIT');
      await Promise.all([optOut, racedAdmission]);
    } finally {
      await consentLock.query('ROLLBACK');
      consentLock.release();
      await Promise.allSettled([optOut, racedAdmission]);
    }
    assert.deepEqual(await admit(principal, idea, 'automatic-first', automatic), automaticJob);
    await assert.rejects(admit(principal, idea, 'automatic-after-off', automatic), { code: 'AUTOMATIC_RESEARCH_UNAVAILABLE' });
    const attempts = Array.from({ length: researchProfile.dailyLimit - 1 }, (_, i) => admit(principal, idea, 'capacity-' + i,
      { kind: 'manual', request: { question: 'Unique synthetic question ' + i } }));
    const results = await Promise.allSettled(attempts);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, researchProfile.dailyLimit - 2);
    assert.deepEqual(results.filter(result => result.status === 'rejected').map(result => result.reason.code), ['RESEARCH_LIMIT_REACHED']);
    assert.equal((await fixture.query('SELECT count(*)::int AS count FROM public."ResearchJob" WHERE "ideaId"=$1', [idea])).rows[0].count,
      researchProfile.dailyLimit);
    const reads = createResearchReads(client, trusted.ledger.authority, randomBytes(32), decision);
    assert.deepEqual(await reads.job(principal, accepted.id), accepted);
    const page = await reads.listJobs(principal, idea, { limit: 1 });
    assert.ok(page.page.nextCursor);
    const secondPage = await reads.listJobs(principal, idea, { limit: 1, cursor: page.page.nextCursor });
    assert.notEqual(page.items[0].id, secondPage.items[0].id);
    await assert.rejects(reads.listEvidence(principal, idea, { limit: 1, cursor: page.page.nextCursor }),
      { code: 'VALIDATION_ERROR' });
    await assert.rejects(reads.job(principal, randomUUID()), { code: 'RESOURCE_NOT_FOUND' });
    assert.deepEqual(await reads.listEvidence(principal, idea, {}), { items: [], page: { hasMore: false, nextCursor: null } });
    await assert.rejects(pool.query('SELECT * FROM public."ResearchProviderInvocation"'), { code: '42501' });
    const { rows: [delivery] } = await fixture.query('SELECT id FROM public."OutboxEvent" WHERE "aggregateId"=$1', [accepted.id]);
    const dispatchPool = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_research_dispatch',
      password: credentials.researchDispatch, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
    try {
      // A committed publication with no retained BullMQ entry must be found by reconciliation.
      await assert.rejects(dispatchPool.query(`UPDATE public."OutboxEvent" SET status='FAILED' WHERE false`), { code: '42501' });
      const outbox = outboxRepository(dispatchPool, [delivery.id], 'research');
      const { events } = await outbox.claim();
      assert.equal(events.length, 1);
      assert.equal(await outbox.acknowledge(events[0]), true);
    } finally { await dispatchPool.end(); }
    const abandoned = results.find(result => result.status === 'fulfilled').value;
    await fixture.query(`UPDATE public."ResearchJob" SET "deadlineAt"=clock_timestamp()-interval '1 second' WHERE id=$1`, [abandoned.id]);
    let dispatchFault = true, recoveryFault = false;
    const outcomes = new Set();
    const runtime = await startLocalResearch({ FL_RESEARCH_WORKER_PASSWORD: credentials.researchWorker,
      FL_RESEARCH_DISPATCH_PASSWORD: credentials.researchDispatch }, trusted.ledger, redisUrl, prefix,
    principal.localUserId, outcome => outcomes.add(outcome), (purpose, connection) => {
      const verified = trusted.decision(purpose, connection);
      if (purpose.endsWith(':dispatch')) {
        const connect = connection.connect.bind(connection);
        connection.connect = (...args) => dispatchFault && args.length === 0
          ? connection.query('SELECT * FROM public."ResearchProviderInvocation"') : connect(...args);
      }
      return () => purpose.endsWith(':recover') && recoveryFault
        ? trusted.decision(purpose, connection, { expiresAt: Date.now() - 1 })()
        : verified();
    });
    try {
      await until(async () => (await reads.job(principal, abandoned.id)).status === 'FAILED');
      assert.ok(outcomes.has('RESEARCH_DISPATCH_UNAVAILABLE:42501'));
      assert.equal((await fixture.query(`SELECT "reservationState" FROM "UsageLedger" WHERE "reservationId"=$1`,
        [abandoned.id])).rows[0].reservationState, 'RELEASED');
      recoveryFault = true;
      dispatchFault = false;
      const finished = await until(async () => {
        const job = await reads.job(principal, accepted.id);
        return job.status !== 'QUEUED' && job.status !== 'RUNNING' ? job : undefined;
      });
      assert.equal(finished.status, 'SUCCEEDED');
      await until(() => outcomes.has('RESEARCH_RECOVERY_UNAVAILABLE'));
      const { rows: [redelivered] } = await fixture.query('SELECT "dispatchAttempts" FROM public."OutboxEvent" WHERE id=$1',
        [delivery.id]);
      assert.equal(redelivered.dispatchAttempts, 2);
      const finishedAutomatic = await until(async () => {
        const job = await reads.job(principal, automaticJob.id);
        return job.status !== 'QUEUED' && job.status !== 'RUNNING' ? job : undefined;
      });
      assert.equal(finishedAutomatic.status, 'SUCCEEDED');
      const findings = (await reads.listEvidence(principal, idea, {})).items.filter(item => item.researchJobId === accepted.id);
      assert.equal(findings.length, 1);
      assert.equal(findings[0].origin, 'SYNTHETIC');
      const assumption = await validation.createAssumption(principal, idea, 'Founder assumption');
      assert.equal(assumption.status, 'PROPOSED');
      const active = await validation.patchAssumption(principal, assumption.id, '"v1"', { status: 'ACTIVE' });
      assert.equal(active.version, 2);
      const evidenceId = findings[0].id;
      const link = { evidenceId, relationship: 'CHALLENGES' };
      const linked = await Promise.all([validation.attach(principal, assumption.id, link), validation.attach(principal, assumption.id, link)]);
      assert.deepEqual(linked[0], linked[1]);
      assert.deepEqual((await validation.links(principal, assumption.id, {})).items, [linked[0]]);
      const insertLink = `INSERT INTO public."AssumptionEvidence" ("ideaId","assumptionId","evidenceId",relationship)
        VALUES ($1,$2,$3,'CHALLENGES')`;
      await assert.rejects(validationPool.query(insertLink, [idea, assumption.id, evidenceId]), { code: '23505' });
      await assert.rejects(validation.attach(principal, assumption.id, { ...link, relationship: 'SUPPORTS' }),
        { code: 'EVIDENCE_LINK_CONFLICT' });
      await assert.rejects(validation.attach(principal, assumption.id, { ...link, evidenceId: randomUUID() }),
        { code: 'RESOURCE_NOT_FOUND' });
      const otherIdea = randomUUID();
      await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,$3,now())',
        [otherIdea, principal.localUserId, 'Synthetic other validation idea']);
      const other = await validation.createAssumption(principal, otherIdea, 'Another assumption');
      await assert.rejects(validation.attach(principal, other.id, link), { code: 'RESOURCE_NOT_FOUND' });
      await assert.rejects(validationPool.query(insertLink, [otherIdea, other.id, evidenceId]), { code: '23503' });
      const draft = { title: 'Trial label', method: 'Invite five founders', hypothesis: 'Three founders will return',
        assumptionId: assumption.id, successCriteria: 'At least three return' };
      const receipt = await validation.createExperiment(principal, idea, 'fixture-experiment-key', { projection: '3', body: draft });
      assert.equal(receipt.status, 'SUGGESTED');
      const planned = await validation.patchExperiment(principal, receipt.id, '"v1"', { status: 'PLANNED' }, '3');
      assert.equal(planned.status, 'PLANNED');
      await assert.rejects(validation.patchExperiment(principal, receipt.id, '"v2"', { status: 'PLANNED' }, '3'),
        { code: 'INVALID_STATE_TRANSITION' });
      const edited = await validation.patchExperiment(principal, receipt.id, '"v2"', { title: 'New label' }, '3');
      assert.equal(edited.hypothesis, draft.hypothesis);
      assert.equal(edited.method, draft.method);
      assert.deepEqual(await validation.createExperiment(principal, idea, 'fixture-experiment-key', { projection: '3', body: draft }), receipt);
      await assert.rejects(validationPool.query('UPDATE public."IdempotencyRecord" SET "expiresAt"=now() WHERE false'),
        { code: '42501' });
      await assert.rejects(validation.createExperiment(principal, idea, 'fixture-experiment-key', {
        projection: '3', body: { ...draft, hypothesis: 'Changed claim' }
      }), { code: 'IDEMPOTENCY_KEY_REUSED' });
      await assert.rejects(validation.patchExperiment(principal, receipt.id, '"v2"', { title: 'Stale edit' }, '3'),
        { status: 412 });
      const legacy = { title: draft.title, method: draft.method };
      await assert.rejects(validation.createExperiment(principal, idea, 'fixture-legacy-key', { projection: '1', body: legacy }),
        { code: 'EXPERIMENT_HYPOTHESIS_REQUIRED' });
      await assert.rejects(validation.createExperiment(principal, idea, 'fixture-experiment-key', { projection: '1', body: legacy }),
        { code: 'IDEMPOTENCY_KEY_REUSED' });
      assert.deepEqual((await validation.experiments(principal, idea, {}, '3')).items, [edited]);
      await fixture.query('UPDATE public."IdempotencyRecord" SET "expiresAt"=clock_timestamp() WHERE "accountId"=$1 AND key=$2',
        [principal.localUserId, 'fixture-experiment-key']);
      await assert.rejects(validation.createExperiment(principal, idea, 'fixture-experiment-key', { projection: '3', body: draft }),
        { code: 'IDEMPOTENCY_KEY_REUSED' });
      assert.deepEqual((await validation.experiments(principal, idea, {}, '3')).items, [edited]);
      await assert.rejects(validation.createExperiment(principal, idea, 'fixture-force-rollback', { projection: '3', body: draft }),
        { code: 'DEPENDENCY_UNAVAILABLE' });
      assert.deepEqual((await validation.experiments(principal, idea, {}, '3')).items, [edited]);
      assert.equal((await validationPool.query('SELECT id FROM "IdempotencyRecord" WHERE "accountId"=$1 AND key=$2',
        [principal.localUserId, 'fixture-force-rollback'])).rowCount, 0);
      const learningBody = { interpretation: 'Repeat with a bigger group', observation: 'Three founders returned',
        evidenceIds: [evidenceId, evidenceId] };
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-force-rollback',
        { projection: '3', body: learningBody }), { code: 'DEPENDENCY_UNAVAILABLE' });
      assert.deepEqual((await validation.learnings(principal, idea, {}, '3')).items, []);
      const [learned, replay] = await Promise.all([1, 2].map(() => validation.createLearning(principal, receipt.id,
        'fixture-learning-key', { projection: '3', body: learningBody })));
      assert.deepEqual(learned, replay);
      assert.deepEqual(learned.evidenceIds, [evidenceId]);
      assert.equal(learned.observation, learningBody.observation);
      assert.equal(learned.interpretation, learningBody.interpretation);
      assert.equal(learned.evidenceLinkage, 'RECORDED');
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-learning-key',
        { projection: '2', body: learningBody }), { code: 'IDEMPOTENCY_KEY_REUSED' });
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-learning-key',
        { projection: '3', body: { ...learningBody, interpretation: 'Changed interpretation' } }), { code: 'IDEMPOTENCY_KEY_REUSED' });
      await fixture.query('UPDATE public."IdempotencyRecord" SET "expiresAt"=clock_timestamp() WHERE "accountId"=$1 AND key=$2',
        [principal.localUserId, 'fixture-learning-key']);
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-learning-key',
        { projection: '3', body: learningBody }), { code: 'IDEMPOTENCY_KEY_REUSED' });
      assert.deepEqual((await validation.learnings(principal, idea, {}, '3')).items, [learned]);
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-missing-source',
        { projection: '3', body: { ...learningBody, evidenceIds: [randomUUID()] } }), { code: 'RESOURCE_NOT_FOUND' });
      const foreignEvidence = randomUUID();
      await fixture.query(`INSERT INTO public."EvidenceRecord" (id,"ideaId",origin,finding)
        VALUES ($1,$2,'USER_REPORT','Evidence from a different idea')`, [foreignEvidence, otherIdea]);
      await assert.rejects(validation.createLearning(principal, receipt.id, 'fixture-cross-idea-learning',
        { projection: '3', body: { ...learningBody, evidenceIds: [foreignEvidence] } }), { code: 'RESOURCE_NOT_FOUND' });
      await assert.rejects(validationPool.query(`INSERT INTO public."LearningEvidence" ("ideaId","learningId","evidenceId")
        VALUES ($1,$2,$3)`, [idea, learned.id, foreignEvidence]), { code: '23503' });
      const empty = await validation.createLearning(principal, receipt.id, 'fixture-empty-evidence',
        { projection: '1', body: { reflection: 'No evidence selected' } });
      const v1 = await validation.createLearning(principal, receipt.id, 'fixture-v1-evidence',
        { projection: '1', body: { reflection: 'First projection', evidenceIds: [evidenceId] } });
      const v2 = await validation.createLearning(principal, receipt.id, 'fixture-v2-evidence',
        { projection: '2', body: { interpretation: 'Second projection', evidenceIds: [evidenceId] } });
      const legacyLearning = randomUUID();
      await fixture.query(`INSERT INTO public."Learning" (id,"ideaId","experimentId",interpretation,"approvedById")
        VALUES ($1,$2,$3,'Historical reflection',$4)`, [legacyLearning, idea, receipt.id, principal.localUserId]);
      const savedLearnings = (await validation.learnings(principal, idea, {}, '3')).items;
      assert.equal(savedLearnings.length, 5);
      for (const accepted of [v1, v2]) assert.deepEqual(savedLearnings.find(item => item.id === accepted.id).evidenceIds, [evidenceId]);
      assert.deepEqual(savedLearnings.find(item => item.id === empty.id).evidenceIds, []);
      assert.equal(savedLearnings.find(item => item.id === legacyLearning).evidenceLinkage, 'LEGACY_UNKNOWN');
      assert.equal(savedLearnings.find(item => item.id === legacyLearning).evidenceIds, null);
      await assert.rejects(validationPool.query('UPDATE public."Learning" SET id=$1 WHERE id=$1', [learned.id]), /ordinary update forbidden/);
      await assert.rejects(validationPool.query('DELETE FROM public."LearningEvidence" WHERE "learningId"=$1', [learned.id]), { code: '42501' });
      const purge = await fixture.connect();
      try {
        await purge.query('BEGIN');
        await purge.query('SET LOCAL ROLE fl_learning_purge_fixture_setup');
        await purge.query('UPDATE public."Idea" SET status=\'PURGING\' WHERE id=$1', [idea]);
        const operation = randomUUID();
        await purge.query(`INSERT INTO public."DataOperation"
          (id,"accountId","ideaId",kind,status,"deadlineAt","leaseEpoch","leaseUntil","clerkInstanceId",
           "ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
          VALUES ($1,$2,$3,'DELETE_IDEA','RUNNING',now()+interval '60 seconds',1,now()+interval '60 seconds',
           $4,$5,$6,'PURGING','synthetic')`, [operation, principal.localUserId, idea, principal.clerkInstanceId,
          principal.subjectKeys[0].digest, 'learning-purge:' + operation]);
        await purge.query('SET LOCAL ROLE fl_purge_owner');
        await purge.query("SELECT set_config('fl.purge_operation',$1,true), set_config('fl.purge_epoch','1',true)", [operation]);
        await purge.query('SAVEPOINT parent_first');
        await assert.rejects(purge.query('DELETE FROM public."Learning" WHERE id=$1', [learned.id]), { code: '23503' });
        await purge.query('ROLLBACK TO SAVEPOINT parent_first');
        assert.equal((await purge.query('DELETE FROM public."LearningEvidence" WHERE "learningId"=$1', [learned.id])).rowCount, 1);
        assert.equal((await purge.query('DELETE FROM public."Learning" WHERE id=$1', [learned.id])).rowCount, 1);
      } finally {
        await purge.query('ROLLBACK');
        purge.release();
      }
      const competingEdits = await Promise.allSettled([
        validation.patchExperiment(principal, receipt.id, '"v3"', { method: 'First update' }, '3'),
        validation.patchExperiment(principal, receipt.id, '"v3"', { method: 'Second update' }, '3')
      ]);
      assert.equal(competingEdits.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(competingEdits.find(result => result.status === 'rejected').reason.status, 412);
      const lock = await validationPool.connect();
      let expiredWrite;
      try {
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM "UserAccount" WHERE id=$1 FOR UPDATE', [principal.localUserId]);
        const { rows: [{ deadline }] } = await lock.query(`SELECT (extract(epoch FROM clock_timestamp())*1000)::bigint+1600 AS deadline`);
        const expiresAt = Number(deadline);
        const expiring = createValidationService(validationClient, trusted.ledger.authority, randomBytes(32),
          trusted.decision('founders-lens:local-workspace:validation', validationPool, { expiresAt }));
        expiredWrite = assert.rejects(expiring.patchExperiment(principal, receipt.id, '"v4"', { title: 'Expired write' }, '3'),
          { code: 'DEPENDENCY_UNAVAILABLE' });
        void expiredWrite.catch(() => {});
        await until(async () => (await lock.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE usename=current_user AND cardinality(pg_blocking_pids(pid))>0) AS waiting`)).rows[0].waiting);
        await lock.query('SELECT pg_sleep(greatest(0,$1::float8/1000-extract(epoch FROM clock_timestamp())) + 0.01)', [expiresAt]);
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
        await expiredWrite;
      }
      assert.equal((await validation.experiments(principal, idea, {}, '3')).items[0].version, 4);
      const omitted = await validation.createExperiment(principal, idea, 'fixture-unknown-criteria', {
        projection: '3', body: { title: 'Unknown criteria', method: 'Watch activity', hypothesis: 'Activity will increase' }
      });
      const experiments = (await validation.experiments(principal, idea, {}, '3')).items;
      assert.equal(experiments.find(item => item.id === omitted.id).successCriteria, null);
      const firstPage = await validation.experiments(principal, idea, { limit: 1 }, '3');
      assert.ok(firstPage.page.nextCursor);
      await assert.rejects(validation.experiments(principal, idea, { limit: 1, cursor: firstPage.page.nextCursor }, '2'),
        { code: 'VALIDATION_ERROR' });
      const priorPlan = randomUUID(), unsupportedPlan = randomUUID();
      const seedPlan = `INSERT INTO public."Experiment" (id,"ideaId",hypothesis,plan,"successCriteria","updatedAt")
        VALUES ($1,$2,'Stored hypothesis',$3::jsonb,'null'::jsonb,clock_timestamp())`;
      await validationPool.query(seedPlan, [priorPlan, idea, JSON.stringify({ title: 'Stored title', method: 'Earlier method', retained: ['opaque'] })]);
      await validation.patchExperiment(principal, priorPlan, '"v1"', { method: 'Revised method' }, '3');
      assert.deepEqual((await validationPool.query('SELECT plan FROM public."Experiment" WHERE id=$1', [priorPlan])).rows[0].plan,
        { title: 'Stored title', method: 'Revised method', retained: ['opaque'] });
      await validationPool.query(seedPlan, [unsupportedPlan, idea, JSON.stringify('Opaque historical plan')]);
      await assert.rejects(validation.patchExperiment(principal, unsupportedPlan, '"v1"', { title: 'Replacement' }, '3'),
        { code: 'LEGACY_PLAN_REQUIRES_REVIEW' });
      assert.equal((await validationPool.query('SELECT plan FROM public."Experiment" WHERE id=$1', [unsupportedPlan])).rows[0].plan,
        'Opaque historical plan');
      await validation.detach(principal, assumption.id, evidenceId);
      assert.deepEqual((await validation.links(principal, assumption.id, {})).items, []);
      assert.ok((await reads.listEvidence(principal, idea, {})).items.some(item => item.id === evidenceId));
      await assert.rejects(validationPool.query('UPDATE public."EvidenceRecord" SET finding=NULL WHERE false'), { code: '42501' });
      assert.deepEqual((await fixture.query(`SELECT "reservationState","measuredUnits"::int FROM "UsageLedger"
        WHERE "reservationId"=$1`, [accepted.id])).rows, [{ reservationState: 'SETTLED', measuredUnits: 1 }]);
      const broker = new Redis(redisUrl.href, { maxRetriesPerRequest: 0, connectTimeout: 1000 });
      const researchQueue = new Queue('research', { prefix, connection: createIORedisClient(broker) });
      try {
        const original = await until(async () => {
          const job = await researchQueue.getJob(accepted.id);
          return job && await job.getState() === 'completed' ? job : undefined;
        });
        await original.remove();
        await researchQueue.add(researchProfile.event, { jobId: accepted.id, version: 1 }, { jobId: accepted.id });
        const duplicate = await until(async () => {
          const job = await researchQueue.getJob(accepted.id);
          return job && await job.getState() === 'completed' ? job : undefined;
        });
        assert.equal(duplicate.returnvalue, 'deferred');
        assert.equal((await reads.listEvidence(principal, idea, {})).items.filter(item => item.researchJobId === accepted.id).length, 1);
      } finally {
        await researchQueue.close();
        broker.disconnect();
      }
    } finally { await runtime.close(); }
    const browserAccount = randomUUID(), browserIdea = randomUUID(), browserConversation = randomUUID();
    const browserSubject = 'fixture-' + browserAccount;
    const browserDigest = createHash('sha256').update(browserSubject).digest('hex');
    const browserPrincipal = { ...principal, localUserId: browserAccount, clerkSubject: browserSubject,
      subjectKeys: [{ version: 1, digest: browserDigest }] };
    await fixture.query('INSERT INTO "UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey","updatedAt") VALUES ($1,$2,$3,$4,now())',
      [browserAccount, browserSubject, principal.clerkInstanceId, browserDigest]);
    await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,$3,now())',
      [browserIdea, browserAccount, 'Synthetic research browser workspace']);
    await fixture.query('INSERT INTO "Conversation" (id,"ideaId","updatedAt") VALUES ($1,$2,now())', [browserConversation, browserIdea]);
    const verifyBrowserAdmission = () => trusted.decision('founders-lens:local-research:admit', pool)();
    const verifyBrowserConsent = async () =>
      (await trusted.decision('founders-lens:local-workspace:update-research-consent', consentPool)()).expiresAt;
    const browserAdmit = createResearchAdmission(client, trusted.ledger.authority, verifyBrowserAdmission, true);
    const browserReads = createResearchReads(client, trusted.ledger.authority, randomBytes(32), verifyBrowserAdmission);
    const browserSettings = localConversationOperations(consentClient, trusted.ledger.authority, randomBytes(32), {
      read: verifyBrowserConsent, consent: { target: binding.primaryTarget, verify: verifyBrowserConsent }
    });
    const browserRuntime = await startLocalResearch({ FL_RESEARCH_WORKER_PASSWORD: credentials.researchWorker,
      FL_RESEARCH_DISPATCH_PASSWORD: credentials.researchDispatch }, trusted.ledger, redisUrl, prefix, browserAccount,
    outcome => console.log(JSON.stringify({ event: outcome })), (purpose, connection) => () => trusted.decision(purpose, connection)());
    const app = express();
    const token = secret();
    const authenticate = async request => request.get('Authorization') === 'Bearer ' + token ? browserPrincipal : null;
    app.use(attachRequestContext);
    app.use('/api/v1', researchRoutes(browserAdmit, browserReads, authenticate));
    app.use('/api/v1', localConversationRoutes(browserSettings, authenticate));
    app.use('/api/v1', validationRoutes(validation, authenticate));
    const server = createServer(app);
    try {
      const port = await loopback(server);
      await browserJourney({ account: browserAccount, idea: browserIdea, url: 'http://127.0.0.1:' + port + '/api/v1',
        token, allowed: new Set(), researchCase: { conversation: browserConversation, addNewerEvidence: () => fixture.query(`
          INSERT INTO public."EvidenceRecord" (id,"ideaId",origin,finding)
          VALUES ${Array.from({ length: 25 }, (_, index) =>
            `($${index + 2},$1,'USER_REPORT','Fixture evidence on the newer page')`).join(',')}`,
        [browserIdea, ...Array.from({ length: 25 }, () => randomUUID())]) } });
      const browserAssumptions = (await validation.assumptions(browserPrincipal, browserIdea, {})).items;
      assert.equal(browserAssumptions.length, 1);
      await assert.rejects(validation.links(principal, browserAssumptions[0].id, {}), { code: 'RESOURCE_NOT_FOUND' });
      await assert.rejects(validation.experiments(principal, browserIdea, {}, '3'), { code: 'RESOURCE_NOT_FOUND' });
      const browserExperiments = (await validation.experiments(browserPrincipal, browserIdea, {}, '3')).items;
      assert.equal(browserExperiments.length, 1);
      assert.equal(browserExperiments[0].assumptionId, browserAssumptions[0].id);
      const browserLearnings = (await validation.learnings(browserPrincipal, browserIdea, {}, '3')).items;
      assert.equal(browserLearnings.length, 1);
      assert.equal(browserLearnings[0].experimentId, browserExperiments[0].id);
      assert.equal(browserLearnings[0].evidenceIds.length, 1);
      const newestEvidence = await browserReads.listEvidence(browserPrincipal, browserIdea, {});
      assert.ok(newestEvidence.page.nextCursor);
      const olderEvidence = await browserReads.listEvidence(browserPrincipal, browserIdea, { cursor: newestEvidence.page.nextCursor });
      assert.deepEqual(browserLearnings[0].evidenceIds, olderEvidence.items.filter(item => item.origin === 'SYNTHETIC').map(item => item.id));
      await assert.rejects(validation.learnings(principal, browserIdea, {}, '3'), { code: 'RESOURCE_NOT_FOUND' });
      const jobs = await browserReads.listJobs(browserPrincipal, browserIdea, {});
      assert.equal(jobs.items.length, 1);
      assert.equal(jobs.items[0].status, 'SUCCEEDED');
      assert.equal((await browserReads.listEvidence(browserPrincipal, browserIdea, {})).page.hasMore, true);
      await assert.rejects(browserReads.job(principal, jobs.items[0].id), { code: 'RESOURCE_NOT_FOUND' });
      await assert.rejects(browserReads.listEvidence(principal, browserIdea, {}), { code: 'RESOURCE_NOT_FOUND' });
    } finally {
      await new Promise(resolve => server.close(resolve));
      await browserRuntime.close();
    }
  } finally {
    await client.$disconnect();
    await pool.end();
    await consentClient.$disconnect();
    await consentPool.end();
    await validationClient.$disconnect();
    await validationPool.end();
  }
}

async function exercise({ pools, redisUrl, prefix, queue, prisma, submissionPrisma, memoryPrisma, run, credentials, trusted, startServer, startConsumer,
  testContext }) {
  const { fixture } = pools;
  const account = randomUUID(), idea = randomUUID(), first = randomUUID(), second = randomUUID();
  const subject = 'fixture-' + account, instance = 'm05-t02-fixture';
  const digest = createHash('sha256').update(subject).digest('hex');
  await fixture.query('INSERT INTO "UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey","updatedAt") VALUES ($1,$2,$3,$4,now())',
    [account, subject, instance, digest]);
  await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,\'Synthetic idea\',now())', [idea, account]);
  await fixture.query('INSERT INTO "Conversation" (id,"ideaId","updatedAt") VALUES ($1,$3,now()),($2,$3,now())', [first, second, idea]);
  const principal = { localUserId: account, clerkSubject: subject, clerkInstanceId: instance, accountStatus: 'ACTIVE',
    subjectKeys: [{ version: 1, digest }] };
  if (trusted) {
    const consentPool = new Pool({ host: '127.0.0.1', port: 55439, database,
      user: 'fl_p8_conversations', password: credentials.consent, connectionTimeoutMillis: 1000, statement_timeout: 3000 });
    const consentClient = new PrismaClient({ adapter: new PrismaPg(consentPool) });
    try {
      const loadDecision = trusted.decision('founders-lens:local-workspace:update-research-consent', consentPool);
      const approved = await loadDecision();
      const access = localConversationOperations(consentClient, trusted.ledger.authority, randomBytes(32), {
        read: async () => (await loadDecision()).expiresAt,
        consent: { target: approved.primaryTarget, verify: async () => (await loadDecision()).expiresAt }
      });
      assert.equal((await access.conversation(principal, second)).proactiveResearch, false);
      const optedIn = await access.consent(principal, second, '"v1"', true);
      assert.equal(optedIn.proactiveResearch, true);
      assert.equal(optedIn.version, 2);
      await assert.rejects(access.consent(principal, second, '"v1"', false), { status: 412 });
      const optedOut = await access.consent(principal, second, '"v2"', false);
      assert.equal(optedOut.version, 3);
      assert.equal((await access.conversation(principal, second)).proactiveResearch, false);
    } finally {
      await consentClient.$disconnect();
      await consentPool.end();
    }
  }
  const accountScope = JSON.stringify(['ACCOUNT', instance, 1, digest, 'ALL']);
  const ideaScope = JSON.stringify(['IDEA', instance, account, idea]);
  const evidence = (scope, { nonce }) => {
    if (scope !== accountScope && scope !== ideaScope) return null;
    const now = Date.now();
    return { scope, nonce, verdict: 'CLEAR', observedAt: now, validUntil: now + 2000 };
  };
  let shortAdmission = false, admissionExpiry, useTrusted = false;
  const apiAuthority = { async lookup(scope, query) {
    const proof = evidence(suppressionScopeKey(scope), query);
    if (shortAdmission && proof) {
      admissionExpiry ??= proof.observedAt + 400;
      proof.validUntil = admissionExpiry;
    }
    return proof && { ...proof, integrity: 'VERIFIED', coverage: 'COMPLETE', authority: 'INDEPENDENT', epoch: run };
  } };
  const fixtureToken = 'test.' + secret() + '.fixture';
  const authenticate = async request => request.get('authorization') === 'Bearer ' + fixtureToken ? principal : null;
  const app = express();
  const reviewPurpose = 'founders-lens:local-workspace:memory-review';
  const verifiedReview = trusted?.decision(reviewPurpose, pools.memoryReview);
  let verifyReview = verifiedReview;
  const review = trusted && memoryReviewService(memoryPrisma, trusted.ledger.authority, randomBytes(32), () => verifyReview());
  if (review) app.use('/api/v1', memoryReviewRoutes(review, authenticate));
  const groqSettings = { model: 'openai/gpt-oss-20b', priceVersion: 'v1:groq-gpt-oss-20b',
    maximumMicrosPerMillionTokens: '300000', budgetMicros: '1575', tokenBudget: '5248',
    requestsPerMinute: '1', maximumAdmissions: '1', accountId: account, conversationId: first,
    syntheticTextSha256: createHash('sha256').update('Synthetic USER').digest('hex') };
  const groqPolicy = groqCase ? localGenerationPolicy(groqSettings) : undefined;
  const admissionPolicy = groqPolicy?.policy ?? meteredPolicy;
  const trustedSubmission = trusted && createSubmissionService(createSubmissionRepository(submissionPrisma),
    trusted.ledger.authority, { clock: () => new Date(), policy: admissionPolicy, executionAdmission: trusted.decision('submit'),
      ...(groqPolicy && { allowSubmission: (actor, id, text) => groqPolicy.allows(actor.localUserId, id, text) }),
      cursorSecret: randomBytes(32) });
  const trustedAdmission = trustedSubmission && submissionRoutes(trustedSubmission, authenticate, { submitOnly: true });
  // The browser proxy can submit on behalf of the fixture. Allow only the
  // scripted message text even if someone manually opens the loopback page.
  app.post('/api/v1/conversations/:conversationId/messages', express.json({ limit: '128kb' }), (req, res, next) => {
    if (!fixtureMessages.has(req.body?.content)) {
      return res.status(400).json({ error: { code: 'FIXTURE_INPUT_DENIED' } });
    }
    next();
  });
  if (trustedAdmission) app.use('/api/v1', (req, res, next) => useTrusted ? trustedAdmission(req, res, next) : next());
  app.use('/api/v1', submissionRoutes(createSubmissionService(createSubmissionRepository(prisma), apiAuthority,
    { clock: () => new Date(), policy, cursorSecret: randomBytes(32) }), authenticate));
  app.use('/api/v1', generationRoutes(createGenerationService(createGenerationRepository(prisma, policy), apiAuthority), authenticate,
    { events: true }));
  if (browserMode) app.use('/api/v1', localConversationRoutes(localConversationOperations(prisma, apiAuthority, randomBytes(32),
    { read: async () => Date.now() + 10_000, create: async () => Date.now() + 10_000 }), authenticate));
  const server = app.listen(0, '127.0.0.1');
  startServer(server);
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function request(path, expected, { method = 'GET', key, body } = {}) {
    const response = await fetch(url + path, { method, headers: { Authorization: 'Bearer ' + fixtureToken,
      ...(key && { 'Idempotency-Key': key }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, result.error?.code);
    return result;
  }
  const convo = id => '/conversations/' + id;
  const submit = (id, expected = 202, key = randomUUID(), body = { clientSubmissionId: randomUUID(), content: 'Synthetic USER' }) =>
    request(convo(id) + '/messages', expected, { method: 'POST', key, body });
  const status = id => request('/generations/' + id, 200);
  const observe = id => fetch(url + '/generations/' + id + '/events', {
    headers: { Authorization: 'Bearer ' + fixtureToken, Accept: 'text/event-stream' },
    signal: AbortSignal.timeout(8000)
  });
  const cancel = (id, expected = 202) => request('/generations/' + id + '/cancel', expected, { method: 'POST', key: randomUUID() });
  const history = id => request(convo(id) + '/messages', 200);
  const ledger = async id => (await fixture.query('SELECT "reservationState","measuredUnits" FROM "UsageLedger" WHERE "reservationId"=$1',
    [id])).rows[0];
  const outbox = async id => {
    const { rows } = await fixture.query('SELECT id,status,"lastErrorCode" FROM "OutboxEvent" WHERE "aggregateId"=$1', [id]);
    assert.equal(rows.length, 1);
    return rows[0];
  };

  let fake, lastContext, beforePublication, approvedContextAttempt, beforeInvocation, expire = false, dispatchDenied = false, executions = 0;
  const allowed = new Set(), work = generationRepository(pools.worker, { singleInvocation: true });
  const founderProvider = deterministicFounderProvider();
  const worker = generationWorker({
    ...work,
    readContext(scope, epoch, expiry) {
      return scope.id === approvedContextAttempt?.id
        ? verifyContextProjection(credentials, scope.id, epoch, scope.contextEpoch, undefined, approvedContextAttempt.memory,
          approvedContextAttempt.originalEpoch !== undefined && approvedContextAttempt.originalEpoch !== scope.contextEpoch)
        : work.readContext(scope, epoch, expiry);
    },
    async markInvocation(...args) {
      await beforeInvocation?.(...args);
      return work.markInvocation(...args);
    },
    async finish(...args) {
      await beforePublication?.(...args);
      return work.finish(...args);
    }
  }, async (scope, query) => {
    const proof = evidence(scope, query);
    return expire && proof ? { ...proof, validUntil: proof.observedAt } : proof;
  }, id => allowed.has(id), undefined, Date.now, async (context, signal) => {
    executions++;
    lastContext = context;
    if (executions === 1) return (await founderProvider.generate(founderPrompt(context), signal)).text;
    return fake ? fake() : syntheticContextResponse(context);
  });
  const consumer = generationConsumer(redisUrl, prefix, worker, Number(redisUrl.port));
  startConsumer(consumer);
  await consumer.waitUntilReady();

  async function poll(id) {
    const { id: eventId } = await outbox(id);
    allowed.add(id);
    const repository = outboxRepository(pools.dispatch, [eventId]);
    const pump = dispatcher(repository, generationQueue(redisUrl, prefix, undefined, Number(redisUrl.port)),
      async (scope, query) => dispatchDenied ? null : evidence(scope, query), () => {});
    try { await pump.poll(); } finally { await pump.close(); }
    return eventId;
  }
  async function delivered(id) {
    await poll(id);
    assert.equal((await outbox(id)).status, 'PUBLISHED');
    const job = await queue.getJob(id);
    assert.equal(job.name, 'generation.requested');
    assert.deepEqual(job.data, { generationId: id });
    return job;
  }
  async function terminal(id, state) {
    return until(async () => {
      const value = await status(id);
      return value.status === state && value;
    });
  }

  if (browserMode) {
    return browserJourney({ account, idea, url, token: fixtureToken, allowed, delivered,
      setFake: next => { fake = next; },
      async verifyUsage(id, conversationId) {
        const completed = await status(id);
        assert.ok(completed.selected && completed.outputMessageId);
        assert.deepEqual(await ledger(id), { reservationState: 'SETTLED', measuredUnits: '1.00000' });
        assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "conversationId"=$1', [conversationId])).rowCount, 2);
      } });
  }

  const key = randomUUID(), body = { clientSubmissionId: randomUUID(), content: 'Synthetic USER' };
  assert.equal((await submit(first, 400, randomUUID(),
    { clientSubmissionId: randomUUID(), content: 'Unscripted test sentinel' })).error.code, 'FIXTURE_INPUT_DENIED');
  assert.deepEqual((await history(first)).items, []);
  // Hold the real account lock until the admitted evidence expires.
  const blocker = await pools.api.connect();
  let expiredSubmission;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM "UserAccount" WHERE id=$1 FOR UPDATE', [account]);
    shortAdmission = true;
    expiredSubmission = submit(first, 503);
    void expiredSubmission.catch(() => {});
    await until(async () => (await pools.api.query(`SELECT EXISTS (SELECT FROM pg_stat_activity
      WHERE usename=current_user AND cardinality(pg_blocking_pids(pid))>0) AS waiting`)).rows[0].waiting);
    await sleep(Math.max(0, admissionExpiry - Date.now()) + 20);
    await blocker.query('COMMIT');
    assert.equal((await expiredSubmission).error.code, 'DEPENDENCY_UNAVAILABLE');
  } finally {
    shortAdmission = false;
    try { await blocker.query('ROLLBACK'); } finally { blocker.release(); }
  }
  assert.deepEqual((await history(first)).items, []);
  useTrusted = Boolean(trusted);
  const admitted = await submit(first, 202, key, body);
  if (trusted) await verifyResearchAdmission({ trusted, fixture, principal, idea, first, messageId: admitted.messageId,
    credentials, redisUrl, prefix });
  const id = admitted.generationId;
  assert.deepEqual(await submit(first, 202, key, body), admitted);
  if (trusted) {
    if (groqCase) {
      assert.equal((await submit(second, 404)).error.code, 'RESOURCE_NOT_FOUND');
      assert.equal((await submit(first, 409)).error.code, 'GENERATION_IN_PROGRESS');
    } else {
      assert.equal((await submit(second, 429)).error.code, 'QUOTA_EXCEEDED');
      await submit(second, 413, randomUUID(), { clientSubmissionId: randomUUID(), content: correctionMessage });
    }
    assert.deepEqual(await trustedSubmission.correlate(principal, first, body.clientSubmissionId), {
      messageId: admitted.messageId, generationId: id
    });
    assert.deepEqual((await trustedSubmission.history(principal, first, {})).items.map(item => item.role), ['USER']);
    const trustedStatus = createGenerationService(createGenerationRepository(submissionPrisma, admissionPolicy),
      trusted.ledger.authority, async () => (await trusted.decision('status')()).expiresAt);
    assert.equal((await trustedStatus.status(principal, id)).status, 'PENDING');
  }
  useTrusted = false;
  assert.equal((await status(id)).status, 'PENDING');
  assert.equal((await outbox(id)).status, 'PENDING');
  assert.equal((await ledger(id)).reservationState, 'RESERVED');
  assert.equal((await fixture.query('SELECT id FROM "IdempotencyRecord" WHERE "accountId"=$1 AND "operationType"=$2',
    [account, submissionOperation])).rowCount, 1);
  assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "conversationId"=$1', [first])).rowCount, 1);
  if (trusted) {
    const authorize = decision => createExecutionAuthorizer(pools.contextVerifier, trusted.ledger.authority, decision, 'dispatch')(id);
    const timestamp = Date.now();
    for (const changes of [{ primaryTarget: '1:1' }, { authorityIdentity: '2:2' }, { subjectVersions: [1, 2] },
      { issuedAt: timestamp - 2000, expiresAt: timestamp - 1000 }]) {
      await assert.rejects(authorize(trusted.decision('dispatch', pools.contextVerifier, changes)));
    }
    const env = { ...trusted.env, FL_P9_LOCAL_RUNTIME: 'deterministic', FL_P9_DISPOSABLE: '1', FL_P9_MAX_ADMISSIONS: '1',
      P9_GEMINI_MODEL: 'gemini-3.1-flash-lite', FL_P9_SYNTHETIC_ACCOUNT: account, FL_P9_SYNTHETIC_CONVERSATION: first,
      FL_P9_SYNTHETIC_TEXT_SHA256: createHash('sha256').update(body.content).digest('hex'),
      FL_P9_DISPATCH_DECISION: trusted.signed('dispatch'), FL_P9_EXECUTE_DECISION: trusted.signed('execute'),
      FL_P9_REDIS_RUN: run, FL_P9_REDIS_URL: redisUrl.href,
      FL_P9_DISPATCH_DATABASE_URL: `postgresql://fl_p9_dispatch:${credentials.standaloneDispatch}@127.0.0.1:55439/${database}`,
      FL_P9_WORKER_DATABASE_URL: `postgresql://fl_p9_worker:${credentials.standaloneWorker}@127.0.0.1:55439/${database}`,
      FL_P9_VERIFIER_DATABASE_URL: `postgresql://fl_p9_context_verifier:${credentials.contextVerifier}@127.0.0.1:55439/${database}`,
      FL_P9_AUTHORITY_DATABASE_URL: `postgresql://ledger_reader:${credentials.authorityReader}@127.0.0.1:55440/suppression_proof`
    };
    if (groqCase) Object.assign(env, { FL_P9_PROVIDER: 'groq', P9_GROQ_MODEL: groqSettings.model,
      FL_P9_PRICE_VERSION: groqSettings.priceVersion, FL_P9_MAX_MICROS_PER_MILLION_TOKENS: groqSettings.maximumMicrosPerMillionTokens,
      FL_P9_BUDGET_MICROS: groqSettings.budgetMicros, FL_P9_ACCOUNT_TOKEN_BUDGET: groqSettings.tokenBudget,
      FL_P9_REQUESTS_PER_MINUTE: '1' });
    await assert.rejects(startLocalGeneration({ ...env, NODE_ENV: 'production' }));
    await assert.rejects(startLocalGeneration({ ...env, FL_P9_LOCAL_RUNTIME: 'gemini',
      FL_P9_GEMINI_CONFIRM: 'approve-one-synthetic-invocation' }));
    await assert.rejects(startLocalGeneration({ ...env, FL_P9_SYNTHETIC_CONVERSATION: randomUUID() }));
    await assert.rejects(startLocalGeneration({ ...env, FL_P9_DISPATCH_DECISION: undefined }));
    await assert.rejects(startLocalGeneration({ ...env, FL_P9_EXECUTE_DECISION: trusted.signed('execute',
      { issuedAt: timestamp - 2000, expiresAt: timestamp - 1000 }) }));
    await trusted.retained([1, 2]);
    try {
      await assert.rejects(startLocalGeneration(env));
      assert.equal((await outbox(id)).status, 'PENDING');
    } finally { await trusted.retained([1]); }
    await pools.authorityAdmin.query('REVOKE SELECT ON authority.coverage FROM ledger_reader');
    try {
      await assert.rejects(startLocalGeneration(env));
      assert.equal((await outbox(id)).status, 'PENDING');
      assert.equal(executions, 0);
    } finally {
      await pools.authorityAdmin.query('GRANT SELECT ON authority.coverage TO ledger_reader');
    }
    const broker = new Redis(redisUrl.href, { maxRetriesPerRequest: 0 });
    const standalone = new Queue('generation', { prefix: 'founders-lens-p9-local-' + run, connection: createIORedisClient(broker) });
    const restrictedWorker = new Pool({ connectionString: env.FL_P9_WORKER_DATABASE_URL });
    let runtime;
    const report = event => { if (event === 'P9_DETERMINISTIC_INVOCATION') executions++; };
    try {
      await assert.rejects(restrictedWorker.query('SELECT content FROM public."Message"'), { code: '42501' });
      await assert.rejects(restrictedWorker.query('SELECT * FROM public."ConfirmedMemory"'), { code: '42501' });
      await assert.rejects(restrictedWorker.query('DELETE FROM public."GenerationProviderReceipt"'), { code: '42501' });
      await assert.rejects(restrictedWorker.query('INSERT INTO p9_context.context_grant DEFAULT VALUES'), { code: '42501' });
      if (groqCase) {
        const events = [];
        const mockedGroq = groqFounderProvider('gsk_' + 'offline_synthetic_fixture', async () => {
          executions++;
          return groqCase === 'failure' ? Response.json({ error: { message: 'Fixture rejection' } }, { status: 503 })
            : Response.json({ id: 'chatcmpl-offline-groq', choices: [
              { finish_reason: 'stop', message: { role: 'assistant', content: 'Offline Groq answer' } }
            ], usage: { prompt_tokens: 85, completion_tokens: 130, total_tokens: 215 } });
        }, event => events.push(event));
        runtime = await startLocalGeneration(env, report, { deterministicProvider: mockedGroq });
        const completed = groqCase === 'success';
        const result = await terminal(id, completed ? 'COMPLETED' : 'FAILED');
        if (!completed) assert.deepEqual(result.error, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false });
        const job = await standalone.getJob(id);
        await until(async () => (await job.getState()) === 'completed');
        await job.retry('completed');
        await until(async () => (await job.getState()) === 'completed');
        assert.equal(executions, 1);
        assert.deepEqual(events, completed ? [] : ['GROQ_PROVIDER_UNAVAILABLE']);
        assert.deepEqual(await ledger(id), completed ? { reservationState: 'SETTLED', measuredUnits: '215.00000' }
          : { reservationState: 'RESERVED', measuredUnits: '0.00000' });
        const { rows } = await fixture.query(`SELECT "inputTokens","outputTokens","totalTokens"
          FROM public."GenerationProviderReceipt" WHERE "attemptId"=$1`, [id]);
        assert.deepEqual(rows, completed ? [{ inputTokens: 85, outputTokens: 130, totalTokens: 215 }] : []);
        assert.deepEqual((await history(first)).items.map(item => item.content),
          completed ? [body.content, 'Offline Groq answer'] : [body.content]);
        useTrusted = true;
        assert.equal((await submit(first, 429)).error.code, 'QUOTA_EXCEEDED');
        return;
      }
      const expireAttempt = () => fixture.query(`UPDATE "GenerationAttempt"
        SET "deadlineAt"=clock_timestamp()-interval '1 second' WHERE id=$1`, [id]);
      if (p9Fault === 'expiry') {
        await expireAttempt();
        runtime = await startLocalGeneration(env, report);
        await terminal(id, 'FAILED');
        assert.deepEqual(await ledger(id), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
        assert.equal(await standalone.getJob(id), undefined);
      } else if (p9Fault === 'authority-loss') {
        const observation = { text: 'Unpublished synthetic answer', responseId: 'offline-authority-loss',
          usage: { inputTokens: 17, outputTokens: 9, totalTokens: 26 } };
        runtime = await startLocalGeneration(env, report, {
          deterministicProvider: { async generate() { executions++; return observation; } },
          afterOfflineObservation: () => pools.authorityAdmin.query('REVOKE SELECT ON authority.coverage FROM ledger_reader')
        });
        try {
          await until(async () => (await ledger(id)).reservationState === 'SETTLED');
          const job = await standalone.getJob(id);
          // Do not restore authority until the worker attempted finalization and returned.
          await until(async () => (await job.getState()) === 'completed');
          assert.deepEqual((await history(first)).items.map(item => item.role), ['USER']);
          await expireAttempt();
        } finally {
          await pools.authorityAdmin.query('GRANT SELECT ON authority.coverage TO ledger_reader');
        }
        await terminal(id, 'FAILED');
        assert.deepEqual(await ledger(id), { reservationState: 'SETTLED', measuredUnits: '26.00000' });
        assert.equal((await fixture.query(`SELECT "responseId" FROM public."GenerationProviderReceipt"
          WHERE "attemptId"=$1`, [id])).rows[0].responseId, observation.responseId);
      } else if (p9Fault === 'crash') {
        const child = spawn(process.execPath, ['--input-type=module', '-e', `
          import { startLocalGeneration } from './apps/generation/local-generation-runtime.mjs';
          const runtime = await startLocalGeneration(process.env, () => {}, { deterministicProvider: {
            async generate() {
              console.log('OFFLINE_PROVIDER_ENTERED');
              return new Promise(() => {});
            }
          } });
          await runtime.finished;
        `], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'] });
        const exited = once(child, 'exit');
        let entered = false, output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => {
          output = (output + chunk).slice(-128);
          entered ||= output.includes('OFFLINE_PROVIDER_ENTERED');
        });
        try {
          await until(() => entered);
          executions++;
          assert.ok((await fixture.query(`SELECT "dispatchAuthorizedAt" FROM public."GenerationAttempt"
            WHERE id=$1`, [id])).rows[0].dispatchAuthorizedAt);
        } finally {
          child.kill('SIGKILL');
          await exited;
        }
        await expireAttempt();
        runtime = await startLocalGeneration(env, report);
        const failed = await terminal(id, 'FAILED');
        assert.deepEqual(failed.error, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false });
        assert.deepEqual(await ledger(id), { reservationState: 'RESERVED', measuredUnits: '0.00000' });
        assert.equal((await fixture.query(`SELECT "responseId" FROM public."GenerationProviderReceipt"
          WHERE "attemptId"=$1`, [id])).rowCount, 0);
      }
      if (p9Fault) {
        const correlated = await request(convo(first) + '/submissions/' + body.clientSubmissionId, 200);
        assert.equal(correlated.generationId, id);
        assert.equal(correlated.messageId, admitted.messageId);
        assert.deepEqual((await history(first)).items.map(item => item.role), ['USER']);
        assert.equal(executions, p9Fault === 'expiry' ? 0 : 1);
        return;
      }
      // Simulate a published outbox event that Redis lost before any claim.
      await pools.dispatch.query(`UPDATE "OutboxEvent" SET status='PUBLISHED',"publishedAt"=clock_timestamp()
        WHERE id=$1`, [(await outbox(id)).id]);
      assert.equal(await standalone.getJob(id), undefined);
      runtime = await startGenerationProcesses(env, report);
      assert.equal((await terminal(id, 'COMPLETED')).selected, true);
      assert.equal((await outbox(id)).status, 'PUBLISHED');
      const job = await standalone.getJob(id);
      assert.deepEqual(job.data, { generationId: id });
      await until(async () => (await job.getState()) === 'completed');
      await runtime.close();
      // Restart the same isolated namespace, then redeliver the completed job.
      runtime = await startGenerationProcesses(env, report);
      await job.retry('completed');
      await until(async () => (await job.getState()) === 'completed');
    } finally {
      await runtime?.close();
      await restrictedWorker.end();
      await standalone.close();
      broker.disconnect();
    }
  } else {
    const job = await delivered(id);
    assert.equal((await terminal(id, 'COMPLETED')).selected, true);
    await until(async () => (await job.getState()) === 'completed');
    await poll(id);
    await worker.process(job);
  }
  assert.equal(executions, 1);
  assert.equal((await cancel(id, 200)).status, 'COMPLETED');
  assert.deepEqual(await ledger(id), { reservationState: 'SETTLED', measuredUnits: trusted ? '26.00000' : '1.00000' });
  if (trusted) {
    const { rows } = await fixture.query(`SELECT "responseId","inputTokens","outputTokens","totalTokens"
      FROM public."GenerationProviderReceipt" WHERE "attemptId"=$1`, [id]);
    assert.deepEqual(rows, [{ responseId: 'p9-deterministic-observation', inputTokens: 17, outputTokens: 9, totalTokens: 26 }]);
    await assert.rejects(pools.worker.query('DELETE FROM public."GenerationProviderReceipt"'), { code: '42501' });
  }
  const initialTranscript = (await history(first)).items;
  assert.deepEqual(initialTranscript.map(item => item.role), ['USER', 'ASSISTANT']);
  assert.equal(initialTranscript[0].content, body.content);
  assert.match(initialTranscript[1].content, /Identify the assumption.*pass threshold/);
  if (trusted) {
    assert.equal(initialTranscript[0].assistantContent, undefined);
    assert.deepEqual(initialTranscript[1].assistantContent, {
      schemaVersion: 1, primaryStrategy: 'CHALLENGE', nextQuestion: 'What result would disprove this assumption?',
      citationRefs: [], proposalIds: [], actions: []
    });
    const claimText = 'The fixture recorded three trials.', qualification = 'Synthetic sample only.';
    const unrelatedIdea = randomUUID();
    await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,$3,now())',
      [unrelatedIdea, account, 'Separate citation fixture']);
    const seedEvidence = async (ideaId, trust) => {
      const id = randomUUID();
      await fixture.query(`INSERT INTO "EvidenceRecord"
      (id,"ideaId",origin,trust,finding,"sourceTitle","sourceLocator","retrievedAt",limitations)
      VALUES ($1,$2,'EXTERNAL_SOURCE',$3,$4,'Fixture source','https://example.invalid/evidence',now(),$5)`,
      [id, ideaId, trust, claimText, qualification]);
      return id;
    };
    const evidenceId = await seedEvidence(idea, 'SOURCE_CHECKED');
    const unrelatedEvidence = await seedEvidence(unrelatedIdea, 'SOURCE_CHECKED');
    const staleEvidence = await seedEvidence(idea, 'STALE');
    const reply = initialTranscript[1];
    const original = { text: reply.content, assistantContent: reply.assistantContent };
    const setCitation = citationRefs => fixture.query('UPDATE "Message" SET content=$2 WHERE id=$1',
      [reply.id, { ...original, assistantContent: { ...reply.assistantContent, citationRefs } }]);
    const citedHistory = createSubmissionService(createSubmissionRepository(submissionPrisma, true),
      trusted.ledger.authority, { clock: () => new Date(), cursorSecret: randomBytes(32) });
    const citation = { evidenceId, claimText, qualification };
    try {
      await setCitation([citation]);
      const accepted = await citedHistory.history(principal, first, {});
      assert.deepEqual(accepted.items.at(-1).assistantContent.citationRefs, [citation]);
      for (const unsupported of [{ ...citation, claimText: 'The fixture proved market demand.' },
        { ...citation, evidenceId: unrelatedEvidence }, { ...citation, evidenceId: staleEvidence },
        { ...citation, qualification: undefined }]) {
        await setCitation([unsupported]);
        await assert.rejects(citedHistory.history(principal, first, {}),
          error => error.failure('fixture').body.error.code === 'PROJECTION_UNAVAILABLE');
      }
    } finally {
      await fixture.query('UPDATE "Message" SET content=$2 WHERE id=$1', [reply.id, original]);
    }
  }

  const regenerationEntered = Promise.withResolvers();
  const resumeRegeneration = Promise.withResolvers();
  const callsBeforeRegeneration = executions;
  fake = async () => {
    regenerationEntered.resolve();
    await resumeRegeneration.promise;
    return 'Regenerated synthetic assistant';
  };
  const regenKey = randomUUID();
  const regenRequest = () => request(convo(first) + '/regenerations', 202, { method: 'POST', key: regenKey,
    body: { triggerMessageId: admitted.messageId } });
  const regenerated = await regenRequest();
  assert.equal((await status(id)).selected, true);
  try {
    await delivered(regenerated.id);
    await Promise.race([regenerationEntered.promise,
      sleep(4000).then(() => { throw new Error('Regeneration did not start'); })]);
    const observation = await observe(regenerated.id);
    assert.equal(observation.status, 200);
    const reader = observation.body.getReader();
    try {
      let firstFrame = '';
      while (!firstFrame.includes('\n\n')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        firstFrame += Buffer.from(chunk.value).toString('utf8');
      }
      assert.match(firstFrame, /^event: generation\.status\ndata: .*"status":"RUNNING"/);
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    assert.equal((await status(regenerated.id)).status, 'RUNNING');
    assert.equal((await status(id)).selected, true);
  } finally { resumeRegeneration.resolve(); }
  const replacement = await terminal(regenerated.id, 'COMPLETED');
  for (let index = 0; index < 2; index++) {
    const reconnection = await observe(regenerated.id);
    assert.equal(reconnection.status, 200);
    const frames = await reconnection.text();
    assert.equal([...frames.matchAll(/^event: generation\.completed$/gm)].length, 1);
    assert.ok(frames.includes(replacement.outputMessageId));
  }
  assert.equal(executions, callsBeforeRegeneration + 1);
  assert.deepEqual(await regenRequest(), regenerated);
  assert.equal((await status(id)).selected, false);
  const reconciled = (await history(first)).items;
  assert.equal(reconciled.filter(item => item.role === 'ASSISTANT').length, 1);
  assert.equal(reconciled.at(-1).id, replacement.outputMessageId);
  assert.equal(reconciled.at(-1).content, 'Regenerated synthetic assistant');

  async function seedMemory(ideaId, message, state = 'ACTIVE', actor = account, sourceMessage) {
    const memory = randomUUID(), content = { text: message };
    const proposal = sourceMessage ? randomUUID() : undefined;
    await fixture.query(`INSERT INTO "ConfirmedMemory" (id,"ideaId",kind,"currentContent",status,"updatedAt")
      VALUES ($1,$2,'FACT',$3,$4,now())`, [memory, ideaId, content, state]);
    if (proposal) await fixture.query(`INSERT INTO "MemoryProposal"
      (id,"ideaId","sourceMessageId","resultMemoryId",kind,candidate,status,"reviewedById","reviewedAt")
      VALUES ($1,$2,$3,$4,'FACT',$5,'ACCEPTED',$6,now())`, [proposal, ideaId, sourceMessage, memory, content, actor]);
    await fixture.query(`INSERT INTO "MemoryRevision" (id,"memoryId",version,content,"actorId",provenance)
      VALUES ($1,$2,1,$3,$4,$5)`, [randomUUID(), memory, content, actor, proposal ? { proposalId: proposal } : {}]);
    return memory;
  }
  async function removeMemory(memory) {
    const removal = await fixture.connect();
    try {
      await removal.query('BEGIN');
      const { rows: [{ contextEpoch }] } = await removal.query(`UPDATE "Idea"
        SET "contextEpoch"="contextEpoch"+1 WHERE id=$1 RETURNING "contextEpoch"`, [idea]);
      const tombstone = { removed: true };
      const { rows: [removed] } = await removal.query(`UPDATE "ConfirmedMemory"
        SET status='REMOVED',"currentVersion"="currentVersion"+1,"currentContent"=$2,"updatedAt"=now()
        WHERE id=$1 AND "ideaId"=$3 AND status='ACTIVE' RETURNING "currentVersion"`, [memory, tombstone, idea]);
      await removal.query(`INSERT INTO "MemoryRevision" (id,"memoryId",version,content,"actorId")
        VALUES ($1,$2,$3,$4,$5)`, [randomUUID(), memory, removed.currentVersion, tombstone, account]);
      await removal.query('COMMIT');
      return contextEpoch;
    } finally {
      await removal.query('ROLLBACK');
      removal.release();
    }
  }
  const otherIdea = randomUUID();
  await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,$3,now())',
    [otherIdea, account, 'Other synthetic idea']);
  const reviewed = await seedMemory(idea, 'Reviewed channel is referrals', 'ACTIVE', account, admitted.messageId);
  await seedMemory(otherIdea, 'Other idea confidential marker');
  const foreign = randomUUID(), foreignIdea = randomUUID();
  await fixture.query('INSERT INTO "UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey","updatedAt") VALUES ($1,$2,$3,$4,now())',
    [foreign, 'fixture-' + foreign, instance, createHash('sha256').update(foreign).digest('hex')]);
  await fixture.query('INSERT INTO "Idea" (id,"ownerId",title,"updatedAt") VALUES ($1,$2,$3,now())',
    [foreignIdea, foreign, 'Foreign synthetic idea']);
  await seedMemory(foreignIdea, 'Foreign account confidential marker', 'ACTIVE', foreign);
  await seedMemory(idea, 'Wrong approval actor confidential marker', 'ACTIVE', foreign, admitted.messageId);
  await fixture.query(`INSERT INTO "MemoryProposal" (id,"ideaId",kind,candidate)
    VALUES ($1,$2,'FACT',$3)`, [randomUUID(), idea, { text: 'Pending confidential marker' }]);
  let contextReady, finishFollowUp;
  const followUpContext = new Promise(resolve => { contextReady = resolve; });
  const followUpGate = new Promise(resolve => { finishFollowUp = resolve; });
  fake = async () => {
    contextReady();
    await followUpGate;
    return syntheticContextResponse(lastContext);
  };
  const followUp = await submit(first, 202, randomUUID(),
    { clientSubmissionId: randomUUID(), content: correctionMessage });
  await delivered(followUp.generationId);
  try {
    await Promise.race([followUpContext, sleep(4000).then(() => { throw new Error('Follow-up did not enter the worker'); })]);
    const active = await work.scope(followUp.generationId);
    const { rows: [{ leaseEpoch }] } = await fixture.query('SELECT "leaseEpoch" FROM "GenerationAttempt" WHERE id=$1', [active.id]);
    await verifyContextProjection(credentials, active.id, leaseEpoch, active.contextEpoch, replacement.outputMessageId, reviewed);
  } finally {
    finishFollowUp();
    fake = undefined;
  }
  await terminal(followUp.generationId, 'COMPLETED');
  assert.equal(lastContext.current.id, followUp.messageId);
  assert.equal(lastContext.current.text.length, 1200);
  assert.equal(lastContext.current.truncated, true);
  assert.deepEqual(lastContext.previous.map(turn => [turn.user.id, turn.assistant?.id]),
    [[admitted.messageId, replacement.outputMessageId]]);
  assert.deepEqual(lastContext.memory.map(item => item.id), [reviewed]);
  const answer = (await history(first)).items.at(-1).content;
  assert.ok(answer.includes(correction));
  assert.ok(answer.includes('Reviewed channel is referrals'));
  assert.doesNotMatch(answer, /confidential marker|outside the bound/);
  assert.notEqual(answer, initialTranscript[1].content);
  assert.deepEqual(await ledger(followUp.generationId), { reservationState: 'SETTLED', measuredUnits: '1.00000' });

  const earlySubmission = await submit(second);
  const early = earlySubmission.generationId;
  assert.equal((await cancel(early)).status, 'CANCEL_REQUESTED');
  await poll(early);
  assert.equal(await queue.getJob(early), undefined);
  await worker.recover([early]);
  assert.equal((await status(early)).status, 'CANCELLED');
  assert.match(await (await observe(early)).text(), /^event: generation\.cancelled\n/);
  assert.equal((await ledger(early)).reservationState, 'RELEASED');

  let entered, resume;
  const started = new Promise(resolve => { entered = resolve; });
  fake = () => new Promise(resolve => { resume = resolve; entered(); });
  const during = (await submit(second)).generationId;
  await delivered(during);
  await Promise.race([started, sleep(4000).then(() => { throw new Error('Fake did not start'); })]);
  assert.deepEqual(lastContext.previous.map(turn => [turn.user.id, turn.assistant?.id]), [[earlySubmission.messageId, undefined]]);
  assert.deepEqual(lastContext.memory.map(item => item.id), [reviewed]);
  assert.equal((await status(during)).status, 'RUNNING');
  try {
    const active = await work.scope(during);
    const { rows: [{ leaseEpoch }] } = await fixture.query('SELECT "leaseEpoch" FROM "GenerationAttempt" WHERE id=$1', [during]);
    if (!browserMode) await verifyContextProjection(credentials, during, leaseEpoch, active.contextEpoch);
    const read = (id, epoch, contextEpoch, expiry = Date.now() + 1000) => pools.worker.query(
      'SELECT m06_context.read_attempt($1,$2,$3,$4) AS context', [id, epoch, contextEpoch, expiry])
      .then(({ rows }) => rows[0].context);
    assert.equal(await read(during, leaseEpoch, active.contextEpoch + 1), null);
    assert.equal(await read(during, leaseEpoch + 1, active.contextEpoch), null);
    assert.equal(await read(during, leaseEpoch, active.contextEpoch, Date.now() - 1), null);
    assert.equal(await work.readContext({ ...active, accountId: foreign }, leaseEpoch, Date.now() + 1000), undefined);
    assert.equal(await work.readContext({ ...active, subjectKeyVersion: active.subjectKeyVersion + 1 },
      leaseEpoch, Date.now() + 1000), undefined);
    const reorderedScope = Object.fromEntries(Object.entries(active).reverse());
    assert.equal((await work.readContext(reorderedScope, leaseEpoch, Date.now() + 1000)).current.id,
      active.triggerMessageId);
    const removed = await seedMemory(idea, 'Removed confidential marker', 'REMOVED');
    assert.notEqual(removed, reviewed);
    const visible = await read(during, leaseEpoch, active.contextEpoch);
    assert.deepEqual(visible.previous, []);
    assert.deepEqual(visible.memory.map(item => item.id), [reviewed]);
    const deletion = randomUUID();
    await fixture.query(`INSERT INTO "DataOperation"
      (id,"accountId","ideaId",kind,"deadlineAt","clerkInstanceId","ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
      VALUES ($1,$2,$3,'DELETE_IDEA',now()+interval '120 seconds',$4,$5,$6,'DELETION_REQUESTED','synthetic')`,
    [deletion, account, idea, instance, digest, 'context:' + run]);
    try { assert.equal(await read(during, leaseEpoch, active.contextEpoch), null); }
    finally { await fixture.query('DELETE FROM "DataOperation" WHERE id=$1', [deletion]); }
    assert.equal((await cancel(during)).status, 'CANCEL_REQUESTED');
    if (!browserMode) {
      const revokedAfterCancel = await seedMemory(idea, 'Synthetic cancellation race memory', 'ACTIVE', account, admitted.messageId);
      beforePublication = async scope => {
        if (scope.id === during) assert.equal(await removeMemory(revokedAfterCancel), scope.contextEpoch + 1);
      };
    }
  }
  finally { resume('Discarded by cancellation'); }
  await terminal(during, 'CANCELLED');
  beforePublication = undefined;
  assert.equal((await ledger(during)).reservationState, 'SETTLED');
  assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "generationAttemptId"=$1', [during])).rowCount, 0);

  fake = async () => {
    if (browserMode) expire = true;
    return 'Synthetic candidate before publication';
  };
  const known = (await submit(second)).generationId;
  const callsBeforeKnown = executions;
  if (!browserMode) approvedContextAttempt = { id: known, memory: reviewed };
  dispatchDenied = true;
  const deniedEvent = await poll(known);
  assert.equal(await queue.getJob(known), undefined);
  assert.equal((await outbox(known)).lastErrorCode, 'SUPPRESSION_UNAVAILABLE');
  await fixture.query('UPDATE "OutboxEvent" SET "nextAttemptAt"=now() WHERE id=$1', [deniedEvent]);
  dispatchDenied = false;
  const publication = Promise.withResolvers();
  const resumePublication = Promise.withResolvers();
  if (!browserMode) beforePublication = async (scope, epoch, candidate) => {
    if (scope.id === known && candidate) {
      publication.resolve({ scope, epoch });
      await resumePublication.promise;
    }
  };
  let knownJob;
  try {
    knownJob = await delivered(known);
    if (!browserMode) {
      const { scope: stale, epoch } = await Promise.race([publication.promise,
        sleep(4000).then(() => { throw new Error('Candidate did not reach publication'); })]);
      assert.deepEqual(lastContext.memory.map(item => item.id), [reviewed]);
      assert.equal(await removeMemory(reviewed), stale.contextEpoch + 1);
      assert.equal(await work.heartbeat(stale, epoch), undefined);
      assert.equal(await work.finish(stale, epoch - 1, null, Date.now() + 1000), false);
    }
  } finally {
    beforePublication = undefined;
    resumePublication.resolve();
  }
  await until(async () => (await knownJob.getState()) === 'completed');
  expire = false;
  assert.equal((await status(known)).status, browserMode ? 'RUNNING' : 'FAILED');
  if (!browserMode) {
    assert.deepEqual((await status(known)).error, { code: 'CONTEXT_CHANGED', retryable: false });
    assert.equal((await fixture.query('SELECT "errorCode" FROM "GenerationAttempt" WHERE id=$1', [known])).rows[0].errorCode,
      'CONTEXT_CHANGED');
  }
  assert.equal((await status(known)).selected, false);
  const scope = await work.scope(known);
  const { rows: [attempt] } = await fixture.query('SELECT "leaseEpoch" FROM "GenerationAttempt" WHERE id=$1', [known]);
  assert.equal((await ledger(known)).reservationState, browserMode ? 'RESERVED' : 'SETTLED');
  const expireLease = id => fixture.query('UPDATE "GenerationAttempt" SET "leaseUntil"=now()-interval \'1 second\' WHERE id=$1', [id]);
  if (browserMode) await expireLease(known);
  assert.equal(await work.readContext(scope, attempt.leaseEpoch, Date.now() + 1000), undefined);
  assert.equal(await work.heartbeat(scope, attempt.leaseEpoch), false);
  await worker.recover([known]);
  await worker.recover([known]);
  assert.equal((await status(known)).status, 'FAILED');
  assert.equal(executions, callsBeforeKnown + 1);
  assert.deepEqual(await ledger(known), { reservationState: 'SETTLED', measuredUnits: '1.00000' });
  assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "generationAttemptId"=$1', [known])).rowCount, 0);
  assert.equal((await status(followUp.generationId)).selected, true);

  if (!browserMode) {
    const revocable = await seedMemory(idea, 'Second approved synthetic memory', 'ACTIVE', account, admitted.messageId);
    const preDispatch = (await submit(second)).generationId;
    const before = await work.scope(preDispatch);
    approvedContextAttempt = { id: preDispatch, memory: revocable, originalEpoch: before.contextEpoch };
    const projected = Promise.withResolvers();
    const resumeAdmission = Promise.withResolvers();
    const callsBefore = executions;
    beforeInvocation = async (scope, lease) => {
      if (scope.id === preDispatch) {
        projected.resolve(lease);
        await resumeAdmission.promise;
      }
    };
    let job, lease;
    try {
      job = await delivered(preDispatch);
      lease = await Promise.race([projected.promise,
        sleep(4000).then(() => { throw new Error('Projection did not reach dispatch admission'); })]);
      assert.deepEqual(await ledger(preDispatch), { reservationState: 'RESERVED', measuredUnits: '0.00000' });
      assert.equal(await removeMemory(revocable), before.contextEpoch + 1);
    } finally {
      beforeInvocation = undefined;
      resumeAdmission.resolve();
    }
    await until(async () => (await job.getState()) === 'completed');
    assert.equal(executions, callsBefore);
    assert.deepEqual((await status(preDispatch)).error, { code: 'CONTEXT_CHANGED', retryable: false });
    const { rows: [attempt] } = await fixture.query(`SELECT status,"errorCode","contextEpoch","dispatchAuthorizedAt",
      "executionAttempts","leaseEpoch" FROM "GenerationAttempt" WHERE id=$1`, [preDispatch]);
    assert.deepEqual(attempt, { status: 'FAILED', errorCode: 'CONTEXT_CHANGED', contextEpoch: before.contextEpoch + 1,
      dispatchAuthorizedAt: null, executionAttempts: 1, leaseEpoch: lease });
    assert.deepEqual(await ledger(preDispatch), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
    assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "generationAttemptId"=$1', [preDispatch])).rowCount, 0);
  }

  const unknown = (await submit(second)).generationId;
  const event = await outbox(unknown);
  const due = () => fixture.query('UPDATE "OutboxEvent" SET "nextAttemptAt"=now() WHERE id=$1', [event.id]);
  const claims = outboxRepository(pools.dispatch, [event.id]);
  const { events: [stale] } = await claims.claim();
  await fixture.query('UPDATE "OutboxEvent" SET "leaseUntil"=now()-interval \'1 second\' WHERE id=$1', [event.id]);
  const { events: [current] } = await claims.claim();
  assert.equal(current.claimEpoch, stale.claimEpoch + 1);
  assert.equal(await claims.acknowledge(stale), false);
  assert.equal(await claims.fail(current, 'INELIGIBLE', 0), 'PENDING');
  // An otherwise valid intent must fail if the fixture supplies an unused
  // column. Confirm the denial leaves both the deletion and dispatch state intact.
  const deniedOperation = randomUUID();
  const beforeDeniedInsert = await outbox(unknown);
  await assert.rejects(fixture.query(`INSERT INTO "DataOperation"
    (id,"accountId","ideaId",kind,"deadlineAt","clerkInstanceId","ownerSubjectKey","deletionScopeKey","deletionState","policyVersion",status)
    VALUES ($1,$2,$3,'DELETE_IDEA',now()+interval '120 seconds',$4,$5,$6,'DELETION_REQUESTED','synthetic','REQUESTED')`,
  [deniedOperation, account, idea, instance, digest, 'denied:' + run]), { code: '42501' });
  assert.equal((await fixture.query('SELECT id FROM "DataOperation" WHERE id=$1', [deniedOperation])).rowCount, 0);
  assert.deepEqual(await outbox(unknown), beforeDeniedInsert);
  for (const kind of ['DELETE_IDEA', 'DELETE_ACCOUNT']) {
    const operation = randomUUID();
    const inserted = await fixture.query(`INSERT INTO "DataOperation"
      (id,"accountId","ideaId",kind,"deadlineAt","clerkInstanceId","ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
      VALUES ($1,$2,$3,$4,now()+interval '120 seconds',$5,$6,$7,'DELETION_REQUESTED','synthetic')`,
    [operation, account, kind === 'DELETE_IDEA' ? idea : null, kind, instance, digest, kind + ':' + run]);
    assert.equal(inserted.rowCount, 1);
    try {
      await due();
      await poll(unknown);
      assert.equal(await queue.getJob(unknown), undefined);
      assert.equal((await outbox(unknown)).lastErrorCode, 'INELIGIBLE');
    } finally { await fixture.query('DELETE FROM "DataOperation" WHERE id=$1', [operation]); }
  }
  await due();
  let uncertainInvocations = 0;
  const freshProjection = Promise.withResolvers();
  fake = async () => {
    uncertainInvocations++;
    freshProjection.resolve(lastContext);
    expire = true;
    throw new Error('Synthetic uncertain invocation');
  };
  const unknownJob = await delivered(unknown);
  await until(async () => (await unknownJob.getState()) === 'completed');
  if (!browserMode) {
    assert.equal(uncertainInvocations, 1);
    assert.deepEqual((await freshProjection.promise).memory, []);
    const fresh = await work.scope(unknown);
    const { rows: [{ leaseEpoch }] } = await fixture.query('SELECT "leaseEpoch" FROM "GenerationAttempt" WHERE id=$1', [unknown]);
    await verifyContextProjection(credentials, unknown, leaseEpoch, fresh.contextEpoch, undefined, null);
  }
  expire = false;
  await expireLease(unknown);
  await worker.recover([unknown]);
  await worker.recover([unknown]);
  const uncertain = await status(unknown);
  assert.equal(uncertain.status, 'FAILED');
  assert.deepEqual(uncertain.error, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false });
  assert.match(await (await observe(unknown)).text(), /^event: generation\.failed\n/);
  assert.equal(uncertainInvocations, 1);
  assert.equal((await ledger(unknown)).reservationState, 'RESERVED');
  assert.equal((await submit(first, 429)).error.code, 'QUOTA_EXCEEDED');

  if (trusted) {
    const evaluation = randomUUID();
    await fixture.query('INSERT INTO "Conversation" (id,"ideaId","updatedAt") VALUES ($1,$2,now())', [evaluation, idea]);
    const evaluationPolicy = localGenerationPolicy({ model: groqSettings.model, priceVersion: groqSettings.priceVersion,
      maximumMicrosPerMillionTokens: groqSettings.maximumMicrosPerMillionTokens,
      budgetMicros: groqSettings.budgetMicros, tokenBudget: groqSettings.tokenBudget,
      requestsPerMinute: '1', maximumAdmissions: '1', accountId: account, conversationId: evaluation }, true, true).policy;
    const submitUnder = limits => {
      const service = createSubmissionService(createSubmissionRepository(submissionPrisma), trusted.ledger.authority, {
        clock: () => new Date(), policy: limits, executionAdmission: trusted.decision('submit')
      });
      return conversation => service.submit(principal, conversation, randomUUID(),
        { clientSubmissionId: randomUUID(), content: 'Synthetic evaluation only' });
    };
    const newConversation = async () => {
      const conversation = randomUUID();
      await fixture.query('INSERT INTO "Conversation" (id,"ideaId","updatedAt") VALUES ($1,$2,now())', [conversation, idea]);
      return conversation;
    };
    const contenders = [evaluation, await newConversation()];
    const admit = submitUnder({ ...evaluationPolicy, maximumAdmissions: undefined, requestsPerMinute: undefined });
    const begin = Promise.withResolvers();
    const submissions = contenders.map(async conversation => { await begin.promise; return admit(conversation); });
    begin.resolve();
    const admissions = await Promise.allSettled(submissions);
    assert.equal(admissions.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(admissions.find(result => result.status === 'rejected').reason.code, 'QUOTA_EXCEEDED');
    const { generationId } = admissions.find(result => result.status === 'fulfilled').value;
    assert.deepEqual(await ledger(generationId), { reservationState: 'RESERVED', measuredUnits: '0.00000' });
    const rejectedConversation = contenders[admissions.findIndex(result => result.status === 'rejected')];
    assert.deepEqual((await history(rejectedConversation)).items, []);
    const fixtureAdmission = submitUnder({ ...evaluationPolicy, maximumAdmissions: undefined, requestsPerMinute: undefined,
      quotaUnits: evaluationPolicy.reservationUnits * 12 });
    const competitor = await fixtureAdmission(rejectedConversation);
    const pool = new Pool({ connectionString: `postgresql://fl_p9_worker:${credentials.standaloneWorker}@127.0.0.1:55439/${database}` });
    const quotaRedis = new Redis(redisUrl.href, { maxRetriesPerRequest: 0, connectTimeout: 1000 });
    try {
      const prior = await pool.query(`SELECT 1 FROM "UsageLedger" u JOIN "GenerationAttempt" g ON g.id=u."reservationId"
        WHERE u."accountId"=$1 AND u."operationType"='generation' AND g."dispatchAuthorizedAt" IS NOT NULL LIMIT 1`, [account]);
      assert.equal(prior.rowCount, 1);
      const repo = generationRepository(pool, { singleInvocation: true, bindClaimant: true, budget: {
        operationType: evaluationPolicy.operationType, reservationUnits: evaluationPolicy.reservationUnits, oneInvocationPerAccount: true
      } });
      const uncapped = generationRepository(pool, { singleInvocation: true, bindClaimant: true, budget: {
        operationType: evaluationPolicy.operationType, reservationUnits: evaluationPolicy.reservationUnits
      } });
      const decision = trusted.decision('execute');
      const authorize = createExecutionAuthorizer(pools.contextVerifier, trusted.ledger.authority, decision, 'execute');
      const readContext = leasedContextReader(pool,
        createContextGrantIssuer(pools.contextVerifier, trusted.ledger.authority, decision, 'fl_p9_worker'));
      const usage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 };
      const result = { text: 'Synthetic result', responseId: null, usage };
      const calls = new Map();
      const runner = (repository, ids, respond = async () => result) => generationWorker(repository, () => null,
        id => ids.includes(id), undefined, Date.now, async (context, signal) => {
          calls.set(context.current.id, (calls.get(context.current.id) ?? 0) + 1);
          return respond(context, signal);
        }, { verifyExecution: scope => authorize(scope.id), readContext });
      const job = id => ({ id, name: 'generation.requested', data: { generationId: id } });
      const competingIds = [generationId, competitor.generationId];
      const atDispatch = Promise.withResolvers();
      let ready = 0;
      const racingWorker = runner({ ...repo, async markInvocation(scope, epoch, expiry) {
        assert.equal(await repo.markInvocation(scope, epoch - 1, expiry), false);
        if (++ready === competingIds.length) atDispatch.resolve();
        await atDispatch.promise;
        return repo.markInvocation(scope, epoch, expiry);
      } }, competingIds);
      await Promise.all(competingIds.map(id => racingWorker.process(job(id))));
      const outcomes = await Promise.all(competingIds.map(status));
      const completed = outcomes.find(outcome => outcome.status === 'COMPLETED');
      const denied = outcomes.find(outcome => outcome.status === 'FAILED');
      assert.ok(completed && denied);
      assert.equal(calls.get(completed.triggerMessageId), 1);
      assert.equal(calls.get(denied.triggerMessageId) ?? 0, 0);
      assert.deepEqual(denied.error, { code: 'GENERATION_FAILED', retryable: false });
      assert.deepEqual(await ledger(completed.id), { reservationState: 'SETTLED', measuredUnits: '150.00000' });
      assert.deepEqual(await ledger(denied.id), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
      const { rows: [receipt] } = await fixture.query(`SELECT "inputTokens","outputTokens","totalTokens"
        FROM "GenerationProviderReceipt" WHERE "attemptId"=$1`, [completed.id]);
      assert.deepEqual(receipt, usage);
      await Promise.all(competingIds.map(id => racingWorker.process(job(id))));
      await racingWorker.recover(competingIds);
      assert.deepEqual([...calls.values()], [1]);

      for (const [column, replacement, disposition] of [
        ['reservationId', randomUUID(), 'RESERVED'], ['reservedUnits', 0, 'RESERVED'],
        ['reservedUnits', evaluationPolicy.reservationUnits - 1, 'RELEASED'], ['accountId', foreign, 'RESERVED']
      ]) {
        const { generationId: deniedId, messageId } = await fixtureAdmission(await newConversation());
        await fixture.query('UPDATE "UsageLedger" SET "' + column + '"=$2 WHERE "reservationId"=$1', [deniedId, replacement]);
        const deniedWorker = runner(uncapped, [deniedId]);
        await deniedWorker.process(job(deniedId));
        await deniedWorker.recover([deniedId]);
        assert.equal(calls.get(messageId) ?? 0, 0);
        const outcome = await status(deniedId);
        assert.equal(outcome.status, 'FAILED');
        assert.deepEqual(outcome.error, { code: 'GENERATION_FAILED', retryable: false });
        const { rows: [attempt] } = await fixture.query('SELECT "dispatchAuthorizedAt" FROM "GenerationAttempt" WHERE id=$1', [deniedId]);
        assert.equal(attempt.dispatchAuthorizedAt, null);
        assert.deepEqual(await ledger(column === 'reservationId' ? replacement : deniedId),
          { reservationState: disposition, measuredUnits: '0.00000' });
      }

      const freePolicy = freeGroqPolicy({ FL_P9_ISOLATED: '1', FL_GROQ_ORG_PLAN: 'free',
        FL_GROQ_ORG_RPM: '30', FL_GROQ_ORG_RPD: '1000', FL_GROQ_ORG_TPM: '8000', FL_GROQ_ORG_TPD: '200000' });
      const quota = groqFreeQuota(quotaRedis, createHash('sha256').update(run + ':budget-test').digest('hex'), freePolicy);
      const releaseQuota = await quota.reserve();
      assert.ok(releaseQuota);
      let posts = 0;
      const provider = groqFounderProvider('gsk_offline_synthetic_fixture', async () => {
        posts++;
        throw new Error('Synthetic transport uncertainty');
      }, undefined, { policy: freePolicy, quota });
      const respond = (context, signal) => provider.generate(founderPrompt(context), signal);
      const blocked = await fixtureAdmission(await newConversation());
      const blockedWorker = runner(uncapped, [blocked.generationId], respond);
      await blockedWorker.process(job(blocked.generationId));
      assert.equal(posts, 0);
      assert.deepEqual((await status(blocked.generationId)).error, { code: 'GENERATION_FAILED', retryable: false });
      assert.deepEqual(await ledger(blocked.generationId), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
      await releaseQuota(0);
      const ambiguous = await fixtureAdmission(await newConversation());
      const ambiguousWorker = runner(uncapped, [ambiguous.generationId], respond);
      await ambiguousWorker.process(job(ambiguous.generationId));
      await ambiguousWorker.process(job(ambiguous.generationId));
      await ambiguousWorker.recover([ambiguous.generationId]);
      assert.equal(posts, 1);
      assert.deepEqual((await status(ambiguous.generationId)).error, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false });
      assert.deepEqual(await ledger(ambiguous.generationId), { reservationState: 'RESERVED', measuredUnits: '0.00000' });

      const cancelled = await fixtureAdmission(evaluation);
      assert.equal((await cancel(cancelled.generationId)).status, 'CANCEL_REQUESTED');
      await fixture.query(`UPDATE "GenerationAttempt" SET "deadlineAt"=clock_timestamp()-interval '1 second' WHERE id=$1`,
        [cancelled.generationId]);
      await repo.expireMetered(cancelled.generationId, { accountId: account, conversationId: evaluation });
      const cancelledStatus = await status(cancelled.generationId);
      assert.equal(cancelledStatus.status, 'CANCELLED');
      assert.equal(cancelledStatus.error, undefined);
      assert.deepEqual(await ledger(cancelled.generationId), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
    } finally { quotaRedis.disconnect(); await pool.end(); }
  }

  if (!browserMode) {
    const commands = createGenerationService(createGenerationRepository(prisma, { ...policy, quotaUnits: 8 }), apiAuthority);
    const original = await status(followUp.generationId);
    const originalHistory = await history(first);
    const sequence = async () => (await pools.api.query('SELECT "nextSequence" FROM "Conversation" WHERE id=$1', [first]))
      .rows[0].nextSequence;
    const storedError = async id => (await fixture.query('SELECT "errorCode" FROM "GenerationAttempt" WHERE id=$1', [id]))
      .rows[0].errorCode;
    const nextSequence = await sequence();
    const expiry = () => Date.now() + 2000;
    const reserve = { reservationState: 'RESERVED', measuredUnits: '0.00000' };
    const settled = { reservationState: 'SETTLED', measuredUnits: '1.00000' };
    const regenerate = async () => {
      const accepted = await commands.command(principal, { kind: 'regenerate', key: randomUUID(),
        target: first, triggerMessageId: followUp.messageId });
      assert.equal(accepted.status, 202);
      allowed.add(accepted.body.id);
      assert.equal(await queue.getJob(accepted.body.id), undefined);
      return work.scope(accepted.body.id);
    };
    const assertUnpublished = async id => {
      assert.deepEqual(await status(followUp.generationId), original);
      assert.deepEqual((await history(first)).items, originalHistory.items);
      assert.equal(await sequence(), nextSequence);
      const attempt = await status(id);
      assert.equal(attempt.selected, false);
      assert.equal(attempt.outputMessageId, undefined);
      assert.equal((await fixture.query('SELECT id FROM "Message" WHERE "generationAttemptId"=$1', [id])).rowCount, 0);
    };
    const recordKnownOutput = async (scope, epoch) => {
      assert.equal(await work.markInvocation(scope, epoch, expiry()), true);
      assert.equal(await work.recordUsage(scope, epoch), true);
      return { id: randomUUID(), text: 'Synthetic unpublished candidate' };
    };
    const blockedWorkers = async () => (await pools.worker.query(`SELECT count(*)::int AS count
      FROM pg_stat_activity WHERE usename=current_user AND cardinality(pg_blocking_pids(pid)) > 0`)).rows[0].count;

    await testContext.test('T02-A: settlement failure rolls back publication and preserves a recoverable receipt', async () => {
      const scope = await regenerate();
      const { epoch } = await work.claim(scope, false, expiry());
      const output = await recordKnownOutput(scope, epoch);
      // Settlement reads this hold after inserting the candidate and clearing selection.
      await fixture.query('UPDATE "UsageLedger" SET "reservedUnits"=2 WHERE "reservationId"=$1', [scope.id]);
      try {
        await assert.rejects(work.finish(scope, epoch, output, expiry()), /Generation transaction unavailable/);
        assert.equal((await status(scope.id)).status, 'RUNNING');
        assert.deepEqual(await ledger(scope.id), reserve);
        await assertUnpublished(scope.id);
      } finally {
        await fixture.query('UPDATE "UsageLedger" SET "reservedUnits"=1 WHERE "reservationId"=$1', [scope.id]);
      }
      const calls = executions;
      await expireLease(scope.id);
      await worker.recover([scope.id]);
      assert.deepEqual((await status(scope.id)).error, { code: 'GENERATION_FAILED', retryable: false });
      assert.equal(await storedError(scope.id), 'GENERATION_EXHAUSTED');
      assert.deepEqual(await ledger(scope.id), settled);
      assert.equal(executions, calls);
      await assertUnpublished(scope.id);
    });

    await testContext.test('T02-B: clearance expires under lock and competing recovery preserves the receipt', async () => {
      const scope = await regenerate();
      const sibling = async (owner, seed) => (await fixture.query('SELECT t02_receipts.fixture_sibling($1,$2,$3) AS intact',
        [scope.id, owner, seed])).rows[0].intact;
      assert.equal(await sibling(randomUUID(), true), false);
      assert.equal(await sibling(account, true), true);
      assert.equal(await sibling(account, true), false);
      for (const pool of [pools.worker, pools.api]) {
        await assert.rejects(pool.query('SELECT t02_receipts.fixture_sibling($1,$2,false)', [scope.id, account]),
          { code: '42501' });
      }
      const firstClaim = await work.claim(scope, false, expiry());
      await expireLease(scope.id);
      const { epoch } = await work.claim(scope, true, expiry());
      assert.equal(epoch, firstClaim.epoch + 1);
      const output = await recordKnownOutput(scope, epoch);
      const readReceipt = async () => (await pools.worker.query('SELECT t02_receipts.read_usage($1) AS receipt', [scope.id]))
        .rows[0].receipt;
      const receipt = await readReceipt();
      assert.deepEqual(receipt, { version: 1, generationId: scope.id, leaseEpoch: epoch, measuredUnits: 1, completion: 'SUCCEEDED' });
      assert.equal(await work.recordUsage(scope, firstClaim.epoch), false);
      assert.equal(await work.recordUsage(scope, epoch), true);
      assert.equal(await sibling(account, false), true);
      await assert.rejects(pools.worker.query('SELECT t02_receipts.record_usage($1,$2,$3::jsonb)',
        [scope.id, epoch, '{}']), { code: '42883' });
      await assert.rejects(pools.worker.query('UPDATE "GenerationAttempt" SET "orchestrationMetadata"=NULL WHERE id=$1', [scope.id]),
        { code: '42501' });
      await assert.rejects(pools.fixture.query('SELECT t02_receipts.read_usage($1)', [scope.id]), { code: '42501' });
      const receiptWriter = await pools.worker.connect();
      try {
        await receiptWriter.query('BEGIN');
        await receiptWriter.query('UPDATE "GenerationAttempt" SET "leaseEpoch"=$2 WHERE id=$1', [scope.id, epoch + 1]);
        const { rows: [historical] } = await receiptWriter.query('SELECT t02_receipts.read_usage($1) AS receipt', [scope.id]);
        assert.deepEqual(historical.receipt, receipt);
        await assert.rejects(receiptWriter.query('SELECT t02_receipts.record_usage($1,$2)', [scope.id, epoch + 1]),
          { code: '22023' });
      } finally {
        await receiptWriter.query('ROLLBACK');
        receiptWriter.release();
      }
      const blocker = await fixture.connect();
      let finalization;
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [scope.ideaId]);
        const { rows: [{ pid, cutoff }] } = await blocker.query(`SELECT pg_backend_pid() AS pid,
          floor(extract(epoch FROM clock_timestamp())*1000)::float8 + 1200 AS cutoff`);
        finalization = work.finish(scope, epoch, output, cutoff);
        void finalization.catch(() => {});
        await until(async () => (await pools.worker.query(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE usename=current_user AND $1=ANY(pg_blocking_pids(pid))) AS blocked`, [pid])).rows[0].blocked);
        const { rows: [{ current }] } = await blocker.query('SELECT clock_timestamp()<to_timestamp($1::float8/1000) AS current', [cutoff]);
        assert.equal(current, true);
        await blocker.query('SELECT pg_sleep(greatest(0,$1::float8/1000-extract(epoch FROM clock_timestamp())) + 0.01)', [cutoff]);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        if (finalization) assert.equal(await finalization, false);
      }
      assert.equal((await status(scope.id)).status, 'RUNNING');
      assert.deepEqual(await ledger(scope.id), reserve);
      await assertUnpublished(scope.id);
      const calls = executions;
      await expireLease(scope.id);
      const recoveryBarrier = await fixture.connect();
      let recovery;
      try {
        await recoveryBarrier.query('BEGIN');
        await recoveryBarrier.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [scope.ideaId]);
        recovery = Promise.all([worker.recover([scope.id]), work.claim(scope, true, expiry())]);
        void recovery.catch(() => {});
        await until(async () => await blockedWorkers() === 2);
      } finally {
        await recoveryBarrier.query('ROLLBACK');
        recoveryBarrier.release();
        await recovery;
      }
      const recovered = await status(scope.id);
      assert.equal(recovered.status, 'FAILED');
      assert.deepEqual(recovered.error, { code: 'GENERATION_FAILED', retryable: false });
      assert.equal(await storedError(scope.id), 'GENERATION_EXHAUSTED');
      assert.equal(await work.finish(scope, epoch, output, expiry()), false);
      await worker.recover([scope.id]);
      assert.deepEqual(await status(scope.id), recovered);
      assert.deepEqual(await readReceipt(), receipt);
      assert.deepEqual(await ledger(scope.id), settled);
      assert.equal(executions, calls);
      await assertUnpublished(scope.id);
    });

    await testContext.test('T02-C: lost delivery uses at most two offline claims and never restarts terminal work', async () => {
      const scope = await regenerate();
      const offline = generationRepository(pools.worker);
      let calls = 0;
      const retryWorker = generationWorker(offline, async (key, query) => evidence(key, query),
        id => id === scope.id, async () => { calls++; throw new Error('Synthetic execution failure'); });
      const claims = async () => (await fixture.query('SELECT "executionAttempts" FROM "GenerationAttempt" WHERE id=$1', [scope.id]))
        .rows[0].executionAttempts;
      await retryWorker.recover([scope.id]);
      assert.equal(await claims(), 1);
      assert.equal((await status(scope.id)).status, 'RUNNING');
      await expireLease(scope.id);
      await retryWorker.recover([scope.id]);
      const exhausted = await status(scope.id);
      assert.equal(exhausted.status, 'FAILED');
      assert.deepEqual(exhausted.error, { code: 'GENERATION_FAILED', retryable: false });
      assert.equal(await storedError(scope.id), 'FAKE_EXECUTION_FAILED');
      await retryWorker.recover([scope.id]);
      assert.equal(await claims(), 2);
      assert.equal(calls, 2);
      assert.deepEqual(await ledger(scope.id), reserve);
      assert.deepEqual(await status(scope.id), exhausted);
      assert.equal(await queue.getJob(scope.id), undefined);
      await assertUnpublished(scope.id);
    });
  }

  if (review) await testContext.test('IMP7B-22: restricted founder decisions, replay, clearance and approved context', async memoryTest => {
    const pool = pools.memoryReview;
    const { rows: [identity] } = await pool.query(`SELECT session_user AS login,
      has_database_privilege(session_user,'postgres','CONNECT') AS cross_database,
      has_database_privilege(session_user,current_database(),'TEMP') AS temporary,
      has_schema_privilege('public','CREATE') AS ddl`);
    assert.deepEqual(identity, { login: 'fl_memory_review', cross_database: false, temporary: false, ddl: false });
    for (const sql of [
      'UPDATE "UserAccount" SET status=\'ACTIVE\' WHERE false',
      'UPDATE "Idea" SET status=\'ACTIVE\' WHERE false',
      'UPDATE "Message" SET content=\'{}\' WHERE false',
      'SELECT "orchestrationMetadata" FROM "GenerationAttempt" WHERE false',
      'UPDATE "GenerationAttempt" SET "leaseUntil"=NULL WHERE false',
      'UPDATE "UsageLedger" SET "measuredUnits"=0 WHERE false',
      'DELETE FROM "GenerationProviderReceipt" WHERE false',
      'DELETE FROM "OutboxEvent" WHERE false',
      'INSERT INTO "MemoryProposal" DEFAULT VALUES',
      'UPDATE "MemoryRevision" SET content=\'{}\' WHERE false',
      'DELETE FROM "MemoryRevision" WHERE false'
    ]) await assert.rejects(pool.query(sql), { code: '42501' });
    for (const restricted of [pools.api, pools.worker, pools.dispatch]) {
      await assert.rejects(restricted.query('UPDATE "MemoryProposal" SET status=\'ACCEPTED\' WHERE false'), { code: '42501' });
      await assert.rejects(restricted.query('UPDATE "ConfirmedMemory" SET "currentVersion"=2 WHERE false'), { code: '42501' });
    }

    const epoch = async () => (await fixture.query('SELECT "contextEpoch" FROM "Idea" WHERE id=$1', [idea])).rows[0].contextEpoch;
    const before = await epoch();
    const seed = async ({ source = followUp.messageId, target = null, version = null, ideaId = idea } = {}) => {
      const id = randomUUID();
      await fixture.query(`INSERT INTO "MemoryProposal"
        (id,"ideaId","sourceMessageId",kind,candidate,"targetMemoryId","expectedMemoryVersion")
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, ideaId, source, target ? 'CORRECTION' : 'FACT',
        { text: 'Synthetic proposal awaiting review' }, target, version]);
      return id;
    };
    const firstProposal = await seed();
    const hiddenSource = await seed({ source: null });
    const { rows: [otherSource] } = await fixture.query('SELECT id FROM "Message" WHERE "conversationId"=$1 AND role=\'USER\' LIMIT 1', [second]);
    const archivedSource = await seed({ source: otherSource.id });
    const foreignProposal = await seed({ source: null, ideaId: foreignIdea });
    const requestReview = async (path, expected, { action, key, match, body, method } = {}) => {
      const response = await fetch(url + path, {
        method: method ?? (action ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + fixtureToken, ...(key && { 'Idempotency-Key': key }),
          ...(match && { 'If-Match': match }), ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(6000)
      });
      const data = await response.json();
      assert.equal(response.status, expected, data?.error?.code);
      return data;
    };
    const listPath = '/ideas/' + idea + '/memory-proposals';
    const page = await requestReview(listPath + '?limit=1', 200);
    assert.equal(page.items.length, 1);
    assert.equal(page.page.hasMore, true);
    const next = await requestReview(listPath + '?limit=1&cursor=' + encodeURIComponent(page.page.nextCursor), 200);
    assert.notEqual(page.items[0].id, next.items[0].id);
    const all = await requestReview(listPath, 200);
    assert.deepEqual(all.items.find(item => item.id === hiddenSource).source,
      { availability: 'UNKNOWN', messageId: null, conversationId: null, messageRole: null });
    assert.deepEqual(all.items.find(item => item.id === firstProposal).source,
      { availability: 'AVAILABLE', messageId: followUp.messageId, conversationId: first, messageRole: 'USER' });
    assert.equal(all.items.some(item => item.id === foreignProposal), false);
    await fixture.query('UPDATE "Conversation" SET status=\'ARCHIVED\' WHERE id=$1', [second]);
    try {
      const { items } = await requestReview(listPath, 200);
      assert.deepEqual(items.find(item => item.id === archivedSource).source,
        { availability: 'UNAVAILABLE', messageId: null, conversationId: null, messageRole: null });
      await requestReview('/memory-proposals/' + archivedSource + '/accept', 409,
        { action: 'accept', key: randomUUID(), match: '"v1"' });
    } finally { await fixture.query('UPDATE "Conversation" SET status=\'ACTIVE\' WHERE id=$1', [second]); }
    await requestReview('/ideas/' + foreignIdea + '/memory-proposals', 404);
    await requestReview(listPath + '?projectionVersion=2', 400);
    await requestReview(listPath + '?cursor=' + encodeURIComponent(page.page.nextCursor + 'x'), 400);
    const path = (id, action) => '/memory-proposals/' + id + '/' + action;
    const accept = { action: 'accept', key: randomUUID(), match: '"v1"' };
    await requestReview(path(firstProposal, 'accept'), 428, { action: 'accept', key: randomUUID() });
    await requestReview(path(hiddenSource, 'accept'), 409, accept);
    await requestReview(path(foreignProposal, 'accept'), 404, accept);
    const recordedRows = () => Promise.all([
      pool.query('SELECT id FROM "ConfirmedMemory" WHERE "ideaId"=$1 ORDER BY id', [idea]),
      pool.query(`SELECT r.id FROM "MemoryRevision" r JOIN "ConfirmedMemory" m ON m.id=r."memoryId"
        WHERE m."ideaId"=$1 ORDER BY r.id`, [idea]),
      pool.query(`SELECT key FROM "IdempotencyRecord" WHERE "accountId"=$1 AND "operationType"='memory-review'
        ORDER BY key`, [account])
    ]).then(results => results.map(result => result.rows));
    const beforeRollback = await recordedRows();
    await assert.rejects(review.decide(principal, firstProposal, { ...accept, key: 'x'.repeat(129) }),
      { code: 'DEPENDENCY_UNAVAILABLE' });
    assert.equal(await epoch(), before);
    assert.deepEqual(await recordedRows(), beforeRollback);
    assert.ok((await requestReview(listPath, 200)).items.some(item => item.id === firstProposal));

    // Both requests enter the database while the fixture pre-holds the idea lock.
    const race = await fixture.connect();
    let decisions;
    try {
      await race.query('BEGIN');
      await race.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [idea]);
      decisions = Promise.allSettled([review.decide(principal, firstProposal, accept),
        review.decide(principal, firstProposal, { ...accept, key: randomUUID() })]);
      await until(async () => (await pool.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE usename=current_user AND cardinality(pg_blocking_pids(pid))>0`)).rows[0].waiting === 2);
    } finally {
      await race.query('ROLLBACK');
      race.release();
    }
    const outcomes = await decisions;
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find(result => result.status === 'rejected').reason.status, 412);
    const winningCommand = outcomes[0].status === 'fulfilled' ? accept : undefined;
    const accepted = outcomes.find(result => result.status === 'fulfilled').value;
    assert.equal(accepted.version, 1);
    assert.equal(await epoch(), before + 1);
    assert.equal((await pool.query('SELECT id FROM "MemoryRevision" WHERE "memoryId"=$1', [accepted.id])).rowCount, 1);
    const receipt = await pool.query(`SELECT key FROM "IdempotencyRecord" WHERE "accountId"=$1
      AND "operationType"='memory-review' AND "targetScope"=$2`, [account, firstProposal]);
    const replay = winningCommand ?? { ...accept, key: receipt.rows[0].key };
    assert.deepEqual(await requestReview(path(firstProposal, 'accept'), 200, replay), accepted);
    await requestReview(path(firstProposal, 'accept'), 409, { ...replay, body: { approvedText: 'Changed fingerprint' } });

    const correction = await seed({ target: accepted.id, version: 1 });
    const staleTarget = await seed({ target: accepted.id, version: 1 });
    const update = await requestReview(path(correction, 'accept'), 200, { ...accept, key: randomUUID(),
      body: { approvedText: 'Explicitly approved synthetic revision' } });
    assert.equal(update.version, 2);
    assert.equal(update.text, 'Explicitly approved synthetic revision');
    const stale = await requestReview(path(staleTarget, 'accept'), 412, { ...accept, key: randomUUID() });
    assert.equal(stale.error.code, 'TARGET_VERSION_CHANGED');
    assert.deepEqual(await requestReview(path(firstProposal, 'accept'), 200, replay), accepted);
    const dismiss = { action: 'dismiss', key: randomUUID(), match: '"v1"' };
    assert.equal((await requestReview(path(hiddenSource, 'dismiss'), 200, dismiss)).status, 'DISMISSED');
    assert.equal((await requestReview(path(hiddenSource, 'dismiss'), 200, dismiss)).version, 2);
    assert.equal(await epoch(), before + 2);
    const reloaded = await requestReview(listPath, 200);
    assert.equal(reloaded.items.some(item => [firstProposal, correction, hiddenSource].includes(item.id)), false);

    const deleteId = randomUUID();
    await fixture.query(`INSERT INTO "DataOperation"
      (id,"accountId","ideaId",kind,"deadlineAt","clerkInstanceId","ownerSubjectKey","deletionScopeKey","deletionState","policyVersion")
      VALUES ($1,$2,$3,'DELETE_IDEA',now()+interval '120 seconds',$4,$5,$6,'DELETION_REQUESTED','synthetic')`,
    [deleteId, account, idea, instance, digest, 'memory-review-' + run]);
    try { await requestReview(path(firstProposal, 'accept'), 404, replay); }
    finally { await fixture.query('DELETE FROM "DataOperation" WHERE id=$1', [deleteId]); }
    verifyReview = trusted.decision(reviewPurpose, pool, { purpose: 'founders-lens:local-generation:status' });
    try { await requestReview(listPath, 503); }
    finally { verifyReview = verifiedReview; }

    const blocker = await fixture.connect();
    let expiring;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [idea]);
      const { rows: [{ cutoff }] } = await blocker.query(`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 + 1500 AS cutoff`);
      verifyReview = trusted.decision(reviewPurpose, pool, { expiresAt: cutoff });
      expiring = assert.rejects(review.decide(principal, staleTarget, dismiss), { code: 'DEPENDENCY_UNAVAILABLE' });
      void expiring.catch(() => {});
      await until(async () => (await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE usename=current_user AND cardinality(pg_blocking_pids(pid))>0) AS waiting`)).rows[0].waiting);
      await blocker.query('SELECT pg_sleep(greatest(0,$1::float8/1000-extract(epoch FROM clock_timestamp())) + 0.01)', [cutoff]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      verifyReview = verifiedReview;
      await expiring;
    }
    assert.equal(await epoch(), before + 2);
    assert.ok((await requestReview(listPath, 200)).items.some(item => item.id === staleTarget));

    const commands = createGenerationService(createGenerationRepository(prisma, { ...policy, quotaUnits: 20 }), apiAuthority);
    const newAttempt = await commands.command(principal, { kind: 'regenerate', key: randomUUID(),
      target: first, triggerMessageId: followUp.messageId });
    const scope = await work.scope(newAttempt.body.id);
    const lease = await work.claim(scope, false, Date.now() + 2000);
    const projection = await verifyContextProjection(credentials, scope.id, lease.epoch, scope.contextEpoch, undefined, accepted.id);
    assert.equal(projection.memory[0].text, update.text);
    assert.equal(projection.memory[0].version, update.version);

    await requestReview(path(staleTarget, 'dismiss'), 200, dismiss);
    await requestReview(path(archivedSource, 'dismiss'), 200, { ...dismiss, key: randomUUID() });
    if (process.env.CI === 'true') {
      const pendingBeforeBrowser = (await requestReview(listPath, 200)).items;
      assert.ok(pendingBeforeBrowser.length);
      const browserProposal = await seed();
      await memoryTest.test('Chromium fences refreshed correction, removal and proposal-edit intents', async () => {
        await browserJourney({ account, idea, url, token: fixtureToken, allowed, memoryReviewCase: {
          proposal: browserProposal, conversation: first, text: 'Synthetic proposal awaiting review',
          remainingText: pendingBeforeBrowser[0].proposedText,
          snapshot: async () => ({ epoch: await epoch(), rows: await recordedRows() }),
          async advanceProposal() {
            // Simulate a newer authoritative proposal without mounting a proposal edit route.
            const result = await pool.query(`UPDATE "MemoryProposal" SET version=2
              WHERE id=$1 AND "ideaId"=$2 AND status='PROPOSED' AND version=1`, [browserProposal, idea]);
            assert.equal(result.rowCount, 1);
          }
        } });
      });
      assert.deepEqual((await requestReview(listPath, 200)).items, pendingBeforeBrowser);
    }
    await memoryTest.test('IMP7B-23: correction lineage, version races, removal and generation fencing', async () => {
      const id = accepted.id;
      const memoryPath = '/memory/' + id;
      const historyPath = memoryPath + '/revisions';
      const activePath = '/ideas/' + idea + '/memory';
      const current = async () => (await requestReview(activePath, 200)).items.find(row => row.id === id);
      const revisionPage = () => requestReview(historyPath, 200);
      const nextAttempt = async () => {
        const { body } = await commands.command(principal, { kind: 'regenerate', key: randomUUID(),
          target: first, triggerMessageId: followUp.messageId });
        const scope = await work.scope(body.id);
        const lease = await work.claim(scope, false, Date.now() + 2000);
        return { scope, lease };
      };
      assert.equal((await cancel(scope.id)).status, 'CANCEL_REQUESTED');
      await expireLease(scope.id);
      await work.claim(await work.scope(scope.id), true, Date.now() + 2000);
      const held = await nextAttempt();
      const cutoff = () => Date.now() + 2000;
      assert.ok(await work.readContext(held.scope, held.lease.epoch, cutoff()));
      const initial = await current();
      assert.equal(initial.version, 2);
      assert.equal(initial.provenance.source.availability, 'AVAILABLE');
      const firstPage = await requestReview(historyPath + '?limit=1', 200);
      assert.equal(firstPage.items[0].version, 2);
      assert.equal((await requestReview(historyPath + '?limit=1&cursor=' +
        encodeURIComponent(firstPage.page.nextCursor), 200)).items[0].version, 1);
      await requestReview('/memory/' + randomUUID() + '/revisions', 404);
      const foreignMemory = await seedMemory(foreignIdea, 'Synthetic isolated foreign memory', 'ACTIVE', foreign);
      await requestReview('/memory/' + foreignMemory + '/revisions', 404);

      const staleProposal = await seed({ target: id, version: 2 });
      const lock = await fixture.connect();
      const waiting = async count => (await pool.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE usename=current_user AND cardinality(pg_blocking_pids(pid))>0`)).rows[0].waiting === count;
      let racing;
      try {
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [idea]);
        const firstWrite = review.patch(principal, id, '"v2"', { text: 'First founder correction' });
        void firstWrite.catch(() => {});
        await until(() => waiting(1));
        racing = Promise.allSettled([firstWrite, review.patch(principal, id, '"v2"', { text: 'Stale parallel correction' }),
          review.decide(principal, staleProposal, { ...accept, key: randomUUID() })]);
        await until(() => waiting(3));
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      const [winner, staleEdit, staleApproval] = await racing;
      assert.equal(winner.value.version, 3);
      assert.equal(staleEdit.reason.status, 412);
      assert.equal(staleApproval.reason.code, 'TARGET_VERSION_CHANGED');
      assert.equal(await epoch(), held.scope.contextEpoch + 1);
      assert.equal((await current()).text, 'First founder correction');
      assert.equal((await revisionPage()).items[0].provenance.origin, 'FOUNDER_CORRECTION');
      assert.deepEqual(await requestReview(path(firstProposal, 'accept'), 200, replay), accepted);
      assert.equal(await epoch(), held.scope.contextEpoch + 1);
      assert.notEqual(await work.markInvocation(held.scope, held.lease.epoch, cutoff()), true);
      const rebuilt = await work.refreshContext(held.scope, held.lease.epoch, cutoff());
      assert.equal(rebuilt.contextEpoch, held.scope.contextEpoch + 1);
      const corrected = await verifyContextProjection(credentials, rebuilt.id, held.lease.epoch, rebuilt.contextEpoch, undefined, id);
      assert.equal(corrected.memory[0].text, 'First founder correction');
      const { rows: [root] } = await pool.query('SELECT id FROM "MemoryRevision" WHERE "memoryId"=$1 AND version=2', [id]);
      const { rows: [direct] } = await pool.query('SELECT provenance, reason FROM "MemoryRevision" WHERE "memoryId"=$1 AND version=3', [id]);
      assert.deepEqual(direct, { provenance: { origin: 'FOUNDER_CORRECTION', previousRevisionId: root.id,
        rootRevisionId: root.id }, reason: 'FOUNDER_CORRECTED' });
      assert.equal(await work.markInvocation(rebuilt, held.lease.epoch, cutoff()), true);
      assert.equal(await work.recordUsage(rebuilt, held.lease.epoch), true);
      const repeated = await requestReview(memoryPath, 200, { method: 'PATCH', match: '"v3"', body: { text: 'Second founder correction' } });
      assert.equal(repeated.version, 4);
      await work.finish(rebuilt, held.lease.epoch, { id: randomUUID(), text: 'Stale output' }, cutoff());
      assert.deepEqual((await status(rebuilt.id)).error, { code: 'CONTEXT_CHANGED', retryable: false });
      assert.equal((await status(rebuilt.id)).selected, false);
      assert.deepEqual(await ledger(rebuilt.id), { reservationState: 'SETTLED', measuredUnits: '1.00000' });

      const corrupt = randomUUID(), corruptText = { text: 'Synthetic invalid lineage' };
      await fixture.query(`INSERT INTO "ConfirmedMemory" (id,"ideaId",kind,"currentVersion","currentContent","updatedAt")
        VALUES ($1,$2,'FACT',2,$3,now())`, [corrupt, idea, corruptText]);
      await fixture.query(`INSERT INTO "MemoryRevision" (id,"memoryId",version,content,"actorId",provenance)
        VALUES ($1,$2,2,$3,$4,$5)`, [randomUUID(), corrupt, corruptText, account,
        { origin: 'FOUNDER_CORRECTION', previousRevisionId: root.id, rootRevisionId: root.id }]);
      await requestReview('/memory/' + corrupt, 409, { method: 'PATCH', match: '"v2"', body: { text: 'No false lineage' } });
      const expiryLock = await fixture.connect();
      let expiresDuringPatch;
      try {
        await expiryLock.query('BEGIN');
        await expiryLock.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [idea]);
        const { rows: [{ deadline }] } = await expiryLock.query(
          `SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 + 1500 AS deadline`);
        verifyReview = trusted.decision(reviewPurpose, pool, { expiresAt: deadline });
        expiresDuringPatch = assert.rejects(review.patch(principal, id, '"v4"', { text: 'Expired correction' }),
          { code: 'DEPENDENCY_UNAVAILABLE' });
        void expiresDuringPatch.catch(() => {});
        await until(() => waiting(1));
        await expiryLock.query('SELECT pg_sleep(greatest(0,$1::float8/1000-extract(epoch FROM clock_timestamp())) + 0.01)', [deadline]);
      } finally {
        await expiryLock.query('ROLLBACK');
        expiryLock.release();
        verifyReview = verifiedReview;
        await expiresDuringPatch;
      }
      assert.equal((await current()).version, 4);
      const repeatedAttempt = await nextAttempt();
      const repeatedProjection = await verifyContextProjection(credentials, repeatedAttempt.scope.id,
        repeatedAttempt.lease.epoch, repeatedAttempt.scope.contextEpoch, undefined, id);
      assert.equal(repeatedProjection.memory[0].text, 'Second founder correction');

      const pendingTarget = await seed({ target: id, version: 4 });
      const beforeRemoval = await epoch();
      await fixture.query('UPDATE "Idea" SET "contextEpoch"=2147483647 WHERE id=$1', [idea]);
      try {
        await requestReview(memoryPath, 503, { method: 'PATCH', match: '"v4"', body: { status: 'REMOVED' } });
        assert.equal((await current()).version, 4);
        assert.equal((await revisionPage()).items.length, 4);
        assert.ok((await requestReview(listPath, 200)).items.some(item => item.id === pendingTarget && item.version === 1));
      } finally { await fixture.query('UPDATE "Idea" SET "contextEpoch"=$2 WHERE id=$1', [idea, beforeRemoval]); }
      assert.equal(await work.markInvocation(repeatedAttempt.scope, repeatedAttempt.lease.epoch, cutoff()), true);
      assert.equal(await work.recordUsage(repeatedAttempt.scope, repeatedAttempt.lease.epoch), true);
      assert.equal((await cancel(repeatedAttempt.scope.id)).status, 'CANCEL_REQUESTED');
      const removeLock = await fixture.connect();
      let concurrentRemoval;
      try {
        await removeLock.query('BEGIN');
        await removeLock.query('SELECT id FROM "Idea" WHERE id=$1 FOR UPDATE', [idea]);
        const remove = review.patch(principal, id, '"v4"', { status: 'REMOVED' });
        void remove.catch(() => {});
        await until(() => waiting(1));
        concurrentRemoval = Promise.allSettled([remove, review.patch(principal, id, '"v4"', { text: 'Stale removal race' }),
          review.decide(principal, pendingTarget, { ...accept, key: randomUUID() })]);
        await until(() => waiting(3));
      } finally {
        await removeLock.query('ROLLBACK');
        removeLock.release();
      }
      const [removal, blockedCorrection, blockedApproval] = await concurrentRemoval;
      assert.deepEqual(removal.value, { ...accepted, version: 5, text: '', status: 'REMOVED' });
      assert.equal(blockedCorrection.reason.status, 412);
      assert.equal(blockedApproval.reason.status, 412);
      assert.equal(await epoch(), beforeRemoval + 1);
      assert.equal(await current(), undefined);
      const removedHistory = await revisionPage();
      assert.equal(removedHistory.items[0].version, 5);
      assert.equal(removedHistory.items[0].provenance.origin, 'REMOVAL');
      assert.equal(removedHistory.items[0].text, '');
      assert.equal(removedHistory.items[1].text, 'Second founder correction');
      assert.deepEqual((await pool.query('SELECT status,version FROM "MemoryProposal" WHERE id=$1', [pendingTarget])).rows[0],
        { status: 'INVALIDATED', version: 2 });
      await requestReview(path(pendingTarget, 'accept'), 409, { ...accept, key: randomUUID(), match: '"v2"' });
      const removedReplay = await requestReview(path(firstProposal, 'accept'), 409, replay);
      assert.equal(removedReplay.error.code, 'MEMORY_REMOVED');
      assert.deepEqual(Object.keys(removedReplay), ['error']);
      await requestReview(path(firstProposal, 'accept'), 409, { ...replay, body: { approvedText: 'Different intent' } });
      assert.equal(await epoch(), beforeRemoval + 1);
      assert.equal((await revisionPage()).items.length, 5);
      await assert.rejects(pool.query('UPDATE "ConfirmedMemory" SET status=\'ACTIVE\' WHERE id=$1', [id]), { code: '23514' });
      await work.finish(repeatedAttempt.scope, repeatedAttempt.lease.epoch, { id: randomUUID(), text: 'Cancelled output' }, cutoff());
      assert.equal((await status(repeatedAttempt.scope.id)).status, 'CANCELLED');
      const afterRemoval = await nextAttempt();
      const latest = await verifyContextProjection(credentials, afterRemoval.scope.id, afterRemoval.lease.epoch,
        afterRemoval.scope.contextEpoch, undefined, []);
      assert.deepEqual(latest.memory, []);
      assert.equal((await status(followUp.generationId)).selected, true);
      assert.equal((await cancel(afterRemoval.scope.id)).status, 'CANCEL_REQUESTED');
      await expireLease(afterRemoval.scope.id);
      await work.claim(await work.scope(afterRemoval.scope.id), true, cutoff());
      const preDispatchProposal = await seed();
      const preDispatchMemory = await review.decide(principal, preDispatchProposal, { ...accept, key: randomUUID() });
      const preDispatch = await nextAttempt();
      await verifyContextProjection(credentials, preDispatch.scope.id, preDispatch.lease.epoch,
        preDispatch.scope.contextEpoch, undefined, preDispatchMemory.id);
      await requestReview('/memory/' + preDispatchMemory.id, 200, { method: 'PATCH', match: '"v1"', body: { status: 'REMOVED' } });
      assert.notEqual(await work.markInvocation(preDispatch.scope, preDispatch.lease.epoch, cutoff()), true);
      const refreshed = await work.refreshContext(preDispatch.scope, preDispatch.lease.epoch, cutoff());
      assert.ok(refreshed);
      await verifyContextProjection(credentials, refreshed.id, preDispatch.lease.epoch, refreshed.contextEpoch, undefined, [], true);
      await work.finish(refreshed, preDispatch.lease.epoch, null, cutoff(), { kind: 'rebuild-unavailable' });
      assert.deepEqual((await status(refreshed.id)).error, { code: 'CONTEXT_CHANGED', retryable: false });
      assert.deepEqual(await ledger(refreshed.id), { reservationState: 'RELEASED', measuredUnits: '0.00000' });
    });
    await trusted.suppressIdea({ kind: 'IDEA', instanceId: instance, accountId: account, ideaId: idea }, subject);
    const { inventoryDigest } = await trusted.ledger.runtimeSnapshot();
    verifyReview = trusted.decision(reviewPurpose, pool, { inventoryDigest });
    await verifyReview();
    const suppressed = await requestReview(path(firstProposal, 'accept'), 503, replay);
    assert.deepEqual(Object.keys(suppressed), ['error']);
    assert.equal(suppressed.error.code, 'DEPENDENCY_UNAVAILABLE');
    const historySuppressed = await requestReview('/memory/' + accepted.id + '/revisions', 503);
    assert.deepEqual(Object.keys(historySuppressed), ['error']);
    const researchPool = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_research_admission',
      password: credentials.researchAdmission, connectionTimeoutMillis: 1000, statement_timeout: 5000 });
    const researchClient = new PrismaClient({ adapter: new PrismaPg(researchPool) });
    try {
      const researchDecision = trusted.decision('founders-lens:local-research:admit', researchPool, { inventoryDigest });
      await researchDecision();
      const reads = createResearchReads(researchClient, trusted.ledger.authority, randomBytes(32), researchDecision);
      const admission = createResearchAdmission(researchClient, trusted.ledger.authority, researchDecision);
      await assert.rejects(reads.listJobs(principal, idea, {}), { code: 'DEPENDENCY_UNAVAILABLE' });
      await assert.rejects(reads.listEvidence(principal, idea, {}), { code: 'DEPENDENCY_UNAVAILABLE' });
      await assert.rejects(admission(principal, idea, 'manual-first', {
        kind: 'manual', request: { question: 'Synthetic research question' }
      }), { code: 'DEPENDENCY_UNAVAILABLE' });
    } finally {
      await researchClient.$disconnect();
      await researchPool.end();
    }
  });
}

test('isolated HTTP submission through outbox, BullMQ and the fake generation worker', {
  skip: !process.argv.includes('--live'), timeout: browserMode || process.env.CI === 'true' ? 240_000 : 120_000
}, async t => {
  if (browserMode && !await access(edge).then(() => true, () => false)) {
    t.skip('Edge executable is unavailable');
    return;
  }
  const run = randomUUID(), prefix = 'founders-lens-m05-e2e-' + run;
  const network = 'm05-e2e-' + run;
  const credentials = Object.fromEntries([...Object.keys(roles), 'bootstrap', 'redis', 'context', 'contextVerifier',
    'authorityAdmin', 'authorityReader', 'authorityWriter', 'memoryReview', 'standaloneSubmit', 'standaloneDispatch',
    'standaloneWorker', 'researchWorker', 'consent', 'researchAdmission', 'researchDispatch', 'validation'].map(name => [name, secret()]));
  const redisUrl = new URL('redis://:' + credentials.redis + '@127.0.0.1:56382/0');
  const pools = {}, containers = [];
  let networkId, redis, queue, consumer, prisma, submissionPrisma, memoryPrisma, server;
  function start(resource, image, hostPort, containerPort, tmpfs, options, command) {
    const binding = { [containerPort + '/tcp']: [{ HostIp: '127.0.0.1', HostPort: hostPort }] };
    const id = docker(['run', '-d', '--pull=never', '--network', networkId, '--name', network + '-' + resource,
      '--label', label + '=' + run, '-p', '127.0.0.1:' + hostPort + ':' + containerPort,
      '--tmpfs', tmpfs, ...options, image, ...command]);
    containers.push({ id, resource, image, binding });
    inspect(id, run, resource, binding, image);
    return id;
  }
  try {
    networkId = docker(['network', 'create', '--label', label + '=' + run, network]);
    const pgId = start('pg', pgImage, '55439', '5432', '/var/lib/postgresql/data:rw,nosuid,nodev,mode=0700',
      ['-e', 'POSTGRES_USER=bootstrap', '-e', 'POSTGRES_DB=' + database, '-e', 'POSTGRES_PASSWORD_FILE=/tmp/bootstrap',
        '--entrypoint', 'sh'], ['-ec', 'while [ ! -s /tmp/bootstrap ]; do sleep 1; done; exec docker-entrypoint.sh postgres']);
    docker(['exec', '-i', pgId, 'sh', '-ec', 'umask 077; cat > /tmp/bootstrap-new; mv /tmp/bootstrap-new /tmp/bootstrap'],
      credentials.bootstrap);
    await postgres(pgId, run, credentials);
    const redisId = start('redis', redisImage, '56382', '6379', '/data:rw,noexec,nosuid,nodev,mode=1777',
      ['--entrypoint', 'sh'], ['-ec', 'while [ ! -s /tmp/run-config ]; do sleep 1; done; exec redis-server /tmp/run-config']);
    docker(['exec', '-i', redisId, 'sh', '-ec', 'umask 077; cat > /tmp/run-config-new; mv /tmp/run-config-new /tmp/run-config'],
      'bind 0.0.0.0\nprotected-mode yes\nrequirepass ' + credentials.redis + '\nsave ""\nappendonly no\n');
    for (const name of Object.keys(roles)) {
      pools[name] = restrictedPool(name, credentials);
      await verify(pools[name], name, run);
    }
    let trusted;
    if (!browserMode) {
      const authorityId = start('authority', pgImage, '55440', '5432', '/var/lib/postgresql/data:rw,nosuid,nodev,mode=0700',
        ['-e', 'POSTGRES_DB=suppression_proof', '-e', 'POSTGRES_PASSWORD_FILE=/tmp/bootstrap',
          '--entrypoint', 'sh'], ['-ec', 'while [ ! -s /tmp/bootstrap ]; do sleep 1; done; exec docker-entrypoint.sh postgres']);
      docker(['exec', '-i', authorityId, 'sh', '-ec', 'umask 077; cat > /tmp/bootstrap-new; mv /tmp/bootstrap-new /tmp/bootstrap'],
        credentials.authorityAdmin);
      const connect = (port, database, user, password) => new Pool({ host: '127.0.0.1', port, database, user, password,
        connectionTimeoutMillis: 1000, statement_timeout: 3000 });
      pools.contextVerifier = connect(55439, database, 'fl_p9_context_verifier', credentials.contextVerifier);
      pools.authorityAdmin = connect(55440, 'suppression_proof', 'postgres', credentials.authorityAdmin);
      pools.authorityReader = connect(55440, 'suppression_proof', 'ledger_reader', credentials.authorityReader);
      trusted = await independentAuthority(credentials, pools.contextVerifier, pools.authorityReader, pools.authorityAdmin);
    }
    redis = new Redis(redisUrl.href, { maxRetriesPerRequest: 0, connectTimeout: 1000 });
    redis.on('error', () => {});
    await until(() => redis.ping().catch(() => false));
    assert.equal((await redis.info('keyspace')).trim(), '# Keyspace');
    assert.equal((await redis.client('LIST')).trim().split('\n').length, 1);
    const connectQuotaClient = () => new Redis(redisUrl.href, { maxRetriesPerRequest: 0, connectTimeout: 1000 });
    let quotaClient = connectQuotaClient();
    try {
      const organization = randomBytes(32).toString('hex');
      const policy = { inputTokens: 1800, completionTokens: 1200,
        limits: { rpm: 10, rpd: 40, tpm: 3000, tpd: 3000 } };
      const attempts = await Promise.all([redis, quotaClient].map(client => groqFreeQuota(client, organization, policy).reserve()));
      const accepted = attempts.filter(Boolean);
      assert.equal(accepted.length, 1);
      await accepted[0](); // Unknown usage keeps the full reservation.
      quotaClient.disconnect();
      quotaClient = connectQuotaClient();
      // Simulate lease expiry without advancing the usage window.
      await redis.del(`founders-lens:groq-free:{${organization}}:active`);
      assert.equal(await groqFreeQuota(quotaClient, organization, policy).reserve(), undefined);
    } finally { quotaClient.disconnect(); }
    const liveBroker = (await redis.info('server')).match(/^run_id:(\w+)/m)?.[1];
    assert.ok(liveBroker);
    queue = new Queue('generation', { prefix, connection: createIORedisClient(redis) });
    const apiUrl = 'postgresql://' + roles.api + ':' + credentials.api + '@127.0.0.1:55439/' + database;
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: apiUrl, statement_timeout: 5000 }) });
    if (trusted) submissionPrisma = new PrismaClient({ adapter: new PrismaPg({
      connectionString: `postgresql://fl_p9_submit:${credentials.standaloneSubmit}@127.0.0.1:55439/${database}`
    }) });
    if (trusted) {
      pools.memoryReview = new Pool({ host: '127.0.0.1', port: 55439, database, user: 'fl_memory_review',
        password: credentials.memoryReview, connectionTimeoutMillis: 1500, statement_timeout: 4000 });
      memoryPrisma = new PrismaClient({ adapter: new PrismaPg(pools.memoryReview) });
    }
    await exercise({ pools, redisUrl, prefix, queue, prisma, submissionPrisma, memoryPrisma, run, credentials, trusted, testContext: t,
      startServer: value => { server = value; },
      startConsumer: value => { consumer = value; } });
    assert.equal((await redis.info('server')).match(/^run_id:(\w+)/m)?.[1], liveBroker);
  } finally {
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      await consumer?.close();
      await queue?.close();
      redis?.disconnect();
      await prisma?.$disconnect();
      await submissionPrisma?.$disconnect();
      await memoryPrisma?.$disconnect();
      await Promise.all(Object.values(pools).map(pool => pool.end()));
    } finally {
      // The entire disposable cluster is the fixture. Reverify every ID
      // before removal, and never delete a volume or an existing service.
      for (const { id, resource, binding, image } of containers.reverse()) {
        inspect(id, run, resource, binding, image);
        docker(['rm', '-f', id]);
      }
      if (networkId) {
        assert.equal(docker(['network', 'inspect', '--format', '{{index .Labels "' + label + '"}}', networkId]), run);
        docker(['network', 'rm', networkId]);
      }
    }
  }
});
