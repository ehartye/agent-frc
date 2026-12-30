/** @lane merge
 * @subject scripts/concept-rehearsal.mjs scripts/concept_rehearsal.py scripts/concept-tournament.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bottleneckHintFromBuckets } from '../scripts/concept-rehearsal.mjs';
import { main as tournamentMain } from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

function mergedPythonPath() {
  return [path.join(ROOT, 'scripts'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
}

function hasKernelTrials() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import frc_design_kernel.trials.concept_collision, frc_design_kernel.trials.concept_kinematic'],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  );
  return probe.status === 0;
}

const KERNEL_OK = hasKernelTrials();

test('bottleneckHintFromBuckets surfaces robotOverlapFrames coaching and ignores zero overlaps (control)', () => {
  const hint = bottleneckHintFromBuckets({ robotOverlapFrames: 4 });
  assert.match(hint, /Robot-to-robot overlap \(4 frames\)/);
  // Control: zero robot overlaps must not trigger the overlap warning.
  const clear = bottleneckHintFromBuckets({ robotOverlapFrames: 0, deliverS: 20 });
  assert.doesNotMatch(clear, /Robot-to-robot overlap/);
});

test('concept-tournament CLI validates --replay-mode and rejects invalid modes (control)', async () => {
  const errs = [];
  const code = await tournamentMain(['study.json', '--out', 'out.json', '--replay-mode', 'invalid-mode'], {
    log: () => {},
    error: (msg) => errs.push(String(msg)),
  });
  assert.equal(code, 2);
  assert.ok(errs.some((m) => m.includes('--replay-mode must be "kinematic" or "physics3d"')));
  // Control: --help advertises --replay-mode kinematic|physics3d and exits 0.
  const logs = [];
  const helpCode = await tournamentMain(['--help'], {
    log: (msg) => logs.push(String(msg)),
    error: () => {},
  });
  assert.equal(helpCode, 0);
  assert.ok(logs.some((m) => m.includes('--replay-mode kinematic|physics3d')));
});

test('Python bottleneck_hint_from_buckets mirrors JS robotOverlapFrames coaching', () => {
  const out = execFileSync(
    PYTHON,
    [
      '-c',
      'import concept_rehearsal as cr; print(cr.bottleneck_hint_from_buckets({"robotOverlapFrames": 5, "deliverS": 25}, None))',
    ],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  ).trim();
  assert.match(out, /Robot-to-robot overlap \(5 frames\)/);
});

test('Kernel OBB collision solver separates overlapping robots cleanly when kernel trials are available', { skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK }, () => {
  const script = [
    'from math import pi',
    'from frc_design_kernel.trials.concept_collision import robots_overlap_obb, sat_convex_mtv, obb_corners',
    'assert robots_overlap_obb((-0.2, 0.0), 0.0, 0.44, 0.44, (0.2, 0.0), pi, 0.44, 0.44)',
    'assert not robots_overlap_obb((-0.6, 0.0), 0.0, 0.44, 0.44, (0.6, 0.0), pi, 0.44, 0.44)',
    'mtv = sat_convex_mtv(obb_corners((-0.2, 0.0), 0.0, 0.44, 0.44), obb_corners((0.2, 0.0), pi, 0.44, 0.44))',
    'assert mtv is not None and mtv[2] > 0.45',
    'print("OK")',
  ].join('\n');
  const out = execFileSync(PYTHON, ['-c', script], {
    cwd: ROOT,
    env: { ...process.env, PYTHONPATH: mergedPythonPath() },
    encoding: 'utf8',
  }).trim();
  assert.equal(out, 'OK');
});
