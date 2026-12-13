import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client.js';
import { boundedText, output, uuid } from '../workspace/contracts.js';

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
export const researchJobSelect = { id: true, ideaId: true, status: true, createdAt: true } as const;
export function projectResearchJob(job: Prisma.ResearchJobGetPayload<{ select: typeof researchJobSelect }>) {
  return output(researchJobDto, { ...job, createdAt: job.createdAt.toISOString() });
}
export const researchEvidenceDto = z.strictObject({
  id: uuid, ideaId: uuid, finding: z.string(),
  origin: z.enum(['EXTERNAL_SOURCE', 'USER_REPORT', 'MODEL_INFERENCE', 'SYNTHETIC']),
  trust: z.enum(['UNASSESSED', 'SOURCE_CHECKED', 'CONTESTED', 'STALE', 'OUT_OF_SCOPE', 'UNVERIFIABLE']),
  sourceUrl: z.url({ protocol: /^https?$/ }).nullable(),
  retrievedAt: z.iso.datetime().nullable(), sourceObservedAt: z.iso.datetime().nullable(),
  geography: z.string().nullable(), sourceTitle: z.string().nullable(), sourcePublisher: z.string().nullable(),
  periodStart: z.iso.date().nullable(), periodEnd: z.iso.date().nullable(), limitations: z.string().nullable()
});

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
