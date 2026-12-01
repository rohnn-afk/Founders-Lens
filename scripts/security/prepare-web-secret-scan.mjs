import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function clerkPublishableKey(image, inspect = execFileSync) {
  const [details] = JSON.parse(inspect('docker', ['image', 'inspect', image], { encoding: 'utf8' }));
  const values = details?.Config?.Env?.filter(value => value.startsWith('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=')) ?? [];
  if (values.length !== 1) throw new Error('Web image must contain exactly one public Clerk key');
  const key = values[0].slice('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY='.length);
  if (!/^pk_test_[A-Za-z0-9_-]+$/.test(key)) throw new Error('Web image must use a Clerk development publishable key');
  const encoded = key.slice('pk_test_'.length);
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
  if (Buffer.from(decoded).toString('base64url') !== encoded ||
    !/^[a-z0-9.-]+\.clerk\.accounts\.dev\$$/.test(decoded)) {
    throw new Error('Web image Clerk key does not encode a development Frontend API origin');
  }
  return key;
}

export function secretScanConfig(key) {
  // Trivy 0.70's Stripe rule matches at most 32 characters after pk_test_,
  // so its match is a prefix of a longer Clerk key. The image scanner applies
  // allow rules to surrounding source text; anchors work for fs but not image.
  // Keep every built-in rule enabled.
  const detectedPrefix = /^pk_test_[A-Za-z0-9]{10,32}/.exec(key)?.[0];
  if (!detectedPrefix) throw new Error('Clerk key is incompatible with the pinned scanner rule');
  return `rules:\n  - id: clerk-secret-key\n    category: Clerk\n    title: Clerk secret key\n    severity: CRITICAL\n    regex: '(?P<secret>sk_(test|live)_[A-Za-z0-9_-]{20,})'\n    secret-group-name: secret\n    keywords: [sk_test_, sk_live_]\nallow-rules:\n  - id: public-clerk-development-publishable-key\n    description: Known public Clerk key prefix misclassified by the Stripe rule\n    regex: '${detectedPrefix}'\n`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [image, output] = process.argv.slice(2);
  if (!image || !output) throw new Error('Expected web image and private scan configuration path');
  writeFileSync(output, secretScanConfig(clerkPublishableKey(image)), { mode: 0o600 });
}
