// Live resource verification shared by operational and signed admission.
// Callers retain authorization policy: purpose, account scope, expiry and any
// requirement to pin an exact inventory. No successful observation is cached.
import type { Pool } from 'pg';
import { z } from 'zod';
import type { createSuppressionLedger } from '../security/suppression-ledger.js';

export const databaseIdentitySchema = z.string().regex(/^[1-9][0-9]{0,19}:[1-9][0-9]{0,9}$/);

type Check = 'primary_identity' | 'authority_snapshot';
type Outcome = 'transient_connection' | 'verification_failed' | 'identity_mismatch';

export class RuntimeTargetError extends Error {
  constructor(readonly check: Check, readonly outcome: Outcome) {
    super('Runtime target verification failed');
  }
}

const transientCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', '08001', '08006', '57P03']);
const driverTimeouts = new Set(['Query read timeout', 'Connection terminated due to connection timeout', 'timeout exceeded when trying to connect']);

function observationFailed(check: Check, error: unknown): RuntimeTargetError {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  const transient = (typeof code === 'string' && transientCodes.has(code)) ||
    (error instanceof Error && driverTimeouts.has(error.message));
  return new RuntimeTargetError(check, transient ? 'transient_connection' : 'verification_failed');
}

export function sameSubjectVersions(actual: readonly number[], expected: readonly number[]): boolean {
  return actual.length === expected.length && actual.every((version, index) => version === expected[index]);
}

/** Control identity comes from PostgreSQL, never a restored application row. */
async function readPrimaryIdentity(pool: Pool): Promise<string> {
  const query = {
    text: `SELECT system_identifier::text || ':' || d.oid::text AS identity
      FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`,
    query_timeout: 1500
  };
  const { rows } = await pool.query<{ identity: string }>(query);
  return databaseIdentitySchema.parse(rows[0]?.identity);
}

/** The authority adapter authenticates inventory and rejects recovery freezes. */
export async function verifyRuntimeTarget(primaries: readonly Pool[],
  authority: Pick<ReturnType<typeof createSuppressionLedger>, 'runtimeSnapshot'>,
  expected: { readonly primaryTarget: string; readonly authorityIdentity: string;
    readonly namespace: string; readonly epoch: string; readonly subjectVersions: readonly number[] }) {
  if (!primaries.length) throw new Error('Primary verification requires a connection');
  // Drain all started reads before a startup caller can attempt verification again.
  const identities = await Promise.allSettled(primaries.map(readPrimaryIdentity));
  const failures = identities.flatMap(result => result.status === 'rejected'
    ? [observationFailed('primary_identity', result.reason)]
    : result.value !== expected.primaryTarget ? [new RuntimeTargetError('primary_identity', 'identity_mismatch')] : []);
  const failure = failures.find(error => error.outcome !== 'transient_connection') ?? failures[0];
  if (failure) throw failure;
  const snapshot = await authority.runtimeSnapshot().catch(error => { throw observationFailed('authority_snapshot', error); });
  if (snapshot.authorityIdentity !== expected.authorityIdentity || snapshot.namespace !== expected.namespace ||
    snapshot.epoch !== expected.epoch || !sameSubjectVersions(snapshot.subjectVersions, expected.subjectVersions)) {
    throw new RuntimeTargetError('authority_snapshot', 'identity_mismatch');
  }
  return snapshot;
}
