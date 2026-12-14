import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import { lockWorkspaceAccount } from '../persistence/workspace-transaction.js';
import type { RuntimeRecoveryDecision } from '../privacy/runtime-recovery-clearance.js';
import { PrismaAuthorization } from '../security/authorization.js';
import { SecurityError } from '../security/errors.js';
import type { Principal } from '../security/principal.js';
import { suppressionWindow, type SuppressionAuthority } from '../security/suppression-authority.js';
import { idempotencyKey, input, WorkspaceError } from '../workspace/contracts.js';
import { lockIdea } from '../workspace/repository.js';
import { projectResearchJob, researchDispatch, researchJobSelect, researchProfile, researchRequest, type ResearchRequest } from './contracts.js';
import { verifyResearchApiConnection } from './connection.js';

type ResearchIntent = { kind: 'manual'; request: ResearchRequest }
  | { kind: 'automatic'; request: ResearchRequest; conversationId: string; triggerMessageId: string };
type AdmissionDecision = Pick<RuntimeRecoveryDecision, 'primaryTarget' | 'expiresAt'>;
const active = ['QUEUED', 'RUNNING'] as const;
const dayMs = 24 * 60 * 60_000;
const hash = (value: readonly unknown[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function normalize(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

async function requireAutomaticConsent(tx: Prisma.TransactionClient, ideaId: string,
  intent: Extract<ResearchIntent, { kind: 'automatic' }>) {
  const trigger = await tx.message.findFirst({ where: { id: intent.triggerMessageId, ideaId,
    conversationId: intent.conversationId, role: 'USER', conversation: { ideaId, status: 'ACTIVE', proactiveResearch: true } },
  select: { id: true } });
  if (!trigger) throw new WorkspaceError(409, 'AUTOMATIC_RESEARCH_UNAVAILABLE');
}

async function enforceCapacity(tx: Prisma.TransactionClient, accountId: string, now: Date) {
  const dayStart = new Date(Math.floor(now.getTime() / dayMs) * dayMs);
  const base = { accountId, operationType: researchProfile.operation, unit: researchProfile.unit,
    provider: researchProfile.provider };
  const reserved = await tx.usageLedger.aggregate({ where: { ...base, reservationState: 'RESERVED' },
    _sum: { reservedUnits: true } });
  const settled = await tx.usageLedger.aggregate({ where: { ...base, reservationState: 'SETTLED', occurredAt: { gte: dayStart } },
    _sum: { measuredUnits: true } });
  if ((reserved._sum.reservedUnits?.toNumber() ?? 0) + (settled._sum.measuredUnits?.toNumber() ?? 0)
    + researchProfile.reservedUnits > researchProfile.dailyLimit) throw new WorkspaceError(429, 'RESEARCH_LIMIT_REACHED');
}

export function createResearchAdmission(client: PrismaClient, authority: SuppressionAuthority,
  verifyDecision: () => Promise<AdmissionDecision>, requireRuntime = false) {
  return async (principal: Principal, ideaId: string, key: string, intent: ResearchIntent) => {
    const request = input(researchRequest, intent.request);
    const question = normalize(request.question);
    const geography = request.geography === undefined ? null : normalize(request.geography) || null;
    const equivalent = hash([1, question, geography]);
    const fingerprint = hash([1, intent.kind, question, geography, ...(intent.kind === 'automatic'
      ? [intent.conversationId, intent.triggerMessageId] : [])]);
    const scope = { accountId: principal.localUserId, operationType: 'RESEARCH_ADMISSION', targetScope: ideaId,
      key: input(idempotencyKey, key) };
    const window = suppressionWindow(authority);
    const decision = await verifyDecision();
    await new PrismaAuthorization(client, window.authority).idea(principal, ideaId);
    const deadline = Math.min(decision.expiresAt, window.deadline());
    try {
      const job = await client.$transaction(async tx => {
        await lockWorkspaceAccount(tx, principal);
        await lockIdea(tx, principal, ideaId, 'write');
        const now = await verifyResearchApiConnection(tx, decision.primaryTarget, deadline);
        const previous = await tx.idempotencyRecord.findUnique({ where: { accountId_operationType_targetScope_key: scope },
          select: { id: true, algorithmVersion: true, requestFingerprint: true, responseRef: true,
            responseStatus: true, status: true, expiresAt: true } });
        if (previous && previous.expiresAt > now) {
          if (previous.requestFingerprint !== fingerprint) throw new WorkspaceError(409, 'IDEMPOTENCY_KEY_REUSED');
          const ref = researchDispatch.safeParse(previous.responseRef);
          if (!ref.success || previous.algorithmVersion !== 1 || previous.responseStatus !== 202 || previous.status !== 'SUCCEEDED') {
            throw new SecurityError('DEPENDENCY_UNAVAILABLE');
          }
          const existing = await tx.researchJob.findFirst({ where: { id: ref.data.jobId, ideaId }, select: researchJobSelect });
          if (!existing) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
          await verifyResearchApiConnection(tx, decision.primaryTarget, deadline);
          return existing;
        }
        if (intent.kind === 'automatic') await requireAutomaticConsent(tx, ideaId, intent);
        const duplicate = await tx.researchJob.findFirst({ where: { ideaId, status: { in: [...active] },
          dedupeKey: { startsWith: equivalent + ':' } }, select: researchJobSelect });
        if (!duplicate && requireRuntime) {
          const [row] = await tx.$queryRaw<{ ready: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a USING (pid)
            WHERE l.locktype='advisory' AND l.classid=74024 AND l.objid=1 AND l.objsubid=2 AND l.granted
              AND a.datname=current_database() AND a.usename='fl_research_worker') AS ready`;
          if (!row?.ready) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
        }
        const accepted = duplicate ?? await createJob(tx, ideaId, principal.localUserId, intent, question, geography, equivalent, now);
        const receipt = { algorithmVersion: 1, requestFingerprint: fingerprint, status: 'SUCCEEDED', responseStatus: 202,
          responseRef: { jobId: accepted.id, version: 1 }, expiresAt: new Date(now.getTime() + researchProfile.keyLifetimeMs) };
        if (previous) await tx.idempotencyRecord.update({ where: { id: previous.id }, data: receipt, select: { id: true } });
        else await tx.$executeRaw`
          INSERT INTO public."IdempotencyRecord" (
            id, "accountId", "operationType", "targetScope", key, "algorithmVersion", "requestFingerprint",
            "responseStatus", "responseRef", status, "expiresAt", "createdAt"
          ) VALUES (${randomUUID()}::uuid, ${scope.accountId}::uuid, ${scope.operationType}, ${scope.targetScope},
            ${scope.key}, ${receipt.algorithmVersion}, ${fingerprint}, 202, ${JSON.stringify(receipt.responseRef)}::jsonb,
            'SUCCEEDED', ${receipt.expiresAt}, ${now})`;
        await verifyResearchApiConnection(tx, decision.primaryTarget, deadline);
        return accepted;
      });
      window.requireFresh();
      await verifyDecision();
      return projectResearchJob(job);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError) {
        throw new SecurityError('DEPENDENCY_UNAVAILABLE');
      }
      throw error;
    }
  };
}

async function createJob(tx: Prisma.TransactionClient, ideaId: string, accountId: string, intent: ResearchIntent,
  question: string, geography: string | null, equivalent: string, now: Date) {
  await enforceCapacity(tx, accountId, now);
  const id = randomUUID();
  // The locked idea serializes prefix lookup and creation. The suffix allows a repeat after terminal completion.
  const trigger = intent.kind === 'automatic' ? intent.triggerMessageId : null;
  const budget = JSON.stringify({ profile: researchProfile.provider, geography });
  const deadline = new Date(now.getTime() + researchProfile.deadlineMs);
  const [job] = await tx.$queryRaw<Prisma.ResearchJobGetPayload<{ select: typeof researchJobSelect }>[]>(Prisma.sql`
    INSERT INTO public."ResearchJob" (id,"ideaId","triggerMessageId",query,"dedupeKey",budget,"deadlineAt","createdAt")
    VALUES (${id}::uuid,${ideaId}::uuid,${trigger}::uuid,${question},${equivalent + ':' + id},${budget}::jsonb,${deadline},${now})
    RETURNING id,"ideaId",status::text AS status,"createdAt",query,budget,"errorCode"`);
  if (!job) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
  await tx.$executeRaw`
    INSERT INTO public."UsageLedger"
      (id,"accountId","operationType",provider,"reservationId","reservedUnits","measuredUnits",unit,"reconciliationKey","occurredAt")
    VALUES (${randomUUID()}::uuid,${accountId}::uuid,${researchProfile.operation},${researchProfile.provider},${id}::uuid,
      ${researchProfile.reservedUnits},0,${researchProfile.unit},${'research-v1:' + id},${now})`;
  await tx.$executeRaw`
    INSERT INTO public."OutboxEvent" (id,kind,"aggregateType","aggregateId",payload,"createdAt","nextAttemptAt")
    VALUES (${randomUUID()}::uuid,${researchProfile.event},${researchProfile.aggregate},${id}::uuid,
      ${JSON.stringify({ jobId: id, version: 1 })}::jsonb,${now},${now})`;
  return job;
}
