import { readFile } from 'node:fs/promises';
  import { setTimeout as delay } from 'node:timers/promises';
  import { pathToFileURL } from 'node:url';

  const repository = 'rohnn-afk/Founders-Lens';
  const registry = 'ghcr.io/rohnn-afk/founders-lens-';
  const api = 'https://founders-lens-staging-api.onrender.com';
  const digest = /^sha256:[0-9a-f]{64}$/;
  const busy = new Set(['created', 'queued', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress']);

  class DeploymentError extends Error {}

  export async function deployStaging(env, release, request = fetch, pause = delay, report = console.log, preflightOnly = false) {
    const admission = env.FL_STAGING_EXPECTED_ADMISSION || 'standing-read-only';
    if (!['standing-read-only', 'standing-founder-write'].includes(admission)) {
      throw new DeploymentError('Unknown approved staging admission profile');
    }
    const targets = [
    { kind: 'api', id: env.RENDER_STAGING_API_SERVICE_ID, origin: api },
    { kind: 'web', id: env.RENDER_STAGING_WEB_SERVICE_ID, origin: 'https://founders-lens-workspace-staging.onrender.com' }
    ];
    if (env.GITHUB_ACTIONS !== 'true' || !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ||
    env.GITHUB_REF !== 'refs/heads/staging' || env.GITHUB_REPOSITORY !== repository ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') || targets[0].id === targets[1].id ||
    (preflightOnly ? env.GITHUB_EVENT_NAME !== 'workflow_dispatch' :
      release?.sourceRevision !== env.GITHUB_SHA || release?.contract !== 'workspace-read-v1') ||
    !env.RENDER_API_KEY || /\s/.test(env.RENDER_API_KEY)) {
    throw new DeploymentError('Check staging ref, repository, source revision, workspace contract, distinct service IDs and Render credential in the protected staging environment');
    }
    const services = [];
    let rejected = false;
    for (const target of targets) {
    const artifact = release?.[target.kind];
    const image = registry + target.kind;
    if (!/^srv-[a-z0-9]+$/.test(target.id ?? '') || (!preflightOnly && (artifact?.sourceRevision !== release.sourceRevision ||
      !artifact.reference?.startsWith(image + '@') || !digest.test(artifact.reference.slice(image.length + 1)) ||
      !digest.test(artifact.linuxAmd64ManifestDigest ?? '')))) throw new DeploymentError('Staging artifact configuration rejected for ' + target.kind + '. Verify service ID, registry repository, source revision and both digests.');
    try {
      services.push(await preflight(target, artifact, image));
    } catch (error) {
      if (!preflightOnly) throw error;
      rejected = true;
      report(JSON.stringify({ event: 'staging_preflight_failed', service: target.kind,
        reason: error instanceof DeploymentError ? error.message : 'Render metadata unavailable' }));
    }
    }
    if (preflightOnly) {
      if (rejected) throw new DeploymentError('Staging preflight rejected. Review the service diagnostics.');
      return;
    }
    const [apiService, webService] = services;
  report(JSON.stringify({ event: 'staging_release_previous', api: apiService.previous, web: webService.previous }));
  let apiVerified = false;
    try {
    await promote(apiService);
    apiVerified = true;
    await promote(webService);
    } catch (error) {
    report(JSON.stringify({ event: 'staging_pair_incomplete', revision: release.sourceRevision,
      apiVerified, api: release.api.reference, previousWeb: webService.previous }));
    throw error;
  }

  async function preflight({ kind, id, origin }, artifact, image) {
    const call = async (suffix, body) => {
      if (preflightOnly && body !== undefined) throw new DeploymentError('Preflight permits GET requests only');
      const response = await request('https://api.render.com/v1/services/' + id + suffix, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: 'Bearer ' + env.RENDER_API_KEY, Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) })
      });
      if (!response.ok) throw new DeploymentError(`Render ${body ? 'submission' : 'verification'} returned HTTP ${response.status}`);
      return response.json();
    };
    const service = await call('');
    const fields = {
      id: service.id === id,
      name: service.name === (kind === 'api' ? 'founders-lens-staging-api' : 'founders-lens-workspace-staging'),
      type: service.type === 'web_service',
      autoDeploy: service.autoDeploy === 'no',
      autoDeployTrigger: !service.autoDeployTrigger || service.autoDeployTrigger === 'off',
      runtime: service.serviceDetails?.runtime === 'image',
      url: service.serviceDetails?.url === origin,
      healthCheckPath: ['/health/live', '/health/ready'].includes(service.serviceDetails?.healthCheckPath),
      imagePath: typeof service.imagePath === 'string' && service.imagePath.split(/[:@]/, 1)[0] === image
    };
    const history = await call('/deploys?limit=20');
    if (!Array.isArray(history) || history.some(item => busy.has(item.deploy?.status))) {
      throw new DeploymentError('Render already has an active deploy, or deploy history is unavailable');
    }
    const latest = history[0]?.deploy;
    const live = history.find(item => item.deploy?.status === 'live')?.deploy;
    const liveImage = live?.image;
    const recovery = live && {
      id: /^dep-[a-z0-9]+$/.test(live.id) ? live.id : undefined,
      reference: typeof liveImage?.ref === 'string' && liveImage.ref.startsWith(image + '@') &&
        digest.test(liveImage.ref.slice(image.length + 1)) ? liveImage.ref : undefined,
      digest: digest.test(liveImage?.sha ?? '') ? liveImage.sha : undefined
    };
    if (kind === 'api') {
      const mode = await call('/env-vars/FL_STAGING_ADMISSION');
      fields.standingAdmission = mode.value === admission;
    }
    report(JSON.stringify({ event: 'staging_service_preflight', service: kind, fields, live: recovery ?? null,
      metadata: {
        imagePathPresent: typeof service.imagePath === 'string',
        imagePathInServiceDetails: typeof service.serviceDetails?.imagePath === 'string',
        urlMatchesWithTrailingSlash: service.serviceDetails?.url === origin + '/'
      }
    }));
    const mismatches = Object.keys(fields).filter(field => !fields[field]);
    if (mismatches.length) throw new DeploymentError('Render ' + kind + ' staging policy mismatch: ' + mismatches.join(', ') +
      (mismatches.includes('standingAdmission') ? ' (standing admission must be ' + admission + ')' : ''));
    return { kind, origin, call, artifact, image, latest, previous: latest?.status === 'live' ? latest.image?.ref : undefined };
  }

  async function promote({ kind, origin, call, artifact, image, latest }) {
    const match = item => item.image?.ref === artifact.reference &&
      [artifact.reference.slice(image.length + 1), artifact.linuxAmd64ManifestDigest].includes(item.image.sha);
    const deploy = latest?.status === 'live' && match(latest) ? latest :
      await call('/deploys', { imageUrl: artifact.reference });
    if (!/^dep-[a-z0-9]+$/.test(deploy.id ?? '')) throw new DeploymentError('Render deploy ID missing. Reconcile deploy history before retrying.');
    report(JSON.stringify({ event: 'staging_deploy_tracking', service: kind, deployment: deploy.id, revision: release.sourceRevision }));
    let live = false;
    for (let attempt = 0; attempt < 45; attempt++) {
      const current = await call('/deploys/' + deploy.id);
      if (current.status === 'live') {
        if (!match(current)) throw new DeploymentError('Render live digest differs from the release manifest');
        live = true;
        break;
      }
      if (!busy.has(current.status)) throw new DeploymentError('Render deploy failed. Inspect events for ' + deploy.id);
      await pause(10_000);
    }
    if (!live) throw new DeploymentError('Render deploy timed out. Inspect events for ' + deploy.id);
    for (let attempt = 0; attempt < 12; attempt++) {
      const paths = kind === 'api' ? ['/health/live', '/health/ready', '/api/v1/ideas'] : ['/health/live', '/health/ready', '/sign-in'];
      const statuses = await Promise.all(paths.map(path =>
        request(origin + path, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
          .then(async response => { await response.body?.cancel(); return response.status; }).catch(() => 0)));
      if (kind === 'api' && statuses[2] === 200) throw new DeploymentError('Staging API unexpectedly allowed an unauthenticated read');
      if (statuses[0] === 200 && statuses[1] === 200 && statuses[2] === (kind === 'api' ? 401 : 200)) {
        report(JSON.stringify({ event: 'staging_smoke_passed', deployment: deploy.id }));
        return;
      }
      await pause(5_000);
    }
    throw new DeploymentError('Staging smoke failed. Check readiness, standing admission and route responses for ' + deploy.id);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const preflightOnly = process.argv[2] === '--preflight-only';
    await deployStaging(process.env, preflightOnly ? undefined : JSON.parse(await readFile(process.argv[2], 'utf8')),
      fetch, delay, console.log, preflightOnly);
  } catch (error) {
    // Provider responses contain configuration and URLs. Print only our own diagnostics.
    console.error(error instanceof DeploymentError ? error.message : 'Staging deployment verification failed.');
    process.exitCode = 1;
  }
}
