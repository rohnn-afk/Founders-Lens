import { z } from 'zod';
import { uuid } from '../workspace/contracts.js';

export const memoryText = z.string().refine(text => text.isWellFormed() && !text.includes('\0') &&
  text.trim().length > 0 && Array.from(text).length <= 5000);
export const decisionBody = z.strictObject({ approvedText: memoryText.optional() });
const kind = z.enum(['FACT', 'HYPOTHESIS', 'DECISION', 'LEARNING']);
const version = z.number().int().positive();
const source = z.discriminatedUnion('availability', [
  z.strictObject({ availability: z.literal('AVAILABLE'), messageId: uuid, conversationId: uuid,
    messageRole: z.enum(['USER', 'ASSISTANT']) }),
  z.strictObject({ availability: z.enum(['UNKNOWN', 'UNAVAILABLE']), messageId: z.null(),
    conversationId: z.null(), messageRole: z.null() })
]);
export const proposal = z.strictObject({ id: uuid, ideaId: uuid, kind: z.enum([...kind.options, 'CORRECTION']),
  proposedText: memoryText, status: z.enum(['PROPOSED', 'ACCEPTED', 'EDITED_AND_ACCEPTED', 'DISMISSED', 'INVALIDATED']), version, source });
export const confirmed = z.strictObject({ id: uuid, ideaId: uuid, kind, text: memoryText,
  status: z.literal('ACTIVE'), version });
export const proposalList = z.strictObject({ items: z.array(proposal),
  page: z.strictObject({ nextCursor: z.string().nullable(), hasMore: z.boolean() }) });
export type ReviewDecision = { action: 'accept' | 'dismiss'; match: string; key: string; approvedText?: string };
