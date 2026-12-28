/**
 * @lane merge
 * @subject scripts/kernel_layout/limits.py
 * @subject scripts/kernel_layout/premises.py
 * @subject scripts/kernel_layout/verdict.py
 * @subject scripts/kernel_layout/inputs.py
 * @subject scripts/kernel_layout/jobs.py
 * @subject scripts/concept-retest.mjs
 * @subject scripts/physics-identity.mjs
 * @subject scripts/design-publication.mjs
 * @subject scripts/stage_preliminary_review.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conceptSelection } from '../scripts/concept-select.mjs';
import { promoteConcept } from '../scripts/concept-promote.mjs';
import { deriveMeasuredConcept } from '../scripts/concept-retest.mjs';
import { verdictIdentity } from '../scripts/physics-identity.mjs';
import { verdict as pubVerdict } from '../scripts/design-publication.mjs';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const DESIGN_CLI = path.join(PLUGIN, 'scripts/design.mjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function findLatestVerdict(recordsDir) {
  const index = JSON.parse(readFileSync(path.join(recordsDir, 'layout-issue.json'), 'utf8'));
  return JSON.parse(readFileSync(path.join(recordsDir, index.latest, 'layout-verdict.json'), 'utf8'));
}

function seedPromotedProject(root, py) {
  const seedPy = `
import json, sys
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from game_model import Band, Belonging, Blank, Choice, Count, Dimension, Exactness, Firmness, Length, Mass, Measure, Piece, Season, Shape, Supply
from game_model.example_season import BATTERY, BOOK, BUMPERS, FIELD, MASS, ROBOT, X110
from game_model.snapshots import write_snapshot

project = Path(sys.argv[1])
q1 = "Robot dry mass without battery or bumpers is at most 55 kg."
q2 = "Robot dry mass with battery and bumpers is at most 65 kg."
book = replace(BOOK, id="doc.cargo", label="Invented brief", location=Blank.NOT_APPLICABLE,
               sha256=sha256((q1 + "\\n" + q2).encode()).hexdigest())
s1 = replace(X110, id="src.c1", key="C101", label="rule C101", document=book, quote=q1)
s2 = replace(X110, id="src.c2", key="C102", label="rule C102", document=book, quote=q2)
robot = replace(ROBOT, sources=(s1, s2))
battery, bumpers = (replace(p, part_of=(robot,), sources=(s1,)) for p in (BATTERY, BUMPERS))
light = replace(MASS, label="inspection", sources=(s1,), subject=robot, most=Mass(55), excludes=(bumpers, battery))
full = replace(MASS, id="limit.mass-equipped", label="with bumpers and battery", sources=(s2,), subject=robot, most=Mass(65), excludes=())
tile = Piece(id="piece.tile", label="tile", term="tile", sources=(s1,), shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.EACH_ALLIANCE)
tile_d = Dimension(id="dim.tile-d", label="tile", sources=(s1,), of=tile, measure=Measure.DIAMETER,
                   value=Band(nominal=Length(150, "mm"), least=Length(148, "mm"), most=Length(152, "mm"), exactness=Exactness.NOMINAL), reference=Blank.NOT_APPLICABLE)
tile_m = Dimension(id="dim.tile-m", label="tile", sources=(s1,), of=tile, measure=Measure.MASS,
                   value=Band(nominal=Mass(100, "g"), least=Mass(95, "g"), most=Mass(105, "g"), exactness=Exactness.NOMINAL), reference=Blank.NOT_APPLICABLE)
tile_sup = Supply(id="supply.tiles", label="tiles", sources=(s1,), piece=tile, at=FIELD,
                  whose=Belonging.EACH_ALLIANCE, least=Count(20), most=Count(20), chosen=Choice.FIXED, share_of=())
folder = project / "kickoff"
write_snapshot(Season([light, full, tile, tile_d, tile_m, tile_sup]), folder / "game-snapshot.json")
(folder / "game-selection.json").write_text(json.dumps({"snapshot": "game-snapshot.json", "events": []}, indent=2) + "\\n", encoding="utf-8")
req_dir = project / "cad" / "preliminary-design"
req_dir.mkdir(parents=True, exist_ok=True)
(req_dir / "requirements.json").write_text(json.dumps({
    "schema": "agent-frc/design-criteria@1",
    "basis": "Invented cargo gate test criteria",
    "minBusV": 9,
    "game": {"file": "kickoff/game-selection.json"},
    "massAccounting": {
        "BATTERY": {"groups": ["battery"], "basis": "Battery group."},
        "BUMPERS": {"groups": ["bumper"], "basis": "Bumper group."},
    },
}, indent=2) + "\\n", encoding="utf-8")
`;
  execFileSync(py, ['-B', '-c', seedPy, root], { stdio: 'pipe' });

  const conceptDoc = JSON.parse(readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url), 'utf8'));
  conceptDoc.mass = { min: 90, max: 115, unit: 'lb', label: 'assumed', basis: 'Invented budget.' };
  mkdirSync(path.join(root, 'concepts'), { recursive: true });
  const conceptBytes = Buffer.from(JSON.stringify(conceptDoc, null, 2) + '\n', 'utf8');
  writeFileSync(path.join(root, 'concepts/turret.json'), conceptBytes);

  const clear = { basis: { reading: null }, reply: { readings: [{ reading: null, findings: [] }] }, coverage: [{ reading: null, findings: [] }] };
  const results = {
    schema: 'agent-frc/concept-results@1',
    status: 'complete',
    native: { rules: {}, role: {}, evidence: {} },
    officialLimits: { turret: clear },
    side: 'blue',
    contexts: [{ id: 'open', basis: 'Open lane.' }],
    leader: 'turret',
    leaderDecidedBy: 'meanMargin',
    ranking: [{
      rank: 1, id: 'turret', concept: 'turret-shooter', meanMargin: 5, worstMargin: 3, maximumRegret: 0, pareto: true,
      massLb: { min: 90, max: 115, minKg: 40.823, maxKg: 52.163, authoredUnit: 'lb', authoredMin: 90, authoredMax: 115, label: 'assumed', basis: 'Invented.' },
    }],
    fragility: { fragile: false, flips: [] },
    competitiveRanges: [],
    scope: 'Invented.',
  };
  const { selection, premises } = conceptSelection({
    results,
    resultsRef: { file: 'runs/results.json', sha256: 'a'.repeat(64) },
    conceptRef: { id: conceptDoc.id, file: 'concepts/turret.json', sha256: sha(conceptBytes) },
    document: conceptDoc,
    study: { id: 'cargo-study' },
    studyFile: 'study.json',
    candidate: 'turret',
    basis: 'Leads on margin.',
    selectionFile: 'sel/concept-selection.json',
  });
  mkdirSync(path.join(root, 'sel/premises'), { recursive: true });
  writeFileSync(path.join(root, 'sel/concept-selection.json'), JSON.stringify(selection, null, 2) + '\n');
  for (const p of premises) {
    writeFileSync(path.join(root, 'sel/premises', `${p.id}.json`), JSON.stringify(p, null, 2) + '\n');
  }

  const promoted = promoteConcept({ projectRoot: root, selectionFile: 'sel/concept-selection.json', release: '1.0', pythonExe: py });
  return { promoted, conceptDoc };
}

function buildAndCheck(root, py, promoted, mutate) {
  const designPath = path.join(root, promoted.designFile);
  const design = JSON.parse(readFileSync(designPath, 'utf8'));
  if (mutate) mutate(design);
  const scratchDesign = path.join(root, 'cad/preliminary-design/releases/1.0/design.json');
  writeFileSync(scratchDesign, JSON.stringify(design, null, 2) + '\n');
  execFileSync(py, ['-B', '-m', 'frc_design_kernel', 'build', promoted.designFile, '--out', 'cad/preliminary-design/releases/1.0/generated'], { cwd: root, stdio: 'pipe' });
  execFileSync(process.execPath, [DESIGN_CLI, 'preliminary-check', '.', promoted.judgementFile], { cwd: root, env: { ...process.env, PYTHON: py }, stdio: 'pipe' });
  return findLatestVerdict(path.join(root, 'cad/preliminary-design/releases/1.0/records'));
}

test('cargo layout gate passes clean design, blocks physical/mass defects, preserves dry weight exclusion, and syncs verdictIdentity',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, t => {
    const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
    const root = mkdtempSync(path.join(tmpdir(), 'cargo-gate-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { promoted, conceptDoc } = seedPromotedProject(root, py);
    const baseline = readFileSync(path.join(root, promoted.designFile), 'utf8');
    const restore = () => writeFileSync(path.join(root, promoted.designFile), baseline);

    // 1. Clean design passes: layout-checked, cargo pass, payload excluded from dry weight, storage.capacity.tile observed.
    const vPass = buildAndCheck(root, py, promoted);
    assert.equal(vPass.status, 'layout-checked', `unexpected unmet: ${JSON.stringify(vPass.unmet)}`);
    assert.equal(vPass.cargo?.status, 'pass');
    assert.ok(vPass.cargo.packedCapacityEstimate >= 3);
    assert.ok(vPass.weight.notRobotWeight.includes('payload'));
    const capRow = vPass.premises.find(p => p.observes === 'storage.capacity.tile');
    assert.equal(capRow.status, 'within');
    assert.equal(capRow.value, 3);

    // 2. Over-capacity fails cargo gate (bay volume < 60).
    restore();
    const vOverCap = buildAndCheck(root, py, promoted, d => {
      d.cargo.capacity = 60;
      d.groups.payload.massKg = { value: 6.0, assumed: [5.7, 6.3] };
      d.drives.swerve_drive.movingKg = { value: 57.0, assumed: [54.0, 60.0] };
    });
    assert.equal(vOverCap.status, 'blocked');
    assert.equal(vOverCap.firstUnmet?.kind, 'cargo');
    assert.equal(vOverCap.cargo?.status, 'fail');

    // 3. Narrow passage: place a structural bar right across the cargo passage waypoints.
    restore();
    const vNarrow = buildAndCheck(root, py, promoted, d => {
      const wp = d.cargo.passages[0].waypointsMm;
      const mid = [0, 1, 2].map(i => 0.5 * (wp[0][i] + wp[1][i]));
      d.solids.push({
        name: 'overhead_bridge',
        group: 'structure',
        shape: { kind: 'box', fromMm: [mid[0] - 40, mid[1] - 120, mid[2] - 20], toMm: [mid[0] + 40, mid[1] + 120, mid[2] + 20] },
      });
      d.contacts.push({ pair: ['overhead_bridge', 'frame_base'], note: 'Test crossbar' });
    });
    assert.equal(vNarrow.status, 'blocked');
    assert.equal(vNarrow.cargo?.passagesOk, false);

    // 4. Structural solid in ignoreSolids fails ignoreAuditOk.
    restore();
    const vIgnore = buildAndCheck(root, py, promoted, d => {
      d.cargo.passages[0].ignoreSolids = ['frame_base'];
    });
    assert.equal(vIgnore.status, 'blocked');
    assert.equal(vIgnore.cargo?.ignoreAuditOk, false);

    // 5. Single-piece payloadMassKg (0.10 kg < 3 * 0.10 kg) fails payloadMassOk.
    restore();
    const vMass = buildAndCheck(root, py, promoted, d => {
      d.groups.payload.massKg = { value: 0.1, assumed: [0.095, 0.105] };
    });
    assert.equal(vMass.status, 'blocked');
    assert.equal(vMass.cargo?.payloadMassOk, false);

    // 6. Un-updated whole-robot drivetrain movingKg (dry-only mass < 0.99 * (dry + expectedFullLoad)) fails driveMovingKgChecks.
    restore();
    const vDrive = buildAndCheck(root, py, promoted, d => {
      d.drives.swerve_drive.movingKg = { value: 30.0, assumed: [28.0, 32.0] };
    });
    assert.equal(vDrive.status, 'blocked');
    assert.equal(vDrive.cargo?.driveMovingKgChecks?.swerve_drive?.ok, false);

    // 7. Missing design.cargo reopens storage.capacity.tile premise cleanly.
    restore();
    const vMissing = buildAndCheck(root, py, promoted, d => {
      delete d.cargo;
    });
    assert.equal(vMissing.status, 'reopen');
    assert.equal(vMissing.premises.find(p => p.observes === 'storage.capacity.tile')?.status, 'reopen');

    // 8. deriveMeasuredConcept records storage.capacity.tile from verdict.premises.
    const measured = deriveMeasuredConcept(conceptDoc, vPass, 'cargo-rig-1.0');
    assert.equal(measured.storage.capacity.tile.label, 'observed');
    assert.equal(measured.storage.capacity.tile.value, 3);

    // 9. Verdict identity across physics-identity, design-publication, and stage_preliminary_review responds to cargo changes.
    assert.notEqual(verdictIdentity(vPass), verdictIdentity(vOverCap));
    assert.notDeepEqual(pubVerdict(vPass), pubVerdict(vOverCap));
    const stageMod = JSON.parse(execFileSync(py, [
      '-B', '-c',
      'import json, sys; sys.path.insert(0, sys.argv[1]); import stage_preliminary_review as s; a, b = json.load(sys.stdin); print(json.dumps([s.verdict_identity(a)["the cargo"], s.verdict_identity(b)["the cargo"]]))',
      path.join(PLUGIN, 'scripts'),
    ], { input: JSON.stringify([vPass, vOverCap]), encoding: 'utf8' }));
    assert.notDeepEqual(stageMod[0], stageMod[1]);

    // 10. Real-kernel cargo.launchPorts self-clearance controls through preliminary-check:
    //     (a) unstepped structure shroud blocks with kind='cargo' and launchClearanceOk=false,
    //     (b) unauthorized structure ignore fails ignoreAuditOk=false,
    //     (c) stepped shroud passes launchClearanceOk=true.
    assert.ok(Array.isArray(vPass.cargo?.launchPorts) && vPass.cargo.launchPorts.length >= 1,
      'concept:promote should scaffold launchPorts for ranged output');
    assert.equal(vPass.cargo?.launchClearanceOk, true);
    const addShroud = (d, topZ, extraPort = {}) => {
      d.cargo.launchPorts = [{
        ...d.cargo.launchPorts[0],
        yawRangeDeg: [-60.0, 60.0],
        elevationRangeDeg: [20.0, 60.0],
        ...extraPort,
      }];
      d.solids.push({
        name: 'launch_shroud',
        group: 'structure',
        shape: { kind: 'box', fromMm: [285, 275, 101.6], toMm: [335, 335, topZ] },
      });
      d.contacts.push({ pair: ['launch_shroud', 'frame_base'], note: 'Test launch shroud on frame deck' });
    };

    restore();
    const vLaunchBlocked = buildAndCheck(root, py, promoted, d => addShroud(d, 620));
    assert.equal(vLaunchBlocked.status, 'blocked');
    assert.equal(vLaunchBlocked.firstUnmet?.kind, 'cargo');
    assert.equal(vLaunchBlocked.cargo?.launchClearanceOk, false);
    assert.ok(vLaunchBlocked.cargo.minLaunchClearanceMm < -10, `got ${vLaunchBlocked.cargo.minLaunchClearanceMm}`);
    assert.equal(vLaunchBlocked.cargo.launchPorts[0]?.worstSolid, 'launch_shroud');
    assert.ok(vLaunchBlocked.cargo.launchClearanceFailures.length >= 1);

    restore();
    const vLaunchBadIgnore = buildAndCheck(root, py, promoted, d => addShroud(d, 620, { ignoreGroups: ['structure'] }));
    assert.equal(vLaunchBadIgnore.status, 'blocked');
    assert.equal(vLaunchBadIgnore.cargo?.ignoreAuditOk, false);

    restore();
    const vLaunchStepped = buildAndCheck(root, py, promoted, d => addShroud(d, 480));
    assert.equal(vLaunchStepped.cargo?.ignoreAuditOk, true);
    assert.equal(vLaunchStepped.cargo?.launchClearanceOk, true, JSON.stringify(vLaunchStepped.cargo?.launchClearanceFailures));
    assert.ok(vLaunchStepped.cargo.minLaunchClearanceMm > 10, `got ${vLaunchStepped.cargo.minLaunchClearanceMm}`);
    assert.equal(vLaunchStepped.status, 'layout-checked', `unexpected unmet: ${JSON.stringify(vLaunchStepped.unmet)}`);
  });

test('kernel_layout.limits.cargo blocks bayContainmentOk=False and discrete packedGridCount < capacity',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, () => {
  const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
from kernel_layout import limits, field_cad

inputs = SimpleNamespace(premises=[], data={"drives": {}})
base_cargo = {
    "capacity": 24,
    "packedCapacityEstimate": 24,
    "packedGridCount": 24,
    "bayEnvelopeOk": True,
    "bayContainmentOk": True,
    "bayContainmentFailures": [],
    "ignoreAuditOk": True,
    "passagesOk": True,
    "bayBlocked": False,
    "payloadMassOk": True,
    "capacityOk": True,
}
rep_ok, unmet_ok = limits.cargo(inputs, {("cargo",): base_cargo})
rep_wall, unmet_wall = limits.cargo(inputs, {("cargo",): {**base_cargo, "bayContainmentOk": False, "bayContainmentFailures": ["bay[0] upper +X wall coverage 0.0% < 60%"]}})
rep_grid, unmet_grid = limits.cargo(inputs, {("cargo",): {**base_cargo, "packedGridCount": 18}})
summary = field_cad.cargo_summary({"cargo": rep_wall})
print(json.dumps({
    "okStatus": rep_ok["status"],
    "okUnmet": unmet_ok,
    "wallStatus": rep_wall["status"],
    "wallUnmet": unmet_wall,
    "gridStatus": rep_grid["status"],
    "gridUnmet": unmet_grid,
    "summaryKeys": sorted(summary.keys()),
}))
`;
  const out = JSON.parse(execFileSync(py, ['-B', '-c', script, path.join(PLUGIN, 'scripts')], { encoding: 'utf8' }));
  assert.equal(out.okStatus, 'pass');
  assert.equal(out.okUnmet.length, 0);
  // Failing control 1: half-height walls (bayContainmentOk=False) -> blocking cargo failure
  assert.equal(out.wallStatus, 'fail');
  assert.ok(out.wallUnmet.some(u => u.kind === 'cargo' && /containment/i.test(u.text)));
  // Failing control 2: discrete packedGridCount < capacity -> blocking cargo failure
  assert.equal(out.gridStatus, 'fail');
  assert.ok(out.gridUnmet.some(u => u.kind === 'cargo' && /discrete packing/i.test(u.text)));
  assert.ok(out.summaryKeys.includes('bayContainmentOk'));
  assert.ok(out.summaryKeys.includes('packedGridCount'));
  assert.ok(out.summaryKeys.includes('launchClearanceOk'));
  assert.ok(out.summaryKeys.includes('minLaunchClearanceMm'));
  assert.ok(out.summaryKeys.includes('launchPorts'));
  assert.ok(out.summaryKeys.includes('launchClearanceFailures'));
});

test('kernel_layout.limits.cargo blocks launchClearanceOk=False and review-scene preserves legacy launchPorts parity',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, async () => {
  const { compareWithVerdict, validateScene } = await import('../scripts/review-scene.mjs');
  const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
from kernel_layout import limits, field_cad

inputs = SimpleNamespace(premises=[], data={"drives": {}})
base_cargo = {
    "capacity": 4,
    "packedCapacityEstimate": 4,
    "packedGridCount": 4,
    "bayEnvelopeOk": True,
    "bayContainmentOk": True,
    "bayContainmentFailures": [],
    "ignoreAuditOk": True,
    "passagesOk": True,
    "bayBlocked": False,
    "payloadMassOk": True,
    "capacityOk": True,
}
port_fail = {
    "name": "main_launcher",
    "ok": False,
    "minClearanceMm": -42.5,
    "worstSolid": "launch_shroud",
    "worstYawDeg": 0.0,
    "worstElevationDeg": 45.0,
    "worstPointMm": [-100.0, 0.0, 420.0],
    "minClearanceLimitMm": 0.0,
}
port_pass = {**port_fail, "ok": True, "minClearanceMm": 14.2}
rep_fail, unmet_fail = limits.cargo(inputs, {("cargo",): {
    **base_cargo,
    "launchClearanceOk": False,
    "minLaunchClearanceMm": -42.5,
    "launchPorts": [port_fail],
    "launchClearanceFailures": ["main_launcher hits launch_shroud (-42.5 mm at yaw 0 deg, elev 45 deg)"],
}})
rep_pass, unmet_pass = limits.cargo(inputs, {("cargo",): {
    **base_cargo,
    "launchClearanceOk": True,
    "minLaunchClearanceMm": 14.2,
    "launchPorts": [port_pass],
    "launchClearanceFailures": [],
}})
rep_legacy, unmet_legacy = limits.cargo(inputs, {("cargo",): base_cargo})
print(json.dumps({
    "repFail": rep_fail,
    "unmetFail": unmet_fail,
    "summaryFail": field_cad.cargo_summary({"cargo": rep_fail}),
    "repPass": rep_pass,
    "unmetPass": unmet_pass,
    "summaryPass": field_cad.cargo_summary({"cargo": rep_pass}),
    "repLegacy": rep_legacy,
    "unmetLegacy": unmet_legacy,
}))
`;
  const out = JSON.parse(execFileSync(py, ['-B', '-c', script, path.join(PLUGIN, 'scripts')], { encoding: 'utf8' }));
  // Failing control: launchClearanceOk=False produces a blocking cargo unmet row with limit/found
  assert.equal(out.repFail.status, 'fail');
  assert.equal(out.repFail.launchClearanceOk, false);
  assert.equal(out.repFail.minLaunchClearanceMm, -42.5);
  assert.equal(out.summaryFail.launchClearanceOk, false);
  assert.equal(out.summaryFail.launchPorts[0].worstSolid, 'launch_shroud');
  const launchRow = out.unmetFail.find(u => u.kind === 'cargo' && /^Launch-cone self-clearance:/.test(u.text));
  assert.ok(launchRow, `expected launch-cone unmet row, got ${JSON.stringify(out.unmetFail)}`);
  assert.ok(launchRow.limit && launchRow.found);

  // Passing control
  assert.equal(out.repPass.status, 'pass');
  assert.equal(out.unmetPass.length, 0);
  assert.equal(out.summaryPass.launchClearanceOk, true);
  assert.equal(out.summaryPass.minLaunchClearanceMm, 14.2);

  // Legacy verdict omitting launch fields defaults cleanly
  assert.equal(out.repLegacy.status, 'pass');
  assert.equal(out.repLegacy.launchClearanceOk, true);
  assert.equal(out.repLegacy.minLaunchClearanceMm, null);
  assert.deepEqual(out.repLegacy.launchPorts, []);
  assert.deepEqual(out.repLegacy.launchClearanceFailures, []);

  // compareWithVerdict legacy compatibility + launch-field tampering control
  const baseVerdict = cargo => ({
    issue: 'test-1.0',
    status: 'layout-checked',
    firstUnmet: null,
    motions: {},
    control: null,
    weight: { totalKg: 1, rangeKg: [1, 1], notRobotWeight: [], limits: [], authority: {} },
    electrical: { minBusV: 9, motions: {} },
    attachment: null,
    interactions: [],
    adjustments: [],
    narrative: { objectives: [] },
    records: { folder: 'r', jobs: [] },
    cargo,
  });
  const baseScene = cargo => ({
    issue: 'test-1.0',
    decision: { status: 'layout-checked', firstUnmet: null },
    cases: [],
    weight: { totalKg: 1, rangeKg: [1, 1], notRobotWeight: [], limits: [], authority: {} },
    power: { minBusV: 9, motions: [] },
    attachment: null,
    interactions: [],
    adjustments: [],
    narrativeReview: { objectives: [] },
    records: { folder: 'r', jobs: [] },
    cargo,
  });
  const legacyCargo = { status: 'pass', capacity: 4, packedCapacityEstimate: 4, passagesOk: true, payloadMassOk: true };
  assert.deepEqual(compareWithVerdict(baseScene(legacyCargo), baseVerdict(legacyCargo)), []);
  assert.deepEqual(compareWithVerdict(baseScene(legacyCargo), baseVerdict(out.repLegacy)), []);
  const mismatch = compareWithVerdict(baseScene(legacyCargo), baseVerdict(out.repFail));
  assert.ok(mismatch.some(e => /cargo/.test(e)));
  const tamperedScene = { ...out.summaryPass, minLaunchClearanceMm: 99.0 };
  assert.ok(compareWithVerdict(baseScene(tamperedScene), baseVerdict(out.repPass)).some(e => /cargo/.test(e)));
  // Ensure scene.schema.json accepts launch fields when validated via checkSchema
  const { checkSchema } = await import('../scripts/review-scene.mjs');
  const schemaNode = JSON.parse(readFileSync(path.join(PLUGIN, 'templates/preliminary-review/scene.schema.json'), 'utf8')).properties.cargo;
  assert.deepEqual(checkSchema(out.summaryPass, schemaNode, '/cargo'), []);
  assert.deepEqual(checkSchema(legacyCargo, schemaNode, '/cargo'), []);
  assert.ok(checkSchema({ ...out.summaryPass, launchClearanceOk: 'yes' }, schemaNode, '/cargo').length > 0);
  assert.equal(typeof validateScene, 'function');
});
