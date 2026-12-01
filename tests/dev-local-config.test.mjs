import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDevConfig } from '../scripts/development/local-config.mjs';
import { startDaily } from '../scripts/development/docker-projects.mjs';

test('daily configuration rejects hosted, production and public-demo activation before reading credentials', async () => {
  for (const environment of [{ NODE_ENV: 'production' }, { FL_DEPLOYMENT: 'staging' },
    { FL_PUBLIC_DEMO: 'true' }]) {
    await assert.rejects(loadDevConfig(environment), /requires a local process/);
  }
});

test('Compose start refuses missing operator credentials before touching containers', () => {
  assert.throws(() => startDaily({}), /credentials unavailable/);
});
