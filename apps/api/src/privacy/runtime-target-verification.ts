// Live resource verification shared by operational and signed admission.
// Callers retain authorization policy: purpose, account scope, expiry and any
// requirement to pin an exact inventory. No successful observation is cached.
import type { Pool } from 'pg';
import { z } from 'zod';
import type { createSuppressionLedger } from '../security/suppression-ledger.js';

export const databaseIdentitySchema = z.string().regex(/^[1-9][0-9]{0,19}:[1-9][0-9]{0,9}$/);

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
  const identities = await Promise.all(primaries.map(readPrimaryIdentity));
  if (identities.some(identity => identity !== expected.primaryTarget)) throw new Error('Primary identity changed');
  const snapshot = await authority.runtimeSnapshot();
  if (snapshot.authorityIdentity !== expected.authorityIdentity || snapshot.namespace !== expected.namespace ||
    snapshot.epoch !== expected.epoch || !sameSubjectVersions(snapshot.subjectVersions, expected.subjectVersions)) {
    throw new Error('Authority state changed');
  }
  return snapshot;
}
