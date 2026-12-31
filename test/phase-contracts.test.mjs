/**
 * @lane merge
 * @subject scripts/phase-contracts.mjs
 * @subject scripts/concept-select.mjs
 * @subject scripts/concept-promote.mjs
 * @subject scripts/concept-retest.mjs
 * @subject scripts/concept-waive.mjs
 * @subject scripts/bench-tests.mjs
 * @subject scripts/detailed-design-release.mjs
 * @subject scripts/design-publication.mjs
 * @subject scripts/physics-identity.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';

import {
  CONCEPT_HANDOFF_SCHEMA,
  DETAILED_HANDOFF_SCHEMA,
  PHASE_RETURN_SCHEMA,
  PRELIMINARY_HANDOFF_SCHEMA,
  buildConceptHandoff,
  buildDetailedHandoff,
  buildPreliminaryHandoff,
  computeHandoffStatus,
  extractPreliminaryHandoff,
  main as contractsCli,
  openPhaseReturn,
  renderPreliminaryHandoffMarkdown,
  resolvePhaseReturn,
  seedDetailed,
  seedPreliminary,
  seedRobotCode,
  validateConceptHandoff,
  validateDetailedHandoff,
  validatePhaseReturn,
  validatePreliminaryHandoff,
} from '../scripts/phase-contracts.mjs';
import * as conceptSelect from '../scripts/concept-select.mjs';
import {promoteConcept} from '../scripts/concept-promote.mjs';
import {waivePremise} from '../scripts/concept-waive.mjs';
import {retestConcept} from '../scripts/concept-retest.mjs';
import {handedOver, seed as seedBench} from '../scripts/bench-tests.mjs';
import {markEffective, refreshView, stageInProgress} from '../scripts/detailed-design-release.mjs';
import {checkProject} from '../scripts/design-publication.mjs';
import {verdictIdentity} from '../scripts/physics-identity.mjs';
import {resolveKernelCliPython} from '../scripts/game-runtime.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const turret = JSON.parse(readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url), 'utf8'));
const placer = JSON.parse(readFileSync(new URL('../examples/concept-bots/front-intake-placer.json', import.meta.url), 'utf8'));
const PYTHON = resolveKernelCliPython();

function mkRoot(t, prefix) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function writeJson(file, data) {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// 1. All 4 schemas + invalid/control rejections
// ---------------------------------------------------------------------------

test('validates all four phase-contract schemas and rejects duplicate CAN IDs and inverted limits', () => {
  // Catches silent acceptance of malformed handoffs, duplicate CAN IDs on the same bus, or inverted mechanical limits.
  const ch = buildConceptHandoff({
    mode: 'standalone',
    architectureName: 'Swerve Arm',
    basis: 'Standalone baseline.',
  });
  assert.equal(ch.schema, CONCEPT_HANDOFF_SCHEMA);
  assert.equal(validateConceptHandoff(ch).ok, true);
  // Failing control: promoted without conceptSnapshot.
  assert.equal(validateConceptHandoff({...ch, origin: {...ch.origin, mode: 'promoted', candidateId: 'a'}}).ok, false);

  const ph = buildPreliminaryHandoff({
    mode: 'promoted',
    preliminaryRelease: '1.0',
    architectureName: 'Swerve Arm',
    benchTests: [{id: 'roller-grip', measure: 'pull force', pass: 25, fail: 15, unit: 'N', tag: 'before-build'}],
  });
  assert.equal(ph.schema, PRELIMINARY_HANDOFF_SCHEMA);
  assert.equal(validatePreliminaryHandoff(ph).ok, true);
  assert.match(renderPreliminaryHandoffMarkdown(ph), /roller-grip/);
  // Failing control: bench test with pass === fail.
  assert.equal(validatePreliminaryHandoff({...ph, benchTests: [{id: 'bad', measure: 'x', pass: 5, fail: 5}]}).ok, false);

  const dh = buildDetailedHandoff({
    mode: 'standalone',
    architectureName: 'Swerve Arm',
    drivetrain: {type: 'swerve', modules: 4, devices: [{name: 'fl_drive', canId: 1}, {name: 'fl_steer', canId: 2}]},
    mechanisms: [{
      name: 'elevator',
      motors: [{name: 'elev_left', canId: 10}],
      limits: {hardStopMin: 0, softLimitMin: 10, softLimitMax: 900, hardStopMax: 920, unit: 'mm'},
    }],
    sensors: [{name: 'imu', kind: 'gyro', canId: 20}],
    electrical: {pdpCanId: 0, minBusV: 9, branches: []},
  });
  assert.equal(dh.schema, DETAILED_HANDOFF_SCHEMA);
  assert.equal(validateDetailedHandoff(dh).ok, true);

  // Failing control: duplicate CAN ID on the same bus.
  const dupCan = structuredClone(dh);
  dupCan.sensors.push({name: 'dup_sensor', kind: 'encoder', canId: 10});
  const dupRes = validateDetailedHandoff(dupCan);
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.errors.join(' '), /Duplicate CAN ID 10/);

  // Control: same CAN ID on a different bus is allowed.
  const otherBus = structuredClone(dh);
  otherBus.sensors.push({name: 'canivore_sensor', kind: 'encoder', canId: 10, canBus: 'canivore'});
  assert.equal(validateDetailedHandoff(otherBus).ok, true);

  // Failing control: inverted soft limits (softLimitMin > softLimitMax) and hardStopMax < softLimitMax.
  const invSoft = structuredClone(dh);
  invSoft.mechanisms[0].limits = {hardStopMin: 0, softLimitMin: 500, softLimitMax: 200, hardStopMax: 920};
  const invSoftRes = validateDetailedHandoff(invSoft);
  assert.equal(invSoftRes.ok, false);
  assert.match(invSoftRes.errors.join(' '), /softLimitMin.*<= softLimitMax/);

  const invHard = structuredClone(dh);
  invHard.mechanisms[0].limits = {hardStopMin: 50, softLimitMin: 10, softLimitMax: 900, hardStopMax: 850};
  const invHardRes = validateDetailedHandoff(invHard);
  assert.equal(invHardRes.ok, false);
  assert.match(invHardRes.errors.join(' '), /hardStopMin.*<= softLimitMin/);
  assert.match(invHardRes.errors.join(' '), /softLimitMax.*<= hardStopMax/);

  // Phase return schema + open/resolve + failing controls.
  const ret = openPhaseReturn({
    fromPhase: 'detailed-design',
    toPhase: 'preliminary-design',
    fromArtifact: 'cad/detailed-design/designs/1.0/judgement.json',
    reason: 'Elevator motor exceeds reserved width by 18 mm.',
    evidence: ['cad/detailed-design/designs/1.0/records/layout-verdict.json'],
    requestedAction: 'Widen elevator reservation by 25 mm in preliminary 1.1.',
  });
  assert.equal(ret.schema, PHASE_RETURN_SCHEMA);
  assert.equal(ret.status, 'open');
  assert.equal(validatePhaseReturn(ret).ok, true);
  assert.equal(validatePhaseReturn({...ret, resolution: {summary: 'should not be here'}}).ok, false);
  assert.throws(() => resolvePhaseReturn(ret, {summary: '   '}), /resolution\.summary/);
  const resolved = resolvePhaseReturn(ret, {summary: 'Widened elevator bay in preliminary 1.1.', resolvedBy: 'Lead CAD'});
  assert.equal(resolved.status, 'resolved');
  assert.equal(validatePhaseReturn(resolved).ok, true);
});

// ---------------------------------------------------------------------------
// 2. concept-select non-destructive premise retention + append-only kickoff/handoffs/
// ---------------------------------------------------------------------------

test('concept-select writes append-only kickoff/handoffs and preserves other candidates and referenced CAD premises', async t => {
  // Catches destructive deletion of premises belonging to another candidate or still referenced by cad/**/judgement.json.
  const root = mkRoot(t, 'select-retention-');
  const put = (rel, bytes) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), {recursive: true});
    writeFileSync(full, bytes);
    return {file: rel, sha256: sha(bytes)};
  };
  const turretPin = put('concepts/turret.json', Buffer.from(JSON.stringify(turret, null, 2) + '\n'));
  const placerPin = put('concepts/placer.json', Buffer.from(JSON.stringify(placer, null, 2) + '\n'));
  const revision = 'a'.repeat(40);
  const rules = {
    kernelRevision: revision, season: null, game: 'Invented transfer', documents: [],
    gameInput: {snapshotSha256: 'b'.repeat(64), extractedSha256: 'c'.repeat(64), authoredSha256: 'd'.repeat(64)},
    eventContext: {level: 'QUALIFICATION', events: []}, reading: null,
  };
  const studyPin = put('study.json', Buffer.from(JSON.stringify({
    schema: 'agent-frc/concept-study@2', id: 's1', side: 'blue',
    roles: [{id: 'turret'}, {id: 'placer'}],
    contexts: [{id: 'open', scenario: 'open.json', slot: 1, basis: 'Open lane.'}],
    kernelRevision: revision,
  })));
  const clear = {basis: {reading: null}, reply: {readings: [{reading: null, findings: []}]}, coverage: [{reading: null, findings: []}]};
  put('runs/results.json', Buffer.from(JSON.stringify({
    schema: 'agent-frc/concept-results@1',
    study: {file: '../study.json', sha256: studyPin.sha256},
    native: {rules, mode: 'kinematic', seeds: [1], openAxes: []},
    status: 'complete',
    officialLimits: {turret: clear, placer: clear},
    concepts: [
      {role: 'turret', id: 'turret-shooter', file: '../concepts/turret.json', sha256: turretPin.sha256},
      {role: 'placer', id: 'front-intake-placer', file: '../concepts/placer.json', sha256: placerPin.sha256},
    ],
    side: 'blue',
    contexts: [{id: 'open', basis: 'Open lane.'}],
    plannedMatches: 10,
    leader: 'turret',
    leaderDecidedBy: 'meanMargin',
    ranking: [
      {rank: 1, id: 'turret', concept: 'turret-shooter', meanMargin: 5, worstMargin: 3, maximumRegret: 0, margins: {open: 5},
        pareto: true, massLb: {min: 75, max: 95, label: 'assumed', basis: 'Budget.'}, limits: {checks: {}, exceeds: []}},
      {rank: 2, id: 'placer', concept: 'front-intake-placer', meanMargin: 4, worstMargin: 2, maximumRegret: 1, margins: {open: 4},
        pareto: false, massLb: {min: 80, max: 100, label: 'assumed', basis: 'Budget.'}, limits: {checks: {}, exceeds: []}},
    ],
    fragility: {fragile: false, flips: []},
    competitiveRanges: [],
    axes: [], variants: [], invalidVariants: [], scope: 'Invented fixture.',
  })));

  const runSelect = async (candidate) => {
    const out = [];
    const code = await conceptSelect.main(
      ['runs/results.json', '--candidate', candidate, '--basis', `Select ${candidate}.`, '--out', 'kickoff'],
      {
        cwd: root,
        log: s => out.push(s),
        error: s => out.push(s),
        runtimeResolver: () => ({}),
        readScenario: () => ({
          input: {scenario: {reading: null}, selection: rules.eventContext, gameName: rules.game, gameInput: {...rules.gameInput}, edition: [], provenance: {revision}},
          runtime: {},
        }),
      },
    );
    assert.equal(code, 0, out.join('\n'));
  };

  await runSelect('turret');
  assert.ok(existsSync(path.join(root, 'kickoff/handoffs/turret.concept-handoff.json')));
  const turretMassFile = 'kickoff/premises/s1.turret-shooter.massKg.json';
  assert.ok(existsSync(path.join(root, turretMassFile)));

  // Reference turret's mass premise from a preliminary judgement.json.
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/judgement.json'), {
    schema: 'agent-frc/layout-judgement@2',
    issue: 'turret-1.0',
    premises: [{file: turretMassFile}],
  });
  // Also create an unreferenced stale premise for turret itself and another for placer.
  const turretStalePath = path.join(root, 'kickoff/premises/s1.turret-shooter.drive.accel.json');
  const basePremise = JSON.parse(readFileSync(path.join(root, turretMassFile), 'utf8'));
  writeJson(turretStalePath, {...basePremise, id: 's1.turret-shooter.drive.accel'});

  // Selecting placer into the same folder must NOT delete turret's premises or turret's handoff!
  await runSelect('placer');
  assert.ok(existsSync(path.join(root, 'kickoff/handoffs/turret.concept-handoff.json')), 'turret handoff must stay (append-only)');
  assert.ok(existsSync(path.join(root, 'kickoff/handoffs/placer.concept-handoff.json')), 'placer handoff must be written');
  assert.ok(existsSync(path.join(root, turretMassFile)), 'other candidate premise referenced by cad must stay');
  assert.ok(existsSync(turretStalePath), 'other candidate premise must not be deleted when selecting placer');

  // Re-selecting turret deletes turret's unreferenced stale premise, while keeping placer's premises.
  await runSelect('turret');
  assert.equal(existsSync(turretStalePath), false, 'same-candidate unreferenced stale premise should be cleaned');
  assert.ok(existsSync(path.join(root, 'kickoff/premises/s1.front-intake-placer.massKg.json')), 'placer premise must remain intact');
});

// ---------------------------------------------------------------------------
// 3. concept-promote snapshot surviving kickoff/ deletion + premises.py + concept-waive
// ---------------------------------------------------------------------------

test('concept-promote snapshots concept-handoff.json so preliminary design survives kickoff deletion', {
  skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime',
}, t => {
  // Catches broken references when kickoff/ is modified or removed after promotion.
  const root = mkRoot(t, 'promote-snapshot-');
  const premise = {
    id: 's1.turret-shooter.massKg',
    phase: 'conceptual-design',
    scenario: 's1 turret',
    basis: 'Mass ceiling 43 kg.',
    unit: 'kg',
    interfaces: ['robot'],
    criterion: {range: [0, 43]},
    observes: 'mass.rangeKg',
  };
  const handoff = buildConceptHandoff({
    mode: 'promoted',
    selectionFile: 'kickoff/concept-selection.json',
    studyId: 's1',
    candidateId: 'turret',
    architectureName: 'Turret Shooter',
    basis: 'Leads study.',
    conceptSnapshot: turret,
    premises: [premise],
  });
  writeJson(path.join(root, 'kickoff/handoffs/turret.concept-handoff.json'), handoff);
  writeJson(path.join(root, 'kickoff/game-selection.json'), {snapshot: 'snap.json'});

  const res = promoteConcept({
    projectRoot: root,
    selectionFile: 'kickoff/handoffs/turret.concept-handoff.json',
    release: '1.0',
    pythonExe: PYTHON,
  });
  const judgement = JSON.parse(readFileSync(path.join(root, res.judgementFile), 'utf8'));
  assert.deepEqual(judgement.conceptHandoff, {file: 'cad/preliminary-design/releases/1.0/concept-handoff.json'});
  assert.deepEqual(judgement.premises, []);
  assert.ok(existsSync(path.join(root, res.conceptHandoffFile)));

  // Delete kickoff/handoffs completely to prove preliminary design is self-contained.
  rmSync(path.join(root, 'kickoff/handoffs'), {recursive: true, force: true});

  // concept-waive must recognize the premise ID inside concept-handoff.json.
  const waived = waivePremise({
    projectRoot: root,
    judgementFile: res.judgementFile,
    premiseId: 's1.turret-shooter.massKg',
    basis: 'Heavy shooter flywheel adds 2 kg.',
    decidedBy: 'Design Lead',
  });
  assert.equal(waived.totalWaivers, 1);

  // Python kernel_layout.premises.read_all must load the inline premise from conceptHandoff and apply waivers.
  const pyCheck = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from kernel_layout import premises
root = Path(sys.argv[2])
j = json.loads((root / sys.argv[3]).read_text(encoding="utf-8"))
problems = []
loaded = premises.read_all(root, j, {"robot": {}}, problems)
assert not problems, problems
assert [p["id"] for p in loaded] == ["s1.turret-shooter.massKg"], loaded
waivers = premises.read_waivers(j, {p["id"] for p in loaded}, problems)
assert not problems, problems
assert "s1.turret-shooter.massKg" in waivers
row = premises.judged(loaded[0], {"rangeKg": [44.0, 45.0]}, waivers=waivers)
assert row["status"] == "waived", row
print("OK")
`.trim();
  const out = execFileSync(PYTHON, ['-B', '-c', pyCheck, path.resolve('scripts'), root, res.judgementFile], {encoding: 'utf8'});
  assert.equal(out.trim(), 'OK');
});

// ---------------------------------------------------------------------------
// 4. concept-retest project-root path fix + conceptSnapshot fallback
// ---------------------------------------------------------------------------

test('concept-retest resolves project-root-relative selection paths without kickoff/kickoff ENOENT', async t => {
  // Catches path.resolve(selDir, "kickoff/...") doubling the kickoff/ prefix when selection.json lives in kickoff/.
  const root = mkRoot(t, 'retest-paths-');
  const conceptBytes = Buffer.from(JSON.stringify(turret, null, 2) + '\n');
  writeJson(path.join(root, 'kickoff/results.json'), {
    schema: 'agent-frc/concept-results@1',
    study: {file: 'study.json', sha256: '0'.repeat(64)},
  });
  writeJson(path.join(root, 'kickoff/study.json'), {
    schema: 'agent-frc/concept-study@2',
    id: 's1',
    contexts: [],
    roles: [{id: 'turret', concept: {file: 'turret.json', sha256: sha(conceptBytes)}}],
  });
  // Selection lives inside kickoff/ and stores project-root-relative paths ("kickoff/results.json").
  writeJson(path.join(root, 'kickoff/concept-selection.json'), {
    schema: 'agent-frc/concept-selection@1',
    selected: 'turret',
    results: {file: 'kickoff/results.json', sha256: '0'.repeat(64)},
    concept: {file: 'kickoff/deleted-concept.json', sha256: sha(conceptBytes)},
  });
  const ch = buildConceptHandoff({
    mode: 'promoted',
    candidateId: 'turret',
    architectureName: 'Turret',
    basis: 'Snapshot.',
    conceptSnapshot: turret,
    premises: [],
  });
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/concept-handoff.json'), ch);
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/judgement.json'), {
    schema: 'agent-frc/layout-judgement@2',
    issue: 'turret-1.0',
    records: {folder: 'cad/preliminary-design/releases/1.0/records'},
    conceptHandoff: {file: 'cad/preliminary-design/releases/1.0/concept-handoff.json'},
  });
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/records/layout-issue.json'), {latest: 'r1', reviewed: 'r1'});
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/records/r1/layout-verdict.json'), {
    schema: 'agent-frc/layout-verdict@1',
    design: 'Turret 1.0',
    envelope: {frameLengthMm: 711.2, frameWidthMm: 711.2, stowedHeightMm: 609.6, maxHeightMm: 762, maxReachMm: 152.4},
    weight: {rangeKg: [35, 42]},
    premises: [],
  });

  // Calling retestConcept gets past results/study/concept loading (using conceptSnapshot even though deleted-concept.json is absent)
  // and writes the derived measured concept before runTournament rejects the empty study.
  await assert.rejects(
    () => retestConcept({
      projectRoot: root,
      selectionFile: 'kickoff/concept-selection.json',
      judgementFile: 'cad/preliminary-design/releases/1.0/judgement.json',
    }),
    err => {
      assert.doesNotMatch(err.message, /ENOENT|not found/i, 'must not fail with kickoff/kickoff ENOENT');
      return true;
    },
  );
  assert.ok(existsSync(path.join(root, 'kickoff/retest/turret-shooter-prelim-measured.json')), 'derived measured concept must be written from conceptSnapshot');
});

// ---------------------------------------------------------------------------
// 5. Seeders, prelim-handoff, bench-tests from handoff, and standalone Detailed publication check
// ---------------------------------------------------------------------------

test('prelim-seed, prelim-handoff, detailed-seed, robot-code-seed, and bench-tests from handoff work end-to-end', t => {
  // Catches broken standalone seeders, missing handoff fields, or bench-tests ignoring preliminary-handoff.json.
  const root = mkRoot(t, 'seeders-e2e-');
  const prelim = seedPreliminary({projectRoot: root, release: '1.0', designName: 'Intake Bot', frameMm: '700x720'});
  assert.ok(existsSync(path.join(root, prelim.handoffFile)));
  assert.ok(existsSync(path.join(root, prelim.judgementFile)));
  const j = JSON.parse(readFileSync(path.join(root, prelim.judgementFile), 'utf8'));
  assert.equal(j.conceptHandoff.file, 'cad/preliminary-design/releases/1.0/concept-handoff.json');
  assert.deepEqual(j.premises, []);

  // Add an open risk with a benchTest to preliminary judgement.json and extract preliminary-handoff.json.
  j.risks = [{id: 'intake-slip', risk: 'Roller may slip on wet surface.', benchTest: {measure: 'pull force', pass: 30, fail: 15, unit: 'N', tag: 'before-build'}}];
  writeJson(path.join(root, prelim.judgementFile), j);
  const ph = extractPreliminaryHandoff({projectRoot: root, release: '1.0'});
  assert.equal(ph.benchTests.length, 1);
  assert.equal(ph.benchTests[0].id, 'intake-slip');
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/preliminary-handoff.json'), ph);

  // detailed-seed --from-preliminary 1.0 snapshots preliminary-handoff.json and seeds bench-tests.json with zero path-rewriting.
  const detFrom = seedDetailed({projectRoot: root, design: '1.0', fromPreliminary: '1.0'});
  assert.ok(existsSync(path.join(root, detFrom.handoffFile)));
  const detJudgement = JSON.parse(readFileSync(path.join(root, detFrom.judgementFile), 'utf8'));
  assert.equal(detJudgement.source.file, 'cad/detailed-design/designs/1.0/design.json');
  assert.equal(detJudgement.requirements.file, 'cad/detailed-design/designs/1.0/requirements.json');

  // Remove preliminary release folder; bench-tests.mjs handedOver & seed must still read from local preliminary-handoff.json!
  rmSync(path.join(root, 'cad/preliminary-design'), {recursive: true, force: true});
  const handed = handedOver(root, '1.0', {design: '1.0'});
  assert.equal(handed.tests?.length, 1);
  assert.equal(handed.tests[0].id, 'intake-slip');
  const seededBench = seedBench({project: root, design: '1.0', preliminary: '1.0'});
  assert.equal(seededBench.record.tests[0].id, 'intake-slip');

  // detailed-seed --standalone creates standalone preliminary-handoff.json.
  const detSolo = seedDetailed({projectRoot: root, design: '2.0', standalone: true, designName: 'Solo Climber', frameMm: '680x680'});
  const soloHandoff = JSON.parse(readFileSync(path.join(root, detSolo.handoffFile), 'utf8'));
  assert.equal(soloHandoff.origin.mode, 'standalone');

  // robot-code-seed --standalone and --from-detailed.
  for (const dt of ['swerve', 'differential', 'mecanum']) {
    const rc = seedRobotCode({projectRoot: root, standalone: true, drivetrain: dt, designName: `Bot ${dt}`, outFile: `robot-code/${dt}.json`});
    assert.equal(rc.handoff.drivetrain.type, dt);
    assert.equal(validateDetailedHandoff(rc.handoff).ok, true);
  }
  const rcFrom = seedRobotCode({projectRoot: root, fromDetailed: '1.0'});
  assert.equal(rcFrom.handoff.origin.mode, 'promoted');
  assert.equal(rcFrom.handoff.origin.detailedDesign, '1.0');
  assert.ok(existsSync(path.join(root, 'robot-code/detailed-handoff.json')));
});

// ---------------------------------------------------------------------------
// 6. Standalone Detailed design publication check + refresh-view + physics-tamper control
// ---------------------------------------------------------------------------

function makeStandaloneDetailedFixture(t) {
  const root = mkRoot(t, 'standalone-detailed-');
  const stepSha = 'e'.repeat(64);
  const archiveSha = 'f'.repeat(64);
  const inputsDir = path.join(root, 'cad/detailed-design/designs/1.0');
  mkdirSync(path.join(inputsDir, 'records/r1'), {recursive: true});

  const handoff = buildPreliminaryHandoff({
    mode: 'standalone',
    architectureName: 'Solo Arm',
    motionContract: {
      cycle: [{phase: 'acquire', motions: ['acquire']}],
      motions: {acquire: {durationS: 0.5}},
      control: {motion: 'acquire', displaced: 'frame_rails', moving: 'arm', offsetMm: [50, 0, 0], basis: 'Control.'},
      missionCases: [{name: 'acquire-case', trial: 't1', accomplishes: 'acquired', objective: 'Acquire piece'}],
    },
  });
  writeJson(path.join(inputsDir, 'preliminary-handoff.json'), handoff);
  writeJson(path.join(inputsDir, 'design.json'), {schema: 'frc-design-kernel/design@1', name: 'Solo Arm 1.0'});
  writeJson(path.join(inputsDir, 'requirements.json'), {schema: 'agent-frc/design-criteria@1', basis: 'Criteria', minBusV: 9, game: {file: 'kickoff/game.json'}, massAccounting: {}});
  writeJson(path.join(root, 'kickoff/game.json'), {season: 'invented'});
  writeFileSync(path.join(inputsDir, 'narrative.md'), '# Solo Arm 1.0\n');
  writeFileSync(path.join(inputsDir, 'part.step'), 'ISO-10303-21;\n');
  const partBytes = readFileSync(path.join(inputsDir, 'part.step'));
  const actualStepSha = sha(partBytes);

  const plan = {
    schema: 'agent-frc/layout-judgement@2',
    issue: 'solo-arm-1.0',
    source: {file: 'cad/detailed-design/designs/1.0/design.json'},
    records: {folder: 'cad/detailed-design/designs/1.0/records'},
    requirements: {file: 'cad/detailed-design/designs/1.0/requirements.json'},
    narrative: {file: 'cad/detailed-design/designs/1.0/narrative.md', objectives: [{objective: 'Acquire piece', disposition: 'represented', basis: 'Core task.'}]},
    premises: [],
    cycle: [{phase: 'acquire', motions: ['acquire']}],
    control: {motion: 'acquire', displaced: 'frame_rails', moving: 'arm', offsetMm: [50, 0, 0], basis: 'Control.'},
    missionCases: [{name: 'acquire-case', trial: 't1', accomplishes: 'acquired', objective: 'Acquire piece'}],
  };
  writeJson(path.join(inputsDir, 'judgement.json'), plan);
  const planSha = sha(readFileSync(path.join(inputsDir, 'judgement.json')));
  const pin = rel => ({file: rel, sha256: sha(readFileSync(path.join(root, rel)))});

  const verdictObj = {
    schema: 'agent-frc/layout-verdict@1',
    issue: 'solo-arm-1.0',
    design: 'Solo Arm 1.0',
    status: 'layout-checked',
    motions: {acquire: {status: 'pass', allowanceMm: 1}},
    cycle: [{phase: 'acquire', motions: ['acquire']}],
    control: {motion: 'acquire', displaced: 'frame_rails', moving: 'arm', offsetMm: [50, 0, 0], rejected: true},
    attachment: {floating: []},
    weight: {limits: [{rule: 'limit.mass', status: 'pass'}]},
    electrical: {motions: {acquire: {status: 'pass'}}},
    narrative: {objectives: [{objective: 'Acquire piece', disposition: 'represented'}]},
    premises: [],
    reopen: [],
    interactions: [],
    adjustments: [],
    missionCases: [{name: 'acquire-case', trial: 't1', accomplishes: 'acquired', objective: 'Acquire piece', state: 'ran', result: 'passed'}],
    groups: {chassis: {role: 'structure', members: ['frame_rails']}},
    inputs: {
      planSha256: planSha,
      checkedFromRoot: true,
      source: pin('cad/detailed-design/designs/1.0/design.json'),
      requirements: pin('cad/detailed-design/designs/1.0/requirements.json'),
      narrative: pin('cad/detailed-design/designs/1.0/narrative.md'),
      game: pin('kickoff/game.json'),
      parts: [{file: 'cad/detailed-design/designs/1.0/part.step', sha256: actualStepSha}],
      premises: [],
    },
    records: {folder: 'cad/detailed-design/designs/1.0/records/r1', jobs: [{id: 'mass', kind: 'mass'}]},
  };
  writeJson(path.join(inputsDir, 'records/layout-issue.json'), {latest: 'r1', reviewed: 'r1'});
  writeJson(path.join(inputsDir, 'records/r1/layout-verdict.json'), verdictObj);
  writeFileSync(path.join(inputsDir, 'review.html'), '<html><body>v1</body></html>\n');
  const scene = {
    schema: 'agent-frc/review-scene@1',
    issue: verdictObj.issue,
    decision: {status: verdictObj.status, firstUnmet: null},
    cases: [
      {id: 'acquire', status: 'pass'},
      {id: 'displaced-control', kind: 'displaced control', status: 'fail'},
    ],
    weight: verdictObj.weight,
    power: {
      minBusV: verdictObj.electrical.minBusV,
      motions: [{motion: 'acquire', ...verdictObj.electrical.motions.acquire}],
    },
    attachment: verdictObj.attachment,
    interactions: verdictObj.interactions,
    adjustments: verdictObj.adjustments,
    narrativeReview: {objectives: verdictObj.narrative.objectives},
    records: verdictObj.records,
    animations: [{name: 'mission', mission: true, cases: ['acquire']}],
  };
  writeFileSync(path.join(inputsDir, 'review-scene.json.gz'), gzipSync(Buffer.from(JSON.stringify(scene))));
  writeJson(path.join(root, 'readiness.json'), {
    schema: 'agent-frc/mechanical-readiness-result@1',
    archiveSha256: archiveSha,
    stepSha256: actualStepSha,
    configuration: 'Solo Arm 1.0',
    buildReadiness: 'pass',
    showcaseEligibility: 'pass',
    findings: [],
  });
  return {root, inputsDir, actualStepSha, archiveSha, verdictObj};
}

test('standalone detailed design stages and passes design-publication check without preliminary releases.json', t => {
  // Catches standalone detailed designs being blocked by missing docs/preliminary-design/releases.json.
  const {root, actualStepSha, archiveSha} = makeStandaloneDetailedFixture(t);
  stageInProgress({
    project: root,
    design: '1.0',
    designName: 'Solo Arm',
    inputs: 'cad/detailed-design/designs/1.0',
    preliminary: 'standalone',
    authority: 'cad/authority.json',
    lineage: 'cad/lineage.json',
    replay: () => ({archiveSha256: archiveSha, stepSha256: actualStepSha, configuration: 'Solo Arm 1.0'}),
  });
  const record = JSON.parse(readFileSync(path.join(root, 'docs/detailed-design/designs/1.0/design.json'), 'utf8'));
  assert.deepEqual(record.preliminary, {mode: 'standalone', handoff: 'preliminary-handoff.json'});
  assert.ok(existsSync(path.join(root, 'docs/detailed-design/designs/1.0/preliminary-handoff.json')));

  const pub = checkProject(root, {scan: false, base: null, log: () => {}});
  assert.deepEqual(pub.errors, []);

  // Failing control: removing preliminary-handoff.json from both published and inputs must fail checkProject.
  rmSync(path.join(root, 'docs/detailed-design/designs/1.0/preliminary-handoff.json'));
  rmSync(path.join(root, 'cad/detailed-design/designs/1.0/preliminary-handoff.json'));
  const badPub = checkProject(root, {scan: false, base: null, log: () => {}});
  assert.ok(badPub.errors.some(e => /standalone and requires preliminary-handoff\.json/.test(e)));
});

test('detailed-design-release refresh-view updates effective view and refuses physics tampering', t => {
  // Catches refresh-view mutating status/accepted/revision or silently accepting altered physics on an effective design.
  const {root, inputsDir, actualStepSha, archiveSha, verdictObj} = makeStandaloneDetailedFixture(t);
  stageInProgress({
    project: root,
    design: '1.0',
    designName: 'Solo Arm',
    inputs: 'cad/detailed-design/designs/1.0',
    preliminary: 'standalone',
    authority: 'cad/authority.json',
    lineage: 'cad/lineage.json',
    replay: () => ({archiveSha256: archiveSha, stepSha256: actualStepSha, configuration: 'Solo Arm 1.0'}),
  });
  markEffective({
    project: root,
    design: '1.0',
    readiness: 'readiness.json',
    run: () => verdictObj,
  });
  const indexBefore = JSON.parse(readFileSync(path.join(root, 'docs/detailed-design/designs.json'), 'utf8'));
  assert.equal(indexBefore.designStatus['1.0'], 'effective');

  // Update review.html without changing physics -> refresh-view succeeds and preserves metadata.
  writeFileSync(path.join(inputsDir, 'review.html'), '<html><body>v2-refreshed</body></html>\n');
  refreshView({project: root, design: '1.0'});
  assert.match(readFileSync(path.join(root, 'docs/detailed-design/designs/1.0/index.html'), 'utf8'), /v2-refreshed/);
  const indexAfter = JSON.parse(readFileSync(path.join(root, 'docs/detailed-design/designs.json'), 'utf8'));
  assert.equal(indexAfter.designStatus['1.0'], 'effective');
  assert.deepEqual(indexAfter.accepted, indexBefore.accepted);
  assert.deepEqual(indexAfter.revision, indexBefore.revision);

  // Failing control: tamper with physics in the verdict -> refresh-view MUST refuse!
  const tampered = structuredClone(verdictObj);
  tampered.motions.acquire.allowanceMm = 5;
  writeJson(path.join(inputsDir, 'records/r1/layout-verdict.json'), tampered);
  assert.throws(() => refreshView({project: root, design: '1.0'}), /physics identity differs/);
});

// ---------------------------------------------------------------------------
// 7. phase:return / return-resolve + handoff:status
// ---------------------------------------------------------------------------

test('handoff:status reports standalone, synced, upstream-advanced, return-open, and gitTracking', t => {
  // Catches advisory status failing to distinguish standalone, synced, upstream-advanced, and return-open states.
  const root = mkRoot(t, 'handoff-status-');
  const ch1 = buildConceptHandoff({
    handoffId: 'ch-v1',
    createdAt: '2000-01-01T00:00:00.000Z',
    mode: 'promoted',
    candidateId: 'turret',
    architectureName: 'Turret',
    basis: 'Initial.',
    conceptSnapshot: turret,
    premises: [],
  });
  writeJson(path.join(root, 'kickoff/handoffs/turret.concept-handoff.json'), ch1);
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/concept-handoff.json'), ch1);
  const ph1 = buildPreliminaryHandoff({
    handoffId: 'ph-v1',
    mode: 'promoted',
    preliminaryRelease: '1.0',
    architectureName: 'Turret',
    upstreamConceptHandoffId: 'ch-v1',
  });
  writeJson(path.join(root, 'cad/preliminary-design/releases/1.0/preliminary-handoff.json'), ph1);
  writeJson(path.join(root, 'cad/detailed-design/designs/1.0/preliminary-handoff.json'), ph1);
  seedRobotCode({projectRoot: root, standalone: true, drivetrain: 'swerve'});

  const s1 = computeHandoffStatus(root);
  assert.equal(s1.advisory, true);
  assert.equal(s1.phases['conceptual-design'].status, 'synced');
  assert.equal(s1.phases['preliminary-design'].status, 'synced');
  assert.equal(s1.phases['detailed-design'].status, 'synced');
  assert.equal(s1.phases['robot-code'].status, 'standalone');
  assert.ok(['untracked', 'tracked'].includes(s1.gitTracking['robot-code/detailed-handoff.json']));

  // Advance upstream concept handoff -> preliminary-design becomes upstream-advanced.
  const ch2 = buildConceptHandoff({
    handoffId: 'ch-v2',
    createdAt: '2000-01-02T00:00:00.000Z',
    mode: 'promoted',
    candidateId: 'placer',
    architectureName: 'Placer',
    basis: 'Updated.',
    conceptSnapshot: placer,
    premises: [],
  });
  writeJson(path.join(root, 'kickoff/handoffs/placer.concept-handoff.json'), ch2);
  const s2 = computeHandoffStatus(root);
  assert.equal(s2.phases['preliminary-design'].status, 'upstream-advanced');

  // Open a phase return via CLI -> affected phases report return-open.
  const openLogs = [];
  const openCode = contractsCli([
    'return',
    '--from-phase', 'detailed-design',
    '--to-phase', 'preliminary-design',
    '--from-artifact', 'cad/detailed-design/designs/1.0/judgement.json',
    '--reason', 'Need 20 mm more clearance.',
    '--requested-action', 'Update preliminary 1.1.',
  ], {cwd: root, log: s => openLogs.push(s), error: s => openLogs.push(s)});
  assert.equal(openCode, 0, openLogs.join('\n'));
  const opened = JSON.parse(openLogs.join('\n'));
  const s3 = computeHandoffStatus(root);
  assert.equal(s3.phases['preliminary-design'].status, 'return-open');
  assert.equal(s3.phases['detailed-design'].status, 'return-open');
  assert.equal(s3.openReturns.length, 1);

  // Resolve the return via CLI -> return-open clears.
  const resLogs = [];
  const resCode = contractsCli([
    'return-resolve',
    '--file', opened.file,
    '--summary', 'Updated preliminary 1.1.',
  ], {cwd: root, log: s => resLogs.push(s), error: s => resLogs.push(s)});
  assert.equal(resCode, 0, resLogs.join('\n'));
  const s4 = computeHandoffStatus(root);
  assert.equal(s4.openReturns.length, 0);
  assert.equal(s4.phases['detailed-design'].status, 'synced');
});

// ---------------------------------------------------------------------------
// 8. verdictIdentity backward compatibility (byte-identical when conceptHandoff absent)
// ---------------------------------------------------------------------------

test('verdictIdentity omits conceptHandoff when absent and includes it when present', () => {
  // Catches accidental breaking of physicsIdentity hashes on existing verdicts that have no conceptHandoff pin.
  const base = {
    schema: 'agent-frc/layout-verdict@1',
    status: 'layout-checked',
    inputs: {
      source: {file: 'design.json', sha256: '1'.repeat(64)},
      requirements: {file: 'requirements.json', sha256: '2'.repeat(64)},
      narrative: {file: 'narrative.md', sha256: '3'.repeat(64)},
      game: {file: 'game.json', sha256: '4'.repeat(64)},
      parts: [],
      premises: [],
    },
    records: {jobs: []},
  };
  const idWithout = verdictIdentity(base);
  assert.equal('conceptHandoff' in idWithout.inputs, false);
  const withCh = structuredClone(base);
  withCh.inputs.conceptHandoff = {file: 'concept-handoff.json', sha256: '5'.repeat(64)};
  const idWith = verdictIdentity(withCh);
  assert.equal(idWith.inputs.conceptHandoff, '5'.repeat(64));
  assert.notEqual(JSON.stringify(idWithout), JSON.stringify(idWith));
});
