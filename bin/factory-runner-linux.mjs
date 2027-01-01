#!/usr/bin/env node
// Helper for the Linux runner apply scripts. Contract: docs/feature-map/runner-capacity.md.
//   seat           stdin = the first root's .runner -> label<TAB>node<TAB>registers<TAB>arm64<TAB>rendered (flags are 0/1)
//   roots <label>  name<TAB>root, one line per pool instance
//   unit scaler|gc-service|gc-timer   the fox-linux unit text
//   vm <label>     stdin = /proc/meminfo; compares the running WSL VM with the recorded .wslconfig; reports only
import fs from 'node:fs';
import os from 'node:os';
import { FACTORY_RUNNERS } from '../lib/factory/deployment-contract.mjs';
import { linuxSeat, renderGcService, renderGcTimer, renderScalerUnit, seatFromRunnerFile, wslVmDifference } from '../lib/factory/runner-linux.mjs';

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'seat') {
    const { label, node, registers, arm64, rendered } = seatFromRunnerFile(fs.readFileSync(0, 'utf8'));
    console.log([label, node, ...[registers, arm64, rendered].map(Number)].join('\t'));
  } else if (command === 'roots') {
    for (const { name, root } of linuxSeat(argument).instances) console.log(`${name}\t${root}`);
  } else if (command === 'vm') {
    const { wslconfig } = FACTORY_RUNNERS.find((runner) => runner.label === argument);
    // cat pipes /proc/meminfo: native Windows node sees Git Bash's emulated file neither by path nor by redirect (the install test runs there).
    const meminfo = fs.readFileSync(0, 'utf8');
    const kib = (key) => Number(meminfo.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'))[1]);
    const differences = wslVmDifference(wslconfig, { processors: os.cpus().length, memKiB: kib('MemTotal'), swapKiB: kib('SwapTotal') });
    console.log(differences.length ? `WARNING: WSL VM differs from .wslconfig in the contract: ${differences.join(', ')}` : 'WSL VM matches .wslconfig in the contract');
  } else if (command === 'unit' && argument === 'scaler') process.stdout.write(renderScalerUnit(linuxSeat('fox-linux').node));
  else if (command === 'unit' && argument === 'gc-service') process.stdout.write(renderGcService());
  else if (command === 'unit' && argument === 'gc-timer') process.stdout.write(renderGcTimer());
  else throw new Error('usage: factory-runner-linux.mjs seat|roots <label>|vm <label>|unit scaler|gc-service|gc-timer');
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exit(2);
}
