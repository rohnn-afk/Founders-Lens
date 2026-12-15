// Shared workspace HTTP boundary; authorization remains in application services.
import type { RequestHandler } from 'express';
import { isConversationSubmission, traceSubmissionFailure } from '../security/request-context.js';

export const localWorkspaceOrigin = 'http://127.0.0.1:3000';

/** Enforce the selected workspace origin, route capabilities and preflight headers. */
export function workspaceCors(allowCreate: boolean, conversations?: { create: boolean; save: boolean; consent?: boolean },
  generationConversation?: string | true, origin = localWorkspaceOrigin, allowEdit = false, allowMemoryReview = false,
  allowResearch = false, allowValidation = false): RequestHandler {
  const editEnabled = allowEdit && origin === localWorkspaceOrigin;
  return (request, response, next) => {
    const path = request.path;
    const allowSubmission = Boolean(generationConversation);
    const ideas = path === '/ideas';
    const edit = editEnabled && /^\/ideas\/[^/]+$/.test(path);
    const consent = conversations?.consent && /^\/conversations\/[^/]+$/.test(path);
    const conversationCollection = /^\/ideas\/[^/]+\/conversations$/.test(path);
    const conversationRead = conversations && (conversationCollection || /^\/ideas\/[^/]+$/.test(path) ||
      /^\/conversations\/[^/]+(?:\/messages)?$/.test(path));
    const save = conversations?.save && /^\/conversations\/[^/]+\/messages\/save$/.test(path);
    const submit = allowSubmission && /^\/conversations\/[^/]+\/messages$/.test(path);
    const generationRead = allowSubmission && (submit || /^\/generations\/[^/]+(?:\/events)?$/.test(path) ||
      /^\/conversations\/[^/]+\/submissions\/[^/]+$/.test(path));
    const memoryList = allowMemoryReview && (/^\/ideas\/[^/]+\/memory(?:-proposals)?$/.test(path) ||
      /^\/memory\/[^/]+\/revisions$/.test(path));
    const memoryPatch = allowMemoryReview && /^\/memory\/[^/]+$/.test(path);
    const memoryDecision = allowMemoryReview && /^\/memory-proposals\/[^/]+\/(accept|dismiss)$/.test(path);
    const researchCollection = allowResearch && /^\/ideas\/[^/]+\/research-jobs$/.test(path);
    const researchRead = allowResearch && (researchCollection || /^\/ideas\/[^/]+\/evidence$/.test(path) ||
      /^\/research-jobs\/[^/]+$/.test(path));
    const experimentCollection = allowValidation && /^\/ideas\/[^/]+\/experiments$/.test(path);
    const learningList = allowValidation && /^\/ideas\/[^/]+\/learnings$/.test(path);
    const learningCreate = allowValidation && /^\/experiments\/[^/]+\/learnings$/.test(path);
    const assumptionCollection = allowValidation && /^\/ideas\/[^/]+\/assumptions$/.test(path);
    const evidenceLinks = allowValidation && /^\/assumptions\/[^/]+\/evidence-links$/.test(path);
    const validationPatch = allowValidation && /^\/(?:assumptions|experiments)\/[^/]+$/.test(path);
    const detach = allowValidation && /^\/assumptions\/[^/]+\/evidence-links\/[^/]+$/.test(path);
    const allowRead = ideas || conversationRead || generationRead || memoryList || researchRead ||
      experimentCollection || assumptionCollection || evidenceLinks || learningList;
    const postHeaders = memoryDecision ? 'authorization,content-type,idempotency-key,if-match'
      : (ideas && allowCreate) || save || submit || researchCollection || experimentCollection || learningCreate ? 'authorization,content-type,idempotency-key'
      : (conversations?.create && conversationCollection) || assumptionCollection || evidenceLinks ? 'authorization,content-type' : undefined;
    const rejectRoute = (status: 403 | 404) => {
      if (isConversationSubmission(request.method, path)) {
        traceSubmissionFailure(response, status, request.baseUrl === '/api/v1'
          ? 'SUBMISSION_CAPABILITY_DENIED' : 'WRONG_ROUTE');
      }
      response.status(status).end();
    };
    const patchHeaders = 'authorization,content-type,if-match';
    const allowPatch = edit || memoryPatch || consent || validationPatch;
    if (request.baseUrl !== '/api/v1' || !(allowRead || save || allowPatch || memoryDecision || detach || learningCreate)) { rejectRoute(404); return; }
    response.vary('Origin');
    const caller = request.get('Origin');
    if (caller && caller !== origin) { rejectRoute(403); return; }
    if (caller === origin) response.set({ 'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'X-Request-Id, X-Workspace-Idea-Creation, X-Workspace-Conversations, X-Workspace-Generation, X-Workspace-Conversation-Creation, X-Workspace-Message-Save' +
        (generationRead ? ', Retry-After' : '') +
        (editEnabled ? ', X-Workspace-Idea-Editing' : '') + (editEnabled || allowMemoryReview || consent || allowValidation ? ', ETag' : '') +
        (allowMemoryReview ? ', X-Workspace-Memory-Review' : '') +
        (consent ? ', X-Workspace-Research-Consent' : '') +
        (allowResearch ? ', X-Workspace-Research, Location' : '') +
        (allowValidation ? ', X-Workspace-Validation' : '') });
    if (request.method === 'GET' && allowValidation && /^\/conversations\/[^/]+$/.test(path)) {
      response.set('X-Workspace-Validation', 'enabled');
    }
    if (request.method === 'GET' && allowResearch && /^\/conversations\/[^/]+$/.test(path)) {
      response.set('X-Workspace-Research', 'enabled');
    }
    if (request.method === 'GET' && allowMemoryReview && /^\/conversations\/[^/]+$/.test(path)) {
      response.set('X-Workspace-Memory-Review', 'enabled');
    }
    if (request.method === 'GET' && ideas && editEnabled) response.set('X-Workspace-Idea-Editing', 'enabled');
    if (request.method === 'GET' && generationConversation &&
      (generationConversation === true ? /^\/conversations\/[^/]+$/.test(path) : path === '/conversations/' + generationConversation)) {
      response.set('X-Workspace-Generation', 'enabled');
    }
    if (request.method === 'GET' && allowCreate) response.set('X-Workspace-Idea-Creation', 'enabled');
    if (request.method === 'GET' && ideas && conversations) response.set('X-Workspace-Conversations', 'enabled');
    const method = request.get('Access-Control-Request-Method');
    const headers = request.get('Access-Control-Request-Headers')?.toLowerCase().split(',').map(value => value.trim()).sort().join(',');
    if (request.method === 'OPTIONS') {
      response.vary('Access-Control-Request-Method').vary('Access-Control-Request-Headers');
      if (caller === origin && ((method === 'GET' && allowRead && headers === 'authorization') ||
        (postHeaders && method === 'POST' && headers === postHeaders) ||
        (allowPatch && method === 'PATCH' && headers === patchHeaders) ||
        (detach && method === 'DELETE' && headers === 'authorization'))) {
        response.set({ 'Access-Control-Allow-Methods': method, 'Access-Control-Allow-Headers': headers }).status(204).end();
      } else response.status(404).end();
      return;
    }
    if ((request.method !== 'GET' || !allowRead) && (request.method !== 'POST' || !postHeaders) &&
      (request.method !== 'PATCH' || !allowPatch) && (request.method !== 'DELETE' || !detach)) {
      rejectRoute(404); return;
    }
    next();
  };
}
