import { readFile } from 'node:fs/promises';
  import { setTimeout as delay } from 'node:timers/promises';
  import { pathToFileURL } from 'node:url';

  const repository = 'rohnn-afk/Founders-Lens';
  const registry = 'ghcr.io/rohnn-afk/founders-lens-';
  const api = 'https://founders-lens-staging-api.onrender.com';
  const digest = /^sha256:[0-9a-f]{64}$/;
  const busy = new Set(['created', 'queued', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress']);

  export async function deployStaging(env, release, request = fetch, pause = delay, report = console.log) {
    const targets = [
    { kind: 'api', id: env.RENDER_STAGING_API_SERVICE_ID, origin: api },
    { kind: 'web', id: env.RENDER_STAGING_WEB_SERVICE_ID, origin: 'https://founders-lens-workspace-staging.onrender.com' }
    ];
    if (env.GITHUB_ACTIONS !== 'true' || !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ||
    env.GITHUB_REF !== 'refs/heads/staging' || env.GITHUB_REPOSITORY !== repository ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') || release.sourceRevision !== env.GITHUB_SHA ||
    release.contract !== 'workspace-read-v1' || targets[0].id === targets[1].id ||
    !env.RENDER_API_KEY || /\s/.test(env.RENDER_API_KEY)) {
    throw new Error('Check staging ref, repository, source revision, workspace contract, distinct service IDs and Render credential in the protected staging environment');
    }
    const services = [];
    for (const target of targets) {
    const artifact = release[target.kind];
    const image = registry + target.kind;
    if (!/^srv-[a-z0-9]+$/.test(target.id ?? '') || artifact?.sourceRevision !== release.sourceRevision ||
      !artifact.reference?.startsWith(image + '@') || !digest.test(artifact.reference.slice(image.length + 1)) ||
      !digest.test(artifact.linuxAmd64ManifestDigest ?? '')) throw new Error('Staging artifact configuration rejected for ' + target.kind + '. Verify service ID, registry repository, source revision and both digests.');
    services.push(await preflight(target, artifact, image));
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
      const response = await request('https://api.render.com/v1/services/' + id + suffix, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: 'Bearer ' + env.RENDER_API_KEY, Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) })
      });
      if (!response.ok) throw new Error(`Render ${body ? 'submission' : 'verification'} returned HTTP ${response.status}`);
      return response.json();
    };
    const service = await call('');
    if (service.id !== id || service.name !== (kind === 'api' ? 'founders-lens-staging-api' : 'founders-lens-workspace-staging') || service.type !== 'web_service' ||
      service.autoDeploy !== 'no' || (service.autoDeployTrigger && service.autoDeployTrigger !== 'off') ||
      service.serviceDetails?.runtime !== 'image' || service.serviceDetails.url !== origin ||
      !['/health/live', '/health/ready'].includes(service.serviceDetails.healthCheckPath) ||
      service.imagePath?.split(/[:@]/, 1)[0] !== image) {
      throw new Error('Render ' + kind + ' service image configuration does not match staging policy');
    }
    if (kind === 'api') {
      const mode = await call('/env-vars/FL_STAGING_ADMISSION');
      if (mode.value !== 'standing-read-only') throw new Error('Render API standing admission requires FL_STAGING_ADMISSION=standing-read-only');
    }
    const history = await call('/deploys?limit=1');
    if (!Array.isArray(history) || history.some(item => busy.has(item.deploy?.status))) {
      throw new Error('Render already has an active deploy, or deploy history is unavailable');
    }
    const latest = history[0]?.deploy;
    return { kind, origin, call, artifact, image, latest, previous: latest?.status === 'live' ? latest.image?.ref : undefined };
  }

  async function promote({ kind, origin, call, artifact, image, latest }) {
    const match = item => item.image?.ref === artifact.reference &&
      [artifact.reference.slice(image.length + 1), artifact.linuxAmd64ManifestDigest].includes(item.image.sha);
    const deploy = latest?.status === 'live' && match(latest) ? latest :
      await call('/deploys', { imageUrl: artifact.reference });
    if (!/^dep-[a-z0-9]+$/.test(deploy.id ?? '')) throw new Error('Render deploy ID missing. Reconcile deploy history before retrying.');
    report(JSON.stringify({ event: 'staging_deploy_tracking', service: kind, deployment: deploy.id, revision: release.sourceRevision }));
    let live = false;
    for (let attempt = 0; attempt < 45; attempt++) {
      const current = await call('/deploys/' + deploy.id);
      if (current.status === 'live') {
        if (!match(current)) throw new Error('Render live digest differs from the release manifest');
        live = true;
        break;
      }
      if (!busy.has(current.status)) throw new Error('Render deploy failed. Inspect events for ' + deploy.id);
      await pause(10_000);
    }
    if (!live) throw new Error('Render deploy timed out. Inspect events for ' + deploy.id);
    for (let attempt = 0; attempt < 12; attempt++) {
      const paths = kind === 'api' ? ['/health/live', '/health/ready', '/api/v1/ideas'] : ['/health/live', '/health/ready', '/sign-in'];
      const statuses = await Promise.all(paths.map(path =>
        request(origin + path, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
          .then(async response => { await response.body?.cancel(); return response.status; }).catch(() => 0)));
      if (kind === 'api' && statuses[2] === 200) throw new Error('Staging API unexpectedly allowed an unauthenticated read');
      if (statuses[0] === 200 && statuses[1] === 200 && statuses[2] === (kind === 'api' ? 401 : 200)) {
        report(JSON.stringify({ event: 'staging_smoke_passed', deployment: deploy.id }));
        return;
      }
      await pause(5_000);
    }
    throw new Error('Staging smoke failed. Check readiness, standing admission and route responses for ' + deploy.id);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await deployStaging(process.env, JSON.parse(await readFile(process.argv[2], 'utf8')));
  } catch (error) {
    // Provider responses contain configuration and URLs. Print only our own diagnostics.
    console.error(error.constructor === Error ? error.message : 'Staging deployment verification failed.');
    process.exitCode = 1;
  }
}
