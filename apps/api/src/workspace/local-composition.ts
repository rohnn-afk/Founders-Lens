// Local-only workspace composition. Runtime uses restricted
// database logins and a public verification key supplied by the operator.
import { mountDocumentedRouter } from '../documentation/routes.js';
import { createPublicKey, randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Router, type Request } from 'express';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { createRuntimeRecoveryClearance, type RuntimeRecoveryDecision } from '../privacy/runtime-recovery-clearance.js';
import { createLocalDevelopmentClearance, localDevelopmentSelected } from '../privacy/local-development-clearance.js';
import { createClerkBoundary } from '../security/clerk.js';
import { clerkConfig } from '../security/config.js';
import { SecurityError } from '../security/errors.js';
import { requestContext } from '../security/request-context.js';
import { ClerkIdentityProvider } from '../security/identity-provider.js';
import { PrismaIdentityRepository } from '../security/identity-repository.js';
import { IdentityService } from '../security/identity-service.js';
import { SubjectKeys } from '../security/subject-key.js';
import { createSuppressionLedger } from '../security/suppression-ledger.js';
import { createSubmissionRepository } from '../submission/repository.js';
import { submissionRoutes } from '../submission/routes.js';
import { createSubmissionService, type SubmissionService } from '../submission/service.js';
import { createGenerationRepository } from '../generation/repository.js';
import { generationRoutes } from '../generation/routes.js';
import { createGenerationService } from '../generation/service.js';
import { localGenerationModel, localGenerationPolicy } from '../generation/local-policy.js';
import { localDevelopmentEnabled, localRuntimeTarget, syntheticFreePrompts } from '../generation/local-runtime-config.js';
import { WorkspaceCursor } from './contracts.js';
import { WorkspaceRepository } from './repository.js';
import { memoryReviewService, type MemoryReviewService } from '../memory-review/service.js';
import { localConversationRoutes, memoryReviewRoutes, workspaceIdeaListRoutes, type LocalConversationOperations } from './routes.js';
import { localConversationOperations } from './local-conversations.js';
import { WorkspaceService } from './service.js';
import { workspaceCors, localWorkspaceOrigin } from './cors.js';
import { createResearchAdmission } from '../research/admission.js';
import { createResearchReads } from '../research/reads.js';
import { researchRoutes } from '../research/routes.js';
import { validationRoutes } from '../validation/routes.js';
import { createValidationService } from '../validation/service.js';

/** Open the fixed P6 read endpoints and validate signed clearance before mounting. */
export async function localWorkspaceComposition(env: NodeJS.ProcessEnv) {
  const origin = localWorkspaceOrigin;
  if (env['FL_P6_READ_ONLY'] !== '1' || env['NODE_ENV'] === 'production') return;
  const isolated = env['FL_P9_ISOLATED'] === '1';
  const daily = localDevelopmentSelected(env);
  const offlineDevelopment = localDevelopmentEnabled(env);
  const freePrompts = offlineDevelopment && env['FL_P9_LOCAL_RUNTIME'] === 'groq-free' ? syntheticFreePrompts(env) : undefined;
  const target = localRuntimeTarget(env);
  const primaryPort = target.primaryPort;
  const authorityPort = target.authorityPort;
  const primaryDatabase = target.database;
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error('Local workspace configuration unavailable');
    return value;
  };
  const key = (name: string) => {
    const value = required(name);
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid local workspace configuration');
    return Buffer.from(value, 'hex');
  };
  const config = clerkConfig({ ...env, CLERK_PUBLISHABLE_KEY: env['CLERK_PUBLISHABLE_KEY'] ?? env['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'] });
  if (!config.publishableKey.startsWith('pk_test_') || !config.authorizedParties.includes(origin) ||
    (!config.audience && env['CLERK_TEST_ALLOW_NO_AUDIENCE'] !== '1')) throw new Error('Local Clerk policy unavailable');
  const clerk = createClerkBoundary({ ...config, authorizedParties: [origin] });
  const subjectKeys = new SubjectKeys(1, new Map([[1, key('FL_P6_SUBJECT_KEY_V1')]]));
  const pool = (port: number, database: string, user: string, password: string) => new pg.Pool({
    host: '127.0.0.1', port, database, user, password, max: 4,
    connectionTimeoutMillis: 1500, statement_timeout: 4000, query_timeout: 4500
  });
  const readerPassword = required('FL_SUPPRESSION_READER_PASSWORD');
  const primary = pool(primaryPort, primaryDatabase, 'fl_p6_workspace', required('FL_P6_WORKSPACE_PASSWORD'));
  const authorityPool = pool(authorityPort, 'suppression_proof', 'ledger_reader', readerPassword);
  primary.on('error', () => {});
  authorityPool.on('error', () => {});
  const prisma = new PrismaClient({ adapter: new PrismaPg(primary), log: [], errorFormat: 'minimal' });
  let writePool: pg.Pool | undefined;
  let writeClient: PrismaClient | undefined;
  let editPool: pg.Pool | undefined;
  let editClient: PrismaClient | undefined;
  let conversationPool: pg.Pool | undefined;
  let conversationClient: PrismaClient | undefined;
  let submissionPool: pg.Pool | undefined;
  let submissionClient: PrismaClient | undefined;
  let memoryPool: pg.Pool | undefined;
  let memoryClient: PrismaClient | undefined;
  let researchPool: pg.Pool | undefined;
  let researchClient: PrismaClient | undefined;
  let validationPool: pg.Pool | undefined;
  let validationClient: PrismaClient | undefined;
  const close = async () => {
    await validationClient?.$disconnect();
    await validationPool?.end();
    await researchClient?.$disconnect();
    await researchPool?.end();
    await memoryClient?.$disconnect();
    await memoryPool?.end();
    await prisma.$disconnect();
    await writeClient?.$disconnect();
    await writePool?.end();
    await editClient?.$disconnect();
    await editPool?.end();
    await conversationClient?.$disconnect();
    await conversationPool?.end();
    await submissionClient?.$disconnect();
    await submissionPool?.end();
    await Promise.all([primary.end(), authorityPool.end()]);
  };
  try {
    const authority = createSuppressionLedger(authorityPool, { epoch: required('FL_P6_AUTHORITY_EPOCH'),
      challengeNamespace: required('FL_P6_AUTHORITY_NAMESPACE'), subjectVersions: [1], integrityKey: key('FL_P6_INTEGRITY_KEY') });
    const operatorPublicKey = daily ? undefined : createPublicKey({ key: Buffer.from(required('FL_P6_OPERATOR_PUBLIC_KEY'), 'base64'),
      type: 'spki', format: 'der' });
    const permission = (connection: pg.Pool, purpose: RuntimeRecoveryDecision['purpose'], name: string) => daily
      ? createLocalDevelopmentClearance({ env, primary: connection, authority, purpose })
      : createRuntimeRecoveryClearance({ decision: required(name), operatorPublicKey: operatorPublicKey!,
        primary: connection, authority, subjectKeys, purpose });
    const clearance = permission(primary, 'founders-lens:local-workspace:read-only', 'FL_P6_RECOVERY_DECISION');
    await clearance.assertClearance();
    const repo = new PrismaIdentityRepository(prisma);
    const identity = new IdentityService(config.instanceId, subjectKeys, new ClerkIdentityProvider(clerk.client),
      { resolve: repo.resolveExisting.bind(repo) }, authority.authority);
    const cursorKey = key('FL_P6_CURSOR_KEY');
    const cursor = new WorkspaceCursor(cursorKey);
    const workspace = new WorkspaceService(new WorkspaceRepository(prisma), cursor, authority.authority);
    let create: Pick<WorkspaceService, 'createIdea'> | undefined;
    if (env['FL_P7_CREATE_IDEA'] === '1') {
      try {
        writePool = pool(primaryPort, primaryDatabase, 'fl_p7_idea_create', required('FL_P7_IDEA_CREATE_PASSWORD'));
        writePool.on('error', () => {});
        const writeClearance = permission(writePool, 'founders-lens:local-workspace:create-idea', 'FL_P7_CREATE_IDEA_DECISION');
        await writeClearance.assertClearance();
        writeClient = new PrismaClient({ adapter: new PrismaPg(writePool), log: [], errorFormat: 'minimal' });
        const writer = new WorkspaceService(new WorkspaceRepository(writeClient), cursor, authority.authority);
        create = { createIdea: (principal, key, body) => writer.createIdea(principal, key, body, writeClearance.verifiedDeadline) };
      } catch {
        await writePool?.end();
        writePool = undefined;
      }
    }
    let edit: Pick<WorkspaceService, 'patchIdea'> | undefined;
    if ((!isolated || offlineDevelopment) && env['FL_DEPLOYMENT'] === undefined && env['FL_IDEA_EDIT'] === '1') {
      try {
        editPool = pool(primaryPort, primaryDatabase, 'fl_idea_edit', required('FL_IDEA_EDIT_PASSWORD'));
        editPool.on('error', () => {});
        const editClearance = permission(editPool, 'founders-lens:local-workspace:edit-idea', 'FL_IDEA_EDIT_DECISION');
        await editClearance.assertClearance();
        editClient = new PrismaClient({ adapter: new PrismaPg(editPool), log: [], errorFormat: 'minimal' });
        const editor = new WorkspaceService(new WorkspaceRepository(editClient), cursor, authority.authority);
        edit = { patchIdea: (principal, id, match, body) => editor.patchIdea(principal, id, match, body, editClearance.verifiedDeadline) };
      } catch {
        await editPool?.end();
        editPool = undefined;
      }
    }
    let conversations: LocalConversationOperations | undefined;
    if (env['FL_P8_CONVERSATIONS'] === '1') {
      try {
        const target = pool(primaryPort, primaryDatabase, 'fl_p8_conversations', required('FL_P8_CONVERSATIONS_PASSWORD'));
        conversationPool = target;
        target.on('error', () => {});
        const conversationPermission = async (name: string, purpose: RuntimeRecoveryDecision['purpose']) => {
          const verifier = permission(target, purpose, name);
          await verifier.assertClearance();
          return verifier.verifiedDeadline;
        };
        const read = await conversationPermission('FL_P8_READ_DECISION', 'founders-lens:local-workspace:read-conversations');
        const create = await conversationPermission('FL_P8_CREATE_DECISION', 'founders-lens:local-workspace:create-conversation').catch(() => undefined);
        const save = await conversationPermission('FL_P8_SAVE_DECISION', 'founders-lens:local-workspace:save-user-message').catch(() => undefined);
        const consentClearance = daily ? permission(target, 'founders-lens:local-workspace:update-research-consent',
          'FL_P8_RESEARCH_CONSENT_DECISION') : undefined;
        const consentDecision = await consentClearance?.verifiedDecision().catch(() => undefined);
        conversationClient = new PrismaClient({ adapter: new PrismaPg(target), log: [], errorFormat: 'minimal' });
        conversations = localConversationOperations(conversationClient, authority.authority, cursorKey,
          { read, ...(create && { create }), ...(save && { save }),
            ...(consentClearance && consentDecision && { consent: { verify: consentClearance.verifiedDeadline,
              target: consentDecision.primaryTarget } }) });
      } catch {
        await conversationPool?.end();
        conversationPool = undefined;
      }
    }
    let submission: SubmissionService | undefined;
    let generation: ReturnType<typeof createGenerationService> | undefined;
    let generationReadDeadline: (() => Promise<number>) | undefined;
    let generationConversation: string | true | undefined;
    if (env['FL_P9_SUBMIT'] === '1') {
      try {
        if (env['GROQ_API_KEY']) throw new Error('Unexpected credential in API environment');
        const target = pool(primaryPort, primaryDatabase, 'fl_p9_submit', required('FL_P9_SUBMIT_PASSWORD'));
        submissionPool = target;
        target.on('error', () => {});
        const admission = permission(target, 'founders-lens:local-generation:submit', 'FL_P9_SUBMIT_DECISION');
        const submitDecision = await admission.verifiedDecision();
        const status = permission(target, 'founders-lens:local-generation:status', 'FL_P9_STATUS_DECISION');
        const statusDecision = await status.verifiedDecision();
        if (submitDecision.recoveryRun !== statusDecision.recoveryRun) throw new Error('Generation decisions differ');
        const approvedConversation = daily ? undefined : required('FL_P9_SYNTHETIC_CONVERSATION');
        const { policy, allows } = localGenerationPolicy({
          model: localGenerationModel(env), priceVersion: required('FL_P9_PRICE_VERSION'),
          maximumMicrosPerMillionTokens: required('FL_P9_MAX_MICROS_PER_MILLION_TOKENS'),
          budgetMicros: required('FL_P9_BUDGET_MICROS'), tokenBudget: required('FL_P9_ACCOUNT_TOKEN_BUDGET'),
          requestsPerMinute: required('FL_P9_REQUESTS_PER_MINUTE'), maximumAdmissions: required('FL_P9_MAX_ADMISSIONS'),
          accountId: daily ? required('FL_DEV_ACCOUNT_ID') : required('FL_P9_SYNTHETIC_ACCOUNT'),
          ...(approvedConversation && { conversationId: approvedConversation }),
          ...(!offlineDevelopment && { syntheticTextSha256: required('FL_P9_SYNTHETIC_TEXT_SHA256') })
        }, offlineDevelopment, freePrompts !== undefined, daily);
        submissionClient = new PrismaClient({ adapter: new PrismaPg(target), log: [], errorFormat: 'minimal' });
        generation = createGenerationService(createGenerationRepository(submissionClient, policy),
          authority.authority, status.verifiedDeadline, approvedConversation);
        generationReadDeadline = status.verifiedDeadline;
        generationConversation = approvedConversation ?? true;
        submission = createSubmissionService(createSubmissionRepository(submissionClient, offlineDevelopment), authority.authority, {
          executionAdmission: admission.verifiedDecision, clock: () => new Date(), policy, cursorSecret: cursorKey,
          allowSubmission: (principal, conversationId, content) => allows(principal.localUserId, conversationId, content) &&
            (!freePrompts || freePrompts.has(content))
        });
      } catch {
        await submissionClient?.$disconnect();
        await submissionPool?.end();
        submissionClient = undefined;
        submissionPool = undefined;
      }
    }
    let memoryReview: MemoryReviewService | undefined;
    if (env['FL_MEMORY_REVIEW'] === '1') {
      const target = pool(primaryPort, primaryDatabase, 'fl_memory_review', required('FL_MEMORY_REVIEW_PASSWORD'));
      memoryPool = target;
      target.on('error', () => {});
      const reviewClearance = permission(target, 'founders-lens:local-workspace:memory-review', 'FL_MEMORY_REVIEW_DECISION');
      await reviewClearance.assertClearance();
      memoryClient = new PrismaClient({ adapter: new PrismaPg(target), log: [], errorFormat: 'minimal' });
      memoryReview = memoryReviewService(memoryClient, authority.authority, cursorKey, reviewClearance.verifiedDecision);
    }
    let research: { admit: ReturnType<typeof createResearchAdmission>; reads: ReturnType<typeof createResearchReads> } | undefined;
    if (daily && env['FL_M07_RESEARCH'] === '1') {
      const target = pool(primaryPort, primaryDatabase, 'fl_research_admission', required('FL_RESEARCH_ADMISSION_PASSWORD'));
      researchPool = target;
      target.on('error', () => {});
      const researchClearance = permission(target, 'founders-lens:local-research:admit', 'FL_RESEARCH_ADMISSION_DECISION');
      await researchClearance.assertClearance();
      researchClient = new PrismaClient({ adapter: new PrismaPg(target), log: [], errorFormat: 'minimal' });
      research = {
        admit: createResearchAdmission(researchClient, authority.authority, researchClearance.verifiedDecision, true),
        reads: createResearchReads(researchClient, authority.authority, cursorKey, researchClearance.verifiedDecision)
      };
    }
    let validation: ReturnType<typeof createValidationService> | undefined;
    if (daily && research && env['FL_VALIDATION_PASSWORD']) {
      const target = pool(primaryPort, primaryDatabase, 'fl_validation', required('FL_VALIDATION_PASSWORD'));
      validationPool = target;
      target.on('error', () => {});
      const decision = permission(target, 'founders-lens:local-workspace:validation', 'FL_VALIDATION_DECISION');
      await decision.assertClearance();
      validationClient = new PrismaClient({ adapter: new PrismaPg(target), log: [], errorFormat: 'minimal' });
      validation = createValidationService(validationClient, authority.authority, cursorKey, decision.verifiedDecision);
    }
    const router = Router();
    router.use(workspaceCors(Boolean(create), conversations && { create: Boolean(conversations.create), save: Boolean(conversations.save),
      consent: Boolean(conversations.consent) },
      generationConversation, origin, Boolean(edit), Boolean(memoryReview), Boolean(research), Boolean(validation)));
    const authenticate = async (request: Request) => {
      const verified = await clerk.authenticate(request.headers, request.rawHeaders);
      if (!config.audience && Object.hasOwn(JSON.parse(Buffer.from(request.get('Authorization')!.split('.')[1]!, 'base64url').toString()), 'aud')) {
        throw new SecurityError('UNAUTHENTICATED');
      }
      await clearance.assertClearance();
      const principal = await identity.resolve(verified, request.res ? requestContext(request.res).requestId : randomUUID());
      if (daily && principal.localUserId !== required('FL_DEV_ACCOUNT_ID')) throw new SecurityError('ACCOUNT_UNAVAILABLE');
      return principal;
    };
    mountDocumentedRouter(router, workspaceIdeaListRoutes({ ideas(principal, query) {
      return workspace.ideas(principal, query, clearance.assertClearance);
    } }, authenticate, create, edit));
    if (submission && generation && generationReadDeadline && generationConversation) {
      mountDocumentedRouter(router, submissionRoutes(submission, authenticate, { readDeadline: generationReadDeadline,
        ...(typeof generationConversation === 'string' && { readConversation: generationConversation }) }));
      mountDocumentedRouter(router, generationRoutes(generation, authenticate, { statusOnly: true, events: isolated }));
    }
    if (memoryReview) mountDocumentedRouter(router, memoryReviewRoutes(memoryReview, authenticate));
    if (research) mountDocumentedRouter(router, researchRoutes(research.admit, research.reads, authenticate));
    if (validation) mountDocumentedRouter(router, validationRoutes(validation, authenticate));
    if (conversations) mountDocumentedRouter(router, localConversationRoutes(conversations, authenticate));
    return { router, close, ready: clearance.assertClearance };
  } catch (error) {
    await close();
    throw error;
  }
}
