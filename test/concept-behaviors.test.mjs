/** @lane merge
 * @subject scripts/concept_rehearsal.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  bottleneckHintFromBuckets,
  parseSlotSwapArg,
  runConceptRehearsal,
} from '../scripts/concept-rehearsal.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

function hasKernelTrials() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import frc_design_kernel.trials.driver_profile, frc_design_kernel.trials.custom_behavior, game_model'],
    { encoding: 'utf8' },
  );
  return probe.status === 0;
}

test('parseSlotSwapArg and driver/defense bottleneck hints handle valid and invalid inputs', () => {
  assert.deepEqual(parseSlotSwapArg('B2=erratic'), { slot: 'B2', value: 'erratic' });
  assert.deepEqual(parseSlotSwapArg('*=rookie'), { slot: '*', value: 'rookie' });
  // Failing controls
  assert.throws(() => parseSlotSwapArg('missing-equals'), /Invalid slot swap/);
  assert.throws(() => parseSlotSwapArg('=erratic'), /Invalid slot swap/);
  assert.throws(() => parseSlotSwapArg('B2='), /Invalid slot swap/);

  assert.match(bottleneckHintFromBuckets({ doubleCommits: 4, travelEmptyS: 40 }), /Partner coordination loss/);
  assert.match(bottleneckHintFromBuckets({ corridorBlocks: 3, travelLoadedS: 40 }), /Choke-point denial/);
  assert.match(bottleneckHintFromBuckets({ hesitations: 6 }), /Driver hesitation loss/);
  assert.match(bottleneckHintFromBuckets({ doubleCommits: 1, deliverS: 20 }), /Balanced loop/);
});

test('shipped concept behavior, driver and ecosystem teaching examples exist and match schemas', () => {
  const files = [
    'examples/concept-behaviors/corridor-warden.json',
    'examples/concept-behaviors/pin-and-release.json',
    'examples/concept-behaviors/window-banker.json',
    'examples/concept-behaviors/custom_behaviors/window_banker.py',
    'examples/concept-drivers/erratic-partner.json',
    'examples/concept-ecosystems/choke-defense-meta.json',
    'examples/concept-ecosystems/rookie-quals-chaos.json',
    'docs/concept-behaviors.md',
  ];
  for (const rel of files) {
    assert.ok(existsSync(path.join(REPO_ROOT, rel)), `missing ${rel}`);
  }
  const eco = JSON.parse(readFileSync(path.join(REPO_ROOT, 'examples/concept-ecosystems/choke-defense-meta.json'), 'utf8'));
  assert.equal(eco.schema, 'agent-frc/concept-ecosystem@1');
  assert.ok(eco.slots.R1 && eco.slots.R2);

  const html = readFileSync(path.join(REPO_ROOT, 'templates/concept-replay/index.html'), 'utf8');
  const js = readFileSync(path.join(REPO_ROOT, 'templates/concept-replay/replay.js'), 'utf8');
  for (const id of ['driver-badge', 'fault-badge', 'ai-module', 'custom-provenance', 'referee-complete', 'referee-credits', 'referee-violations', 'referee-open']) {
    assert.ok(html.includes(id), `replay index.html missing #${id}`);
    assert.ok(js.includes(id), `replay.js missing #${id}`);
  }
  assert.ok(html.includes('id="referee-panel"'), 'replay index.html missing #referee-panel');
  assert.match(js, /BASE_URL\s*=\s*new URL\('\.'/, 'replay.js must resolve assets relative to its script URL');
  assert.match(js, /pushExtrudedBox/, 'replay.js must render 3D extruded geometry');
  assert.match(js, /quatToMat/, 'replay.js must apply 3D quaternion orientation');
});

test('concept_rehearsal.py inspect-behavior, ecosystems, custom behaviors and failing controls work with installed kernel', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelTrials() && 'installed frc_design_kernel trials/driver_profile not available',
}, () => {
  // 1. Validate shipped examples through kernel loaders + failing control for unsafe custom behavior
  const checkScript = `
import json, tempfile
from pathlib import Path
from frc_design_kernel.errors import DesignError
from frc_design_kernel.trials.driver_profile import load_driver_profile
from frc_design_kernel.trials.role_ai import load_role_policy

root = Path(${JSON.stringify(REPO_ROOT)})
beh_dir = root / "examples" / "concept-behaviors"
load_role_policy(json.loads((beh_dir / "corridor-warden.json").read_text()), native_areas=set(), capabilities={"drive"})
load_role_policy(json.loads((beh_dir / "pin-and-release.json").read_text()), native_areas=set(), capabilities={"drive"})
pol = load_role_policy(
    json.loads((beh_dir / "window-banker.json").read_text()),
    native_areas={"zone.yard blue 1"},
    capabilities={"drive", "intake", "output"},
    base_dir=beh_dir,
)
assert "window_banker" in pol.custom and len(pol.custom["window_banker"].sha256) == 64

drv = load_driver_profile(json.loads((root / "examples" / "concept-drivers" / "erratic-partner.json").read_text()))
assert drv.id == "erratic-partner" and drv.corridor_yield < 0.2

# Failing control: unsafe import must be refused before execution
with tempfile.TemporaryDirectory() as tmp:
    t = Path(tmp)
    (t / "custom_behaviors").mkdir()
    (t / "custom_behaviors" / "bad.py").write_text("import subprocess\\ndef decide(obs, params, memory): return None\\n")
    bad_pol = {
        "format": 1, "label": "bad",
        "custom": {"bad": {"file": "custom_behaviors/bad.py", "reason": "Long enough reason to test AST sandbox rejection.", "limits": "Long enough limits description for test."}},
        "behaviors": [{"module": "custom:bad", "priority": 2.0}],
    }
    try:
        load_role_policy(bad_pol, native_areas=set(), capabilities={"drive"}, base_dir=t)
        raise AssertionError("expected DesignError")
    except DesignError:
        pass
print("KERNEL_EXAMPLE_CHECK_OK")
`;
  const checkRes = spawnSync(PYTHON, ['-c', checkScript], { encoding: 'utf8' });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /KERNEL_EXAMPLE_CHECK_OK/);

  // 2. End-to-end CLI inspect-behavior --text and match --pack-viewer with --swap-behavior and --swap-driver
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-beh-'));
  try {
    const setupScript = `
import json
from pathlib import Path
from game_model.snapshots import write_snapshot
import tests.game_model.referee_yard as yard

out = Path(${JSON.stringify(tmp)})
write_snapshot(yard.season(), out / "snapshot.json")
fdir = out / "field"
fdir.mkdir()
auth = yard.authored()
auth["items"].append({
    "of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening",
    "source": {"cited": ["src.book"]},
    "outline": [[3.1, -0.4, 1.35], [3.9, -0.4, 1.35], [3.9, 0.4, 1.35], [3.1, 0.4, 1.35]],
    "through": [0.0, 0.0, -1.0],
})
(fdir / "authored.json").write_text(json.dumps(auth), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps(yard.EXTRACTED), encoding="utf-8")
(out / "graph.json").write_text(json.dumps({
    "nodes": [
        {"id": "left", "x_m": -2.5, "y_m": 0.0, "region": "field"},
        {"id": "mid", "x_m": 0.0, "y_m": 0.0, "region": "field"},
        {"id": "right", "x_m": 2.5, "y_m": 0.0, "region": "field"},
    ],
    "edges": [
        {"from": "left", "to": "mid", "max_width_m": 1.25, "tag": "choke_west"},
        {"from": "mid", "to": "right", "max_width_m": 1.25, "tag": "choke_east"},
    ],
}), encoding="utf-8")
`;
    const prep = spawnSync(PYTHON, ['-c', setupScript], { encoding: 'utf8' });
    if (prep.status !== 0) {
      // referee_yard lives in kernel repo tests, not site-packages; skip CLI mini-scenario only if unavailable
      return;
    }
    const botPath = path.join(REPO_ROOT, 'examples/concept-bots/front-intake-placer.json');
    const bankerPath = path.join(REPO_ROOT, 'examples/concept-behaviors/window-banker.json');
    const scenarioPath = path.join(tmp, 'scenario.json');
    writeFileSync(scenarioPath, JSON.stringify({
      id: 'cli-beh-test',
      title: 'CLI Behavior Inspection Test',
      scope: 'solo',
      seasonSnapshot: 'snapshot.json',
      fieldGeometryDir: 'field',
      corridorGraph: 'graph.json',
      nativeAreas: ['zone.yard blue 1'],
      robots: [{ id: 'B1', alliance: 'BLUE', slot: 1, bot: botPath, behavior: bankerPath, startXY: [1.2, 0.0], startYawRad: 0.0 }],
      stock: [
        { id: 'o1', kind: 'piece.orb', at: [1.7, 0.0, 0.08], area: 'zone.yard blue 1' },
        { id: 'o2', kind: 'piece.orb', at: [2.0, 0.0, 0.08], area: 'zone.yard blue 1' },
      ],
      scoringTargets: {
        BLUE: { openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.5, 0.0, 1.35], shootXY: [1.5, 0.0], returnXM: 1.7 },
      },
    }), 'utf8');

    const ecoPath = path.join(tmp, 'eco.json');
    writeFileSync(ecoPath, JSON.stringify({
      schema: 'agent-frc/concept-ecosystem@1',
      id: 'test-eco',
      slots: { B1: { driver: 'rookie' } },
    }), 'utf8');

    const insp = runConceptRehearsal(
      ['inspect-behavior', '--scenario', scenarioPath, '--ecosystem', ecoPath, '--robot', 'B1', '--seconds', '8', '--text'],
      { python: PYTHON },
    );
    assert.equal(insp.status, 0, insp.stderr);
    assert.match(insp.stdout, /custom:window_banker/);
    assert.match(insp.stdout, /\(rookie\)/);

    const viewerDir = path.join(tmp, 'viewer');
    const matchRes = runConceptRehearsal(
      ['match', '--scenario', scenarioPath, '--seconds', '6', '--swap-behavior', `B1=${bankerPath}`, '--swap-driver', 'B1=veteran', '--pack-viewer', viewerDir],
      { python: PYTHON },
    );
    assert.equal(matchRes.status, 0, matchRes.stderr);
    const parsed = JSON.parse(matchRes.stdout);
    assert.equal(parsed.summary.driverProfiles.B1, 'veteran');
    assert.equal(parsed.summary.customBehaviors.length, 1);
    assert.ok(existsSync(path.join(viewerDir, 'index.html')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

function hasKernelMujoco() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import mujoco, frc_design_kernel.trials.concept_mujoco, game_model'],
    { encoding: 'utf8' },
  );
  return probe.status === 0;
}

test('public 3D Field Lab generator produces 4 physics3d runs with world meshes, foul, custom provenance and native receipts', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelMujoco() && 'installed frc_design_kernel + mujoco not available',
}, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-public-3d-lab-'));
  try {
    const gen = spawnSync(
      PYTHON,
      [path.join(REPO_ROOT, '.github/pages/build_field_lab_replays.py'), '--out', tmp, '--seconds', '10'],
      { encoding: 'utf8' },
    );
    assert.equal(gen.status, 0, gen.stderr);
    const summary = JSON.parse(gen.stdout);
    assert.equal(summary.runs.length, 4);
    assert.deepEqual(
      summary.runs.map(r => r.id),
      ['baseline-3d-cyclers', 'corridor-warden-defense', 'week1-driver-chaos', 'custom-window-banker'],
    );
    for (const r of summary.runs) {
      assert.equal(r.mode, 'physics3d');
      assert.ok(r.worldMeshes > 5, `${r.id} should include static 3D world meshes`);
    }
    assert.ok(summary.runs[2].violations >= 1, 'week1-driver-chaos should cite a native Main-phase height foul');
    assert.equal(summary.runs[3].customBehaviors, 1, 'custom-window-banker should carry AST-sandboxed custom provenance');
    const manifest = JSON.parse(readFileSync(path.join(tmp, 'manifest.json'), 'utf8'));
    assert.equal(manifest.runs.length, 4);
    for (const run of manifest.runs) {
      const nativeDoc = JSON.parse(readFileSync(path.join(tmp, run.native), 'utf8'));
      assert.ok(nativeDoc.nativeOutcome?.readings?.[0]?.score, `${run.id} native receipt missing score`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
