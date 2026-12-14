import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import { lockWorkspaceAccount } from '../persistence/workspace-transaction.js';
import { PrismaAuthorization } from '../security/authorization.js';
import { SecurityError } from '../security/errors.js';
import type { Principal } from '../security/principal.js';
import { suppressionWindow, type SuppressionAuthority } from '../security/suppression-authority.js';
import { etag, output, uuid, WorkspaceCursor, WorkspaceError, type listQuery } from '../workspace/contracts.js';
import { ideaScope, lockIdea } from '../workspace/repository.js';
import { assumptionDto, checkAssumptionChange, checkExperimentChange, experimentLegacy, experimentReceipt, experimentV2,
  experimentV3, linkDto, type assumptionPatch, type experimentCreate, type experimentCreateLegacy, type experimentPatch, type linkCreate } from './contracts.js';
import { learningLegacy, learningV2, learningV3, type learningCreate, type learningCreateLegacy } from './contracts.js';

const assumptionSelect = { id: true, ideaId: true, statement: true, status: true, version: true, createdAt: true } as const;
const experimentSelect = { id: true, ideaId: true, assumptionId: true, hypothesis: true, plan: true, successCriteria: true,
  status: true, version: true, createdAt: true } as const;
const linkSelect = { assumptionId: true, evidenceId: true, relationship: true, createdAt: true } as const;
const operationType = 'postIdeasIdeaIdExperiments';
const receiptLifetimeMs = 24 * 60 * 60_000;
const learningOperation = 'postExperimentsExperimentIdLearnings';
const learningSelect = { id: true, ideaId: true, experimentId: true, observation: true, interpretation: true,
  evidenceLinksRecorded: true, createdAt: true, evidenceLinks: { select: { evidenceId: true } } } as const;
type Query = z.infer<typeof listQuery>;
type Projection = '1' | '2' | '3';
type LearningCreation = { projection: '1'; body: z.infer<typeof learningCreateLegacy> } |
  { projection: '2' | '3'; body: z.infer<typeof learningCreate> };
type Transaction = Prisma.TransactionClient;
type Experiment = Prisma.ExperimentGetPayload<{ select: typeof experimentSelect }>;
type Creation = { projection: '1'; body: z.infer<typeof experimentCreateLegacy> } |
  { projection: '3'; body: z.infer<typeof experimentCreate> };

const notFound = () => new SecurityError('RESOURCE_NOT_FOUND');
function requireVersion(version: number, match: string) {
  if (etag(version) !== match) throw new WorkspaceError(412, 'PRECONDITION_FAILED');
}
function asPlan(value: Prisma.JsonValue): Prisma.JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
const storedText = (value: unknown, limit: number) => typeof value === 'string' &&
  value.isWellFormed() && !value.includes('\0') && Array.from(value).length <= limit ? value : null;
const projectAssumption = (row: Prisma.AssumptionGetPayload<{ select: typeof assumptionSelect }>) =>
  output(assumptionDto, { id: row.id, ideaId: row.ideaId, statement: row.statement, status: row.status, version: row.version });
const projectLink = (row: Prisma.AssumptionEvidenceGetPayload<{ select: typeof linkSelect }>) =>
  output(linkDto, { assumptionId: row.assumptionId, evidenceId: row.evidenceId, relationship: row.relationship });

function projectExperiment(row: Experiment, projection: '1' | '2' | '3') {
  const plan = asPlan(row.plan);
  const header = { id: row.id, ideaId: row.ideaId, assumptionId: row.assumptionId,
    status: row.status, version: row.version, title: storedText(plan?.title, 200) };
  if (projection === '1') return output(experimentLegacy, header);
  const fields = { ...header, method: storedText(plan?.method, 5000), successCriteria: typeof row.successCriteria === 'string'
    && Array.from(row.successCriteria).length <= 2000 ? row.successCriteria : null };
  return projection === '2' ? output(experimentV2, fields) : output(experimentV3, { ...fields, hypothesis: row.hypothesis });
}

function projectLearning(row: Prisma.LearningGetPayload<{ select: typeof learningSelect }>, projection: Projection) {
  const { id, ideaId, experimentId, observation, interpretation } = row;
  const root = { id, ideaId, experimentId };
  if (!row.evidenceLinksRecorded && row.evidenceLinks.length) throw new WorkspaceError(503, 'PROJECTION_UNAVAILABLE');
  if (projection === '1') return output(learningLegacy, { ...root, reflection: interpretation });
  const content = { ...root, observation, interpretation };
  if (projection === '2') return output(learningV2, content);
  return output(learningV3, { ...content, evidenceLinkage: row.evidenceLinksRecorded ? 'RECORDED' : 'LEGACY_UNKNOWN',
    evidenceIds: row.evidenceLinksRecorded ? row.evidenceLinks.map(link => link.evidenceId).sort() : null });
}

export function createValidationService(client: PrismaClient, authority: SuppressionAuthority, cursorSecret: Buffer,
  verifyDecision: () => Promise<{ primaryTarget: string; expiresAt: number }>) {
  const cursor = new WorkspaceCursor(cursorSecret);
  async function scoped<T>(principal: Principal, ideaId: string, access: 'read' | 'write',
    action: (tx: Transaction, now: Date) => Promise<T>) {
    const decision = await verifyDecision();
    const window = suppressionWindow(authority);
    await new PrismaAuthorization(client, window.authority).idea(principal, ideaId, access);
    const deadline = Math.min(window.deadline(), decision.expiresAt);
    async function check(tx: Transaction) {
      const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now
        FROM pg_catalog.pg_control_system() c, pg_catalog.pg_database d
        WHERE d.datname=current_database() AND session_user='fl_validation'
          AND (c.system_identifier::text || ':' || d.oid::text)=${decision.primaryTarget}
          AND clock_timestamp()<to_timestamp(${deadline}::double precision/1000)`;
      if (!row) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
      return row.now;
    }
    try {
      const result = await client.$transaction(async tx => {
        await lockWorkspaceAccount(tx, principal);
        await lockIdea(tx, principal, ideaId, access);
        const result = await action(tx, await check(tx));
        await check(tx);
        return result;
      });
      window.requireFresh();
      await verifyDecision();
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError) {
        throw new SecurityError('DEPENDENCY_UNAVAILABLE');
      }
      throw error;
    }
  }
  function paging(principal: Principal, scope: string, query: Query) {
    const limit = query.limit ?? 25;
    const key = JSON.stringify([principal.localUserId, scope, limit]);
    const anchor = cursor.decode(key, query.cursor);
    const after = (field: 'id' | 'evidenceId') => anchor ? { OR: [
      { createdAt: { lt: anchor.updatedAt } }, { createdAt: anchor.updatedAt, [field]: { lt: anchor.id } }
    ] } : {};
    function page<T extends { createdAt: Date }, D>(rows: T[], identify: (row: T) => string, project: (row: T) => D) {
      const selected = rows.slice(0, limit);
      const last = selected.at(-1);
      const nextCursor = last && rows.length > limit ? cursor.encode(key, { id: identify(last), updatedAt: last.createdAt }) : null;
      return { items: selected.map(project), page: { nextCursor, hasMore: nextCursor !== null } };
    }
    return { page, after, take: limit + 1 };
  }
  async function parent(principal: Principal, kind: 'assumption' | 'experiment', id: string) {
    await verifyDecision();
    const filter = { where: { id, idea: ideaScope(principal, 'read') }, select: { ideaId: true } } as const;
    const row = kind === 'assumption' ? await client.assumption.findFirst(filter) : await client.experiment.findFirst(filter);
    if (!row) throw notFound();
    return row.ideaId;
  }
  async function requireAssumption(tx: Transaction, id: string, ideaId: string) {
    const row = await tx.assumption.findFirst({ where: { id, ideaId }, select: assumptionSelect });
    if (!row) throw notFound();
    return row;
  }
  async function requireEvidence(tx: Transaction, id: string, ideaId: string) {
    if (!await tx.evidenceRecord.findFirst({ where: { id, ideaId }, select: { id: true } })) throw notFound();
  }
  return {
    learnings(principal: Principal, ideaId: string, query: Query, projection: Projection) {
      return scoped(principal, ideaId, 'read', async tx => {
        const p = paging(principal, 'learnings:' + ideaId + ':' + projection, query);
        const rows = await tx.learning.findMany({ where: { ideaId, ...p.after('id') }, take: p.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: learningSelect });
        return p.page(rows, row => row.id, row => projectLearning(row, projection));
      });
    },
    async createLearning(principal: Principal, experimentId: string, key: string, intent: LearningCreation) {
      const ideaId = await parent(principal, 'experiment', experimentId);
      const evidenceIds = intent.body.evidenceIds ?? [];
      const observation = intent.projection === '1' ? null : intent.body.observation ?? null;
      const interpretation = intent.projection === '1' ? intent.body.reflection : intent.body.interpretation;
      const fingerprint = createHash('sha256').update(JSON.stringify([learningOperation, intent.projection,
        observation, interpretation, evidenceIds])).digest('hex');
      const scope = { accountId: principal.localUserId, operationType: learningOperation, targetScope: experimentId, key };
      return scoped(principal, ideaId, 'write', async (tx, now) => {
        if (!await tx.experiment.findFirst({ where: { id: experimentId, ideaId }, select: { id: true } })) throw notFound();
        const previous = await tx.idempotencyRecord.findUnique({ where: { accountId_operationType_targetScope_key: scope },
          select: { algorithmVersion: true, requestFingerprint: true, responseRef: true, status: true, responseStatus: true, expiresAt: true } });
        if (previous && (previous.expiresAt <= now || previous.algorithmVersion !== Number(intent.projection) ||
          previous.requestFingerprint !== fingerprint)) throw new WorkspaceError(409, 'IDEMPOTENCY_KEY_REUSED');
        const learningId = previous ? output(z.strictObject({ id: uuid }), previous.responseRef).id : randomUUID();
        if (previous) {
          if (previous.status !== 'SUCCEEDED' || previous.responseStatus !== 201) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
        } else {
          const distinct = [...new Set(evidenceIds)];
          if (distinct.length && await tx.evidenceRecord.count({ where: { ideaId, id: { in: distinct } } }) !== distinct.length) {
            throw notFound();
          }
          await tx.$executeRaw`
            INSERT INTO public."Learning" (id,"ideaId","experimentId",observation,interpretation,"approvedById","evidenceLinksRecorded","createdAt")
            VALUES (${learningId}::uuid,${ideaId}::uuid,${experimentId}::uuid,${observation},${interpretation},${principal.localUserId}::uuid,true,${now})`;
          if (distinct.length) await tx.learningEvidence.createMany({
            data: distinct.map(evidenceId => ({ learningId, evidenceId, ideaId }))
          });
          await tx.$executeRaw`
            INSERT INTO public."IdempotencyRecord"
              (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint",status,"responseStatus",
               "responseRef","createdAt","expiresAt")
            VALUES (${randomUUID()}::uuid,${scope.accountId}::uuid,${scope.operationType},${scope.targetScope},${key},
              ${Number(intent.projection)},${fingerprint},'SUCCEEDED',201,${JSON.stringify({ id: learningId })}::jsonb,
              ${now},${new Date(now.getTime() + receiptLifetimeMs)})`;
        }
        const row = await tx.learning.findFirst({ where: { id: learningId, experimentId, ideaId }, select: learningSelect });
        if (!row) throw notFound();
        return projectLearning(row, intent.projection);
      });
    },
    assumptions(principal: Principal, ideaId: string, query: Query) {
      return scoped(principal, ideaId, 'read', async tx => {
        const p = paging(principal, 'assumptions:' + ideaId, query);
        const rows = await tx.assumption.findMany({ where: { ideaId, ...p.after('id') }, take: p.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: assumptionSelect });
        return p.page(rows, row => row.id, projectAssumption);
      });
    },
    createAssumption(principal: Principal, ideaId: string, statement: string) {
      return scoped(principal, ideaId, 'write', async (tx, now) => {
        const [row] = await tx.$queryRaw<Prisma.AssumptionGetPayload<{ select: typeof assumptionSelect }>[]> `
          INSERT INTO public."Assumption" (id,"ideaId",statement,"createdAt","updatedAt")
          VALUES (${randomUUID()}::uuid,${ideaId}::uuid,${statement},${now},${now})
          RETURNING id,"ideaId",statement,status::text AS status,version,"createdAt"`;
        if (!row) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
        return projectAssumption(row);
      });
    },
    async patchAssumption(principal: Principal, id: string, match: string, patch: z.infer<typeof assumptionPatch>) {
      const ideaId = await parent(principal, 'assumption', id);
      return scoped(principal, ideaId, 'write', async tx => {
        const row = await requireAssumption(tx, id, ideaId);
        requireVersion(row.version, match);
        checkAssumptionChange(row.status, patch.status);
        return projectAssumption(await tx.assumption.update({ where: { id, ideaId, version: row.version },
          data: { ...(patch.statement !== undefined && { statement: patch.statement }),
            ...(patch.status !== undefined && { status: patch.status }), version: { increment: 1 } }, select: assumptionSelect }));
      });
    },
    async links(principal: Principal, assumptionId: string, query: Query) {
      const ideaId = await parent(principal, 'assumption', assumptionId);
      // The relationship contract requires an active idea even for a list.
      return scoped(principal, ideaId, 'write', async tx => {
        await requireAssumption(tx, assumptionId, ideaId);
        const p = paging(principal, 'evidence-links:' + ideaId + ':' + assumptionId, query);
        const rows = await tx.assumptionEvidence.findMany({ where: { assumptionId, ideaId, ...p.after('evidenceId') },
          take: p.take, orderBy: [{ createdAt: 'desc' }, { evidenceId: 'desc' }], select: linkSelect });
        return p.page(rows, row => row.evidenceId, projectLink);
      });
    },
    async attach(principal: Principal, assumptionId: string, body: z.infer<typeof linkCreate>) {
      const ideaId = await parent(principal, 'assumption', assumptionId);
      return scoped(principal, ideaId, 'write', async (tx, now) => {
        await requireAssumption(tx, assumptionId, ideaId);
        await requireEvidence(tx, body.evidenceId, ideaId);
        const previous = await tx.assumptionEvidence.findFirst({
          where: { ideaId, assumptionId, evidenceId: body.evidenceId }, select: linkSelect
        });
        if (previous) {
          if (previous.relationship !== body.relationship) throw new WorkspaceError(409, 'EVIDENCE_LINK_CONFLICT');
          return projectLink(previous);
        }
        const [row] = await tx.$queryRaw<Prisma.AssumptionEvidenceGetPayload<{ select: typeof linkSelect }>[]> `
          INSERT INTO public."AssumptionEvidence" ("ideaId","assumptionId","evidenceId",relationship,"createdAt")
          VALUES (${ideaId}::uuid,${assumptionId}::uuid,${body.evidenceId}::uuid,${body.relationship}::public."EvidenceRelation",${now})
          RETURNING "assumptionId","evidenceId",relationship::text AS relationship,"createdAt"`;
        if (!row) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
        return projectLink(row);
      });
    },
    async detach(principal: Principal, assumptionId: string, evidenceId: string) {
      const ideaId = await parent(principal, 'assumption', assumptionId);
      return scoped(principal, ideaId, 'write', async tx => {
        await requireAssumption(tx, assumptionId, ideaId);
        await requireEvidence(tx, evidenceId, ideaId);
        await tx.assumptionEvidence.deleteMany({ where: { ideaId, assumptionId, evidenceId } });
      });
    },
    experiments(principal: Principal, ideaId: string, query: Query, projection: '1' | '2' | '3') {
      return scoped(principal, ideaId, 'read', async tx => {
        const p = paging(principal, 'experiments:' + ideaId + ':' + projection, query);
        const rows = await tx.experiment.findMany({ where: { ideaId, ...p.after('id') }, take: p.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: experimentSelect });
        return p.page(rows, row => row.id, row => projectExperiment(row, projection));
      });
    },
    createExperiment(principal: Principal, ideaId: string, key: string, intent: Creation) {
      const scope = { accountId: principal.localUserId, operationType, targetScope: ideaId, key };
      const fields = [intent.body.title, intent.body.method, intent.body.assumptionId ?? null, intent.body.successCriteria ?? null];
      const semantics = intent.projection === '3' ? [operationType, 3, ...fields, intent.body.hypothesis]
        : [operationType, ...fields];
      const fingerprint = createHash('sha256').update(JSON.stringify(semantics)).digest('hex');
      return scoped(principal, ideaId, 'write', async (tx, now) => {
        const previous = await tx.idempotencyRecord.findUnique({ where: { accountId_operationType_targetScope_key: scope },
          select: { id: true, algorithmVersion: true, requestFingerprint: true, status: true, responseStatus: true,
            responseRef: true, expiresAt: true } });
        if (previous) {
          // An expired receipt cannot authorize a second creation under the same key.
          if (previous.expiresAt <= now || previous.algorithmVersion !== Number(intent.projection) ||
            previous.requestFingerprint !== fingerprint) {
            throw new WorkspaceError(409, 'IDEMPOTENCY_KEY_REUSED');
          }
          if (previous.status !== 'SUCCEEDED' || previous.responseStatus !== 201) throw new SecurityError('DEPENDENCY_UNAVAILABLE');
          const receipt = intent.projection === '3' ? output(experimentReceipt, previous.responseRef)
            : output(experimentLegacy, previous.responseRef);
          if (receipt.ideaId !== ideaId || !await tx.experiment.findFirst({ where: { id: receipt.id, ideaId }, select: { id: true } })) {
            throw notFound();
          }
          return receipt;
        }
        if (intent.projection === '1') throw new WorkspaceError(409, 'EXPERIMENT_HYPOTHESIS_REQUIRED');
        const { assumptionId, title, hypothesis, method, successCriteria } = intent.body;
        if (assumptionId) await requireAssumption(tx, assumptionId, ideaId);
        const [experiment] = await tx.$queryRaw<z.infer<typeof experimentReceipt>[]> `
          INSERT INTO public."Experiment" (id,"ideaId","assumptionId",hypothesis,plan,"successCriteria","createdAt","updatedAt")
          VALUES (${randomUUID()}::uuid,${ideaId}::uuid,${assumptionId ?? null}::uuid,${hypothesis},
            ${JSON.stringify({ title, method })}::jsonb,${JSON.stringify(successCriteria ?? null)}::jsonb,${now},${now})
          RETURNING id,"ideaId",status::text AS status,version`;
        const receipt = output(experimentReceipt, experiment);
        const record = { algorithmVersion: 3, requestFingerprint: fingerprint, status: 'SUCCEEDED', responseStatus: 201,
          responseRef: receipt, expiresAt: new Date(now.getTime() + receiptLifetimeMs) };
        await tx.$executeRaw`
          INSERT INTO public."IdempotencyRecord"
            (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint",status,"responseStatus",
              "responseRef","createdAt","expiresAt")
          VALUES (${randomUUID()}::uuid,${scope.accountId}::uuid,${scope.operationType},${scope.targetScope},${scope.key},
            ${record.algorithmVersion},${fingerprint},'SUCCEEDED',201,${JSON.stringify(receipt)}::jsonb,${now},${record.expiresAt})`;
        return receipt;
      });
    },
    async patchExperiment(principal: Principal, id: string, match: string, patch: z.infer<typeof experimentPatch>,
      projection: '1' | '3') {
      const ideaId = await parent(principal, 'experiment', id);
      return scoped(principal, ideaId, 'write', async (tx, now) => {
        const row = await tx.experiment.findFirst({ where: { id, ideaId }, select: experimentSelect });
        if (!row) throw notFound();
        requireVersion(row.version, match);
        checkExperimentChange(row.status, patch.status);
        const plan = asPlan(row.plan);
        if ((patch.title !== undefined || patch.method !== undefined) && (!plan ||
          ('title' in plan && typeof plan.title !== 'string') || ('method' in plan && typeof plan.method !== 'string'))) {
          throw new WorkspaceError(409, 'LEGACY_PLAN_REQUIRES_REVIEW');
        }
        const { title, method, hypothesis, status } = patch;
        const updatedPlan = plan && (title !== undefined || method !== undefined) ? {
          ...plan, ...(title === undefined ? {} : { title }), ...(method === undefined ? {} : { method })
        } : undefined;
        const updated = await tx.experiment.update({ where: { id, ideaId, version: row.version },
          data: { ...(updatedPlan && { plan: updatedPlan }), ...(hypothesis !== undefined && { hypothesis }),
            ...(status && { status }), ...(row.status === 'SUGGESTED' && status && status !== 'CANCELLED' && { acceptedAt: now }),
            ...(status === 'COMPLETED' && { completedAt: now }), version: { increment: 1 } }, select: experimentSelect });
        return projectExperiment(updated, projection);
      });
    }
  };
}
