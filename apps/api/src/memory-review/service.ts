import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { lockWorkspaceAccount } from '../persistence/workspace-transaction.js';
import type { RuntimeRecoveryDecision } from '../privacy/runtime-recovery-clearance.js';
import { authorizeIdea } from '../security/authorization.js';
import { SecurityError } from '../security/errors.js';
import type { Principal } from '../security/principal.js';
import { suppressionWindow, type SuppressionAuthority } from '../security/suppression-authority.js';
import { etag, output, WorkspaceCursor, WorkspaceError } from '../workspace/contracts.js';
import { confirmed, proposal, proposalList, type ReviewDecision } from './contracts.js';

const proposalFields = { id: true, ideaId: true, sourceMessageId: true, targetMemoryId: true,
  expectedMemoryVersion: true, kind: true, candidate: true, version: true, status: true, createdAt: true } as const;
type ProposalRow = Prisma.MemoryProposalGetPayload<{ select: typeof proposalFields }>;
const ideaFields = { id: true, ownerId: true, status: true } as const;
const receiptRef = z.strictObject({ revisionId: z.uuid() });
const dismissedRef = z.strictObject({ proposalId: z.uuid(), version: z.number().int().positive() });
const unavailable = () => new SecurityError('DEPENDENCY_UNAVAILABLE');
const missing = () => new SecurityError('RESOURCE_NOT_FOUND');
const stale = (code = 'PRECONDITION_FAILED') => new WorkspaceError(412, code);
const content = z.object({ text: z.string() });
const pending = 'PROPOSED';
type Receipt = {
  requestFingerprint: string; algorithmVersion: number; status: string; responseStatus: number | null;
  responseRef: unknown; expiresAt: Date;
};

async function sourceFor(tx: Prisma.TransactionClient, row: ProposalRow): Promise<z.infer<typeof proposal>['source']> {
  const message = row.sourceMessageId === null ? null : await tx.message.findFirst({
    where: { id: row.sourceMessageId, ideaId: row.ideaId, role: { in: ['USER', 'ASSISTANT'] },
      conversation: { ideaId: row.ideaId, status: 'ACTIVE' } },
    select: { id: true, conversationId: true, role: true }
  });
  if (message && (message.role === 'USER' || message.role === 'ASSISTANT')) {
    return { availability: 'AVAILABLE', messageId: message.id, conversationId: message.conversationId,
      messageRole: message.role };
  }
  return { availability: row.sourceMessageId === null ? 'UNKNOWN' : 'UNAVAILABLE',
    messageId: null, conversationId: null, messageRole: null };
}

async function project(tx: Prisma.TransactionClient, row: ProposalRow) {
  return output(proposal, { id: row.id, ideaId: row.ideaId, kind: row.kind, status: row.status, version: row.version,
    proposedText: output(content, row.candidate).text, source: await sourceFor(tx, row) });
}

async function approvedRevision(tx: Prisma.TransactionClient, ideaId: string, revisionId: string) {
  const row = await tx.memoryRevision.findFirst({ where: { id: revisionId, memory: { ideaId } },
    select: { memoryId: true, version: true, content: true, memory: { select: { kind: true } } } });
  if (!row) throw unavailable();
  return output(confirmed, { id: row.memoryId, ideaId, kind: row.memory.kind, status: 'ACTIVE',
    version: row.version, text: output(content, row.content).text });
}

export function memoryReviewService(client: PrismaClient, authority: SuppressionAuthority, cursorSecret: Buffer,
  verify: () => Promise<RuntimeRecoveryDecision>) {
  const cursor = new WorkspaceCursor(cursorSecret);
  async function scoped<T>(principal: Principal, ideaId: string, write: boolean,
    run: (tx: Prisma.TransactionClient, fresh: () => Promise<void>) => Promise<T>): Promise<T> {
    try {
      const decision = await verify();
      if (decision.purpose !== 'founders-lens:local-workspace:memory-review') throw unavailable();
      const window = suppressionWindow(authority);
      const idea = await client.idea.findFirst({ where: { id: ideaId, ownerId: principal.localUserId }, select: ideaFields });
      await authorizeIdea(principal, idea, window.authority, write ? 'write' : 'read');
      const deadline = Math.min(decision.expiresAt, window.deadline());
      const result = await client.$transaction(async tx => {
        const [target] = await tx.$queryRaw<{ identity: string; login: string }[]>`
          SELECT system_identifier::text || ':' || d.oid::text AS identity, session_user::text AS login
          FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d WHERE d.datname=current_database()`;
        if (target?.identity !== decision.primaryTarget || target.login !== 'fl_memory_review') throw unavailable();
        const fresh = async () => {
          const [elapsed] = await tx.$queryRaw<{ expired: boolean }[]>`
            SELECT clock_timestamp() >= to_timestamp(${deadline}::double precision / 1000) AS expired`;
          if (elapsed?.expired !== false) throw unavailable();
        };
        await lockWorkspaceAccount(tx, principal);
        const [locked] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM "Idea" WHERE id=${ideaId}::uuid AND "ownerId"=${principal.localUserId}::uuid FOR UPDATE`;
        if (locked?.status !== 'ACTIVE' && (write || locked?.status !== 'ARCHIVED')) throw missing();
        const deletion = await tx.dataOperation.findFirst({ where: { ideaId, kind: 'DELETE_IDEA' }, select: { id: true } });
        if (deletion) throw missing();
        await fresh();
        const value = await run(tx, fresh);
        await fresh();
        return value;
      });
      window.requireFresh();
      if (Date.now() >= deadline) throw unavailable();
      return result;
    } catch (error) {
      if (error instanceof SecurityError || error instanceof WorkspaceError) throw error;
      throw unavailable();
    }
  }

  return {
    list(principal: Principal, ideaId: string, query: { limit?: number | undefined; cursor?: string | undefined }) {
      const scope = JSON.stringify(['memory-proposals', principal.localUserId, ideaId, pending]);
      const after = cursor.decode(scope, query.cursor);
      const limit = query.limit ?? 25;
      return scoped(principal, ideaId, false, async tx => {
        const rows = await tx.memoryProposal.findMany({
          where: { ideaId, status: pending, ...(after && { OR: [{ createdAt: { lt: after.updatedAt } },
            { createdAt: after.updatedAt, id: { lt: after.id } }] }) },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, select: proposalFields
        });
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return output(proposalList, { items: await Promise.all(page.map(row => project(tx, row))),
          page: { hasMore: rows.length > limit, nextCursor: last && rows.length > limit
            ? cursor.encode(scope, { id: last.id, updatedAt: last.createdAt }) : null } });
      });
    },
    async decide(principal: Principal, id: string, decision: ReviewDecision) {
      let scope;
      try {
        scope = await client.memoryProposal.findFirst({ where: { id, idea: { ownerId: principal.localUserId } },
          select: { ideaId: true } });
      } catch { throw unavailable(); }
      if (!scope) throw missing();
      return scoped(principal, scope.ideaId, true, async (tx, fresh) => {
        await tx.$queryRaw`SELECT id FROM "MemoryProposal" WHERE id=${id}::uuid AND "ideaId"=${scope.ideaId}::uuid FOR UPDATE`;
        const row = await tx.memoryProposal.findFirst({ where: { id, ideaId: scope.ideaId }, select: proposalFields });
        if (!row) throw missing();
        await fresh();
        const receiptKey = { accountId: principal.localUserId, operationType: 'memory-review', targetScope: id, key: decision.key };
        const requestFingerprint = createHash('sha256')
          .update(JSON.stringify([decision.action, decision.match, decision.approvedText ?? null])).digest('hex');
        const [receipt] = await tx.$queryRaw<Receipt[]>`
          SELECT "requestFingerprint","algorithmVersion",status,"responseStatus","responseRef","expiresAt"
          FROM "IdempotencyRecord" WHERE "accountId"=${receiptKey.accountId}::uuid
          AND "operationType"=${receiptKey.operationType} AND "targetScope"=${receiptKey.targetScope} AND key=${receiptKey.key}`;
        if (receipt) {
          if (receipt.requestFingerprint !== requestFingerprint) throw new WorkspaceError(409, 'IDEMPOTENCY_KEY_REUSED');
          if (receipt.algorithmVersion !== 1 || receipt.status !== 'SUCCEEDED' ||
            receipt.responseStatus !== 200 || receipt.expiresAt.getTime() <= Date.now()) throw unavailable();
          if (decision.action === 'dismiss') {
            const ref = output(dismissedRef, receipt.responseRef);
            if (ref.proposalId !== id || ref.version !== row.version || row.status !== 'DISMISSED') throw unavailable();
            return project(tx, row);
          }
          return approvedRevision(tx, row.ideaId, output(receiptRef, receipt.responseRef).revisionId);
        }
        if (etag(row.version) !== decision.match) throw stale();
        if (row.status !== pending) throw new WorkspaceError(409, 'PROPOSAL_ALREADY_REVIEWED');
        const displayed = await project(tx, row);
        const reviewedAt = new Date();
        let body: z.infer<typeof proposal> | z.infer<typeof confirmed>;
        let responseRef: Prisma.InputJsonObject;
        if (decision.action === 'dismiss') {
          await tx.memoryProposal.updateMany({ where: { id, ideaId: row.ideaId }, data: {
            status: 'DISMISSED', reviewedById: principal.localUserId, reviewedAt, version: { increment: 1 }
          } });
          body = { ...displayed, status: 'DISMISSED', version: row.version + 1 };
          responseRef = { proposalId: id, version: row.version + 1 };
        } else {
          if (displayed.source.availability !== 'AVAILABLE' || displayed.source.messageRole !== 'USER') {
            throw new WorkspaceError(409, 'PROPOSAL_SOURCE_UNAVAILABLE');
          }
          const text = decision.approvedText ?? displayed.proposedText;
          const currentContent = { text };
          const memoryId = row.targetMemoryId ?? randomUUID();
          let version = 1;
          let kind: z.infer<typeof confirmed>['kind'];
          if (row.targetMemoryId) {
            const [target] = await tx.$queryRaw<{ status: string; currentVersion: number; kind: typeof kind }[]>`
              SELECT status, "currentVersion", kind FROM "ConfirmedMemory"
              WHERE id=${memoryId}::uuid AND "ideaId"=${row.ideaId}::uuid FOR UPDATE`;
            if (target?.status !== 'ACTIVE' || target.currentVersion !== row.expectedMemoryVersion) throw stale('TARGET_VERSION_CHANGED');
            await fresh();
            kind = target.kind;
            version = target.currentVersion + 1;
            await tx.confirmedMemory.updateMany({ where: { id: memoryId, ideaId: row.ideaId }, data: { currentVersion: version, currentContent } });
          } else {
            if (row.kind === 'CORRECTION') throw new WorkspaceError(409, 'PROPOSAL_TARGET_UNAVAILABLE');
            kind = row.kind;
            await tx.$executeRaw`INSERT INTO "ConfirmedMemory" (id,"ideaId",kind,"currentContent","updatedAt")
              VALUES (${memoryId}::uuid,${row.ideaId}::uuid,${kind}::"MemoryKind",${currentContent}::jsonb,clock_timestamp())`;
          }
          const revisionId = randomUUID();
          await tx.$executeRaw`INSERT INTO "MemoryRevision" (id,"memoryId",version,content,provenance,"actorId")
            VALUES (${revisionId}::uuid,${memoryId}::uuid,${version},${currentContent}::jsonb,
              ${{ proposalId: id }}::jsonb,${principal.localUserId}::uuid)`;
          await tx.memoryProposal.updateMany({ where: { id, ideaId: row.ideaId }, data: {
            status: decision.approvedText === undefined ? 'ACCEPTED' : 'EDITED_AND_ACCEPTED',
            reviewedById: principal.localUserId, reviewedAt, resultMemoryId: memoryId, version: { increment: 1 }
          } });
          await tx.$executeRaw`UPDATE "Idea" SET "contextEpoch"="contextEpoch"+1 WHERE id=${row.ideaId}::uuid`;
          responseRef = { revisionId };
          body = output(confirmed, { id: memoryId, ideaId: row.ideaId, kind, text, status: 'ACTIVE', version });
        }
        await tx.$executeRaw`INSERT INTO "IdempotencyRecord"
          (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,
            "responseStatus","responseRef","createdAt","expiresAt")
          VALUES (${randomUUID()}::uuid,${receiptKey.accountId}::uuid,${receiptKey.operationType},${receiptKey.targetScope},
            ${receiptKey.key},${requestFingerprint},1,'SUCCEEDED',200,${responseRef}::jsonb,${reviewedAt},
            ${new Date(reviewedAt.getTime() + 24 * 60 * 60_000)})`;
        return body;
      });
    }
  };
}
export type MemoryReviewService = ReturnType<typeof memoryReviewService>;
