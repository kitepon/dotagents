#!/usr/bin/env node
// Helper for the Linux runner apply scripts. Contract: docs/feature-map/runner-capacity.md.
//   seat           stdin = the first root's .runner -> label<TAB>node<TAB>registers<TAB>arm64<TAB>rendered (flags are 0/1)
//   roots <label>  name<TAB>root, one line per pool instance
//   unit scaler|gc-service|gc-timer   the fox-linux unit text
import fs from 'node:fs';
import { linuxSeat, renderGcService, renderGcTimer, renderScalerUnit, seatFromRunnerFile } from '../lib/factory/runner-linux.mjs';

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'seat') {
    const { label, node, registers, arm64, rendered } = seatFromRunnerFile(fs.readFileSync(0, 'utf8'));
    console.log([label, node, ...[registers, arm64, rendered].map(Number)].join('\t'));
  } else if (command === 'roots') {
    for (const { name, root } of linuxSeat(argument).instances) console.log(`${name}\t${root}`);
  } else if (command === 'unit' && argument === 'scaler') process.stdout.write(renderScalerUnit(linuxSeat('fox-linux').node));
  else if (command === 'unit' && argument === 'gc-service') process.stdout.write(renderGcService());
  else if (command === 'unit' && argument === 'gc-timer') process.stdout.write(renderGcTimer());
  else throw new Error('usage: factory-runner-linux.mjs seat|roots <label>|unit scaler|gc-service|gc-timer');
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exit(2);
}
