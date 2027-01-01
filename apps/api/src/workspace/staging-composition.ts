import { randomUUID } from 'node:crypto';
import { mountDocumentedRouter } from '../documentation/routes.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { Router, type Request } from 'express';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { createClerkBoundary } from '../security/clerk.js';
import { clerkConfig } from '../security/config.js';
import { ClerkIdentityProvider } from '../security/identity-provider.js';
import { PrismaIdentityRepository } from '../security/identity-repository.js';
import { IdentityService } from '../security/identity-service.js';
import type { Principal } from '../security/principal.js';
import { requestContext } from '../security/request-context.js';
import { SubjectKeys } from '../security/subject-key.js';
import { createSuppressionLedger } from '../security/suppression-ledger.js';
import { WorkspaceCursor } from './contracts.js';
import { localConversationOperations } from './local-conversations.js';
import { workspaceCors } from './cors.js';
import { WorkspaceRepository } from './repository.js';
import { localConversationRoutes, workspaceIdeaListRoutes, type LocalConversationOperations } from './routes.js';
import { WorkspaceService } from './service.js';
import { stagingConfig } from './staging-config.js';
import { standingStagingAdmission } from './standing-staging-admission.js';

export function stagingReadRoutes(origin: string, authenticate: (request: Request) => Promise<Principal>,
  ideas: Pick<WorkspaceService, 'ideas'>, reads: Pick<LocalConversationOperations, 'idea' | 'conversations' | 'conversation' | 'history'>,
  writes?: Pick<WorkspaceService, 'createIdea' | 'patchIdea'> & Required<Pick<LocalConversationOperations, 'create' | 'save'>>) {
  const router = Router();
  router.use(workspaceCors(Boolean(writes), { create: Boolean(writes), save: Boolean(writes) }, undefined, origin, Boolean(writes)));
  mountDocumentedRouter(router, workspaceIdeaListRoutes(ideas, authenticate, writes, writes));
  const { idea, conversations, conversation, history } = reads;
  mountDocumentedRouter(router, localConversationRoutes({
    idea, conversations, conversation, history, ...(writes && { create: writes.create, save: writes.save })
  }, authenticate));
  return router;
}

/** Compose the admitted hosted workspace operations. */
export async function stagingWorkspace(env: NodeJS.ProcessEnv, settings: ReturnType<typeof stagingConfig>) {
  const { required, origin } = settings;
  const admission = standingStagingAdmission(env, origin);
  const config = clerkConfig(env);
  if (!config.audience || config.authorizedParties.length !== 1 || config.authorizedParties[0] !== origin) {
    throw new Error('Invalid staging Clerk policy');
  }
  const key = (name: string) => {
    const value = required(name);
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid staging key configuration');
    return Buffer.from(value, 'hex');
  };
  const subjectKeys = new SubjectKeys(1, new Map([[1, key('FL_SUBJECT_KEY_V1')]]));
  const cursorKey = key('FL_CURSOR_KEY');
  const pool = (url: URL) => {
    const result = new pg.Pool({
      host: url.hostname, port: Number(url.port || '5432'), database: url.pathname.slice(1),
      user: url.username, password: decodeURIComponent(url.password),
      ssl: url.search === '?sslmode=verify-full' ? { rejectUnauthorized: true, servername: url.hostname } : false,
      max: 4,
      connectionTimeoutMillis: settings.connectionTimeoutMillis, statement_timeout: 4000, query_timeout: 4500 });
    result.on('error', () => console.error(JSON.stringify({
      event: 'staging_database_connection_lost', role: url.username
    })));
    return result;
  };
  const primary = pool(settings.workspace);
  const conversations = pool(settings.conversations);
  const authorityPool = pool(settings.authority);
  const clients: PrismaClient[] = [];
  function client(connection: pg.Pool) {
    const database = new PrismaClient({ adapter: new PrismaPg(connection), log: [], errorFormat: 'minimal' });
    clients.push(database);
    return database;
  }
  const writePools = settings.writes && {
    create: pool(settings.writes.ideaCreate), edit: pool(settings.writes.ideaEdit),
    conversation: pool(settings.writes.conversation)
  };
  const writeConnections = writePools ? Object.values(writePools) : [];
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= (async () => {
      const disconnected = await Promise.allSettled(clients.map(database => database.$disconnect()));
      const pools = await Promise.allSettled([primary, conversations, authorityPool, ...writeConnections].map(connection => connection.end()));
      if ([...disconnected, ...pools].some(result => result.status === 'rejected')) throw new Error('Staging shutdown incomplete');
    })();
    return closing;
  }

  try {
    const workspaceDb = client(primary);
    const conversationDb = client(conversations);
    const writeClients = writePools && {
      create: client(writePools.create), edit: client(writePools.edit), conversation: client(writePools.conversation)
    };
    const authority = createSuppressionLedger(authorityPool, { epoch: required('FL_AUTHORITY_EPOCH'),
      challengeNamespace: required('FL_AUTHORITY_NAMESPACE'), subjectVersions: [1], integrityKey: key('FL_AUTHORITY_INTEGRITY_KEY') });
    async function ready() {
      if (closing) throw new Error('Staging workspace is closing');
      await admission.verify(primary, conversations, authority);
    }
    await admission.verifyStartup(primary, conversations, authority, writeConnections);

    const clerk = createClerkBoundary(config);
    const accounts = new PrismaIdentityRepository(workspaceDb);
    const identity = new IdentityService(config.instanceId, subjectKeys, new ClerkIdentityProvider(clerk.client),
      { resolve: accounts.resolveExisting.bind(accounts) }, authority.authority);
    const workspace = new WorkspaceService(new WorkspaceRepository(workspaceDb), new WorkspaceCursor(cursorKey), authority.authority);
    async function authenticate(request: Request) {
      const verified = await clerk.authenticate(request.headers, request.rawHeaders);
      await ready();
      const principal = await identity.resolve(verified, request.res ? requestContext(request.res).requestId : randomUUID());
      admission.assertAccount(principal.localUserId);
      return principal;
    }
    // Bound each command to a fresh observation with the same authority and targets as reads.
    function writeWindow(connection: pg.Pool) {
      return async () => {
        const deadline = Date.now() + 10_000;
        if (closing) throw new Error('Staging workspace is closing');
        await admission.verify(primary, conversations, authority, [connection]);
        return deadline;
      };
    }
    const writer = (db: PrismaClient) => new WorkspaceService(new WorkspaceRepository(db), new WorkspaceCursor(cursorKey), authority.authority);
    const create = writeClients && writer(writeClients.create);
    const edit = writeClients && writer(writeClients.edit);
    const conversationWindow = writePools && writeWindow(writePools.conversation);
    const conversationWrites = writeClients && conversationWindow && localConversationOperations(writeClients.conversation,
      authority.authority, cursorKey, { read: ready, create: conversationWindow, save: conversationWindow });
    const writes: Parameters<typeof stagingReadRoutes>[4] = writePools && create && edit && conversationWrites?.create && conversationWrites.save ? {
      createIdea: (principal, key, body) => create.createIdea(principal, key, body, writeWindow(writePools.create)),
      patchIdea: (principal, id, match, body) =>
        edit.patchIdea(principal, id, match, body, writeWindow(writePools.edit)),
      create: conversationWrites.create, save: conversationWrites.save
    } : undefined;
    const router = stagingReadRoutes(origin, authenticate, {
      ideas: (principal, query) => workspace.ideas(principal, query, ready)
    }, localConversationOperations(conversationDb, authority.authority, cursorKey, { read: ready }), writes);
    return { router, ready, close };
  } catch (error) {
    await close().catch(() => console.error('Staging shutdown incomplete.'));
    throw error;
  }
}
