import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FACTORY_RUNNERS } from '../../lib/factory/deployment-contract.mjs';
import { MIN_JOB_MS, RECONNECT_MS, REFRESH_MS, createSleeper, decide, idleFraction, listenerCommand, listenerEnd, memorystatusBytes, rootProcesses, gameState, signalFresh } from '../../lib/factory/runner-scaler.mjs';

// docs/feature-map/runner-capacity.md: state diagram and decide() rules.
const NOW = 10 * REFRESH_MS;
const root = (name, extra = {}) => ({ name, registered: true, running: false, busy: false, failed: false, lastRun: NOW - 3_600_000, ...extra });
const idle = (name) => root(name, { running: true });
const busy = (name) => root(name, { running: true, busy: true });
const free = { cpuIdle: 0.8, availGiB: 20, jobGiB: 4, reserveGiB: 4, now: NOW };
const tight = { ...free, cpuIdle: 0.1 };

test('all running listeners busy with headroom: start the least recently run stopped root', () => {
  const result = decide({ ...free, roots: [busy('a'), root('b', { lastRun: NOW - 200_000 }), root('c', { lastRun: NOW - 500_000 })] });
  assert.deepEqual([result.action, result.name, result.desired], ['start', 'c', 2]);
});

test('no CPU or memory headroom, or an incomplete CPU window: no scale-up', () => {
  for (const load of [tight, { ...free, availGiB: 7.9 }, { ...free, cpuIdle: null }]) {
    assert.equal(decide({ ...load, roots: [busy('a'), root('b')] }).action, null);
  }
});

test('load gate: a seat limit blocks scale-up above the 1-minute load per CPU and names the failed gate', () => {
  const roots = [busy('a'), root('b')];
  const mac = { ...free, maxLoadPerCpu: 1 };
  assert.deepEqual((({ action, gate }) => [action, gate])(decide({ ...mac, loadPerCpu: 1, roots })), ['start', null]);
  assert.deepEqual((({ action, gate, desired }) => [action, gate, desired])(decide({ ...mac, loadPerCpu: 5.2, roots })), [null, 'load', 1]);
  assert.equal(decide({ ...mac, loadPerCpu: null, roots }).gate, 'load');
  assert.equal(decide({ ...free, loadPerCpu: 52, roots }).action, 'start'); // no seat limit: load ignored (Linux/Windows)
  assert.deepEqual([tight, { ...free, availGiB: 7.9 }, { ...free, cpuIdle: null }].map((load) => decide({ ...load, roots }).gate), ['cpu-idle', 'memory', 'cpu-window']);
});

test('minimum one listener even without headroom; never above the registered pool', () => {
  assert.deepEqual(Object.values((({ action, name }) => ({ action, name }))(decide({ ...tight, roots: [root('a'), root('b')] }))), ['start', 'a']);
  const full = decide({ ...free, roots: [busy('a'), busy('b'), root('c', { registered: false })] });
  assert.equal(full.desired, 2);
  assert.equal(full.action, null);
});

test('never a stop: an idle-looking listener may just have accepted a job (run 52690997709: accepted 06:03:34Z, signalled 06:03:37Z, no Worker yet)', () => {
  // The incident's look: u3 has finished, u2 holds an accepted job without a Runner.Worker.
  const incident = decide({ ...free, maxRunning: 2, roots: [root('u'), idle('u2'), idle('u3'), root('u4')] });
  assert.deepEqual([incident.desired, incident.running, incident.action], [1, 2, null]);
  for (const load of [free, tight]) for (const maxRunning of [1, 2, undefined]) {
    for (const roots of [[busy('a'), idle('b')], [idle('a'), idle('b')], [idle('a'), idle('b'), root('c', { lastRun: 0 })]]) {
      assert.notEqual(decide({ ...load, maxRunning, roots }).action, 'stop');
    }
  }
});

test('stale stopped roots are refreshed only with headroom and never leave more than two idle listeners', () => {
  const roots = [idle('a'), root('b', { lastRun: 0 })];
  assert.deepEqual((({ action, name, reason }) => [action, name, reason])(decide({ ...free, roots })), ['start', 'b', 'refresh']);
  assert.equal(decide({ ...tight, roots }).action, null);
  const pool = ['a', 'b', 'c', 'd', 'e'].map((name) => root(name, { lastRun: 0 }));
  for (let look = 0; look < 10; look++) {
    const { name } = decide({ ...free, roots: pool });
    if (name) pool.find((item) => item.name === name).running = true;
  }
  assert.equal(pool.filter((item) => item.running).length, 2);
});

const pick = ({ action, name, reason }) => [action, name, reason];
const left = (name, ago = 1000) => root(name, { lastRun: NOW - ago });

test('a root that just left is put back, also next to an idle listener and before stale roots; not without headroom, at the cap or after its window', () => {
  const roots = [idle('a'), left('b'), root('c'), root('d', { lastRun: 0 })];
  assert.deepEqual(pick(decide({ ...free, roots })), ['start', 'b', 'reconnect']);
  assert.deepEqual(pick(decide({ ...free, roots: [idle('a'), left('b', 5000), left('c', 1000)] })), ['start', 'c', 'reconnect']);
  assert.equal(decide({ ...tight, roots }).action, null);
  assert.equal(decide({ ...tight, roots }).left, 'b');
  assert.equal(decide({ ...free, maxRunning: 1, roots }).action, null);
  assert.equal(decide({ ...free, roots: [idle('a'), left('b', RECONNECT_MS)] }).action, null);
  assert.equal(decide({ ...free, roots: [idle('a'), root('b', { lastRun: NOW - 1000, failed: true })] }).action, null);
});

test('memory for a reconnect counts the idle listeners; maxIdle keeps the seat at that many', () => {
  const roots = [idle('a'), left('b')];
  assert.deepEqual([11.9, 12].map((availGiB) => decide({ ...free, availGiB, roots }).gate), ['memory', null]);
  assert.equal(decide({ ...free, maxIdle: 1, roots }).action, null);
  assert.deepEqual(pick(decide({ ...free, maxIdle: 1, roots: [busy('a'), left('b'), root('c')] })), ['start', 'b', 'scale-up']);
});

test('scale-up order: older than 7 days, just left, least recent, failed', () => {
  const pool = [root('failed', { lastRun: 0, failed: true }), root('old'), root('older', { lastRun: NOW - 7_200_000 }), left('left'), root('stale', { lastRun: 0 })];
  const order = [];
  while (pool.length) {
    const { name } = decide({ ...tight, roots: pool });
    order.push(name);
    pool.splice(pool.findIndex((item) => item.name === name), 1);
  }
  assert.deepEqual(order, ['stale', 'left', 'older', 'old', 'failed']);
});

test('a root whose last listener failed is tried after the others, but still when it is the only one', () => {
  const failed = root('a', { failed: true, lastRun: 0 });
  assert.equal(decide({ ...free, roots: [failed, root('b')] }).name, 'b');
  assert.equal(decide({ ...free, roots: [failed] }).name, 'a');
});

test('maxRunning caps concurrent listeners: hold at the cap; a stale root starts when the slot is free', () => {
  const capped = { ...free, maxRunning: 1 };
  const atCap = decide({ ...capped, roots: [busy('a'), root('b'), root('c')] });
  assert.deepEqual([atCap.action, atCap.gate, atCap.desired, atCap.headroom], [null, 'max', 1, false]);
  assert.equal(decide({ ...capped, roots: [idle('a'), root('b', { lastRun: 0 })] }).action, null);
  assert.deepEqual((({ action, name }) => [action, name])(decide({ ...capped, roots: [root('a'), root('b', { lastRun: 0 })] })), ['start', 'b']);
  assert.equal(decide({ ...free, maxRunning: 2, roots: [busy('a'), root('b'), root('c')] }).action, 'start');
});

test('listener end: a job wakes the loop; a short life, an error code or a failed spawn does not; a self-update holds the root', () => {
  assert.equal(listenerEnd(0, MIN_JOB_MS), 'done');
  assert.equal(listenerEnd(1, 3_600_000), 'failed');
  assert.equal(listenerEnd(0, MIN_JOB_MS - 1), 'failed');
  assert.equal(listenerEnd(null, 0), 'failed');
  for (const code of [3, 4]) assert.equal(listenerEnd(code, MIN_JOB_MS), 'updating');
});

test('an exit during a look causes exactly one more look; an exit during the sleep ends it', async () => {
  const sleeper = createSleeper();
  const waits = async (ms) => { const from = Date.now(); await sleeper.sleep(ms); return Date.now() - from; };
  sleeper.wake(); sleeper.wake(); // two exits while a look runs
  assert.ok(await waits(5000) < 1000);
  assert.ok(await waits(200) >= 150);
  setTimeout(() => sleeper.wake(), 20);
  assert.ok(await waits(5000) < 1000);
  assert.ok(await waits(200) >= 150);
});

test('process table maps listeners and workers to roots by path prefix', () => {
  const unix = [{ name: 'u', root: '/home/r/actions-runner' }, { name: 'u2', root: '/home/r/actions-runner-2' }];
  const ps = ' 10 /home/r/actions-runner/bin/Runner.Listener run\n 11 /home/r/actions-runner-2/bin/Runner.Listener run\n 12 /home/r/actions-runner-2/bin/Runner.Worker spawnclient 1 2\n 13 /usr/bin/node x\n';
  assert.deepEqual(rootProcesses(ps, unix, false), { u: { listener: 10, busy: false }, u2: { listener: 11, busy: true } });
  const win = [{ name: 'u', root: 'C:\\actions-runner-dotagents-u' }, { name: 'u2', root: 'C:\\actions-runner-dotagents-u2' }];
  const cim = '20 C:\\actions-runner-dotagents-u\\bin.2.329.0\\Runner.Listener.exe\r\n21 c:\\actions-runner-dotagents-u2\\bin\\Runner.Worker.exe\r\n22 \r\n';
  assert.deepEqual(rootProcesses(cim, win, true), { u: { listener: 20, busy: false }, u2: { listener: null, busy: true } });
});

test('macOS available memory and CPU idle window', () => {
  assert.equal(memorystatusBytes('42\n', 100), 42);
  for (const bad of ['', 'x', '101', '-1']) assert.throws(() => memorystatusBytes(bad, 100));
  assert.equal(idleFraction([{ at: 0, idle: 0, total: 0 }, { at: 30_000, idle: 5, total: 10 }], 30_000), null);
  assert.equal(idleFraction([{ at: 0, idle: 0, total: 0 }, { at: 30_000, idle: 5, total: 10 }, { at: 60_000, idle: 30, total: 100 }], 60_000), 0.3);
});

test('config generator emits each seat pool from the contract', () => {
  for (const seat of FACTORY_RUNNERS) {
    const result = spawnSync(process.execPath, ['bin/factory-runner-scaler-config.mjs', seat.label, '/tmp/x.log'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const expected = { label: seat.label, jobGiB: seat.jobGiB, reserveGiB: seat.reserveGiB, maxLoadPerCpu: seat.maxLoadPerCpu, maxRunning: seat.maxRunning, maxIdle: seat.maxIdle, cpusPerJob: seat.cpusPerJob, gameSignal: seat.gameSignal, yieldFile: seat.yieldFile, log: '/tmp/x.log', instances: seat.instances.map((item) => ({ ...item })) };
    assert.deepEqual(JSON.parse(result.stdout), JSON.parse(JSON.stringify(expected)));
  }
  assert.notEqual(spawnSync(process.execPath, ['bin/factory-runner-scaler-config.mjs', 'nope', '/tmp/x.log']).status, 0);
});

test('cpusPerJob gives each pool root its own CPU block; seats without it and Windows are not pinned', () => {
  const seat = FACTORY_RUNNERS.find((runner) => runner.label === 'fox-linux');
  const blocks = seat.instances.map((item) => listenerCommand(seat.instances, item, seat.cpusPerJob, false));
  assert.deepEqual(blocks.map(([file, args]) => [file, args[1]]), ['0-4', '5-9', '10-14', '15-19', '20-24', '25-29'].map((cpus) => ['/usr/bin/taskset', cpus]));
  assert.deepEqual(blocks[0][1].slice(2), [path.join(seat.instances[0].root, 'bin', 'Runner.Listener'), 'run', '--once']);
  assert.ok(seat.maxRunning * seat.cpusPerJob <= seat.wslconfig.processors, 'blocks must fit the VM');
  const [item] = seat.instances;
  assert.deepEqual(listenerCommand(seat.instances, item, undefined, false), [path.join(item.root, 'bin', 'Runner.Listener'), ['run', '--once']]);
  assert.deepEqual(listenerCommand(seat.instances, item, 8, true)[1], ['run', '--once']);
});

test('game: set after a steady GPU minute or low memory, cleared after five quiet minutes', () => {
  const step = (state, now, gpu, freeGiB = 20) => gameState(state, { now, gpu, freeGiB });
  let state = step({ on: false, busySince: null, lastBusy: 0 }, 0, 80);
  state = step(state, 30_000, 80);
  assert.equal(state.on, false);
  assert.equal(step(step(state, 45_000, 5), 60_000, 80).on, false, 'a dip restarts the minute');
  state = step(state, 60_000, 80);
  assert.equal(state.on, true);
  assert.equal(step(state, 359_999, null).on, true);
  assert.equal(step(state, 360_000, 5).on, false);
  assert.equal(step({ on: false, busySince: null, lastBusy: 0 }, 0, null, 3.9).on, true);
});

test('yield: a fresh signal keeps one job, a stale or missing one does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-game-'));
  try {
    const file = path.join(dir, 'signal');
    assert.equal(signalFresh(file), false);
    fs.writeFileSync(file, '');
    assert.equal(signalFresh(file), true);
    assert.equal(signalFresh(file, Date.now() + 121_000), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const roots = [1, 2, 3].map((n) => ({ name: `u${n}`, registered: true, running: n === 1, busy: n === 1, failed: false, lastRun: Date.now() }));
  const look = (yielding) => decide({ roots, cpuIdle: 0.9, availGiB: 20, jobGiB: 3, reserveGiB: 2, maxRunning: 6, yielding, now: Date.now() });
  assert.equal(look(false).action, 'start');
  assert.deepEqual([look(true).action, look(true).gate], [null, 'game']);
});

test('a pinned listener and its children run on the block', { skip: process.platform !== 'linux' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-cpus-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'Runner.Listener'), '#!/bin/sh\ngrep Cpus_allowed_list /proc/self/status\n', { mode: 0o755 });
    const item = { name: 't1', root: dir };
    const [file, args] = listenerCommand([item], item, 1, false);
    assert.match(spawnSync(file, args, { encoding: 'utf8' }).stdout, /^Cpus_allowed_list:\s+0$/mu);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scaler starts one registered listener and logs it (fake runner root)', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-scaler-'));
  try {
    const rootDir = path.join(dir, 'actions-runner');
    fs.mkdirSync(path.join(rootDir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, '.runner'), '{}');
    fs.writeFileSync(path.join(rootDir, 'bin', 'Runner.Listener'), `#!/bin/sh\necho "$PATH $*" > "${dir}/started"\ntrap 'exit 0' INT\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(rootDir, '.path'), '/usr/bin:/bin\n');
    const config = path.join(dir, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ label: 't', jobGiB: 1, reserveGiB: 0, log: path.join(dir, 'log'), instances: [{ name: 't1', root: rootDir }, { name: 't2', root: path.join(dir, 'unregistered') }] }));
    const scaler = spawn(process.execPath, ['lib/factory/runner-scaler.mjs', config], { stdio: 'ignore' });
    try {
      for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, 'started')); i++) await new Promise((resolve) => setTimeout(resolve, 100));
      // The scaler's log tells a slow start from a failed look when this fails on a runner.
      const scalerLog = fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8') : '(no log)';
      assert.ok(fs.existsSync(path.join(dir, 'started')), `no listener after 5 s at ${new Date().toISOString()}; scaler log: ${scalerLog}`);
      assert.equal(fs.readFileSync(path.join(dir, 'started'), 'utf8').trim(), '/usr/bin:/bin run --once');
      const lines = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      assert.deepEqual(lines.map(({ action, name, reason }) => [action, name, reason]), [['scaler-start', undefined, undefined], ['start', 't1', 'scale-up']]);
    } finally {
      scaler.kill();
      spawnSync('pkill', ['-INT', '-f', path.join(rootDir, 'bin', 'Runner.Listener')]);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
