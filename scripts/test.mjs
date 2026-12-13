// `npm test`: diff-scoped via testgate by default; TESTGATE_FULL=1 (or --full) runs the whole suite.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

// Quoted glob, never a bare directory: testgate's full fallback on Node 22+ rejects `tests/`.
const RUNNER = [process.execPath, '--test', '--test-concurrency=1', 'tests/**/*.test.mjs']
const TESTGATE = process.env.TESTGATE_BIN || '/srv/bellteam/shared/tools/testgate/current/bin/testgate.mjs'
const BASE = process.env.TESTGATE_BASE || 'origin/main'

const full = process.env.TESTGATE_FULL === '1' || process.argv.includes('--full')
// Without testgate (third-party checkout) fall back to the plain runner so the repo stays standalone.
const cmd = !full && existsSync(TESTGATE)
  ? [process.execPath, TESTGATE, 'run', '--base', BASE, '--', ...RUNNER]
  : RUNNER

const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit' })
process.exit(r.status ?? 1)
