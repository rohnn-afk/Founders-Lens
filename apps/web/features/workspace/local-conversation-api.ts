// Browser transport for the opted-in local workspace. Clerk credentials exist
// only in the request, and uncertain saves retain their original in-memory intent.
import type { Acceptance, ActiveMemory, ConfirmedMemory, Conversation, Generation, Idea, IdeaEdit, MemoryProposal, MemoryProvenance, MemoryRevision, Message, MessageApi, MessageBody, Page, Reply, ResearchEvidence, ResearchJob, SavedMessageApi, WorkspaceApi } from './contracts';

import { messageDto } from '@founders-lens/transcript-contract';
import { workspaceEndpoints } from './endpoints';
import { waitForTerminalEvent } from './generation-events';
import type { Assumption, EvidenceLink, Experiment, ExperimentReceipt, Learning } from './contracts';

const { origin, api: endpoint } = workspaceEndpoints();
const ideaPath = (id: string) => '/ideas/' + encodeURIComponent(id);
const conversationPath = (id: string) => '/conversations/' + encodeURIComponent(id);
const withCursor = (path: string, cursor: string | null) => cursor ? path + '?cursor=' + encodeURIComponent(cursor) : path;
const v3 = (path: string) => path + (path.includes('?') ? '&' : '?') + 'projectionVersion=3';
const assumptionPath = (id: string) => '/assumptions/' + encodeURIComponent(id);
const assumption = (row: Assumption, ideaId: string) => row?.ideaId === ideaId && typeof row.id === 'string'
  && positiveInteger(row.version) && typeof row.statement === 'string'
  && ['PROPOSED', 'ACTIVE', 'REVISED', 'ARCHIVED', 'DISMISSED'].includes(row.status);
const experimentReceipt = (row: ExperimentReceipt, ideaId: string) => row?.ideaId === ideaId && typeof row.id === 'string'
  && positiveInteger(row.version) && ['SUGGESTED', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(row.status);
const experiment = (row: Experiment, ideaId: string) => experimentReceipt(row, ideaId) && typeof row.hypothesis === 'string'
  && [row.title, row.method, row.successCriteria, row.assumptionId ?? null].every(nullableText);
const link = (row: EvidenceLink, id: string) => row?.assumptionId === id && typeof row.evidenceId === 'string'
  && ['SUPPORTS', 'CHALLENGES', 'INCONCLUSIVE'].includes(row.relationship);

const nullableText = (value: unknown) => value === null || typeof value === 'string';
const learning = (row: Learning, ideaId: string) => row?.ideaId === ideaId && typeof row.id === 'string' &&
  nullableText(row.experimentId) && nullableText(row.observation) && typeof row.interpretation === 'string' &&
  (row.evidenceLinkage === 'LEGACY_UNKNOWN' ? row.evidenceIds === null :
    row.evidenceLinkage === 'RECORDED' && Array.isArray(row.evidenceIds) && row.evidenceIds.length <= 20 &&
    row.evidenceIds.every((id, index) => typeof id === 'string' && (index === 0 || (row.evidenceIds[index - 1] ?? '') < id)));
function researchJob(row: ResearchJob, ideaId: string) {
  return row?.ideaId === ideaId && typeof row.id === 'string' && typeof row.question === 'string' &&
    timestamp(row.createdAt) && nullableText(row.geography) && nullableText(row.failure) &&
    ['QUEUED', 'RUNNING', 'SUCCEEDED', 'INSUFFICIENT_EVIDENCE', 'FAILED', 'LIMIT_REACHED', 'CANCELLED'].includes(row.status);
}
function evidence(row: ResearchEvidence, ideaId: string) {
  if (row?.ideaId !== ideaId || typeof row.id !== 'string' || typeof row.finding !== 'string' ||
    !['SYNTHETIC', 'EXTERNAL_SOURCE', 'USER_REPORT', 'MODEL_INFERENCE'].includes(row.origin) ||
    !['UNASSESSED', 'SOURCE_CHECKED', 'CONTESTED', 'STALE', 'OUT_OF_SCOPE', 'UNVERIFIABLE'].includes(row.trust) ||
    ![row.researchJobId, row.sourceTitle, row.sourcePublisher, row.sourceObservedAt, row.retrievedAt,
      row.geography, row.periodStart, row.periodEnd, row.limitations].every(nullableText)) return false;
  if (row.sourceUrl === null) return true;
  const url = typeof row.sourceUrl === 'string' ? URL.parse(row.sourceUrl) : null;
  return Boolean(url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password);
}

function retryAfter(response: Response) {
  if (response.status !== 429 && response.status !== 503) return {};
  const value = response.headers.get('Retry-After');
  if (!value) return {};
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(milliseconds) ? { retryAfterMs: Math.max(0, milliseconds) } : {};
}

function page<T>(value: Page<T>, item: (value: T) => boolean): Page<T> {
  if (!Array.isArray(value?.items) || !value.items.every(item) || typeof value.page?.hasMore !== 'boolean' ||
    (value.page.hasMore ? typeof value.page.nextCursor !== 'string' || !value.page.nextCursor : value.page.nextCursor !== null)) {
    throw new Error('Invalid workspace page');
  }
  return value;
}
const positiveInteger = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const timestamp = (value: unknown) => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
const projectedIdea = (value: unknown): value is Idea =>
  typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string' &&
  'title' in value && typeof value.title === 'string' &&
  (!('summary' in value) || value.summary == null || typeof value.summary === 'string') &&
  'createdAt' in value && timestamp(value.createdAt) &&
  'updatedAt' in value && timestamp(value.updatedAt) &&
  'version' in value && positiveInteger(value.version) &&
  'status' in value && (value.status === 'ACTIVE' || value.status === 'ARCHIVED');
const conversation = (value: Conversation, ideaId?: string) => typeof value?.id === 'string' &&
  typeof value.ideaId === 'string' && (!ideaId || value.ideaId === ideaId) &&
  (value.title == null || typeof value.title === 'string') && ['ACTIVE', 'ARCHIVED'].includes(value.status) &&
  typeof value.proactiveResearch === 'boolean' && positiveInteger(value.version) &&
  (value.createdAt === undefined || timestamp(value.createdAt));
const validMemorySource = (source: MemoryProposal['source']) =>
  source?.availability === 'AVAILABLE' ? typeof source.messageId === 'string' &&
    typeof source.conversationId === 'string' && ['USER', 'ASSISTANT'].includes(source.messageRole ?? '') :
    Boolean(source && ['UNKNOWN', 'UNAVAILABLE'].includes(source.availability) && source.messageId === null &&
      source.conversationId === null && source.messageRole === null);
const validMemoryProvenance = (value: MemoryProvenance) => Boolean(value &&
  ['PROPOSAL', 'FOUNDER_CORRECTION', 'REMOVAL', 'UNKNOWN'].includes(value.origin) && validMemorySource(value.source));
const memory = (value: ConfirmedMemory, ideaId: string) => value?.ideaId === ideaId && typeof value.id === 'string' &&
  ['FACT', 'HYPOTHESIS', 'DECISION', 'LEARNING'].includes(value.kind) && positiveInteger(value.version) &&
  (value.status === 'ACTIVE' ? typeof value.text === 'string' && Boolean(value.text.trim()) :
    value.status === 'REMOVED' && value.text === '');
const message = (value: Message, id: string) => messageDto.safeParse(value).success && value.conversationId === id;

/** Construct session-scoped P8 and opt-in generation transports. */
export function createLocalConversationApi(getToken: (options?: { skipCache?: boolean }) => Promise<string | null>,
  makeKey = () => crypto.randomUUID()) {
  async function authenticatedFetch(path: string, init: RequestInit & { headers: Record<string, string> },
    signal: AbortSignal, retryRead: boolean) {
    const send = async (fresh: boolean) => {
      signal.throwIfAborted();
      const token = await getToken(fresh ? { skipCache: true } : undefined);
      signal.throwIfAborted();
      if (!token) return null;
      const headers = { ...init.headers, Authorization: `Bearer ${token}` };
      return fetch(endpoint + path, { ...init, headers, signal, credentials: 'omit', redirect: 'error', cache: 'no-store' });
    };
    const response = await send(false);
    if (retryRead && !origin.startsWith('https://') && response?.status === 401) {
      await response.body?.cancel().catch(() => {});
      try {
        return await send(true) ?? response;
      } catch {
        signal.throwIfAborted();
        // Keep the original authentication error if refresh cannot finish.
        return response;
      }
    }
    return response;
  }

  async function request<T>(path: string, signal: AbortSignal, decode: (value: T) => T,
    command?: { body: unknown; key?: string; accepted?: boolean; version?: number; review?: boolean }, headers?: (headers: Headers) => void): Promise<Reply<T>> {
    if (window.location.origin !== origin) return { status: 403 };
    const editing = command?.version !== undefined && !command.review;
    const response = await authenticatedFetch(path, { method: editing ? 'PATCH' : command ? 'POST' : 'GET',
      headers: { ...(command && { 'Content-Type': 'application/json' }),
        ...(command?.version !== undefined && { 'If-Match': `"v${command.version}"` }),
        ...(command?.key && { 'Idempotency-Key': command.key }) }, ...(command && command.body !== undefined && { body: JSON.stringify(command.body) }),
    }, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), !command);
    if (!response) return { status: 401 };
    if (response.status === (command && !editing && !command.review ? command.accepted ? 202 : 201 : 200)) {
      const data = decode(await response.json());
      if (signal.aborted) return { status: 503 };
      headers?.(response.headers);
      return { status: command && !editing && !command.review ? 201 : 200, data };
    }
    const id = response.headers.get('X-Request-Id');
    const correlation = id && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
      ? { requestId: id } : {};
    // A closed mount returns a bare 404. It cannot settle a prior save intent.
    if (command?.key && response.status === 404 && !response.headers.get('Content-Type')?.includes('application/json')) {
      return { status: 503, ...correlation };
    }
    switch (response.status) {
      case 400: case 401: case 403: case 404: case 409: case 412: case 413: case 415: case 428: case 429:
        return { status: response.status, ...correlation, ...retryAfter(response) };
      default: return { status: 503, ...correlation, ...retryAfter(response) };
    }
  }
  function verify<T>(test: (value: T) => boolean) {
    return (value: T) => {
      if (!test(value)) throw new Error('Invalid workspace response');
      return value;
    };
  }
  const api: WorkspaceApi = {
    validation: {
      learnings: (id, cursor, signal) => request<Page<Learning>>(v3(withCursor(ideaPath(id) + '/learnings', cursor)), signal,
        value => page(value, row => learning(row, id))),
      createLearning: (idea, experiment, body, key, signal) => request<Learning>(
        v3('/experiments/' + encodeURIComponent(experiment) + '/learnings'), signal,
        verify(row => learning(row, idea) && row.experimentId === experiment), { body, key }),
      assumptions: (id, cursor, signal) => request<Page<Assumption>>(withCursor(ideaPath(id) + '/assumptions', cursor), signal,
        value => page(value, row => assumption(row, id))),
      createAssumption: (id, statement, signal) => request<Assumption>(ideaPath(id) + '/assumptions', signal,
        verify(row => assumption(row, id)), { body: { statement } }),
      patchAssumption: (idea, id, version, body, signal) => request<Assumption>(assumptionPath(id), signal,
        verify(row => assumption(row, idea) && row.id === id && row.version === version + 1), { body, version }),
      links: (id, cursor, signal) => request<Page<EvidenceLink>>(withCursor(assumptionPath(id) + '/evidence-links', cursor), signal,
        value => page(value, row => link(row, id))),
      attach: (id, evidenceId, relationship, signal) => request<EvidenceLink>(assumptionPath(id) + '/evidence-links', signal,
        verify(row => link(row, id) && row.evidenceId === evidenceId && row.relationship === relationship), { body: { evidenceId, relationship } }),
      async detach(id, evidenceId, signal) {
        if (window.location.origin !== origin) return { status: 403 };
        const response = await authenticatedFetch(assumptionPath(id) + '/evidence-links/' + encodeURIComponent(evidenceId),
          { method: 'DELETE', headers: {} }, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), false);
        switch (response?.status) {
          case undefined: return { status: 401 };
          case 204: return { status: 200, data: null };
          case 401: case 403: case 404: case 409: case 429: return { status: response.status };
          default: return { status: 503 };
        }
      },
      experiments: (id, cursor, signal) => request<Page<Experiment>>(v3(withCursor(ideaPath(id) + '/experiments', cursor)), signal,
        value => page(value, row => experiment(row, id))),
      createExperiment: (id, body, key, signal) => request<ExperimentReceipt>(v3(ideaPath(id) + '/experiments'), signal,
        verify(row => experimentReceipt(row, id)), { body, key }),
      patchExperiment: (idea, id, version, body, signal) => request<Experiment>(v3('/experiments/' + encodeURIComponent(id)), signal,
        verify(row => experiment(row, idea) && row.id === id && row.version === version + 1), { body, version })
    },
    research: {
      submit: (id, body, key, signal) => request<ResearchJob>(ideaPath(id) + '/research-jobs', signal,
        verify(value => researchJob(value, id)), { body, key, accepted: true }),
      jobs: (id, cursor, signal) => request<Page<ResearchJob>>(withCursor(ideaPath(id) + '/research-jobs', cursor),
        signal, value => page(value, row => researchJob(row, id))),
      evidence: (id, cursor, signal) => request<Page<ResearchEvidence>>(withCursor(ideaPath(id) + '/evidence', cursor),
        signal, value => page(value, row => evidence(row, id)))
    },
    ideas: (cursor, signal) => request<Page<Idea>>(withCursor('/ideas', cursor), signal, v => page(v, projectedIdea)),
    idea: (id, signal) => request<Idea>(ideaPath(id), signal, verify(v => projectedIdea(v) && v.id === id)),
    async conversations(id, cursor, signal) {
      let canCreate = false;
      const reply = await request<Page<Conversation>>(withCursor(ideaPath(id) + '/conversations', cursor), signal,
        v => page(v, item => conversation(item, id)), undefined,
        headers => { canCreate = !origin.startsWith('https://') && headers.get('X-Workspace-Conversation-Creation') === 'enabled'; });
      return 'data' in reply ? { ...reply, data: { ...reply.data, canCreate } } : reply;
    },
    async conversation(id, signal) {
      const capabilities: Pick<Conversation, 'canReviewMemory' | 'canUpdateResearchConsent' | 'canResearch' | 'canValidate'> = {};
      const reply = await request<Conversation>(conversationPath(id), signal, verify(v => conversation(v) && v.id === id),
        undefined, headers => {
          if (headers.get('X-Workspace-Memory-Review') === 'enabled') capabilities.canReviewMemory = true;
          if (headers.get('X-Workspace-Research-Consent') === 'enabled') capabilities.canUpdateResearchConsent = true;
          if (headers.get('X-Workspace-Research') === 'enabled') capabilities.canResearch = true;
          if (headers.get('X-Workspace-Validation') === 'enabled') capabilities.canValidate = true;
        });
      return 'data' in reply ? { ...reply, data: { ...reply.data, ...capabilities } } : reply;
    },
    updateResearchConsent: (ideaId, id, version, enabled, signal) => request<Conversation>(conversationPath(id), signal,
      verify(value => conversation(value, ideaId) && value.id === id && value.version === version + 1 &&
        value.proactiveResearch === enabled), { version, body: { proactiveResearch: enabled } }),
    memories: (id, cursor, signal) => request<Page<ActiveMemory>>(withCursor(ideaPath(id) + '/memory', cursor), signal,
      value => page(value, row => memory(row, id) && row.status === 'ACTIVE' && validMemoryProvenance(row.provenance))),
    memoryRevisions: (id, cursor, signal) => request<Page<MemoryRevision>>(
      withCursor('/memory/' + encodeURIComponent(id) + '/revisions', cursor), signal, value =>
        page(value, row => row?.memoryId === id && typeof row.id === 'string' && positiveInteger(row.version) &&
          typeof row.text === 'string' && timestamp(row.createdAt) && validMemoryProvenance(row.provenance))),
    patchMemory: (ideaId, id, version, body, signal) => request<ConfirmedMemory>('/memory/' + encodeURIComponent(id), signal,
      verify(row => memory(row, ideaId) && row.id === id && row.version === version + 1 &&
        ('status' in body ? row.status === 'REMOVED' : row.status === 'ACTIVE' && row.text === body.text)),
      { version, body }),
    memoryProposals: (id, cursor, signal) => request<Page<MemoryProposal>>(
      withCursor(ideaPath(id) + '/memory-proposals', cursor), signal, value => page(value, row =>
        row?.ideaId === id && row.status === 'PROPOSED' && typeof row.id === 'string' && positiveInteger(row.version) &&
        typeof row.proposedText === 'string' && typeof row.kind === 'string' &&
        validMemorySource(row.source))),
    reviewMemory: (ideaId, decision, signal) => request('/memory-proposals/' + encodeURIComponent(decision.id) + '/' + decision.action,
      signal, verify((value: { id: string; ideaId: string; version: number; status: string }) => value?.ideaId === ideaId &&
        typeof value.id === 'string' && positiveInteger(value.version) && (decision.action === 'accept' ? value.status === 'ACTIVE' :
          value.id === decision.id && value.status === 'DISMISSED')),
      { key: decision.key, version: decision.version, review: true,
        body: decision.action === 'accept' ? { approvedText: decision.approvedText } : undefined }),
    createConversation: (id, body, signal) => request<Conversation>(ideaPath(id) + '/conversations', signal,
      verify(v => conversation(v, id)), { body }),
    createIdea: (body, key, signal) => origin.startsWith('https://') ? Promise.resolve({ status: 403 }) :
      request<Idea>('/ideas', signal, verify<Idea>(projectedIdea), { body, key })
  };
  const intents = new Map<string, { body: MessageBody; key: string; sending: boolean }>();
  const savedMessages: SavedMessageApi = {
    history: (id, cursor, signal) => request<Page<Message>>(withCursor(conversationPath(id) + '/messages', cursor), signal,
      v => page(v, item => message(item, id))),
    pending: id => intents.get(id)?.body.content,
    clear: id => id === undefined ? intents.clear() : void intents.delete(id),
    async save(id, content, signal) {
      if (signal.aborted) return { status: 503 };
      let intent = intents.get(id);
      if (intent?.sending || (intent && content !== undefined)) return { status: 503 };
      if (content !== undefined) {
        intent = { body: Object.freeze({ content, clientSubmissionId: makeKey() }), key: makeKey(), sending: false };
        intents.set(id, intent);
      }
      if (!intent) return { status: 400 };
      intent.sending = true;
      try {
        const reply = await request<Message>(conversationPath(id) + '/messages/save', signal,
          verify(v => message(v, id) && v.role === 'USER' && v.content === intent.body.content), intent);
        if (reply.status !== 503 && reply.status !== 429 && intents.get(id) === intent) intents.delete(id);
        return reply;
      } catch { return { status: 503 }; }
      finally { intent.sending = false; }
    }
  };
  const messagePath = (id: string) => conversationPath(id) + '/messages';
  const validAcceptance = (value: Acceptance) => typeof value?.messageId === 'string' &&
    typeof value.generationId === 'string' && value.statusUrl === '/api/v1/generations/' + value.generationId &&
    value.eventsUrl === value.statusUrl + '/events';
  const messageApi: MessageApi = {
    history: (id, cursor, signal) => request<Page<Message>>(
      withCursor(conversationPath(id) + '/messages', cursor), signal,
      value => page(value, item => message(item, id))),
    async submit(id, body, key, signal) {
      const reply = await request<Acceptance & { status: 'PENDING' }>(messagePath(id), signal,
        verify(value => validAcceptance(value) && value.status === 'PENDING'), { body, key, accepted: true });
      if ('data' in reply) return reply.status === 201 ? { status: 202, data: reply.data } : { status: 503 };
      return reply;
    },
    correlate: (id, submissionId, signal) =>
      request<Acceptance & { clientSubmissionId: string }>(conversationPath(id) + '/submissions/' +
        encodeURIComponent(submissionId), signal, verify(value => validAcceptance(value) && value.clientSubmissionId === submissionId)),
    generation: {
      async watchTerminal(id, signal) {
        if (origin.startsWith('https://') || window.location.origin !== origin) return false;
        const observation = AbortSignal.any([signal, AbortSignal.timeout(65_000)]);
        const response = await authenticatedFetch('/generations/' + encodeURIComponent(id) + '/events', {
          headers: { Accept: 'text/event-stream' }
        }, observation, true);
        if (!response) return false;
        if (response.status !== 200 || !response.headers.get('Content-Type')?.toLowerCase().startsWith('text/event-stream')) {
          void response.body?.cancel().catch(() => {});
          return false;
        }
        return response.body ? waitForTerminalEvent(response.body, id, observation) : false;
      },
      async status(id, signal) {
        const reply = await request<Generation>('/generations/' + encodeURIComponent(id), signal, verify(value =>
          value?.id === id && typeof value.conversationId === 'string' && typeof value.triggerMessageId === 'string' &&
          typeof value.selected === 'boolean' && typeof value.createdAt === 'string' &&
          (value.status !== 'COMPLETED' || typeof value.outputMessageId === 'string') &&
          ['PENDING', 'RUNNING', 'CANCEL_REQUESTED', 'COMPLETED', 'FAILED', 'CANCELLED'].includes(value.status)));
        if ('data' in reply) return reply.status === 200 ? { status: 200, data: reply.data } : { status: 503 };
        return reply;
      }
    }
  };
  return { api, savedMessages, messageApi,
    async editIdea(id: string, version: number, body: IdeaEdit, signal: AbortSignal): Promise<Reply<Idea>> {
      if (origin.startsWith('https://')) return { status: 403 };
      return request<Idea>(ideaPath(id), signal, verify(v => projectedIdea(v) && v.id === id && v.version === version + 1),
        { body, version });
    },
    async listOwnedIdeas(cursor: string | null, signal: AbortSignal) {
    let canCreate = false;
    let canEdit = false;
    let conversations = false;
    const reply = await request<Page<Idea>>(withCursor('/ideas', cursor), signal, value => page(value, projectedIdea), undefined, headers => {
      canCreate = !origin.startsWith('https://') && headers.get('X-Workspace-Idea-Creation') === 'enabled';
      canEdit = !origin.startsWith('https://') && headers.get('X-Workspace-Idea-Editing') === 'enabled';
      conversations = headers.get('X-Workspace-Conversations') === 'enabled';
    });
    return { reply, canCreate, canEdit, conversations };
  }, async conversationPermissions(id: string, signal: AbortSignal) {
    let generation = false, save = false;
    const reply = await request<Conversation>(conversationPath(id), signal, verify(value => conversation(value) && value.id === id), undefined,
      headers => {
        generation = headers.get('X-Workspace-Generation') === 'enabled';
        save = headers.get('X-Workspace-Message-Save') === 'enabled';
      });
    return reply.status === 200 ? { generation, save } : null;
  } };
}
