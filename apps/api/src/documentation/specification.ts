import { z } from 'zod';
import { generation } from '../generation/contracts.js';
import { messageDto, userMessageDto } from '@founders-lens/transcript-contract';
import { acceptanceRef, messageCreate, transcriptQuery } from '../submission/contracts.js';
import { researchEvidenceDto, researchJobDto, researchRequest } from '../research/contracts.js';
import { confirmed, decisionBody, memoryList, memoryPatch, proposal, proposalList, removed, revisionList } from '../memory-review/contracts.js';
import { assumptionCreate, assumptionDto, assumptionPatch, experimentCreate, experimentCreateLegacy, experimentLegacy,
  experimentPatch, experimentPatchLegacy, experimentReceipt, experimentV2, experimentV3, learningCreate, learningCreateLegacy,
  learningLegacy, learningV2, learningV3, linkCreate, linkDto } from '../validation/contracts.js';
import { conversationConsentPatch, conversationCreate, conversationDto, ideaCreate, ideaDetailsPatch, ideaDto, idempotencyKey, listQuery, uuid } from '../workspace/contracts.js';
import { workspacePrefix, type RegisteredOperation } from './routes.js';

const tags = ['Health', 'Ideas', 'Conversations', 'Messages', 'Generation', 'Memory', 'Research', 'Validation'] as const;
type Tag = typeof tags[number];
type Schema = Record<string, unknown>;
const schema = (contract: z.ZodType): Schema => {
  const json = z.toJSONSchema(contract, { io: 'input' });
  delete json.$schema;
  return json;
};
const id = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
const time = '2026-01-01T00:00:00.000Z';
const idea = { id, title: 'Synthetic study planner', status: 'ACTIVE', version: 1, createdAt: time, updatedAt: time };
const conversation = { id: otherId, ideaId: id, status: 'ACTIVE', proactiveResearch: false, version: 1, createdAt: time };
const message = { id, conversationId: otherId, sequence: 1, role: 'USER', content: 'Compare two study schedules.', createdAt: time };
const page = { hasMore: false, nextCursor: null };
const researchJob = { id: otherId, ideaId: id, status: 'QUEUED', createdAt: time,
  question: 'Compare synthetic examples.', geography: null, failure: null };
const assumption = { id: otherId, ideaId: id, version: 1, status: 'PROPOSED', statement: 'Customers will return weekly.' };
const experimentDraft = { title: 'Weekly trial', method: 'Invite five founders.', hypothesis: 'Three founders will return.' };
const experiment = { id: otherId, ideaId: id, version: 1, status: 'SUGGESTED' };
const evidenceLink = { assumptionId: id, evidenceId: otherId, relationship: 'CHALLENGES' };
const listIdeaDto = ideaDto.extend({ status: ideaDto.shape.status.extract(['ACTIVE', 'ARCHIVED']) });
const activeIdeaDto = ideaDto.extend({ status: z.literal('ACTIVE') });
const activeConversationDto = conversationDto.extend({ status: z.literal('ACTIVE') });
const savedMessageDto = userMessageDto;

function pageOf(item: z.ZodType) {
  return z.strictObject({ items: z.array(item), page: z.strictObject({ hasMore: z.boolean(), nextCursor: z.string().nullable() }) });
}

function json(schema: Schema, example: unknown) {
  return { 'application/json': { schema, example } };
}

function success(contract: z.ZodType, example: unknown, description = 'Successful response') {
  return { description, content: json(schema(contract), example) };
}

function parameter(name: string, location: 'path' | 'query' | 'header', description: string, shape: Schema, example?: unknown) {
  return { name, in: location, required: location !== 'query', description, schema: shape, example };
}

const key = parameter('Idempotency-Key', 'header', 'Send exactly one key. Reuse it only for a retry of the same request.', schema(idempotencyKey), 'example-retry-key');
const listLimit = parameter('limit', 'query', 'Decimal digits representing a page size from 1 to 100.', {
  ...schema(listQuery.shape.limit), default: '25', description: 'Numeric value must be between 1 and 100.'
}, '25');
const workspaceQuery = [listLimit, parameter('cursor', 'query', 'Opaque continuation from the preceding page. Scoped to the signed-in account and collection.', schema(listQuery.shape.cursor))];
const experimentProjection = (values: string[]) => parameter('projectionVersion', 'query',
  'Use version 3 for the current experiment representation. Omission selects the historical version.',
  { type: 'string', enum: values, default: '1' }, '3');
const validationMatch = parameter('If-Match', 'header', 'Strong validator from the reviewed resource version.',
  { type: 'string', pattern: '^"v[1-9][0-9]*"$' }, '"v1"');
const messagesQuery = [listLimit, parameter('cursor', 'query', 'Opaque continuation scoped to the account, idea, conversation and page size.', schema(transcriptQuery.shape.cursor))];
const body = (shape: Schema, example: unknown, limit: string) => ({
  required: true, description: 'Strict JSON object. Maximum body size is ' + limit + '.', content: json(shape, example)
});
const ideaBody = body(schema(ideaCreate), { title: idea.title }, '64 KiB');
const conversationBody = body(schema(conversationCreate), { title: 'First planning session', proactiveResearch: false }, '64 KiB');
const messageBody = body(schema(messageCreate), { clientSubmissionId: otherId, content: message.content }, '128 KiB');
const textRule = 'Text must be well-formed Unicode and cannot contain NUL. Length limits count Unicode code points.';
const workspacePaging = 'Ordered by most recently updated first with descending ID as the tie-breaker. Pass page.nextCursor unchanged to continue when page.hasMore is true. The final page has a null cursor.';
const transcriptPaging = 'Ordered by logical turn, with user text before assistant text. Pass page.nextCursor unchanged with the same limit. The final page has a null cursor.';

const errorContract = z.strictObject({ error: z.strictObject({
  code: z.string(), message: z.string(), requestId: uuid, retryable: z.boolean()
}) });
const errors = {
  400: ['VALIDATION_ERROR', 'Invalid path, query, header or body.', false],
  401: ['UNAUTHENTICATED', 'Authentication is required.', false],
  403: ['ACCOUNT_UNAVAILABLE', 'The account is unavailable. A disallowed browser origin receives an empty 403.', false],
  404: ['RESOURCE_NOT_FOUND', 'The requested resource is unavailable or outside the caller’s authorized scope. Some route restrictions return an empty 404.', false],
  406: ['NOT_ACCEPTABLE', 'Accept must allow an event stream.', false],
  409: ['IDEMPOTENCY_KEY_REUSED', 'An idempotency key or submission identifier conflicts with a prior intent, or a generation is already in progress.', false],
  412: ['PRECONDITION_FAILED', 'The idea version changed. Reload before editing again.', false],
  413: ['PAYLOAD_TOO_LARGE', 'The request body is too large.', false],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'The request must contain JSON.', false],
  428: ['PRECONDITION_REQUIRED', 'The current idea version is required.', false],
  429: ['QUOTA_EXCEEDED', 'The submission quota is exhausted.', false],
  500: ['INTERNAL_ERROR', 'An internal error occurred.', false],
  503: ['DEPENDENCY_UNAVAILABLE', 'A required dependency, clearance or projection is unavailable.', true]
} as const;
const baseErrors = [400, 401, 403, 500, 503] as const;

type Operation = {
  operationId: string;
  tag: Tag;
  summary: string;
  description: string;
  responses: Record<string, { description: string; content?: Record<string, { schema: Schema; example: unknown }>;
    headers?: Record<string, unknown> }>;
  parameters?: ReturnType<typeof parameter>[];
  requestBody?: ReturnType<typeof body>;
  extraErrors?: (keyof typeof errors)[];
};
const generationPath = workspacePrefix + '/generations/' + id;
const reference = { messageId: id, generationId: id, statusUrl: generationPath, eventsUrl: generationPath + '/events' };
const links = acceptanceRef.extend({ statusUrl: z.string(), eventsUrl: z.string() });
const eventNote = 'The events URL is available only when the isolated generation stream is mounted.';
const location = { Location: { description: 'Relative resource URL.', schema: { type: 'string' } } };

const catalog: Record<string, Operation> = {
  'get /health/live': {
    operationId: 'getLiveness', tag: 'Health', summary: 'Check process liveness',
    description: 'Reports whether the HTTP process is serving traffic. The response body is empty.',
    responses: { 200: { description: 'Process is serving HTTP.' } }
  },
  'get /health/ready': {
    operationId: 'getReadiness', tag: 'Health', summary: 'Check workspace readiness',
    description: 'Checks the configured runtime dependencies and current authority clearance. The response body is empty.',
    responses: { 200: { description: 'Runtime is ready.' }, 503: { description: 'Readiness is unconfigured or a runtime check failed.' } }
  },
  'get /ideas': {
    operationId: 'listIdeas', tag: 'Ideas', summary: 'List owned ideas', description: workspacePaging,
    parameters: workspaceQuery, extraErrors: [404], responses: { 200: success(pageOf(listIdeaDto), { items: [idea], page }) }
  },
  'post /ideas': {
    operationId: 'createIdea', tag: 'Ideas', summary: 'Create an idea',
    description: 'Create an owned idea with idempotent retries. The title must contain a non-whitespace character. ' + textRule,
    parameters: [key], requestBody: ideaBody, extraErrors: [409, 413, 415],
    responses: { 201: { ...success(listIdeaDto, idea, 'Idea created or original result replayed.'), headers: {
      ...location, ETag: { description: 'Current version validator.', schema: { type: 'string' }, example: '"v1"' }
    } } }
  },
  'get /ideas/:ideaId': {
    operationId: 'getIdea', tag: 'Ideas', summary: 'Read an owned idea', description: 'Returns the current projection of an owned active idea.',
    extraErrors: [404], responses: { 200: success(activeIdeaDto, idea) }
  },
  'patch /ideas/:ideaId': {
    operationId: 'editIdea', tag: 'Ideas', summary: 'Edit an owned idea',
    description: 'Update the title or summary of an active idea. A title must contain a non-whitespace character. Send null to clear the summary. ' + textRule,
    parameters: [parameter('If-Match', 'header', 'Strong version validator from the current idea.', { type: 'string', pattern: '^"v[0-9]+"$' }, '"v1"')],
    requestBody: body(schema(ideaDetailsPatch), { title: 'Revised study planner' }, '64 KiB'),
    extraErrors: [404, 412, 413, 415, 428],
    responses: { 200: { ...success(activeIdeaDto, { ...idea, version: 2 }), headers: {
      ETag: { description: 'Updated version validator.', schema: { type: 'string' }, example: '"v2"' }
    } } }
  },
  'get /ideas/:ideaId/conversations': {
    operationId: 'listConversations', tag: 'Conversations', summary: 'List conversations for an owned idea',
    description: 'Lists active conversations for an active idea. ' + workspacePaging, parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: { ...success(pageOf(activeConversationDto), { items: [conversation], page }), headers: {
      'X-Workspace-Conversation-Creation': { description: 'Present when the local conversation creation route is admitted.',
        schema: { type: 'string', enum: ['enabled'] } }
    } } }
  },
  'post /ideas/:ideaId/conversations': {
    operationId: 'createConversation', tag: 'Conversations', summary: 'Create a conversation',
    description: 'Creates a conversation under the owned idea. Each successful request creates a conversation. ' + textRule,
    requestBody: conversationBody, extraErrors: [404, 413, 415], responses: { 201: success(activeConversationDto, conversation) }
  },
  'get /conversations/:conversationId': {
    operationId: 'getConversation', tag: 'Conversations', summary: 'Read an owned conversation',
    description: 'Returns an active conversation in an active idea after checking account and parent access.',
    extraErrors: [404], responses: { 200: { ...success(activeConversationDto, conversation), headers: {
      'X-Workspace-Message-Save': { description: 'Present when the local save-only message route is admitted.',
        schema: { type: 'string', enum: ['enabled'] } },
      'X-Workspace-Research-Consent': { description: 'Present when local consent updates are available.',
        schema: { type: 'string', enum: ['enabled'] } }
    } } }
  },
  'patch /conversations/:conversationId': {
    operationId: 'updateConversationResearchConsent', tag: 'Conversations', summary: 'Update proactive research consent',
    description: 'Set consent for new automatic research in this conversation. Accepted jobs retain their lifecycle.',
    parameters: [parameter('If-Match', 'header', 'Strong version validator from the current conversation.',
      { type: 'string', pattern: '^"v[1-9][0-9]*"$' }, '"v1"')],
    requestBody: body(schema(conversationConsentPatch), { proactiveResearch: true }, '64 KiB'),
    extraErrors: [404, 412, 413, 415, 428],
    responses: { 200: { ...success(activeConversationDto, { ...conversation, proactiveResearch: true, version: 2 }),
      headers: { ETag: { description: 'Updated version validator.', schema: { type: 'string' }, example: '"v2"' } } } }
  },
  'get /ideas/:ideaId/assumptions': {
    operationId: 'getIdeasIdeaIdAssumptions', tag: 'Validation', summary: 'List assumptions', description: workspacePaging,
    parameters: workspaceQuery, extraErrors: [404], responses: { 200: success(pageOf(assumptionDto), { items: [assumption], page }) }
  },
  'post /ideas/:ideaId/assumptions': {
    operationId: 'postIdeasIdeaIdAssumptions', tag: 'Validation', summary: 'Create an assumption', description: 'Creates a proposed assumption for founder review.',
    requestBody: body(schema(assumptionCreate), { statement: assumption.statement }, '64 KiB'),
    extraErrors: [404, 413, 415], responses: { 201: success(assumptionDto, assumption) }
  },
  'patch /assumptions/:assumptionId': {
    operationId: 'patchAssumptionsAssumptionId', tag: 'Validation', summary: 'Update an assumption', description: 'Applies an explicit versioned founder decision.',
    parameters: [validationMatch], requestBody: body(schema(assumptionPatch), { status: 'ACTIVE' }, '64 KiB'),
    extraErrors: [404, 409, 412, 413, 415, 428], responses: { 200: success(assumptionDto, { ...assumption, status: 'ACTIVE', version: 2 }) }
  },
  'get /assumptions/:assumptionId/evidence-links': {
    operationId: 'getAssumptionsAssumptionIdEvidenceLinks', tag: 'Validation', summary: 'List evidence associations',
    description: 'Returns same-idea relationships ordered by creation time and evidence ID.',
    parameters: workspaceQuery, extraErrors: [404], responses: { 200: success(pageOf(linkDto), { items: [evidenceLink], page }) }
  },
  'post /assumptions/:assumptionId/evidence-links': {
    operationId: 'postAssumptionsAssumptionIdEvidenceLinks', tag: 'Validation', summary: 'Associate evidence',
    description: 'Creates or reuses the same relationship to authorized evidence in this idea. A different relationship returns EVIDENCE_LINK_CONFLICT.',
    requestBody: body(schema(linkCreate), { evidenceId: otherId, relationship: 'CHALLENGES' }, '64 KiB'),
    extraErrors: [404, 409, 413, 415], responses: { 201: success(linkDto, evidenceLink) }
  },
  'delete /assumptions/:assumptionId/evidence-links/:evidenceId': {
    operationId: 'deleteAssumptionsAssumptionIdEvidenceLinksEvidenceId', tag: 'Validation', summary: 'Remove an evidence association',
    description: 'Removes the relationship and preserves the underlying evidence.',
    extraErrors: [404], responses: { 204: { description: 'No content' } }
  },
  'get /ideas/:ideaId/experiments': {
    operationId: 'getIdeasIdeaIdExperiments', tag: 'Validation', summary: 'List experiments', description: 'Lists authorized experiments with a projection-bound cursor.',
    parameters: [...workspaceQuery, experimentProjection(['1', '2', '3'])], extraErrors: [404],
    responses: { 200: success(z.union([pageOf(experimentLegacy), pageOf(experimentV2), pageOf(experimentV3)]),
      { items: [{ ...experiment, ...experimentDraft, successCriteria: null }], page }) }
  },
  'post /ideas/:ideaId/experiments': {
    operationId: 'postIdeasIdeaIdExperiments', tag: 'Validation', summary: 'Record an experiment draft',
    description: 'Version 3 creates a suggested experiment and returns its original minimal receipt. Fresh version-1 requests fail with EXPERIMENT_HYPOTHESIS_REQUIRED.',
    parameters: [key, experimentProjection(['1', '3'])],
    requestBody: body(schema(z.union([experimentCreate, experimentCreateLegacy])), experimentDraft, '64 KiB'),
    extraErrors: [404, 409, 413, 415],
    responses: { 201: { ...success(z.union([experimentReceipt, experimentLegacy]), experiment),
      headers: { ETag: { description: 'Original acceptance version.', schema: { type: 'string' } } } } }
  },
  'patch /experiments/:experimentId': {
    operationId: 'patchExperimentsExperimentId', tag: 'Validation', summary: 'Update or confirm an experiment',
    description: 'Applies the founder’s versioned edit or lifecycle decision.',
    parameters: [validationMatch, experimentProjection(['1', '3'])],
    requestBody: body(schema(z.union([experimentPatch, experimentPatchLegacy])), { status: 'PLANNED' }, '64 KiB'),
    extraErrors: [404, 409, 412, 413, 415, 428],
    responses: { 200: success(z.union([experimentLegacy, experimentV3]),
      { ...experiment, ...experimentDraft, status: 'PLANNED', version: 2, successCriteria: null }) }
  },
  'get /ideas/:ideaId/learnings': {
    operationId: 'getIdeasIdeaIdLearnings', tag: 'Validation', summary: 'List saved learning',
    description: 'Returns founder learning with a projection-bound cursor. V3 distinguishes unknown and recorded evidence linkage.',
    parameters: [...workspaceQuery, experimentProjection(['1', '2', '3'])], extraErrors: [404],
    responses: { 200: success(z.union([pageOf(learningLegacy), pageOf(learningV2), pageOf(learningV3)]), { items: [], page }) }
  },
  'post /experiments/:experimentId/learnings': {
    operationId: 'postExperimentsExperimentIdLearnings', tag: 'Validation', summary: 'Save experiment learning',
    description: 'Atomically records founder learning and the complete evidence selection.',
    parameters: [key, experimentProjection(['1', '2', '3'])], extraErrors: [404, 409, 413, 415],
    requestBody: body(schema(z.union([learningCreateLegacy, learningCreate])), { interpretation: 'Review the test.' }, '64 KiB'),
    responses: { 201: success(z.union([learningLegacy, learningV2, learningV3]),
      { id: otherId, ideaId: id, experimentId: otherId, observation: null,
        interpretation: 'Review the test.', evidenceLinkage: 'RECORDED', evidenceIds: [] }) }
  },
  'get /ideas/:ideaId/research-jobs': {
    operationId: 'listResearchJobs', tag: 'Research', summary: 'List research jobs',
    description: 'Returns authorized jobs ordered by creation time and ID, newest first.',
    parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: success(pageOf(researchJobDto), { items: [researchJob], page }) }
  },
  'get /ideas/:ideaId/memory': {
    operationId: 'getIdeasIdeaIdMemory', tag: 'Memory', summary: 'List approved memory',
    description: 'Lists active memory for the authorized idea.', parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: success(memoryList, { items: [], page }) }
  },
  'get /ideas/:ideaId/memory-proposals': {
    operationId: 'getIdeasIdeaIdMemoryProposals', tag: 'Memory', summary: 'List memory proposals',
    description: 'Lists pending proposals for the authorized idea.', parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: success(proposalList, { items: [], page }) }
  },
  'get /memory/:memoryId/revisions': {
    operationId: 'getMemoryMemoryIdRevisions', tag: 'Memory', summary: 'List memory revisions',
    description: 'Returns authorized revision history.', parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: success(revisionList, { items: [], page }) }
  },
  'patch /memory/:memoryId': {
    operationId: 'patchMemoryMemoryId', tag: 'Memory', summary: 'Correct or remove approved memory',
    description: 'Applies a versioned founder correction or removal.', parameters: [validationMatch],
    requestBody: body(schema(memoryPatch), { text: 'Approved evaluation fact.' }, '64 KiB'),
    extraErrors: [404, 409, 412, 413, 415, 428],
    responses: { 200: { ...success(z.union([confirmed, removed]),
      { id, ideaId: otherId, kind: 'FACT', version: 2, text: 'Approved evaluation fact.', status: 'ACTIVE' }),
      headers: { ETag: { description: 'Current memory version.', schema: { type: 'string' } } } } }
  },
  'post /memory-proposals/:proposalId/accept': {
    operationId: 'postMemoryProposalsProposalIdAccept', tag: 'Memory', summary: 'Approve a memory proposal',
    description: 'Accepts the reviewed proposal, with optional founder edits.', parameters: [key, validationMatch],
    requestBody: { ...body(schema(decisionBody), { approvedText: 'Approved evaluation fact.' }, '64 KiB'), required: false },
    extraErrors: [404, 409, 412, 413, 415, 428],
    responses: { 200: { ...success(confirmed,
      { id, ideaId: otherId, kind: 'FACT', version: 1, text: 'Approved evaluation fact.', status: 'ACTIVE' }),
      headers: { ETag: { description: 'Accepted memory version.', schema: { type: 'string' } } } } }
  },
  'post /memory-proposals/:proposalId/dismiss': {
    operationId: 'postMemoryProposalsProposalIdDismiss', tag: 'Memory', summary: 'Dismiss a memory proposal',
    description: 'Records the founder’s decision to dismiss the reviewed proposal.', parameters: [key, validationMatch],
    extraErrors: [404, 409, 412, 428],
    responses: { 200: { ...success(proposal, { id, ideaId: otherId, kind: 'FACT', proposedText: 'Evaluation fact.',
      status: 'DISMISSED', version: 2, source: { availability: 'UNKNOWN', messageId: null, conversationId: null, messageRole: null } }),
      headers: { ETag: { description: 'Current proposal version.', schema: { type: 'string' } } } } }
  },
  'post /ideas/:ideaId/research-jobs': {
    operationId: 'requestResearch', tag: 'Research', summary: 'Request targeted research',
    description: 'Accepts a manual request and returns the committed job. Retry uncertain admission with the original key.',
    parameters: [key], requestBody: body(schema(researchRequest), { question: 'Compare synthetic examples.' }, '64 KiB'),
    extraErrors: [404, 409, 413, 415, 429],
    responses: { 202: { ...success(researchJobDto, researchJob), headers: {
      Location: { description: 'Path of the committed research job.', schema: { type: 'string' } }
    } } }
  },
  'get /research-jobs/:researchJobId': {
    operationId: 'getResearchJob', tag: 'Research', summary: 'Read a research job',
    description: 'Returns the current durable status after checking idea ownership and privacy clearance.',
    extraErrors: [404], responses: { 200: success(researchJobDto, researchJob) }
  },
  'get /ideas/:ideaId/evidence': {
    operationId: 'listEvidence', tag: 'Research', summary: 'List evidence',
    description: 'Returns authorized evidence. Synthetic findings carry the SYNTHETIC origin.',
    parameters: workspaceQuery, extraErrors: [404],
    responses: { 200: success(pageOf(researchEvidenceDto), { items: [], page }) }
  },
  'get /conversations/:conversationId/messages': {
    operationId: 'listMessages', tag: 'Messages', summary: 'Read the conversation transcript',
    description: 'Returns the visible text for an active conversation in an active idea. ' + transcriptPaging, parameters: messagesQuery, extraErrors: [404],
    responses: { 200: success(pageOf(messageDto), { items: [message], page }) }
  },
  'post /conversations/:conversationId/messages/save': {
    operationId: 'saveMessage', tag: 'Messages', summary: 'Save a user message',
    description: 'Saves user text without enqueuing generation. Retry the same intent using the original key and submission ID. ' + textRule,
    parameters: [key], requestBody: messageBody, extraErrors: [404, 409, 413, 415], responses: { 201: success(savedMessageDto, message) }
  },
  'post /conversations/:conversationId/messages': {
    operationId: 'submitMessage', tag: 'Generation', summary: 'Submit a message for generation',
    description: 'Accepts messages in the authorized local conversation. Offline development accepts ordinary local text. Groq Free accepts approved synthetic prompts only. Retry with the original key and submission ID. ' + textRule + ' ' + eventNote,
    parameters: [key], requestBody: messageBody, extraErrors: [404, 409, 413, 415, 429],
    responses: { 202: { ...success(links.extend({ status: z.literal('PENDING') }), { ...reference, status: 'PENDING' }), headers: location } }
  },
  'get /conversations/:conversationId/submissions/:clientSubmissionId': {
    operationId: 'getSubmission', tag: 'Generation', summary: 'Recover submission identifiers',
    description: 'Finds the accepted submission by its client ID in the admitted conversation. ' + eventNote,
    extraErrors: [404], responses: { 200: success(links.extend({ clientSubmissionId: uuid }), { ...reference, clientSubmissionId: otherId }) }
  },
  'get /generations/:generationId': {
    operationId: 'getGeneration', tag: 'Generation', summary: 'Read generation status',
    description: 'Returns the current status of an authorized generation within the admitted local conversation.',
    extraErrors: [404], responses: { 200: success(generation, {
      id, conversationId: otherId, triggerMessageId: id, status: 'PENDING', selected: false, createdAt: time
    }) }
  },
  'get /generations/:generationId/events': {
    operationId: 'observeGeneration', tag: 'Generation', summary: 'Observe committed generation state',
    description: 'Isolated local SSE. Authenticate again on reconnect and use the status endpoint and transcript for recovery. Last-Event-ID is rejected. The offline provider emits state and terminal notifications without provisional text.',
    extraErrors: [404, 406, 429],
    responses: { 200: { description: 'Ordered state changes or one terminal notification. Disconnect leaves the generation running.',
      content: { 'text/event-stream': {
        schema: { type: 'string' },
        example: 'event: generation.status\ndata: ' + JSON.stringify({
          schemaVersion: 1, generationId: id, emittedAt: time, status: 'RUNNING'
        }) + '\n\n'
      } } } }
  }
};

export function openApi(health: readonly RegisteredOperation[], workspace: readonly RegisteredOperation[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  const usedTags = new Set<Tag>();
  for (const { routes, prefix } of [{ routes: health, prefix: '' }, { routes: workspace, prefix: workspacePrefix }]) {
    for (const { method, path } of routes) {
      const operation = catalog[method + ' ' + path];
      if (!operation) throw new Error('Missing API documentation for ' + method + ' ' + path);
      const { tag, parameters, extraErrors, description, responses, ...fields } = operation;
      usedTags.add(tag);
      const protectedRoute = prefix === workspacePrefix;
      const template = prefix + path.replace(/:(\w+)/g, '{$1}');
      const pathParameters = [...path.matchAll(/:(\w+)/g)].map(([, name]) =>
        parameter(name!, 'path', 'Resource identifier in UUID format.', schema(uuid), id));
      const failures = protectedRoute ? Object.fromEntries([...baseErrors, ...extraErrors ?? []].map(status => {
        const [code, message, retryable] = errors[status];
        return [status, { description: message, content: json(schema(errorContract), { error: { code, message, requestId: id, retryable } }) }];
      })) : {};
      const pathItem = paths[template] ??= {};
      pathItem[method] = {
        ...fields, tags: [tag], description: description + (protectedRoute && !parameters?.some(param => param.in === 'query')
          ? ' Query parameters are rejected.' : ''),
        security: protectedRoute ? [{ ClerkBearer: [] }] : [],
        parameters: [...pathParameters, ...parameters ?? []], responses: { ...responses, ...failures }
      };
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Founder’s Lens API', version: '1.0.0', description: 'Operations mounted in this API runtime. Examples use synthetic data.' },
    servers: [{ url: '/' }],
    tags: tags.filter(name => usedTags.has(name)).map(name => ({ name })),
    paths,
    components: { securitySchemes: { ClerkBearer: {
      type: 'http', scheme: 'bearer', bearerFormat: 'JWT',
      description: 'Short-lived Clerk session token from the configured signed-in frontend. Account binding and authorization apply.'
    } } }
  };
}
