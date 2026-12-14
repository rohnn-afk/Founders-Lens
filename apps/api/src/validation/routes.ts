import { Router, type Request } from 'express';
import { documentedRoute } from '../documentation/routes.js';
import type { Principal } from '../security/principal.js';
import { emptyQuery, etag, idempotencyKey, ifMatch, input, listQuery, uuid } from '../workspace/contracts.js';
import { authenticatedRequest, parseRequestBody, readSingleHeader, sendReadDto } from '../workspace/routes.js';
import { assumptionCreate, assumptionPatch, experimentCreate, experimentCreateLegacy, experimentListQuery, experimentPatch,
  experimentPatchLegacy, experimentWriteQuery, learningCreate, learningCreateLegacy, learningWriteQuery, linkCreate } from './contracts.js';
import type { createValidationService } from './service.js';

export function validationRoutes(service: ReturnType<typeof createValidationService>, authenticate: (req: Request) => Promise<Principal>) {
  const router = Router();
  const routeId = (req: Request, name: string) => input(uuid, req.params[name]);
  const assumptions = '/ideas/:ideaId/assumptions';
  const links = '/assumptions/:assumptionId/evidence-links';
  const experiments = '/ideas/:ideaId/experiments';
  documentedRoute(router, 'get', '/ideas/:ideaId/learnings', authenticatedRequest(authenticate, async (req, res, principal) => {
    const { projectionVersion, ...query } = input(experimentListQuery, req.query);
    sendReadDto(res, await service.learnings(principal, routeId(req, 'ideaId'), query, projectionVersion));
  }));
  documentedRoute(router, 'post', '/experiments/:experimentId/learnings', authenticatedRequest(authenticate, async (req, res, principal) => {
    const { projectionVersion } = input(learningWriteQuery, req.query);
    const key = input(idempotencyKey, readSingleHeader(req, 'idempotency-key'));
    await parseRequestBody(req, res);
    const result = await service.createLearning(principal, routeId(req, 'experimentId'), key, projectionVersion === '1'
      ? { projection: '1', body: input(learningCreateLegacy, req.body) }
      : { projection: projectionVersion, body: input(learningCreate, req.body) });
    res.status(201).json(result);
  }));
  documentedRoute(router, 'get', assumptions, authenticatedRequest(authenticate, async (req, res, principal) => {
    sendReadDto(res, await service.assumptions(principal, routeId(req, 'ideaId'), input(listQuery, req.query)));
  }));
  documentedRoute(router, 'post', assumptions, authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    await parseRequestBody(req, res);
    const result = await service.createAssumption(principal, routeId(req, 'ideaId'), input(assumptionCreate, req.body).statement);
    res.set('ETag', etag(result.version)).status(201).json(result);
  }));
  documentedRoute(router, 'patch', '/assumptions/:assumptionId', authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    const match = ifMatch(readSingleHeader(req, 'if-match'));
    await parseRequestBody(req, res);
    const result = await service.patchAssumption(principal, routeId(req, 'assumptionId'), match, input(assumptionPatch, req.body));
    res.set('ETag', etag(result.version));
    sendReadDto(res, result);
  }));
  documentedRoute(router, 'get', links, authenticatedRequest(authenticate, async (req, res, principal) => {
    sendReadDto(res, await service.links(principal, routeId(req, 'assumptionId'), input(listQuery, req.query)));
  }));
  documentedRoute(router, 'post', links, authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    await parseRequestBody(req, res);
    res.status(201).json(await service.attach(principal, routeId(req, 'assumptionId'), input(linkCreate, req.body)));
  }));
  documentedRoute(router, 'delete', links + '/:evidenceId', authenticatedRequest(authenticate, async (req, res, principal) => {
    input(emptyQuery, req.query);
    await service.detach(principal, routeId(req, 'assumptionId'), routeId(req, 'evidenceId'));
    res.status(204).end();
  }));
  documentedRoute(router, 'get', experiments, authenticatedRequest(authenticate, async (req, res, principal) => {
    const { projectionVersion, ...query } = input(experimentListQuery, req.query);
    sendReadDto(res, await service.experiments(principal, routeId(req, 'ideaId'), query, projectionVersion));
  }));
  documentedRoute(router, 'post', experiments, authenticatedRequest(authenticate, async (req, res, principal) => {
    const { projectionVersion } = input(experimentWriteQuery, req.query);
    const key = input(idempotencyKey, readSingleHeader(req, 'idempotency-key'));
    await parseRequestBody(req, res);
    const result = await service.createExperiment(principal, routeId(req, 'ideaId'), key, projectionVersion === '3'
      ? { projection: '3', body: input(experimentCreate, req.body) }
      : { projection: '1', body: input(experimentCreateLegacy, req.body) });
    res.set('ETag', etag(result.version)).status(201).json(result);
  }));
  documentedRoute(router, 'patch', '/experiments/:experimentId', authenticatedRequest(authenticate, async (req, res, principal) => {
    const { projectionVersion } = input(experimentWriteQuery, req.query);
    const match = ifMatch(readSingleHeader(req, 'if-match'));
    await parseRequestBody(req, res);
    const result = await service.patchExperiment(principal, routeId(req, 'experimentId'), match,
      input(projectionVersion === '3' ? experimentPatch : experimentPatchLegacy, req.body), projectionVersion);
    res.set('ETag', etag(result.version));
    sendReadDto(res, result);
  }));
  return router;
}
