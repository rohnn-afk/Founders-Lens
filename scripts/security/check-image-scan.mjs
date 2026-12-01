import { archiveReader, containsConfig } from './image-runtime.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Reviewed advisory scope: both issues require OpenSSL QUIC. The staging
// applications use TCP TLS. A QUIC feature change requires revisiting this list.
const quicAdvisories = ['CVE-2026-107494', 'CVE-2026-124709'];
const day = 86_400_000;

export function evaluate(scan, { kev, openssl, now }) {
  if (scan.SchemaVersion !== 2 || !Array.isArray(scan.Results) ||
      !scan.Results.some(r => r.Class === 'os-pkgs' && r.Type === 'debian') ||
      !scan.Results.some(r => r.Class === 'lang-pkgs' && r.Type === 'node-pkg')) {
    throw new Error('Incomplete Debian or Node package inventory');
  }
  if (!Array.isArray(kev.vulnerabilities) || !kev.count || kev.count !== kev.vulnerabilities.length ||
      !kev.vulnerabilities.every(v => /^CVE-\d{4}-\d+$/.test(v.cveID))) throw new Error('Invalid CISA KEV catalog');
  const catalogAge = now - Date.parse(kev.dateReleased);
  if (!Number.isFinite(catalogAge) || catalogAge < 0 || catalogAge > 14 * day) throw new Error('Stale CISA KEV catalog');
  const exploited = new Set(kev.vulnerabilities.map(v => v.cveID));
  if (!/^\d+\.\d+\.\d+[a-z]*$/.test(openssl)) throw new Error('Missing embedded OpenSSL inventory');
  const packages = scan.Results.flatMap(result => (result.Packages ?? []).map(pkg => ({
    name: pkg.Name, version: pkg.Version, source: pkg.SrcName, sourceVersion: pkg.SrcVersion, type: result.Type
  })));
  const findings = scan.Results.flatMap(r => (r.Vulnerabilities ?? []).map(v => ({
    id: v.VulnerabilityID, severity: v.Severity, package: v.PkgName, installed: v.InstalledVersion,
    fixed: v.FixedVersion, scope: r.Class === 'os-pkgs' && r.Type === 'debian' ? 'debian' : r.Type
  })));
  if (!/^3\.5\.\d+$/.test(openssl) || Number(openssl.split('.')[2]) < 9) throw new Error('Unassessed embedded OpenSSL release line');
  if (openssl === '3.5.9') for (const id of quicAdvisories) {
    findings.push({ id, severity: 'HIGH', package: 'node:openssl', installed: openssl, scope: 'embedded' });
  }
  for (const f of findings) {
    if (![f.id,f.package,f.installed,f.scope].every(v => typeof v === 'string' && v.length) ||
      (f.fixed !== undefined && typeof f.fixed !== 'string') ||
      !['UNKNOWN','LOW','MEDIUM','HIGH','CRITICAL'].includes(f.severity)) throw new Error('Malformed vulnerability record');
  }
  const secretCount = scan.Results.reduce((n,r) => n + (r.Secrets?.length ?? 0), 0);
  return { packages, openssl, kevVersion: kev.catalogVersion, vulnerabilities: findings, secretCount,
    blockers: findings.filter(f => exploited.has(f.id) || f.severity === 'CRITICAL' || f.severity === 'HIGH') };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output, image, digest, artifact = 'api'] = process.argv.slice(2);
  const scan = JSON.parse(readFileSync(input));
  const run = (cmd,args) => execFileSync(cmd,args,{encoding:'utf8'}).trim();
  const localId = run('docker',['image','inspect','--format','{{.Id}}',image]);
  if (!['api','web'].includes(artifact) || !/^sha256:[a-f0-9]{64}$/.test(digest) ||
      digest !== scan.Metadata?.ImageID || !containsConfig(localId, digest, archiveReader(artifact)) ||
      run('git',['rev-parse','HEAD']) !== process.env.GITHUB_SHA) throw new Error('Scan or runtime image identity mismatch');
  const response = await fetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
    { redirect:'error', signal:AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('CISA KEV catalog unavailable');
  const runtime = JSON.parse(run('docker',['run','--rm','--network=none','--entrypoint','node',localId,'-p','JSON.stringify({node:process.versions.node,openssl:process.versions.openssl,quic:process.features.quic})']));
  const { openssl } = runtime;
  const report = evaluate(scan, { kev: await response.json(), openssl, now: Date.now() });
  if (!['debian', 'node-pkg'].every(type => report.packages.some(pkg => pkg.type === type && pkg.name && pkg.version))) {
    throw new Error('Missing runtime package inventory');
  }
  writeFileSync(output, JSON.stringify({ ...report, imageConfigDigest: digest, sourceRevision: process.env.GITHUB_SHA,
    node: runtime.node, scanner: 'Trivy 0.70.0' }, null, 2));
  for (const f of report.blockers) console.error(artifact,f.id,f.scope,f.package,f.installed,f.severity);
  console.log(artifact,report.blockers.length,'blocking findings;',report.secretCount,'secret matches');
  if (report.blockers.length || report.secretCount) process.exitCode = 1;
}
