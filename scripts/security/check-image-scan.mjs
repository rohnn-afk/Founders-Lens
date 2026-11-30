import { archiveReader, containsConfig, reviewedRuntime } from './image-runtime.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Reviewed advisory scope: both issues require OpenSSL QUIC. The staging
// applications use TCP TLS. A QUIC feature change requires revisiting this list.
const quicAdvisories = ['CVE-2026-107494', 'CVE-2026-124709'];
const day = 86_400_000;

export function evaluate(scan, { kev, staging, approved, openssl, embeddedFixAvailable, now }) {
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
  const findings = scan.Results.flatMap(r => (r.Vulnerabilities ?? []).map(v => ({
    id: v.VulnerabilityID, severity: v.Severity, package: v.PkgName, installed: v.InstalledVersion,
    fixed: v.FixedVersion, scope: r.Class === 'os-pkgs' && r.Type === 'debian' ? 'debian' : r.Type
  })));
  if (!/^3\.5\.\d+$/.test(openssl) || Number(openssl.split('.')[2]) < 9) throw new Error('Unassessed embedded OpenSSL release line');
  if (openssl === '3.5.9') for (const id of quicAdvisories) {
    findings.push({ id, severity: 'HIGH', package: 'node:openssl', installed: openssl, scope: 'embedded' });
  }
  // Use public disclosure dates. Rebuilding an image never resets the clock.
  const disclosures = ['2026-11-24', '2026-11-17'];
  let expiry = Infinity;
  for (const f of findings) {
    if (!f.id || !f.package || !['UNKNOWN','LOW','MEDIUM','HIGH','CRITICAL'].includes(f.severity)) throw new Error('Malformed vulnerability record');
    const index = quicAdvisories.indexOf(f.id);
    const start = Date.parse(disclosures[index]);
    const deadline = start + 21 * day;
    const scoped = (f.scope === 'debian' && f.package === 'libssl3t64' && f.installed === '3.5.9-1~deb13u1') ||
      (f.scope === 'embedded' && f.package === 'node:openssl');
    f.accepted = Boolean(staging && approved && embeddedFixAvailable === false && scoped && index >= 0 && f.severity === 'HIGH' &&
      !f.fixed && !exploited.has(f.id) && now >= start && now < deadline);
    if (f.accepted) expiry = Math.min(expiry, deadline);
  }
  const secretCount = scan.Results.reduce((n,r) => n + (r.Secrets?.length ?? 0), 0);
  return { openssl, kevVersion: kev.catalogVersion, vulnerabilities: findings, secretCount,
    blockers: findings.filter(f => exploited.has(f.id) || f.severity === 'CRITICAL' || (f.severity === 'HIGH' && !f.accepted)),
    exceptionExpiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : null };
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
  const runtime = JSON.parse(run('docker',['run','--rm','--network=none','--entrypoint','/nodejs/bin/node',localId,'-p','JSON.stringify({node:process.versions.node,openssl:process.versions.openssl,quic:process.features.quic})']));
  const { openssl } = runtime;
  const config = JSON.parse(run('docker',['image','inspect','--format','{{json .Config}}',localId]));
  const exposureVerified = reviewedRuntime(artifact,config,runtime);
  const env = process.env;
  const staging = env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === 'rohnn-afk/Founders-Lens' &&
    ((env.GITHUB_EVENT_NAME === 'pull_request' && env.GITHUB_BASE_REF === 'staging') ||
    (['push','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_REF === 'refs/heads/staging'));
  const nodeReleases = await fetch("https://nodejs.org/dist/index.json", { redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!nodeReleases.ok) throw new Error("Supported Node release inventory unavailable");
  const releases = (await nodeReleases.json()).filter(r => /^v24\./.test(r.version));
  if (!releases.length || !releases.every(r => typeof r.openssl === "string")) throw new Error("Incomplete Node 24 inventory");
  const embeddedFixAvailable = releases.some(r => /^3\.5\.(\d+)/.test(r.openssl) && Number(r.openssl.split(".")[2]) >= 10);
  const report = evaluate(scan,{kev:await response.json(),staging,approved:exposureVerified && env.FL_STAGING_RISK_POLICY === 'quic-v1',
    openssl,embeddedFixAvailable,now:Date.now()});
  writeFileSync(output,JSON.stringify({...report, exposureVerified, runtime, imageConfigDigest:digest},null,2));
  for (const f of report.blockers) console.error(artifact,f.id,f.scope,f.package,f.installed,f.severity);
  console.log(artifact,report.blockers.length,'blocking findings;',report.secretCount,'secret matches');
  if (report.blockers.length || report.secretCount) process.exitCode = 1;
}
