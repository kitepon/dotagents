import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { chmod, link, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { join, win32 } from 'node:path';
import process from 'node:process';

const NATIVE_TIMEOUT_MS = 30_000;
let currentSid = null;
// ACLはSystem32のnative toolで設定する。pwsh.exeを起動しないのは、FoxのESET HIPSがpwshの起動を
// 1件4〜8秒ずつ直列に保留し、毎時の実行がACLの段で落ちたため（docs/feature-map/delivery.md）。
export function ownerOnlyAcl(path, { spawn = spawnSync, os = platform(), isDirectory = () => lstatSync(path).isDirectory() } = {}) {
  if (os !== 'win32') return;
  const native = (tool, args) => {
    const result = spawn(win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', tool), args, { encoding: 'utf8', timeout: NATIVE_TIMEOUT_MS, windowsHide: true });
    if (result.error?.code === 'ETIMEDOUT') throw new Error('Windows owner-only ACL設定に失敗しました (acl_timeout)');
    if (result.error) throw new Error('Windows owner-only ACL設定に失敗しました (acl_process_failed)');
    if (result.status !== 0) throw new Error('Windows owner-only ACL設定に失敗しました (acl_apply_failed)');
    return result.stdout;
  };
  // 利用者は変わらないのでprocess内で一度だけ引く。試験が差し込むspawnの結果は持ち越さない。
  const sid = (spawn === spawnSync && currentSid) || /S-1-[0-9-]+/u.exec(native('whoami.exe', ['/user', '/fo', 'csv', '/nh']))?.[0];
  if (!sid) throw new Error('Windows owner-only ACL設定に失敗しました (acl_identity_unavailable)');
  if (spawn === spawnSync) currentSid = sid;
  const inherit = isDirectory() ? '(OI)(CI)' : '';
  // /resetで明示ACEを消し、/inheritance:rで継承ACEを消してから、現在の利用者だけを残す。
  native('icacls.exe', [path, '/reset']);
  native('icacls.exe', [path, '/inheritance:r', '/grant:r', `*${sid}:${inherit}(F)`]);
}
export async function privateState(state) { try { const info = await lstat(state); if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('state pathはsymlinkでないdirectoryでなければなりません'); } catch (error) { if (error?.code !== 'ENOENT') throw error; await mkdir(state, { recursive: true, mode: 0o700 }); } if (platform() !== 'win32') await chmod(state, 0o700); else ownerOnlyAcl(state); }
function parseLockOwner(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== 'acquired_at,nonce,pid,schema_version') return null;
    if (value.schema_version !== 'dotagents.factory-scheduler-lock.v1' || typeof value.nonce !== 'string' || !/^[0-9a-f-]{36}$/iu.test(value.nonce) || !Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.acquired_at !== 'string' || !Number.isFinite(Date.parse(value.acquired_at))) return null;
    return value;
  } catch {
    return null;
  }
}
function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}
async function publishContender(state) {
  const nonce = randomUUID();
  const temporary = join(state, `.schedule.lock.${nonce}.tmp`);
  const published = join(state, `schedule.lock.${nonce}.owner`);
  const owner = { schema_version: 'dotagents.factory-scheduler-lock.v1', nonce, pid: process.pid, acquired_at: new Date().toISOString() };
  try {
    await writeFile(temporary, `${JSON.stringify(owner)}\n`, { flag: 'wx', mode: 0o600 });
    if (platform() !== 'win32') await chmod(temporary, 0o600);
    else ownerOnlyAcl(temporary);
    await link(temporary, published);
    return { owner, published };
  } finally {
    await rm(temporary, { force: true });
  }
}
async function releaseContender(published, nonce) {
  try {
    const current = parseLockOwner(await readFile(published, 'utf8'));
    if (current?.nonce === nonce) await rm(published, { force: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}
async function rejectLegacyLock(state) {
  try {
    await lstat(join(state, 'schedule.lock'));
    throw new Error('scheduler lockが旧形式です。所有者不在を確認して明示回収してください');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}
async function acquireContender(state) {
  await rejectLegacyLock(state);
  const contender = await publishContender(state);
  try {
    const entries = await readdir(state);
    for (const name of entries) {
      if (!/^schedule\.lock\.[0-9a-f-]{36}\.owner$/iu.test(name) || join(state, name) === contender.published) continue;
      const path = join(state, name);
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile()) throw new Error('scheduler contenderが不正です');
      if (info.size > 4_096) throw new Error('scheduler lockが不正です');
      const observed = parseLockOwner(await readFile(path, 'utf8'));
      if (!observed || path !== join(state, `schedule.lock.${observed.nonce}.owner`)) throw new Error('scheduler contenderが不正です');
      if (processIsAlive(observed.pid)) throw new Error('schedulerはすでに実行中です');
      await rm(path, { force: true });
    }
    return contender;
  } catch (error) {
    await releaseContender(contender.published, contender.owner.nonce);
    throw error;
  }
}
export async function withLock(state, task) {
  const contender = await acquireContender(state);
  try {
    return await task();
  } finally {
    await releaseContender(contender.published, contender.owner.nonce);
  }
}
