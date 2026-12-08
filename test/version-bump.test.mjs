/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {VERSION_FILES, bumpVersion, nextVersion} from '../scripts/bump-version.mjs';
import {compareSemver, evaluateVersionBump} from '../scripts/check-version-bump.mjs';
import {inspectPluginVersion} from '../scripts/setup-health.mjs';

function makeTempPlugin(version = '0.167.0') {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-ver-'));
  for (const rel of VERSION_FILES) {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify({name: 'agent-frc', version}, null, 2) + '\n', 'utf8');
  }
  return dir;
}

test('bumpVersion updates all four plugin version manifests together', () => {
  const dir = makeTempPlugin('0.167.0');
  try {
    const res = bumpVersion('minor', {root: dir});
    assert.equal(res.previous, '0.167.0');
    assert.equal(res.version, '0.168.0');
    assert.deepEqual(res.files, VERSION_FILES);
    for (const rel of VERSION_FILES) {
      const doc = JSON.parse(readFileSync(path.join(dir, rel), 'utf8'));
      assert.equal(doc.version, '0.168.0', `${rel} should be updated`);
    }
    assert.equal(nextVersion('0.168.0', 'patch'), '0.168.1');
    assert.equal(nextVersion('0.168.0', 'major'), '1.0.0');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('evaluateVersionBump enforces bumps on release-facing paths and rejects manifest skew', () => {
  assert.ok(compareSemver('0.168.0', '0.167.0') > 0);
  const all167 = Object.fromEntries(VERSION_FILES.map(f => [f, '0.167.0']));
  const all168 = Object.fromEntries(VERSION_FILES.map(f => [f, '0.168.0']));

  // Control: release-facing change without bump fails.
  const failNoBump = evaluateVersionBump({
    changedFiles: ['scripts/concept-check.mjs'],
    baseVersion: '0.167.0',
    headVersions: all167,
  });
  assert.equal(failNoBump.ok, false);
  assert.equal(failNoBump.requiresBump, true);

  // Control: skewed manifests fail even when no release-facing file changed.
  const failSkew = evaluateVersionBump({
    changedFiles: ['test/cli-help.test.mjs'],
    baseVersion: '0.167.0',
    headVersions: {...all168, 'plugin.json': '0.167.0'},
  });
  assert.equal(failSkew.ok, false);

  // Test-only change without bump passes.
  const okTestOnly = evaluateVersionBump({
    changedFiles: ['test/cli-help.test.mjs'],
    baseVersion: '0.167.0',
    headVersions: all167,
  });
  assert.equal(okTestOnly.ok, true);
  assert.equal(okTestOnly.requiresBump, false);

  // Release-facing change with bump passes.
  const okBumped = evaluateVersionBump({
    changedFiles: ['skills/frc-start-over/SKILL.md'],
    baseVersion: '0.167.0',
    headVersions: all168,
  });
  assert.equal(okBumped.ok, true);
  assert.equal(okBumped.requiresBump, true);
});

test('inspectPluginVersion reports current, behind-main, and offline unknown cleanly', () => {
  const dir = makeTempPlugin('0.168.0');
  try {
    const behind = inspectPluginVersion({
      root: dir,
      run: (_cmd, args) => {
        if (args[0] === 'rev-parse') return {status: 0, stdout: 'abc123\n', stderr: ''};
        if (args[0] === 'rev-list') return {status: 0, stdout: '4\n', stderr: ''};
        return {status: 1, stdout: '', stderr: ''};
      },
    });
    assert.equal(behind.version, '0.168.0');
    assert.equal(behind.tag, 'v0.168.0');
    assert.equal(behind.commitsBehindMain, 4);
    assert.equal(behind.status, 'behind-main');

    const offline = inspectPluginVersion({
      root: dir,
      run: () => ({status: 128, stdout: '', stderr: 'not a git repository'}),
    });
    assert.equal(offline.version, '0.168.0');
    assert.equal(offline.commitsBehindMain, null);
    assert.equal(offline.status, 'unknown');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
