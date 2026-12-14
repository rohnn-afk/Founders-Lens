import { z } from 'zod';
import { boundedText, listQuery, uuid, WorkspaceError } from '../workspace/contracts.js';

const text = (limit: number) => boundedText(limit).refine(value => value.trim().length > 0).meta({ minLength: 1 });
const title = text(200);
const bodyText = text(5000);
const criteria = boundedText(2000);
const version = z.number().int().positive();
const assumptionStatus = z.enum(['PROPOSED', 'ACTIVE', 'REVISED', 'ARCHIVED', 'DISMISSED']);
const experimentStatus = z.enum(['SUGGESTED', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const identity = { id: uuid, ideaId: uuid, version };

export const assumptionDto = z.strictObject({ ...identity, statement: bodyText, status: assumptionStatus });
export const assumptionCreate = z.strictObject({ statement: bodyText });
export const assumptionPatch = z.strictObject({
  statement: bodyText.optional(), status: assumptionStatus.exclude(['PROPOSED']).optional()
}).refine(body => Object.keys(body).length > 0).meta({ minProperties: 1 });
const relationship = z.enum(['SUPPORTS', 'CHALLENGES', 'INCONCLUSIVE']);
export const linkDto = z.strictObject({ assumptionId: uuid, evidenceId: uuid, relationship });
export const linkCreate = linkDto.omit({ assumptionId: true });
export const experimentReceipt = z.strictObject({ ...identity, status: experimentStatus });
export const experimentLegacy = experimentReceipt.extend({ title: boundedText(200), assumptionId: uuid.nullable().optional() });
export const experimentV2 = experimentLegacy.extend({ method: boundedText(5000).nullable(), successCriteria: criteria.nullable() });
export const experimentV3 = experimentV2.extend({ title: experimentLegacy.shape.title.nullable(), hypothesis: z.string() });
export const experimentCreateLegacy = z.strictObject({
  title, method: boundedText(5000), assumptionId: uuid.optional(), successCriteria: criteria.optional()
});
export const experimentCreate = experimentCreateLegacy.extend({ method: bodyText, hypothesis: bodyText });
const patchFields = { title: title.optional(), method: bodyText.optional(),
  status: experimentStatus.exclude(['SUGGESTED']).optional() };
export const experimentPatchLegacy = z.strictObject({ ...patchFields, title: boundedText(200).optional(), method: boundedText(5000).optional() })
  .refine(body => Object.keys(body).length > 0).meta({ minProperties: 1 });
export const experimentPatch = z.strictObject({ ...patchFields, hypothesis: bodyText.optional() })
  .refine(body => Object.keys(body).length > 0).meta({ minProperties: 1 });
export const experimentListQuery = listQuery.extend({ projectionVersion: z.enum(['1', '2', '3']).default('1') });
export const experimentWriteQuery = z.strictObject({ projectionVersion: z.enum(['1', '3']).default('1') });

const evidenceIds = z.array(uuid).max(20);
export const learningCreateLegacy = z.strictObject({ reflection: text(10000), evidenceIds: evidenceIds.optional() });
export const learningCreate = z.strictObject({
  interpretation: text(10000), observation: boundedText(10000).nullable().optional(), evidenceIds: evidenceIds.optional()
});
const learningIdentity = { id: uuid, ideaId: uuid, experimentId: uuid.nullable() };
export const learningLegacy = z.strictObject({ ...learningIdentity, reflection: z.string() });
export const learningV2 = z.strictObject({ ...learningIdentity, observation: z.string().nullable(), interpretation: z.string() });
export const learningV3 = learningV2.extend({
  evidenceLinkage: z.enum(['RECORDED', 'LEGACY_UNKNOWN']), evidenceIds: evidenceIds.nullable()
});
export const learningWriteQuery = experimentListQuery.pick({ projectionVersion: true });

type AssumptionStatus = z.infer<typeof assumptionStatus>;
type ExperimentStatus = z.infer<typeof experimentStatus>;
const assumptionTransitions: Record<AssumptionStatus, readonly AssumptionStatus[]> = {
  PROPOSED: ['ACTIVE', 'DISMISSED'], ACTIVE: ['REVISED', 'ARCHIVED'], REVISED: ['ARCHIVED'], ARCHIVED: [], DISMISSED: []
};
const experimentTransitions: Record<ExperimentStatus, readonly ExperimentStatus[]> = {
  SUGGESTED: ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  PLANNED: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'], IN_PROGRESS: ['COMPLETED', 'CANCELLED'], COMPLETED: [], CANCELLED: []
};
export function checkAssumptionChange(from: AssumptionStatus, to: AssumptionStatus | undefined) {
  if (!assumptionTransitions[from].length || (to !== undefined && !assumptionTransitions[from].includes(to))) {
    throw new WorkspaceError(409, 'INVALID_STATE_TRANSITION');
  }
}
export function checkExperimentChange(from: ExperimentStatus, to: ExperimentStatus | undefined) {
  if (!experimentTransitions[from].length || (to !== undefined && !experimentTransitions[from].includes(to))) {
    throw new WorkspaceError(409, 'INVALID_STATE_TRANSITION');
  }
}
