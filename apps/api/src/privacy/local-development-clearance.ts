// Daily development operational policy. It is selected only by the isolated
// loopback composition; hosted and signed acceptance paths never call it.
import type { Pool } from 'pg';
import type { RuntimeRecoveryDecision } from './runtime-recovery-clearance.js';
import type { createSuppressionLedger } from '../security/suppression-ledger.js';
import { SecurityError } from '../security/errors.js';
import { databaseIdentitySchema, verifyRuntimeTarget } from './runtime-target-verification.js';

const localDatabase = 'founders_lens_dev_local';
const lifetimeMs = 5 * 60_000;
const purposeRole: Partial<Record<RuntimeRecoveryDecision['purpose'], string>> = {
  'founders-lens:local-research:admit': 'fl_research_admission',
  'founders-lens:local-research:dispatch': 'fl_research_dispatch',
  'founders-lens:local-research:execute': 'fl_research_worker',
  'founders-lens:local-research:recover': 'fl_research_worker',
  'founders-lens:local-workspace:validation': 'fl_validation',
  'founders-lens:local-workspace:read-only': 'fl_p6_workspace',
  'founders-lens:local-workspace:create-idea': 'fl_p7_idea_create',
  'founders-lens:local-workspace:edit-idea': 'fl_idea_edit',
  'founders-lens:local-workspace:memory-review': 'fl_memory_review',
  'founders-lens:local-workspace:read-conversations': 'fl_p8_conversations',
  'founders-lens:local-workspace:create-conversation': 'fl_p8_conversations',
  'founders-lens:local-workspace:update-research-consent': 'fl_p8_conversations',
  'founders-lens:local-workspace:save-user-message': 'fl_p8_conversations',
  'founders-lens:local-generation:submit': 'fl_p9_submit',
  'founders-lens:local-generation:status': 'fl_p9_submit',
  'founders-lens:local-generation:dispatch': 'fl_p9_context_verifier',
  'founders-lens:local-generation:execute': 'fl_p9_context_verifier'
};

export function localDevelopmentSelected(env: NodeJS.ProcessEnv): boolean {
  if (env['FL_DEV_LOCAL_POLICY'] === undefined) return false;
  if (env['FL_DEV_LOCAL_POLICY'] !== '1' || env['NODE_ENV'] !== 'development' ||
    env['FL_DEPLOYMENT'] !== undefined || env['FL_PUBLIC_DEMO'] === 'true' ||
    env['FL_P9_OFFLINE_ACCEPTANCE'] !== undefined || env['FL_P9_LOCAL_RUNTIME'] !== 'deterministic' ||
    env['FL_P9_ISOLATED'] !== '1' || env['FL_LOCAL_PRIMARY_PORT'] !== '55447' ||
    env['FL_LOCAL_AUTHORITY_PORT'] !== '55448' || env['FL_LOCAL_PRIMARY_DATABASE'] !== localDatabase ||
    env['GROQ_API_KEY'] !== undefined || env['P9_GEMINI_API_KEY'] !== undefined) {
    throw new Error('Daily development policy requires isolated offline infrastructure');
  }
  if (databaseIdentitySchema.safeParse(env['FL_DEV_PRIMARY_IDENTITY']).success === false ||
    databaseIdentitySchema.safeParse(env['FL_DEV_AUTHORITY_IDENTITY']).success === false ||
    env['FL_DEV_PRIMARY_IDENTITY']!.split(':')[0] === env['FL_DEV_AUTHORITY_IDENTITY']!.split(':')[0]) {
    throw new Error('Daily development identities are unavailable');
  }
  return true;
}

/** Rechecks both independent stores on every use; only issuance fields are reused within a live window. */
export function createLocalDevelopmentClearance(deps: {
  env: NodeJS.ProcessEnv;
  primary: Pool;
  authority: Pick<ReturnType<typeof createSuppressionLedger>, 'runtimeSnapshot'>;
  purpose: RuntimeRecoveryDecision['purpose'];
}) {
  if (!localDevelopmentSelected(deps.env) || !purposeRole[deps.purpose]) {
    throw new Error('Daily development policy unavailable');
  }
  const { env, primary, authority, purpose } = deps;
  if (primary.options.host !== '127.0.0.1' || primary.options.port !== 55447 ||
    primary.options.user !== purposeRole[purpose] ||
    primary.options.database !== localDatabase || !primary.options.connectionTimeoutMillis ||
    primary.options.connectionTimeoutMillis > 5000) throw new Error('Daily primary is not isolated');
  let issued: RuntimeRecoveryDecision | undefined;
  const verifiedDecision = async (): Promise<RuntimeRecoveryDecision> => {
    try {
      const primaryIdentity = env['FL_DEV_PRIMARY_IDENTITY']!;
      const snapshot = await verifyRuntimeTarget([primary], authority, {
        primaryTarget: primaryIdentity, authorityIdentity: env['FL_DEV_AUTHORITY_IDENTITY']!,
        epoch: env['FL_P6_AUTHORITY_EPOCH']!, namespace: env['FL_P6_AUTHORITY_NAMESPACE']!, subjectVersions: [1]
      });
      const now = Date.now();
      if (!issued || issued.expiresAt <= now || issued.inventoryDigest !== snapshot.inventoryDigest) {
        issued = Object.freeze({ version: 1, purpose, primaryTarget: primaryIdentity,
          authorityIdentity: snapshot.authorityIdentity, namespace: snapshot.namespace, epoch: snapshot.epoch,
          recoveryRun: snapshot.epoch, inventoryDigest: snapshot.inventoryDigest, subjectVersions: [1],
          issuedAt: now, expiresAt: now + lifetimeMs });
      }
      return issued;
    } catch {
      throw new SecurityError('DEPENDENCY_UNAVAILABLE');
    }
  };
  return { verifiedDecision, verifiedDeadline: async () => (await verifiedDecision()).expiresAt,
    assertClearance: async () => { await verifiedDecision(); } };
}
