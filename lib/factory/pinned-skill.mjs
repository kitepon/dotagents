import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// 第三者skillは、中身を監査したcommitのfileだけを配る。更新する時は新commitの全fileを読んでから書き換える。
export const SKILL_PINS = Object.freeze({
  'typesafe-ai': {
    repository: 'typesafe-ai/skills', commit: '302eea662c54bca6730873fe245bec1d69ebc23d', path: 'skills/typesafe-ai',
    files: {
      LICENSE: '835f233f1d6ed84a9b9a351aba0689b47644a4137d6316911fc7957bde523b02',
      'SKILL.md': 'd1513cb2e0f72f58c11ac004ce99fd828fce8668a741b6a274247201e57db724',
    },
  },
  'agent-desktop': {
    repository: 'vercel-labs/agent-desktop', commit: '433a9ca3624e44ebdd56827e9b5017fb19803a32', path: 'skills/agent-desktop',
    files: { 'SKILL.md': '768dd63b94921bfefa55bdb46a25e0357e3765b9d4f8fd867f58cced7e0e17db' },
  },
});

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// shortcut: pinはdirectory直下のfileだけを扱う。下位directoryを持つskillをpinする時に広げる。
async function matches(directory, files) {
  try {
    if (!(await lstat(directory)).isDirectory()) return false;
    const entries = await readdir(directory, { withFileTypes: true });
    if (entries.length !== Object.keys(files).length) return false;
    for (const entry of entries) {
      if (!entry.isFile() || !Object.hasOwn(files, entry.name)) return false;
      if (sha256(await readFile(join(directory, entry.name))) !== files[entry.name]) return false;
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function installPinnedSkill(name, roots, { fetchImpl = fetch, pins = SKILL_PINS } = {}) {
  const pin = pins[name];
  if (!pin) throw new Error(`SKILL_PIN_UNKNOWN: ${name}`);
  const stale = [];
  for (const root of roots) if (!await matches(join(root, name), pin.files)) stale.push(root);
  if (stale.length === 0) return { skill: name, commit: pin.commit, changed: false };

  // 全fileを取得して照合してから、初めて端末へ書く。
  const contents = [];
  for (const [file, expected] of Object.entries(pin.files)) {
    const source = `${pin.repository}@${pin.commit}/${pin.path}/${file}`;
    const fetchFailed = (reason) => new Error(`SKILL_PIN_FETCH_FAILED: ${name} ${source} ${reason}。次の更新で再試行します`);
    let bytes;
    try {
      const response = await fetchImpl(`https://raw.githubusercontent.com/${pin.repository}/${pin.commit}/${pin.path}/${file}`,
        { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw fetchFailed(`HTTP ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      throw error.message.startsWith('SKILL_PIN_') ? error : fetchFailed(error.name);
    }
    if (sha256(bytes) !== expected) {
      throw new Error(`SKILL_PIN_HASH_MISMATCH: ${name} ${source}。上流commitを確認してpinをPRで直してください`);
    }
    contents.push([file, bytes]);
  }

  for (const root of stale) {
    const staging = join(root, `.${name}.pin-tmp`);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    for (const [file, bytes] of contents) await writeFile(join(staging, file), bytes, { mode: 0o644 });
    // symlinkはlinkだけが消え、参照先はたどらない。
    await rm(join(root, name), { recursive: true, force: true });
    await rename(staging, join(root, name));
  }
  return { skill: name, commit: pin.commit, changed: true };
}
