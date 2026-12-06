import { z } from 'zod';
import { boundedText, uuid } from '../workspace/contracts.js';

export const researchRequest = z.strictObject({
  question: boundedText(1000).refine(value => value.trim().length > 0).meta({ minLength: 1 }),
  geography: boundedText(200).optional()
});
export type ResearchRequest = z.infer<typeof researchRequest>;
export const researchJobDto = z.strictObject({
  id: uuid,
  ideaId: uuid,
  status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'INSUFFICIENT_EVIDENCE', 'FAILED', 'LIMIT_REACHED', 'CANCELLED']),
  createdAt: z.iso.datetime()
});
export const researchDispatch = z.strictObject({ jobId: uuid, version: z.literal(1) });

export const researchProfile = {
  provider: 'synthetic-search-v1',
  operation: 'RESEARCH',
  unit: 'SEARCH',
  reservedUnits: 1,
  event: 'research.requested',
  aggregate: 'research-job',
  dailyLimit: 5,
  deadlineMs: 120_000,
  keyLifetimeMs: 24 * 60 * 60_000
} as const;
