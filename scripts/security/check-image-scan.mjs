import { archiveReader, containsConfig } from './image-runtime.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Reviewed advisory scope: both issues require OpenSSL QUIC. The staging
// applications use TCP TLS. A QUIC feature change requires revisiting this list.
const quicAdvisories = ['CVE-2026-107494', 'CVE-2026-124709'];
const day = 86_400_000;

export function evaluate(scan, { kev, openssl, now, staging = false, bookwormZlibVerified = false }) {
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
  for (const f of findings) {
    if (bookwormZlibVerified && f.id === "CVE-2023-45853" && f.scope === "debian" &&
        f.package === "zlib1g" && f.installed === "1:1.2.13.dfsg-1+deb12u1") {
      f.applicability = "Debian Bookworm zlib1g binary excludes contrib/minizip";
    }
  }
  return { packages, openssl, kevVersion: kev.catalogVersion, vulnerabilities: findings, secretCount,
    blockers: findings.filter(f => exploited.has(f.id) || (!f.applicability && (f.severity === 'CRITICAL' || (!staging && f.severity === 'HIGH')))) };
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
  const staging = process.env.GITHUB_ACTIONS === 'true' &&
    (process.env.GITHUB_REF === 'refs/heads/staging' ||
      (process.env.GITHUB_EVENT_NAME === 'pull_request' && process.env.GITHUB_BASE_REF === 'staging'));
  // Debian's tracker confirms this Bookworm package does not build contrib/minizip.
  // Bind that assessment to the exact official amd64 libz binary in the scanned image.
  let bookwormZlibVerified = false;
  if (scan.Results.some(r => r.Type === 'debian' && r.Vulnerabilities?.some(v => v.VulnerabilityID === 'CVE-2023-45853'))) {
    const release = run('docker', ['run', '--rm', '--network=none', '--entrypoint', 'cat', localId, '/etc/debian_version']);
    const proof = run('docker', ['run', '--rm', '--network=none', '--entrypoint', 'sh', localId, '-ec',
      'dpkg-query -W zlib1g']);
    const hash = run('docker', ['run', '--rm', '--network=none', '--entrypoint', 'sha256sum', localId,
      '/lib/x86_64-linux-gnu/libz.so.1.2.13']);
    bookwormZlibVerified = scan.Metadata.OS?.Family === 'debian' && release.split('.')[0] === '12' && proof.split('\n').includes('zlib1g\t1:1.2.13.dfsg-1+deb12u1') &&
      hash.startsWith('ace5150912a174a4db94f1f8a92e201ded2cce24b50d535ef4617cb569efbb93 ');
    console.log(artifact, 'Debian libz evidence', /^[0-9.]+$/.test(release) ? release : 'unrecognized release',
      proof === 'zlib1g\t1:1.2.13.dfsg-1+deb12u1', hash.match(/^[a-f0-9]{64}/)?.[0], bookwormZlibVerified);
  }
  const report = evaluate(scan, { kev: await response.json(), openssl, now: Date.now(), staging, bookwormZlibVerified });
  if (!['debian', 'node-pkg'].every(type => report.packages.some(pkg => pkg.type === type && pkg.name && pkg.version))) {
    throw new Error('Missing runtime package inventory');
  }
  writeFileSync(output, JSON.stringify({ ...report, imageConfigDigest: digest, sourceRevision: process.env.GITHUB_SHA,
    node: runtime.node, scanner: 'Trivy 0.70.0' }, null, 2));
  for (const f of report.blockers) console.error(artifact,f.id,f.scope,f.package,f.installed,f.severity);
  console.log(artifact,report.blockers.length,'blocking findings;',report.secretCount,'secret matches');
  if (report.blockers.length || report.secretCount) process.exitCode = 1;
}
