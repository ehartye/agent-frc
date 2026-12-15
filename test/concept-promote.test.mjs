/**
 * @lane merge
 * @subject scripts/concept-promote.mjs
 * @subject scripts/concept-retest.mjs
 * @subject scripts/concept-waive.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toSI, fromSI, validateConceptBot } from '../scripts/concept-bot.mjs';
import { deriveMeasuredConcept } from '../scripts/concept-retest.mjs';
import { promoteConcept, shapeCenter } from '../scripts/concept-promote.mjs';
import { waivePremise } from '../scripts/concept-waive.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const turret = JSON.parse(readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url), 'utf8'));

test('Pattern 1 mixed units round-trip cleanly between authored units and exact SI', () => {
  assert.equal(toSI(28, 'body.frameLength', 'in'), 0.7112);
  assert.equal(fromSI(0.7112, 'body.frameLength', 'in'), 28);
  assert.equal(toSI(500, 'inputs[].width', 'mm'), 0.5);
  assert.equal(fromSI(0.5, 'inputs[].width', 'mm'), 500);
  assert.equal(toSI(15, 'drive.topSpeed', 'ft/s'), 4.572);
  assert.equal(fromSI(4.572, 'drive.topSpeed', 'ft/s'), 15);
  assert.equal(toSI(100, 'mass', 'lb'), 45.359237);
  assert.equal(fromSI(45.359237, 'mass', 'lb'), 100);
});

test('deriveMeasuredConcept updates concept@1 to observed bounds in authored units', () => {
  const verdict = {
    design: 'Turret shooter 1.0',
    envelope: {
      frameLengthMm: 711.2,
      frameWidthMm: 711.2,
      stowedHeightMm: 762.0, // 30 in (grew from 24 in)
      maxHeightMm: 914.4,    // 36 in (grew from 30 in)
      maxReachMm: 152.4,     // 6 in
    },
    weight: { rangeKg: [45.0, 52.0] },
    premises: [
      { pointer: '/inputs/0/secondsPerPiece/value', value: 0.65 },
    ],
  };
  const measured = deriveMeasuredConcept(turret, verdict, 'turret-shooter-1.0');
  assert.equal(validateConceptBot(measured), measured);
  assert.equal(measured.id, 'turret-shooter-prelim-measured');
  assert.equal(measured.body.stowedHeight.unit, 'in');
  assert.equal(measured.body.stowedHeight.label, 'observed');
  assert.equal(measured.body.stowedHeight.value, 30);
  assert.equal(measured.body.maxHeight.value, 36);
  assert.equal(measured.mass.label, 'observed');
  assert.equal(measured.mass.unit, 'kg');
  assert.equal(measured.mass.max, 52);
  assert.equal(measured.inputs[0].secondsPerPiece.label, 'observed');
  assert.equal(measured.inputs[0].secondsPerPiece.value, 0.65);
});

test('waivePremise records audited student waivers in judgement.json without mutating premises/*.json', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'concept-waive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'sel/premises'), { recursive: true });
  mkdirSync(path.join(root, 'cad/preliminary-design/releases/1.0'), { recursive: true });
  const premisePath = path.join(root, 'sel/premises/study.turret.envelope.maxHeight.json');
  const premiseBytes = Buffer.from(JSON.stringify({
    id: 'study.turret.envelope.maxHeight',
    phase: 'conceptual-design',
    scenario: 'study',
    basis: 'Conceptual ceiling 30 in.',
    unit: 'mm',
    interfaces: ['robot'],
    criterion: { range: [0, 762] },
    observes: 'envelope.maxHeightMm',
  }, null, 2) + '\n', 'utf8');
  writeFileSync(premisePath, premiseBytes);
  const beforeSha = sha(readFileSync(premisePath));

  const jRel = 'cad/preliminary-design/releases/1.0/judgement.json';
  const jPath = path.join(root, jRel);
  writeFileSync(jPath, JSON.stringify({
    schema: 'agent-frc/layout-judgement@2',
    issue: 'turret-1.0',
    premises: [{ file: 'sel/premises/study.turret.envelope.maxHeight.json' }],
  }, null, 2) + '\n', 'utf8');

  // Failing controls: empty basis or unknown premise ID.
  assert.throws(() => waivePremise({ projectRoot: root, judgementFile: jRel, premiseId: 'study.turret.envelope.maxHeight', basis: '   ' }), /basis/);
  assert.throws(() => waivePremise({ projectRoot: root, judgementFile: jRel, premiseId: 'no-such-premise', basis: 'Because.' }), /Unknown premise/);

  // Record waiver -> judgement.json updated, premises/*.json untouched.
  const res = waivePremise({
    projectRoot: root,
    judgementFile: jRel,
    premiseId: 'study.turret.envelope.maxHeight',
    basis: 'Student build team accepts +100 mm hood clearance to fit dual rollers.',
    decidedBy: 'Lead Mechanical Student',
  });
  assert.equal(res.totalWaivers, 1);
  assert.equal(sha(readFileSync(premisePath)), beforeSha, 'upstream premises/*.json must remain immutable');
  const updated = JSON.parse(readFileSync(jPath, 'utf8'));
  assert.equal(updated.premiseWaivers.length, 1);
  assert.equal(updated.premiseWaivers[0].premise, 'study.turret.envelope.maxHeight');
  assert.equal(updated.premiseWaivers[0].decidedBy, 'Lead Mechanical Student');
});

test('promoteConcept scaffolds requirements.json, starter motors/drives and risks cleanly when missing', { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'concept-promote-scaffold-'));
  try {
    mkdirSync(path.join(root, 'kickoff'), { recursive: true });
    writeFileSync(path.join(root, 'kickoff/invented-selection.json'), JSON.stringify({ snapshot: 'snap.json' }) + '\n');
    mkdirSync(path.join(root, 'concepts'), { recursive: true });
    writeFileSync(path.join(root, 'concepts/turret.json'), JSON.stringify(turret, null, 2) + '\n');
    mkdirSync(path.join(root, 'sel'), { recursive: true });
    writeFileSync(path.join(root, 'sel/concept-selection.json'), JSON.stringify({
      schema: 'agent-frc/concept-selection@1',
      selected: 'turret',
      scenarioId: 'invented-study',
      basis: 'Leads on mean margin.',
      concept: { file: 'concepts/turret.json' },
      premises: [],
    }, null, 2) + '\n');
    const res = promoteConcept({
      projectRoot: root,
      selectionFile: 'sel/concept-selection.json',
      release: '1.0',
      pythonExe: process.env.PYTHON,
    });
    assert.equal(res.scaffoldedRequirements, true);
    assert.ok(existsSync(path.join(root, res.requirementsFile)));
    const req = JSON.parse(readFileSync(path.join(root, res.requirementsFile), 'utf8'));
    assert.equal(req.game.file, 'kickoff/invented-selection.json');
    const design = JSON.parse(readFileSync(path.join(root, res.designFile), 'utf8'));
    assert.ok(Object.keys(design.motors ?? {}).length > 0);
    assert.ok(design.drives?.swerve_drive || design.drives?.drivetrain);
    const judgement = JSON.parse(readFileSync(path.join(root, res.judgementFile), 'utf8'));
    assert.equal(judgement.schema, 'agent-frc/layout-judgement@2');
    assert.ok(Array.isArray(judgement.missionCases));
    assert.ok(judgement.risks.length >= 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promoteConcept computes displaced control offset for prism frame_base and non-box moving shapes', { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'concept-promote-prism-'));
  try {
    const chamfered = structuredClone(turret);
    chamfered.id = 'chamfered-turret';
    chamfered.body.frameProfile = { kind: 'rear-chamfer', shortSideFractions: [0.1, 0.1] };
    mkdirSync(path.join(root, 'concepts'), { recursive: true });
    writeFileSync(path.join(root, 'concepts/chamfered.json'), JSON.stringify(chamfered, null, 2) + '\n');
    mkdirSync(path.join(root, 'sel'), { recursive: true });
    writeFileSync(path.join(root, 'sel/concept-selection.json'), JSON.stringify({
      schema: 'agent-frc/concept-selection@1',
      selected: 'chamfered-turret',
      scenarioId: 'invented-study',
      basis: 'Leads on mean margin.',
      concept: { file: 'concepts/chamfered.json' },
      premises: [],
    }, null, 2) + '\n');
    const res = promoteConcept({
      projectRoot: root,
      selectionFile: 'sel/concept-selection.json',
      release: '1.0',
      pythonExe: process.env.PYTHON,
    });
    const judgement = JSON.parse(readFileSync(path.join(root, res.judgementFile), 'utf8'));
    assert.equal(judgement.control.moving.length > 0, true);
    assert.equal(judgement.control.offsetMm.some(v => Math.abs(v) > 0), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shapeCenter handles box, cylinder, sphere and prism across planes', () => {
  assert.deepEqual(shapeCenter({ kind: 'box', fromMm: [-10, 0, 20], toMm: [30, 40, 60] }), [10, 20, 40]);
  assert.deepEqual(shapeCenter({ kind: 'cylinder', fromMm: [0, 10, 20], toMm: [0, 30, 20], radiusMm: 15 }), [0, 20, 20]);
  assert.deepEqual(shapeCenter({ kind: 'sphere', centerMm: [12, -8, 5], radiusMm: 20 }), [12, -8, 5]);
  assert.deepEqual(shapeCenter({ kind: 'prism', plane: 'xy', outlineMm: [[-10, -20], [10, -20], [10, 20], [-10, 20]], fromMm: 10, toMm: 30 }), [0, 0, 20]);
  assert.deepEqual(shapeCenter({ kind: 'prism', plane: 'xz', outlineMm: [[0, 0], [20, 0], [20, 40], [0, 40]], fromMm: 6, toMm: 14 }), [10, 10, 20]);
  assert.deepEqual(shapeCenter({ kind: 'difference', from: { kind: 'sphere', centerMm: [5, 6, 7], radiusMm: 10 }, cut: [] }), [5, 6, 7]);
});
