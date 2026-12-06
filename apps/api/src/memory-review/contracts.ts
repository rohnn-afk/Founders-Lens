import { z } from 'zod';
import { uuid } from '../workspace/contracts.js';

export const memoryText = z.string().refine(text => text.isWellFormed() && !text.includes('\0') &&
  text.trim().length > 0 && Array.from(text).length <= 5000);
export const decisionBody = z.strictObject({ approvedText: memoryText.optional() });
const kind = z.enum(['FACT', 'HYPOTHESIS', 'DECISION', 'LEARNING']);
const version = z.number().int().positive();
export const memorySource = z.discriminatedUnion('availability', [
  z.strictObject({ availability: z.literal('AVAILABLE'), messageId: uuid, conversationId: uuid,
    messageRole: z.enum(['USER', 'ASSISTANT']) }),
  z.strictObject({ availability: z.enum(['UNKNOWN', 'UNAVAILABLE']), messageId: z.null(),
    conversationId: z.null(), messageRole: z.null() })
]);
export const proposal = z.strictObject({ id: uuid, ideaId: uuid, kind: z.enum([...kind.options, 'CORRECTION']),
  proposedText: memoryText, status: z.enum(['PROPOSED', 'ACCEPTED', 'EDITED_AND_ACCEPTED', 'DISMISSED', 'INVALIDATED']), version,
  source: memorySource });
const memoryIdentity = { id: uuid, ideaId: uuid, kind, version };
export const confirmed = z.strictObject({ ...memoryIdentity, text: memoryText, status: z.literal('ACTIVE') });
export const removed = z.strictObject({ ...memoryIdentity, text: z.literal(''), status: z.literal('REMOVED') });
export const memoryPatch = z.union([z.strictObject({ text: memoryText }), z.strictObject({ status: z.literal('REMOVED') })]);
const origin = z.enum(['PROPOSAL', 'FOUNDER_CORRECTION', 'REMOVAL', 'UNKNOWN']);
const provenance = z.strictObject({ origin, source: memorySource });
export const activeMemory = confirmed.extend({ provenance });
export const revision = z.strictObject({ id: uuid, memoryId: uuid, version, text: z.union([memoryText, z.literal('')]),
  createdAt: z.iso.datetime(), provenance });
const page = z.strictObject({ nextCursor: z.string().nullable(), hasMore: z.boolean() });
export const proposalList = z.strictObject({ items: z.array(proposal),
  page });
export const memoryList = z.strictObject({ items: z.array(activeMemory), page });
export const revisionList = z.strictObject({ items: z.array(revision), page });
export type ReviewDecision = { action: 'accept' | 'dismiss'; match: string; key: string; approvedText?: string };
