// Daily local runtime. It owns only the fl-dev-local Compose project and its
// ignored manifests; P6/P9 projects and hosted modes are never touched.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { DOCKER_PROJECTS, projectStatus, startDaily, stopDaily } from './docker-local.mjs';
import { DEV_TARGET, ensureDevClerkManifest, loadDevConfig, verifyDevInfrastructure } from './dev-local-config.mjs';

const stateDir = '.dev-local';
const stateFile = `${stateDir}/state.json`;
const keyFile = `${stateDir}/operator-private.pem`;
const publicKeyFile = `${stateDir}/operator-public.pem`;
const childProcesses = [];
let controlServer;
let shuttingDown;
const devManifestFiles = ['.env.dev-local-primary.operator.local', '.env.dev-local-primary.runtime.local',
  '.env.dev-local-api.local', '.env.dev-local-worker.local'];

function fail(message) { throw new Error(message); }
function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}
async function waitFor(url, expected = 200) {
  for (let i = 0; i < 50; i++) {
    const response = await fetch(url).catch(() => undefined);
    if (response?.status === expected) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  fail(`Readiness check failed: ${url}`);
}
async function ready(url) {
  return (await fetch(url).catch(() => undefined))?.status === 200;
}
async function ensureKeys() {
  await mkdir(stateDir, { recursive: true });
  if (existsSync(keyFile) && existsSync(publicKeyFile)) return;
  if (existsSync(keyFile) || existsSync(publicKeyFile)) {
    fail('Development operator key pair is incomplete. Restore the missing key from backup; existing keys were preserved.');
  }
  const pair = generateKeyPairSync('ed25519');
  await writeFile(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  await writeFile(publicKeyFile, pair.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600, flag: 'wx' });
}
async function loadState() { return JSON.parse(await readFile(stateFile, 'utf8')); }
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function cleanupChildren() {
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
}
async function shutdown() {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    await cleanupChildren();
    controlServer?.close();
    stopDaily();
    await writeFile(stateFile, JSON.stringify({ status: 'stopped', stoppedAt: new Date().toISOString() }) + '\n',
      { mode: 0o600 });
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
async function start() {
  if (process.env.FL_DEPLOYMENT || process.env.NODE_ENV === 'production') fail('Daily development runtime is local-only.');
  if (existsSync(stateFile)) {
    const state = await loadState();
    if ((state.pids ?? []).some(processAlive)) fail('Daily development processes are already running. Use npm run dev:status or npm run dev:stop.');
  }
  if (await ready('http://127.0.0.1:3001/health/live') || await ready('http://127.0.0.1:3000/health/live')) {
    fail('A local application port is already in use. Stop that process before starting the daily runtime.');
  }
  await ensureKeys();
  await ensureDevClerkManifest();
  const env = { ...process.env, FL_DEV_LOCAL_BOOTSTRAP: '1' };
  if (!existsSync('.env.dev-local-primary.operator.local')) {
    await run(process.execPath, ['scripts/p9-cedar-bootstrap.mjs', '--dev'], env);
  } else if (!devManifestFiles.every(existsSync)) {
    await run(process.execPath, ['scripts/p9-cedar-bootstrap.mjs', '--dev', '--resume'], env);
  }
  const config = await loadDevConfig();
  startDaily(config.operator);
  await verifyDevInfrastructure(config);
  const migrationUrl = new URL(`postgresql://postgres@127.0.0.1:${DEV_TARGET.primaryPort}/${DEV_TARGET.primaryDatabase}`);
  migrationUrl.password = config.operator.FL_P6_PRIMARY_ADMIN_PASSWORD;
  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma.config.mjs'], {
    ...env, MIGRATION_DATABASE_URL: migrationUrl.href, SHADOW_DATABASE_URL: ''
  });
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !existsSync(npmCli)) fail('Start this runtime through npm run dev so the npm entrypoint is available.');
  await run(process.execPath, [npmCli, 'run', 'build', '--workspace=@founders-lens/api', '--workspace=@founders-lens/dispatcher', '--workspace=@founders-lens/worker'], env);
  const acceptanceEnv = { ...env, ...config.api, ...config.clerk, FL_DEV_LOCAL: '1', FL_DEV_LOCAL_BOOTSTRAP: '1',
    P6_OPERATOR_PRIVATE_KEY_FILE: `${process.cwd()}\\${keyFile}`, P6_OPERATOR_PUBLIC_KEY_FILE: `${process.cwd()}\\${publicKeyFile}` };
  const api = spawn(process.execPath, ['scripts/p9-offline-acceptance.mjs', 'workspace'], { env: acceptanceEnv, stdio: 'inherit', windowsHide: true });
  childProcesses.push(api);
  await waitFor('http://127.0.0.1:3001/health/ready');
  const webEnv = { ...process.env, ...config.clerk };
  // The daily browser uses the application's existing loopback defaults.
  delete webEnv.NEXT_PUBLIC_FL_WEB_ORIGIN;
  delete webEnv.NEXT_PUBLIC_FL_API_ORIGIN;
  delete webEnv.FL_INTERNAL_API_ORIGIN;
  const web = spawn(process.execPath, [npmCli, 'run', 'dev:web'], { env: webEnv, stdio: 'inherit', windowsHide: true });
  childProcesses.push(web);
  await waitFor('http://127.0.0.1:3000/health/ready');
  const controlToken = randomBytes(32).toString('hex');
  controlServer = createServer(socket => {
    let value = '';
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('data', data => {
      value += data.toString();
      if (value.length > 64 || (value.length === 64 && value !== controlToken)) { socket.destroy(); return; }
      if (value !== controlToken) return;
      socket.end('stopping');
      void shutdown().catch(() => { process.exitCode = 1; });
    });
  });
  await new Promise((resolve, reject) => controlServer.once('error', reject)
    .listen({ host: '127.0.0.1', port: 0 }, resolve));
  const address = controlServer.address();
  if (!address || typeof address === 'string') fail('Daily runtime control failed to bind');
  await writeFile(stateFile, JSON.stringify({ pids: childProcesses.map(child => child.pid),
    controlPort: address.port, controlToken, startedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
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
  console.log(JSON.stringify({ status: ready ? 'ready' : stopped ? 'stopped' : 'degraded',
    api: checks[0], web: checks[1], processes, docker, startedAt: state.startedAt, stoppedAt: state.stoppedAt }));
}
const command = process.argv[2] ?? 'start';
try { if (command === 'start') await start(); else if (command === 'stop') await stop(); else if (command === 'status') await status(); else fail('Expected start, stop or status'); }
catch (error) {
  if (command === 'start') {
    await cleanupChildren();
    controlServer?.close();
  }
  console.error(error instanceof Error ? error.message : 'Development runtime failed.');
  process.exitCode = 1;
}
