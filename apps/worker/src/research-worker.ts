export type ResearchLease = {
  jobId: string;
  ideaId: string;
  accountId: string;
  claimant: string;
  epoch: number;
  expiresAt: number;
};

type SyntheticFinding = { finding: string; limitations: string };
type Outcome =
  | { kind: 'succeeded'; findings: readonly SyntheticFinding[] }
  | { kind: 'insufficient' }
  | { kind: 'invalid-result' };
export type ResearchExecution = {
  claim(jobId: string): Promise<ResearchLease | undefined>;
  authorizeInvocation(lease: ResearchLease): Promise<boolean>;
  observeUsage(lease: ResearchLease): Promise<boolean>;
  publish(lease: ResearchLease, outcome: Outcome): Promise<boolean>;
};

type SyntheticSearch = (signal: AbortSignal) => Promise<{ measuredUnits: 1; result: unknown }>;

const syntheticSearch: SyntheticSearch = async signal => {
  signal.throwIfAborted();
  return { measuredUnits: 1, result: [{ finding: 'This synthetic result demonstrates how research findings are displayed.',
    limitations: 'Test data only. It provides no evidence about a real market.' }] };
};

function dataString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && value.trim().length > 0 &&
    value.isWellFormed() && !value.includes('\0');
}

function isFinding(row: unknown): row is SyntheticFinding {
  return typeof row === 'object' && row !== null && Object.keys(row).length === 2 &&
    'finding' in row && dataString(row.finding, 1500) && 'limitations' in row && dataString(row.limitations, 500);
}

function classify(result: unknown): Outcome {
  if (!Array.isArray(result) || result.length > 3 || !result.every(isFinding)) return { kind: 'invalid-result' };
  if (!result.length) return { kind: 'insufficient' };
  return { kind: 'succeeded', findings: result.map(({ finding, limitations }) => ({ finding, limitations })) };
}

export function createResearchWorker(execution: ResearchExecution, search: SyntheticSearch = syntheticSearch,
  clock = Date.now) {
  return async (jobId: string, shutdown: AbortSignal) => {
    if (shutdown.aborted) return 'deferred';
    const lease = await execution.claim(jobId);
    if (!lease || shutdown.aborted || lease.expiresAt <= clock()) return 'deferred';
    // A lost authorization reply rejects the call path. Recovery can inspect the committed receipt.
    if (!await execution.authorizeInvocation(lease)) return 'deferred';
    const remaining = Math.min(lease.expiresAt - clock(), 5_000);
    if (shutdown.aborted || remaining <= 0) return 'uncertain';
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(remaining)]);
    let onAbort: (() => void) | undefined;
    let response: Awaited<ReturnType<SyntheticSearch>>;
    try {
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Research execution interrupted'));
        signal.addEventListener('abort', onAbort, { once: true });
      });
      response = await Promise.race([interrupted, Promise.resolve().then(() => {
        signal.throwIfAborted();
        return search(signal);
      })]);
    } catch {
      return 'uncertain';
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted || response.measuredUnits !== 1 || !await execution.observeUsage(lease)) return 'uncertain';
    // The usage observation survives any rollback of evidence publication.
    if (!await execution.publish(lease, classify(response.result))) return 'deferred';
    return 'published';
  };
}
