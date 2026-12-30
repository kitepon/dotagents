#!/usr/bin/env node
import { retireBrowserHarness, setupJevProduct } from '../lib/factory/jev-setup.mjs';

try {
  const all = process.argv.length === 2;
  const ids = all ? ['jev-ultrafast', 'agent-desktop'] : [process.argv[2]];
  if (process.argv.length > 3 || !ids.every((id) => ['jev-ultrafast', 'agent-desktop'].includes(id))) {
    throw new Error('使い方: factory-jev-setup.mjs [jev-ultrafast|agent-desktop]');
  }
  let failed = false;
  const steps = [...(all ? [() => retireBrowserHarness()] : []), ...ids.map((id) => () => setupJevProduct(id))];
  for (const step of steps) {
    try { process.stdout.write(`${JSON.stringify(await step())}\n`); }
    catch (error) { failed = true; process.stderr.write(`${error.message}\n`); }
  }
  if (failed) process.exitCode = 1;
} catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
