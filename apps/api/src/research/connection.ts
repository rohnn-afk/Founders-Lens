import type { Prisma } from '../generated/prisma/client.js';
import { SecurityError } from '../security/errors.js';

export async function verifyResearchApiConnection(tx: Prisma.TransactionClient, target: string, deadline: number) {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AS now FROM pg_catalog.pg_control_system() c, pg_catalog.pg_database d
    WHERE d.datname = current_database() AND session_user = 'fl_research_admission'
      AND (c.system_identifier::text || ':' || d.oid::text) = ${target}
      AND clock_timestamp() < to_timestamp(${deadline}::double precision / 1000)`;
  if (!row) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
  return row.now;
}
