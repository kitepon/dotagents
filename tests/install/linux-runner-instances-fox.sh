#!/usr/bin/env bash
# fox-linux host apply against stubs (nothing touches the host). Contract: docs/feature-map/runner-capacity.md "Second Linux seat".
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
mkdir "$fixture/bin"
cat >"$fixture/bin/sudo" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$calls"
case "$*" in
  *' -H sudo -n true') exit 1 ;;
  *'cat '*'/.runner') printf '{"agentName":"factory-linux-fox-u"}' ;;
  *'test -f '*'/.runner') [ -z "${unregistered:-}" ] || case "$*" in *"$unregistered/.runner") exit 1 ;; esac ;;
  '-n tee '*) cat >"$fixture/${3##*/}" ;;
esac
STUB
printf '#!/bin/sh\necho factory-runner\n' >"$fixture/bin/id"
printf '#!/bin/sh\nexit 1\n' >"$fixture/bin/pgrep"
printf '#!/bin/sh\nexit 0\n' >"$fixture/bin/sleep"
printf '#!/bin/sh\nexit 0\n' >"$fixture/bin/systemctl"
printf '#!/bin/sh\necho "FAIL: gh called" >&2; exit 9\n' >"$fixture/bin/gh"
chmod +x "$fixture"/bin/*
export fixture calls="$fixture/calls"
apply() { PATH="$fixture/bin:$PATH" bash "$ROOT/bin/linux-factory-runner-instances.sh" >"$fixture/out" 2>&1; }

apply || { cat "$fixture/out" >&2; exit 1; }
grep -Fq '"label":"fox-linux"' "$fixture/factory-runner-scaler.json"
grep -Fxq 'CPUWeight=30' "$fixture/factory-runner-scaler.service"
[ -s "$fixture/fox-docker-gc.service" ] && [ -s "$fixture/fox-docker-gc.timer" ]
grep -Fxq -- '-n systemctl restart fox-docker-gc.timer' "$calls"
grep -Eq 'WSL VM (matches|differs from) \.wslconfig' "$fixture/out"
# Listeners of an older scaler run without --once and would never leave: recycled before the scaler restarts.
recycle=$(grep -nFx -- '-n pkill -INT -u factory-runner -x Runner.Listener' "$calls" | cut -d: -f1)
restart=$(grep -nFx -- '-n systemctl restart factory-runner-scaler.service' "$calls" | cut -d: -f1)
[ "$recycle" -lt "$restart" ] || { echo 'FAIL: listeners not recycled before the scaler restart' >&2; exit 1; }
if grep -Eq 'config\.sh|factory-runner-profile\.json' "$calls"; then echo 'FAIL: fox apply registered or wrote a profile' >&2; exit 1; fi

: >"$calls"
rc=0; unregistered=/home/factory-runner/actions-runner-3 apply || rc=$?
[ "$rc" -eq 2 ] || { echo "FAIL: unregistered root: exit $rc" >&2; exit 1; }
if grep -Eq -- '-n (install|tee|systemctl)' "$calls"; then echo 'FAIL: changed something before refusing' >&2; exit 1; fi
if grep -Fq 'job-completed' "$calls"; then echo 'FAIL: fox apply installed the workstation job-end hook' >&2; exit 1; fi
echo 'linux-runner-instances-fox: OK'
