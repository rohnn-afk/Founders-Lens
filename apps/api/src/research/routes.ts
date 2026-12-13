import { Router, type Request } from 'express';
import { documentedRoute } from '../documentation/routes.js';
import type { Principal } from '../security/principal.js';
import { emptyQuery, idempotencyKey, input, listQuery, uuid } from '../workspace/contracts.js';
import { authenticatedRequest, parseRequestBody, readSingleHeader, sendReadDto } from '../workspace/routes.js';
import type { createResearchAdmission } from './admission.js';
import { researchRequest } from './contracts.js';
import type { createResearchReads } from './reads.js';

export function researchRoutes(admit: ReturnType<typeof createResearchAdmission>, reads: ReturnType<typeof createResearchReads>,
  authenticate: (request: Request) => Promise<Principal>) {
  const router = Router();
  documentedRoute(router, 'get', '/ideas/:ideaId/research-jobs', authenticatedRequest(authenticate, async (req, res, principal) => {
    sendReadDto(res, await reads.listJobs(principal, input(uuid, req.params['ideaId']), input(listQuery, req.query)));
  }));
  documentedRoute(router, 'post', '/ideas/:ideaId/research-jobs', authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    const ideaId = input(uuid, req.params['ideaId']);
    const key = input(idempotencyKey, readSingleHeader(req, 'idempotency-key'));
    await parseRequestBody(req, res);
    const job = await admit(principal, ideaId, key, { kind: 'manual', request: input(researchRequest, req.body) });
    res.location('/api/v1/research-jobs/' + job.id).status(202).json(job);
  }));
  documentedRoute(router, 'get', '/research-jobs/:researchJobId', authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    sendReadDto(res, await reads.job(principal, input(uuid, req.params['researchJobId'])));
  }));
  documentedRoute(router, 'get', '/ideas/:ideaId/evidence', authenticatedRequest(authenticate, async (req, res, principal) => {
    sendReadDto(res, await reads.listEvidence(principal, input(uuid, req.params['ideaId']), input(listQuery, req.query)));
  }));
  return router;
}
