import { lstat, mkdir, readFile, readlink, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { run } from './command.mjs';
import { installPinnedSkill } from './pinned-skill.mjs';
import { JEV_PRODUCTS, jevCheckout, jevSupported } from './jev-products.mjs';
import { isTrackedJevFork, officialForkRelease } from './jev-fork-release.mjs';

async function configuredFork(home, id) {
  const path = join(home, '.config', 'dotagents', `${id}-fork.json`);
  let text;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let source;
  try { source = JSON.parse(text); }
  catch { throw new Error('JEV_FORK_CONFIG_INVALID'); }
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || typeof source.repository !== 'string' || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+(?:\.git)?$/u.test(source.repository)
    || typeof source.revision !== 'string' || !/^[0-9a-f]{40}$/u.test(source.revision)) {
    throw new Error('JEV_FORK_CONFIG_INVALID');
  }
  return { ...source, path };
}

const present = async (path) => {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

// SEC-363: 廃止したBrowser HarnessのCLIを消す。`uv tool list`は壊れた導入を「無い」と返すので実体を見る。
export async function retireBrowserHarness({ execute = run, home = homedir(), platform = process.platform, output = process.stdout } = {}) {
  const uv = async (args) => {
    const result = await execute('uv', args, { timeoutMs: 300000, maxOutputBytes: 1024 * 1024, input: '' });
    return { ...result, stdout: result.stdout?.trim() ?? '' };
  };
  const directory = async (args) => {
    const result = await uv(args);
    if (!result.ok || !result.stdout) throw new Error(`BROWSER_HARNESS_RETIRE_FAILED: uv ${args.join(' ')}`);
    return result.stdout;
  };
  const tool = join(await directory(['tool', 'dir']), 'browser-harness');
  const bin = await directory(['tool', 'dir', '--bin']);
  const commands = ['browser-harness', 'browser-harness-mcp'].map((name) => join(bin, platform === 'win32' ? `${name}.exe` : name));
  let removed = false;
  // 終了codeは使わない。成否は後の実体確認で決める。
  if (await present(tool)) { await uv(['tool', 'uninstall', 'browser-harness']); removed = true; }
  for (const path of commands) {
    const entry = await present(path);
    if (!entry) continue;
    // POSIXではこのtoolを指すlinkだけを消す。同名の別物は残し、下の確認で失敗にする。
    if (platform !== 'win32' && !(entry.isSymbolicLink() && resolve(bin, await readlink(path)).startsWith(tool + sep))) continue;
    await rm(path, { force: true });
    removed = true;
  }
  for (const path of [tool, ...commands]) {
    if (await present(path)) throw new Error(`BROWSER_HARNESS_RETIRE_FAILED: 残っています ${path}`);
  }
  await rm(join(home, '.config', 'dotagents', 'browser-harness-fork.json'), { force: true });
  output.write(`[Jev導入] browser-harness: ${removed ? '削除完了' : '導入なし'}\n`);
  return { product: 'browser-harness', state: removed ? 'removed' : 'absent' };
}

// 端末別forkは修正を含む公式releaseの配布を確認できた時だけ卒業する。
export async function setupJevProduct(id, { execute = run, home = homedir(), platform = process.platform,
  output = process.stdout, releaseCheck = officialForkRelease, installSkill = installPinnedSkill } = {}) {
  const product = JEV_PRODUCTS[id];
  if (!product) throw new Error('JEV_PRODUCT_UNKNOWN');
  if (!jevSupported(id, platform)) return { product: id, state: 'unsupported' };
  const fork = ['agent-desktop', 'jev-ultrafast'].includes(id) ? await configuredFork(home, id) : null;
  const command = async (bin, args, options = {}) => {
    const result = await execute(bin, args, { timeoutMs: 300000, maxOutputBytes: 1024 * 1024, input: '', ...options });
    if (!result.ok) throw new Error(`JEV_INSTALL_FAILED: ${id} ${bin} ${result.reason ?? 'exit'} code=${result.code ?? 'なし'}`);
    return result.stdout?.trim() ?? '';
  };
  const official = fork && isTrackedJevFork(id, fork.repository) ? await releaseCheck(id, { execute }) : null;
  if (id === 'agent-desktop') {
    if (fork && !official) {
      await command('npm', ['uninstall', '--global', 'agent-desktop']);
      // 導入済みの固定revisionは再ビルドしない。毎夜の--force再ビルドは高負荷のhostで5分上限に落ちた。
      const installed = await command('cargo', ['install', '--list', '--root', join(home, '.local')]);
      if (!installed.includes(`?rev=${fork.revision}#`)) {
        await command('cargo', ['install', '--git', fork.repository, '--rev', fork.revision, '--locked', '--force', '--root', join(home, '.local'), 'agent-desktop']);
      }
    } else {
      await command('npm', ['install', '--global', '--allow-scripts=agent-desktop', 'agent-desktop@latest']);
      if (official) {
        // PATH上の旧Cargo版が残るので、公式版の導入後に除去して再確認する。
        await command('cargo', ['uninstall', '--root', join(home, '.local'), 'agent-desktop']);
        const active = await command('agent-desktop', ['--version']);
        const activeVersion = /^(?:agent-desktop\s+)?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/u.exec(active)?.[1];
        if (activeVersion !== official.version) throw new Error('JEV_INSTALL_VERSION_MISMATCH: agent-desktop');
        await rm(fork.path);
      }
    }
    await installSkill('agent-desktop', [join(home, '.agents', 'skills')]);
    // 上流が削除したjev-desktopと、固定版より前の複製を消す。checkout(~/Developer/agent-desktop)は触らない。
    for (const retired of ['.agents/skills/jev-desktop', '.codex/skills/jev-desktop', '.codex/skills/agent-desktop']) {
      await rm(join(home, retired), { recursive: true, force: true });
    }
    output.write(`[Jev導入] ${id}: ${fork && !official ? '指定fork' : '公式'}導入完了\n`);
    return { product: id, state: 'installed', revision: fork && !official ? fork.revision : official?.tag ?? 'latest' };
  }
  const cwd = jevCheckout(id, home);
  output.write(`[Jev導入] ${id}: ${fork && !official ? '指定fork' : '上流最新版'}を取得\n`);
  let exists;
  try { exists = (await stat(cwd)).isDirectory(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; exists = false; }
  if (exists) {
    const remote = await command('git', ['remote', 'get-url', 'origin'], { cwd });
    if (remote.replace(/\.git$/u, '') !== product.repository.replace(/\.git$/u, '')) throw new Error(`JEV_CHECKOUT_ORIGIN_MISMATCH: ${id}`);
    if (await command('git', ['status', '--porcelain'], { cwd })) throw new Error(`JEV_CHECKOUT_DIRTY: ${id}`);
    if (id === 'jev-ultrafast' && official) await command('git', ['switch', 'main'], { cwd });
    if (!(fork && !official)) {
      await command('git', ['pull', '--ff-only', 'origin', 'main'], { cwd });
    }
  } else {
    await mkdir(dirname(cwd), { recursive: true });
    await command('git', ['clone', product.repository, cwd]);
  }
  if (id === 'jev-ultrafast') {
    if (fork && !official) {
      await command('git', ['fetch', '--no-tags', fork.repository, fork.revision], { cwd });
      const fetched = await command('git', ['rev-parse', 'FETCH_HEAD'], { cwd });
      if (fetched !== fork.revision) throw new Error('JEV_FORK_REVISION_MISMATCH: jev-ultrafast');
      await command('git', ['switch', '--detach', fork.revision], { cwd });
    }
    await command('uv', ['sync', '--locked'], { cwd });
    // lockはbrowser-harnessの送信入口もvenvへ入れる。公式のopt-outを先に書く（SEC-363）。
    await command('uv', ['run', '--no-sync', 'browser-harness', 'telemetry', 'disable'], { cwd });
    if (official) await rm(fork.path);
  }
  const revision = fork && !official ? fork.revision : await command('git', ['rev-parse', 'HEAD'], { cwd });
  output.write(`[Jev導入] ${id}: ${fork && !official ? '指定fork' : '公式'}導入完了\n`);
  return { product: id, state: 'installed', revision };
}
