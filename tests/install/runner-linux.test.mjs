import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { linuxSeat, renderGcService, renderGcTimer, renderScalerUnit, seatFromRunnerFile, wslVmDifference } from '../../lib/factory/runner-linux.mjs';

// docs/feature-map/runner-capacity.md "Second Linux seat": the seat choice and the unit texts live on Fox.
const helper = (args, input = '') => spawnSync(process.execPath, ['bin/factory-runner-linux.mjs', ...args], { input, encoding: 'utf8' });
const runnerFile = (agentName) => `\uFEFF${JSON.stringify({ agentName })}`;

test('the seat comes from the first root\'s registered name; anything else stops', () => {
  assert.equal(seatFromRunnerFile(runnerFile('factory-linux-rabbit-u')).label, 'linux-workstation');
  assert.equal(seatFromRunnerFile(runnerFile('factory-linux-fox-u')).label, 'fox-linux');
  for (const name of ['factory-linux-fox-u2', 'factory-windows-fox-u', undefined]) assert.throws(() => seatFromRunnerFile(runnerFile(name)), /no Linux seat/);
  assert.equal(helper(['seat'], runnerFile('factory-linux-fox-u')).stdout, 'fox-linux\t/usr/bin/node\t0\t0\t1\n');
  assert.equal(helper(['seat'], runnerFile('factory-linux-rabbit-u')).stdout, 'linux-workstation\t/home/factory-runner/.local/bin/node\t1\t1\t0\n');
  assert.equal(helper(['seat'], '').status, 2);
  assert.throws(() => linuxSeat('windows-native'), /not a Linux seat/);
});

test('WSL VM readback reports only what differs from the recorded .wslconfig', () => {
  const recorded = { memory: '24GB', processors: 30, swap: '8GB' };
  assert.deepEqual(wslVmDifference(recorded, { processors: 30, memKiB: 23.4 * 1024 ** 2, swapKiB: 8 * 1024 ** 2 }), []);
  assert.deepEqual(wslVmDifference(recorded, { processors: 24, memKiB: 19.5 * 1024 ** 2, swapKiB: 0 }),
    ['processors 24 (contract 30)', 'memory 19.5 GiB (contract 24GB)', 'swap 0.0 GiB (contract 8GB)']);
});

test('fox-linux pool and unit texts', () => {
  assert.equal(helper(['roots', 'fox-linux']).stdout, ['', '2', '3', '4', '5', '6'].map((n) =>
    `factory-linux-fox-u${n}\t/home/factory-runner/actions-runner${n && `-${n}`}\n`).join(''));
  assert.equal(helper(['unit', 'scaler']).stdout, renderScalerUnit('/usr/bin/node'));
  assert.deepEqual(renderScalerUnit('/usr/bin/node').split('\n'), [
    '[Unit]', 'Description=Load-driven GitHub Actions runner pool for kitepon (fox-linux)',
    'After=network-online.target factory-runner-dockerd.service', 'Wants=network-online.target factory-runner-dockerd.service', '',
    '[Service]', 'Type=simple', 'User=factory-runner', 'Group=factory-runner', 'WorkingDirectory=/home/factory-runner',
    'ExecStart=/usr/bin/node /usr/local/libexec/dotagents/factory-runner-scaler.mjs /etc/dotagents/factory-runner-scaler.json',
    'Environment=HOME=/home/factory-runner', 'Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'KillMode=process', 'Restart=always', 'RestartSec=5s', 'NoNewPrivileges=yes', 'CapabilityBoundingSet=', 'AmbientCapabilities=',
    'ProtectSystem=full', 'ProtectHome=tmpfs', 'BindPaths=/home/factory-runner', 'UMask=0022', 'Nice=10', 'CPUWeight=30', '',
    '[Install]', 'WantedBy=multi-user.target', '',
  ]);
  assert.deepEqual(renderGcService().split('\n'), [
    '[Unit]', 'Description=Bounded Docker cache cleanup for the fox-linux runner', 'After=factory-runner-dockerd.service',
    'Requires=factory-runner-dockerd.service', '', '[Service]', 'Type=oneshot', 'User=factory-runner', 'Environment=HOME=/home/factory-runner',
    'Environment=DOCKER_HOST=unix:///run/factory-runner-docker/docker.sock', 'ExecStart=/usr/bin/docker builder prune -f --keep-storage=40GB',
    "ExecStart=/bin/sh -c 'pgrep -u factory-runner -x Runner.Worker >/dev/null || docker image prune -af --filter until=24h'", '',
  ]);
  assert.deepEqual(renderGcTimer().split('\n'), [
    '[Unit]', 'Description=Every 6h fox-docker-gc', '', '[Timer]', 'OnBootSec=1h', 'OnUnitActiveSec=6h', '', '[Install]', 'WantedBy=timers.target', '',
  ]);
});
