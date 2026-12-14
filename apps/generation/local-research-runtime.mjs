import pg from 'pg';
import { Redis } from 'ioredis';
import { Worker, createIORedisClient } from 'bullmq';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLocalDevelopmentClearance } from '../api/dist/privacy/local-development-clearance.js';
import { requireClearance, suppressionWindow } from '../api/dist/security/suppression-authority.js';
import { researchDispatch, researchProfile } from '../api/dist/research/contracts.js';
import { dispatcher, researchDispatchId } from '../dispatcher/dist/dispatch.js';
import { outboxRepository } from '../dispatcher/dist/outbox-repository.js';
import { generationQueue } from '../dispatcher/dist/generation-queue.js';
import { isUuid } from '../dispatcher/dist/config.js';
import { researchExecutionRepository } from '../worker/dist/research-execution-repository.js';
import { createResearchWorker } from '../worker/dist/research-worker.js';

export async function startLocalResearch(env, ledger, redisUrl, prefix, accountId, report, fixtureDecision) {
  const stop = new AbortController();
  const pools = [];
  const fixture = Boolean(fixtureDecision);
  const basePrefix = fixture ? 'founders-lens-m05-e2e-' : 'founders-lens-p9-local-';
  if (!isUuid(accountId) || redisUrl.protocol !== 'redis:' || redisUrl.hostname !== '127.0.0.1'
    || redisUrl.pathname !== '/0' || redisUrl.username || redisUrl.search || redisUrl.hash
    || !/^[a-f0-9]{64}$/.test(redisUrl.password) ||
    !prefix.startsWith(basePrefix) || !isUuid(prefix.slice(basePrefix.length)) ||
    (fixture ? redisUrl.port !== '56382' : env.FL_DEV_LOCAL_POLICY !== '1')) {
    throw new Error('Invalid isolated research runtime scope');
  }
  function primary(user, password) {
    if (!/^[a-f0-9]{64}$/.test(password ?? '')) throw new Error('Missing restricted local research credential');
    const pool = new pg.Pool({ host: '127.0.0.1', port: fixture ? 55439 : 55447,
      database: fixture ? 'founders_lens_m05_e2e_test' : 'founders_lens_dev_local',
      user, password, connectionTimeoutMillis: 1500, statement_timeout: 2500, max: 3 });
    pool.on('error', () => report('RESEARCH_CONNECTION_UNAVAILABLE'));
    pools.push(pool);
    return pool;
  }
  let consumer, redis, dispatch, loop, readiness;
  async function close() {
    stop.abort();
    await loop;
    readiness?.release(true);
    await dispatch?.close();
    let timer;
    try {
      await Promise.race([consumer?.close(), new Promise(resolve => { timer = setTimeout(resolve, 6000); })]);
    } finally {
      clearTimeout(timer);
      redis?.disconnect();
      await Promise.all(pools.map(pool => pool.end()));
    }
  }
  try {
    const workerPool = primary('fl_research_worker', env.FL_RESEARCH_WORKER_PASSWORD);
    const dispatchPool = primary('fl_research_dispatch', env.FL_RESEARCH_DISPATCH_PASSWORD);
    const verify = (primary, purpose) => fixtureDecision ? fixtureDecision(purpose, primary)
      : createLocalDevelopmentClearance({ env, primary, authority: ledger, purpose }).verifiedDecision;
    const executionDecision = verify(workerPool, 'founders-lens:local-research:execute');
    const recoveryDecision = verify(workerPool, 'founders-lens:local-research:recover');
    const dispatchDecision = verify(dispatchPool, 'founders-lens:local-research:dispatch');
    await Promise.all([executionDecision(), recoveryDecision(), dispatchDecision()]);
    async function authorizeScope(scope, decision) {
      if (scope.accountId !== accountId) throw new Error('Research account scope differs');
      const window = suppressionWindow(ledger.authority);
      await requireClearance(window.authority, { kind: 'ACCOUNT', instanceId: scope.instanceId,
        subjectKey: scope.subjectKey, subjectKeyVersion: scope.subjectKeyVersion, incarnation: 'ALL' });
      await requireClearance(window.authority, { kind: 'IDEA', instanceId: scope.instanceId,
        accountId, ideaId: scope.ideaId });
      window.requireFresh();
      return Math.min(decision.expiresAt, window.deadline());
    }
    const repository = researchExecutionRepository(workerPool, async jobId => {
      const decision = await executionDecision();
      const { rows: [scope] } = await workerPool.query(`SELECT j."ideaId", a.id AS "accountId", a."clerkInstanceId" AS "instanceId",
          a."subjectKey",a."subjectKeyVersion"
        FROM public."ResearchJob" j JOIN public."Idea" i ON i.id=j."ideaId"
        JOIN public."UserAccount" a ON a.id=i."ownerId"
        WHERE j.id=$1 AND a.id=$2 AND a.status='ACTIVE' AND i.status='ACTIVE'
          AND j.status IN ('QUEUED','RUNNING') AND j.budget->>'profile'=$3`, [jobId, accountId, researchProfile.provider]);
      if (!scope) return undefined;
      const expiresAt = await authorizeScope(scope, decision);
      return { jobId, accountId, ideaId: scope.ideaId, target: decision.primaryTarget, expiresAt };
    });
    const work = createResearchWorker(repository.execution);
    redis = new Redis(redisUrl.href, { maxRetriesPerRequest: null, connectTimeout: 1500 });
    redis.on('error', () => report('RESEARCH_BROKER_UNAVAILABLE'));
    consumer = new Worker('research', async job => {
      const delivery = researchDispatch.safeParse(job.data);
      if (job.name !== researchProfile.event || !delivery.success || delivery.data.jobId !== job.id) {
        throw new Error('Invalid research delivery');
      }
      try { return await work(job.id, stop.signal); }
      catch { report('RESEARCH_EXECUTION_UNAVAILABLE'); return 'deferred'; }
    }, { prefix, connection: createIORedisClient(redis), concurrency: 1 });
    consumer.on('error', () => report('RESEARCH_BROKER_UNAVAILABLE'));
    const startupTimeout = new AbortController();
    try {
      await Promise.race([consumer.waitUntilReady(), sleep(5000, undefined, { signal: startupTimeout.signal }).then(() => {
        throw new Error('Local research broker readiness unavailable');
      })]);
    } finally { startupTimeout.abort(); }
    readiness = await workerPool.connect();
    readiness.on('error', () => report('RESEARCH_READINESS_UNAVAILABLE'));
    const { rows: [live] } = await readiness.query('SELECT pg_try_advisory_lock(74024,1) AS ready');
    if (!live?.ready) throw new Error('Another local research runtime owns readiness');
    const outbox = outboxRepository(dispatchPool, { accountId }, 'research');
    dispatch = dispatcher(outbox, generationQueue(redisUrl, prefix, undefined, Number(redisUrl.port), 'research'),
      () => Promise.reject(new Error('Verified research clearance required')), outcome => report('RESEARCH_' + outcome), {
        eventId: researchDispatchId, verifyExecution: async (_job, scope) => authorizeScope(scope, await dispatchDecision())
      });
    function reportUnavailable(stage, error) {
      const sqlState = /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? ':' + error.code : '';
      report('RESEARCH_' + stage + '_UNAVAILABLE' + sqlState);
    }
    loop = (async () => {
      while (!stop.signal.aborted) {
        try {
          await dispatch.poll();
          const missing = await outbox.publishedCandidates();
          if (missing.length) await dispatch.reconcile(missing);
        } catch (error) { reportUnavailable('DISPATCH', error); }
        if (stop.signal.aborted) break;
        try {
          // Maintenance has its own runtime clearance. Claims and provider calls
          // still require separate, affirmative account and idea clearance.
          const decision = await recoveryDecision();
          const { rows } = await workerPool.query(`SELECT j.id FROM public."ResearchJob" j
            JOIN public."Idea" i ON i.id=j."ideaId" WHERE i."ownerId"=$1 AND j.budget->>'profile'=$2
              AND j.status IN ('QUEUED','RUNNING') AND (j."deadlineAt"<=clock_timestamp()
              OR j."leaseUntil"<=clock_timestamp()) ORDER BY j."deadlineAt" LIMIT 16`, [accountId, researchProfile.provider]);
          for (const job of rows) {
            if (stop.signal.aborted) break;
            await repository.recover(accountId, job.id, decision);
          }
        } catch (error) { reportUnavailable('RECOVERY', error); }
        await sleep(500, undefined, { signal: stop.signal }).catch(() => {});
      }
    })();
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}
