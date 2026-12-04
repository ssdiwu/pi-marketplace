import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const buildDir = resolve('.tmp/test-build');
const fixtureDir = join(tmpdir(), `pi-marketplace-fixture-${process.pid}`);

let api;
let enrich;
let security;
let format;

before(async () => {
  rmSync(buildDir, { recursive: true, force: true });
  execFileSync('bash', ['-lc', 'npx tsc --outDir .tmp/test-build --module esnext --target es2022 --moduleResolution bundler --skipLibCheck src/*.ts src/tools/*.ts'], {
    stdio: 'inherit',
  });

  api = await import(pathToFileURL(join(buildDir, 'api.js')).href);
  enrich = await import(pathToFileURL(join(buildDir, 'enrich.js')).href);
  security = await import(pathToFileURL(join(buildDir, 'security.js')).href);
  format = await import(pathToFileURL(join(buildDir, 'format.js')).href);
});

after(() => {
  rmSync(buildDir, { recursive: true, force: true });
  rmSync(fixtureDir, { recursive: true, force: true });
});

test('searchPackages parses downloads from npm search results', async () => {
  const results = await api.searchPackages('pi-mcp-adapter', { limit: 5 });
  const target = results.find((pkg) => pkg.name === 'pi-mcp-adapter');

  assert.ok(target, 'expected pi-mcp-adapter in search results');
  assert.ok(target.downloads.monthly > 0, 'expected monthly downloads > 0');
  assert.ok(target.downloads.weekly > 0, 'expected weekly downloads > 0');
});

test('getPackageDetail follows dist-tags.latest metadata', async () => {
  const detail = await api.getPackageDetail('pi-mcp-adapter');
  const registry = await fetch('https://registry.npmjs.org/pi-mcp-adapter').then((res) => res.json());
  const latest = registry['dist-tags'].latest;

  assert.equal(detail.version, latest);
  assert.equal(detail.date, registry.time[latest]);
  assert.equal(detail.publisher.username, 'nicopreme');
  assert.match(detail.links.npm ?? '', /npmjs\.com\/package\/pi-mcp-adapter/);
  assert.match(detail.links.homepage ?? '', /github\.com/);
  assert.match(detail.links.repository ?? '', /github\.com/);
});

test('fetchPiDevPackages enriches search metadata from pi.dev', async () => {
  const results = await enrich.fetchPiDevPackages('mcp');
  const target = results.find((pkg) => pkg.name === 'pi-mcp-adapter');

  assert.ok(target, 'expected pi-mcp-adapter in pi.dev results');
  assert.equal(target.author, 'nicopreme');
  assert.ok(target.downloads.endsWith('/mo'), 'expected human-readable downloads');
  assert.match(target.timeAgo, /^(?:today|\d+[hdw] ago|\d+mo ago)$/);
  assert.ok(target.types.includes('extension'));
  assert.equal(target.installCmd, 'pi install npm:pi-mcp-adapter');
});

test('parsePiDevHtml parses rich metadata from pi.dev fixture HTML', () => {
  const html = readFileSync(resolve('tests/fixtures/pi-dev-packages.html'), 'utf8');
  const packages = enrich.parsePiDevHtml(html);
  const adapter = packages.find((pkg) => pkg.name === 'pi-mcp-adapter');
  const contextMode = packages.find((pkg) => pkg.name === 'context-mode');

  assert.equal(packages.length, 2);
  assert.ok(adapter, 'expected pi-mcp-adapter from fixture');
  assert.equal(adapter.author, 'nicopreme');
  assert.equal(adapter.downloads, '98.3K/mo');
  assert.equal(adapter.timeAgo, '6d ago');
  assert.deepEqual(adapter.types, ['extension']);
  assert.equal(adapter.installCmd, 'pi install npm:pi-mcp-adapter');
  assert.equal(adapter.piDevUrl, 'https://pi.dev/packages/pi-mcp-adapter');

  assert.ok(contextMode, 'expected context-mode from fixture');
  assert.deepEqual(contextMode.types, ['skill', 'extension']);
  assert.equal(contextMode.installCmd, 'pi install npm:context-mode');
});

test('formatPackageDetail projects a license object without JSON', () => {
  const output = format.formatPackageDetail({ name: 'p', version: '1', license: { type: 'MIT', url: 'https://spdx.dev/MIT' }, author: 'a', publisher: { username: 'u' }, date: '', description: '', piManifest: {}, dependencies: {}, peerDependencies: {}, dist: { fileCount: 0, unpackedSize: 0 }, links: {} });
  assert.match(output, /\*\*License\*\*: MIT · https:\/\/spdx.dev\/MIT/);
  assert.ok(!output.includes('{"type"'));
});

test('formatPackageDetail projects author object fields without object text', () => {
  const output = format.formatPackageDetail({ name: 'p', version: '1', license: 'MIT', author: { email: 'author@example.com', url: 'https://example.com/author' }, publisher: { username: 'u' }, date: '', description: '', piManifest: {}, dependencies: {}, peerDependencies: {}, dist: { fileCount: 0, unpackedSize: 0 }, links: {} });
  assert.match(output, /\*\*Author\*\*: author@example\.com · https:\/\/example\.com\/author/);
  assert.ok(!output.includes('[object Object]'));
});

test('sourceScan scans dist output files', async () => {
  mkdirSync(join(fixtureDir, 'dist'), { recursive: true });
  writeFileSync(join(fixtureDir, 'package.json'), '{"name":"pi-audit-fixture","version":"1.0.0"}\n');
  writeFileSync(
    join(fixtureDir, 'dist', 'index.js'),
    'export function run(input) {\n  return eval(input);\n}\n',
  );

  const findings = await security.sourceScan(fixtureDir);
  const evalFinding = findings.find((finding) => finding.file === 'dist/index.js');

  assert.ok(evalFinding, 'expected finding in dist/index.js');
  assert.equal(evalFinding.severity, 'high');
  assert.equal(evalFinding.line, 2);
});

// ---------------------------------------------------------------------------
// Scan coverage vs detection: a scan that never ran must not read as a pass.
// ---------------------------------------------------------------------------

const META = {
  types: ['extension'],
  dependencyCount: 1,
  peerDependencyCount: 0,
  fileCount: 3,
  unpackedSize: 1024,
  isInsecure: false,
  publishedAt: '2026-01-01T00:00:00.000Z',
};

const scanFailureFinding = [{
  severity: 'info',
  pattern: 'Source scan unavailable',
  file: '',
  context: 'Error: tarball download failed',
}];

test('failed source scan reports incomplete coverage, never a clean audit', async () => {
  const report = security.buildReport('demo-pkg', '1.0.0', META, scanFailureFinding, true, 'failed');

  assert.equal(report.scanStatus, 'failed');
  assert.equal(report.overallRisk, 'info', 'detection level stays info: no dangerous pattern was found');
  assert.match(report.summary, /Source scan failed/);
  assert.doesNotMatch(report.summary, /appears safe/);

  const formatted = format.formatAuditReport(report);
  assert.match(formatted, /FAILED/);
  assert.doesNotMatch(formatted, /No dangerous patterns found/);
});

test('install confirmation distinguishes incomplete audit from a pass', async () => {
  const install = await import(pathToFileURL(join(buildDir, 'tools', 'install.js')).href);

  const failed = security.buildReport('demo-pkg', '1.0.0', META, scanFailureFinding, true, 'failed');
  const failedGate = install.buildInstallConfirmation(failed);
  assert.doesNotMatch(failedGate.message, /Audit passed/);
  assert.match(failedGate.message, /Audit incomplete/);
  assert.match(failedGate.title, /Audit Incomplete/);

  const skipped = security.buildReport('demo-pkg', '1.0.0', META, [], false, 'skipped');
  const skippedGate = install.buildInstallConfirmation(skipped);
  assert.doesNotMatch(skippedGate.message, /Audit passed/, 'skipped scan is not a pass either');
  assert.match(skippedGate.title, /Audit Incomplete/);

  const clean = security.buildReport('demo-pkg', '1.0.0', META, [], true, 'complete');
  const cleanGate = install.buildInstallConfirmation(clean);
  assert.match(cleanGate.message, /Audit passed/);
  assert.equal(cleanGate.title, 'Install demo-pkg?');
});

test('high risk outranks an incomplete scan in the install gate', async () => {
  const install = await import(pathToFileURL(join(buildDir, 'tools', 'install.js')).href);
  const findings = [{ severity: 'critical', pattern: 'eval(', file: 'dist/index.js', line: 3 }];
  const report = security.buildReport('demo-pkg', '1.0.0', META, findings, true, 'failed');
  const gate = install.buildInstallConfirmation(report);
  assert.match(gate.title, /High Risk/);
  assert.match(gate.message, /CRITICAL RISK/);
});

test('a failed scan keeps the coverage caveat even when it already reported a finding', async () => {
  const failed = security.buildReport('demo-pkg', '1.0.0', META, scanFailureFinding, true, 'failed');
  const formatted = format.formatAuditReport(failed);

  // The failure itself arrives as an info finding, so the findings branch runs.
  // The caveat must not be limited to the empty-findings branch.
  assert.match(formatted, /Coverage gap/);
  assert.match(formatted, /Only package metadata was checked/);
  assert.doesNotMatch(formatted, /No dangerous patterns found/);

  const clean = security.buildReport('demo-pkg', '1.0.0', META, [], true, 'complete');
  assert.doesNotMatch(format.formatAuditReport(clean), /Coverage gap/, 'a complete scan carries no caveat');
});
