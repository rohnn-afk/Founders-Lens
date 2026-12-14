import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import type { z } from 'zod';
import { lockWorkspaceAccount } from '../persistence/workspace-transaction.js';
import type { RuntimeRecoveryDecision } from '../privacy/runtime-recovery-clearance.js';
import { PrismaAuthorization } from '../security/authorization.js';
import { SecurityError } from '../security/errors.js';
import type { Principal } from '../security/principal.js';
import { suppressionWindow, type SuppressionAuthority } from '../security/suppression-authority.js';
import { output, WorkspaceCursor, type listQuery } from '../workspace/contracts.js';
import { ideaScope, lockIdea } from '../workspace/repository.js';
import { verifyResearchApiConnection } from './connection.js';
import { projectResearchJob, researchEvidenceDto, researchJobSelect } from './contracts.js';

const evidenceFields = { id: true, ideaId: true, researchJobId: true, createdAt: true, finding: true, origin: true, trust: true,
  sourceLocator: true, sourceTitle: true, sourcePublisher: true, sourceObservedAt: true, retrievedAt: true,
  geography: true, periodStart: true, periodEnd: true, limitations: true } as const;
type Query = z.infer<typeof listQuery>;
type PageRow = { id: string; createdAt: Date };
const orderBy = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
const timestamp = (date: Date | null) => date?.toISOString() ?? null;
const dateOnly = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
function projectEvidence(row: Prisma.EvidenceRecordGetPayload<{ select: typeof evidenceFields }>) {
  const url = row.sourceLocator ? URL.parse(row.sourceLocator) : null;
  const sourceUrl = url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  return output(researchEvidenceDto, { id: row.id, ideaId: row.ideaId, researchJobId: row.researchJobId, finding: row.finding, origin: row.origin,
    trust: row.trust, sourceUrl, geography: row.geography, sourceTitle: row.sourceTitle, sourcePublisher: row.sourcePublisher,
    limitations: row.limitations, retrievedAt: timestamp(row.retrievedAt),
    sourceObservedAt: timestamp(row.sourceObservedAt), periodStart: dateOnly(row.periodStart), periodEnd: dateOnly(row.periodEnd) });
}

export function createResearchReads(client: PrismaClient, authority: SuppressionAuthority, cursorSecret: Buffer,
  verifyDecision: () => Promise<Pick<RuntimeRecoveryDecision, 'primaryTarget' | 'expiresAt'>>) {
  const cursor = new WorkspaceCursor(cursorSecret);
  async function read<T>(principal: Principal, ideaId: string, action: (tx: Prisma.TransactionClient) => Promise<T>) {
    const window = suppressionWindow(authority);
    const decision = await verifyDecision();
    await new PrismaAuthorization(client, window.authority).idea(principal, ideaId, 'read');
    const deadline = Math.min(decision.expiresAt, window.deadline());
    const result = await client.$transaction(async tx => {
      await lockWorkspaceAccount(tx, principal);
      await lockIdea(tx, principal, ideaId, 'read');
      await verifyResearchApiConnection(tx, decision.primaryTarget, deadline);
      const result = await action(tx);
      await verifyResearchApiConnection(tx, decision.primaryTarget, deadline);
      return result;
    });
    window.requireFresh();
    await verifyDecision();
    return result;
  }
  function page<T extends PageRow, D>(scope: string, query: Query, rows: T[], project: (row: T) => D) {
    const limit = query.limit ?? 25;
    const selected = rows.slice(0, limit);
    const last = selected.at(-1);
    const nextCursor = rows.length > limit && last ? cursor.encode(scope, { id: last.id, updatedAt: last.createdAt }) : null;
    return { items: selected.map(project), page: { hasMore: nextCursor !== null, nextCursor } };
  }
  function window(scope: string, query: Query) {
    const anchor = cursor.decode(scope, query.cursor);
    return { take: (query.limit ?? 25) + 1, orderBy: [...orderBy], where: anchor ? { OR: [
      { createdAt: { lt: anchor.updatedAt } }, { createdAt: anchor.updatedAt, id: { lt: anchor.id } }
    ] } : {} };
  }
  return {
    async listJobs(principal: Principal, ideaId: string, query: Query) {
      return read(principal, ideaId, async tx => {
        const scope = JSON.stringify(['research-jobs', principal.localUserId, ideaId, query.limit ?? 25]);
        const args = window(scope, query);
        const rows = await tx.researchJob.findMany({ ...args, where: { ...args.where, ideaId }, select: researchJobSelect });
        return page(scope, query, rows, projectResearchJob);
      });
    },
    async job(principal: Principal, id: string) {
      if (principal.accountStatus !== 'ACTIVE') throw new SecurityError('ACCOUNT_UNAVAILABLE');
      const parent = await client.researchJob.findFirst({ where: { id, idea: ideaScope(principal, 'read') }, select: { ideaId: true } });
      if (!parent) throw new SecurityError('RESOURCE_NOT_FOUND');
      return read(principal, parent.ideaId, async tx => {
        const row = await tx.researchJob.findFirst({ where: { id, ideaId: parent.ideaId }, select: researchJobSelect });
        if (!row) throw new SecurityError('RESOURCE_NOT_FOUND');
        return projectResearchJob(row);
      });
    },
    async listEvidence(principal: Principal, ideaId: string, query: Query) {
      return read(principal, ideaId, async tx => {
        const scope = JSON.stringify(['research-evidence', principal.localUserId, ideaId, query.limit ?? 25]);
        const args = window(scope, query);
        const rows = await tx.evidenceRecord.findMany({ ...args, where: { ...args.where, ideaId }, select: evidenceFields });
        return page(scope, query, rows, projectEvidence);
      });
    }
  };
}
