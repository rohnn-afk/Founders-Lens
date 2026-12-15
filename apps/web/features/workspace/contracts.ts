import type { Message } from '@founders-lens/transcript-contract';
export type { Message } from '@founders-lens/transcript-contract';

// Browser-side workspace contracts. Views and controllers share these wire
// shapes while the application supplies an API implementation at composition.
// Entity versions support optimistic concurrency for idea edits.
export type Idea = {
  id: string; title: string; summary?: string | null; version: number;
  status: 'ACTIVE' | 'ARCHIVED' | 'DELETION_REQUESTED' | 'PURGING' | 'DELETED';
  createdAt: string; updatedAt: string;
};
export type Conversation = {
  id: string; ideaId: string; title?: string | null; status: 'ACTIVE' | 'ARCHIVED';
  proactiveResearch: boolean; version: number; createdAt?: string; canReviewMemory?: boolean; canUpdateResearchConsent?: boolean;
  canResearch?: boolean;
  canValidate?: boolean;
};
export type Assumption = { id: string; ideaId: string; statement: string; status: string; version: number };
export type EvidenceRelationship = 'SUPPORTS' | 'CHALLENGES' | 'INCONCLUSIVE';
export type EvidenceLink = { assumptionId: string; evidenceId: string; relationship: EvidenceRelationship };
export type ExperimentReceipt = { id: string; ideaId: string; status: string; version: number };
export type Experiment = ExperimentReceipt & { assumptionId?: string | null; title: string | null;
  hypothesis: string; method: string | null; successCriteria: string | null };
export type ExperimentDraft = { title: string; hypothesis: string; method: string; assumptionId?: string; successCriteria?: string };
export type ResearchJob = { id: string; ideaId: string; question: string; geography: string | null; createdAt: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'INSUFFICIENT_EVIDENCE' | 'FAILED' | 'LIMIT_REACHED' | 'CANCELLED';
  failure: string | null };
export type ResearchEvidence = { id: string; ideaId: string; researchJobId: string | null; finding: string; origin: string;
  trust: string; sourceUrl: string | null; sourceTitle: string | null; sourcePublisher: string | null;
  sourceObservedAt: string | null; retrievedAt: string | null; geography: string | null; periodStart: string | null;
  periodEnd: string | null; limitations: string | null };
export type ResearchRequest = { question: string; geography?: string };
export type Page<T> = { items: T[]; page: { nextCursor: string | null; hasMore: boolean } };
export type ConversationPage = Page<Conversation> & { canCreate?: boolean };
export type IdeaCreate = { title: string; summary?: string };
export type IdeaEdit = { title?: string; summary?: string | null };
export type ConversationCreate = { title?: string; proactiveResearch?: false };

// An adapter supplies decoded DTOs and HTTP failures. No credentials belong
// in view state or in the session snapshot used to scope this client.
type ReplyFailure = { status: 400 | 401 | 403 | 404 | 409 | 412 | 413 | 415 | 428 | 429 | 500 | 503;
  requestId?: string; retryAfterMs?: number };
export type Reply<T> = { status: 200 | 201; data: T } | ReplyFailure;
export type Acceptance = { messageId: string; generationId: string; statusUrl: string; eventsUrl: string };
export type MessageBody = Readonly<{ content: string; clientSubmissionId: string }>;
/** Save-only transport has no generation ID, status or event channel. */
export type SavedMessageApi = {
  history(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Message>>>;
  save(id: string, content: string | undefined, signal: AbortSignal): Promise<Reply<Message>>;
  pending(id: string): string | undefined;
  clear(id?: string): void;
};
export type MessageApi = {
  generation?: GenerationApi;
  submit(id: string, body: MessageBody, key: string, signal: AbortSignal): Promise<
    { status: 202; data: Acceptance & { status: 'PENDING' } } | Extract<Reply<never>, { status: number; data?: never }>>;
  correlate(id: string, submissionId: string, signal: AbortSignal): Promise<Reply<Acceptance & { clientSubmissionId: string }>>;
  history(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Message>>>;
};
export type GenerationState = 'PENDING' | 'RUNNING' | 'CANCEL_REQUESTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type Generation = {
  id: string; conversationId: string; triggerMessageId: string; status: GenerationState;
  selected: boolean; createdAt: string; outputMessageId?: string; startedAt?: string; finishedAt?: string;
  error?: { code: string; retryable: boolean };
};
type GenerationFailure = ReplyFailure & { error?: { code: string; requestId: string; retryable: boolean } };
export type GenerationReply = { status: 200 | 202; data: Generation } | GenerationFailure;
export type GenerationApi = {
  status(id: string, signal: AbortSignal): Promise<GenerationReply>;
  watchTerminal?(id: string, signal: AbortSignal): Promise<boolean>;
  cancel?(id: string, key: string, signal: AbortSignal): Promise<GenerationReply>;
  regenerate?(conversationId: string, triggerMessageId: string, key: string, signal: AbortSignal): Promise<GenerationReply>;
};
export type MemoryProposal = {
  id: string; ideaId: string; kind: string; proposedText: string; version: number;
  status: 'PROPOSED' | 'DISMISSED'; source: { availability: 'AVAILABLE' | 'UNKNOWN' | 'UNAVAILABLE';
    messageId: string | null; conversationId: string | null; messageRole: 'USER' | 'ASSISTANT' | null };
};
export type MemoryProvenance = { origin: 'PROPOSAL' | 'FOUNDER_CORRECTION' | 'REMOVAL' | 'UNKNOWN';
  source: MemoryProposal['source'] };
export type ConfirmedMemory = { id: string; ideaId: string; kind: string; text: string;
  version: number; status: 'ACTIVE' | 'REMOVED' };
export type ActiveMemory = ConfirmedMemory & { status: 'ACTIVE'; provenance: MemoryProvenance };
export type MemoryRevision = { id: string; memoryId: string; version: number; text: string;
  createdAt: string; provenance: MemoryProvenance };
export type MemoryPatch = { text: string } | { status: 'REMOVED' };
export type MemoryDecision = { action: 'accept' | 'dismiss'; id: string; version: number; key: string; approvedText?: string };
export type LearningDraft = { observation?: string | null; interpretation: string; evidenceIds: string[] };
export type Learning = { id: string; ideaId: string; experimentId: string | null; observation: string | null; interpretation: string } &
  ({ evidenceLinkage: 'RECORDED'; evidenceIds: string[] } | { evidenceLinkage: 'LEGACY_UNKNOWN'; evidenceIds: null });
export interface WorkspaceApi {
  validation?: {
    learnings(ideaId: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Learning>>>;
    createLearning(ideaId: string, experimentId: string, draft: LearningDraft, key: string, signal: AbortSignal): Promise<Reply<Learning>>;
    assumptions(ideaId: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Assumption>>>;
    createAssumption(ideaId: string, statement: string, signal: AbortSignal): Promise<Reply<Assumption>>;
    patchAssumption(ideaId: string, id: string, version: number, patch: { statement?: string; status?: string }, signal: AbortSignal): Promise<Reply<Assumption>>;
    links(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<EvidenceLink>>>;
    attach(id: string, evidenceId: string, relationship: EvidenceRelationship, signal: AbortSignal): Promise<Reply<EvidenceLink>>;
    detach(id: string, evidenceId: string, signal: AbortSignal): Promise<Reply<null>>;
    experiments(ideaId: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Experiment>>>;
    createExperiment(ideaId: string, draft: ExperimentDraft, key: string, signal: AbortSignal): Promise<Reply<ExperimentReceipt>>;
    patchExperiment(ideaId: string, id: string, version: number, patch: Partial<Pick<ExperimentDraft, 'title' | 'method' | 'hypothesis'>> & { status?: string },
      signal: AbortSignal): Promise<Reply<Experiment>>;
  };
  research?: {
    submit(ideaId: string, body: ResearchRequest, key: string, signal: AbortSignal): Promise<Reply<ResearchJob>>;
    jobs(ideaId: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<ResearchJob>>>;
    evidence(ideaId: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<ResearchEvidence>>>;
  };
  updateResearchConsent?(ideaId: string, id: string, version: number, enabled: boolean, signal: AbortSignal): Promise<Reply<Conversation>>;
  memories?(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<ActiveMemory>>>;
  memoryRevisions?(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<MemoryRevision>>>;
  patchMemory?(ideaId: string, id: string, version: number, body: MemoryPatch,
    signal: AbortSignal): Promise<Reply<ConfirmedMemory>>;
  memoryProposals?(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<Page<MemoryProposal>>>;
  reviewMemory?(ideaId: string, decision: MemoryDecision, signal: AbortSignal): Promise<Reply<{ id: string; version: number }>>;
  ideas(cursor: string | null, signal: AbortSignal): Promise<Reply<Page<Idea>>>;
  idea(id: string, signal: AbortSignal): Promise<Reply<Idea>>;
  conversations(id: string, cursor: string | null, signal: AbortSignal): Promise<Reply<ConversationPage>>;
  conversation(id: string, signal: AbortSignal): Promise<Reply<Conversation>>;
  createIdea(body: Readonly<IdeaCreate>, key: string, signal: AbortSignal): Promise<Reply<Idea>>;
  createConversation(id: string, body: Readonly<ConversationCreate>, signal: AbortSignal): Promise<Reply<Conversation>>;
}
export type WorkspaceSession = Readonly<{ localAccountId: string }>;
export interface SessionSource {
  getSnapshot(): WorkspaceSession | null;
  subscribe(listener: () => void): () => void;
  revalidate(): Promise<void>;
}
export type Scope = { account: string; sessionGeneration: number; routeGeneration: number; signal: AbortSignal };
