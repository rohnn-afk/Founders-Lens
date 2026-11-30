import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate } from '../scripts/security/check-image-scan.mjs';

const id = 'CVE-2026-124709';
const kev = { dateReleased: '2026-11-27', count: 1, vulnerabilities: [{ cveID: 'CVE-2020-1234' }] };
const context = { kev, openssl: '3.5.9', now: Date.parse('2026-11-30'), staging: true, approved: true, embeddedFixAvailable: false };
const finding = { VulnerabilityID: id, Severity: 'HIGH', PkgName: 'libssl3t64', InstalledVersion: '3.5.9-1~deb13u1' };
const scan = { SchemaVersion: 2, Results: [{Class:'os-pkgs',Type:'debian',Vulnerabilities:[finding]}, {Class:'lang-pkgs',Type:'node-pkg'}] };
test('limited staging policy retains system and embedded findings with fixed expiry', () => {
  const report = evaluate(scan,context);
  assert.equal(report.blockers.length,0);
  assert.equal(report.vulnerabilities.length,3);
  assert.equal(report.exceptionExpiresAt,'2026-12-08T00:00:00.000Z');
});
test('approval, deployment scope, expiry and patch availability fail closed', () => {
  for (const change of [{approved:false},{staging:false},{now:Date.parse('2026-12-08')},{embeddedFixAvailable:true}])
    assert.ok(evaluate(scan,{...context,...change}).blockers.length);
});
test('critical, fixed, unreviewed and exploited findings block', () => {
  for (const change of [{Severity:'CRITICAL'},{FixedVersion:'patched'},{PkgName:'other'},{Severity:'LOW',VulnerabilityID:'CVE-2020-1234'}]) {
    const input = structuredClone(scan);
    Object.assign(input.Results[0].Vulnerabilities[0],change);
    assert.equal(evaluate(input,context).blockers.length,1);
  }
});
test('secret matches survive evaluation and invalid evidence fails closed', () => {
  const input = structuredClone(scan);
  input.Results[0].Secrets = [{}];
  assert.equal(evaluate(input,context).secretCount,1);
  assert.throws(() => evaluate({},context));
  assert.throws(() => evaluate(scan,{...context,kev:{}}));
});
