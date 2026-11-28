// Daily local runtime. It owns only the fl-dev-local Compose project and its
// ignored manifests; P6/P9 projects and hosted modes are never touched.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { parseEnv } from 'node:util';
import { devLocalTarget } from '../tests/fixtures/p9-targets.mjs';
import { DOCKER_PROJECTS, projectStatus, startDaily, stopDaily } from './docker-local.mjs';

const stateDir = '.dev-local';
const stateFile = `${stateDir}/state.json`;
const keyFile = `${stateDir}/operator-private.pem`;
const publicKeyFile = `${stateDir}/operator-public.pem`;
const childProcesses = [];
let infrastructureStarted = false;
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
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGTERM');
    } catch {}
  }
  try {
    if (infrastructureStarted) stopDaily();
  } catch {}
}
async function start() {
  if (process.env.FL_DEPLOYMENT || process.env.NODE_ENV === 'production') fail('Daily development runtime is local-only.');
  if (existsSync(stateFile)) {
    const state = await loadState();
    const processesAlive = (state.pids ?? []).length > 0 && (state.pids ?? []).every(processAlive);
    if (processesAlive && await ready('http://127.0.0.1:3001/health/ready') &&
      await ready('http://127.0.0.1:3000/health/ready')) {
      fail('Daily development runtime is already running. Use npm run dev:status or npm run dev:stop.');
    }
  }
  await ensureKeys();
  infrastructureStarted = true;
  const env = { ...process.env, FL_DEV_LOCAL_BOOTSTRAP: '1' };
  if (!existsSync('.env.dev-local-primary.operator.local')) {
    await run(process.execPath, ['scripts/p9-cedar-bootstrap.mjs', '--dev'], env);
  } else if (!devManifestFiles.every(existsSync)) {
    await run(process.execPath, ['scripts/p9-cedar-bootstrap.mjs', '--dev', '--resume'], env);
  } else {
    startDaily();
  }
  const operator = parseEnv(await readFile('.env.dev-local-primary.operator.local', 'utf8'));
  const migrationUrl = new URL(`postgresql://postgres@127.0.0.1:${devLocalTarget.primaryPort}/${devLocalTarget.database}`);
  migrationUrl.password = operator.FL_P6_PRIMARY_ADMIN_PASSWORD;
  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma.config.mjs'], {
    ...env, MIGRATION_DATABASE_URL: migrationUrl.href, SHADOW_DATABASE_URL: ''
  });
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !existsSync(npmCli)) fail('Start this runtime through npm run dev so the npm entrypoint is available.');
  await run(process.execPath, [npmCli, 'run', 'build', '--workspace=@founders-lens/api', '--workspace=@founders-lens/dispatcher', '--workspace=@founders-lens/worker'], env);
  const runtime = parseEnv(await readFile('.env.dev-local-api.local', 'utf8'));
  const clerk = parseEnv(await readFile('.env.clerk-staging.local', 'utf8'));
  const acceptanceEnv = { ...env, ...runtime, ...clerk, FL_DEV_LOCAL: '1', FL_DEV_LOCAL_BOOTSTRAP: '1',
    P6_OPERATOR_PRIVATE_KEY_FILE: `${process.cwd()}\\${keyFile}`, P6_OPERATOR_PUBLIC_KEY_FILE: `${process.cwd()}\\${publicKeyFile}` };
  const api = spawn(process.execPath, ['scripts/p9-offline-acceptance.mjs', 'workspace'], { env: acceptanceEnv, stdio: 'inherit', windowsHide: true });
  childProcesses.push(api);
  await waitFor('http://127.0.0.1:3001/health/ready');
  const webEnv = {
  ...process.env,
  ...clerk,
  CLERK_AUTHORIZED_PARTIES: '["http://127.0.0.1:3000"]',
};
  // The daily browser uses the application's existing loopback defaults.
  delete webEnv.NEXT_PUBLIC_FL_WEB_ORIGIN;
  delete webEnv.NEXT_PUBLIC_FL_API_ORIGIN;
  delete webEnv.FL_INTERNAL_API_ORIGIN;
  const web = spawn(process.execPath, [npmCli, 'run', 'dev:web'], { env: webEnv, stdio: 'inherit', windowsHide: true });
  childProcesses.push(web);
  await waitFor('http://127.0.0.1:3000/health/ready');
  await writeFile(stateFile, JSON.stringify({ pids: childProcesses.map(child => child.pid), startedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  console.log('Daily development runtime ready: http://127.0.0.1:3000');
}
async function stop() {
  const state = existsSync(stateFile) ? await loadState() : { pids: [] };
  for (const pid of state.pids ?? []) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(pid, 'SIGTERM');
    } catch {}
  }
  stopDaily();
  await writeFile(stateFile, JSON.stringify({ pids: [], stoppedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  console.log('Daily development runtime stopped.');
}
async function status() {
  if (!existsSync(stateFile)) return console.log('Daily development runtime: stopped');
  const state = await loadState();
  const checks = await Promise.all([fetch('http://127.0.0.1:3001/health/ready').then(r => r.status === 200).catch(() => false),
    fetch('http://127.0.0.1:3000/health/ready').then(r => r.status === 200).catch(() => false)]);
  const processes = (state.pids ?? []).map(processAlive);
  let docker;
  try { docker = projectStatus(DOCKER_PROJECTS.daily); }
  catch { docker = { present: false, unavailable: true, project: DOCKER_PROJECTS.daily }; }
  console.log(JSON.stringify({ status: checks.every(Boolean) && processes.every(Boolean) && docker.present === true && docker.containers > 0 && docker.running === docker.containers ? 'ready' : 'starting-or-stopped',
    api: checks[0], web: checks[1], processes, docker, ...state }));
}
const command = process.argv[2] ?? 'start';
try { if (command === 'start') await start(); else if (command === 'stop') await stop(); else if (command === 'status') await status(); else fail('Expected start, stop or status'); }
catch (error) { await cleanupChildren(); console.error(error instanceof Error ? error.message : 'Development runtime failed.'); process.exitCode = 1; }
