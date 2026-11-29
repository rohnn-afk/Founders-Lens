import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { watchBackend } from '../scripts/development/backend-watch.mjs';

async function until(check, description) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail('Timed out: ' + description);
}

test('compiler watch restarts the process group after valid edits, retains it on errors, and closes through IPC',
  { timeout: 90_000 }, async t => {
    await mkdir('.cache', { recursive: true });
    const root = await mkdtemp(resolve('.cache/backend-watch-'));
    const shutdowns = join(root, 'shutdowns.log');
    let backend;
    t.after(async () => {
      await backend?.close();
      // The target is the exact temporary workspace directory created above.
      await rm(root, { recursive: true, force: true });
    });
    const source = version => `import { appendFileSync } from 'node:fs';
const version: number = ${version};
process.send?.({ type: 'ready', version });
process.on('message', (message: unknown) => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
    appendFileSync(${JSON.stringify(shutdowns)}, process.pid + '\\n');
    process.disconnect();
  }
});
`;
    const projects = [];
    for (const name of ['api', 'worker']) {
      const directory = join(root, name);
      await mkdir(directory);
      await writeFile(join(directory, 'main.ts'), source(1));
      const config = join(directory, 'tsconfig.json');
      await writeFile(config, JSON.stringify({ compilerOptions: { target: 'ES2024', module: 'NodeNext',
        strict: true, skipLibCheck: true, noEmitOnError: true, outDir: 'dist', types: ['node'] }, files: ['main.ts'] }));
      projects.push({ config, entry: join(directory, 'dist/main.js'), env: process.env });
    }
    const reports = [];
    backend = watchBackend(projects, { runtimeFile: null, report: message => reports.push(message) });
    await backend.ready;
    const original = backend.pids();
    assert.equal(original.length, 2);
    await writeFile(join(root, 'api/main.ts'), source(2));
    await until(() => backend.pids().length === 2 && backend.pids().every(pid => !original.includes(pid)), 'group restart');
    await until(async () => (await readFile(shutdowns, 'utf8')).trim().split('\n').length === 2, 'graceful shutdown receipts');
    const restarted = backend.pids();
    for (const pid of original) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    await writeFile(join(root, 'worker/main.ts'), source('"type error"'));
    await until(() => reports.some(message => message.includes('not assignable')), 'compiler error');
    await delay(500);
    assert.deepEqual(backend.pids(), restarted);
    await writeFile(join(root, 'worker/main.ts'), source(3));
    await until(() => backend.pids().length === 2 && backend.pids().every(pid => !restarted.includes(pid)), 'corrected compilation restart');
    const final = backend.pids();
    await backend.close();
    await until(async () => (await readFile(shutdowns, 'utf8')).trim().split('\n').length === 6, 'final shutdown receipts');
    for (const pid of final) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.deepEqual(backend.pids(), []);
  });
