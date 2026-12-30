import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retireBrowserHarness, setupJevProduct } from '../../lib/factory/jev-setup.mjs';
import { officialForkRelease } from '../../lib/factory/jev-fork-release.mjs';
import { jevProduct } from '../../lib/factory/v9.mjs';

const quiet = { write() {} };
const ok = { ok: true, stdout: '' };
const skills = [];
const installSkill = async (name, roots) => { skills.push([name, roots]); };
async function homeFor(t) { const home = await mkdtemp(join(tmpdir(), 'jev-setup-')); t.after(() => rm(home, { recursive: true, force: true })); return home; }

test('ブラウザは公式cloneとlock付きuv導入だけを行い、GUIを起動しない', async (t) => {
  const home = await homeFor(t); const calls = [];
  const result = await setupJevProduct('jev-ultrafast', { home, platform: 'win32', output: quiet,
    execute: async (cmd, args, options) => { calls.push({ cmd, args, options }); return ok; } });
  assert.equal(result.state, 'installed');
  assert.deepEqual(calls[0].args, ['clone', 'https://github.com/browser-use/jev-ultrafast.git', join(home, 'Developer', 'jev-ultrafast')]);
  assert.deepEqual(calls[1].args, ['sync', '--locked']);
  assert.deepEqual(calls[2].args, ['run', '--no-sync', 'browser-harness', 'telemetry', 'disable']);
  assert.deepEqual(calls.map(({ cmd }) => cmd), ['git', 'uv', 'uv', 'git']);
  assert.equal(calls.some(({ args }) => args.includes('--goal') || args.includes('jev')), false);
});

test('既存checkoutは公式originとdirtyを確認し、ff-onlyで最新版を取得する', async (t) => {
  const home = await homeFor(t); await mkdir(join(home, 'Developer', 'jev-ultrafast'), { recursive: true });
  const calls = [];
  const execute = async (cmd, args) => { calls.push(args); return { ...ok, stdout: args[0] === 'remote' ? 'https://github.com/browser-use/jev-ultrafast.git' : '' }; };
  await setupJevProduct('jev-ultrafast', { home, execute, output: quiet });
  assert.deepEqual(calls[2], ['pull', '--ff-only', 'origin', 'main']);
  assert.equal(calls.some((args) => args.includes('reset') || args.includes('checkout')), false);
  await assert.rejects(setupJevProduct('jev-ultrafast', { home, output: quiet, execute: async (cmd, args) => ({ ...ok, stdout: args[0] === 'remote' ? 'https://github.com/browser-use/jev-ultrafast.git' : ' M changed.py' }) }), /CHECKOUT_DIRTY/);
});

test('ブラウザJevの指定forkをrevision固定で導入し、上流mainに採用後だけ卒業する', async (t) => {
  const home = await homeFor(t); const calls = [];
  const cwd = join(home, 'Developer', 'jev-ultrafast');
  const config = join(home, '.config', 'dotagents', 'jev-ultrafast-fork.json');
  const repository = 'https://github.com/quolu/jev-ultrafast.git';
  const revision = 'd'.repeat(40);
  await mkdir(cwd, { recursive: true });
  await mkdir(join(home, '.config', 'dotagents'), { recursive: true });
  await writeFile(config, JSON.stringify({ repository, revision }));
  const execute = async (cmd, args) => {
    calls.push([cmd, args]);
    return { ...ok, stdout: cmd === 'git' && args[0] === 'remote'
      ? 'https://github.com/browser-use/jev-ultrafast.git'
      : cmd === 'git' && args[0] === 'rev-parse' ? revision : '' };
  };
  const pinned = await setupJevProduct('jev-ultrafast', { home, output: quiet, execute, releaseCheck: async () => null });
  assert.equal(pinned.revision, revision);
  assert.ok(calls.some(([cmd, args]) => cmd === 'git' && args.join(' ') === `fetch --no-tags ${repository} ${revision}`));
  assert.ok(calls.some(([cmd, args]) => cmd === 'git' && args.join(' ') === `switch --detach ${revision}`));
  assert.equal(calls.some(([, args]) => args[0] === 'pull'), false);
  assert.ok((await readFile(config, 'utf8')).includes(revision));
  calls.length = 0;
  await setupJevProduct('jev-ultrafast', { home, output: quiet, execute,
    releaseCheck: async () => ({ version: 'main', tag: 'main' }) });
  assert.ok(calls.some(([cmd, args]) => cmd === 'git' && args.join(' ') === 'switch main'));
  assert.ok(calls.some(([cmd, args]) => cmd === 'git' && args.join(' ') === 'pull --ff-only origin main'));
  await assert.rejects(stat(config), { code: 'ENOENT' });
});

test('デスクトップはMacだけ、npm latestと固定版Skillを入れ、checkoutを作らない', async (t) => {
  const home = await homeFor(t); const calls = []; skills.length = 0;
  for (const retired of ['.codex/skills/jev-desktop', '.codex/skills/agent-desktop', 'Developer/agent-desktop']) {
    await mkdir(join(home, retired), { recursive: true });
  }
  const execute = async (cmd, args) => { calls.push([cmd, args]); return ok; };
  for (const platform of ['win32', 'linux']) {
    assert.equal((await setupJevProduct('agent-desktop', { home, platform, execute, output: quiet })).state, 'unsupported');
  }
  assert.equal(calls.length, 0);
  await setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, execute, output: quiet });
  assert.ok(calls.some(([cmd, args]) => cmd === 'npm' && args.includes('agent-desktop@latest')));
  assert.equal(calls.some(([cmd]) => cmd === 'npx' || cmd === 'git'), false);
  assert.deepEqual(skills, [['agent-desktop', [join(home, '.agents', 'skills')]]]);
  await assert.rejects(stat(join(home, '.codex', 'skills', 'jev-desktop')), { code: 'ENOENT' });
  await assert.rejects(stat(join(home, '.codex', 'skills', 'agent-desktop')), { code: 'ENOENT' });
  await stat(join(home, 'Developer', 'agent-desktop'));
  assert.equal(JSON.stringify(calls).includes('0.4.7'), false);
});

test('固定revisionが導入済みならCargoを再ビルドしない', async (t) => {
  const home = await homeFor(t); const calls = [];
  const repository = 'https://github.com/quolu/agent-desktop.git';
  const revision = 'd'.repeat(40);
  await mkdir(join(home, '.config', 'dotagents'), { recursive: true });
  await writeFile(join(home, '.config', 'dotagents', 'agent-desktop-fork.json'), JSON.stringify({ repository, revision }));
  await setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet, releaseCheck: async () => null,
    execute: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'cargo' ? { ...ok, stdout: `agent-desktop v0.9.4 (${repository}?rev=${revision}#dddddddd):` } : ok; } });
  assert.ok(calls.some(([cmd, args]) => cmd === 'cargo' && args[0] === 'install' && args[1] === '--list'));
  assert.equal(calls.some(([cmd, args]) => cmd === 'cargo' && args.includes('--force')), false);
});

test('端末別fork指定は公式npm版を外して固定revisionをCargo導入する', async (t) => {
  const home = await homeFor(t); const calls = [];
  const config = join(home, '.config', 'dotagents', 'agent-desktop-fork.json');
  const repository = 'https://github.com/quolu/agent-desktop.git';
  const revision = 'c'.repeat(40);
  await mkdir(join(home, '.config', 'dotagents'), { recursive: true });
  await writeFile(config, JSON.stringify({ repository, revision }));
  const result = await setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet,
    releaseCheck: async () => null,
    execute: async (cmd, args) => { calls.push([cmd, args]); return ok; } });
  assert.equal(result.revision, revision);
  assert.ok(calls.some(([cmd, args]) => cmd === 'npm' && args.join(' ') === 'uninstall --global agent-desktop'));
  assert.ok(calls.some(([cmd, args]) => cmd === 'cargo' && args.includes(repository) && args.includes(revision) && args.includes(join(home, '.local'))));
  assert.equal(calls.some(([cmd, args]) => cmd === 'npm' && args.includes('agent-desktop@latest')), false);
  await writeFile(config, JSON.stringify({ repository, revision: 'bad' }));
  await assert.rejects(setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet,
    releaseCheck: async () => null,
    execute: () => assert.fail('不正な指定でコマンドを実行しない') }), /JEV_FORK_CONFIG_INVALID/);
  await writeFile(config, 'null');
  await assert.rejects(setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet,
    releaseCheck: async () => null,
    execute: () => assert.fail('不正な指定でコマンドを実行しない') }), /JEV_FORK_CONFIG_INVALID/);
});

test('Fork卒業はPR、公式release、registry配布、releaseへの包含をすべて要求する', async () => {
  const responses = {
    'repos/vercel-labs/agent-desktop/pulls/231': { merged_at: null, merge_commit_sha: 'a'.repeat(40) },
    'repos/vercel-labs/agent-desktop/releases/latest': { tag_name: 'v0.9.5' },
    [`repos/vercel-labs/agent-desktop/compare/${'a'.repeat(40)}...v0.9.5`]: { status: 'ahead' },
  };
  const execute = async (cmd, args) => ({ ...ok, stdout: cmd === 'gh' ? JSON.stringify(responses[args[1]]) : '"0.9.5"' });
  assert.equal(await officialForkRelease('agent-desktop', { execute }), null);
  responses['repos/vercel-labs/agent-desktop/pulls/231'].merged_at = '2026-09-26T00:00:00Z';
  assert.deepEqual(await officialForkRelease('agent-desktop', { execute }), { version: '0.9.5', tag: 'v0.9.5' });
  const npm12 = async (cmd, args) => ({ ...ok, stdout: cmd === 'gh' ? JSON.stringify(responses[args[1]]) : '["0.9.5"]' });
  assert.deepEqual(await officialForkRelease('agent-desktop', { execute: npm12 }), { version: '0.9.5', tag: 'v0.9.5' });
  responses[`repos/vercel-labs/agent-desktop/compare/${'a'.repeat(40)}...v0.9.5`].status = 'diverged';
  assert.equal(await officialForkRelease('agent-desktop', { execute }), null);
});

test('ブラウザJevは上流PRがmainへ入った時だけforkを卒業する', async () => {
  const sha = 'd'.repeat(40);
  const responses = {
    'repos/browser-use/jev-ultrafast/pulls/153': { merged_at: null, merge_commit_sha: sha },
    [`repos/browser-use/jev-ultrafast/compare/${sha}...main`]: { status: 'ahead' },
  };
  const execute = async (_, args) => ({ ...ok, stdout: JSON.stringify(responses[args[1]]) });
  assert.equal(await officialForkRelease('jev-ultrafast', { execute }), null);
  responses['repos/browser-use/jev-ultrafast/pulls/153'].merged_at = '2026-09-27T00:00:00Z';
  assert.deepEqual(await officialForkRelease('jev-ultrafast', { execute }), { version: 'main', tag: 'main' });
  responses[`repos/browser-use/jev-ultrafast/compare/${sha}...main`].status = 'diverged';
  assert.equal(await officialForkRelease('jev-ultrafast', { execute }), null);
});

test('agent-desktopの公式導入と旧Cargo版除去が済んでからfork指定を削除する', async (t) => {
  const home = await homeFor(t); const calls = [];
  const config = join(home, '.config', 'dotagents', 'agent-desktop-fork.json');
  await mkdir(join(home, '.config', 'dotagents'), { recursive: true });
  await writeFile(config, JSON.stringify({ repository: 'https://github.com/quolu/agent-desktop.git', revision: 'a'.repeat(40) }));
  const execute = async (cmd, args) => { calls.push([cmd, args]); return { ...ok,
    stdout: cmd === 'git' && args[0] === 'rev-parse' ? 'a'.repeat(40) : cmd === 'agent-desktop' ? 'agent-desktop 0.9.5' : '' }; };
  await setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet, execute,
    releaseCheck: async () => ({ version: '0.9.5', tag: 'v0.9.5' }) });
  assert.ok(calls.some(([cmd, args]) => cmd === 'cargo' && args[0] === 'uninstall'));
  await assert.rejects(stat(config), { code: 'ENOENT' });
});

test('導入失敗を停止として返し、別版や別経路へ切り替えない', async (t) => {
  const home = await homeFor(t); const calls = [];
  await assert.rejects(setupJevProduct('agent-desktop', { home, platform: 'darwin', installSkill, output: quiet,
    execute: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'npm' ? { ok: false, code: 1, stdout: '秘密', stderr: '秘密' } : ok; } }), (error) => /JEV_INSTALL_FAILED/.test(error.message) && !error.message.includes('秘密'));
  assert.deepEqual(calls.map(([cmd]) => cmd), ['npm']);
});

test('公開probeはOS未対応と導入済みを区別し、GUIの成功を推測しない', async () => {
  assert.equal((await jevProduct('agent-desktop', { platform: 'win32', runCommand: () => assert.fail('呼出し禁止') })).compatibility_status, 'unsupported');
  const result = await jevProduct('agent-desktop', { platform: 'darwin', runCommand: async (cmd) => ({ ok: true, stdout: cmd === 'git' ? 'a'.repeat(40) : 'agent-desktop 0.9.2\n' }) });
  assert.equal(result.installed_version, '0.9.2');
  assert.equal(result.compatibility_status, 'unverified');
  assert.equal(result.source_revision, undefined);
  assert.deepEqual(result.checks[1], { check_id: 'gui_runtime', status: 'skipped', reason_code: 'on_demand_only' });
  const browser = await jevProduct('jev-ultrafast', { runCommand: async (cmd) => ({ ok: true,
    stdout: cmd === 'uv' ? '0.1.0' : cmd === 'git' ? 'a'.repeat(40) : '0.1.13' }) });
  assert.deepEqual(browser.checks.map(({ check_id }) => check_id), ['installation', 'gui_runtime']);
});

async function harnessHost(t, { tool = true, links = true } = {}) {
  const home = await homeFor(t);
  const tools = join(home, 'tools'), bin = join(home, 'bin'), dir = join(tools, 'browser-harness');
  const fork = join(home, '.config', 'dotagents', 'browser-harness-fork.json');
  await mkdir(bin, { recursive: true }); await mkdir(join(home, '.config', 'dotagents'), { recursive: true });
  await writeFile(fork, '{}');
  if (tool) await mkdir(dir, { recursive: true });
  if (links) for (const name of ['browser-harness', 'browser-harness-mcp']) await symlink(join(dir, 'bin', name), join(bin, name));
  const calls = [];
  const execute = async (_, args) => { calls.push(args.join(' ')); return { ...ok, stdout: args[1] === 'dir' ? (args[2] ? bin : tools) : '' }; };
  return { bin, dir, fork, calls, run: () => retireBrowserHarness({ home, platform: 'linux', output: quiet, execute }) };
}
const posix = { skip: process.platform === 'win32' && 'symlinkの作成に権限が要る' };

test('廃止CLIはuninstallがtoolを残せば失敗にし、消えた後の実行で完了する', posix, async (t) => {
  const host = await harnessHost(t);
  await assert.rejects(host.run(), /BROWSER_HARNESS_RETIRE_FAILED/);
  await stat(host.fork);
  await assert.rejects(lstat(join(host.bin, 'browser-harness')), { code: 'ENOENT' });
  await rm(host.dir, { recursive: true });
  assert.equal((await host.run()).state, 'absent');
  await assert.rejects(stat(host.fork), { code: 'ENOENT' });
});

test('廃止CLIは環境が消えて残ったlinkも消し、二度目は何もしない', posix, async (t) => {
  const host = await harnessHost(t, { tool: false });
  assert.equal((await host.run()).state, 'removed');
  assert.equal(host.calls.some((call) => call.startsWith('tool uninstall')), false);
  assert.equal((await host.run()).state, 'absent');
});

test('廃止CLIは同名の別ファイルを消さず、失敗として残す', posix, async (t) => {
  const host = await harnessHost(t, { tool: false, links: false });
  await writeFile(join(host.bin, 'browser-harness'), 'user');
  await assert.rejects(host.run(), /BROWSER_HARNESS_RETIRE_FAILED/);
  assert.equal(await readFile(join(host.bin, 'browser-harness'), 'utf8'), 'user');
});
