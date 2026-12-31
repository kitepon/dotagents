#!/usr/bin/env bash
# Job-completed hook of the linux-workstation pool: empty the job's own workspace, keeping a small .git.
# Contract: docs/feature-map/runner-capacity.md "Job-end workspace cleanup".
# A non-zero hook fails the job, and the runner starts it with -e -o pipefail: both lines below stay first.
trap 'exit 0' EXIT
set +e
PATH=/usr/bin:/bin # the hook inherits the job's GITHUB_PATH entries
base=/home/factory-runner
ws=${GITHUB_WORKSPACE:-}
warn() { echo "::warning title=factory-runner cleanup::$1"; }

if ! [[ $ws =~ ^"$base"/actions-runner(-[0-9]+)?/_work/[^/]+/[^/]+$ && -d $ws && $(realpath -e -- "$ws") == "$ws" ]]; then
  warn "not this job's workspace; nothing removed: $ws"
  exit 0
fi
# On the workspace only: chmod follows a symlink given as an argument, but none met while recursing.
chmod -R u+w -- "$ws" 2>/dev/null

keep=()
if [[ -d $ws/.git && ! -L $ws/.git ]]; then
  packs=$(find "$ws/.git/objects/pack" -name '*.pack' 2>/dev/null | wc -l)
  loose=$(find "$ws/.git/objects" -path '*/objects/??/*' -type f 2>/dev/null | wc -l)
  if ((packs <= 10 && loose <= 6700)); then
    keep=('!' -name .git)
  else
    echo "removing .git too (packs=$packs loose=$loose); the next checkout clones again"
  fi
fi
find "$ws" -mindepth 1 -maxdepth 1 "${keep[@]}" -exec rm -rf -- {} + || warn "some entries could not be removed: $ws"
