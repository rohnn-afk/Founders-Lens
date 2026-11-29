// Audited local Docker lifecycle. Persistent development and acceptance
// projects are protected; disposable test resources are the only automatic
// cleanup target.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DOCKER_PROJECTS = Object.freeze({
  daily: 'fl-dev-local',
  acceptance: 'fl-p9-cedar-acceptance',
  persistentShell: 'founders-lens-local',
  persistentP6: 'fl-p6-local'
});
export const DAILY_SERVICES = Object.freeze(['primary', 'authority', 'redis']);
const disposableProjectPatterns = Object.freeze([
  /^fl-p6-recovery-[0-9a-f-]+$/,
  /^fl-suppression(?:-deletion)?-[0-9a-f-]+$/,
  /^founders-lens-m05(?:-[a-z0-9-]+)?$/,
  /^m05-e2e-[0-9a-f-]+$/
]);
const legacyAcceptanceProjects = Object.freeze(['fl-p9-offline-acceptance', 'fl-p9-cedar-recheck']);
const DOCKER_CONTEXT = 'desktop-linux';

function docker(args, environment = process.env) {
  try {
    return execFileSync('docker', ['--context', DOCKER_CONTEXT, ...args],
      { encoding: 'utf8', windowsHide: true, env: environment }).trim();
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('Docker CLI is unavailable. Start Docker Desktop and select the desktop-linux context.');
    throw error;
  }
}
function json(args) {
  const output = docker(args);
  return output ? JSON.parse(output) : [];
}
function labels(resource) { return resource.Config?.Labels ?? resource.Labels ?? {}; }
function projectOf(resource) {
  const project = labels(resource)['com.docker.compose.project'];
  if (project) return project;
  const name = resource.Name?.replace(/^\//, '') ?? resource.name ?? '';
  return name;
}
function isDisposable(project) { return disposableProjectPatterns.some(pattern => pattern.test(project)); }
function isProtected(project) {
  return Object.values(DOCKER_PROJECTS).includes(project) || legacyAcceptanceProjects.includes(project) ||
    [...Object.values(DOCKER_PROJECTS), ...legacyAcceptanceProjects].some(value => project.startsWith(value + '-'));
}
export function classifyProject(project) {
  return Object.freeze({ protected: isProtected(project), disposable: isDisposable(project) });
}
function inspectResources() {
  const containerIds = docker(['ps', '-aq']).split(/\r?\n/).filter(Boolean);
  const containers = containerIds.map(id => json(['inspect', id])[0]).filter(Boolean).map(resource => ({
    kind: 'container', id: resource.Id, name: resource.Name?.replace(/^\//, ''), state: resource.State?.Status,
    project: projectOf(resource), labels: labels(resource), mounts: resource.Mounts ?? []
  }));
  const volumeNames = docker(['volume', 'ls', '-q']).split(/\r?\n/).filter(Boolean);
  const volumes = volumeNames.map(name => json(['volume', 'inspect', name])[0]).filter(Boolean).map(resource => ({
    kind: 'volume', name: resource.Name, project: resource.Labels?.['com.docker.compose.project'] ?? '',
    labels: resource.Labels ?? [], mounts: resource.UsageData ?? {}
  }));
  const networkNames = docker(['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/)
    .filter(name => name && !['bridge', 'host', 'none'].includes(name));
  const networks = networkNames.map(name => json(['network', 'inspect', name])[0]).filter(Boolean).map(resource => ({
    kind: 'network', name: resource.Name, project: resource.Labels?.['com.docker.compose.project'] ?? resource.Name,
    labels: resource.Labels ?? {}, mounts: []
  }));
  return { containers, volumes, networks };
}
function audit() {
  const resources = inspectResources();
  const grouped = new Map();
  for (const resource of [...resources.containers, ...resources.volumes, ...resources.networks]) {
    const project = resource.project || '(unlabeled)';
    const entry = grouped.get(project) ?? { project, ...classifyProject(project), resources: [] };
    entry.resources.push(resource);
    grouped.set(project, entry);
  }
  return { projects: [...grouped.values()].sort((a, b) => a.project.localeCompare(b.project)) };
}
export function projectStatus(project) {
  const entry = audit().projects.find(value => value.project === project);
  if (!entry) return Object.freeze({ present: false, project, protected: isProtected(project), disposable: isDisposable(project) });
  const counts = entry.resources.reduce((value, resource) => {
    value[resource.kind] = (value[resource.kind] ?? 0) + 1;
    if (resource.kind === 'container') value.running = (value.running ?? 0) + (resource.state === 'running' ? 1 : 0);
    return value;
  }, {});
  return Object.freeze({ present: true, project, protected: entry.protected, disposable: entry.disposable,
    containers: counts.container ?? 0, running: counts.running ?? 0, volumes: counts.volume ?? 0, networks: counts.network ?? 0,
    stoppedContainers: entry.resources.filter(resource => resource.kind === 'container' && resource.state !== 'running')
      .map(resource => resource.name) });
}
function printAudit(result) {
  console.log(JSON.stringify(result, null, 2));
}
function printStatus(result) {
  console.log('Docker local resources');
  console.log('Project\tClass\tContainers\tVolumes\tNetworks');
  for (const entry of result.projects) {
    const counts = entry.resources.reduce((value, resource) => {
      value[resource.kind] = (value[resource.kind] ?? 0) + 1;
      return value;
    }, {});
    const classification = entry.protected ? 'protected' : entry.disposable ? 'disposable' : 'unclassified';
    console.log(`${entry.project}\t${classification}\t${counts.container ?? 0}\t${counts.volume ?? 0}\t${counts.network ?? 0}`);
  }
  if (!result.projects.length) console.log('(none)');
}
export function stopDaily() {
  for (const service of DAILY_SERVICES) {
    try { docker(['stop', `${DOCKER_PROJECTS.daily}-${service}-1`]); }
    catch (error) {
      if (error instanceof Error && error.message.startsWith('Docker CLI is unavailable.')) throw error;
    }
  }
}
export function startDaily(operator) {
  for (const name of ['FL_P6_PRIMARY_ADMIN_PASSWORD', 'FL_SUPPRESSION_ADMIN_PASSWORD',
    'FL_SUPPRESSION_READER_PASSWORD', 'FL_SUPPRESSION_WRITER_PASSWORD', 'FL_P9_REDIS_PASSWORD']) {
    if (!/^[a-f0-9]{64}$/.test(operator?.[name] ?? '')) throw new Error('Local Compose credentials unavailable');
  }
  docker(['compose', '-f', 'compose.dev.yaml', '--project-name', DOCKER_PROJECTS.daily, 'start', '--wait'],
    { ...process.env, ...operator });
}
function removeDisposable(result) {
  const candidates = result.projects.filter(entry => entry.disposable && !entry.protected);
  for (const entry of candidates) {
    for (const resource of entry.resources.filter(value => value.kind === 'container' && value.state !== 'running')) {
      docker(['rm', '-f', resource.id]);
    }
    for (const resource of entry.resources.filter(value => value.kind === 'network')) {
      try { docker(['network', 'rm', resource.name]); } catch {}
    }
    const liveMounts = new Set(result.projects.flatMap(value => value.resources)
      .filter(value => value.kind === 'container' && value.state === 'running')
      .flatMap(value => value.mounts ?? []).map(mount => mount.Name).filter(Boolean));
    for (const resource of entry.resources.filter(value => value.kind === 'volume' && !liveMounts.has(resource.name))) {
      docker(['volume', 'rm', resource.name]);
    }
  }
  return candidates.map(entry => entry.project);
}
function removeLegacy(project) {
  if (!legacyAcceptanceProjects.includes(project)) throw new Error('Only explicitly listed legacy acceptance projects may be removed.');
  const result = audit();
  const entry = result.projects.find(value => value.project === project);
  if (!entry) return;
  if (entry.resources.some(resource => resource.kind === 'container' && resource.state === 'running')) {
    throw new Error(`Refusing to remove running legacy project ${project}. Stop it first.`);
  }
  for (const resource of entry.resources.filter(value => value.kind === 'container')) docker(['rm', '-f', resource.id]);
  for (const resource of entry.resources.filter(value => value.kind === 'network')) docker(['network', 'rm', resource.name]);
  for (const resource of entry.resources.filter(value => value.kind === 'volume')) docker(['volume', 'rm', resource.name]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command = 'status', ...args] = process.argv.slice(2);
  try {
    if (command === 'status') printStatus(audit());
    else if (command === 'cleanup-disposable') {
      const result = audit();
      printAudit(result);
      if (args[0] !== '--auto') throw new Error('Audit printed. Re-run with --auto to remove only verified disposable resources.');
      console.log(JSON.stringify({ removedProjects: removeDisposable(result) }));
    } else if (command === 'cleanup-legacy') {
      const project = args[0];
      if (args[1] !== '--confirm') throw new Error('Audit printed. Supply a project and --confirm for legacy removal.');
      printAudit(audit());
      removeLegacy(project);
      console.log(JSON.stringify({ removedProject: project }));
    } else throw new Error('Expected status, cleanup-disposable, or cleanup-legacy.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Docker lifecycle operation failed.');
    process.exitCode = 1;
  }
}
