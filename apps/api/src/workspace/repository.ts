// Encapsulates owner-scoped persistence and lifecycle transaction locks.
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import type { Principal } from '../security/principal.js';
import { SecurityError } from '../security/errors.js';
import type { IdeaAccess } from '../security/authorization.js';
import { lockWorkspaceAccount } from '../persistence/workspace-transaction.js';

export const ideaFields = { id: true, title: true, summary: true, status: true, version: true,
  createdAt: true, updatedAt: true } as const;
export const conversationFields = { id: true, ideaId: true, title: true, status: true, proactiveResearch: true,
  metadataVersion: true, createdAt: true, updatedAt: true } as const;
export const accountFields = { id: true, status: true, preferences: true, preferencesVersion: true, createdAt: true } as const;
export type IdeaRow = Prisma.IdeaGetPayload<{ select: typeof ideaFields }>;
export type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationFields }>;
type LedgerScope = Prisma.IdempotencyRecordAccountIdOperationTypeTargetScopeKeyCompoundUniqueInput;
type ReceiptUpdate = Pick<Prisma.IdempotencyRecordUncheckedCreateInput,
  'requestFingerprint' | 'responseRef' | 'status' | 'responseStatus' | 'expiresAt'>;
const receiptFields = { id: true, expiresAt: true, algorithmVersion: true, responseStatus: true,
  status: true, responseRef: true, requestFingerprint: true } as const;
export type WorkspaceReceipt = Prisma.IdempotencyRecordGetPayload<{ select: typeof receiptFields }>;

export class WorkspaceTransaction {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  idea(principal: Principal, id: string, access: IdeaAccess, beforeProjection?: () => void) {
    return lockIdea(this.tx, principal, id, access, beforeProjection);
  }
  createIdea(data: Prisma.IdeaUncheckedCreateInput) { return this.tx.idea.create({ data, select: ideaFields }); }
  updateIdea(id: string, version: number, data: Prisma.IdeaUpdateInput) {
    return this.tx.idea.update({ where: { id, version }, data, select: ideaFields });
  }
  ledger(scope: LedgerScope) {
    return this.tx.idempotencyRecord.findUnique({ where: { accountId_operationType_targetScope_key: scope }, select: receiptFields });
  }
  async saveReceipt(scope: LedgerScope, previousId: string | undefined, data: ReceiptUpdate) {
    if (previousId) await this.tx.idempotencyRecord.update({ where: { id: previousId }, data, select: { id: true } });
    else await this.tx.idempotencyRecord.create({ data: { ...scope, ...data }, select: { id: true } });
  }
  conversations(ideaId: string, anchor: Anchor | undefined, take: number, activeOnly = false) {
    return this.tx.conversation.findMany({ where: { ideaId, ...(activeOnly ? { status: 'ACTIVE' } : {}), ...after(anchor) },
      orderBy: [...pageOrder], take, select: conversationFields });
  }
  createConversation(data: Prisma.ConversationUncheckedCreateInput) {
    return this.tx.conversation.create({ data, select: conversationFields });
  }
  conversation(id: string, ideaId: string) {
    return this.tx.conversation.findFirst({ where: { id, ideaId }, select: conversationFields });
  }
  updateConversationConsent(id: string, ideaId: string, metadataVersion: number, proactiveResearch: boolean) {
    return this.tx.conversation.update({ where: { id, ideaId, status: 'ACTIVE', metadataVersion },
      data: { proactiveResearch, metadataVersion: { increment: 1 } }, select: conversationFields });
  }
  async verifyConversationWrite(target: string, deadline: number) {
    const [connection] = await this.tx.$queryRaw<{ valid: boolean }[]>`
      SELECT session_user = 'fl_p8_conversations'
        AND (c.system_identifier::text || ':' || d.oid::text) = ${target}
        AND clock_timestamp() < to_timestamp(${deadline}::double precision / 1000) AS valid
      FROM pg_catalog.pg_control_system() c, pg_catalog.pg_database d WHERE d.datname = current_database()`;
    if (!connection?.valid) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
  }
  account(id: string) { return this.tx.userAccount.findUniqueOrThrow({ where: { id }, select: accountFields }); }
  updatePreferences(id: string, preferencesVersion: number, preferences: Prisma.InputJsonObject) {
    return this.tx.userAccount.update({ where: { id, preferencesVersion },
      data: { preferences, preferencesVersion: { increment: 1 } }, select: accountFields });
  }
}
export type Anchor = { id: string; updatedAt: Date };
export const pageOrder = [{ updatedAt: 'desc' }, { id: 'desc' }] as const;
// Resume after the last timestamp and ID in sort order. The ID breaks ties
// when multiple rows have the same timestamp.
export function after(anchor?: Anchor) {
  return anchor ? { OR: [{ updatedAt: { lt: anchor.updatedAt } },
    { updatedAt: anchor.updatedAt, id: { lt: anchor.id } }] } : {};
}
export function ideaScope(principal: Principal, access: IdeaAccess): Prisma.IdeaWhereInput {
  // Archived ideas remain visible to their owner on reads. The same predicate
  // excludes them from writes when state is checked again under lock.
  return { ownerId: principal.localUserId, status: { in: access === 'read'
    ? ['ACTIVE', 'ARCHIVED'] : ['ACTIVE'] } };
}
export class WorkspaceRepository {
  constructor(private readonly client: PrismaClient) {}

  ideaMetadata(principal: Principal, id: string) {
    return this.client.idea.findFirst({ where: { id, ownerId: principal.localUserId },
      select: { id: true, ownerId: true, status: true } });
  }

  ideaPageMetadata(principal: Principal, anchor: Anchor | undefined, take: number) {
    return this.client.idea.findMany({ where: { ...ideaScope(principal, 'read'), ...after(anchor) },
      orderBy: [...pageOrder], take, select: { id: true, ownerId: true, status: true, updatedAt: true } });
  }

  conversationParent(principal: Principal, id: string) {
    return this.client.conversation.findFirst({ where: { id, idea: ideaScope(principal, 'read') }, select: { ideaId: true } });
  }

  async transaction<T>(principal: Principal, action: (tx: WorkspaceTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.client.$transaction(async tx => {
        await lockWorkspaceAccount(tx, principal);
        return action(new WorkspaceTransaction(tx));
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError ||
        error instanceof Prisma.PrismaClientInitializationError) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
      throw error;
    }
  }
}

/** Lock the owned idea and recheck deletion and any request deadline before projecting private fields. */
export async function lockIdea(tx: Prisma.TransactionClient, principal: Principal, id: string, access: IdeaAccess,
  beforeProjection?: () => void) {
  await tx.$queryRaw`SELECT id FROM "Idea" WHERE id = ${id}::uuid AND "ownerId" = ${principal.localUserId}::uuid FOR UPDATE`;
  // A pending operation can precede the lifecycle field changing. Check it
  // after locking the scoped row and before selecting founder content.
  if (await tx.dataOperation.findFirst({ where: { kind: 'DELETE_IDEA', ideaId: id }, select: { id: true } })) {
    throw new SecurityError('RESOURCE_NOT_FOUND');
  }
  beforeProjection?.();
  const idea = await tx.idea.findFirst({ where: { id, ...ideaScope(principal, access) }, select: ideaFields });
  if (!idea) throw new SecurityError('RESOURCE_NOT_FOUND');
  return idea;
}
