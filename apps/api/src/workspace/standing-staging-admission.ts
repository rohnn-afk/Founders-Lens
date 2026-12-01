import type { Pool } from 'pg';
import { z } from 'zod';
import { verifyRuntimeTarget } from '../privacy/runtime-target-verification.js';
import { SecurityError } from '../security/errors.js';
import type { createSuppressionLedger } from '../security/suppression-ledger.js';

// Changing the approved primary requires reviewed recovery evidence and a release.
const primaryIdentity = '7711730470614474440:24576';
const authorityIdentity = '7711490023970028889:16397';
const epoch = 'a115d5fa-0d57-465f-819d-d7515d798100';
const namespace = 'hmac-sha256-v1:1afb0b62b94a4c8783cf887df4d444f5fde9640f5b886459232080c990c19fa5';

export function standingStagingAdmission(env: NodeJS.ProcessEnv, origin: string) {
  if (env['FL_DEPLOYMENT'] !== 'staging' || env['NODE_ENV'] !== 'production' ||
    env['RENDER'] !== 'true' || env['FL_STAGING_PRIMARY_PROVIDER'] !== 'neon' ||
    env['FL_STAGING_ADMISSION'] !== 'standing-read-only' ||
    origin !== 'https://founders-lens-workspace-staging.onrender.com' ||
    env['FL_AUTHORITY_EPOCH'] !== epoch || env['FL_AUTHORITY_NAMESPACE'] !== namespace ||
    ['FL_STAGING_DECISION_SOURCE', 'FL_STAGING_IDEAS_DECISION', 'FL_STAGING_TRANSCRIPT_DECISION',
      'FL_DEV_LOCAL_POLICY'].some(name => name in env)) throw new Error('Invalid standing staging policy');
  const accounts = z.array(z.uuid()).min(1).max(16).parse(JSON.parse(env['FL_STAGING_ALLOWED_ACCOUNTS'] ?? 'null'));
  if (new Set(accounts).size !== accounts.length) throw new Error('Duplicate staging account');

  return {
    assertAccount(id: string) {
      if (!accounts.includes(id)) throw new SecurityError('ACCOUNT_UNAVAILABLE');
    },
    async verify(primary: Pool, conversations: Pool,
      authority: Pick<ReturnType<typeof createSuppressionLedger>, 'runtimeSnapshot'>) {
      try {
        await verifyRuntimeTarget([primary, conversations], authority, {
          primaryTarget: primaryIdentity, authorityIdentity, epoch, namespace, subjectVersions: [1]
        });
      } catch {
        throw new SecurityError('DEPENDENCY_UNAVAILABLE');
      }
    }
  };
}
