import { homedir } from 'node:os';
import { join } from 'node:path';
import { TYPESAFE_ITEM, moduleRequest } from './auth-module-http.mjs';
import { run } from './command.mjs';
import { installPinnedSkill } from './pinned-skill.mjs';
import { loadTypeSafeKey } from './typesafe-credentials.mjs';

// 外部skillはpinした監査済みの中身だけを配り、工場の秘密配布は共通credential処理へ渡す。
// 子のモデル選定を全hostの親がJevへ渡せるよう、4hostへ導入する。
export async function setupTypeSafe({ execute = run, request = fetch, env = process.env,
  loadKey = loadTypeSafeKey, output = process.stdout, home = homedir(), installSkill = installPinnedSkill } = {}) {
  // 鍵が端末に無ければ認証仲介の品目`typesafe`が鍵を使う。request注入時（試験）はそのまま使う。
  let key = null;
  try { key = await loadKey({ env, execute }); } catch (error) {
    if (error.message !== 'TYPESAFE_CREDENTIAL_ABSENT') throw error;
    if (request === fetch) request = moduleRequest(TYPESAFE_ITEM, { execute, env });
  }
  output.write('[TypeSafe] 固定版skillの導入\n');
  // CodexとCursorは~/.agents/skillsを読む。
  await installSkill('typesafe-ai', ['.agents', '.claude', '.grok'].map((dir) => join(home, dir, 'skills')));

  const receipt = { schema: 'dotagents.typesafe-setup.v1', installed: true };
  let response;
  try {
    response = await request('https://api.typesafe.ai/v1/systemone', {
      method: 'POST',
      headers: { ...(key === null ? {} : { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'jev-latest', state: 'ゲーム機を買うべきか相談したい。',
        questions: { intent: { type: 'choice', instructions: '入力の目的を分類してください。',
          criteria: { purchase_advice: '購入するかどうかの相談', bug_report: '不具合の報告', other: 'それ以外' } } } }),
      signal: AbortSignal.timeout(30000),
    });
  } catch { throw new Error('TYPESAFE_API_UNREACHABLE'); }
  if (!response.ok) throw new Error(`TYPESAFE_API_HTTP_${response.status}`);
  let result;
  try { result = await response.json(); } catch { throw new Error('TYPESAFE_API_INVALID_JSON'); }
  if (result.answers?.intent?.type !== 'choice' || result.answers.intent.choice !== 'purchase_advice') {
    throw new Error('TYPESAFE_API_SMOKE_FAILED');
  }
  output.write('[TypeSafe] 固定版skill導入済み・実API分類確認済み\n');
  return { ...receipt, state: 'ready' };
}
