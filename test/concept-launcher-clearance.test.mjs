/** @lane merge
 * @subject scripts/concept-rehearsal.mjs
 * @subject scripts/concept_rehearsal.py
 * @subject templates/concept-replay/replay.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { bottleneckHintFromBuckets } from '../scripts/concept-rehearsal.mjs';

const REPLAY_JS = fileURLToPath(new URL('../templates/concept-replay/replay.js', import.meta.url));
const SCRIPTS_DIR = fileURLToPath(new URL('../scripts', import.meta.url));

function loadReplayHelpers() {
  const src = readFileSync(REPLAY_JS, 'utf8');
  const ctx = {
    console,
    Math,
    Number,
    Array,
    Object,
    String,
    Boolean,
    Map,
    Set,
    Float32Array,
    Uint8Array,
    URL,
    globalThis: {},
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: 'replay.js' });
  return ctx.__conceptReplayHelpers;
}

test('bottleneckHintFromBuckets surfaces launcher self-obstruction when selfHitCount > 0', () => {
  const hint = bottleneckHintFromBuckets({ selfHitCount: 3, deliverS: 20, travelEmptyS: 10, travelLoadedS: 10 });
  assert.match(hint, /self-obstruction/i);
  assert.match(hint, /3 self-hits/);
  const cleanHint = bottleneckHintFromBuckets({ selfHitCount: 0, deliverS: 20, travelEmptyS: 10, travelLoadedS: 10 });
  assert.doesNotMatch(cleanHint, /self-obstruction/i);
});

test('concept_rehearsal._surface_diagnostics enforces selfHitCount === 0 in matchQc (passing & failing controls)',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires Python 3.14 runtime' }, () => {
    const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
    const code = `
import json, sys
sys.path.insert(0, sys.argv[1])
import concept_rehearsal as cr

pass_res = {"summary": {"selfHitCount": {"B1": 0}, "shotObstructedBySelf": {"B1": False}}}
cr._surface_diagnostics(pass_res)

fail_res = {"summary": {"selfHitCount": {"B1": 2}, "shotObstructedBySelf": {"B1": True}}}
cr._surface_diagnostics(fail_res)

print(json.dumps({"passQc": pass_res["summary"]["matchQc"], "failQc": fail_res["summary"]["matchQc"]}))
`;
    const run = spawnSync(py, ['-B', '-c', code, SCRIPTS_DIR], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.passQc.passed, true);
    assert.equal(out.passQc.selfHitCount.B1, 0);
    assert.equal(out.failQc.passed, false);
    assert.equal(out.failQc.status, 'FAIL');
    assert.equal(out.failQc.selfHitCount.B1, 2);
    assert.ok(out.failQc.failures.some(f => f.code === 'launcher_self_obstruction' && f.robot === 'B1'));
  });

test('replay.js buildHopperPanelGeometry renders exact stepped hopperPanelsM and falls back to 5-panel hopperBoundsM', () => {
  const h = loadReplayHelpers();
  assert.equal(typeof h.buildHopperPanelGeometry, 'function');
  const steppedSpec = {
    hopperBoundsM: { fromM: [-0.30, -0.30, 0.12], toM: [0.30, 0.30, 0.50], wallThicknessM: 0.014 },
    hopperPanelsM: [
      { name: 'hopper_floor', centerM: [0, 0, 0.11], halfSizeM: [0.30, 0.30, 0.01] },
      { name: 'hopper_wall_pos_x', centerM: [0.29, 0, 0.24], halfSizeM: [0.01, 0.30, 0.12] },
      { name: 'hopper_wall_neg_x', centerM: [-0.29, 0, 0.31], halfSizeM: [0.01, 0.30, 0.19] },
      { name: 'hopper_wall_pos_y', centerM: [0, 0.29, 0.24], halfSizeM: [0.28, 0.01, 0.12] },
      { name: 'hopper_wall_neg_y', centerM: [0, -0.29, 0.24], halfSizeM: [0.28, 0.01, 0.12] },
      { name: 'hopper_partition', centerM: [-0.08, 0, 0.25], halfSizeM: [0.01, 0.28, 0.13] },
    ],
  };
  const stepped = h.buildHopperPanelGeometry(steppedSpec, 0.34, 0.34, 0.50);
  assert.equal(stepped.mode, 'panels');
  assert.equal(stepped.panelCount, 6);
  // Each extruded box has 12 triangles * 3 vertices * 6 floats (pos+norm) = 216 floats
  assert.equal(stepped.verts.length, 6 * 216);

  const legacySpec = {
    hopperBoundsM: { fromM: [-0.30, -0.30, 0.12], toM: [0.30, 0.30, 0.50], wallThicknessM: 0.014 },
  };
  const legacy = h.buildHopperPanelGeometry(legacySpec, 0.34, 0.34, 0.50);
  assert.equal(legacy.mode, 'legacy');
  assert.equal(legacy.panelCount, 5);
  assert.equal(legacy.verts.length, 5 * 216);
});

test('replay.js buildTurretMountGeometry preserves exact turretMountM pivot height and falls back for legacy traces', () => {
  const h = loadReplayHelpers();
  assert.equal(typeof h.buildTurretMountGeometry, 'function');
  const modernSpec = {
    turretMountM: {
      kind: 'turret',
      pivotM: [-0.14, 0.0, 0.485],
      bodyOffsetM: [0.08, 0.0, 0.0],
      bodyHalfSizeM: [0.11, 0.10, 0.052],
      releaseHeightM: 0.535,
    },
  };
  const modern = h.buildTurretMountGeometry(modernSpec, 0.34, 0.34, 0.50, 0.445, 0.49);
  assert.equal(modern.mode, 'turretMount');
  assert.deepEqual(Array.from(modern.pivot), [-0.14, 0.0, 0.485]);
  assert.equal(modern.verts.length, 216);

  const legacySpec = {
    turretPivotM: [-0.12, 0.0, 0.44],
    outputs: [{ kind: 'ranged', hasTurret: true, releaseHeightM: 0.49 }],
  };
  const legacy = h.buildTurretMountGeometry(legacySpec, 0.34, 0.34, 0.50, 0.445, 0.49);
  assert.equal(legacy.mode, 'legacy');
  assert.ok(Array.isArray(legacy.pivot) && legacy.pivot.length === 3);
  assert.equal(legacy.verts.length, 216);
});
