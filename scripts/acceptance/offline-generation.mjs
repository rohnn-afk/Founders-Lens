// Operator entry point for the approved disposable Clerk/offline journey.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { parseEnv } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { p6Operator, seedP9Conversation, signIdeaEditClearance, signP6Clearance, signP8Clearances, signP9Clearances, withP6Provisioning } from '../../tests/fixtures/p6-local-operator.mjs';
import { p9OfflineTarget, devLocalTarget } from '../../tests/fixtures/p9-targets.mjs';
import { freeGroqPolicy } from '../../apps/worker/dist/groq-free-policy.js';

import { devConfigFiles, loadDevelopmentClerk } from '../development/local-config.mjs';

const fixturePrompt = 'Fictional startup Lantern Locker rents reusable picnic kits. What should we test first?';
const manifest = async path => parseEnv(await readFile(path, 'utf8'));
const cleanup = [];
const children = [];
try {
  const [phase, conversation, ...extra] = process.argv.slice(2);
  const free = phase === 'groq-free';
  const dev = process.env.FL_DEV_LOCAL === '1';
  const development = phase === 'development' || free || dev;
  assert.ok(extra.length === 0 && (phase === 'workspace' && conversation === undefined ||
    (phase === 'generation' || development) && (conversation === undefined ||
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(conversation.trim()))), 'Invalid acceptance phase');
  assert.ok(process.env.FL_DEPLOYMENT === undefined && process.env.NODE_ENV !== 'production', 'Local operator process required');
  const freeSettings = {};
  if (free) {
    const confirmed = await manifest('.env.test.local');
    for (const [name, value] of Object.entries(confirmed)) {
      if (/^FL_GROQ_(?:ORG_(?:PLAN|RPM|RPD|TPM|TPD)|ORGANIZATION_SCOPE|FREE_(?:MODEL|REASONING)|APP_(?:RPM|RPD|TPM|TPD|INPUT|COMPLETION))$/.test(name)) {
        freeSettings[name] = value;
      }
    }
    const freePolicy = freeGroqPolicy({ ...freeSettings, FL_P9_ISOLATED: '1' });
    assert.equal(freePolicy.model, 'openai/gpt-oss-20b', 'The local generation ledger supports the approved 20B free model only');
    const fixtures = JSON.parse(await readFile('tests/fixtures/p9-founder-evaluation.json', 'utf8'));
    Object.assign(freeSettings, { FL_P9_LOCAL_RUNTIME: 'groq-free',
      FL_GROQ_SYNTHETIC_PROMPTS: JSON.stringify(fixtures.map(entry => entry.prompt)),
      FL_P9_PROVIDER: 'groq', P9_GROQ_MODEL: freePolicy.model,
      FL_P9_PRICE_VERSION: 'v1:groq-gpt-oss-20b', FL_P9_MAX_MICROS_PER_MILLION_TOKENS: '300000',
      FL_P9_BUDGET_MICROS: '1575', FL_P9_ACCOUNT_TOKEN_BUDGET: '5248',
      FL_P9_MAX_ADMISSIONS: '1', FL_P9_REQUESTS_PER_MINUTE: '1' });
  }
  const secretInput = await loadDevelopmentClerk();
  const target = dev ? devLocalTarget : p9OfflineTarget;
  const local = await manifest(dev ? devConfigFiles.runtime : '.dev-local/acceptance/offline-generation.runtime.env');
  // The signed genesis is for the operator's target checks, not API input.
  delete local.FL_P6_GENESIS;
  const worker = await manifest(dev ? devConfigFiles.worker : '.dev-local/acceptance/offline-generation.worker.env');
  assert.ok(!dev || process.env.FL_DEV_LOCAL_BOOTSTRAP === '1', 'Development runtime authorization required');
  const context = await p6Operator({ after: fn => cleanup.push(fn) }, { isolated: true, offline: true, dev });
  if (dev) {
    // Validate identity before maintenance disables runtime logins.
    const [subject] = context.subjectKeys.derive(secretInput.CLERK_INSTANCE_ID, secretInput.CLERK_TEST_USER_ID);
    const { rows } = await context.primary.query('SELECT id FROM public."UserAccount" WHERE "clerkInstanceId"=$1 AND "clerkSubject"=$2 AND status=\'ACTIVE\'',
      [secretInput.CLERK_INSTANCE_ID, secretInput.CLERK_TEST_USER_ID]);
    if (rows.length === 0) await withP6Provisioning(context, async pool => {
      await pool.query('INSERT INTO public."UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion","updatedAt") VALUES ($1,$2,$3,$4,$5,$6)',
        [randomUUID(), secretInput.CLERK_TEST_USER_ID, secretInput.CLERK_INSTANCE_ID, subject.digest, subject.version, new Date()]);
    });
    const conversations = await context.primary.query(`SELECT c.id FROM public."Conversation" c
      JOIN public."Idea" i ON i.id=c."ideaId" JOIN public."UserAccount" a ON a.id=i."ownerId"
      WHERE a."clerkInstanceId"=$1 AND a."clerkSubject"=$2 AND c.status='ACTIVE' AND i.status='ACTIVE'`,
      [secretInput.CLERK_INSTANCE_ID, secretInput.CLERK_TEST_USER_ID]);
    if (conversations.rows.length === 0) {
      const account = (await context.primary.query('SELECT id FROM public."UserAccount" WHERE "clerkInstanceId"=$1 AND "clerkSubject"=$2 AND status=\'ACTIVE\'',
        [secretInput.CLERK_INSTANCE_ID, secretInput.CLERK_TEST_USER_ID])).rows[0].id;
      await seedP9Conversation(context, account, 'Daily development workspace');
    }
  }
  const { rows: accounts } = await context.primary.query(`SELECT id FROM public."UserAccount"
    WHERE "clerkInstanceId"=$1 AND "clerkSubject"=$2 AND status='ACTIVE'`,
  [secretInput.CLERK_INSTANCE_ID, secretInput.CLERK_TEST_USER_ID]);
  assert.equal(accounts.length, 1, 'Verify the designated Clerk binding before launch');
  const keys = [process.env.P6_OPERATOR_PRIVATE_KEY_FILE, process.env.P6_OPERATOR_PUBLIC_KEY_FILE];
  assert.ok(keys.every(Boolean), 'Protected operator key paths required');
  const settings = {
    NODE_ENV: 'development', FL_P9_OFFLINE_ACCEPTANCE: '1', FL_P9_LOCAL_RUNTIME: 'deterministic',
    FL_LOCAL_PRIMARY_PORT: String(target.primaryPort), FL_LOCAL_AUTHORITY_PORT: String(target.authorityPort),
    FL_LOCAL_PRIMARY_DATABASE: target.database,
    FL_P9_ISOLATED: '1', P9_GEMINI_MODEL: 'gemini-3.1-flash-lite', FL_P9_PRICE_VERSION: 'v1:offline-fixture',
    FL_P9_MAX_MICROS_PER_MILLION_TOKENS: '1500000', FL_P9_BUDGET_MICROS: '6912', FL_P9_ACCOUNT_TOKEN_BUDGET: '4608',
    FL_P9_MAX_ADMISSIONS: '1', FL_P9_REQUESTS_PER_MINUTE: '1'
  };
  if (development) Object.assign(settings, { FL_P9_LOCAL_DEVELOPMENT: '1', FL_P9_MAX_ADMISSIONS: '30',
    FL_P9_REQUESTS_PER_MINUTE: '6', FL_P9_BUDGET_MICROS: '207360', FL_P9_ACCOUNT_TOKEN_BUDGET: '138240' });
  // The workspace phase admits signed idea editing without starting a generation processor.
  if (phase === 'workspace') settings.FL_P9_LOCAL_DEVELOPMENT = '1';
  Object.assign(settings, freeSettings);
  const os = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].filter(name => process.env[name])
    .map(name => [name, process.env[name]]));
  const api = { ...os, ...local, ...settings, CLERK_AUTHORIZED_PARTIES: '["http://127.0.0.1:3000"]',
    API_PORT: '3001', FL_P6_READ_ONLY: '1', FL_P7_CREATE_IDEA: '1', FL_IDEA_EDIT: '1', FL_P8_CONVERSATIONS: '1',
    ...await signP6Clearance(context, ...keys, 'approve-p6-genesis-read-only'),
    ...await signP6Clearance(context, ...keys, 'approve-p7-create-idea', true),
    ...await signIdeaEditClearance(context, ...keys, 'approve-local-idea-edit'),
    ...await signP8Clearances(context, keys[0], keys[1], 'approve-p8-conversations') };
  // An acceptance message must enter the transactional generation route. The
  // separate save-only capability would let a message bypass that journey.
  delete api.FL_P8_SAVE_DECISION;
  for (const name of ['CLERK_INSTANCE_ID', 'CLERK_ISSUER', 'CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_AUDIENCE']) {
    assert.ok(secretInput[name], 'Clerk configuration incomplete');
    api[name] = secretInput[name];
  }
  let processor;
  if (phase === 'generation' || development) {
    const account = accounts[0].id;
    const { rows } = await context.primary.query(`SELECT c.id FROM public."Conversation" c
      JOIN public."Idea" i ON i.id=c."ideaId" WHERE ($1::uuid IS NULL OR c.id=$1) AND i."ownerId"=$2
      AND c.status='ACTIVE' AND i.status='ACTIVE' AND ($3::boolean OR (c."nextSequence"=1
      AND NOT EXISTS (SELECT FROM public."Message" WHERE "conversationId"=c.id)
      AND NOT EXISTS (SELECT FROM public."GenerationAttempt" g JOIN public."Conversation" existing
        ON existing.id=g."conversationId" JOIN public."Idea" owned ON owned.id=existing."ideaId"
        WHERE owned."ownerId"=$2))) LIMIT 2`, [conversation?.trim() ?? null, account, development]);
    assert.equal(rows.length, 1, development ? 'Select one active conversation owned by the designated account' :
      'Select one owned, empty conversation on an unused offline account');
    const scope = { FL_P9_SYNTHETIC_ACCOUNT: account, FL_P9_SYNTHETIC_CONVERSATION: rows[0].id,
      ...(!development && { FL_P9_SYNTHETIC_TEXT_SHA256: createHash('sha256').update(fixturePrompt).digest('hex') }) };
    await context.primary.query('GRANT INSERT ("contentSchemaVersion") ON public."Message" TO fl_p9_worker');
    if (development) await context.primary.query(`
      GRANT EXECUTE ON FUNCTION p9_context.read_with_approved_memory(uuid,integer,integer) TO fl_p9_worker;
      GRANT SELECT (id,"ideaId",origin,trust,finding,"sourceTitle","sourceLocator","retrievedAt",limitations)
        ON public."EvidenceRecord" TO fl_p9_submit`);
    const decisions = await signP9Clearances(context, ...keys, 'approve-p9-isolated-runtime');
    const { FL_P9_DISPATCH_DECISION, FL_P9_EXECUTE_DECISION, ...apiDecisions } = decisions;
    Object.assign(api, scope, apiDecisions, { FL_P9_SUBMIT: '1' });
    processor = { ...os, ...worker, ...settings, ...scope, FL_P6_OPERATOR_PUBLIC_KEY: decisions.FL_P6_OPERATOR_PUBLIC_KEY,
      FL_P9_DISPATCH_DECISION, FL_P9_EXECUTE_DECISION, FL_P9_REDIS_RUN: randomUUID() };
  }
  function launch(path, env) {
    const child = spawn(process.execPath, [path], { env, stdio: 'inherit', windowsHide: true });
    children.push(child);
    return new Promise(resolve => {
      child.once('error', () => resolve(1));
      child.once('exit', code => resolve(code ?? 1));
    });
  }
  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.once('error', reject)
    .listen({ host: '127.0.0.1', port: 3001, exclusive: true }, resolve));
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  await Promise.all(cleanup.splice(0).map(fn => fn()));
  const runs = [launch('apps/api/dist/main.js', api)];
  const checkMount = async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const response = await fetch('http://127.0.0.1:3001/openapi.json',
        { signal: AbortSignal.timeout(500), redirect: 'error' }).catch(() => undefined);
      if (response?.ok) {
        const { paths } = await response.json();
        const has = (method, match) => Object.entries(paths ?? {}).some(([path, value]) => match.test(path) && value[method]);
        assert.ok(has('get', /\/ideas$/) && has('post', /\/ideas$/) &&
          (phase === 'generation' || has('patch', /\/ideas\/\{[^}]+\}$/)) &&
          has('post', /\/ideas\/\{[^}]+\}\/conversations$/) &&
          (!processor || has('post', /\/conversations\/\{[^}]+\}\/messages$/) && has('get', /\/generations\/\{[^}]+\}\/events$/)),
        'Local API did not mount the required acceptance operations');
        return;
      }
      await wait(100);
    }
    throw new Error('Local API did not become available');
  };
  const mounted = await Promise.race([checkMount().then(() => true), runs[0].then(() => false)]);
  assert.ok(mounted, 'Local API stopped before acceptance routes were verified');
  if (processor) {
    runs.push(launch('apps/generation/local-generation-runtime.mjs', processor));
    if (!development) console.info('Offline fixture prompt:', fixturePrompt);
  }
  const stop = () => children.forEach(child => child.kill());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.exitCode = await Promise.race(runs);
} catch (error) {
  if (/^[0-9A-Z]{5}$/.test(error?.code ?? '')) console.error(`Local verification database error: SQLSTATE ${error.code}`);
  console.error(error instanceof assert.AssertionError ? error.message :
    error?.code === 'EADDRINUSE' ? 'Port 3001 is in use. Stop the current local workspace launcher before restarting.' :
    error?.code === 'ENOENT' ? 'A required local manifest or operator key file is missing. Check the local runtime runbook.' :
    'Offline acceptance stopped during local verification. Check the loopback stores and signed runtime setup.');
  process.exitCode = 1;
} finally {
  children.forEach(child => child.kill());
  await Promise.allSettled(cleanup.map(fn => fn()));
}
