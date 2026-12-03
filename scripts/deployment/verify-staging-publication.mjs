import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repository = 'rohnn-afk/Founders-Lens';
const digest = /^sha256:[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const numericId = /^[1-9][0-9]{0,15}$/;
const manifestName = 'staging-workspace-release';
const archiveLimit = 32 * 1024;

export async function checkStagingTip(sha, get) {
  if (!revision.test(sha ?? '')) throw new Error('Invalid staging source SHA');
  const tip = (await get('git/ref/heads/staging'))?.object?.sha;
  if (tip !== sha) {
    throw new Error(`Staging tip mismatch: expected ${sha}; observed ${revision.test(tip ?? '') ? tip : 'invalid SHA'}`);
  }
}

export async function verifyPublication(sha, runId, artifactId, get) {
  if (!numericId.test(runId ?? '') || !numericId.test(artifactId ?? '')) {
    throw new Error('Deploy requires a numeric publication run ID and release artifact ID');
  }
  await checkStagingTip(sha, get);
  const run = await get(`actions/runs/${runId}`);
  if (String(run?.id) !== runId || run.path !== '.github/workflows/ci.yml' || run.event !== 'workflow_dispatch' ||
    run.head_branch !== 'staging' || run.head_sha !== sha || run.status !== 'completed' || run.conclusion !== 'success' ||
    run.repository?.full_name !== repository || run.head_repository?.full_name !== repository) {
    throw new Error('Select a successful canonical staging publication run for the exact staging tip');
  }
  const jobs = (await get(`actions/runs/${runId}/jobs?filter=latest&per_page=100`))?.jobs;
  const successful = name => jobs?.filter(job => job.name === name && job.conclusion === 'success') ?? [];
  const [publish] = successful('Publish staging workspace');
  if (!publish || !['Build and test', 'Secret and dependency checks', 'Build, smoke-test and scan API and web images']
    .every(name => successful(name).length === 1) || successful('Publish staging workspace').length !== 1) {
    throw new Error('Publication run did not complete the required application, security, image and publication jobs');
  }
  const artifact = await get(`actions/artifacts/${artifactId}`);
  const created = Date.parse(artifact?.created_at);
  if (String(artifact?.id) !== artifactId || String(artifact.workflow_run?.id) !== runId ||
    artifact.name !== manifestName || artifact.expired !== false || !digest.test(artifact.digest ?? '') ||
    !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 1 || artifact.size_in_bytes > archiveLimit ||
    !(created >= Date.parse(publish.started_at) && created <= Date.parse(publish.completed_at))) {
    throw new Error('Select the unexpired staging-workspace-release artifact from the successful publication job');
  }
  return artifact;
}

export function verifyManifest(manifest, sha) {
  if (!revision.test(sha ?? '') || manifest?.sourceRevision !== sha || manifest.contract !== 'workspace-read-v1') {
    throw new Error('Release manifest has the wrong staging source revision or workspace contract');
  }
  for (const service of ['api', 'web']) {
    const image = `ghcr.io/rohnn-afk/founders-lens-${service}`;
    const artifact = manifest[service];
    if (artifact?.sourceRevision !== sha || artifact.tag !== `${image}:${sha}` ||
      typeof artifact.reference !== 'string' || !artifact.reference.startsWith(image + '@') ||
      !digest.test(artifact.reference.slice(image.length + 1)) ||
      !digest.test(artifact.linuxAmd64ManifestDigest ?? '') || !digest.test(artifact.imageConfigDigest ?? '')) {
      throw new Error(`Release manifest has an invalid ${service} repository, source tag or digest`);
    }
  }
}

export function verifyArchiveDigest(archive, expected) {
  const observed = 'sha256:' + createHash('sha256').update(archive).digest('hex');
  if (observed !== expected) {
    throw new Error(`Release artifact archive digest mismatch: expected ${expected}; observed ${observed}`);
  }
}

function github(endpoint, maxBuffer) {
  try {
    return execFileSync('gh', ['api', `repos/${repository}/${endpoint}`], { maxBuffer, timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new Error('GitHub could not read the selected staging release metadata or artifact');
  }
}

async function main(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF !== 'refs/heads/staging' || env.GITHUB_REPOSITORY !== repository) {
    throw new Error('Release verification requires a manual run on the canonical staging branch');
  }
  const get = endpoint => JSON.parse(github(endpoint));
  const sha = env.GITHUB_SHA;
  if (process.argv[2] === 'check-tip') return checkStagingTip(sha, get);
  const id = env.RELEASE_ARTIFACT_ID;
  const artifact = await verifyPublication(sha, env.PUBLICATION_RUN_ID, id, get);
  const archive = github(`actions/artifacts/${id}/zip`, archiveLimit);
  verifyArchiveDigest(archive, artifact.digest);
  const temp = mkdtempSync(join(tmpdir(), 'staging-release-'));
  try {
    const zipped = join(temp, 'artifact.zip');
    writeFileSync(zipped, archive);
    let manifest;
    try {
      manifest = JSON.parse(execFileSync('unzip', ['-p', zipped, 'manifest.json'], { maxBuffer: archiveLimit,
        timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch {
      throw new Error('Release artifact does not contain a readable manifest.json');
    }
    verifyManifest(manifest, sha);
    mkdirSync('release', { recursive: true });
    writeFileSync('release/manifest.json', JSON.stringify(manifest), { flag: 'wx' });
    console.log(`Verified staging publication run ${env.PUBLICATION_RUN_ID}, artifact ${id}, source ${sha}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(error => {
    // Do not emit response bodies, CLI errors or credentials.
    console.error(error instanceof SyntaxError ? 'Invalid GitHub release metadata' : error.message);
    process.exitCode = 1;
  });
}
