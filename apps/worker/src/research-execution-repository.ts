import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { ResearchExecution, ResearchLease } from './research-worker.js';

type Scope = Pick<ResearchLease, 'accountId' | 'ideaId' | 'jobId'>;
type Clearance = Scope & { target: string; expiresAt: number };

export function researchExecutionRepository(pool: Pool, authorize: (jobId: string) => Promise<Clearance | undefined>) {
  async function current(lease: ResearchLease) {
    const clearance = await authorize(lease.jobId);
    if (!clearance || clearance.accountId !== lease.accountId || clearance.ideaId !== lease.ideaId ||
      clearance.jobId !== lease.jobId) return undefined;
    return clearance;
  }
  const fenced = (lease: ResearchLease, clearance: Clearance) => [
    lease.accountId, lease.ideaId, lease.jobId, lease.claimant, lease.epoch, clearance.target, new Date(clearance.expiresAt)
  ];
  const execution: ResearchExecution = {
    async claim(jobId) {
      const clearance = await authorize(jobId);
      if (!clearance || clearance.jobId !== jobId) return undefined;
      const claimant = randomUUID();
      const { rows: [claim] } = await pool.query<{ epoch: number; expiresAt: Date }>({
        text: 'SELECT * FROM m07_research.claim_job($1,$2,$3,$4,$5,$6)',
        values: [clearance.accountId, clearance.ideaId, jobId, claimant, clearance.target, new Date(clearance.expiresAt)],
        query_timeout: 2500
      });
      return claim && { accountId: clearance.accountId, ideaId: clearance.ideaId, jobId, claimant,
        epoch: claim.epoch, expiresAt: claim.expiresAt.getTime() };
    },
    async authorizeInvocation(lease) {
      const clearance = await current(lease);
      if (!clearance) return false;
      const { rows: [row] } = await pool.query<{ accepted: boolean }>({
        text: 'SELECT m07_research.authorize_invocation($1,$2,$3,$4,$5,$6,$7) AS accepted',
        values: fenced(lease, clearance), query_timeout: 2500
      });
      return row?.accepted === true && Date.now() < clearance.expiresAt;
    },
    async observeUsage(lease) {
      const clearance = await current(lease);
      if (!clearance) return false;
      const { rows: [row] } = await pool.query<{ accepted: boolean }>({
        text: 'SELECT m07_research.observe_usage($1,$2,$3,$4,$5,$6,$7,1) AS accepted',
        values: fenced(lease, clearance), query_timeout: 2500
      });
      return row?.accepted === true;
    },
    async publish(lease, outcome) {
      const clearance = await current(lease);
      if (!clearance) return false;
      const { rows: [row] } = await pool.query<{ accepted: boolean }>({
        text: 'SELECT m07_research.publish_job($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) AS accepted',
        values: [...fenced(lease, clearance), outcome.kind, JSON.stringify(outcome.kind === 'succeeded' ? outcome.findings : [])],
        query_timeout: 2500
      });
      return row?.accepted === true;
    }
  };
  return {
    execution,
    async recover(accountId: string, jobId: string, target: string) {
      const { rows: [row] } = await pool.query<{ recovered: boolean }>({
        text: 'SELECT m07_research.recover_job($1,$2,$3) AS recovered', values: [accountId, jobId, target], query_timeout: 2500
      });
      return row?.recovered === true;
    }
  };
}
