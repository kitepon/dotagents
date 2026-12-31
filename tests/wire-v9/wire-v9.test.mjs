import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import test from 'node:test';

import { validateReportV8, validateReportV9 } from '../../lib/factory/contract.mjs';
import { V8_PRODUCT_IDS } from '../../lib/factory/v8.mjs';
import { V9_PRODUCT_IDS } from '../../lib/factory/v9.mjs';

const EXPECTED = [...V8_PRODUCT_IDS, 'jev-ultrafast', 'agent-desktop'];
const NOW = '2026-08-29T00:00:00.000Z';

const product = (contractVersion = '9.0') => ({
  presence_status: 'installed', installed_version: '0.2.0', contract_version: contractVersion,
  checks: [], runtime_errors: [], resolutions: [],
});

function reportV9() {
  return {
    schema_version: '9.0', report_id: '019f57f0-6bb7-7bc1-b94a-18f648f2d904',
    host_id: 'mac-kite', host_profile: 'mac', platform: { os: 'darwin', arch: 'arm64' },
    report_mode: 'full', observed_at: NOW, created_at: NOW,
    reporter: { version: '9.0.0', dotagents_revision: 'abc1234' },
    products: Object.fromEntries(EXPECTED.map((id) => [id, product()])),
  };
}

function run(script, args, env = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stdout, stderr, json: stdout ? JSON.parse(stdout) : null }));
  });
}

test('reporting OFFはenqueueのidentity/ACK読取を省き、previewはidentityを検査する', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-off-')); t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config.json'), file = join(root, 'report.json');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state') };
  await writeFile(config, JSON.stringify({ schema_version: '1.0', host: { id: 'different', profile: 'mac' }, collection: { enabled: false }, reporting: { enabled: false } }));
  await writeFile(file, JSON.stringify(reportV9()));
  const enqueue = await run(reporter, ['enqueue', '--report', file, '--ack-metadata', join(root, 'missing'), '--config', config], env);
  assert.equal(enqueue.code, 0, enqueue.stderr); assert.equal(enqueue.json.enqueued, false);
  const preview = await run(reporter, ['preview', '--report', file, '--config', config], env);
  assert.equal(preview.code, 1); assert.match(preview.stderr, /identity/u);
  const flush = await run(reporter, ['flush', '--config', config], env);
  assert.equal(flush.code, 0); assert.equal(flush.json.retained, 0);
  await writeFile(file, '{');
  assert.equal((await run(reporter, ['enqueue', '--report', file, '--config', config], env)).code, 1);
});

test('混在queueは受理/保留/不正/延期を個別集計し、lockと原本を保持する', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-mixed-')); t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config.json'), file = join(root, 'report.json'), token = join(root, 'token');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state') };
  const ids = [1, 2, 3].map(n => `018f0000-0000-8000-8000-00000000000${n}`); const received = [];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const report = JSON.parse(Buffer.concat(chunks)); received.push(report.report_id);
    res.writeHead(report.report_id === ids[0] ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ accepted: true, report_id: report.report_id }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  await writeFile(token, 'fixture-token');
  await writeFile(config, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true }, reporting: { enabled: true, endpoint: `http://127.0.0.1:${server.address().port}/api/factory/v9/reports`, credential_file: token } }));
  for (const id of ids) {
    await writeFile(file, JSON.stringify({ ...reportV9(), report_id: id }));
    assert.equal((await run(reporter, ['enqueue', '--report', file, '--config', config], env)).code, 0);
  }
  const state = join(root, 'state', 'dotagents', 'factory-reporter-v9');
  await writeFile(join(state, 'outbox', 'malformed.json'), '{');
  await writeFile(join(state, 'retry', `${ids[2]}.json`), JSON.stringify({ attempt: 1, next_retry_at: Date.now() + 60000 }));
  const result = await run(reporter, ['flush', '--config', config], env);
  assert.equal(result.code, 1, result.stderr);
  for (const key of ['sent', 'retained', 'dead_lettered', 'deferred']) assert.equal(result.json[key], 1, key);
  assert.equal(result.json.count, 2); assert.equal(result.json.unreachable, 0);
  assert.deepEqual(received, ids.slice(0, 2));
  assert.match(result.stderr, /永久拒否/u);
  assert.deepEqual((await readdir(join(state, 'outbox'))).sort(), ids.slice(1).map(id => `${id}.json`));
  await assert.rejects(readFile(join(state, 'flush.lock', 'pid')), { code: 'ENOENT' });
});


test('via_moduleは鍵を持たずmain-serverの中継へsshで本文を渡し、受理でoutboxを消す', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-module-')); t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config.json'), file = join(root, 'report.json'), bin = join(root, 'bin'), log = join(root, 'ssh.log'), input = join(root, 'ssh.stdin');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  await mkdir(bin);
  await writeFile(join(bin, 'ssh'), `#!/usr/bin/env node
const fs = require('fs'); fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
const body = fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(input)}, body);
process.stderr.write('HTTP 200\\n'); process.stdout.write(JSON.stringify({ accepted: true, report_id: JSON.parse(body).report_id }));
`, { mode: 0o755 });
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state'), HOME: root, PATH: `${bin}:${process.env.PATH}` };
  await writeFile(config, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true },
    reporting: { enabled: true, endpoint: 'http://192.168.1.2:39310/api/factory/v9/reports', via_module: true } }));
  await writeFile(file, JSON.stringify(reportV9()));
  assert.equal((await run(reporter, ['enqueue', '--report', file, '--config', config], env)).code, 0);
  const flushed = await run(reporter, ['flush', '--config', config], env);
  assert.equal(flushed.code, 0, flushed.stderr); assert.equal(flushed.json.sent, 1); assert.equal(flushed.json.count, 0);
  const argv = JSON.parse(await readFile(log, 'utf8'));
  assert.match(argv.at(-1), /^'sh' '.*factory-relay-http\.sh' 'bughub-reporter-mac-kite' 'POST' '\/api\/factory\/v9\/reports' '\d{4}-\d\d-\d\dT[\d:.]+Z'$/u);
  assert.equal(JSON.parse(await readFile(input, 'utf8')).report_id, reportV9().report_id);
  assert.equal(argv.join(' ').includes('Bearer'), false);
});

test('via_moduleは認証仲介が短く不在でも、同じflushで送り直して受理させる', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-resend-')); t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config.json'), file = join(root, 'report.json'), bin = join(root, 'bin'), count = join(root, 'count');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  await mkdir(bin);
  // 最初の2回は仲介が不在、3回目で受理する。
  await writeFile(join(bin, 'ssh'), `#!/usr/bin/env node
const fs = require('fs'); const body = fs.readFileSync(0); fs.appendFileSync(${JSON.stringify(count)}, 'x');
if (fs.statSync(${JSON.stringify(count)}).size < 3) { process.stderr.write('The authentication module is not running.\\n'); process.exit(1); }
process.stderr.write('HTTP 200\\n'); process.stdout.write(JSON.stringify({ accepted: true, report_id: JSON.parse(body).report_id }));
`, { mode: 0o755 });
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state'), HOME: root, PATH: `${bin}:${process.env.PATH}`, DOTAGENTS_FACTORY_RESEND_WAIT_MS: '50' };
  await writeFile(config, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true },
    reporting: { enabled: true, endpoint: 'http://192.168.1.2:39310/api/factory/v9/reports', via_module: true } }));
  await writeFile(file, JSON.stringify(reportV9()));
  assert.equal((await run(reporter, ['enqueue', '--report', file, '--config', config], env)).code, 0);
  const flushed = await run(reporter, ['flush', '--config', config], env);
  assert.equal(flushed.code, 0, flushed.stderr);
  assert.deepEqual([flushed.json.sent, flushed.json.retained, flushed.json.unreachable, flushed.json.count], [1, 0, 0, 0]);
  assert.equal(await readFile(count, 'utf8'), 'xxx');
});

test('v9は両第三者製品を必須にし、旧v8の集合を変更しない', () => {
  assert.deepEqual(V9_PRODUCT_IDS, EXPECTED);
  const report = reportV9();
  assert.doesNotThrow(() => validateReportV9(report));
  for (const id of ['jev-ultrafast', 'agent-desktop']) {
    const missing = structuredClone(report); delete missing.products[id];
    assert.throws(() => validateReportV9(missing));
  }
  const old = { ...report, schema_version: '8.0', products: Object.fromEntries(V8_PRODUCT_IDS.map(id => [id, product('8.0')])) };
  assert.doesNotThrow(() => validateReportV8(old));
  assert.throws(() => validateReportV8(report));
});
test('safe_contextの許可keyはlatticeの3つだけで、他製品と未定義keyは拒否する', () => {
  const runtimeError = (safeContext) => ({
    error_code: 'LATTICE.CLI_INTERNAL_FAILED', component: 'cli', status: 'open', severity: 'high',
    fingerprint: 'a'.repeat(64), message_template: 'Lattice CLI crashed outside the typed error contract',
    occurrence_count: 1, first_seen: NOW, last_seen: NOW, state_schema_version: '1.0',
    safe_context: safeContext,
  });
  const context = { command_kind: 'run.list', error_kind: 'TypeError', cause_code: 'ERR_MODULE_NOT_FOUND' };
  const withContext = (id, safeContext) => {
    const report = reportV9(); report.products[id].runtime_errors = [runtimeError(safeContext)]; return report;
  };
  assert.doesNotThrow(() => validateReportV9(withContext('lattice', context)));
  // 同じ許可keyはrollback先のv8でも通る（contractは全majorで共有）。
  const v8 = { ...reportV9(), schema_version: '8.0', products: Object.fromEntries(V8_PRODUCT_IDS.map((id) => [id, product('8.0')])) };
  v8.products.lattice.runtime_errors = [runtimeError(context)];
  assert.doesNotThrow(() => validateReportV8(v8));
  assert.throws(() => validateReportV9(withContext('lattice', { ...context, detail: 'x' })), /allowlist/u);
  assert.throws(() => validateReportV9(withContext('lattice', { ...context, cause_code: ['ENOENT'] })), /safe_context/u);
  for (const id of ['caveat', 'throughline', 'spotter', 'aiterm-mcp']) {
    assert.throws(() => validateReportV9(withContext(id, context)), /allowlist/u, id);
  }
});
test('v9 reporterはv9 reportだけを専用stateで受理する', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-reporter-')); t.after(() => rm(root, { recursive: true, force: true }));
  const reportPath = join(root, 'report.json'); const configPath = join(root, 'config.json');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  await writeFile(reportPath, JSON.stringify(reportV9()));
  await writeFile(configPath, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: false }, reporting: { enabled: false } }));
  const preview = await run(reporter, ['preview', '--report', reportPath, '--config', configPath], { XDG_STATE_HOME: join(root, 'state') });
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(preview.json.report.schema_version, '9.0');
  const v8 = reportV9(); v8.schema_version = '8.0'; v8.reporter.version = '8.0.0'; delete v8.products['jev-ultrafast']; delete v8.products['agent-desktop']; for (const value of Object.values(v8.products)) value.contract_version = '8.0';
  await writeFile(reportPath, JSON.stringify(v8));
  const rejected = await run(reporter, ['preview', '--report', reportPath, '--config', configPath], { XDG_STATE_HOME: join(root, 'state') });
  assert.equal(rejected.code, 1); assert.equal(rejected.json.code, 'FACTORY_REPORTER_V9_ERROR');
  assert.match(await readFile(reporter, 'utf8'), /factory-reporter-v5\.mjs/u);
});

test('flushは、BugHubへ届かなかった保留と、BugHubが応答した保留を分けて返す', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-flush-')); t.after(() => rm(root, { recursive: true, force: true }));
  const reportPath = join(root, 'report.json'); const configPath = join(root, 'config.json'); const credentialPath = join(root, 'credential');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state') };
  const config = (port) => writeFile(configPath, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true },
    reporting: { enabled: true, endpoint: `http://127.0.0.1:${port}/api/factory/v9/reports`, credential_file: credentialPath } }));
  const server = createServer((request, response) => { request.resume(); response.writeHead(503, { 'content-type': 'application/json' }); response.end('{}'); });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const { port } = server.address();
  await new Promise((done) => { server.close(done); });
  await writeFile(credentialPath, 'unit-test-token\n', { mode: 0o600 });
  await writeFile(reportPath, JSON.stringify(reportV9()));
  await config(port);
  const enqueued = await run(reporter, ['enqueue', '--report', reportPath, '--config', configPath], env);
  assert.equal(enqueued.code, 0, enqueued.stderr);
  // 宛先が閉じている: 送信待ちに残り、届かなかった件数として数える。
  const unreachable = await run(reporter, ['flush', '--config', configPath], env);
  assert.equal(unreachable.code, 1, unreachable.stderr);
  assert.equal(unreachable.json.retained, 1); assert.equal(unreachable.json.unreachable, 1); assert.equal(unreachable.json.count, 1);
  // BugHubが応答して断った保留は、届かなかった件数に数えない。
  const responding = createServer((request, response) => { request.resume(); response.writeHead(503, { 'content-type': 'application/json' }); response.end('{}'); });
  await new Promise((done) => { responding.listen(0, '127.0.0.1', done); });
  t.after(() => new Promise((done) => { responding.close(done); }));
  await config(responding.address().port);
  await new Promise((done) => { setTimeout(done, 300); });
  const refused = await run(reporter, ['flush', '--config', configPath], env);
  assert.equal(refused.code, 1, refused.stderr);
  assert.equal(refused.json.retained, 1); assert.equal(refused.json.unreachable, 0); assert.equal(refused.json.count, 1);
});

test('schedulerはv9 endpoint・runner・専用stateを同じmajorへ束縛する', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-scheduler-')); t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'config.json'); const credentialPath = join(root, 'credential');
  await writeFile(credentialPath, 'unit-test-token\n', { mode: 0o600 });
  await writeFile(configPath, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true }, reporting: { enabled: true, endpoint: 'http://128.0.0.1:1/api/factory/v9/reports', credential_file: credentialPath } }));
  const result = await run(resolve(import.meta.dirname, '../../bin/factory-reporter-scheduler.mjs'), ['install', '--dry-run', '--platform', 'darwin', '--config', configPath], { HOME: root, XDG_STATE_HOME: join(root, 'state') });
  assert.equal(result.code, 0, result.stderr); assert.equal(result.json.wire_major, 'v9');
  assert.match(result.json.artifact_content, /factory-reporter-v9-schedule-runner/u); assert.match(result.json.state, /factory-reporter-v9$/u);
});

test('413は期限を過ぎたv9原本もoutboxに保持し、全受理するまで同じbytesを再送する', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-oversized-')); t.after(() => rm(root, { recursive: true, force: true }));
  const reportPath = join(root, 'report.json'); const configPath = join(root, 'config.json'); const credentialPath = join(root, 'credential');
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  const env = { XDG_STATE_HOME: join(root, 'state'), LOCALAPPDATA: join(root, 'state') };
  const payload = JSON.stringify(reportV9()); const received = [];
  const server = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    received.push(Buffer.concat(chunks).toString());
    response.writeHead(received.length === 1 ? 413 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(received.length === 1 ? { error: 'report_too_large' } : { accepted: true, report_id: reportV9().report_id }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  await writeFile(credentialPath, 'unit-test-token\n', { mode: 0o600 });
  await writeFile(reportPath, payload);
  await writeFile(configPath, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: true },
    reporting: { enabled: true, endpoint: `http://127.0.0.1:${server.address().port}/api/factory/v9/reports`, credential_file: credentialPath } }));
  assert.equal((await run(reporter, ['enqueue', '--report', reportPath, '--config', configPath], env)).code, 0);
  const state = join(root, 'state', 'dotagents', 'factory-reporter-v9');
  const queued = join(state, 'outbox', `${reportV9().report_id}.json`);
  const old = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000); await utimes(queued, old, old);
  const refused = await run(reporter, ['flush', '--config', configPath], env);
  assert.equal(refused.code, 1, refused.stderr); assert.equal(refused.json.retained, 1); assert.equal(refused.json.dead_lettered, 0);
  assert.match(refused.stderr, /report_too_large/u); assert.equal(await readFile(queued, 'utf8'), payload);
  assert.deepEqual(await readdir(join(state, 'dead-letter')), []);
  await new Promise(done => setTimeout(done, 300));
  const accepted = await run(reporter, ['flush', '--config', configPath], env);
  assert.equal(accepted.code, 0, accepted.stderr); assert.equal(accepted.json.sent, 1); assert.equal(accepted.json.count, 0);
  assert.deepEqual(received, [payload, payload]);
});

test('op://の認証情報は毎時runごとに読まず、受け側が拒否した次のrunだけ読み直す', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wire-v9-op-once-')); t.after(() => rm(root, { recursive: true, force: true }));
  const reporter = resolve(import.meta.dirname, '../../bin/factory-reporter-v9.mjs');
  const bin = join(root, 'bin'); const count = join(root, 'op-reads');
  await mkdir(bin); await writeFile(count, '');
  await writeFile(join(bin, 'op'), `#!/bin/sh\necho x >> '${count}'\nprintf 'token-%s' "$(wc -l < '${count}' | tr -d ' ')"\n`, { mode: 0o755 });
  const reads = async () => (await readFile(count, 'utf8')).split('\n').filter(Boolean).length;
  let status = 200; const auth = [];
  const server = createServer((req, res) => {
    auth.push(req.headers.authorization); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ accepted: status === 200, report_id: JSON.parse(body).report_id })); });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done)); t.after(() => server.close());
  const credentialPath = join(root, 'credential'); const configPath = join(root, 'config.json');
  await writeFile(credentialPath, 'op://vault/item/token\n', { mode: 0o600 });
  await writeFile(configPath, JSON.stringify({ schema_version: '1.0', host: { id: 'mac-kite', profile: 'mac' }, collection: { enabled: false }, reporting: { enabled: true, endpoint: `http://127.0.0.1:${server.address().port}/api/factory/v9/reports`, credential_file: credentialPath } }));
  const env = { XDG_STATE_HOME: join(root, 'state'), PATH: `${bin}:${process.env.PATH}`, OP_SERVICE_ACCOUNT_TOKEN: 'service-account' };
  const send = async (n) => {
    await writeFile(join(root, 'report.json'), JSON.stringify({ ...reportV9(), report_id: `019f57f0-6bb7-7bc1-b94a-18f648f2d90${n}` }));
    assert.equal((await run(reporter, ['enqueue', '--report', join(root, 'report.json'), '--config', configPath], env)).code, 0);
    return run(reporter, ['flush', '--config', configPath], env);
  };
  assert.equal((await send(1)).json.sent, 1);
  assert.equal((await send(2)).json.sent, 1);
  assert.equal(await reads(), 1); // 2回目のrunは読まない
  status = 401;
  assert.equal((await send(3)).code, 1); // 拒否: 値を捨てる
  status = 200;
  await run(reporter, ['flush', '--config', configPath], env); // 3は再送待ちのこともあるため、送られたかは問わない
  assert.equal(await reads(), 2); // 捨てた後の次のrunで一度だけ読み直した
  assert.deepEqual(auth.slice(0, 3), ['Bearer token-1', 'Bearer token-1', 'Bearer token-1']); // 拒否までは最初に読んだ値
  assert.ok(auth.slice(3).every((value) => value === 'Bearer token-2')); // 読み直した後は新しい値
});
