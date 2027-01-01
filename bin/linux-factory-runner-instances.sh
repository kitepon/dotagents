#!/usr/bin/env bash
# Linux seat host apply. The seat comes from the first pool root's registration, never from an argument.
#   linux-workstation (Rabbit): run by the host owner as the existing operator with sudo and gh admin:org. Registers the pool
#     and replaces the fixed per-instance units with the one load-driven scaler unit.
#   fox-linux (WSL2 distro on Fox): run by the host owner as root inside the distro. Registers nothing (every root must
#     already be registered); renders the scaler unit and the Docker cache GC timer.
# Contract: docs/feature-map/runner-capacity.md.
# Idempotent; exit 3 = a Runner.Worker was running, so the unit swap is pending and a rerun completes it.
set -euo pipefail
set +x
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RUNNER_USER=factory-runner
RUNNER_HOME=/home/factory-runner
FIRST_ROOT=$RUNNER_HOME/actions-runner
HELPER="$ROOT/bin/factory-runner-linux.mjs"
PROFILE=/etc/dotagents/factory-runner-profile.json
UNITS=/etc/systemd/system
SCALER=/usr/local/libexec/dotagents/factory-runner-scaler.mjs
CONFIG=/etc/dotagents/factory-runner-scaler.json
SERVICE=factory-runner-scaler.service
LOG=$RUNNER_HOME/factory-runner-scaler.log

sudo -n true
[ "$(id -nG "$RUNNER_USER")" = "$RUNNER_USER" ] || { echo 'factory-runner has extra groups; refuse' >&2; exit 2; }
if sudo -n -u "$RUNNER_USER" -H sudo -n true 2>/dev/null; then echo 'factory-runner can sudo; refuse' >&2; exit 2; fi
IFS=$'\t' read -r LABEL RUNNER_NODE registers _ rendered < <(sudo -n -u "$RUNNER_USER" cat "$FIRST_ROOT/.runner" | node "$HELPER" seat)
sudo -n -u "$RUNNER_USER" test -x "$RUNNER_NODE"

mapfile -t instances < <(node "$HELPER" roots "$LABEL")
IFS=$'\t' read -r first_name first_root <<<"${instances[0]}"
first_unit="$UNITS/actions.runner.kitepon.$first_name.service"

if [ "$registers" = 0 ]; then
  for line in "${instances[@]}"; do
    IFS=$'\t' read -r name root <<<"$line"
    sudo -n -u "$RUNNER_USER" test -f "$root/.runner" || { echo "pool root is not registered: $root ($name); the host owner registers it first; nothing changed" >&2; exit 2; }
  done
else
# 1. Pool roots: runner layout without identity, credentials, logs or work; symlinked bin/externals copied as content.
for line in "${instances[@]:1}"; do
  IFS=$'\t' read -r name root <<<"$line"
  sudo -n -u "$RUNNER_USER" test -f "$root/.runner" && continue
  sudo -n -u "$RUNNER_USER" install -d -m 700 "$root"
  sudo -n -u "$RUNNER_USER" bash --noprofile --norc -c 'cd "$1" && cp -R -L -p bin externals config.sh env.sh run.sh run-helper.sh.template run-helper.cmd.template runsvc.sh safe_sleep.sh .env .path "$2"/' _ "$first_root" "$root"
  registration_token=$(gh api --method POST orgs/kitepon/actions/runners/registration-token --jq .token)
  # The token travels over stdin only, as in the 2026-10-15 dedicated install.
  printf '%s\n' "$registration_token" | sudo -n -u "$RUNNER_USER" -H env -i HOME="$RUNNER_HOME" USER="$RUNNER_USER" LOGNAME="$RUNNER_USER" PATH="$RUNNER_HOME/.local/bin:/usr/bin:/bin" bash --noprofile --norc -c '
    set -euo pipefail; set +x
    IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN; export ACTIONS_RUNNER_INPUT_TOKEN
    cd "$1" && ./config.sh --unattended --url https://github.com/kitepon --name "$2" --labels factory,linux-workstation --work _work
  ' _ "$root" "$name"
  unset registration_token
done
# config.sh rewrites .path from its own minimal PATH; every pool root runs jobs with the first root's PATH.
for line in "${instances[@]:1}"; do
  IFS=$'\t' read -r name root <<<"$line"
  sudo -n -u "$RUNNER_USER" cp -p "$first_root/.path" "$root/.path"
done
fi

# 2. Scaler file and config, root-owned (the runner principal reads them only).
sudo -n install -d -m 755 "$(dirname "$SCALER")" /etc/dotagents
sudo -n install -m 644 -o root -g root "$ROOT/lib/factory/runner-scaler.mjs" "$SCALER"
node "$ROOT/bin/factory-runner-scaler-config.mjs" "$LABEL" "$LOG" | sudo -n tee "$CONFIG" >/dev/null
sudo -n chown root:root "$CONFIG"
sudo -n chmod 644 "$CONFIG"

# Job-end hook (linux-workstation only). The file first, then the line: the runner fails jobs whose hook file is missing.
if [ "$registers" = 1 ]; then
  HOOK=/usr/local/libexec/dotagents/factory-runner-job-completed.sh
  sudo -n install -m 755 -o root -g root "$ROOT/lib/factory/linux-runner-job-completed.sh" "$HOOK"
  for line in "${instances[@]}"; do
    IFS=$'\t' read -r name root <<<"$line"
    sudo -n -u "$RUNNER_USER" bash --noprofile --norc -c 'set -e; f=$1/.env; [ -r "$f" ]; { grep -v "^ACTIONS_RUNNER_HOOK_JOB_COMPLETED=" "$f" || [ $? -eq 1 ]; echo "ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$2"; } >"$f.new"; mv "$f.new" "$f"' _ "$root" "$HOOK"
  done
fi
# end job-end hook

# 3. Scaler unit: the first runner unit's hardening; listeners outlive scaler restarts (KillMode=process) and are adopted.
if [ "$rendered" = 1 ]; then
  node "$HELPER" unit scaler | sudo -n tee "$UNITS/$SERVICE" >/dev/null
  node "$HELPER" unit gc-service | sudo -n tee "$UNITS/fox-docker-gc.service" >/dev/null
  node "$HELPER" unit gc-timer | sudo -n tee "$UNITS/fox-docker-gc.timer" >/dev/null
  sudo -n chmod 644 "$UNITS/$SERVICE" "$UNITS/fox-docker-gc.service" "$UNITS/fox-docker-gc.timer"
elif [ -f "$first_unit" ]; then
  unit=$(sed -e 's#^Description=.*#Description=Load-driven GitHub Actions runner pool for kitepon (dotagents)#' \
    -e "s#^WorkingDirectory=.*#WorkingDirectory=$RUNNER_HOME#" -e "s#^ExecStart=.*#ExecStart=$RUNNER_NODE $SCALER $CONFIG#" \
    -e 's#^KillMode=.*#KillMode=process#' -e 's#^Restart=.*#Restart=always#' -e 's#^UMask=0022$#UMask=0022\nNice=10\nCPUWeight=20#' "$first_unit")
  printf '%s\n' "$unit" | sudo -n tee "$UNITS/$SERVICE" >/dev/null
  sudo -n chmod 644 "$UNITS/$SERVICE"
fi
[ "$rendered" = 1 ] || [ -f "$UNITS/$SERVICE" ] || { echo "neither $first_unit nor $UNITS/$SERVICE exists" >&2; exit 2; }

# 4. Swap only while no job runs; a running job is never cancelled.
if pgrep -u "$RUNNER_USER" -x Runner.Worker >/dev/null; then echo 'swap pending (a Runner.Worker is running); rerun later'; exit 3; fi
for line in "${instances[@]}"; do
  IFS=$'\t' read -r name _ <<<"$line"
  service="actions.runner.kitepon.$name.service"
  [ -f "$UNITS/$service" ] || continue
  sudo -n systemctl disable --now "$service"
  sudo -n rm -rf "$UNITS/$service" "$UNITS/$service.d"
done
# The jobs' /tmp outlives the units (linux-workstation only). Directories first: a unit with BindPaths needs them to start.
survivors=
if [ "$rendered" = 0 ]; then
  TMPFILES=/etc/tmpfiles.d/factory-runner-tmp.conf
  IFS=$'\t' read -r DOCKER_UNIT _ _ < <(node "$ROOT/bin/factory-runner-docker.mjs" config)
  printf '%s\n' 'd /var/lib/factory-runner-tmp 0750 root factory-runner -' \
    'd /var/lib/factory-runner-tmp/tmp 1777 root root 1d' \
    'd /var/lib/factory-runner-tmp/tmp/.X11-unix 1777 root root -' \
    'd /var/lib/factory-runner-tmp/tmp/.ICE-unix 1777 root root -' \
    'd /var/lib/factory-runner-tmp/var-tmp 1777 root root 1d' | sudo -n tee "$TMPFILES" >/dev/null
  sudo -n chmod 644 "$TMPFILES"
  sudo -n systemd-tmpfiles --create "$TMPFILES"
  # The daemon gets the same /tmp, or a job's `docker run -v /tmp/...` would mount the host's.
  for unit in "$SERVICE" "$DOCKER_UNIT"; do
    sudo -n install -d -m 755 "$UNITS/$unit.d"
    printf '%s\n' '[Service]' 'PrivateTmp=no' \
      'BindPaths=/var/lib/factory-runner-tmp/tmp:/tmp /var/lib/factory-runner-tmp/var-tmp:/var/tmp' \
      'ReadWritePaths=/tmp /var/tmp' | sudo -n tee "$UNITS/$unit.d/private-tmp.conf" >/dev/null
    sudo -n chmod 644 "$UNITS/$unit.d/private-tmp.conf"
  done
fi
sudo -n systemctl daemon-reload
sudo -n systemctl enable "$SERVICE"
# Stopped first, so nothing starts a listener that would stay in the old /tmp.
[ "$rendered" = 1 ] || sudo -n systemctl stop "$SERVICE"
# Listeners adopted from a scaler that started them without --once never leave by themselves: recycle the idle ones here.
pkill_status=0
sudo -n pkill -INT -u "$RUNNER_USER" -x Runner.Listener || pkill_status=$?
[ "$pkill_status" -le 1 ] || { echo "pkill Runner.Listener failed ($pkill_status)" >&2; exit 1; }
if [ "$rendered" = 0 ]; then
  for _ in $(seq 60); do
    survivors=$(pgrep -u "$RUNNER_USER" -x 'Runner\.(Listener|Worker)') || break
    sleep 1
  done
  [ ! -f "$UNITS/$DOCKER_UNIT" ] || sudo -n systemctl restart "$DOCKER_UNIT"
fi
sudo -n systemctl restart "$SERVICE"
if [ "$rendered" = 1 ]; then
  sudo -n systemctl enable fox-docker-gc.timer
  sudo -n systemctl restart fox-docker-gc.timer
fi

# 5. Profile v3 after the pool exists, so setup never sees an instance it cannot verify. Only dotagents setup reads it,
#    and setup never runs in the fox-linux distro.
if [ "$rendered" = 0 ]; then
node --input-type=module -e '
  const { POOL_INSTANCES, SCALER_SERVICE } = await import(process.argv[1]);
  console.log(JSON.stringify({ schema: "dotagents.runner-profile.v3", mode: "dedicated", state: "active", user: "factory-runner", label: "linux-workstation", service: SCALER_SERVICE, instances: POOL_INSTANCES }));
' "$ROOT/lib/factory/runner-profile.mjs" | sudo -n tee "$PROFILE" >/dev/null
sudo -n chown root:root "$PROFILE"
sudo -n chmod 644 "$PROFILE"
node "$ROOT/bin/factory-runner-profile.mjs" >/dev/null
fi

# 6. Readback: scaler active, its first decisions, pool registrations.
sleep 40
systemctl is-active "$SERVICE"
sudo -n -u "$RUNNER_USER" tail -n 5 "$LOG"
[ "$rendered" = 0 ] || cat /proc/meminfo | node "$HELPER" vm "$LABEL"
if [ "$registers" = 1 ]; then
  gh api orgs/kitepon/actions/runners --jq '.runners[]|select(.name|startswith("factory-linux-rabbit-u"))|{name,status,busy,labels:[.labels[]|select(.type=="custom")|.name]}'
else
  echo "no gh here: read $first_name..u6 (status, labels) from a host with gh admin:org"
fi
if [ "$rendered" = 0 ]; then stat -c '%a %U:%G %n' /var/lib/factory-runner-tmp /var/lib/factory-runner-tmp/tmp /var/lib/factory-runner-tmp/var-tmp || true; fi
[ -z "$survivors" ] || { echo "runner processes outlived 60 s and may still use the old /tmp; rerun when idle: ${survivors//$'\n'/ }" >&2; exit 3; }
# end of apply
