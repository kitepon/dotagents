// Host runner scaler: starts the listeners of one seat's runner pool, decided from measured load. Each listener takes one
// job (`run --once`) and leaves by itself; its root is then started again at once. The scaler never signals one, because an accepted job is invisible for 2-3 s.
// Contract and state diagram: docs/feature-map/runner-capacity.md. Runs as the factory runner principal with
// node builtins only (installed as one admin-owned file); it holds no admin rights and no tokens.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const TICK_MS = 30_000;
export const CPU_WINDOW_MS = 60_000;
// GitHub deletes self-hosted runners offline for 14 days; a stopped root older than this is started once.
export const REFRESH_MS = 7 * 86_400_000;
export const MIN_CPU_IDLE = 0.3;
export const UPDATE_HOLD_MS = 60_000; // the runner's update script swaps bin/ after the listener has exited
export const FAILED_LAST_MS = 3_600_000;
export const RECONNECT_MS = 90_000; // GitHub gives new jobs to a runner for up to about 75 s after its session ended
export const MIN_JOB_MS = 10_000; // a listener that ends sooner has not run a job
// Fox yields to the Owner's game: GPU steadily busy, or Windows short of memory. The per-process GPU counters are closed
// to the runner principal, so this is the whole GPU (other heavy GPU work of the Owner counts too).
export const GAME_GPU_PERCENT = 30;
export const GAME_START_MS = 60_000;
export const GAME_END_MS = 300_000;
export const GAME_FREE_GIB = 4;
export const SIGNAL_FRESH_MS = 120_000;
const NVIDIA_SMI = 'C:\\Windows\\System32\\nvidia-smi.exe';
const WSL = 'C:\\Windows\\System32\\wsl.exe';
const GIB = 1024 ** 3;
const WIN = process.platform === 'win32';
const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';

// state: {on, busySince, lastBusy}. gpu: percent, null = not read.
export function gameState(state, { now, gpu, freeGiB }) {
  const short = freeGiB < GAME_FREE_GIB;
  const busy = gpu !== null && gpu >= GAME_GPU_PERCENT;
  const busySince = busy ? state.busySince ?? now : null;
  const lastBusy = busy || short ? now : state.lastBusy;
  const on = state.on ? now - lastBusy < GAME_END_MS : short || (busy && now - busySince >= GAME_START_MS);
  return { on, busySince, lastBusy };
}

// The Windows scaler touches the file while a game runs; an old or missing file means no game.
export function signalFresh(file, now = Date.now()) {
  try { return now - fs.statSync(file).mtimeMs < SIGNAL_FRESH_MS; } catch { return false; }
}

// roots: [{name, registered, running, busy, failed, lastRun}] -> one start or nothing per look.
export function decide({ roots, cpuIdle, loadPerCpu = null, availGiB, jobGiB, reserveGiB, maxLoadPerCpu, maxRunning, maxIdle, yielding = false, now }) {
  const registered = roots.filter((root) => root.registered);
  const running = registered.filter((root) => root.running);
  const busy = running.filter((root) => root.busy).length;
  const idle = running.length - busy;
  const cap = Math.min(registered.length, yielding ? 1 : maxRunning ?? Infinity);
  // First failed headroom check. Load: background-QoS daemons queue on macOS efficiency cores while idle still shows.
  const gate = busy >= cap ? (yielding ? 'game' : 'max') : cpuIdle === null ? 'cpu-window' : cpuIdle < MIN_CPU_IDLE ? 'cpu-idle'
    : maxLoadPerCpu != null && !(Number.isFinite(loadPerCpu) && loadPerCpu <= maxLoadPerCpu) ? 'load' : availGiB < (idle + 1) * jobGiB + reserveGiB ? 'memory' : null;
  const headroom = gate === null;
  const desired = Math.max(1, Math.min(busy + (headroom ? 1 : 0), cap));
  const isStale = (root) => now - root.lastRun > REFRESH_MS;
  const hasLeft = (root) => !root.failed && now - root.lastRun < RECONNECT_MS;
  const rank = (root) => (root.failed ? 3 : isStale(root) ? 0 : hasLeft(root) ? 1 : 2);
  const stopped = registered.filter((root) => !root.running).sort((a, b) => rank(a) - rank(b) || (hasLeft(a) ? b.lastRun - a.lastRun : a.lastRun - b.lastRun));
  const left = stopped.find(hasLeft)?.name ?? null; // the root that left last
  const base = { desired, busy, running: running.length, headroom, gate, left };
  if (stopped.length && running.length < desired) return { ...base, action: 'start', name: stopped[0].name, reason: 'scale-up' };
  if (left && headroom && running.length < cap && idle < (maxIdle ?? Infinity)) return { ...base, action: 'start', name: left, reason: 'reconnect' };
  const stale = stopped.length > 0 && isStale(stopped[0]);
  if (stale && headroom && running.length < cap && idle <= 1) return { ...base, action: 'start', name: stopped[0].name, reason: 'refresh' };
  return { ...base, action: null };
}

// What a listener's end means. code: exit code, null = spawn failed or killed. 3 and 4 = the runner updates itself.
export function listenerEnd(code, livedMs) {
  if (code === 3 || code === 4) return 'updating';
  return code === 0 && livedMs >= MIN_JOB_MS ? 'done' : 'failed'; // a finished job ends with 0 whatever its result
}

// Sleep of the one scaler loop. A wake during a look is kept, so it causes exactly one more look after it.
export function createSleeper() {
  let pending = false, finish = null;
  return {
    wake() { pending = true; finish?.(); },
    async sleep(ms) {
      if (!pending) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          finish = () => { clearTimeout(timer); resolve(); };
        });
        finish = null;
      }
      pending = false;
    },
  };
}

// "pid path..." lines (ps -A -o pid=,args= or the Windows CIM projection) -> listener pid and busy flag per root.
export function rootProcesses(text, instances, win = WIN) {
  const norm = (value) => (win ? value.toLowerCase() : value);
  const sep = win ? '\\' : '/';
  const result = Object.fromEntries(instances.map((item) => [item.name, { listener: null, busy: false }]));
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\s*(\d+)\s+(\S+)/u);
    if (!match) continue;
    const exe = norm(match[2]);
    const kind = /[\\/]runner\.listener(\.exe)?$/iu.test(exe) ? 'listener' : /[\\/]runner\.worker(\.exe)?$/iu.test(exe) ? 'worker' : null;
    const owner = kind && instances.find((item) => exe.startsWith(norm(item.root) + sep));
    if (!owner) continue;
    if (kind === 'listener') result[owner.name].listener ??= Number(match[1]);
    else result[owner.name].busy = true;
  }
  return result;
}

// macOS's own "memory free percentage" (kern.memorystatus_level, as memory_pressure prints); it counts compressible
// and purgeable memory that vm_stat's free pages miss (24 GB Mac: 5 GiB by free+inactive pages vs 42 % free).
export function memorystatusBytes(level, total) {
  const percent = /^\d+$/u.test(String(level).trim()) ? Number(String(level).trim()) : NaN;
  if (!(percent <= 100)) throw new Error('kern.memorystatus_level not understood');
  return percent / 100 * total;
}

export function cpuTimes() {
  let idle = 0, total = 0;
  for (const { times } of os.cpus()) { idle += times.idle; total += times.user + times.nice + times.sys + times.idle + times.irq; }
  return { idle, total };
}

// Idle fraction between now and the newest sample at least CPU_WINDOW_MS old; null until the window is full.
export function idleFraction(samples, now) {
  const last = samples.at(-1);
  const base = samples.findLast((sample) => now - sample.at >= CPU_WINDOW_MS);
  if (!base || last.total === base.total) return null;
  return (last.idle - base.idle) / (last.total - base.total);
}

const run = promisify(execFile);
const encoded = (script) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

async function processTable() {
  if (!WIN) return (await run('ps', ['-A', '-o', 'pid=,args='], { maxBuffer: 16 * 1024 * 1024 })).stdout;
  const script = "Get-CimInstance Win32_Process -Filter \"Name='Runner.Listener.exe' OR Name='Runner.Worker.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.ExecutablePath)\" }";
  return (await run(PWSH, encoded(script), { windowsHide: true })).stdout;
}

async function availableBytes() {
  if (process.platform === 'darwin') return memorystatusBytes((await run('sysctl', ['-n', 'kern.memorystatus_level'])).stdout, os.totalmem());
  return os.freemem(); // Linux: MemAvailable; Windows: available physical memory.
}

function lastRun(root) {
  try {
    const dir = path.join(root, '_diag');
    return Math.max(0, ...fs.readdirSync(dir).map((name) => fs.statSync(path.join(dir, name)).mtimeMs));
  } catch { return 0; }
}

// A seat with cpusPerJob pins each root's listener to its own CPU block by pool index; the job inherits the affinity.
// Windows seats are pinned by the job-started hook instead.
export function listenerCommand(instances, item, cpusPerJob, win = WIN) {
  const file = path.join(item.root, 'bin', win ? 'Runner.Listener.exe' : 'Runner.Listener');
  if (win || !cpusPerJob) return [file, ['run', '--once']];
  const first = instances.indexOf(item) * cpusPerJob;
  return ['/usr/bin/taskset', ['-c', `${first}-${first + cpusPerJob - 1}`, file, 'run', '--once']];
}

function startListener([file, args], item, log, onEnd) {
  const startedAt = Date.now();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  try { env.PATH = fs.readFileSync(path.join(item.root, '.path'), 'utf8').trim(); } catch { env.PATH = process.env.PATH; }
  // Unix: own process group, so the scaler's exit or signals never reach it. Windows: not detached, so it gets its
  // own hidden console (CREATE_NO_WINDOW).
  const child = spawn(file, args, {
    cwd: item.root, env, stdio: 'ignore', detached: !WIN, windowsHide: true,
  });
  child.on('error', (error) => { log({ action: 'error', name: item.name, error: error.message }); onEnd(null, 0); });
  child.on('exit', (code) => {
    const livedMs = Date.now() - startedAt;
    log({ action: 'exit', name: item.name, code, seconds: Math.round(livedMs / 1000) });
    onEnd(code, livedMs);
  });
  child.unref();
}

export async function main(configPath) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (!Array.isArray(config.instances) || !config.instances.length) throw new Error('scaler config has no instances');
  const log = (entry) => {
    try { fs.appendFileSync(config.log, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`); } catch (error) { console.error(error.message); }
  };
  const sleeper = createSleeper();
  const updatingAt = new Map();
  const failedAt = new Map();
  const seenRunning = new Map(); // last run also counts ticks that saw the listener (a root may write no _diag)
  const samples = [];
  let lastHold = null;
  let game = { on: false, busySince: null, lastBusy: 0 };
  let yielding = false;
  log({ action: 'scaler-start', label: config.label, pool: config.instances.length, maxLoadPerCpu: config.maxLoadPerCpu ?? null, maxRunning: config.maxRunning ?? null, maxIdle: config.maxIdle ?? null, cpusPerJob: config.cpusPerJob ?? null, gameSignal: config.gameSignal ?? null, yieldFile: config.yieldFile ?? null });
  for (;;) {
    try {
      const now = Date.now();
      samples.push({ at: now, ...cpuTimes() });
      while (samples.length > 2 && now - samples[1].at >= CPU_WINDOW_MS) samples.shift();
      const procs = rootProcesses(await processTable(), config.instances);
      const roots = config.instances.map((item) => {
        const { listener, busy } = procs[item.name];
        if (listener !== null) seenRunning.set(item.name, now);
        const updating = now - (updatingAt.get(item.name) ?? 0) < UPDATE_HOLD_MS;
        return { name: item.name, registered: !updating && fs.existsSync(path.join(item.root, '.runner')), running: listener !== null, busy,
          failed: now - (failedAt.get(item.name) ?? 0) < FAILED_LAST_MS, lastRun: Math.max(lastRun(item.root), seenRunning.get(item.name) ?? 0) };
      });
      const cpuIdle = idleFraction(samples, now);
      const availGiB = (await availableBytes()) / GIB;
      const loadPerCpu = os.loadavg()[0] / os.cpus().length;
      if (config.gameSignal) {
        let gpu = null;
        try { gpu = Number.parseInt((await run(NVIDIA_SMI, ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 10_000 })).stdout, 10); }
        catch (error) { log({ action: 'error', name: 'nvidia-smi', error: error.message }); } // memory still counts
        const was = game.on;
        game = gameState(game, { now, gpu, freeGiB: availGiB });
        if (game.on !== was) log({ action: 'game', on: game.on, gpu, availGiB: Number(availGiB.toFixed(2)) });
        // Not awaited: a slow WSL must not delay the Windows pool. The timeout only reaps a hung wsl.exe.
        if (game.on) execFile(WSL, ['-d', config.gameSignal.distro, '--', 'touch', config.gameSignal.file], { windowsHide: true, timeout: TICK_MS },
          (error) => { if (error) log({ action: 'error', name: 'game-signal', error: error.message }); });
      }
      if (config.yieldFile) {
        const fresh = signalFresh(config.yieldFile, now);
        if (fresh !== yielding) log({ action: 'yield', on: fresh });
        yielding = fresh;
      }
      const decision = decide({ roots, cpuIdle, loadPerCpu, availGiB, jobGiB: config.jobGiB, reserveGiB: config.reserveGiB,
        maxLoadPerCpu: config.maxLoadPerCpu, maxRunning: config.maxRunning, maxIdle: config.maxIdle, yielding, now });
      const sample = { cpuIdle: cpuIdle === null ? null : Number(cpuIdle.toFixed(3)), loadPerCpu: Number(loadPerCpu.toFixed(2)), availGiB: Number(availGiB.toFixed(2)) };
      // A blocked scale-up (every listener busy, a stopped root left) or reconnect is logged once per change, for acceptance.
      const hold = !decision.action && !decision.headroom && (decision.left || decision.busy === decision.running)
        && roots.some((root) => root.registered && !root.running) ? `${decision.busy}/${decision.gate}/${decision.left}` : null;
      if (hold && hold !== lastHold) log({ ...decision, action: 'hold', ...sample });
      lastHold = hold;
      if (decision.action) {
        const item = config.instances.find((entry) => entry.name === decision.name);
        startListener(listenerCommand(config.instances, item, config.cpusPerJob), item, log, (code, livedMs) => {
          const end = listenerEnd(code, livedMs);
          if (end === 'updating') updatingAt.set(item.name, Date.now());
          else if (end === 'failed') failedAt.set(item.name, Date.now());
          else { failedAt.delete(item.name); sleeper.wake(); }
        });
        log({ ...decision, ...sample });
      }
    } catch (error) { log({ action: 'error', error: error.message }); }
    await sleeper.sleep(TICK_MS);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch((error) => { console.error(error.message); process.exit(1); });
}
