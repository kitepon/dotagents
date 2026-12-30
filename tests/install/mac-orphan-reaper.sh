#!/bin/bash
# Mac orphan reaper against stub ps/pgrep/xcrun/kill (no real process is signalled), and its wiring in the Mac apply.
# Contract: docs/feature-map/runner-capacity.md.
# shellcheck disable=SC2016 # grepが探す文字列は$SRC・$REAPERを展開させない
set -euo pipefail
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
U=factory-runner
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$ROOT/lib/factory/mac-orphan-reaper.sh"
apply="$ROOT/bin/mac-factory-runner-pool.sh"
grep -Fq 'install -o root -g wheel -m 755 "$SRC/lib/factory/mac-orphan-reaper.sh" "$REAPER"' "$apply"
for key in STARTED COMPLETED; do grep -Fq "<key>ACTIONS_RUNNER_HOOK_JOB_$key</key><string>\$REAPER</string>" "$apply"; done
# $PPID inside the stub is the reaper subshell; its chain up to the reaper itself is added by the stub.
printf '#!/bin/bash\necho factory-runner\n' >"$T/id"
chmod +x "$T/id"
cat >"$T/ps" <<EOF
#!/bin/bash
echo "\$@" >>$T/ps.log
[ "\$1" = -o ] && { echo 500; exit; }
cat $T/rows
[ -f $T/self ] && { read s <$T/self; echo " \$s 52 500 $U /bin/bash hook"; }
EOF
cat >"$T/rows" <<L
 10 1 500 $U npm run test
 11 10 500 $U node x
 20 1 20 $U tmux -u -S /tmp/s
 21 20 21 $U sh -c cat
 22 1 22 $U /opt/homebrew/bin/tmux -S /tmp/t
 30 1 29 $U /bin/sh -i
 35 1 35 $U /Library/iOS 1.simruntime/sbin/launchd_sim /x
 36 35 35 $U simdaemon
 40 1 40 $U /usr/sbin/distnoted agent
 41 1 41 $U /bin/sh -c sleep
 50 1 50 $U node /usr/local/libexec/dotagents/factory-runner-scaler.mjs
 51 1 500 $U /r/bin/Runner.Listener run
 52 51 500 $U /r/bin/Runner.Worker spawnclient
 60 1 60 someoneelse tmux
 80 1 499 $U node leftover-of-an-earlier-listener
 81 80 499 $U node child
 82 1 498 someoneelse node x
L
printf '#!/bin/bash\nexit 0\n' >"$T/pgrep"
printf '#!/bin/bash\necho "$@" >>%s/xcrun.log\n' "$T" >"$T/xcrun"
printf '#!/bin/bash\necho "$@" >>%s/kill.log\nexit 1\n' "$T" >"$T/kill"
printf '#!/bin/bash\nexec /bin/sleep 0.2\n' >"$T/sleep"
chmod +x "$T/ps" "$T/pgrep" "$T/xcrun" "$T/kill" "$T/sleep"
run() {
  rm -f "$T/kill.log" "$T/xcrun.log"
  HOME=$T PATH="$T:$PATH" bash -c 'echo $$ >"$1/self"; exec bash --noprofile --norc -e -o pipefail "$2"' _ "$T" "$S"
  got=$(head -1 "$T/kill.log" | tr ' ' '\n' | grep -v TERM | sort -n | tr '\n' ' ')
}
run
[ "$got" = "10 11 20 21 22 30 35 36 80 81 " ] || { echo "FAIL idle: $got"; exit 1; }
grep -qx 'simctl shutdown all' "$T/xcrun.log"
# another job active outside our group: only our own group is reaped, simulators and older leftovers stay
echo " 70 1 70 $U /r2/bin/Runner.Worker spawnclient" >>"$T/rows"
run
[ "$got" = "10 11 " ] || { echo "FAIL other worker: $got"; exit 1; }
[ ! -e "$T/xcrun.log" ]
# every victim dies on TERM: nothing left for KILL, still exit 0 and log
printf '#!/bin/bash\necho "$@" >>%s/kill.log\n: >%s/rows\n' "$T" "$T" >"$T/kill"
rm -f "$T/factory-runner-reaper.log"
echo " 10 1 500 $U npm run test" >"$T/rows"
run
grep -q 'term=1 kill=0' "$T/factory-runner-reaper.log"
# any other account: exit 0 before looking at or touching anything
printf '#!/bin/bash\necho kite\n' >"$T/id"
rm -f "$T/kill.log" "$T/xcrun.log" "$T/ps.log" "$T/factory-runner-reaper.log"
HOME=$T PATH="$T:$PATH" bash --noprofile --norc -e -o pipefail "$S" 999999
for f in kill.log xcrun.log ps.log factory-runner-reaper.log; do [ ! -e "$T/$f" ] || { echo "FAIL other user: $f"; exit 1; }; done
echo 'mac-orphan-reaper: OK'
