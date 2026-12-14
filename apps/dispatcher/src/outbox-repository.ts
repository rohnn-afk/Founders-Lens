// PostgreSQL adapter for the transactional outbox. It leases committed intents
// and fences delivery bookkeeping. Broker calls belong to the coordinator.
import type { Pool } from 'pg';
import { isUuid, policy } from './config.js';

export type Event = {
  id: string; kind: string; aggregateType: string; aggregateId: string;
  payload: unknown; claimEpoch: number; dispatchAttempts: number;
};
export type Scope = {
  accountId: string; ideaId: string; conversationId: string | null; instanceId: string;
  subjectKey: string; subjectKeyVersion: number; remainingMs: number;
};
export type Failure = 'INVALID_EVENT' | 'INELIGIBLE' | 'SUPPRESSION_UNAVAILABLE' |
  'BROKER_UNCERTAIN' | 'BROKER_MISMATCH' | 'DISPATCH_EXHAUSTED';
const eventFields = 'id, kind, "aggregateType", "aggregateId", payload, "claimEpoch", "dispatchAttempts"';
const due = `(("status" = 'PENDING' AND "nextAttemptAt" <= statement_timestamp())
 OR ("status" = 'CLAIMED' AND "leaseUntil" <= statement_timestamp()))`;
const fenced = `id = $1 AND status = 'CLAIMED' AND "claimEpoch" = $2 AND "leaseUntil" > clock_timestamp()`;
const deadline = (alias: string) => `${alias}."createdAt" + interval '${policy.windowMs} milliseconds' > clock_timestamp()`;
const lifecycleGuard = `AND i.status='ACTIVE' AND a.status='ACTIVE'
  AND NOT EXISTS (SELECT 1 FROM "IdentityTombstone" t WHERE t."clerkInstanceId"=a."clerkInstanceId"
    AND t."subjectKey"=a."subjectKey" AND t."subjectKeyVersion"=a."subjectKeyVersion")
  AND NOT EXISTS (SELECT 1 FROM "DataOperation" d WHERE d."clerkInstanceId"=a."clerkInstanceId"
    AND d.kind='DELETE_ACCOUNT' AND d."ownerSubjectKey"=a."subjectKey" AND d."subjectKeyVersion"=a."subjectKeyVersion")
  AND NOT EXISTS (SELECT 1 FROM "DataOperation" d WHERE d.kind='DELETE_IDEA' AND d."ideaId"=i.id)`;
const generationLifecycle = `FROM "GenerationAttempt" g JOIN "Conversation" c ON c.id=g."conversationId"
  JOIN "Idea" i ON i.id=c."ideaId" JOIN "UserAccount" a ON a.id=i."ownerId"
  WHERE g.id=e."aggregateId" AND g.status='PENDING' AND c.status='ACTIVE'
  AND g."deadlineAt">clock_timestamp() ${lifecycleGuard}`;
const researchLifecycle = `FROM "ResearchJob" g JOIN "Idea" i ON i.id=g."ideaId"
  JOIN "UserAccount" a ON a.id=i."ownerId"
  WHERE g.id=e."aggregateId" AND g.status='QUEUED' AND g."deadlineAt">clock_timestamp()
  AND g.budget->>'profile'='synthetic-search-v1' ${lifecycleGuard}`;

type Selection = readonly string[] | { accountId: string; conversationId?: string };
const isFixtureSelection = (value: Selection): value is readonly string[] => Array.isArray(value);

/** Restrict local discovery before taking any outbox leases. */
export function outboxRepository(pool: Pool, selection: Selection, domain: 'generation' | 'research' = 'generation') {
  const research = domain === 'research';
  const lifecycle = research ? researchLifecycle : generationLifecycle;
  const aggregateTable = research ? '"ResearchJob"' : '"GenerationAttempt"';
  const outboxTable = research ? 'm07_research.dispatch_outbox' : '"OutboxEvent"';
  const fixture = isFixtureSelection(selection);
  const ids = fixture ? [...selection] : [];
  if (fixture ? !ids.length || !ids.every(isUuid) || new Set(ids).size !== ids.length :
    !isUuid(selection.accountId) || (selection.conversationId !== undefined && !isUuid(selection.conversationId))) {
    throw new Error('Invalid outbox selection');
  }
  const filters = fixture ? [ids] : research ? [selection.accountId] : [selection.accountId, selection.conversationId ?? null];
  const selectScope = fixture ? 'e.id=ANY($1::uuid[])' : research ? `e.kind='research.requested'
    AND e."aggregateType"='research-job' AND EXISTS (SELECT 1 FROM "ResearchJob" j
      JOIN "Idea" i ON i.id=j."ideaId" WHERE j.id=e."aggregateId" AND i."ownerId"=$1::uuid)` : `e.kind='p9.generation.requested'
    AND e."aggregateType"='GenerationAttempt' AND EXISTS (
      SELECT 1 FROM "GenerationAttempt" g JOIN "Conversation" c ON c.id=g."conversationId"
      JOIN "Idea" i ON i.id=c."ideaId"
      WHERE g.id=e."aggregateId" AND ($2::uuid IS NULL OR c.id=$2::uuid) AND i."ownerId"=$1::uuid)`;
  function allowed(id: string) {
    if (!isUuid(id) || (fixture && !ids.includes(id))) throw new Error('Unknown outbox event');
  }

  return {
    assertFixtures(requested: readonly string[]) { requested.forEach(allowed); },
    /** Discover only scoped published jobs still eligible for delivery. */
    async publishedCandidates() {
      const { rows } = await pool.query<{ id: string }>(`SELECT e.id FROM ${outboxTable} e
        WHERE ${selectScope} AND e.status='PUBLISHED' AND e."dispatchAttempts"<${policy.attempts}
          AND ${deadline('e')} AND EXISTS (SELECT 1 ${lifecycle})
        ORDER BY e."createdAt", e.id LIMIT ${policy.batch}`, filters);
      return rows.map(row => row.id);
    },
    async claim() {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // SKIP LOCKED lets other dispatchers take different rows. A lease
        // recovers claims abandoned after commit, and every claim costs an attempt.
        const selected = await client.query<{ id: string }>(`SELECT id FROM ${outboxTable} e
          WHERE ${selectScope} AND ${due}
          ORDER BY "nextAttemptAt", id LIMIT ${policy.batch} FOR UPDATE SKIP LOCKED`, filters);
        const selectedIds = selected.rows.map(row => row.id);
        const exhausted = await client.query<{ id: string }>(`UPDATE ${outboxTable} e
          SET status='FAILED', "leaseUntil"=NULL, "lastErrorCode"='DISPATCH_EXHAUSTED'
          WHERE id=ANY($1::uuid[]) AND ("dispatchAttempts">=$2 OR NOT (${deadline('e')})
            OR EXISTS (SELECT 1 FROM ${aggregateTable} g WHERE g.id=e."aggregateId" AND g."deadlineAt"<=clock_timestamp()))
          RETURNING id`, [selectedIds, policy.attempts]);
        const events = await client.query<Event>(`UPDATE ${outboxTable}
          SET status='CLAIMED', "claimEpoch"="claimEpoch"+1, "dispatchAttempts"="dispatchAttempts"+1,
            "leaseUntil"=clock_timestamp()+interval '${policy.leaseMs} milliseconds'
          WHERE id=ANY($1::uuid[]) AND status<>'FAILED' RETURNING ${eventFields}`, [selectedIds]);
        await client.query('COMMIT');
        return { events: events.rows, exhausted: exhausted.rows.map(row => row.id) };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async published(id: string) {
      allowed(id);
      const result = await pool.query<Event>(`SELECT ${eventFields} FROM ${outboxTable}
        WHERE id=$1 AND status='PUBLISHED' AND "dispatchAttempts"<$2`, [id, policy.attempts]);
      return result.rows[0];
    },
    async scope(event: Event, published = false) {
      allowed(event.id);
      const result = await pool.query<Scope>(`SELECT a.id AS "accountId", i.id AS "ideaId", eligible.conversation AS "conversationId",
        a."clerkInstanceId" AS "instanceId", a."subjectKey", a."subjectKeyVersion",
        floor(extract(epoch FROM (least(eligible.deadline,
          e."createdAt"+interval '${policy.windowMs} milliseconds',
          CASE WHEN NOT $3::boolean THEN e."leaseUntil" END) - clock_timestamp())) * 1000)::int AS "remainingMs"
        FROM ${outboxTable} e JOIN LATERAL (SELECT g."deadlineAt" AS deadline, ${research ? 'NULL::uuid' : 'c.id'} AS conversation, i.id AS idea, a.id AS account
          ${lifecycle}) eligible ON true
        JOIN "Idea" i ON i.id=eligible.idea
        JOIN "UserAccount" a ON a.id=eligible.account
        WHERE e.id=$1 AND e."claimEpoch"=$2 AND ${deadline('e')} AND
          CASE WHEN $3::boolean THEN e.status='PUBLISHED'
            ELSE e.status='CLAIMED' AND e."leaseUntil">clock_timestamp() END`,
      [event.id, event.claimEpoch, published]);
      return result.rows[0];
    },
    async reclaimPublished(event: Event) {
      allowed(event.id);
      const result = await pool.query<Event>(`UPDATE ${outboxTable} e
        SET status='CLAIMED', "claimEpoch"="claimEpoch"+1, "dispatchAttempts"="dispatchAttempts"+1,
          "leaseUntil"=clock_timestamp()+interval '${policy.leaseMs} milliseconds'
        WHERE id=$1 AND "claimEpoch"=$2 AND status='PUBLISHED' AND "dispatchAttempts"<$3
          AND ${deadline('e')} AND EXISTS (SELECT 1 ${lifecycle})
        RETURNING ${eventFields}`, [event.id, event.claimEpoch, policy.attempts]);
      return result.rows[0];
    },
    async acknowledge(event: Event) {
      allowed(event.id);
      // A delayed broker acknowledgement cannot overwrite a newer claimant.
      const result = await pool.query(`UPDATE ${outboxTable} SET status='PUBLISHED', "publishedAt"=clock_timestamp(),
        "leaseUntil"=NULL, "lastErrorCode"=NULL WHERE ${fenced}`, [event.id, event.claimEpoch]);
      return result.rowCount === 1;
    },
    async fail(event: Event, code: Failure, delayMs: number, terminal = false) {
      allowed(event.id);
      // Keep poisoned or exhausted events for inspection instead of deleting intent.
      const result = await pool.query<{ status: 'FAILED' | 'PENDING' }>(`UPDATE ${outboxTable} e
        SET status=CASE WHEN $3::boolean OR "dispatchAttempts">=$4
          OR "createdAt"+interval '${policy.windowMs} milliseconds'<=clock_timestamp()+$5::int*interval '1 millisecond'
          OR EXISTS (SELECT 1 FROM ${aggregateTable} g WHERE g.id=e."aggregateId"
            AND g."deadlineAt"<=clock_timestamp()+$5::int*interval '1 millisecond')
          THEN 'FAILED'::"OutboxStatus" ELSE 'PENDING'::"OutboxStatus" END,
        "lastErrorCode"=$6, "leaseUntil"=NULL, "nextAttemptAt"=clock_timestamp()+$5::int*interval '1 millisecond'
        WHERE ${fenced} RETURNING status`, [event.id, event.claimEpoch, terminal, policy.attempts, delayMs, code]);
      return result.rows[0]?.status;
    }
  };
}
export type OutboxRepository = ReturnType<typeof outboxRepository>;
