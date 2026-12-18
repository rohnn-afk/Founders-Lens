// Daily local runtime. It owns only the fl-dev-local Compose project and its
// ignored manifests; P6/P9 projects and hosted modes are never touched.
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { DOCKER_PROJECTS, projectStatus, startDaily, stopDaily } from './docker-projects.mjs';
import { DEV_TARGET, devConfigFiles, loadDevelopmentClerk, loadDevConfig, verifyDevInfrastructure } from './local-config.mjs';
import pg from 'pg';
import { watchBackend } from './backend-watch.mjs';

const stateDir = '.dev-local';
const stateFile = `${stateDir}/state.json`;
const controlPort = 3002;
const childProcesses = [];
let webProcess;
let controlServer;
let shuttingDown;
let backend;
let runtimeState;
const devManifestFiles = Object.values(devConfigFiles);

function fail(message) { throw new Error(message); }
function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}
async function waitFor(url, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      fail('Next.js exited before reporting readiness. Inspect the frontend output above.');
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
    if (response?.status === 200) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  fail(`Readiness check failed: ${url}`);
}
function portInUse(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    const finish = occupied => { socket.destroy(); resolve(occupied); };
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish(error.code !== 'ECONNREFUSED'));
    socket.once('timeout', () => finish(true));
  });
}
async function persistentValue(path, validate, generate) {
  await mkdir(stateDir, { recursive: true });
  if (!existsSync(path)) await writeFile(path, generate() + '\n', { mode: 0o600, flag: 'wx' });
  const value = (await readFile(path, 'utf8')).trim();
  if (!validate(value)) fail('Persistent local runtime value is invalid; restore it from backup.');
  return value;
}
async function accountBinding(config, identities) {
  const { SubjectKeys } = await import('../../apps/api/dist/security/subject-key.js');
  const { createSuppressionLedger } = await import('../../apps/api/dist/security/suppression-ledger.js');
  const { requireClearance } = await import('../../apps/api/dist/security/suppression-authority.js');
  const subject = new SubjectKeys(1, new Map([[1, Buffer.from(config.api.FL_P6_SUBJECT_KEY_V1, 'hex')]]))
    .derive(config.clerk.CLERK_INSTANCE_ID, config.clerk.CLERK_TEST_USER_ID)[0];
  const primary = new pg.Client({ host: '127.0.0.1', port: DEV_TARGET.primaryPort,
    database: DEV_TARGET.primaryDatabase, user: 'postgres', password: config.operator.FL_P6_PRIMARY_ADMIN_PASSWORD,
    connectionTimeoutMillis: 3000 });
  const reader = new pg.Pool({ host: '127.0.0.1', port: DEV_TARGET.authorityPort,
    database: DEV_TARGET.authorityDatabase, user: 'ledger_reader',
    password: config.operator.FL_SUPPRESSION_READER_PASSWORD, connectionTimeoutMillis: 3000 });
  try {
    await primary.connect();
    const current = await primary.query(`SELECT system_identifier::text || ':' || d.oid::text AS identity
      FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`);
    if (current.rows[0]?.identity !== identities.primary) fail('Local primary identity changed');
    const ledger = createSuppressionLedger(reader, { epoch: config.api.FL_P6_AUTHORITY_EPOCH,
      challengeNamespace: config.api.FL_P6_AUTHORITY_NAMESPACE, subjectVersions: [1],
      integrityKey: Buffer.from(config.api.FL_P6_INTEGRITY_KEY, 'hex') });
    const snapshot = await ledger.runtimeSnapshot();
    if (snapshot.authorityIdentity !== identities.authority) fail('Local authority identity changed');
    await requireClearance(ledger.authority, { kind: 'ACCOUNT', instanceId: config.clerk.CLERK_INSTANCE_ID,
      subjectKeyVersion: 1, subjectKey: subject.digest, incarnation: 'ALL' });
    const tombstone = await primary.query(`SELECT 1 FROM "IdentityTombstone"
      WHERE "clerkInstanceId"=$1 AND "subjectKey"=$2 AND "subjectKeyVersion"=1`,
    [config.clerk.CLERK_INSTANCE_ID, subject.digest]);
    if (tombstone.rowCount) fail('Designated local identity has a deletion tombstone');
    const select = () => primary.query(`SELECT id,"clerkInstanceId","subjectKey","subjectKeyVersion",status
      FROM "UserAccount" WHERE "clerkSubject"=$1`, [config.clerk.CLERK_TEST_USER_ID]);
    let row = (await select()).rows[0];
    if (!row) {
      await primary.query(`INSERT INTO "UserAccount" (id,"clerkSubject","clerkInstanceId","subjectKey",
        "subjectKeyVersion","updatedAt") VALUES ($1,$2,$3,$4,1,clock_timestamp()) ON CONFLICT DO NOTHING`,
      [randomUUID(), config.clerk.CLERK_TEST_USER_ID, config.clerk.CLERK_INSTANCE_ID, subject.digest]);
      row = (await select()).rows[0];
    }
    if (!row || row.clerkInstanceId !== config.clerk.CLERK_INSTANCE_ID || row.subjectKey !== subject.digest ||
      row.subjectKeyVersion !== 1 || row.status !== 'ACTIVE') fail('Designated local account binding is unavailable');
    return row.id;
  } finally {
    await Promise.allSettled([primary.end(), reader.end()]);
  }
}
async function loadState() { return JSON.parse(await readFile(stateFile, 'utf8')); }
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function cleanupChildren() {
  let backendFailed = false;
  await backend?.close().catch(() => { backendFailed = true; });
  // On Windows, npm and Next.js each spawn another process. Terminating the
  // wrapper first can orphan the server, so stop its tree while it still lives.
  if (process.platform === 'win32' && webProcess?.pid && webProcess.exitCode === null) {
    try { execFileSync('taskkill', ['/PID', String(webProcess.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  }
  for (const child of childProcesses) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try { child.kill('SIGTERM'); } catch {}
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
  for (const child of childProcesses) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    } catch {}
  }
  if (backendFailed) throw new Error('Backend shutdown required forced cleanup.');
}
async function shutdown() {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    try { await cleanupChildren(); }
    finally {
      try {
        stopDaily();
        await writeFile(stateFile, JSON.stringify({ status: 'stopped', stoppedAt: new Date().toISOString() }) + '\n',
          { mode: 0o600 });
      } finally { controlServer?.close(); }
    }
  })();
  return shuttingDown;
}
function requestStop(state) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(state.controlPort) || !/^[a-f0-9]{64}$/.test(state.controlToken ?? '')) {
      reject(new Error('Daily runtime state is incomplete; no processes were stopped.')); return;
    }
    const socket = connect({ host: '127.0.0.1', port: state.controlPort });
    socket.setTimeout(3000);
    socket.once('connect', () => socket.write(state.controlToken));
    socket.once('data', data => data.toString() === 'stopping' ? resolve() : reject(new Error('Daily runtime control rejected stop')));
    socket.once('error', () => reject(new Error('Daily runtime control is unavailable; no processes were stopped.')));
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Daily runtime control timed out.')); });
  });
}
async function claimRuntimeControl(controlToken) {
  controlServer = createServer(socket => {
    let value = '';
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', data => {
      value += data.toString();
      if (value.length > 64 || (value.length === 64 && value !== controlToken)) { socket.destroy(); return; }
      if (value !== controlToken) return;
      socket.end('stopping');
      void shutdown().catch(() => { process.exitCode = 1; });
    });
  });
  // The OS owns this lease, so concurrent startups cannot both reach Next's dev directory.
  await new Promise((resolve, reject) => {
    controlServer.once('error', reject);
    controlServer.listen({ host: '127.0.0.1', port: controlPort, exclusive: true }, resolve);
  }).catch(error => {
    if (error.code === 'EADDRINUSE') fail(`Daily development control port ${controlPort} is occupied. Check npm run dev:status.`);
    throw error;
  });
}
async function start() {
  if (process.env.FL_DEPLOYMENT || process.env.NODE_ENV === 'production') fail('Daily development runtime is local-only.');
  // Next's workspace-relative dotenv loading must not supply values omitted
  // from the explicit web process environment.
  for (const name of ['.env', '.env.local', '.env.development', '.env.development.local']) {
    if (existsSync(`apps/web/${name}`)) fail(`Move apps/web/${name} settings to the documented root configuration before starting.`);
  }
  const controlToken = randomBytes(32).toString('hex');
  await claimRuntimeControl(controlToken);
  console.log('Daily development startup claimed.');
  if (existsSync(stateFile)) {
    const state = await loadState();
    if ((state.pids ?? []).some(processAlive)) fail('Daily development processes are already running. Use npm run dev:status or npm run dev:stop.');
  }
  if ((await Promise.all([portInUse(3000), portInUse(3001)])).some(Boolean)) {
    fail('A local application port is already in use. Stop that process before starting the daily runtime.');
  }
  await loadDevelopmentClerk();
  const base = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC']
    .filter(name => process.env[name]).map(name => [name, process.env[name]]));
  const env = { ...base, FL_DEV_LOCAL_BOOTSTRAP: '1' };
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !existsSync(npmCli)) fail('Start this runtime through npm run dev so the npm entrypoint is available.');
  // Bootstrap and account binding import the compiled API. Build before
  // provisioning so a clean checkout needs no pre-existing generated files.
  await run(process.execPath, [npmCli, 'run', 'db:generate'], base);
  await run(process.execPath, [npmCli, 'run', 'build', '--workspace=@founders-lens/api'], base);
  if (!existsSync(devConfigFiles.operator)) {
    await run(process.execPath, ['scripts/runtime/local-infrastructure-bootstrap.mjs', '--profile=development'], env);
  } else if (!devManifestFiles.every(existsSync)) {
    await run(process.execPath, ['scripts/runtime/local-infrastructure-bootstrap.mjs', '--profile=development', '--resume'], env);
  }
  const config = await loadDevConfig();
  startDaily(config.operator);
  let identities;
  // Compose may retain a healthy status briefly while PostgreSQL restarts.
  // Retry only its explicit startup state; identity and authority failures deny.
  for (let attempt = 0; ; attempt++) {
    try { identities = await verifyDevInfrastructure(config); break; }
    catch (error) {
      if (error.code !== '57P03' || attempt >= 19) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  const migrationUrl = new URL(`postgresql://postgres@127.0.0.1:${DEV_TARGET.primaryPort}/${DEV_TARGET.primaryDatabase}`);
  migrationUrl.password = config.operator.FL_P6_PRIMARY_ADMIN_PASSWORD;
  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma.config.mjs'], {
    ...env, MIGRATION_DATABASE_URL: migrationUrl.href, SHADOW_DATABASE_URL: ''
  });
  const accountId = await accountBinding(config, identities);
  const cursor = await persistentValue(`${stateDir}/cursor-key`, value => /^[a-f0-9]{64}$/.test(value),
    () => randomBytes(32).toString('hex'));
  const redisRun = await persistentValue(`${stateDir}/redis-run`, value => /^[0-9a-f-]{36}$/.test(value), randomUUID);
  const localPolicy = { NODE_ENV: 'development', FL_DEV_LOCAL_POLICY: '1', FL_P9_ISOLATED: '1',
    FL_P9_LOCAL_DEVELOPMENT: '1', FL_P9_LOCAL_RUNTIME: 'deterministic',
    FL_LOCAL_PRIMARY_PORT: String(DEV_TARGET.primaryPort), FL_LOCAL_AUTHORITY_PORT: String(DEV_TARGET.authorityPort),
    FL_LOCAL_PRIMARY_DATABASE: DEV_TARGET.primaryDatabase,
    FL_DEV_PRIMARY_IDENTITY: identities.primary, FL_DEV_AUTHORITY_IDENTITY: identities.authority,
    FL_DEV_ACCOUNT_ID: accountId, P9_GEMINI_MODEL: 'gemini-3.1-flash-lite', FL_P9_PROVIDER: 'gemini',
    FL_P9_PRICE_VERSION: 'v1:offline-fixture', FL_P9_MAX_MICROS_PER_MILLION_TOKENS: '1500000',
    FL_P9_BUDGET_MICROS: '150000000', FL_P9_ACCOUNT_TOKEN_BUDGET: '100000000',
    FL_P9_MAX_ADMISSIONS: '100', FL_P9_REQUESTS_PER_MINUTE: '6' };
  const researchEnabled = Boolean(config.api.FL_RESEARCH_ADMISSION_PASSWORD &&
    config.worker.FL_RESEARCH_WORKER_PASSWORD && config.worker.FL_RESEARCH_DISPATCH_PASSWORD);
  const research = researchEnabled ? { FL_M07_RESEARCH: '1' } : {};
  const apiEnv = { ...base, ...config.api, ...config.clerk, ...localPolicy, ...research, FL_P6_CURSOR_KEY: cursor,
    API_PORT: '3001', FL_P6_READ_ONLY: '1', FL_P7_CREATE_IDEA: '1', FL_IDEA_EDIT: '1',
    FL_P8_CONVERSATIONS: '1', FL_P9_SUBMIT: '1', ...(config.api.FL_MEMORY_REVIEW_PASSWORD && { FL_MEMORY_REVIEW: '1' }) };
  const workerEnv = { ...base, ...config.worker, ...localPolicy, ...research, FL_P9_REDIS_RUN: redisRun };
  backend = watchBackend(['api', 'dispatcher', 'worker'].map(name => ({
    config: `apps/${name}/tsconfig.json`, entry: `apps/${name}/dist/main.js`,
    env: name === 'api' ? apiEnv : workerEnv
  })), { onChange() {
    if (runtimeState && !shuttingDown) {
      runtimeState.pids = [process.pid, ...backend.pids(), ...childProcesses.map(child => child.pid)];
      // Synchronous writes keep PID ownership current across rapid restarts.
      writeFileSync(stateFile, JSON.stringify(runtimeState) + '\n', { mode: 0o600 });
    }
  } });
  await backend.ready;
  await waitFor('http://127.0.0.1:3001/health/ready');
  const { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY, CLERK_AUTHORIZED_PARTIES } = config.clerk;
  const webEnv = { ...base, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY, CLERK_AUTHORIZED_PARTIES };
  const web = spawn(process.execPath, ['scripts/runtime/next-cli.mjs', 'dev', '--hostname', '127.0.0.1'],
    { env: webEnv, stdio: 'inherit', windowsHide: true });
  webProcess = web;
  childProcesses.push(web);
  web.once('error', () => console.error('Unable to start the Next.js process.'));
  web.once('exit', () => {
    if (!shuttingDown) console.error('Next.js exited. Use npm run dev:status and inspect frontend output before restarting.');
  });
  await waitFor('http://127.0.0.1:3000/health/ready', web);
  runtimeState = { pids: [process.pid, ...backend.pids(), ...childProcesses.map(child => child.pid)],
    controlPort, controlToken, startedAt: new Date().toISOString() };
  await writeFile(stateFile, JSON.stringify(runtimeState) + '\n', { mode: 0o600 });
  process.once('SIGINT', () => void shutdown().catch(() => { process.exitCode = 1; }));
  process.once('SIGTERM', () => void shutdown().catch(() => { process.exitCode = 1; }));
  console.log('Daily development runtime ready: http://127.0.0.1:3000');
}
async function stop() {
  if (!existsSync(stateFile)) return console.log('Daily development runtime is already stopped.');
  const state = await loadState();
  if (state.status === 'stopped') return console.log('Daily development runtime is already stopped.');
  if (!(state.pids ?? []).length && !state.controlPort) {
    stopDaily();
    await writeFile(stateFile, JSON.stringify({ status: 'stopped', stoppedAt: new Date().toISOString() }) + '\n',
      { mode: 0o600 });
    return console.log('Daily development infrastructure stopped.');
  }
  await requestStop(state);
  console.log('Daily development shutdown requested.');
}
async function status() {
  if (!existsSync(stateFile)) return console.log('Daily development runtime: stopped');
  const state = await loadState();
  const checks = await Promise.all([fetch('http://127.0.0.1:3001/health/ready', { signal: AbortSignal.timeout(2500) }).then(r => r.status === 200).catch(() => false),
    fetch('http://127.0.0.1:3000/health/ready', { signal: AbortSignal.timeout(2500) }).then(r => r.status === 200).catch(() => false)]);
  const processes = (state.pids ?? []).map(processAlive);
  let docker;
  try { docker = projectStatus(DOCKER_PROJECTS.daily); }
  catch { docker = { present: false, unavailable: true, project: DOCKER_PROJECTS.daily }; }
  const ready = checks.every(Boolean) && processes.length > 0 && processes.every(Boolean) &&
    docker.present === true && docker.containers > 0 && docker.running === docker.containers;
  const stopped = !checks.some(Boolean) && !processes.some(Boolean);
  const problems = ready || stopped ? [] : [
    ...(docker.unavailable ? ['Docker Desktop is unavailable.'] : !docker.present ? ['Local Compose project is missing.'] :
      (docker.stoppedContainers ?? []).map(name => `Local container is stopped: ${name}.`)),
    ...(!checks[0] ? ['API readiness failed; inspect API output and the local primary and authority.'] : []),
    ...(!checks[1] ? ['Web readiness failed; inspect Next.js output and API readiness.'] : []),
    ...(processes.some(alive => !alive) ? ['A supervised application process exited.'] : [])
  ];
  console.log(JSON.stringify({ status: ready ? 'ready' : stopped ? 'stopped' : 'degraded',
    api: checks[0], web: checks[1], processes, docker, problems,
    startedAt: state.startedAt, stoppedAt: state.stoppedAt }));
}
const command = process.argv[2] ?? 'start';
try { if (command === 'start') await start(); else if (command === 'stop') await stop(); else if (command === 'status') await status(); else fail('Expected start, stop or status'); }
catch (error) {
  if (command === 'start') {
    await cleanupChildren().catch(() => console.error('Development runtime cleanup incomplete.'));
    controlServer?.close();
  }
  console.error(error instanceof Error ? error.message : 'Development runtime failed.');
  process.exitCode = 1;
}
