// Isolated worker coordinator. It validates scoped synthetic evidence, bounds
// fake execution, and hands durable transitions to the PostgreSQL adapter.
import { randomUUID } from 'node:crypto';
import { assistantContent as assistantContentSchema, type AssistantContent } from '@founders-lens/transcript-contract';
import { assembleGenerationContext, offlineAssistantContent, type GenerationContext } from './generation-context.js';
import type { Lease, Repository, Scope } from './generation-repository.js';
import { ProviderBudgetDenied, type ProviderResult } from './founder-provider.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type Authority = (scope: string, query: { nonce: string; requestedAt: number }) => Promise<{
  scope: string; nonce: string; verdict: string; observedAt: number; validUntil: number;
} | null>;
type Admission =
  | { kind: 'admitted'; expiry: number; context: GenerationContext | undefined }
  | { kind: 'unavailable' | 'projection-unavailable' | 'fenced' };

export function generationId(job: { id?: string; name: string; data: unknown }) {
  const data = job.data;
  if (job.name !== 'generation.requested' || !job.id || !uuid.test(job.id) || !data ||
    typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 1 ||
    !('generationId' in data) || data.generationId !== job.id) throw new Error('Invalid generation job');
  return job.id;
}

export function generationWorker(repository: Repository, authority: Authority, allowed: (id: string) => boolean,
  fake: (signal: AbortSignal) => Promise<string> = async () => 'This is a deterministic test response.',
  now = Date.now, contextResponse?: (context: GenerationContext, signal: AbortSignal) => Promise<string | ProviderResult>,
  trusted?: {
    structuredOffline?: boolean;
    approvedOfflineMemory?: boolean;
    verifyExecution(scope: Scope): Promise<number>;
    readContext(scope: Scope, lease: { epoch: number }): Promise<unknown>;
  }) {
  if (trusted && !contextResponse) throw new Error('Trusted generation requires a context provider');
  let recovering = false;
  const running = new Set<AbortController>();
  let stopping = false;

  async function clearance(scope: Scope) {
    if (trusted) {
      const deadline = await trusted.verifyExecution(scope).catch(() => undefined);
      return deadline !== undefined && Number.isSafeInteger(deadline) && deadline > now() ? deadline : undefined;
    }
    let expiry = Infinity;
    for (const key of [
      JSON.stringify(['ACCOUNT', scope.instanceId, scope.subjectKeyVersion, scope.subjectKey, 'ALL']),
      JSON.stringify(['IDEA', scope.instanceId, scope.accountId, scope.ideaId])
    ]) {
      const query = { nonce: randomUUID(), requestedAt: now() };
      const proof = await authority(key, query).catch(() => null);
      if (!proof || proof.scope !== key || proof.nonce !== query.nonce || proof.verdict !== 'CLEAR' ||
        !Number.isFinite(proof.observedAt) || proof.observedAt < query.requestedAt || proof.observedAt > now() ||
        !Number.isSafeInteger(proof.validUntil) || proof.validUntil <= now()) return undefined;
      expiry = Math.min(expiry, proof.validUntil);
    }
    return expiry > now() ? expiry : undefined;
  }

  async function execute(id: string, recover = false) {
    if (!uuid.test(id) || !allowed(id)) throw new Error('Generation outside isolated scope');
    if (stopping) return;
    let scope = await repository.scope(id);
    const claimExpiry = scope && !stopping ? await clearance(scope) : undefined;
    if (!scope || !claimExpiry || stopping) return;
    const started = performance.now();
    const lease = await repository.claim(scope, recover, claimExpiry);
    if (!lease || stopping) return;
    async function admit(attempt: Scope, claim: Lease): Promise<Admission> {
      const readExpiry = await clearance(attempt);
      if (!readExpiry || stopping) return { kind: 'unavailable' };
      const context = contextResponse
        ? await assembleGenerationContext(() => trusted ? trusted.readContext(attempt, claim)
          : repository.readContext(attempt, claim.epoch, readExpiry), attempt.triggerMessageId)
        : undefined;
      if (stopping) return { kind: 'unavailable' };
      if (contextResponse && !context) return { kind: now() < readExpiry ? 'projection-unavailable' : 'fenced' };
      const expiry = context ? await clearance(attempt) : readExpiry;
      if (!expiry || stopping) return { kind: 'unavailable' };
      if ((trusted && !trusted.approvedOfflineMemory && context?.memory.length) ||
        !await repository.markInvocation(attempt, claim.epoch, expiry)) return { kind: 'fenced' };
      return { kind: 'admitted', expiry, context };
    }
    let admission = await admit(scope, lease);
    let rebuilt = false;
    if ((admission.kind === 'projection-unavailable' || admission.kind === 'fenced') && !stopping && contextResponse) {
      const expiry = await clearance(scope);
      const refreshed = expiry && !stopping ? await repository.refreshContext(scope, lease.epoch, expiry) : undefined;
      if (refreshed) {
        scope = refreshed;
        rebuilt = true;
        admission = await admit(scope, lease);
      }
    }
    if (admission.kind !== 'admitted' || stopping) {
      const expiry = stopping ? undefined : await clearance(scope);
      if (expiry && !stopping) await repository.finish(scope, lease.epoch, null, expiry,
        { kind: rebuilt && admission.kind === 'projection-unavailable' ? 'rebuild-unavailable' : 'standard' });
      return;
    }
    const { context, expiry: invocationExpiry } = admission;

    // Recheck after the durable marker, which can wait for primary locks.
    // The marker commits before network I/O. This extra trusted-path check
    // narrows the window for revocation, but cannot recall an in-flight call.
    const callExpiry = trusted ? await clearance(scope) : invocationExpiry;
    if (!callExpiry || stopping) return;
    if (trusted && !await repository.heartbeat(scope, lease.epoch)) {
      const expiry = stopping ? undefined : await clearance(scope);
      if (expiry && !stopping) await repository.finish(scope, lease.epoch, null, expiry, { kind: 'context-change-only' });
      return;
    }

    const executionScope = scope;
    const abort = new AbortController();
    running.add(abort);
    let inFlight: Promise<void> | undefined;
    let heartbeatFailed = false;
    const heartbeat = setInterval(() => {
      if (!inFlight) inFlight = repository.heartbeat(executionScope, lease.epoch)
        .then(alive => { if (!alive) abort.abort(); }, () => {
          heartbeatFailed = true;
          abort.abort();
        })
        .finally(() => { inFlight = undefined; });
    }, 1000);
    const timeoutMs = Math.min(trusted ? 9000 : 3000, lease.remainingMs - (performance.now() - started));
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let result: { id: string; text: string; assistantContent?: AssistantContent } | null = null;
    let observation: ProviderResult | undefined;
    let providerBudgetDenied = false;
    try {
      if (timeoutMs > 0 && !stopping) {
        const interrupted = new Promise<never>((_, reject) => {
          abort.signal.addEventListener('abort', () => reject(new Error('Generation interrupted')), { once: true });
        });
        timeout = setTimeout(() => abort.abort(), timeoutMs);
        // Recording invocation can wait for a row lock. Recheck the original
        // evidence immediately before invoking, without an intervening await.
        if (now() < Math.min(invocationExpiry, callExpiry)) {
          const work = contextResponse && context ? contextResponse(context, abort.signal) : fake(abort.signal);
          const response = await Promise.race([work, interrupted]);
          if (typeof response !== 'string') observation = response;
          const text = typeof response === 'string' ? response : response.text;
          const assistantContent = typeof response === 'string' ? undefined : response.assistantContent;
          // Providers cannot establish citation provenance at this boundary.
          const validEnrichment = assistantContent === undefined ||
            (assistantContentSchema.safeParse(assistantContent).success && assistantContent.citationRefs.length === 0);
          if (typeof text === 'string' && text.length > 0 && Array.from(text).length <= 10_000 &&
            text.isWellFormed() && !text.includes('\0') && validEnrichment) result = { id: randomUUID(), text,
              ...(assistantContent ? { assistantContent } :
                trusted?.structuredOffline && context && { assistantContent: offlineAssistantContent(context) }) };
        }
      }
    } catch (error) {
      providerBudgetDenied = error instanceof ProviderBudgetDenied;
      // A provider rejection or interruption leaves no candidate. The
      // durable marker and receipt determine the safe recovery outcome.
    }
    finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      await inFlight;
      running.delete(abort);
    }
    // A known result can outlive permission to publish its content. Persist
    // only the accounting evidence while this worker still owns the lease.
    const accountingFailed = Boolean((result || observation?.usage) &&
      !await repository.recordUsage(scope, lease.epoch, observation));
    if (heartbeatFailed) throw new Error('Generation heartbeat unavailable');
    // Evidence is checked again outside the transaction. The final locked
    // write independently verifies scope, cancellation, context and epoch.
    const finalizationExpiry = stopping ? undefined : await clearance(scope);
    if (finalizationExpiry && !stopping) await repository.finish(scope, lease.epoch, result, finalizationExpiry,
      providerBudgetDenied ? { kind: 'provider-budget-denied' } :
        { kind: accountingFailed ? 'context-change-only' : 'standard', ...(observation && { observation }) });
  }

  return {
    async process(job: Parameters<typeof generationId>[0]) {
      const id = generationId(job);
      try { await execute(id); }
      catch { throw new Error('Generation processing unavailable'); }
    },
    async recover(ids: readonly string[]) {
      if (ids.length > 4 || new Set(ids).size !== ids.length || !ids.every(id => uuid.test(id) && allowed(id))) {
        throw new Error('Recovery requires at most four exact fixture IDs');
      }
      if (stopping || recovering) return;
      recovering = true;
      try { for (const id of ids) await execute(id,true); }
      finally { recovering = false; }
    },
    stop() { stopping = true; for (const abort of running) abort.abort(); }
  };
}
