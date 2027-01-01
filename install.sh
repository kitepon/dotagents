#!/usr/bin/env bash
# Symlink dotagents entries into ~/.claude/{skills,commands}, a selected Codex skill surface, ~/.grok/rules, and ~/.cursor/rules.
# Idempotent: links that already point to this checkout are left alone, other symlinks are overwritten,
# unrelated files are never removed. Callers: the OS setup entrypoints and the daily bin/agents-update.sh.
set -euo pipefail

profile=official
profile_set=false
usage() {
  cat <<'EOF'
使い方: ./install.sh [--profile official|legacy]

Codex skill 配布先:
  official  ~/.agents/skills （既定）
  legacy    ~/.codex/skills
EOF
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --profile)
      [ "$#" -ge 2 ] || { echo 'FAIL: --profile には official または legacy が必要' >&2; exit 2; }
      [ "$profile_set" = false ] || { echo 'FAIL: --profile を重複指定できない' >&2; exit 2; }
      profile="$2"; profile_set=true; shift 2 ;;
    --profile=*)
      [ "$profile_set" = false ] || { echo 'FAIL: --profile を重複指定できない' >&2; exit 2; }
      profile="${1#--profile=}"; profile_set=true; shift ;;
    *) echo "FAIL: 不明な引数: $1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$profile" in official|legacy) ;; *) echo "FAIL: 不正な profile: $profile" >&2; exit 2 ;; esac

# MSYS/Git Bash（Windows native）: 無指定だと ln -s が実コピーになり正本化が静かに不成立する。
# 開発者モード ON 前提で本物の symlink を強制（非対応なら ln が失敗して止まる＝静かなコピーへ逃げない）。
case "$(uname -s)" in MINGW*|MSYS*) export MSYS=winsymlinks:nativestrict ;; esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "Codex skill profile: $profile"

link_one() {
  local src="$1" dst="$2"
  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    echo "SKIP (real file exists — 退避しないと本リポ版が使われない): $dst" >&2
    return 0
  fi
  # 正しいlinkは張り替えない（稼働中のagentがhookを呼ぶ瞬間にlinkが消える）。
  if [ -L "$dst" ]; then
    local target; target="$(readlink "$dst")"
    [ "${target%/}" != "${src%/}" ] || return 0
  fi
  ln -sfn "$src" "$dst"
  echo "linked: $dst -> $src"
}

remove_retired_link() {
  local path="$1" actual_target expected_target
  shift
  [ -L "$path" ] || return 0
  actual_target="$(readlink "$path")"
  for expected_target in "$@"; do
    if [ "$actual_target" = "$expected_target" ]; then
      rm "$path"
      echo "removed retired link: $path"
      return 0
    fi
  done
}

# 廃止済みの dotagents 所有入口だけを除去する。実ファイルや別所有者の
# symlink は触らず、旧 official / legacy の双方に残る dangling link を防ぐ。
remove_retired_link "$HOME/.claude/skills/audit-gauntlet" \
  "$HERE/claude/skills/audit-gauntlet" "$HOME/Developer/dotagent/claude/skills/audit-gauntlet"
remove_retired_link "$HOME/.claude/commands/audit-gauntlet.md" \
  "$HERE/claude/commands/audit-gauntlet.md" "$HOME/Developer/dotagent/claude/commands/audit-gauntlet.md"
remove_retired_link "$HOME/.agents/skills/audit-gauntlet" \
  "$HERE/codex/skills/audit-gauntlet" "$HOME/Developer/dotagent/codex/skills/audit-gauntlet"
remove_retired_link "$HOME/.codex/skills/audit-gauntlet" \
  "$HERE/codex/skills/audit-gauntlet" "$HOME/Developer/dotagent/codex/skills/audit-gauntlet"
# 廃止したorchestrate skill。委譲の判断はAIに任せ、モデル選定は02 runbookとJevが担う。
remove_retired_link "$HOME/.claude/skills/orchestrate" \
  "$HERE/claude/skills/orchestrate" "$HOME/Developer/dotagent/claude/skills/orchestrate"
remove_retired_link "$HOME/.agents/skills/orchestrate" \
  "$HERE/codex/skills/orchestrate" "$HOME/Developer/dotagent/codex/skills/orchestrate"
remove_retired_link "$HOME/.codex/skills/orchestrate" \
  "$HERE/codex/skills/orchestrate" "$HOME/Developer/dotagent/codex/skills/orchestrate"
remove_retired_link "$HOME/.grok/skills/orchestrate" \
  "$HERE/grok/skills/orchestrate" "$HOME/Developer/dotagent/grok/skills/orchestrate"
remove_retired_link "$HOME/.cursor/skills/orchestrate" \
  "$HERE/cursor/skills/orchestrate" "$HOME/Developer/dotagent/cursor/skills/orchestrate"
# 廃止したgpt-connector skill（2026-11-18 オーナー裁定で製品ごと廃止）。
remove_retired_link "$HOME/.claude/skills/gpt-connector" \
  "$HERE/claude/skills/gpt-connector" "$HOME/Developer/dotagent/claude/skills/gpt-connector"
remove_retired_link "$HOME/.agents/skills/gpt-connector" \
  "$HERE/codex/skills/gpt-connector" "$HOME/Developer/dotagent/codex/skills/gpt-connector"
remove_retired_link "$HOME/.codex/skills/gpt-connector" \
  "$HERE/codex/skills/gpt-connector" "$HOME/Developer/dotagent/codex/skills/gpt-connector"
remove_retired_link "$HOME/.grok/skills/gpt-connector" \
  "$HERE/grok/skills/gpt-connector" "$HOME/Developer/dotagent/grok/skills/gpt-connector"
remove_retired_link "$HOME/.cursor/skills/gpt-connector" \
  "$HERE/cursor/skills/gpt-connector" "$HOME/Developer/dotagent/cursor/skills/gpt-connector"

# Claude
mkdir -p "$HOME/.claude/skills" "$HOME/.claude/commands" "$HOME/.claude/agents"
# global CLAUDE.md (canonical copy lives in this repo; terminals must remove any
# pre-existing real file first — link_one SKIPs real files by design)
if [ -e "$HERE/claude/CLAUDE.md" ]; then
  link_one "$HERE/claude/CLAUDE.md" "$HOME/.claude/CLAUDE.md"
fi
if [ -d "$HERE/shared/runbooks" ]; then
  link_one "$HERE/shared/runbooks" "$HOME/.claude/runbooks"
fi
for d in "$HERE/claude/skills"/*/; do
  [ -d "$d" ] || continue
  link_one "${d%/}" "$HOME/.claude/skills/$(basename "$d")"
done
for f in "$HERE/claude/commands"/*.md; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.claude/commands/$(basename "$f")"
done
for f in "$HERE/claude/agents"/*.md; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.claude/agents/$(basename "$f")"
done

# Codex（skill 面は profile ごとに一方だけへ配布）
mkdir -p "$HOME/.codex/rules"
if [ "$profile" = official ]; then
  codex_skills_dir="$HOME/.agents/skills"
else
  codex_skills_dir="$HOME/.codex/skills"
fi
mkdir -p "$codex_skills_dir"
if [ -e "$HERE/codex/AGENTS.md" ]; then
  link_one "$HERE/codex/AGENTS.md" "$HOME/.codex/AGENTS.md"
fi
if [ -d "$HERE/shared/runbooks" ]; then
  link_one "$HERE/shared/runbooks" "$HOME/.codex/runbooks"
fi
for d in "$HERE/codex/skills"/*/; do
  [ -d "$d" ] || continue
  link_one "${d%/}" "$codex_skills_dir/$(basename "$d")"
done
for f in "$HERE/codex/rules"/*; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.codex/rules/$(basename "$f")"
done
# 廃止した固定roleの配布リンクだけを回収する。
for role in implementer refuter sorter; do
  remove_retired_link "$HOME/.codex/agents/$role.toml" \
    "$HERE/codex/agents/$role.toml" "$HOME/Developer/dotagent/codex/agents/$role.toml"
done
remove_retired_link "$HOME/.local/bin/verify-codex-agent-routing" \
  "$HERE/bin/verify-codex-agent-routing.sh" "$HOME/Developer/dotagent/bin/verify-codex-agent-routing.sh"

# Grok（憲法・runbook・skill・agent・hook）
mkdir -p "$HOME/.grok/rules" "$HOME/.grok/skills" "$HOME/.grok/agents" "$HOME/.grok/hooks"
if [ -e "$HERE/grok/AGENTS.md" ]; then
  link_one "$HERE/grok/AGENTS.md" "$HOME/.grok/rules/AGENTS.md"
fi
if [ -d "$HERE/shared/runbooks" ]; then
  link_one "$HERE/shared/runbooks" "$HOME/.grok/runbooks"
fi
for d in "$HERE/grok/skills"/*/; do
  [ -d "$d" ] || continue
  link_one "${d%/}" "$HOME/.grok/skills/$(basename "$d")"
done
for f in "$HERE/grok/agents"/*.md; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.grok/agents/$(basename "$f")"
done
for f in "$HERE/grok/hooks"/*.json; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.grok/hooks/$(basename "$f")"
done

# Cursor（憲法は native rules の factory.mdc のみ。AGENTS.md は生成物として保持し ~/.cursor へは置かない）
mkdir -p "$HOME/.cursor/rules" "$HOME/.cursor/skills" "$HOME/.cursor/agents"
if [ -e "$HERE/cursor/rules/factory.mdc" ]; then
  link_one "$HERE/cursor/rules/factory.mdc" "$HOME/.cursor/rules/factory.mdc"
  # Desktop 3.17.8 の getGlobalRules は workspace 内 .cursor/rules だけ always-apply する。
  # 同一正本の overlay。窓への --add はしない（last-active を誤る）。
  mkdir -p "$HOME/.cursor/factory-constitution/.cursor/rules"
  link_one "$HERE/cursor/rules/factory.mdc" "$HOME/.cursor/factory-constitution/.cursor/rules/factory.mdc"
fi
if [ -d "$HERE/shared/runbooks" ]; then
  link_one "$HERE/shared/runbooks" "$HOME/.cursor/runbooks"
fi
for d in "$HERE/cursor/skills"/*/; do
  [ -d "$d" ] || continue
  link_one "${d%/}" "$HOME/.cursor/skills/$(basename "$d")"
done
for f in "$HERE/cursor/agents"/*.md; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.cursor/agents/$(basename "$f")"
done

# Caveatの状態はsymlink配布しない。host別一撃展開はCaveat READMEが定める
# 製品setup入口を一度だけ呼び、dotagentsは内部path・remote・認証を判定しない。
if [ -d "$HERE/caveat" ]; then
  echo "NOTE: dotagents/caveat is retired and is not a Caveat state source." >&2
  echo "      Caveat product setup owns current state; see https://github.com/kitepon/Caveat#readme." >&2
fi

# bin scripts (extension dropped at the destination, e.g. agents-update.sh -> agents-update)
mkdir -p "$HOME/.local/bin"
remove_retired_link \
  "$HOME/.local/bin/windows-native-product-smoke" \
  "$HERE/bin/windows-native-product-smoke.mjs" \
  "$HOME/Developer/dotagent/bin/windows-native-product-smoke.mjs"
remove_retired_link \
  "$HOME/.local/bin/render-current-docs" \
  "$HERE/bin/render-current-docs.mjs" \
  "$HOME/Developer/dotagent/bin/render-current-docs.mjs"
remove_retired_link \
  "$HOME/.local/bin/apply-observer-hook-config" \
  "$HERE/bin/apply-observer-hook-config.sh" \
  "$HOME/Developer/dotagent/bin/apply-observer-hook-config.sh"
remove_retired_link \
  "$HOME/.local/bin/verify-observer-package" \
  "$HERE/bin/verify-observer-package.sh" \
  "$HOME/Developer/dotagent/bin/verify-observer-package.sh"
remove_retired_link \
  "$HOME/.local/bin/configure-windows-wsl-ssh" \
  "$HERE/bin/configure-windows-wsl-ssh.sh" \
  "$HOME/Developer/dotagent/bin/configure-windows-wsl-ssh.sh"
remove_retired_link \
  "$HOME/.local/bin/update-grok-community-overlay" \
  "$HERE/bin/update-grok-community-overlay.sh" \
  "$HOME/Developer/dotagent/bin/update-grok-community-overlay.sh"
# 廃止した呼びかけ・強制hookとorchestrate用CLI。settings側のhook登録は apply-*-config が外す。
for retired_hook in \
  boundary-gate-hook codex-callout-hook codex-lattice-gantt-hook \
  cursor-delegation-gate-hook cursor-lattice-gantt-hook cursor-orchestrate-advisory-hook cursor-todo-gate-hook \
  delegation-gate-hook grok-delegation-gate-hook grok-lattice-gantt-hook grok-onset-gate-hook \
  grok-orchestrate-advisory-hook grok-plan-gate-hook grok-todo-gate-hook \
  lattice-gantt-hook onset-gate-hook orchestrate-advisory-hook plan-gate-hook todo-gate-hook \
  orchestrate-run render-orchestrate-skill-references; do
  remove_retired_link \
    "$HOME/.local/bin/$retired_hook" \
    "$HERE/bin/$retired_hook.sh" "$HERE/bin/$retired_hook.mjs" \
    "$HOME/Developer/dotagent/bin/$retired_hook.sh" "$HOME/Developer/dotagent/bin/$retired_hook.mjs"
done
for f in "$HERE/bin"/*.sh; do
  [ -e "$f" ] || continue
  link_one "$f" "$HOME/.local/bin/$(basename "$f" .sh)"
done
for f in "$HERE/bin"/*.mjs; do
  [ -e "$f" ] || continue
  [ "$(basename "$f")" != render-current-docs.mjs ] || continue
  link_one "$f" "$HOME/.local/bin/$(basename "$f" .mjs)"
done

echo "done."
