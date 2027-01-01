import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { ownerOnlyAcl, privateState, withLock } from '../../lib/factory/scheduler-state.mjs';
import { runFixtureChild } from './fixtures/child-process.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const nonce = '00000000-0000-4000-8000-000000000001';
const owner = (value = nonce) => ({ schema_version: 'dotagents.factory-scheduler-lock.v1', nonce: value, pid: process.pid, acquired_at: new Date().toISOString() });
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'scheduler-state-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const major of ['v2', 'v4', 'v5', 'v9']) {
  test(`${major} runner delegates private state and lock while preserving OFF and live owner`, async (t) => {
    const root = await sandbox(t);
    const config = join(root, 'config.json');
    const credential = join(root, 'credential');
    const profile = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows-native' : 'linux';
    const state = join(root, process.platform === 'win32' ? 'local-app-data' : 'state-home', 'dotagents', `factory-reporter-${major}`);
    const runner = join(ROOT, 'bin', `factory-reporter-${major}-schedule-runner.mjs`);
    const settings = { schema_version: '1.0', host: { id: 'test-host', profile }, collection: { enabled: false }, reporting: { enabled: false } };
    await writeFile(config, JSON.stringify(settings));
    const off = await runFixtureChild(runner, ['--config', config], { root });
    assert.equal(off.code, 0, off.stderr);
    assert.equal(off.json.skipped, 'collection-and-reporting-disabled');
    await assert.rejects(readdir(state), { code: 'ENOENT' });
    await writeFile(credential, 'fixture-token\n', { mode: 0o600 });
    settings.reporting = { enabled: true, endpoint: `http://127.0.0.1:1/api/factory/${major}/reports`, credential_file: credential };
    await writeFile(config, JSON.stringify(settings));
    await privateState(state);
    const path = join(state, `schedule.lock.${nonce}.owner`);
    const bytes = `${JSON.stringify(owner())}\n`;
    await writeFile(path, bytes, { mode: 0o600 });
    const blocked = await runFixtureChild(runner, ['--config', config], { root });
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /すでに実行中/);
    assert.equal(await readFile(path, 'utf8'), bytes);
    // Windowsでは拒否の理由がscheduler.logに残る。
    assert.deepEqual((await readdir(state)).filter((name) => name !== 'scheduler.log'), [`schedule.lock.${nonce}.owner`]);
    if (process.platform === 'win32' && (major === 'v5' || major === 'v9')) assert.match(await readFile(join(state, 'scheduler.log'), 'utf8'), /すでに実行中/u);
    await rm(path);
    const empty = await runFixtureChild(runner, ['--config', config], { root });
    assert.equal(empty.code, 0, empty.stderr);
    assert.equal(empty.json.post_gate_status, 'success');
    assert.deepEqual((await readdir(state)).filter((name) => name.includes('schedule.lock')), []);
    const source = await readFile(join(ROOT, 'bin', `factory-reporter-${major === 'v9' ? 'v5' : major}-schedule-runner.mjs`), 'utf8');
    assert.match(source, /import \{ [^}]*privateState, withLock \} from '\.\.\/lib\/factory\/scheduler-state\.mjs'/u);
    assert.match(source, /await (?:retrying\(attempts, \(\) => )?privateState\(state\)\)?;\s+await withLock\(state,/u);
    if (major === 'v5') assert.match(source, /else ownerOnlyAcl\(temporary\); await rename\(temporary, target\);.*else ownerOnlyAcl\(target\)/u);
  });
}

test('lock returns task value and releases owner after task rejection without replacing its error', async (t) => {
  const root = await sandbox(t);
  await privateState(root);
  const value = {};
  assert.equal(await withLock(root, async () => value), value);
  assert.deepEqual(await readdir(root), []);
  const failure = new Error('task failed');
  await assert.rejects(withLock(root, async () => { throw failure; }), (error) => error === failure);
  assert.deepEqual(await readdir(root), []);
});

test('invalid peer original survives rejection and own contender is removed', async (t) => {
  const root = await sandbox(t);
  await privateState(root);
  const path = join(root, `schedule.lock.${nonce}.owner`);
  await writeFile(path, 'invalid original\n', { mode: 0o600 });
  await assert.rejects(withLock(root, () => assert.fail('must not run')), /contenderが不正/);
  assert.equal(await readFile(path, 'utf8'), 'invalid original\n');
  assert.deepEqual(await readdir(root), [`schedule.lock.${nonce}.owner`]);
});

test('release preserves owner whose nonce changed during task', async (t) => {
  const root = await sandbox(t);
  await privateState(root);
  let path;
  const bytes = `${JSON.stringify(owner())}\n`;
  await withLock(root, async () => {
    const names = await readdir(root);
    assert.equal(names.length, 1);
    path = join(root, names[0]);
    await writeFile(path, bytes);
  });
  assert.equal(await readFile(path, 'utf8'), bytes);
});

test('Windows ACL uses only System32 native tools and leaves the current user alone', () => {
  const calls = [];
  const spawn = (file, args) => { calls.push([file, args]); return { status: 0, stdout: '"host\\\\user","S-1-5-21-1-2-3-1001"\r\n' }; };
  ownerOnlyAcl('C:\\state', { spawn, os: 'win32', isDirectory: () => true });
  ownerOnlyAcl('C:\\state\\a.json', { spawn, os: 'win32', isDirectory: () => false });
  assert.deepEqual(calls.map(([file]) => file.split('\\').slice(-2).join('/')), ['System32/whoami.exe', 'System32/icacls.exe', 'System32/icacls.exe', 'System32/whoami.exe', 'System32/icacls.exe', 'System32/icacls.exe']);
  assert.deepEqual(calls[1][1], ['C:\\state', '/reset']);
  assert.deepEqual(calls[2][1], ['C:\\state', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(OI)(CI)(F)']);
  assert.deepEqual(calls[5][1], ['C:\\state\\a.json', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(F)']);
  assert.throws(() => ownerOnlyAcl('C:\\state', { spawn: () => ({ status: 5 }), os: 'win32', isDirectory: () => true }), /acl_apply_failed/);
});

test('Windows ACL on a real file grants only the current user', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await sandbox(t);
  const path = join(root, 'a.json');
  await writeFile(path, '{}');
  execFileSync('icacls.exe', [path, '/grant', '*S-1-1-0:(R)']);
  ownerOnlyAcl(path);
  const aces = execFileSync('icacls.exe', [path], { encoding: 'utf8' }).split(/\r?\n/u).filter((line) => /:\([A-Z()]+\)\s*$/u.test(line));
  assert.equal(aces.length, 1, aces.join('\n'));
  assert.match(aces[0], /\(F\)/u);
  assert.equal(await readFile(path, 'utf8'), '{}');
});

async function failingRunner(t, collect, arrange) {
  const root = await sandbox(t);
  const config = join(root, 'config.json');
  const credential = join(root, 'credential');
  const profile = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows-native' : 'linux';
  const state = join(root, process.platform === 'win32' ? 'local-app-data' : 'state-home', 'dotagents', 'factory-reporter-v9');
  await writeFile(credential, 'fixture-token\n', { mode: 0o600 });
  await writeFile(config, JSON.stringify({ schema_version: '1.0', host: { id: 'test-host', profile }, collection: { enabled: collect }, reporting: { enabled: true, endpoint: 'http://127.0.0.1:1/api/factory/v9/reports', credential_file: credential } }));
  await arrange(state);
  const result = await runFixtureChild(join(ROOT, 'bin', 'factory-reporter-v9-schedule-runner.mjs'), ['--config', config], { root }, { DOTAGENTS_FACTORY_RESEND_WAIT_MS: '1' });
  return { result, state };
}

test('a failed step before sending is tried three times', async (t) => {
  const { result } = await failingRunner(t, true, async (state) => { await mkdir(dirname(state), { recursive: true }); await writeFile(state, 'not a directory'); });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /1回目が失敗。再試行します/u);
  assert.match(result.stderr, /2回目が失敗。再試行します/u);
  assert.doesNotMatch(result.stderr, /3回目/u);
});

test('a forced failure leaves the child reason, in scheduler.log on Windows', async (t) => {
  const { result, state } = await failingRunner(t, false, async (path) => { await mkdir(path, { recursive: true }); await writeFile(join(path, 'outbox'), 'not a directory'); });
  assert.equal(result.code, 1);
  const reason = /factory-reporter-v9-schedule-runner\] factory-reporter-v9\.mjs がexit 1で失敗: .*\[factory-reporter-v9\]/u;
  assert.match(result.stderr, reason);
  if (process.platform === 'win32') assert.match(await readFile(join(state, 'scheduler.log'), 'utf8'), reason);
});
