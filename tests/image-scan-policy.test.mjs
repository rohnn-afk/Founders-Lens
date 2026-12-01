import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate } from '../scripts/security/check-image-scan.mjs';

const id = 'CVE-2026-124709';
const kev = { dateReleased: '2026-11-27', count: 1, vulnerabilities: [{ cveID: 'CVE-2020-1234' }] };
const context = { kev, openssl: '3.5.9', now: Date.parse('2026-11-30') };
const finding = { VulnerabilityID: id, Severity: 'HIGH', PkgName: 'libssl3t64', InstalledVersion: '3.5.9-1~deb13u1' };
const scan = { SchemaVersion: 2, Results: [{Class:'os-pkgs',Type:'debian',Vulnerabilities:[finding]}, {Class:'lang-pkgs',Type:'node-pkg'}] };
test('system and embedded highs always block and published fields omit secret content', () => {
  const input = structuredClone(scan);
  input.Results[0].Packages = [{ Name: 'libssl', Version: '1', SrcName: 'openssl', SrcVersion: '1', FilePath: 'PRIVATE_SENTINEL' }];
  input.Metadata = { ImageConfig: { Env: ['PRIVATE_SENTINEL'] } };
  input.Results[0].Secrets = [{ Match: 'PRIVATE_SENTINEL' }];
  input.Results[0].Vulnerabilities[0].Description = 'PRIVATE_SENTINEL';
  const report = evaluate(input,context);
  assert.deepEqual(report.packages, [{name:'libssl',version:'1',source:'openssl',sourceVersion:'1',type:'debian'}]);
  assert.equal(report.blockers.length,3);
  assert.equal(report.secretCount,1);
  assert.ok(!JSON.stringify(report).includes('PRIVATE_SENTINEL'));
});
test('critical, fixed, unreviewed and exploited findings block', () => {
  for (const change of [{Severity:'CRITICAL'},{FixedVersion:'patched'},{PkgName:'other'},{Severity:'LOW',VulnerabilityID:'CVE-2020-1234'}]) {
    const input = structuredClone(scan);
    Object.assign(input.Results[0].Vulnerabilities[0],change);
    assert.equal(evaluate(input,context).blockers.length,3);
  }
});
test('restricted staging reports highs and keeps applicable criticals and KEV blocking', () => {
  const staging = { ...context, staging: true };
  assert.equal(evaluate(scan, staging).vulnerabilities.length, 3);
  assert.equal(evaluate(scan, staging).blockers.length, 0);
  const input = structuredClone(scan);
  const finding = input.Results[0].Vulnerabilities[0];
  Object.assign(finding, { VulnerabilityID: 'CVE-2023-45853', Severity: 'CRITICAL',
    PkgName: 'zlib1g', InstalledVersion: '1:1.2.13.dfsg-1+deb12u1' });
  assert.equal(evaluate(input, staging).blockers.length, 1);
  const verified = { ...staging, bookwormZlibVerified: true };
  assert.ok(evaluate(input, verified).vulnerabilities[0].applicability);
  assert.equal(evaluate(input, verified).blockers.length, 0);
  assert.equal(evaluate(input, { ...verified, kev: { ...kev, vulnerabilities: [{ cveID: finding.VulnerabilityID }] } }).blockers.length, 1);
  finding.InstalledVersion = 'other';
  assert.equal(evaluate(input, verified).blockers.length, 1);
});
test('secret matches survive evaluation and invalid evidence fails closed', () => {
  const input = structuredClone(scan);
  input.Results[0].Secrets = [{}];
  assert.equal(evaluate(input,context).secretCount,1);
  assert.throws(() => evaluate({},context));
  assert.throws(() => evaluate(scan,{...context,kev:{}}));
});
import { containsConfig } from '../scripts/security/image-runtime.mjs';
import { createHash } from 'node:crypto';
test('manifest identities bind the runtime probe to the scanned configuration', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const bytes = Buffer.from(JSON.stringify({config:{digest}}));
  const id = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  assert.ok(containsConfig(id,digest,()=>bytes));
  assert.equal(containsConfig(id,digest,()=>Buffer.from('{}')),false);
});
