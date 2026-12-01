import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';

test('failed web scans preserve their exit status and remove private scanner scratch files', async t => {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const cache = resolve('.cache');
  await mkdir(cache, { recursive: true });
  const fixture = await mkdtemp(join(cache, 'release-cleanup-test-'));
  t.after(async () => {
    assert.ok(fixture.startsWith(cache + sep));
    await rm(fixture, { recursive: true, force: true });
  });
  await Promise.all(['bin', 'tmp', 'release'].map(name => mkdir(join(fixture, name))));
  await writeFile(join(fixture, 'scan-staging-web.sh'),
    (await readFile('scripts/security/scan-staging-web.sh', 'utf8')).replaceAll('\r\n', '\n'));
  // Stub only external tools. The real script must propagate the failed scan
  // and execute its EXIT trap; no Docker daemon or registry is contacted.
  await writeFile(join(fixture, 'bin/node'), `#!/bin/sh
set -eu
test "$1" = scripts/security/prepare-web-secret-scan.mjs
printf 'rules: []\\n' > "$3"
printf '%s' "$3" > "$CONFIG_TRACE"
`, { mode: 0o755 });
  await writeFile(join(fixture, 'bin/docker'), `#!/bin/sh
set -eu
test "$1" = run
test -f "$TMPDIR"/tmp.*/web-secret-config.yaml
exit 57
`, { mode: 0o755 });
  const result = spawnSync(bash, ['-c',
    'export PATH="$PWD/bin:$PATH" TMPDIR="$PWD/tmp" CONFIG_TRACE="$PWD/config-trace"; bash scan-staging-web.sh fixture-image'],
  { cwd: fixture, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 57, result.stderr);
  assert.match(await readFile(join(fixture, 'config-trace'), 'utf8'), /web-secret-config\.yaml$/);
  assert.deepEqual(await readdir(join(fixture, 'tmp')), []);
});
