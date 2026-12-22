import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPinnedSkill, SKILL_PINS } from '../../lib/factory/pinned-skill.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const pins = { demo: { repository: 'o/r', commit: 'c'.repeat(40), path: 'skills/demo', files: { 'SKILL.md': sha('audited'), LICENSE: sha('license') } } };
const upstream = (overrides = {}) => async (url) => {
  const file = url.split('/').at(-1);
  const body = { 'SKILL.md': 'audited', LICENSE: 'license', ...overrides }[file];
  return body === null ? { ok: false, status: 404 } : { ok: true, arrayBuffer: async () => Buffer.from(body) };
};
async function roots(t) {
  const base = await mkdtemp(join(tmpdir(), 'pinned-skill-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return [join(base, 'a'), join(base, 'b')];
}

test('pinはcommitとfileごとのSHA-256を持つ', () => {
  for (const pin of Object.values(SKILL_PINS)) {
    assert.match(pin.commit, /^[0-9a-f]{40}$/u);
    for (const hash of Object.values(pin.files)) assert.match(hash, /^[0-9a-f]{64}$/u);
  }
});

test('監査したfileだけを書き、一致していれば取得しない。余分なfileは作り直して消す', async (t) => {
  const targets = await roots(t);
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return upstream()(url); };
  assert.equal((await installPinnedSkill('demo', targets, { pins, fetchImpl })).changed, true);
  assert.ok(urls.every((url) => url.startsWith(`https://raw.githubusercontent.com/o/r/${'c'.repeat(40)}/skills/demo/`)));
  for (const root of targets) assert.deepEqual((await readdir(join(root, 'demo'))).sort(), ['LICENSE', 'SKILL.md']);
  assert.equal((await installPinnedSkill('demo', targets, { pins, fetchImpl: async () => assert.fail('取得した') })).changed, false);
  await mkdir(join(targets[0], 'demo', 'node_modules'));
  await installPinnedSkill('demo', targets, { pins, fetchImpl });
  assert.deepEqual(await readdir(targets[0]), ['demo']);
  assert.deepEqual((await readdir(join(targets[0], 'demo'))).sort(), ['LICENSE', 'SKILL.md']);
});

test('symlinkはlinkだけを置き換え、参照先を変えない', { skip: process.platform === 'win32' }, async (t) => {
  const [root, elsewhere] = await roots(t);
  await mkdir(root); await mkdir(elsewhere);
  await writeFile(join(elsewhere, 'keep'), 'keep');
  await symlink(elsewhere, join(root, 'demo'));
  await installPinnedSkill('demo', [root], { pins, fetchImpl: upstream() });
  assert.equal((await lstat(join(root, 'demo'))).isDirectory(), true);
  assert.deepEqual(await readdir(elsewhere), ['keep']);
});

test('取得失敗とhash不一致は何も書き換えない', async (t) => {
  const [root] = await roots(t);
  await mkdir(join(root, 'demo'), { recursive: true });
  await writeFile(join(root, 'demo', 'SKILL.md'), 'previous');
  for (const [override, expected] of [[{ LICENSE: null }, /SKILL_PIN_FETCH_FAILED: demo o\/r@c+\/skills\/demo\/LICENSE HTTP 404/u], [{ LICENSE: 'injected' }, /SKILL_PIN_HASH_MISMATCH: demo/u]]) {
    await assert.rejects(installPinnedSkill('demo', [root], { pins, fetchImpl: upstream(override) }), expected);
    assert.deepEqual(await readdir(join(root, 'demo')), ['SKILL.md']);
    assert.equal(await readFile(join(root, 'demo', 'SKILL.md'), 'utf8'), 'previous');
  }
});
