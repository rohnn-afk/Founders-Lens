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
import { containsConfig, reviewedRuntime } from '../scripts/security/image-runtime.mjs';
import { createHash } from 'node:crypto';
test('manifest identities bind the runtime probe to the scanned configuration', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const bytes = Buffer.from(JSON.stringify({config:{digest}}));
  const id = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  assert.ok(containsConfig(id,digest,()=>bytes));
  assert.equal(containsConfig(id,digest,()=>Buffer.from('{}')),false);
});
test('runtime changes invalidate QUIC review for either image', () => {
  for (const [name,entry] of [['api','apps/api/dist/main.js'],['web','apps/web/server.js']]) {
    const config = {Entrypoint:['/nodejs/bin/node'],Cmd:[entry],Env:[]};
    const runtime = {node:'24.22.3',quic:false};
    assert.ok(reviewedRuntime(name,config,runtime));
    for (const change of [{quic:true},{quic:undefined},{node:'24.22.4'}])
      assert.equal(reviewedRuntime(name,config,{...runtime,...change}),false);
    for (const change of [{Entrypoint:['custom']},{Cmd:['--experimental-quic',entry]},{Env:['NODE_OPTIONS=--require=file']}])
      assert.equal(reviewedRuntime(name,{...config,...change},runtime),false);
  }
});
test('each advisory closes at its own disclosure deadline even after a rebuild', () => {
  for (const [cve, end] of [[id,'2026-12-08'],['CVE-2026-107494','2026-12-15']]) {
    const input = structuredClone(scan);
    input.Results[0].Vulnerabilities[0].VulnerabilityID = cve;
    const cutoff = Date.parse(end);
    for (const [now, accepted] of [[cutoff - 1,true],[cutoff,false]]) {
      const r = evaluate(input,{...context,now,kev:{...kev,dateReleased:new Date(now - 1000).toISOString()}});
      assert.equal(r.vulnerabilities[0].accepted,accepted);
    }
  }
});
