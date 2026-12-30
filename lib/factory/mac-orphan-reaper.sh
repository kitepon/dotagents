#!/bin/bash
# The runner calls hooks with `bash -e -o pipefail`; a kill that finds its target already gone must not fail the job.
set +e
set +o pipefail
# Reap job leftovers of this runner user: booted simulators and orphaned (ppid=1) processes. Never fails a job.
# usage: factory-runner-reap-orphans.sh [pgid]   (pgid override is for tests)
ME=$(id -un)
# Run by any other account, the sweep would kill that user's live tmux server and simulators.
[ "$ME" = factory-runner ] || exit 0
PG=${1:-$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ')}
[ -n "$PG" ] || exit 0
snapshot() { ps -axww -o pid=,ppid=,pgid=,user=,command= 2>/dev/null; }
# Another job's live tmux and simulator are also detached ppid=1: while a Worker outside our group runs, only
# our own group is reaped. That job's JOB_COMPLETED hook reaps the rest.
OTHER=$(snapshot | awk -v pg="$PG" -v u="$ME" '$4==u && $3!=pg && /\/Runner\.Worker( |$)/ {n=1} END {print n+0}')
SIM=0
# Only when one is booted: simctl would otherwise start CoreSimulatorService on every job.
if [ "$OTHER" = 0 ] && pgrep -U "$ME" -x launchd_sim >/dev/null 2>&1; then
  SIM=1
  # A wedged CoreSimulatorService must not hang the job: wait 10 s at most, survivors are killed below.
  xcrun simctl shutdown all >/dev/null 2>&1 &
  S=$!
  for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 $S 2>/dev/null || break; sleep 1; done
  kill -KILL $S 2>/dev/null || true
fi
victims() {
  snapshot | awk -v pg="$PG" -v u="$ME" -v self="$$" -v other="$OTHER" '
    { par[$1]=$2 }
    $4==u {
      p=$1; pp=$2; g=$3
      sub(/^ *[0-9]+ +[0-9]+ +[0-9]+ +[^ ]+ +/, "")
      mine[p]=1
      if (pp!=1 || /\/Runner\.(Listener|Worker)( |$)|factory-runner-scaler\.mjs/) next
      if (other==0) grp[p]=g
      if (g==pg || (other==0 && (/(^|\/)launchd_sim( |$)/ || /^(\/[^ ]*\/)?tmux(:| |$)/ || $0=="/bin/sh -i" || $0=="sh -i"))) mark[p]=1
    }
    END {
      # Every --once listener has its own group: leftovers of an earlier one belong to a group whose leader is gone.
      # launchd agents lead their own group, so they stay.
      for (p in grp) if (!(grp[p] in par)) mark[p]=1
      # A listener adopted by launchd is ppid=1 in our own group: never touch the hook or anything above it.
      for (p=self; p>1; p=par[p]) { delete mine[p]; delete mark[p] }
      do { n=0; for (p in mine) if (!(p in mark) && (par[p] in mark)) { mark[p]=1; n++ } } while (n>0)
      for (p in mark) print p
    }'
}
V=$(victims)
[ -n "$V" ] || [ "$SIM" = 1 ] || exit 0
K=
if [ -n "$V" ]; then
  echo $V | xargs kill -TERM 2>/dev/null || true
  echo $V | xargs kill -CONT 2>/dev/null || true # stopped shells only act on TERM once continued
  sleep 3
  K=$(victims)
  if [ -n "$K" ]; then echo $K | xargs kill -KILL 2>/dev/null || true; fi
fi
printf '%s reaped pg=%s sim=%s other=%s term=%s kill=%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$PG" "$SIM" "$OTHER" "$(echo $V | wc -w | tr -d ' ')" "$(echo $K | wc -w | tr -d ' ')" >> "$HOME/factory-runner-reaper.log" 2>/dev/null
exit 0
