#!/usr/bin/env bash
# Linux job-completed hook and its wiring. Contract: docs/feature-map/runner-capacity.md "Job-end workspace cleanup".
set -euo pipefail
[ "$(uname -s)" = Linux ] || { echo 'linux-runner-job-completed: skipped (Linux only)'; exit 0; }
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(realpath "$(mktemp -d)")"
trap 'chmod -R u+w "$fixture"; rm -rf "$fixture"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
sed "s#^base=/home/factory-runner\$#base=$fixture#" "$ROOT/lib/factory/linux-runner-job-completed.sh" >"$fixture/hook.sh"
# The runner's own command line for a .sh hook.
hook() { GITHUB_WORKSPACE="$1" bash --noprofile --norc -e -o pipefail "${2:-$fixture/hook.sh}"; }
ws="$fixture/actions-runner/_work/r/r"
other="$fixture/actions-runner-2/_work/b/b"
outside="$fixture/outside"
fill() { mkdir -p "$ws/.git/objects/pack" "$ws/src/ro" "$other" "$outside"; touch "$ws/.env" "$ws/src/ro/f" "$other/keep"; chmod 500 "$ws/src/ro" "$outside"; }

fill
ln -s "$outside" "$ws/link"
hook "$ws"
[ "$(ls -A "$ws")" = .git ] || fail 'workspace does not hold only .git'
[ "$(stat -c %a "$outside")" = 500 ] || fail 'chmod followed a symlink out of the workspace'
[ -e "$other/keep" ] || fail 'another slot was touched'

fill
for i in $(seq 11); do touch "$ws/.git/objects/pack/$i.pack"; done
hook "$ws" >/dev/null
[ -d "$ws" ] && [ -z "$(ls -A "$ws")" ] || fail '11 packs: .git stays'

# A .git that is a symlink goes; its target stays.
mkdir "$outside.git" && touch "$outside.git/x" && ln -s "$outside.git" "$ws/.git"
hook "$ws"
[ -z "$(ls -A "$ws")" ] && [ -e "$outside.git/x" ] || fail 'symlinked .git'

# A workspace that resolves elsewhere, or lies outside the pattern: nothing removed, still exit 0.
mkdir -p "$fixture/actions-runner/_work/l"
ln -s "$other" "$fixture/actions-runner/_work/l/l"
for bad in "$fixture/actions-runner/_work/l/l" "$outside.git" "$fixture/actions-runner/_work/r/.." ''; do
  hook "$bad" | grep -F 'nothing removed' >/dev/null || fail "accepted: $bad"
done
[ -e "$other/keep" ] && [ -e "$outside.git/x" ] || fail 'refused path was touched'

# An entry that cannot be removed: warning, exit 0.
fill
mkdir "$fixture/bin"
printf '#!/bin/sh\nexit 1\n' >"$fixture/bin/rm"
chmod +x "$fixture/bin/rm"
sed "s#^PATH=/usr/bin:/bin .*#PATH=$fixture/bin:/usr/bin:/bin#" "$fixture/hook.sh" >"$fixture/hook-rm.sh"
hook "$ws" "$fixture/hook-rm.sh" | grep -F 'could not be removed' >/dev/null || fail 'failed removal'

# Wiring: every root's .env names the hook once and keeps its other lines; a rerun changes nothing.
awk '/^# Job-end hook/ { on=1 } /^# end job-end hook/ { on=0 } on' "$ROOT/bin/linux-factory-runner-instances.sh" >"$fixture/wire.sh"
grep -Fq linux-runner-job-completed.sh "$fixture/wire.sh" || fail 'wiring block not found'
mkdir "$fixture/root"
printf 'DOCKER_HOST=x\nACTIONS_RUNNER_HOOK_JOB_COMPLETED=/old\n' >"$fixture/root/.env"
# The extracted block reads these.
# shellcheck disable=SC2034,SC1091,SC2329
(
  sudo() { shift; if [ "$1" = -u ]; then shift 2; "$@"; fi; }
  registers=1 RUNNER_USER=factory-runner instances=("n"$'\t'"$fixture/root")
  . "$fixture/wire.sh"
  . "$fixture/wire.sh"
)
printf 'DOCKER_HOST=x\nACTIONS_RUNNER_HOOK_JOB_COMPLETED=/usr/local/libexec/dotagents/factory-runner-job-completed.sh\n' | cmp - "$fixture/root/.env" || fail '.env wiring'
echo 'linux-runner-job-completed: OK'
