#!/usr/bin/env bash
# Linux / WSL2 の cron 最小環境で agents-update が NVM の npm を復元することを検証する。
set -euo pipefail

case "$(uname -s)" in
  MINGW*|MSYS*) printf 'agents-update cron env: SKIP — Windows native は cron/NVM 対象外\n'; exit 0 ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_HOME="$(mktemp -d)"
EMPTY_HOME="$(mktemp -d)"
trap 'rm -rf "$TEST_HOME" "$EMPTY_HOME"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

mkdir -p "$TEST_HOME/.nvm/fake-bin" "$TEST_HOME/base-bin" "$TEST_HOME/npm-global/bin" "$TEST_HOME/shadow-bin" "$TEST_HOME/.local/bin"
mkdir -p "$TEST_HOME/system-bin"
if command -v sw_vers >/dev/null 2>&1; then
  ln -s "$(command -v sw_vers)" "$TEST_HOME/base-bin/sw_vers"
fi
for command_path in /bin/date /bin/mkdir /bin/ln /bin/rm /usr/bin/basename /usr/bin/dirname /usr/bin/tee "$(command -v readlink)" "$(command -v uname)"; do
  [ -x "$command_path" ] || fail "test prerequisite がない: $command_path"
  ln -s "$command_path" "$TEST_HOME/base-bin/${command_path##*/}"
done
# schedulerのOS登録は別試験で検証し、ここでは更新後の呼出しと失敗伝播を測る。
cat > "$TEST_HOME/base-bin/node" <<EOF
#!/bin/sh
case "\$1" in
  */factory-jev-setup.mjs)
    printf '%s:jev-setup\\n' "\${RUN_ID:-default}" >> "\$HOME/update-events.log"
    printf '%s:jev-cargo:%s\\n' "\${RUN_ID:-default}" "\$(command -v cargo || true)" >> "\$HOME/update-events.log"
    exit "\${JEV_SETUP_FAIL:-0}" ;;
  */factory-typesafe-setup.mjs)
    printf '%s:typesafe-setup\\n' "\${RUN_ID:-default}" >> "\$HOME/update-events.log"
    exit "\${TYPESAFE_SETUP_FAIL:-0}" ;;
  */factory-reporter-scheduler.mjs)
    printf '%s:scheduler:%s\\n' "\${RUN_ID:-default}" "\$*" >> "\$HOME/update-events.log"
    exit "\${SCHEDULER_FAIL:-0}" ;;
esac
exec "$(command -v node)" "\$@"
EOF
chmod +x "$TEST_HOME/base-bin/node"
# rustupはcargoを ~/.cargo/bin へ置く。launchd / cron の最小 PATH には無い。
mkdir -p "$TEST_HOME/.cargo/bin"
printf '#!/bin/sh\n' > "$TEST_HOME/.cargo/bin/cargo"
chmod +x "$TEST_HOME/.cargo/bin/cargo"
cat > "$TEST_HOME/.local/bin/curl" <<'EOF'
#!/bin/sh
output=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output=$2; shift 2 ;;
    *) shift ;;
  esac
done
[ -n "$output" ] || exit 64
printf ':\n' > "$output"
/bin/cat > "$HOME/.local/bin/unai" <<'UNAI'
#!/bin/sh
case "$*" in
  --version) printf '0.4.0\n' ;;
  'factory-diagnostics --json') printf '%s\n' '{"schema":"unai.native_factory_diagnostics.v2","product":{"name":"unai","version":"0.4.0"},"overall":"ready","checks":{"manifest_consistency":"pass","node_runtime":"pass","skill_bundle":"pass","skill_projections":{"claude":"ready","codex":"ready","grok":"ready","cursor":"ready"}}}' ;;
  *) exit 64 ;;
esac
UNAI
/bin/chmod +x "$HOME/.local/bin/unai"
EOF
chmod +x "$TEST_HOME/.local/bin/curl"
cat > "$TEST_HOME/.nvm/nvm.sh" <<'EOF'
PATH="$NVM_DIR/fake-bin:$PATH"
export PATH
EOF
cat > "$TEST_HOME/.nvm/fake-bin/npm" <<'EOF'
#!/bin/sh
case "$*" in
  'prefix -g') printf '%s\n' "${NPM_PREFIX:-$HOME/npm-global}"; exit 0 ;;
  'root -g') printf '%s\n' "${NPM_PREFIX:-$HOME/npm-global}/lib/node_modules"; exit 0 ;;
  'view @anthropic-ai/claude-code version --json')
    if [ -n "${NPM_CLAUDE_LATEST_JSON+x}" ]; then printf '%s\n' "$NPM_CLAUDE_LATEST_JSON"; else echo '"2.1.207"'; fi
    exit 0 ;;
  'view @openai/codex version --json') echo '"0.144.3"'; exit 0 ;;
esac
printf '%s:%s\n' "${RUN_ID:-default}" "$*" >> "$HOME/npm-calls.log"
printf 'npm:%s\n' "$*" >> "$HOME/update-events.log"
# 実物のnpmは、消せない退避フォルダが残ったまま入替えると落ちる。
if [ -n "${NPM_FAIL_WHILE_EXISTS:-}" ] && [ -e "$NPM_FAIL_WHILE_EXISTS" ]; then exit 24; fi
case "${NPM_FAIL_PACKAGE:-}" in
  '') exit 0 ;;
esac
case "$*" in
  *"${NPM_FAIL_PACKAGE}@latest"*) exit 23 ;;
esac
EOF
chmod +x "$TEST_HOME/.nvm/fake-bin/npm"
cat > "$TEST_HOME/system-bin/npm" <<'EOF'
#!/bin/sh
printf 'system-npm:%s\n' "$*" >> "$HOME/update-events.log"
exit 91
EOF
chmod +x "$TEST_HOME/system-bin/npm"
cat > "$TEST_HOME/.nvm/fake-bin/claude" <<'EOF'
#!/bin/sh
echo '2.1.207'
EOF
cat > "$TEST_HOME/.nvm/fake-bin/codex" <<'EOF'
#!/bin/sh
echo '0.144.3'
EOF
chmod +x "$TEST_HOME/.nvm/fake-bin/claude" "$TEST_HOME/.nvm/fake-bin/codex"
cat > "$TEST_HOME/npm-global/bin/claude" <<'EOF'
#!/bin/sh
printf '%s:global-claude\n' "${RUN_ID:-default}" >> "$HOME/cli-calls.log"
count_file="$HOME/${RUN_ID:-default}-claude-version-count"
count=0; [ ! -f "$count_file" ] || IFS= read -r count < "$count_file"
count=$((count + 1)); printf '%s' "$count" > "$count_file"
if [ "${CLAUDE_DISAPPEAR_AFTER_FIRST:-0}" -eq 1 ] && [ "$count" -gt 1 ]; then exit 127; fi
if [ "$count" -gt 1 ] && [ -n "${CLAUDE_POST_VERSION:-}" ]; then echo "$CLAUDE_POST_VERSION"; exit 0; fi
echo "${CLAUDE_VERSION:-2.1.207}"
EOF
cat > "$TEST_HOME/npm-global/bin/codex" <<'EOF'
#!/bin/sh
printf '%s:global-codex\n' "${RUN_ID:-default}" >> "$HOME/cli-calls.log"
count_file="$HOME/${RUN_ID:-default}-codex-version-count"
count=0; [ ! -f "$count_file" ] || IFS= read -r count < "$count_file"
count=$((count + 1)); printf '%s' "$count" > "$count_file"
if [ "$count" -gt 1 ] && [ -n "${CODEX_POST_VERSION:-}" ]; then echo "$CODEX_POST_VERSION"; exit 0; fi
echo "${CODEX_VERSION:-0.144.3}"
EOF
cat > "$TEST_HOME/npm-global/bin/throughline" <<'EOF'
#!/bin/sh
printf '%s:throughline:%s\n' "${RUN_ID:-default}" "$*" >> "$HOME/update-events.log"
[ "$*" = 'self-update --json' ] || exit 64
if [ "${THROUGHLINE_SELF_UPDATE_FAIL:-0}" -eq 1 ]; then
  echo '{"schema":"throughline.self_update.v1","status":"failed","stage":"database_migration_failed"}'
  exit 1
fi
if [ "${THROUGHLINE_SELF_UPDATE_OPAQUE:-0}" -eq 1 ]; then echo 'product-owned-output'; exit 0; fi
echo '{"schema":"throughline.self_update.v1","status":"already_current"}'
EOF
# 製品入口は公開commandとしてstub化し、工場の呼出し回数と順序を確認する。
for setup_command in aiterm-setup caveat gpt-connector codex-sidecar lattice; do
  cat > "$TEST_HOME/npm-global/bin/$setup_command" <<'EOF'
#!/bin/sh
printf '%s:setup:%s:%s\n' "${RUN_ID:-default}" "${0##*/}" "$*" >> "$HOME/update-events.log"
exit 0
EOF
  chmod +x "$TEST_HOME/npm-global/bin/$setup_command"
done
cat > "$TEST_HOME/shadow-bin/claude" <<'EOF'
#!/bin/sh
printf '%s:shadow-claude\n' "${RUN_ID:-default}" >> "$HOME/cli-calls.log"
echo '2.1.128'
EOF
cat > "$TEST_HOME/shadow-bin/codex" <<'EOF'
#!/bin/sh
printf '%s:shadow-codex\n' "${RUN_ID:-default}" >> "$HOME/cli-calls.log"
echo '0.144.2'
EOF
chmod +x "$TEST_HOME/npm-global/bin/claude" "$TEST_HOME/npm-global/bin/codex" \
  "$TEST_HOME/npm-global/bin/throughline" \
  "$TEST_HOME/shadow-bin/claude" "$TEST_HOME/shadow-bin/codex"
cat > "$TEST_HOME/.nvm/fake-bin/uv" <<'EOF'
#!/bin/sh
printf '%s:%s\n' "${RUN_ID:-default}" "$*" >> "$HOME/uv-calls.log"
printf 'uv:%s\n' "$*" >> "$HOME/update-events.log"
if [ "$*" = 'tool list' ]; then
  [ "${UV_LIST_FAIL:-0}" -eq 1 ] && exit 25
  [ "${UV_MARKITDOWN_ABSENT:-0}" -eq 1 ] || echo 'markitdown 0.1.0'
  exit 0
fi
case "${UV_FAIL_PACKAGE:-}" in
  '') exit 0 ;;
esac
case "$*" in
  *"${UV_FAIL_PACKAGE}"*) exit 24 ;;
esac
EOF
chmod +x "$TEST_HOME/.nvm/fake-bin/uv"
cat > "$TEST_HOME/base-bin/factory-reporter-schedule-runner" <<'EOF'
#!/bin/sh
printf '%s:%s\n' "${RUN_ID:-default}" "$*" >> "$HOME/reporter-calls.log"
printf 'reporter:%s\n' "$*" >> "$HOME/update-events.log"
if [ "${REPORT_FAIL:-0}" -ne 0 ]; then exit 1; fi
if [ "${REPORT_UNREACHABLE:-0}" -ne 0 ]; then
  echo '{"ok":false,"command":"flush","reporting_enabled":true,"sent":0,"retained":1,"dead_lettered":0,"deferred":0,"ack_failed":0,"unreachable":1,"count":1,"bytes":10}'
  exit 1
fi
case "$*" in
  *--post-update)
    [ -z "${REPORT_OUTPUT:-}" ] || printf '{"ok":true,"report_id":"fixture-report","output":"%s"}\n' "$REPORT_OUTPUT"
    echo '{"ok":true,"post_gate_status":"success","report_id":"fixture-report"}' ;;
  *'--finalize-update --report-id fixture-report')
    node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(Object.values(v.products).some((r)=>r.post_gate_status==="pending"))process.exit(1)' "$HOME/.local/state/agents-update/toolchain-ledger.json" || exit 25
    echo '{"ok":true,"finalized":true}' ;;
esac
EOF
chmod +x "$TEST_HOME/base-bin/factory-reporter-schedule-runner"
cat > "$TEST_HOME/.nvm/fake-bin/grok" <<'EOF'
#!/bin/sh
printf '%s:grok:%s\n' "${RUN_ID:-default}" "$*" >> "$HOME/update-events.log"
case "$*" in
  'update --check --json')
    [ "${GROK_CHECK_FAIL:-0}" -ne 1 ] || exit 1
    if [ -n "${GROK_CHECK_JSON+x}" ]; then printf '%s\n' "$GROK_CHECK_JSON"; elif [ -f "$HOME/grok-updated" ]; then echo '{"currentVersion":"0.2.1","latestVersion":"0.2.1","updateAvailable":false,"installer":"internal","channel":"stable","autoUpdate":null,"error":null}'; else echo '{"currentVersion":"0.2.0","latestVersion":"0.2.1","updateAvailable":true,"installer":"internal","channel":"stable","autoUpdate":null,"error":null}'; fi ;;
  'update --stable') : > "$HOME/grok-updated" ;;
  --version) [ "${GROK_VERSION_MISSING:-0}" -ne 1 ] || exit 127; echo '0.2.1' ;;
esac
EOF
chmod +x "$TEST_HOME/.nvm/fake-bin/grok"

REPORTER="$TEST_HOME/base-bin/factory-reporter-schedule-runner"
REPORTER_CONFIG="$TEST_HOME/factory-reporter.json"

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=normal \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/normal.out" 2>&1; then
  cat "$TEST_HOME/normal.out" >&2
  fail '正常fixtureのagents-updateが失敗した'
fi
[ "$TEST_HOME/.local/bin/factory-relay-http" -ef "$ROOT/bin/factory-relay-http.sh" ] \
  || fail '通常の定期更新が配布linkを作らない'
node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products;for(const id of ["claude-code","codex-cli"]){const r=p[id];if(r.operation_status!=="skipped"||r.reason_code!=="already_current"||r.before_version!==r.after_version)process.exit(1)}' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '最新のClaude Code・Codexをalready_currentとして台帳へ保存しない'

grep -Fq "normal:scheduler:$ROOT/bin/factory-reporter-scheduler.mjs install --apply --config $REPORTER_CONFIG" \
  "$TEST_HOME/update-events.log" || fail '更新後にreporterの定期実行を現行設定で登録していない'
[ "$(grep -Fc 'normal:typesafe-setup' "$TEST_HOME/update-events.log")" -eq 1 ] \
  || fail '共通更新入口がTypeSafeの導入・認証確認を一回呼んでいない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=typesafe-fail TYPESAFE_SETUP_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/typesafe-fail.out" 2>&1; then
  fail 'TypeSafeの導入・認証失敗が更新失敗にならない'
fi

[ "$(grep -Fc 'normal:jev-setup' "$TEST_HOME/update-events.log")" -eq 1 ] || fail 'Jev公式導入が一回呼ばれていない'
grep -Fxq "normal:jev-cargo:$TEST_HOME/.cargo/bin/cargo" "$TEST_HOME/update-events.log" \
  || fail '最小PATHのJev導入からrustupのcargoを解決できない'
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=jev-fail JEV_SETUP_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/jev-fail.out" 2>&1; then
  fail 'Jev導入の失敗が更新失敗にならない'
fi

# The fixture skips current Claude Code and Codex versions and a managed Caveat install.
expected_npm_packages=6
node --input-type=module - <<'EOF' || fail 'OS/arch別npm package集合がdeployment contractと一致しない'
import { npmPackagesForHost } from './lib/factory/deployment-contract.mjs';
const base = ['@anthropic-ai/claude-code','@openai/codex','@anthropic-ai/sdk','aiterm-mcp','caveat-cli','claude-spotter','@quolu/lattice','pnpm','throughline'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (!same(npmPackagesForHost({ os: 'Linux', arch: 'x64' }), base)
 || !same(npmPackagesForHost({ os: 'Windows_NT', arch: 'x64' }), base)
 || !same(npmPackagesForHost({ os: 'Darwin', arch: 'x64' }), base)
 || !same(npmPackagesForHost({ os: 'Darwin', arch: 'arm64' }), base)) process.exit(1);
EOF
[ "$(grep -c '^normal:' "$TEST_HOME/npm-calls.log")" -eq "$expected_npm_packages" ] \
  || fail "curated package集合を fake npm へ正確に渡していない"
if grep -Eq '^normal:install -g .*(@anthropic-ai/claude-code|@openai/codex)@latest$' "$TEST_HOME/npm-calls.log"; then
  fail '最新のClaude Code・Codexを入れ直した'
fi
grep -Fxq 'SKIPPED: @anthropic-ai/claude-code は最新（2.1.207）' "$TEST_HOME/normal.out" \
  || fail '最新のClaude Codeを入れ直さない理由をlogへ残していない'
grep -Fxq 'SKIPPED: @openai/codex は最新（0.144.3）' "$TEST_HOME/normal.out" \
  || fail '最新のCodexを入れ直さない理由をlogへ残していない'
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  CLAUDE_VERSION=2.1.206 CLAUDE_POST_VERSION=2.1.207 CODEX_VERSION=0.144.2 CODEX_POST_VERSION=0.144.3 RUN_ID=toolchain-update \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/toolchain-update.out" 2>&1; then
  cat "$TEST_HOME/toolchain-update.out" >&2
  fail '古いClaude Code・Codexの更新が失敗した'
fi
grep -q '^toolchain-update:install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest$' \
  "$TEST_HOME/npm-calls.log" || fail 'Claude Code lifecycle scriptをpackage限定で許可しない'
grep -q '^toolchain-update:install -g @openai/codex@latest$' "$TEST_HOME/npm-calls.log" \
  || fail '古いCodexを更新しない'
node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products;const c=p["claude-code"],x=p["codex-cli"];if(c.operation_status!=="success"||c.reason_code!=="updated"||c.before_version!=="2.1.206"||c.after_version!=="2.1.207"||x.operation_status!=="success"||x.before_version!=="0.144.2"||x.after_version!=="0.144.3")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '古いClaude Code・Codexの更新前後を台帳へ保存しない'
# npmが前の回に残した退避フォルダは、入替の前に片付ける（残ったままだと入替が落ちる）。
retired_codex="$TEST_HOME/npm-global/lib/node_modules/@openai/.codex-3WgO6fmv"
mkdir -p "$retired_codex/bin" "$TEST_HOME/npm-global/lib/node_modules/@openai/codex"
printf 'old' > "$retired_codex/bin/codex.exe"
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_FAIL_WHILE_EXISTS="$retired_codex" CODEX_VERSION=0.144.2 CODEX_POST_VERSION=0.144.3 RUN_ID=retired-clear \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/retired-clear.out" 2>&1; then
  cat "$TEST_HOME/retired-clear.out" >&2
  fail '退避フォルダが残っている回の更新が失敗した'
fi
[ ! -e "$retired_codex" ] || fail '残った退避フォルダを入替の前に片付けていない'
[ -d "$TEST_HOME/npm-global/lib/node_modules/@openai/codex" ] || fail '導入済みのpackageを消した'
grep -q '^retired-clear:install -g @openai/codex@latest$' "$TEST_HOME/npm-calls.log" \
  || fail '退避フォルダを片付けた後に入替えていない'
grep -Fq '"package":"@openai/codex","retired":[".codex-3WgO6fmv"],"parked":[],"remaining":[]' "$TEST_HOME/retired-clear.out" \
  || fail '片付けた退避フォルダをlogへ残していない'
node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["codex-cli"];if(x.operation_status!=="success"||x.reason_code!=="updated"||x.before_version!=="0.144.2"||x.after_version!=="0.144.3")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '退避フォルダを片付けた回の更新を台帳へ保存しない'

# 片付けられない退避フォルダが残る回は入替えない（入替えると落ちて、巻き戻しで古いexeへ戻る）。
printf 'process.exit(process.argv.includes("@openai/codex") ? 20 : 0);\n' > "$TEST_HOME/retired-stuck.mjs"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_RETIRED_HELPER="$TEST_HOME/retired-stuck.mjs" CODEX_VERSION=0.144.2 CODEX_POST_VERSION=0.144.3 RUN_ID=retired-stuck \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/retired-stuck.out" 2>&1; then
  fail '退避フォルダを片付けられない回を成功扱いした'
fi
if grep -q '^retired-stuck:install -g @openai/codex@latest$' "$TEST_HOME/npm-calls.log"; then
  fail '退避フォルダを片付けられないまま入替えた'
fi
grep -Fxq 'FAILED: @openai/codex の退避フォルダを片付けられない（入替を見送る）' "$TEST_HOME/retired-stuck.out" \
  || fail '入替を見送った理由をlogへ残していない'
grep -q '^retired-stuck:install -g pnpm@latest$' "$TEST_HOME/npm-calls.log" \
  || fail '入替を見送った後に独立したpackageの更新を継続しなかった'
node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["codex-cli"];if(x.operation_status!=="failed"||x.reason_code!=="install_failed"||x.before_version!=="0.144.2"||x.after_version!=="0.144.2")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '入替を見送った回を、版を変えずに失敗として台帳へ保存しない'

# 片付けを試せなかった回（helperの異常終了）は入替を止めず、npmの結果を記録にする。
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_RETIRED_HELPER="$TEST_HOME/retired-helper-missing.mjs" CODEX_VERSION=0.144.2 CODEX_POST_VERSION=0.144.3 RUN_ID=retired-unchecked \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/retired-unchecked.out" 2>&1; then
  cat "$TEST_HOME/retired-unchecked.out" >&2
  fail '片付けを試せない回に更新を止めた'
fi
grep -q '^retired-unchecked:install -g @openai/codex@latest$' "$TEST_HOME/npm-calls.log" \
  || fail '片付けを試せない回にCodexを更新しない'
grep -Fxq 'WARN: @openai/codex の退避フォルダを確認できない' "$TEST_HOME/retired-unchecked.out" \
  || fail '片付けを試せなかった事をlogへ残していない'

grep -q '^normal:install -g --allow-scripts=claude-spotter claude-spotter@latest$' \
  "$TEST_HOME/npm-calls.log" || fail 'Spotter lifecycle scriptをpackage限定で許可しない'
if grep -q '@colbymchenry/codegraph' "$TEST_HOME/npm-calls.log"; then
  fail 'retired Codegraphを更新対象へ再導入している'
fi
[ "$(grep -c '^normal:tool upgrade markitdown$' "$TEST_HOME/uv-calls.log")" -eq 1 ] \
  || fail 'markitdown を fake uv tool upgrade へ1件渡していない'
[ "$(grep -c '^normal:throughline:self-update --json$' "$TEST_HOME/update-events.log")" -eq 1 ] \
  || fail 'Throughline製品所有self-update入口を1回だけ実行していない'
[ "$(grep -Fc 'throughline self-update --json' "$ROOT/bin/agents-update.sh")" -eq 1 ] \
  || fail '工場updater内のThroughline公開更新入口が一回呼出しに閉じていない'
if grep -Eq 'throughline migrate|throughline\.database_migration|validate_throughline_migration' "$ROOT/bin/agents-update.sh"; then
  fail '工場updaterがThroughline migrationのcommand/schema/意味を再所有している'
fi
[ "$(grep -c '^normal:--config '"$REPORTER_CONFIG"' --post-update$' "$TEST_HOME/reporter-calls.log")" -eq 1 ] \
  || fail '更新後に factory reporter を1回実行していない'
[ "$(grep -c '^normal:--config '"$REPORTER_CONFIG"' --finalize-update --report-id fixture-report$' "$TEST_HOME/reporter-calls.log")" -eq 1 ] \
  || fail 'gate確定後に最終update observationを1回実行していない'
[ "$(tail -n 1 "$TEST_HOME/update-events.log")" = "reporter:--config $REPORTER_CONFIG --finalize-update --report-id fixture-report" ] \
  || fail 'factory reporter が更新処理より前に実行された'
normal_migration_line="$(grep -n '^normal:throughline:self-update --json$' "$TEST_HOME/update-events.log" | cut -d: -f1)"
normal_report_line="$(grep -n "^reporter:--config $REPORTER_CONFIG --post-update$" "$TEST_HOME/update-events.log" | head -n 1 | cut -d: -f1)"
[ "$normal_migration_line" -lt "$normal_report_line" ] \
  || fail 'Throughline self-updateより先にfactory reporterを実行した'
if grep -q '^normal:install -g throughline@latest$' "$TEST_HOME/npm-calls.log"; then
  fail '工場がThroughline package更新を製品入口の外で実行した'
fi
grep -q '^normal:grok:update --check --json$' "$TEST_HOME/update-events.log" \
  || fail 'Grok stable update check を実行していない'
grep -q '^normal:grok:update --stable$' "$TEST_HOME/update-events.log" \
  || fail 'Grok update_available時にstable updateを実行していない'
grep -q '^normal:grok:--version$' "$TEST_HOME/update-events.log" \
  || fail 'Grok stable update後のversion確認がない'
grep -q '=== agents-update end:' "$TEST_HOME/.local/state/agents-update/agents-update.log" \
  || fail '完了行がない'
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  if(v.schema_version!=="dotagents.toolchain-update.v1")process.exit(1);
  for(const id of ["claude-code","codex-cli","grok-build"]){const r=v.products[id];if(!r||r.post_gate_status!=="success"||!["success","skipped"].includes(r.operation_status))process.exit(1)}
' "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" \
  || fail '3基盤CLIの更新前後・post-gate台帳を保存していない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=scheduler-fail SCHEDULER_FAIL=17 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/scheduler-fail.out" 2>&1; then
  fail 'schedulerの登録失敗を成功扱いした'
fi
grep -q '^FAILED: factory reporterの定期実行を登録できません$' "$TEST_HOME/scheduler-fail.out" \
  || fail 'schedulerの登録失敗を記録していない'

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=system-npm-shadow \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/system-npm-shadow.out" 2>&1; then
  cat "$TEST_HOME/system-npm-shadow.out" >&2
  fail 'system npmが存在する環境でNVM npmを復元できない'
fi
if grep -q '^system-npm:' "$TEST_HOME/update-events.log"; then
  fail 'system npmをNVM npmより優先した'
fi

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/shadow-bin:$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=path-shadow \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/path-shadow.out" 2>&1; then
  cat "$TEST_HOME/path-shadow.out" >&2
  fail 'npm global binより前にshadow CLIがあってもagents-updateが失敗した'
fi
grep -q '^path-shadow:global-claude$' "$TEST_HOME/cli-calls.log" \
  || fail 'npm global prefixのclaudeをversion判定に使っていない'
grep -q '^path-shadow:global-codex$' "$TEST_HOME/cli-calls.log" \
  || fail 'npm global prefixのcodexをversion判定に使っていない'
if grep -q '^path-shadow:shadow-' "$TEST_HOME/cli-calls.log"; then
  fail 'PATH shadowされた旧CLIをversion判定に使った'
fi

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_CLAUDE_LATEST_JSON='{"version":"2.1.207"}' CODEX_VERSION=0.144.2 CODEX_POST_VERSION=0.144.3 RUN_ID=registry-drift \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/registry-drift.out" 2>&1; then
  fail 'npm registry objectをlatest versionとして受理した'
fi
if grep -q '^registry-drift:install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest$' "$TEST_HOME/npm-calls.log"; then
  fail 'npm registry schema drift時にClaude Codeを更新した'
fi
grep -q '^registry-drift:install -g @openai/codex@latest$' "$TEST_HOME/npm-calls.log" \
  || fail 'Claude Code registry drift後に独立したCodex更新を継続しなかった'
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.reason_code!=="registry_unavailable"||r.operation_status!=="failed")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'registry driftを台帳へfailed記録しない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_CLAUDE_LATEST_JSON='"unknown"' RUN_ID=registry-unknown \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/registry-unknown.out" 2>&1; then
  fail 'npm registry unknown versionを更新成功扱いした'
fi
if grep -q '^registry-unknown:install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest$' "$TEST_HOME/npm-calls.log"; then
  fail 'npm registry unknown version時にClaude Codeを更新した'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.reason_code!=="registry_unavailable"||r.latest_version!==null)process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'unknown latestを推測せず台帳へ保存しない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  CLAUDE_VERSION=2.2.0 RUN_ID=npm-downgrade \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/npm-downgrade.out" 2>&1; then
  fail 'installed > registry latestを更新成功扱いした'
fi
if grep -q '^npm-downgrade:install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest$' "$TEST_HOME/npm-calls.log"; then
  fail 'npm downgradeを実行した'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.reason_code!=="downgrade_refused"||r.before_version!=="2.2.0"||r.after_version!=="2.2.0")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'npm downgrade拒否を台帳へ保存しない'

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  CLAUDE_VERSION=2.1.206 CLAUDE_POST_VERSION=2.1.208 RUN_ID=registry-advanced \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/registry-advanced.out" 2>&1; then
  cat "$TEST_HOME/registry-advanced.out" >&2
  fail 'latest取得後に公開された新しい版の正常導入を拒否した'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.latest_version!=="2.1.207"||r.after_version!=="2.1.208"||r.operation_status!=="success")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '取得時latestと導入後の新版を区別して記録しない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  CLAUDE_VERSION=2.1.205 CLAUDE_POST_VERSION=2.1.206 RUN_ID=post-version-older \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/post-version-older.out" 2>&1; then
  fail '取得したlatestより古い版の導入を成功扱いした'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.reason_code!=="version_mismatch"||r.operation_status!=="failed")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '古い版の導入を失敗として記録しない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  CLAUDE_VERSION=2.1.206 CLAUDE_DISAPPEAR_AFTER_FIRST=1 RUN_ID=post-cli-missing \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/post-cli-missing.out" 2>&1; then
  fail '更新後CLI消失を成功扱いした'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["claude-code"];if(r.reason_code!=="post_version_unavailable"||r.after_version!==null)process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '更新後CLI消失を台帳へ保存しない'

rm -f "$TEST_HOME/grok-updated"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  GROK_CHECK_JSON='{"currentVersion":"0.2.2","latestVersion":"0.2.1","updateAvailable":false,"installer":"internal","channel":"stable","autoUpdate":null,"error":null}' \
  RUN_ID=grok-downgrade /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/grok-downgrade.out" 2>&1; then
  fail 'Grok current > latestを更新成功扱いした'
fi
if grep -q '^grok-downgrade:grok:update --stable$' "$TEST_HOME/update-events.log"; then
  fail 'Grok downgradeを実行した'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["grok-build"];if(r.reason_code!=="downgrade_refused"||r.operation_status!=="failed")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'Grok downgrade拒否を台帳へ保存しない'

rm -f "$TEST_HOME/grok-updated"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  GROK_VERSION_MISSING=1 RUN_ID=grok-post-missing \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/grok-post-missing.out" 2>&1; then
  fail 'Grok更新後CLI消失を成功扱いした'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["grok-build"];if(r.reason_code!=="post_version_unavailable"||r.operation_status!=="failed")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'Grok更新後CLI消失を台帳へ保存しない'

# 最新版の確認だけが失敗した回は、起動できるかを台帳へ残す（reportが重大度の根拠に使う）。
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  GROK_CHECK_FAIL=1 RUN_ID=grok-check-failed \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/grok-check-failed.out" 2>&1; then
  fail 'Grokの確認失敗を成功扱いした'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["grok-build"];if(r.reason_code!=="check_failed"||r.operation_status!=="failed"||r.after_version!=="0.2.1")process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail 'Grokの確認失敗の回に、起動できた版を台帳へ残していない'
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  GROK_CHECK_FAIL=1 GROK_VERSION_MISSING=1 RUN_ID=grok-check-failed-missing \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/grok-check-failed-missing.out" 2>&1; then
  fail '起動できないGrokの確認失敗を成功扱いした'
fi
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).products["grok-build"];if(r.reason_code!=="check_failed"||r.after_version!==null)process.exit(1)' \
  "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" || fail '起動できないGrokへ、起動できた版を記録した'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/shadow-bin:$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  NPM_PREFIX='relative-prefix' \
  RUN_ID=invalid-prefix \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/invalid-prefix.out" 2>&1; then
  fail '不正なnpm global prefixを成功扱いした'
fi
grep -q '^FAILED: npm global prefix/bin が不正または利用不能$' "$TEST_HOME/invalid-prefix.out" \
  || fail '不正なnpm global prefixを名指ししない'

# Fresh Windows/npm installations may expose a valid absolute prefix before
# its command directory exists.  The bootstrap owns creating that directory.
fresh_prefix="$TEST_HOME/fresh-npm-global"
rm -rf "$fresh_prefix"
env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" FACTORY_REPORTER_RUNNER="$REPORTER" \
  TOOLCHAIN_LEDGER_FILE="$TEST_HOME/fresh-prefix-ledger.json" \
  NPM_PREFIX="$fresh_prefix" RUN_ID=fresh-prefix \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/fresh-prefix.out" 2>&1 || true
[ ! -e "$fresh_prefix" ] && fail '正規npm global prefixを初回bootstrapで作成しない'
[ -d "$fresh_prefix/bin" ] || fail '正規npm global binを初回bootstrapで作成しない'
if grep -q '^FAILED: npm global prefix/bin が不正または利用不能$' "$TEST_HOME/fresh-prefix.out"; then
  fail '存在前の正規npm global prefixを不正扱いした'
fi
if grep -q '^invalid-prefix:shadow-' "$TEST_HOME/cli-calls.log"; then
  fail '不正prefix時にPATH shadowされたCLIでversion判定した'
fi

# install.sh の配布面は agents-update と ledger helper の拡張子を落とした symlink になる。
# source 実行と同じ helper を解決できなければ、実 package 更新なしのこのfixtureでも非0になる。
mkdir -p "$TEST_HOME/distributed-bin"
ln -s "$ROOT/bin/agents-update.sh" "$TEST_HOME/distributed-bin/agents-update"
ln -s "$ROOT/bin/factory-toolchain-ledger.mjs" "$TEST_HOME/distributed-bin/factory-toolchain-ledger"
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=distributed-symlink \
  /bin/bash "$TEST_HOME/distributed-bin/agents-update" >"$TEST_HOME/distributed-symlink.out" 2>&1; then
  cat "$TEST_HOME/distributed-symlink.out" >&2
  fail '配布symlink経由のagents-updateが失敗した'
fi
distributed_npm_packages="$(grep -c '^distributed-symlink:' "$TEST_HOME/npm-calls.log")"
[ "$distributed_npm_packages" -eq "$expected_npm_packages" ] \
  || fail "配布symlink経由のcurated package件数が不正: actual=${distributed_npm_packages} expected=${expected_npm_packages}"
if grep -q 'MODULE_NOT_FOUND' "$TEST_HOME/distributed-symlink.out"; then
  fail '配布symlink経由でledger helperを誤った拡張子付きpathへ解決した'
fi

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=npm-fail \
  NPM_FAIL_PACKAGE='claude-spotter' \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/fail.out" 2>&1; then
  fail '途中の npm install 失敗を成功扱いした'
fi
[ "$(grep -c '^npm-fail:' "$TEST_HOME/npm-calls.log")" -eq "$expected_npm_packages" ] \
  || fail '途中失敗後も残り package を更新しなかった'
grep -q '^FAILED: claude-spotter$' "$TEST_HOME/.local/state/agents-update/agents-update.log" \
  || fail '失敗した package 名を log に残さない'
grep -q '^npm-fail:install -g @quolu/lattice@latest$' "$TEST_HOME/npm-calls.log" \
  || fail '途中失敗後の package を fake npm へ渡していない'
[ "$(grep -c '^npm-fail:tool upgrade markitdown$' "$TEST_HOME/uv-calls.log")" -eq 1 ] \
  || fail 'npm 失敗後も uv tool upgrade を継続しなかった'
[ "$(grep -c '^npm-fail:' "$TEST_HOME/reporter-calls.log")" -eq 2 ] \
  || fail 'npm 失敗後に factory reporter を実行しなかった'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=throughline-self-update-fail \
  THROUGHLINE_SELF_UPDATE_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/throughline-self-update-fail.out" 2>&1; then
  fail 'Throughline self-update失敗を更新成功扱いした'
fi
grep -q '^FAILED: throughline setup/update$' "$TEST_HOME/throughline-self-update-fail.out" \
  || fail 'Throughline self-update失敗を名指ししない'
[ "$(grep -c '^throughline-self-update-fail:' "$TEST_HOME/reporter-calls.log")" -eq 2 ] \
  || fail 'Throughline self-update失敗後もfactory reporterを実行していない'

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=throughline-self-update-opaque \
  THROUGHLINE_SELF_UPDATE_OPAQUE=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/throughline-self-update-opaque.out" 2>&1; then
  cat "$TEST_HOME/throughline-self-update-opaque.out" >&2
  fail '工場が製品所有self-update出力の内部意味を解釈した'
fi
[ "$(grep -c '^throughline-self-update-opaque:throughline:self-update --json$' "$TEST_HOME/update-events.log")" -eq 1 ] \
  || fail 'Throughline self-update出力をopaqueに扱うfixtureが入口を1回だけ呼ばない'

mv "$TEST_HOME/.nvm/fake-bin/uv" "$TEST_HOME/.nvm/fake-bin/uv.off"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=uv-missing \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/uv-missing.out" 2>&1; then
  fail 'uv 不在を成功扱いした'
fi
[ "$(grep -c '^uv-missing:' "$TEST_HOME/npm-calls.log")" -eq "$expected_npm_packages" ] \
  || fail 'uv 不在時に npm の残件を更新しなかった'
[ "$(grep -c '^uv-missing:' "$TEST_HOME/reporter-calls.log")" -eq 2 ] \
  || fail 'uv 不在時に factory reporter を実行しなかった'
mv "$TEST_HOME/.nvm/fake-bin/uv.off" "$TEST_HOME/.nvm/fake-bin/uv"

if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=uv-absent UV_MARKITDOWN_ABSENT=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/uv-absent.out" 2>&1; then
  cat "$TEST_HOME/uv-absent.out" >&2
  fail 'MarkItDown absent→install fixtureが失敗した'
fi
[ "$(grep -c '^uv-absent:tool install --force markitdown$' "$TEST_HOME/uv-calls.log")" -eq 1 ] \
  || fail 'MarkItDown absent時にuv tool install --forceでuv ownershipを収束していない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=uv-list-fail UV_LIST_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/uv-list-fail.out" 2>&1; then
  cat "$TEST_HOME/uv-list-fail.out" >&2
  fail 'MarkItDown list失敗を更新成功扱いした'
fi
grep -q '^FAILED: MarkItDown uv tool list$' "$TEST_HOME/.local/state/agents-update/agents-update.log" \
  || fail 'uv tool list失敗を製品名付きで記録しない'
if grep -q '^uv-list-fail:tool \(install\|upgrade\) markitdown$' "$TEST_HOME/uv-calls.log"; then
  fail 'uv tool list失敗後にMarkItDownを更新している'
fi

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=uv-fail \
  UV_FAIL_PACKAGE='markitdown' \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/uv-fail.out" 2>&1; then
  fail 'uv tool upgrade 失敗を成功扱いした'
fi
[ "$(grep -c '^uv-fail:' "$TEST_HOME/npm-calls.log")" -eq "$expected_npm_packages" ] \
  || fail 'uv tool upgrade 失敗時に npm の残件を更新しなかった'
[ "$(grep -c '^uv-fail:tool upgrade markitdown$' "$TEST_HOME/uv-calls.log")" -eq 1 ] \
  || fail 'uv tool upgrade を実行していない'
grep -q '^FAILED: MarkItDown uv tool upgrade$' "$TEST_HOME/.local/state/agents-update/agents-update.log" \
  || fail 'uv 失敗した package 名を log に残さない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=report-fail \
  REPORT_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/report-fail.out" 2>&1; then
  fail 'factory reporter 失敗を成功扱いした'
fi
[ "$(grep -c '^report-fail:' "$TEST_HOME/npm-calls.log")" -eq "$expected_npm_packages" ] \
  || fail 'reporter 失敗の試験で更新処理を省略した'
grep -q '^agents-update result: update=success report=failed$' "$TEST_HOME/report-fail.out" \
  || fail '更新成功とreport失敗を区別していない'
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  if(Object.values(v.products).some((r)=>r.post_gate_status!=="failed"))process.exit(1)
' "$TEST_HOME/.local/state/agents-update/toolchain-ledger.json" \
  || fail 'report失敗を3基盤CLIのpost-gate台帳へ反映していない'

cat > "$TEST_HOME/base-bin/failing-ledger-helper.mjs" <<'EOF'
import { readFileSync, writeFileSync } from 'node:fs';
const path = `${process.env.HOME}/ledger-helper-count`;
let count = 0;
try { count = Number(readFileSync(path, 'utf8')); } catch {}
count += 1; writeFileSync(path, String(count));
if (count > 3) process.exit(42);
EOF
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  TOOLCHAIN_LEDGER_HELPER="$TEST_HOME/base-bin/failing-ledger-helper.mjs" \
  RUN_ID=ledger-fail \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/ledger-fail.out" 2>&1; then
  fail '最終台帳record失敗を成功扱いした'
fi
[ "$(grep -c '^ledger-fail:' "$TEST_HOME/reporter-calls.log")" -eq 1 ] \
  || fail '最終台帳record失敗後にfinalizeを呼んだ'
grep -q '最終台帳を確定できないため送信しません' "$TEST_HOME/ledger-fail.out" \
  || fail '最終台帳record失敗の送信停止理由を名指ししない'

if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$EMPTY_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" \
  FACTORY_REPORTER_CONFIG="$EMPTY_HOME/factory-reporter.json" \
  RUN_ID=npm-missing \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$EMPTY_HOME/out.log" 2>&1; then
  fail 'npm / NVM 不在を成功扱いした'
fi
grep -q '^FAILED: npm が PATH にない' "$EMPTY_HOME/out.log" \
  || fail 'npm 不在の原因を名指ししない'
[ "$(grep -c '^npm-missing:' "$EMPTY_HOME/reporter-calls.log")" -eq 2 ] \
  || fail 'npm / NVM 不在でも factory reporter を実行しなかった'
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  if(v.records.npm?.status!=="open"||Object.keys(v.records).some((step)=>step.startsWith("package.")))process.exit(1)
' "$EMPTY_HOME/.local/state/dotagents/update-failures.json" \
  || fail 'npm 不在を失敗した手順として記録していない、または動かしていないpackageの手順を記録した'

# 定期更新の失敗は、手順の名前だけを記録する。既定では送信しない。次の回で成功した手順は解決済みになる。
FAILURE_STATE="$TEST_HOME/failure-state"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$FAILURE_STATE" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=step-fail JEV_SETUP_FAIL=1 SCHEDULER_FAIL=17 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/step-fail.out" 2>&1; then
  fail '手順の失敗を成功扱いした'
fi
grep -q '^agents-update result: update=failed report=failed$' "$TEST_HOME/step-fail.out" \
  || fail '手順の失敗を更新の結果へ反映していない'
grep -q '"failed_steps":\["jev","factory-report"\].*"reporting":"disabled","outcome":"not_sent"' "$TEST_HOME/step-fail.out" \
  || fail '失敗した手順の名前を記録の道具へ渡していない、または既定で送信した'
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  const open=Object.keys(v.records).filter((step)=>v.records[step].status==="open").sort();
  if(open.join()!=="factory-report,jev"||v.records.jev.occurrence_count!==1)process.exit(1)
' "$FAILURE_STATE/dotagents/update-failures.json" \
  || fail '失敗した手順だけを未解決として記録していない'
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$FAILURE_STATE" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=step-recover \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/step-recover.out" 2>&1; then
  cat "$TEST_HOME/step-recover.out" >&2
  fail '失敗の記録が残る端末で、次の成功した更新が失敗した'
fi
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  if(Object.values(v.records).some((r)=>r.status!=="resolved")||Object.keys(v.records).sort().join()!=="factory-report,jev")process.exit(1)
' "$FAILURE_STATE/dotagents/update-failures.json" \
  || fail '次の回で成功した手順を解決済みにしていない'

# BugHubへ届かなかっただけの回は、reportが送信待ちに残り次の毎時の実行が送り直す。手順の失敗にも成功にも数えない。
DEFERRED_STATE="$TEST_HOME/deferred-state"
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$DEFERRED_STATE" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=report-defect REPORT_FAIL=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/report-defect.out" 2>&1; then
  fail 'reportの準備の失敗を成功扱いした'
fi
if env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$DEFERRED_STATE" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=report-unreachable REPORT_UNREACHABLE=1 \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/report-unreachable.out" 2>&1; then
  fail 'BugHubへ届かなかった回を成功扱いした'
fi
grep -q '^agents-update result: update=success report=failed$' "$TEST_HOME/report-unreachable.out" \
  || fail 'BugHubへ届かなかった事を更新の結果へ残していない'
grep -q '"failed_steps":\[\],"open_steps":\["factory-report"\]' "$TEST_HOME/report-unreachable.out" \
  || fail 'BugHubへ届かなかっただけの回を、手順の失敗として数えた、または未解決の記録を解決済みにした'
node -e '
  const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  const r=v.records["factory-report"];
  if(Object.keys(v.records).join()!=="factory-report"||r.status!=="open"||r.occurrence_count!==1||r.severity!=="warn")process.exit(1)
' "$DEFERRED_STATE/dotagents/update-failures.json" \
  || fail 'BugHubへ届かなかっただけの回が、reportの準備の失敗の記録を書き換えた'

# 失敗が続いた事だけではhighにしない。再試行でも直らず、その手順が担う製品を起動できない事をこの回のreportで確かめた時だけhighにする。
# 確かめたhighは、新しい観測が無い回では保持し、起動できる事を正に観測した回だけ評価し直す。
STOPPED_STATE="$TEST_HOME/stopped-state"
STOPPED_REPORT="$TEST_HOME/stopped-report.json"
severity_of_jev() {
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).records.jev;process.stdout.write([r.status,r.severity,r.occurrence_count].join(":"))' \
    "$STOPPED_STATE/dotagents/update-failures.json"
}
run_jev_failure() {
  env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$STOPPED_STATE" \
    AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
    FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
    RUN_ID="$1" JEV_SETUP_FAIL=1 REPORT_OUTPUT="$2" \
    /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/$1.out" 2>&1
}
write_jev_report() {
  node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({observed_at:new Date().toISOString(),products:{"jev-ultrafast":JSON.parse(process.argv[2]),"agent-desktop":{presence_status:"not_applicable",checks:[]}}}))' "$STOPPED_REPORT" "$1"
}
JEV_LAUNCHABLE='{"presence_status":"installed","installed_version":"1.0.0","checks":[{"check_id":"installation","status":"pass"}]}'
JEV_MISSING='{"presence_status":"missing","checks":[{"check_id":"installation","status":"unverified","reason_code":"version_unavailable"}]}'
write_jev_report "$JEV_LAUNCHABLE"
if run_jev_failure jev-working-1 "$STOPPED_REPORT"; then fail '手順の失敗を成功扱いした'; fi
if run_jev_failure jev-working-2 "$STOPPED_REPORT"; then fail '手順の失敗を成功扱いした'; fi
[ "$(severity_of_jev)" = 'open:warn:2' ] || fail '製品を起動できるのに、失敗が続いた事だけで重大度を上げた'
write_jev_report "$JEV_MISSING"
if run_jev_failure jev-stopped "$STOPPED_REPORT"; then fail '手順の失敗を成功扱いした'; fi
[ "$(severity_of_jev)" = 'open:high:3' ] || fail '再試行でも直らず製品を起動できない事を確かめた回を、highにしていない'
if run_jev_failure jev-no-report ''; then fail '手順の失敗を成功扱いした'; fi
[ "$(severity_of_jev)" = 'open:high:4' ] || fail '確かめたhighを、この回のreportが無いだけで下げた'
write_jev_report "$JEV_LAUNCHABLE"
if run_jev_failure jev-relaunched "$STOPPED_REPORT"; then fail '手順の失敗を成功扱いした'; fi
[ "$(severity_of_jev)" = 'open:warn:5' ] || fail '製品を起動できる事を確かめた回に、評価し直していない'

# 記録の道具が失敗しても、更新の結果は変えない。
if ! env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" XDG_STATE_HOME="$FAILURE_STATE" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  UPDATE_FAILURE_REPORT_HELPER="$TEST_HOME/base-bin/failing-ledger-helper.mjs" \
  RUN_ID=helper-fail \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/helper-fail.out" 2>&1; then
  cat "$TEST_HOME/helper-fail.out" >&2
  fail '記録の道具の失敗で、成功した更新を失敗扱いした'
fi
grep -q '^WARN: 定期更新の失敗を記録または報告できない$' "$TEST_HOME/helper-fail.out" \
  || fail '記録の道具の失敗をlogへ残していない'
grep -q '^agents-update result: update=success report=success$' "$TEST_HOME/helper-fail.out" \
  || fail '記録の道具の失敗で更新の結果が変わった'

# managed-v1が存在すれば、破損pointerでもCaveatのnpm/initを呼ばず他製品を更新する。
mkdir -p "$TEST_HOME/.caveat-deploy/managed-v1"
printf 'broken pointer\n' > "$TEST_HOME/.caveat-deploy/managed-v1/active.json"
env -i DOTAGENTS_SOURCE_UPDATED=1 HOME="$TEST_HOME" PATH="$TEST_HOME/base-bin" \
  AGENTS_UPDATE_PATH_PREFIX="$TEST_HOME/no-system-bin" \
  FACTORY_REPORTER_RUNNER="$REPORTER" FACTORY_REPORTER_CONFIG="$REPORTER_CONFIG" \
  RUN_ID=caveat-managed \
  /bin/bash "$ROOT/bin/agents-update.sh" >"$TEST_HOME/caveat-managed.out" 2>&1 \
  || fail 'managed Caveatを除いた通常更新が失敗した'
if grep -Fq 'caveat-managed:install -g caveat-cli@latest' "$TEST_HOME/npm-calls.log" \
  || grep -Fq 'caveat-managed:setup:caveat:' "$TEST_HOME/update-events.log"; then
  fail 'managed Caveatのnpm install/initを実行した'
fi
grep -Fq 'normal:install -g caveat-cli@latest' "$TEST_HOME/npm-calls.log" \
  || fail 'root不在のCaveat npm導入を省いた'
grep -Fq 'normal:setup:caveat:init --sync --yes' "$TEST_HOME/update-events.log" \
  || fail 'root不在のCaveat initを省いた'
grep -Fq 'caveat-managed:install -g pnpm@latest' "$TEST_HOME/npm-calls.log" \
  || fail '他製品のnpm更新を省いた'
grep -Fq 'caveat-managed:setup:lattice:setup --host all --json' "$TEST_HOME/update-events.log" \
  || fail '他製品の公開setupを省いた'
grep -Fq 'SKIPPED: Caveat npm install/init (update owner: managed-v1)' "$TEST_HOME/caveat-managed.out" \
  || fail 'Caveat除外の理由を記録していない'

echo 'agents-update cron env: OK'
