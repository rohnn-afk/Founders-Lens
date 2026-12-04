import { z } from 'zod';

const assistantCitation = z.strictObject({
  claimText: z.string().min(1).max(1000), evidenceId: z.uuid(), qualification: z.string().min(1).max(1000).optional()
});
export const assistantContent = z.strictObject({
  schemaVersion: z.literal(1), primaryStrategy: z.enum(['EXPLORE', 'CHALLENGE', 'INFORM', 'COMPARE', 'ACT', 'REFLECT']),
  citationRefs: z.array(assistantCitation).max(20), proposalIds: z.tuple([]), actions: z.tuple([]),
  card: z.strictObject({ type: z.literal('experiment'), hypothesis: z.string().min(1).max(2000),
    plan: z.string().min(1).max(3000), successSignals: z.array(z.string().min(1).max(1000)).min(1).max(6),
    timebox: z.string().min(1).max(200) }).optional(),
  nextQuestion: z.string().min(1).max(2000).optional()
});

const fields = {
  id: z.uuid(), conversationId: z.uuid(), sequence: z.number().int().positive(),
  content: z.string(), createdAt: z.iso.datetime()
};
export const userMessageDto = z.strictObject({ ...fields, role: z.literal('USER') });
export const messageDto = z.discriminatedUnion('role', [
  userMessageDto,
  z.strictObject({ ...fields, role: z.literal('ASSISTANT'), assistantContent: assistantContent.optional() })
]);
export type Message = z.infer<typeof messageDto>;
export type AssistantContent = z.infer<typeof assistantContent>;
