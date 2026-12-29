import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:3000';
const launcher = 'scripts/development/local-runtime.mjs';
const home = 'apps/web/app/page.tsx';
const readiness = 'Daily development runtime ready';

function capture(command) {
  const child = spawn(process.execPath, [launcher, command], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { output = (output + chunk).slice(-8000); });
  }
  const closed = once(child, 'close').then(([code]) => code);
  return { child, closed, output: () => output };
}

async function waitFor(check, label, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function observeIdle(page) {
  const original = await page.evaluate(() => performance.timeOrigin);
  await delay(3500);
  assert.equal(await page.evaluate(() => performance.timeOrigin), original, 'idle page reloaded');
}

test('daily Turbopack runtime stays stable through warm restarts and an actual source edit', {
  skip: !process.argv.includes('--local-dev'),
  timeout: 300_000
}, async t => {
  assert.ok(process.env.npm_execpath, 'Run via npm run test:dev-browser');
  const initial = capture('status');
  assert.equal(await initial.closed, 0);
  assert.match(initial.output(), /"status":"stopped"|runtime: stopped/i, 'Stop the daily runtime before this test.');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let runtime;

  async function start(checkOverlap = false) {
    runtime = capture('start');
    if (checkOverlap) {
      await waitFor(() => runtime.output().includes('Daily development startup claimed.'), 'runtime ownership');
      const contender = capture('start');
      assert.equal(await contender.closed, 1);
      assert.match(contender.output(), /control port .* occupied/);
    }
    await waitFor(() => {
      assert.equal(runtime.child.exitCode, null, runtime.output());
      return runtime.output().includes(readiness);
    }, 'daily runtime readiness');
  }
  async function stop() {
    if (!runtime || runtime.child.exitCode !== null) return;
    const request = capture('stop');
    assert.equal(await request.closed, 0, request.output());
    await waitFor(() => runtime.child.exitCode !== null, 'daily runtime exit');
    assert.equal(await runtime.closed, 0, runtime.output());
  }
  t.after(stop);

  await start(true);
  const retained = await browser.newPage();
  let retainedLoads = 0;
  let retainedHmrConnections = 0;
  retained.on('request', request => { if (request.isNavigationRequest() && request.frame() === retained.mainFrame()) retainedLoads++; });
  retained.on('websocket', socket => { if (new URL(socket.url()).pathname === '/_next/hmr') retainedHmrConnections++; });
  await retained.goto(origin);
  await retained.getByRole('link', { name: 'Open workspace' }).waitFor();
  await waitFor(() => retainedHmrConnections > 0, 'initial HMR connection');
  await observeIdle(retained);

  const source = await readFile(home, 'utf8');
  const edited = source.replace('Open workspace</Link>', 'Open workspace (HMR probe)</Link>');
  assert.notEqual(edited, source);
  try {
    const document = await retained.evaluate(() => performance.timeOrigin);
    await writeFile(home, edited);
    await retained.getByRole('link', { name: 'Open workspace (HMR probe)' }).waitFor();
    assert.equal(await retained.evaluate(() => performance.timeOrigin), document, 'source edit required a full reload');
  } finally {
    assert.equal(await readFile(home, 'utf8'), edited, 'homepage changed during the HMR probe');
    await writeFile(home, source);
  }
  await retained.getByRole('link', { name: 'Open workspace', exact: true }).waitFor();

  for (let restart = 0; restart < 4; restart++) {
    const previousConnections = retainedHmrConnections;
    const previousLoads = retainedLoads;
    await stop();
    await start();
    const fresh = await browser.newPage();
    let freshLoads = 0;
    fresh.on('request', request => { if (request.isNavigationRequest() && request.frame() === fresh.mainFrame()) freshLoads++; });
    await fresh.goto(origin);
    await fresh.getByRole('link', { name: 'Open workspace' }).waitFor();
    await waitFor(() => retainedHmrConnections > previousConnections, 'retained tab HMR reconnect');
    await observeIdle(fresh);
    await observeIdle(retained);
    assert.equal(freshLoads, 1);
    assert.ok(retainedLoads - previousLoads <= 1, 'retained tab repeatedly reloaded after restart');
    await fresh.close();
  }
  const routeRequest = retained.waitForRequest(request => new URL(request.url()).pathname === '/app');
  await retained.getByRole('link', { name: 'Open workspace', exact: true }).click();
  assert.equal((await routeRequest).headers()['rsc'], '1', 'workspace link must use the App Router');
  await retained.waitForURL(url => url.origin === origin && url.pathname.startsWith('/sign-in'));
  await observeIdle(retained);
});
