// The two Linux seats of the runner pool and the Fox unit texts. Contract: docs/feature-map/runner-capacity.md.
import { FACTORY_RUNNERS } from './deployment-contract.mjs';

// Host facts the apply scripts need. rendered: dotagents writes the scaler and cache-GC units itself (no svc.sh unit to derive from).
export const LINUX_SEATS = Object.freeze({
  'linux-workstation': Object.freeze({ node: '/home/factory-runner/.local/bin/node', registers: true, arm64: true, rendered: false }),
  'fox-linux': Object.freeze({ node: '/usr/bin/node', registers: false, arm64: false, rendered: true }),
});

export function linuxSeat(label) {
  const seat = FACTORY_RUNNERS.find((runner) => runner.label === label);
  if (!seat || !Object.hasOwn(LINUX_SEATS, label)) throw new Error(`not a Linux seat: ${label}`);
  return { label, instances: seat.instances, ...LINUX_SEATS[label] };
}

// Readback: what the running WSL VM has against the recorded .wslconfig. The kernel keeps part of the memory, so sizes
// differ only beyond 1 GiB.
export function wslVmDifference(wslconfig, { processors, memKiB, swapKiB }) {
  const gib = (kib) => kib / 1024 ** 2;
  return [
    processors !== wslconfig.processors && `processors ${processors} (contract ${wslconfig.processors})`,
    Math.abs(gib(memKiB) - parseInt(wslconfig.memory, 10)) > 1 && `memory ${gib(memKiB).toFixed(1)} GiB (contract ${wslconfig.memory})`,
    Math.abs(gib(swapKiB) - parseInt(wslconfig.swap, 10)) > 1 && `swap ${gib(swapKiB).toFixed(1)} GiB (contract ${wslconfig.swap})`,
  ].filter(Boolean);
}

// Both hosts use the same root paths, so only the registered name of the first root tells them apart.
export function seatFromRunnerFile(source) {
  const name = JSON.parse(source.replace(/^\uFEFF/, '')).agentName;
  const seat = FACTORY_RUNNERS.find((runner) => runner.instances[0].name === name && Object.hasOwn(LINUX_SEATS, runner.label));
  if (!seat) throw new Error(`no Linux seat has a first runner named ${name}`);
  return linuxSeat(seat.label);
}

// No PrivateTmp: job containers bind-mount /tmp paths and the rootless daemon must see the same /tmp.
export function renderScalerUnit(node) {
  return `[Unit]
Description=Load-driven GitHub Actions runner pool for kitepon (fox-linux)
After=network-online.target factory-runner-dockerd.service
Wants=network-online.target factory-runner-dockerd.service

[Service]
Type=simple
User=factory-runner
Group=factory-runner
WorkingDirectory=/home/factory-runner
ExecStart=${node} /usr/local/libexec/dotagents/factory-runner-scaler.mjs /etc/dotagents/factory-runner-scaler.json
Environment=HOME=/home/factory-runner
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
KillMode=process
Restart=always
RestartSec=5s
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=full
ProtectHome=tmpfs
BindPaths=/home/factory-runner
UMask=0022
Nice=10
CPUWeight=30

[Install]
WantedBy=multi-user.target
`;
}

export const GC_SERVICE = 'fox-docker-gc.service';
export const GC_TIMER = 'fox-docker-gc.timer';

// "until=24h" is the image's creation age, so an idle cleanup can also drop a base image pulled minutes ago; accepted.
export function renderGcService() {
  return `[Unit]
Description=Bounded Docker cache cleanup for the fox-linux runner
After=factory-runner-dockerd.service
Requires=factory-runner-dockerd.service

[Service]
Type=oneshot
User=factory-runner
Environment=HOME=/home/factory-runner
Environment=DOCKER_HOST=unix:///run/factory-runner-docker/docker.sock
ExecStart=/usr/bin/docker builder prune -f --keep-storage=40GB
ExecStart=/bin/sh -c 'pgrep -u factory-runner -x Runner.Worker >/dev/null || docker image prune -af --filter until=24h'
`;
}

export function renderGcTimer() {
  return `[Unit]
Description=Every 6h fox-docker-gc

[Timer]
OnBootSec=1h
OnUnitActiveSec=6h

[Install]
WantedBy=timers.target
`;
}
