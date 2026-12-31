#!/usr/bin/env bash
# The workstation swap: a /tmp that outlives the scaler and daemon units. Contract: docs/feature-map/runner-capacity.md "Scaler unit /tmp".
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
awk '/^# 4\. Swap/ { on=1 } /^# 5\. Profile/ { on=0 } on' "$ROOT/bin/linux-factory-runner-instances.sh" >"$fixture/swap.sh"
grep -Fq private-tmp.conf "$fixture/swap.sh" || fail 'swap block not found'
mkdir "$fixture/units"
touch "$fixture/units/factory-runner-dockerd.service"

# The extracted block reads these names and calls these stubs.
# shellcheck disable=SC1091,SC2034,SC2154,SC2329
# run <rendered> <worker running 0|1> <surviving pid or empty>
run() {
  : >"$fixture/calls"
  (
    set -euo pipefail
    sudo() { shift; echo "$*" >>"$fixture/calls"; case "$1" in tee) cat >"$fixture/${2##*/}" ;; esac; }
    pgrep() { case "$4" in Runner.Worker) [ "$worker" = 1 ] ;; *) [ -n "$survivor" ] && echo "$survivor" ;; esac; }
    sleep() { :; }
    rendered=$1 worker=$2 survivor=$3 RUNNER_USER=factory-runner UNITS="$fixture/units" SERVICE=factory-runner-scaler.service instances=()
    . "$fixture/swap.sh"
    echo "survivors=$survivors" >>"$fixture/calls"
  ) >/dev/null
}
line() { grep -nF -- "$1" "$fixture/calls" | head -n 1 | cut -d: -f1; }

run 0 0 ''
previous=0
for step in 'systemd-tmpfiles --create' 'factory-runner-scaler.service.d/private-tmp.conf' 'daemon-reload' 'stop factory-runner-scaler.service' \
  'pkill -INT' 'restart factory-runner-dockerd.service' 'restart factory-runner-scaler.service'; do
  at=$(line "$step")
  [ -n "$at" ] && [ "$at" -gt "$previous" ] || fail "order: $step"
  previous=$at
done
grep -Fxq 'PrivateTmp=no' "$fixture/private-tmp.conf" || fail 'drop-in'
grep -Fq "tee $fixture/units/factory-runner-dockerd.service.d/private-tmp.conf" "$fixture/calls" || fail 'daemon drop-in'
grep -Fxq 'd /var/lib/factory-runner-tmp/tmp 1777 root root 1d' "$fixture/factory-runner-tmp.conf" || fail 'tmpfiles'

rc=0; run 0 1 '' || rc=$?
[ "$rc" = 3 ] && [ ! -s "$fixture/calls" ] || fail "a running job: exit $rc or something was changed"

run 0 0 4242
grep -Fxq 'survivors=4242' "$fixture/calls" || fail 'survivor not reported'
grep -Fq 'restart factory-runner-scaler.service' "$fixture/calls" || fail 'scaler left down'

run 1 0 ''
! grep -Eq 'private-tmp|tmpfiles|stop factory-runner-scaler|dockerd' "$fixture/calls" || fail 'fox-linux was changed'
echo 'linux-runner-scaler-tmp: OK'
