import assert from 'node:assert/strict';
import test from 'node:test';
import { aitermDiagnostic, sidecarDiagnostic, throughlineDiagnostic, projectGptConnectorFactory } from '../../lib/factory/v5.mjs';

const ready = () => ({ status: 'ready', reason: 'ready' });

test('Aitermとsidecarの内部状態で製品のoverallを再判定しない', () => {
  const aiterm = aitermDiagnostic({ version: '1.2.3', overall: 'ready',
    mcp: { tool_call: 'ready' }, pty_list: { status: 'unverified', session_count: -1 },
    runtime_error_store: { status: 'not_applicable', collection: 'future_state' } });
  assert.equal(aiterm.overall, 'ready');
  assert.equal(aiterm.components.find((item) => item.id === 'pty_list').status, 'unverified');
  const sidecar = sidecarDiagnostic({ factoryReadiness: { overall: 'ready',
    packageVersions: { packages: { cli: '1.2.3', core: '1.2.4', mcp: '1.2.5' } },
    presets: { status: 'not_ready' }, modelPolicy: { source: 'future_policy' } } });
  assert.deepEqual(sidecar, { overall: 'ready', version: '1.2.3' });
});

test('gpt-connectorの診断項目追加を許し、製品が返した失敗を記録する', () => {
  const diagnostic = { package_version: '1.2.3', overall: 'ready', state: { schema: '2', migration: 'current' },
    checks: [{ id: 'future_check', status: 'not_ready', reason: 'future_failure' }], extra: '/private/path' };
  const projected = projectGptConnectorFactory(diagnostic, true, '2026-09-12T00:00:00.000Z');
  assert.equal(projected.compatibility_status, 'compatible');
  assert.equal(projected.checks[0].status, 'fail');
  assert.ok(!JSON.stringify(projected).includes('/private/path'));
});
test('gpt-connectorの未ログインは製品非対応として記録し、障害checkにしない', () => {
  const diagnostic = { package_version: '1.2.3', overall: 'not_ready', state: { schema: '2', migration: 'current' },
    checks: [{ id: 'auth', status: 'not_ready', reason: 'auth_required' },
      { id: 'runtime_bridge', status: 'not_ready', reason: 'bridge_failed' }] };
  const projected = projectGptConnectorFactory(diagnostic, false, '2026-09-25T00:00:00.000Z');
  assert.equal(projected.compatibility_status, 'incompatible');
  assert.deepEqual(projected.checks[0], { check_id: 'auth', status: 'skipped', reason_code: 'auth_required' });
  assert.equal(projected.checks[1].status, 'fail');
});
const throughline = () => ({
  schema: 'throughline.native_factory_diagnostics.v1', version: '1.2.3', overall: { status: 'ready' },
  databaseSchema: { schema: 'throughline.database.v10', status: 'ready', databaseSchemaVersion: 10, supportedDatabaseSchemaVersion: 10, reason: 'ready' },
  hooks: { scope: 'codex', status: 'ready', reason: 'ready', events: { userPromptSubmit: 'ready', postToolUse: 'ready', stop: 'ready' } },
  readiness: { capture: ready(), restore: ready(), handoff: ready() },
  evidence: { restoreSmoke: ready() }, connectors: { claude: ready(), codex: ready() },
});

test('Throughlineが正常と診断したDB世代を工場の許容一覧で拒否しない', () => {
  for (const generation of [8, 9, 10, 42]) {
    const diagnostic = throughline();
    Object.assign(diagnostic.databaseSchema, {
      schema: `throughline.database.v${generation}`, databaseSchemaVersion: generation, supportedDatabaseSchemaVersion: generation,
    });
    const result = throughlineDiagnostic(diagnostic);
    assert.equal(result.overall, 'ready');
    assert.equal(result.state, `throughline.database.v${generation}`);
    assert.equal(result.migration, 'current');
  }
  const failed = throughline();
  failed.overall.status = 'not_ready';
  Object.assign(failed.databaseSchema, { status: 'not_ready', reason: 'not_ready' });
  assert.equal(throughlineDiagnostic(failed).overall, 'not_ready');
  assert.equal(throughlineDiagnostic(failed).migration, 'failed');
  const changed = throughline();
  changed.schema = 'throughline.native_factory_diagnostics.v2';
  changed.hooks.events.stop = 'not_ready';
  changed.readiness.restore.status = 'not_ready';
  assert.equal(throughlineDiagnostic(changed).overall, 'ready');
  assert.equal(throughlineDiagnostic(changed).components.find((item) => item.id === 'restore').status, 'not_ready');
});

