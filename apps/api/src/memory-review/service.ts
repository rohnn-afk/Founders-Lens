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
import { confirmed, memoryList, memoryPatch, memorySource, proposal, proposalList, removed,
  revision, revisionList, type ReviewDecision } from './contracts.js';

const proposalFields = { id: true, ideaId: true, sourceMessageId: true, targetMemoryId: true,
  expectedMemoryVersion: true, kind: true, candidate: true, version: true, status: true, createdAt: true,
  resultMemoryId: true, reviewedById: true } as const;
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
type PageQuery = { limit?: number | undefined; cursor?: string | undefined };
const memoryFields = { id: true, ideaId: true, kind: true, currentVersion: true, currentContent: true,
  status: true, createdAt: true } as const;
type MemoryRow = Prisma.ConfirmedMemoryGetPayload<{ select: typeof memoryFields }>;
const revisionFields = { id: true, memoryId: true, version: true, content: true,
  actorId: true, provenance: true, createdAt: true } as const;
type RevisionRow = Prisma.MemoryRevisionGetPayload<{ select: typeof revisionFields }>;
const proposalOrigin = z.object({ proposalId: z.uuid() });
const correctionOrigin = z.strictObject({ origin: z.literal('FOUNDER_CORRECTION'),
  previousRevisionId: z.uuid(), rootRevisionId: z.uuid() });
const removalOrigin = z.strictObject({ origin: z.literal('REMOVAL'), previousRevisionId: z.uuid() });
const isTombstone = z.strictObject({ removed: z.literal(true) });
const memoryRemoved = () => new WorkspaceError(409, 'MEMORY_REMOVED');

function noSource(availability: 'UNKNOWN' | 'UNAVAILABLE'): z.infer<typeof memorySource> {
  return { availability, messageId: null, conversationId: null, messageRole: null };
}

async function sourceFor(tx: Prisma.TransactionClient,
  row: Pick<ProposalRow, 'sourceMessageId' | 'ideaId'>): Promise<z.infer<typeof memorySource>> {
  const message = row.sourceMessageId === null ? null : await tx.message.findFirst({
    where: { id: row.sourceMessageId, ideaId: row.ideaId, role: { in: ['USER', 'ASSISTANT'] },
      conversation: { ideaId: row.ideaId, status: 'ACTIVE' } },
    select: { id: true, conversationId: true, role: true }
  });
  if (message && (message.role === 'USER' || message.role === 'ASSISTANT')) {
    return { availability: 'AVAILABLE', messageId: message.id, conversationId: message.conversationId,
      messageRole: message.role };
  }
  return noSource(row.sourceMessageId === null ? 'UNKNOWN' : 'UNAVAILABLE');
}

async function project(tx: Prisma.TransactionClient, row: ProposalRow) {
  return output(proposal, { id: row.id, ideaId: row.ideaId, kind: row.kind, status: row.status, version: row.version,
    proposedText: output(content, row.candidate).text, source: await sourceFor(tx, row) });
}

async function approvedRevision(tx: Prisma.TransactionClient, reviewed: ProposalRow, owner: string, revisionId: string) {
  if (!reviewed.resultMemoryId || reviewed.reviewedById !== owner ||
    !['ACCEPTED', 'EDITED_AND_ACCEPTED'].includes(reviewed.status)) throw unavailable();
  const memory = await tx.confirmedMemory.findFirst({ where: { id: reviewed.resultMemoryId, ideaId: reviewed.ideaId },
    select: { id: true, kind: true, status: true } });
  if (!memory) throw unavailable();
  const row = await tx.memoryRevision.findFirst({ where: { id: revisionId, memoryId: memory.id, actorId: owner },
    select: { version: true, content: memory.status === 'ACTIVE', provenance: true } });
  if (!row || output(proposalOrigin, row.provenance).proposalId !== reviewed.id) throw unavailable();
  if (memory.status === 'REMOVED') throw memoryRemoved();
  return output(confirmed, { id: memory.id, ideaId: reviewed.ideaId, kind: memory.kind, status: 'ACTIVE',
    version: row.version, text: output(content, row.content).text });
}

async function revisionProvenance(tx: Prisma.TransactionClient, row: RevisionRow, memory: MemoryRow, owner: string):
Promise<z.infer<typeof revision>['provenance']> {
  if (row.actorId !== owner) return { origin: 'UNKNOWN', source: noSource('UNAVAILABLE') };
  if (isTombstone.safeParse(row.content).success && removalOrigin.safeParse(row.provenance).success) {
    return { origin: 'REMOVAL', source: noSource('UNKNOWN') };
  }
  if (correctionOrigin.safeParse(row.provenance).success) {
    const [lineage] = await tx.$queryRaw<{ rootRevisionId: string }[]>`
      SELECT "rootRevisionId" FROM p9_context.approved_revision_lineage(${memory.id}::uuid,${row.id}::uuid)`;
    return lineage ? { origin: 'FOUNDER_CORRECTION', source: noSource('UNKNOWN') }
      : { origin: 'UNKNOWN', source: noSource('UNAVAILABLE') };
  }
  const parsed = proposalOrigin.safeParse(row.provenance);
  if (!parsed.success) return { origin: 'UNKNOWN', source: noSource('UNKNOWN') };
  const linked = await tx.memoryProposal.findFirst({ where: { id: parsed.data.proposalId, ideaId: memory.ideaId,
    resultMemoryId: memory.id, reviewedById: owner, reviewedAt: { not: null },
    status: { in: ['ACCEPTED', 'EDITED_AND_ACCEPTED'] } }, select: { ideaId: true, sourceMessageId: true } });
  return linked ? { origin: 'PROPOSAL', source: await sourceFor(tx, linked) }
    : { origin: 'UNKNOWN', source: noSource('UNAVAILABLE') };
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

  function pageRequest(scope: readonly string[], query: PageQuery) {
    const scopeKey = JSON.stringify(scope);
    const after = cursor.decode(scopeKey, query.cursor);
    const limit = query.limit ?? 25;
    return {
      where: after ? { OR: [{ createdAt: { lt: after.updatedAt } },
        { createdAt: after.updatedAt, id: { lt: after.id } }] } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] as const,
      take: limit + 1,
      project<T extends { id: string; createdAt: Date }>(rows: T[]) {
        const items = rows.slice(0, limit), last = items.at(-1), hasMore = rows.length > limit;
        return { items, page: { hasMore, nextCursor: last && hasMore
          ? cursor.encode(scopeKey, { id: last.id, updatedAt: last.createdAt }) : null } };
      }
    };
  }

  async function memoryIdea(principal: Principal, id: string) {
    const memory = await client.confirmedMemory.findFirst({ where: { id, idea: { ownerId: principal.localUserId } },
      select: { ideaId: true } }).catch(() => { throw unavailable(); });
    if (!memory) throw missing();
    return memory.ideaId;
  }

  async function advanceEpoch(tx: Prisma.TransactionClient, ideaId: string) {
    await tx.$executeRaw`UPDATE "Idea" SET "contextEpoch"="contextEpoch"+1 WHERE id=${ideaId}::uuid`;
  }

  return {
    list(principal: Principal, ideaId: string, query: PageQuery) {
      const page = pageRequest(['memory-proposals', principal.localUserId, ideaId, pending], query);
      return scoped(principal, ideaId, false, async tx => {
        const rows = await tx.memoryProposal.findMany({
          where: { ideaId, status: pending, ...page.where },
          orderBy: [...page.orderBy], take: page.take, select: proposalFields
        });
        const projected = page.project(rows);
        return output(proposalList, { ...projected, items: await Promise.all(projected.items.map(row => project(tx, row))) });
      });
    },
    memories(principal: Principal, ideaId: string, query: PageQuery) {
      const page = pageRequest(['approved-memory', principal.localUserId, ideaId], query);
      return scoped(principal, ideaId, false, async tx => {
        const rows = await tx.confirmedMemory.findMany({ where: { ideaId, status: 'ACTIVE', ...page.where },
          orderBy: [...page.orderBy], take: page.take, select: memoryFields });
        const projected = page.project(rows);
        const items = await Promise.all(projected.items.map(async memory => {
          const current = await tx.memoryRevision.findFirst({ where: { memoryId: memory.id, version: memory.currentVersion },
            select: revisionFields });
          if (!current) throw unavailable();
          const text = output(content, memory.currentContent).text;
          if (output(content, current.content).text !== text) throw unavailable();
          return { id: memory.id, ideaId, kind: memory.kind, text, status: 'ACTIVE', version: memory.currentVersion,
            provenance: await revisionProvenance(tx, current, memory, principal.localUserId) };
        }));
        return output(memoryList, { items, page: projected.page });
      });
    },
    async revisions(principal: Principal, id: string, query: PageQuery) {
      const ideaId = await memoryIdea(principal, id);
      const page = pageRequest(['memory-revisions', principal.localUserId, ideaId, id], query);
      return scoped(principal, ideaId, false, async tx => {
        const memory = await tx.confirmedMemory.findFirst({ where: { id, ideaId }, select: memoryFields });
        if (!memory) throw missing();
        const rows = await tx.memoryRevision.findMany({ where: { memoryId: id, ...page.where },
          orderBy: [...page.orderBy], take: page.take, select: revisionFields });
        const projected = page.project(rows);
        const items = await Promise.all(projected.items.map(async row => ({
          id: row.id, memoryId: id, version: row.version, createdAt: row.createdAt.toISOString(),
          text: isTombstone.safeParse(row.content).success ? '' : output(content, row.content).text,
          provenance: await revisionProvenance(tx, row, memory, principal.localUserId)
        })));
        return output(revisionList, { items, page: projected.page });
      });
    },
    async patch(principal: Principal, id: string, match: string, body: z.infer<typeof memoryPatch>) {
      const ideaId = await memoryIdea(principal, id);
      return scoped(principal, ideaId, true, async (tx, fresh) => {
        await tx.$queryRaw`SELECT id FROM "ConfirmedMemory" WHERE id=${id}::uuid AND "ideaId"=${ideaId}::uuid FOR UPDATE`;
        const memory = await tx.confirmedMemory.findFirst({ where: { id, ideaId }, select: memoryFields });
        if (!memory) throw missing();
        await fresh();
        if (etag(memory.currentVersion) !== match) throw stale();
        if (memory.status !== 'ACTIVE') throw memoryRemoved();
        const previous = await tx.memoryRevision.findFirst({ where: { memoryId: id, version: memory.currentVersion }, select: { id: true } });
        if (!previous) throw unavailable();
        const removing = 'status' in body;
        const currentContent = removing ? { removed: true } : { text: body.text };
        let provenance: Prisma.InputJsonObject = { origin: 'REMOVAL', previousRevisionId: previous.id };
        if (!removing) {
          const [lineage] = await tx.$queryRaw<{ rootRevisionId: string }[]>`
            SELECT lineage."rootRevisionId" FROM p9_context.approved_revision_lineage(${id}::uuid,${previous.id}::uuid) lineage
            JOIN "MemoryRevision" r ON r.id=${previous.id}::uuid
            WHERE r.content=${memory.currentContent}::jsonb`;
          if (!lineage) throw new WorkspaceError(409, 'MEMORY_LINEAGE_UNAVAILABLE');
          provenance = { origin: 'FOUNDER_CORRECTION', previousRevisionId: previous.id, rootRevisionId: lineage.rootRevisionId };
        }
        const version = memory.currentVersion + 1;
        await tx.confirmedMemory.updateMany({ where: { id, ideaId, status: 'ACTIVE', currentVersion: memory.currentVersion },
          data: { currentVersion: version, currentContent, ...(removing && { status: 'REMOVED' }) } });
        await tx.$executeRaw`INSERT INTO "MemoryRevision" (id,"memoryId",version,content,provenance,"actorId",reason)
          VALUES (${randomUUID()}::uuid,${id}::uuid,${version},${currentContent}::jsonb,${provenance}::jsonb,
            ${principal.localUserId}::uuid,${removing ? 'FOUNDER_REMOVED' : 'FOUNDER_CORRECTED'})`;
        if (removing) {
          await tx.memoryProposal.updateMany({ where: { ideaId, targetMemoryId: id, status: pending },
            data: { status: 'INVALIDATED', version: { increment: 1 } } });
        }
        await advanceEpoch(tx, ideaId);
        const identity = { id, ideaId, kind: memory.kind, version };
        return removing ? output(removed, { ...identity, status: 'REMOVED', text: '' })
          : output(confirmed, { ...identity, status: 'ACTIVE', text: body.text });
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
          return approvedRevision(tx, row, principal.localUserId, output(receiptRef, receipt.responseRef).revisionId);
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
          await advanceEpoch(tx, row.ideaId);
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
