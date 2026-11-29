import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clerkPublishableKey, secretScanConfig } from '../scripts/security/prepare-web-secret-scan.mjs';

const fixtureKey = 'pk_test_' + Buffer.from('fixture.clerk.accounts.dev$').toString('base64url');

test('only a validated public development Clerk key can shape the scanner rule', () => {
  const inspect = () => JSON.stringify([{ Config: { Env: [`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${fixtureKey}`] } }]);
  assert.equal(clerkPublishableKey('fixture', inspect), fixtureKey);
  assert.match(secretScanConfig(fixtureKey), /clerk-secret-key/);
  for (const value of ['pk_live_' + 'a'.repeat(36), 'pk_test_bad',
    'pk_test_' + Buffer.from('production.example$').toString('base64url')]) {
    assert.throws(() => clerkPublishableKey('fixture', () => JSON.stringify([
      { Config: { Env: [`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${value}`] } }
    ])));
  }
});

test('pinned Trivy still detects unrelated Stripe and Clerk secrets', { skip: !process.argv.includes('--live') }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'fl-web-scan-'));
  try {
    const fixture = join(directory, 'fixture');
    const config = join(directory, 'secret.yaml');
    writeFileSync(fixture, [fixtureKey, 'pk_test_' + 'a'.repeat(32),
      'pk_live_' + 'd'.repeat(32), 'sk_test_' + 'b'.repeat(32),
      'sk_live_' + 'e'.repeat(32), 'ghp_' + 'c'.repeat(36)].join('\n'));
    writeFileSync(config, secretScanConfig(fixtureKey));
    const path = directory.replaceAll('\\', '/');
    execFileSync('docker', ['run', '--rm', '-v', `${path}:/fixture`,
      'aquasec/trivy:0.70.0@sha256:be1190afcb28352bfddc4ddeb71470835d16462af68d310f9f4bca710961a41e',
      'fs', '--scanners', 'secret', '--secret-config', '/fixture/secret.yaml',
      '--format', 'json', '--output', '/fixture/report.json', '/fixture/fixture'],
    { stdio: 'ignore', timeout: 120_000 });
    const scan = JSON.parse(readFileSync(join(directory, 'report.json')));
    const rules = scan.Results.flatMap(result => (result.Secrets ?? []).map(secret => secret.RuleID));
    assert.deepEqual(new Set(rules), new Set(['stripe-publishable-token', 'stripe-secret-token',
      'clerk-secret-key', 'github-pat']));
    assert.equal(rules.filter(rule => rule === 'stripe-publishable-token').length, 2);
    const stripe = scan.Results.flatMap(result => result.Secrets ?? [])
      .filter(secret => secret.RuleID === 'stripe-publishable-token');
    assert.deepEqual(stripe.map(secret => secret.StartLine).sort(), [2, 3],
      'Only the distinct Stripe fixtures may be reported');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
