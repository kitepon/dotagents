// dotagents が所有する配備契約。wire の履歴集合とは分け、現役の導入・更新後判定だけをここで決める。
export const MANAGED_PRODUCT_IDS = Object.freeze([
  'caveat', 'throughline', 'spotter', 'lattice', 'markitdown',
  'aiterm-mcp', 'servermanager', 'unai', 'jev-ultrafast', 'agent-desktop',
]);
export const THIRD_PARTY_PRODUCT_IDS = Object.freeze(['markitdown', 'jev-ultrafast', 'agent-desktop']);
export const CORE_PRODUCT_IDS = Object.freeze(
  MANAGED_PRODUCT_IDS.filter((id) => !THIRD_PARTY_PRODUCT_IDS.includes(id)),
);
export const CURRENT_WIRE_MAJOR = 9;
export const CURRENT_WIRE_SCHEMA_VERSION = '9.0';
export const CURRENT_WIRE_ENDPOINT = `/api/factory/v${CURRENT_WIRE_MAJOR}/reports`;
export const ROLLBACK_WIRE_MAJOR = 8;
// wire v9の固定製品集合。codex-sidecar・gpt-connector・peertable・AIShellは管理対象から外したが、v9では対象外として報告を続ける。
export const CURRENT_WIRE_PRODUCT_IDS = Object.freeze([
  'caveat', 'throughline', 'spotter', 'lattice', 'markitdown', 'gpt-connector', 'aiterm-mcp', 'codex-sidecar',
  'servermanager', 'claude-code', 'codex-cli', 'grok-build', 'aishell', 'peertable', 'unai', 'jev-ultrafast', 'agent-desktop',
]);
// One entry per seat (host label). The instances are a runner pool under one label and principal; the host scaler
// (lib/factory/runner-scaler.mjs) runs 1..instances.length of them from measured load. jobGiB/reserveGiB size its memory headroom;
// maxLoadPerCpu (optional) caps the 1-minute load average per logical CPU for scale-up; maxRunning (optional) caps concurrent
// listeners below the pool size; maxIdle (optional) stops putting a listener back after its job while that many are idle; cpusPerJob (optional, Fox) is the CPU block each job is pinned to
// (windows-native by the job-started hook, fox-linux by the scaler); wslconfig (fox-linux) records the host's .wslconfig values
// (docs/feature-map/runner-capacity.md).
// Instance n>1 is `<first>n` at `<root><sep>n`.
const pool = (first, root, count, sep) => Object.freeze(Array.from({ length: count }, (_, i) => Object.freeze({
  name: i ? `${first}${i + 1}` : first, root: i ? `${root}${sep}${i + 1}` : root,
})));
// The Fox Windows scaler marks a short host in the distro of the Linux seat; that seat's scaler adds no job while it is fresh.
const FOX_HOST = Object.freeze({ distro: 'Ubuntu-24.04-ci', file: '/home/factory-runner/fox-host-short' });

export const FACTORY_RUNNERS = Object.freeze([
  Object.freeze({ name: 'factory-macos-m5-u', label: 'macos-native', fullCi: true, jobGiB: 3, reserveGiB: 6, maxLoadPerCpu: 1, maxRunning: 1,
    instances: pool('factory-macos-m5-u', '/Users/factory-runner/actions-runner', 3, '-') }),
  Object.freeze({ name: 'factory-linux-rabbit-u', label: 'linux-workstation', fullCi: true, jobGiB: 4, reserveGiB: 4,
    instances: pool('factory-linux-rabbit-u', '/home/factory-runner/actions-runner', 5, '-') }),
  Object.freeze({ name: 'factory-linux-fox-u', label: 'fox-linux', fullCi: false, jobGiB: 3, reserveGiB: 2, maxRunning: 6, cpusPerJob: 5, yieldFile: FOX_HOST.file,
    wslconfig: Object.freeze({ memory: '24GB', processors: 30, swap: '8GB' }),
    instances: pool('factory-linux-fox-u', '/home/factory-runner/actions-runner', 6, '-') }),
  Object.freeze({ name: 'factory-windows-fox-u', label: 'windows-native', fullCi: true, jobGiB: 3, reserveGiB: 12, maxRunning: 4, maxIdle: 1, cpusPerJob: 8, hostSignal: FOX_HOST,
    instances: pool('factory-windows-fox-u', 'C:\\actions-runner-dotagents-u', 8, '') }),
]);
export const BASE_NPM_PACKAGES = Object.freeze([
  '@anthropic-ai/claude-code', '@openai/codex', '@anthropic-ai/sdk',
  'aiterm-mcp', 'caveat-cli', 'claude-spotter', '@quolu/lattice', 'pnpm', 'throughline',
]);

const BASE_REQUIRED = Object.freeze(['caveat', 'throughline', 'spotter', 'lattice', 'markitdown', 'aiterm-mcp', 'unai', 'jev-ultrafast']);
// `wsl` は旧wire/configの読取り互換には残すが、現役配備profileではない。
const PROFILES = new Set(['mac', 'server', 'linux', 'windows-native']);
const TOOLCHAINS = Object.freeze(['claude-code', 'codex-cli']);
const PROFILE_OS = Object.freeze({ mac: 'darwin', server: 'linux', linux: 'linux', 'windows-native': 'win32' });
const ARCHES = new Set(['x64', 'arm64', 'arm', 'ia32']);
export const ALLOWED_UNVERIFIED = new Set([
  'spotter\0codex_hooks\0trust_not_machine_verifiable',
  'throughline\0evidence_restore_smoke\0diagnostic_unverified',
  'throughline\0claude_connector\0diagnostic_unverified',
  'throughline\0handoff\0diagnostic_unverified',
  'aiterm-mcp\0pty_list\0pty_list_unverified',
  'claude-code\0last_update\0post_gate_failed', 'codex-cli\0last_update\0post_gate_failed',
]);

function fact(value, name) { if (typeof value !== 'string' || !value) throw new Error(`${name}が不正です`); return value; }

function canonicalNpmOs(os) {
  if (os === 'Darwin' || os === 'darwin') return 'darwin';
  if (os === 'Linux' || os === 'linux') return 'linux';
  if (os === 'Windows_NT' || os === 'win32' || /^(?:MINGW|MSYS|CYGWIN)/u.test(os)) return 'win32';
  throw new Error('OSが不正です');
}

function canonicalArch(arch) {
  if (arch === 'x64' || arch === 'x86_64' || arch === 'amd64') return 'x64';
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64';
  if (arch === 'arm' || /^armv[5-8]l$/u.test(arch)) return 'arm';
  if (arch === 'ia32' || /^(?:i[3-6]86|x86)$/u.test(arch)) return 'ia32';
  throw new Error('archが不正です');
}

export function hostProjection({ profile, os, arch, macosMajor = null }) {
  fact(profile, 'profile'); fact(os, 'os'); fact(arch, 'arch');
  if (!PROFILES.has(profile)) throw new Error('host profileが不正です');
  if (os !== PROFILE_OS[profile]) throw new Error('host profileとOSが不整合です');
  if (!ARCHES.has(arch)) throw new Error('archが不正です');
  if (profile === 'mac' && (!Number.isInteger(macosMajor) || macosMajor < 1)) throw new Error('macOS majorが不正です');
  if (profile !== 'mac' && macosMajor !== null) throw new Error('macOS majorはmac profileだけに指定できます');
  const expected = Object.fromEntries(MANAGED_PRODUCT_IDS.map((id) => [id, 'unsupported']));
  for (const id of BASE_REQUIRED) expected[id] = 'required';
  expected['agent-desktop'] = profile === 'mac' ? 'required' : 'unsupported';
  expected.servermanager = profile === 'server' ? 'required' : 'not_applicable';
  return Object.freeze({ profile, os, arch, expected: Object.freeze(expected), required: Object.freeze(MANAGED_PRODUCT_IDS.filter((id) => expected[id] === 'required')) });
}

export function npmPackagesForHost({ os, arch }) {
  fact(os, 'os'); fact(arch, 'arch');
  canonicalNpmOs(os);
  canonicalArch(arch);
  // aiterm-mcp の win32 一時除外（2026-08-16〜2026-08-19）は戻し済み: native psmux 移行は
  // aiterm-mcp 0.27.0 として release され、この端末の global install も registry 版へ復帰した。
  return BASE_NPM_PACKAGES;
}

export function postUpdateFailures(report, facts, { postUpdate = true } = {}) {
  const projection = hostProjection(facts);
  const required = [...projection.required, ...(projection.profile === 'windows-native' ? [] : TOOLCHAINS)];
  const failures = [];
  for (const id of required) {
    const product = report?.products?.[id];
    if (!product || product.presence_status !== 'installed') { failures.push(`${id}:presence`); continue; }
    const serverSelfIngestStale = postUpdate && projection.profile === 'server' && id === 'servermanager'
      && product.checks?.some((item) => item.check_id === 'readiness_factory_ingest'
        && item.status === 'fail' && item.reason_code === 'stale')
      && product.checks.every((item) => item.status !== 'fail' || item.check_id === 'readiness_factory_ingest');
    if (!serverSelfIngestStale
      && ((TOOLCHAINS.includes(id) && product.compatibility_status !== 'compatible') || product.compatibility_status === 'incompatible')) failures.push(`${id}:compatibility`);
    for (const item of product.checks || []) {
      if (serverSelfIngestStale && item.check_id === 'readiness_factory_ingest') continue;
      if (postUpdate && item.check_id === 'last_update' && item.status === 'unverified' && item.reason_code === 'post_gate_pending') continue;
      if (item.status === 'fail' || (item.status === 'unverified' && !ALLOWED_UNVERIFIED.has(`${id}\0${item.check_id}\0${item.reason_code}`))) failures.push(`${id}:${item.check_id}`);
    }
  }
  return failures;
}
